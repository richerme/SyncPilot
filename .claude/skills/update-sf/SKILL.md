---
name: update-sf
description: "Actualizar las skills que vienen del template SaaS Factory VPS, una por una y con diff, sin borrar nada propio del proyecto. Activar cuando el usuario dice: actualiza el template, hay nueva version, update SaaS Factory, quiero la ultima version. Nunca reemplaza .claude/ completa."
allowed-tools: Read, Bash
---

# Update SaaS Factory VPS (versión segura)

Actualiza **solo las skills que vienen del template**, una por una, mostrando el diff y con el OK del usuario en cada una. Reescrita el 8 dic 2026: la versión anterior hacía `rm -rf .claude/` (o borraba `.claude/skills/` completa) y se llevaba los encargos programados, los PRPs, los worktrees, la memoria y las skills propias del proyecto.

## Lo que nunca se hace

- **Nunca `rm -rf .claude/`** ni borrar `.claude/skills/` completa. Solo se reemplaza la carpeta de UNA skill a la vez, después del diff y del OK.
- Nunca tocar:
  - `.claude/scheduled_tasks.json` (encargos programados; está fuera de git y no tiene respaldo);
  - `.claude/PRPs/`, `.claude/memory/`, `.claude/worktrees/`, `.claude/settings*.json`, `.claude/knowledge/`, `.claude/hooks/` y `.claude/design-systems/` propios;
  - `CLAUDE.md`, `.mcp.json`, `.env*`, `prisma/`, `src/`.
- Nunca reemplazar una skill propia del proyecto (las que no existen en el template) ni una de la lista `no-actualizar.txt` de esta carpeta.
- Nunca crear `.claude/settings.json` con `autoMemoryEnabled: false` ni nada que apague la memoria automática.

## Paso 1: El repo del template

Busca **exactamente** el alias `saas-factory-vps` (no un `saas-factory` de otra fábrica, que apunta a otro template):

```bash
grep -h "^alias saas-factory-vps=" ~/.bashrc ~/.zshrc ~/.bash_profile 2>/dev/null
```

El alias tiene la forma `alias saas-factory-vps='cp -r <RUTA>/saas-factory/. .'`. La ruta del repo es `<RUTA>` (cambia `~` por `$HOME` y quita las barras de los espacios: `Mis\ Apps` → `Mis Apps`). Si no hay alias, pregunta la ruta; nunca uses la del alias viejo.

Actualiza el repo del template (es del usuario):

```bash
git -C "<RUTA>" pull --ff-only origin main
```

Si no avanza en limpio, para y explica por qué.

## Paso 2: Inventario (no cambia nada)

```bash
T="<RUTA>/saas-factory/.claude/skills"; P=".claude/skills"
comm -12 <(ls "$T" | sort) <(ls "$P" | sort)   # vienen del template y existen aquí
comm -23 <(ls "$T" | sort) <(ls "$P" | sort)   # nuevas en el template (no están aquí)
comm -13 <(ls "$T" | sort) <(ls "$P" | sort)   # propias del proyecto o retiradas del template: no se tocan (ver paso 3.6)
```

Quita de la primera lista las que estén en `no-actualizar.txt` (skills del template que este proyecto adaptó a propósito).

## Paso 3: Una skill a la vez

Para cada skill de la primera lista:

1. Muestra qué cambia: `git diff --no-index --stat "$P/<skill>" "$T/<skill>"` y, si el usuario lo pide, el diff completo.
2. Si no hay diferencias, sigue con la siguiente.
3. Pregunta: «¿Actualizo `<skill>`?». Solo con un sí:

   ```bash
   cp -r "$P/<skill>" "/tmp/update-sf-respaldo-<skill>-$(date +%Y%m%d%H%M)"   # respaldo
   rm -r "$P/<skill>" && cp -r "$T/<skill>" "$P/<skill>"
   ```

4. Si el proyecto tiene `.codex/skills/<skill>/SKILL.md` (el stub para Codex), actualízalo igual, con el mismo OK.
5. Las **nuevas** del template se listan (menos las de `no-actualizar.txt`, que salieron a propósito); solo se copian si el usuario lo pide, una por una.
6. Las que el template **retiró** (existen aquí y ya no en el template, pero no son propias) se listan; solo se borran si el usuario lo pide, con respaldo. Ejemplo: `add-payments` y `payall` se fusionaron en `polar` y `database-admin` en `database` (8 dic 2026).

Si el proyecto trabaja con rama y PR, los cambios van en una rama (nunca en `main` directo).

## Paso 4: Archivos de infraestructura (opcional)

`Dockerfile`, `.dockerignore`, `docker-compose.yml`, `.github/workflows/deploy.yml`: muestra el diff de cada uno contra el template y reemplaza solo los que el usuario apruebe. Si el proyecto los cambió a propósito, no se tocan.

## Paso 5: Resumen

Di qué skills se actualizaron, cuáles no cambiaban, cuáles se saltaron (propias o en `no-actualizar.txt`), qué nuevas hay en el template y dónde quedaron los respaldos.
