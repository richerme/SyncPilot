// PRP-006, fase 2: lo que la columna de traducción muestra de cada línea, en lógica pura (sin React ni red).
// La pantalla y lo que se guarda en la base salen de la misma regla (shownTranslation), así no pueden diferir.

/** Texto de la fila mientras llega la traducción de respaldo (no se repite el original en la columna de traducción). */
export const TRANSLATING_PLACEHOLDER = 'Traduciendo…'

/** Una traducción y el idioma en que está. */
export interface Tr {
  text: string
  lang: string | null
}

/**
 * Lo que la columna de traducción muestra de una línea: la del motor en streaming (Soniox, sus correcciones tardías
 * y el respaldo de Gemini) y, si no hay, la de useLiveTranslation (tu voz, o todo con el motor por tramos).
 * null = la fila dice «Traduciendo…»: no hay traducción que guardar.
 */
export function shownTranslation(stream: Tr | undefined, local: Tr | undefined): Tr | null {
  const t = stream ?? local
  if (!t || !t.text.trim() || t.text === TRANSLATING_PLACEHOLDER) return null
  return t
}

/**
 * Idioma con que se guarda una traducción. Si la columna muestra el texto original (frases cortas de una o dos
 * palabras, que useLiveTranslation no manda a traducir), está en el idioma de la línea, no en el de destino.
 */
export function translationLang(tr: Tr, lineText: string, lineLang: string | null): string | null {
  return tr.lang ?? (tr.text === lineText ? lineLang : null)
}

/**
 * Traducciones que entrega el motor en streaming, por línea: la de Soniox al cerrar el pedazo, las que llegan tarde
 * (amend) y la de respaldo con Gemini, que no se pisa con la de Soniox si una llega después de la otra
 * (decisión 1a, 25 nov). Cada cambio deja un objeto `map` nuevo, para el estado de React.
 */
export class StreamTranslations {
  map: Record<string, Tr> = {}
  private pending = new Set<string>() // esperando el respaldo
  private done = new Set<string>()    // ya traducidas por el respaldo

  clear() {
    this.map = {}
    this.pending.clear()
    this.done.clear()
  }

  /** Al cerrar el pedazo, con la traducción que trajo (si trajo). */
  commit(id: string, text: string | undefined, lang: string | null): boolean {
    if (!text) return false
    this.map = { ...this.map, [id]: { text, lang } }
    return true
  }

  /** Traducción de Soniox que llegó después de cerrar el pedazo: se suma a esa línea o reemplaza el «Traduciendo…». */
  amend(id: string, text: string, lang: string | null): boolean {
    if (this.done.has(id)) return false // ya la tradujo el respaldo
    const replace = this.pending.delete(id)
    const prev = replace ? undefined : this.map[id]
    this.map = { ...this.map, [id]: { text: `${prev?.text ?? ''}${text}`.trim(), lang: prev?.lang ?? lang } }
    return true
  }

  /** Se pidió el respaldo: la fila dice «Traduciendo…» mientras tanto. */
  fallbackStart(id: string) {
    this.pending.add(id)
    this.map = { ...this.map, [id]: { text: TRANSLATING_PLACEHOLDER, lang: null } }
  }

  /** Llegó (o falló) el respaldo. false si Soniox tradujo primero y no hay nada que cambiar. */
  fallbackResult(id: string, text: string | null, lang: string): boolean {
    if (!this.pending.delete(id)) return false
    const next = { ...this.map }
    if (text) { this.done.add(id); next[id] = { text, lang } }
    else delete next[id] // sin respaldo: la fila queda sin traducción, no con el original
    this.map = next
    return true
  }
}
