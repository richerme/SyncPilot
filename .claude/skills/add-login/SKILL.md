---
name: add-login
description: "Login de la fábrica con Auth.js v5 (next-auth 5.0.0-beta.32 fija): registro y entrada con correo y contraseña validados con Zod, Google opcional, sesión JWT y rutas protegidas con src/proxy.ts de Next 16. Usar cuando el usuario diga: necesito login, registro, que los usuarios creen cuenta, autenticación, proteger rutas, entrar con Google. NO usar para recuperar contraseña ni verificar correo (esta skill no los construye: van aparte, con add-emails), ni para los modelos de negocio (database)."
allowed-tools: Read, Write, Edit, Bash
---

# Login con Auth.js v5

**NO preguntes. Ejecuta el camino completo.** Construye login, registro, logout, Google opcional y rutas protegidas. Recuperar la contraseña no entra aquí.

## Reglas
1. **Versión fija:** `next-auth@5.0.0-beta.32`, sin `^`. La beta.30 trae 2 CVE críticos y ProAura corre la beta.32 (`proaura-salud/package.json`). Si quieres subir de beta, revisa antes sus avisos de seguridad.
2. **Next 16 usa `src/proxy.ts`, no `middleware.ts`.** Borra el `src/middleware.ts` del template. El proxy solo redirige rápido: cada página, Server Action o Route Handler que lea datos privados llama a `auth()` por su cuenta. El layout no basta, porque no se vuelve a ejecutar en cada navegación.
3. **Zod** en el registro y en `authorize()`: correo `trim().toLowerCase().email().max(120)` y contraseña de 8 a 72 caracteres (bcrypt corta a los 72 bytes).
4. **`trustHost: true`.** Detrás de Traefik/Coolify, sin esto Auth.js rechaza el host (UntrustedHost) en producción.
5. **Sin enumeración de correos.** El login responde lo mismo si el correo no existe, no tiene contraseña o la contraseña falla (ProAura: `src/features/cuenta/credenciales.ts`). El registro nunca dice «ese correo ya está registrado»: usa el mensaje neutro de abajo. Sin verificación por correo, el registro no puede ser 100 % neutro. Si eso importa, agrega verificación con add-emails, con la misma respuesta «revisa tu correo» en los dos casos.
6. **HTTP 431: el avatar nunca entra al JWT.** NextAuth copia `user.image` a `token.picture`; con una imagen grande la cookie rebasa el límite de cabeceras. Pon `image: null` en `authorize`, `delete token.picture` en `jwt` y `session.user.image = null` en `session`. La foto vive en almacenamiento de objetos (volumen de Coolify o S3/R2), y en `User.image` queda solo una URL corta. Nunca se arregla subiendo el límite de cabeceras.
7. Nunca actives `allowDangerousEmailAccountLinking`: uniría una cuenta de Google con una de contraseña solo porque el correo coincide.

## 1. Dependencias y schema
```bash
npm install --save-exact next-auth@5.0.0-beta.32 bcryptjs@3.0.3
# zod: usa el que ya tenga el proyecto; si no hay, zod@3.25.76 (el de BOS; la skill ai necesita zod 3)
```
- bcryptjs 3 trae sus tipos: no instales `@types/bcryptjs`.
- Para Google, fija también `@auth/prisma-adapter` en versión exacta. `npm ls @auth/core` debe mostrar una sola versión (next-auth beta.32 usa `@auth/core` 0.41.3).
- En `prisma/schema.prisma` agrega `hashedPassword String?` a `User` y corre `npx prisma migrate dev --name login_con_password` (reglas de la skill database).

## 2. `src/lib/auth.ts`
```ts
import NextAuth from 'next-auth'
import Credentials from 'next-auth/providers/credentials'
import Google from 'next-auth/providers/google'
import { PrismaAdapter } from '@auth/prisma-adapter'
import bcrypt from 'bcryptjs'
import { z } from 'zod'
import { prisma } from '@/lib/db'

export const Credenciales = z.object({
  email: z.string().trim().toLowerCase().email().max(120),
  password: z.string().min(8).max(72),
})

export const { handlers, auth, signIn, signOut } = NextAuth({
  trustHost: true,
  adapter: PrismaAdapter(prisma), // solo hace falta con Google
  session: { strategy: 'jwt' }, // Credentials exige JWT
  pages: { signIn: '/login' },
  providers: [
    Google, // lee AUTH_GOOGLE_ID y AUTH_GOOGLE_SECRET; quítalo (y el adapter) si no hay Google
    Credentials({
      credentials: { email: {}, password: {} },
      async authorize(c) {
        const p = Credenciales.safeParse(c)
        if (!p.success) return null
        const u = await prisma.user.findUnique({ where: { email: p.data.email } })
        if (!u?.hashedPassword || !(await bcrypt.compare(p.data.password, u.hashedPassword))) return null
        return { id: u.id, email: u.email, name: u.name, image: null } // regla 6
      },
    }),
  ],
  callbacks: {
    jwt({ token, user }) {
      if (user?.id) token.uid = user.id
      delete token.picture // regla 6
      return token
    },
    session({ session, token }) {
      if (typeof token.uid === 'string') session.user.id = token.uid
      session.user.image = null // regla 6
      return session
    },
  },
})
```
La ruta `src/app/api/auth/[...nextauth]/route.ts` del template se queda igual: `export const { GET, POST } = handlers`.

## 3. `src/proxy.ts` (y borrar `src/middleware.ts`)
```ts
import { NextResponse } from 'next/server'
import { auth } from '@/lib/auth'

export default auth((req) => {
  if (!req.auth) return NextResponse.redirect(new URL('/login', req.nextUrl.origin))
})

export const config = { matcher: ['/dashboard/:path*', '/settings/:path*'] }
```
En Next 16 el proxy corre en Node, así que importar `@/lib/auth` (con Prisma y bcryptjs) ya no obliga a partir la config para Edge.

## 4. `src/features/auth/actions.ts`
```ts
'use server'

import { AuthError } from 'next-auth'
import { Prisma } from '@prisma/client'
import bcrypt from 'bcryptjs'
import { z } from 'zod'
import { prisma } from '@/lib/db'
import { Credenciales, signIn, signOut } from '@/lib/auth'

type Estado = { error?: string }
const MENSAJE_LOGIN = 'Correo o contraseña incorrectos.'
const MENSAJE_REGISTRO = 'No pudimos crear la cuenta con esos datos. Si ya tienes una, inicia sesión.'
const Registro = Credenciales.extend({ name: z.string().trim().min(1).max(80) })

export async function entrar(_: Estado, f: FormData): Promise<Estado> {
  try {
    await signIn('credentials', { email: String(f.get('email') ?? ''), password: String(f.get('password') ?? ''), redirectTo: '/dashboard' })
  } catch (e) {
    if (e instanceof AuthError) return { error: MENSAJE_LOGIN }
    throw e // el redirect de un login correcto
  }
  return {}
}

export async function registrar(_: Estado, f: FormData): Promise<Estado> {
  const p = Registro.safeParse({ name: f.get('name'), email: f.get('email'), password: f.get('password') })
  if (!p.success) return { error: 'Revisa tus datos: nombre, un correo válido y una contraseña de 8 a 72 caracteres.' }
  try {
    await prisma.user.create({ data: { name: p.data.name, email: p.data.email, hashedPassword: await bcrypt.hash(p.data.password, 12) } })
  } catch (e) {
    // P2002 = el correo ya existe (unique). Mismo mensaje neutro, sin decir que existe (regla 5).
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') return { error: MENSAJE_REGISTRO }
    throw e
  }
  await signIn('credentials', { email: p.data.email, password: p.data.password, redirectTo: '/dashboard' })
  return {}
}

export async function entrarConGoogle() {
  await signIn('google', { redirectTo: '/dashboard' })
}

export async function salir() {
  await signOut({ redirectTo: '/login' })
}
```

## 5. Formularios y páginas
- `src/features/auth/components/LoginForm.tsx` (`'use client'`): `const [estado, accion, pendiente] = useActionState(entrar, {})` de React 19, un `<form action={accion}>` con `email` (`autoComplete="email"`) y `password` (`autoComplete="current-password"`, `maxLength={72}`), `estado.error` con `role="alert"` y el botón deshabilitado mientras `pendiente`. Aparte, `<form action={entrarConGoogle}>` con su botón.
- `SignupForm.tsx`: lo mismo con `registrar`, el campo `name` y `autoComplete="new-password"`.
- Ningún enlace a «Olvidé mi contraseña» mientras no exista ese flujo.
- Las páginas `src/app/(auth)/login/page.tsx` y `signup/page.tsx` del template montan estos formularios. Si ya hay sesión, hacen `redirect('/dashboard')` con `await auth()`.
- En el servidor la sesión se lee con `await auth()`. Si un componente de cliente necesita al usuario, recíbelo por props; para eso no hace falta `SessionProvider`.

## 6. Variables y cierre
- Pon las variables en `.env.local` y en Coolify, sin valores en el código: `AUTH_SECRET` (genérala con `npx auth secret`) y, con Google, `AUTH_GOOGLE_ID` y `AUTH_GOOGLE_SECRET`. En Google Cloud la URI de redirección es `<dominio>/api/auth/callback/google`, una para local y otra para producción.
- Prueba en el navegador: registro, logout, login correcto, login con la contraseña mala (mensaje neutro), registro con un correo repetido (mensaje neutro), `/dashboard` sin sesión (redirige a `/login`). Revisa también que la cookie de sesión (`authjs.session-token`, o `__Secure-authjs.session-token` con https) siga siendo pequeña.
- Al usuario dile en una línea qué quedó listo y qué variable falta, sin rutas internas.
