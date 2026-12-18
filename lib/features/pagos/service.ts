import { createClient } from "@/lib/supabase/client";
import { messages } from "@/lib/messages";
import { PAYMENTS_COLUMNS, PAYMENT_DETAIL_COLUMNS } from "@/lib/features/pagos/columnas";
import type { Pago, MetodoPago, TipoPago, Profile, DetallePago } from "@/lib/types";
import { metodoPrincipal } from "@/lib/utils";
import type { ElegiblesResult, MesConCobertura, Moroso, PagoRPCRow } from "./domain/types";
import { calcularMorosos, calcularMiembrosAlDia } from "./domain/morosos";
import { calcularStats, calcularMonthlyStats } from "./domain/stats";
import { filtrarElegibles, type ElegiblesInput } from "./domain/elegibles";
import { calcularMesesPendientes } from "./domain/meses-pendientes";
import {
  calcularCoberturaTipo,
  filasCoberturaDesdeQuery,
  preciosDesdeMetodos,
  type CoberturaGrupo,
  type PreciosPorMetodo,
} from "./domain/cobertura";
import { recalcularInscripcion } from "./inscripcion";
import { validarMetodoUnicoPorMes } from "./metodo-mes";

export type { ElegiblesResult };


export interface PaymentDetailInput {
  month_number: number | null;
  year_number: number | null;
  payment_type: TipoPago;
  payment_amount: number;
}

export interface CreatePaymentInput {
  user_id: string;
  payment_method: MetodoPago;
  receipt_url?: string;
  bill_code?: string;
  payment_note?: string;
  detalles: PaymentDetailInput[];
}

/** Filtros de dominio compartidos por listarPagos y statsPagos. */
export interface FiltrosPagos {
  estado?: string;
  anio?: number;
  mes?: number;
  userId?: string;
  userIds?: string[];
}

/** Paginación server-side: page/pageSize aplican .range() en la DB. */
export interface OpcionesListarPagos {
  page?: number;
  pageSize?: number;
  userId?: string;
  userIds?: string[];
}

export interface ResultadoListarPagos {
  pagos: Pago[];
  /** Nº de pagos que cumplen los filtros (count=exact), no el tamaño de la página. */
  total: number;
}

/** Agregados del conjunto filtrado completo (no de la página visible). */
export interface StatsPagos {
  /** Nº de pagos con status=pendiente en el conjunto filtrado. */
  pendientes: number;
  montoAprobado: number;
  montoPendiente: number;
}

export const STATS_VACIOS: StatsPagos = { pendientes: 0, montoAprobado: 0, montoPendiente: 0 };

type SupabaseLike = ReturnType<typeof createClient>;

/**
 * PagosService - data access + orchestration for payments.
 * Calculations live in ./domain (pure functions, unit-tested without Supabase).
 *
 * Client resolution:
 * - `new PagosService(client)`: every method uses `client`. Preferred on the server
 *   (pass the route's service_role client) and in tests (pass a fake).
 * - `new PagosService()` / the exported `pagosService`: lazily creates the BROWSER
 *   client (anon key + user cookies) on first use. Fine in client components.
 *
 * IMPORTANT (server): the browser client has no user session in API routes, so RLS
 * blocks reads. Server code must inject its client, either via the constructor or
 * via the optional `supabaseClient` argument of read methods (which wins over the
 * constructor client):
 *   await pagosService.getMiembrosMorosos(year, supabase);
 */
export class PagosService {
  private client?: SupabaseLike;

  constructor(client?: SupabaseLike) {
    this.client = client;
  }

  /** Injected client, or the browser client created lazily on first use. */
  private get supabase(): SupabaseLike {
    return (this.client ??= createClient());
  }

  /** Precios actuales (USD) por método, desde la config activa. */
  private async preciosActuales(): Promise<PreciosPorMetodo> {
    const { data } = await this.supabase
      .from("gym_config_payment_methods")
      .select("payment_method, amount_monthly, amount_inscription")
      .eq("is_active", true);
    return preciosDesdeMetodos(data ?? []);
  }

  private validateDetalles(detalles: CreatePaymentInput["detalles"]): void {
    const byMonth = new Map<string, Set<string>>();
    for (const d of detalles) {
      const key = `${d.month_number}-${d.year_number}`;
      if (!byMonth.has(key)) byMonth.set(key, new Set());
      byMonth.get(key)!.add(d.payment_type);
    }
    for (const [, tipos] of byMonth) {
      if (tipos.has("mensualidad") && tipos.has("suspension")) {
        throw new Error("No se puede registrar mensualidad y suspensión para el mismo mes");
      }
    }
  }

  private async getPagosPorAnio(anio: number, supabaseClient?: ReturnType<typeof createClient>): Promise<PagoRPCRow[]> {
    const supabase = supabaseClient || this.supabase;
    const { data, error } = await supabase.rpc("get_pagos_por_anio", { p_anio: anio });
    if (error) throw error;
    return (data as PagoRPCRow[]) || [];
  }

  async crearPago(input: CreatePaymentInput): Promise<Pago> {
    const {
      data: { user },
    } = await this.supabase.auth.getUser();
    if (!user) throw new Error(messages.toast.noAutenticado);

    this.validateDetalles(input.detalles);
    await validarMetodoUnicoPorMes(this.supabase, input.user_id, input.payment_method, input.detalles);

    const receiptUrl = input.payment_method === "efectivo" ? null : (input.receipt_url || null);

    const { data: pago, error: pagoError } = await this.supabase
      .from("payments")
      .insert({
        user_id: input.user_id,
        status: "pendiente",
        payment_method: input.payment_method,
        bill_code: input.bill_code || null,
        receipt_url: receiptUrl,
        payment_note: input.payment_note || null,
        created_by: user.id,
      })
      .select()
      .single();

    if (pagoError) {
      if (pagoError.message?.includes("row-level security")) {
        throw new Error("No tienes permiso para registrar este pago");
      }
      throw new Error(messages.toast.pagoError);
    }

    const precios = await this.preciosActuales();
    const esperadoMensual = precios[input.payment_method]?.mensual ?? precios.efectivo?.mensual ?? 0;
    const esperadoInscripcion =
      precios[input.payment_method]?.inscripcion ?? precios.efectivo?.inscripcion ?? 0;
    const detalles = input.detalles.map((d) => ({
      payment_id: pago.id,
      month_number: d.month_number,
      year_number: d.year_number,
      payment_type: d.payment_type,
      payment_amount: d.payment_amount,
      expected_amount_usd:
        d.payment_type === "inscripcion" ? esperadoInscripcion : esperadoMensual,
    }));

    const { error: detalleError } = await this.supabase
      .from("payment_detail")
      .insert(detalles);

    if (detalleError) {
      await this.supabase.from("payments").delete().eq("id", pago.id);
      throw new Error(messages.toast.pagoError);
    }

    return { ...pago, detail: detalles as unknown as DetallePago[] };
  }

  async aprobarPago(pagoId: string): Promise<Pago> {
    const {
      data: { user },
    } = await this.supabase.auth.getUser();
    if (!user) throw new Error(messages.toast.noAutenticado);

    const { data: profile } = await this.supabase
      .from("profiles")
      .select("role")
      .eq("id", user.id)
      .single();
    if (profile?.role !== "super_admin") {
      throw new Error(messages.toast.noAutorizado);
    }

    const newStatus = "aprobado";

    const { data, error } = await this.supabase
      .from("payments")
      .update({
        status: newStatus,
        approved_by: user.id,
        approved_at: new Date().toISOString(),
      })
      .eq("id", pagoId)
      .select()
      .single();

    if (error) throw error;

    const { data: detalles } = await this.supabase
      .from("payment_detail")
      .select("payment_type")
      .eq("payment_id", pagoId);

    const tieneInscripcion = detalles?.some((d) => d.payment_type === "inscripcion");
    if (tieneInscripcion) {
      await recalcularInscripcion(this.supabase, data.user_id, user.id);
    }

    return data as Pago;
  }

  async rechazarPago(pagoId: string, notas?: string): Promise<Pago> {
    const {
      data: { user },
    } = await this.supabase.auth.getUser();
    if (!user) throw new Error(messages.toast.noAutenticado);

    const { data: profile } = await this.supabase
      .from("profiles")
      .select("role")
      .eq("id", user.id)
      .single();
    if (profile?.role !== "super_admin") {
      throw new Error(messages.toast.noAutorizado);
    }

    const { data, error } = await this.supabase
      .from("payments")
      .update({
        status: "rechazado",
        payment_note: notas || "Pago rechazado",
        approved_by: user.id,
        approved_at: new Date().toISOString(),
      })
      .eq("id", pagoId)
      .eq("status", "pendiente")
      .select()
      .single();

    if (error) throw error;

    const { data: detalles } = await this.supabase
      .from("payment_detail")
      .select("payment_type")
      .eq("payment_id", pagoId);
    if (detalles?.some((d) => d.payment_type === "inscripcion")) {
      await recalcularInscripcion(this.supabase, data.user_id, user.id);
    }

    return data;
  }

  async eliminarPago(pagoId: string): Promise<void> {
    const res = await fetch(`/api/pagos?id=${pagoId}`, { method: "DELETE" });
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      throw new Error(body.error || messages.toast.pagoEliminadoError);
    }
  }

  async crearPagoAprobado(input: CreatePaymentInput): Promise<Pago> {
    const {
      data: { user },
    } = await this.supabase.auth.getUser();
    if (!user) throw new Error(messages.toast.noAutenticado);

    const { data: profile } = await this.supabase
      .from("profiles")
      .select("role")
      .eq("id", user.id)
      .single();
    if (profile?.role !== "super_admin") {
      throw new Error(messages.toast.noAutorizado);
    }

    this.validateDetalles(input.detalles);
    await validarMetodoUnicoPorMes(this.supabase, input.user_id, input.payment_method, input.detalles);

    const receiptUrl = input.payment_method === "efectivo" ? null : (input.receipt_url || null);

    const { data: pago, error: pagoError } = await this.supabase
      .from("payments")
      .insert({
        user_id: input.user_id,
        status: "aprobado",
        payment_method: input.payment_method,
        bill_code: input.bill_code || null,
        receipt_url: receiptUrl,
        payment_note: input.payment_note || null,
        created_by: user.id,
        approved_by: user.id,
        approved_at: new Date().toISOString(),
      })
      .select()
      .single();

    if (pagoError) {
      if (pagoError.message?.includes("row-level security")) {
        throw new Error("No tienes permiso para registrar este pago");
      }
      throw new Error(messages.toast.pagoError);
    }

    const precios = await this.preciosActuales();
    const esperadoMensual = precios[input.payment_method]?.mensual ?? precios.efectivo?.mensual ?? 0;
    const esperadoInscripcion =
      precios[input.payment_method]?.inscripcion ?? precios.efectivo?.inscripcion ?? 0;
    const detalles = input.detalles.map((d) => ({
      payment_id: pago.id,
      month_number: d.month_number,
      year_number: d.year_number,
      payment_type: d.payment_type,
      payment_amount: d.payment_amount,
      expected_amount_usd:
        d.payment_type === "inscripcion" ? esperadoInscripcion : esperadoMensual,
    }));

    const { error: detalleError } = await this.supabase
      .from("payment_detail")
      .insert(detalles);

    if (detalleError) {
      await this.supabase.from("payments").delete().eq("id", pago.id);
      throw new Error(messages.toast.pagoError);
    }

    const tieneInscripcion = detalles.some((d) => d.payment_type === "inscripcion");
    if (tieneInscripcion) {
      await recalcularInscripcion(this.supabase, input.user_id, user.id);
    }

    return { ...pago, detail: detalles as unknown as DetallePago[] };
  }

  /** Crea (o renueva) una suspensión pendiente/aprobada. Devuelve el id del pago creado ("" si falló). */
  async crearPagoSuspendido(usuarioId: string, meses: { month_number: number; year_number: number }[], motivo?: string, status?: "pendiente" | "aprobado"): Promise<string> {
    const {
      data: { user },
    } = await this.supabase.auth.getUser();
    if (!user) throw new Error(messages.toast.noAutenticado);

    const statusFinal = status || "pendiente";

    // Check if there's already an existing pending payment for any of these months
    const existingIds = new Set<string>();
    for (const { month_number: mes, year_number: anio } of meses) {
      const { data: detalleExistente } = await this.supabase
        .from("payment_detail")
        .select("payment_id, payments!inner(id, status)")
        .eq("month_number", mes)
        .eq("year_number", anio)
        .eq("payments.user_id", usuarioId)
        .in("payments.status", ["pendiente"])
        .maybeSingle();

      if (detalleExistente) {
        existingIds.add(detalleExistente.payment_id);
      }
    }

    // Update existing pending payments to the new status
    for (const pagoId of existingIds) {
      await this.supabase
        .from("payments")
        .update({
          status: statusFinal,
          payment_method: "efectivo",
          payment_note: motivo || "Solicitud de suspensión",
          approved_by: null,
          approved_at: null,
        })
        .eq("id", pagoId);
    }

    // Create one new payment with all month details
    const { data: nuevoPago, error: pagoError } = await this.supabase
      .from("payments")
      .insert({
        user_id: usuarioId,
        status: statusFinal,
        payment_method: "efectivo",
        payment_note: motivo || "Solicitud de suspensión",
        created_by: user.id,
      })
      .select()
      .single();

    if (pagoError || !nuevoPago) return "";

    const detalles = meses.map(({ month_number, year_number }) => ({
      payment_id: nuevoPago.id,
      month_number,
      year_number,
      payment_type: "suspension" as const,
      payment_amount: 0,
    }));

    const { error: detError } = await this.supabase
      .from("payment_detail")
      .insert(detalles);

    return detError ? "" : nuevoPago.id;
  }

  /**
   * Lista pagos con filtros y (opcional) paginación server-side.
   *
   * El `!inner` de payment_detail genera `INNER JOIN LATERAL (json_agg(...))` en
   * PostgREST: una fila por pago, con `LIMIT/OFFSET` y `count=exact` sobre la
   * cabecera. Por eso `.range()` pagina pagos (no filas de detalle) y `total`
   * es el nº de pagos que cumplen los filtros.
   */
  async listarPagos(
    estado?: string,
    anio?: number,
    mes?: number,
    supabaseClient?: ReturnType<typeof createClient>,
    opciones?: OpcionesListarPagos
  ): Promise<ResultadoListarPagos> {
    const supabase = supabaseClient || this.supabase;
    const vacio: ResultadoListarPagos = { pagos: [], total: 0 };

    // Búsqueda de miembro sin coincidencias → conjunto vacío (evita .in("user_id", [])).
    if (opciones?.userIds && opciones.userIds.length === 0) return vacio;

    let query = supabase
      .from("payments")
      .select(`${PAYMENTS_COLUMNS}, detail:payment_detail!inner(${PAYMENT_DETAIL_COLUMNS})`, { count: "exact" })
      .order("created_at", { ascending: false })
      .order("id", { ascending: false });

    if (estado) {
      query = query.eq("status", estado);
    }
    if (anio) {
      query = query.eq("detail.year_number", anio);
    }
    if (mes) {
      query = query.eq("detail.month_number", mes);
    }
    if (opciones?.userId) {
      query = query.eq("user_id", opciones.userId);
    }
    if (opciones?.userIds) {
      query = query.in("user_id", opciones.userIds);
    }

    const paginado = opciones?.page !== undefined && opciones?.pageSize !== undefined;
    if (paginado) {
      const desde = (opciones.page! - 1) * opciones.pageSize!;
      query = query.range(desde, desde + opciones.pageSize! - 1);
    }

    const { data, error, count } = await query;
    if (error) throw error;

    const pagosMap = new Map<string, Pago>();
    for (const row of data || []) {
      const existing = pagosMap.get(row.id);
      const detailArr = Array.isArray(row.detail) ? row.detail : row.detail ? [row.detail] : [];
      if (existing) {
        existing.detail = [...(existing.detail || []), ...detailArr];
      } else {
        pagosMap.set(row.id, { ...row, detail: detailArr } as Pago);
      }
    }
    const pagos = Array.from(pagosMap.values());
    const approvedIds = Array.from(new Set(pagos.filter(p => p.approved_by).map(p => p.approved_by as string)));
    if (approvedIds.length > 0) {
      const { data: approvers } = await supabase
        .from("profiles")
        .select("id, full_name")
        .in("id", approvedIds);
      const approverMap = new Map((approvers || []).map(a => [a.id, a.full_name]));
      for (const pago of pagos) {
        if (pago.approved_by) {
          pago.approved_by_profile = { full_name: approverMap.get(pago.approved_by) || "—" } as Profile;
        }
      }
    }

    return { pagos, total: count ?? pagos.length };
  }

  /**
   * Agregados del conjunto filtrado COMPLETO (no de la página visible):
   * montos por status y nº de pagos pendientes.
   *
   * Se calcula sobre payment_detail porque los montos viven ahí; la
   * multiplicación de filas no afecta porque es una suma, y los pagos se
   * cuentan por id distinto.
   */
  async statsPagos(
    estado?: string,
    anio?: number,
    mes?: number,
    supabaseClient?: ReturnType<typeof createClient>,
    opciones?: { userId?: string; userIds?: string[] }
  ): Promise<StatsPagos> {
    const supabase = supabaseClient || this.supabase;
    if (opciones?.userIds && opciones.userIds.length === 0) return { ...STATS_VACIOS };

    let query = supabase
      .from("payment_detail")
      .select(`payment_amount, payments!inner(id, status, user_id)`);

    if (estado) {
      query = query.eq("payments.status", estado);
    }
    if (anio) {
      query = query.eq("year_number", anio);
    }
    if (mes) {
      query = query.eq("month_number", mes);
    }
    if (opciones?.userId) {
      query = query.eq("payments.user_id", opciones.userId);
    }
    if (opciones?.userIds) {
      query = query.in("payments.user_id", opciones.userIds);
    }

    const { data, error } = await query;
    if (error) throw error;

    let montoAprobado = 0;
    let montoPendiente = 0;
    const pendientesIds = new Set<string>();
    for (const row of data || []) {
      const cabecera = Array.isArray(row.payments) ? row.payments[0] : row.payments;
      const status = cabecera?.status;
      const monto = row.payment_amount ?? 0;
      if (status === "aprobado") {
        montoAprobado += monto;
      } else if (status === "pendiente") {
        montoPendiente += monto;
        if (cabecera?.id) pendientesIds.add(cabecera.id);
      }
    }

    return { pendientes: pendientesIds.size, montoAprobado, montoPendiente };
  }

  async pagosPendientes(supabaseClient?: ReturnType<typeof createClient>): Promise<Pago[]> {
    const { pagos } = await this.listarPagos("pendiente", undefined, undefined, supabaseClient);
    return pagos;
  }

  async mesesPendientes(
    usuarioId: string,
    anio?: number,
    supabaseClient?: ReturnType<typeof createClient>,
    startDate?: string,
    precios?: PreciosPorMetodo
  ): Promise<MesConCobertura[]> {
    const supabase = supabaseClient || this.supabase;
    const anioFiltro = anio || new Date().getFullYear();

    // Una consulta: payment_detail → payments (con monto, tipo y precio congelado).
    const { data: detalles, error } = await supabase
      .from("payment_detail")
      .select(
        "month_number, year_number, payment_type, payment_amount, expected_amount_usd, payments!inner(status, user_id, payment_method, created_at)"
      )
      .eq("payments.user_id", usuarioId)
      .in("payments.status", ["aprobado", "pendiente"])
      .not("month_number", "is", null);

    if (error || !detalles) return [];

    const preciosFinales = precios ?? (await this.preciosActuales());
    const filas = filasCoberturaDesdeQuery(
      detalles as unknown as Parameters<typeof filasCoberturaDesdeQuery>[0]
    );
    return calcularMesesPendientes(filas, anioFiltro, startDate, preciosFinales);
  }

  async mesesPendientesAdmin(
    usuarioId: string,
    anio?: number,
    supabaseClient?: ReturnType<typeof createClient>,
    startDate?: string,
    precios?: PreciosPorMetodo
  ): Promise<MesConCobertura[]> {
    return this.mesesPendientes(usuarioId, anio, supabaseClient, startDate, precios);
  }

  /**
   * Cobertura de la inscripción del miembro (concepto global, sin importar el
   * mes): fracción pagada, saldo y método con el que se empezó a pagar.
   */
  async inscripcionCobertura(
    usuarioId: string,
    supabaseClient?: ReturnType<typeof createClient>,
    precios?: PreciosPorMetodo
  ): Promise<CoberturaGrupo | null> {
    const supabase = supabaseClient || this.supabase;
    const { data: detalles, error } = await supabase
      .from("payment_detail")
      .select(
        "month_number, year_number, payment_type, payment_amount, expected_amount_usd, payments!inner(status, user_id, payment_method, created_at)"
      )
      .eq("payment_type", "inscripcion")
      .eq("payments.user_id", usuarioId)
      .in("payments.status", ["aprobado", "pendiente"]);

    if (error || !detalles) return null;

    const preciosFinales = precios ?? (await this.preciosActuales());
    const filas = filasCoberturaDesdeQuery(
      detalles as unknown as Parameters<typeof filasCoberturaDesdeQuery>[0]
    );
    return calcularCoberturaTipo(filas, "inscripcion", preciosFinales);
  }

  async tieneInscripcionPendiente(usuarioId: string, supabaseClient?: ReturnType<typeof createClient>): Promise<boolean> {
    const supabase = supabaseClient || this.supabase;
    const { data: profile } = await supabase
      .from("profiles")
      .select("inscription_paid")
      .eq("id", usuarioId)
      .single();
    return profile?.inscription_paid ?? false;
  }

  async pagosRecientesAprobados(anio?: number, supabaseClient?: ReturnType<typeof createClient>): Promise<Pago[]> {
    const supabase = supabaseClient || this.supabase;
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) throw new Error(messages.toast.noAutenticado);

    let query = supabase
      .from("payments")
      .select(`${PAYMENTS_COLUMNS}, detail:payment_detail!inner(${PAYMENT_DETAIL_COLUMNS}), profile:profiles!user_id(full_name)`)
      .eq("status", "aprobado")
      .order("created_at", { ascending: false });

    if (anio) {
      query = query.eq("detail.year_number", anio);
    }

    const { data, error } = await query.limit(10);
    if (error) throw error;

    const pagosMap = new Map<string, Pago>();
    for (const row of data || []) {
      const existing = pagosMap.get(row.id);
      const detailArr = Array.isArray(row.detail) ? row.detail : row.detail ? [row.detail] : [];
      if (existing) {
        existing.detail = [...(existing.detail || []), ...detailArr];
      } else {
        pagosMap.set(row.id, { ...row, detail: detailArr } as unknown as Pago);
      }
    }
    return Array.from(pagosMap.values());
  }

  async aniosConPagos(usuarioId?: string, supabaseClient?: ReturnType<typeof createClient>): Promise<number[]> {
    const supabase = supabaseClient || this.supabase;

    let query = supabase
      .from("payment_detail")
      .select("year_number");

    if (usuarioId) {
      query = query.eq("payments.user_id", usuarioId);
    }

    const { data: detalles } = await query;
    if (!detalles || detalles.length === 0) return [new Date().getFullYear()];

    const anios = Array.from(new Set((detalles || []).map((d) => d.year_number).filter(Boolean))) as number[];
    if (!anios.includes(new Date().getFullYear())) {
      anios.push(new Date().getFullYear());
    }
    return anios.sort((a, b) => b - a);
  }

  async stats(anio?: number, supabaseClient?: ReturnType<typeof createClient>, elegibles?: ElegiblesResult) {
    const supabase = supabaseClient || this.supabase;
    const hoy = new Date();
    const anioConsulta = anio || hoy.getFullYear();

    const elegiblesData = elegibles || await this.getMiembrosElegibles(supabase);

    const rpcData = await this.getPagosPorAnio(anioConsulta, supabase);
    const morosos = await this.getMiembrosMorosos(anioConsulta, supabase, elegiblesData);

    return calcularStats(elegiblesData, rpcData, morosos, anioConsulta, hoy);
  }

  /**
   * Fuente centralizada de miembros elegibles.
   * Retorna miembros activos (excluyendo dueño y membresía libre) junto con
   * la configuración de cobro. Todas las funciones de morosos/deudas usan esto.
   */
  async getMiembrosElegibles(supabaseClient?: ReturnType<typeof createClient>): Promise<ElegiblesResult> {
    const input = await this.consultarElegibles(supabaseClient);
    return filtrarElegibles(input, new Date());
  }

  /**
   * Raw rows behind getMiembrosElegibles (4 parallel queries, unfiltered).
   * Lets the server fetch them while the browser applies the date-dependent filter.
   */
  async consultarElegibles(supabaseClient?: SupabaseLike): Promise<ElegiblesInput> {
    const supabase = supabaseClient || this.supabase;

    const [miembrosResult, configResult, libresResult, ownerResult] = await Promise.all([
      supabase
        .from("profiles")
        .select("id, email, full_name, inscription_paid, activo, start_date, avatar_url, role, inscription_admin_note, arrival_time, departure_time")
        .in("role", ["miembro", "super_admin"])
        .not("email", "is", null),
      supabase
        .from("gym_config_payment_methods")
        .select("payment_method, amount_monthly, amount_inscription")
        .eq("is_active", true),
      supabase
        .from("memberships")
        .select("user_id, start_date")
        .eq("status", "activa")
        .is("end_date", null),
      supabase
        .from("gym_config")
        .select("owner_email, billing_mode")
        .limit(1)
        .maybeSingle(),
    ]);

    return {
      perfiles: miembrosResult.data,
      metodoPago: metodoPrincipal(configResult.data || []),
      membresias: libresResult.data,
      gymConfig: ownerResult.data,
      preciosPorMetodo: preciosDesdeMetodos(configResult.data || []),
    };
  }

  async getMiembrosMorosos(anio?: number, supabaseClient?: ReturnType<typeof createClient>, elegibles?: ElegiblesResult): Promise<Moroso[]> {
    const supabase = supabaseClient || this.supabase;
    const hoy = new Date();
    const anioConsulta = anio || hoy.getFullYear();

    const elegiblesData = elegibles || await this.getMiembrosElegibles(supabase);

    if (elegiblesData.miembros.length === 0) return [];

    const rpcData = await this.getPagosPorAnio(anioConsulta, supabase);

    return calcularMorosos(elegiblesData, rpcData, anioConsulta, hoy);
  }

  async getMigradosConDeuda(anio: number, supabaseClient?: ReturnType<typeof createClient>): Promise<
    Array<{
      id: string;
      email: string;
      full_name: string;
      deudas: Array<{ month_number: number; year_number: number; payment_amount: number }>;
      totalDeuda: number;
      debeInscripcion: boolean;
      mesesDeuda: number[];
      pagosPendientes: number;
      montoPendiente: number;
      esMigrado: boolean;
    }>
  > {
    const supabase = supabaseClient || this.supabase;

    const { data: configResult } = await supabase
      .from("gym_config_payment_methods")
      .select("payment_method, amount_monthly")
      .eq("is_active", true);
    const montoMensual = metodoPrincipal(configResult || [])?.amount_monthly || 0;

    const { data: rows } = await supabase
      .from("migracion")
      .select("nombre, correo, mes_pagar, anio_pagar, estado")
      .eq("migrado", "no");

    if (!rows || rows.length === 0) return [];

    const porNombre = new Map<string, typeof rows>();
    for (const row of rows) {
      const key = row.nombre.toUpperCase();
      const arr = porNombre.get(key) || [];
      arr.push(row);
      porNombre.set(key, arr);
    }

    const resultado: Array<{
      id: string;
      email: string;
      full_name: string;
      deudas: Array<{ month_number: number; year_number: number; payment_amount: number }>;
      totalDeuda: number;
      debeInscripcion: boolean;
      mesesDeuda: number[];
      pagosPendientes: number;
      montoPendiente: number;
      esMigrado: boolean;
    }> = [];

    for (const [nombre, filas] of porNombre) {
      const mesesDeuda = filas
        .filter((f) => f.estado === "debe" && f.anio_pagar === anio)
        .map((f) => f.mes_pagar)
        .sort((a, b) => a - b);

      if (mesesDeuda.length < 3) continue;

      const deudas = mesesDeuda.map((mes) => ({
        month_number: mes,
        year_number: anio,
        payment_amount: montoMensual,
      }));

      resultado.push({
        id: `migracion-${nombre}`,
        email: filas.find((f) => f.correo)?.correo || "",
        full_name: nombre,
        deudas,
        totalDeuda: mesesDeuda.length * montoMensual,
        debeInscripcion: false,
        mesesDeuda,
        pagosPendientes: 0,
        montoPendiente: 0,
        esMigrado: true,
      });
    }

    return resultado;
  }

  async monthlyStats(anio?: number, supabaseClient?: ReturnType<typeof createClient>, elegibles?: ElegiblesResult) {
    const supabase = supabaseClient || this.supabase;
    const hoy = new Date();
    const anioConsulta = anio || hoy.getFullYear();

    const elegiblesData = elegibles || await this.getMiembrosElegibles(supabase);

    const rpcData = await this.getPagosPorAnio(anioConsulta, supabase);

    return calcularMonthlyStats(elegiblesData, rpcData, anioConsulta, hoy);
  }

  /** Rows of get_pagos_por_anio for the year (one per payment detail line). */
  async pagosDelAnio(anio?: number, supabaseClient?: SupabaseLike): Promise<PagoRPCRow[]> {
    return this.getPagosPorAnio(anio || new Date().getFullYear(), supabaseClient || this.supabase);
  }

  /**
   * Every dashboard figure from one snapshot (elegibles + the year's payments) and one `hoy`.
   * Same result as stats() + monthlyStats() with those elegibles, without re-fetching.
   */
  calcularDashboard(elegibles: ElegiblesResult, pagosDelAnio: PagoRPCRow[], anio?: number) {
    const hoy = new Date();
    const anioConsulta = anio || hoy.getFullYear();
    const morosos = calcularMorosos(elegibles, pagosDelAnio, anioConsulta, hoy);
    return {
      stats: calcularStats(elegibles, pagosDelAnio, morosos, anioConsulta, hoy),
      monthlyStats: calcularMonthlyStats(elegibles, pagosDelAnio, anioConsulta, hoy),
    };
  }

  /**
   * Dashboard load: elegibles and the year's payments fetched once, in parallel.
   * Same result as getMiembrosElegibles() + stats() + monthlyStats(), but with
   * 1 call to get_pagos_por_anio instead of 3. Keep the dashboard on this path.
   */
  async cargarDashboard(anio?: number, supabaseClient?: SupabaseLike) {
    const supabase = supabaseClient || this.supabase;
    const [elegibles, pagos] = await Promise.all([
      this.getMiembrosElegibles(supabase),
      this.pagosDelAnio(anio, supabase),
    ]);
    return { elegibles, ...this.calcularDashboard(elegibles, pagos, anio) };
  }

  async getMiembrosAlDia(anio?: number, supabaseClient?: ReturnType<typeof createClient>, elegibles?: ElegiblesResult): Promise<string[]> {
    const supabase = supabaseClient || this.supabase;
    const hoy = new Date();
    const anioConsulta = anio || hoy.getFullYear();
    const mesActual = hoy.getMonth() + 1;

    const elegiblesData = elegibles || await this.getMiembrosElegibles(supabase);

    // Step 1: query payment_detail by month+year (small result set)
    const { data: pagosDetalles } = await supabase
      .from("payment_detail")
      .select("payment_id")
      .eq("month_number", mesActual)
      .eq("year_number", anioConsulta)
      .in("payment_type", ["mensualidad", "suspension"]);

    const pagoIds = [...new Set((pagosDetalles || []).map((d) => d.payment_id))];

    // Step 2: fetch only relevant headers
    const { data: pagosHeader } = pagoIds.length > 0
      ? await supabase
          .from("payments")
          .select("id, user_id")
          .in("id", pagoIds)
          .in("status", ["aprobado"])
      : { data: [] };

    return calcularMiembrosAlDia(elegiblesData, (pagosHeader || []).map((p) => p.user_id));
  }

  async getMiembrosLibres(supabaseClient?: ReturnType<typeof createClient>): Promise<string[]> {
    const supabase = supabaseClient || this.supabase;
    const { data: libres } = await supabase
      .from("memberships")
      .select("user_id")
      .eq("status", "activa")
      .is("end_date", null);
    return (libres || []).map((l) => l.user_id);
  }
}

export const pagosService = new PagosService();

// Backward compatibility aliases
export type DetallePagoInput = PaymentDetailInput;
export type CreatePagoInput = CreatePaymentInput;
