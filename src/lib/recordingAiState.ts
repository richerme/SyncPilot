// PRP-006, fase 4: qué datos de IA tiene ya una grabación, para que «Procesar con IA» no vuelva a gastar en lo que existe.
//
//   ready      → tiene transcripción y resumen: el botón queda desactivado («Datos de IA listos») y la ruta responde 409.
//   transcript → tiene transcripción pero no resumen (el análisis falló o la reunión quedó sin cerrar): «Generar
//                capítulos y resumen», sin re-transcribir.
//   none       → sin datos: «Procesar con IA» como siempre (transcribe el audio).
//
// La transcripción puede ser la del audio (Transcript con recordingId) o la de IA en Vivo (Transcript de las reuniones
// unidas a la grabación). Lo de arriba es puro; lo de abajo recibe la base como parámetro (pruebas con esquema temporal).
import type { PrismaClient } from '@prisma/client'

export type AiState = 'ready' | 'transcript' | 'none'

export interface AiCounts { audioLines: number; liveLines: number; summaries: number }

export function aiStateOf(c: AiCounts): AiState {
  if (c.audioLines + c.liveLines === 0) return 'none'
  return c.summaries > 0 ? 'ready' : 'transcript'
}

type Db = Pick<PrismaClient, 'recording' | 'meeting'>

/** Estado de IA de varias grabaciones con 2 consultas (Mis Grabaciones). */
export async function aiStates(db: Db, recordingIds: string[]): Promise<Map<string, AiState>> {
  const out = new Map<string, AiState>()
  if (!recordingIds.length) return out
  const [recs, meetings] = await Promise.all([
    db.recording.findMany({
      where: { id: { in: recordingIds } },
      select: { id: true, _count: { select: { transcripts: true, aiSummaries: true } } },
    }),
    db.meeting.findMany({
      where: { recordingId: { in: recordingIds } },
      select: { recordingId: true, _count: { select: { transcripts: true } } },
    }),
  ])
  const live = new Map<string, number>()
  for (const m of meetings) if (m.recordingId) live.set(m.recordingId, (live.get(m.recordingId) ?? 0) + m._count.transcripts)
  for (const r of recs) {
    out.set(r.id, aiStateOf({ audioLines: r._count.transcripts, liveLines: live.get(r.id) ?? 0, summaries: r._count.aiSummaries }))
  }
  return out
}

export async function aiStateFor(db: Db, recordingId: string): Promise<AiState> {
  return (await aiStates(db, [recordingId])).get(recordingId) ?? 'none'
}
