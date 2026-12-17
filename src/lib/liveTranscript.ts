// PRP-006, fase 2: guardar las líneas de IA en Vivo y sus traducciones. Las rutas revisan la sesión y que la reunión
// sea del usuario; aquí solo se escribe, siempre dentro de esa reunión. Sin Next ni auth: la prueba
// (scripts/test-live-persist.ts) lo llama directo contra un esquema temporal.
import { z } from 'zod'
import type { PrismaClient } from '@prisma/client'

// El id lo pone el navegador (crypto.randomUUID): así la traducción que llega después encuentra su línea.
const LineId = z.string().regex(/^[A-Za-z0-9_-]{8,64}$/)
const Lang = z.string().trim().min(1).max(16)

export const LineSchema = z.object({
  id:       LineId.optional(),
  start_ms: z.number().int().min(0),
  end_ms:   z.number().int().min(0),
  text:     z.string().trim().min(1).max(10_000),
  // Idioma real de la frase (antes llegaba 'es' fijo). 'und' si no se supo.
  language: Lang.default('es'),
  // 'me' = Rick (micrófono), 'meeting' = los demás; el Copiloto lee la reunión completa con esto.
  speaker:  z.enum(['me', 'meeting']).nullable().optional(),
})
export type LineInput = z.infer<typeof LineSchema>

export const TranslationBatchSchema = z.object({
  items: z.array(z.object({
    id:               LineId,
    translation:      z.string().max(10_000).nullable(),
    translation_lang: Lang.nullable(),
    // La línea viaja con el lote si el navegador aún no tiene confirmado que se guardó.
    line:             LineSchema.omit({ id: true }).optional(),
  })).min(1).max(300),
})
export type TranslationBatch = z.infer<typeof TranslationBatchSchema>

type Db = Pick<PrismaClient, 'transcript' | '$transaction'>

const lineData = (meetingId: string, l: Omit<LineInput, 'id'>) => ({
  meetingId,
  startMs:  l.start_ms,
  endMs:    l.end_ms,
  text:     l.text,
  language: l.language,
  speaker:  l.speaker ?? null,
})

/** Guarda una línea. Con id, una segunda vez no la duplica ni toca la de otra reunión (skipDuplicates). */
export async function saveLine(db: Db, meetingId: string, line: LineInput): Promise<void> {
  const { id, ...rest } = line
  if (!id) { await db.transcript.create({ data: lineData(meetingId, rest) }); return }
  await db.transcript.createMany({ data: [{ id, ...lineData(meetingId, rest) }], skipDuplicates: true })
}

/**
 * Guarda un lote de traducciones: primero crea las líneas que vienen con él (sin duplicar) y después pone la
 * traducción final de cada una, solo si la línea es de esta reunión. Devuelve los ids que quedaron guardados.
 */
export async function saveTranslationBatch(db: Db, meetingId: string, items: TranslationBatch['items']): Promise<string[]> {
  const nuevas = items.filter(it => it.line).map(it => ({ id: it.id, ...lineData(meetingId, it.line!) }))
  if (nuevas.length) await db.transcript.createMany({ data: nuevas, skipDuplicates: true })
  const results = await db.$transaction(items.map(it => db.transcript.updateMany({
    where: { id: it.id, meetingId },
    data:  { translation: it.translation, translationLang: it.translation === null ? null : it.translation_lang },
  })))
  return items.filter((_, i) => results[i].count > 0).map(it => it.id)
}
