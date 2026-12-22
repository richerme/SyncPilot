// PRP-006, fase 5: prueba de scripts/link-meetings.cjs.
//   node --import <register.mjs> --experimental-transform-types scripts/test-link-meetings.ts [--sin-red]
//
// 1. Sin red: la regla copiada en el script da lo mismo que src/lib/recordingMeeting.ts en 2,000 casos al azar y en los
//    casos de borde (reunión sin cerrar, que empezó antes de grabar, que no se cruza, justo en el 50 %).
// 2. Base de desarrollo (.env.local, nunca producción) en un esquema temporal: siembra grabaciones y reuniones inventadas,
//    revisa el plan (qué se une y qué no), aplica, revisa que la grabación quede «solo con transcripción» con sus líneas en
//    los tiempos del video, y que una segunda corrida no encuentre nada. Borra el esquema al terminar.
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { execFileSync } from 'node:child_process'
import { PrismaClient } from '@prisma/client'
import { bestRecording, linkOf, recordingLines, type MeetingSpan, type RecordingSpan } from '../src/lib/recordingMeeting'
import { aiStateFor } from '../src/lib/recordingAiState'

const RAIZ = path.join(import.meta.dirname, '..')
const script = createRequire(import.meta.url)('./link-meetings.cjs')
const MIN = 60_000
let fallas = 0
const ok = (cond: boolean, msg: string) => { console.log(`${cond ? 'OK   ' : 'FALLA'} ${msg}`); if (!cond) fallas++ }

function azar(seed: number) {
  return () => { seed = (seed * 1103515245 + 12345) % 2 ** 31; return seed / 2 ** 31 }
}

function igualdadDeRegla() {
  console.log('1. La regla del script = la de la app')
  const r = azar(42)
  const t0 = Date.UTC(2026, 10, 1)
  let distintos = 0
  for (let i = 0; i < 2000; i++) {
    const start = new Date(t0 + Math.floor(r() * 120) * MIN)
    const cerrada = r() < 0.7
    const m: MeetingSpan = { id: `m${i}`, startedAt: start, endedAt: cerrada ? new Date(start.getTime() + Math.floor(r() * 90 + 1) * MIN) : null,
      lastLineEndMs: r() < 0.9 ? Math.floor(r() * 90) * MIN : null }
    const recs: RecordingSpan[] = Array.from({ length: 1 + Math.floor(r() * 3) }, (_, k) => ({
      id: `r${k}`, startAt: new Date(t0 + Math.floor(r() * 150) * MIN), durationMs: Math.floor(r() * 120 + 1) * MIN }))
    const a = JSON.stringify(bestRecording(m, recs)), b = JSON.stringify(script.bestRecording(m, recs))
    const c = JSON.stringify(linkOf(m, recs[0])), d = JSON.stringify(script.linkOf(m, recs[0]))
    if (a !== b || c !== d) distintos++
  }
  ok(distintos === 0, `2,000 casos al azar: ${distintos} distintos`)
  const s = new Date(t0)
  const rec = { id: 'r', startAt: s, durationMs: 60 * MIN }
  const casos: [string, MeetingSpan][] = [
    ['empezó 10 min antes de grabar', { id: 'a', startedAt: new Date(t0 - 10 * MIN), endedAt: new Date(t0 + 40 * MIN), lastLineEndMs: null }],
    ['sin cerrar (usa su última línea)', { id: 'b', startedAt: new Date(t0 + 5 * MIN), endedAt: null, lastLineEndMs: 30 * MIN }],
    ['justo 50 % dentro', { id: 'c', startedAt: new Date(t0 + 50 * MIN), endedAt: new Date(t0 + 70 * MIN), lastLineEndMs: null }],
    ['no se cruza', { id: 'd', startedAt: new Date(t0 + 61 * MIN), endedAt: new Date(t0 + 90 * MIN), lastLineEndMs: null }],
    ['sin fin ni líneas', { id: 'e', startedAt: new Date(t0 + 5 * MIN), endedAt: null, lastLineEndMs: null }],
  ]
  for (const [nombre, m] of casos) ok(JSON.stringify(linkOf(m, rec)) === JSON.stringify(script.linkOf(m, rec)), `borde: ${nombre}`)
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

async function reunion(db: PrismaClient, userId: string, inicio: Date, minutos: number, lineas: number, cerrada = true) {
  const m = await db.meeting.create({ data: { userId, title: 'Reunión inventada', startedAt: inicio, endedAt: cerrada ? new Date(inicio.getTime() + minutos * MIN) : null, status: cerrada ? 'done' : 'active' } })
  if (lineas) await db.transcript.createMany({ data: Array.from({ length: lineas }, (_, i) => ({ meetingId: m.id, startMs: i * 20_000, endMs: i * 20_000 + 6_000, text: `Línea inventada ${i}`, language: 'es' })) })
  return m.id
}

async function grabacion(db: PrismaClient, userId: string, inicio: Date, minutos: number, slug: string) {
  // Grabación vieja: sin recordedAt (la regla usa createdAt).
  return (await db.recording.create({ data: { userId, title: `Grabación ${slug}`, slug: `prueba-f5-${slug}-${Date.now().toString(36)}`, status: 'ready', createdAt: inicio, durationSecs: minutos * 60 } })).id
}

async function conBase(db: PrismaClient) {
  console.log('\n2. Con la base de desarrollo (esquema temporal)')
  const u = (await db.user.create({ data: { email: 'prueba-f5@ejemplo.test' } })).id
  const otro = (await db.user.create({ data: { email: 'otro-f5@ejemplo.test' } })).id
  const t = Date.UTC(2026, 10, 3, 16)
  const at = (h: number, m = 0) => new Date(t + h * 3600_000 + m * MIN)
  const A = await grabacion(db, u, at(0), 62, 'a'); const mA = await reunion(db, u, at(0, 1), 58, 30)
  const B = await grabacion(db, u, at(2), 45, 'b'); const mB = await reunion(db, u, at(2, 3), 40, 20)
  await db.transcript.create({ data: { recordingId: B, startMs: 0, endMs: 30_000, text: 'Audio ya procesado', language: 'es' } })
  await grabacion(db, u, at(4), 30, 'c')
  const D = await grabacion(db, u, at(6), 20, 'd'); await reunion(db, u, at(6, 30), 30, 10)
  await reunion(db, u, at(0, 2), 50, 0)
  await reunion(db, otro, at(0, 1), 58, 15)
  const E = await grabacion(db, u, at(8), 50, 'e'); const mE = await reunion(db, u, at(7, 55), 40, 40, false)

  const p = await script.plan(db)
  type Pareja = { recordingId: string; meetingId: string; offsetMs: number }
  const parejas = new Map<string, Pareja>((p.parejas as Pareja[]).map(x => [x.recordingId, x]))
  ok(p.parejas.length === 2 && parejas.get(A)?.meetingId === mA && parejas.get(E)?.meetingId === mE, `plan: 2 parejas (A y E), salieron ${p.parejas.length}`)
  ok(!parejas.has(B) && p.conDatos === 1, 'plan: B ya procesada no se toca (1 con datos)')
  ok(!parejas.has(D), 'plan: D (la reunión cae fuera en su mayoría) no se une')
  ok(p.sinPareja === 2, `plan: 2 sin datos y sin reunión (C y D), salieron ${p.sinPareja}`)
  ok(parejas.get(E)?.offsetMs === -5 * MIN, 'plan: E empezó 5 min antes de grabar → desfase −300 s')
  ok(!/Reunión inventada|Línea inventada/.test(script.reporte(p)), 'el reporte no lleva títulos ni texto de las reuniones')

  const hechas = await script.aplicar(db, p.parejas)
  ok(hechas === 2, `aplicar: ${hechas} reuniones unidas`)
  const lA = await recordingLines(db, A, 62 * MIN)
  ok(lA.length === 30 && lA[0].videoMs === MIN && lA[29].videoMs === MIN + 29 * 20_000, `A: 30 líneas en los tiempos del video (la 1.ª en ${lA[0]?.videoMs / 1000} s)`)
  ok(await aiStateFor(db, A) === 'transcript' && await aiStateFor(db, E) === 'transcript', 'A y E quedan «solo con transcripción» (botón «Generar capítulos y resumen»)')
  ok(await aiStateFor(db, B) === 'transcript' && (await db.meeting.findUnique({ where: { id: mB } }))?.recordingId === null, 'B y su reunión siguen como estaban')
  const p2 = await script.plan(db)
  ok(p2.parejas.length === 0, `segunda corrida: ${p2.parejas.length} parejas (no repite)`)
}

async function main() {
  igualdadDeRegla()
  if (!process.argv.includes('--sin-red')) {
    const base = urlBase()
    const esquema = `prueba_f5_${Date.now().toString(36)}`
    const urlTemp = new URL(base.toString()); urlTemp.searchParams.set('schema', esquema)
    const admin = new PrismaClient({ datasources: { db: { url: base.toString() } }, log: ['error'] })
    await admin.$executeRawUnsafe(`CREATE SCHEMA "${esquema}"`)
    const db = new PrismaClient({ datasources: { db: { url: urlTemp.toString() } }, log: ['error'] })
    try {
      execFileSync(process.execPath, [path.join(RAIZ, 'scripts', 'migrate.cjs')], {
        env: { ...process.env, DATABASE_URL: urlTemp.toString(), PRISMA_CLI: path.join(RAIZ, 'node_modules', 'prisma', 'build', 'index.js') },
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      await conBase(db)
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
