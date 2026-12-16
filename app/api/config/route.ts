import { createClient } from "@supabase/supabase-js";
import { NextResponse } from "next/server";
import { createClient as createAuthClient } from "@/lib/supabase/server";
import { messages } from "@/lib/messages";
import { getAdminLevel, isFullAdmin } from "@/lib/admin-level";
import { ensureAuthUser } from "@/lib/services/miembros/profile.service";
import { sendWelcomeEmail } from "@/lib/services/email/email.service";
import { CONFIG_COLUMNS, METODOS_COLUMNS } from "@/lib/features/config/columnas";

// El guardado de Config escribe en varias tablas (profiles del tecnico/dueño,
// gym_config y gym_config_payment_methods). Todas esas escrituras van en la RPC
// guardar_config para que sean UNA transaccion: si algo falla, rollback completo.
//
// Unica parte fuera de la transaccion: el auth user del dueño, que lo crea
// GoTrue por HTTP. Si la RPC falla, la ruta borra ese auth user recien creado.
// El correo de bienvenida del dueño se envia recien despues de que la RPC confirma.
export async function POST(request: Request) {
  try {
    const supabase = await createAuthClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) {
      return NextResponse.json({ error: messages.toast.noAutenticado }, { status: 401 });
    }

    const { data: profile } = await supabase
      .from("profiles")
      .select("role")
      .eq("id", user.id)
      .maybeSingle();

    const esTecnico =
      !!user.email &&
      !!process.env.NEXT_PUBLIC_ADMIN_EMAIL &&
      user.email.toLowerCase() === process.env.NEXT_PUBLIC_ADMIN_EMAIL.toLowerCase();

    if (profile?.role !== "super_admin" && !(!profile && esTecnico)) {
      return NextResponse.json({ error: messages.toast.noAutorizado }, { status: 403 });
    }

    const serviceSupabase = createClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.SUPABASE_SERVICE_ROLE_KEY!
    );

    const { data: existingConfig } = await serviceSupabase
      .from("gym_config")
      .select("owner_email")
      .maybeSingle();
    const adminLevel = getAdminLevel(user.email, existingConfig?.owner_email || null, process.env.NEXT_PUBLIC_ADMIN_EMAIL);
    if (!isFullAdmin(adminLevel)) {
      return NextResponse.json({ error: messages.toast.noAutorizado }, { status: 403 });
    }

    const body = await request.json();
    const { config: configUpdates, metodos } = body;

    const { data: existing } = await serviceSupabase
      .from("gym_config")
      .select("id, owner_name, owner_email, owner_phone")
      .limit(1)
      .maybeSingle();

    const { id, created_at, updated_at, created_by, updated_by, ...safeUpdates } = configUpdates || {}; // eslint-disable-line @typescript-eslint/no-unused-vars

    const ownerEmail =
      typeof safeUpdates?.owner_email === "string" ? safeUpdates.owner_email.trim().toLowerCase() : "";
    let ownerId: string | null = null;
    let ownerAuthCreated = false;
    let ownerPassword: string | undefined;

    if (ownerEmail) {
      const { data: ownerProfile } = await serviceSupabase
        .from("profiles")
        .select("id")
        .eq("email", ownerEmail)
        .maybeSingle();

      if (ownerProfile) {
        ownerId = ownerProfile.id;
      } else {
        const ensured = await ensureAuthUser(serviceSupabase, {
          email: ownerEmail,
          full_name: (safeUpdates?.owner_name as string) || ownerEmail,
        });
        ownerId = ensured.id;
        ownerAuthCreated = ensured.created;
        ownerPassword = ensured.password;
      }
    }

    const { data: rpcData, error: rpcError } = await serviceSupabase.rpc("guardar_config", {
      p_config: safeUpdates ?? {},
      p_metodos: Array.isArray(metodos) ? metodos : null,
      p_actor_id: user.id,
      p_actor_email: user.email ?? "",
      p_actor_nombre: (user.user_metadata?.full_name as string) || user.email || "",
      p_owner_id: ownerId,
      p_owner_email: ownerEmail || null,
      p_owner_nombre: (safeUpdates?.owner_name as string) || null,
      p_owner_inscription_paid: true,
    });

    if (rpcError) {
      if (ownerAuthCreated && ownerId) {
        await serviceSupabase.auth.admin.deleteUser(ownerId);
      }
      return NextResponse.json({ error: rpcError.message }, { status: 400 });
    }

    const [{ data: configGuardada }, { data: metodosGuardados }] = await Promise.all([
      serviceSupabase.from("gym_config").select(CONFIG_COLUMNS).limit(1).maybeSingle(),
      serviceSupabase.from("gym_config_payment_methods").select(METODOS_COLUMNS).order("payment_method"),
    ]);

    if (ownerAuthCreated && ownerPassword && ownerEmail) {
      try {
        await sendWelcomeEmail(
          ownerEmail,
          ownerEmail,
          ownerPassword,
          configGuardada?.gym_name || "Gym",
          configGuardada?.logo_url || null,
          undefined,
          false,
          configGuardada?.address || undefined
        );
      } catch {
        // best-effort: la config ya se guardo
      }
    }

    // Cambios en los datos del propietario (para avisarle por correo/push).
    const ownerChanges: Array<{ campo: string; anterior: string; nuevo: string }> = [];
    const agregarCambio = (campo: string, anterior: string, nuevo: string) => {
      if (anterior !== nuevo) ownerChanges.push({ campo, anterior, nuevo });
    };

    const anteriorOwnerName = String(existing?.owner_name ?? "").trim();
    const anteriorOwnerEmail = String(existing?.owner_email ?? "").trim();
    const anteriorOwnerPhone = String(existing?.owner_phone ?? "").trim();
    const nuevoOwnerName = String(safeUpdates?.owner_name ?? "").trim();
    const nuevoOwnerEmail = String(safeUpdates?.owner_email ?? "").trim();
    const nuevoOwnerPhone = String(safeUpdates?.owner_phone ?? "").trim();

    if (safeUpdates && "owner_name" in safeUpdates) {
      agregarCambio("owner_name", anteriorOwnerName, nuevoOwnerName);
    }
    if (safeUpdates && "owner_email" in safeUpdates) {
      agregarCambio("owner_email", anteriorOwnerEmail, nuevoOwnerEmail);
    }
    if (safeUpdates && "owner_phone" in safeUpdates) {
      agregarCambio("owner_phone", anteriorOwnerPhone, nuevoOwnerPhone);
    }
    const ownerCreated = anteriorOwnerEmail === "" && nuevoOwnerEmail !== "";
    const tecnicoProvisionado = (rpcData as { tecnico_creado?: boolean } | null)?.tecnico_creado === true;

    return NextResponse.json({
      success: true,
      ownerChanges,
      ownerCreated,
      tecnicoProvisionado,
      config: configGuardada ?? null,
      metodos: metodosGuardados ?? [],
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : messages.toast.errorGenerico;
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
