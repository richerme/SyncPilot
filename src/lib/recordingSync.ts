// PRP-006, fase 3 (decisión 3a): al cerrar la reunión y al terminar la grabación, la que llegue al último une las dos
// y genera Capítulos y Resumen IA de toda la reunión, sin que el usuario pulse nada. Corre después de responder
// (after() en las rutas). Una sola corrida por grabación a la vez; si la grabación ya tiene su transcripción del audio
// («Procesar con IA») o ya tiene resumen, no se vuelve a gastar.
import { prisma } from '@/lib/db'
import { getGenAI } from '@/lib/openrouter'
import { linkForMeeting, linkForRecording, readyToAnalyze, recordingLines } from '@/lib/recordingMeeting'
import { analyzeLines, saveAnalysis } from '@/lib/recordingAnalysis'

const running = new Map<string, Promise<void>>()

function once(recordingId: string, fn: () => Promise<void>): Promise<void> {
  const prev = running.get(recordingId) ?? Promise.resolve()
  const next = prev.then(fn, fn).finally(() => { if (running.get(recordingId) === next) running.delete(recordingId) })
  running.set(recordingId, next)
  return next
}

async function analyzeIfReady(recordingId: string): Promise<void> {
  if (!(await readyToAnalyze(prisma, recordingId))) return
  const rec = await prisma.recording.findUnique({
    where: { id: recordingId },
    select: { durationSecs: true, _count: { select: { transcripts: true, aiSummaries: true } } },
  })
  if (!rec?.durationSecs || rec._count.transcripts > 0 || rec._count.aiSummaries > 0) return
  const durationMs = rec.durationSecs * 1000
  const lines = await recordingLines(prisma, recordingId, durationMs)
  if (lines.length < 3) return
  const result = await analyzeLines(
    lines.map(l => ({ startMs: l.videoMs, speaker: l.speaker, text: l.text, language: l.language })),
    durationMs,
    { gemini: getGenAI(), openRouterKey: process.env.OPENROUTER_API_KEY },
  )
  await saveAnalysis(prisma, recordingId, result)
  console.log(`[recordingSync] ${recordingId}: ${result.analysis.chapters.length} capítulos con ${result.provider}:${result.model}`)
}

function logError(where: string, err: unknown) {
  console.error(`[recordingSync] ${where}:`, err instanceof Error ? err.message : String(err))
}

/** Después de «Finalizar sesión» en IA en Vivo. */
export async function syncAfterMeetingClosed(meetingId: string): Promise<void> {
  try {
    const recordingId = await linkForMeeting(prisma, meetingId)
    if (recordingId) await once(recordingId, () => analyzeIfReady(recordingId))
  } catch (err) { logError(`reunión ${meetingId}`, err) }
}

/** Después de que la grabación quedó lista (re-empaquetada). */
export async function syncAfterRecordingCompleted(recordingId: string): Promise<void> {
  try {
    await linkForRecording(prisma, recordingId)
    await once(recordingId, () => analyzeIfReady(recordingId))
  } catch (err) { logError(`grabación ${recordingId}`, err) }
}

/**
 * «Generar capítulos y resumen» (fase 4): analiza lo que la grabación ya tiene, sin re-transcribir. Usa la transcripción
 * del audio si la hay y, si no, la de sus reuniones de IA en Vivo (aunque una reunión haya quedado sin cerrar).
 * Comparte la fila de espera de la grabación con el análisis automático, así nunca corren los dos a la vez.
 */
export async function analyzeExisting(recordingId: string): Promise<{ chapters: number; model: string }> {
  let out = null as { chapters: number; model: string } | null
  await once(recordingId, async () => {
    const rec = await prisma.recording.findUnique({
      where: { id: recordingId },
      select: { durationSecs: true, transcripts: { orderBy: { startMs: 'asc' }, select: { startMs: true, speaker: true, text: true, language: true } } },
    })
    if (!rec) throw new Error('Grabación no encontrada')
    const durationMs = (rec.durationSecs ?? 0) * 1000
    const lines = rec.transcripts.length
      ? rec.transcripts
      : (await recordingLines(prisma, recordingId, durationMs || 24 * 3600_000))
          .map(l => ({ startMs: l.videoMs, speaker: l.speaker, text: l.text, language: l.language }))
    if (lines.length < 3) throw new Error('La grabación no tiene transcripción suficiente para analizar')
    const lastMs = lines[lines.length - 1].startMs + 30_000
    const result = await analyzeLines(lines, durationMs || lastMs, { gemini: getGenAI(), openRouterKey: process.env.OPENROUTER_API_KEY })
    await saveAnalysis(prisma, recordingId, result)
    out = { chapters: result.analysis.chapters.length, model: `${result.provider}:${result.model}` }
  })
  if (!out) throw new Error('El análisis no terminó')
  return out
}
