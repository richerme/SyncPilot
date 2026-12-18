// PRP-006, fase 3: une cada reunión de IA en Vivo con la grabación que corría a la misma hora.
//
// Regla: una reunión se une a la grabación del mismo usuario en la que cae al menos el 50 % de su duración. Las dos
// horas (inicio de la reunión e inicio real de la grabación) las pone el reloj del servidor. Desfase = inicio de la
// reunión menos inicio de la grabación (negativo si la reunión empezó antes de grabar): el tiempo de una línea en el
// video es su startMs + el desfase. Corre al cerrar la reunión y al terminar la grabación; actúa la que llega al último.
// Una reunión sin «Finalizar sesión» usa su última línea como fin.
//
// Lo de arriba son funciones puras (scripts/test-recording-from-meeting.ts las prueba sin red); lo de abajo recibe la
// base como parámetro, así la prueba lo corre contra un esquema temporal.
import type { PrismaClient } from '@prisma/client'

export const MIN_OVERLAP = 0.5
/** Una reunión sin cerrar cuya última línea tiene más de esto se da por terminada (pestaña cerrada). */
export const STALE_MEETING_MS = 5 * 60_000

export interface MeetingSpan {
  id: string
  startedAt: Date
  endedAt: Date | null
  /** endMs de su última línea (relativo al inicio de la reunión); null si no tiene líneas. */
  lastLineEndMs: number | null
}
export interface RecordingSpan { id: string; startAt: Date; durationMs: number }
export interface MeetingLink { meetingId: string; recordingId: string; offsetMs: number; overlap: number }

export function meetingEndAt(m: MeetingSpan): Date | null {
  if (m.endedAt) return m.endedAt
  if (m.lastLineEndMs != null) return new Date(m.startedAt.getTime() + m.lastLineEndMs)
  return null
}

/** Qué fracción de la reunión cae dentro de la grabación (0 a 1). */
export function overlapFraction(m: MeetingSpan, r: RecordingSpan): number {
  const end = meetingEndAt(m)
  if (!end) return 0
  const m0 = m.startedAt.getTime(), m1 = end.getTime()
  if (m1 <= m0) return 0
  const r0 = r.startAt.getTime(), r1 = r0 + r.durationMs
  return Math.max(0, Math.min(m1, r1) - Math.max(m0, r0)) / (m1 - m0)
}

export function linkOf(m: MeetingSpan, r: RecordingSpan): MeetingLink | null {
  const overlap = overlapFraction(m, r)
  if (overlap < MIN_OVERLAP) return null
  return { meetingId: m.id, recordingId: r.id, offsetMs: m.startedAt.getTime() - r.startAt.getTime(), overlap }
}

/** Las reuniones que se unen a una grabación (puede haber varias seguidas). */
export function meetingsForRecording(r: RecordingSpan, meetings: MeetingSpan[]): MeetingLink[] {
  return meetings.map(m => linkOf(m, r)).filter((l): l is MeetingLink => l !== null)
}

/** La grabación que más cubre a una reunión, si alguna pasa la regla. */
export function bestRecording(m: MeetingSpan, recordings: RecordingSpan[]): MeetingLink | null {
  let best: MeetingLink | null = null
  for (const r of recordings) {
    const l = linkOf(m, r)
    if (l && (!best || l.overlap > best.overlap)) best = l
  }
  return best
}

/** ¿La reunión ya terminó? Cerrada con «Finalizar sesión», o abandonada (última línea vieja). */
export function isMeetingClosed(m: MeetingSpan, now: Date): boolean {
  if (m.endedAt) return true
  const end = meetingEndAt(m)
  return end !== null && now.getTime() - end.getTime() > STALE_MEETING_MS
}

export interface LiveRow {
  id: string; meetingId: string | null; startMs: number; endMs: number; speaker: string | null; text: string
  language: string; translation: string | null; translationLang: string | null
}
export interface VideoLine extends LiveRow { videoMs: number; videoEndMs: number }

/** Lleva las líneas de las reuniones a los tiempos del video (dentro del video y en orden). */
export function toVideoLines(rows: LiveRow[], offsets: Map<string, number>, durationMs: number): VideoLine[] {
  const max = Math.max(0, durationMs)
  const clamp = (ms: number) => Math.max(0, Math.min(ms, max))
  return rows
    .filter(r => r.meetingId && offsets.has(r.meetingId))
    .map(r => {
      const off = offsets.get(r.meetingId!)!
      return { ...r, videoMs: clamp(r.startMs + off), videoEndMs: clamp(r.endMs + off) }
    })
    .sort((a, b) => a.videoMs - b.videoMs || a.startMs - b.startMs)
}

// ── Con la base ──────────────────────────────────────────────────────────────────────────────────────────────────

type Db = Pick<PrismaClient, 'meeting' | 'recording' | 'transcript'>

/** Inicio real de la grabación: recordedAt (lo marca el MediaRecorder al arrancar); en las viejas, createdAt. */
function recordingSpan(r: { id: string; recordedAt: Date | null; createdAt: Date; durationSecs: number | null }): RecordingSpan | null {
  if (!r.durationSecs) return null
  return { id: r.id, startAt: r.recordedAt ?? r.createdAt, durationMs: r.durationSecs * 1000 }
}

type MeetingRow = { id: string; startedAt: Date; endedAt: Date | null }

/** Agrega a cada reunión el fin de su última línea (para las que no se cerraron). */
async function withLastLine(db: Db, meetings: MeetingRow[]): Promise<MeetingSpan[]> {
  if (!meetings.length) return []
  const last = await db.transcript.groupBy({ by: ['meetingId'], where: { meetingId: { in: meetings.map(m => m.id) } }, _max: { endMs: true } })
  const lastBy = new Map(last.map(l => [l.meetingId, l._max.endMs]))
  return meetings.map(m => ({ ...m, lastLineEndMs: lastBy.get(m.id) ?? null }))
}

const WINDOW_MS = 12 * 3600_000

/** Al terminar la grabación: une las reuniones que caen en ella. Devuelve los ids unidos. */
export async function linkForRecording(db: Db, recordingId: string): Promise<string[]> {
  const rec = await db.recording.findUnique({ where: { id: recordingId }, select: { id: true, userId: true, recordedAt: true, createdAt: true, durationSecs: true } })
  const span = rec && recordingSpan(rec)
  if (!rec || !span) return []
  const end = new Date(span.startAt.getTime() + span.durationMs)
  const rows = await db.meeting.findMany({
    where: { userId: rec.userId, startedAt: { gte: new Date(span.startAt.getTime() - WINDOW_MS), lte: end } },
    select: { id: true, startedAt: true, endedAt: true },
  })
  const spans = await withLastLine(db, rows)
  const links = meetingsForRecording(span, spans)
  for (const l of links) {
    await db.meeting.updateMany({
      where: { id: l.meetingId, OR: [{ recordingId: null }, { recordingId }] },
      data: { recordingId, recordingOffsetMs: l.offsetMs },
    })
  }
  return links.map(l => l.meetingId)
}

/** Al cerrar la reunión: la une con la grabación (ya terminada) que más la cubre. Devuelve su id. */
export async function linkForMeeting(db: Db, meetingId: string): Promise<string | null> {
  const m = await db.meeting.findUnique({ where: { id: meetingId }, select: { id: true, userId: true, startedAt: true, endedAt: true } })
  if (!m) return null
  const [span] = await withLastLine(db, [m])
  const end = span && meetingEndAt(span)
  if (!span || !end) return null
  const recs = await db.recording.findMany({
    where: { userId: m.userId, status: 'ready', durationSecs: { gt: 0 }, createdAt: { gte: new Date(m.startedAt.getTime() - WINDOW_MS), lte: end } },
    select: { id: true, recordedAt: true, createdAt: true, durationSecs: true },
  })
  const best = bestRecording(span, recs.map(recordingSpan).filter((r): r is RecordingSpan => r !== null))
  if (!best) return null
  await db.meeting.update({ where: { id: meetingId }, data: { recordingId: best.recordingId, recordingOffsetMs: best.offsetMs } })
  return best.recordingId
}

const LINE_SELECT = {
  id: true, meetingId: true, startMs: true, endMs: true, speaker: true, text: true,
  language: true, translation: true, translationLang: true,
} as const

/** Las líneas de las reuniones unidas a la grabación, con los tiempos del video. */
export async function recordingLines(db: Db, recordingId: string, durationMs: number): Promise<VideoLine[]> {
  const meetings = await db.meeting.findMany({ where: { recordingId }, select: { id: true, recordingOffsetMs: true } })
  if (!meetings.length) return []
  const offsets = new Map(meetings.map(m => [m.id, m.recordingOffsetMs ?? 0]))
  const rows = await db.transcript.findMany({ where: { meetingId: { in: [...offsets.keys()] } }, orderBy: { startMs: 'asc' }, select: LINE_SELECT })
  return toVideoLines(rows, offsets, durationMs)
}

/** ¿Ya se puede analizar? La grabación lista y todas sus reuniones terminadas. */
export async function readyToAnalyze(db: Db, recordingId: string, now = new Date()): Promise<boolean> {
  const rec = await db.recording.findUnique({ where: { id: recordingId }, select: { status: true, durationSecs: true } })
  if (rec?.status !== 'ready' || !rec.durationSecs) return false
  const meetings = await db.meeting.findMany({ where: { recordingId }, select: { id: true, startedAt: true, endedAt: true } })
  if (!meetings.length) return false
  const spans = await withLastLine(db, meetings)
  return spans.every(m => isMeetingClosed(m, now))
}
