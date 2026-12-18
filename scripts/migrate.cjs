'use strict'
// Al arrancar el contenedor: aplica las migraciones pendientes con el CLI de Prisma (PRP-006, fase 1).
//
// La versión anterior de este script solo creaba las tablas si `User` no existía, así que ninguna
// migración nueva llegaba a producción. Además, la base de producción nació con ese script: tiene
// las tablas de la migración inicial, pero no la tabla `_prisma_migrations`. Por eso, si la base ya
// tiene tablas y no tiene ese registro, primero se marca la migración inicial como aplicada (pasa una
// sola vez) y después `migrate deploy` aplica solo las que falten. En una base vacía, `migrate deploy`
// crea todo desde cero.
//
// El CLI completo vive en /app/prisma-cli (etapa prisma-cli del Dockerfile): el output standalone de
// Next no trae sus dependencias. En local, PRISMA_CLI apunta al de node_modules.
const { execFileSync } = require('node:child_process')
const path = require('node:path')
const { PrismaClient } = require('@prisma/client')

const RAIZ = path.join(__dirname, '..')
const CLI = process.env.PRISMA_CLI || path.join(RAIZ, 'prisma-cli', 'node_modules', 'prisma', 'build', 'index.js')
const SCHEMA = path.join(RAIZ, 'prisma', 'schema.prisma')
const INICIAL = '20260506170608_init'

function prismaCli(args) {
  execFileSync(process.execPath, [CLI, ...args, '--schema', SCHEMA], { stdio: 'inherit' })
}

/** El esquema de la base: el `?schema=` de DATABASE_URL o `public`. Las consultas crudas de Prisma no lo
 *  aplican solas (corren con el search_path de la conexión), así que se pone explícito. */
function esquemaDeLaBase() {
  try {
    return new URL(process.env.DATABASE_URL || '').searchParams.get('schema') || 'public'
  } catch {
    return 'public'
  }
}

/** ¿La base ya tiene tablas (`User`) y ya tiene el registro de migraciones de Prisma? */
async function leerEstado() {
  const db = new PrismaClient({ log: ['error'] })
  const esquema = esquemaDeLaBase().replace(/"/g, '""')
  try {
    const [fila] = await db.$queryRaw`
      SELECT to_regclass(${`"${esquema}"."User"`}::text) IS NOT NULL AS "tieneTablas",
             to_regclass(${`"${esquema}"."_prisma_migrations"`}::text) IS NOT NULL AS "tieneRegistro"`
    return { tieneTablas: Boolean(fila?.tieneTablas), tieneRegistro: Boolean(fila?.tieneRegistro) }
  } finally {
    await db.$disconnect()
  }
}

async function main() {
  const { tieneTablas, tieneRegistro } = await leerEstado()
  if (tieneTablas && !tieneRegistro) {
    console.log(`[migrate] La base no tiene registro de migraciones: marco ${INICIAL} como aplicada (una sola vez).`)
    prismaCli(['migrate', 'resolve', '--applied', INICIAL])
  }
  console.log('[migrate] Aplicando migraciones pendientes...')
  prismaCli(['migrate', 'deploy'])
}

main().catch((e) => {
  console.error('[migrate] Falló:', e instanceof Error ? e.message : String(e))
  process.exitCode = 1
})
