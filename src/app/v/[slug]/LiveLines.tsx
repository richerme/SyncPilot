'use client'
// PRP-006, fase 3: las líneas de la grabación (Transcript) y su traducción (Traducciones), con los tiempos del video.
// Las de IA en Vivo se guardan cuando se cierra la frase, unos segundos después de dicha: el clic salta 3 s antes.
import { useEffect, useMemo, useState } from 'react'
import { useRouter } from 'next/navigation'

export interface Line { id: string; startMs: number; endMs: number; speaker: string | null; text: string }
export interface TranslatedLine extends Line { language: string; translation: string | null; translationLang: string | null }
export type LineSource = 'audio' | 'live' | 'none'

const SEEK_LEAD_MS = 3000
const LANG_LABEL: Record<string, string> = {
  es: 'español', en: 'inglés', fr: 'francés', pt: 'portugués', de: 'alemán', it: 'italiano', ja: 'japonés', zh: 'chino', ko: 'coreano',
}
const baseLang = (l: string | null | undefined) => (l ?? '').toLowerCase().split(/[-_]/)[0]

function fmt(ms: number) {
  const s = Math.max(0, Math.round(ms / 1000))
  return `${Math.floor(s / 60).toString().padStart(2, '0')}:${(s % 60).toString().padStart(2, '0')}`
}
const speakerLabel = (s: string | null) => (s === 'me' ? 'Rick' : s === 'meeting' ? 'Reunión' : s)

function useActive(lines: Line[], currentMs: number) {
  return useMemo(() => {
    let idx = -1
    for (let i = 0; i < lines.length && lines[i].startMs <= currentMs + SEEK_LEAD_MS; i++) idx = i
    return idx
  }, [lines, currentMs])
}

const seekTarget = (ms: number, source: LineSource) => (source === 'live' ? Math.max(0, ms - SEEK_LEAD_MS) : ms)

export function TranscriptLines({ lines, source, currentMs, onSeek }: {
  lines: Line[]; source: LineSource; currentMs: number; onSeek: (ms: number) => void
}) {
  const active = useActive(lines, currentMs)
  if (!lines.length) {
    return <p className="text-sm text-center py-8" style={{ color: 'var(--color-text-muted)' }}>Usa &quot;Procesar con IA&quot; para generar la transcripción</p>
  }
  return (
    <div className="space-y-1">
      {source === 'live' && <p className="text-[11px] pb-1" style={{ color: 'var(--color-text-muted)' }}>De IA en Vivo</p>}
      {lines.map((seg, i) => (
        <div key={seg.id} onClick={() => onSeek(seekTarget(seg.startMs, source))} className={`transcript-line ${i === active ? 'active' : ''}`}>
          <span className="text-xs mr-2 flex-shrink-0" style={{ color: 'var(--color-text-muted)' }}>{fmt(seg.startMs)}</span>
          {seg.speaker && <span className="text-xs font-semibold mr-1" style={{ color: '#818CF8' }}>{speakerLabel(seg.speaker)}:</span>}
          <span className="text-sm text-white">{seg.text}</span>
        </div>
      ))}
    </div>
  )
}

function targetLang(): string {
  if (typeof window === 'undefined') return 'es'
  return baseLang(localStorage.getItem('syncpilot_live_translator_lang')) || 'es'
}

export function TranslationsTab({ lines, source, isOwner, recordingId, currentMs, onSeek }: {
  lines: TranslatedLine[]; source: LineSource; isOwner: boolean; recordingId: string; currentMs: number; onSeek: (ms: number) => void
}) {
  const router = useRouter()
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<string | null>(null)
  const active = useActive(lines, currentMs)
  // El idioma del Live Translator vive en localStorage: se lee después de montar (el servidor no lo conoce).
  const [target, setTarget] = useState('es')
  useEffect(() => setTarget(targetLang()), [])
  const pending = lines.filter(l => !l.translation && baseLang(l.language) !== target).length
  const translated = lines.filter(l => l.translation).length

  async function translateNow() {
    setBusy(true); setMsg(null)
    const res = await fetch(`/api/recordings/${recordingId}/translate`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ target_lang: target }),
    }).catch(() => null)
    const data = await res?.json().catch(() => ({})) ?? {}
    setBusy(false)
    if (!res?.ok) { setMsg(data.error ?? 'No se pudo traducir. Vuelve a intentar.'); if (data.translated) router.refresh(); return }
    router.refresh()
  }

  if (source !== 'live') {
    return <p className="text-sm text-center py-8" style={{ color: 'var(--color-text-muted)' }}>Las traducciones salen de IA en Vivo; esta grabación no tiene una reunión unida.</p>
  }
  return (
    <div className="space-y-2">
      {!translated && <p className="text-xs" style={{ color: 'var(--color-text-muted)' }}>Esta reunión no tenía la traducción activa.</p>}
      {isOwner && pending > 0 && (
        <button onClick={translateNow} disabled={busy} className="w-full text-xs py-2 rounded-lg font-semibold disabled:opacity-60"
          style={{ background: '#6366F1', color: 'white' }}>
          {busy ? 'Traduciendo…' : `Traducir ahora al ${LANG_LABEL[target] ?? target} (${pending} líneas)`}
        </button>
      )}
      {msg && <p className="text-xs" style={{ color: '#F59E0B' }}>{msg}</p>}
      <div className="space-y-1">
        {lines.map((l, i) => (
          <div key={l.id} onClick={() => onSeek(seekTarget(l.startMs, source))} className={`transcript-line ${i === active ? 'active' : ''}`}>
            <span className="text-xs mr-2 flex-shrink-0" style={{ color: 'var(--color-text-muted)' }}>{fmt(l.startMs)}</span>
            <span className="min-w-0">
              {l.speaker && <span className="text-xs font-semibold mr-1" style={{ color: '#818CF8' }}>{speakerLabel(l.speaker)}:</span>}
              <span className="text-sm text-white">{l.translation ?? l.text}</span>
              {l.translation && <span className="block text-xs mt-0.5" style={{ color: 'var(--color-text-muted)' }}>{l.text}</span>}
            </span>
          </div>
        ))}
      </div>
    </div>
  )
}
