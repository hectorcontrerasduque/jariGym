import { createClient } from "@supabase/supabase-js";
import { NextResponse } from "next/server";
import { CONFIG_COLUMNS, METODOS_COLUMNS } from "@/lib/features/config/columnas";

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
