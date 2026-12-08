#!/usr/bin/env node
// Cliente mínimo de la API de Coolify para el agente. La política de la empresa no deja usar curl ni wget
// en la terminal, así que las llamadas desde esta máquina van por aquí (en GitHub Actions el workflow sí usa curl).
// Lee la URL y el token de un archivo .env dentro del script y nunca los imprime. La respuesta sale con
// contraseñas, valores de variables y cadenas largas tipo token tapados.
//
// Uso (desde la raíz del proyecto):
//   node .claude/skills/coolify-deployer/scripts/coolify.cjs --env .env GET /version
//   node .claude/skills/coolify-deployer/scripts/coolify.cjs --env .env deploy <app_uuid>
//   node .claude/skills/coolify-deployer/scripts/coolify.cjs --env .env.local \
//        --url-var COOLIFY_URL --token-var COOLIFY_TOKEN PATCH /applications/<uuid> '{"health_check_host":"127.0.0.1"}'
//
// Opciones: --env <ruta> (obligatoria), --url-var (por defecto COOLIFY_URL) o --url <https://…> si el .env no trae la URL
// (por ejemplo, si el .env solo trae un token de deploy), --token-var (por defecto COOLIFY_TOKEN).
// Comandos: GET|POST|PATCH|DELETE <ruta bajo /api/v1> [json]  ·  deploy <app_uuid>  (POST /deploy?uuid=…&force=true)
// En Git Bash, si una ruta empieza con / y la convierte en ruta de Windows, antepón MSYS_NO_PATHCONV=1.
const fs = require('fs')
const path = require('path')

function fallar(msg) {
  console.error('coolify.cjs: ' + msg)
  console.error('Uso: node coolify.cjs --env <ruta .env> [--url https://… | --url-var X] [--token-var Y] GET|POST|PATCH|DELETE /ruta [json] | deploy <app_uuid>')
  process.exit(1)
}

const args = process.argv.slice(2)
const opt = { env: '', url: '', urlVar: 'COOLIFY_URL', tokenVar: 'COOLIFY_TOKEN' }
const resto = []
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--env') opt.env = args[++i] || ''
  else if (args[i] === '--url') opt.url = args[++i] || ''
  else if (args[i] === '--url-var') opt.urlVar = args[++i] || ''
  else if (args[i] === '--token-var') opt.tokenVar = args[++i] || ''
  else resto.push(args[i])
}
if (!opt.env) fallar('falta --env')
const rutaEnv = path.resolve(opt.env)
if (!fs.existsSync(rutaEnv)) fallar('no existe el archivo ' + rutaEnv)
for (const v of [opt.urlVar, opt.tokenVar]) if (!/^[A-Z0-9_]+$/.test(v)) fallar('nombre de variable inválido: ' + v)

const env = {}
for (const l of fs.readFileSync(rutaEnv, 'utf8').split(/\r?\n/)) {
  const m = l.match(/^([A-Z0-9_]+)=["']?(.*?)["']?\s*$/)
  if (m) env[m[1]] = m[2]
}
const base = (opt.url || env[opt.urlVar] || '').replace(/\/+$/, '')
const token = env[opt.tokenVar] || ''
if (!/^https:\/\/[a-z0-9.-]+(:\d+)?$/i.test(base)) fallar(`falta la URL del panel: pasa --url https://… o pon ${opt.urlVar} en ${opt.env}`)
if (!token) fallar(`${opt.tokenVar} falta en ${opt.env}`)

let metodo, ruta, cuerpo
const [cmd, a1, a2] = resto
if (cmd === 'deploy') {
  if (!/^[a-z0-9]{10,40}$/i.test(a1 || '')) fallar('deploy necesita el uuid de la app')
  metodo = 'POST'
  ruta = `/deploy?uuid=${a1}&force=true` // force=true: sin él Coolify no vuelve a bajar una imagen :latest
} else {
  metodo = String(cmd || '').toUpperCase()
  ruta = a1 || ''
  if (!['GET', 'POST', 'PATCH', 'DELETE'].includes(metodo)) fallar('método inválido: ' + (cmd || '(vacío)'))
  if (!ruta.startsWith('/')) fallar('la ruta debe empezar con / (por ejemplo /applications/<uuid>)')
  if (a2 !== undefined) {
    try { cuerpo = JSON.parse(a2) } catch { fallar('el cuerpo no es JSON válido') }
  }
}

// Tapa lo sensible antes de imprimir: valores de variables, contraseñas, URLs de bases y cadenas largas tipo token.
const SENSIBLE = /^(value|real_value|password|postgres_password|token|secret|.*_db_url|.*_password|.*_secret|.*_token)$/i
function tapar(x) {
  if (Array.isArray(x)) return x.map(tapar)
  if (x && typeof x === 'object') {
    const o = {}
    for (const [k, v] of Object.entries(x)) o[k] = SENSIBLE.test(k) && v != null && v !== '' ? '[tapado]' : tapar(v)
    return o
  }
  if (typeof x === 'string') return x.split(token).join('[tapado]').replace(/[A-Za-z0-9|_\-]{40,}/g, '[tapado]')
  return x
}

;(async () => {
  const r = await fetch(base + '/api/v1' + ruta, {
    method: metodo,
    headers: { Authorization: 'Bearer ' + token, Accept: 'application/json', 'Content-Type': 'application/json' },
    body: cuerpo ? JSON.stringify(cuerpo) : undefined,
    redirect: 'manual',
  })
  const texto = await r.text()
  let salida
  try { salida = JSON.stringify(tapar(JSON.parse(texto)), null, 1) } catch { salida = tapar(texto) }
  console.log(`${metodo} ${ruta} → HTTP ${r.status}`)
  console.log(String(salida).slice(0, 8000))
  if (!r.ok) process.exitCode = 2 // exitCode y no exit(): en Windows, exit() con fetch abierto truena (UV_HANDLE_CLOSING)
})().catch((e) => fallar('error de red: ' + e.message))
