// =============================================================================
// src/app/api/webhooks/polar/route.ts — el webhook es la ÚNICA fuente de verdad del acceso.
// Origen: webhook de El Plan (revoca solo en revoked; updated/uncanceled; order.paid) + cobro de ProAura
// (idempotencia por webhook-id, reembolso que revoca en Polar, cuenta ligada por id en la metadata).
// Modelos: references/schema.md (Product, Purchase, WebhookEvent y, opcional, Payment).
// La ruta queda FUERA del proxy de sesión: la firma es la autenticación.
// =============================================================================
import { NextResponse, type NextRequest } from 'next/server'
import { Prisma } from '@prisma/client'
import { WebhookVerificationError } from '@polar-sh/sdk/webhooks'
// Tipos del SDK: después de verificar, los campos vienen en camelCase (currentPeriodEnd, customerId, productId,
// subscriptionId…). Tiparlos así hace que TypeScript marque un `current_period_end` o un campo que no existe.
import type { Subscription } from '@polar-sh/sdk/models/components/subscription.js'
import type { Order } from '@polar-sh/sdk/models/components/order.js'
import { prisma } from '@/lib/db'
import { clavePorIdPolar, polar, secretoWebhook, verificarEvento } from '@/lib/polar'

export const dynamic = 'force-dynamic'

type Resultado = { ok: true; accion: string } | { ok: false; motivo: string }
type Renovacion = 'will_renew' | 'cancelled' | 'past_due'

export async function POST(req: NextRequest) {
  const secreto = secretoWebhook()
  if (!secreto) {
    console.error('[polar/webhook] falta POLAR_WEBHOOK_SECRET')
    return NextResponse.json({ error: 'no configurado' }, { status: 500 })
  }
  const cuerpo = await req.text()
  const cabeceras = Object.fromEntries(req.headers.entries())
  let ev: { type: string; data: unknown }
  try {
    ev = verificarEvento(cuerpo, cabeceras, secreto)
  } catch (e) {
    if (e instanceof WebhookVerificationError) return NextResponse.json({ error: 'firma inválida' }, { status: 403 })
    // Tipo que el SDK no conoce: 2xx para que Polar no lo reintente sin fin. Nunca se registra el payload.
    console.error('[polar/webhook] evento no reconocido', { error: e instanceof Error ? e.message.slice(0, 200) : String(e) })
    return NextResponse.json({ recibido: true, ignorado: true })
  }

  // Idempotencia 1: el id del evento (cabecera webhook-id). Polar reenvía el mismo evento varias veces.
  const eventoId = cabeceras['webhook-id']
  if (!eventoId) return NextResponse.json({ error: 'sin webhook-id' }, { status: 400 })
  if (await prisma.webhookEvent.findUnique({ where: { id: eventoId } })) return NextResponse.json({ recibido: true, accion: 'duplicado' })

  try {
    const r = await despachar(ev.type, ev.data)
    if (!r.ok) {
      // 5xx solo cuando el evento es nuestro y reintentar puede arreglarlo. No se registra: Polar lo reintenta.
      // Ojo: tras 10 fallos seguidos Polar apaga el endpoint (enabled: false).
      console.error('[polar/webhook] no procesado', { tipo: ev.type, motivo: r.motivo })
      return NextResponse.json({ error: r.motivo }, { status: 500 })
    }
    await registrarEvento(eventoId, ev.type)
    return NextResponse.json({ recibido: true, accion: r.accion })
  } catch (e) {
    console.error('[polar/webhook] error', { tipo: ev.type, error: e instanceof Error ? e.message.slice(0, 300) : String(e) })
    return NextResponse.json({ error: 'error al procesar' }, { status: 500 })
  }
}

async function despachar(tipo: string, data: unknown): Promise<Resultado> {
  switch (tipo) {
    case 'order.paid':
      return ordenPagada(data as Order)
    case 'subscription.active':
      return activar(data as Subscription)
    case 'subscription.updated':
    case 'subscription.past_due':
      return sincronizar(data as Subscription)
    // canceled = NO se renueva. El acceso SIGUE hasta currentPeriodEnd (Polar lo emite también al cancelar a fin
    // de periodo). NUNCA quites el acceso aquí.
    case 'subscription.canceled':
      return marcarRenovacion(data as Subscription, 'cancelled')
    case 'subscription.uncanceled':
      return marcarRenovacion(data as Subscription, 'will_renew')
    // revoked = fin real del acceso (terminó el periodo pagado o se revocó). El ÚNICO evento que lo quita.
    case 'subscription.revoked':
      return terminarAcceso({ polarSubscriptionId: (data as Subscription).id }, 'expired')
    case 'order.refunded':
      return reembolso(data as Order)
    default:
      return { ok: true, accion: 'ignorado' } // checkout.*, order.created…: nunca dan acceso
  }
}

// ---------- Pagos ----------

/** order.paid llega por CADA cobro: pago único, primer cobro de una suscripción y cada renovación. */
async function ordenPagada(o: Order): Promise<Resultado> {
  await registrarIngreso(o) // opcional: libro de ingresos
  if (o.subscriptionId) {
    // Suscripción: el acceso lo da subscription.active; aquí solo se adelanta la fecha de la renovación.
    if (o.subscription?.currentPeriodEnd) await adelantarPeriodo(o.subscriptionId, o.subscription.currentPeriodEnd)
    return { ok: true, accion: 'cobro_de_suscripcion' }
  }
  const producto = await productoDe(o.productId)
  if (!producto || producto.kind !== 'one_time') return { ok: false, motivo: 'producto desconocido' }
  const cuenta = await cuentaDe(o.metadata, o.customer.externalId)
  if (!cuenta) return { ok: false, motivo: 'sin cuenta para la compra' }
  // Idempotencia 2: polarOrderId es único.
  await prisma.purchase.upsert({
    where: { polarOrderId: o.id },
    create: { userId: cuenta.id, productKey: producto.key, kind: 'one_time', polarOrderId: o.id, polarCustomerId: o.customerId },
    update: {},
  })
  return { ok: true, accion: 'pago_unico' }
}

// ---------- Suscripciones ----------

async function activar(s: Subscription): Promise<Resultado> {
  const producto = await productoDe(s.productId)
  if (!producto || producto.kind !== 'subscription') return { ok: false, motivo: 'producto desconocido' }
  // Se lee del payload, no se fuerza a will_renew: si ya canceló, la cancelación pendiente se conserva (El Plan).
  const renewalStatus: Renovacion = s.cancelAtPeriodEnd ? 'cancelled' : 'will_renew'
  const existente = await prisma.purchase.findUnique({ where: { polarSubscriptionId: s.id } })
  if (existente) {
    // Idempotencia 2: mismo periodo y ya activa = reenvío; periodo distinto = renovación o reactivación.
    if (existente.accessStatus === 'active' && existente.currentPeriodEnd?.getTime() === s.currentPeriodEnd.getTime()) {
      return { ok: true, accion: 'sin_cambios' }
    }
    await prisma.purchase.update({
      where: { id: existente.id },
      data: { accessStatus: 'active', renewalStatus, currentPeriodEnd: s.currentPeriodEnd, accessEndedAt: null },
    })
    return { ok: true, accion: 'renovada' }
  }
  const cuenta = await cuentaDe(s.metadata, s.customer.externalId)
  if (!cuenta) return { ok: false, motivo: 'sin cuenta para la compra' }
  await prisma.purchase.create({
    data: {
      userId: cuenta.id,
      productKey: producto.key,
      kind: 'subscription',
      renewalStatus,
      polarSubscriptionId: s.id,
      polarCustomerId: s.customerId,
      currentPeriodEnd: s.currentPeriodEnd,
    },
  })
  return { ok: true, accion: 'suscripcion_creada' }
}

/** updated / past_due: sincroniza renovación y fecha. NUNCA toca el acceso. */
async function sincronizar(s: Subscription): Promise<Resultado> {
  const renewalStatus: Renovacion = s.status === 'past_due' ? 'past_due' : s.cancelAtPeriodEnd ? 'cancelled' : 'will_renew'
  const n = await prisma.purchase.updateMany({ where: { polarSubscriptionId: s.id }, data: { renewalStatus } })
  await adelantarPeriodo(s.id, s.currentPeriodEnd)
  return { ok: true, accion: n.count ? 'sincronizada' : 'sin_compra_local' }
}

async function marcarRenovacion(s: Subscription, renewalStatus: 'cancelled' | 'will_renew'): Promise<Resultado> {
  const n = await prisma.purchase.updateMany({
    where: { polarSubscriptionId: s.id },
    data: { renewalStatus, cancelRequestedAt: renewalStatus === 'cancelled' ? new Date() : null },
  })
  await adelantarPeriodo(s.id, s.currentPeriodEnd)
  return { ok: true, accion: n.count ? renewalStatus : 'sin_compra_local' }
}

// ---------- Fin del acceso y reembolsos ----------

async function terminarAcceso(
  donde: { polarSubscriptionId: string } | { polarOrderId: string },
  estado: 'expired' | 'refunded',
): Promise<Resultado> {
  // expired solo desde active; refunded desde cualquier estado menos refunded. Repetirlo no cambia nada.
  const desde = estado === 'refunded' ? { not: 'refunded' as const } : ('active' as const)
  const n = await prisma.purchase.updateMany({
    where: { ...donde, accessStatus: desde },
    data: { accessStatus: estado, accessEndedAt: new Date() },
  })
  return { ok: true, accion: n.count ? estado : 'sin_cambios' }
}

/** Garantía de 7 días: el reembolso TOTAL quita el acceso. Uno parcial no. */
async function reembolso(o: Order): Promise<Resultado> {
  if (o.status !== 'refunded') return { ok: true, accion: 'reembolso_parcial' }
  if (!o.subscriptionId) return terminarAcceso({ polarOrderId: o.id }, 'refunded')
  const compra = await prisma.purchase.findUnique({ where: { polarSubscriptionId: o.subscriptionId } })
  if (compra?.accessStatus === 'active') {
    // ProAura no confía en que el reembolso termine la suscripción: la revoca en el mismo paso.
    try {
      await polar().subscriptions.revoke({ id: o.subscriptionId })
    } catch (e) {
      // Ya revocada u otro error: igual se quita el acceso aquí; el subscription.revoked que llegue no cambia nada.
      console.error('[polar/webhook] no se pudo revocar en Polar', { error: e instanceof Error ? e.message.slice(0, 200) : String(e) })
    }
  }
  return terminarAcceso({ polarSubscriptionId: o.subscriptionId }, 'refunded')
}

// ---------- Ayudantes ----------

async function productoDe(polarProductId: string | null) {
  const clave = clavePorIdPolar(polarProductId)
  return clave ? prisma.product.findUnique({ where: { key: clave } }) : null
}

/**
 * La cuenta se crea ANTES del pago y su id viaja en metadata.user_id (Polar copia la metadata del checkout a la
 * orden y a la suscripción) y en externalCustomerId (customer.externalId). Nunca se busca por el correo: el
 * comprador puede escribir otro en la página de pago.
 */
async function cuentaDe(metadata: Record<string, unknown>, externalId?: string | null) {
  const id = typeof metadata.user_id === 'string' ? metadata.user_id : externalId ?? null
  return id ? prisma.user.findUnique({ where: { id }, select: { id: true } }) : null
}

/** La fecha nunca retrocede: los eventos pueden llegar fuera de orden. */
async function adelantarPeriodo(polarSubscriptionId: string, fin: Date) {
  await prisma.purchase.updateMany({
    where: { polarSubscriptionId, OR: [{ currentPeriodEnd: null }, { currentPeriodEnd: { lt: fin } }] },
    data: { currentPeriodEnd: fin },
  })
}

/** Opcional (modelo Payment): una fila por cobro, idempotente por polarOrderId. Montos en la unidad mínima de la
 *  moneda, como los guarda Polar (CLP no lleva decimales: ver fromPolarAmount en El Plan). */
async function registrarIngreso(o: Order) {
  await prisma.payment.upsert({
    where: { polarOrderId: o.id },
    create: {
      polarOrderId: o.id,
      productKey: clavePorIdPolar(o.productId),
      polarSubscriptionId: o.subscriptionId,
      billingReason: o.billingReason,
      totalAmount: o.totalAmount,
      netAmount: o.netAmount,
      taxAmount: o.taxAmount,
      currency: o.currency.toUpperCase(),
    },
    update: {},
  })
}

async function registrarEvento(id: string, type: string) {
  try {
    await prisma.webhookEvent.create({ data: { id, type } })
  } catch (e) {
    // Dos entregas simultáneas del mismo evento: la segunda choca con la llave y no pasa nada.
    if (!(e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002')) throw e
  }
}
