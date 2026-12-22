# PRP-006: Lo de IA en Vivo queda en la grabación de esa reunión (Transcript, Capítulos, Resumen IA y Traducciones)

> **Estado**: APROBADO (16 dic 2026, 8:45: «1a, 2a, 3a, 4a, 5a» en `x16-tu-syncpilot-prp006`). Construcción por fases desde el jue 17 a las 12:23 (`j17-claude-syncpilot-prp006`). **EN CURSO:** fases 1 a 5 EN PRODUCCIÓN (18 dic: PR #9 `37a0e69` y PR #10 `355b9c4`; 22 dic: PR #11 `2ccea62` y PR #12 `763dbc5`, cada uno con su palomita, respaldo de la base antes y el mismo conteo de filas después; `--aplicar` el 22 dic con su OK: 14 reuniones unidas). Falta la fase 6: la reunión real del usuario.
> **Fecha**: 2026-12-16
> **Proyecto**: SyncPilot (repo `richerme/syncpilot`) / Grabaciones + IA en Vivo (continúa [PRP-003](prp-003-ia-en-vivo-fluida.md) y [PRP-005](prp-005-investigar-libre-e-idiomas-en-vivo.md))
> **Pedido del usuario** (16 dic 2026): «guardar la transcripción y las traducciones de IA en Vivo en la grabación de esa reunión (pestañas Transcript, Capítulos, Resumen IA y una nueva Traducciones), y desactivar Procesar con IA en Mis Grabaciones cuando la grabación ya tiene sus datos de IA»
> **Tarea de la Torre**: `x16-tu-syncpilot-prp006` (aprobado); las sesiones de construcción son `j17-claude-syncpilot-prp006` y las que encadene cada una
> **Depende de**: nada; `main` en `fec4c7a` (11 dic)

---

## Objetivo
Cuando grabas una reunión y a la vez usas IA en Vivo, al terminar abres la grabación y ya están llenas sus pestañas: **Transcript** (lo que transcribió IA en Vivo, con los tiempos del video), **Capítulos** y **Resumen IA** (de toda la reunión) y **Traducciones** (lo que se tradujo en vivo). No hace falta pulsar nada ni volver a transcribir el audio. En Mis Grabaciones, «Procesar con IA» queda desactivado en las grabaciones que ya tienen sus datos.

## Por qué
| Lo que pasa hoy (revisado en el código, 16 dic) | Cómo lo resuelve este PRP |
|---|---|
| La transcripción de IA en Vivo solo vive en Reuniones, como texto sin video. La reunión y la grabación no están unidas en la base: son dos cosas sueltas. | La reunión se une sola a la grabación que corría a la misma hora, y la grabación muestra sus líneas con los tiempos del video. |
| **Las traducciones no se guardan en ningún lado.** Viven solo en la memoria de la pestaña (`segmentTranslations` y `useLiveTranslation`): al cerrarla, se pierden. | Cada línea guarda su traducción y el idioma, mientras la reunión corre. |
| Para llenar las pestañas hay que pulsar «Procesar con IA», que vuelve a transcribir todo el audio: 120 llamadas en fila por hora de video, ~0.15 USD por hora hoy y ~0.30 USD desde el 1 ene 2027 (estimado, ver Costos). La página deja de esperar a los 3 minutos y marca «Error» aunque el servidor siga trabajando. | Se reutiliza lo que IA en Vivo ya transcribió: cero re-transcripción. |
| El análisis solo lee los **primeros 6,000 caracteres** de la transcripción (`process/recording/route.ts:153`), unos 10 minutos de una reunión de 1 h, y le pasa el texto sin tiempos: los capítulos traen tiempos inventados. | Capítulos y resumen leen la reunión completa, con el tiempo del video en cada línea. |
| El botón sigue activo en una grabación ya procesada: si lo pulsas, borra lo que había y vuelve a gastar. | Desactivado cuando ya hay datos (y el servidor también lo rechaza). |

**Valor:** repasas cualquier reunión con video, texto, capítulos y traducción en un solo lugar (es para lo que existe el Live Translator: practicar el listening y consultar lo que no se entendió). Se evitan ~0.30 USD por hora de grabación en cada «Procesar con IA» desde enero y las traducciones dejan de perderse.

## Qué

### Criterios de éxito
- [ ] En una reunión real con Grabación + IA en Vivo, las 4 pestañas de la grabación están llenas a menos de 2 minutos de cerrar las dos, sin pulsar nada.
- [ ] Transcript de la grabación = el de la reunión: el mismo número de líneas (100 %).
- [ ] Traducciones: el 100 % de las líneas que se veían traducidas en pantalla al terminar quedan guardadas, cada una con su idioma (prueba de la fase 2 y conteo en la reunión real).
- [ ] Al hacer clic en una línea (de Transcript o de Traducciones), el video salta a ±5 s de donde se dijo, revisado en 5 líneas al azar.
- [ ] Capítulos de toda la reunión: el último empieza en el último 25 % del video y todos los tiempos caen dentro del video, en orden.
- [ ] «Procesar con IA» desactivado en toda grabación con transcripción y resumen, y la ruta del servidor responde 409 si alguien la llama igual.
- [ ] Una grabación sin reunión sigue como hoy: «Procesar con IA» funciona y ahora lee toda la transcripción.
- [ ] La migración llega a producción sin perder datos: conteo de filas de cada tabla igual antes y después.

### Comportamiento esperado (happy path)
1. Inicias la Grabación y después abres IA en Vivo con la traducción activa, como siempre. En pantalla nada cambia.
2. Mientras hablan, cada línea y su traducción se guardan en cuanto aparecen (la traducción se manda en lotes cada ~5 s y al terminar).
3. Terminas la sesión y detienes la grabación, en cualquier orden.
4. Cuando las dos están cerradas, el servidor une la reunión con la grabación (la que corría a esa hora) y genera Capítulos y Resumen IA con toda la reunión.
5. En Mis Grabaciones, la tarjeta dice «IA en Vivo» y el botón aparece desactivado: «Datos de IA listos».
6. Abres el video:
   - **Transcript:** las líneas de IA en Vivo, con «Rick» o «Reunión», y la línea activa sigue al video;
   - **Capítulos** con sus tiempos reales;
   - **Resumen IA:** resumen, puntos clave y pendientes;
   - **Traducciones:** cada línea traducida, con los mismos tiempos, también sigue al video;
   - **Comentarios:** igual que hoy.
7. Si la reunión no tenía la traducción activa, la pestaña Traducciones lo dice y ofrece lo que elijas en la decisión 2.

## Decisiones del usuario (aprobadas el 16 dic 2026)
<!-- Al aprobarse, el título pasa a «Decisiones del usuario (aprobadas el <fecha>)».
     Arriba va «Lo que eligió» (con sus ajustes); abajo quedan las opciones como referencia. -->

**Lo que eligió:** «1a, 2a, 3a, 4a, 5a» (16 dic, 8:45): las grabaciones de antes con el script y su reporte `--simular`; «Traducir ahora» en la pestaña; capítulos y resumen solos al cerrar; en el idioma de la reunión; y «Procesar con IA» desactivado con «Volver a procesar desde el audio» en el menú.

**Construcción:** fase 1 el jue 17 dic (rama `feat/prp006-f1-migraciones`, PR propio); fase 2 el vie 18 si no alcanza el jue; fase 3 el vie 18; fases 4 y 5 el lun 21; la 6 (reunión real) el mar 22.

**Opciones:**
1. **Grabaciones de antes (las que ya tienes con su reunión de IA en Vivo):**
   - **(a) recomendada:** un script que corre una vez y aplica la misma regla de unión por horario a las grabaciones viejas que todavía no tienen datos de IA, y les genera Capítulos y Resumen. Primero da un reporte (`--simular`) con cada pareja, cuánto se cruzan y el desfase; se aplica con tu OK. Las que ya procesaste con «Procesar con IA» no se tocan. Las reuniones viejas no tienen traducciones guardadas, porque nunca se guardaron. Costo: ~0.05 USD por hora de reunión, una sola vez.
   - (b) solo de aquí en adelante. 0 USD, pero tus grabaciones de antes siguen con las pestañas vacías.
2. **Pestaña Traducciones cuando la reunión no tenía la traducción activa** (y en las reuniones viejas):
   - **(a) recomendada:** un botón «Traducir ahora» en la pestaña, al idioma de tu Live Translator, con Gemini Flash-Lite: ~0.06 USD por hora de reunión y solo cuando lo pides. Las veces que no la necesitas, no cuesta.
   - (b) traducir siempre al cerrar la reunión, aunque no la hayas visto en vivo: ~0.06 USD por hora en cada reunión, unos 2.4 USD al mes con 40 horas.
   - (c) la pestaña solo muestra lo que se tradujo en vivo; si no hubo, queda vacía.
3. **Capítulos y Resumen IA:**
   - **(a) recomendada:** se generan solos cuando se cierran la reunión y la grabación, la que termine al último. Es lo que pediste («que ya tenga sus datos») y cuesta ~0.05 USD por hora.
   - (b) con un botón «Generar capítulos y resumen» que usa lo de IA en Vivo, sin re-transcribir. Pagas solo lo que abres, pero hay que acordarse.
4. **Idioma de Capítulos y Resumen IA:**
   - **(a) recomendada:** el idioma en que fue la reunión. Coincide con el Transcript y con el Copiloto, los términos de SAP no salen traducidos raro y lo puedes pasar al cliente tal cual. En español ya tienes la pestaña Traducciones.
   - (b) siempre en español.
   - (c) en los dos idiomas: dos resúmenes, ~0.02 USD más por reunión.
5. **«Procesar con IA» cuando la grabación ya tiene datos:**
   - **(a) recomendada:** desactivado, con la leyenda «Datos de IA listos», y en el menú (los tres puntos) queda «Volver a procesar desde el audio», con confirmación. Es por si una reunión quedó con huecos, como el 24 nov, cuando la laptop se congeló y lo que no se capturó no llegó a IA en Vivo. Reprocesar cambia Transcript, Capítulos y Resumen por la versión del audio; Traducciones sigue siendo la de IA en Vivo.
   - (b) desactivado sin excepción, tal como lo pediste. Si una reunión queda con huecos, no hay forma de rehacerla desde el audio.

## Contexto

### Lo que ya existe (y se reutiliza)
- `src/app/v/[slug]/VideoPlayerPage.tsx`: la página del video, con las pestañas Transcript, Capítulos, Resumen IA y Comentarios (`TABS`, línea 161). El clic en una línea o capítulo salta el video (`seekToMs`), la línea activa sigue al video y los capítulos se marcan en la barra. La pestaña Traducciones se arma igual que Transcript.
- `src/app/v/[slug]/page.tsx`: lee `recording.transcripts/chapters/aiSummaries/actionItems`. Solo cambia de dónde salen las líneas.
- `src/app/(main)/recordings/RecordingsClient.tsx:139`: el botón aparece en toda grabación `ready` o `error`, sin ver si ya tiene datos. La página deja de esperar a los 180 s (línea 201).
- `src/app/api/process/recording/route.ts`: borra lo anterior, extrae el audio en tramos de 30 s, los transcribe uno por uno (Gemini → Whisper) y analiza `fullTranscript.slice(0, 6000)`, siempre con `language: 'es'`.
- `src/features/live/hooks/useLiveSession.ts:160`: `saveSegment` guarda cada línea en `POST /api/meetings/:id` con `speaker` (me/meeting), pero con `language: 'es'` fijo. La traducción no viaja.
- `src/app/live/page.tsx:282`: lo que se ve traducido es `session.segmentTranslations[id] ?? translations[id]`. Es lo que hay que guardar: Soniox, sus correcciones tardías (`amendTranslation`), el respaldo con Gemini (`translateFallback`) y la traducción de tu voz.
- `prisma/schema.prisma`: `Transcript` ya acepta `recordingId` o `meetingId`. `Meeting` y `Recording` no tienen relación. `Recording.recordedAt` existe pero nunca se llena: la grabación se crea antes de que elijas la pantalla.
- `src/features/recording/store/recordingStore.ts`: la Grabación y IA en Vivo corren en la misma pestaña (`setLiveActive`). Si sales de `/live`, la sesión se corta; por eso siempre se graba primero y luego se abre IA en Vivo.
- `src/lib/meetingTranscript.ts`: arma la reunión completa con `[mm:ss]` y quién habla (la usa el Copiloto). El análisis usa el mismo formato con los tiempos del video.
- `src/lib/copilotAnswer.ts`: el patrón Gemini → OpenRouter con aviso claro si fallan los dos.
- `src/app/api/audio-tools/meeting-analysis/route.ts`: análisis de reunión de Voice AI (también lee solo 6,000 caracteres). Se queda como está.
- `scripts/migrate.cjs` + `Dockerfile` (CMD): **solo crean las tablas si `User` no existe**. Cualquier columna nueva nunca llega a producción (gotcha anotado en el PRP-003). La fase 1 lo arregla con el patrón de Business OS (`c754fb5`, etapa `prisma-cli` + `migrate deploy`).

### Lo verificado (16 dic 2026, aistudio.google.com/docs/pricing y /docs/audio)
- **Gemini 3.6 Flash:** 0.75 USD por millón de tokens de entrada (texto y audio) y 3.75 de salida hasta el 31 dic 2026; **desde el 1 ene 2027, 1.50 y 7.50**.
- **Gemini 3.5 Flash-Lite:** 0.30 USD de entrada (texto y audio) y 2.50 de salida.
- **Gemini 2.5 Flash-Lite** (el de `OPENROUTER_MODEL` por defecto): 0.10 de entrada en texto, 0.30 en audio y 0.40 de salida.
- **`gemini-3.5-flash` ya no aparece en la página de precios.** Es el que usa `lib/geminiModels.ts` para transcribir y para el Copiloto; desde el 10 nov responde como 3.6 Flash.
- **Audio:** 32 tokens por segundo (1 minuto = 1,920 tokens), así que 1 h de audio son ~115k tokens.

### Arquitectura propuesta (se detalla al entrar a cada fase)
- **Unión reunión ↔ grabación, en el servidor y por horario.** Se une la reunión que cae al menos 50 % dentro de la grabación, del mismo usuario. Corre cuando se cierra la reunión (`PATCH /api/meetings/:id`) y cuando termina la grabación (`/api/recordings/:id/complete`); actúa la que llega al último.
  - Funciona igual si grabas en otra pestaña.
  - La misma regla sirve para las grabaciones viejas (decisión 1).
  - Desfase = inicio de la reunión menos inicio real de la grabación, con las dos horas tomadas del reloj del servidor.
  - Una grabación puede tener varias reuniones seguidas; las líneas se juntan en orden.
  - Código: `src/lib/recordingMeeting.ts`.
- **IA en Vivo guarda la traducción:**
  - cada línea se guarda con el id que ya tiene en el navegador, con su idioma real (el de `phraseLanguage`) en vez de `'es'` fijo;
  - las traducciones van en lotes a `PATCH /api/meetings/:id/translations` (nueva, con Zod y solo líneas de esa reunión) cada ~5 s y al terminar, antes del cierre.
- **Análisis:** `src/lib/recordingAnalysis.ts` arma capítulos, resumen, puntos clave y pendientes con toda la transcripción y los tiempos del video. Usa Gemini con respaldo de OpenRouter. «Procesar con IA» usa el mismo análisis, así que también deja de cortar a 6,000 caracteres.
- **Página del video:** si la grabación tiene su propia transcripción (del audio), se muestra esa; si no, la de sus reuniones, corrida por el desfase. Se agrega la pestaña Traducciones.
- **Mis Grabaciones:** estado del botón por grabación (con datos, solo transcripción, sin datos). `process/recording` responde 409 si ya hay datos, salvo el reproceso confirmado si eliges 5a.
- **Enlace de ida y vuelta:** la grabación dice de qué reunión viene y la reunión (en Reuniones) tiene «Ver grabación».

### Modelo de datos
```prisma
model Meeting {
  // ...lo de hoy
  recordingId       String?
  recordingOffsetMs Int?       // en qué ms del video empezó la reunión (negativo si empezó antes de grabar)
  recording         Recording? @relation(fields: [recordingId], references: [id], onDelete: SetNull)

  @@index([recordingId])
}

model Recording {
  // ...lo de hoy (recordedAt ya existe: se empieza a llenar al arrancar la grabación)
  meetings Meeting[]
}

model Transcript {
  // ...lo de hoy
  translation     String?
  translationLang String?
}
```
Con su migración (`npx prisma migrate dev --name prp006_reunion_en_grabacion`). En producción corre al arrancar, una vez hecha la fase 1.

## Costos y capacidad
| Concepto | Por pieza | Al mes (supuesto: 40 h de reuniones, no medido) |
|---|---|---|
| Capítulos + Resumen IA (Gemini 3.6 Flash, ~20k tokens de entrada y ~2k de salida por hora) | ~0.02 USD por hora hoy; ~0.05 USD desde el 1 ene 2027 | ~2 USD (2027) |
| Traducciones de lo que se tradujo en vivo | 0 USD: ya lo pagaste en Soniox o Gemini en ese momento | 0 USD |
| «Traducir ahora» (decisión 2a, Gemini 3.5 Flash-Lite, ~20k de entrada y ~22k de salida por hora) | ~0.06 USD por hora, solo si lo pides | según uso; con 2b, ~2.4 USD |
| Lo que se evita: «Procesar con IA» de 1 h de video (115k tokens de audio + ~15k de salida, estimado) | ~0.15 USD hoy; ~0.30 USD desde el 1 ene 2027 | hasta ~12 USD si procesaras todo |
| Grabaciones viejas (decisión 1a) | ~0.05 USD por hora de reunión, una sola vez | – |
| Base de datos | ~1 MB de texto por hora de reunión | nada que notar |

Sin llaves nuevas: `GEMINI_API_KEY` y `OPENROUTER_API_KEY` ya están en Coolify y en `SyncPilot/.env.local`.

## Requisitos del usuario
- [ ] Aprobar este PRP y las 5 decisiones (por ejemplo «1a · 2a · 3a · 4a · 5a»).
- [ ] OK para el deploy de la fase 1, fuera de tus reuniones: reinicia SyncPilot, y yo hago el respaldo de la base antes.
- [ ] Si eliges 1a: revisar el reporte `--simular` de las grabaciones viejas y dar el OK para aplicarlo.
- [ ] Una reunión real con Grabación + IA en Vivo (traducción activa) para la validación final, y decirme si los tiempos, los capítulos y el resumen te sirven.
- [ ] La palomita o «haz el merge» de cada PR.

## Fuera de alcance
- Las respuestas del Copiloto y las tarjetas de «Investigar» en la grabación: siguen en Reuniones.
- Editar a mano la transcripción o la traducción.
- Nombres de quién habla: queda «Rick» o «Reunión», como hoy.
- **Pausas de la grabación a media reunión:** después de una pausa, los tiempos se corren lo que duró la pausa. Si pausas seguido, se agrega aparte.
- Traducir otra vez a un segundo idioma una reunión ya traducida.
- Traducciones en la página de Reuniones (solo gana el enlace «Ver grabación»).
- Unir a mano una reunión con una grabación que no se cruza en horario.
- Cambios en cómo transcribe o traduce IA en Vivo (Soniox v6 sigue igual).

## Blueprint (fases)
> Solo FASES. Las subtareas se escriben al entrar a cada fase (skill `bucle-agentico`).
> Entrega: la fase 1 va sola en su PR, porque toca el arranque del contenedor. Las fases 2 a 4 van en un segundo PR. La 5 es un script que corre una vez con tu OK.

### Fase 1: Las migraciones sí llegan a producción — EN PRODUCCIÓN (18 dic, PR #9, `37a0e69`)
**Objetivo:** el contenedor aplica las migraciones pendientes al arrancar (`migrate deploy` con la etapa `prisma-cli` de Business OS). La base de producción, que nació con `migrate.cjs`, queda registrada una sola vez y de forma automática con la migración inicial como aplicada. La migración de este PRP (columnas nuevas, ninguna borrada) va incluida.
**Validación (un comando):** `node scripts/test-migraciones.cjs` contra un Postgres local creado como el de producción (con `migrate.cjs` y datos de prueba). La primera corrida registra la inicial y aplica la nueva; la segunda dice «sin migraciones pendientes»; el conteo de filas no cambia. En producción, respaldo de la base antes del deploy, con el mismo conteo antes y después.

### Fase 2: IA en Vivo guarda cada línea con su traducción — EN PRODUCCIÓN (18 dic, PR #10, `355b9c4`)
**Objetivo:** cada línea se guarda con su id, su idioma real y su traducción final, sea de Soniox, de sus correcciones tardías, del respaldo con Gemini o de tu voz. Con un cambio de idioma a media reunión, cada línea queda con el idioma en que se tradujo.
**Validación (un comando):** `scripts/test-live-persist.ts` simula una sesión de 200 líneas con traducciones que llegan tarde, respaldos, un cambio de idioma y una recarga a media reunión. Compara línea por línea lo que la pantalla muestra al final con lo que queda en la base: tiene que dar 100 % y el idioma correcto. No basta con contar las filas.
**Resultado (17 dic):**
- 100/100 y 100/100 líneas idénticas a la pantalla;
- 94/94 y 97/97 traducciones en su idioma real;
- 0 duplicados;
- typecheck y build en verde.

Rompiendo a propósito el idioma de la conexión vieja o el reintento de líneas, la prueba falla (3 y 6 fallas).
**Fuera de lo previsto:** las fases 2 a 4 iban en un segundo PR; la fase 2 salió en el suyo (pedido del 17 dic).

### Fase 3: La grabación muestra la reunión (unión, pestañas y análisis) — EN PRODUCCIÓN (22 dic, PR #11, `2ccea62`)
**Objetivo:** la unión por horario con su desfase, `recordedAt` real, Transcript y Traducciones con los tiempos del video, y Capítulos, Resumen y pendientes de toda la reunión según las decisiones 2, 3 y 4. También el enlace de ida y vuelta con Reuniones. «Procesar con IA» usa el análisis nuevo.
**Validación (un comando):** `scripts/test-recording-from-meeting.ts --real 3`, con 3 reuniones inventadas de 45 a 70 min, cada una con un dato que solo se dice en los últimos 10 minutos. Pasa si:
- el último capítulo empieza en el último 25 % del video;
- todos los tiempos caen dentro del video y en orden;
- el resumen trae el dato del final.

Sin red, la regla de unión pasa sus casos: dos reuniones en una grabación, una reunión que empezó antes de grabar, una que no se cruza y una reunión sin cerrar (se usa su última línea como fin).
**Resultado (18 dic):**
- sin red: 15/15 (regla de unión, revisión de capítulos, lote de traducción);
- base de desarrollo en esquema temporal: 8/8 (unión desde los dos lados, Transcript de la grabación 236/236 líneas = el de la reunión, guardado que reemplaza);
- `--real 3` con `gemini-3.6-flash`: 3/3 reuniones (52, 67 y 46 min; 269, 350 y 236 líneas; 5-8 s cada una). El último capítulo empieza al 80 %, 84 % y 77 % del video, 6 capítulos dentro y en orden, el resumen trae el transporte dicho al final y está en el idioma de la reunión (2 en español, 1 en inglés);
- rompiendo a propósito el análisis para que lea solo los primeros 6,000 caracteres (como antes), la prueba falla: último capítulo al 18 % y sin el dato del final;
- typecheck y build en verde.

**Qué quedó:** `src/lib/recordingMeeting.ts` (regla y unión), `src/lib/recordingAnalysis.ts` (análisis con Gemini y respaldo de OpenRouter), `src/lib/recordingSync.ts` (corre después de responder, una vez por grabación), `src/lib/recordingTranslate.ts` y `POST /api/recordings/:id/translate` («Traducir ahora»), `POST /api/recordings/:id/started` (recordedAt), pestaña Traducciones (`src/app/v/[slug]/LiveLines.tsx`), «Ver grabación» en la reunión y «De la reunión…» en el video. «Procesar con IA» usa el análisis nuevo; si el análisis falla, ya no guarda un resumen de relleno (la fase 4 ofrece «Generar capítulos y resumen»).
**Sin revisar en pantalla:** la pestaña Traducciones y los enlaces se revisan con la prueba de Playwright de la fase 4 y en la reunión real de la fase 6.

### Fase 4: «Procesar con IA» respeta lo que ya hay — EN PRODUCCIÓN (22 dic, PR #12, `763dbc5`)
**Objetivo:** el botón tiene 3 estados:
- con datos: desactivado, con «Datos de IA listos»;
- solo con transcripción (el análisis falló): «Generar capítulos y resumen», sin re-transcribir;
- sin datos: como hoy.

La ruta responde 409 si ya hay datos. Si eliges 5a, el menú trae «Volver a procesar desde el audio», con confirmación.
**Validación (un comando):** un script de Playwright (`pw-run.cjs`, skill `navegador`) abre Mis Grabaciones en local con 3 grabaciones de prueba, una por estado. Guarda la captura de cada tarjeta y llama la ruta en la que ya tiene datos: tiene que responder 409.
**Resultado (21 dic):** `node scripts/test-procesar-estados.cjs` (esquema temporal, la app en local y `test-procesar-estados.pw.js` con pw-run): 25/25 y la revisión en la base.
- las 3 tarjetas con su estado y su captura, más una 4.ª procesada desde el audio;
- la ruta: 409 en A (audio y solo análisis) y en B (tiene transcripción), 400 en C con solo análisis;
- el menú trae «Volver a procesar desde el audio» solo donde hay datos, y pide confirmación;
- «Generar capítulos y resumen» en B dejó 1 resumen y 2 capítulos con 0 líneas de audio (sin re-transcribir) y sus 12 líneas de IA en Vivo intactas;
- lo que la fase 3 dejó sin revisar en pantalla: Transcript y Traducciones (12) de IA en Vivo, «De la reunión de IA en Vivo…», «Ver grabación» que lleva a la grabación, y «no tenía la traducción activa».

**Qué quedó:** `src/lib/recordingAiState.ts` (estado por grabación con 2 consultas), `mode`/`force` en `process/recording` y `analyzeExisting()` en `recordingSync.ts` (comparte la fila de espera con el análisis automático), `AiAction` y la confirmación en `RecordingsClient.tsx`. **Fuera de lo previsto:** Traducciones quedaba vacía después de volver a procesar desde el audio (la página dejaba de leer las líneas en vivo); ahora se leen siempre (`d080096`).

### Fase 5: Grabaciones de antes (solo si eliges 1a) — EN PRODUCCIÓN (22 dic, PR #12, `763dbc5`; `--aplicar` el 22 dic)
**Objetivo:** `scripts/link-meetings.cjs` aplica la regla de la fase 3 a las grabaciones viejas sin datos de IA y les genera Capítulos y Resumen.
**Validación (un comando):** `node scripts/link-meetings.cjs --simular` da el reporte: pareja, cuánto se cruzan, desfase y costo estimado. Se aplica con `--aplicar` después de tu OK. Luego se abren 3 al azar: la línea en la que haces clic tiene que oírse en el video a ±5 s.
**Resultado (21 dic):** `scripts/test-link-meetings.ts`: la regla del script da lo mismo que `recordingMeeting.ts` en 2,000 casos al azar y 5 de borde (con el umbral cambiado a 0.45, 44 distintos), y en un esquema temporal une lo debido (A y E), deja B (ya procesada), C y D, pone el desfase (−300 s si la reunión empezó antes), las líneas quedan en los tiempos del video y una segunda corrida no repite. `--simular` en producción (solo lectura, el script por stdin al contenedor, sin copiar nada): **14 reuniones en 12 grabaciones** (10 nov-15 dic, se cruzan 68-100 %, desfase 9-370 s), 4.8 h, ~0.24 USD estimado si se generan todas; 4 reuniones cuya grabación ya tiene datos no se tocan; 53 grabaciones sin reunión. El reporte completo está fuera de git (`Recursos/syncpilot-prp006/`).
**Fuera de lo previsto:** el script **une** y no genera: el contenedor no trae `src/` y el análisis vive en TypeScript. Después de `--aplicar` cada grabación unida ofrece «Generar capítulos y resumen» (fase 4), que corre el mismo análisis; el costo solo llega con cada clic. `--aplicar` va después del deploy de los PR #11 y #12 (antes la grabación no mostraría la reunión).
**Aplicado (22 dic, con el OK del usuario):** después del deploy de los PR #11 y #12 y con un respaldo más de la base, `--simular` dio las mismas 14 parejas que el 21 dic y `--aplicar` unió las 14 reuniones; una segunda simulación da 0 parejas y el conteo de filas no cambió. Revisadas 3 al azar en producción: el video abre con el Transcript de IA en Vivo («De IA en Vivo», con las líneas de su reunión) y la tarjeta en Mis Grabaciones ofrece «Generar capítulos y resumen» (no se pulsó: lo decide el usuario). Las Traducciones de esas reuniones vienen vacías: son de antes del 18 dic, cuando todavía no se guardaban (fase 2). La prueba de oído a ±5 s queda en la reunión real de la fase 6.

### Fase 6: Validación final
- [x] `npm run typecheck` y `npm run build` pasan (en cada PR).
- [x] Desplegado por GitHub Actions → GHCR → Coolify, fuera de tus reuniones, y revisado en producción (22 dic: Mis Grabaciones abre, 9 grabaciones con «Datos de IA listos», sin errores).
- [ ] Una reunión real con Grabación + IA en Vivo cumple los criterios de éxito: las 4 pestañas en menos de 2 min, 100 % de las traducciones vistas guardadas y clic a ±5 s en 5 líneas.
- [ ] Una grabación sin reunión sigue funcionando con «Procesar con IA».
- [ ] Memoria (`project_syncpilot.md`), este PRP y la Torre al día.

## Aprendizajes (Self-Annealing)
> Crece durante la construcción. El mismo error no se repite.

### 2026-12-17: Prisma no aplica `?schema=` a las consultas crudas
- **Error**: en la prueba de la fase 1, el SQL de la migración inicial corrió en `public` aunque la URL traía `?schema=prueba_…` (`current_schema()` daba `public`) y falló con «type "RecordingStatus" already exists». Prisma pone el esquema en las consultas que arma, no en el `search_path` de la conexión; `migrate` sí lo respeta.
- **Fix**: `migrate.cjs` lee el esquema de `DATABASE_URL` (o `public`) y revisa las tablas con nombre completo. La prueba corre lo crudo dentro de una transacción con `SET LOCAL search_path`.
- **Aplicar en**: cualquier `$queryRaw`/`$executeRaw` que no trabaje en `public`.

### 2026-12-17: Para migrar en Neon, el host directo
- **Error (evitado)**: `DATABASE_URL` de desarrollo apunta al pooler de Neon, que no sirve para `migrate`.
- **Fix**: la prueba usa el mismo host sin «-pooler». Producción (Postgres de Coolify) no tiene pooler.
- **Aplicar en**: pruebas de migraciones contra la base de desarrollo.

### 2026-12-17: La prueba de migraciones no toca las tablas de desarrollo
- `scripts/test-migraciones.cjs` trabaja en 2 esquemas temporales de la base de desarrollo (como producción, con datos inventados, y vacía) y los borra al terminar. Validación de la fase 1: todo en verde (inicial registrada, nueva aplicada, 2.ª corrida sin pendientes, mismo conteo de filas, base vacía creada desde cero).

### 2026-12-17: En un cambio de idioma, la conexión vieja todavía traduce al idioma anterior
- **Error (encontrado al mapear la fase 2)**: `setTranslateTo` cambia el destino de `StreamTurns` antes de que la conexión vieja termine (drain de 2.5 s). Si el idioma de la traducción se toma del destino del momento, la última frase se guardaría como «fr» con el texto en español.
- **Fix**: el idioma de la traducción sale de los tokens de la traducción (Soniox los marca con su idioma) y el destino solo es el respaldo. La prueba lo cubre (línea 151); rompiéndolo a propósito, da 3 fallas.
- **Aplicar en**: cualquier dato que dependa del idioma y llegue por una conexión que se está cerrando.

### 2026-12-17: Una línea cuyo guardado fallaba no se volvía a mandar
- **Error**: `saveSegment` dejaba la línea en `unsavedRef` (solo para el Copiloto) y nunca la reintentaba. Con la red de la prueba (10 % de fallas), se perdían 13 de 100 líneas, y con ellas sus traducciones.
- **Fix**: `LivePersist` manda en cada lote las líneas que el servidor aún no confirma. El servidor las crea con `createMany` + `skipDuplicates` y el id del navegador, así repetirlas no las duplica.
- **Aplicar en**: todo guardado del navegador que pueda fallar en silencio.

### 2026-12-17: Una frase corta copiada tal cual no está en el idioma de destino
- **Error**: `useLiveTranslation` muestra tal cual las frases de una o dos palabras («yes»), y se marcaban con el idioma de destino.
- **Fix**: van con `lang: null` y se guardan con el idioma de la línea (`translationLang()`).
- **Aplicar en**: la pestaña Traducciones de la fase 3, que no debe tratar esas filas como traducidas.

### 2026-12-17: La simulación de la recarga tiene que cancelar lo que el navegador cancela
- Al descargarse la página, el navegador cancela los `fetch` normales que siguen en camino; solo salen los de `keepalive`. Si la prueba los deja llegar, inventa carreras que en la app no pasan. Por eso los lotes y las líneas sin confirmar viajan juntos en el `keepalive` de `pagehide`.

### 2026-12-17: Los archivos de SyncPilot usan CRLF
- Reemplazos con Node: normalizar a `\n`, reemplazar y volver a `\r\n`; si no, un patrón de varias líneas no encuentra nada. Git los normaliza al hacer commit (`core.autocrlf`).

### 2026-12-18: La base de producción sí tenía `_prisma_migrations`
- **Error (evitado antes del merge del #9)**: el PRP y la prueba de la fase 1 suponían que producción no tenía el registro de migraciones. Al contar las filas antes del merge salió `_prisma_migrations` con 1 fila: la inicial, registrada a mano en mayo, con checksum `''` y una columna con default `''` que Prisma no crea.
- **Fix**: antes del merge, una prueba con ese estado exacto (en esquema temporal) confirmó que `migrate deploy` acepta el checksum vacío y aplica solo la nueva; en producción salió igual («Applying migration …prp006…», mismo conteo). El caso quedó en `scripts/test-migraciones.cjs` (parte 3).
- **Aplicar en**: todo cambio del arranque o de migraciones: leer primero el estado real de producción (solo lectura) y probar con ese estado, no con el que se supone.

### 2026-12-18: GitHub no pudo avisar a Coolify (se agotó el tiempo)
- **Error**: el deploy del #9 construyó y publicó la imagen, pero `curl` a `coolify.rickonlabs.com` se quedó sin conexión a los 133 s, aunque Coolify estaba sano en el VPS y respondía desde fuera.
- **Fix**: `gh run rerun <id> --failed` (el segundo intento pasó y Coolify bajó la imagen). El deploy del #10 pasó a la primera.
- **Aplicar en**: si el paso «Disparar deploy en Coolify» falla por conexión, revisar el panel y repetir el job; no hace falta tocar nada en Coolify.

### 2026-12-18: `gemini-3.5-flash` ya no está en el catálogo
- La lista pública de modelos (aistudio.google.com/docs/models) ya no trae `gemini-3.5-flash`; sí `gemini-3.6-flash` y `gemini-3.5-flash-lite` como estables. El análisis nuevo usa `gemini-3.6-flash` (`GEMINI_MODELS.analysis`); el respaldo es `google/gemini-3.5-flash` de OpenRouter (6 endpoints el 18 dic). Transcribir y el Copiloto siguen en `gemini-3.5-flash` (todavía responde, como 3.6): moverlos es otro cambio.
- Listar el catálogo con la llave de Gemini desde un script suelto lo bloquea el modo automático; la lista pública y `openrouter.ai/api/v1/models/<id>/endpoints` bastan y no usan llaves.

### 2026-12-18: Una reunión abandonada justo al final no dispara el análisis
- Si la pestaña de IA en Vivo se cierra sin «Finalizar sesión» y la grabación termina menos de 5 min después de su última línea, la reunión se une pero sigue «abierta» y nadie vuelve a disparar el análisis. Es raro (la grabación vive en la misma pestaña). Lo cubre la fase 4 con «Generar capítulos y resumen».

### 2026-12-21: Turbopack toma la carpeta de Business OS como raíz
- **Error**: `npm run dev` (con `--turbopack`) no compila: hay dos `package-lock.json` (SyncPilot vive dentro de Business OS), Turbopack elige el de afuera como raíz y trata de compilar archivos de Business OS.
- **Fix**: la prueba de la fase 4 levanta `next dev` con webpack (`node node_modules/next/dist/bin/next dev -p 3117`); el build de producción no usa Turbopack. Fijar `turbopack.root` en next.config (como ProAura) es otro cambio.
- **Aplicar en**: cualquier prueba en pantalla de SyncPilot o Echo-Speak en esta máquina.

### 2026-12-21: Correr un script de mantenimiento en producción sin copiarlo
- `ssh … "docker exec -i -w /app <contenedor> node - --simular" < scripts/link-meetings.cjs`: el script llega por stdin, usa el `@prisma/client` y la `DATABASE_URL` del contenedor y no deja archivos. Sirve para lecturas antes de que el script esté en la imagen.

### 2026-12-22: Otra vez se agotó el tiempo al avisar a Coolify
- **Error**: el deploy del #11 publicó la imagen, pero «Disparar deploy en Coolify» salió con el código 28 de `curl` (tiempo agotado), igual que el #9. El del #12 pasó a la primera.
- **Fix**: `gh run rerun <id> --failed`; el segundo intento pasó y Coolify bajó la imagen. Ya van 2 de 4 deploys: si se repite, subir el `--max-time` o reintentar dentro del paso es un cambio aparte en `deploy.yml`.
- **Aplicar en**: los deploys de SyncPilot; revisar siempre el estado final del run, no solo el build.

### 2026-12-22: En Playwright, `div:has(a[href=…]) button` toma la cuadrícula entera
- **Error**: para leer el botón de una tarjeta de Mis Grabaciones, `div:has(a[href="/v/<slug>"]) button[data-ai-state]` también coincide con los contenedores de afuera, y `.last()` dio el botón de la última tarjeta: las 3 revisadas parecían «Procesar con IA».
- **Fix**: desde el enlace, subir al primer ancestro que tenga exactamente un `button[data-ai-state]` (`page.evaluate`). Dio «Generar capítulos y resumen» en las 3.
- **Aplicar en**: toda revisión por tarjeta en listas (Mis Grabaciones, Reuniones).

## Gotchas
- [ ] **`migrate.cjs` no aplica migraciones nuevas.** Sin la fase 1, las columnas de este PRP nunca llegarían a producción y la app fallaría al leerlas. La base de producción no tiene `_prisma_migrations`: el primer `migrate deploy` tiene que registrar antes la migración inicial como aplicada, o intentará crear todo de nuevo.
- [ ] **Deploy solo fuera de tus reuniones.** Reiniciar el contenedor corta una IA en Vivo o una subida en curso. Antes de cada merge se revisan tus reuniones.
- [ ] **Relojes:** las dos horas (inicio de la reunión e inicio real de la grabación) las pone el servidor; la laptop puede ir adelantada o atrasada. `recordedAt` se marca cuando arranca el `MediaRecorder`, no cuando se crea la grabación (antes de elegir la pantalla pasan segundos).
- [ ] **Tiempos de cada línea:** se guardan cuando se cierra la frase (`saveSegment` usa ahora − 2 s), unos segundos después de dicha. El salto del video se hace ~3 s antes de la marca.
- [ ] **Reunión sin «Finalizar sesión»** (pestaña cerrada): queda `active` y sin `endedAt`. La unión usa su última línea como fin y la dispara la grabación al terminar.
- [ ] **Traducciones pendientes al cerrar:** el último lote se manda antes del cierre de la reunión, y con `keepalive` si la pestaña se cierra.
- [ ] **Grabaciones públicas:** si haces pública una grabación, Traducciones y Resumen se ven con el enlace, igual que hoy el Transcript.
- [ ] **Modelo:** `gemini-3.5-flash` ya no aparece en la página de precios (16 dic). Si da 404, entra el respaldo de OpenRouter. Se revisa al entrar a la fase 3, porque el Copiloto usa el mismo. El precio de 3.6 Flash se duplica el 1 ene 2027.
- [ ] **Pestañas en 320 px:** con 5 pestañas, la barra no cabe como está; se usan etiquetas cortas o dos filas.
- [ ] **Scripts .ts:** SyncPilot no tiene `tsx`; se corren con el `register.mjs` de siempre (ver la memoria de SyncPilot).
- [ ] **Datos de personas:** las pruebas usan reuniones inventadas. Nada de reuniones reales en commits, logs ni el diag (el diag no guarda texto).

## Anti-patrones
- NO volver a transcribir audio que IA en Vivo ya transcribió.
- NO crear patrones nuevos si los existentes funcionan (`meetingTranscript.ts`, el respaldo de `copilotAnswer.ts`, las pestañas de la página del video).
- NO presentar como medido lo que es estimado (los costos de arriba son cálculos con precios verificados, no facturas).
- NO poner llaves, tokens ni datos de personas reales en código, commits, logs o en este PRP.

---

*PRP aprobado el 16 dic 2026. Fases 1 y 2 en producción el 18 dic; fases 3, 4 y 5 en producción el 22 dic (PR #11 y #12) con las 14 reuniones de antes unidas; fase 6 (reunión real) el mar 22 o, si no hay reunión, el lun 4 ene.*
