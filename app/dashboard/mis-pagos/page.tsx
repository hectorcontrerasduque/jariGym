"use client";

import { useEffect, useState, useCallback, useMemo, useRef, Suspense } from "react";
import { useSearchParams } from "next/navigation";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { pagosService } from "@/lib/features/pagos/service";
import { PAYMENTS_COLUMNS, PAYMENT_DETAIL_COLUMNS } from "@/lib/features/pagos/columnas";
import { PROFILE_COLUMNS, PROFILE_LIST_COLUMNS } from "@/lib/services/miembros/columnas";
import { bolivaresService } from "@/lib/features/pagos/bolivares.service";
import { dedupeMetodos, metodosActivos, metodoPorDefecto } from "@/lib/features/pagos/domain/metodos";
import {
  deudaPorMetodo,
  distribuirSecuencial,
  pendienteUsd,
  preciosDesdeMetodos,
  type CoberturaGrupo,
} from "@/lib/features/pagos/domain/cobertura";
import type { MesConCobertura } from "@/lib/features/pagos/domain/types";
import { parseNumero } from "@/lib/features/pagos/ocr";
import { createClient } from "@/lib/supabase/client";
import { fetchConfigPublica } from "@/lib/features/config/public-client";
import { formatCurrency, formatDate, getMonthName, getDiaCobro } from "@/lib/utils";
import { CreditCard, CheckCircle, Clock, Calendar, Eye, Trash2, FileText, Plus, Search, Gift, AlertTriangle, ChevronDown, ChevronRight, X, Save, Phone, Mail, MapPin, XCircle, BellRing, Landmark, Upload, ArrowRight } from "lucide-react";
import { showToast } from "@/components/ui/toast";
import { confirmar } from "@/components/ui/confirm";
import Link from "next/link";
import { Modal } from "@/components/ui/modal";
import { messages } from "@/lib/messages";
import { Avatar } from "@/components/ui/avatar";
import { Loader } from "@/components/ui/loader";
import { FlagVe } from "@/components/ui/flag-ve";
import { DatosPagoBs } from "@/components/pagos/datos-pago-bs";
import { BancoInput } from "@/components/pagos/banco-input";
import { canonicalizarBanco } from "@/lib/features/pagos/domain/bancos";
import { ModalLecturaComprobante } from "@/components/pagos/modal-lectura-comprobante";
import { ComprobanteInput } from "@/components/pagos/comprobante-input";
import { ModalActivarPush } from "@/components/push/modal-activar-push";
import { calcularEstadoPush, debePedirActivacion } from "@/lib/features/push/dispositivo";
import type { Payment, Profile, MetodoPago, PaymentMethod, GymConfig, PaymentBolivar } from "@/lib/types";

/** Estado vacío del formulario de pago (incluye campos BS). */
function formDataVacio(metodo: MetodoPago = "efectivo") {
  return {
    meses: [] as { month_number: number; year_number: number }[],
    metodo_pago: metodo,
    codigo_billete: "",
    notas: "",
    pagar_inscripcion: false,
    pagar_mensualidad: false,
    solicitar_suspension: false,
    fecha_pago: new Date().toISOString().split("T")[0],
    /** Monto en bolívares (solo método Bs; string editable). */
    amount_bs: "",
    /** Monto en USD (efectivo/binance; string editable). */
    monto_usd: "",
    /** Efectivo: el excedente se devuelve como vuelto (cambio). */
    necesita_vuelto: false,
    bank: "",
    reference_number: "",
  };
}

const metodoLabels: Record<MetodoPago, string> = {
  efectivo: messages.metodoPago.efectivo,
  bs: messages.metodoPago.bs,
  binance: messages.metodoPago.binance,
};

function getPagoLabel(pago: Payment): string {
  const detalles = pago.detail || [];
  if (!detalles.length) return "Pago";
  const tipos = new Set(detalles.map(d => d.payment_type));
  const labels: string[] = [];
  if (tipos.has("inscripcion")) labels.push("Inscripción");
  if (tipos.has("mensualidad")) labels.push("Mensualidad");
  if (tipos.has("suspension")) labels.push("Suspensión");
  return labels.join(" + ") || "Pago";
}

function isInscripcion(pago: Payment): boolean {
  return pago.detail?.some((d) => d.payment_type === "inscripcion") || false;
}

function getTipoLabel(pago: Payment): string {
  return getPagoLabel(pago);
}

function getTotalMonto(pago: Payment): number {
  return pago.detail?.reduce((sum, d) => sum + d.payment_amount, 0) || 0;
}

function getPagoMesesInfo(pago: Payment): string {
  const detalles = pago.detail || [];
  if (!detalles.length) return "—";
  
  const sorted = detalles.sort(
    (a, b) => (a.year_number || 0) - (b.year_number || 0) || (a.month_number || 0) - (b.month_number || 0)
  );
  
  const parts: string[] = [];
  for (const d of sorted) {
    const mes = getMonthName(d.month_number ?? 0);
    parts.push(`${mes} ${d.year_number}`);
  }
  
  return parts.join(" | ") || "—";
}

function MisPagosContent() {
  const searchParams = useSearchParams();
  const activeTab = (searchParams.get("tab") as "home" | "pagos") || "home";
  const memberFromUrl = searchParams.get("member") || "";

  const [pagos, setPagos] = useState<Payment[]>([]);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [loading, setLoading] = useState(true);
  const [deleting, setDeleting] = useState<string | null>(null);
  const [notificando, setNotificando] = useState<string | null>(null);
  const [notificados, setNotificados] = useState<Set<string>>(new Set());
  const [anios, setAnios] = useState<number[]>([]);
  const [anioSeleccionado, setAnioSeleccionado] = useState(new Date().getFullYear());
  const [gymConfig, setGymConfig] = useState<GymConfig | null>(null);
  const [homeAnioSeleccionado, setHomeAnioSeleccionado] = useState(new Date().getFullYear());
  const [anioPagos, setAnioPagos] = useState(new Date().getFullYear());

  const isSuperAdmin = profile?.role === "super_admin";
  const isAdmin = profile?.role === "super_admin";

  // Super admin: member selector
  const [miembros, setMiembros] = useState<Profile[]>([]);
  const [miembroSearch, setMiembroSearch] = useState("");
  const [miembroSeleccionado, setMiembroSeleccionado] = useState<Profile | null>(null);
  const [showSearch, setShowSearch] = useState(false);
  const fetchRequestIdRef = useRef(0);
  const clearedMemberRef = useRef(false);

  // Home expand toggles
  const [expandedPendientes, setExpandedPendientes] = useState(true);
  const [expandedMoroso, setExpandedMoroso] = useState(true);
  const [expandedRechazados, setExpandedRechazados] = useState(false);
  const [expandedSuspension, setExpandedSuspendidos] = useState(false);

  // Payment form
  const [selectedPago, setSelectedPago] = useState<Payment | null>(null);
  const [modalOpen, setModalOpen] = useState(false);
  const [showForm, setShowForm] = useState(true);
  const [metodosPago, setMetodosPago] = useState<PaymentMethod[]>([]);
  const [mesesPendientes, setMesesPendientes] = useState<MesConCobertura[]>([]);
  const [inscripcionPagada, setInscripcionPagada] = useState(false);
  const [inscripcionPendiente, setInscripcionPendiente] = useState(false);
  /** Cobertura por monto de la inscripción (abonos parciales). */
  const [inscripcionCobertura, setInscripcionCobertura] = useState<CoberturaGrupo | null>(null);
  const [membresiaLibre, setMembresiaLibre] = useState(false);
  const [fechaInicioMiembro, setFechaInicioMiembro] = useState<string | null>(null);
  const [savingPago, setSavingPago] = useState(false);
  const [loadingPendientes, setLoadingPendientes] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const msgConceptoRef = useRef<HTMLDivElement>(null);
  const msgMesesRef = useRef<HTMLDivElement>(null);

  const [formData, setFormData] = useState(formDataVacio);
  const [showDatosBancarios, setShowDatosBancarios] = useState(false);
  const [showLecturaImagen, setShowLecturaImagen] = useState(false);
  const [showPagosRealizados, setShowPagosRealizados] = useState(true);

  /** Métodos habilitados en Config (el estado ya viene deduplicado). */
  const metodosHabilitados = useMemo(() => metodosActivos(metodosPago), [metodosPago]);
  /** Método preseleccionado: elección de Config > activado más antiguo. */
  const metodoPredeterminado = useMemo(
    () => metodoPorDefecto(metodosPago, gymConfig?.default_payment_method),
    [metodosPago, gymConfig]
  );
  /** Orden de presentación: primero el método por defecto, luego el resto. */
  const metodosOrdenados = useMemo(() => {
    if (!metodoPredeterminado) return metodosHabilitados;
    return [
      ...metodosHabilitados.filter((m) => m.payment_method === metodoPredeterminado),
      ...metodosHabilitados.filter((m) => m.payment_method !== metodoPredeterminado),
    ];
  }, [metodosHabilitados, metodoPredeterminado]);
  const formDataInicial = useCallback(
    () => formDataVacio(metodoPredeterminado ?? "efectivo"),
    [metodoPredeterminado]
  );

  /** Primera carga: preselecciona el método por defecto de Config. */
  const metodoDefaultAplicadoRef = useRef(false);
  useEffect(() => {
    if (metodoDefaultAplicadoRef.current || !metodoPredeterminado) return;
    metodoDefaultAplicadoRef.current = true;
    setFormData((prev) => ({ ...prev, metodo_pago: metodoPredeterminado }));
  }, [metodoPredeterminado]);

  /** Si el método elegido deja de estar habilitado, cae al predeterminado. */
  useEffect(() => {
    if (metodosHabilitados.length === 0) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- corregir selección inválida
    setFormData((prev) => {
      if (metodosHabilitados.some((m) => m.payment_method === prev.metodo_pago)) return prev;
      return metodoPredeterminado ? { ...prev, metodo_pago: metodoPredeterminado } : prev;
    });
  }, [metodosHabilitados, metodoPredeterminado]);

  // ── Pago en bolívares (payment_bolivares) ─────────────────────────────────
  /** Tasa BCV vigente para mostrar el equivalente USD en el form BS. */
  const [tasaBcv, setTasaBcv] = useState<number | null>(null);
  /** payment_bolivares del pago seleccionado en el modal Detalle (si es BS). */
  const [bolivaresSel, setBolivaresSel] = useState<PaymentBolivar[] | null>(null);
  /** URL firmada del comprobante BS (bucket privado). */
  const [urlImagenSel, setUrlImagenSel] = useState<string | null>(null);
  /** true = imagen del comprobante a tamaño completo sobre el modal. */
  const [imagenExpandida, setImagenExpandida] = useState(false);
  /** Comprobante adjunto (BS/Binance). */
  const [comprobante, setComprobante] = useState<File | null>(null);
  /** Modal interstitial de activación de push tras registrar pago. */
  const [showModalPush, setShowModalPush] = useState(false);

  const fetchMisPagosData = useCallback(async () => {
    const requestId = ++fetchRequestIdRef.current;
    const supabase = createClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return;
    if (requestId !== fetchRequestIdRef.current) return;

    const { data: profileData } = await supabase
      .from("profiles")
      .select(PROFILE_COLUMNS)
      .eq("id", user.id)
      .single();
    if (requestId !== fetchRequestIdRef.current) return;
    setProfile(profileData);

    const targetId = clearedMemberRef.current ? user.id : (miembroSeleccionado?.id || memberFromUrl || user.id);
    const currentIsAdmin = profileData?.role === "super_admin";

    // Individual queries with error handling - avoid Promise.all that fails entire page load
    let pagosData: Payment[] = [];
    let aniosData = [new Date().getFullYear()];
    let config: GymConfig | null = null;

    // 1. Cargar pagos
    try {
      if (currentIsAdmin) {
        const { data: pg, error: pgError } = await supabase
          .from("payments")
          .select(`${PAYMENTS_COLUMNS}, detail:payment_detail(${PAYMENT_DETAIL_COLUMNS})`)
          .eq("user_id", targetId)
          .order("created_at", { ascending: false });
        if (pgError) throw pgError;
        pagosData = (pg || []) as Payment[];
      } else {
        const { data: pg, error: pgError } = await supabase
          .from("payments")
          .select(`${PAYMENTS_COLUMNS}, detail:payment_detail(${PAYMENT_DETAIL_COLUMNS})`)
          .eq("user_id", targetId)
          .order("created_at", { ascending: false });
        if (pgError) throw pgError;
        pagosData = (pg || []) as Payment[];
      }
    } catch (err) {
      console.error("Error cargando pagos:", err);
      showToast(messages.toast.errorCargaDatos, "error");
    }

    if (requestId !== fetchRequestIdRef.current) return;

    // 2. Derivar años de los pagos del miembro + año actual siempre
    const yearsFromPagos = Array.from(
      new Set(pagosData.flatMap(p => (p.detail || []).map(d => d.year_number).filter((y): y is number => y != null)))
    );
    const currentYear = new Date().getFullYear();
    if (!yearsFromPagos.includes(currentYear)) yearsFromPagos.push(currentYear);
    aniosData = yearsFromPagos.sort((a, b) => a - b);

    // 3. Cargar config + métodos via API route
    try {
      const { config: cfg, metodos } = await fetchConfigPublica();
      config = cfg;
      setMetodosPago(dedupeMetodos(metodos));
    } catch {
      config = null;
    }

    if (requestId !== fetchRequestIdRef.current) return;

    setPagos(pagosData);
    setAnios(aniosData);
    setGymConfig(config);
  }, [miembroSeleccionado, memberFromUrl]);

  useEffect(() => {
    const loadMiembros = async () => {
      try {
        const supabase = createClient();
        const { data: miembrosData, error } = await supabase
          .from("profiles")
          .select(PROFILE_LIST_COLUMNS)
          .eq("activo", true)
          .eq("registered", true)
          .order("full_name");
        if (error) throw error;
        if (miembrosData) {
          const perfiles = miembrosData as Profile[];
          setMiembros(perfiles);
          if (memberFromUrl && !miembroSeleccionado) {
            const found = perfiles.find((m) => m.id === memberFromUrl);
            if (found) setMiembroSeleccionado(found);
          }
        }
      } catch {
        showToast(messages.toast.errorCargaDatos, "error");
      }
    };
    loadMiembros();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    let cancelled = false;
    const loadData = async () => {
      try {
        await fetchMisPagosData();
      } catch {
        if (!cancelled) showToast(messages.toast.errorCargaDatos, "error");
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    loadData();
    return () => { cancelled = true; };
  }, [fetchMisPagosData]);

  // Load pending months when member changes
  const loadMiembroPendientes = useCallback(async (miembroId: string, anio?: number) => {
    setLoadingPendientes(true);
    try {
      const [profile, membresia, tienePendiente, coberturaInscripcion] = await Promise.all([
        createClient().from("profiles").select("inscription_paid, start_date").eq("id", miembroId).single(),
        createClient().from("memberships").select("id, start_date").eq("user_id", miembroId).eq("status", "activa").is("end_date", null).maybeSingle(),
        pagosService.tieneInscripcionPendiente(miembroId),
        pagosService.inscripcionCobertura(miembroId),
      ]);
      const fechaInicio = profile.data?.start_date || membresia.data?.start_date;
      setFechaInicioMiembro(fechaInicio || null);
      const meses = await pagosService.mesesPendientesAdmin(miembroId, anio, undefined, fechaInicio);
      setMesesPendientes(meses);
      setInscripcionCobertura(coberturaInscripcion);
      if (profile.data) setInscripcionPagada(profile.data.inscription_paid);
      setInscripcionPendiente(tienePendiente);
      setMembresiaLibre(!!membresia.data);
      setFormData(prev => ({ ...prev, meses: [], pagar_inscripcion: false, pagar_mensualidad: false }));
    } catch {
      showToast(messages.toast.errorCargaDatos, "error");
    } finally {
      setLoadingPendientes(false);
    }
  }, []);  
    const loadSelfPendientes = useCallback(async (userId: string, anio?: number) => {
    setLoadingPendientes(true);
    try {
      const [profile, membresia, tienePendiente, coberturaInscripcion] = await Promise.all([
        createClient().from("profiles").select("inscription_paid, start_date").eq("id", userId).single(),
        createClient().from("memberships").select("id, start_date").eq("user_id", userId).eq("status", "activa").is("end_date", null).maybeSingle(),
        pagosService.tieneInscripcionPendiente(userId),
        pagosService.inscripcionCobertura(userId),
      ]);
      const fechaInicio = profile.data?.start_date || membresia.data?.start_date;
      setFechaInicioMiembro(fechaInicio || null);
      const meses = await pagosService.mesesPendientes(userId, anio, undefined, fechaInicio);
      setMesesPendientes(meses);
      setInscripcionCobertura(coberturaInscripcion);
      if (profile.data) setInscripcionPagada(profile.data.inscription_paid);
      setInscripcionPendiente(tienePendiente);
      setMembresiaLibre(!!membresia.data);
      setFormData(prev => ({ ...prev, meses: [], pagar_inscripcion: false, pagar_mensualidad: false }));
    } catch {
      showToast(messages.toast.errorCargaDatos, "error");
    } finally {
      setLoadingPendientes(false);
    }
  }, []);  
    useEffect(() => {
    if (!showForm) return;
    let cancelled = false;
    const supabase = createClient();
    supabase.auth.getUser().then(({ data: { user } }) => {
      if (!user || cancelled) return;
      const targetId = miembroSeleccionado?.id || user.id;
      setLoadingPendientes(true);
      if (miembroSeleccionado) {
        loadMiembroPendientes(targetId, anioSeleccionado);
      } else {
        loadSelfPendientes(targetId, anioSeleccionado);
      }
    });
    return () => { cancelled = true; };
  }, [showForm, miembroSeleccionado, anioSeleccionado, loadMiembroPendientes, loadSelfPendientes]);

  const handleSelectMiembro = (m: Profile | null) => {
    if (m === null) clearedMemberRef.current = true;
    setMiembroSeleccionado(m);
    setShowSearch(false);
    setMiembroSearch("");
    setFormData(formDataInicial());
  };

  const toggleMonth = (month_number: number, year_number: number) => {
    setFormData(prev => {
      const existe = prev.meses.some(m => m.month_number === month_number && m.year_number === year_number);
      if (existe) {
        return { ...prev, meses: prev.meses.filter(m => !(m.month_number === month_number && m.year_number === year_number)) };
      } else {
        return { ...prev, meses: [...prev.meses, { month_number, year_number }] };
      }
    });
  };

  const getMontoByMetodo = useCallback((metodo: MetodoPago, tipo: "mensual" | "inscripcion"): number => {
    const config = metodosPago.find(m => m.payment_method === metodo);
    if (!config || !config.is_active) {
      const def = metodosPago.find(m => m.payment_method === "efectivo");
      return tipo === "mensual" ? (def?.amount_monthly || 0) : (def?.amount_inscription || 0);
    }
    return tipo === "mensual" ? config.amount_monthly : config.amount_inscription;
  }, [metodosPago]);

  /** Meses seleccionados en orden cronológico: el más viejo primero. */
  const mesesSeleccionados = useMemo(
    () =>
      [...formData.meses].sort(
        (a, b) => a.year_number - b.year_number || a.month_number - b.month_number
      ),
    [formData.meses]
  );

  /** Monto ingresado por el miembro, convertido a USD. */
  const montoEntradaUsd = useMemo(() => {
    if (formData.metodo_pago === "bs") {
      const bs = parseNumero(formData.amount_bs);
      return tasaBcv && bs > 0 ? bs / tasaBcv : 0;
    }
    return parseNumero(formData.monto_usd);
  }, [formData.metodo_pago, formData.amount_bs, formData.monto_usd, tasaBcv]);

  /** Saldo de inscripción al precio del método seleccionado (abonos parciales). */
  const precioInscripcionActual = getMontoByMetodo(formData.metodo_pago, "inscripcion");
  const inscripcionFalta = inscripcionCobertura
    ? pendienteUsd(inscripcionCobertura, formData.metodo_pago, precioInscripcionActual)
    : precioInscripcionActual;
  const inscripcionParcial =
    (inscripcionCobertura?.fraccionPagada ?? 0) > 0 &&
    (inscripcionCobertura?.fraccionPagada ?? 0) < 1 - 1e-9;

  /** Necesidad en USD por concepto: inscripción primero, luego meses (viejo→nuevo). */
  const necesidades = useMemo(() => {
    const items: Array<{
      tipo: "inscripcion" | "mensualidad";
      month_number: number | null;
      year_number: number | null;
      necesidad: number;
    }> = [];
    if (formData.solicitar_suspension) return items;

    if (formData.pagar_inscripcion && !inscripcionPagada) {
      const precio = getMontoByMetodo(formData.metodo_pago, "inscripcion");
      const necesidad = inscripcionCobertura
        ? pendienteUsd(inscripcionCobertura, formData.metodo_pago, precio)
        : precio;
      if (necesidad > 0) {
        items.push({
          tipo: "inscripcion",
          month_number: new Date().getMonth() + 1,
          year_number: new Date().getFullYear(),
          necesidad,
        });
      }
    }

    if (formData.pagar_mensualidad) {
      const precioActual = getMontoByMetodo(formData.metodo_pago, "mensual");
      for (const { month_number, year_number } of mesesSeleccionados) {
        const mes = mesesPendientes.find(
          (m) => m.month_number === month_number && m.year_number === year_number
        );
        const necesidad = mes
          ? pendienteUsd(mes, formData.metodo_pago, precioActual)
          : precioActual;
        items.push({ tipo: "mensualidad", month_number, year_number, necesidad });
      }
    }
    return items;
  }, [formData, inscripcionPagada, inscripcionCobertura, getMontoByMetodo, mesesSeleccionados, mesesPendientes]);

  /** Reparto secuencial del monto entre los conceptos seleccionados. */
  const reparto = useMemo(
    () => distribuirSecuencial(montoEntradaUsd, necesidades.map((n) => n.necesidad)),
    [montoEntradaUsd, necesidades]
  );

  const deudaSeleccionada = useMemo(
    () => necesidades.reduce((total, n) => total + n.necesidad, 0),
    [necesidades]
  );

  /** Equivalente en Bs del total seleccionado (solo método Bs con tasa). */
  const deudaSeleccionadaBs = useMemo(() => {
    if (formData.metodo_pago !== "bs" || !tasaBcv || tasaBcv <= 0) return null;
    return Math.round(deudaSeleccionada * tasaBcv).toLocaleString("es-VE");
  }, [formData.metodo_pago, tasaBcv, deudaSeleccionada]);

  const excedente = reparto.excedente;
  const hayExcedente = excedente > 0.009;
  const mostrarVuelto = formData.metodo_pago === "efectivo" && hayExcedente;
  const excedenteBloquea =
    hayExcedente && !(formData.metodo_pago === "efectivo" && formData.necesita_vuelto);

  // Tasa BCV: se carga al elegir el método BS (para mostrar equivalente USD).
  useEffect(() => {
    if (formData.metodo_pago !== "bs" || tasaBcv !== null) return;
    let cancelado = false;
    bolivaresService
      .obtenerTasaVigente()
      .then((t) => { if (!cancelado) setTasaBcv(t); })
      .catch(() => { /* sin tasa: el form muestra aviso al enviar */ });
    return () => { cancelado = true; };
  }, [formData.metodo_pago, tasaBcv]);

  // Al entrar al módulo: refrescar la tasa BCV (el server aplica el gate de 6 h).
  useEffect(() => {
    let cancelado = false;
    fetch("/api/tasas/actualizar", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ forzar: false }),
      keepalive: true,
    })
      .then(() => bolivaresService.obtenerTasaVigente())
      .then((t) => { if (!cancelado && t > 0) setTasaBcv(t); })
      .catch(() => { /* fail-open: se usa la tasa vigente disponible */ });
    return () => { cancelado = true; };
  }, []);

  /** Placeholder del monto con el costo de un mes en el método/tasa actual. */
  const placeholderMonto = useMemo(() => {
    const precio = getMontoByMetodo(formData.metodo_pago, "mensual");
    const valor =
      formData.metodo_pago === "bs" && tasaBcv ? Math.round(precio * tasaBcv) : precio;
    if (!(valor > 0)) return "Ej: 0";
    return messages.bolivares.placeholderMonto.replace("{monto}", valor.toLocaleString("es-VE"));
  }, [formData.metodo_pago, getMontoByMetodo, tasaBcv]);

  // Al abrir el modal Detalle de un pago BS: traer payment_bolivares + firmar imagen.
  // (El reset de estado se hace al abrir el modal en el onClick, no en el effect
  //  — regla react-hooks/set-state-in-effect.)
  useEffect(() => {
    if (!modalOpen || !selectedPago || selectedPago.payment_method !== "bs") return;
    let cancelado = false;
    (async () => {
      try {
        const filas = await bolivaresService.obtenerDePago(selectedPago.id);
        if (cancelado) return;
        setBolivaresSel(filas);
        const ruta = filas.find((f) => f.image_url)?.image_url;
        if (ruta) {
          const url = await bolivaresService.firmarImagen(ruta);
          if (!cancelado) setUrlImagenSel(url);
        }
      } catch {
        if (!cancelado) setBolivaresSel([]);
      }
    })();
    return () => { cancelado = true; };
  }, [modalOpen, selectedPago]);

  const ejecutarPago = async () => {
    setSubmitted(true);

    if (!formData.solicitar_suspension && metodosHabilitados.length === 0) {
      showToast(messages.misPagos.sinMetodosPago, "error");
      return;
    }
    if (!formData.pagar_inscripcion && !formData.pagar_mensualidad && !formData.solicitar_suspension) {
      showToast("Selecciona un concepto de pago", "warning");
      setTimeout(() => msgConceptoRef.current?.scrollIntoView({ behavior: "smooth", block: "center" }), 100);
      return;
    }
    if ((formData.pagar_mensualidad || formData.solicitar_suspension) && formData.meses.length === 0) {
      showToast("Selecciona al menos un mes", "warning");
      setTimeout(() => msgMesesRef.current?.scrollIntoView({ behavior: "smooth", block: "center" }), 100);
      return;
    }
    if (!formData.solicitar_suspension && montoEntradaUsd <= 0) {
      showToast(
        formData.metodo_pago === "bs"
          ? messages.bolivares.montoRequeridoBs
          : messages.bolivares.montoRequerido,
        "warning"
      );
      return;
    }
    if (!formData.solicitar_suspension && excedenteBloquea) {
      showToast(
        messages.bolivares.excedenteMonto.replace("{monto}", excedente.toFixed(2)),
        "warning"
      );
      return;
    }

    // Push sin decidir ⇒ ofrece activarlo antes de enviar (solo si admin lo habilitó).
    if (gymConfig?.push_enabled && debePedirActivacion(await calcularEstadoPush())) {
      setShowModalPush(true);
      return;
    }
    await procesarPago();
  };

  const handleSubmitPago = (e: React.FormEvent) => {
    e.preventDefault();
    void ejecutarPago();
  };

  const procesarPago = async () => {

    // Validaciones de los 3 campos (monto ya validado arriba) ANTES de confirmar.
    const esBs = formData.metodo_pago === "bs";
    let montoBsNum = 0;
    let bancoNormalizado: string | undefined;
    if (!formData.solicitar_suspension) {
      // Un mes se completa con un solo método de pago.
      if (formData.pagar_mensualidad) {
        for (const sel of formData.meses) {
          const mes = mesesPendientes.find(
            (m) => m.month_number === sel.month_number && m.year_number === sel.year_number
          );
          const metodoMes = mes?.metodoPago;
          if (metodoMes && metodoMes !== formData.metodo_pago) {
            showToast(
              messages.bolivares.mesOtroMetodo.replace(
                "{metodo}",
                metodoLabels[metodoMes as MetodoPago] ?? metodoMes
              ),
              "warning"
            );
            return;
          }
        }
      }
      // La inscripción también se completa con un solo método.
      const metodoInscripcion = inscripcionCobertura?.metodoPago;
      if (
        formData.pagar_inscripcion &&
        metodoInscripcion &&
        metodoInscripcion !== formData.metodo_pago
      ) {
        showToast(
          messages.bolivares.inscripcionOtroMetodo.replace(
            "{metodo}",
            metodoLabels[metodoInscripcion as MetodoPago] ?? metodoInscripcion
          ),
          "warning"
        );
        return;
      }
      if (esBs) {
        montoBsNum = parseNumero(formData.amount_bs);
        if (!(montoBsNum > 0)) {
          showToast(messages.bolivares.montoRequeridoBs, "warning");
          return;
        }
        bancoNormalizado = canonicalizarBanco(formData.bank) ?? undefined;
        if (!bancoNormalizado) {
          showToast(messages.bolivares.bancoRequerido, "warning");
          return;
        }
        if (!/^\d{6,}$/.test(formData.reference_number.trim())) {
          showToast(messages.bolivares.referenciaRequerida, "warning");
          return;
        }
      }
    }

    const nombreMiembro = miembroSeleccionado?.full_name || profile?.full_name || "tu cuenta";
    const acciones: string[] = [];
    if (formData.solicitar_suspension) {
      const mesesStr = formData.meses.map(m => `${getMonthName(m.month_number)} ${m.year_number}`).join(", ");
      acciones.push(`Solicitar suspensión de: ${mesesStr}`);
    } else {
      if (formData.pagar_inscripcion) acciones.push(`Inscripción: ${formatCurrency(inscripcionFalta)}`);
      if (formData.pagar_mensualidad && formData.meses.length > 0) {
        const mesesStr = formData.meses.map(m => `${getMonthName(m.month_number)} ${m.year_number}`).join(", ");
        const aplicadoTotal = reparto.aplicados.reduce((t, a) => t + a, 0);
        acciones.push(`Mensualidad (${formData.meses.length} mes(es)): ${mesesStr} — Total: ${formatCurrency(aplicadoTotal)}`);
      }
      if (formData.metodo_pago === "bs") {
        const montoBs = parseNumero(formData.amount_bs);
        if (montoBs > 0) acciones.push(`Monto en Bs: ${montoBs.toLocaleString("es-VE")} Bs${tasaBcv ? ` (≈ ${formatCurrency(montoBs / tasaBcv)} a ${tasaBcv} Bs/USD)` : ""}`);
      }
      if (formData.necesita_vuelto && hayExcedente) {
        acciones.push(`${messages.bolivares.vueltoLabel}: ${formatCurrency(excedente)}`);
      }
    }
    const metodoLabel = metodoLabels[formData.metodo_pago] || formData.metodo_pago;
    const confirmMsg = `Confirmar acción para ${nombreMiembro}:\n\n${acciones.join("\n")}\n\nMétodo de pago: ${metodoLabel}\n¿Continuar?`;
    const confirmado = await confirmar({
      titulo: messages.misPagos.confirmarPagoTitulo,
      mensaje: confirmMsg,
      textoConfirmar: messages.common.continuar,
    });
    if (!confirmado) return;

    setSavingPago(true);
    try {
      const supabase = createClient();
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) return;

      const targetId = miembroSeleccionado?.id || user.id;

      // Handle suspension request
      if (formData.solicitar_suspension) {
        if (formData.meses.length === 0) {
          throw new Error("Selecciona al menos un mes para solicitar suspensión");
        }
        const pagoSuspension = await pagosService.crearPagoSuspendido(targetId, formData.meses, formData.notas || undefined, isSuperAdmin ? "aprobado" : "pendiente");
        if (pagoSuspension) {
          fetch("/api/pagos/notify", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ pagoId: pagoSuspension }),
          }).catch(() => {});
        }
        showToast(messages.misPagos.solicitudEnviada, "success");
        setFormData(formDataInicial());
        await fetchMisPagosData();
        await reloadPendientes();
        return;
      }

      if (!formData.pagar_inscripcion && !formData.pagar_mensualidad) {
        throw new Error("Selecciona al menos inscripción o mensualidad");
      }
      if (formData.pagar_mensualidad && formData.meses.length === 0) {
        throw new Error("Selecciona al menos un mes");
      }

      // Un detalle por concepto con su monto en USD. Para Bs se envía la
      // necesidad (peso al precio del método) y el servicio la redistribuye con
      // su propia tasa; para efectivo/binance se envía el monto ya aplicado.
      const conAplicado = necesidades.map((n, i) => {
        // eslint-disable-next-line security/detect-object-injection -- índice numérico de array controlado
        const aplicado = reparto.aplicados[i] ?? 0;
        return { ...n, aplicado };
      });
      const detallesEsperados = conAplicado
        .filter((n) => (esBs ? n.necesidad > 0 : n.aplicado > 0))
        .map((n) => ({
          month_number: n.month_number,
          year_number: n.year_number,
          payment_type: n.tipo,
          payment_amount: esBs ? n.necesidad : n.aplicado,
        }));

      if (detallesEsperados.length === 0) {
        throw new Error("Selecciona al menos un concepto de pago");
      }

      const paymentNote = formData.pagar_inscripcion && !inscripcionPagada ? "Inscripción" : formData.notas || undefined;
      let pagoCreadoId = "";

      if (esBs) {
        // ── Flujo PROPIO de bolívares (pendiente para miembro, aprobado para super_admin).
        const pagoBs = await bolivaresService.crearPago({
          user_id: targetId,
          detalles: detallesEsperados,
          amount_bs: montoBsNum,
          bank: bancoNormalizado,
          reference_number: formData.reference_number || undefined,
          comprobante,
          payment_note: paymentNote,
          paid_at: formData.fecha_pago,
        });
        pagoCreadoId = pagoBs.id;
      } else {
        // ── Efectivo / Binance: flujo existente SIN cambios.
        const useAutoApprove = isAdmin;
        const pagoInput = {
          user_id: targetId,
          payment_method: formData.metodo_pago,
          bill_code: formData.codigo_billete || undefined,
          payment_note: paymentNote,
          detalles: detallesEsperados,
        };

        const pago = await (useAutoApprove
          ? pagosService.crearPagoAprobado(pagoInput)
          : pagosService.crearPago(pagoInput));
        pagoCreadoId = pago.id;
      }

      if (pagoCreadoId) {
        fetch("/api/pagos/notify", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ pagoId: pagoCreadoId }),
        }).catch(() => {});
      }

      showToast(
        esBs
          ? isAdmin
            ? "Pago en Bs registrado y aprobado"
            : "Pago en Bs registrado — pendiente de conciliación"
          : isAdmin
            ? "Pago registrado y aprobado"
            : "Pago registrado (pendiente de aprobación)",
        "success"
      );
      const anioPagoCreado = detallesEsperados.find((d) => d.year_number)?.year_number ?? anioSeleccionado;
      setAnioPagos(anioPagoCreado);
      setFormData(formDataInicial());
      setComprobante(null);
      setSubmitted(false);
      await fetchMisPagosData();
      await reloadPendientes();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Error al registrar pago";
      showToast(msg, "error");
    } finally {
      setSavingPago(false);
    }
  };

  const reloadPendientes = useCallback(async () => {
    try {
      const supabase = createClient();
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) return;
      const targetId = miembroSeleccionado?.id || user.id;
      if (miembroSeleccionado) {
        await loadMiembroPendientes(targetId, anioSeleccionado);
      } else {
        await loadSelfPendientes(targetId, anioSeleccionado);
      }
    } catch {}
  }, [miembroSeleccionado, anioSeleccionado, loadMiembroPendientes, loadSelfPendientes]);

  const handleDelete = async (pago: Payment) => {
    const meses = (pago.detail || [])
      .filter(d => d.month_number)
      .map(d => `${getMonthName(d.month_number!)} ${d.year_number}`)
      .join(", ");
    const label = pago.detail?.some(d => d.payment_type === "inscripcion") ? "Inscripción" : meses || "Pago";
    const monto = formatCurrency(pago.detail?.reduce((s, d) => s + d.payment_amount, 0) || 0);
    const miembro = isSuperAdmin && miembroSeleccionado
      ? miembroSeleccionado.full_name || miembroSeleccionado.email
      : profile?.full_name || profile?.email;
    const confirmado = await confirmar({
      titulo: messages.misPagos.eliminarPagoTitulo,
      mensaje: messages.misPagos.confirmarEliminarPago
        .replace("{miembro}", miembro ?? "")
        .replace("{label}", label)
        .replace("{monto}", monto)
        .replace("{estado}", pago.status),
      textoConfirmar: messages.common.eliminar,
      tono: "peligro",
    });
    if (!confirmado) return;
    setDeleting(pago.id);
    try {
      await pagosService.eliminarPago(pago.id);
      showToast(messages.toast.pagoEliminado, "success");
      await fetchMisPagosData();
      await reloadPendientes();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : messages.toast.pagoEliminadoError;
      showToast(msg, "error");
    } finally {
      setDeleting(null);
    }
  };

  // Avisa a los super_admins de un pago pendiente (evento "reportado" → push).
  const notificarAdmin = async (pagoId: string) => {
    if (notificando) return;
    setNotificando(pagoId);
    try {
      const res = await fetch("/api/pagos/notify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ pagoId }),
      });
      if (!res.ok) {
        const data = (await res.json().catch(() => null)) as { error?: string } | null;
        showToast(data?.error || messages.eventosPago.notificarError, "error");
        return;
      }
      setNotificados(prev => new Set(prev).add(pagoId));
      showToast(messages.eventosPago.notificarEnviado, "success");
    } catch {
      showToast(messages.eventosPago.notificarError, "error");
    } finally {
      setNotificando(null);
    }
  };

  const pagosOrdenados = useMemo(() => {
    return [...pagos].sort((a, b) => {
      return (b.created_at || "").localeCompare(a.created_at || "") || (b.id || "").localeCompare(a.id || "");
    });
  }, [pagos]);

  const aniosPagos = useMemo(() => {
    const years = new Set<number>();
    pagos.forEach(p => p.detail?.forEach(d => { if (d.year_number) years.add(d.year_number); }));
    return Array.from(years).sort((a, b) => b - a);
  }, [pagos]);

  const pagosFiltrados = useMemo(() => {
    return pagosOrdenados.filter(p =>
      p.detail?.some(d => d.year_number === anioPagos)
    );
  }, [pagosOrdenados, anioPagos]);

  // Último registro del miembro: el más reciente por fecha de creación
  // (desempate por id). Usa pagos (todos, sin filtro de año) para que
  // coincida con la lógica del API: solo ese registro puede tener el trash.
  const esUltimoRegistro = useCallback((pago: Payment) => {
    const [ultimo] = [...pagos].sort((a, b) => {
      return (b.created_at || "").localeCompare(a.created_at || "") || (b.id || "").localeCompare(a.id || "");
    });
    return Boolean(ultimo) && ultimo.id === pago.id;
  }, [pagos]);

  const aprobados = pagosFiltrados.filter(p => p.status === "aprobado");
  const pendientes = pagosFiltrados.filter(p => p.status === "pendiente");
  const montoAprobado = aprobados.reduce((sum, p) => sum + (p.detail?.reduce((s, d) => s + d.payment_amount, 0) || 0), 0);
  const montoPendiente = pendientes.reduce((sum, p) => sum + (p.detail?.reduce((s, d) => s + d.payment_amount, 0) || 0), 0);

  // Home tab: filtered by year
  const pagosHome = useMemo(() => {
    return pagos.filter(p => {
      const hasDetailInYear = p.detail?.some(d => d.year_number === homeAnioSeleccionado);
      return hasDetailInYear;
    });
  }, [pagos, homeAnioSeleccionado]);

  const aprobadosHome = pagosHome.filter(p => p.status === "aprobado");
  const aprobadosMensualidad = aprobadosHome.filter(p => p.detail?.some(d => d.payment_type === "mensualidad"));
  const aprobadosInscripcion = aprobadosHome.filter(p => p.detail?.some(d => d.payment_type === "inscripcion"));
  const montoAprobadoMensualidad = aprobadosMensualidad.reduce((sum, p) => sum + (p.detail?.filter(d => d.payment_type === "mensualidad").reduce((s, d) => s + d.payment_amount, 0) || 0), 0);
  const montoAprobadoInscripcion = aprobadosInscripcion.reduce((sum, p) => sum + (p.detail?.filter(d => d.payment_type === "inscripcion").reduce((s, d) => s + d.payment_amount, 0) || 0), 0);

  const pendientesHome = pagosHome.filter(p => p.status === "pendiente");
  const totalPendientesHome = pendientesHome.reduce((sum, p) => sum + (p.detail?.reduce((s, d) => s + d.payment_amount, 0) || 0), 0);

  const suspensionHome = pagosHome.filter(p =>
    p.status === "aprobado" && (p.detail || []).some(d => d.payment_type === "suspension")
  );
  const totalSuspensionHome = suspensionHome.reduce((sum, p) => sum + (p.detail?.reduce((s, d) => s + d.payment_amount, 0) || 0), 0);

  const rechazadosHome = pagosHome.filter(p => p.status === "rechazado");
  const totalRechazadosHome = rechazadosHome.reduce((sum, p) => sum + (p.detail?.reduce((s, d) => s + d.payment_amount, 0) || 0), 0);

  const pagosHomeSorted = useMemo(() => {
    return [...pagosHome].sort((a, b) => {
      const dateA = a.created_at || "";
      const dateB = b.created_at || "";
      return dateB.localeCompare(dateA);
    });
  }, [pagosHome]);

  // Morosidad (client-side)
  const morosidad = useMemo(() => {
    if (!profile?.start_date || !gymConfig) return null;
    const hoy = new Date();
    const mesActual = hoy.getMonth() + 1;
    const anioActual = hoy.getFullYear();
    const modoCobro = (gymConfig.billing_mode as "dia_uno" | "fecha_inscripcion") || "dia_uno";

    const parts = profile.start_date.split("-").map(Number);
    let mesDeuda = parts[1];
    let anioDeuda = parts[0];
    if (mesDeuda > 12) { mesDeuda = 1; anioDeuda++; }
    if (anioDeuda > anioActual) return null;
    const primerMesDeuda = anioDeuda === anioActual ? mesDeuda : 1;

    // Ventana de deuda: desde el inicio hasta el mes actual (respeta día de cobro).
    const mesesVentana = new Set<string>();
    for (let mes = primerMesDeuda; mes <= mesActual; mes++) {
      const diaCobro = getDiaCobro(profile.start_date, mes, anioActual, modoCobro);
      if (mes === mesActual && hoy.getDate() < diaCobro) continue;
      mesesVentana.add(`${mes}-${anioActual}`);
    }

    // Meses con cobertura parcial (pagos aprobados) dentro de la ventana.
    // Los meses con pagos en revisión (pendiente) no cuentan como deuda.
    const mesesDeuda = mesesPendientes.filter(
      (m) =>
        m.year_number === anioActual &&
        mesesVentana.has(`${m.month_number}-${m.year_number}`) &&
        m.fraccionPendiente > 0
    );

    // Inscripción: cobertura real; sin pagos → pendiente completa.
    const inscripcionConcepto = inscripcionCobertura ?? {
      fraccionPagada: profile.inscription_paid ? 1 : 0,
      fraccionPendiente: profile.inscription_paid ? 0 : 1,
      porcentaje: profile.inscription_paid ? 100 : 0,
      montoPagado: 0,
      preciosPorMetodo: {},
      metodoPago: null,
    };

    const precios = preciosDesdeMetodos(metodosHabilitados);
    const porMetodo = deudaPorMetodo(mesesDeuda, inscripcionConcepto, precios);
    const hayDeuda = porMetodo.some((d) => d.totalUsd > 0);

    if (!hayDeuda) return null;
    return {
      mesesDeuda,
      porMetodo,
      inscripcion: inscripcionConcepto,
      debeInscripcion: inscripcionConcepto.fraccionPendiente > 0,
      anioActual,
    };
  }, [profile, gymConfig, mesesPendientes, inscripcionCobertura, metodosHabilitados]);

  const filteredMiembros = miembros.filter(m => {
    const s = miembroSearch.toLowerCase();
    return m.full_name?.toLowerCase().includes(s) || m.email?.toLowerCase().includes(s);
  });

  const showInscriptionCheckbox = !inscripcionPagada && !inscripcionPendiente && gymConfig && getMontoByMetodo(formData.metodo_pago, "inscripcion") > 0;

  // El dominio ya excluye meses cubiertos y bloqueados por pagos pendientes.
  const mesesDisponiblesParaPagar = mesesPendientes;

  const mesesParaSuspender = [...mesesDisponiblesParaPagar].sort((a, b) => a.year_number - b.year_number || a.month_number - b.month_number);

  if (loading) {
    return <Loader show={true} />;
  }

  return (
    <>
    <div className="space-y-4 animate-fadeIn">
      <Loader show={savingPago || !!deleting} message={savingPago ? messages.common.guardando : messages.common.eliminando} variant="overlay" />
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h1 className="text-2xl font-display font-bold text-gym-text neon-text">{activeTab === "home" && !isSuperAdmin ? "Home" : "Mis Pagos"}</h1>
          <p className="text-gym-muted text-sm">
            {activeTab === "home" ? "Resumen de tu cuenta" : miembroSeleccionado ? `Pagos de ${miembroSeleccionado.full_name || miembroSeleccionado.email}` : "Historial y registro de pagos"}
          </p>
        </div>
        {activeTab === "home" && !isSuperAdmin && (
          <Link
            href="/dashboard/reportar-pago"
            className="group hidden sm:inline-flex w-fit items-center gap-1.5 rounded-full border border-white/20 bg-gradient-to-r from-gym-primary to-gym-secondary animate-gradientShift px-3 py-1.5 text-xs font-semibold text-white shadow-[0_0_15px_rgba(56,189,248,0.45)] transition-transform duration-200 hover:scale-105 active:scale-95"
          >
            <CreditCard className="h-3.5 w-3.5" />
            {messages.misPagos.botonPagar}
            <ArrowRight className="h-3.5 w-3.5 transition-transform duration-200 group-hover:translate-x-0.5" />
          </Link>
        )}
        {activeTab === "pagos" && (
          <div className="flex items-center gap-2">
            <select
              id="anio-mis-pagos"
              name="anio"
              value={anioSeleccionado}
              onChange={(e) => setAnioSeleccionado(Number(e.target.value))}
              className="px-4 py-2 bg-gym-surface border border-gym-border rounded-xl text-gym-text focus:outline-none focus:ring-2 focus:ring-gym-primary"
            >
              {anios.map(a => <option key={a} value={a}>{a}</option>)}
            </select>
          </div>
        )}
      </div>

      {/* Super Admin: member selector */}
      {isSuperAdmin && (
        <Card className="neon-card relative z-30 overflow-visible">
          <CardContent className="p-3">
            <div className="flex items-center gap-3">
              {miembroSeleccionado ? (
                <div className="flex items-center gap-3 flex-1 min-w-0">
                  <Avatar src={miembroSeleccionado.avatar_url} alt={miembroSeleccionado.full_name || ""} size="sm" />
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-medium text-gym-text truncate">{miembroSeleccionado.full_name || miembroSeleccionado.email}</p>
                    <p className="text-xs text-gym-muted truncate">{miembroSeleccionado.email}</p>
                  </div>
                  <button
                    onClick={() => handleSelectMiembro(null)}
                    className="p-1.5 text-gym-muted hover:text-gym-danger hover:bg-gym-danger/10 rounded-lg transition-colors flex-shrink-0"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
              ) : showSearch ? (
                <div className="flex-1 relative">
                  <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gym-muted" />
                  <input
                    type="text"
                    placeholder="Buscar miembro..."
                    value={miembroSearch}
                    onChange={(e) => setMiembroSearch(e.target.value)}
                    onFocus={() => setShowSearch(true)}
                    autoFocus
                    className="w-full pl-9 pr-3 py-2 bg-gym-bg border border-gym-border rounded-xl text-gym-text text-sm focus:outline-none focus:ring-2 focus:ring-gym-primary"
                  />
                  {miembroSearch && (
                    <div className="absolute top-full left-0 right-0 mt-1 max-h-64 overflow-y-auto bg-gym-bg border border-gym-primary/50 rounded-xl z-50 shadow-lg shadow-gym-primary/20">
                      {filteredMiembros.length === 0 ? (
                        <p className="p-3 text-sm text-gym-muted">Sin resultados</p>
                      ) : (
                        filteredMiembros.map(m => (
                          <button
                            key={m.id}
                            onClick={() => { handleSelectMiembro(m); setShowSearch(false); }}
                            className="w-full text-left p-3 hover:bg-gym-surface transition-colors border-b border-gym-border/30 last:border-0 flex items-center gap-3"
                          >
                            <Avatar src={m.avatar_url} alt={m.full_name || ""} size="sm" />
                            <div className="min-w-0">
                              <p className="text-sm font-medium text-gym-text truncate">{m.full_name || "Sin nombre"}</p>
                              <p className="text-xs text-gym-muted truncate">{m.email}</p>
                            </div>
                          </button>
                        ))
                      )}
                    </div>
                  )}
                </div>
              ) : (
                <div className="flex items-center gap-3 flex-1 min-w-0">
                  <Avatar src={profile?.avatar_url} alt={profile?.full_name || ""} size="sm" />
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-medium text-gym-text truncate">{profile?.full_name || "Miembro"}</p>
                    <p className="text-xs text-gym-muted">Registrando pago para este usuario</p>
                  </div>
                  <button
                    onClick={() => setShowSearch(true)}
                    className="text-xs text-gym-primary hover:underline flex-shrink-0"
                  >
                    Cambiar
                  </button>
                </div>
              )}
            </div>
          </CardContent>
        </Card>
      )}

      {/* Home tab - miembro */}
      {!isSuperAdmin && activeTab === "home" && (
        <div className="space-y-4">
          {/* Hero banner */}
          <div className="relative overflow-hidden rounded-2xl border border-gym-primary/20 bg-gradient-to-br from-gym-primary/15 via-gym-surface to-gym-secondary/10 p-6">
            <div className="absolute -right-8 -top-8 w-40 h-40 bg-gym-primary/10 rounded-full blur-3xl" />
            <div className="absolute -left-6 -bottom-6 w-32 h-32 bg-gym-secondary/10 rounded-full blur-3xl" />
            <div className="absolute top-3 right-8 w-2 h-2 bg-gym-primary rounded-full animate-float" />
            <div className="absolute top-6 right-16 w-1.5 h-1.5 bg-gym-secondary rounded-full animate-float" style={{ animationDelay: "0.5s" }} />
            <div className="absolute bottom-4 right-12 w-1 h-1 bg-gym-primary rounded-full animate-float" style={{ animationDelay: "1s" }} />
            <div className="relative z-10">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="text-gym-primary text-xs font-medium tracking-widest uppercase mb-1">Bienvenido a</p>
                  <h2 className="text-2xl font-display font-bold text-gym-text neon-text">{gymConfig?.gym_name || "tu gimnasio"}</h2>
                </div>
                <Link
                  href="/dashboard/reportar-pago"
                  className="group sm:hidden inline-flex shrink-0 items-center gap-1.5 rounded-full border border-white/20 bg-gradient-to-r from-gym-primary to-gym-secondary animate-gradientShift px-3 py-1.5 text-xs font-semibold text-white shadow-[0_0_15px_rgba(56,189,248,0.45)] transition-transform duration-200 hover:scale-105 active:scale-95"
                >
                  <CreditCard className="h-3.5 w-3.5" />
                  {messages.misPagos.botonPagar}
                  <ArrowRight className="h-3.5 w-3.5 transition-transform duration-200 group-hover:translate-x-0.5" />
                </Link>
              </div>
              <p className="text-gym-muted text-sm mt-1">{profile?.full_name || "Miembro"}</p>
              {(gymConfig?.address || gymConfig?.phone_number || gymConfig?.contact_email) && (
                <div className="flex flex-wrap gap-3 mt-3">
                  {gymConfig?.address && (
                    <div className="flex items-center gap-1.5 text-xs text-gym-muted">
                      <MapPin className="w-3.5 h-3.5 text-gym-primary" />
                      <span>{gymConfig.address}</span>
                    </div>
                  )}
                  {gymConfig?.phone_number && (
                    <div className="flex items-center gap-1.5 text-xs text-gym-muted">
                      <Phone className="w-3.5 h-3.5 text-gym-primary" />
                      <span>{gymConfig.phone_number}</span>
                    </div>
                  )}
                  {gymConfig?.contact_email && (
                    <div className="flex items-center gap-1.5 text-xs text-gym-muted">
                      <Mail className="w-3.5 h-3.5 text-gym-primary" />
                      <span>{gymConfig.contact_email}</span>
                    </div>
                  )}
                </div>
              )}
              {metodosHabilitados.length > 0 ? (
                <div className="flex flex-col gap-1.5 mt-3">
                  {metodosHabilitados.map((m) => (
                    <div
                      key={m.payment_method}
                      className="flex flex-wrap items-center gap-x-2 gap-y-0.5 px-2.5 py-1.5 rounded-lg bg-gym-surface/60 border border-gym-border text-xs"
                    >
                      <span className="flex items-center gap-1 font-medium text-gym-text">
                        {m.payment_method === "efectivo" ? "💵" : m.payment_method === "bs" ? <FlagVe className="inline-block w-4 h-3" /> : "🟡"}
                        {metodoLabels[m.payment_method]}
                      </span>
                      <span className="text-gym-muted">·</span>
                      <span className="text-gym-muted">
                        {messages.configuracion.mensualidad}:{" "}
                        <span className="font-medium text-gym-text">
                          {m.amount_monthly > 0 ? formatCurrency(m.amount_monthly) : messages.common.gratis}
                        </span>
                      </span>
                      {m.amount_inscription > 0 && (
                        <>
                          <span className="text-gym-muted">·</span>
                          <span className="text-gym-muted">
                            {messages.configuracion.inscripcion}:{" "}
                            <span className="font-medium text-gym-success">{formatCurrency(m.amount_inscription)}</span>
                          </span>
                        </>
                      )}
                    </div>
                  ))}
                </div>
              ) : (
                <p className="mt-3 text-xs text-gym-muted">{messages.misPagos.metodosNoConfigurados}</p>
              )}
              {tasaBcv && tasaBcv > 0 && (
                <div className="mt-3 inline-flex flex-col rounded-xl border border-gym-primary/30 bg-gym-primary/10 px-3 py-1.5">
                  <span className="text-[10px] uppercase tracking-widest text-gym-primary font-medium">
                    {messages.bolivares.tasaBcvTitulo}
                  </span>
                  <span className="text-xl font-display font-bold text-gym-text">
                    {messages.tasas.tasaVigenteFormato.replace(
                      "{tasa}",
                      tasaBcv.toLocaleString("es-VE", { maximumFractionDigits: 4 })
                    )}
                  </span>
                </div>
              )}
              {morosidad && (
                <div className="mt-3">
                  <button
                    type="button"
                    onClick={() => setExpandedMoroso(true)}
                    className="inline-flex items-center gap-1.5 text-xs font-medium text-gym-danger hover:underline"
                  >
                    <AlertTriangle className="w-3.5 h-3.5" />
                    {messages.misPagos.tienesPendiente}
                  </button>
                  <div className="flex flex-col gap-0.5 mt-1">
                    {morosidad.porMetodo
                      .filter((d) => d.totalUsd > 0)
                      .map((d) => (
                        <span key={d.metodo} className="flex items-center gap-1.5 text-xs text-gym-muted">
                          {d.metodo === "efectivo" ? "💵" : d.metodo === "bs" ? <FlagVe className="inline-block w-4 h-3" /> : "🟡"}
                          <span className="font-medium text-gym-text">{metodoLabels[d.metodo as MetodoPago]}:</span>
                          <span className="text-gym-danger font-semibold">{formatCurrency(d.totalUsd)}</span>
                          {d.metodo === "bs" && tasaBcv && tasaBcv > 0 && (
                            <span className="text-gym-muted">
                              (≈ {Math.round(d.totalUsd * tasaBcv).toLocaleString("es-VE")} Bs)
                            </span>
                          )}
                        </span>
                      ))}
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* Mi Estado */}
          <Card className="neon-card overflow-hidden">
            <div className="absolute inset-0 bg-gradient-to-br from-gym-success/5 to-transparent pointer-events-none" />
            <CardHeader className="pb-2 relative">
              <CardTitle className="flex items-center gap-2 text-sm">
                <div className="w-7 h-7 rounded-lg bg-gym-success/15 flex items-center justify-center">
                  <CheckCircle className="w-4 h-4 text-gym-success" />
                </div>
                Mi Estado
              </CardTitle>
            </CardHeader>
            <CardContent className="relative space-y-2">
              <div className="flex items-center justify-between p-2.5 bg-gym-bg/60 rounded-xl">
                <span className="text-sm text-gym-muted">Inscripción</span>
                {profile?.inscription_paid ? (
                  <Badge variant="success">Pagada</Badge>
                ) : (
                  <Badge variant="warning">Pendiente</Badge>
                )}
              </div>
              {profile?.start_date && (
                <div className="flex items-center justify-between p-2.5 bg-gym-bg/60 rounded-xl">
                  <span className="text-sm text-gym-muted">Fecha de inicio</span>
                  <span className="text-sm text-gym-text">{formatDate(profile.start_date)}</span>
                </div>
              )}
              {montoPendiente > 0 && (
                <div className="flex items-center justify-between p-2.5 bg-gym-bg/60 rounded-xl border border-gym-warning/20">
                  <span className="text-sm text-gym-warning font-medium">Deuda</span>
                  <span className="text-sm font-semibold text-gym-warning">{formatCurrency(montoPendiente)}</span>
                </div>
              )}
            </CardContent>
          </Card>

          {/* Horarios, asistencia */}
          {miembros.length > 0 && (() => {
            const hourCounts: Record<string, number> = {};
            for (const m of miembros) {
              if (m.arrival_time && m.departure_time && m.arrival_time !== "--:--" && m.departure_time !== "--:--") {
                const startH = parseInt(m.arrival_time.split(":")[0], 10);
                const endH = parseInt(m.departure_time.split(":")[0], 10);
                if (!isNaN(startH) && !isNaN(endH)) {
                  for (let h = startH; h <= endH; h++) {
                    const key = `${String(h).padStart(2, "0")}:00`;
                    // eslint-disable-next-line security/detect-object-injection
                    hourCounts[key] = (hourCounts[key] || 0) + 1;
                  }
                }
              }
            }
            const hourEntries = Object.entries(hourCounts).sort((a, b) => a[0].localeCompare(b[0]));
            const maxHourCount = Math.max(...hourEntries.map((e) => e[1]), 1);
            if (hourEntries.length === 0) return null;
            return (
              <Card className="neon-card overflow-hidden">
                <div className="absolute inset-0 bg-gradient-to-br from-gym-primary/5 to-transparent pointer-events-none" />
                <CardHeader className="pb-2 relative">
                  <CardTitle className="flex items-center gap-2 text-sm">
                    <div className="w-7 h-7 rounded-lg bg-gym-primary/15 flex items-center justify-center">
                      <Clock className="w-4 h-4 text-gym-primary" />
                    </div>
                    Horarios, asistencia
                  </CardTitle>
                </CardHeader>
                <CardContent className="relative">
                  <div className="space-y-1.5">
                    {hourEntries.map(([hour, count]) => {
                      const pct = (count / maxHourCount) * 100;
                      const isTop = pct >= 80;
                      return (
                        <div key={hour} className="flex items-center gap-3">
                          <span className={`text-[11px] w-10 text-right font-mono ${isTop ? "text-gym-primary font-semibold" : "text-gym-muted"}`}>{hour}</span>
                          <div className="flex-1 h-4 bg-gym-bg/80 rounded-full overflow-hidden">
                            <div
                              className={`h-full rounded-full transition-all duration-700 ${isTop ? "bg-gradient-to-r from-gym-primary/80 to-gym-primary shadow-[0_0_8px_rgba(56,189,248,0.3)]" : "bg-gradient-to-r from-gym-primary/40 to-gym-primary/60"}`}
                              style={{ width: `${pct}%` }}
                            />
                          </div>
                          <span className={`text-[11px] w-5 text-right ${isTop ? "text-gym-primary font-semibold" : "text-gym-muted"}`}>{count}</span>
                        </div>
                      );
                    })}
                  </div>
                  <p className="text-[10px] text-gym-muted mt-3 text-center uppercase tracking-wide">Horarios más concurridos</p>
                </CardContent>
              </Card>
            );
          })()}

          {/* Resumen */}
          <div className="flex items-center justify-between mb-1">
            <span className="text-xs text-gym-muted font-medium uppercase tracking-wide">Resumen</span>
            <select
              id="home-anio"
              name="home_anio"
              value={homeAnioSeleccionado}
              onChange={(e) => setHomeAnioSeleccionado(Number(e.target.value))}
              className="text-xs bg-gym-bg border border-gym-border rounded-lg px-2 py-1 text-gym-text"
            >
              {anios.map(a => <option key={a} value={a}>{a}</option>)}
            </select>
          </div>

          {/* Pagos aprobados */}
          <div className="rounded-xl border border-gym-border bg-gym-surface p-4">
            <div className="flex items-center justify-between mb-2">
              <div className="flex items-center gap-2">
                <CheckCircle className="w-4 h-4 text-gym-success" />
                <span className="text-xs font-medium text-gym-muted uppercase tracking-wide">Pagos</span>
              </div>
              <span className="text-lg font-bold text-gym-success">{aprobadosHome.length}</span>
            </div>
            <div className="space-y-1.5">
              {aprobadosMensualidad.length > 0 && (
                <div className="flex items-center justify-between px-2 py-1.5 bg-gym-bg/60 rounded-lg">
                  <span className="text-xs text-gym-muted">Mensualidad ({aprobadosMensualidad.length})</span>
                  <span className="text-xs font-semibold text-gym-success">{formatCurrency(montoAprobadoMensualidad)}</span>
                </div>
              )}
              {aprobadosInscripcion.length > 0 && (
                <div className="flex items-center justify-between px-2 py-1.5 bg-gym-bg/60 rounded-lg">
                  <span className="text-xs text-gym-muted">Inscripción ({aprobadosInscripcion.length})</span>
                  <span className="text-xs font-semibold text-gym-success">{formatCurrency(montoAprobadoInscripcion)}</span>
                </div>
              )}
              {aprobadosHome.length === 0 && (
                <p className="text-xs text-gym-muted text-center py-1">Sin pagos aprobados este año</p>
              )}
            </div>
          </div>

          {/* Morosidad */}
          {morosidad && (
            <Card className="neon-card overflow-hidden border-gym-danger/40 shadow-[0_0_15px_rgba(239,68,68,0.15)]">
              <div className="absolute inset-0 bg-gradient-to-br from-gym-danger/5 to-transparent pointer-events-none" />
              <button
                type="button"
                onClick={() => setExpandedMoroso(!expandedMoroso)}
                className="w-full text-left"
              >
                <CardHeader className="pb-2 relative">
                  <CardTitle className="flex items-center justify-between text-sm">
                    <div className="flex items-center gap-2">
                      <div className="w-7 h-7 rounded-lg bg-gym-danger/15 flex items-center justify-center">
                        <AlertTriangle className="w-4 h-4 text-gym-danger" />
                      </div>
                      <span className="text-gym-danger font-semibold">Morosidad</span>
                      <Badge variant="danger" className="text-[10px]">{morosidad.mesesDeuda.length} mes(es)</Badge>
                    </div>
                    {expandedMoroso ? <ChevronDown className="w-4 h-4 text-gym-muted" /> : <ChevronRight className="w-4 h-4 text-gym-muted" />}
                  </CardTitle>
                  <div className="flex flex-col gap-0.5 mt-2">
                    {morosidad.porMetodo
                      .filter((d) => d.totalUsd > 0)
                      .map((d) => (
                        <div key={d.metodo} className="flex items-center justify-between gap-2 text-xs">
                          <span className="flex items-center gap-1.5 text-gym-muted">
                            {d.metodo === "efectivo" ? "💵" : d.metodo === "bs" ? <FlagVe className="inline-block w-4 h-3" /> : "🟡"}
                            <span className="font-medium text-gym-text">{metodoLabels[d.metodo as MetodoPago]}</span>
                          </span>
                          <span className="text-gym-danger font-semibold">
                            {formatCurrency(d.totalUsd)}
                            {d.metodo === "bs" && tasaBcv && tasaBcv > 0 && (
                              <span className="text-gym-muted font-normal">
                                {" "}(≈ {Math.round(d.totalUsd * tasaBcv).toLocaleString("es-VE")} Bs)
                              </span>
                            )}
                          </span>
                        </div>
                      ))}
                  </div>
                </CardHeader>
              </button>
              {expandedMoroso && (
                <CardContent className="relative">
                  <div className="space-y-2">
                    {morosidad.mesesDeuda.map((mes) => {
                      const metodoMes = (mes.metodoPago as MetodoPago | null);
                      const pendienteMes = metodoMes
                        ? pendienteUsd(mes, metodoMes, getMontoByMetodo(metodoMes, "mensual"))
                        : null;
                      return (
                        <div
                          key={`${mes.year_number}-${mes.month_number}`}
                          className="flex items-center justify-between gap-2 p-2.5 bg-gym-bg/60 rounded-xl"
                        >
                          <div className="flex items-center gap-2 min-w-0">
                            <div className="w-2 h-2 rounded-full bg-gym-danger shrink-0" />
                            <span className="text-sm text-gym-text">{getMonthName(mes.month_number)} {mes.year_number}</span>
                            {mes.porcentaje > 0 && (
                              <span className="text-[10px] text-gym-success font-semibold">
                                {messages.bolivares.pagadoPorcentaje.replace("{porcentaje}", String(mes.porcentaje))}
                              </span>
                            )}
                            <span className="text-[10px] text-gym-muted">— Mensualidad</span>
                          </div>
                          <span className="text-sm font-medium text-gym-text text-right">
                            {pendienteMes !== null
                              ? messages.bolivares.faltaPorPagar.replace("{monto}", formatCurrency(pendienteMes))
                              : messages.misPagos.faltaSegunMetodo}
                          </span>
                        </div>
                      );
                    })}
                    {morosidad.debeInscripcion && (
                      <div className="flex items-center justify-between gap-2 p-2.5 bg-gym-bg/60 rounded-xl border border-gym-danger/20">
                        <div className="flex items-center gap-2 min-w-0">
                          <div className="w-2 h-2 rounded-full bg-gym-danger shrink-0" />
                          <span className="text-sm text-gym-danger font-medium">Inscripción</span>
                          {morosidad.inscripcion.porcentaje > 0 && (
                            <span className="text-[10px] text-gym-success font-semibold">
                              {messages.bolivares.pagadoPorcentaje.replace("{porcentaje}", String(morosidad.inscripcion.porcentaje))}
                            </span>
                          )}
                        </div>
                        <span className="text-sm font-medium text-gym-danger text-right">
                          {morosidad.inscripcion.metodoPago
                            ? messages.bolivares.faltaPorPagar.replace(
                                "{monto}",
                                formatCurrency(
                                  pendienteUsd(
                                    morosidad.inscripcion,
                                    morosidad.inscripcion.metodoPago,
                                    getMontoByMetodo(morosidad.inscripcion.metodoPago as MetodoPago, "inscripcion")
                                  )
                                )
                              )
                            : messages.misPagos.faltaSegunMetodo}
                        </span>
                      </div>
                    )}
                  </div>
                </CardContent>
              )}
            </Card>
          )}

          {/* Pendientes */}
          {pendientesHome.length > 0 && (
            <div className="rounded-xl border border-gym-border bg-gym-surface p-4">
              <button type="button" onClick={() => setExpandedPendientes(!expandedPendientes)} className="w-full text-left">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <Clock className="w-4 h-4 text-gym-warning" />
                    <span className="text-xs font-medium text-gym-muted uppercase tracking-wide">Pendientes</span>
                    <Badge variant="warning" className="text-[10px]">{pendientesHome.length}</Badge>
                  </div>
                  <div className="flex items-center gap-2">
                    {totalPendientesHome > 0 && (
                      <span className="text-sm font-semibold text-gym-warning">{formatCurrency(totalPendientesHome)}</span>
                    )}
                    {expandedPendientes ? <ChevronDown className="w-4 h-4 text-gym-muted" /> : <ChevronRight className="w-4 h-4 text-gym-muted" />}
                  </div>
                </div>
              </button>
              {expandedPendientes && (
                <div className="mt-2 space-y-1.5">
                  {pendientesHome.flatMap(p => (p.detail || []).map(d => (
                    <div key={d.id} className="flex items-center justify-between p-2.5 bg-gym-bg/60 rounded-xl">
                      <div className="flex items-center gap-2">
                        <div className="w-2 h-2 rounded-full bg-gym-warning" />
                        <span className="text-sm text-gym-text">
                          {d.payment_type === "suspension"
                            ? `${getMonthName(d.month_number!)} ${d.year_number} — Solicitud de suspensión`
                            : d.payment_type === "inscripcion"
                              ? "Inscripción"
                              : `${getMonthName(d.month_number!)} ${d.year_number} — Mensualidad`}
                        </span>
                      </div>
                      <span className="text-sm font-medium text-gym-text">{formatCurrency(d.payment_amount)}</span>
                    </div>
                  )))}
                </div>
              )}
            </div>
          )}

          {/* Rechazados */}
          <div className="rounded-xl border border-gym-border bg-gym-surface p-4">
            <button type="button" onClick={() => setExpandedRechazados(!expandedRechazados)} className="w-full text-left">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <XCircle className="w-4 h-4 text-gym-danger" />
                  <span className="text-xs font-medium text-gym-muted uppercase tracking-wide">Rechazados</span>
                  {rechazadosHome.length > 0 && <Badge variant="danger" className="text-[10px]">{rechazadosHome.length}</Badge>}
                </div>
                <div className="flex items-center gap-2">
                  {totalRechazadosHome > 0 && (
                    <span className="text-sm font-semibold text-gym-danger">{formatCurrency(totalRechazadosHome)}</span>
                  )}
                  {expandedRechazados ? <ChevronDown className="w-4 h-4 text-gym-muted" /> : <ChevronRight className="w-4 h-4 text-gym-muted" />}
                </div>
              </div>
            </button>
            {expandedRechazados && (
              <div className="mt-2 space-y-1.5">
                {rechazadosHome.length === 0 && (
                  <p className="text-xs text-gym-muted py-2">Sin pagos rechazados</p>
                )}
                {rechazadosHome.flatMap(p => (p.detail || []).map(d => (
                  <div key={d.id} className="flex items-center justify-between p-2.5 bg-gym-bg/60 rounded-xl">
                    <div className="flex items-center gap-2">
                      <div className="w-2 h-2 rounded-full bg-gym-danger" />
                      <span className="text-sm text-gym-text">
                        {d.payment_type === "inscripcion"
                          ? "Inscripción"
                          : `${getMonthName(d.month_number!)} ${d.year_number} — Mensualidad`}
                      </span>
                    </div>
                    <span className="text-sm font-medium text-gym-text">{formatCurrency(d.payment_amount)}</span>
                  </div>
                )))}
              </div>
            )}
          </div>

          {/* Suspendidos */}
          <div className="rounded-xl border border-gym-border bg-gym-surface p-4">
            <button type="button" onClick={() => setExpandedSuspendidos(!expandedSuspension)} className="w-full text-left">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <AlertTriangle className="w-4 h-4 text-gym-warning" />
                  <span className="text-xs font-medium text-gym-muted uppercase tracking-wide">Suspensiones</span>
                  {suspensionHome.length > 0 && <Badge variant="warning" className="text-[10px]">{suspensionHome.length}</Badge>}
                </div>
                <div className="flex items-center gap-2">
                  {totalSuspensionHome > 0 && (
                    <span className="text-sm font-semibold text-gym-warning">{formatCurrency(totalSuspensionHome)}</span>
                  )}
                  {expandedSuspension ? <ChevronDown className="w-4 h-4 text-gym-muted" /> : <ChevronRight className="w-4 h-4 text-gym-muted" />}
                </div>
              </div>
            </button>
            {expandedSuspension && (
              <div className="mt-2 space-y-1.5">
                {suspensionHome.length === 0 && (
                  <p className="text-xs text-gym-muted py-2">Sin pagos de suspensión</p>
                )}
                {suspensionHome.flatMap(p => (p.detail || []).map(d => (
                  <div key={d.id} className="flex items-center justify-between p-2.5 bg-gym-bg/60 rounded-xl">
                    <div className="flex items-center gap-2">
                      <div className="w-2 h-2 rounded-full bg-gym-warning" />
                      <span className="text-sm text-gym-text">
                        {d.payment_type === "suspension"
                          ? `${getMonthName(d.month_number!)} ${d.year_number} — Solicitud de suspensión`
                          : d.payment_type === "inscripcion"
                            ? "Inscripción"
                            : `${getMonthName(d.month_number!)} ${d.year_number} — Mensualidad`}
                      </span>
                    </div>
                    <span className="text-sm font-medium text-gym-text">{formatCurrency(d.payment_amount)}</span>
                  </div>
                )))}
              </div>
            )}
          </div>

          {/* Detalle de Pagos */}
          {pagosHomeSorted.length > 0 && (
            <Card className="neon-card overflow-hidden">
              <div className="absolute inset-0 bg-gradient-to-br from-gym-primary/5 to-transparent pointer-events-none" />
              <button
                type="button"
                onClick={() => setExpandedPendientes(!expandedPendientes)}
                className="w-full text-left"
              >
                <CardHeader className="pb-2 relative">
                  <CardTitle className="flex items-center justify-between text-sm">
                    <div className="flex items-center gap-2">
                      <div className="w-7 h-7 rounded-lg bg-gym-primary/15 flex items-center justify-center">
                        <FileText className="w-4 h-4 text-gym-primary" />
                      </div>
                      <span>Detalle de Pagos</span>
                      <Badge variant="secondary" className="text-[10px]">{pagosHomeSorted.length}</Badge>
                    </div>
                    <div className="flex items-center gap-2">
                      {expandedPendientes ? <ChevronDown className="w-4 h-4 text-gym-muted" /> : <ChevronRight className="w-4 h-4 text-gym-muted" />}
                    </div>
                  </CardTitle>
                </CardHeader>
              </button>
              {expandedPendientes && (
                <CardContent className="relative">
                  <div className="space-y-2">
                    {pagosHomeSorted.map(p => (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() => { setSelectedPago(p as Payment); setBolivaresSel(null); setUrlImagenSel(null); setImagenExpandida(false); setModalOpen(true); }}
                        className="w-full text-left p-2.5 bg-gym-bg/60 rounded-xl hover:bg-gym-bg transition-colors"
                      >
                        <div className="flex items-center justify-between">
                          <span className="text-sm font-bold text-white">{getPagoLabel(p)}</span>
                          <Badge variant={p.status === "aprobado" ? "success" : p.status === "pendiente" ? "warning" : "secondary"} className="text-[10px]">
                            {p.status === "aprobado" ? "Aprobado" : p.status === "pendiente" ? "Pendiente" : "Rechazado"}
                          </Badge>
                        </div>
                        <div className="flex items-center gap-2 text-[11px] text-gym-muted mt-1">
                          <span>{getTotalMonto(p) > 0 ? formatCurrency(getTotalMonto(p)) : "0.00"}</span>
                          <span>·</span>
                          <span className="text-gym-primary/80">{getPagoMesesInfo(p)}</span>
                          {p.bill_code && (
                            <>
                              <span>·</span>
                              <span className="font-mono text-gym-secondary">{p.bill_code}</span>
                            </>
                          )}
                        </div>
                      </button>
                    ))}
                  </div>
                </CardContent>
              )}
            </Card>
          )}
        </div>
      )}

      {/* Payment form + pagos - super admin always, miembro only on pagos tab */}
      {(isSuperAdmin || activeTab === "pagos") && (
        <>
      {/* Payment form */}
      {showForm && (
        <Card className="neon-card relative z-10">
          <CardHeader className="pb-3">
            <CardTitle className="flex items-center gap-2 text-base">
              <Plus className="w-5 h-5 text-gym-primary" />
              {miembroSeleccionado ? `Pago para ${miembroSeleccionado.full_name}` : "Guardar pago"}
              {isAdmin && <Badge variant="success" className="text-[10px] ml-1">Auto-aprobado</Badge>}
            </CardTitle>
          </CardHeader>
          <CardContent>
            {membresiaLibre ? (
              <div className="text-center py-6">
                <Gift className="w-12 h-12 text-gym-secondary mx-auto mb-3" />
                <p className="font-medium text-gym-text">Membresía Libre</p>
                <p className="text-sm text-gym-muted">No tienes cargo mensual</p>
              </div>
            ) : (
              <form id="pago-form" onSubmit={handleSubmitPago} className="space-y-4">
                {/* Concepto de pago */}
                <div>
                  <p className="text-sm font-medium text-gym-muted mb-2 block">Concepto de pago</p>
                  <div className="space-y-2">
                    {showInscriptionCheckbox && (
                      <label className="flex items-center gap-3 p-3 bg-gym-bg rounded-xl cursor-pointer hover:bg-gym-surface transition-colors">
                        <input
                          type="checkbox"
                          checked={formData.pagar_inscripcion}
                          onChange={(e) => setFormData({ ...formData, pagar_inscripcion: e.target.checked, solicitar_suspension: false })}
                          className="w-5 h-5 rounded border-gym-border text-gym-primary focus:ring-gym-primary"
                        />
                        <div className="flex-1 min-w-0">
                          <p className="font-medium text-gym-text">Inscripción</p>
                          {inscripcionParcial ? (
                            <div className="mt-1 space-y-1">
                              <div className="h-1.5 w-full max-w-[160px] rounded-full bg-gym-border/50 overflow-hidden">
                                <div
                                  className="h-full bg-gym-success rounded-full"
                                  style={{ width: `${inscripcionCobertura?.porcentaje ?? 0}%` }}
                                />
                              </div>
                              <p className="text-[11px] font-semibold text-gym-success flex items-center gap-1 flex-wrap">
                                {messages.bolivares.pagadoPorcentaje.replace(
                                  "{porcentaje}",
                                  String(inscripcionCobertura?.porcentaje ?? 0)
                                )}
                                <span className="text-gym-muted font-normal">·</span>
                                {messages.bolivares.faltaPorPagar.replace(
                                  "{monto}",
                                  formatCurrency(inscripcionFalta)
                                )}
                                <span className="text-gym-muted font-normal">·</span>
                                {inscripcionCobertura?.metodoPago === "efectivo" ? (
                                  "💵"
                                ) : inscripcionCobertura?.metodoPago === "bs" ? (
                                  <FlagVe className="inline-block w-3 h-2" />
                                ) : (
                                  "🟡"
                                )}
                              </p>
                            </div>
                          ) : (
                            <p className="text-xs text-gym-muted">
                              {formatCurrency(getMontoByMetodo(formData.metodo_pago, "inscripcion"))}
                            </p>
                          )}
                        </div>
                        <Badge variant="warning">Pendiente</Badge>
                      </label>
                    )}
                    <label className="flex items-center gap-3 p-3 bg-gym-bg rounded-xl cursor-pointer hover:bg-gym-surface transition-colors">
                      <input
                        type="checkbox"
                        checked={formData.pagar_mensualidad}
                        onChange={(e) => setFormData({ ...formData, pagar_mensualidad: e.target.checked, solicitar_suspension: false })}
                        className="w-5 h-5 rounded border-gym-border text-gym-primary focus:ring-gym-primary"
                      />
                      <div className="flex-1">
                        <p className="font-medium text-gym-text">Mensualidad</p>
                        <p className="text-xs text-gym-muted">{formatCurrency(getMontoByMetodo(formData.metodo_pago, "mensual"))} × {formData.meses.length} mes(es)</p>
                      </div>
                      <Badge variant="primary">{formData.meses.length} meses</Badge>
                    </label>
                    {mesesParaSuspender.length > 0 && (
                      <label className="flex items-center gap-3 p-3 bg-gym-bg rounded-xl cursor-pointer hover:bg-gym-surface transition-colors">
                        <input
                          type="checkbox"
                          checked={formData.solicitar_suspension}
                          onChange={(e) => setFormData({ ...formData, solicitar_suspension: e.target.checked, pagar_inscripcion: false, pagar_mensualidad: false })}
                          className="w-5 h-5 rounded border-gym-border text-gym-primary focus:ring-gym-primary"
                        />
                        <div className="flex-1">
                          <p className="font-medium text-gym-text">{isSuperAdmin ? messages.misPagos.suspenderMes : messages.misPagos.solicitarSuspension}</p>
                          <p className="text-xs text-gym-muted">{messages.misPagos.suspensionDescripcion}</p>
                        </div>
                        <Badge variant="warning">?</Badge>
                      </label>
                    )}
                  </div>
                  {submitted && !formData.pagar_inscripcion && !formData.pagar_mensualidad && !formData.solicitar_suspension && (
                    <div ref={msgConceptoRef} className="flex items-center gap-2 mt-3 p-3 bg-gym-warning/10 border border-gym-warning/30 rounded-xl">
                      <AlertTriangle className="w-4 h-4 text-gym-warning flex-shrink-0" />
                      <p className="text-sm text-gym-warning">Debe seleccionar un concepto de pago</p>
                    </div>
                  )}
                </div>

                {/* Months selector */}
                {(formData.pagar_mensualidad || formData.solicitar_suspension) && (
                  <div>
                    {fechaInicioMiembro && (
                      <div className="flex items-center gap-2 mb-2 p-2 bg-gym-surface/50 rounded-lg">
                        <Calendar className="w-3.5 h-3.5 text-gym-muted" />
                        <span className="text-xs text-gym-muted">Fecha de inicio: <span className="font-medium text-gym-text">{formatDate(fechaInicioMiembro)}</span></span>
                      </div>
                    )}
                    <div className="flex items-center justify-between mb-3">
                      <p className="text-sm font-medium text-gym-muted">Meses a pagar</p>
                      {!loadingPendientes && (formData.solicitar_suspension ? mesesParaSuspender : mesesDisponiblesParaPagar).length > 0 && (
                        <Button type="button" variant="ghost" size="sm" onClick={() => {
                          const lista = formData.solicitar_suspension ? mesesParaSuspender : mesesDisponiblesParaPagar;
                          setFormData(prev => ({ ...prev, meses: [...lista], pagar_mensualidad: !formData.solicitar_suspension }));
                        }}>Seleccionar todos</Button>
                      )}
                    </div>
                    {loadingPendientes ? (
                      <div className="flex items-center justify-center py-8 bg-gym-bg rounded-xl">
                        <div className="animate-spin w-6 h-6 border-2 border-gym-primary border-t-transparent rounded-full" />
                        <span className="ml-2 text-sm text-gym-muted">Cargando meses pendientes...</span>
                      </div>
                    ) : (formData.solicitar_suspension ? mesesParaSuspender : mesesDisponiblesParaPagar).length === 0 ? (
                      <div className="text-center py-8 bg-gym-bg rounded-xl">
                        <CheckCircle className="w-12 h-12 text-gym-success mx-auto mb-2 animate-pulse-glow" />
                        <p className="text-gym-muted font-medium">Sin deuda mensual</p>
                        <p className="text-xs text-gym-muted mt-1">Todos los meses están al día</p>
                      </div>
                    ) : (
                      <div className="grid grid-cols-3 sm:grid-cols-4 gap-2">
                        {(formData.solicitar_suspension ? mesesParaSuspender : mesesDisponiblesParaPagar).map((mes) => {
                          const { month_number, year_number } = mes;
                          const seleccionado = formData.meses.some(m => m.month_number === month_number && m.year_number === year_number);
                          const pct = formData.solicitar_suspension ? 0 : Math.min(100, mes.porcentaje);
                          const pendienteMes = pct > 0
                            ? pendienteUsd(mes, formData.metodo_pago, getMontoByMetodo(formData.metodo_pago, "mensual"))
                            : 0;
                          return (
                            <button
                              key={`${year_number}-${month_number}`}
                              type="button"
                              onClick={() => toggleMonth(month_number, year_number)}
                              className={`p-2 rounded-xl text-sm font-medium transition-all ${
                                seleccionado
                                  ? "bg-gym-primary text-gym-bg glow-primary"
                                  : "bg-gym-bg text-gym-muted border border-gym-border hover:border-gym-primary hover:shadow-[0_0_10px_rgba(56,189,248,0.2)]"
                              }`}
                            >
                              <div className="text-center">
                                <div className="font-semibold">{getMonthName(month_number).slice(0, 3)}</div>
                                <div className="text-xs opacity-75">{year_number}</div>
                                {mes.metodoPago && (
                                  <div
                                    className="text-[10px] font-semibold leading-none"
                                    title={metodoLabels[mes.metodoPago as MetodoPago] ?? mes.metodoPago}
                                  >
                                    {mes.metodoPago === "efectivo"
                                      ? "💵"
                                      : mes.metodoPago === "bs"
                                        ? <FlagVe className="inline-block w-3 h-2" />
                                        : "🟡"}
                                  </div>
                                )}
                                {pct > 0 && (
                                  <div className="mt-1">
                                    <div className={`h-1.5 w-full rounded-full overflow-hidden ${seleccionado ? "bg-black/20" : "bg-gym-border/50"}`}>
                                      <div className="h-full bg-gym-success rounded-full" style={{ width: `${pct}%` }} />
                                    </div>
                                    <div className="text-[10px] font-semibold text-gym-success">
                                      {messages.bolivares.pagadoPorcentaje.replace("{porcentaje}", String(pct))}
                                    </div>
                                    {pendienteMes > 0 && (
                                      <div className="text-[10px] opacity-80">
                                        {messages.bolivares.pendienteMonto.replace("{monto}", formatCurrency(pendienteMes))}
                                      </div>
                                    )}
                                  </div>
                                )}
                              </div>
                            </button>
                          );
                        })}
                      </div>
                    )}
                    <p className="text-xs text-gym-muted mt-2">{formData.meses.length} mes(es) seleccionados</p>
                    {submitted && formData.meses.length === 0 && (formData.solicitar_suspension ? mesesParaSuspender : mesesDisponiblesParaPagar).length > 0 && (
                      <div ref={msgMesesRef} className="flex items-center gap-2 mt-3 p-3 bg-gym-warning/10 border border-gym-warning/30 rounded-xl">
                        <AlertTriangle className="w-4 h-4 text-gym-warning flex-shrink-0" />
                        <p className="text-sm text-gym-warning">Debe seleccionar mes(es) a pagar</p>
                      </div>
                    )}
                  </div>
                )}

                {/* Payment method */}
                {!formData.solicitar_suspension && metodosHabilitados.length > 0 && (
                  <div>
                    <p className="block text-sm font-medium text-gym-muted mb-2">{messages.misPagos.metodoPago}</p>
                    <div className="flex gap-2">
                      {metodosOrdenados.map(m => (
                        <button
                          key={m.payment_method}
                          type="button"
                          onClick={() => setFormData({ ...formData, metodo_pago: m.payment_method })}
                          className={`flex-1 p-2 rounded-xl text-sm font-medium transition-all ${
                            formData.metodo_pago === m.payment_method
                              ? "bg-gym-primary text-white"
                              : "bg-gym-primary/25 text-white/70 border border-gym-primary/25 hover:bg-gym-primary/40"
                          }`}
                        >
                          {m.payment_method === "efectivo" ? `💵 ${messages.metodoPago.efectivo}` : m.payment_method === "bs" ? <><FlagVe className="mr-1 w-4 h-3" /> {messages.metodoPago.bs}</> : `🟡 ${messages.metodoPago.binance}`}
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {!formData.solicitar_suspension && metodosHabilitados.length === 0 && (
                  <div className="flex items-center gap-2 p-3 bg-gym-warning/10 border border-gym-warning/30 rounded-xl">
                    <AlertTriangle className="w-4 h-4 text-gym-warning flex-shrink-0" />
                    <p className="text-sm text-gym-warning">{messages.misPagos.sinMetodosPago}</p>
                  </div>
                )}

                {/* Monto a pagar (obligatorio; en Bs se convierte a USD con la tasa) */}
                {!formData.solicitar_suspension && (
                  <div className="space-y-2">
                    <label htmlFor="monto-pago" className="block text-sm font-medium text-gym-muted">
                      {formData.metodo_pago === "bs"
                        ? messages.bolivares.montoPagarBs
                        : messages.bolivares.montoPagarUsd}{" "}
                      *
                    </label>
                    {formData.metodo_pago === "bs" ? (
                      <div>
                        <input
                          id="monto-pago"
                          name="amount_bs"
                          type="text"
                          inputMode="decimal"
                          placeholder={placeholderMonto}
                          value={formData.amount_bs}
                          onChange={(e) => setFormData({ ...formData, amount_bs: e.target.value })}
                          className="w-full px-4 py-2.5 bg-gym-bg border border-gym-border rounded-xl text-gym-text text-sm focus:outline-none focus:ring-2 focus:ring-gym-primary"
                        />
                        {tasaBcv && parseNumero(formData.amount_bs) > 0 && (
                          <p className="text-xs text-gym-muted mt-1">
                            {messages.bolivares.montoUsdEquiv}:{" "}
                            <span className="text-gym-text font-medium">
                              {formatCurrency(parseNumero(formData.amount_bs) / tasaBcv)}
                            </span>
                            {" · "}
                            {messages.bolivares.tasaBcvLabel}: 1 USD = {tasaBcv} Bs
                          </p>
                        )}
                      </div>
                    ) : (
                      <input
                        id="monto-pago"
                        name="monto_usd"
                        type="text"
                        inputMode="decimal"
                        placeholder={placeholderMonto}
                        value={formData.monto_usd}
                        onChange={(e) => setFormData({ ...formData, monto_usd: e.target.value })}
                        className="w-full px-4 py-2.5 bg-gym-bg border border-gym-border rounded-xl text-gym-text text-sm focus:outline-none focus:ring-2 focus:ring-gym-primary"
                      />
                    )}

                    {deudaSeleccionada > 0 && (
                      <div className="flex items-center justify-between text-xs text-gym-muted">
                        <span>{messages.bolivares.deudaSeleccionada}</span>
                        <span className="font-medium text-gym-text">
                          {formatCurrency(deudaSeleccionada)}
                          {deudaSeleccionadaBs && (
                            <span className="text-gym-muted font-normal">
                              {" "}({messages.bolivares.equivBs.replace("{monto}", `${deudaSeleccionadaBs} Bs`)})
                            </span>
                          )}
                        </span>
                      </div>
                    )}

                    {hayExcedente && (
                      <div className="flex items-center gap-2 p-2 bg-gym-warning/10 border border-gym-warning/30 rounded-lg">
                        <AlertTriangle className="w-4 h-4 text-gym-warning flex-shrink-0" />
                        <p className="text-xs text-gym-warning">
                          {messages.bolivares.excedenteMonto.replace("{monto}", formatCurrency(excedente))}
                        </p>
                      </div>
                    )}

                    {mostrarVuelto && (
                      <label className="flex items-center gap-2 text-sm text-gym-muted cursor-pointer">
                        <input
                          type="checkbox"
                          checked={formData.necesita_vuelto}
                          onChange={(e) => setFormData({ ...formData, necesita_vuelto: e.target.checked })}
                          className="w-4 h-4 rounded border-gym-border text-gym-primary focus:ring-gym-primary"
                        />
                        {messages.bolivares.necesitaVuelto} ({messages.bolivares.vueltoLabel}: {formatCurrency(excedente)})
                      </label>
                    )}
                  </div>
                )}

                {/* Bill code for cash */}
                {!formData.solicitar_suspension && formData.metodo_pago === "efectivo" && (
                  <div>
                    <label htmlFor="codigo-billete" className="block text-sm font-medium text-gym-muted mb-2">
                      <FileText className="w-4 h-4 inline mr-1" /> Código(s) del billete
                    </label>
                    <input
                      id="codigo-billete"
                      name="codigo_billete"
                      placeholder="Ej: A1B2C, D3E4F"
                      value={formData.codigo_billete}
                      onChange={(e) => setFormData({ ...formData, codigo_billete: e.target.value.toUpperCase() })}
                      className="w-full px-4 py-2.5 bg-gym-bg border border-gym-border rounded-xl text-gym-text text-sm focus:outline-none focus:ring-2 focus:ring-gym-primary"
                    />
                  </div>
                )}

                {/* Campos BS: monto en bolívares + banco + referencia (modal OCR prellena) */}
                {!formData.solicitar_suspension && formData.metodo_pago === "bs" && (
                  <div className="p-3 bg-gym-bg rounded-xl border border-gym-border space-y-3">
                    <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
                      <p className="text-sm font-medium text-gym-muted">{messages.bolivares.datosBs}</p>
                      <div className="grid grid-cols-2 sm:flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => setShowLecturaImagen(true)}
                          title={messages.bolivares.lecturaImagen.modalTitulo}
                          aria-label={messages.bolivares.lecturaImagen.modalTitulo}
                          className="inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-gym-text bg-gym-surface border border-gym-border rounded-lg hover:border-gym-primary hover:text-gym-primary transition-colors"
                        >
                          <Upload className="w-4 h-4 flex-shrink-0" />
                          <span className="truncate">{messages.bolivares.lecturaImagen.boton}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => setShowDatosBancarios(true)}
                          title={messages.bolivares.datosPago.titulo}
                          aria-label={messages.bolivares.datosPago.titulo}
                          className="inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-gym-primary bg-gym-primary/10 border border-gym-primary/30 rounded-lg hover:bg-gym-primary/20 transition-colors"
                        >
                          <Landmark className="w-4 h-4 flex-shrink-0" />
                          <span className="truncate">{messages.bolivares.datosPago.titulo}</span>
                        </button>
                      </div>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label htmlFor="bank-bs" className="block text-xs font-medium text-gym-muted mb-1">
                          {messages.bolivares.bancoEmisor} <span className="text-gym-danger">*</span>
                        </label>
                        <BancoInput
                          id="bank-bs"
                          value={formData.bank}
                          onChange={(banco) => setFormData({ ...formData, bank: banco })}
                          placeholder="Ej: Banco de Venezuela"
                        />
                      </div>
                      <div>
                        <label htmlFor="ref-bs" className="block text-xs font-medium text-gym-muted mb-1">
                          {messages.bolivares.referenciaMinimo} <span className="text-gym-danger">*</span>
                        </label>
                        <input
                          id="ref-bs"
                          name="reference_number"
                          type="text"
                          inputMode="numeric"
                          placeholder="Ej: 0012345678"
                          value={formData.reference_number}
                          onChange={(e) => setFormData({ ...formData, reference_number: e.target.value.replace(/\D/g, "") })}
                          className="w-full px-4 py-2.5 bg-gym-surface border border-gym-border rounded-xl text-gym-text text-sm font-mono focus:outline-none focus:ring-2 focus:ring-gym-primary"
                        />
                      </div>
                    </div>
                    <p className="text-[11px] text-gym-muted">{messages.bolivares.prefillEditable}</p>
                    {comprobante && (
                      <ComprobanteInput
                        file={comprobante}
                        onSelect={setComprobante}
                        label={messages.bolivares.comprobanteLabel}
                        textoVacio={messages.bolivares.adjuntarImagenPdf}
                      />
                    )}
                  </div>
                )}

                {/* Date */}
                {!formData.solicitar_suspension && (
                  <div>
                    <label htmlFor="fecha-pago" className="block text-sm font-medium text-gym-muted mb-2">
                      <Calendar className="w-4 h-4 inline mr-1" /> Fecha de pago
                    </label>
                    <input
                      id="fecha-pago"
                      name="fecha_pago"
                      type="date"
                      value={formData.fecha_pago}
                      onChange={(e) => setFormData({ ...formData, fecha_pago: e.target.value })}
                      className="w-full px-4 py-2.5 bg-gym-bg border border-gym-border rounded-xl text-gym-text text-sm focus:outline-none focus:ring-2 focus:ring-gym-primary"
                    />
                  </div>
                )}

                {/* Notes */}
                <div>
                  <label htmlFor="notas" className="block text-sm font-medium text-gym-muted mb-2">Notas (opcional)</label>
                  <textarea
                    id="notas"
                    name="notas"
                    placeholder="Algún comentario..."
                    value={formData.notas}
                    onChange={(e) => setFormData({ ...formData, notas: e.target.value })}
                    className="w-full px-4 py-2.5 bg-gym-bg border border-gym-border rounded-xl text-gym-text text-sm focus:outline-none focus:ring-2 focus:ring-gym-primary resize-none h-16"
                  />
                </div>

                {/* Total */}
                {!formData.solicitar_suspension && (
                  <div className="p-4 bg-gym-bg rounded-xl neon-border space-y-1">
                    <div className="flex items-center justify-between">
                      <span className="text-gym-muted">{messages.bolivares.deudaSeleccionada}:</span>
                      <span className="text-sm font-medium text-gym-text text-right">
                        {formatCurrency(deudaSeleccionada)}
                        {deudaSeleccionadaBs && (
                          <span className="text-gym-muted font-normal">
                            {" "}({messages.bolivares.equivBs.replace("{monto}", `${deudaSeleccionadaBs} Bs`)})
                          </span>
                        )}
                      </span>
                    </div>
                    <div className="flex items-center justify-between">
                      <span className="text-gym-muted">{messages.bolivares.montoAplicado}:</span>
                      <span className="text-2xl font-bold text-gym-text neon-text">
                        {formatCurrency(reparto.aplicados.reduce((total, aplicado) => total + aplicado, 0))}
                      </span>
                    </div>
                  </div>
                )}

                {formData.solicitar_suspension && (
                  <div className="p-4 bg-gym-warning/10 border border-gym-warning/30 rounded-xl">
                    <p className="text-sm text-gym-warning">{messages.misPagos.seleccionarMesesSuspender}</p>
                  </div>
                )}

                <div className="flex gap-2">
                  <Button type="button" variant="secondary" className="flex-1" onClick={() => {
                    setFormData(formDataInicial());
                    setSubmitted(false);
                  }}>
                    Cancelar
                  </Button>
                  <Button
                    type="submit"
                    className="flex-1"
                    loading={savingPago}
                  >
                    <Save className="w-4 h-4 mr-1" />
                    {formData.solicitar_suspension ? messages.misPagos.enviarSolicitud : "Guardar"}
                  </Button>
                </div>
              </form>
            )}
          </CardContent>
        </Card>
      )}

      {!showForm && !isSuperAdmin && (
        <div className="hidden sm:flex justify-end">
          <Button onClick={() => setShowForm(true)}>
            <Plus className="w-4 h-4 mr-1" /> Nuevo pago
          </Button>
        </div>
      )}

      {/* Payment list */}
      <Card className="neon-card">
        <button
          type="button"
          onClick={() => setShowPagosRealizados(!showPagosRealizados)}
          className="w-full"
        >
          <CardHeader className="pb-2 cursor-pointer">
            <CardTitle className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <CreditCard className="w-5 h-5 text-gym-primary" />
                Pagos Realizados
                {aniosPagos.length > 1 && (
                  <select
                    id="anio-pagos-realizados"
                    name="anio-pagos"
                    value={anioPagos}
                    onChange={(e) => { e.stopPropagation(); setAnioPagos(Number(e.target.value)); }}
                    onClick={(e) => e.stopPropagation()}
                    className="px-2 py-0.5 bg-gym-surface border border-gym-border rounded-lg text-gym-text text-xs focus:outline-none focus:ring-1 focus:ring-gym-primary"
                  >
                    {aniosPagos.map(a => (
                      <option key={a} value={a}>{a}</option>
                    ))}
                  </select>
                )}
              </div>
              <div className="flex items-center gap-2">
                <span className="text-sm font-normal text-gym-muted">{pagosFiltrados.length} pago(s)</span>
                {showPagosRealizados ? (
                  <ChevronDown className="w-4 h-4 text-gym-muted" />
                ) : (
                  <ChevronRight className="w-4 h-4 text-gym-muted" />
                )}
              </div>
            </CardTitle>
          </CardHeader>
        </button>
        {showPagosRealizados && (
        <CardContent>
          {pagos.length === 0 ? (
            <div className="text-center py-12">
              <CreditCard className="w-12 h-12 text-gym-muted mx-auto mb-3" />
              <p className="text-gym-muted">No hay pagos registrados</p>
            </div>
          ) : (
            <div className="max-h-[60vh] overflow-y-auto space-y-2 pr-1">
              {pagosFiltrados.length === 0 ? (
                <p className="text-center text-gym-muted py-6">Sin pagos para el año seleccionado</p>
              ) : pagosFiltrados.map(pago => (
                <div key={pago.id} className="p-3 bg-gym-bg rounded-xl hover:bg-gym-surface transition-colors">
                  <div className="flex items-center justify-between">
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="text-base font-bold text-white truncate">
                          {getPagoLabel(pago)}
                        </span>
                        <Badge
                          variant={pago.status === "aprobado" ? "success" : pago.status === "rechazado" ? "danger" : "warning"}
                          className="text-[10px] px-1.5 py-0 flex-shrink-0"
                        >
                          {pago.status === "aprobado" ? "Aprobado" : pago.status === "rechazado" ? "Rechazado" : "Pendiente"}
                        </Badge>
                      </div>
                      <div className="flex items-center gap-2 text-[11px] text-gym-muted mt-1">
                        <span className="font-medium">
                          {(pago.detail?.reduce((s, d) => s + d.payment_amount, 0) || 0) > 0
                            ? formatCurrency(pago.detail?.reduce((s, d) => s + d.payment_amount, 0) || 0)
                            : "0.00"}
                        </span>
                        <span>·</span>
                        <span className="text-gym-primary/80">{getPagoMesesInfo(pago)}</span>
                        {pago.bill_code && (
                          <>
                            <span>·</span>
                            <span className="font-mono text-gym-secondary">{pago.bill_code}</span>
                          </>
                        )}
                      </div>
                    </div>
                    <button
                      onClick={() => { setSelectedPago(pago as Payment); setBolivaresSel(null); setUrlImagenSel(null); setImagenExpandida(false); setModalOpen(true); }}
                      className="p-2 text-gym-primary hover:bg-gym-primary/10 rounded-lg transition-colors flex-shrink-0"
                      title="Ver detalle"
                    >
                      <Eye className="w-4 h-4" />
                    </button>
                    {pago.status === "pendiente" && !isSuperAdmin && (
                      <button
                        onClick={() => void notificarAdmin(pago.id)}
                        disabled={notificando === pago.id || notificados.has(pago.id)}
                        title={notificados.has(pago.id) ? messages.eventosPago.notificado : messages.eventosPago.notificarAdmin}
                        className={
                          notificados.has(pago.id)
                            ? "p-2 text-gym-success rounded-lg transition-colors disabled:opacity-60 flex-shrink-0"
                            : "p-2 text-gym-primary hover:bg-gym-primary/10 rounded-lg transition-colors disabled:opacity-60 flex-shrink-0"
                        }
                      >
                        {notificando === pago.id ? (
                          <div className="w-4 h-4 border-2 border-gym-primary border-t-transparent rounded-full animate-spin" />
                        ) : notificados.has(pago.id) ? (
                          <CheckCircle className="w-4 h-4" />
                        ) : (
                          <BellRing className="w-4 h-4" />
                        )}
                      </button>
                    )}
                    {esUltimoRegistro(pago) && (isSuperAdmin || pago.status === "pendiente") && (
                      <button
                        onClick={() => handleDelete(pago)}
                        disabled={deleting === pago.id}
                        className="p-1.5 text-gym-danger hover:bg-gym-danger/10 rounded-lg transition-colors disabled:opacity-50 flex-shrink-0"
                      >
                        {deleting === pago.id ? (
                          <div className="w-4 h-4 border-2 border-gym-danger border-t-transparent rounded-full animate-spin" />
                        ) : (
                          <Trash2 className="w-4 h-4" />
                        )}
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </CardContent>
        )}
      </Card>

      {/* Totals */}
      {pagosFiltrados.length > 0 && (
        <Card className="neon-card">
          <CardContent className="p-4 space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-sm text-gym-muted flex items-center gap-2">
                <CheckCircle className="w-4 h-4 text-gym-success" /> Aprobado
              </span>
              <span className="text-sm font-semibold text-gym-success">{formatCurrency(montoAprobado)}</span>
            </div>
            {montoPendiente > 0 && (
              <div className="flex items-center justify-between">
                <span className="text-sm text-gym-muted flex items-center gap-2">
                  <Clock className="w-4 h-4 text-gym-warning" /> Pendiente
                </span>
                <span className="text-sm font-semibold text-gym-warning">{formatCurrency(montoPendiente)}</span>
              </div>
            )}
            <div className="pt-2 border-t border-gym-border">
              <div className="flex items-center justify-between">
                <span className="text-sm font-medium text-gym-text">Total</span>
                <span className="text-lg font-bold text-gym-text neon-text">{formatCurrency(montoAprobado + montoPendiente)}</span>
              </div>
            </div>
          </CardContent>
        </Card>
      )}

      {/* Datos bancarios para pagar en Bs */}
      <Modal
        isOpen={showDatosBancarios}
        onClose={() => setShowDatosBancarios(false)}
        title={messages.bolivares.datosPago.titulo}
      >
        <div className="p-4">
          <DatosPagoBs info={gymConfig?.bs_bank_info} />
        </div>
      </Modal>

      {/* Modal de lectura inteligente de comprobante en Bs */}
      <ModalLecturaComprobante
        isOpen={showLecturaImagen}
        onClose={() => setShowLecturaImagen(false)}
        onApply={(datos, file) => {
          if (file) setComprobante(file);
          setFormData((prev) => ({
            ...prev,
            amount_bs: datos.amount_bs > 0 ? String(datos.amount_bs) : prev.amount_bs,
            bank: datos.bank || prev.bank,
            reference_number: (datos.reference_number || prev.reference_number).replace(/\D/g, ""),
            fecha_pago: datos.paid_at || prev.fecha_pago,
            notas: datos.payment_note || prev.notas,
          }));
        }}
      />

      {/* Detail Modal */}
      <Modal isOpen={modalOpen} onClose={() => setModalOpen(false)} title="Detalle del Pago">
        {selectedPago && (
          <div className="space-y-4">
            {isSuperAdmin && miembroSeleccionado && (
              <div>
                <p className="text-sm text-gym-muted">Miembro</p>
                <div className="flex items-center gap-2 mt-1">
                  <Avatar src={miembroSeleccionado.avatar_url} alt={miembroSeleccionado.full_name || ""} size="sm" />
                  <div>
                    <p className="text-gym-text font-medium">{miembroSeleccionado.full_name}</p>
                    <p className="text-xs text-gym-muted">{miembroSeleccionado.email}</p>
                  </div>
                </div>
              </div>
            )}
            <div>
              <p className="text-sm text-gym-muted">Concepto</p>
              <p className="text-gym-text font-medium">
                {selectedPago.detail?.[0]?.month_number
                  ? getPagoMesesInfo(selectedPago)
                  : isInscripcion(selectedPago)
                  ? "Inscripción"
                  : "—"}
              </p>
            </div>
            <div>
              <p className="text-sm text-gym-muted">Tipo</p>
              <p className="text-gym-text">{getTipoLabel(selectedPago)}</p>
            </div>
            <div>
              <p className="text-sm text-gym-muted">Monto</p>
              <p className="text-2xl font-bold text-gym-text neon-text">{formatCurrency(getTotalMonto(selectedPago))}</p>
            </div>
            <div>
              <p className="text-sm text-gym-muted">Método de pago</p>
              <p className="text-gym-text">
                {selectedPago.payment_method === "bs" && <FlagVe className="mr-1 w-4 h-3" />}
                {metodoLabels[selectedPago.payment_method] || selectedPago.payment_method}
              </p>
            </div>
            <div>
              <p className="text-sm text-gym-muted">Estado</p>
              <Badge
                variant={
                  selectedPago.status === "aprobado"
                    ? "success"
                    : selectedPago.status === "rechazado"
                    ? "danger"
                    : "warning"
                }
              >
                {selectedPago.status === "aprobado"
                  ? "Aprobado"
                  : selectedPago.status === "rechazado"
                  ? "Rechazado"
                  : "Pendiente"}
              </Badge>
            </div>
            <div>
              <p className="text-sm text-gym-muted">Código del billete</p>
              <p className="text-gym-text font-mono">{selectedPago.bill_code || "—"}</p>
            </div>
            {selectedPago.receipt_url && (
              <div>
                <p className="text-sm text-gym-muted mb-2">Comprobante</p>
                <a href={selectedPago.receipt_url} target="_blank" rel="noopener noreferrer" className="text-gym-primary hover:underline">
                  Ver comprobante
                </a>
              </div>
            )}
            {/* Pago en bolívares: datos payment_bolivares + imagen expandible */}
            {selectedPago.payment_method === "bs" && (
              <div className="p-3 bg-gym-bg rounded-xl border border-gym-border space-y-2">
                <p className="text-sm font-medium text-gym-muted">{messages.bolivares.datosBs}</p>
                {bolivaresSel === null ? (
                  <p className="text-xs text-gym-muted">Cargando…</p>
                ) : bolivaresSel.length === 0 ? (
                  <p className="text-xs text-gym-muted">—</p>
                ) : (
                  <>
                    <div className="flex flex-wrap gap-x-6 gap-y-1 text-sm">
                      <span className="text-gym-muted">
                        {messages.bolivares.montoBs}:{' '}
                        <span className="text-gym-text font-semibold">
                          {bolivaresSel.reduce((s, b) => s + Number(b.amount_bs || 0), 0).toLocaleString("es-VE")} Bs
                        </span>
                      </span>
                      <span className="text-gym-muted">
                        {messages.bolivares.tasaBcvLabel}:{' '}
                        <span className="text-gym-text">{bolivaresSel[0].rate_bcv} Bs/USD</span>
                      </span>
                      <span className="text-gym-muted">
                        {messages.bolivares.montoUsdEquiv}:{' '}
                        <span className="text-gym-text">{formatCurrency(bolivaresSel.reduce((s, b) => s + Number(b.amount_usd || 0), 0))}</span>
                      </span>
                    </div>
                    <div className="flex flex-wrap gap-x-6 gap-y-1 text-sm">
                      <span className="text-gym-muted">
                        {messages.bolivares.banco}:{' '}
                        <span className="text-gym-text">{bolivaresSel[0].bank || messages.bolivares.bancoNoEspecificado}</span>
                      </span>
                      <span className="text-gym-muted">
                        {messages.bolivares.referencia}:{' '}
                        <span className="text-gym-text font-mono">{bolivaresSel[0].reference_number || messages.bolivares.referenciaNoEspecificada}</span>
                      </span>
                    </div>
                    <div className="flex items-center gap-2 text-sm">
                      <span className="text-gym-muted">Estado:</span>
                      <Badge variant={bolivaresSel[0].reconciled ? "success" : "warning"} className="text-[10px]">
                        {bolivaresSel[0].reconciled ? messages.bolivares.reconciledLabel : messages.bolivares.sinConciliar}
                      </Badge>
                    </div>
                    {urlImagenSel ? (
                      <div>
                        <p className="text-xs text-gym-muted mb-1">{messages.bolivares.verImagen}</p>
                        <button
                          type="button"
                          onClick={() => setImagenExpandida(true)}
                          className="block w-full max-w-xs rounded-lg overflow-hidden border border-gym-border hover:border-gym-primary transition-colors"
                          title={messages.bolivares.verImagen}
                        >
                          {/* eslint-disable-next-line @next/next/no-img-element -- signed URL temporal */}
                          <img src={urlImagenSel} alt="Comprobante pago Bs" className="w-full h-auto" />
                        </button>
                      </div>
                    ) : bolivaresSel[0].image_url ? (
                      <p className="text-xs text-gym-muted">{messages.bolivares.imagenNoDisponible}</p>
                    ) : null}
                  </>
                )}
              </div>
            )}
            <div>
              <p className="text-sm text-gym-muted">Notas</p>
              <p className="text-gym-text">{selectedPago.payment_note || "—"}</p>
            </div>
            {selectedPago.status === "pendiente" && !isSuperAdmin && (
              <Button
                onClick={() => void notificarAdmin(selectedPago.id)}
                loading={notificando === selectedPago.id}
                disabled={notificados.has(selectedPago.id)}
                variant={notificados.has(selectedPago.id) ? "secondary" : "primary"}
                className="w-full"
              >
                {!notificando && <BellRing className="w-4 h-4 mr-2" />}
                {notificados.has(selectedPago.id) ? messages.eventosPago.notificado : messages.eventosPago.notificarAdmin}
              </Button>
            )}
            {selectedPago.status === "aprobado" && selectedPago.approved_by_profile && (
              <div>
                <p className="text-sm text-gym-muted">Aprobado por</p>
                <p className="text-gym-text">
                  {selectedPago.approved_by_profile.full_name}
                  {selectedPago.approved_at ? ` · ${new Date(selectedPago.approved_at).toLocaleDateString("es-ES")}` : ""}
                </p>
              </div>
            )}
          </div>
        )}
      </Modal>

      {/* Imagen del comprobante BS a tamaño completo */}
      {imagenExpandida && urlImagenSel && (
        <div
          className="fixed inset-0 z-[80] bg-black/90 flex items-center justify-center p-4 cursor-zoom-out"
          onClick={() => setImagenExpandida(false)}
          role="dialog"
          aria-modal="true"
          aria-label={messages.bolivares.verImagen}
        >
          <button
            type="button"
            className="absolute top-4 right-4 p-2 text-white/80 hover:text-white"
            onClick={() => setImagenExpandida(false)}
            aria-label={messages.bolivares.cerrarImagen}
          >
            <X className="w-6 h-6" />
          </button>
          {/* eslint-disable-next-line @next/next/no-img-element -- signed URL temporal */}
          <img
            src={urlImagenSel}
            alt="Comprobante pago Bs"
            className="max-w-full max-h-[90vh] object-contain"
            onClick={(e) => e.stopPropagation()}
          />
        </div>
      )}
        </>
      )}
    </div>

      {/* Mobile floating buttons for payment form */}
      {(isSuperAdmin || activeTab === "pagos") && (showForm ? (
          <button
            type="submit"
            form="pago-form"
            className="sm:hidden fixed bottom-24 right-4 z-[60] w-14 h-14 rounded-full bg-gym-success/80 text-white shadow-lg shadow-gym-success/20 flex items-center justify-center active:scale-95 transition-all"
          >
            {savingPago ? (
              <div className="w-5 h-5 border-2 border-white border-t-transparent rounded-full animate-spin" />
            ) : (
              <Save className="w-6 h-6" />
            )}
          </button>
      ) : !isSuperAdmin && (
          <button
            type="button"
            onClick={() => setShowForm(true)}
            className="sm:hidden fixed bottom-24 right-4 z-[60] w-14 h-14 rounded-full bg-gym-primary/80 text-white shadow-lg shadow-gym-primary/20 flex items-center justify-center active:scale-95 transition-all"
          >
            <Plus className="w-6 h-6" />
          </button>
      ))}

      <ModalActivarPush
        isOpen={showModalPush}
        onCerrar={() => setShowModalPush(false)}
        onContinuar={() => {
          setShowModalPush(false);
          void procesarPago();
        }}
      />
    </>
  );
}

export default function MisPagosPage() {
  return (
    <Suspense fallback={<div className="flex items-center justify-center min-h-[50vh]"><div className="animate-spin rounded-full h-8 w-8 border-b-2 border-gym-primary" /></div>}>
      <MisPagosContent />
    </Suspense>
  );
}
