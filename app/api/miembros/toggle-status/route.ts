import { createClient } from "@/lib/supabase/server";
import { NextResponse } from "next/server";
import { createClient as createServiceClient } from "@supabase/supabase-js";
import { messages } from "@/lib/messages";
import { actualizarPerfil } from "@/lib/services/miembros/profile.service";

export async function POST(request: Request) {
  try {
    const supabase = await createClient();
    const { data: { user } } = await supabase.auth.getUser();

    if (!user) {
      return NextResponse.json({ error: messages.toast.noAutenticado }, { status: 401 });
    }

    const { data: profileAdmin } = await supabase
      .from("profiles")
      .select("role")
      .eq("id", user.id)
      .single();

    if (profileAdmin?.role !== "super_admin") {
      return NextResponse.json({ error: messages.toast.noAutorizado }, { status: 403 });
    }

    const body = await request.json();
    const { user_id, activar } = body;

    if (!user_id || typeof activar !== "boolean") {
      return NextResponse.json({ error: "Parámetros inválidos" }, { status: 400 });
    }

    const serviceSupabase = createServiceClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.SUPABASE_SERVICE_ROLE_KEY!
    );

    // 1. Actualizar profiles.activo (primitiva centralizada: updated_by = actor)
    let profileData: unknown;
    try {
      profileData = await actualizarPerfil(serviceSupabase, user.id, user_id, { activo: activar });
    } catch (err) {
      const msg = err instanceof Error ? err.message : messages.toast.errorGenerico;
      return NextResponse.json({ error: msg }, { status: 400 });
    }

    // 2. Actualizar auth.users: ban/unban ("876000h" = 100 años; Go duration con unidad)
    const { error: authError } = await serviceSupabase.auth.admin.updateUserById(user_id, {
      ban_duration: activar ? "none" : "876000h",
    });
    if (authError) {
      return NextResponse.json({ error: authError.message }, { status: 500 });
    }

    return NextResponse.json({ profile: profileData });
  } catch (err) {
    const msg = err instanceof Error ? err.message : messages.toast.errorGenerico;
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
