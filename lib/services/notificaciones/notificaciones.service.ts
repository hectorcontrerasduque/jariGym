import { createClient } from "@/lib/supabase/client";
import { CONFIG_COLUMNS } from "@/lib/features/config/columnas";
import { NOTIF_CONFIG_COLUMNS, NOTIF_LOG_COLUMNS } from "@/lib/features/notificaciones/columnas";
import type { GymConfig, NotificacionConfig, NotificacionLog } from "@/lib/types";

export class NotificacionesService {
  private supabase = createClient();

  // ─── CONFIG GLOBAL ─────────────────────────────

  async getConfigGlobal(): Promise<GymConfig | null> {
    const { data, error } = await this.supabase
      .from("gym_config")
      .select(CONFIG_COLUMNS)
      .limit(1)
      .single();
    if (error || !data) return null;
    return data;
  }

  async updateConfigGlobal(updates: Partial<GymConfig>): Promise<void> {
    const { data: existing } = await this.supabase
      .from("gym_config")
      .select("id")
      .limit(1)
      .single();
    if (!existing) return;
    const { error } = await this.supabase
      .from("gym_config")
      .update({ notifications_enabled: updates.notifications_enabled })
      .eq("id", existing.id);
    if (error) throw error;
  }

  // ─── CONFIG POR TIPO ──────────────────────────

  private defaultConfigs = [
    { notification_type: "miembros_deudores", is_active: true, daily_frequency: false, weekly_frequency: true, biweekly_frequency: false, monthly_frequency: false, days_before: 0, notify_by_email: true, notify_by_whatsapp: false },
    { notification_type: "recordatorio_pago", is_active: true, daily_frequency: false, weekly_frequency: false, biweekly_frequency: true, monthly_frequency: false, days_before: 0, notify_by_email: true, notify_by_whatsapp: false },
    { notification_type: "resumen_dueno", is_active: true, daily_frequency: false, weekly_frequency: true, biweekly_frequency: false, monthly_frequency: false, days_before: 0, notify_by_email: true, notify_by_whatsapp: false },
    { notification_type: "estatus_sistema", is_active: true, daily_frequency: false, weekly_frequency: false, biweekly_frequency: false, monthly_frequency: true, days_before: 0, notify_by_email: true, notify_by_whatsapp: false },
  ];

  async ensureDefaultConfigs(): Promise<void> {
    const { data: existing } = await this.supabase
      .from("notification_config")
      .select("id")
      .limit(1);

    if (existing && existing.length > 0) return;

    const { error } = await this.supabase
      .from("notification_config")
      .insert(this.defaultConfigs);
    if (error) throw error;
  }

  async getNotificacionesConfig(): Promise<NotificacionConfig[]> {
    await this.ensureDefaultConfigs();
    const { data, error } = await this.supabase
      .from("notification_config")
      .select(NOTIF_CONFIG_COLUMNS)
      .order("notification_type");
    if (error) throw error;
    return (data || []) as NotificacionConfig[];
  }

  async getNotificacionConfigByTipo(tipo: string): Promise<NotificacionConfig | null> {
    const { data } = await this.supabase
      .from("notification_config")
      .select(NOTIF_CONFIG_COLUMNS)
      .eq("notification_type", tipo)
      .single();
    return data as NotificacionConfig | null;
  }

  async updateNotificacionConfig(id: string, updates: Partial<NotificacionConfig>): Promise<void> {
    const { error } = await this.supabase
      .from("notification_config")
      .update(updates)
      .eq("id", id);
    if (error) throw error;
  }

  // ─── EJECUTAR NOTIFICACIONES (via API) ────────

  async procesarTodasLasNotificaciones(tipo?: string, forzar = false): Promise<{
    ejecutadas: number;
    enviados: number;
    errores: number;
  }> {
    const { data: { session } } = await this.supabase.auth.getSession();
    const token = session?.access_token;

    const body: Record<string, unknown> = {};
    if (tipo) body.tipo = tipo;
    if (forzar) body.forzar = true;

    const res = await fetch("/api/notificaciones/procesar", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify(body),
    });

    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: "Error desconocido" }));
      throw new Error(err.error || "Error al procesar notificaciones");
    }

    return res.json();
  }

  // ─── DIAGNÓSTICO (via API) ────────────────────

  async ejecutarDiagnostico(): Promise<{
    exitoso: boolean;
    resultados: Array<{
      paso: string;
      estado: "ok" | "error" | "warning";
      detalle: string;
    }>;
  }> {
    const { data: { session } } = await this.supabase.auth.getSession();
    const token = session?.access_token;

    const res = await fetch("/api/notificaciones/diagnostico", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
    });

    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: "Error desconocido" }));
      throw new Error(err.error || "Error al ejecutar diagnóstico");
    }

    return res.json();
  }

  // ─── HISTORIAL ────────────────────────────────

  async getHistorial(limit = 50): Promise<NotificacionLog[]> {
    const { data, error } = await this.supabase
      .from("notification_log")
      .select(`${NOTIF_LOG_COLUMNS}, notification_config(${NOTIF_CONFIG_COLUMNS})`)
      .order("sent_at", { ascending: false })
      .limit(limit);
    if (error) throw error;
    return (data || []) as unknown as NotificacionLog[];
  }
}

export const notificacionesService = new NotificacionesService();
