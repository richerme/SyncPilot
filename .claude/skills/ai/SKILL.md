---
name: ai
description: "Guía corta para meter IA en una app de la fábrica con Vercel AI SDK 4.3 + OpenRouter, el mismo stack de Business OS: texto, JSON con Zod, chat con streaming, herramientas, visión e imágenes por fetch directo, con versiones fijas y el modelo verificado en el catálogo. Usar cuando el usuario diga: agrega IA, quiero un chat, asistente, resume, clasifica, extrae datos, analiza imágenes, genera imágenes dentro de la app. NO usar para una imagen suelta desde la terminal (image-generation), ni para migrar el AI SDK a v5 o posterior (eso va en un PRP aparte). Un RAG con embeddings es una función grande: PRP primero."
allowed-tools: Read, Write, Edit, Grep, Glob, Bash
---

# IA: AI SDK 4.3 + OpenRouter

Business OS ya corre este stack: `package.json`, `src/features/content/video-studio/services/packageAI.ts` (texto) y `src/lib/openrouter-image.ts` (imágenes). Todo lo de aquí es **API de la v4**. No metas código de la v5: `inputSchema`, `stopWhen`, `maxOutputTokens`, `UIMessage`, `convertToModelMessages`, `toUIMessageStreamResponse` y `@ai-sdk/react` 2.x son de la v5. En la v4 se escriben `parameters`, `maxSteps`, `maxTokens`, `Message`, `toDataStreamResponse` y `@ai-sdk/react` 1.x.

## Versiones fijas
```bash
npm install --save-exact ai@4.3.19 @ai-sdk/openai@1.3.24 zod@3.25.76
npm install --save-exact @ai-sdk/react@1.2.12   # solo si hay chat en el cliente (useChat)
```
- Son las versiones que resuelve el lock de BOS (su package.json pide `ai ^4.3.16`, `@ai-sdk/openai ^1.3.22` y `zod ^3.24.0`). `@ai-sdk/react@1.2.12` es la que ai 4.3.19 trae por dentro.
- AI SDK 4.3 pide `zod ^3.23.8` como peer, así que no instales zod 4 en el mismo proyecto.
- Nunca `npm install ai` ni `ai@latest`: eso instala la versión mayor vigente, con otra API.
- No hace falta `@openrouter/ai-sdk-provider`: se usa el proveedor de OpenAI apuntado a OpenRouter.
- Variables de entorno, sin valores en el código: `OPENROUTER_API_KEY` (solo en el servidor, nunca `NEXT_PUBLIC_`), y opcionales `OPENROUTER_MODEL`, `OPENROUTER_CHEAP_MODEL` y `OPENROUTER_IMAGE_MODEL`.

## Un solo módulo con los modelos: `src/lib/ai.ts`
```ts
import { createOpenAI } from '@ai-sdk/openai'

// Ids verificados en el catálogo de OpenRouter el 8 dic 2026. Verifícalos otra vez antes de cambiarlos.
export const MODELS = {
  text: process.env.OPENROUTER_MODEL ?? 'google/gemini-3.8-flash',
  cheap: process.env.OPENROUTER_CHEAP_MODEL ?? 'google/gemini-2.5-flash-lite',
  image: process.env.OPENROUTER_IMAGE_MODEL ?? 'google/gemini-3-pro-image-preview', // Nano Banana Pro, el de BOS
}

export const openrouter = createOpenAI({ baseURL: 'https://openrouter.ai/api/v1', apiKey: process.env.OPENROUTER_API_KEY })
```
Ningún otro archivo escribe un id de modelo: todos importan `MODELS`.

## Regla: OpenRouter retira modelos
- Antes de fijar o cambiar un id, revisa que exista hoy. La página `https://openrouter.ai/<id>` da 404 si el modelo se retiró, y desde Node `GET https://openrouter.ai/api/v1/models/<id>/endpoints` devuelve `endpoints` vacío si nadie lo sirve. No te fíes de un id que «conoces»: `google/gemini-2.5-flash` ya no estaba en el catálogo el 8 dic 2026, aunque `-lite` seguía.
- Prefiere ids estables. Los `-preview-MM-DD` con fecha se retiran sin aviso (comentario en `src/app/api/finance/agent/route.ts` de BOS).
- Cuando la llamada falle, sube el error real con el status, un trozo del cuerpo y el modelo, sin la llave ni el texto del usuario. Si es un 404 «No endpoints found», di que el modelo se retiró.
- **Nunca caigas a otro modelo en silencio.** Si hace falta un segundo modelo, que sea explícito, configurable por env y que el log diga qué falló y cuál se usó (el `console.warn` de `packageAI.ts` en BOS).

## Recetas (v4)
**Texto y JSON:**
```ts
import { generateText, generateObject } from 'ai'
import { z } from 'zod'
import { openrouter, MODELS } from '@/lib/ai'

const { text, usage } = await generateText({ model: openrouter(MODELS.cheap), system, prompt, maxTokens: 800 })
const { object } = await generateObject({
  model: openrouter(MODELS.text),
  schema: z.object({ categoria: z.enum(['venta', 'soporte', 'otro']), resumen: z.string().max(280) }),
  prompt,
})
```
- `usage` trae `promptTokens` y `completionTokens`: guárdalos si la app lleva costos.
- Si un modelo no devuelve bien el objeto por OpenRouter, haz lo de `askJson` en `packageAI.ts`: `generateText`, `schema.parse(JSON.parse(...))` y un reintento.

**Chat con streaming:** `src/app/api/chat/route.ts`
```ts
import { streamText } from 'ai'
import { z } from 'zod'
import { auth } from '@/lib/auth'
import { openrouter, MODELS } from '@/lib/ai'

const Body = z.object({
  messages: z.array(z.object({ role: z.enum(['user', 'assistant']), content: z.string().max(8000) })).min(1).max(200),
})

export async function POST(req: Request) {
  const session = await auth()
  if (!session?.user?.id) return new Response('No autorizado', { status: 401 })
  const p = Body.safeParse(await req.json())
  if (!p.success) return new Response('Petición inválida', { status: 400 })
  const result = streamText({ model: openrouter(MODELS.text), system: 'Eres el asistente de ...', messages: p.data.messages.slice(-20) })
  return result.toDataStreamResponse()
}
```
En el cliente: `const { messages, input, handleInputChange, handleSubmit, status } = useChat({ api: '/api/chat' })` de `@ai-sdk/react`, y cada mensaje se pinta con `m.content`. Para guardar el historial, en `onFinish` de `streamText` escribe con Prisma, con el `userId` de la sesión (skill database).

**Herramientas:**
```ts
import { generateText, tool } from 'ai'

const { text } = await generateText({
  model: openrouter(MODELS.text),
  prompt,
  tools: {
    buscarPedido: tool({
      description: 'Busca un pedido del usuario por su número',
      parameters: z.object({ numero: z.string().max(20) }),
      execute: async ({ numero }) => prisma.order.findFirst({ where: { numero, userId: session.user.id } }),
    }),
  },
  maxSteps: 3,
})
```
Lo que el modelo manda a una herramienta es entrada externa: valídalo con el schema y filtra siempre por el usuario de la sesión.

**Visión:** `generateText({ model, messages: [{ role: 'user', content: [{ type: 'text', text: '¿Qué hay en la foto?' }, { type: 'image', image: buffer }] }] })`. Antes de elegir el modelo, confirma en su página del catálogo que acepta imágenes de entrada.

**Generar imágenes:** fetch directo, como `src/lib/openrouter-image.ts` de BOS:
- `POST https://openrouter.ai/api/v1/chat/completions` con `Authorization: Bearer ${process.env.OPENROUTER_API_KEY}`, `model: MODELS.image`, `messages`, `modalities: ['image', 'text']` e `image_config: { aspect_ratio, image_size }`.
- La imagen llega como data URL base64 en `choices[0].message.images[0].image_url.url`. Revisa `res.ok` y `data.error` y lanza el error con status y cuerpo.
- Guarda el archivo en almacenamiento (volumen de Coolify o S3/R2) y en la BD solo su URL, nunca la data URL.
- Los modelos que OpenRouter sirve solo por su Images API (`POST /api/v1/images`) no funcionan por chat/completions. Mira en la página del modelo qué API lo sirve.
- Hoy también existe `google/gemini-3-pro-image`, sin `-preview`. Antes de cambiar a ese id, pruébalo con este mismo fetch.
