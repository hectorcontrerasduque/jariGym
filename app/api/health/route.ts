import { createClient } from "@supabase/supabase-js";
import { NextResponse } from "next/server";

/**
 * Ping de salud: consulta mínima a la DB (service role) para mantener el
 * proyecto de Supabase despierto (el plan Free se pausa tras 7 días sin
 * actividad) y para monitores externos. Sin caché: cada petición toca la DB.
 */
export async function GET() {
  const supabase = createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!
  );

  const { error } = await supabase
    .from("gym_config")
    .select("id", { head: true })
    .limit(1);

  return NextResponse.json(
    { ok: !error, db: error ? "down" : "up" },
    { status: error ? 503 : 200, headers: { "Cache-Control": "no-store" } }
  );
}
