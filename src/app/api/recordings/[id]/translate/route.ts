import { NextResponse } from 'next/server'
import { z } from 'zod'
import { auth } from '@/lib/auth'
import { prisma } from '@/lib/db'
import { getGenAI } from '@/lib/openrouter'
import { TARGETS, pendingLines, translateLines } from '@/lib/recordingTranslate'

export const maxDuration = 300

const Schema = z.object({ target_lang: z.enum(TARGETS) })

type RouteParams = { params: Promise<{ id: string }> }

// PRP-006 (decisión 2a): «Traducir ahora» traduce las líneas de IA en Vivo de esta grabación que no tienen traducción.
export async function POST(request: Request, { params }: RouteParams) {
  const session = await auth()
  if (!session?.user?.id) return NextResponse.json({ error: 'No autorizado' }, { status: 401 })
  const { id } = await params
  const parsed = Schema.safeParse(await request.json().catch(() => ({})))
  if (!parsed.success) return NextResponse.json({ error: 'Idioma no válido' }, { status: 400 })

  const rec = await prisma.recording.findFirst({ where: { id, userId: session.user.id }, select: { id: true } })
  if (!rec) return NextResponse.json({ error: 'No encontrado' }, { status: 404 })

  const meetings = await prisma.meeting.findMany({ where: { recordingId: id }, select: { id: true } })
  if (!meetings.length) return NextResponse.json({ error: 'Esta grabación no viene de una reunión de IA en Vivo' }, { status: 409 })
  const rows = await prisma.transcript.findMany({
    where: { meetingId: { in: meetings.map(m => m.id) } }, orderBy: { startMs: 'asc' },
    select: { id: true, text: true, language: true, translation: true },
  })
  const lines = pendingLines(rows, parsed.data.target_lang)
  if (!lines.length) return NextResponse.json({ translated: 0, pending: 0 })

  const ai = getGenAI()
  if (!ai) return NextResponse.json({ error: 'Falta la llave de Gemini en el servidor' }, { status: 503 })
  const r = await translateLines(prisma, ai, lines, parsed.data.target_lang)
  if (r.error) {
    console.error('[recordings/translate]', r.error)
    return NextResponse.json({ translated: r.translated, pending: r.pending, error: `Se tradujeron ${r.translated} de ${lines.length} líneas; Gemini falló en el resto. Vuelve a intentar.` }, { status: 502 })
  }
  return NextResponse.json(r)
}
