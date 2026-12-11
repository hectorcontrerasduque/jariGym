# Handoff — Auditoría de Rendimiento (Free Tiers)

> **Siguiente sesión**: leer este archivo primero. Contiene el estado completo de la auditoría sin necesidad de re-escanear.

## Estado de lotes

| Lote | Alcance | Estado |
|------|---------|--------|
| 1 | Proxy/Edge — matcher + early-return | ✅ completado |
| 2 | Caché `/api/config/public` | ⏳ pendiente |
| 3 | RLS `(select get_user_role())` + índices | ⏳ pendiente |
| 4 | Columnas explícitas (`select("*")` → listas) | ⏳ pendiente |
| 5 | Paginación server-side en listado de Pagos | ⏳ pendiente |
| 6 | Storage — comprimir logo/comprobante + delete ext | ⏳ pendiente |
| 7 | `/api/health` anti-pausa 7 días | ⏳ pendiente |
| 8 | `next/image` cuota (opcional) | ⏳ pendiente |

## Lote 1 — completado (2026-12-10)

### Cambios aplicados

1. **`proxy.ts:13`** — matcher excluye `api/`:
   - Antes: Edge middleware corría en toda llamada `/api/*` → 1 Edge Invocation + 1 `getUser()` Supabase Auth por request.
   - Después: las rutas API no pasan por proxy (se autentican solas vía `lib/supabase/server.ts`).

2. **`lib/supabase/middleware.ts`** — early-return en rutas públicas:
   - `isPublicPath()` detecta `/`, `/login*`, `/auth*`, `/reset-password*` → `NextResponse.next()` sin crear cliente Supabase ni llamar `getUser()`.
   - Condición de redirect simplificada a `if (!user)` (los checks previos para rutas públicas eran redundantes).

### Skills instaladas

- `supabase/agent-skills@supabase-postgres-best-practices` → `~/.agents/skills/`
- `vercel-labs/agent-skills@vercel-optimize` → `~/.agents/skills/`

### Verificación

- `npm run lint` ✅
- `npm run typecheck` ✅
- `npm run test` → 48 archivos, 714 tests ✅

### Impacto estimado

- Cada llamada API: −1 Edge Invocation, −1 roundtrip Auth.
- Páginas públicas: −1 roundtrip Auth por visita.

---

## Lote 2 — pendiente: Caché `/api/config/public`

**Archivo**: `app/api/config/public/route.ts`
**Problema**: GET público sin `Cache-Control`; consulta 2 tablas con service role cada vez. Consumido por ≥8 páginas.
**Cambio**:
- Agregar header `Cache-Control: public, max-age=30, s-maxage=300, stale-while-revalidate=600`.
- Reemplazar `select("*")` por columnas explícitas en `gym_config` y `gym_config_payment_methods`.
**Riesgo**: bajo (dato público, sin sesión).

---

## Lote 3 — pendiente: RLS + índices (SQL)

**Problema**: policies con `get_user_role()` evaluada por fila (SECURITY DEFINER no se inlinea) en `payments`, `payment_detail`, `profiles` → miles de subqueries idénticas en seq scans.
**Archivos**: migraciones `041`, `043` (y las que definan policies sobre esas tablas).
**Cambio**:
1. Nueva migración: envolver en `(select get_user_role())` todas las policies que la usen.
2. Índice `payment_detail(year_number)` — el actual `(month_number, year_number)` no sirve para `WHERE year_number` solo (columna izquierda).
3. Índice `payments(created_at DESC)` para `ORDER BY created_at`.
**Usar skill**: `supabase-postgres-best-practices`.
**Riesgo**: bajo (perf puro, cero cambio de lógica). Requiere aplicar en SQL Editor de Supabase.

---

## Lote 4 — pendiente: Columnas explícitas

**Archivos y líneas** (de auditoría inicial):
- `app/dashboard/mis-pagos/page.tsx:225,244,252,296` — `select("*")` en profile/payments; línea 296 lista **todos** los perfiles activos también para miembros comunes → guardar por rol.
- `app/dashboard/miembros/page.tsx:75,118` — profile `select("*")`.
- `lib/features/pagos/service.ts:398,532` — payments `select("*")`.
- `app/dashboard/dashboard-client.tsx:201` y `lib/features/dashboard/carga.ts:57` — gym_config `select("*")`.
- `lib/services/miembros/miembros.service.ts:41` — `buscarMiembros` `select("*")`.
- `lib/services/notificaciones/notificaciones.service.ts:12,60,69,148`.
- `lib/services/config/config.service.ts:13,126,136,168`.
- `lib/services/miembros/profile.service.ts:138,147`.
- `lib/services/auth/auth.service.ts:83`.
**Riesgo**: bajo.

---

## Lote 5 — pendiente: Paginación de Pagos

**Archivo**: `lib/features/pagos/service.ts:396-411` (`listarPagos`) + `app/dashboard/pagos/page.tsx:87`.
**Problema**: sin `.range()` ni límite; `select("*")` + `!inner` de todos los pagos del año. `usePagination(25)` es solo cliente.
**Cambio**: cablear paginación existente al server con `.range()` manteniendo filtros año/mes/estado.
**Riesgo**: **medio** (cambia semántica de UI — verificar conteo con filtros).

---

## Lote 6 — pendiente: Storage

- `app/dashboard/reportar-pago/page.tsx:357-359` → usar `comprimirImagen` (como hace el flujo Bs en `bolivares.service.ts:303`).
- `app/dashboard/configuracion/page.tsx:232-234` → comprimir logo (WebP ≤512px).
- `configuracion/page.tsx:257-258` → delete de logo debe cubrir todas las extensiones (`.webp`, `.jpeg`, etc.), no solo `.png`/`.jpg`.
**Riesgo**: bajo.

---

## Lote 7 — pendiente: `/api/health`

- Crear `app/api/health/route.ts` con `SELECT 1` (service role) + `Cache-Control`.
- Opcional: entrada en `vercel.json` crons o ping externo (UptimeRobot) para anti-pausa 7 días.
**Riesgo**: bajo.

---

## Lote 8 — pendiente: `next/image` (opcional)

- Logo en `sidebar.tsx:148`, `login`, `configuracion:319` usa `next/image` con URLs Supabase → cuota 1.000 opt/mes.
- `configuracion/page.tsx:239` agrega `?t=${Date.now()}` → cada subida regenera fuente optimizada.
- Opción: `unoptimized` para logo (se muestra a 80px) o quitar `?t=` del src.
**Riesgo**: bajo.

---

## Contexto rápido del proyecto

- **Stack**: Next.js 16 (App Router, `proxy.ts` = middleware), Supabase, Tailwind, Vitest.
- **Límites objetivo**: Supabase Free (500MB DB, 5GB egress, 50k MAU) + Vercel Hobby (100k invocaciones, 10s/función, 1.000 img opt/mes).
- **Patrón de clientes**: browser `lib/supabase/client.ts` · server `lib/supabase/server.ts` (async) · middleware `lib/supabase/middleware.ts`.
- **Reglas**: lógica intacta, velocidad ≥ actual, diffs mínimos, sin comments nuevos, texto vía `lib/messages.ts`.
- **Comandos**: `npm run lint` · `npm run typecheck` · `npm run test` (desde PowerShell Windows, no WSL).
- **Git hooks**: pre-commit (eslint + tsc + vitest), pre-push (next build).
