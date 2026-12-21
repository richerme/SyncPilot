// PRP-006, fase 4: validación de «Procesar con IA» con sus 3 estados, en pantalla.
//
//   node scripts/test-procesar-estados.cjs [--salida <carpeta de capturas>]
//
// 1. Crea un esquema temporal en la base de desarrollo (.env.local, nunca producción) con scripts/migrate.cjs.
// 2. Siembra un usuario de prueba (contraseña al azar, no se imprime) y 4 grabaciones inventadas:
//      A con datos (reunión unida, traducciones y resumen) · B solo con transcripción (reunión sin resumen)
//      C sin datos · D procesada desde el audio (transcripción del audio + reunión con traducciones + resumen).
// 3. Levanta la app en local (next dev con webpack en el puerto 3117) apuntando a ese esquema. Sin --turbopack: Turbopack
//    toma como raíz la carpeta de Business OS (hay dos package-lock) y no compila. El log queda en <salida>/app.log.
// 4. Corre test-procesar-estados.pw.js con pw-run.cjs (skill navegador de Business OS): capturas de cada tarjeta, la
//    ruta responde 409 donde ya hay datos, el menú y su confirmación, «Generar capítulos y resumen» en B (llama al
//    modelo con 12 líneas inventadas, centavos), y las pestañas Traducciones y los enlaces de la fase 3.
// 5. Revisa en la base que B quedó con resumen sin transcribir audio, y borra el esquema y apaga la app.
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const crypto = require('node:crypto')
const { spawn, execFileSync } = require('node:child_process')
const { PrismaClient } = require('@prisma/client')
const bcrypt = require('bcryptjs')

const RAIZ = path.join(__dirname, '..')
const PW_RUN = process.env.PW_RUN || 'C:/Users/s10112/Developer/Business OS/.claude/skills/navegador/scripts/pw-run.cjs'
const PUERTO = 3117
const BASE = `http://localhost:${PUERTO}`
const iSalida = process.argv.indexOf('--salida')
const SALIDA = iSalida > 0 ? path.resolve(process.argv[iSalida + 1]) : path.join(os.tmpdir(), 'syncpilot-prueba-f4')

function urlBase() {
  for (const f of ['.env.local', '.env']) {
    const p = path.join(RAIZ, f)
    if (!fs.existsSync(p)) continue
    const m = fs.readFileSync(p, 'utf8').match(/^DATABASE_URL=["']?([^"'\r\n]+)/m)
    if (m) { const u = new URL(m[1]); u.hostname = u.hostname.replace('-pooler', ''); return u }
  }
  throw new Error('No hay DATABASE_URL en .env.local ni en .env')
}

const FRASES = [
  ['Revisemos el avance de la migración de datos maestros.', 'Let us review the progress of the master data migration.'],
  ['Los proveedores ya están cargados en calidad.', 'The suppliers are already loaded in quality.'],
  ['Falta validar los materiales con su unidad de medida.', 'We still need to validate the materials with their unit of measure.'],
  ['La interfaz de pedidos sigue con errores de mapeo.', 'The order interface still has mapping errors.'],
  ['Propongo una prueba integral el jueves.', 'I propose an end-to-end test on Thursday.'],
  ['De acuerdo, preparo los casos de prueba.', 'Agreed, I will prepare the test cases.'],
]
const MIN = 60_000

/** Una reunión inventada de 5 min unida a la grabación, con 12 líneas (con o sin traducción). */
async function reunion(db, userId, rec, inicio, traducida) {
  const m = await db.meeting.create({ data: {
    userId, title: `Reunión inventada (${rec.title})`, status: 'done', startedAt: inicio, endedAt: new Date(inicio.getTime() + 5 * MIN),
    recordingId: rec.id, recordingOffsetMs: 30_000,
  } })
  await db.transcript.createMany({ data: Array.from({ length: 12 }, (_, i) => {
    const [es, en] = FRASES[i % FRASES.length]
    return { meetingId: m.id, startMs: i * 22_000, endMs: i * 22_000 + 8_000, speaker: i % 2 ? 'me' : 'meeting', text: es, language: 'es',
      translation: traducida ? en : null, translationLang: traducida ? 'en' : null }
  }) })
  return m
}

async function resumen(db, recordingId) {
  await db.aiSummary.create({ data: { recordingId, summaryText: 'Resumen inventado de la prueba.', keyPoints: ['Punto inventado'], sentiment: 'neutral', modelVersion: 'prueba' } })
  await db.chapter.createMany({ data: [
    { recordingId, title: 'Avance', startMs: 0, endMs: 2 * MIN, orderIndex: 0 },
    { recordingId, title: 'Siguientes pasos', startMs: 2 * MIN, endMs: 5 * MIN, orderIndex: 1 },
  ] })
}

async function sembrar(db) {
  const password = crypto.randomBytes(18).toString('base64url')
  const user = await db.user.create({ data: { email: 'prueba-f4@ejemplo.test', name: 'Prueba', password: await bcrypt.hash(password, 10) } })
  const sello = Date.now().toString(36)
  const recs = {}
  const defs = [['D', 'Prueba D · procesada desde el audio', 'ready'], ['C', 'Prueba C · sin datos', 'none'], ['B', 'Prueba B · solo transcripción', 'transcript'], ['A', 'Prueba A · con datos', 'ready']]
  for (const [i, [key, title, expect]] of defs.entries()) {
    const t0 = new Date(Date.now() - (i + 1) * 3600_000)
    const rec = await db.recording.create({ data: { userId: user.id, title, slug: `prueba-f4-${key.toLowerCase()}-${sello}`, status: 'ready', durationSecs: 360, recordedAt: t0, createdAt: t0 } })
    recs[key] = { key, id: rec.id, slug: rec.slug, title, expect, t0 }
  }
  const mA = await reunion(db, user.id, recs.A, new Date(recs.A.t0.getTime() + 30_000), true)
  await resumen(db, recs.A.id)
  await reunion(db, user.id, recs.B, new Date(recs.B.t0.getTime() + 30_000), false)
  await reunion(db, user.id, recs.D, new Date(recs.D.t0.getTime() + 30_000), true)
  await db.transcript.createMany({ data: FRASES.map(([es], i) => ({ recordingId: recs.D.id, startMs: i * 30_000, endMs: (i + 1) * 30_000, text: `${es} (audio)`, language: 'es' })) })
  await resumen(db, recs.D.id)
  recs.A.meetingId = mA.id
  return { email: user.email, password, recs: Object.values(recs).map(({ t0, ...r }) => r) }
}

async function esperarApp(proc) {
  for (let i = 0; i < 120; i++) {
    if (proc.exitCode !== null) throw new Error('La app se cerró al arrancar')
    const ok = await fetch(`${BASE}/login`).then(r => r.status < 500).catch(() => false)
    if (ok) return
    await new Promise(r => setTimeout(r, 1000))
  }
  throw new Error('La app no respondió en 2 min')
}

function apagar(proc) {
  if (!proc || proc.exitCode !== null) return
  if (process.platform === 'win32') { try { execFileSync('taskkill', ['/pid', String(proc.pid), '/T', '/F'], { stdio: 'ignore' }) } catch {} }
  else proc.kill('SIGTERM')
}

async function revisarBase(db, cfg) {
  const B = cfg.recs.find(r => r.key === 'B')
  const rec = await db.recording.findUnique({ where: { id: B.id }, select: { _count: { select: { transcripts: true, aiSummaries: true, chapters: true } } } })
  const live = await db.transcript.count({ where: { meeting: { recordingId: B.id } } })
  const bien = rec._count.aiSummaries === 1 && rec._count.chapters > 0 && rec._count.transcripts === 0 && live === 12
  console.log(`${bien ? 'OK   ' : 'FALLA'} base: B con ${rec._count.aiSummaries} resumen y ${rec._count.chapters} capítulos, ${rec._count.transcripts} líneas de audio (sin re-transcribir) y sus 12 líneas de IA en Vivo intactas`)
  return bien ? 0 : 1
}

async function main() {
  fs.mkdirSync(SALIDA, { recursive: true })
  const base = urlBase()
  const esquema = `prueba_f4_${Date.now().toString(36)}`
  const urlTemp = new URL(base.toString()); urlTemp.searchParams.set('schema', esquema)
  const admin = new PrismaClient({ datasources: { db: { url: base.toString() } }, log: ['error'] })
  const db = new PrismaClient({ datasources: { db: { url: urlTemp.toString() } }, log: ['error'] })
  const cfgPath = path.join(os.tmpdir(), `syncpilot-f4-${process.pid}.json`)
  let app = null, fallas = 0
  await admin.$executeRawUnsafe(`CREATE SCHEMA "${esquema}"`)
  try {
    execFileSync(process.execPath, [path.join(RAIZ, 'scripts', 'migrate.cjs')], {
      env: { ...process.env, DATABASE_URL: urlTemp.toString(), PRISMA_CLI: path.join(RAIZ, 'node_modules', 'prisma', 'build', 'index.js') },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    const cfg = { base: BASE, salida: SALIDA, ...(await sembrar(db)) }
    fs.writeFileSync(cfgPath, JSON.stringify(cfg), { mode: 0o600 })
    console.log(`Esquema temporal listo y 4 grabaciones inventadas. Levantando la app en ${BASE}…`)
    const log = fs.openSync(path.join(SALIDA, 'app.log'), 'w')
    app = spawn(process.execPath, [path.join(RAIZ, 'node_modules', 'next', 'dist', 'bin', 'next'), 'dev', '-p', String(PUERTO)], {
      cwd: RAIZ, stdio: ['ignore', log, log],
      env: { ...process.env, DATABASE_URL: urlTemp.toString(), AUTH_TRUST_HOST: 'true', AUTH_URL: BASE, NEXTAUTH_URL: BASE },
    })
    await esperarApp(app)
    const pw = spawn(process.execPath, [PW_RUN, path.join(__dirname, 'test-procesar-estados.pw.js')], {
      env: { ...process.env, PRUEBA_F4_JSON: cfgPath }, stdio: ['ignore', 'inherit', 'inherit'],
    })
    const code = await new Promise(r => pw.on('exit', r))
    if (code !== 0) fallas++
    fallas += await revisarBase(db, cfg)
    console.log(`Capturas en ${SALIDA}`)
  } finally {
    apagar(app)
    fs.rmSync(cfgPath, { force: true })
    await db.$disconnect()
    await admin.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${esquema}" CASCADE`).catch(() => {})
    await admin.$disconnect()
    console.log('Esquema temporal borrado y app apagada.')
  }
  console.log(fallas ? `\n${fallas} falla(s)` : '\nTodo en verde')
  process.exitCode = fallas ? 1 : 0
}

main().catch(e => { console.error('ERROR', e instanceof Error ? e.message.replace(/postgres(ql)?:\/\/\S+/g, '<url>') : String(e)); process.exitCode = 1 })
