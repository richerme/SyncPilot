// Modelos de Gemini para IA en Vivo (medidos el 2026-10-08, mediana de 5 llamadas):
// - transcribir un tramo de 3.5 s: gemini-3.5-flash 0.8 s (gemini-2.5-flash: 1.4 s)
// - traducir una frase: gemini-3.5-flash-lite 0.6 s
// - Copiloto, primera palabra en streaming: gemini-3.5-flash 0.8 s
// gemini-2.5-flash-lite ya no se ofrece a cuentas nuevas (404).
export const GEMINI_MODELS = {
  transcribe: 'gemini-3.5-flash',
  copilot:    'gemini-3.5-flash',
  translate:  'gemini-3.5-flash-lite',
  // PRP-006 (18 dic 2026): capítulos y resumen de toda la reunión. gemini-3.5-flash ya no aparece en el catálogo
  // público (aistudio.google.com/docs/models); gemini-3.6-flash sí, como estable. transcribe y copilot no se tocan aquí.
  analysis:   'gemini-3.6-flash',
} as const

// En los modelos 3.x el razonamiento viene encendido y se come maxOutputTokens: con
// 256 tokens la transcripción salía VACÍA. Para transcribir y contestar en vivo no
// hace falta. (En los Flash-Lite no se manda: rechazan thinkingBudget 0 con 400.)
export const NO_THINKING = { thinkingBudget: 0 }

// Respaldo del Copiloto por OpenRouter (respuestas e investigación): el único lugar del id.
// 11 dic 2026: google/gemini-2.5-flash seguía en el catálogo pero SIN proveedores
// (/api/v1/models/google/gemini-2.5-flash/endpoints → []), así que el respaldo fallaba;
// google/gemini-3.5-flash tenía 6 (el mismo reemplazo que adoptó Business OS).
// OPENROUTER_COPILOT_MODEL lo cambia sin tocar código. Si el modelo falla, la ruta devuelve
// el error (nunca se cambia a otro modelo en silencio).
export const OPENROUTER_COPILOT_DEFAULT_MODEL = 'google/gemini-3.5-flash'

export function openRouterCopilotModel(): string {
  return process.env.OPENROUTER_COPILOT_MODEL?.trim() || OPENROUTER_COPILOT_DEFAULT_MODEL
}

// Lo mismo que NO_THINKING, pero por OpenRouter: sin esto 3.5 Flash piensa a su gusto y se come
// los 200-700 max_tokens del respaldo (respuesta vacía). Se pide 'minimal' y no 'none' porque
// OpenRouter rechaza 'none' en modelos con razonamiento obligatorio; en Gemini 3 'minimal' va
// directo a thinkingLevel. Los modelos sin razonamiento lo ignoran.
export const OPENROUTER_LOW_REASONING = { effort: 'minimal' } as const
