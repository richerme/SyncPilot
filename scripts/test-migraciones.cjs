'use strict'
// Validación de la fase 1 del PRP-006: las migraciones llegan a producción sin perder datos.
//   node scripts/test-migraciones.cjs
//
// Usa la base de desarrollo de .env.local (nunca la de producción) y trabaja en 2 esquemas temporales
// que borra al final:
//   1. «como producción»: las tablas se crean igual que lo hacía la versión anterior de migrate.cjs
//      (el SQL de la migración inicial, sentencia por sentencia, sin _prisma_migrations), con datos
//      inventados. Luego corre el migrate.cjs nuevo 2 veces: la 1.ª registra la inicial y aplica la
//      nueva; la 2.ª no tiene nada pendiente. El conteo de filas de cada tabla no cambia.
//   2. «base vacía»: el migrate.cjs nuevo crea todo desde cero (instalación nueva).
//   3. «producción real» (leída el 18 dic 2026): sí tenía _prisma_migrations, creada a mano en mayo, con la inicial
//      registrada y checksum ''. migrate.cjs no la vuelve a marcar y migrate deploy aplica solo la nueva.
// Las llaves del .env.local solo se leen aquí dentro; nunca se imprimen.
const fs = require('node:fs')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const { PrismaClient } = require('@prisma/client')

const RAIZ = path.join(__dirname, '..')
const MIGRACIONES = path.join(RAIZ, 'prisma', 'migrations')
const CLI_LOCAL = path.join(RAIZ, 'node_modules', 'prisma', 'build', 'index.js')

function urlBase() {
  for (const f of ['.env.local', '.env']) {
    const p = path.join(RAIZ, f)
    if (!fs.existsSync(p)) continue
    const m = fs.readFileSync(p, 'utf8').match(/^DATABASE_URL=["']?([^"'\r\n]+)/m)
    if (m) {
      const u = new URL(m[1])
      // Neon: el pooler no sirve para migrar; el host directo es el mismo sin «-pooler»
      u.hostname = u.hostname.replace('-pooler', '')
      return u
    }
  }
  throw new Error('No hay DATABASE_URL en .env.local ni en .env')
}

function conEsquema(base, esquema) {
  const u = new URL(base.toString())
  u.searchParams.set('schema', esquema)
  return u.toString()
}

/** Prisma no aplica el ?schema= a las consultas crudas (corren en public): todo lo crudo de la prueba va
 *  en una transacción con su search_path, así cada sentencia cae en el esquema temporal. */
function enEsquema(db, esquema, fn) {
  return db.$transaction(async (tx) => {
    await tx.$executeRawUnsafe(`SET LOCAL search_path TO "${esquema}"`)
    return fn(tx)
  }, { timeout: 120000, maxWait: 30000 })
}

/** Lo que hacía la versión anterior de migrate.cjs con una base vacía (copiado de main, 17 dic). */
async function crearComoProduccion(db) {
  const dirs = fs.readdirSync(MIGRACIONES).filter((d) => fs.statSync(path.join(MIGRACIONES, d)).isDirectory()).sort()
  const sql = fs.readFileSync(path.join(MIGRACIONES, dirs[0], 'migration.sql'), 'utf8')
  const stmts = sql.split(';')
    .map((c) => c.split('\n').filter((l) => !l.trimStart().startsWith('--')).join('\n').trim())
    .filter((s) => s.length > 5)
  for (const stmt of stmts) await db.$executeRawUnsafe(stmt)
  return dirs[0]
}

/** Datos inventados: nada de reuniones reales. */
async function sembrar(db) {
  await db.$executeRawUnsafe(`INSERT INTO "User" (id, email, "updatedAt") VALUES ('u_prueba', 'prueba@ejemplo.test', now())`)
  await db.$executeRawUnsafe(`INSERT INTO "Recording" (id, "userId", title, slug, "shareToken", "updatedAt")
    VALUES ('r_prueba', 'u_prueba', 'Grabación de prueba', 'grabacion-de-prueba', 'tok_prueba', now())`)
  await db.$executeRawUnsafe(`INSERT INTO "Meeting" (id, "userId", title, "updatedAt") VALUES ('m_prueba', 'u_prueba', 'Reunión inventada', now())`)
  for (let i = 0; i < 25; i++) {
    await db.$executeRawUnsafe(`INSERT INTO "Transcript" (id, "meetingId", "startMs", "endMs", speaker, text)
      VALUES ('t_${i}', 'm_prueba', ${i * 4000}, ${i * 4000 + 3500}, '${i % 2 ? 'me' : 'meeting'}', 'Línea inventada número ${i} sobre la flota ficticia')`)
  }
}

async function contar(db) {
  const tablas = await db.$queryRaw`SELECT table_name FROM information_schema.tables
    WHERE table_schema = current_schema() AND table_type = 'BASE TABLE' AND table_name <> '_prisma_migrations' ORDER BY 1`
  const out = {}
  for (const { table_name: t } of tablas) {
    const [r] = await db.$queryRawUnsafe(`SELECT COUNT(*)::int AS n FROM "${t}"`)
    out[t] = r.n
  }
  return out
}

function migrar(url) {
  try {
    return execFileSync(process.execPath, [path.join(RAIZ, 'scripts', 'migrate.cjs')], {
      env: { ...process.env, DATABASE_URL: url, PRISMA_CLI: CLI_LOCAL }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
    })
  } catch (e) {
    throw new Error(`migrate.cjs falló: ${(e.stdout || '') + (e.stderr || '')}`.slice(0, 1500))
  }
}

let fallas = 0
function revisar(ok, texto) { console.log(`${ok ? 'OK   ' : 'FALLA'} ${texto}`); if (!ok) fallas++ }

async function columnas(db) {
  const r = await db.$queryRaw`SELECT table_name || '.' || column_name AS c FROM information_schema.columns
    WHERE table_schema = current_schema() AND ((table_name = 'Meeting' AND column_name IN ('recordingId', 'recordingOffsetMs'))
      OR (table_name = 'Transcript' AND column_name IN ('translation', 'translationLang')))`
  return r.map((x) => x.c).sort()
}

async function main() {
  const base = urlBase()
  const sufijo = Date.now().toString(36)
  const ESQ_PROD = `prueba_migr_prod_${sufijo}`
  const ESQ_VACIA = `prueba_migr_vacia_${sufijo}`
  const ESQ_REAL = `prueba_migr_real_${sufijo}`
  const admin = new PrismaClient({ datasources: { db: { url: base.toString() } }, log: ['error'] })
  try {
    for (const e of [ESQ_PROD, ESQ_VACIA, ESQ_REAL]) await admin.$executeRawUnsafe(`CREATE SCHEMA "${e}"`)

    // 1. Base como la de producción
    const urlProd = conEsquema(base, ESQ_PROD)
    const prod = new PrismaClient({ datasources: { db: { url: urlProd } }, log: ['error'] })
    try {
      const inicial = await enEsquema(prod, ESQ_PROD, crearComoProduccion)
      await enEsquema(prod, ESQ_PROD, sembrar)
      const antes = await enEsquema(prod, ESQ_PROD, contar)
      console.log(`Base como producción (${inicial}, sin _prisma_migrations): ${Object.keys(antes).length} tablas, ${Object.values(antes).reduce((a, b) => a + b, 0)} filas`)

      const salida1 = migrar(urlProd)
      revisar(/marco 20260506170608_init como aplicada/.test(salida1), '1.ª corrida: marca la migración inicial como aplicada')
      revisar(/prp006_reunion_en_grabacion/.test(salida1) && /applied|aplicad/i.test(salida1), '1.ª corrida: aplica prp006_reunion_en_grabacion')
      const cols = await enEsquema(prod, ESQ_PROD, columnas)
      revisar(cols.length === 4, `columnas nuevas: ${cols.join(', ')}`)
      const reg = await enEsquema(prod, ESQ_PROD, (tx) => tx.$queryRaw`SELECT migration_name, finished_at IS NOT NULL AS ok FROM "_prisma_migrations" ORDER BY migration_name`)
      revisar(reg.length === 2 && reg.every((r) => r.ok), `_prisma_migrations: ${reg.map((r) => r.migration_name).join(', ')}`)

      const salida2 = migrar(urlProd)
      revisar(/No pending migrations to apply/i.test(salida2) && !/marco .* como aplicada/.test(salida2), '2.ª corrida: sin migraciones pendientes y sin volver a marcar la inicial')

      const despues = await enEsquema(prod, ESQ_PROD, contar)
      const iguales = JSON.stringify(antes) === JSON.stringify(despues)
      revisar(iguales, `conteo de filas igual antes y después (${Object.entries(despues).filter(([, n]) => n).map(([t, n]) => `${t} ${n}`).join(', ')})`)
      const [t] = await enEsquema(prod, ESQ_PROD, (tx) => tx.$queryRaw`SELECT COUNT(*)::int AS n FROM "Transcript" WHERE translation IS NULL AND "translationLang" IS NULL`)
      revisar(t.n === 25, 'las 25 líneas de antes quedan con traducción vacía')
    } finally {
      await prod.$disconnect()
    }

    // 2. Base vacía (instalación nueva)
    const urlVacia = conEsquema(base, ESQ_VACIA)
    const vacia = new PrismaClient({ datasources: { db: { url: urlVacia } }, log: ['error'] })
    try {
      const salida = migrar(urlVacia)
      revisar(!/marco .* como aplicada/.test(salida), 'base vacía: no marca nada a mano')
      const tablas = Object.keys(await enEsquema(vacia, ESQ_VACIA, contar))
      const colsVacia = await enEsquema(vacia, ESQ_VACIA, columnas)
      revisar(tablas.includes('User') && tablas.includes('Meeting') && colsVacia.length === 4, `base vacía: crea ${tablas.length} tablas con las columnas nuevas`)
    } finally {
      await vacia.$disconnect()
    }

    // 3. Como la producción real: registro de migraciones hecho a mano, con checksum ''
    const urlReal = conEsquema(base, ESQ_REAL)
    const realDb = new PrismaClient({ datasources: { db: { url: urlReal } }, log: ['error'] })
    try {
      const inicial = await enEsquema(realDb, ESQ_REAL, crearComoProduccion)
      await enEsquema(realDb, ESQ_REAL, async (tx) => {
        await tx.$executeRawUnsafe(`CREATE TABLE "_prisma_migrations" (id varchar(36) PRIMARY KEY NOT NULL, checksum varchar(64) NOT NULL DEFAULT '',
          finished_at timestamptz, migration_name varchar(255) NOT NULL, logs text, rolled_back_at timestamptz,
          started_at timestamptz NOT NULL DEFAULT now(), applied_steps_count integer NOT NULL DEFAULT 0)`)
        await tx.$executeRawUnsafe(`INSERT INTO "_prisma_migrations" (id, checksum, finished_at, migration_name, started_at, applied_steps_count)
          VALUES (gen_random_uuid()::text, '', now() - interval '200 days', '${inicial}', now() - interval '200 days', 1)`)
        await sembrar(tx)
      })
      const antes = await enEsquema(realDb, ESQ_REAL, contar)
      const salida = migrar(urlReal)
      revisar(!/marco .* como aplicada/.test(salida) && /prp006_reunion_en_grabacion/.test(salida), 'producción real: no vuelve a marcar la inicial y aplica solo la nueva')
      const despues = await enEsquema(realDb, ESQ_REAL, contar)
      revisar(JSON.stringify(antes) === JSON.stringify(despues) && (await enEsquema(realDb, ESQ_REAL, columnas)).length === 4, 'producción real: mismo conteo de filas y las 4 columnas nuevas')
    } finally {
      await realDb.$disconnect()
    }
  } finally {
    for (const e of [ESQ_PROD, ESQ_VACIA, ESQ_REAL]) await admin.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${e}" CASCADE`).catch(() => {})
    await admin.$disconnect()
    console.log('Esquemas temporales borrados.')
  }
  console.log(fallas ? `\n${fallas} falla(s)` : '\nTodo en verde')
  process.exitCode = fallas ? 1 : 0
}

main().catch((e) => { console.error('ERROR', e instanceof Error ? e.message : String(e)); process.exitCode = 1 })
