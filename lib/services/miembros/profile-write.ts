import type { SupabaseClient } from "@supabase/supabase-js";

// ─── PRIMITIVAS CENTRALIZADAS DE ESCRITURA EN profiles ──────────────────────
// Todo INSERT/UPDATE sobre profiles desde server debe pasar por aquí (service
// role: el trigger `set_audit_fields` no puede rellenar nada sin JWT).
//
// Invariante de auditoría:
//   INSERT → created_by = actor (obligatorio); updated_by no se toca.
//   UPDATE → updated_by = actor (obligatorio); created_by queda intacto
//            (los NULL legacy no se rellenan: sin backfill).
// Las escrituras desde el navegador quedan cubiertas por el trigger
// (auth.uid()) como segunda línea de defensa.
//
// Módulo sin dependencias de email/nodemailer: es alcanzable desde el
// navegador (pagos → recalcularInscripcion → aquí).

/** Campos que jamás se aceptan en un update: identidad y auditoría. */
const CAMPOS_BLOQUEADOS = new Set([
  "id",
  "created_by",
  "created_at",
  "updated_by",
  "updated_at",
]);

export interface CambiosPerfil {
  email?: string;
  full_name?: string;
  role?: "super_admin" | "miembro";
  activo?: boolean | null;
  registered?: boolean;
  phone_number?: string | null;
  document_id?: string | null;
  arrival_time?: string | null;
  departure_time?: string | null;
  inscription_paid?: boolean;
  inscription_date?: string | null;
  inscription_amount_paid?: number;
  inscription_admin_note?: string | null;
  start_date?: string;
  avatar_url?: string | null;
}

export interface PerfilAlta {
  id: string;
  email: string;
  full_name: string;
  role?: "super_admin" | "miembro";
  activo?: boolean;
  registered?: boolean;
  inscription_paid?: boolean;
  inscription_date?: string | null;
  inscription_amount_paid?: number;
  start_date?: string;
  avatar_url?: string | null;
  phone_number?: string | null;
  document_id?: string | null;
  arrival_time?: string | null;
  departure_time?: string | null;
  inscription_admin_note?: string | null;
}

function exigirActor(actorId: string): void {
  if (!actorId) throw new Error("actor_required");
}

/** INSERT de profile: `created_by` = actor. */
export async function crearPerfil(
  supabase: SupabaseClient,
  actorId: string,
  perfil: PerfilAlta
) {
  exigirActor(actorId);
  const { data, error } = await supabase
    .from("profiles")
    .upsert({ ...perfil, created_by: actorId }, { onConflict: "id" })
    .select()
    .single();

  if (error) throw error;
  return data;
}

/** UPDATE de profile: `updated_by` = actor. Rechaza campos estructurales. */
export async function actualizarPerfil(
  supabase: SupabaseClient,
  actorId: string,
  id: string,
  cambios: CambiosPerfil
) {
  exigirActor(actorId);
  for (const campo of Object.keys(cambios)) {
    if (CAMPOS_BLOQUEADOS.has(campo)) throw new Error("campo_bloqueado");
  }

  const { data, error } = await supabase
    .from("profiles")
    .update({ ...cambios, updated_by: actorId })
    .eq("id", id)
    .select()
    .single();

  if (error) throw new Error(error.message || "profile_update_failed");
  return data;
}

/**
 * UPDATE de los 3 campos de inscripción + `updated_by`.
 * Best-effort: un fallo aquí no rompe el flujo de pago que lo disparó
 * (mismo comportamiento previo de `recalcularInscripcion`).
 */
export async function actualizarInscripcionPerfil(
  supabase: SupabaseClient,
  actorId: string,
  userId: string,
  estado: { cubierta: boolean; montoPagado: number }
): Promise<void> {
  exigirActor(actorId);
  await supabase
    .from("profiles")
    .update({
      inscription_paid: estado.cubierta,
      inscription_amount_paid: estado.montoPagado,
      inscription_date: estado.cubierta ? new Date().toISOString().split("T")[0] : null,
      updated_by: actorId,
    })
    .eq("id", userId);
}

/** Promueve un profile existente a super_admin (rol + estado + nombre). */
export async function promoverSuperAdmin(
  supabase: SupabaseClient,
  actorId: string,
  id: string,
  fullName: string
) {
  return actualizarPerfil(supabase, actorId, id, {
    role: "super_admin",
    activo: true,
    registered: true,
    full_name: fullName,
  });
}
