---
name: polar
description: "Cobrar con Polar (Merchant of Record) en una app Next.js + Prisma de la fabrica: pagos unicos y suscripciones, checkout desde el servidor, webhook verificado (secretos whsec_ y polar_whs_), un solo modelo Purchase, catalogo por migracion, cancelacion con acceso hasta fin del periodo, reembolso de garantia y, si hace falta, un embudo con upsells y downsells. Activar cuando el usuario dice: cobrar, agrega pagos, Polar, checkout, suscripcion, webhook de Polar, embudo con upsell, garantia o reembolso, o cuando el webhook de Polar responde 403 o 500. NO usar para Stripe directo u otra pasarela, para reportes o metricas de ingresos, para el copy de la pagina de venta ni para el deploy (coolify-deployer)."
allowed-tools: Bash(npm *), Bash(npx *), Read, Write, Edit, Glob, Grep
---

# Polar: cobros con webhook verificado

Polar es el Merchant of Record (el vendedor legal; cobra impuestos) y corre sobre Stripe. Esta skill reemplaza a
`add-payments` y `payall`, que tenían 3 errores que ya rompieron producción: quitaban el acceso al cancelar, leían
campos en snake_case y daban 403 con secretos `whsec_`. Parte del código real del webhook de El Plan y del cobro de
ProAura.

| Referencia | Va a |
|---|---|
| `references/lib-polar.ts` | `src/lib/polar.ts`: cliente, ids por entorno, `crearCheckout`, `verificarEvento` |
| `references/webhook-route.ts` | `src/app/api/webhooks/polar/route.ts` |
| `references/schema.md` | modelos `Product`, `Purchase`, `WebhookEvent` (y `Payment`, opcional), migración del catálogo, `tieneAcceso` |

## Antes de empezar

- Login listo (skill `add-login`): `User` en Prisma y sesión.
- Dependencias con versión fija, sin `^`:
  ```bash
  npm install --save-exact @polar-sh/sdk@0.47.0 standardwebhooks@1.3.0
  ```
  `standardwebhooks` se declara aunque llegue con el SDK, porque el código lo importa (ProAura lo usaba sin declararlo).
- Variables, sin valores en el repo (`.env.local` en desarrollo, Coolify en producción):
  ```
  POLAR_ENVIRONMENT=sandbox        # production solo en el Coolify de producción
  POLAR_ACCESS_TOKEN=
  POLAR_WEBHOOK_SECRET=
  POLAR_PRODUCT_ID_<CLAVE>=        # una por producto del catálogo
  NEXT_PUBLIC_SITE_URL=
  ```

## Las 3 trampas que rompieron producción

### 1. El acceso se quita SOLO en `subscription.revoked`

Polar emite `subscription.canceled` también cuando la persona cancela a fin de periodo. Si quitas el acceso ahí,
quien ya pagó el mes lo pierde el mismo día.

```ts
case 'subscription.canceled':   // no se renueva; el acceso SIGUE hasta currentPeriodEnd
  return marcarRenovacion(sub, 'cancelled')
case 'subscription.uncanceled': // se arrepintió antes del fin del periodo
  return marcarRenovacion(sub, 'will_renew')
case 'subscription.updated':    // sincroniza renovación y fecha; nunca toca el acceso
  return sincronizar(sub)
case 'subscription.revoked':    // fin real del acceso
  return terminarAcceso({ polarSubscriptionId: sub.id }, 'expired')
```

### 2. Después de verificar, los campos vienen en camelCase

`validateEvent` (y los esquemas `$inboundSchema` del SDK) convierten el payload: `currentPeriodEnd` (ya como `Date`),
`cancelAtPeriodEnd`, `customerId`, `productId`, `checkoutId`, `subscriptionId`, `customer.email`,
`customer.externalId`. Leer `current_period_end` o `customer_id` da `undefined` sin ningún error. La **metadata** sí
conserva tus claves tal cual (`metadata.user_id`).

Tipa los datos con los tipos del SDK para que TypeScript lo atrape:

```ts
import type { Subscription } from '@polar-sh/sdk/models/components/subscription.js'
import type { Order } from '@polar-sh/sdk/models/components/order.js'
```

Caso real: El Plan lee `order.customerEmail`, que `Order` no tiene en el SDK 0.47; funciona solo por el respaldo
`customer.email`.

### 3. Los secretos `whsec_` dan 403 con `validateEvent` solo

La API de Polar entrega hoy secretos `whsec_<base64>`. El SDK 0.47 trata cualquier secreto como texto, y con `whsec_`
la firma nunca coincide: 403 en TODAS las entregas (las 15 de la primera compra del sandbox de ProAura).
`verificarEvento` (copia de `polar-webhook.ts` de ProAura, PR #4) verifica `whsec_` con `standardwebhooks` y deja
`polar_whs_` al SDK. Resumen (completo en `lib-polar.ts`):

```ts
if (!secreto.startsWith('whsec_')) return validateEvent(cuerpo, cabeceras, secreto)
const crudo = new Webhook(secreto).verify(cuerpo, cabeceras) // quita el prefijo y decodifica la llave
// y se parsea con el $inboundSchema del SDK de ese evento: la misma forma camelCase que validateEvent
```

Pruébalo como ProAura (`polar-webhook.test.ts`): la firma hecha con la llave decodificada pasa; la hecha con el texto
del secreto, un cuerpo alterado o un evento viejo fallan. Al subir de versión el SDK, corre esas pruebas antes de
tocar el desvío.

## Reglas del webhook

- **Fuente de verdad única.** El acceso nace y muere en el webhook. La página de éxito y el frontend nunca dan acceso;
  a lo más muestran el estado (`polar().checkouts.get({ id })` con el `checkout_id` de la URL, como
  `/api/checkout/status` de El Plan).
- **Idempotencia en dos capas.** (1) El id del evento (cabecera `webhook-id`) en `WebhookEvent`, registrado **solo si
  se procesó bien**. (2) Llaves únicas `polarOrderId` y `polarSubscriptionId`; en `subscription.active`, el mismo
  `currentPeriodEnd` con la compra ya activa es un reenvío, y uno distinto es una renovación.
- **`.trim()`** al secreto, al token y a cada id de producto que leas del entorno.
- **Responde rápido y con el código correcto.** 2xx a lo procesado, a los duplicados y a lo que no usas (tipos
  desconocidos incluidos). 5xx solo si el evento es tuyo y reintentar puede arreglarlo (BD caída, falta la variable
  del producto). 403 si la firma falla. Correos y avisos lentos van dentro de `try/catch` para que nunca tumben la
  respuesta (como `safeSend` de El Plan).
- **Polar apaga el endpoint tras 10 fallos seguidos** (`enabled: false`) y ya no entrega nada, ni los reenvíos.
  Después de cualquier caída, reactívalo (panel de Polar o `PATCH /v1/webhooks/endpoints/{id}` con
  `enabled: true`) y reenvía las entregas fallidas, de la más vieja a la más nueva.
- **Nunca registres el payload**: trae correos y datos de clientes. Los logs llevan el tipo de evento, la acción y el
  motivo.
- **La ruta queda fuera del proxy de sesión** (`src/proxy.ts`): la firma es su autenticación.
- **Marca los eventos en el endpoint de Polar.** Si `order.paid` no está marcado, nunca llega.
- **No te fíes solo de tus pruebas firmadas.** Con la primera compra del sandbox, revisa en Polar una entrega real
  (código y respuesta).

## Eventos

| Evento | Qué hace |
|---|---|
| `order.paid` | Pago único (`subscriptionId` null): crea la `Purchase` con acceso. Con suscripción: solo adelanta `currentPeriodEnd` (renovación). Opcional: fila en `Payment` (libro de ingresos). |
| `subscription.active` | Da el acceso de la suscripción (crea o reactiva la `Purchase`). Lee `cancelAtPeriodEnd` del payload; no lo fuerza a falso. |
| `subscription.updated`, `subscription.past_due` | Sincronizan `renewalStatus` (`past_due`, `cancelled` o `will_renew`) y la fecha. No tocan el acceso. |
| `subscription.canceled` | `renewalStatus = cancelled`. El acceso sigue hasta el fin del periodo. |
| `subscription.uncanceled` | `renewalStatus = will_renew`. |
| `subscription.revoked` | `accessStatus = expired`. El único evento que quita el acceso de una suscripción. |
| `order.refunded` | Si `status === 'refunded'` (total): `accessStatus = refunded` y, si es suscripción, `polar().subscriptions.revoke({ id })` en el mismo paso. Un reembolso parcial no quita nada. |
| `checkout.*`, `order.created` | Nunca dan acceso de suscripción. `checkout.updated` sirve, a lo más, para leads de carrito abandonado (El Plan). |

- El Plan da el acceso de los pagos únicos en `checkout.updated` con `status === 'succeeded'`. Aquí se usa
  `order.paid` porque trae el id de la orden, el mismo que llega en `order.refunded`, y no hace falta ligar checkout
  y orden aparte.
- `currentPeriodEnd` nunca retrocede, porque los eventos pueden llegar fuera de orden (`adelantarPeriodo`).

## Modelo de datos

Un solo `Purchase` para pagos únicos y suscripciones, con dos campos separados:
- `accessStatus`: `active`, `expired` o `refunded`. Es lo único que decide el acceso.
- `renewalStatus`: `will_renew`, `cancelled` o `past_due` (null en pagos únicos). Solo informa.

El acceso se calcula (`tieneAcceso(userId, claves)` en `schema.md`); no se guarda como flags en `User`. Así, revocar
una suscripción no afecta a otra activa y no hace falta código extra.

**Catálogo por migración.** La tabla `Product` (clave, nombre, tipo, precio en USD) se llena con un
`INSERT … ON CONFLICT` en una migración, nunca solo en el seed. Producción solo corre `migrate deploy`; sin esas filas
el webhook choca con la llave foránea (le pasó a ProAura el 30 nov con su catálogo de especialidades). Ver
`schema.md`.

## Flujo de compra

1. **La cuenta existe antes de pagar.** Con sesión, es la del usuario. Sin sesión (embudo), un formulario corto
   validado con Zod crea la cuenta `pending` (ProAura: `/api/registro`).
2. **El checkout se crea en el servidor** con `crearCheckout`: `products`, `customerEmail`, `externalCustomerId` y
   `metadata: { user_id, product_key }`. Polar copia la metadata a la orden y a la suscripción.
3. **El webhook liga la compra por `metadata.user_id`** (respaldo: `customer.externalId`), nunca por el correo: el
   comprador puede escribir otro en la página de pago.
4. **Cancelar y reactivar** desde la app con
   `polar().subscriptions.update({ id, subscriptionUpdate: { cancelAtPeriodEnd: true } })` (o `false`), como El
   Plan. Polar manda después `subscription.canceled` o `subscription.uncanceled`.

## Reglas de negocio del dueño

- **Nada gratis.** Ni planes gratis, ni pruebas (`allowTrial`, `trialInterval`), ni descuentos del 100 %. Polar le
  baneó la cuenta a un conocido del dueño por regalar sin vender. En su lugar, una oferta de entrada barata o un
  descuento parcial.
- **Garantía de 7 días** (máximo 15). El reembolso se hace en Polar y el webhook quita el acceso (`order.refunded`).
- **Cancelar cuando quiera**, con acceso hasta el fin del periodo pagado (trampa 1).
- **Precios en USD terminados en 7 o 9** (7, 19, 47, 99…). La página y Polar muestran la moneda local.

## Sandbox contra producción

- Son **entornos distintos**: otra organización, otro token, otros productos y otro secreto del webhook. Nunca
  mezcles ids.
- Los ids de producto salen **solo** del entorno (`POLAR_PRODUCT_ID_<CLAVE>`): nunca escritos en el código ni como
  valor por defecto (El Plan tiene ids de producción por defecto; no lo copies).
- `POLAR_ENVIRONMENT` vale `sandbox` por defecto; producción solo con `production` explícito en Coolify.
- Una organización de Polar por app. Así, un producto desconocido es un error de configuración y no ruido de otra app.

## Embudo con varios productos (opcional)

Lo útil de `payall`, sin sus errores. Cada producto es una fila del catálogo y tiene su propia `Purchase`:

```
/            main       (pago único)   → éxito: /upsell-1
/upsell-1    upsell1    (pago único)   → acepta: /upsell-2 · rechaza: /downsell-1
/downsell-1  downsell1  (pago único)   → /upsell-2
/upsell-2    upsell2    (sub anual)    → acepta: /gracias · rechaza: /downsell-2
/downsell-2  downsell2  (sub mensual)  → /gracias
```

- La ruta de éxito de cada producto va en `rutaExito` de `crearCheckout` (Polar le agrega `?checkout_id=`).
- En cada paso, el servidor lee el checkout anterior con `polar().checkouts.get({ id })` y pasa su
  `metadata.user_id` al siguiente. Nunca tomes el `user_id` del body ni de una cookie sin firmar.
- Los «flags por producto» de `payall` se vuelven un mapa de acceso calculado, no columnas en `User`:
  ```ts
  export const ACCESO = { pack: ['upsell1', 'downsell1'], app: ['upsell2', 'downsell2'] } as const
  const puedeUsarLaApp = await tieneAcceso(userId, ACCESO.app)
  ```
- Si vendes dos suscripciones al mismo cliente, revisa en el sandbox el ajuste `allow_multiple_subscriptions` de la
  organización.
- Errores de `payall` que no se repiten: revocar en `canceled`, leer snake_case, suponer secretos `polar_whs_`,
  `db push --accept-data-loss` en lugar de migraciones y flags en `User` que se desincronizan.

## Validación en el sandbox

Antes de pasar a producción, con cuentas de prueba (`correo+prueba1@…`):
- [ ] Pago único: hay acceso unos segundos después de volver de Polar.
- [ ] Suscripción: `subscription.active` crea la compra.
- [ ] Cancelar: sigue el acceso con «Activo hasta [fecha]»; reactivar vuelve a `will_renew`.
- [ ] `subscription.revoked` quita el acceso.
- [ ] Reembolso total: acceso `refunded` y suscripción revocada en Polar.
- [ ] Un evento reenviado a mano desde Polar no duplica nada.
- [ ] Una entrega real revisada en Polar: código 2xx y la respuesta esperada.
- [ ] `npm run typecheck` sin errores.
