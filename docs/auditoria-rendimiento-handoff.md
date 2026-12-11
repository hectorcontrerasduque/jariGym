# Handoff — Auditoría de Rendimiento (Free Tiers)

> **Siguiente sesión**: leer este archivo primero. Contiene el estado completo de la auditoría sin necesidad de re-escanear.

## Estado de lotes

| Lote | Alcance | Estado |
|------|---------|--------|
| 1 | Proxy/Edge — matcher + early-return | ✅ completado |
| 2 | Caché `/api/config/public` | ✅ completado |
| 3 | RLS `(select get_user_role())` + índices | ✅ completado (dev; prod/ jarigym pendientes de aplicar) |
| 4 | Columnas explícitas (`select("*")` → listas) | ✅ completado |
| 5 | Paginación server-side en listado de Pagos | ✅ completado |
| 6 | Storage — comprimir logo/comprobante + delete ext | ✅ completado |
| 7 | `/api/health` anti-pausa 7 días | ✅ completado |
| 8 | `next/image` cuota (opcional) | ✅ completado |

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

## Lote 4 ✅ — Columnas explícitas (2026-12-10)

**Constantes nuevas** (las listas se derivaron de `information_schema` + grep de uso real):
- `lib/features/config/columnas.ts` → `CONFIG_COLUMNS` (27, byte-idéntica a la que estaba en `app/api/config/public/route.ts`, que ahora la importa), `METODOS_COLUMNS` (9), `METODOS_SOLO_ID_COLUMNS` (2).
- `lib/features/pagos/columnas.ts` → `PAYMENTS_COLUMNS` (10 de 13), `PAYMENT_DETAIL_COLUMNS` (7).
- `lib/features/notificaciones/columnas.ts` → `NOTIF_CONFIG_COLUMNS` (10 de 14), `NOTIF_LOG_COLUMNS` (7 de 10).
- `lib/services/miembros/columnas.ts` → `PROFILE_COLUMNS` (20), `PROFILE_LIST_COLUMNS` (14; `MiembrosService.SELECT_COLUMNS` ahora lo referencia).

**Sitios cambiados (29)**:
- `gym_config` → `CONFIG_COLUMNS`: `dashboard-client.tsx:201`, `carga.ts:57`, `config.service.ts:13`, `notificaciones.service.ts:12`, `api/notificaciones/procesar/route.ts:53`.
- `gym_config_payment_methods`: `config.service.ts:126,168` → `METODOS_COLUMNS`; `config.service.ts:136` y `api/config/route.ts:104` → `METODOS_SOLO_ID_COLUMNS` (solo leen `id`/`is_active`).
- `notification_config` → `NOTIF_CONFIG_COLUMNS`: `notificaciones.service.ts:60,69`, `api/notificaciones/route.ts:123`, `procesar/route.ts:67`.
- `notification_log` → `NOTIF_LOG_COLUMNS` + nested: `notificaciones.service.ts:148`.
- `profiles` → `PROFILE_COLUMNS`: `mis-pagos:225`, `miembros/page:75,118,303`, `perfil/page:74`, `auth.service.ts:83`, `miembros.service.ts:42,53`, `profile.service.ts:138,147`.
- `profiles` lista → `PROFILE_LIST_COLUMNS`: `mis-pagos:296`.
- `payments`/`payment_detail` → `PAYMENTS_COLUMNS`+`PAYMENT_DETAIL_COLUMNS`: `mis-pagos:244,252`, `pagos/service.ts:399,533`.

**Decisiones**:
- **No se tocó lógica**: el guard por rol de `mis-pagos:296` (que dejaba de cargar la lista de perfiles para miembros comunes) **no se aplicó** — queda pendiente como mejora aparte.
- Se eliminó de las listas `payments.updated_at/created_by/updated_by` y `notification_*.created_at/updated_at/created_by/updated_by` (0 usos en el código).
- TypeScript exige que la lista cumpla el tipo de retorno → `as Payment[]` / `as Profile[]` / `as NotificacionConfig[]` en 7 puntos (mismo patrón que ya usaba el repo). Los selects con embed (`detail:…`, `profile:…`, `notification_config:…`) resuelven como array en los tipos y objeto en runtime → `as unknown as` en 2 puntos (sin cambio de runtime).
- **Los strings de las constantes tienen que ser literales de una sola línea**: con `+` o template el tipo es `string` y el parser de Supabase devuelve `GenericStringError` (rompe `tsc`).

**Verificación**: `lint` ✅ · `typecheck` 0 errores ✅ · `test` 49/719 ✅ · `next build` ✅ · `CONFIG_COLUMNS`/`METODOS_COLUMNS` byte-idénticas a las de `HEAD` ✅ · `GET /api/config/public` responde 200 con los 9 campos de `metodos` ✅.
> Ojo: **`.env.local` apunta a jarigym-dev** (`szcxzabtrpdzwmaevsbh`), no a crossgym → en local ese endpoint devuelve `config: null` por el `42703` de las columnas `color_*` (pre-existente, se arregla al aplicar 060/061/063/064 en jarigym).

---

## Lote 5 ✅ — Paginación server-side de Pagos (2026-12-11)

**Archivos**: `lib/features/pagos/service.ts`, `app/dashboard/pagos/page.tsx`, nuevo `__tests__/pagos-listar-stats.test.ts` (11 tests).

**Diseño (validado contra la DB real, sin migración ni ruta nueva)**:
- `listarPagos(estado?, anio?, mes?, client?, {page,pageSize,userId,userIds}) → {pagos,total}`: `.select(..., {count:"exact"})` + `.order("created_at",desc)` + `.order("id",desc)` + `.range(from,to)`.
- **Por qué funciona sin paso de ids**: `pg_stat_statements` en jarigym-dev muestra que PostgREST, con `detail:payment_detail!inner(...)` y filtro `detail.year_number`, genera `INNER JOIN LATERAL (SELECT json_agg(...))` + `LIMIT/OFFSET` **sobre la cabecera** y `$n::bigint AS total_result_set` → `.range()` pagina **pagos** (no filas de detalle) y `count:"exact"` cuenta **pagos** ✓.
- `statsPagos(estado?, anio?, mes?, client?, {userId,userIds}) → {pendientes,montoAprobado,montoPendiente}`: suma `payment_amount` por `payments.status` y `count(distinct id)` de pendientes, sobre el conjunto **filtrado completo** (no la página) → tarjetas Aprobado/Pendiente/Total y el badge `(${stats.pendientes})` del filtro "Pendiente".
- Tipos nuevos: `FiltrosPagos`, `OpcionesListarPagos`, `ResultadoListarPagos`, `StatsPagos`, `STATS_VACIOS`. `pagosPendientes()` adaptado a destructurar `{pagos}`.

**Página**:
- Filtros → server: `estadoFiltro` (`"rechazados"`→`"rechazado"`), `mesFiltro`, `userIdFiltro` (`miembroSeleccionado`), `userIdsBusqueda` (fuzzy sobre `miembros`: nombre o email). Sin coincidencias → short-circuit `{pagos:[],total:0}` (evita `.in("user_id", [])`).
- `resetPage()` ampliado con `anioSeleccionado` y `mesSeleccionado` (antes cambiar de año en la página 5 dejaba una página vacía).
- Dos efectos: `fetchBase` (años + miembros, solo al cambiar de año) y `fetchPagos` (página + stats) → cambiar de página = 1 request, sin loader; el loader solo cubre cambios de filtro (`statsKey` + `statsKeyRef` decide si refrescar stats).
- Se eliminaron `pagosFiltrados`, `pagosPaginados`, `aprobados`, `pendientes`, `montoAprobado`, `montoPendiente`; `setTotalItems(totalPagos)` y `{pagos.map(...)}`.

**Descartados (con medición)**:
- `.in("id", [...ids])` (2 pasos): 150 ids = 5.6KB OK, 400 ids = overflow de headers de node, 846 ids = HTTP 400 del servidor.
- Filtrar pagos por `created_at` en vez de `detail.*`: mismatch con `year_number` en 4 filas/3 pagos y con `month_number` en 738 filas.
- Migración / ruta `/api/pagos`: no hizo falta.

**Datos medidos (jarigym-dev)**: 737 pagos, 850 filas `payment_detail`, **0 pagos sin detalle**, máx 8 filas por pago (846 filas en 2026). crossgym-prod: 0 pagos.

**Verificación**: `lint` ✅ · `typecheck` 0 errores ✅ · `test` 50 archivos / 730 tests ✅ · `next build` ✅.
> Pendiente: prueba manual de la UI (no hay credenciales locales; el signup de un usuario de prueba en jarigym-dev fue bloqueado por rate-limit de email). Ojo: en local `/api/config/public` sigue devolviendo `config: null` (ver nota del lote 4).

---

## Lote 6 ✅ — Storage: compresión + limpieza de logos (2026-12-11)

**Archivos**: `lib/features/pagos/comprimir-imagen.ts`, `app/dashboard/reportar-pago/page.tsx`, `app/dashboard/configuracion/page.tsx`, nuevo `__tests__/comprimir-imagen.test.ts` (7 tests).

**Cambios**:
1. **Comprobante no-Bs** (`reportar-pago:354`): el upload ahora pasa por `comprimirImagen(comprobante)` (JPEG 0.5 @1600px, igual que el flujo Bs) y sube con `contentType`. Antes subía la foto de cámara cruda (varios MB).
2. **Logo** (`configuracion`): `comprimirImagen(file, { maxLado: 512, calidad: 0.85, mime: "image/webp" })` y nombre fijo `logo.<ext del resultado>` (antes `logo.${file.name.split(".").pop()}` → subía el original tal cual). `comprimirImagen` ahora acepta `OpcionesCompresion {maxLado, calidad, mime}` (defaults intactos → el flujo Bs no cambia) y exporta `extensionDeImagen(tipo)`.
3. **Delete del logo**: `remove(["logo.png"])` + `remove(["logo.jpg"])` → `list("")` y borra **todos** los archivos `logo*` del bucket (cubre `.webp`, `.jpeg`, etc.). Además, tras subir, `limpiarVariantesLogo()` borra las variantes viejas → no se acumulan archivos huérfanos.

**Uso medido de Storage (2026-12-11, `storage.objects` vía psql en los 4 proyectos)**:

| Proyecto | archivos | bytes | detalle |
|---|---|---|---|
| jarigym-dev | 1 | 65 KB | `logo.jpg` |
| crossgym-dev | 3 | 826 KB | `logo.jpg` 663 KB + 2 comprobantes `payments/` 162 KB |
| jarigym-prod | 3 | 593 KB | `logo.jpg` 550 KB, `logo.webp` 28 KB, `logo.jpeg` 14 KB (variantes huérfanas del bug del delete) |
| crossgym-prod | 0 | 0 | — |
| **Total** | | **≈1.5 MB** | muy lejos del límite de 1 GB |

**Impacto**: logo 550–663 KB → ~28–50 KB (−95 %); foto de cámara 3–5 MB → ~150–300 KB. A1.5 MB actual y con rotación de 3 meses en `payments/`, harían falta miles de comprobantes para acercarse a 1 GB.

**Gap conocido (pendiente, opcional)**: los comprobantes **no-Bs** se guardan en `<userId>/<fecha>_<nombre>` y **no entran en `rotarImagenesVencidas()`** (que solo lista `payments/`); sí se borran al borrar el pago (`receipt_url` en `api/pagos/route.ts:99`). Si el bucket crece, extender la rotación a ese prefijo.

**Verificación**: `lint` ✅ · `typecheck` 0 errores ✅ · `test` 51 archivos / 737 tests ✅ · `next build` ✅.
> Pendiente: probar subida/borrado de logo en la UI (al re-subir se limpiarán las variantes huérfanas de jarigym-prod; jarigym no se toca por script).

---

## Lote 7 ✅ — `/api/health` anti-pausa (2026-12-11)

- **`app/api/health/route.ts`** (nuevo): `GET` público → consulta mínima `gym_config.select("id", { head: true }).limit(1)` con service role. Responde `{ ok, db: "up" | "down" }` con 200/503 y `Cache-Control: no-store` (cada ping debe tocar la DB; los Route Handlers GET no se cachean por defecto en este Next, así que no hace falta config de segmento).
- **`vercel.json`**: cron diario `0 5 * * *` para `/api/health` (Hobby permite 2 crons; ya estaba el de notificaciones a las 4). Mantiene despierto el proyecto Supabase Free, que se pausa a los 7 días sin actividad.
  - Alternativa/complemento: monitor externo (UptimeRobot) apuntando a `/api/health` si se quiere chequear también desde fuera de Vercel.
- Documentado en `docs/api/openapi.yaml` (tag `health`, schema `Health`) y `docs/api/README.md`.
- **Verificación**: `lint` ✅ · `typecheck` 0 errores ✅ · `test` 51 archivos / 737 tests ✅ · `next build` ✅ · `npm run docs:api:lint` ✅.
> Pendiente: desplegar en Vercel para que el cron quede activo; `GET /api/health` en local necesita las variables de Supabase en el entorno del servidor.

---

## Lote 8 ✅ — `next/image` del logo (2026-12-11)

- Los **7 usos** del logo con `next/image` ahora llevan `unoptimized`: `login` ×3, `reset-password` ×2, `sidebar` ×1 y `configuracion` ×1. Se muestran a 16–80px → la optimización no aporta y consumía la cuota de 1.000 imágenes/mes de Vercel Hobby.
- Se mantiene el `?t=${Date.now()}` del logo (frescura tras re-subir): al no optimizarse, el navegador pide la URL tal cual.
- **Verificación**: `lint` ✅ · `typecheck` 0 errores ✅ · `test` 51 archivos / 737 tests ✅ · `next build` ✅.

---

## Contexto rápido del proyecto

- **Stack**: Next.js 16 (App Router, `proxy.ts` = middleware), Supabase, Tailwind, Vitest.
- **Límites objetivo**: Supabase Free (500MB DB, 5GB egress, 50k MAU) + Vercel Hobby (100k invocaciones, 10s/función, 1.000 img opt/mes).
- **Patrón de clientes**: browser `lib/supabase/client.ts` · server `lib/supabase/server.ts` (async) · middleware `lib/supabase/middleware.ts`.
- **Reglas**: lógica intacta, velocidad ≥ actual, diffs mínimos, sin comments nuevos, texto vía `lib/messages.ts`.
- **Comandos**: `npm run lint` · `npm run typecheck` · `npm run test` (desde PowerShell Windows, no WSL).
- **Git hooks**: pre-commit (eslint + tsc + vitest), pre-push (next build).
