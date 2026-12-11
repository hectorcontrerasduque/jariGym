# Migrations Applied (referencia)

001–034 applied in Supabase SQL Editor. Key ones:
- **019**: RPC functions (aprobar_pago_atomico, etc.) — **NOTE: 020 dropped these, breaking approval**
- **020**: Dropped RPC functions
- **025**: RLS for pagos suspendido + migracion (service_role only)
- **026**: Nuclear reset — TRUNCATE pagos/membresias, DELETE all users/profiles/config
- **027**: Added `registered` boolean to profiles
- **028**: Added `tipo_pago` column to pagos (membresia/inscripcion)
- **029**: Notifications system — `notificacion_config`, `notificacion_log` tables + RLS
- **030a**: Added `hora_llegada` and `hora_salida` text columns to profiles
- **030b**: Suspension workflow — `suspendido_pendiente` estado, `created_by` audit column (historical, `suspendido_pendiente` removed in `3360da2`)
- **031**: RLS DELETE policies for `suspendido_pendiente` pagos (historical)
- **032**: Added `frecuencia_diaria` boolean to `notificacion_config`
- **033**: Added `modo_cobro` text to `gym_config` ('dia_uno' | 'fecha_inscripcion')
- **034**: Admin INSERT RLS for pagos + comprobantes storage
- **035**: **Payment normalization** — renames old `pagos` → `pagos_historial`, creates new `pagos` (header) + `detalle_pago` (detail per month/inscription). `CreatePagoInput` now takes `detalles[]` instead of flat fields.
- **056**: **Remove suspendido status** — updates existing `suspendido` → `aprobado`, tightens CHECK to `('pendiente', 'aprobado', 'rechazado')`. Apply manually in Supabase SQL Editor.
- **058**: **Web Push** — `push_subscriptions` table + RLS (own rows) + `gym_config.push_enabled`. Apply manually in Supabase SQL Editor (not versioned: `.gitignore` hides `supabase/migrations/*.sql`).
- **059**: **Tasas BCV** — `exchange_rates` table (historial Bs por USD, máx. 10 filas; único `(effective_at, rate_bs)`), RLS SELECT autenticado; escritura solo desde la API con service_role. Aplicada en crossgym-dev.
- **060**: **Personalización de la app** — 5 columnas nuevas en `gym_config`: `color_primario` (#38BDF8), `color_secundario` (#818CF8), `color_fondo` (#0B1120), `color_fuente` (#F8FAFC), `font_family` (null = fuente actual Inter/Space Grotesk). `AppTheme` las aplica como variables CSS; null/vacío → prevalece el CSS hardcodeado. **Pendiente de aplicar en crossgym-dev.**
- **061**: **Superficie y borde** — `gym_config.color_superficie` (default `#111827`) y `gym_config.color_borde` (default `#1E293B`): menú/tarjetas y marcos internos, móvil y PC. **Pendiente de aplicar en crossgym-dev.**
- **063**: **Datos bancarios BS** — `gym_config.bs_bank_info jsonb` (nullable): datos para pago móvil (banco, cédula, teléfono) y/o transferencia (banco, tipo de cuenta, número de 20 dígitos, titular). Lectura pública (mis pagos, futuro). Aplicar manualmente en Supabase SQL Editor.
- **064**: **Método de pago por defecto** — `gym_config.default_payment_method` text (nullable, `efectivo | bs | binance`): método preseleccionado en Mis Pagos; NULL = el método activo con la primera activación más antigua. También dropea (defensivo) el índice global `idx_one_active_payment_method` de la 042. Aplicar manualmente en Supabase SQL Editor.
- **068**: **RLS inline + índices de listado** — envuelve `get_user_role()` en `(select ...)` en 11 policies de `payments`, `payment_detail` y `profiles` (misma semántica, InitPlan en vez de subquery por fila) y crea `payment_detail(year_number)` (para `get_pagos_por_anio`) y `payments(created_at DESC)` (para el `ORDER BY` de los listados). Idempotente (`DROP POLICY IF EXISTS` + `CREATE INDEX IF NOT EXISTS`).

## Estado por proyecto (sondeo 2026-12-10, read-only vía PostgREST)

| Proyecto | Última migración aplicada | Falta |
|----------|---------------------------|-------|
| crossgym-prod (`wgzzcpocvqvdtctjdklt`) | 067 (27 columnas en `gym_config`) | 068 |
| crossgym-dev (`dlusbfepxlmdlfbbypyn`) | 067 | 068 |
| jarigym-dev (`szcxzabtrpdzwmaevsbh`) | 058 | **059 → 068** (en orden) |
| jarigym-prod (`uymlacysgbpmfmkidbzy`) | 058 | **059 → 068** (en orden) |

> ⚠️ El código actual (rama `bolivares`/`bolivares-dev`) espera el esquema de crossgym:
> `GET /api/config/public` pide 27 columnas de `gym_config`. En jarigym respondería
> `42703` → `config: null` hasta aplicar 060/061/063/064.
