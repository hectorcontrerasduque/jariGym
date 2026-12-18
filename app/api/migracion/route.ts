import { createClient } from "@supabase/supabase-js";
import { NextResponse } from "next/server";
import { messages } from "@/lib/messages";
import { createClient as createAuthClient } from "@/lib/supabase/server";
import { sendWelcomeEmail } from "@/lib/services/email/email.service";

import { sanitizeOrFilter } from "@/lib/utils/sanitize";
import { applyRateLimit } from "@/lib/middleware/rate-limit";
import { createOrUpdateUser, actualizarPerfil } from "@/lib/services/miembros/profile.service";
import { calcularMontoInscripcionAprobado } from "@/lib/features/pagos/inscription-amount";

export async function POST(request: Request) {
  const rateLimitResponse = await applyRateLimit(request, {
    max: 5,
    windowMs: 20 * 60 * 1000,
    prefix: "auth",
  });
  if (rateLimitResponse) return rateLimitResponse;

  const authClient = await createAuthClient();
  const { data: { user } } = await authClient.auth.getUser();
  if (!user) {
    return NextResponse.json({ error: messages.toast.noAutenticado }, { status: 401 });
  }

  const { data: actor } = await authClient
    .from("profiles")
    .select("role")
    .eq("id", user.id)
    .single();
  if (actor?.role !== "super_admin") {
    return NextResponse.json({ error: messages.toast.noAutorizado }, { status: 403 });
  }

  try {
    const { nombreCompleto, phone_number, correo, password, selectedNombre, currentPassword } =
      await request.json();

    if (!nombreCompleto || !correo) {
      return NextResponse.json({ error: messages.migracion.camposRequeridos }, { status: 400 });
    }

    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!emailRegex.test(correo)) {
      return NextResponse.json({ error: messages.migracion.emailInvalidError }, { status: 400 });
    }

    if (password && (typeof password !== "string" || password.length < 6)) {
      return NextResponse.json({ error: messages.migracion.passwordMinError }, { status: 400 });
    }

    const nombre = nombreCompleto.trim().toUpperCase();
    const email = correo.toLowerCase().trim();
    const profileNombre = selectedNombre ? selectedNombre.trim().toUpperCase() : nombre;
    const whatsappFormatted = phone_number && !phone_number.startsWith("+") ? `+58${phone_number}` : phone_number;

    const supabase = createClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.SUPABASE_SERVICE_ROLE_KEY!
    );

    // Solo el dueño de una cuenta existente puede asociarle pagos de migración.
    // Sin esta prueba, un anónimo podría actualizar el perfil de otro miembro
    // (por correo) y ejecutar el RPC de pagos sobre su user_id.
    const { data: perfilExistente } = await supabase
      .from("profiles")
      .select("id")
      .ilike("email", email)
      .maybeSingle();

    if (perfilExistente) {
      if (typeof currentPassword !== "string" || currentPassword.length === 0) {
        return NextResponse.json(
          { error: messages.migracion.cuentaExistente },
          { status: 409 }
        );
      }

      const anonClient = createClient(
        process.env.NEXT_PUBLIC_SUPABASE_URL!,
        process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
        { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } }
      );
      const { data: verificacion, error: verificacionError } =
        await anonClient.auth.signInWithPassword({ email, password: currentPassword });

      if (verificacionError || !verificacion?.user) {
        return NextResponse.json(
          { error: messages.migracion.currentPasswordIncorrect },
          { status: 401 }
        );
      }
    }

    const { data: configCheck } = await supabase
      .from("gym_config")
      .select("id")
      .limit(1)
      .maybeSingle();

    if (!configCheck) {
      return NextResponse.json(
        { error: messages.migracion.configFaltante },
        { status: 400 }
      );
    }

    const { data: metodoEfectivo } = await supabase
      .from("gym_config_payment_methods")
      .select("amount_monthly, amount_inscription")
      .eq("payment_method", "efectivo")
      .eq("is_active", true)
      .maybeSingle();

    if (!metodoEfectivo) {
      return NextResponse.json(
        { error: messages.migracion.metodoPagoNoConfigurado },
        { status: 400 }
      );
    }

    const montoMensual = metodoEfectivo.amount_monthly || 0;
    const montoInscripcion = metodoEfectivo.amount_inscription || 0;

    if (montoMensual <= 0) {
      return NextResponse.json(
        { error: messages.migracion.montoMensualCero },
        { status: 400 }
      );
    }

    const searchName = selectedNombre || nombre;
    const words = searchName.split(/\s+/).filter((w: string) => w.length >= 1);
    let migracionRecords;

    if (words.length > 0) {
      // SECURITY: Sanitize input for PostgREST .or() to prevent injection
      const orFilter = sanitizeOrFilter(words);
      
      const { data, error: migracionError } = await supabase
        .from("migracion")
        .select("id, nombre, correo, estado, mes_pagar, anio_pagar, migrado")
        .or(orFilter)
        .eq("migrado", "no")
        .order("mes_pagar", { ascending: true });

      if (migracionError || !data || data.length === 0) {
        // Check if records exist but are already migrated
        const { data: migratedData } = await supabase
          .from("migracion")
          .select("nombre")
          .or(orFilter)
          .eq("migrado", "si")
          .limit(1);

        if (migratedData && migratedData.length > 0) {
          return NextResponse.json({ error: messages.migracion.yaMigrado }, { status: 400 });
        }
        return NextResponse.json({ error: messages.migracion.noResults }, { status: 404 });
      }

      // Only keep records that exactly match the selected name (no cross-name contamination)
      const exactMatchName = searchName.trim().toUpperCase();
      migracionRecords = data.filter((r) => r.nombre.toUpperCase() === exactMatchName);

      if (migracionRecords.length === 0) {
        // Check if exact name exists but already migrated
        const { data: migratedExact } = await supabase
          .from("migracion")
          .select("nombre")
          .or(orFilter)
          .eq("migrado", "si")
          .limit(1);

        if (migratedExact && migratedExact.length > 0) {
          return NextResponse.json({ error: messages.migracion.yaMigrado }, { status: 400 });
        }
        return NextResponse.json({ error: messages.migracion.noResults }, { status: 404 });
      }

      // Solo se migran los registros cuyo correo es el que se está reclamando.
      // Evita usar un nombre público con un correo propio para quedarse con los
      // pagos de otra persona con el mismo nombre.
      migracionRecords = migracionRecords.filter(
        (r) => typeof r.correo === "string" && r.correo.trim().toLowerCase() === email
      );

      if (migracionRecords.length === 0) {
        return NextResponse.json(
          { error: messages.migracion.correoNoRegistrado },
          { status: 403 }
        );
      }
    } else {
      return NextResponse.json({ error: messages.migracion.noResults }, { status: 404 });
    }

    // Only process records with estado "pagado" or "suspendido" (skip "debe")
    const migrablesRecords = migracionRecords.filter(
      (r) => r.estado === "pagado" || r.estado === "suspendido"
    );

    if (migrablesRecords.length === 0) {
      // All records are "debe" — create profile + auth.user only, no pagos
      const onlyDebeRecords = migracionRecords.every((r) => r.estado === "debe");
      if (!onlyDebeRecords) {
        return NextResponse.json(
          { error: messages.migracion.sinRegistrosMigrables },
          { status: 400 }
        );
      }

      const fechaInicioCalc = `${new Date().getFullYear()}-01-01`;

      let isNewUser = false;
      try {
        const result = await createOrUpdateUser(supabase, {
          email,
          full_name: profileNombre,
          password: password || undefined,
          phone_number: whatsappFormatted,
          start_date: fechaInicioCalc,
          sendWelcome: false,
          actorId: user.id,
        });
        isNewUser = result.isNewAuthUser;
      } catch (err: unknown) {
        if (err instanceof Error && err.message === "email_duplicate") {
          return NextResponse.json(
            { error: messages.migracion.cuentaExistente },
            { status: 409 }
          );
        }
        return NextResponse.json({ error: messages.migracion.errorServidor }, { status: 500 });
      }

      // Mark debe records as migrated (no pagos created)
      const debeIds = migracionRecords.map((r) => Number(r.id));
      await supabase
        .from("migracion")
        .update({ migrado: "si" })
        .in("id", debeIds);

      // Send welcome email
      let welcomeEmailSent = false;
      if (isNewUser) {
        let gymName = "GymApp";
        let gymLogo: string | null = null;
        try {
          const { data: config } = await supabase
            .from("gym_config")
            .select("gym_name, logo_url")
            .maybeSingle();
          if (config?.gym_name) gymName = config.gym_name;
          if (config?.logo_url) gymLogo = config.logo_url;
        } catch { /* silent */ }
        try {
          await sendWelcomeEmail(email, email, password, gymName, gymLogo);
          welcomeEmailSent = true;
        } catch { /* silent */ }
      }

      return NextResponse.json({
        success: true,
        email,
        existingUser: !isNewUser,
        pagosCreados: 0,
        pagosActualizados: 0,
        welcomeEmailSent,
      });
    }

    let userId: string;
    let isNewUser = false;

    // Calculate fecha_inicio from first pagado record
    const sortedForInsc = [...migrablesRecords].sort((a, b) => {
      if (a.anio_pagar !== b.anio_pagar) return a.anio_pagar - b.anio_pagar;
      return a.mes_pagar - b.mes_pagar;
    });
    const firstPagadoInsc = sortedForInsc.find((r) => r.estado === "pagado");
    const fechaInicioCalc = firstPagadoInsc
      ? `${firstPagadoInsc.anio_pagar}-${String(firstPagadoInsc.mes_pagar).padStart(2, "0")}-01`
      : `${new Date().getFullYear()}-01-01`;

    try {
      const result = await createOrUpdateUser(supabase, {
        email,
        full_name: profileNombre,
        password: password || undefined,
        phone_number: whatsappFormatted,
        start_date: fechaInicioCalc,
        sendWelcome: false,
        actorId: user.id,
      });
      userId = result.userId;
      isNewUser = result.isNewAuthUser;
    } catch (err: unknown) {
      if (err instanceof Error && err.message === "email_duplicate") {
        return NextResponse.json(
          { error: messages.migracion.cuentaExistente },
          { status: 409 }
        );
      }
      return NextResponse.json({ error: messages.migracion.errorServidor }, { status: 500 });
    }

    // Sort records by year and month
    const sortedRecords = [...migrablesRecords].sort((a, b) => {
      if (a.anio_pagar !== b.anio_pagar) return a.anio_pagar - b.anio_pagar;
      return a.mes_pagar - b.mes_pagar;
    });

    // Determine which records to process:
    // - All "pagado" records → aprobado
    // - "suspendido" records that come AFTER the first "pagado" → suspendido
    // - "suspendido" records BEFORE the first "pagado" → skip
    let foundFirstPagado = false;
    const recordsToProcess = [];
    for (const record of sortedRecords) {
      if (record.estado === "pagado") {
        foundFirstPagado = true;
        recordsToProcess.push(record);
      } else if (record.estado === "suspendido" && foundFirstPagado) {
        recordsToProcess.push(record);
      }
    }

    // Build pago records for RPC transaction
    const pagoRecords = recordsToProcess.map((record) => ({
      mes: record.mes_pagar,
      anio: record.anio_pagar,
      estado: record.estado,
    }));

    const migracionIds = migrablesRecords.map((r) => Number(r.id));

    // Execute payment creation + inscription + migration marking in a single transaction
    const { data: rpcResult, error: rpcError } = await supabase.rpc("migrar_miembro_pago", {
      p_user_id: userId,
      p_pago_records: pagoRecords,
      p_monto_mensual: montoMensual,
      p_monto_inscripcion: montoInscripcion,
      p_migracion_ids: migracionIds,
      p_fecha_inicio: fechaInicioCalc,
      p_whatsapp: whatsappFormatted,
      p_correo: email,
    });

    if (rpcError) {
      // Rollback: if we created a new auth user, delete it (profile cascades via FK)
      if (isNewUser && userId) {
        await supabase.auth.admin.deleteUser(userId);
      }
      return NextResponse.json({ error: messages.migracion.errorServidor }, { status: 500 });
    }

    const pagosCreados = rpcResult?.pagos_creados || 0;
    const pagosActualizados = rpcResult?.pagos_actualizados || 0;

    const hasMigratedPayments = pagosCreados > 0 || pagosActualizados > 0;

    try {
      const inscriptionAmount = await calcularMontoInscripcionAprobado(supabase, userId);
      await actualizarPerfil(supabase, user.id, userId, {
        inscription_amount_paid: inscriptionAmount,
      });
    } catch {
      /* best-effort: la migración ya se completó en el RPC */
    }

    let welcomeEmailSent = false;

    if (isNewUser || hasMigratedPayments) {
      let gymName = "GymApp";
      let gymLogo: string | null = null;
      try {
        const { data: config } = await supabase
          .from("gym_config")
          .select("gym_name, logo_url")
          .maybeSingle();
        if (config?.gym_name) gymName = config.gym_name;
        if (config?.logo_url) gymLogo = config.logo_url;
      } catch {
        // silent
      }

      if (isNewUser) {
        try {
          await sendWelcomeEmail(email, email, password, gymName, gymLogo);
          welcomeEmailSent = true;
        } catch {
          // silent
        }
      }
    }

    return NextResponse.json({
      success: true,
      email,
      existingUser: !isNewUser,
      pagosCreados,
      pagosActualizados,
      welcomeEmailSent,
    });
  } catch {
    return NextResponse.json({ error: messages.migracion.errorServidor }, { status: 500 });
  }
}
