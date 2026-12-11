-- ============================================================
-- 068_rls_get_user_role_inline_e_indices.sql
-- RLS: inline de get_user_role() + índices de listado/anual
-- ============================================================

-- get_user_role() es SECURITY DEFINER (022) y no se inlinea: evaluada por fila
-- en policies de tablas grandes genera miles de subqueries idénticas en seq
-- scans. Envolverla en (select ...) la convierte en InitPlan (una sola vez).
-- Semántica idéntica: STABLE + SECURITY DEFINER → mismo resultado.

-- ------------------------------------------------------------
-- 1. payments
-- ------------------------------------------------------------
DROP POLICY IF EXISTS "Super admins can view all payments" ON public.payments;
CREATE POLICY "Super admins can view all payments" ON public.payments
  FOR SELECT USING ((select get_user_role()) = 'super_admin');

DROP POLICY IF EXISTS "Super admins can insert payments for any user" ON public.payments;
CREATE POLICY "Super admins can insert payments for any user" ON public.payments
  FOR INSERT WITH CHECK ((select get_user_role()) = 'super_admin');

DROP POLICY IF EXISTS "Super admins can update payments" ON public.payments;
CREATE POLICY "Super admins can update payments" ON public.payments
  FOR UPDATE USING ((select get_user_role()) = 'super_admin')
  WITH CHECK ((select get_user_role()) = 'super_admin');

DROP POLICY IF EXISTS "Super admins can delete payments" ON public.payments;
CREATE POLICY "Super admins can delete payments" ON public.payments
  FOR DELETE USING ((select get_user_role()) = 'super_admin');

-- ------------------------------------------------------------
-- 2. payment_detail
-- ------------------------------------------------------------
DROP POLICY IF EXISTS "Super admins can view all detail" ON public.payment_detail;
CREATE POLICY "Super admins can view all detail" ON public.payment_detail
  FOR SELECT USING ((select get_user_role()) = 'super_admin');

DROP POLICY IF EXISTS "Super admins can insert detail for any user" ON public.payment_detail;
CREATE POLICY "Super admins can insert detail for any user" ON public.payment_detail
  FOR INSERT WITH CHECK ((select get_user_role()) = 'super_admin');

DROP POLICY IF EXISTS "Super admins can update detail" ON public.payment_detail;
CREATE POLICY "Super admins can update detail" ON public.payment_detail
  FOR UPDATE USING ((select get_user_role()) = 'super_admin')
  WITH CHECK ((select get_user_role()) = 'super_admin');

DROP POLICY IF EXISTS "Super admins can delete detail" ON public.payment_detail;
CREATE POLICY "Super admins can delete detail" ON public.payment_detail
  FOR DELETE USING ((select get_user_role()) = 'super_admin');

-- ------------------------------------------------------------
-- 3. profiles
-- ------------------------------------------------------------
DROP POLICY IF EXISTS "Super admins can view all profiles" ON public.profiles;
CREATE POLICY "Super admins can view all profiles" ON public.profiles
  FOR SELECT USING ((select get_user_role()) = 'super_admin');

DROP POLICY IF EXISTS "Super admins can insert profiles" ON public.profiles;
CREATE POLICY "Super admins can insert profiles" ON public.profiles
  FOR INSERT WITH CHECK ((select get_user_role()) = 'super_admin');

DROP POLICY IF EXISTS "Super admins can update profiles" ON public.profiles;
CREATE POLICY "Super admins can update profiles" ON public.profiles
  FOR UPDATE USING ((select get_user_role()) = 'super_admin')
  WITH CHECK ((select get_user_role()) = 'super_admin');

-- ------------------------------------------------------------
-- 4. Índices
-- ------------------------------------------------------------
-- get_pagos_por_anio filtra WHERE d.year_number = p_anio (067): el índice
-- existente (month_number, year_number) no sirve por la columna izquierda.
CREATE INDEX IF NOT EXISTS idx_payment_detail_year
  ON public.payment_detail (year_number);

-- ORDER BY created_at DESC de listarPagos / listados admin (sin índice → sort).
CREATE INDEX IF NOT EXISTS idx_payments_created_at
  ON public.payments (created_at DESC);
