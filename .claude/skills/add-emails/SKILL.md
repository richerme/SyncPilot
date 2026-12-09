---
name: add-emails
description: "Reglas para mandar correos desde una app Next.js de la fábrica con Resend: API REST (o el SDK con versión exacta), plantillas HTML simples con texto plano, ningún correo ni dato personal en los logs, baja con token firmado y POST one-click (RFC 8058), envíos en lotes de 100 y la baja registrada en la base. Usar cuando el usuario diga: agrega correos, correo de bienvenida, recuperar contraseña por correo, secuencia de correos, Resend, enlace para darse de baja. NO usar para notificaciones push (add-mobile), ni para newsletters o campañas a listas externas (eso va en una herramienta de email marketing, no en la app)."
allowed-tools: Bash(npm *), Read, Write, Edit, Glob, Grep
---

# Add Emails: reglas para Resend

Son reglas, no un tutorial: Resend se usa sin ayuda. Hay dos referencias reales: ProAura
(`proaura-salud/src/features/emails/enviar.ts`, API REST sin paquete) y El Plan
(`El Plan de Acción Diario/src/features/emails/templates/`, plantillas HTML).

## Envío
- **Resend por la API REST con `fetch`,** sin dependencia, como ProAura (`enviar.ts:17-36`):
  `POST https://api.resend.com/emails` con `Authorization: Bearer <RESEND_API_KEY>` y un cuerpo con
  `from`, `to`, `subject`, `html`, `text` y, si hace falta, `reply_to` y `headers`. Si prefieres el
  SDK `resend`, instálalo con versión exacta (`npm install --save-exact resend@<versión>`). El Plan
  lo tiene con `^6.12.2`, y el `^` sobra.
- **Todo pasa en el servidor.** Las variables son `RESEND_API_KEY`, `RESEND_FROM_EMAIL` (de un
  dominio verificado en Resend), `NEXT_PUBLIC_SITE_URL` y `EMAIL_UNSUB_SECRET`. La llave se lee
  dentro de la función que envía, nunca a nivel de módulo, porque el build en GitHub Actions no la
  tiene.
- **Un correo que falla no tumba el flujo** (webhook, registro, compra): la función devuelve
  `false`, deja el error en el log y el resto sigue, como `enviar()` de ProAura.
- **Si el correo lo dispara algo que se reintenta** (un webhook de pagos), manda la cabecera
  `Idempotency-Key` con un id estable, por ejemplo `bienvenida-<orderId>`. Resend la recuerda
  24 horas.

## Plantillas
- **HTML simple con estilos en línea y tablas, siempre con su versión `text`** (ProAura manda las
  dos). El Plan arma cada plantilla con funciones que devuelven strings (`base-layout.ts`:
  `baseLayout`, `ctaButton`, `paragraph`) y cada una devuelve `{ subject, html }`. Nada de React
  Email: ninguna app lo usa.
- **Escapa todo dato del usuario que entra al HTML,** como hace ProAura con `esc()` (`enviar.ts:7`).
  El Plan interpola `name` sin escapar (`templates/welcome.ts:14`): eso no se copia.
- **Nunca mandes una contraseña por correo** (El Plan lo hace en `templates/welcome.ts:21`). Manda un
  enlace para crearla, con un token de un solo uso que caduca. ProAura da 1 hora
  (`enviarRecuperacion`).
- **Solo los correos de marketing llevan baja** (secuencias, novedades): un enlace visible en el pie
  y las cabeceras de abajo. Los transaccionales puros (recuperar contraseña, recibo) no la llevan.

## Logs
- **Nunca registres** el correo del destinatario, nombres, el HTML, los tokens ni un asunto con datos
  personales. Solo el tipo, el id interno del usuario, el status y el id de Resend, como ProAura
  (`enviar.ts:30`). El Plan imprime `to` (`services/send-email.ts:25,37,41`): no se copia.

## Baja: enlace firmado y one-click (RFC 8058)
- **Nunca pongas `?userId=` ni `?email=` en el enlace:** cualquiera podría dar de baja a otro.
- **El token va firmado con HMAC-SHA256** usando `EMAIL_UNSUB_SECRET`, y caduca. La baja tiene que
  funcionar al menos 30 días después del envío (CAN-SPAM), así que 60 días es buena cifra. Como la
  baja es idempotente, no hace falta que el token sea de un solo uso.

```ts
import { createHmac, timingSafeEqual } from 'node:crypto'

const firmar = (datos: string) => {
  const secreto = process.env.EMAIL_UNSUB_SECRET
  if (!secreto) throw new Error('[emails] falta EMAIL_UNSUB_SECRET')
  return createHmac('sha256', secreto).update(datos).digest('base64url')
}

export function tokenBaja(userId: string, lista: string, dias = 60): string {
  const datos = Buffer.from(JSON.stringify({ u: userId, l: lista, exp: Date.now() + dias * 864e5 })).toString('base64url')
  return `${datos}.${firmar(datos)}`
}

export function leerTokenBaja(token: string): { userId: string; lista: string } | null {
  const [datos, firma] = token.split('.')
  if (!datos || !firma) return null
  const a = Buffer.from(firmar(datos)), b = Buffer.from(firma)
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null
  const p = JSON.parse(Buffer.from(datos, 'base64url').toString()) as { u: string; l: string; exp: number }
  return p.exp > Date.now() ? { userId: p.u, lista: p.l } : null
}
```

- **Cada correo de marketing lleva su propia URL de baja en las cabeceras:**
  `List-Unsubscribe: <https://…/api/email/baja?t=TOKEN>` y
  `List-Unsubscribe-Post: List-Unsubscribe=One-Click`. La URL tiene que ser HTTPS.
- **`POST /api/email/baja?t=…` lo manda el cliente de correo** (Gmail, Yahoo) sin cookies ni sesión,
  con el cuerpo `List-Unsubscribe=One-Click`. La ruta verifica el token, registra la baja y responde
  200 directo: el RFC prohíbe redirigir ese POST. Si el token es inválido o caducó, responde 400.
- **El `GET` nunca da de baja,** porque los antivirus de correo abren todos los enlaces. Muestra una
  página con un botón que hace el mismo POST. Si el token caducó, ofrece entrar y gestionar las
  preferencias desde el perfil.
- **La baja se registra en la base con `upsert`** (`userId_lista`) y se consulta antes de cada envío.
  Los eventos `email.bounced` y `email.complained` de Resend también cuentan, con la firma verificada.

```prisma
model EmailBaja {
  id        String   @id @default(cuid())
  userId    String
  user      User     @relation(fields: [userId], references: [id], onDelete: Cascade)
  lista     String   // 'novedades', 'secuencia'…
  origen    String   // 'one-click' | 'pagina' | 'perfil' | 'rebote'
  createdAt DateTime @default(now())

  @@unique([userId, lista])
}
// en User: emailBajas EmailBaja[]. Al enviar: where: { emailBajas: { none: { lista } } }
```

## Lotes
- **Para enviar a muchos usa `POST https://api.resend.com/emails/batch`** (o `resend.batch.send`),
  con un máximo de 100 correos por llamada y 1 segundo de espera entre lotes. Cada correo lleva su
  propio `to` y sus propias cabeceras de baja; nunca pongas a todos en `to` ni en `cc`. Batch no
  admite adjuntos.
- **Filtra las bajas antes de armar los lotes** y corre los envíos largos en una tarea programada del
  servidor, no en la petición del usuario. En el log, solo el lote, el status y los conteos.

## Verificación
- **En Gmail, «Mostrar original» de un correo real:** DKIM en `PASS`, las dos cabeceras presentes y
  cubiertas por el `h=` de la firma DKIM (el RFC 8058 lo exige para ofrecer el one-click).
- **Simula el one-click desde Node:** un `fetch` POST a la URL de baja con el cuerpo
  `List-Unsubscribe=One-Click` (`application/x-www-form-urlencoded`) responde 200 y crea la fila. El
  token alterado responde 400, y el GET no cambia nada.
- **Revisa los `console.*` de `src/features/emails/`:** ninguno debe llevar `to`, un correo ni un
  nombre.
