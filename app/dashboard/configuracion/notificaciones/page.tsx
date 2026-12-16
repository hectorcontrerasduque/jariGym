"use client";

import { useEffect, useState } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { notificacionesService } from "@/lib/services/notificaciones/notificaciones.service";

import {
  Save,
  Users,
  Clock,
  BarChart3,
  Activity,
  Play,
  Stethoscope,
  CheckCircle,
  XCircle,
  Send,
} from "lucide-react";
import { showToast } from "@/components/ui/toast";
import { confirmar } from "@/components/ui/confirm";
import { Loader } from "@/components/ui/loader";
import { messages } from "@/lib/messages";
import { horarioNotificaciones } from "@/lib/features/notificaciones/horario";
import { fetchConfigPublica } from "@/lib/features/config/public-client";
import type { GymConfig, NotificacionConfig, NotificacionLog } from "@/lib/types";

const tipoLabels: Record<string, { label: string; icon: React.ReactNode; desc: string }> = {
  miembros_deudores: {
    label: "Miembros Morosos",
    icon: <Users className="w-5 h-5 text-red-500" />,
    desc: "Notifica a miembros con pagos pendientes",
  },
  recordatorio_pago: {
    label: "Recordatorio de Pago",
    icon: <Clock className="w-5 h-5 text-yellow-500" />,
    desc: "Avisa antes de que venza la membresia",
  },
  resumen_dueno: {
    label: "Resumen al Propietario",
    icon: <BarChart3 className="w-5 h-5 text-blue-500" />,
    desc: "Resumen de pagos para el propietario",
  },
  estatus_sistema: {
    label: "Estado del Sistema",
    icon: <Activity className="w-5 h-5 text-green-500" />,
    desc: "Reporte tecnico del sistema",
  },
};

const mesesNombres = ["Ene", "Feb", "Mar", "Abr", "May", "Jun", "Jul", "Ago", "Sep", "Oct", "Nov", "Dic"];

const horario = horarioNotificaciones();

export default function NotificacionesPage() {
  const [gymConfig, setGymConfig] = useState<Partial<GymConfig>>({});
  const [configs, setConfigs] = useState<NotificacionConfig[]>([]);
  const [historial, setHistorial] = useState<NotificacionLog[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [executing, setExecuting] = useState(false);
  const [executingTipo, setExecutingTipo] = useState<string | null>(null);
  const [diagnosticing, setDiagnosticing] = useState(false);

  useEffect(() => {
    let active = true;
    Promise.all([
      fetchConfigPublica().then(({ config }) => config),
      notificacionesService.getNotificacionesConfig(),
      notificacionesService.getHistorial(4),
    ])
      .then(([configData, configsData, historialData]) => {
        if (active) {
          if (configData) setGymConfig(configData);
          setConfigs(configsData);
          setHistorial(historialData);
        }
      })
      .catch(() => {
        if (active) showToast(messages.toast.errorCargaDatos, "error");
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const handleToggleConfig = (id: string, field: string, value: boolean) => {
    setConfigs(configs.map((c) => (c.id === id ? { ...c, [field]: value } : c)));
  };

  const handleAnticipacionChange = (id: string, value: number) => {
    setConfigs(configs.map((c) => (c.id === id ? { ...c, days_before: value } : c)));
  };

  const handleSave = async () => {
    setSaving(true);
    try {
      const res = await fetch("/api/config", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ config: { notifications_enabled: gymConfig.notifications_enabled } }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({ error: "Error desconocido" }));
        throw new Error(err.error || "Error guardando");
      }

      for (const config of configs) {
        await notificacionesService.updateNotificacionConfig(config.id, {
          is_active: config.is_active,
          daily_frequency: config.daily_frequency,
          weekly_frequency: config.weekly_frequency,
          biweekly_frequency: config.biweekly_frequency,
          monthly_frequency: config.monthly_frequency,
          days_before: config.days_before,
          notify_by_email: config.notify_by_email,
          notify_by_whatsapp: false,
        });
      }

      showToast(messages.notificaciones.guardada, "success");
    } catch {
      showToast(messages.notificaciones.errorGuardar, "error");
    } finally {
      setSaving(false);
    }
  };

  const refreshHistorial = async () => {
    const historialData = await notificacionesService.getHistorial(4);
    setHistorial(historialData);
  };

  const handleEjecutarAhora = async () => {
    const confirmado = await confirmar({
      mensaje: "¿Ejecutar notificaciones ahora? Se enviarán los correos pendientes según la frecuencia configurada.",
      textoConfirmar: messages.common.ejecutar,
    });
    if (!confirmado) return;
    setExecuting(true);
    try {
      const resultado = await notificacionesService.procesarTodasLasNotificaciones(undefined, true);
      if (resultado.errores > 0) {
        showToast(messages.notificaciones.ejecutado + " (" + resultado.errores + " errores)", "warning");
      } else {
        showToast(messages.notificaciones.ejecutado, "success");
      }
      await refreshHistorial();
    } catch {
      showToast(messages.notificaciones.errorEjecutar, "error");
    } finally {
      setExecuting(false);
    }
  };

  const handleEjecutarTipo = async (tipo: string) => {
    setExecutingTipo(tipo);
    try {
      const resultado = await notificacionesService.procesarTodasLasNotificaciones(tipo, true);
      // eslint-disable-next-line security/detect-object-injection
      const label = tipoLabels[tipo]?.label || tipo;
      if (resultado.errores > 0) {
        showToast(`${label}: ${String(resultado.enviados)} enviados (${String(resultado.errores)} errores)`, "warning");
      } else {
        showToast(`${label}: ${String(resultado.enviados)} notificación(es) enviada(s)`, "success");
      }
      await refreshHistorial();
    } catch {
      showToast(messages.notificaciones.errorEjecutar, "error");
    } finally {
      setExecutingTipo(null);
    }
  };

  const handleDiagnostico = async () => {
    const confirmado = await confirmar({
      mensaje: "¿Enviar diagnóstico? Se enviará un correo de prueba con el estado del sistema.",
      textoConfirmar: messages.common.enviar,
    });
    if (!confirmado) return;
    setDiagnosticing(true);
    try {
      await notificacionesService.ejecutarDiagnostico();
      showToast(messages.notificaciones.diagnosticoEnviado, "success");
    } catch {
      showToast(messages.notificaciones.errorDiagnostico, "error");
    } finally {
      setDiagnosticing(false);
    }
  };

  const isLoading = saving || executing || diagnosticing || executingTipo !== null;

  if (loading) {
    return <Loader show={true} />;
  }

  return (
    <>
    <div className="space-y-4 animate-fadeIn relative">
      <Loader show={isLoading} message={saving ? messages.common.guardando : executing || executingTipo ? messages.common.enviandoNotificaciones : diagnosticing ? messages.common.ejecutandoDiagnostico : undefined} variant="overlay" />

      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 relative z-10">
        <div>
          <h1 className="text-2xl font-display font-bold text-gym-text neon-text">
            {messages.notificaciones.title}
          </h1>
          <p className="text-gym-muted text-sm">{messages.notificaciones.subtitle}</p>
        </div>
      </div>

      {/* Global toggle */}
      <Card className="neon-card relative z-10">
        <CardContent className="p-4">
          <div className="flex items-center justify-between">
            <div>
              <span className="text-sm font-medium text-gym-text">{messages.notificaciones.switchGlobal}</span>
              <p className="text-xs text-gym-muted">{messages.notificaciones.switchGlobalDesc}</p>
            </div>
            <label className="relative inline-flex items-center cursor-pointer">
              <input
                type="checkbox"
                className="sr-only peer"
                checked={gymConfig.notifications_enabled || false}
                onChange={async (e) => {
                  const newValue = e.target.checked;
                  setGymConfig({ ...gymConfig, notifications_enabled: newValue });
                  try {
                    const res = await fetch("/api/config", {
                      method: "POST",
                      headers: { "Content-Type": "application/json" },
                      credentials: "include",
                      body: JSON.stringify({ config: { notifications_enabled: newValue } }),
                    });
                    if (!res.ok) {
                      const err = await res.json().catch(() => ({ error: "Error desconocido" }));
                      throw new Error(err.error || "Error guardando");
                    }
                  } catch {
                    showToast(messages.notificaciones.errorGuardar, "error");
                    setGymConfig({ ...gymConfig, notifications_enabled: !newValue });
                  }
                }}
              />
              <div className="w-11 h-6 bg-gym-surface peer-focus:outline-none peer-focus:ring-2 peer-focus:ring-gym-primary rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-gym-primary"></div>
            </label>
          </div>
        </CardContent>
      </Card>

      {/* Push toggle (canal independiente del correo) */}
      <Card className="neon-card relative z-10">
        <CardContent className="p-4">
          <div className="flex items-center justify-between gap-4">
            <div>
              <span className="text-sm font-medium text-gym-text">{messages.push.switch}</span>
              <p className="text-xs text-gym-muted">{messages.push.switchDesc}</p>
            </div>
            <label className="relative inline-flex items-center cursor-pointer shrink-0">
              <input
                type="checkbox"
                className="sr-only peer"
                checked={gymConfig.push_enabled || false}
                onChange={async (e) => {
                  const newValue = e.target.checked;
                  setGymConfig({ ...gymConfig, push_enabled: newValue });
                  try {
                    const res = await fetch("/api/config", {
                      method: "POST",
                      headers: { "Content-Type": "application/json" },
                      credentials: "include",
                      body: JSON.stringify({ config: { push_enabled: newValue } }),
                    });
                    if (!res.ok) {
                      const err = await res.json().catch(() => ({}));
                      throw new Error(err.error || messages.push.switchError);
                    }
                    window.dispatchEvent(new CustomEvent("config:updated"));
                  } catch {
                    showToast(messages.push.switchError, "error");
                    setGymConfig({ ...gymConfig, push_enabled: !newValue });
                  }
                }}
              />
              <div className="w-11 h-6 bg-gym-surface peer-focus:outline-none peer-focus:ring-2 peer-focus:ring-gym-primary rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-gym-primary"></div>
            </label>
          </div>
        </CardContent>
      </Card>

      <div className="flex items-start gap-2 p-3 bg-gym-surface border border-gym-border rounded-xl">
        <Clock className="w-4 h-4 mt-0.5 text-gym-primary shrink-0" />
        <div className="text-sm text-gym-muted">
          <span className="font-medium text-gym-text">
            {messages.notificaciones.horario.titulo}:
          </span>{" "}
          {horario?.ventanaVet ? (
            <>
              {messages.notificaciones.horario.diario} {horario.ventanaVet} (
              {messages.notificaciones.horario.zona}) · {horario.ventanaUtc} UTC ·{" "}
              {messages.notificaciones.horario.fuente}.
            </>
          ) : (
            horario?.expresion ?? messages.notificaciones.horario.noDisponible
          )}
          <span className="block text-xs mt-0.5">
            {messages.notificaciones.horario.hobby}
          </span>
        </div>
      </div>

      {gymConfig.notifications_enabled && (
        <>
          <div className="flex justify-end mb-4 sm:hidden">
            <Button onClick={handleSave} loading={saving} className="w-full">
              <Save className="w-4 h-4 mr-2" />
              {messages.notificaciones.guardar}
            </Button>
          </div>
          <div className="hidden sm:flex justify-end mb-4">
            <Button onClick={handleSave} loading={saving}>
              <Save className="w-4 h-4 mr-2" />
              {messages.notificaciones.guardar}
            </Button>
          </div>
        </>
      )}

      {gymConfig.notifications_enabled && <>
        {configs.map((config) => {
          const info = tipoLabels[config.notification_type];
          return (
            <Card key={config.id} className="neon-card relative z-10">
              <CardHeader className="pb-2">
                <CardTitle className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    {info.icon}
                    {info.label}
                  </div>
                  <Button
                    size="sm"
                    onClick={() => handleEjecutarTipo(config.notification_type)}
                    loading={executingTipo === config.notification_type}
                    className="text-xs"
                  >
                    <Send className="w-3 h-3 mr-1" />
                    Ejecutar
                  </Button>
                </CardTitle>
                <p className="text-sm text-gym-muted">{info.desc}</p>
              </CardHeader>
              <CardContent className="space-y-4">
                <div className="flex items-center justify-between p-3 bg-gym-bg rounded-xl">
                  <span className="text-sm font-medium text-gym-text">{messages.notificaciones.habilitado}</span>
                  <label className="relative inline-flex items-center cursor-pointer">
                    <input
                      type="checkbox"
                      className="sr-only peer"
                      checked={config.is_active}
                      onChange={(e) => handleToggleConfig(config.id, "is_active", e.target.checked)}
                    />
                    <div className="w-11 h-6 bg-gym-surface peer-focus:outline-none peer-focus:ring-2 peer-focus:ring-gym-primary rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-gym-primary"></div>
                  </label>
                </div>

                <div>
                  <p className="text-sm font-medium text-gym-text mb-2">{messages.notificaciones.frecuencia}</p>
                  <div className="flex flex-wrap gap-4">
                    {[
                      { field: "daily_frequency", label: messages.notificaciones.diariaS },
                      { field: "weekly_frequency", label: messages.notificaciones.semanaS },
                      { field: "biweekly_frequency", label: messages.notificaciones.quincenalS },
                      { field: "monthly_frequency", label: messages.notificaciones.mensualS },
                    ].map((freq) => (
                      <label key={freq.field} className="flex items-center gap-2 cursor-pointer">
                        <input
                          type="checkbox"
                          className="w-4 h-4 rounded border-gym-border text-gym-primary focus:ring-gym-primary"
                          checked={config[freq.field as keyof NotificacionConfig] as boolean || false}
                          onChange={(e) => handleToggleConfig(config.id, freq.field, e.target.checked)}
                        />
                        <span className="text-sm text-gym-text">{freq.label}</span>
                      </label>
                    ))}
                  </div>
                </div>

                <div>
                  <p className="text-sm font-medium text-gym-text mb-1">{messages.notificaciones.anticipacion}</p>
                  <p className="text-xs text-gym-muted mb-2">{messages.notificaciones.anticipacionDesc}</p>
                  <input
                    type="number"
                    min="0"
                    max="30"
                    value={config.days_before}
                    onChange={(e) => handleAnticipacionChange(config.id, parseInt(e.target.value) || 0)}
                    className="w-20 px-3 py-2 bg-gym-surface border border-gym-border rounded-xl text-gym-text focus:outline-none focus:ring-2 focus:ring-gym-primary"
                  />
                </div>

                <div>
                  <p className="text-sm font-medium text-gym-text mb-2">{messages.notificaciones.canales}</p>
                  <div className="flex gap-4 items-center">
                    <label className="flex items-center gap-2 cursor-pointer">
                      <input
                        type="checkbox"
                        className="w-4 h-4 rounded border-gym-border text-gym-primary focus:ring-gym-primary"
                        checked={config.notify_by_email}
                        onChange={(e) => handleToggleConfig(config.id, "notify_by_email", e.target.checked)}
                      />
                      <span className="text-sm text-gym-text">{messages.notificaciones.email}</span>
                    </label>
                    <span className="inline-flex items-center gap-1 px-2 py-1 text-xs font-medium text-gym-muted bg-gym-surface border border-gym-border rounded-lg opacity-60 cursor-not-allowed">
                      {messages.notificaciones.whatsapp}
                      <span className="text-[10px] bg-gym-border/50 px-1.5 py-0.5 rounded-md ml-1">Próximamente</span>
                    </span>
                  </div>
                </div>
              </CardContent>
            </Card>
          );
        })}

        {/* Acciones */}
        <Card className="neon-card relative z-10">
          <CardContent className="p-4 space-y-3">
            <div className="flex flex-col sm:flex-row gap-3">
              <Button onClick={handleEjecutarAhora} loading={executing} className="flex-1">
                <Play className="w-4 h-4 mr-2" />
                {messages.notificaciones.ejecutarAhora}
              </Button>
              <Button onClick={handleDiagnostico} loading={diagnosticing} className="flex-1">
                <Stethoscope className="w-4 h-4 mr-2" />
                {messages.notificaciones.diagnostico}
              </Button>
            </div>
            <p className="text-xs text-gym-muted">
              <strong>Ejecutar Notificaciones Ahora:</strong> Revisa la frecuencia de cada notificación habilitada y envía los correos pendientes inmediatamente.
            </p>
            <p className="text-xs text-gym-muted">
              <strong>Ejecutar Diagnóstico:</strong> Envía un correo de prueba con un reporte completo del estado del sistema para verificar que el email funciona correctamente.
            </p>
          </CardContent>
        </Card>

        {/* Historial */}
        <Card className="neon-card relative z-10">
          <CardHeader className="pb-2">
            <CardTitle className="text-lg">{messages.notificaciones.historial}</CardTitle>
          </CardHeader>
          <CardContent>
            {historial.length === 0 ? (
              <p className="text-gym-muted text-center py-8">{messages.notificaciones.sinRegistros}</p>
            ) : (
              <div className="max-h-64 overflow-y-auto space-y-2">
                {historial.map((log) => {
                  const tipoConfig = log.notification_config;
                  const tipoInfo = tipoConfig ? tipoLabels[tipoConfig.notification_type] : null;
                  const fecha = new Date(log.sent_at);
                  return (
                    <div key={log.id} className="flex items-center justify-between p-3 bg-gym-bg rounded-xl">
                      <div className="flex items-center gap-3 min-w-0">
                        {log.no_issues ? (
                          <CheckCircle className="w-4 h-4 text-green-500 flex-shrink-0" />
                        ) : (
                          <XCircle className="w-4 h-4 text-red-500 flex-shrink-0" />
                        )}
                        <div className="min-w-0">
                          <p className="text-sm font-medium text-gym-text truncate">{tipoInfo?.label || tipoConfig?.notification_type}</p>
                          <p className="text-xs text-gym-muted">
                            {fecha.getDate()} {mesesNombres[fecha.getMonth()]} {fecha.getHours().toString().padStart(2, "0")}:{fecha.getMinutes().toString().padStart(2, "0")} · {log.members_notified} miembro(s)
                          </p>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </CardContent>
        </Card>
      </>}
    </div>

      {/* Mobile floating save button */}
      {gymConfig.notifications_enabled && (
      <button
        onClick={handleSave}
        disabled={saving}
        className="sm:hidden fixed bottom-24 right-4 z-[60] w-14 h-14 rounded-full bg-gym-success/80 text-white shadow-lg shadow-gym-success/20 flex items-center justify-center disabled:opacity-40 active:scale-95 transition-all"
      >
        {saving ? (
          <div className="w-5 h-5 border-2 border-white border-t-transparent rounded-full animate-spin" />
        ) : (
          <Save className="w-6 h-6" />
        )}
      </button>
      )}
    </>
  );
}
