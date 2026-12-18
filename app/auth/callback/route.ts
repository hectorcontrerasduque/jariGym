import { createClient } from "@/lib/supabase/server";
import { createClient as createServiceClient } from "@supabase/supabase-js";
import { NextResponse } from "next/server";
import { messages } from "@/lib/messages";
import { evaluarAcceso, type MotivoDenegacion } from "@/lib/features/auth/domain/acceso";
import { mensajeErrorAuth } from "@/lib/features/auth/domain/errores";
import { actualizarPerfil } from "@/lib/services/miembros/profile.service";

function mensajeDenegacion(motivo: MotivoDenegacion): string {
  switch (motivo) {
    case "otra_cuenta":
      return messages.auth.correoOtroAcceso;
    case "inactivo":
      return messages.auth.userSuspended;
    case "sin_perfil":
    case "no_registrado":
    default:
      return messages.auth.userNotRegistered;
  }
}

export async function GET(request: Request) {
  const { searchParams, origin } = new URL(request.url);
  const code = searchParams.get("code");
  const nextRaw = searchParams.get("next") ?? "/dashboard";
  const allowedPaths = ["/dashboard", "/dashboard/mis-pagos", "/dashboard/perfil", "/dashboard/reportar-pago", "/dashboard/pagos", "/dashboard/miembros", "/dashboard/configuracion", "/reset-password", "/login"];
  const next = allowedPaths.includes(nextRaw) ? nextRaw : "/dashboard";
  const error = searchParams.get("error");
  const errorDescription = searchParams.get("error_description");

  if (error) {
    const msg = mensajeErrorAuth(errorDescription || error) || error;
    return NextResponse.redirect(`${origin}/login?error=${encodeURIComponent(msg)}`);
  }

  if (!code) {
    return NextResponse.redirect(`${origin}/login?error=${encodeURIComponent("auth_failed")}`);
  }

  try {
    const supabase = await createClient();
    const { data: { user }, error: exchangeError } = await supabase.auth.exchangeCodeForSession(code);

    if (exchangeError || !user?.email) {
      return NextResponse.redirect(`${origin}/login?error=${encodeURIComponent("auth_failed")}`);
    }

    if (next === "/login") {
      await supabase.auth.signOut();
      const msg = encodeURIComponent(messages.auth.emailConfirmed);
      return NextResponse.redirect(`${origin}/login?message=${msg}`);
    }

    const serviceSupabase = createServiceClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.SUPABASE_SERVICE_ROLE_KEY!
    );

    const { data: profile } = await serviceSupabase
      .from("profiles")
      .select("id, role, activo, registered")
      .eq("email", user.email.toLowerCase())
      .maybeSingle();

    const acceso = evaluarAcceso(profile, user.id, {
      esTecnico:
        !!process.env.NEXT_PUBLIC_ADMIN_EMAIL &&
        user.email.toLowerCase() === process.env.NEXT_PUBLIC_ADMIN_EMAIL.toLowerCase(),
    });

    if (!acceso.permitido) {
      await supabase.auth.signOut();
      const msg = encodeURIComponent(mensajeDenegacion(acceso.motivo));
      return NextResponse.redirect(`${origin}/login?error=${msg}`);
    }

    const avatarUrl = user.user_metadata?.avatar_url || user.user_metadata?.picture || null;
    if (avatarUrl && profile) {
      try {
        await actualizarPerfil(serviceSupabase, user.id, user.id, { avatar_url: avatarUrl });
      } catch {
        // best-effort: el avatar no debe bloquear el login
      }
    }

    const redirectPath = acceso.esSuperAdmin ? next : (next === "/dashboard" ? "/dashboard/mis-pagos" : next);

    if (acceso.sinPerfil) {
      return NextResponse.redirect(`${origin}/dashboard/configuracion`);
    }

    if (acceso.esSuperAdmin && redirectPath === "/dashboard") {
      const { data: gymConfig } = await supabase
        .from("gym_config")
        .select("id")
        .limit(1)
        .maybeSingle();
      if (!gymConfig) {
        return NextResponse.redirect(`${origin}/dashboard/configuracion`);
      }
    }

    return NextResponse.redirect(`${origin}${redirectPath}`);
  } catch {
    return NextResponse.redirect(`${origin}/login?error=${encodeURIComponent("auth_callback_error")}`);
  }
}
