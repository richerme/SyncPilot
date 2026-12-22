// PRP-006, fase 3: Capítulos, Resumen IA y pendientes de TODA la reunión, con los tiempos del video.
//
// Antes «Procesar con IA» leía solo los primeros 6,000 caracteres (unos 10 min de una reunión de 1 h) y sin tiempos:
// los capítulos traían tiempos inventados. Aquí el modelo lee cada línea con su [mm:ss] del video, devuelve el inicio
// de cada capítulo copiado de esas marcas, y se revisa que todo caiga dentro del video y en orden.
// Idioma (decisión 4a): el de la reunión. Proveedores: Gemini y, si falla o devuelve algo inválido, OpenRouter, con el
// mismo patrón que el Copiloto (copilotAnswer.ts): nunca se cambia de modelo en silencio, el que contestó queda en
// AiSummary.modelVersion y, si fallan los dos, el error dice por qué.
import { z } from 'zod'
import type { GoogleGenAI } from '@google/genai'
import type { PrismaClient } from '@prisma/client'
import { chatCompletionStream, openWithFallback, type CopilotProvider } from './copilotAnswer'
import { GEMINI_MODELS, NO_THINKING, OPENROUTER_LOW_REASONING, openRouterCopilotModel } from './geminiModels'

export interface AnalysisLine { startMs: number; speaker: string | null; text: string; language?: string | null }
export interface Chapter { title: string; startMs: number; endMs: number; summary: string | null }
export interface ActionItem { text: string; assignee: string | null; dueDateText: string | null; startMs: number | null }
export interface Analysis {
  sentiment: 'positive' | 'neutral' | 'negative'
  chapters: Chapter[]
  summary: string
  keyPoints: string[]
  actionItems: ActionItem[]
}
export interface AnalysisResult { analysis: Analysis; provider: string; model: string; language: string | null }

const MAX_INPUT_CHARS = 400_000
const LANG_NAMES: Record<string, string> = {
  es: 'Spanish', en: 'English', fr: 'French', pt: 'Portuguese', de: 'German', it: 'Italian', ja: 'Japanese', zh: 'Chinese', ko: 'Korean',
}

/** Idioma de la reunión: el que más líneas tiene (código base, sin región); null si no se sabe. */
export function meetingLanguage(lines: AnalysisLine[]): string | null {
  const count = new Map<string, number>()
  for (const l of lines) {
    const code = (l.language ?? '').toLowerCase().split(/[-_]/)[0]
    if (!code || code === 'und') continue
    count.set(code, (count.get(code) ?? 0) + 1)
  }
  let best: string | null = null
  for (const [c, n] of count) if (!best || n > count.get(best)!) best = c
  return best
}

export function clock(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000))
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60
  const mm = `${m.toString().padStart(2, '0')}:${r.toString().padStart(2, '0')}`
  return h ? `${h}:${mm}` : mm
}

/** «mm:ss», «m:ss» o «h:mm:ss» → ms; null si no se entiende. */
export function parseClock(v: unknown): number | null {
  if (typeof v === 'number' && Number.isFinite(v)) return Math.max(0, Math.round(v))
  if (typeof v !== 'string') return null
  const p = v.trim().replace(/^\[|\]$/g, '').split(':').map(x => Number(x))
  if (p.length < 2 || p.length > 3 || p.some(n => !Number.isFinite(n) || n < 0)) return null
  const [h, m, s] = p.length === 3 ? p : [0, p[0], p[1]]
  return ((h * 60 + m) * 60 + s) * 1000
}

const speakerName = (s: string | null) => (s === 'me' ? 'Rick' : s === 'meeting' ? 'Meeting' : 'Speaker')

/** La reunión completa, una línea por renglón con su tiempo del video. */
export function analysisInput(lines: AnalysisLine[]): string {
  const text = lines.map(l => `[${clock(l.startMs)}] ${speakerName(l.speaker)}: ${l.text.replace(/\s+/g, ' ').trim()}`).join('\n')
  // Si fuera absurdamente larga, se queda el final completo: lo que se decide al último no se pierde.
  return text.length > MAX_INPUT_CHARS ? text.slice(-MAX_INPUT_CHARS) : text
}

export function analysisInstructions(language: string | null, durationMs: number): string {
  const lang = language && LANG_NAMES[language]
    ? `Write every title, summary, key point and action item in ${LANG_NAMES[language]}, the language of the meeting.`
    : 'Write every title, summary, key point and action item in the language used most in the transcript.'
  return [
    'You analyze the FULL transcript of a work meeting. "Rick" is an SAP ABAP consultant; "Meeting" is everyone else.',
    `Each line starts with its time in the video: [mm:ss] or [h:mm:ss]. The video lasts ${clock(durationMs)}.`,
    'Return ONLY one JSON object, with no markdown, in this shape:',
    '{"sentiment":"positive|neutral|negative","chapters":[{"start":"mm:ss","title":"...","summary":"..."}],"summary":"...",'
      + '"key_points":["..."],"action_items":[{"text":"...","assignee":null,"due_date_text":null,"at":"mm:ss"}]}',
    'Rules:',
    '- Chapters cover the whole meeting, from the first line to the LAST one, in order. Start a chapter where the topic changes:'
      + ' about one every 5 to 10 minutes, between 2 and 12 in total. Copy each "start" exactly from the time tag of the line where that topic begins.',
    '- The summary (3 to 6 sentences) covers the whole meeting, including decisions, dates and numbers said near the end.',
    '- key_points: 3 to 8 concrete points (decisions, dates, numbers, SAP objects, transports).',
    '- action_items: only tasks someone committed to. "assignee" and "due_date_text" only if said; "at" is the time tag where it was said.',
    '- Keep SAP terms, transaction codes, object and table names exactly as written. Do not invent anything that is not in the transcript.',
    `- ${lang}`,
  ].join('\n')
}

const RawSchema = z.object({
  sentiment: z.string().optional(),
  chapters: z.array(z.object({ start: z.union([z.string(), z.number()]), title: z.string().min(1), summary: z.string().nullish() })).min(1),
  summary: z.string().min(1),
  key_points: z.array(z.string()).default([]),
  action_items: z.array(z.object({
    text: z.string().min(1), assignee: z.string().nullish(), due_date_text: z.string().nullish(), at: z.union([z.string(), z.number()]).nullish(),
  })).default([]),
})

/** Revisa la respuesta del modelo: capítulos dentro del video, en orden y sin repetidos; lanza si no sirve. */
export function normalizeAnalysis(raw: unknown, durationMs: number): Analysis {
  const r = RawSchema.parse(raw)
  const last = Math.max(0, durationMs - 1000)
  const starts = r.chapters
    .map(c => ({ c, ms: parseClock(c.start) }))
    .filter((x): x is { c: typeof r.chapters[number]; ms: number } => x.ms !== null)
    .map(x => ({ ...x, ms: Math.min(x.ms, last) }))
    .sort((a, b) => a.ms - b.ms)
    .filter((x, i, arr) => i === 0 || x.ms > arr[i - 1].ms)
  if (!starts.length) throw new Error('El análisis no trajo capítulos con tiempos válidos')
  const chapters: Chapter[] = starts.map((x, i) => ({
    title: x.c.title.trim(), startMs: i === 0 ? 0 : x.ms,
    endMs: i + 1 < starts.length ? starts[i + 1].ms : durationMs, summary: x.c.summary?.trim() || null,
  }))
  const sentiment = (['positive', 'neutral', 'negative'] as const).find(s => s === r.sentiment) ?? 'neutral'
  return {
    sentiment, chapters, summary: r.summary.trim(), keyPoints: r.key_points.map(k => k.trim()).filter(Boolean),
    actionItems: r.action_items.map(a => {
      const at = parseClock(a.at)
      return { text: a.text.trim(), assignee: a.assignee || null, dueDateText: a.due_date_text || null, startMs: at === null ? null : Math.min(at, durationMs) }
    }),
  }
}

function parseJson(text: string): unknown {
  const m = text.match(/\{[\s\S]*\}/)
  return JSON.parse(m ? m[0] : text)
}

export interface AnalysisDeps {
  gemini: GoogleGenAI | null
  openRouterKey?: string
  fetchImpl?: typeof fetch
}

/** Analiza la reunión con el primer proveedor que devuelva un JSON válido. */
export async function analyzeLines(lines: AnalysisLine[], durationMs: number, deps: AnalysisDeps): Promise<AnalysisResult> {
  if (!lines.length) throw new Error('No hay líneas que analizar')
  const language = meetingLanguage(lines)
  const system = analysisInstructions(language, durationMs)
  const user = analysisInput(lines)
  const providers: (CopilotProvider & { model: string })[] = []
  const { gemini } = deps
  if (gemini) {
    providers.push({
      name: 'gemini', model: GEMINI_MODELS.analysis,
      open: async () => {
        const r = await gemini.models.generateContent({
          model: GEMINI_MODELS.analysis,
          contents: [{ role: 'user', parts: [{ text: user }] }],
          config: { systemInstruction: system, temperature: 0.2, maxOutputTokens: 8192, responseMimeType: 'application/json', thinkingConfig: NO_THINKING },
        })
        return one(JSON.stringify(normalizeAnalysis(parseJson(r.text ?? ''), durationMs)))
      },
    })
  }
  if (deps.openRouterKey) {
    const model = openRouterCopilotModel()
    providers.push({
      name: 'openrouter', model,
      open: async () => {
        let text = ''
        for await (const t of chatCompletionStream({
          url: 'https://openrouter.ai/api/v1/chat/completions', apiKey: deps.openRouterKey!, model, system, user,
          temperature: 0.2, maxTokens: 8192, reasoning: OPENROUTER_LOW_REASONING, fetchImpl: deps.fetchImpl,
          headers: { 'X-Title': 'SyncPilot' },
        })) text += t
        return one(JSON.stringify(normalizeAnalysis(parseJson(text), durationMs)))
      },
    })
  }
  const opened = await openWithFallback(providers)
  const used = providers.find(p => p.name === opened.provider)!
  if (opened.failures.length) console.warn('[recordingAnalysis] respaldo:', opened.failures.map(f => `${f.provider} ${f.kind}`).join('; '))
  return { analysis: JSON.parse(opened.first) as Analysis, provider: opened.provider, model: used.model, language }
}

async function* oneGen(text: string) { yield text }
const one = (text: string): AsyncIterable<string> => oneGen(text)

type Db = Pick<PrismaClient, 'chapter' | 'aiSummary' | 'actionItem' | '$transaction'>

/** Reemplaza Capítulos, Resumen y pendientes de la grabación por los del análisis. */
export async function saveAnalysis(db: Db, recordingId: string, r: AnalysisResult): Promise<void> {
  const a = r.analysis
  await db.$transaction([
    db.chapter.deleteMany({ where: { recordingId } }),
    db.aiSummary.deleteMany({ where: { recordingId } }),
    db.actionItem.deleteMany({ where: { recordingId } }),
    db.chapter.createMany({ data: a.chapters.map((c, i) => ({ recordingId, title: c.title, startMs: c.startMs, endMs: c.endMs, summary: c.summary, orderIndex: i })) }),
    db.aiSummary.create({ data: { recordingId, summaryText: a.summary, keyPoints: a.keyPoints, sentiment: a.sentiment, modelVersion: `${r.provider}:${r.model}` } }),
    db.actionItem.createMany({ data: a.actionItems.map(x => ({ recordingId, text: x.text, assignee: x.assignee, dueDateText: x.dueDateText, startMs: x.startMs })) }),
  ])
}
