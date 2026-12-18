'use client'

import { useEffect, useRef, useState } from 'react'
import type { TranscriptSegment } from './useLiveSession'
import type { Tr } from '../persist/translations'

// Ajustes que se eligen en Voice AI Tools → Live Translator.
export const TRANSLATOR_ENABLED_KEY = 'syncpilot_live_translator_enabled'
export const TRANSLATOR_LANG_KEY    = 'syncpilot_live_translator_lang'

const INTERIM_DEBOUNCE_MS = 120
const CATCH_UP_SEGMENTS   = 8 // al activar o cambiar de idioma a media sesión, solo se traducen los últimos

/** Traducción de un fragmento con Gemini Flash-Lite (~0.6 s). También es el respaldo de Soniox en IA en Vivo. */
export async function translate(text: string, lang: string): Promise<string | null> {
  try {
    const res = await fetch('/api/audio-tools/translate-segment', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text, target_lang: lang }),
    })
    if (!res.ok) return null
    const data = await res.json() as { translated?: string }
    return data.translated?.trim() || null
  } catch {
    return null
  }
}

/** Ajustes del traductor; se actualizan solos si se cambian en otra pestaña. */
export function useTranslatorSettings() {
  const [settings, setSettings] = useState({ enabled: false, lang: 'es' })
  useEffect(() => {
    const read = () => {
      try {
        setSettings({
          enabled: localStorage.getItem(TRANSLATOR_ENABLED_KEY) === 'true',
          lang: localStorage.getItem(TRANSLATOR_LANG_KEY) ?? 'es',
        })
      } catch { /* sin localStorage: queda apagado */ }
    }
    read()
    window.addEventListener('storage', read)
    return () => window.removeEventListener('storage', read)
  }, [])
  return settings
}

/**
 * Traducción en vivo de la transcripción. Lo que dice la reunión se traduce mientras se
 * habla (el turno completo se re-traduce con cada pedazo nuevo, así la frase sale
 * coherente) y al cerrarse el turno se reutiliza esa traducción sin otra llamada.
 */
export function useLiveTranslation({ enabled, lang, transcript, meetingInterim }: {
  enabled: boolean
  lang: string
  transcript: TranscriptSegment[]
  meetingInterim: string
}) {
  // Cada traducción con el idioma en que se pidió (PRP-006): con un cambio de idioma, las de antes se quedan en el suyo.
  const [translations, setTranslations] = useState<Record<string, Tr>>({})
  const [interimTranslation, setInterimTranslation] = useState<string | null>(null)
  const cacheRef     = useRef(new Map<string, string>()) // texto original → traducción (idioma actual)
  const requestedRef = useRef(new Set<string>())         // ids ya pedidos
  const langRef      = useRef(lang)
  const interimSeqRef = useRef(0)

  // Cambio de idioma a media reunión (PRP-005): lo ya traducido se queda como estaba y los últimos
  // CATCH_UP_SEGMENTS se vuelven a pedir en el idioma nuevo, para que la lectura siga.
  useEffect(() => {
    if (langRef.current === lang) return
    langRef.current = lang
    cacheRef.current.clear()
    for (const seg of transcript.slice(-CATCH_UP_SEGMENTS)) requestedRef.current.delete(seg.id)
    setInterimTranslation(null)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lang])

  // Fragmentos nuevos (los cerrados por turno suelen salir del caché del preview).
  useEffect(() => {
    if (!enabled) return
    const pending = transcript.filter(s => !requestedRef.current.has(s.id)).slice(-CATCH_UP_SEGMENTS)
    transcript.forEach(s => requestedRef.current.add(s.id))
    for (const seg of pending) {
      const cached = cacheRef.current.get(seg.text)
      if (cached || seg.text.trim().split(/\s+/).length < 2) {
        // Una frase de una o dos palabras se muestra tal cual: está en el idioma de la línea (lang null), no en el destino.
        setTranslations(prev => ({ ...prev, [seg.id]: { text: cached ?? seg.text, lang: cached ? langRef.current : null } }))
        continue
      }
      const requestLang = langRef.current
      void translate(seg.text, requestLang).then(t => {
        if (!t || requestLang !== langRef.current) return
        cacheRef.current.set(seg.text, t)
        setTranslations(prev => ({ ...prev, [seg.id]: { text: t, lang: requestLang } }))
      })
    }
  }, [enabled, lang, transcript])

  // Turno en curso de la reunión: se traduce con 250 ms de espera; gana el texto más nuevo.
  useEffect(() => {
    if (!enabled) return
    const seq = ++interimSeqRef.current
    if (!meetingInterim) { setInterimTranslation(null); return }
    const timer = setTimeout(async () => {
      const requestLang = langRef.current
      const t = await translate(meetingInterim, requestLang)
      if (!t || seq !== interimSeqRef.current || requestLang !== langRef.current) return
      cacheRef.current.set(meetingInterim, t)
      setInterimTranslation(t)
    }, INTERIM_DEBOUNCE_MS)
    return () => clearTimeout(timer)
  }, [enabled, meetingInterim])

  return { translations, interimTranslation }
}
