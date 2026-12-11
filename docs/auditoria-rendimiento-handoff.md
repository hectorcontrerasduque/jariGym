# Handoff — Auditoría de Rendimiento (Free Tiers)

> **Siguiente sesión**: leer este archivo primero. Contiene el estado completo de la auditoría sin necesidad de re-escanear.

## Estado de lotes

| Lote | Alcance | Estado |
|------|---------|--------|
| 1 | Proxy/Edge — matcher + early-return | ✅ completado |
| 2 | Caché `/api/config/public` | ✅ completado |
| 3 | RLS `(select get_user_role())` + índices | ✅ completado (dev; prod/ jarigym pendientes de aplicar) |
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

## Lote 2 — completado (2026-12-10)

### Cambios aplicados

1. **`app/api/config/public/route.ts`**
   - `Cache-Control: public, max-age=30, s-maxage=300, stale-while-revalidate=600` solo en la respuesta correcta;
     si `gym_config` o `gym_config_payment_methods` fallan → **sin** header (no cachear `config: null` 5 min en el edge).
   - `select("*")` → columnas explícitas: **27 en `gym_config`** (esquema crossgym) y 9 en `gym_config_payment_methods`.

2. **Frescura post-guardado** (los listeners re-fetchaban y quedarían con datos viejos por el TTL):
   - `components/configuracion/app-theme.tsx` y `components/sidebar.tsx`: el fetch disparado por el evento
     `config:updated` usa `?t=${Date.now()}` (bust → origen); el de montaje conserva la URL limpia.

3. **`docs/api/openapi.yaml`** — description + `headers.Cache-Control` documentados.

4. **`__tests__/config-public-route.test.ts`** (nuevo, 5 tests): header exacto, error → sin caché,
   y lista exacta de columnas (sin `*`).

### Verificación

- `npm run lint` ✅ · `npm run typecheck` ✅ · `npm run test` → 49 archivos, 719 tests ✅ · `npm run build` ✅
- Lista de columnas validada contra el `COPY public.gym_config (...)` de
  `db/local/respaldo_crossgym_prod_data_estructura_20261203_104943.dump`: **27/27 exactas**
  (mismo resultado para las 9 de `gym_config_payment_methods`).
- `next start` + curl: header `cache-control` presente y `config` con datos reales.

### Impacto estimado

- Cada visita reutiliza la respuesta ≤30 s en el navegador y ≤300 s en el CDN de Vercel
  (ahorro de invocaciones + 2 queries con service role por página que consume el endpoint).

### Contexto de esquemas (importante)

Este repo vive en 4 proyectos Supabase con esquemas distintos (`db/migrate_db.ps1:101-120`):

| Proyecto | Ref | `color_*`, `bs_bank_info`, `default_payment_method` |
|----------|-----|------------------------------------------------------|
| crossgym-prod (`bolivares`) | `wgzzcpocvqvdtctjdklt` | ✅ 27 columnas |
| crossgym-dev (`bolivares-dev`) | `dlusbfepxlmdlfbbypyn` | ✅ 27 columnas |
| jarigym-dev (`.env.local`) | `szcxzabtrpdzwmaevsbh` | ❌ 18 columnas |
| jarigym-prod (`.env.prod`, `jarigym.vercel.app`) | `uymlacysgbpmfmkidbzy` | ❌ 18 columnas |

- **`CONFIG_COLUMNS` está escrito para el esquema crossgym** (las ramas `bolivares`/`bolivares-dev`).
- jarigym **no se toca aún**: si este código llegara a jarigym sin aplicar 060/061/063/064,
  el endpoint respondería `42703` → `config: null` (y sin `Cache-Control`).
- Estado por proyecto (sondeo read-only 2026-12-10): crossgym-prod y crossgym-dev en **067**;
  jarigym-dev y jarigym-prod en **058** → les faltan **059 → 068** en orden.
  Detalle en `docs/migraciones.md` → "Estado por proyecto".

---

## Lote 3 ✅ — RLS + índices (SQL) — migración `068`

**Problema**: policies con `get_user_role()` evaluada por fila (SECURITY DEFINER no se inlinea) en `payments`, `payment_detail`, `profiles` → miles de subqueries idénticas en seq scans.
**Migración**: `supabase/migrations/068_rls_get_user_role_inline_e_indices.sql` (idempotente: `DROP POLICY IF EXISTS` + `CREATE INDEX IF NOT EXISTS`).
1. **11 policies** reescritas con `(select get_user_role())` — mismos nombres y semántica que `041`/`043`:
   `payments` (view/insert/update/delete), `payment_detail` (view/insert/update/delete), `profiles` (view/insert/update).
   No se tocan las de `auth.uid()` / `auth.role()`, el `EXISTS` de `payment_detail` ni el `UPDATE profiles ... FROM auth.users` de la 042.
2. Índice `payment_detail(year_number)` — el actual `(month_number, year_number)` no sirve para `WHERE year_number` solo.
3. Índice `payments(created_at DESC)` para el `ORDER BY` de los listados.

**Aplicada en crossgym-dev** (psql, 2026-12-10). **Pendiente**: crossgym-prod y jarigym (SQL Editor).

**Evidencia — `EXPLAIN (ANALYZE, BUFFERS)` como rol `authenticated`, crossgym-dev:**

| Consulta | Antes | Después |
|---|---|---|
| `get_pagos_por_anio(2026)` | `get_user_role()` en el `Filter` de cada fila (3 bucles) + `Bitmap Heap Scan` con `Filter: year_number = 2026` | `InitPlan 1/2` (evaluación única) + `Index Scan using idx_payment_detail_year` con `Index Cond: (year_number = 2026)` |
| `payments ORDER BY created_at DESC LIMIT 50` | `get_user_role()` por fila | `InitPlan 1` (una vez) |
| `profiles LIMIT 50` | `get_user_role()` por fila | `InitPlan 1` (una vez) |

`pg_policies` → 11 policies con `(( SELECT get_user_role() AS get_user_role) = 'super_admin'::text)`;
`pg_indexes` → `idx_payment_detail_year` + `idx_payments_created_at`.
La dev tiene solo 3 pagos / 2 perfiles: la mejora es de **plan** (InitPlan + índice), no de milisegundos locales.
**Riesgo**: bajo (perf puro, cero cambio de lógica). `npm run lint` · `typecheck` · `test` (719) ✅.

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
