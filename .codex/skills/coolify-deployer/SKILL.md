---
name: coolify-deployer
description: "Desplegar apps Next.js + Prisma en Coolify con el flujo de la fábrica: la imagen se construye en GitHub Actions y se publica en GHCR, y Coolify solo la baja (el VPS nunca construye). Sirve para redesplegar una app cuando el CI no avisó a Coolify o el deploy falló, y para dar de alta una app nueva: app por imagen, base, variables, dominio, chequeo de salud, secretos del repo y primer deploy. Usar cuando el usuario diga: deploy, publica, sube a producción, ponlo en vivo, redespliega, no se actualizó producción, el deploy falló. NO usar para construir la función (prp + bucle-agentico), ni para el CPU o la seguridad del VPS."
allowed-tools: Read, Write, Bash
---

# Skill: coolify-deployer

Lee e implementa las instrucciones completas de este skill desde:

```
.claude/skills/coolify-deployer/SKILL.md
```

Sigue **exactamente** el flujo definido en ese archivo.
