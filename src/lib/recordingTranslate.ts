// PRP-006, fase 3 (decisión 2a): «Traducir ahora» en la pestaña Traducciones, para las reuniones que no tenían la
// traducción activa (o las líneas que quedaron sin traducir). Gemini Flash-Lite (GEMINI_MODELS.translate, en el
// catálogo público el 18 dic 2026), en lotes de 40 líneas con su número, 3 lotes a la vez. Solo cuando se pide.
// Si Gemini falla, se dice: no se cambia a otro modelo en silencio. Lo que ya se tradujo queda guardado.
import { z } from 'zod'
import type { GoogleGenAI } from '@google/genai'
import type { PrismaClient } from '@prisma/client'
import { GEMINI_MODELS } from './geminiModels'

export const BATCH = 40
const PARALLEL = 3
const LANG_NAMES: Record<string, string> = {
  es: 'Spanish', en: 'English', fr: 'French', pt: 'Portuguese', de: 'German', it: 'Italian', ja: 'Japanese', zh: 'Chinese', ko: 'Korean',
}
export const TARGETS = Object.keys(LANG_NAMES) as [string, ...string[]]

const baseLang = (l: string | null | undefined) => (l ?? '').toLowerCase().split(/[-_]/)[0]

export interface PendingLine { id: string; text: string; language: string }

/** Las líneas que hay que traducir: sin traducción y en otro idioma que el destino. */
export function pendingLines(rows: { id: string; text: string; language: string; translation: string | null }[], target: string): PendingLine[] {
  return rows.filter(r => !r.translation && baseLang(r.language) !== target)
}

const instructions = (target: string) =>
  `You translate lines of a work meeting into ${LANG_NAMES[target] ?? 'Spanish'}. The input is a JSON array of {"i": number, "t": text}. `
  + 'Return ONLY a JSON array with the same "i" values: [{"i": number, "t": translation}]. One item per input item, same order. '
  + 'Keep SAP terms, transaction codes, object and table names, and product names exactly as written. '
  + 'If a line is already in the target language, return it unchanged.'

const OutSchema = z.array(z.object({ i: z.number().int(), t: z.string() }))

/** Convierte la respuesta en {índice → traducción}; lanza si no trae todas las líneas del lote. */
export function parseBatch(text: string, size: number): Map<number, string> {
  const m = text.match(/\[[\s\S]*\]/)
  const out = OutSchema.parse(JSON.parse(m ? m[0] : text))
  const map = new Map(out.filter(o => o.i >= 0 && o.i < size && o.t.trim()).map(o => [o.i, o.t.trim()]))
  if (map.size < size) throw new Error(`El modelo devolvió ${map.size} de ${size} líneas`)
  return map
}

type Db = Pick<PrismaClient, 'transcript' | '$transaction'>

export interface TranslateResult { translated: number; pending: number; error: string | null }

/** Traduce y guarda; devuelve cuántas quedaron y, si algo falló, por qué. */
export async function translateLines(db: Db, ai: GoogleGenAI, lines: PendingLine[], target: string): Promise<TranslateResult> {
  const batches: PendingLine[][] = []
  for (let i = 0; i < lines.length; i += BATCH) batches.push(lines.slice(i, i + BATCH))
  let translated = 0
  let error: string | null = null
  let next = 0
  async function worker() {
    while (!error && next < batches.length) {
      const batch = batches[next++]
      try {
        const r = await ai.models.generateContent({
          model: GEMINI_MODELS.translate,
          contents: [{ role: 'user', parts: [{ text: JSON.stringify(batch.map((l, i) => ({ i, t: l.text }))) }] }],
          config: { systemInstruction: instructions(target), temperature: 0.1, maxOutputTokens: 8192, responseMimeType: 'application/json' },
        })
        const map = parseBatch(r.text ?? '', batch.length)
        await db.$transaction(batch.map((l, i) => db.transcript.update({ where: { id: l.id }, data: { translation: map.get(i)!, translationLang: target } })))
        translated += batch.length
      } catch (err) {
        error = err instanceof Error ? err.message.slice(0, 200) : String(err)
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(PARALLEL, batches.length) }, worker))
  return { translated, pending: lines.length - translated, error }
}
