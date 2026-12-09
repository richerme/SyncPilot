// =============================================================================
// src/lib/polar.ts — cliente, catálogo por entorno, checkout y verificación del webhook.
// Origen: proaura-salud/src/lib/polar.ts + src/lib/polar-webhook.ts (PR #4) y El Plan.
// Dependencias con versión fija en package.json:
//   "@polar-sh/sdk": "0.47.0", "standardwebhooks": "1.3.0"
// =============================================================================
import { Polar } from '@polar-sh/sdk'
import { validateEvent, WebhookVerificationError } from '@polar-sh/sdk/webhooks'
import { Webhook, WebhookVerificationError as ErrorFirmaEstandar } from 'standardwebhooks'
import { WebhookOrderPaidPayload$inboundSchema } from '@polar-sh/sdk/models/components/webhookorderpaidpayload.js'
import { WebhookOrderRefundedPayload$inboundSchema } from '@polar-sh/sdk/models/components/webhookorderrefundedpayload.js'
import { WebhookSubscriptionActivePayload$inboundSchema } from '@polar-sh/sdk/models/components/webhooksubscriptionactivepayload.js'
import { WebhookSubscriptionUpdatedPayload$inboundSchema } from '@polar-sh/sdk/models/components/webhooksubscriptionupdatedpayload.js'
import { WebhookSubscriptionPastDuePayload$inboundSchema } from '@polar-sh/sdk/models/components/webhooksubscriptionpastduepayload.js'
import { WebhookSubscriptionCanceledPayload$inboundSchema } from '@polar-sh/sdk/models/components/webhooksubscriptioncanceledpayload.js'
import { WebhookSubscriptionUncanceledPayload$inboundSchema } from '@polar-sh/sdk/models/components/webhooksubscriptionuncanceledpayload.js'
import { WebhookSubscriptionRevokedPayload$inboundSchema } from '@polar-sh/sdk/models/components/webhooksubscriptionrevokedpayload.js'

// ---------- Cliente ----------

// Sandbox por defecto: producción solo con POLAR_ENVIRONMENT=production explícito.
const esSandbox = (process.env.POLAR_ENVIRONMENT || 'sandbox').trim() !== 'production'

let cliente: Polar | null = null
export function polar(): Polar {
  if (!cliente) cliente = new Polar({ accessToken: process.env.POLAR_ACCESS_TOKEN?.trim(), server: esSandbox ? 'sandbox' : 'production' })
  return cliente
}

/** CRÍTICO: .trim(). Un espacio invisible al pegar el secreto rompe la firma sin avisar. */
export function secretoWebhook(): string {
  return process.env.POLAR_WEBHOOK_SECRET?.trim() ?? ''
}

// ---------- Catálogo por entorno ----------

// Clave del catálogo (tabla Product, sembrada por migración) → variable con el id de Polar de ESTE entorno.
// Los ids cambian entre sandbox y producción: nunca en el código ni en la migración, y sin valores por defecto.
const VARIABLE_ID: Record<string, string> = {
  main: 'POLAR_PRODUCT_ID_MAIN',
  pro_mensual: 'POLAR_PRODUCT_ID_PRO_MENSUAL',
}

export function idPolar(clave: string): string {
  const variable = VARIABLE_ID[clave]
  return variable ? process.env[variable]?.trim() ?? '' : ''
}

/** De un id de producto de Polar a nuestra clave (null si no es de este entorno o falta la variable). */
export function clavePorIdPolar(id: string | null | undefined): string | null {
  if (!id) return null
  return Object.keys(VARIABLE_ID).find((clave) => idPolar(clave) === id) ?? null
}

// ---------- Checkout (siempre desde el servidor) ----------

export interface DatosCheckout {
  clave: string
  usuarioId: string // la cuenta ya existe (pending o activa) ANTES de pagar
  email: string
  nombre?: string
  rutaExito: string // p. ej. '/gracias' o el siguiente paso del embudo
}

export async function crearCheckout(d: DatosCheckout): Promise<string> {
  const productId = idPolar(d.clave)
  if (!productId) throw new Error(`Falta el id de Polar de ${d.clave}`)
  const sitio = (process.env.NEXT_PUBLIC_SITE_URL ?? '').replace(/\/$/, '')
  const checkout = await polar().checkouts.create({
    products: [productId],
    customerEmail: d.email,
    customerName: d.nombre,
    externalCustomerId: d.usuarioId,
    // Polar cambia {CHECKOUT_ID} por el id real al volver. La página de éxito NO da acceso: solo informa.
    successUrl: `${sitio}${d.rutaExito}?checkout_id={CHECKOUT_ID}`,
    // Claves nuestras: llegan tal cual (sin pasar a camelCase) a la orden y a la suscripción.
    metadata: { user_id: d.usuarioId, product_key: d.clave },
    // Nada de allowTrial / trialInterval ni descuentos del 100 %: regla del dueño (riesgo de baneo).
  })
  // La página de pago respeta ?locale= en el enlace (probado en El Plan, oct 2026).
  const url = new URL(checkout.url)
  url.searchParams.set('locale', 'es')
  return url.toString()
}

// ---------- Verificación del webhook ----------

export type EventoVerificado = { type: string; data: unknown }

// Solo los eventos que la app procesa; el resto vuelve sin datos y el webhook responde 2xx «ignorado».
const ESQUEMAS: Record<string, { parse: (x: unknown) => unknown }> = {
  'order.paid': WebhookOrderPaidPayload$inboundSchema,
  'order.refunded': WebhookOrderRefundedPayload$inboundSchema,
  'subscription.active': WebhookSubscriptionActivePayload$inboundSchema,
  'subscription.updated': WebhookSubscriptionUpdatedPayload$inboundSchema,
  'subscription.past_due': WebhookSubscriptionPastDuePayload$inboundSchema,
  'subscription.canceled': WebhookSubscriptionCanceledPayload$inboundSchema,
  'subscription.uncanceled': WebhookSubscriptionUncanceledPayload$inboundSchema,
  'subscription.revoked': WebhookSubscriptionRevokedPayload$inboundSchema,
}

/**
 * Verifica la firma (Standard Webhooks) y devuelve el evento con la forma del SDK: camelCase y fechas como Date.
 *
 * Polar entrega dos formatos de secreto:
 * - «polar_whs_…»: la llave es el texto del secreto; validateEvent del SDK lo verifica bien.
 * - «whsec_…» (el estándar, el que da hoy la API): la llave es el base64 que sigue al prefijo. El SDK 0.47 lo trata
 *   como texto y la firma nunca coincide (403 en TODAS las entregas), así que aquí se verifica con standardwebhooks.
 * Lanza WebhookVerificationError si la firma no es válida o el evento es viejo.
 */
export function verificarEvento(cuerpo: string, cabeceras: Record<string, string>, secreto: string): EventoVerificado {
  if (!secreto.startsWith('whsec_')) return validateEvent(cuerpo, cabeceras, secreto) as unknown as EventoVerificado
  let crudo: { type?: unknown }
  try {
    crudo = new Webhook(secreto).verify(cuerpo, cabeceras) as { type?: unknown }
  } catch (e) {
    if (e instanceof ErrorFirmaEstandar) throw new WebhookVerificationError(e.message)
    throw e
  }
  const tipo = String(crudo.type ?? '')
  const esquema = ESQUEMAS[tipo]
  if (!esquema) return { type: tipo, data: {} }
  return esquema.parse(crudo) as EventoVerificado
}
