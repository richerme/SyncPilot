# Modelo de datos y catálogo por migración

Un solo modelo de compras (`Purchase`) para pagos únicos y suscripciones. El acceso y la renovación son dos campos
distintos (patrón de `Subscription` en ProAura): cancelar solo cambia la renovación; el acceso lo quitan
`subscription.revoked` o un reembolso total.

## Modelos (`prisma/schema.prisma`)

```prisma
enum PurchaseKind {
  one_time
  subscription
}

enum AccessStatus {
  active   // tiene acceso
  expired  // subscription.revoked: terminó el periodo pagado o se revocó
  refunded // reembolso total (garantía de 7 días)
}

enum RenewalStatus {
  will_renew // se cobrará al terminar el periodo
  cancelled  // canceló: conserva el acceso hasta currentPeriodEnd y no se renueva
  past_due   // falló el cobro; Polar reintenta. El acceso sigue hasta revoked
}

/// Catálogo de venta. Producción lo necesita, así que sus filas van en una MIGRACIÓN, nunca solo en el seed.
/// Los ids de Polar NO van aquí: cambian entre sandbox y producción y viven en variables de entorno.
model Product {
  key             String       @id // 'main', 'pro_mensual'…
  name            String
  kind            PurchaseKind
  billingInterval String? // 'month' | 'year' (solo suscripciones)
  priceUsdCents   Int // termina en 7 o 9: 700, 1900, 4700, 9900
  active          Boolean      @default(true)

  purchases Purchase[]
}

/// Una fila por cosa comprada: un pago único o una suscripción (sus renovaciones actualizan la MISMA fila).
model Purchase {
  id                  String         @id @default(cuid())
  userId              String
  productKey          String
  kind                PurchaseKind
  accessStatus        AccessStatus   @default(active)
  renewalStatus       RenewalStatus? // null en pagos únicos
  polarOrderId        String?        @unique // pago único: la orden que dio el acceso
  polarSubscriptionId String?        @unique // suscripción
  polarCustomerId     String?
  currentPeriodEnd    DateTime? // suscripción: acceso pagado hasta aquí (solo informa; no decide el acceso)
  cancelRequestedAt   DateTime?
  accessEndedAt       DateTime?
  createdAt           DateTime       @default(now())
  updatedAt           DateTime       @updatedAt

  user    User    @relation(fields: [userId], references: [id], onDelete: Cascade)
  product Product @relation(fields: [productKey], references: [key])

  @@index([userId, accessStatus])
  @@index([productKey])
}

/// Idempotencia por id de evento (cabecera webhook-id). Se registra solo si el evento se procesó bien.
model WebhookEvent {
  id          String   @id // webhook-id
  type        String
  processedAt DateTime @default(now())
}

/// OPCIONAL: libro de ingresos. Una fila por order.paid (pago único, primer cobro y cada renovación).
/// Montos en la unidad mínima de la moneda, como los guarda Polar.
model Payment {
  id                  String   @id @default(cuid())
  polarOrderId        String   @unique
  productKey          String?
  polarSubscriptionId String?
  billingReason       String // 'purchase' | 'subscription_create' | 'subscription_cycle' | 'subscription_update'
  totalAmount         Int // lo que pagó el cliente (con impuestos)
  netAmount           Int // antes de impuestos
  taxAmount           Int
  currency            String
  createdAt           DateTime @default(now())

  @@index([createdAt])
}
```

En `User` agrega la relación inversa: `purchases Purchase[]`.

Por qué así y no como las skills viejas:
- `add-payments` tenía un enum de estados y `hasAccess` en `User`; `payall`, `status` como String y flags por
  producto en `User`. Eran incompatibles y los flags se desincronizaban (había que revisar a mano «¿tiene otra
  suscripción activa?» antes de revocar). Aquí el acceso se **calcula** desde `Purchase`.
- `userId` es obligatorio porque la cuenta existe antes del pago (patrón ProAura).

## Catálogo en una migración

ProAura perdió su primera compra real en producción porque el contenedor solo corre `prisma migrate deploy` y el
seed nunca se ejecuta allá: la tabla del catálogo estaba vacía y el webhook chocaba con la llave foránea
(aprendizaje del 30 nov, PRP-001). Por eso:

```bash
npx prisma migrate dev --create-only --name catalogo_productos
# editar prisma/migrations/<fecha>_catalogo_productos/migration.sql y agregar al final:
npx prisma migrate dev
```

```sql
-- Catálogo de venta. Idempotente: si la fila existe, solo se actualizan sus datos.
INSERT INTO "Product" ("key", "name", "kind", "billingInterval", "priceUsdCents", "active") VALUES
  ('main', 'Producto principal', 'one_time', NULL, 700, true),
  ('pro_mensual', 'App Pro (mensual)', 'subscription', 'month', 900, true)
ON CONFLICT ("key") DO UPDATE SET
  "name" = EXCLUDED."name",
  "kind" = EXCLUDED."kind",
  "billingInterval" = EXCLUDED."billingInterval",
  "priceUsdCents" = EXCLUDED."priceUsdCents",
  "active" = EXCLUDED."active";
```

- Cambiar un precio o agregar un producto = **migración nueva** con su `INSERT … ON CONFLICT` (nunca editar una
  migración ya aplicada) y el mismo cambio en Polar. Polar cobra su precio; la tabla es lo que muestra la página.
- Si además hay un `prisma/seed.ts` con las mismas filas para desarrollo, agrega una prueba que compare las dos
  listas (ProAura: `src/lib/semillas.test.ts`).
- Cada clave nueva del catálogo necesita su variable `POLAR_PRODUCT_ID_<CLAVE>` en `VARIABLE_ID` de
  `src/lib/polar.ts`, en `.env.local` (sandbox) y en Coolify (producción).

## Consultar el acceso

```ts
// src/features/cobro/acceso.ts
import { prisma } from '@/lib/db'

export async function tieneAcceso(userId: string, claves: readonly string[]): Promise<boolean> {
  const n = await prisma.purchase.count({ where: { userId, productKey: { in: [...claves] }, accessStatus: 'active' } })
  return n > 0
}
```

Para mostrar «Activo hasta [fecha]» o «Se renueva el [fecha]», lee `renewalStatus` y `currentPeriodEnd` de la
compra; el acceso se decide solo con `accessStatus`.
