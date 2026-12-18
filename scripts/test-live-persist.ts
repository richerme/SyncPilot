// Validación de la fase 2 del PRP-006: IA en Vivo guarda cada línea con su idioma real y la traducción que se ve.
//   node --import <register.mjs> --experimental-transform-types scripts/test-live-persist.ts
//   (SyncPilot no tiene tsx: el register.mjs de siempre, ver la memoria de SyncPilot)
//
// Simula 200 líneas, sin navegador ni Soniox, con las piezas reales:
// - el motor (StreamTurns) con mensajes de Soniox inventados;
// - StreamTranslations, shownTranslation y LivePersist;
// - el Zod y la escritura del servidor (src/lib/liveTranscript.ts) contra un esquema temporal de la base de desarrollo
//   de .env.local (nunca producción), creado con scripts/migrate.cjs y borrado al final.
// Casos:
// - traducciones que llegan tarde (amend);
// - respaldo con Gemini (a veces gana Soniox, a veces falla);
// - tu voz traducida aparte;
// - un cambio de idioma de la traducción a media reunión, con la conexión vieja entregando todavía el idioma anterior;
// - un cambio del idioma de tu voz;
// - una recarga a media reunión (keepalive);
// - la red falla o pierde respuestas.
// Compara línea por línea lo que la pantalla muestra al final contra la base: texto, idioma de la línea, traducción e
// idioma de la traducción. Cada traducción inventada lleva en su texto el idioma en que se generó, así el idioma
// guardado se revisa por separado de la regla que lo pone. No basta con contar filas.
// Todo el texto es inventado; las llaves de .env.local solo se leen aquí y nunca se imprimen.
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { PrismaClient } from '@prisma/client'
import { StreamTurns, phraseLanguage, type SonioxToken } from '../src/features/live/engines/streamEngine'
import type { CommitMeta, EngineCallbacks } from '../src/features/live/engines/types'
import { StreamTranslations, shownTranslation, translationLang, type Tr } from '../src/features/live/persist/translations'
import { LivePersist, type BatchItem, type LineData } from '../src/features/live/persist/livePersist'
import { LineSchema, TranslationBatchSchema, saveLine, saveTranslationBatch } from '../src/lib/liveTranscript'

const RAIZ = path.join(import.meta.dirname, '..')
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))
let semilla = 20261217
const rnd = () => { semilla = (semilla * 1103515245 + 12345) % 2147483648; return semilla / 2147483648 }
const stats: Record<string, number> = {}
const cuenta = (k: string) => { stats[k] = (stats[k] ?? 0) + 1 }

function urlBase(): URL {
  for (const f of ['.env.local', '.env']) {
    const p = path.join(RAIZ, f)
    if (!fs.existsSync(p)) continue
    const m = fs.readFileSync(p, 'utf8').match(/^DATABASE_URL=["']?([^"'\r\n]+)/m)
    if (m) { const u = new URL(m[1]); u.hostname = u.hostname.replace('-pooler', ''); return u }
  }
  throw new Error('No hay DATABASE_URL en .env.local ni en .env')
}

// ---------- red simulada: demoras, fallas y respuestas perdidas (el servidor guardó, el navegador no se enteró) ----------
// Al recargar, el navegador cancela los pedidos normales que aún no llegan; los keepalive sí salen.
function red(db: PrismaClient, meetingId: string, vivo: () => boolean) {
  return {
    async line(line: LineData): Promise<boolean> {
      await sleep(5 + rnd() * 60)
      if (!vivo()) { cuenta('red: pedido cancelado por la recarga'); return false }
      if (rnd() < 0.10) { cuenta('red: línea que no llegó'); return false }
      await saveLine(db, meetingId, LineSchema.parse(line))
      if (rnd() < 0.04) { cuenta('red: línea guardada sin respuesta'); return false }
      return true
    },
    async batch(items: BatchItem[], keepalive: boolean): Promise<string[] | null> {
      await sleep(10 + rnd() * 80)
      if (!keepalive && !vivo()) { cuenta('red: pedido cancelado por la recarga'); return null }
      if (!keepalive && rnd() < 0.08) { cuenta('red: lote que no llegó'); return null }
      const saved = await saveTranslationBatch(db, meetingId, TranslationBatchSchema.parse({ items }).items)
      cuenta(keepalive ? 'lotes con keepalive' : 'lotes')
      if (!keepalive && rnd() < 0.03) { cuenta('red: lote guardado sin respuesta'); return null }
      return saved
    },
  }
}

// ---------- frases inventadas ----------
const EN = ['we need to check the delivery and the IDoc for the order', 'can you move the transport to QAS and then we test it', 'the BAdI for the sales order should be ready by the weekend', 'what is the status of the interface with the warehouse', 'so we have to update the functional spec for the pricing']
const ES = ['entonces revisamos el pedido y la entrega del cliente', 'la interfaz con el almacén ya está en pruebas', 'vamos a mover la orden de transporte a calidad']
const ME = ['I think that is fine', 'yes', 'let me check the logs and I will come back to you', 'okay thank you', 'we can do that tomorrow morning']
const ME_ES = ['sí claro lo reviso hoy', 'perfecto gracias', 'lo vemos en la siguiente reunión']
// La traducción inventada lleva el idioma en que se generó: así se revisa el idioma guardado sin confiar en el código.
const traducir = (lang: string, n: number, tipo: string) => `«${lang}» ${tipo} de la línea ${n}`
const marca = (t: string) => t.match(/^«([a-z]+)»/)?.[1] ?? null
const tokens = (text: string, lang: string, trad = false): SonioxToken[] => text.split(/(?=\s)/).map(w => ({ text: w, is_final: true, language: lang, ...(trad ? { translation_status: 'translation' } : {}) }))
const END: SonioxToken = { text: '<end>', is_final: true }

// ---------- cliente: la misma unión que hace useLiveSession con las piezas reales ----------
interface Linea { id: string; n: number; text: string; speaker: 'me' | 'meeting'; lang: string }
class Cliente {
  muerto = false
  lineas: Linea[] = []
  stream = new StreamTranslations()
  local: Record<string, Tr> = {}
  pedidas = new Set<string>()
  target = 'es'
  voz = 'en-US'
  turns: StreamTurns
  persist: LivePersist
  private n = 0
  private stopTick: ReturnType<typeof setInterval>

  constructor(db: PrismaClient, meetingId: string, private base: number) {
    this.persist = new LivePersist(red(db, meetingId, () => !this.muerto))
    const cb: EngineCallbacks = {
      preview() {}, translationPreview() {}, turnEnd() {}, heard() {}, log() {},
      commit: (text, translation, meta) => this.agregar(text, 'meeting', translation, meta),
      amendTranslation: (text, lang) => {
        const last = [...this.lineas].reverse().find(l => l.speaker === 'meeting')
        if (!last || !this.stream.amend(last.id, text, lang ?? this.target)) return
        this.sync([last.id])
      },
      translateFallback: (text) => {
        const lang = this.target
        const last = [...this.lineas].reverse().find(l => l.speaker === 'meeting')
        if (!last) return
        cuenta('respaldo pedido')
        this.stream.fallbackStart(last.id)
        this.sync([last.id])
        const falla = rnd() < 0.15
        void sleep(40 + rnd() * 400).then(() => {
          if (this.muerto) return
          if (this.stream.fallbackResult(last.id, falla ? null : traducir(lang, last.n, 'respaldo'), lang)) cuenta(falla ? 'respaldo falló' : 'respaldo tradujo')
          else cuenta('respaldo: Soniox ganó')
          this.sync([last.id])
        })
      },
    }
    this.turns = new StreamTurns(cb, 'es')
    // El reloj de los lotes: 5 s en la app; aquí 200 ms para que la prueba no tarde.
    this.stopTick = setInterval(() => { if (!this.muerto) void this.persist.flush() }, 200)
  }

  agregar(text: string, speaker: 'me' | 'meeting', translation?: string, meta?: CommitMeta) {
    const id = crypto.randomUUID(), n = this.base + ++this.n
    const lang = speaker === 'me' ? this.voz.split('-')[0] : meta?.lang || phraseLanguage({}, text) || 'und'
    this.stream.commit(id, translation, meta?.translationLang ?? this.target)
    this.lineas.push({ id, n, text, speaker, lang })
    this.persist.addLine({ id, text, start_ms: n * 3000, end_ms: n * 3000 + 2000, speaker, language: lang })
    this.sync([id])
    if (speaker === 'me') this.traducirLocal()
  }

  /** useLiveTranslation para tu voz: frases cortas tal cual, el resto con demora; con un idioma nuevo se descartan las viejas. */
  traducirLocal(reintentar: string[] = []) {
    for (const id of reintentar) this.pedidas.delete(id)
    const pendientes = this.lineas.filter(l => l.speaker === 'me' && !this.pedidas.has(l.id)).slice(-8)
    this.lineas.filter(l => l.speaker === 'me').forEach(l => this.pedidas.add(l.id))
    for (const l of pendientes) {
      const pedido = this.target
      if (l.text.split(/\s+/).length < 2) { this.local = { ...this.local, [l.id]: { text: l.text, lang: null } }; this.sync(); cuenta('tu voz: frase corta tal cual'); continue }
      void sleep(30 + rnd() * 500).then(() => {
        if (this.muerto || pedido !== this.target) { if (pedido !== this.target) cuenta('tu voz: traducción vieja descartada'); return }
        this.local = { ...this.local, [l.id]: { text: traducir(pedido, l.n, 'tu voz'), lang: pedido } }
        this.sync()
      })
    }
  }

  sync(ids?: string[]) {
    for (const id of ids ?? this.lineas.map(l => l.id)) this.persist.setShown(id, shownTranslation(this.stream.map[id], this.local[id]))
  }

  /** Lo que la columna de traducción muestra de cada línea (la regla de TranslationRow en page.tsx). */
  pantalla(): Map<string, Tr | null> {
    return new Map(this.lineas.map(l => [l.id, shownTranslation(this.stream.map[l.id], this.local[l.id])]))
  }

  /** Una frase de la reunión por Soniox, en uno de los casos. */
  async frase(text: string, lang: string, caso: 'junto' | 'tarde' | 'sin' | 'carrera') {
    this.turns.handle({ tokens: tokens(text, lang) })
    await sleep(rnd() * 15)
    const n = this.base + this.n + 1
    const tr = lang === this.target ? [] : tokens(` ${traducir(this.target, n, 'Soniox')}`, this.target, true)
    if (caso === 'junto') this.turns.handle({ tokens: [...tr, END] })
    else if (caso === 'tarde') { this.turns.handle({ tokens: [END] }); await sleep(rnd() * 30); this.turns.handle({ tokens: tr }); cuenta('Soniox tarde') }
    else if (caso === 'sin') this.turns.handle({ tokens: [END] })
    else { this.turns.handle({ tokens: [END] }); await sleep(rnd() * 120); this.turns.handle({ tokens: tr }); cuenta('Soniox tarde contra el respaldo') }
  }

  async parar() { clearInterval(this.stopTick) }
}

async function hablar(c: Cliente, i: number) {
  const r = rnd()
  if (r < 0.22) {
    const pool = c.voz.startsWith('es') ? ME_ES : ME
    c.agregar(pool[Math.floor(rnd() * pool.length)], 'me')
  } else if (r < 0.32) await c.frase(ES[i % ES.length], 'es', 'sin')
  else {
    const caso = r < 0.62 ? 'junto' : r < 0.74 ? 'tarde' : r < 0.9 ? 'sin' : 'carrera'
    await c.frase(EN[i % EN.length], 'en', caso)
  }
  await sleep(5 + rnd() * 25)
}

// ---------- comparación línea por línea ----------
let fallas = 0
const revisar = (ok: boolean, texto: string) => { console.log(`${ok ? 'OK   ' : 'FALLA'} ${texto}`); if (!ok) fallas++ }

async function comparar(db: PrismaClient, meetingId: string, c: Cliente, vista: Map<string, Tr | null>, nombre: string) {
  const filas = await db.transcript.findMany({ where: { meetingId } })
  const porId = new Map(filas.map(f => [f.id, f]))
  let bien = 0, conTr = 0, trBien = 0
  const errores: string[] = []
  for (const l of c.lineas) {
    const f = porId.get(l.id), tr = vista.get(l.id) ?? null
    if (tr) conTr++
    const problemas: string[] = []
    if (!f) problemas.push('no está en la base')
    else {
      if (f.text !== l.text) problemas.push('texto distinto')
      if (f.language !== l.lang) problemas.push(`idioma ${f.language} ≠ ${l.lang}`)
      if ((f.translation ?? null) !== (tr?.text ?? null)) problemas.push(`traducción «${f.translation}» ≠ pantalla «${tr?.text ?? null}»`)
      const esperado = tr ? translationLang(tr, l.text, l.lang) : null
      if ((f.translationLang ?? null) !== esperado) problemas.push(`idioma de la traducción ${f.translationLang} ≠ pantalla ${esperado}`)
      // El idioma de la traducción, contra el que de verdad tiene su texto (no contra el código que lo puso).
      if (tr) {
        const real = marca(tr.text) ?? (tr.text === l.text ? l.lang : null)
        if (real !== f.translationLang) problemas.push(`la traducción está en ${real} y se guardó como ${f.translationLang}`)
        else trBien++
      }
    }
    if (problemas.length) errores.push(`línea ${l.n} (${l.speaker}): ${problemas.join('; ')}`)
    else bien++
  }
  const sobran = filas.filter(f => !c.lineas.some(l => l.id === f.id)).length
  revisar(bien === c.lineas.length, `${nombre}: ${bien}/${c.lineas.length} líneas idénticas a la pantalla (${(100 * bien / c.lineas.length).toFixed(1)} %)`)
  revisar(trBien === conTr, `${nombre}: ${trBien}/${conTr} traducciones con el idioma en que de verdad están`)
  revisar(sobran === 0 && filas.length === c.lineas.length, `${nombre}: ${filas.length} filas en la base, ${sobran} de más (sin duplicados)`)
  for (const e of errores.slice(0, 12)) console.log('      ' + e)
}

async function main() {
  const base = urlBase()
  const esquema = `prueba_persist_${Date.now().toString(36)}`
  const urlTemp = new URL(base.toString()); urlTemp.searchParams.set('schema', esquema)
  const admin = new PrismaClient({ datasources: { db: { url: base.toString() } }, log: ['error'] })
  await admin.$executeRawUnsafe(`CREATE SCHEMA "${esquema}"`)
  const db = new PrismaClient({ datasources: { db: { url: urlTemp.toString() } }, log: ['error'] })
  try {
    execFileSync(process.execPath, [path.join(RAIZ, 'scripts', 'migrate.cjs')], {
      env: { ...process.env, DATABASE_URL: urlTemp.toString(), PRISMA_CLI: path.join(RAIZ, 'node_modules', 'prisma', 'build', 'index.js') },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    const user = await db.user.create({ data: { email: 'prueba@ejemplo.test' } })
    const m1 = await db.meeting.create({ data: { userId: user.id, title: 'Reunión inventada 1' } })
    const m2 = await db.meeting.create({ data: { userId: user.id, title: 'Reunión inventada 2' } })

    // Reunión 1: 100 líneas y la pestaña se recarga a media reunión.
    const a = new Cliente(db, m1.id, 0)
    for (let i = 0; i < 100; i++) await hablar(a, i)
    const vistaA = a.pantalla() // lo que se veía en el momento de la recarga
    a.muerto = true             // la página se fue: lo que llegue después ya no cambia nada
    await a.parar()
    await a.persist.flush(true) // pagehide: lo pendiente sale con keepalive
    cuenta('recargas')

    // Reunión 2 (después de la recarga): 100 líneas; la traducción pasa de es a fr y tu voz de inglés a español.
    const b = new Cliente(db, m2.id, 100)
    for (let i = 0; i < 100; i++) {
      if (i === 50) {
        // Cambio de idioma: la frase en curso ya se oyó; la conexión vieja entrega su traducción en es y su fin.
        const n = 100 + 51
        b.turns.handle({ tokens: tokens(EN[0], 'en') })
        b.target = 'fr'; b.turns.setTarget('fr')
        b.turns.handle({ tokens: [...tokens(` ${traducir('es', n, 'conexión vieja')}`, 'es', true), END] })
        b.turns.handle({ tokens: tokens(' y un pedazo tardío', 'es', true) }) // amend de la conexión vieja
        cuenta('cambio de idioma de la traducción')
        b.traducirLocal(b.lineas.filter(l => l.speaker === 'me').slice(-8).map(l => l.id))
        continue
      }
      if (i === 70) { b.voz = 'es-MX'; cuenta('cambio del idioma de tu voz') }
      await hablar(b, i)
    }
    b.turns.commit()          // engine.stop(): lo último pasa al historial
    await sleep(700)          // las traducciones en camino terminan de llegar
    const quedan = await b.persist.drain(4, 100)
    await sleep(100)
    await b.persist.drain(2, 100) // los 30 s de gracia después de cerrar
    await b.parar()
    const vistaB = b.pantalla()

    console.log(`\nCasos simulados: ${Object.entries(stats).map(([k, v]) => `${k} ${v}`).join(' · ')}`)
    console.log(`Pendientes al cerrar la reunión 2: ${quedan}\n`)
    await comparar(db, m1.id, a, vistaA, 'Reunión 1 (hasta la recarga)')
    await comparar(db, m2.id, b, vistaB, 'Reunión 2 (cambio de idioma)')
    const viejos = b.lineas.filter(l => l.n > 151 && l.speaker === 'meeting' && marca(vistaB.get(l.id)?.text ?? '') === 'es').length
    revisar(viejos === 0, 'después del cambio, ninguna frase nueva de la reunión quedó traducida al idioma anterior')
    const drenada = vistaB.get(b.lineas.find(l => l.n === 151)?.id ?? '')
    revisar(drenada?.lang === 'es', `la frase que entregó la conexión vieja quedó en es (${drenada?.lang ?? 'sin traducción'})`)
  } finally {
    await db.$disconnect()
    await admin.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${esquema}" CASCADE`).catch(() => {})
    await admin.$disconnect()
    console.log('Esquema temporal borrado.')
  }
  console.log(fallas ? `\n${fallas} falla(s)` : '\nTodo en verde')
  process.exitCode = fallas ? 1 : 0
}

main().catch(e => { console.error('ERROR', e instanceof Error ? e.message : String(e)); process.exitCode = 1 })
