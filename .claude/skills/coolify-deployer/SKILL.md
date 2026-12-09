---
name: coolify-deployer
description: "Desplegar apps Next.js + Prisma en Coolify con el flujo de la fábrica: la imagen se construye en GitHub Actions y se publica en GHCR, y Coolify solo la baja (el VPS nunca construye). Sirve para redesplegar una app cuando el CI no avisó a Coolify o el deploy falló, y para dar de alta una app nueva: app por imagen, base, variables, dominio, chequeo de salud, secretos del repo y primer deploy. Usar cuando el usuario diga: deploy, publica, sube a producción, ponlo en vivo, redespliega, no se actualizó producción, el deploy falló. NO usar para construir la función (prp + bucle-agentico), ni para el CPU o la seguridad del VPS."
user-invocable: false
allowed-tools: Read, Write, Edit, Bash
---

# Coolify Deployer (GitHub Actions → GHCR → Coolify)

## Regla de oro: el VPS nunca construye imágenes
Nunca crees apps con `build_pack: dockerfile` ni con `private-github-app`: eso corre `npm install` + `next build` dentro del VPS de producción, con el CPU al 100 % durante minutos. Así se suspendió un VPS completo con 4 apps (23 jul 2026).
```
merge a main → GitHub Actions construye la imagen → la publica en GHCR (ghcr.io/<owner>/<repo>)
            → avisa a Coolify por API (POST /deploy?uuid=…&force=true) → el VPS hace docker pull y reinicia
```
Las migraciones de Prisma corren al arrancar el contenedor (CMD del Dockerfile).

## Dónde está cada cosa
- Los UUID, el panel y el dominio de cada app van en la memoria del proyecto, no en esta skill.
- Llaves en el `.env` / `.env.local` del proyecto, solo dentro de scripts, nunca impresas ni copiadas a memoria:
  - `COOLIFY_URL` (panel) y `COOLIFY_TOKEN` (token con escritura, solo para el alta);
  - `COOLIFY_DEPLOY_TOKEN` (permiso SOLO `deploy`: es el que va en los secretos del repo).
- Si el token del panel solo despliega y hace falta dar de alta recursos, pídele al usuario un token temporal con escritura (Keys & Tokens) en el .env y que lo revoque al terminar.

**Llamadas a la API desde la máquina local** con el script de esta skill (no hace falta curl):
```bash
MSYS_NO_PATHCONV=1 node .claude/skills/coolify-deployer/scripts/coolify.cjs --env .env.local deploy <app_uuid>
MSYS_NO_PATHCONV=1 node .claude/skills/coolify-deployer/scripts/coolify.cjs --env .env.local GET /applications/<uuid>
```
Lee la URL y el token del .env y tapa contraseñas, valores de variables y cadenas tipo token en la salida. `MSYS_NO_PATHCONV=1` solo hace falta en Git Bash de Windows. El `curl` del workflow sí está bien: corre en los runners de GitHub.

## Antes de cualquier deploy
- **Cambio por rama y PR.** El merge, solo con la aprobación del usuario.
- Si la app tiene trabajos largos en curso (renders, colas, llamadas en vivo), espera a que terminen: el reinicio los corta.

## Redesplegar una app que ya existe (lo normal)
1. **Merge y Action.** Revisa la corrida con `gh api repos/<owner>/<repo>/actions/runs?per_page=3 --jq '.workflow_runs[]|[.name,.event,.status,.conclusion,.head_sha[0:7]]|@tsv'` y luego `gh run watch <id> --repo <owner>/<repo>`.
2. **Si a los ~5 min no hay corrida del merge** (GitHub a veces entrega los push con minutos de retraso), lánzala: `gh workflow run deploy.yml --repo <owner>/<repo> --ref main`. Si después llega la del push, cancela una con `gh run cancel <id>`: el `concurrency` no siempre las junta.
3. **Una Action en verde no prueba nada.** El último paso solo comprueba que Coolify aceptó el aviso. Revisa producción: la ruta de salud responde 200 y la función que cambió funciona (skill de navegador o Playwright).
4. **Si falló el paso «Disparar deploy en Coolify»:**
   - 405: el workflow usa GET. Pásalo a `-X POST` en un PR (Coolify lo exige desde nov-dic 2026).
   - 401: el secreto `COOLIFY_DEPLOY_TOKEN` está revocado. Ponlo de nuevo (paso 8 del alta).
   - Mientras se arregla: `coolify.cjs … deploy <app_uuid>`.
5. **Si Coolify falla en 1-4 s** (`error from registry: denied`, aun con imágenes públicas como el helper de Coolify), caducó el login de GHCR en el VPS. Es tarea del usuario: en Coolify → Servers → Terminal, `docker logout ghcr.io` y `docker login ghcr.io -u <usuario>` con un PAT nuevo de solo `read:packages`. Nunca le pidas el PAT.

## Alta de una app nueva (una vez por app)
**Prerrequisitos por VPS:**
- `docker login ghcr.io` hecho (ver arriba).
- Un token deploy-only para los repos.
- Un token con escritura para el alta.

1. **Proyecto listo:**
   - `output: 'standalone'` en `next.config.ts`.
   - El Dockerfile y el workflow del template (patrón de abajo).
   - `npm run build` en verde en local.
   - Si el repo vive dentro de otra carpeta con `package-lock.json`, agrega `turbopack: { root: process.cwd() }` y `outputFileTracingRoot: process.cwd()`. Sin eso, Next compila archivos de la carpeta de arriba.
2. **Repo privado:** `gh repo create <owner>/<app> --private --source=. --push`. La primera imagen se construye sola; el aviso a Coolify se salta porque aún no hay secretos.
3. **Base:** `POST /databases/postgresql` (`project_uuid`, `server_uuid`, `environment_name`, `name`, `postgres_user`, `postgres_db`).
   - La contraseña la genera el script y no se imprime.
   - La app usa la URL interna (alias del contenedor), nunca un puerto público.
4. **App por imagen:** `POST /applications/dockerimage` con `project_uuid`, `server_uuid` (sin él da 422), `environment_name`, `docker_registry_image_name` en minúsculas (`ghcr.io/<owner>/<app>`), `docker_registry_image_tag: "latest"`, `ports_exposes: "3000"` e `instant_deploy: false`.
5. **Variables:** `POST /applications/<uuid>/envs`, una por llamada.
   - Nunca mandes `is_build_time`: da 422, y en una app por imagen todas son de runtime.
   - Las `NEXT_PUBLIC_*` se incrustan al construir, así que van como `build-args` en el workflow desde las Variables del repo (`vars.*`), con `ARG` + `ENV` en la etapa de build del Dockerfile.
   - Nunca pongas un secreto real en `build-args`, en el workflow ni en el Dockerfile (llaves VAPID privadas, `AUTH_SECRET`, tokens): solo como variable de runtime en Coolify.
6. **Dominio:** `PATCH /applications/<uuid>` con `{"domains": "https://…", "force_domain_override": true}` (sin el force da 409). El primer deploy después del cambio puede quedar con el dominio temporal de sslip; el contenedor se recrea solo en 1-2 min.
7. **Chequeo de salud.** Un `PATCH` por campo (Coolify no acepta varios juntos):
   - `health_check_enabled: true`;
   - `health_check_path: "/api/salud"`, o la ruta de la app;
   - `health_check_host: "127.0.0.1"`: con `localhost`, Alpine resuelve `::1` y Next escucha en IPv4;
   - `health_check_start_period: 20`.

   La ruta de salud responde 200 con cualquier `Host`. Si un proxy por dominio le devuelve 404 a `localhost`, el contenedor queda unhealthy, Traefik se queda sin ruta y sirve su certificado por defecto (DEPTH_ZERO_SELF_SIGNED_CERT).
8. **Secretos del repo:** `COOLIFY_URL`, `COOLIFY_DEPLOY_TOKEN` y `COOLIFY_APP_UUID` con `gh secret set <NOMBRE> --repo <owner>/<app>`. Pasa el valor por la entrada estándar desde un script que lo lee del .env, nunca escrito en el comando.
9. **Primer deploy:** `coolify.cjs … deploy <app_uuid>` (es un pull: ~60 s). Luego verifica como en el paso 3 de arriba. Si el pull se corta por tiempo, el usuario puede bajar la imagen antes en la terminal del VPS.
10. **Archivos que la app escribe** (fotos, uploads):
    - Volumen persistente montado en `/app/uploads`, creado desde el panel de Coolify (en julio de 2026 la API `/storages` pidió un `type` sin documentar).
    - En el Dockerfile, antes de `USER nextjs`: `RUN mkdir -p /app/uploads && chown -R nextjs:nodejs /app/uploads`.
    - En la base solo va la ruta corta, nunca un data URL.
11. **Memoria:** anota los UUID, el dominio y el panel en la memoria del proyecto.

## Patrón probado de Dockerfile y workflow
La referencia es el `Dockerfile` y el `.github/workflows/deploy.yml` del template.
- **CLI de Prisma aparte.** Con Prisma ≥ 6.6 el standalone no trae las dependencias de `@prisma/config` (`Cannot find module 'effect'`), y `npx prisma migrate deploy` falla en el contenedor:
  ```dockerfile
  FROM node:22-alpine AS prisma-cli
  WORKDIR /prisma-cli
  RUN npm init -y >/dev/null && npm install --omit=dev --no-audit --no-fund prisma@<misma versión del package.json>
  # en la etapa final:
  COPY --from=prisma-cli /prisma-cli/node_modules ./prisma-cli/node_modules
  CMD ["sh", "-c", "node ./prisma-cli/node_modules/prisma/build/index.js migrate deploy --schema ./prisma/schema.prisma && node server.js"]
  ```
  Usa `&&` y no `;`: si la migración falla, el contenedor no arranca con el esquema a medias, y el error no queda escondido.
- **Catálogos que producción necesita** (productos, planes, especialidades, países): van en una migración, no en el seed (skill database).
- **Workflow:**
  - `permissions: packages: write`;
  - imagen en minúsculas (`ghcr.io/${GITHUB_REPOSITORY,,}`);
  - etiquetas `latest` y `${{ github.sha }}`;
  - el aviso va con `curl --fail -sS -X POST "$COOLIFY_URL/api/v1/deploy?uuid=$COOLIFY_APP_UUID&force=true"`. Sin `force=true`, Coolify no vuelve a bajar `:latest`;
  - `workflow_dispatch` para poder lanzarlo a mano.

## Problemas conocidos
| Síntoma | Causa | Arreglo |
|---|---|---|
| Action falla en el push a GHCR con `denied` | Al workflow le falta `packages: write` | Agrégalo en `permissions` |
| 405 en «Disparar deploy» | GET en vez de POST | `-X POST` en el workflow |
| Coolify falla en 1-4 s con `denied` | PAT de GHCR caducado en el VPS | `docker login` nuevo (tarea del usuario) |
| `invalid reference format` | Mayúsculas en `docker_registry_image_name` | Todo en minúsculas |
| 422 al crear la app | Falta `server_uuid` | Agrégalo |
| 422 al crear una variable | `is_build_time` | Quítalo |
| 409 al cambiar el dominio | Falta `force_domain_override` | `true` |
| Contenedor unhealthy y certificado autofirmado | El chequeo usa `localhost` o la ruta de salud depende del `Host` | `health_check_host` 127.0.0.1 y una ruta que conteste a cualquier host |
| `Cannot find module 'effect'` al arrancar | CLI de Prisma incompleto | Etapa `prisma-cli` |
| La variable nueva no se aplica | Las variables se leen al arrancar | Redesplegar |
| Producción no cambió con la Action en verde | Coolify falló después de aceptar el aviso | Revisa la app; si hace falta, `coolify.cjs … deploy` |
| `NEXT_PUBLIC_*` vacía en el navegador | No llegó como `build-args` | `ARG`/`ENV` en el Dockerfile y `vars.*` en el workflow |
| "Server is not functional" intermitente | VPS con CPU limitada + `MaxSessions` bajo en sshd | `MaxSessions 100` y `MaxStartups 100:30:200`; no martillar con deploys |
