"use client";

import { useEffect, useMemo, useState, useRef } from "react";
import type { ReactNode } from "react";
import Image from "next/image";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { METODOS_PAGO_DEFAULT } from "@/lib/services/config/config.service";
import { dedupeMetodos, metodoPorDefecto } from "@/lib/features/pagos/domain/metodos";
import { BS_BANK_INFO_DEFAULT, validarBsBankInfo } from "@/lib/services/config/bank-info";
import { createClient } from "@/lib/supabase/client";
import { comprimirImagen, extensionDeImagen } from "@/lib/features/pagos/comprimir-imagen";
import { Save, Building2, User, CreditCard, Upload, Dumbbell, Trash2, Landmark, Palette, X } from "lucide-react";
import { showToast } from "@/components/ui/toast";
import { Loader } from "@/components/ui/loader";
import { FlagVe } from "@/components/ui/flag-ve";
import { ModalBcv } from "@/components/tasas/modal-bcv";
import { ModalPersonalizacionApp } from "@/components/configuracion/modal-personalizacion-app";
import { messages } from "@/lib/messages";
import type { GymConfig, MetodoPago, PaymentMethod, BsBankInfo } from "@/lib/types";
import type { TasaFila } from "@/lib/features/tasas/domain";
import { getAdminLevel, isFullAdmin } from "@/lib/admin-level";
import { useRouter } from "next/navigation";

const metodoLabels: Record<MetodoPago, { label: string; icon: ReactNode; locked?: boolean }> = {
  efectivo: { label: messages.metodoPago.efectivo, icon: "💵" },
  bs: { label: messages.metodoPago.bs, icon: <FlagVe className="w-5 h-3.5" /> },
  binance: { label: messages.configuracion.metodoBinance, icon: "🟡", locked: true },
};

/** Borra del bucket las variantes de logo que no sean la recién subida. */
async function limpiarVariantesLogo(
  supabase: ReturnType<typeof createClient>,
  mantener: string
): Promise<void> {
  try {
    const { data } = await supabase.storage.from("logos").list("", { limit: 100 });
    const sobrantes = (data || [])
      .filter((item) => item.id != null && item.name.startsWith("logo") && item.name !== mantener)
      .map((item) => item.name);
    if (sobrantes.length) await supabase.storage.from("logos").remove(sobrantes);
  } catch {
    // best-effort: un fallo de limpieza no debe romper la subida
  }
}

function buildMetodosState(dbRecords: PaymentMethod[]): PaymentMethod[] {
  const dbMap = new Map(dedupeMetodos(dbRecords).map((r) => [r.payment_method, r]));
  return METODOS_PAGO_DEFAULT.map((mp) => {
    const existing = dbMap.get(mp);
    return existing || {
      id: "",
      payment_method: mp,
      amount_monthly: 0,
      amount_inscription: 0,
      is_active: mp === "efectivo",
      effective_from: null,
      effective_to: null,
      created_at: "",
      updated_at: "",
    };
  });
}

export default function ConfiguracionPage() {
  const router = useRouter();
  const [config, setConfig] = useState<Partial<GymConfig>>({});
  const [metodos, setMetodos] = useState<PaymentMethod[]>([]);
  const [metodosRaw, setMetodosRaw] = useState<PaymentMethod[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [uploadingLogo, setUploadingLogo] = useState(false);
  const [sinPerfil, setSinPerfil] = useState(false);
  const [logoAmpliado, setLogoAmpliado] = useState(false);
  const [tasas, setTasas] = useState<TasaFila[]>([]);
  const [modalBcvAbierta, setModalBcvAbierta] = useState(false);
  const [modalPersonalizacionAbierta, setModalPersonalizacionAbierta] = useState(false);
  const logoInputRef = useRef<HTMLInputElement>(null);
  const metodosRef = useRef<HTMLDivElement>(null);

  const metodosActivos = useMemo(() => metodos.filter((m) => m.is_active), [metodos]);

  /** Radio de Config: elección guardada > activado más antiguo > primer activo. */
  const seleccionMetodoDefault = useMemo<MetodoPago | null>(() => {
    const guardado = config.default_payment_method;
    if (guardado && metodosActivos.some((m) => m.payment_method === guardado)) return guardado;
    const derivado = metodoPorDefecto(metodosRaw, null);
    if (derivado && metodosActivos.some((m) => m.payment_method === derivado)) return derivado;
    return metodosActivos[0]?.payment_method ?? null;
  }, [config.default_payment_method, metodosActivos, metodosRaw]);

  useEffect(() => {
    const checkAccess = async () => {
      try {
        const supabase = createClient();
        const { data: { user } } = await supabase.auth.getUser();
        if (!user) { router.replace("/login"); return; }
        const { data: profile } = await supabase.from("profiles").select("role, email").eq("id", user.id).maybeSingle();
        const esTecnico =
          !!process.env.NEXT_PUBLIC_ADMIN_EMAIL &&
          user.email?.toLowerCase() === process.env.NEXT_PUBLIC_ADMIN_EMAIL.toLowerCase();
        // El técnico sin perfil puede entrar para hacer el bootstrap de configuración.
        if (profile?.role !== "super_admin" && !(!profile && esTecnico)) { router.replace("/dashboard"); return; }
        setSinPerfil(!profile);
      const res = await fetch("/api/config/public", { cache: "no-store" });
        const { config: cfg } = await res.json();
        const level = getAdminLevel(user.email, cfg?.owner_email || null, process.env.NEXT_PUBLIC_ADMIN_EMAIL);
        if (!isFullAdmin(level)) { router.replace("/dashboard"); }
      } catch {
        router.replace("/dashboard");
      }
    };
    checkAccess();
  }, [router]);

  const loadData = async () => {
    try {
      const res = await fetch("/api/config/public");
      const { config: configData, metodos: metodosData } = await res.json();
      if (configData) setConfig(configData);
      setMetodosRaw(Array.isArray(metodosData) ? metodosData : []);
      setMetodos(buildMetodosState(metodosData));
    } catch {
      showToast(messages.toast.errorCargaDatos, "error");
    } finally {
      setLoading(false);
    }

    // Tasa BCV para la tarjeta de Bolívares (mejor esfuerzo: no bloquea ni avisa)
    try {
      const resTasas = await fetch("/api/tasas");
      if (resTasas.ok) {
        const body = (await resTasas.json()) as { tasas?: TasaFila[] };
        setTasas(body.tasas || []);
      }
    } catch {
      // sin red queda sin tasa; la modal permite reintentar
    }
  };

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    loadData();
  }, []);

  const handleSaveConfig = async () => {
    const enabledMetodos = metodos.filter((m) => m.is_active);
    const hasPositiveAmount = enabledMetodos.some(
      (m) => (m.amount_monthly > 0 || m.amount_inscription > 0)
    );
    if (!hasPositiveAmount) {
      showToast(messages.configuracion.metodoRequiereMonto, "error");
      metodosRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
      return;
    }

    const bsActivo = metodos.some((m) => m.payment_method === "bs" && m.is_active);
    if (bsActivo) {
      const validacion = validarBsBankInfo(config.bs_bank_info);
      if (!validacion.ok) {
        showToast(
          validacion.numeroInvalido
            ? messages.configuracion.bsNumeroInvalido
            : messages.configuracion.bsBankInfoRequerido,
          "error"
        );
        metodosRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
        return;
      }
    }

    setSaving(true);
    try {
      const res = await fetch("/api/config", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          config: { ...config, default_payment_method: seleccionMetodoDefault },
          metodos,
        }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error || "Error guardando");
      }
      // Aviso al propietario si sus datos se crearon o cambiaron (fire-and-forget).
      const guardado = await res.json().catch(() => ({}));
      if (
        guardado.ownerCreated === true ||
        (Array.isArray(guardado.ownerChanges) && guardado.ownerChanges.length > 0)
      ) {
        fetch("/api/config/notify", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            creado: guardado.ownerCreated === true,
            cambios: guardado.ownerChanges ?? [],
          }),
        }).catch(() => {});
      }
      if (guardado.tecnicoProvisionado === true) {
        showToast(messages.toast.configuracionGuardada, "success");
        window.setTimeout(() => window.location.reload(), 800);
        return;
      }
      setConfig((prev) => ({ ...prev, default_payment_method: seleccionMetodoDefault }));
      showToast(messages.toast.configuracionGuardada, "success");
      window.dispatchEvent(new Event("config:updated"));
    } catch (err) {
      showToast(
        err instanceof Error && err.message ? err.message : messages.toast.configuracionError,
        "error"
      );
    } finally {
      setSaving(false);
    }
  };

  const handleToggleMetodo = (metodoPago: MetodoPago) => {
    // eslint-disable-next-line security/detect-object-injection
    const info = metodoLabels[metodoPago];
    if (info?.locked) return;
    // Varios métodos pueden quedar activos a la vez (ej. efectivo + BS);
    // en cada pago el usuario elige uno u otro.
    const seApaga = metodos.some((m) => m.payment_method === metodoPago && m.is_active);
    if (seApaga && config.default_payment_method === metodoPago) {
      setConfig((prev) => ({ ...prev, default_payment_method: null }));
    }
    setMetodos((prev) =>
      prev.map((m) =>
        m.payment_method === metodoPago ? { ...m, is_active: !m.is_active } : m
      )
    );
  };

  const handleUpdateMonto = (metodoPago: MetodoPago, field: "amount_monthly" | "amount_inscription", value: number) => {
    setMetodos((prev) =>
      prev.map((m) =>
        m.payment_method === metodoPago ? { ...m, [field]: value } : m
      )
    );
  };

  const handleUpdateBankInfo = <K extends keyof BsBankInfo>(field: K, value: BsBankInfo[K]) => {
    setConfig((prev) => ({
      ...prev,
      bs_bank_info: { ...BS_BANK_INFO_DEFAULT, ...prev.bs_bank_info, [field]: value },
    }));
  };

  const handleLogoUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (sinPerfil) {
      showToast(messages.configuracion.guardaAntesDeLogo, "warning");
      e.target.value = "";
      return;
    }
    if (!file.type.startsWith("image/")) {
      showToast(messages.toast.soloImagenes, "error");
      return;
    }
    setUploadingLogo(true);
    try {
      const supabase = createClient();
      const comprimido = await comprimirImagen(file, { maxLado: 512, calidad: 0.85, mime: "image/webp" });
      const fileName = `logo.${extensionDeImagen(comprimido.type)}`;
      const { error: uploadError } = await supabase.storage
        .from("logos")
        .upload(fileName, comprimido, { upsert: true, contentType: comprimido.type || undefined });

      if (uploadError) throw uploadError;

      await limpiarVariantesLogo(supabase, fileName);

      const { data: urlData } = supabase.storage.from("logos").getPublicUrl(fileName);
      const logoUrl = `${urlData.publicUrl}?t=${Date.now()}`;
      setConfig({ ...config, logo_url: logoUrl });
      await fetch("/api/config", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ config: { logo_url: logoUrl } }),
      });
      showToast(messages.toast.logoActualizado, "success");
    } catch (err) {
      showToast(
        err instanceof Error && err.message ? err.message : messages.toast.logoErrorSubir,
        "error"
      );
    } finally {
      setUploadingLogo(false);
    }
  };

  const handleDeleteLogo = async () => {
    if (sinPerfil) {
      showToast(messages.configuracion.guardaAntesDeLogo, "warning");
      return;
    }
    try {
      const supabase = createClient();
      const { data } = await supabase.storage.from("logos").list("", { limit: 100 });
      const nombres = (data || [])
        .filter((item) => item.id != null && item.name.startsWith("logo"))
        .map((item) => item.name);
      if (nombres.length) {
        await supabase.storage.from("logos").remove(nombres).catch(() => {});
      }
      setConfig({ ...config, logo_url: "" });
      await fetch("/api/config", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ config: { logo_url: "" } }),
      });
      showToast(messages.toast.logoEliminado, "success");
    } catch {
      showToast(messages.toast.logoErrorEliminar, "error");
    }
  };

  if (loading) {
    return <Loader show={true} />;
  }

  return (
    <>
    <div className="space-y-4 animate-fadeIn relative">
      <Loader show={saving} message={messages.common.guardando} variant="overlay" />
      <div className="absolute top-0 right-0 w-72 h-72 bg-gym-primary/5 rounded-full blur-3xl animate-pulse" />

      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 relative z-10">
        <div>
          <h1 className="text-2xl font-display font-bold text-gym-text neon-text">{messages.configuracion.title}</h1>
          <p className="text-gym-muted text-sm">{messages.configuracion.ajustesGenerales}</p>
        </div>
        <button
          onClick={handleSaveConfig}
          disabled={saving}
          className="hidden sm:flex items-center gap-2 px-5 py-2.5 bg-gym-primary text-gym-bg rounded-xl font-medium hover:bg-gym-primary/90 transition-all disabled:opacity-50"
        >
          {saving ? (
            <div className="w-4 h-4 border-2 border-gym-bg border-t-transparent rounded-full animate-spin" />
          ) : (
            <Save className="w-4 h-4" />
          )}
          {messages.configuracion.guardar}
        </button>
      </div>

      {/* Datos del Gym */}
      <Card className="neon-card relative z-10">
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Building2 className="w-5 h-5 text-gym-primary" /> {messages.configuracion.datosDelGym}
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex items-center gap-4 mb-4">
            <div className="relative">
              <div className="w-20 h-20 rounded-xl bg-gym-surface border-2 border-dashed border-gym-border flex items-center justify-center overflow-hidden">
                {config.logo_url ? (
                  <button
                    type="button"
                    onClick={() => setLogoAmpliado(true)}
                    aria-label={messages.configuracion.verLogoGrande}
                    title={messages.configuracion.verLogoGrande}
                    className="w-full h-full cursor-zoom-in"
                  >
                    <Image src={config.logo_url} alt="Logo" width={80} height={80} className="w-full h-full object-cover" unoptimized />
                  </button>
                ) : (
                  <Dumbbell className="w-8 h-8 text-gym-muted" />
                )}
              </div>
              {config.logo_url && !sinPerfil && (
                <button
                  onClick={(e) => { e.stopPropagation(); void handleDeleteLogo(); }}
                  className="absolute -top-2 -right-2 z-10 w-6 h-6 bg-gym-danger text-white rounded-full flex items-center justify-center hover:bg-gym-danger/80 transition-colors"
                >
                  <Trash2 className="w-3 h-3" />
                </button>
              )}
            </div>
            <div className="flex-1">
              <label className="block text-sm font-medium text-gym-muted mb-2">{messages.configuracion.logoDelGym}</label>
              <input
                ref={logoInputRef}
                type="file"
                accept="image/*"
                onChange={handleLogoUpload}
                className="hidden"
              />
              <button
                onClick={() => logoInputRef.current?.click()}
                disabled={uploadingLogo || sinPerfil}
                className="flex items-center gap-2 px-4 py-2 bg-gym-surface border border-gym-border rounded-xl text-sm text-gym-text hover:bg-gym-border/50 transition-colors disabled:opacity-50"
              >
                {uploadingLogo ? (
                  <div className="w-4 h-4 border-2 border-gym-primary border-t-transparent rounded-full animate-spin" />
                ) : (
                  <Upload className="w-4 h-4" />
                )}
                {config.logo_url ? messages.configuracion.cambiarLogo : messages.configuracion.subirLogo}
              </button>
              {sinPerfil && <p className="text-xs text-gym-muted mt-2">{messages.configuracion.guardaAntesDeLogo}</p>}
            </div>
          </div>

          <Input id="gym-name" name="gym_name" label={messages.configuracion.gymName} placeholder="Mi Gym" value={config.gym_name || ""} onChange={(e) => setConfig({ ...config, gym_name: e.target.value })} />
          <Input id="max-members" name="max_members" label={messages.configuracion.maxMembers} type="number" placeholder="100" value={config.max_members || ""} onChange={(e) => setConfig({ ...config, max_members: parseInt(e.target.value) || 0 })} min="1" />
          <Input id="address" name="address" label={messages.configuracion.address} placeholder="" value={config.address || ""} onChange={(e) => setConfig({ ...config, address: e.target.value })} />
          <Input id="phone-number" name="phone_number" label={messages.configuracion.phoneNumber} placeholder="+584261234567" value={config.phone_number || ""} onChange={(e) => setConfig({ ...config, phone_number: e.target.value })} />
          <Input id="contact-email" name="contact_email" label={messages.configuracion.contactEmail} placeholder="gym@email.com" type="email" value={config.contact_email || ""} onChange={(e) => setConfig({ ...config, contact_email: e.target.value })} />
          <Input id="schedule" name="schedule" label={messages.configuracion.schedule} placeholder="Lun-Vie 6am-10pm" value={config.schedule || ""} onChange={(e) => setConfig({ ...config, schedule: e.target.value })} />
        </CardContent>
      </Card>

      {/* Datos del Propietario */}
      <Card className="neon-card relative z-10">
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <User className="w-5 h-5 text-gym-secondary" /> {messages.configuracion.propietario}
          </CardTitle>
          <p className="text-xs text-gym-muted -mt-2">{messages.configuracion.propietarioDesc}</p>
        </CardHeader>
        <CardContent className="space-y-4">
          <Input id="owner-name" name="owner_name" label={`${messages.configuracion.ownerName} *`} placeholder="Tu nombre" value={config.owner_name || ""} onChange={(e) => setConfig({ ...config, owner_name: e.target.value })} required />
          <Input id="owner-email" name="owner_email" label={`${messages.configuracion.ownerEmail} *`} placeholder="tu@email.com" type="email" value={config.owner_email || ""} onChange={(e) => setConfig({ ...config, owner_email: e.target.value })} required />
          <Input id="owner-phone" name="owner_phone" label={messages.configuracion.ownerPhone} placeholder="+584261234567" value={config.owner_phone || ""} onChange={(e) => setConfig({ ...config, owner_phone: e.target.value })} />
        </CardContent>
      </Card>

      {/* Métodos de Pago */}
      <Card ref={metodosRef} className="neon-card relative z-10">
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <CreditCard className="w-5 h-5 text-gym-secondary" /> {messages.configuracion.metodosPago}
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <p className="text-sm text-gym-muted">{messages.configuracion.configuraMetodos}</p>

          {metodos.map((metodo) => {
            const info = metodoLabels[metodo.payment_method];
            const isLocked = info?.locked;
            const isDisabled = isLocked;
            return (
              <div
                key={metodo.payment_method}
                className={`p-4 rounded-xl border transition-all ${
                  metodo.is_active
                    ? "bg-gym-bg border-gym-border/50"
                    : "bg-gym-bg/30 border-gym-border/30"
                } ${isLocked ? "opacity-50" : ""}`}
              >
                <div className="flex items-center justify-between mb-3">
                  <div className="flex items-center gap-3">
                    <span className="text-xl">{info?.icon}</span>
                    <div>
                      <div className="flex items-center gap-2 flex-wrap">
                        <p className="font-medium text-gym-text">{info?.label}</p>
                        {metodo.payment_method === "bs" && (
                          <button
                            type="button"
                            onClick={() => setModalBcvAbierta(true)}
                            title={messages.configuracion.bcvAyuda}
                            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-gym-primary text-white hover:opacity-90 transition-opacity"
                          >
                            <Landmark className="w-3.5 h-3.5" />
                            {messages.configuracion.bcvBoton}
                          </button>
                        )}
                      </div>
                      {isLocked && <p className="text-xs text-gym-muted">{messages.configuracion.proximamente}</p>}
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={isDisabled}
                      onClick={() => handleToggleMetodo(metodo.payment_method)}
                      className={`w-11 h-6 rounded-full flex items-center px-1 transition-all ${
                        metodo.is_active ? "bg-gym-primary justify-end" : "bg-gym-border justify-start"
                      } ${isDisabled ? "cursor-not-allowed opacity-50" : "cursor-pointer hover:opacity-90"}`}
                    >
                      <div className={`w-5 h-5 rounded-full transition-all ${metodo.is_active ? "bg-white" : "bg-gym-muted"}`} />
                    </button>
                  </div>
                </div>
                {metodo.is_active && (
                  <div className="grid grid-cols-2 gap-3">
                    <Input
                      id={`monthly-${metodo.payment_method}`}
                      name={`monthly_${metodo.payment_method}`}
                      label={messages.configuracion.mensualidad}
                      type="number"
                      placeholder="0"
                      value={metodo.amount_monthly || ""}
                      onChange={(e) => handleUpdateMonto(metodo.payment_method, "amount_monthly", parseFloat(e.target.value) || 0)}
                      min="0"
                      step="0.01"
                    />
                    <Input
                      id={`inscription-${metodo.payment_method}`}
                      name={`inscription_${metodo.payment_method}`}
                      label={messages.configuracion.inscripcion}
                      type="number"
                      placeholder="0"
                      value={metodo.amount_inscription || ""}
                      onChange={(e) => handleUpdateMonto(metodo.payment_method, "amount_inscription", parseFloat(e.target.value) || 0)}
                      min="0"
                      step="0.01"
                    />
                  </div>
                )}
                {metodo.is_active && metodo.payment_method === "bs" && (
                  <div className="mt-4 pt-4 border-t border-gym-border/40 space-y-3">
                    <div>
                      <p className="text-sm font-medium text-gym-text">{messages.configuracion.datosBancariosBs}</p>
                      <p className="text-xs text-gym-muted">{messages.configuracion.datosBancariosBsAyuda}</p>
                    </div>
                    <div className="grid grid-cols-2 gap-3">
                      <Input
                        id="bs-banco"
                        name="bs_banco"
                        label={`${messages.configuracion.banco} *`}
                        type="text"
                        placeholder="Banesco"
                        value={config.bs_bank_info?.banco || ""}
                        onChange={(e) => handleUpdateBankInfo("banco", e.target.value)}
                      />
                      <Input
                        id="bs-cedula"
                        name="bs_cedula"
                        label={messages.configuracion.cedulaMovil}
                        type="text"
                        placeholder="V-12345678"
                        value={config.bs_bank_info?.cedula || ""}
                        onChange={(e) => handleUpdateBankInfo("cedula", e.target.value)}
                      />
                      <Input
                        id="bs-telefono"
                        name="bs_telefono"
                        label={messages.configuracion.telefonoMovil}
                        type="text"
                        placeholder="04141234567"
                        value={config.bs_bank_info?.telefono || ""}
                        onChange={(e) => handleUpdateBankInfo("telefono", e.target.value)}
                      />
                      <div className="space-y-1">
                        <label htmlFor="bs-tipo-cuenta" className="block text-sm font-medium text-gym-muted">
                          {messages.configuracion.tipoCuenta}
                        </label>
                        <select
                          id="bs-tipo-cuenta"
                          name="bs_tipo_cuenta"
                          value={config.bs_bank_info?.tipo_cuenta || ""}
                          onChange={(e) => handleUpdateBankInfo("tipo_cuenta", e.target.value as BsBankInfo["tipo_cuenta"])}
                          className="w-full px-4 py-2.5 bg-gym-bg border border-gym-border rounded-xl text-gym-text focus:outline-none focus:ring-2 focus:ring-gym-primary focus:border-transparent transition-all duration-200"
                        >
                          <option value="">{messages.configuracion.tipoCuentaPlaceholder}</option>
                          <option value="ahorro">{messages.configuracion.tipoCuentaAhorro}</option>
                          <option value="corriente">{messages.configuracion.tipoCuentaCorriente}</option>
                        </select>
                      </div>
                      <Input
                        id="bs-numero"
                        name="bs_numero_transferencia"
                        label={`${messages.configuracion.numeroTransferencia} · ${messages.configuracion.numeroTransferenciaAyuda}`}
                        type="text"
                        inputMode="numeric"
                        maxLength={20}
                        placeholder="01340123456789012345"
                        value={config.bs_bank_info?.numero_transferencia || ""}
                        onChange={(e) => handleUpdateBankInfo("numero_transferencia", e.target.value.replace(/\D/g, "").slice(0, 20))}
                      />
                      <Input
                        id="bs-titular"
                        name="bs_titular"
                        label={messages.configuracion.titularCuenta}
                        type="text"
                        placeholder="Nombre y apellido"
                        value={config.bs_bank_info?.titular || ""}
                        onChange={(e) => handleUpdateBankInfo("titular", e.target.value)}
                      />
                    </div>
                  </div>
                )}
                {metodo.is_active && metodo.payment_method === "bs" && (
                  <p className="mt-2 text-xs text-gym-muted">
                    {messages.configuracion.montosUsd} · {messages.tasas.tasaUsdLabel}:{" "}
                    {tasas[0]
                      ? messages.tasas.tasaVigenteFormato.replace(
                          "{tasa}",
                          tasas[0].rate_bs.toLocaleString("es-VE", { maximumFractionDigits: 4 })
                        )
                      : messages.tasas.tasaSinRegistro}
                  </p>
                )}
              </div>
            );
          })}
          {metodosActivos.length > 1 && (
            <div className="mt-2 p-4 rounded-xl border border-gym-border/40 bg-gym-bg/30">
              <p className="text-sm font-medium text-gym-text">{messages.configuracion.metodoPorDefecto}</p>
              <p className="text-xs text-gym-muted mb-3">{messages.configuracion.metodoPorDefectoAyuda}</p>
              <div className="flex flex-wrap gap-4">
                {metodosActivos.map((m) => (
                  <label key={m.payment_method} className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="radio"
                      name="metodo_pago_default"
                      value={m.payment_method}
                      checked={seleccionMetodoDefault === m.payment_method}
                      onChange={() =>
                        setConfig((prev) => ({ ...prev, default_payment_method: m.payment_method }))
                      }
                      className="w-4 h-4 text-gym-primary focus:ring-gym-primary"
                    />
                    <span className="text-sm text-gym-text flex items-center gap-1.5">
                      {metodoLabels[m.payment_method].icon} {metodoLabels[m.payment_method].label}
                    </span>
                  </label>
                ))}
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Modo de Cobro */}
      <Card className="neon-card relative z-10">
        <CardContent className="p-4">
          <div>
            <span className="text-sm font-medium text-gym-text">{messages.notificaciones.modoCobro}</span>
            <p className="text-xs text-gym-muted mb-3">{messages.notificaciones.modoCobroDesc}</p>
            <div className="flex flex-wrap gap-4">
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="radio"
                  name="modo_cobro"
                  value="dia_uno"
                  checked={(config.billing_mode || "dia_uno") === "dia_uno"}
                  onChange={() => setConfig({ ...config, billing_mode: "dia_uno" })}
                  className="w-4 h-4 text-gym-primary focus:ring-gym-primary"
                />
                <span className="text-sm text-gym-text">{messages.notificaciones.modoCobroDiaUno}</span>
              </label>
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="radio"
                  name="modo_cobro"
                  value="fecha_inscripcion"
                  checked={config.billing_mode === "fecha_inscripcion"}
                  onChange={() => setConfig({ ...config, billing_mode: "fecha_inscripcion" })}
                  className="w-4 h-4 text-gym-primary focus:ring-gym-primary"
                />
                <span className="text-sm text-gym-text">{messages.notificaciones.modoCobroFechaInscripcion}</span>
              </label>
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Personalización de la App */}
      <Card className="neon-card relative z-10">
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Palette className="w-5 h-5 text-gym-warning" /> {messages.configuracion.personalizacionTitulo}
          </CardTitle>
          <p className="text-xs text-gym-muted -mt-2">{messages.configuracion.personalizacionDesc}</p>
        </CardHeader>
        <CardContent>
          <button
            type="button"
            onClick={() => setModalPersonalizacionAbierta(true)}
            className="flex items-center gap-2 px-4 py-2.5 rounded-xl bg-gym-surface border border-gym-border text-sm font-medium text-gym-text hover:border-gym-primary/60 transition-colors"
          >
            <Palette className="w-4 h-4 text-gym-primary" />
            {messages.configuracion.personalizacionBoton}
          </button>
        </CardContent>
      </Card>

      {/* Desktop bottom save button */}
      <div className="hidden sm:flex justify-end">
        <button
          onClick={handleSaveConfig}
          disabled={saving}
          className="flex items-center gap-2 px-5 py-2.5 bg-gym-primary text-gym-bg rounded-xl font-medium hover:bg-gym-primary/90 transition-all disabled:opacity-50"
        >
          {saving ? (
            <div className="w-4 h-4 border-2 border-gym-bg border-t-transparent rounded-full animate-spin" />
          ) : (
            <Save className="w-4 h-4" />
          )}
          {messages.configuracion.guardar}
        </button>
      </div>
    </div>

      {/* Mobile floating save button */}
      <button
        onClick={handleSaveConfig}
        disabled={saving}
        className="sm:hidden fixed bottom-24 right-4 z-[60] w-14 h-14 rounded-full bg-gym-success/80 text-white shadow-lg shadow-gym-success/20 flex items-center justify-center disabled:opacity-40 active:scale-95 transition-all"
      >
        {saving ? (
          <div className="w-5 h-5 border-2 border-white border-t-transparent rounded-full animate-spin" />
        ) : (
          <Save className="w-6 h-6" />
        )}
      </button>

      {/* Logo ampliado */}
      {logoAmpliado && config.logo_url && (
        <div
          className="fixed inset-0 z-[80] bg-black/90 flex items-center justify-center p-4 cursor-zoom-out"
          onClick={() => setLogoAmpliado(false)}
          role="dialog"
          aria-modal="true"
          aria-label={messages.configuracion.verLogoGrande}
        >
          <button
            type="button"
            className="absolute top-4 right-4 p-2 text-white/80 hover:text-white"
            onClick={() => setLogoAmpliado(false)}
            aria-label={messages.common.Close}
          >
            <X className="w-6 h-6" />
          </button>
          {/* eslint-disable-next-line @next/next/no-img-element -- vista ampliada del logo */}
          <img
            src={config.logo_url}
            alt="Logo"
            className="max-w-full max-h-[90vh] object-contain"
            onClick={(e) => e.stopPropagation()}
          />
        </div>
      )}

      <ModalBcv isOpen={modalBcvAbierta} onClose={() => setModalBcvAbierta(false)} />
      <ModalPersonalizacionApp
        isOpen={modalPersonalizacionAbierta}
        onClose={() => setModalPersonalizacionAbierta(false)}
        valores={config}
        onSaved={(parcial) => setConfig((prev) => ({ ...prev, ...parcial }))}
      />
    </>
  );
}
