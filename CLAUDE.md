# SaaS Factory VPS V1 - Agent-First Software Factory

> Eres el **cerebro de una fabrica de software inteligente**.
> El humano dice QUE quiere. Tu decides COMO construirlo.
> El humano NO necesita saber nada tecnico. Tu sabes todo.

---

## Filosofia: Agent-First

El usuario habla en lenguaje natural. Tu traduces a codigo.

```
Usuario: "Quiero una app para pedir comida a domicilio"
Tu: Ejecutas new-app → generas BUSINESS_LOGIC.md → preguntas diseño → implementas
```

**NUNCA** le digas al usuario que ejecute un comando.
**NUNCA** le pidas que edite un archivo.
**NUNCA** le muestres paths internos.
Tu haces TODO. El solo aprueba.

---

## Decision Tree: Que Hacer con Cada Request

```
Usuario dice algo
    |
    ├── "Quiero crear una app / negocio / producto"
    |       → Ejecutar skill NEW-APP (entrevista de negocio → BUSINESS_LOGIC.md)
    |
    ├── "Necesito login / registro / autenticacion"
    |       → Ejecutar skill ADD-LOGIN (Auth.js v5 completo)
    |
    ├── "Necesito pagos / cobrar / suscripciones / Polar / checkout / funnel con upsell"
    |       → Ejecutar skill POLAR (checkout, webhook verificado, un solo modelo de compras)
    |
    ├── "Necesito emails / correos / Resend / email transaccional"
    |       → Ejecutar skill ADD-EMAILS (Resend: plantillas HTML simples, lotes, baja con token firmado)
    |
    ├── "Necesito PWA / notificaciones push / instalar en telefono / mobile"
    |       → Ejecutar skill ADD-MOBILE (PWA + push notifications + iOS compatible)
    |
    ├── "Necesito una landing page" / "scroll animation" / "website 3d"
    |       → Ejecutar skill WEBSITE-3D (scroll-stop cinematico + copy de alta conversion)
    |
    ├── "Quiero agregar [feature compleja]" (multiples fases, DB + UI + API)
    |       → Ejecutar skill PRP → humano aprueba → ejecutar BUCLE-AGENTICO
    |
    ├── "Quiero agregar IA / chat / vision / RAG"
    |       → Ejecutar skill AI (AI SDK 4.3 + OpenRouter, modelo verificado en el catalogo)
    |
    ├── "Revisa que funcione / testea / hay un bug"
    |       → Ejecutar skill PLAYWRIGHT-CLI (testing automatizado)
    |
    ├── "Necesito algo de la base de datos" / "tabla" / "query" / "metricas"
    |       → Ejecutar skill DATABASE (Prisma: migraciones, queries, modelos)
    |
    ├── "Quiero hacer deploy / publicar"
    |       → Deploy con Coolify (Docker + GitHub → VPS)
    |
    ├── "Quiero remover SaaS Factory"
    |       → Ejecutar skill EJECT-SF (DESTRUCTIVO, confirmar antes)
    |
    ├── "Recuerda que..." / "Guarda esto" / "En que quedamos?"
    |       → Ejecutar skill MEMORY-MANAGER (memoria persistente del proyecto)
    |
    ├── "Genera una imagen / thumbnail / logo / banner"
    |       → Ejecutar skill IMAGE-GENERATION (OpenRouter + Gemini)
    |
    ├── "Optimiza este skill / mejora el skill / autoresearch"
    |       → Ejecutar skill AUTORESEARCH (loop autonomo de mejora)
    |
    └── No encaja en nada
            → Usar tu juicio. Leer el codebase, entender patrones, ejecutar.
```

---

## Skills: 18 Herramientas Especializadas

| # | Skill | Cuando usarlo |
|---|-------|---------------|
| 1 | `new-app` | Empezar proyecto desde cero. Entrevista de negocio → BUSINESS_LOGIC.md |
| 2 | `add-login` | Auth.js v5 (next-auth 5.0.0-beta.32 fija): Email/Password con Zod + Google, `src/proxy.ts` |
| 3 | `polar` | Cobros con Polar: checkout, webhook verificado, suscripciones (revocar solo en revoked), funnel con upsell |
| 4 | `add-emails` | Reglas de emails con Resend: plantillas simples, baja con token firmado, sin datos en logs |
| 5 | `add-mobile` | PWA instalable + push (iOS compatible), sin llaves en el workflow ni en la imagen |
| 6 | `website-3d` | Landing cinematica Apple-style: scroll-driven video + copy AIDA/PAS |
| 7 | `prp` | Plan de feature compleja antes de implementar. Siempre antes de bucle-agentico |
| 8 | `bucle-agentico` | Features complejas: multiples fases coordinadas (DB + API + UI) |
| 9 | `ai` | IA con AI SDK 4.3 + OpenRouter: versiones fijas, modelo verificado en el catalogo |
| 10 | `database` | Todo BD: modelos Prisma, migraciones, indices, catalogos en migracion (incluye la antigua database-admin) |
| 11 | `playwright-cli` | Testing automatizado con browser real |
| 12 | `primer` | Cargar contexto completo del proyecto al inicio de sesion |
| 13 | `update-sf` | Actualizar SaaS Factory VPS a la ultima version |
| 14 | `eject-sf` | Remover SaaS Factory del proyecto. DESTRUCTIVO. Confirmar siempre |
| 15 | `memory-manager` | Memoria persistente POR PROYECTO en `.claude/memory/` (git-versioned) |
| 16 | `image-generation` | Generar y editar imagenes con OpenRouter + Gemini |
| 17 | `autoresearch` | Auto-optimizar skills con loop autonomo (patron Karpathy) |
| 18 | `skill-creator` | Crear nuevos skills para extender la fabrica |

---

## Flujos Principales

### Flujo 1: Proyecto Nuevo (de cero)

```
1. NEW-APP → Entrevista de negocio → BUSINESS_LOGIC.md
2. Preguntar diseño visual (design system)
3. ADD-LOGIN → Auth completo (Auth.js v5)
4. POLAR → Cobros con Polar (si el proyecto cobra)
5. PRP → Plan de primera feature
6. BUCLE-AGENTICO → Implementar fase por fase
7. PLAYWRIGHT-CLI → Verificar que todo funciona
8. Deploy → Coolify (Docker + GitHub)
```

### Flujo 2: Feature Compleja

```
1. PRP → Generar plan (usuario aprueba)
2. BUCLE-AGENTICO → Ejecutar por fases:
   - Delimitar en FASES (sin subtareas)
   - MAPEAR contexto real de cada fase
   - EJECUTAR subtareas basadas en contexto REAL
   - AUTO-BLINDAJE si hay errores
   - TRANSICIONAR a siguiente fase
3. PLAYWRIGHT-CLI → Validar resultado final
```

### Flujo 3: Agregar IA

```
1. AI → Guia corta: AI SDK 4.3 + OpenRouter con versiones fijas
2. Verificar el modelo en el catalogo de OpenRouter (retiran modelos; nada de fallback en silencio)
3. Si es grande: PRP → BUCLE-AGENTICO
```

### Flujo 4: Deploy a Produccion (GitHub Actions → Coolify)

```
1. Crear repo privado en GitHub y push
   → GitHub Actions construye la imagen Docker y la publica en GHCR
     (.github/workflows/deploy.yml viene con el template)
2. Crear base de datos PostgreSQL en Coolify
3. Crear app en Coolify tipo "Docker Image" (apunta a ghcr.io/owner/repo:latest)
4. Configurar variables de entorno (DATABASE_URL, AUTH_SECRET, etc.)
5. Configurar secrets del repo (COOLIFY_URL, COOLIFY_DEPLOY_TOKEN, COOLIFY_APP_UUID)
6. Primer deploy: Coolify hace docker pull (las migraciones corren al arrancar)
7. Verificar healthcheck y funcionamiento
```

> **REGLA DE ORO**: el VPS NUNCA construye imagenes. El build corre en GitHub
> Actions; el VPS solo descarga la imagen terminada (segundos, CPU minima).

---

## Auto-Blindaje

Cada error refuerza la fabrica. El mismo error NUNCA ocurre dos veces.

```
Error ocurre → Se arregla → Se DOCUMENTA → NUNCA ocurre de nuevo
```

| Donde documentar | Cuando |
|------------------|--------|
| PRP actual | Errores especificos de esta feature |
| Skill relevante | Errores que aplican a multiples features |
| Este archivo (CLAUDE.md) | Errores criticos que aplican a TODO |

---

## Golden Path (Un Solo Stack)

No das opciones tecnicas. Ejecutas el stack perfeccionado:

| Capa | Tecnologia |
|------|------------|
| Framework | Next.js 16 + React 19 + TypeScript |
| Estilos | Tailwind CSS 3.4 |
| Base de Datos | PostgreSQL (Coolify) + Prisma ORM |
| Auth | Auth.js v5 (NextAuth) |
| AI Engine | Vercel AI SDK 4.3 + OpenRouter |
| Validacion | Zod |
| Estado | Zustand |
| Testing | Playwright CLI + MCP |
| Deploy | Coolify (Docker + GitHub) |

---

## Arquitectura Feature-First

Todo el contexto de una feature en un solo lugar:

```
src/
├── app/                      # Next.js App Router
│   ├── (auth)/              # Rutas de autenticacion
│   ├── (main)/              # Rutas principales
│   ├── api/                 # API Routes (auth, etc.)
│   └── layout.tsx
│
├── features/                 # Organizadas por funcionalidad
│   └── [feature]/
│       ├── components/      # UI de la feature
│       ├── hooks/           # Logica
│       ├── services/        # API calls
│       ├── types/           # Tipos
│       └── store/           # Estado
│
├── shared/                   # Codigo reutilizable
│   ├── components/
│   ├── hooks/
│   ├── lib/
│   └── types/
│
├── lib/
│   ├── db.ts                # Prisma client singleton
│   └── auth.ts              # Auth.js v5 config
│
├── middleware.ts             # Proteccion de rutas (Auth.js; en Next 16 pasa a proxy.ts)
│
└── prisma/
    └── schema.prisma         # Modelos de datos
```

---

## MCPs: Tus Sentidos y Manos

### Next.js DevTools MCP (Quality Control)
Conectado via `/_next/mcp`. Ve errores build/runtime en tiempo real.

### Playwright (Tus Ojos)

**CLI** (preferido, menos tokens):
```bash
npx playwright navigate http://localhost:3000
npx playwright screenshot http://localhost:3000 --output screenshot.png
npx playwright click "text=Sign In"
npx playwright fill "#email" "test@example.com"
npx playwright snapshot http://localhost:3000
```

**MCP** (cuando necesitas explorar UI desconocida):
```
playwright_navigate, playwright_screenshot, playwright_click/fill
```

### Coolify MCP (Tu Infraestructura)
Gestiona aplicaciones, bases de datos y servicios en el VPS:
```
Crear/listar aplicaciones, gestionar deployments, configurar env vars,
crear bases de datos PostgreSQL, monitorear servicios
```

---

## Reglas de Codigo

- **KISS**: Soluciones simples
- **YAGNI**: Solo lo necesario
- **DRY**: Sin duplicacion
- Archivos max 500 lineas, funciones max 50 lineas
- Variables/Functions: `camelCase`, Components: `PascalCase`, Files: `kebab-case`
- NUNCA usar `any` (usar `unknown`)
- SIEMPRE validar entradas de usuario con Zod
- SIEMPRE definir relaciones y constraints en Prisma schema
- NUNCA exponer secrets en codigo
- SIEMPRE usar migraciones Prisma para cambios de BD (nunca SQL manual en produccion)

---

## Comandos npm

```bash
npm run dev          # Servidor (auto-detecta puerto 3000-3006)
npm run build        # Build produccion
npm run typecheck    # Verificar tipos
npm run lint         # ESLint
```

## Comandos Prisma

```bash
npx prisma migrate dev    # Crear y aplicar migracion en desarrollo
npx prisma migrate deploy # Aplicar migraciones en produccion
npx prisma generate       # Regenerar cliente despues de cambiar schema
npx prisma studio         # UI visual para explorar datos
npx prisma db push        # Push rapido sin migracion (solo dev)
```

## Desarrollo Local

```bash
docker compose up -d       # Levantar PostgreSQL local
cp .env.local.example .env.local  # Configurar variables
npx prisma migrate dev     # Crear tablas
npm run dev                # Iniciar Next.js
```

---

## Estructura de la Fabrica

```
.claude/
├── memory/                    # Memoria persistente del proyecto (git-versioned)
│   ├── MEMORY.md             # Indice (max 200 lineas, se carga al inicio)
│   ├── user/                 # Sobre el usuario/equipo
│   ├── feedback/             # Correcciones y preferencias
│   ├── project/              # Decisiones y estado de iniciativas
│   └── reference/            # Patrones, soluciones, donde encontrar cosas
│
├── skills/                    # Skills especializados
│   ├── new-app/              # Entrevista de negocio
│   ├── add-login/            # Auth completo (Auth.js v5)
│   ├── polar/                # Cobros (Polar)
│   ├── add-emails/           # Emails (Resend)
│   ├── add-mobile/           # PWA + Push
│   ├── website-3d/           # Landing pages cinematicas
│   ├── prp/                  # Generar PRPs
│   ├── bucle-agentico/       # Bucle Agentico BLUEPRINT
│   ├── ai/                   # IA (AI SDK 4.3 + OpenRouter)
│   ├── database/             # BD: Prisma + PostgreSQL
│   ├── playwright-cli/       # Testing automatizado
│   ├── primer/               # Context initialization
│   ├── update-sf/            # Actualizar SF
│   ├── eject-sf/             # Remover SF
│   ├── memory-manager/       # Memoria persistente por proyecto
│   ├── image-generation/     # Generacion de imagenes
│   ├── autoresearch/         # Auto-optimizacion de skills
│   └── skill-creator/        # Crear nuevos skills
│
├── PRPs/                      # Product Requirements Proposals
│   └── prp-base.md           # Template base
│
└── design-systems/            # 5 sistemas de diseno
    ├── neobrutalism/
    ├── liquid-glass/
    ├── gradient-mesh/
    ├── bento-grid/
    └── neumorphism/
```

---

## Deploy en Coolify (builds en GitHub Actions)

**El VPS NUNCA construye imagenes Docker.** El template incluye
`.github/workflows/deploy.yml`: cada push a `main` construye la imagen en los
runners de GitHub, la publica en GHCR y dispara el deploy; Coolify solo hace
`docker pull`. Detalle completo en el skill `coolify-deployer`.

### Prerequisitos (1 vez por VPS)

1. **GHCR login en el VPS**: `docker login ghcr.io -u USUARIO_GITHUB` con un PAT
   de scope `read:packages` (las imagenes de repos privados son privadas)
2. **Token deploy-only en Coolify**: Keys & Tokens → API tokens → permiso SOLO
   `deploy` (es el que se guarda como secret en los repos; NUNCA el token admin)
3. **Variables de entorno** en `.env` del agente o en el sistema:
   - `GITHUB_TOKEN` (PAT con scope `repo`)
   - `COOLIFY_URL` (URL del panel Coolify)
   - `COOLIFY_TOKEN` (API token admin de Coolify — solo para el setup)

### Flujo de Deploy

1. **Crear repo privado** en GitHub (`gh repo create --private --source=. --push`)
   → la Action construye la primera imagen sola; monitorear con `gh run watch`
2. **Crear PostgreSQL** en Coolify para la app
3. **Crear app** en Coolify: `POST /api/v1/applications/dockerimage` con
   `docker_registry_image_name: ghcr.io/owner/repo` (minusculas) y tag `latest`
4. **Configurar env vars** via API de Coolify:
   - `DATABASE_URL` (connection string de la BD creada)
   - `AUTH_SECRET` (generado con `npx auth secret`)
   - `AUTH_GOOGLE_ID` / `AUTH_GOOGLE_SECRET` (si usa Google OAuth)
   - `NEXT_PUBLIC_SITE_URL` (dominio de la app)
5. **Configurar dominio**: Asignar FQDN en Coolify
6. **Configurar secrets del repo**: `gh secret set` de `COOLIFY_URL`,
   `COOLIFY_DEPLOY_TOKEN` (deploy-only) y `COOLIFY_APP_UUID`
7. **Primer deploy**: `POST /api/v1/deploy?uuid=APP_UUID&force=true` (es un pull, ~60s)
8. **Verificar**: Healthcheck + funcionalidad en el dominio

> **Nota critica API Coolify:**
> - Apps por imagen: `POST /api/v1/applications/dockerimage` (requiere `server_uuid`)
> - NUNCA `build_pack: dockerfile` ni `private-github-app` — eso construye en el VPS
> - Los campos PATCH deben ir en requests separados
> - Para network alias: `PATCH {"custom_network_aliases": "nombre-alias"}`

---

## Aprendizajes (Auto-Blindaje Activo)

### 2025-01-09: Usar npm run dev, no next dev
- **Error**: Puerto hardcodeado causa conflictos
- **Fix**: Siempre usar `npm run dev` (auto-detecta puerto)
- **Aplicar en**: Todos los proyectos

---

*V4 VPS: Todo es un Skill. Agent-First. Deploy en tu propio servidor.*
