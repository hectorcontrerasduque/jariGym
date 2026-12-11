import { createClient } from "@supabase/supabase-js";
import { NextResponse } from "next/server";
import { createClient as createAuthClient } from "@/lib/supabase/server";
import { messages } from "@/lib/messages";
import { getAdminLevel, isFullAdmin } from "@/lib/admin-level";
import { METODOS_SOLO_ID_COLUMNS } from "@/lib/features/config/columnas";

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
      .single();
    if (profile?.role !== "super_admin") {
      return NextResponse.json({ error: messages.toast.noAutorizado }, { status: 403 });
    }

    const serviceSupabase = createClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.SUPABASE_SERVICE_ROLE_KEY!
    );

    const { data: existingConfig } = await serviceSupabase
      .from("gym_config")
      .select("owner_email")
      .single();
    const adminLevel = getAdminLevel(user.email, existingConfig?.owner_email || null, process.env.NEXT_PUBLIC_ADMIN_EMAIL);
    if (!isFullAdmin(adminLevel)) {
      return NextResponse.json({ error: messages.toast.noAutorizado }, { status: 403 });
    }

    const body = await request.json();
    const { config: configUpdates, metodos } = body;

    // Read existing config
    const { data: existing } = await serviceSupabase
      .from("gym_config")
      .select("id, owner_name, owner_email, owner_phone")
      .limit(1)
      .single();

    // Handle owner email change
    if (configUpdates?.owner_email && (!existing || configUpdates.owner_email !== existing.owner_email)) {
      if (existing?.owner_email) {
        const { data: oldProfile } = await serviceSupabase
          .from("profiles")
          .select("id")
          .eq("email", existing.owner_email)
          .maybeSingle();
        if (oldProfile) {
          await serviceSupabase
            .from("profiles")
            .update({ activo: false })
            .eq("id", oldProfile.id);
        }
      }

      const { data: { session } } = await supabase.auth.getSession();
      const res = await fetch(`${process.env.NEXT_PUBLIC_SITE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL}/api/auth/ensure-super-admin`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(session?.access_token ? { Authorization: `Bearer ${session.access_token}` } : {}),
        },
        body: JSON.stringify({
          email: configUpdates.owner_email,
          nombre: configUpdates.owner_name,
          inscription_paid: true,
        }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        return NextResponse.json({ error: body.error || "Error creando profile del propietario" }, { status: 500 });
      }
    }

    // Strip read-only fields
    const { id, created_at, updated_at, created_by, updated_by, ...safeUpdates } = configUpdates || {}; // eslint-disable-line @typescript-eslint/no-unused-vars

    // Update or insert config
    if (existing) {
      const { error } = await serviceSupabase
        .from("gym_config")
        .update(safeUpdates)
        .eq("id", existing.id);
      if (error) return NextResponse.json({ error: error.message }, { status: 400 });
    } else {
      const { error } = await serviceSupabase
        .from("gym_config")
        .insert(safeUpdates);
      if (error) return NextResponse.json({ error: error.message }, { status: 400 });
    }

    // Save payment methods
    if (Array.isArray(metodos)) {
      const { data: existingMethods, error: existingMethodsError } = await serviceSupabase
        .from("gym_config_payment_methods")
        .select(METODOS_SOLO_ID_COLUMNS);
      if (existingMethodsError) {
        return NextResponse.json({ error: existingMethodsError.message }, { status: 500 });
      }

      // Versionado temporal: se desactivan los previos y se inserta una fila
      // nueva por cada método activo (varios pueden estar activos a la vez).
      for (const m of existingMethods || []) {
        if (m.is_active) {
          const { error } = await serviceSupabase
            .from("gym_config_payment_methods")
            .update({ is_active: false, effective_to: new Date().toISOString().split("T")[0] })
            .eq("id", m.id);
          if (error) {
            return NextResponse.json({ error: error.message }, { status: 500 });
          }
        }
      }

      const activos = (metodos as Array<{
        payment_method: string;
        amount_monthly: number;
        amount_inscription: number;
        is_active: boolean;
      }>).filter((m) => m.is_active);
      for (const activo of activos) {
        const { error } = await serviceSupabase.from("gym_config_payment_methods").insert({
          payment_method: activo.payment_method,
          amount_monthly: activo.amount_monthly,
          amount_inscription: activo.amount_inscription,
          is_active: true,
          effective_from: new Date().toISOString().split("T")[0],
        });
        if (error) {
          return NextResponse.json({ error: error.message }, { status: 500 });
        }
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

    return NextResponse.json({ success: true, ownerChanges, ownerCreated });
  } catch (err) {
    const msg = err instanceof Error ? err.message : messages.toast.errorGenerico;
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
