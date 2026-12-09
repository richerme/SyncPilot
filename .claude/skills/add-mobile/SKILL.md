---
name: add-mobile
description: "Volver instalable una app Next.js 16 de la fábrica (PWA) y mandarle notificaciones push (Web Push con VAPID) que también lleguen al iPhone: service worker escrito a mano y sin fetch handler, manifest y metadata con la Metadata API, suscripción ligada a la sesión, envío con web-push configurado al enviar y la llave privada VAPID fuera del build y de la imagen. Usar cuando el usuario diga: hazla instalable, agrega PWA, notificaciones push, que le llegue un aviso al teléfono, instalar en el celular, service worker, manifest, VAPID. NO usar para correos (add-emails), apps nativas (React Native, Flutter, tiendas de apps), ni para avisos que solo se ven dentro de la app (eso es una tabla y un componente, sin push)."
allowed-tools: Bash(npm *), Bash(npx *), Bash(node *), Read, Write, Edit, Glob, Grep
---

# Add Mobile: PWA instalable + push

Las reglas de iOS salen de la skill original (14 commits de debugging en producción) y Business OS
(BOS) las sigue en su PWA. El resto se corrigió con la auditoría del 1 dic 2026 y con el arreglo de la
llave VAPID de BOS del 7 dic 2026.

**Requisitos:** login con Auth.js (`auth` de `src/lib/auth.ts`) y `prisma` de `src/lib/db.ts`.
Dependencias con versión exacta. Son las del lock de BOS: antes de fijarlas, revisa en npm que no
haya una versión más nueva ni CVE críticos.

```bash
npm install --save-exact web-push@3.6.7
npm install --save-dev --save-exact @types/web-push@3.6.4
```

## Reglas de iOS (no negociables)

1. **Nada de next-pwa, Serwist ni Workbox.** El service worker se escribe a mano en `public/sw.js`.
2. **El service worker nunca intercepta fetch.** No lleva `addEventListener('fetch')`: eso rompe la
   PWA en iOS Safari. Solo atiende install/activate (limpiar cachés), push, notificationclick y
   pushsubscriptionchange.
3. **Se registra con URL absoluta:** `${window.location.origin}/sw.js` con `scope: '/'`. iOS
   rechaza el registro si en el camino hay una redirección 307.
4. **Nada redirige `/sw.js`, el manifest ni los íconos.** Si el matcher de `src/proxy.ts` es amplio,
   déjalos pasar al inicio de `proxy()`, igual que ProAura deja pasar `/api/salud`
   (`proaura-salud/src/proxy.ts:12`). Si la app pone CSP, agrega `worker-src 'self'`.
5. **`<PWARegister />` vive en el layout** (BOS: `src/app/(main)/layout.tsx:12`). Si alguien lo
   quita, todo deja de funcionar sin ningún error.
6. **En iPhone el push solo existe con la app instalada en la pantalla de inicio** (iOS 16.4 o
   posterior). El permiso se pide en el `onClick` de un botón, nunca al cargar la página.
7. **La llave pública se convierte a `Uint8Array`** antes de `pushManager.subscribe`. Es un gotcha
   que la skill original ya había resuelto. BOS pasa el string directo
   (`src/features/push/hooks/usePushNotifications.ts:33`). Con `Uint8Array` funciona en todos.
8. **Apple falla en silencio.** Los endpoints de `web.push.apple.com` a veces fallan sin
   `statusCode`. Esa suscripción se borra.
9. **El par VAPID se genera una sola vez.** Si cambias el par, todas las suscripciones dejan de
   servir y cada usuario tiene que volver a activar los avisos.

## Llaves VAPID: qué llega al build y qué no

| Variable | Dónde vive | Por qué |
|---|---|---|
| `VAPID_PRIVATE_KEY` | Solo en runtime: Coolify y `.env.local` | Es secreta. Nunca va en `deploy.yml`, en el `Dockerfile` ni en la imagen |
| `NEXT_PUBLIC_VAPID_PUBLIC_KEY` | Variable del repo (`vars.`, no secret) → `build-args` → `ARG`+`ENV` del builder. También en Coolify y en `.env.local`, con el mismo valor | No es secreta, pero Next la incrusta en el bundle durante `next build`: si no llega al build, el navegador no la tiene |
| `VAPID_SUBJECT` | Coolify y `.env.local` | `mailto:` de un buzón de la empresa o la URL `https://` del sitio. web-push rechaza cualquier otra cosa |

- **Así quedó BOS desde el 7 dic (commit 63d7c38).** Antes, la privada iba como build-arg en el
  workflow y el Dockerfile la copiaba a un `ENV`, así que también quedaba dentro de la imagen de
  GHCR. Se quitó de los dos y se rotó el par. Hoy el `Dockerfile` (etapa builder) declara solo
  `ARG`/`ENV` de `NEXT_PUBLIC_VAPID_PUBLIC_KEY` y `NEXT_PUBLIC_SITE_URL`, y `.github/workflows/deploy.yml`
  pasa solo esas dos desde `vars.`.
- **El build no necesita la privada** porque `setVapidDetails` se llama dentro de la función que
  envía. Si lo llamas a nivel de módulo, `next build` importa la ruta, web-push valida unas llaves
  vacías y lanza error, y el build truena en GitHub Actions.
- **En Coolify las tres van como variables de runtime.** No uses `is_build_time` en una app Docker
  Image: la API responde 422.
- **Para generar el par sin que la privada salga en pantalla**, escríbelo directo en `.env.local`
  (que ya está en `.gitignore`). Después sube la pública a Variables del repo y las tres a Coolify,
  leyéndolas del archivo:

```bash
node -e "const k=require('web-push').generateVAPIDKeys();require('fs').appendFileSync('.env.local','\nNEXT_PUBLIC_VAPID_PUBLIC_KEY='+k.publicKey+'\nVAPID_PRIVATE_KEY='+k.privateKey+'\n')"
```

```dockerfile
# Dockerfile, etapa builder (junto a los otros NEXT_PUBLIC_*)
ARG NEXT_PUBLIC_VAPID_PUBLIC_KEY
ENV NEXT_PUBLIC_VAPID_PUBLIC_KEY=$NEXT_PUBLIC_VAPID_PUBLIC_KEY
```

```yaml
# .github/workflows/deploy.yml, paso docker/build-push-action
          build-args: |
            NEXT_PUBLIC_VAPID_PUBLIC_KEY=${{ vars.NEXT_PUBLIC_VAPID_PUBLIC_KEY }}
```

## Archivos

### 1. Modelo (`prisma/schema.prisma`)

```prisma
model PushSubscription {
  id        String   @id @default(cuid())
  userId    String
  user      User     @relation(fields: [userId], references: [id], onDelete: Cascade)
  endpoint  String   @unique
  p256dh    String
  auth      String
  createdAt DateTime @default(now())

  @@index([userId])
}
// y en User: pushSubscriptions PushSubscription[]
```

Migración: `npx prisma migrate dev --name push_subscriptions`. Un historial de avisos dentro de la
app es otra tabla: agrégala solo si te la piden.

### 2. Manifest (`src/app/manifest.ts`)

Next lo sirve en `/manifest.webmanifest` y pone el `<link rel="manifest">` por su cuenta. BOS usa la
otra forma válida: `public/manifest.json` más `manifest: '/manifest.json'` en la metadata
(`src/app/layout.tsx:7`).

```ts
import type { MetadataRoute } from 'next'

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: 'Nombre de la app',
    short_name: 'App',
    start_url: '/',
    scope: '/',
    display: 'standalone',
    background_color: '#0a0a0f',
    theme_color: '#0a0a0f',
    lang: 'es',
    icons: [
      { src: '/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: '/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
      { src: '/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
    ],
  }
}
```

### 3. Metadata del layout raíz (`src/app/layout.tsx`)

No pongas `<link>` ni `<meta>` a mano en el `<head>`. Next 16 genera las etiquetas con la Metadata
API: con `capable: true` emite `mobile-web-app-capable`, y el modo app lo da `display: 'standalone'`
del manifest. BOS: `src/app/layout.tsx:4-24`.

```ts
import type { Metadata, Viewport } from 'next'

export const metadata: Metadata = {
  title: 'Nombre de la app',
  icons: { icon: '/icon-192.png', apple: '/icon-180.png' },
  appleWebApp: { capable: true, title: 'Nombre de la app', statusBarStyle: 'black-translucent' },
}

export const viewport: Viewport = {
  themeColor: '#0a0a0f',
  width: 'device-width',
  initialScale: 1,
  viewportFit: 'cover',
}
```

### 4. Service worker (`public/sw.js`)

```js
// SIN fetch handler: rompe la PWA en iOS Safari.
const CACHE = 'app-v1'

self.addEventListener('install', () => self.skipWaiting())

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((names) => Promise.all(names.filter((n) => n !== CACHE).map((n) => caches.delete(n))))
      .then(() => self.clients.claim()),
  )
})

self.addEventListener('push', (event) => {
  if (!event.data) return
  let d
  try { d = event.data.json() } catch { d = { title: 'Aviso', body: event.data.text() } }
  event.waitUntil(
    self.registration.showNotification(d.title || 'Aviso', {
      body: d.body || '',
      icon: '/icon-192.png',
      badge: '/icon-192.png',
      data: { url: d.url || '/' },
    }),
  )
})

self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  const url = event.notification.data?.url || '/'
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
      for (const c of list) {
        if ('focus' in c) { c.focus(); if ('navigate' in c) c.navigate(url); return }
      }
      return self.clients.openWindow(url)
    }),
  )
})

// El navegador invalidó la suscripción: se renueva y se guarda (el fetch lleva la cookie de sesión).
self.addEventListener('pushsubscriptionchange', (event) => {
  const options = event.oldSubscription?.options
  if (!options) return
  event.waitUntil(
    self.registration.pushManager.subscribe(options).then((sub) =>
      fetch('/api/push/subscribe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(sub.toJSON()),
      }),
    ),
  )
})
```

### 5. Registro (`src/shared/components/PWARegister.tsx`)

Es igual al de BOS (`src/shared/components/PWARegister.tsx`): un componente cliente que, en un
`useEffect`, hace ``navigator.serviceWorker.register(`${window.location.origin}/sw.js`, { scope: '/' })``
y llama `registration.update()` cada hora. Va en el layout que envuelve las páginas de la app (regla 5).

### 6. Envío (`src/lib/push.ts`)

```ts
import webpush, { WebPushError } from 'web-push'
import { prisma } from '@/lib/db'

let configurado = false

// Se llama al enviar, NUNCA a nivel de módulo: next build no tiene (ni necesita) las llaves.
function configurarVapid() {
  if (configurado) return
  const publica = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY
  const privada = process.env.VAPID_PRIVATE_KEY
  const sujeto = process.env.VAPID_SUBJECT
  if (!publica || !privada || !sujeto) throw new Error('[push] faltan variables VAPID')
  webpush.setVapidDetails(sujeto, publica, privada)
  configurado = true
}

export type AvisoPush = { title: string; body?: string; url?: string }

export async function enviarPush(userId: string, aviso: AvisoPush): Promise<number> {
  configurarVapid()
  const subs = await prisma.pushSubscription.findMany({ where: { userId } })
  const payload = JSON.stringify({ title: aviso.title, body: aviso.body ?? '', url: aviso.url ?? '/' })
  const res = await Promise.allSettled(
    subs.map((s) => webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, payload)),
  )
  const muertas = subs.filter((s, i) => {
    const r = res[i]
    if (r.status === 'fulfilled') return false
    const status = r.reason instanceof WebPushError ? r.reason.statusCode : undefined
    if (status === 404 || status === 410) return true // suscripción vencida o borrada
    return status === undefined && new URL(s.endpoint).hostname.endsWith('push.apple.com') // regla 8
  })
  if (muertas.length) await prisma.pushSubscription.deleteMany({ where: { id: { in: muertas.map((s) => s.id) } } })
  return res.filter((r) => r.status === 'fulfilled').length
}
```

- **Un 401 o 403 casi siempre son llaves VAPID mal puestas o rotadas.** No borres la suscripción:
  revisa la configuración. BOS solo borra con 410 (`src/lib/push.ts:42-51`).
- **En los logs solo van el `userId`, el conteo y el `statusCode`.** Nunca el endpoint, `p256dh`,
  `auth` ni el contenido del aviso.
- **`enviarPush` se llama desde el servidor:** server actions, webhooks o tareas programadas. Si
  necesitas una ruta que envíe, va con sesión (como `src/app/api/push/send/route.ts` de BOS) o con
  un secreto de entorno comparado con `timingSafeEqual`.

### 7. Suscripción (`src/app/api/push/subscribe/route.ts`)

El usuario sale de la sesión, nunca de un `userId` en el body. Sin sesión, la ruta responde 401. El
endpoint se valida contra los servicios de push conocidos porque el servidor le va a hacer POST (así
se evita un SSRF). Parte de la ruta de BOS (`src/app/api/push/subscribe/route.ts`), con dos cambios:
el `update` reasigna `userId`, por si el dispositivo cambió de cuenta, y el endpoint se valida. Usa
Zod 3.25 (el del template: AI SDK 4.3 pide zod 3), con `z.string().url()`.

```ts
import { NextResponse } from 'next/server'
import { z } from 'zod'
import { auth } from '@/lib/auth'
import { prisma } from '@/lib/db'

const HOSTS = ['fcm.googleapis.com', 'updates.push.services.mozilla.com', 'web.push.apple.com']
const endpointPush = z.string().url().refine((u) => {
  const { protocol, hostname } = new URL(u)
  return protocol === 'https:' && (HOSTS.includes(hostname) || hostname.endsWith('.notify.windows.com'))
})
const alta = z.object({ endpoint: endpointPush, keys: z.object({ p256dh: z.string().min(1), auth: z.string().min(1) }) })
const baja = z.object({ endpoint: endpointPush })

async function usuario() {
  return (await auth())?.user?.id ?? null
}

export async function POST(req: Request) {
  const userId = await usuario()
  if (!userId) return NextResponse.json({ error: 'No autorizado' }, { status: 401 })
  const p = alta.safeParse(await req.json().catch(() => null))
  if (!p.success) return NextResponse.json({ error: 'Suscripción inválida' }, { status: 400 })
  const { endpoint, keys } = p.data
  await prisma.pushSubscription.upsert({
    where: { endpoint },
    create: { userId, endpoint, p256dh: keys.p256dh, auth: keys.auth },
    update: { userId, p256dh: keys.p256dh, auth: keys.auth },
  })
  return NextResponse.json({ ok: true })
}

export async function DELETE(req: Request) {
  const userId = await usuario()
  if (!userId) return NextResponse.json({ error: 'No autorizado' }, { status: 401 })
  const p = baja.safeParse(await req.json().catch(() => null))
  if (!p.success) return NextResponse.json({ error: 'Falta el endpoint' }, { status: 400 })
  await prisma.pushSubscription.deleteMany({ where: { userId, endpoint: p.data.endpoint } })
  return NextResponse.json({ ok: true })
}
```

### 8. Botón «Activar avisos» (`src/features/push/`)

```ts
'use client'

function llaveAUint8Array(base64url: string) {
  const base64 = (base64url + '='.repeat((4 - (base64url.length % 4)) % 4)).replace(/-/g, '+').replace(/_/g, '/')
  return Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))
}

/** Solo desde el onClick de un botón (regla 6). false = sin soporte o sin permiso. */
export async function activarAvisos(): Promise<boolean> {
  if (!('serviceWorker' in navigator) || !('PushManager' in window)) return false // iPhone sin instalar
  if ((await Notification.requestPermission()) !== 'granted') return false
  const llave = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY
  if (!llave) throw new Error('[push] NEXT_PUBLIC_VAPID_PUBLIC_KEY no llegó al build')
  const reg = await navigator.serviceWorker.ready
  const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: llaveAUint8Array(llave) })
  const r = await fetch('/api/push/subscribe', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(sub.toJSON()),
  })
  return r.ok
}
```

Para desactivar, haz `DELETE` a la misma ruta con `{ endpoint }` y después `sub.unsubscribe()`. Si
`activarAvisos` devuelve `false` en un iPhone, muestra: «Instala la app en tu pantalla de inicio
(Compartir → Agregar a inicio) para recibir avisos».

## Varias apps instalables en un dominio (SW y manifest por slug)

Es el plan de ProAura para su tarjeta por profesional en `card.…/{slug}/` (PRP-001, fase 3 y
Gotchas). Todavía no tiene código.
- **Cada slug lleva su propio service worker,** servido en `/{slug}/sw.js` para que su scope sea
  `/{slug}/`. Va en un Route Handler `…/[slug]/sw.js/route.ts` con
  `Content-Type: text/javascript`. Se registra con `${window.location.origin}/${slug}/sw.js` y
  ``scope: `/${slug}/` ``.
- **Cada slug lleva su manifest** con `id`, `start_url` y `scope` propios, en otro Route Handler:
  `manifest.ts` solo funciona en la raíz de `app/`. Se enlaza con `generateMetadata`, usando
  ``manifest: `/${slug}/manifest.webmanifest` ``.
- **La URL canónica, y la del QR, termina en `/`.** Next quita la diagonal final por defecto, y la
  app instalada abriría fuera de su scope (`skipTrailingSlashRedirect` en `next.config.ts` y la
  redirección en el proxy).
- **Si el proxy reescribe por host** (ProAura: `src/proxy.ts`), deja pasar `sw.js` y el manifest
  sin redirigir ni pedir contraseña.
- **Funcionar sin internet exige un fetch handler**, y eso choca con la regla 2. Es una excepción
  que se prueba en un iPhone real antes de darla por buena.

## Verificación

- **El build pasa sin las variables VAPID en el entorno.** Corre `npm run build` sin ellas: así
  compruebas que nada las lee al importar.
- **La llave privada no aparece en el código de despliegue:**
  `grep -n VAPID_PRIVATE_KEY Dockerfile .github/workflows/deploy.yml` no devuelve nada.
- **En Chrome DevTools → Application** el manifest no marca errores, y el service worker está
  activo y sin fetch handler.
- **En un teléfono real** el aviso llega. En Android: instalar y activar. En iPhone: Compartir →
  Agregar a inicio, abrir desde el ícono, tocar «Activar avisos» y mandar uno de prueba con
  `enviarPush`.
- **Al terminar, dile al usuario en palabras simples qué le toca:** los íconos (192, 512 y 180 para
  Apple) y probar en su teléfono.
