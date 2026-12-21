// Parte de Playwright de scripts/test-procesar-estados.cjs (se corre con pw-run.cjs; los datos llegan en PRUEBA_F4_JSON).
// Formato de pw-run: una sola función async (page) => {...}; devuelve el reporte y falla con un throw.
async (page) => {
  const fs = require('node:fs')
  const path = require('node:path')
  const cfg = JSON.parse(fs.readFileSync(process.env.PRUEBA_F4_JSON, 'utf8'))
  const rec = Object.fromEntries(cfg.recs.map(r => [r.key, r]))
  const out = []
  let fallas = 0
  const ok = (cond, msg) => { out.push(`${cond ? 'OK   ' : 'FALLA'} ${msg}`); if (!cond) fallas++ }
  const shot = name => path.join(cfg.salida, name)
  page.setDefaultTimeout(90_000)

  // Sesión del usuario de prueba
  await page.goto(`${cfg.base}/login`)
  await page.fill('input[type=email]', cfg.email)
  await page.fill('input[type=password]', cfg.password)
  await page.click('button[type=submit]')
  await page.waitForURL(u => !new URL(u).pathname.startsWith('/login'), { timeout: 90_000 })

  // 1. Las tarjetas con sus 3 estados
  await page.goto(`${cfg.base}/recordings`)
  const card = r => page.locator('div.card.group', { hasText: r.title }).first()
  const aiButton = r => card(r).locator('button[data-ai-state]')
  for (const r of cfg.recs) {
    await card(r).waitFor()
    const b = aiButton(r)
    const state = await b.getAttribute('data-ai-state')
    const text = (await b.innerText()).replace(/\s+/g, ' ').trim()
    const disabled = await b.isDisabled()
    const esperado = { ready: [true, 'Datos de IA listos'], transcript: [false, 'Generar capítulos y resumen'], none: [false, 'Procesar con IA'] }[r.expect]
    ok(state === r.expect && disabled === esperado[0] && text.includes(esperado[1]),
      `${r.key}: «${text}»${disabled ? ' (desactivado)' : ''}, estado ${state} (esperado ${r.expect})`)
    await card(r).screenshot({ path: shot(`tarjeta-${r.key}-${r.expect}.png`) })
  }

  // 2. La ruta no vuelve a gastar donde ya hay datos
  const call = body => page.evaluate(async b => {
    const res = await fetch('/api/process/recording', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) })
    return { status: res.status, body: await res.json().catch(() => null) }
  }, body)
  let r = await call({ recording_id: rec.A.id })
  ok(r.status === 409 && r.body?.state === 'ready', `ruta, A con datos (audio): ${r.status} ${r.body?.state ?? ''}`)
  r = await call({ recording_id: rec.A.id, mode: 'analysis' })
  ok(r.status === 409, `ruta, A con datos (solo análisis): ${r.status}`)
  r = await call({ recording_id: rec.B.id })
  ok(r.status === 409 && r.body?.state === 'transcript', `ruta, B con transcripción (audio): ${r.status} ${r.body?.state ?? ''}`)
  r = await call({ recording_id: rec.C.id, mode: 'analysis' })
  ok(r.status === 400, `ruta, C sin datos (solo análisis): ${r.status}`)

  // 3. Menú: «Volver a procesar desde el audio» con confirmación (en A sí, en C no)
  const menu = async x => { await card(x).hover(); await card(x).locator('h3 + div > button').click() }
  await menu(rec.A)
  const opcion = page.getByRole('button', { name: 'Volver a procesar desde el audio' })
  ok(await opcion.isVisible(), 'menú de A: trae «Volver a procesar desde el audio»')
  await opcion.click()
  const dialogo = page.getByRole('dialog', { name: 'Volver a procesar desde el audio' })
  ok(await dialogo.isVisible(), 'la opción pide confirmación antes de procesar')
  await page.screenshot({ path: shot('confirmacion-reproceso.png') })
  await dialogo.getByRole('button', { name: 'Cancelar' }).click()
  ok(await aiButton(rec.A).getAttribute('data-ai-state') === 'ready', 'al cancelar, A sigue con sus datos')
  await menu(rec.C)
  ok(!(await opcion.isVisible()), 'menú de C (sin datos): no trae la opción')
  await page.keyboard.press('Escape')
  await card(rec.C).locator('h3 + div > button').click()

  // 4. B: «Generar capítulos y resumen» sin re-transcribir
  await aiButton(rec.B).click()
  await card(rec.B).locator('button[data-ai-state="ready"]').waitFor({ timeout: 150_000 }).catch(() => {})
  ok(await aiButton(rec.B).getAttribute('data-ai-state') === 'ready', 'B: «Generar capítulos y resumen» → «Datos de IA listos»')
  await card(rec.B).screenshot({ path: shot('tarjeta-B-despues.png') })
  await page.reload()
  ok(await aiButton(rec.B).getAttribute('data-ai-state') === 'ready', 'B sigue «Datos de IA listos» al recargar')

  // 5. Fase 3 en pantalla: Transcript y Traducciones de IA en Vivo, y los enlaces de ida y vuelta
  const tab = name => page.locator('button', { hasText: new RegExp(`^${name}( \\(\\d+\\))?$`) }).first()
  await page.goto(`${cfg.base}/v/${rec.A.slug}`)
  ok(await page.getByText('De IA en Vivo', { exact: true }).first().isVisible(), 'A, Transcript: líneas de IA en Vivo')
  const tradA = (await tab('Traducciones').innerText()).trim()
  ok(/\(12\)/.test(tradA), `A, pestaña «${tradA}»`)
  await tab('Traducciones').click()
  ok(await page.getByText('Let us review the progress of the master data migration.').first().isVisible(), 'A, Traducciones: traducción y original')
  await page.screenshot({ path: shot('video-A-traducciones.png'), fullPage: true })
  const deLaReunion = page.getByText('De la reunión de IA en Vivo:')
  ok(await deLaReunion.isVisible(), 'A: «De la reunión de IA en Vivo…» en el video')
  await page.goto(`${cfg.base}/meetings/${rec.A.meetingId}`)
  const ver = page.getByText('Ver grabación').first()
  ok(await ver.isVisible(), 'la reunión de A: «Ver grabación»')
  await ver.click()
  await page.waitForURL(u => new URL(u).pathname === `/v/${rec.A.slug}`, { timeout: 60_000 }).catch(() => {})
  ok(new URL(page.url()).pathname === `/v/${rec.A.slug}`, '«Ver grabación» lleva a la grabación de A')

  await page.goto(`${cfg.base}/v/${rec.B.slug}`)
  const capB = (await tab('Capítulos').innerText()).trim()
  ok(/\((\d+)\)/.test(capB), `B, pestaña «${capB}» después de generar`)
  await tab('Traducciones').click()
  ok(await page.getByText('Esta reunión no tenía la traducción activa.').isVisible(), 'B, Traducciones: dice que no tenía la traducción activa')

  // 6. D (procesada desde el audio): Transcript del audio y Traducciones de IA en Vivo intactas
  await page.goto(`${cfg.base}/v/${rec.D.slug}`)
  ok(await page.getByText('(audio)').first().isVisible() && !(await page.getByText('De IA en Vivo', { exact: true }).first().isVisible()), 'D, Transcript: el del audio')
  await tab('Traducciones').click()
  ok(await page.getByText('Let us review the progress of the master data migration.').first().isVisible(), 'D, Traducciones: siguen las de IA en Vivo')
  await page.screenshot({ path: shot('video-D-traducciones.png'), fullPage: true })

  const reporte = out.join('\n')
  if (fallas) throw new Error(`${fallas} falla(s)\n${reporte}`)
  return reporte
}
