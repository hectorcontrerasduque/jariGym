import { createClient } from "@supabase/supabase-js";
import { NextResponse } from "next/server";
import { messages } from "@/lib/messages";
import { applyRateLimit } from "@/lib/middleware/rate-limit";
import { ensureAuthUser } from "@/lib/services/miembros/profile.service";

// Asegura el auth user del superadmin tecnico para el primer login con Google
// cuando el signup publico esta desactivado. No recibe input: el unico correo
// posible es NEXT_PUBLIC_ADMIN_EMAIL. No crea profile: eso lo hace la RPC de
// Config cuando el tecnico guarda la configuracion inicial.
export async function POST(request: Request) {
  const rateLimitResponse = await applyRateLimit(request, {
    max: 5,
    windowMs: 20 * 60 * 1000,
    prefix: "auth",
  });
  if (rateLimitResponse) return rateLimitResponse;

  const adminEmail = process.env.NEXT_PUBLIC_ADMIN_EMAIL;
  if (!adminEmail) {
    return NextResponse.json({ ok: true });
  }

  try {
    const serviceSupabase = createClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.SUPABASE_SERVICE_ROLE_KEY!
    );

    await ensureAuthUser(serviceSupabase, {
      email: adminEmail,
      full_name: "Superadmin técnico",
    });

    return NextResponse.json({ ok: true });
  } catch {
    return NextResponse.json({ error: messages.toast.errorGenerico }, { status: 500 });
  }
}
