"use client";

import { useState, useEffect, useMemo, useCallback, useRef, Suspense } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { pagosService } from "@/lib/features/pagos/service";
import { bolivaresService } from "@/lib/features/pagos/bolivares.service";
import { comprimirImagen } from "@/lib/features/pagos/comprimir-imagen";
import { parseNumero } from "@/lib/features/pagos/ocr";
import { dedupeMetodos, metodosActivos, metodoPorDefecto } from "@/lib/features/pagos/domain/metodos";
import { datosPagoBs } from "@/lib/features/pagos/domain/banco";
import { pendienteUsd, type CoberturaGrupo } from "@/lib/features/pagos/domain/cobertura";
import { miembrosService } from "@/lib/services/miembros/miembros.service";
import { createClient } from "@/lib/supabase/client";
import { fetchConfigPublica } from "@/lib/features/config/public-client";
import { CheckCircle, DollarSign, User, FileText, Gift, Calendar, ArrowLeft, AlertTriangle, Send } from "lucide-react";
import { getMonthName, formatCurrency } from "@/lib/utils";
import { Loader } from "@/components/ui/loader";
import { FlagVe } from "@/components/ui/flag-ve";
import { DatosPagoBs } from "@/components/pagos/datos-pago-bs";
import { ComprobanteInput } from "@/components/pagos/comprobante-input";
import { BancoInput } from "@/components/pagos/banco-input";
import { canonicalizarBanco } from "@/lib/features/pagos/domain/bancos";
import { showToast } from "@/components/ui/toast";
import { messages } from "@/lib/messages";
import { calcularEstadoPush, debePedirActivacion } from "@/lib/features/push/dispositivo";
import { ModalActivarPush } from "@/components/push/modal-activar-push";
import type { MetodoPago, GymConfig, PaymentMethod, Profile } from "@/lib/types";
import Link from "next/link";

interface MembresiaLibreInfo {
  start_date: string;
  end_date: string | null;
  assigned_by: string | null;
  assigned_by_name?: string | null;
}

export default function ReportarPagoPage() {
  return (
    <Suspense>
      <ReportarPagoForm />
    </Suspense>
  );
}

function ReportarPagoForm() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const memberParam = searchParams.get("member");
  const [loading, setLoading] = useState(false);
  const [success, setSuccess] = useState(false);
  const [error, setError] = useState("");
  const [userId, setUserId] = useState<string>("");
  const [userRole, setUserRole] = useState<string>("");
  const [gymConfig, setGymConfig] = useState<GymConfig | null>(null);
  const [configLoading, setConfigLoading] = useState(true);
  const [metodosPago, setMetodosPago] = useState<PaymentMethod[]>([]);
  const [miembros, setMiembros] = useState<Profile[]>([]);
  const [miembroSeleccionado, setMiembroSeleccionado] = useState<string>(memberParam || "");
  const [inscripcionPagada, setInscripcionPagada] = useState(false);
  const [inscripcionPendiente, setInscripcionPendiente] = useState(false);
  const [inscripcionCobertura, setInscripcionCobertura] = useState<CoberturaGrupo | null>(null);
  const [mesesPendientes, setMesesPendientes] = useState<{ month_number: number; year_number: number }[]>([]);
  const [membresiaLibreInfo, setMembresiaLibreInfo] = useState<MembresiaLibreInfo | null>(null);

  const [formData, setFormData] = useState({
    meses: [] as { month_number: number; year_number: number }[],
    metodo_pago: "efectivo" as MetodoPago,
    codigo_billete: "",
    payment_note: "",
    pagar_inscripcion: false,
    pagar_mensualidad: false,
    estado_pago: "aprobado" as "pendiente" | "aprobado",
    fecha_pago: new Date().toISOString().split("T")[0],
    bank: "",
    reference_number: "",
    amount_bs: "",
  });
  const [comprobante, setComprobante] = useState<File | null>(null);
  const [modalPushAbierto, setModalPushAbierto] = useState(false);

  const isAdmin = userRole === "super_admin";

  /** Métodos habilitados en Config (el estado ya viene deduplicado). */
  const metodosHabilitados = useMemo(() => metodosActivos(metodosPago), [metodosPago]);
  /** Método preseleccionado: elección de Config > activado más antiguo. */
  const metodoPredeterminado = useMemo(
    () => metodoPorDefecto(metodosPago, gymConfig?.default_payment_method),
    [metodosPago, gymConfig]
  );
  const datosBs = useMemo(() => datosPagoBs(gymConfig?.bs_bank_info), [gymConfig]);
  const hayDatosBs = datosBs.pagoMovil.length > 0 || datosBs.transferencia.length > 0;

  const metodoDefaultAplicadoRef = useRef(false);
  useEffect(() => {
    if (metodoDefaultAplicadoRef.current || !metodoPredeterminado) return;
    metodoDefaultAplicadoRef.current = true;
    setFormData((prev) => ({ ...prev, metodo_pago: metodoPredeterminado }));
  }, [metodoPredeterminado]);

   
   useEffect(() => {
    let cancelled = false;
    const loadData = async () => {
      try {
        const supabase = createClient();
        const { data: { user } } = await supabase.auth.getUser();
        if (user) {
          if (!cancelled) setUserId(user.id);
          const { data: profile } = await supabase
            .from("profiles")
            .select("role, inscription_paid, start_date")
            .eq("id", user.id)
            .single();

          if (!cancelled && profile) {
            setUserRole(profile.role);
            setInscripcionPagada(profile.inscription_paid);
          }

          const currentIsAdmin = profile?.role === "super_admin";

          if (currentIsAdmin) {
            const members = await miembrosService.listarMiembros();
            if (!cancelled) setMiembros(members);
          } else {
            const { data: membresiaData } = await supabase
              .from("memberships")
              .select("start_date")
              .eq("user_id", user.id)
              .eq("status", "activa")
              .is("end_date", null)
              .maybeSingle();

            const fechaInicio = profile?.start_date || membresiaData?.start_date;
            const [meses, tienePendiente, coberturaInscripcion] = await Promise.all([
              pagosService.mesesPendientes(user.id, undefined, undefined, fechaInicio),
              pagosService.tieneInscripcionPendiente(user.id),
              pagosService.inscripcionCobertura(user.id),
            ]);
            if (!cancelled) {
              setMesesPendientes(meses);
              setInscripcionPendiente(tienePendiente);
              setInscripcionCobertura(coberturaInscripcion);
            }

            const { data: libreData } = await supabase
              .from("memberships")
              .select("start_date, end_date, assigned_by, profiles!assigned_by(full_name)")
              .eq("user_id", user.id)
              .order("created_at", { ascending: false })
              .limit(1)
              .maybeSingle();

            if (!cancelled && libreData) {
              const assignedByName = (libreData as Record<string, unknown>).profiles;
              setMembresiaLibreInfo({
                ...libreData,
                assigned_by_name: assignedByName && typeof assignedByName === "object" ? (assignedByName as { full_name: string }).full_name : null,
              } as MembresiaLibreInfo);
            }
          }
        }

        const { config, metodos } = await fetchConfigPublica();
        if (!cancelled) setGymConfig(config);
        if (!cancelled) setMetodosPago(dedupeMetodos(metodos));
      } catch {
        if (!cancelled) showToast(messages.toast.errorCargaDatos, "error");
      } finally {
        if (!cancelled) setConfigLoading(false);
      }
    };
    loadData();
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    if (!isAdmin || !miembroSeleccionado) return;
    let cancelled = false;
    const loadMiembroPendientes = async (miembroId: string) => {
      try {
        const [profile, libreData, tienePendiente, coberturaInscripcion] = await Promise.all([
          createClient().from("profiles").select("inscription_paid, start_date").eq("id", miembroId).single(),
          createClient().from("memberships").select("start_date, end_date, assigned_by, profiles!assigned_by(full_name)").eq("user_id", miembroId).order("created_at", { ascending: false }).limit(1).maybeSingle(),
          pagosService.tieneInscripcionPendiente(miembroId),
          pagosService.inscripcionCobertura(miembroId),
        ]);
        const fechaInicio = profile.data?.start_date || libreData.data?.start_date;
        const meses = await pagosService.mesesPendientesAdmin(miembroId, undefined, undefined, fechaInicio);

        if (!cancelled) {
          setMesesPendientes(meses);
          setInscripcionCobertura(coberturaInscripcion);
          if (profile.data) setInscripcionPagada(profile.data.inscription_paid);
          setInscripcionPendiente(tienePendiente);

          if (libreData.data) {
            const d = libreData.data as Record<string, unknown>;
            const assignedByName = d.profiles;
            setMembresiaLibreInfo({
              ...d,
              assigned_by_name: assignedByName && typeof assignedByName === "object" ? (assignedByName as { full_name: string }).full_name : null,
            } as MembresiaLibreInfo);
          } else {
            setMembresiaLibreInfo(null);
          }

          setFormData(prev => ({ ...prev, meses: [], pagar_inscripcion: false, pagar_mensualidad: false }));
        }
      } catch {
        if (!cancelled) showToast(messages.toast.errorCargaDatos, "error");
      }
    };
    loadMiembroPendientes(miembroSeleccionado);
    return () => { cancelled = true; };
  }, [miembroSeleccionado, isAdmin]);

  const toggleMonth = (month_number: number, year_number: number) => {
    setFormData((prev) => {
      const existe = prev.meses.some((m) => m.month_number === month_number && m.year_number === year_number);
      const meses = existe
        ? prev.meses.filter((m) => !(m.month_number === month_number && m.year_number === year_number))
        : [...prev.meses, { month_number, year_number }];
      return { ...prev, meses, pagar_mensualidad: meses.length > 0 ? true : prev.pagar_mensualidad };
    });
  };

  const selectAll = () => {
    setFormData((prev) => ({ ...prev, meses: [...mesesPendientes], pagar_mensualidad: true }));
  };

  const getMontoByMetodo = useCallback((metodo: MetodoPago, tipo: "mensual" | "inscripcion"): number => {
    const config = metodosPago.find((m) => m.payment_method === metodo);
    if (!config || !config.is_active) {
      const defaultConfig = metodosPago.find((m) => m.payment_method === "efectivo");
      return tipo === "mensual" ? (defaultConfig?.amount_monthly || 0) : (defaultConfig?.amount_inscription || 0);
    }
    return tipo === "mensual" ? config.amount_monthly : config.amount_inscription;
  }, [metodosPago]);

  const precioInscripcionActual = getMontoByMetodo(formData.metodo_pago, "inscripcion");
  const inscripcionFalta = inscripcionCobertura
    ? pendienteUsd(inscripcionCobertura, formData.metodo_pago, precioInscripcionActual)
    : precioInscripcionActual;
  const inscripcionParcial =
    (inscripcionCobertura?.fraccionPagada ?? 0) > 0 &&
    (inscripcionCobertura?.fraccionPagada ?? 0) < 1 - 1e-9;

  const montoTotal = useMemo(() => {
    let total = 0;
    if (formData.pagar_inscripcion && !inscripcionPagada && inscripcionFalta > 0) {
      total += inscripcionFalta;
    }
    if (formData.pagar_mensualidad && formData.meses.length > 0) {
      total += formData.meses.length * getMontoByMetodo(formData.metodo_pago, "mensual");
    }
    return total;
  }, [formData.metodo_pago, formData.pagar_inscripcion, formData.pagar_mensualidad, formData.meses, inscripcionPagada, inscripcionFalta, getMontoByMetodo]);

  const needsComprobante = (metodo: MetodoPago): boolean => {
    return metodo !== "efectivo";
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (metodosHabilitados.length === 0) {
      showToast(messages.misPagos.sinMetodosPago, "error");
      return;
    }
    // Validación de los 3 campos bancarios ANTES de enviar (pago en Bs).
    if (formData.metodo_pago === "bs") {
      if (!(parseNumero(formData.amount_bs) > 0)) {
        showToast(messages.bolivares.montoRequeridoBs, "warning");
        return;
      }
      if (!canonicalizarBanco(formData.bank)) {
        showToast(messages.bolivares.bancoRequerido, "warning");
        return;
      }
      if (!/^\d{6,}$/.test(formData.reference_number.trim())) {
        showToast(messages.bolivares.referenciaRequerida, "warning");
        return;
      }
    }
    // Push sin decidir ⇒ ofrece activarlo antes de enviar; el pago nunca se bloquea
    if (debePedirActivacion(await calcularEstadoPush())) {
      setModalPushAbierto(true);
      return;
    }
    await procesarPago();
  };

  const procesarPago = async () => {
    setLoading(true);
    setError("");

    try {
      const targetUserId = isAdmin && miembroSeleccionado ? miembroSeleccionado : userId;

      if (!isAdmin && formData.pagar_inscripcion && inscripcionPagada) {
        throw new Error("La inscripción ya está pagada");
      }

      const detalles: Array<{ month_number: number | null; year_number: number | null; payment_type: "mensualidad" | "inscripcion"; payment_amount: number }> = [];

      if (formData.pagar_inscripcion && !inscripcionPagada && inscripcionFalta > 0) {
        detalles.push({
          month_number: new Date().getMonth() + 1,
          year_number: new Date().getFullYear(),
          payment_type: "inscripcion",
          payment_amount: inscripcionFalta,
        });
      }

      if (formData.pagar_mensualidad && formData.meses.length > 0) {
        for (const { month_number, year_number } of formData.meses) {
          detalles.push({
            month_number,
            year_number,
            payment_type: "mensualidad",
            payment_amount: getMontoByMetodo(formData.metodo_pago, "mensual"),
          });
        }
      }

      if (detalles.length === 0) {
        throw new Error("Selecciona al menos un concepto de pago");
      }

      const notasPago = formData.pagar_inscripcion && !inscripcionPagada
        ? `Inscripción - ${formData.payment_note || ""}`
        : formData.payment_note || undefined;

      let pagoId = "";

      if (formData.metodo_pago === "bs") {
        // Pago en Bs: flujo propio (valida banco/referencia, congela tasa y
        // guarda payment_bolivares). El super-admin lo registra aprobado.
        const pagoBs = await bolivaresService.crearPago({
          user_id: targetUserId,
          detalles,
          amount_bs: parseNumero(formData.amount_bs),
          bank: canonicalizarBanco(formData.bank) ?? undefined,
          reference_number: formData.reference_number.trim(),
          comprobante,
          payment_note: notasPago,
          paid_at: formData.fecha_pago,
        });
        pagoId = pagoBs.id;
      } else {
        let comprobanteUrl = "";
        if (needsComprobante(formData.metodo_pago) && comprobante) {
          const supabase = createClient();
          const archivo = await comprimirImagen(comprobante);
          const fileName = `${targetUserId}/${Date.now()}_${archivo.name}`;
          const { error: uploadError } = await supabase.storage
            .from("comprobantes")
            .upload(fileName, archivo, { contentType: archivo.type || undefined });
          if (uploadError) throw uploadError;
          const { data: urlData } = supabase.storage.from("comprobantes").getPublicUrl(fileName);
          comprobanteUrl = urlData.publicUrl;
        }

        const pago = await pagosService.crearPago({
          user_id: targetUserId,
          payment_method: formData.metodo_pago,
          receipt_url: comprobanteUrl || undefined,
          bill_code: formData.metodo_pago === "efectivo" ? formData.codigo_billete : undefined,
          payment_note: notasPago,
          detalles,
        });

        if (isAdmin && formData.estado_pago === "aprobado") {
          await pagosService.aprobarPago(pago.id);
        }
        pagoId = pago.id;
      }

      fetch("/api/pagos/notify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ pagoId }),
      }).catch(() => {});

      setSuccess(true);
      setTimeout(() => router.push(isAdmin ? "/dashboard/pagos" : "/dashboard/mis-pagos"), 2000);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Error al reportar pago");
    } finally {
      setLoading(false);
    }
  };

  if (success) {
    return (
      <div className="flex items-center justify-center min-h-[60vh] px-4">
        <Card className="w-full max-w-md neon-border-success">
          <CardContent className="py-12 text-center">
            <CheckCircle className="w-16 h-16 text-gym-success mx-auto mb-4 animate-pulse-glow" />
            <h2 className="text-xl font-semibold text-gym-text mb-2 neon-text-success">Pago Reportado</h2>
            <p className="text-gym-muted">{isAdmin && (formData.estado_pago === "aprobado" || formData.metodo_pago === "bs") ? "Pago registrado y aprobado" : "Tu pago está pendiente de aprobación"}</p>
          </CardContent>
        </Card>
      </div>
    );
  }

  const showInscriptionCheckbox = !inscripcionPagada && !inscripcionPendiente && gymConfig && getMontoByMetodo(formData.metodo_pago, "inscripcion") > 0;
  const isLibre = membresiaLibreInfo && !membresiaLibreInfo.end_date;

  return (
    <>
    <div className="max-w-2xl mx-auto space-y-6 animate-fadeIn">
      <Loader show={loading} message={messages.common.enviandoPago} variant="overlay" />
      <div className="flex items-center gap-3">
        <Link href={isAdmin ? "/dashboard/pagos" : "/dashboard/mis-pagos"} className="p-2 hover:bg-gym-bg/50 rounded-xl transition-colors">
          <ArrowLeft className="w-5 h-5 text-gym-muted" />
        </Link>
        <div>
          <h1 className="text-2xl font-display font-bold text-gym-text neon-text">Reportar Pago</h1>
          <p className="text-gym-muted text-sm">
            {isAdmin ? "Selecciona el miembro, concepto y método de pago" : "Selecciona los meses y método de pago"}
          </p>
        </div>
      </div>

      {/* Membresía libre info - para ambos perfiles */}
      {isLibre && (
        <Card className="neon-border-secondary bg-gradient-to-r from-gym-secondary/10 to-transparent">
          <CardContent className="p-4">
            <div className="flex items-center gap-3">
              <Gift className="w-8 h-8 text-gym-secondary flex-shrink-0" />
              <div>
                <p className="font-medium text-gym-text">Membresía Libre</p>
                <div className="flex items-center gap-2 text-xs text-gym-muted">
                  <Calendar className="w-3 h-3" />
                  <span>Desde: {new Date(membresiaLibreInfo!.start_date).toLocaleDateString("es-ES")}</span>
                </div>
                {membresiaLibreInfo!.assigned_by_name && (
                  <p className="text-xs text-gym-muted">
                    Asignada por: {membresiaLibreInfo!.assigned_by_name}
                  </p>
                )}
              </div>
            </div>
          </CardContent>
        </Card>
      )}

      {/* Admin: Member selector */}
      {isAdmin && (
        <Card className="neon-card">
          <CardContent className="p-4">
            <div className="flex items-center gap-3 mb-3">
              <User className="w-5 h-5 text-gym-primary" />
              <label className="text-sm font-medium text-gym-muted">Seleccionar Miembro</label>
            </div>
            <select
              id="miembro-seleccionado"
              name="miembro_seleccionado"
              value={miembroSeleccionado}
              onChange={(e) => setMiembroSeleccionado(e.target.value)}
              className="w-full px-4 py-3 bg-gym-bg border border-gym-border rounded-xl text-gym-text focus:outline-none focus:ring-2 focus:ring-gym-primary focus:border-gym-primary"
            >
              <option value="">-- Seleccionar miembro --</option>
              {miembros.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.full_name} ({m.email || "sin email"})
                </option>
              ))}
            </select>
          </CardContent>
        </Card>
      )}

      {/* Inscription status */}
      {inscripcionPagada && (
        <Card className="neon-border-success">
          <CardContent className="p-4">
            <div className="flex items-center gap-3">
              <CheckCircle className="w-6 h-6 text-gym-success" />
              <div>
                <p className="font-medium text-gym-text">Inscripción pagada</p>
                <p className="text-sm text-gym-muted">{formatCurrency(getMontoByMetodo(formData.metodo_pago, "inscripcion"))}</p>
              </div>
            </div>
          </CardContent>
        </Card>
      )}

      {/* Monthly rate */}
      {gymConfig && (
        <Card className="neon-card bg-gradient-to-r from-gym-primary/10 to-gym-secondary/10">
          <CardContent className="p-4">
            <div className="flex items-center gap-3">
              <DollarSign className="w-6 h-6 text-gym-primary" />
              <div>
                <p className="text-sm text-gym-muted">Mensualidad</p>
                <p className="text-xl font-bold text-gym-text neon-text">{formatCurrency(getMontoByMetodo(formData.metodo_pago, "mensual"))}</p>
              </div>
            </div>
          </CardContent>
        </Card>
      )}

      <Card className="neon-card">
        <CardContent className="p-6">
          {configLoading ? (
            <div className="text-center py-8">
              <div className="animate-spin w-8 h-8 border-2 border-gym-primary border-t-transparent rounded-full mx-auto mb-3" />
              <p className="text-gym-muted text-sm">Cargando configuración...</p>
            </div>
          ) : !gymConfig ? (
            <div className="text-center py-8">
              <DollarSign className="w-12 h-12 text-gym-warning mx-auto mb-3" />
              <p className="text-gym-warning font-medium">Configuración no disponible</p>
              <p className="text-xs text-gym-muted mt-1">No se encontró la configuración del gimnasio. Contacta al administrador.</p>
            </div>
          ) : (
          <form id="pago-form" onSubmit={handleSubmit} className="space-y-6">
            {/* Payment concept checkboxes */}
            <div>
              <label className="text-sm font-medium text-gym-muted mb-3 block">Concepto de pago</label>
              <div className="space-y-2">
                {showInscriptionCheckbox && (
                  <label className="flex items-center gap-3 p-3 bg-gym-bg rounded-xl cursor-pointer hover:bg-gym-surface transition-colors">
                    <input
                      type="checkbox"
                      checked={formData.pagar_inscripcion}
                      onChange={(e) => setFormData({ ...formData, pagar_inscripcion: e.target.checked })}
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
                            {messages.bolivares.pagadoPorcentaje.replace("{porcentaje}", String(inscripcionCobertura?.porcentaje ?? 0))}
                            <span className="text-gym-muted font-normal">·</span>
                            {messages.bolivares.faltaPorPagar.replace("{monto}", formatCurrency(inscripcionFalta))}
                            <span className="text-gym-muted font-normal">·</span>
                            {inscripcionCobertura?.metodoPago === "efectivo" ? "💵" : inscripcionCobertura?.metodoPago === "bs" ? <FlagVe className="inline-block w-3 h-2" /> : "🟡"}
                          </p>
                        </div>
                      ) : (
                        <p className="text-xs text-gym-muted">{formatCurrency(getMontoByMetodo(formData.metodo_pago, "inscripcion"))}</p>
                      )}
                    </div>
                    <Badge variant="warning">Pendiente</Badge>
                  </label>
                )}
                <label className="flex items-center gap-3 p-3 bg-gym-bg rounded-xl cursor-pointer hover:bg-gym-surface transition-colors">
                  <input
                    type="checkbox"
                    checked={formData.pagar_mensualidad}
                    onChange={(e) => setFormData({ ...formData, pagar_mensualidad: e.target.checked })}
                    className="w-5 h-5 rounded border-gym-border text-gym-primary focus:ring-gym-primary"
                  />
                  <div className="flex-1">
                    <p className="font-medium text-gym-text">Mensualidad</p>
                    <p className="text-xs text-gym-muted">{formatCurrency(getMontoByMetodo(formData.metodo_pago, "mensual"))} × {formData.meses.length} mes(es)</p>
                  </div>
                  <Badge variant="primary">{formData.meses.length} meses</Badge>
                </label>
              </div>

              {/* Alert: no concepto seleccionado */}
              {!formData.pagar_inscripcion && !formData.pagar_mensualidad && (
                <div className="flex items-center gap-2 mt-3 p-3 bg-gym-warning/10 border border-gym-warning/30 rounded-xl">
                  <AlertTriangle className="w-4 h-4 text-gym-warning flex-shrink-0" />
                  <p className="text-sm text-gym-warning">Debe seleccionar un concepto de pago</p>
                </div>
              )}
            </div>

            {/* Months selector */}
            {formData.pagar_mensualidad && (
              <div>
                <div className="flex items-center justify-between mb-3">
                  <label className="text-sm font-medium text-gym-muted">Meses a pagar</label>
                  <Button type="button" variant="ghost" size="sm" onClick={selectAll}>
                    Seleccionar todos
                  </Button>
                </div>
                {mesesPendientes.length === 0 ? (
                  <div className="text-center py-8 bg-gym-bg rounded-xl">
                    <CheckCircle className="w-12 h-12 text-gym-success mx-auto mb-2 animate-pulse-glow" />
                    <p className="text-gym-muted font-medium">Sin deuda mensual</p>
                    <p className="text-xs text-gym-muted mt-1">
                      {isAdmin && !miembroSeleccionado
                        ? "Selecciona un miembro primero"
                        : "Todos los meses están al día"}
                    </p>
                  </div>
                ) : (
                  <div className="grid grid-cols-3 sm:grid-cols-4 gap-2">
                    {mesesPendientes.map((mes) => {
                      const { month_number, year_number } = mes;
                      const seleccionado = formData.meses.some((m) => m.month_number === month_number && m.year_number === year_number);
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
                          </div>
                        </button>
                      );
                    })}
                  </div>
                )}
                <p className="text-xs text-gym-muted mt-2">
                  {formData.meses.length} mes(es) seleccionados
                </p>

                {/* Alert: sin meses seleccionados */}
                {formData.meses.length === 0 && mesesPendientes.length > 0 && (
                  <div className="flex items-center gap-2 mt-3 p-3 bg-gym-warning/10 border border-gym-warning/30 rounded-xl">
                    <AlertTriangle className="w-4 h-4 text-gym-warning flex-shrink-0" />
                    <p className="text-sm text-gym-warning">Debe seleccionar mes(es) a pagar</p>
                  </div>
                )}
              </div>
            )}

            {/* Admin: Status selector */}
            {isAdmin && formData.metodo_pago !== "bs" && (formData.pagar_inscripcion || (formData.pagar_mensualidad && formData.meses.length > 0)) && (
              <div>
                <label className="text-sm font-medium text-gym-muted mb-3 block">Estado del pago</label>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => setFormData({ ...formData, estado_pago: "aprobado" })}
                    className={`p-3 rounded-xl text-sm font-medium transition-all ${
                      formData.estado_pago === "aprobado"
                        ? "bg-gym-success text-white glow-success"
                        : "bg-gym-bg text-gym-muted border border-gym-border hover:border-gym-success"
                    }`}
                  >
                    Aprobar
                  </button>
                  <button
                    type="button"
                    onClick={() => setFormData({ ...formData, estado_pago: "pendiente" })}
                    className={`p-3 rounded-xl text-sm font-medium transition-all ${
                      formData.estado_pago === "pendiente"
                        ? "bg-gym-warning text-gym-bg glow-warning"
                        : "bg-gym-bg text-gym-muted border border-gym-border hover:border-gym-warning"
                    }`}
                  >
                    Pendiente
                  </button>
                </div>
              </div>
            )}

            {/* Payment method */}
            <div>
              <label className="block text-sm font-medium text-gym-muted mb-3">Método de pago</label>
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                {metodosHabilitados.map((m) => (
                  <button
                    key={m.payment_method}
                    type="button"
                    onClick={() => setFormData({ ...formData, metodo_pago: m.payment_method })}
                    className={`p-3 rounded-xl text-sm font-medium transition-all ${
                      formData.metodo_pago === m.payment_method
                        ? m.payment_method === "binance"
                          ? "bg-gym-warning text-gym-bg glow-warning"
                          : "bg-gym-success text-white glow-success"
                        : "bg-gym-bg text-gym-muted border border-gym-border hover:border-gym-success"
                    }`}
                  >
                    {m.payment_method === "efectivo"
                      ? `💵 ${messages.metodoPago.efectivo}`
                      : m.payment_method === "bs"
                        ? <><FlagVe className="mr-1 w-4 h-3" /> {messages.metodoPago.bs}</>
                        : `🟡 ${messages.metodoPago.binance}`}
                  </button>
                ))}
              </div>
              {metodosHabilitados.length === 0 && (
                <div className="mt-2 flex items-center gap-2 p-3 bg-gym-warning/10 border border-gym-warning/30 rounded-xl">
                  <AlertTriangle className="w-4 h-4 text-gym-warning flex-shrink-0" />
                  <p className="text-sm text-gym-warning">{messages.misPagos.sinMetodosPago}</p>
                </div>
              )}
            </div>

            {/* Bill code for cash */}
            {formData.metodo_pago === "efectivo" && (
              <div>
                <label className="block text-sm font-medium text-gym-muted mb-2">
                  <FileText className="w-4 h-4 inline mr-1" />
                  Código(s) del billete (separados por coma)
                </label>
                <textarea
                  placeholder="Ej: A1B2C, D3E4F, G5H6I"
                  value={formData.codigo_billete}
                  onChange={(e) => setFormData({ ...formData, codigo_billete: e.target.value.toUpperCase() })}
                  className="w-full px-4 py-2.5 bg-gym-bg border border-gym-border rounded-xl text-gym-text placeholder:text-gym-muted focus:outline-none focus:ring-2 focus:ring-gym-primary resize-none h-20"
                  required
                />
                <p className="text-xs text-gym-muted mt-1">Últimos 5 caracteres de cada billete. Si son varios, separar por coma.</p>
              </div>
            )}

            {/* Datos del pago en Bs (obligatorios) */}
            {formData.metodo_pago === "bs" && (
              <div className="p-3 bg-gym-bg rounded-xl border border-gym-border space-y-3">
                <div>
                  <label htmlFor="amount-bs-rp" className="block text-xs font-medium text-gym-muted mb-1">
                    {messages.bolivares.montoPagarBs} <span className="text-gym-danger">*</span>
                  </label>
                  <input
                    id="amount-bs-rp"
                    type="text"
                    inputMode="decimal"
                    placeholder="Ej: 1500000"
                    value={formData.amount_bs}
                    onChange={(e) => setFormData({ ...formData, amount_bs: e.target.value })}
                    className="w-full px-4 py-2.5 bg-gym-surface border border-gym-border rounded-xl text-gym-text text-sm focus:outline-none focus:ring-2 focus:ring-gym-primary"
                  />
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label htmlFor="bank-bs-rp" className="block text-xs font-medium text-gym-muted mb-1">
                      {messages.bolivares.bancoEmisor} <span className="text-gym-danger">*</span>
                    </label>
                    <BancoInput
                      id="bank-bs-rp"
                      value={formData.bank}
                      onChange={(banco) => setFormData({ ...formData, bank: banco })}
                      placeholder="Ej: Banco de Venezuela"
                    />
                  </div>
                  <div>
                    <label htmlFor="ref-bs-rp" className="block text-xs font-medium text-gym-muted mb-1">
                      {messages.bolivares.referenciaMinimo} <span className="text-gym-danger">*</span>
                    </label>
                    <input
                      id="ref-bs-rp"
                      type="text"
                      inputMode="numeric"
                      placeholder="Ej: 0012345678"
                      value={formData.reference_number}
                      onChange={(e) => setFormData({ ...formData, reference_number: e.target.value.replace(/\D/g, "") })}
                      className="w-full px-4 py-2.5 bg-gym-surface border border-gym-border rounded-xl text-gym-text text-sm font-mono focus:outline-none focus:ring-2 focus:ring-gym-primary"
                    />
                  </div>
                </div>
              </div>
            )}

            {/* Datos para pagar en Bs (pago móvil / transferencia) */}
            {formData.metodo_pago === "bs" && hayDatosBs && (
              <div className="p-3 bg-gym-bg rounded-xl border border-gym-border">
                <DatosPagoBs info={gymConfig?.bs_bank_info} />
              </div>
            )}

            {/* Comprobante for non-cash */}
            {needsComprobante(formData.metodo_pago) && (
              <ComprobanteInput
                file={comprobante}
                onSelect={setComprobante}
                label={messages.bolivares.comprobanteLabel}
                textoVacio={messages.bolivares.adjuntarImagenPdf}
              />
            )}

            {/* Notes */}
            <div>
              <label className="block text-sm font-medium text-gym-muted mb-2">Notas (opcional)</label>
              <textarea
                placeholder="Algún comentario..."
                value={formData.payment_note}
                onChange={(e) => setFormData({ ...formData, payment_note: e.target.value })}
                className="w-full px-4 py-2.5 bg-gym-bg border border-gym-border rounded-xl text-gym-text placeholder:text-gym-muted focus:outline-none focus:ring-2 focus:ring-gym-primary resize-none h-20"
              />
            </div>

            {/* Fecha de pago */}
            <div>
              <label className="block text-sm font-medium text-gym-muted mb-2">
                <Calendar className="w-4 h-4 inline mr-1" />
                Fecha de pago
              </label>
              <input
                type="date"
                value={formData.fecha_pago}
                onChange={(e) => setFormData({ ...formData, fecha_pago: e.target.value })}
                className="w-full px-4 py-2.5 bg-gym-bg border border-gym-border rounded-xl text-gym-text focus:outline-none focus:ring-2 focus:ring-gym-primary"
              />
              <p className="text-xs text-gym-muted mt-1">Puede editarse mientras el pago esté pendiente</p>
            </div>

            {/* Total */}
            <div className="p-4 bg-gym-bg rounded-xl neon-border">
              <div className="flex items-center justify-between">
                <span className="text-gym-muted">Total a pagar:</span>
                <span className="text-2xl font-bold text-gym-text neon-text">{formatCurrency(montoTotal)}</span>
              </div>
              <div className="text-xs text-gym-muted mt-2 space-y-1">
                {formData.pagar_inscripcion && !inscripcionPagada && gymConfig && (
                  <p>Inscripción: {formatCurrency(inscripcionFalta)}</p>
                )}
                {formData.pagar_mensualidad && formData.meses.length > 0 && (
                  <p>Mensualidad: {formData.meses.length} mes(es) × {formatCurrency(getMontoByMetodo(formData.metodo_pago, "mensual"))}</p>
                )}
              </div>
            </div>

            {error && <p className="text-sm text-gym-danger text-center bg-gym-danger/10 p-2 rounded-xl">{error}</p>}

            {/* Desktop button */}
            <Button
              id="form-submit-btn"
              type="submit"
              className="hidden sm:flex"
              loading={loading}
              disabled={
                (isAdmin && !miembroSeleccionado) ||
                (!formData.pagar_inscripcion && !formData.pagar_mensualidad) ||
                (formData.pagar_mensualidad && formData.meses.length === 0) ||
                montoTotal === 0
              }
            >
              {isAdmin && formData.estado_pago === "aprobado" ? "Registrar y Aprobar Pago" : "Enviar Pago"}
            </Button>
          </form>
          )}
        </CardContent>
      </Card>
    </div>

      {/* Mobile floating button */}
      <button
        onClick={() => {
          const form = document.getElementById("pago-form") as HTMLFormElement | null;
          form?.requestSubmit();
        }}
        disabled={
          loading ||
          (isAdmin && !miembroSeleccionado) ||
          (!formData.pagar_inscripcion && !formData.pagar_mensualidad) ||
          (formData.pagar_mensualidad && formData.meses.length === 0) ||
          montoTotal === 0
        }
        className="sm:hidden fixed bottom-24 right-4 z-[60] w-14 h-14 rounded-full bg-gym-primary text-gym-bg shadow-lg shadow-gym-primary/30 flex items-center justify-center disabled:opacity-40 disabled:shadow-none active:scale-95 transition-all"
      >
        {loading ? (
          <div className="w-5 h-5 border-2 border-gym-bg border-t-transparent rounded-full animate-spin" />
        ) : (
          <Send className="w-6 h-6" />
        )}
      </button>

      <ModalActivarPush
        isOpen={modalPushAbierto}
        onCerrar={() => setModalPushAbierto(false)}
        onContinuar={() => {
          setModalPushAbierto(false);
          void procesarPago();
        }}
      />
    </>
  );
}
