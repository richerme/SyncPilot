import { auth } from '@/lib/auth'
import { redirect } from 'next/navigation'
import { prisma } from '@/lib/db'
import { aiStates } from '@/lib/recordingAiState'
import RecordingsClient from './RecordingsClient'

export default async function RecordingsPage() {
  const session = await auth()
  if (!session?.user?.id) redirect('/login')

  const recordings = await prisma.recording.findMany({
    where: { userId: session.user.id },
    orderBy: { createdAt: 'desc' },
    take: 50,
    select: {
      id: true, title: true, slug: true, status: true,
      durationSecs: true, fileSizeBytes: true, isPublic: true,
      viewCount: true, createdAt: true,
    },
  })

  // PRP-006, fase 4: qué datos de IA tiene cada grabación (decide el botón «Procesar con IA»).
  const states = await aiStates(prisma, recordings.map(r => r.id))
  const serialized = recordings.map(r => ({
    ...r,
    aiState: states.get(r.id) ?? 'none',
    fileSizeBytes: r.fileSizeBytes ? Number(r.fileSizeBytes) : null,
    createdAt: r.createdAt.toISOString(),
  }))

  return <RecordingsClient initialRecordings={serialized} />
}
