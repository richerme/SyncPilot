// Validación de la fase 3 del PRP-006: la grabación muestra la reunión (unión por horario, líneas con los tiempos del
// video, Capítulos y Resumen de toda la reunión).
//   node --import <register.mjs> --experimental-transform-types scripts/test-recording-from-meeting.ts [--sin-red] [--real N]
//   (con --real: --env-file=.env --env-file=.env.local para GEMINI_API_KEY y OPENROUTER_API_KEY)
//
// 1. Sin red: la regla de unión (dos reuniones en una grabación, una que empezó antes de grabar, una que no se cruza,
//    una sin cerrar), los tiempos del video, la revisión de capítulos y la del lote de traducciones.
// 2. Base de desarrollo (.env.local, nunca producción) en un esquema temporal creado con scripts/migrate.cjs y borrado al
//    final: unión desde los dos lados, Transcript de la grabación = el de la reunión (100 %), análisis guardado.
// 3. --real N: N reuniones inventadas de 45 a 70 min con un dato que solo se dice en los últimos 10 min. Pasa si el último
//    capítulo empieza en el último 25 % del video, todos los tiempos caen dentro y en orden, el resumen trae el dato del
//    final y está en el idioma de la reunión.
// Todo el texto es inventado; las llaves solo se leen del entorno y nunca se imprimen.
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { PrismaClient } from '@prisma/client'
import { GoogleGenAI } from '@google/genai'
import {
  bestRecording, isMeetingClosed, linkForMeeting, linkForRecording, meetingsForRecording, readyToAnalyze, recordingLines,
  toVideoLines, type LiveRow, type MeetingSpan, type RecordingSpan,
} from '../src/lib/recordingMeeting'
import { analyzeLines, meetingLanguage, normalizeAnalysis, parseClock, saveAnalysis, type AnalysisResult } from '../src/lib/recordingAnalysis'
import { parseBatch, pendingLines } from '../src/lib/recordingTranslate'

const RAIZ = path.join(import.meta.dirname, '..')
const MIN = 60_000
let fallas = 0
function revisar(ok: boolean, texto: string) { console.log(`${ok ? 'OK   ' : 'FALLA'} ${texto}`); if (!ok) fallas++ }
const at = (h: number, m: number) => new Date(Date.UTC(2026, 11, 18, h, m))
const args = process.argv.slice(2)
const real = args.includes('--real') ? Number(args[args.indexOf('--real') + 1] || 3) : 0
const sinRed = args.includes('--sin-red')

// ── 1. Sin red ──────────────────────────────────────────────────────────────────────────────────────────────────────
function reglaDeUnion() {
  console.log('\n1. Regla de unión (sin red)')
  const rec: RecordingSpan = { id: 'r1', startAt: at(16, 0), durationMs: 90 * MIN }
  const m1: MeetingSpan = { id: 'm1', startedAt: at(16, 5), endedAt: at(16, 40), lastLineEndMs: 34 * MIN }
  const m2: MeetingSpan = { id: 'm2', startedAt: at(16, 45), endedAt: at(17, 20), lastLineEndMs: 34 * MIN }
  const dos = meetingsForRecording(rec, [m1, m2])
  revisar(dos.length === 2 && dos[0].offsetMs === 5 * MIN && dos[1].offsetMs === 45 * MIN, 'dos reuniones en una grabación: las dos se unen, con desfase 05:00 y 45:00')

  const rTarde: RecordingSpan = { id: 'r2', startAt: at(16, 10), durationMs: 60 * MIN }
  const antes: MeetingSpan = { id: 'm3', startedAt: at(16, 0), endedAt: at(16, 50), lastLineEndMs: 49 * MIN }
  const [l] = meetingsForRecording(rTarde, [antes])
  revisar(!!l && l.offsetMs === -10 * MIN && Math.abs(l.overlap - 0.8) < 1e-9, 'reunión que empezó antes de grabar: se une con desfase −10:00 (80 % dentro)')
  const filas: LiveRow[] = [2, 15, 30].map((min, i) => ({
    id: `t${i}`, meetingId: 'm3', startMs: min * MIN, endMs: min * MIN + 3000, speaker: 'meeting', text: `línea ${i}`,
    language: 'es', translation: null, translationLang: null,
  }))
  const v = toVideoLines(filas, new Map([['m3', -10 * MIN]]), 60 * MIN)
  revisar(v.length === 3 && v[0].videoMs === 0 && v[1].videoMs === 5 * MIN && v[2].videoMs === 20 * MIN, 'sus líneas: la dicha antes de grabar queda en 00:00 y las demás corridas 10 min')

  const fuera: MeetingSpan = { id: 'm4', startedAt: at(18, 0), endedAt: at(18, 30), lastLineEndMs: 29 * MIN }
  const poco: MeetingSpan = { id: 'm5', startedAt: at(17, 20), endedAt: at(17, 50), lastLineEndMs: 29 * MIN } // 10 de 30 min dentro
  revisar(meetingsForRecording(rec, [fuera, poco]).length === 0, 'reunión que no se cruza y otra con solo 33 % dentro: ninguna se une')

  const sinCerrar: MeetingSpan = { id: 'm6', startedAt: at(16, 5), endedAt: null, lastLineEndMs: 40 * MIN }
  const [u] = meetingsForRecording(rec, [sinCerrar])
  revisar(!!u && u.offsetMs === 5 * MIN, 'reunión sin cerrar: su última línea es el fin y se une')
  revisar(!isMeetingClosed(sinCerrar, at(16, 47)) && isMeetingClosed(sinCerrar, at(16, 52)), 'sin cerrar: sigue abierta 2 min después de su última línea y se da por terminada a los 7 min')
  const vacia: MeetingSpan = { id: 'm7', startedAt: at(16, 5), endedAt: null, lastLineEndMs: null }
  revisar(meetingsForRecording(rec, [vacia]).length === 0, 'reunión sin cerrar y sin líneas: no se une')

  const recCorta: RecordingSpan = { id: 'r3', startAt: at(16, 20), durationMs: 15 * MIN }
  const mejor = bestRecording(m1, [recCorta, rec])
  revisar(mejor?.recordingId === 'r1', 'con dos grabaciones a esa hora gana la que más la cubre')
}

function revisionDeCapitulos() {
  console.log('\n   Revisión de la respuesta del modelo (sin red)')
  const a = normalizeAnalysis({
    sentiment: 'happy',
    chapters: [{ start: '12:00', title: 'B' }, { start: '00:30', title: 'A' }, { start: '12:00', title: 'B otra vez' }, { start: '1:30:00', title: 'Fuera' }],
    summary: 'Resumen', key_points: ['x'], action_items: [{ text: 'tarea', at: '05:10' }],
  }, 40 * MIN)
  const st = a.chapters.map(c => c.startMs)
  revisar(st.join() === [0, 12 * MIN, 40 * MIN - 1000].join() && a.chapters.every((c, i) => c.endMs === (a.chapters[i + 1]?.startMs ?? 40 * MIN)),
    'capítulos en orden, sin repetidos, el primero en 00:00 y el que se salía, dentro del video')
  revisar(a.sentiment === 'neutral' && a.actionItems[0].startMs === 5 * MIN + 10_000, 'sentimiento desconocido → neutral; el pendiente guarda su tiempo')
  revisar(parseClock('1:02:03') === 3_723_000 && parseClock('[07:05]') === 425_000 && parseClock('x') === null, 'tiempos h:mm:ss, [mm:ss] y basura')
  let lanza = false
  try { normalizeAnalysis({ chapters: [], summary: '' }, MIN) } catch { lanza = true }
  revisar(lanza, 'una respuesta sin capítulos ni resumen se rechaza (pasa al respaldo)')
  revisar(meetingLanguage([{ startMs: 0, speaker: null, text: 'a', language: 'en-US' }, { startMs: 0, speaker: null, text: 'b', language: 'en' }, { startMs: 0, speaker: null, text: 'c', language: 'es' }, { startMs: 0, speaker: null, text: 'd', language: 'und' }]) === 'en',
    'idioma de la reunión: el de la mayoría de las líneas, sin región')
  const pend = pendingLines([
    { id: '1', text: 'hello', language: 'en', translation: null }, { id: '2', text: 'hola', language: 'es', translation: null },
    { id: '3', text: 'bye', language: 'en', translation: 'adiós' },
  ], 'es')
  revisar(pend.length === 1 && pend[0].id === '1', 'Traducir ahora: solo las que no tienen traducción y no están ya en el idioma de destino')
  const lote = parseBatch('[{"i":1,"t":"dos"},{"i":0,"t":"uno"}]', 2)
  let incompleto = false
  try { parseBatch('[{"i":0,"t":"uno"}]', 2) } catch { incompleto = true }
  revisar(lote.get(0) === 'uno' && lote.get(1) === 'dos' && incompleto, 'lote de traducción: se acomoda por número y uno incompleto se rechaza')
}

// ── Reuniones inventadas ─────────────────────────────────────────────────────────────────────────────────────────────
interface Inventada { lang: 'es' | 'en'; minutos: number; dato: string; lineas: { startMs: number; endMs: number; speaker: 'me' | 'meeting'; text: string }[] }

const TEMAS = {
  es: [
    ['la interfaz de pedidos con el almacén', ['el IDoc ORDERS05 del pedido {n} se quedó en estado 51', 'revisamos el perfil de interlocutor del almacén', 'la reprocesamos en la BD87 y pasó', 'falta el mapeo del campo de lote en el segmento E1EDP19']],
    ['el BAdI de precios de la orden de venta', ['el BAdI calcula el descuento por volumen para el cliente {n}', 'en calidad el precio salió con dos decimales de más', 'hay que validar la condición ZDV1 en la VK13', 'la especificación funcional pide redondeo comercial']],
    ['las pruebas integrales de facturación', ['la factura {n} no tomó la cuenta de ingresos correcta', 'el usuario clave probó veinte escenarios y fallaron tres', 'la determinación de cuentas en la VKOA está incompleta', 'hay que repetir el escenario de nota de crédito']],
    ['el reporte ALV de entregas pendientes', ['el reporte tarda cuatro minutos con el filtro de la planta {n}', 'proponemos pasar la selección a una vista CDS', 'el usuario quiere exportar a Excel con el formato de siempre', 'agregamos la columna de transportista']],
    ['la migración de datos maestros', ['la carga de clientes de la región {n} dejó registros duplicados', 'usamos la LTMC con la plantilla de la ola dos', 'faltan los datos bancarios de proveedores', 'el negocio valida la muestra el miércoles']],
  ],
  en: [
    ['the warehouse order interface', ['IDoc ORDERS05 for order {n} is stuck in status 51', 'we checked the partner profile for the warehouse', 'we reprocessed it in BD87 and it went through', 'the batch field mapping in segment E1EDP19 is missing']],
    ['the pricing BAdI on sales orders', ['the BAdI calculates the volume discount for customer {n}', 'in QA the price came out with two extra decimals', 'we need to validate condition ZDV1 in VK13', 'the functional spec asks for commercial rounding']],
    ['the billing integration tests', ['invoice {n} did not pick up the right revenue account', 'the key user ran twenty scenarios and three failed', 'account determination in VKOA is incomplete', 'we need to rerun the credit memo scenario']],
    ['the ALV report for open deliveries', ['the report takes four minutes with the filter for plant {n}', 'we suggest moving the selection to a CDS view', 'the user wants the Excel export with the usual layout', 'we are adding the carrier column']],
    ['the master data migration', ['the customer load for region {n} left duplicate records', 'we used LTMC with the wave two template', 'vendor bank data is still missing', 'the business validates the sample on Wednesday']],
  ],
} as const

const CIERRE = {
  es: (d: string) => [`para cerrar: el go-live se mueve al jueves 11 de marzo y el transporte final es ${d}`, `entonces el transporte ${d} es el único que sube a producción`, 'yo preparo el plan de corte y lo mando hoy', 'y el congelamiento de cambios empieza el lunes 8 de marzo'],
  en: (d: string) => [`to wrap up: go-live moves to Thursday March 11 and the final transport is ${d}`, `so transport ${d} is the only one going to production`, 'I will prepare the cutover plan and send it today', 'and the change freeze starts Monday March 8'],
}

function inventar(i: number): Inventada {
  const lang = i % 2 === 0 ? 'es' : 'en'
  const minutos = [52, 67, 46, 70, 58][i % 5]
  const dato = `DEVK9A07${(31 + i * 7).toString().padStart(2, '0')}`
  const temas = TEMAS[lang]
  const lineas: Inventada['lineas'] = []
  const finTemas = (minutos - 10) * MIN
  let t = 20_000, k = 0
  const porTema = finTemas / temas.length
  while (t < finTemas) {
    const [, frases] = temas[Math.min(temas.length - 1, Math.floor(t / porTema))]
    const n = 4500010000 + ((k * 7919) % 9000)
    lineas.push({ startMs: t, endMs: t + 6000, speaker: k % 3 === 0 ? 'me' : 'meeting', text: frases[k % frases.length].replace('{n}', String(n)) })
    t += 8000 + (k % 5) * 1500; k++
  }
  const cierre = CIERRE[lang](dato)
  for (let j = 0; t < (minutos - 0.5) * MIN; j++) {
    lineas.push({ startMs: t, endMs: t + 6000, speaker: j % 2 ? 'me' : 'meeting', text: cierre[j % cierre.length] })
    t += 14_000
  }
  return { lang, minutos, dato, lineas }
}

function urlBase(): URL {
  for (const f of ['.env.local', '.env']) {
    const p = path.join(RAIZ, f)
    if (!fs.existsSync(p)) continue
    const m = fs.readFileSync(p, 'utf8').match(/^DATABASE_URL=["']?([^"'\r\n]+)/m)
    if (m) { const u = new URL(m[1]); u.hostname = u.hostname.replace('-pooler', ''); return u }
  }
  throw new Error('No hay DATABASE_URL en .env.local ni en .env')
}

/** Graba 1 min antes de empezar la reunión y la deja 1 min después de terminar; IA en Vivo guarda sus líneas. */
async function sembrar(db: PrismaClient, userId: string, r: Inventada, base: Date, cerrar: boolean) {
  const inicio = new Date(base.getTime() + MIN)
  const m = await db.meeting.create({ data: { userId, title: `Reunión inventada ${r.dato}`, startedAt: inicio, endedAt: cerrar ? new Date(inicio.getTime() + r.minutos * MIN) : null, status: cerrar ? 'done' : 'active' } })
  await db.transcript.createMany({ data: r.lineas.map(l => ({ meetingId: m.id, startMs: l.startMs, endMs: l.endMs, speaker: l.speaker, text: l.text, language: r.lang })) })
  const rec = await db.recording.create({ data: { userId, title: `Grabación ${r.dato}`, slug: `prueba-${r.dato.toLowerCase()}-${Date.now().toString(36)}`, status: 'ready', recordedAt: base, createdAt: base, durationSecs: (r.minutos + 2) * 60 } })
  return { meetingId: m.id, recordingId: rec.id, durationMs: (r.minutos + 2) * MIN }
}

const FAKE: AnalysisResult = {
  provider: 'prueba', model: 'sin-red', language: 'es',
  analysis: { sentiment: 'neutral', summary: 'Resumen inventado', keyPoints: ['uno'], actionItems: [{ text: 'tarea', assignee: null, dueDateText: null, startMs: 1000 }],
    chapters: [{ title: 'Inicio', startMs: 0, endMs: 10 * MIN, summary: null }, { title: 'Cierre', startMs: 10 * MIN, endMs: 20 * MIN, summary: null }] },
}

async function conBase(db: PrismaClient, userId: string) {
  console.log('\n2. Con la base de desarrollo (esquema temporal)')
  // a) La reunión se cierra primero; la grabación, al terminar, la une.
  const r1 = inventar(2)
  const a = await sembrar(db, userId, r1, at(15, 0), true)
  const unidas = await linkForRecording(db, a.recordingId)
  const m = await db.meeting.findUnique({ where: { id: a.meetingId } })
  revisar(unidas.length === 1 && m?.recordingId === a.recordingId && m.recordingOffsetMs === MIN, 'al terminar la grabación: se une la reunión con desfase 01:00')
  const lineas = await recordingLines(db, a.recordingId, a.durationMs)
  const fila0 = await db.transcript.findFirst({ where: { meetingId: a.meetingId }, orderBy: { startMs: 'asc' } })
  revisar(lineas.length === r1.lineas.length && lineas[0].videoMs === fila0!.startMs + MIN, `Transcript de la grabación = el de la reunión: ${lineas.length}/${r1.lineas.length} líneas, corridas por el desfase`)
  revisar(lineas.every((l, i) => l.videoMs >= 0 && l.videoMs <= a.durationMs && (i === 0 || l.videoMs >= lineas[i - 1].videoMs)), 'todas dentro del video y en orden')
  revisar(await readyToAnalyze(db, a.recordingId), 'grabación lista y reunión cerrada: se puede analizar')
  await saveAnalysis(db, a.recordingId, FAKE)
  await saveAnalysis(db, a.recordingId, FAKE)
  const [ch, su, ai] = await Promise.all([db.chapter.count({ where: { recordingId: a.recordingId } }), db.aiSummary.findMany({ where: { recordingId: a.recordingId } }), db.actionItem.count({ where: { recordingId: a.recordingId } })])
  revisar(ch === 2 && su.length === 1 && ai === 1 && su[0].modelVersion === 'prueba:sin-red', 'guardar dos veces reemplaza (2 capítulos, 1 resumen con su modelo, 1 pendiente)')

  // b) La grabación termina primero; la reunión, al cerrarse, la encuentra.
  const r2 = inventar(3)
  const b = await sembrar(db, userId, r2, at(18, 0), false)
  revisar(!(await readyToAnalyze(db, b.recordingId, new Date(at(18, 0).getTime() + (r2.minutos + 1) * MIN))), 'reunión todavía abierta: no se analiza aún')
  await db.meeting.update({ where: { id: b.meetingId }, data: { endedAt: new Date(at(18, 1).getTime() + r2.minutos * MIN), status: 'done' } })
  const rid = await linkForMeeting(db, b.meetingId)
  revisar(rid === b.recordingId && await readyToAnalyze(db, b.recordingId), 'al cerrar la reunión: encuentra su grabación y ya se puede analizar')
  const otra = await db.recording.create({ data: { userId, title: 'Grabación de otra hora', slug: `prueba-otra-${Date.now().toString(36)}`, status: 'ready', recordedAt: at(21, 0), createdAt: at(21, 0), durationSecs: 600 } })
  revisar((await linkForRecording(db, otra.id)).length === 0, 'una grabación de otra hora no se lleva ninguna reunión')
}

async function analisisReal(db: PrismaClient, userId: string, n: number) {
  console.log(`\n3. Análisis real de ${n} reuniones inventadas`)
  const gemini = process.env.GEMINI_API_KEY ? new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY }) : null
  if (!gemini && !process.env.OPENROUTER_API_KEY) { revisar(false, 'sin GEMINI_API_KEY ni OPENROUTER_API_KEY en el entorno'); return }
  for (let i = 0; i < n; i++) {
    const r = inventar(10 + i)
    const s = await sembrar(db, userId, r, at(8 + i, 0), true)
    await linkForRecording(db, s.recordingId)
    const lineas = await recordingLines(db, s.recordingId, s.durationMs)
    const t0 = Date.now()
    let res: AnalysisResult
    try {
      res = await analyzeLines(lineas.map(l => ({ startMs: l.videoMs, speaker: l.speaker, text: l.text, language: l.language })), s.durationMs, { gemini, openRouterKey: process.env.OPENROUTER_API_KEY })
    } catch (err) { revisar(false, `reunión ${i + 1}: el análisis falló (${err instanceof Error ? err.message.slice(0, 160) : err})`); continue }
    await saveAnalysis(db, s.recordingId, res)
    const ch = await db.chapter.findMany({ where: { recordingId: s.recordingId }, orderBy: { orderIndex: 'asc' } })
    const su = await db.aiSummary.findFirst({ where: { recordingId: s.recordingId } })
    const acciones = await db.actionItem.findMany({ where: { recordingId: s.recordingId } })
    const texto = [su?.summaryText, ...(su?.keyPoints ?? []), ...acciones.map(a => a.text)].join(' ')
    const ultimo = ch[ch.length - 1]
    const pct = ultimo.startMs / s.durationMs
    const nombre = `reunión ${i + 1} (${r.lang}, ${r.minutos} min, ${lineas.length} líneas, ${res.provider}:${res.model}, ${((Date.now() - t0) / 1000).toFixed(1)} s)`
    revisar(pct >= 0.75, `${nombre}: el último capítulo empieza al ${(pct * 100).toFixed(0)} % del video («${ultimo.title}»)`)
    revisar(ch.every((c, j) => c.startMs >= 0 && c.endMs <= s.durationMs && c.startMs < c.endMs && (j === 0 || c.startMs >= ch[j - 1].endMs)), `${nombre}: ${ch.length} capítulos dentro del video y en orden`)
    revisar(texto.includes(r.dato), `${nombre}: el resumen trae el dato del final (${r.dato})`)
    const palabras = (texto.toLowerCase().match(/\b(the|and|to|of|is)\b/g) ?? []).length - (texto.toLowerCase().match(/\b(el|la|de|que|y)\b/g) ?? []).length
    revisar(r.lang === 'en' ? palabras > 0 : palabras < 0, `${nombre}: escrito en el idioma de la reunión (${r.lang})`)
  }
}

async function main() {
  reglaDeUnion()
  revisionDeCapitulos()
  if (!sinRed) {
    const base = urlBase()
    const esquema = `prueba_f3_${Date.now().toString(36)}`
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
      await conBase(db, user.id)
      if (real) await analisisReal(db, user.id, real)
    } finally {
      await db.$disconnect()
      await admin.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${esquema}" CASCADE`).catch(() => {})
      await admin.$disconnect()
      console.log('\nEsquema temporal borrado.')
    }
  }
  console.log(fallas ? `\n${fallas} falla(s)` : '\nTodo en verde')
  process.exitCode = fallas ? 1 : 0
}

main().catch(e => { console.error('ERROR', e instanceof Error ? e.message.replace(/postgres(ql)?:\/\/\S+/g, '<url>') : String(e)); process.exitCode = 1 })
