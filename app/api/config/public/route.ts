import { createClient } from "@supabase/supabase-js";
import { NextResponse } from "next/server";

const CONFIG_COLUMNS =
  "id, logo_url, gym_name, max_members, address, phone_number, contact_email, schedule, " +
  "owner_name, owner_email, owner_phone, billing_mode, notifications_enabled, push_enabled, " +
  "created_at, updated_at, created_by, updated_by, color_primario, color_secundario, " +
  "color_fondo, color_fuente, font_family, color_superficie, color_borde, bs_bank_info, " +
  "default_payment_method";

const METODOS_COLUMNS =
  "id, payment_method, amount_monthly, amount_inscription, is_active, effective_from, " +
  "effective_to, created_at, updated_at";

const CACHE_CONTROL = "public, max-age=30, s-maxage=300, stale-while-revalidate=600";

export async function GET() {
  const supabase = createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!
  );

  const [configResult, metodosResult] = await Promise.all([
    supabase.from("gym_config").select(CONFIG_COLUMNS).limit(1).maybeSingle(),
    supabase.from("gym_config_payment_methods").select(METODOS_COLUMNS).order("payment_method"),
  ]);

  const headers =
    configResult.error || metodosResult.error ? undefined : { "Cache-Control": CACHE_CONTROL };

  return NextResponse.json(
    {
      config: configResult.data || null,
      metodos: metodosResult.data || [],
    },
    { headers }
  );
}
