import { NextResponse } from 'next/server'
import { auth } from '@/lib/auth'
import { prisma } from '@/lib/db'

type RouteParams = { params: Promise<{ id: string }> }

// PRP-006: marca el inicio real de la grabación con el reloj del servidor (la laptop puede ir adelantada o atrasada).
// Solo la primera vez: un reintento no la mueve.
export async function POST(_request: Request, { params }: RouteParams) {
  const session = await auth()
  if (!session?.user?.id) return NextResponse.json({ error: 'No autorizado' }, { status: 401 })
  const { id } = await params
  const r = await prisma.recording.updateMany({
    where: { id, userId: session.user.id, recordedAt: null },
    data: { recordedAt: new Date() },
  })
  return NextResponse.json({ success: true, marked: r.count > 0 })
}
