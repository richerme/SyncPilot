---
name: database
description: "Reglas de base de datos de la fábrica (Prisma 6 + PostgreSQL): modelos, relaciones, índices, migraciones en local y en producción, catálogos que producción necesita, seed y queries. Incluye lo que era database-admin. Usar cuando el usuario diga: necesito una tabla, crea el modelo, guardar datos, relación, migración, índice, query, métricas, catálogo de productos o planes, o cuando el contenedor falle al migrar. NO usar para el login ni los modelos de Auth.js (add-login), ni para dar de alta la base o el deploy en Coolify (coolify-deployer)."
allowed-tools: Read, Write, Edit, Bash
---

# Base de datos: Prisma + PostgreSQL

Prisma ya lo conoces. Aquí van solo las reglas de la fábrica, varias salieron de fallas en producción.

## Schema
- Cada relación lleva su `@relation(fields: [...], references: [...])` y un `onDelete` explícito (`Cascade` si el hijo no tiene sentido sin el padre).
- **`@@index` en cada foreign key** (`@@index([userId])`): Postgres no las indexa solo. Un índice compuesto que empieza por la FK también cuenta (`@@index([tenantId, status])`). Agrega índices para los campos por los que filtras u ordenas.
- Las reglas de datos van en el schema, no solo en el código: `@unique`, `@@unique([a, b])`, enums para valores fijos, `Decimal` (o centavos en `Int`) para dinero, nunca `Float`.
- Un solo cliente Prisma: el singleton de `src/lib/db.ts` (guardado en `globalThis` fuera de producción). Nunca `new PrismaClient()` en una ruta, acción o servicio.

## Migraciones
- Toda la estructura vive en `prisma/migrations/`. En local: `npx prisma migrate dev --name <que_cambia>`, y la carpeta de la migración se commitea con el cambio.
- En producción las migraciones corren solas **al arrancar el contenedor** con `migrate deploy`. Nunca a mano desde tu máquina.
- Con Prisma ≥ 6.6, `npx prisma migrate deploy` falla dentro del contenedor: el standalone no trae las dependencias de `@prisma/config` y muere con «Cannot find module 'effect'». El patrón bueno es la etapa `prisma-cli` del Dockerfile de ProAura:

```dockerfile
# misma imagen base que las otras etapas del Dockerfile
FROM node:22-alpine AS prisma-cli
WORKDIR /prisma-cli
RUN npm init -y >/dev/null && npm install --no-audit --no-fund prisma@<misma versión exacta del package.json>

# en la etapa runner
COPY --from=prisma-cli /prisma-cli/node_modules ./prisma-cli/node_modules
CMD ["sh", "-c", "node ./prisma-cli/node_modules/prisma/build/index.js migrate deploy --schema ./prisma/schema.prisma && node server.js"]
```

- Usa `&&` en el CMD: si la migración falla, el contenedor no arranca con un esquema a medias. Con `;` el error queda escondido.
- `prisma` y `@prisma/client` van con la misma versión exacta, sin `^`.
- **Nunca en producción:** `prisma db push`, `prisma migrate reset` ni SQL escrito a mano contra la base. Tampoco uses `db push` para «verificar la conexión», porque cambia el esquema sin dejar migración. Para probar la conexión usa `npx prisma migrate status`.
- Una migración que ya corrió en producción no se edita: se crea otra.
- Antes de commitear un cambio destructivo (borrar o renombrar una columna, NOT NULL nueva en una tabla con filas), lee el `migration.sql`. Si pierde datos, divídelo en dos migraciones: primero agregar y copiar, después quitar.

## Catálogos y seed
- Lo que producción necesita para funcionar (productos, planes, especialidades, países) va en una **migración**, nunca en el seed. Producción solo corre `migrate deploy` y el seed nunca se ejecuta allá. ProAura se quedó sin especialidades así, y el webhook de su primera compra falló por una FK (PR #5, migración `20261201003000_semillas_catalogos`).
- Cómo hacerlo: `npx prisma migrate dev --create-only --name catalogos`, escribe en el `migration.sql` los `INSERT ... ON CONFLICT ("id") DO UPDATE SET ...` (idempotentes) y aplícala con `npx prisma migrate dev`. En local la aplica la misma migración, sin pasar por el seed.
- En los catálogos usa ids estables y legibles (`'medicina-general'`), no cuid, para que el código y las FK los puedan nombrar.
- `prisma/seed.ts` es solo para datos de prueba en local: nada de catálogos de producción ni datos de personas reales.

## Queries
- Valida con Zod lo que manda el usuario antes de pasarlo a Prisma.
- Los datos de un usuario se filtran siempre por el id de la sesión (`where: { userId: session.user.id }`), nunca por un id que llegue del cliente.
- Las operaciones que deben pasar juntas van en `prisma.$transaction`.
- SQL crudo solo para métricas, siempre parametrizado con la plantilla ``prisma.$queryRaw`... ${valor}` ``. Nunca `$queryRawUnsafe` ni strings concatenados.
- Si la fila es grande (Json, textos largos), usa `select` y pide solo los campos que vas a usar.
