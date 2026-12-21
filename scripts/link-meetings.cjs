// PRP-006, fase 5 (decisión 1a): une las grabaciones de antes con su reunión de IA en Vivo, con la misma regla que la
// app (src/lib/recordingMeeting.ts: la reunión cae al menos 50 % dentro de la grabación, mismo usuario, desfase con las
// horas del servidor). Solo toca grabaciones SIN datos de IA (ni transcripción del audio, ni resumen, ni reunión unida)
// y reuniones que no están unidas a nada. Las que ya procesaste con «Procesar con IA» no se tocan.
//
// Corre dentro del contenedor (como remux-recordings.cjs):
//   node /app/scripts/link-meetings.cjs --simular   → reporte, no escribe nada (por omisión)
//   node /app/scripts/link-meetings.cjs --aplicar   → une las parejas del reporte (con el OK del usuario)
// Después de --aplicar, cada grabación unida queda «solo con transcripción» y Mis Grabaciones le ofrece «Generar
// capítulos y resumen» (fase 4), que corre el mismo análisis que las reuniones nuevas.
//
// El reporte no lleva títulos ni texto de las reuniones: solo fechas, duraciones, cuánto se cruzan, desfase y conteos.
// La regla está copiada de recordingMeeting.ts (el contenedor no trae src/); scripts/test-link-meetings.ts compara las dos.
const { PrismaClient } = require('@prisma/client')

const MIN_OVERLAP = 0.5
const USD_POR_HORA = 0.05 // estimado del PRP-006 (Costos): capítulos y resumen de 1 h de reunión

function meetingEndAt(m) {
  if (m.endedAt) return m.endedAt
  if (m.lastLineEndMs != null) return new Date(m.startedAt.getTime() + m.lastLineEndMs)
  return null
}

function overlapFraction(m, r) {
  const end = meetingEndAt(m)
  if (!end) return 0
  const m0 = m.startedAt.getTime(), m1 = end.getTime()
  if (m1 <= m0) return 0
  const r0 = r.startAt.getTime(), r1 = r0 + r.durationMs
  return Math.max(0, Math.min(m1, r1) - Math.max(m0, r0)) / (m1 - m0)
}

function linkOf(m, r) {
  const overlap = overlapFraction(m, r)
  if (overlap < MIN_OVERLAP) return null
  return { meetingId: m.id, recordingId: r.id, offsetMs: m.startedAt.getTime() - r.startAt.getTime(), overlap }
}

function bestRecording(m, recordings) {
  let best = null
  for (const r of recordings) {
    const l = linkOf(m, r)
    if (l && (!best || l.overlap > best.overlap)) best = l
  }
  return best
}

/** Lee lo necesario (sin textos) y arma las parejas. */
async function plan(db) {
  const recs = await db.recording.findMany({
    where: { status: 'ready', durationSecs: { gt: 0 } },
    select: { id: true, userId: true, recordedAt: true, createdAt: true, durationSecs: true,
      _count: { select: { transcripts: true, aiSummaries: true, meetings: true } } },
  })
  const meetings = await db.meeting.findMany({ where: { recordingId: null }, select: { id: true, userId: true, startedAt: true, endedAt: true } })
  const last = await db.transcript.groupBy({ by: ['meetingId'], where: { meetingId: { in: meetings.map(m => m.id) } }, _max: { endMs: true }, _count: { _all: true } })
  const lineas = new Map(last.map(l => [l.meetingId, l]))
  const spansPorUsuario = new Map()
  for (const r of recs) {
    const span = { id: r.id, startAt: r.recordedAt || r.createdAt, durationMs: r.durationSecs * 1000,
      libre: r._count.transcripts === 0 && r._count.aiSummaries === 0 && r._count.meetings === 0 }
    if (!spansPorUsuario.has(r.userId)) spansPorUsuario.set(r.userId, [])
    spansPorUsuario.get(r.userId).push(span)
  }
  const parejas = [], conDatos = []
  for (const m of meetings) {
    const l = lineas.get(m.id)
    if (!l || !l._count._all) continue // una reunión sin líneas no aporta nada
    const span = { ...m, lastLineEndMs: l._max.endMs }
    const best = bestRecording(span, spansPorUsuario.get(m.userId) || [])
    if (!best) continue
    const rec = spansPorUsuario.get(m.userId).find(r => r.id === best.recordingId)
    const fila = { ...best, lines: l._count._all, meetingMs: meetingEndAt(span).getTime() - m.startedAt.getTime(), rec }
    if (rec.libre) parejas.push(fila); else conDatos.push(fila)
  }
  const unidas = new Set(parejas.map(p => p.recordingId))
  const sinPareja = recs.filter(r => r._count.transcripts === 0 && r._count.aiSummaries === 0 && r._count.meetings === 0 && !unidas.has(r.id)).length
  return { parejas: parejas.sort((a, b) => a.rec.startAt - b.rec.startAt), conDatos: conDatos.length, sinPareja, grabaciones: recs.length }
}

const fecha = d => new Intl.DateTimeFormat('es-MX', { timeZone: 'America/Mexico_City', dateStyle: 'short', timeStyle: 'short' }).format(d)
const min = ms => (ms / 60_000).toFixed(0)

function reporte(p) {
  const horas = p.parejas.reduce((s, x) => s + x.meetingMs, 0) / 3600_000
  const filas = p.parejas.map(x =>
    `${fecha(x.rec.startAt).padEnd(18)} grabación ${min(x.rec.durationMs).padStart(3)} min · reunión ${min(x.meetingMs).padStart(3)} min · ` +
    `se cruza ${(x.overlap * 100).toFixed(0).padStart(3)} % · desfase ${(x.offsetMs / 1000).toFixed(0).padStart(6)} s · ${String(x.lines).padStart(4)} líneas · ` +
    `${x.recordingId.slice(-6)}`)
  return [
    `Grabaciones listas: ${p.grabaciones}. Parejas nuevas (grabación sin datos + reunión sin unir): ${p.parejas.length}.`,
    ...filas,
    `Reuniones cuya grabación ya tiene datos (no se tocan): ${p.conDatos}. Grabaciones sin datos y sin reunión que les toque: ${p.sinPareja}.`,
    `Horas de reunión: ${horas.toFixed(1)} h · capítulos y resumen de todas, estimado: ~${(horas * USD_POR_HORA).toFixed(2)} USD (solo al pulsar «Generar capítulos y resumen» en cada una).`,
  ].join('\n')
}

async function aplicar(db, parejas) {
  let hechas = 0
  for (const x of parejas) {
    const r = await db.meeting.updateMany({ where: { id: x.meetingId, recordingId: null }, data: { recordingId: x.recordingId, recordingOffsetMs: x.offsetMs } })
    hechas += r.count
  }
  return hechas
}

async function main() {
  const db = new PrismaClient()
  try {
    const p = await plan(db)
    console.log(reporte(p))
    if (process.argv.includes('--aplicar')) console.log(`\nUnidas: ${await aplicar(db, p.parejas)} reuniones.`)
    else console.log('\nSimulación: no se escribió nada. Para unirlas: --aplicar (con el OK del usuario).')
  } finally {
    await db.$disconnect()
  }
}

module.exports = { meetingEndAt, overlapFraction, linkOf, bestRecording, plan, reporte, aplicar }
if (require.main === module || process.argv[1] === '-') {
  main().catch(e => { console.error('ERROR', e instanceof Error ? e.message.replace(/postgres(ql)?:\/\/\S+/g, '<url>') : String(e)); process.exitCode = 1 })
}
