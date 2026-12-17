import { NextResponse } from 'next/server'
import { auth } from '@/lib/auth'
import { prisma } from '@/lib/db'
import { TranslationBatchSchema, saveTranslationBatch } from '@/lib/liveTranscript'

type RouteParams = { params: Promise<{ id: string }> }

/**
 * PRP-006, fase 2: lote de traducciones finales de IA en Vivo (cada ~5 s, al terminar y con keepalive si la pestaña
 * se cierra). Solo toca líneas de esta reunión del usuario. Se acepta también con la reunión ya cerrada: la
 * traducción de las últimas líneas puede llegar unos segundos después.
 */
export async function PATCH(request: Request, { params }: RouteParams) {
  const session = await auth()
  if (!session?.user?.id) return NextResponse.json({ error: 'No autorizado' }, { status: 401 })

  const { id: meetingId } = await params
  const meeting = await prisma.meeting.findFirst({ where: { id: meetingId, userId: session.user.id }, select: { id: true } })
  if (!meeting) return NextResponse.json({ error: 'No encontrado' }, { status: 404 })

  const body = await request.json().catch(() => ({}))
  const parsed = TranslationBatchSchema.safeParse(body)
  if (!parsed.success) return NextResponse.json({ error: 'Datos inválidos' }, { status: 400 })

  const saved = await saveTranslationBatch(prisma, meetingId, parsed.data.items)
  return NextResponse.json({ saved })
}
