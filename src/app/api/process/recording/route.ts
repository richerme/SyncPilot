import { NextResponse } from 'next/server'
import { auth } from '@/lib/auth'
import { prisma } from '@/lib/db'
import { getGenAI, transcribe } from '@/lib/openrouter'
import { analyzeLines, saveAnalysis } from '@/lib/recordingAnalysis'
import { aiStateFor } from '@/lib/recordingAiState'
import { analyzeExisting } from '@/lib/recordingSync'
import { z } from 'zod'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdir, unlink } from 'node:fs/promises'
import { existsSync } from 'node:fs'

export const maxDuration = 300

// execFile (NO exec): los argumentos van directo a ffmpeg sin pasar por un shell,
// asi un videoPath con metacaracteres se trata como nombre de archivo literal.
// Nunca usar exec()/shell con rutas derivadas de datos del usuario (RCE).
const execFileAsync = promisify(execFile)

// PRP-006, fase 4: mode «audio» transcribe el audio (lo de siempre); «analysis» solo genera capítulos y resumen con la
// transcripción que ya existe. force = «Volver a procesar desde el audio» (confirmado en el menú, decisión 5a).
const RequestSchema = z.object({
  recording_id: z.string().min(1),
  mode: z.enum(['audio', 'analysis']).default('audio'),
  force: z.boolean().default(false),
})

const SILENCE_PATTERNS = ['[SILENCIO]', '[SILENCE]', '[NO SPEECH]', '[NO AUDIO]', '[INAUDIBLE]']

async function extractAudioChunks(videoPath: string, tmpDir: string): Promise<string[]> {
  await mkdir(tmpDir, { recursive: true })

  const chunkDuration = 30
  const outputPattern = path.join(tmpDir, 'chunk-%03d.webm')

  await execFileAsync('ffmpeg', [
    '-i', videoPath,
    '-vn', '-acodec', 'libopus', '-ar', '16000', '-ac', '1',
    '-f', 'segment', '-segment_time', String(chunkDuration),
    outputPattern, '-y',
  ])

  const chunks: string[] = []
  let i = 0
  while (true) {
    const chunkPath = path.join(tmpDir, `chunk-${String(i).padStart(3, '0')}.webm`)
    if (!existsSync(chunkPath)) break
    chunks.push(chunkPath)
    i++
  }
  return chunks
}

/** «Generar capítulos y resumen»: sin re-transcribir. */
async function analyzeOnly(recordingId: string, state: Awaited<ReturnType<typeof aiStateFor>>, force: boolean) {
  if (state === 'none') {
    return NextResponse.json({ error: 'Esta grabación no tiene transcripción: usa «Procesar con IA»', state }, { status: 400 })
  }
  if (state === 'ready' && !force) return NextResponse.json({ error: 'Esta grabación ya tiene sus datos de IA', state }, { status: 409 })
  try {
    const r = await analyzeExisting(recordingId)
    return NextResponse.json({ success: true, state: 'ready', stats: { chapters: r.chapters } })
  } catch (err) {
    console.error('[process/recording] análisis:', err instanceof Error ? err.message : err)
    return NextResponse.json({ error: 'No se pudieron generar los capítulos y el resumen. Vuelve a intentar.', state }, { status: 502 })
  }
}

export async function POST(request: Request) {
  const session = await auth()
  if (!session?.user?.id) return NextResponse.json({ error: 'No autorizado' }, { status: 401 })

  const body = await request.json().catch(() => ({}))
  const parsed = RequestSchema.safeParse(body)
  if (!parsed.success) return NextResponse.json({ error: 'recording_id requerido' }, { status: 400 })

  const { recording_id: recordingId, mode, force } = parsed.data
  const uploadDir = process.env.UPLOAD_DIR ?? path.join(process.cwd(), 'uploads')

  const recording = await prisma.recording.findFirst({
    where: { id: recordingId, userId: session.user.id },
    select: { id: true, title: true, storagePath: true, status: true, durationSecs: true },
  })

  if (!recording) return NextResponse.json({ error: 'Grabación no encontrada' }, { status: 404 })

  // Fase 4: no se vuelve a gastar en lo que ya existe. 409 = ya hay datos; el cliente pone el botón en su estado.
  const state = await aiStateFor(prisma, recordingId)
  if (mode === 'analysis') return analyzeOnly(recordingId, state, force)
  if (state !== 'none' && !force) {
    return NextResponse.json({
      error: state === 'ready' ? 'Esta grabación ya tiene sus datos de IA' : 'Esta grabación ya tiene transcripción: genera solo los capítulos y el resumen',
      state,
    }, { status: 409 })
  }
  if (!recording.storagePath) return NextResponse.json({ error: 'El video aún no se ha subido' }, { status: 400 })

  const videoPath = path.join(uploadDir, recording.storagePath)
  const tmpDir = path.join(uploadDir, session.user.id, recordingId, 'tmp')

  // El archivo puede no existir (p. ej. subido antes de montar el volumen
  // persistente). Mejor un error claro que un 500 críptico de ffmpeg.
  if (!existsSync(videoPath)) {
    await prisma.recording.update({ where: { id: recordingId }, data: { status: 'error' } }).catch(() => {})
    return NextResponse.json(
      { error: 'El archivo de video ya no está disponible en el servidor. Vuelve a subir la grabación.' },
      { status: 410 }
    )
  }

  await prisma.recording.update({ where: { id: recordingId }, data: { status: 'processing' } })

  try {
    // 1. Limpiar datos anteriores
    await Promise.all([
      prisma.transcript.deleteMany({ where: { recordingId } }),
      prisma.chapter.deleteMany({ where: { recordingId } }),
      prisma.aiSummary.deleteMany({ where: { recordingId } }),
      prisma.actionItem.deleteMany({ where: { recordingId } }),
    ])

    let fullTranscript = ''

    // 2. Intentar extraer audio con ffmpeg y transcribir por chunks
    let transcriptSegments: Array<{ startMs: number; endMs: number; text: string }> = []

    try {
      const chunks = await extractAudioChunks(videoPath, tmpDir)

      for (let i = 0; i < chunks.length; i++) {
        const chunkPath = chunks[i]
        const buffer = await readFile(chunkPath)
        const base64 = buffer.toString('base64')

        const text = await transcribe(base64, 'audio/webm')
        const issilence = !text || text.length < 2 || SILENCE_PATTERNS.some(p => text.toUpperCase().includes(p))

        if (!issilence) {
          const startMs = i * 30 * 1000
          const endMs = (i + 1) * 30 * 1000
          transcriptSegments.push({ startMs, endMs, text })
          fullTranscript += text + ' '
        }

        await unlink(chunkPath).catch(() => {})
      }
    } catch (ffmpegErr) {
      console.warn('[process/recording] ffmpeg not available, using fallback:', ffmpegErr)
      // Fallback: leer el archivo completo como audio (puede fallar con archivos grandes)
      const buffer = await readFile(videoPath)
      const base64 = buffer.toString('base64')
      const text = await transcribe(base64, 'video/webm')
      if (text && text.length > 2) {
        transcriptSegments = [{ startMs: 0, endMs: 60000, text }]
        fullTranscript = text
      }
    }

    // 3. Guardar transcripción en BD
    if (transcriptSegments.length > 0) {
      await prisma.transcript.createMany({
        data: transcriptSegments.map(s => ({
          recordingId, startMs: s.startMs, endMs: s.endMs,
          text: s.text, language: 'es', confidence: 0.9,
        })),
      })
    }

    // 4. Analizar con IA (PRP-006): toda la transcripción con sus tiempos, ya no los primeros 6,000 caracteres.
    if (fullTranscript.trim().length > 10) {
      const totalMs = transcriptSegments.length > 0
        ? transcriptSegments[transcriptSegments.length - 1].endMs
        : 60000
      const durationMs = recording.durationSecs ? recording.durationSecs * 1000 : totalMs
      try {
        const result = await analyzeLines(
          transcriptSegments.map(t => ({ startMs: t.startMs, speaker: null, text: t.text })),
          durationMs,
          { gemini: getGenAI(), openRouterKey: process.env.OPENROUTER_API_KEY },
        )
        await saveAnalysis(prisma, recordingId, result)
      } catch (err) {
        // Sin análisis la transcripción sirve igual y la grabación queda «solo con transcripción» (fase 4: el botón
        // ofrece generar capítulos y resumen sin re-transcribir). El motivo queda en el log, sin texto de la reunión.
        console.error('[process/recording] análisis:', err instanceof Error ? err.message : err)
      }
    }

    await prisma.recording.update({ where: { id: recordingId }, data: { status: 'ready' } })

    return NextResponse.json({
      success: true,
      state: await aiStateFor(prisma, recordingId),
      stats: { transcript_segments: transcriptSegments.length, language: 'es' },
    })

  } catch (err) {
    console.error('[process/recording]', err)
    await prisma.recording.update({ where: { id: recordingId }, data: { status: 'error' } }).catch(() => {})
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Error al procesar el video' },
      { status: 500 }
    )
  }
}
