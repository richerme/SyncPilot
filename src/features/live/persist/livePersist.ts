// PRP-006, fase 2: IA en Vivo guarda cada línea con su id del navegador, su idioma real y su traducción final.
// - La línea se manda en cuanto se cierra (POST /api/meetings/:id).
// - Las traducciones van en lotes (PATCH /api/meetings/:id/translations) cada ~5 s, al terminar y, si la pestaña se
//   cierra o se recarga, con keepalive.
// - Un lote también lleva las líneas que el servidor aún no confirma (su guardado falló o seguía en camino): el
//   servidor las crea sin duplicar, así una línea nunca se pierde y su traducción siempre tiene dónde quedar.
// Lógica pura: la red entra por PersistNet (en scripts/test-live-persist.ts se simula con fallas y demoras).
import { translationLang, type Tr } from './translations'

export interface LineData {
  id: string
  text: string
  start_ms: number
  end_ms: number
  speaker: 'me' | 'meeting'
  language: string
}

export interface BatchItem {
  id: string
  translation: string | null
  translation_lang: string | null
  line?: Omit<LineData, 'id'>
}

export interface PersistNet {
  /** Guarda una línea; true si el servidor la confirmó. */
  line(line: LineData): Promise<boolean>
  /** Guarda un lote; devuelve los ids que el servidor guardó, o null si no se pudo. */
  batch(items: BatchItem[], keepalive: boolean): Promise<string[] | null>
}

const MAX_BATCH = 200            // el servidor acepta hasta 300 por lote
const MAX_KEEPALIVE_BYTES = 56_000 // el navegador corta los keepalive arriba de 64 KB en total
const MAX_TRIES = 6              // un id que el servidor nunca acepta deja de reintentarse

const keyOf = (text: string | null, lang: string | null) => (text === null ? '' : `${lang ?? ''}\u0000${text}`)

export class LivePersist {
  private lines = new Map<string, LineData>()
  private confirmed = new Set<string>()
  private shown = new Map<string, Tr | null>() // lo que la pantalla muestra ahora
  private saved = new Map<string, string>()    // lo último que confirmó el servidor (clave de keyOf)
  private tries = new Map<string, number>()
  private flushing: Promise<void> | null = null

  constructor(private net: PersistNet, private onConfirmed?: (id: string) => void) {}

  /** Línea nueva: se manda ya; si falla, viaja en el siguiente lote. */
  addLine(line: LineData) {
    this.lines.set(line.id, line)
    void this.net.line(line).then(ok => { if (ok) this.confirm(line.id) }, () => {})
  }

  /** Lo que la columna de traducción muestra ahora de esa línea (null = sin traducción). */
  setShown(id: string, tr: Tr | null) {
    this.shown.set(id, tr)
  }

  private confirm(id: string) {
    if (this.confirmed.has(id)) return
    this.confirmed.add(id)
    this.onConfirmed?.(id)
  }

  /** Lo que falta por guardar: líneas sin confirmar y traducciones que cambiaron desde el último lote. */
  pendingItems(): BatchItem[] {
    const items: BatchItem[] = []
    for (const [id, line] of this.lines) {
      if ((this.tries.get(id) ?? 0) >= MAX_TRIES) continue
      const tr = this.shown.get(id) ?? null
      const text = tr?.text ?? null, lang = tr ? translationLang(tr, line.text, line.language) : null
      const unconfirmed = !this.confirmed.has(id)
      if (!unconfirmed && keyOf(text, lang) === (this.saved.get(id) ?? '')) continue
      const { id: _id, ...rest } = line
      items.push({ id, translation: text, translation_lang: lang, ...(unconfirmed ? { line: rest } : {}) })
    }
    return items
  }

  pending(): number {
    return this.pendingItems().length
  }

  private apply(part: BatchItem[], ids: string[]) {
    const ok = new Set(ids)
    for (const it of part) {
      if (!ok.has(it.id)) { this.tries.set(it.id, (this.tries.get(it.id) ?? 0) + 1); continue }
      this.confirm(it.id)
      this.tries.delete(it.id)
      this.saved.set(it.id, keyOf(it.translation, it.translation_lang))
    }
  }

  /**
   * Manda lo pendiente. Normal: un lote a la vez, en orden. Con keepalive (la pestaña se va): todo de una vez, en
   * pedazos que caben en el límite del navegador, sin esperar entre ellos.
   */
  flush(keepalive = false): Promise<void> {
    if (keepalive) {
      const items = this.pendingItems()
      const parts: BatchItem[][] = [[]]
      let bytes = 0
      for (const it of items) {
        const n = JSON.stringify(it).length + 1
        if (parts[parts.length - 1].length && (bytes + n > MAX_KEEPALIVE_BYTES || parts[parts.length - 1].length >= MAX_BATCH)) { parts.push([]); bytes = 0 }
        parts[parts.length - 1].push(it)
        bytes += n
      }
      return Promise.all(parts.filter(p => p.length).map(p => this.net.batch(p, true).then(ids => { if (ids) this.apply(p, ids) }, () => {}))).then(() => {})
    }
    if (this.flushing) return this.flushing
    const run = async () => {
      const items = this.pendingItems()
      for (let i = 0; i < items.length; i += MAX_BATCH) {
        const part = items.slice(i, i + MAX_BATCH)
        const ids = await this.net.batch(part, false).catch(() => null)
        if (!ids) return // sin red: se reintenta en el siguiente lote
        this.apply(part, ids)
      }
    }
    this.flushing = run().finally(() => { this.flushing = null })
    return this.flushing
  }

  /** Al terminar la reunión: manda lo pendiente y reintenta un par de veces si algo no entró. */
  async drain(rounds = 3, waitMs = 1000): Promise<number> {
    for (let i = 0; i < rounds; i++) {
      await this.flush()
      if (!this.pending()) return 0
      await new Promise(r => setTimeout(r, waitMs * (i + 1)))
    }
    await this.flush()
    return this.pending()
  }
}
