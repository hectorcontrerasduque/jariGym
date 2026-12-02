import { describe, it, expect } from "vitest";
import {
  agregarLineasRescate,
  analizarTextoComprobante,
  aprenderPatronDeFilas,
  extraerDatos,
  extraerFecha,
  extraerFilasJson,
  extraerMonto,
  extraerBanco,
  extraerNota,
  extraerReferencia,
  obtenerCatalogoPatronesBase,
  parseBancoDeValor,
  parseFechaDeValor,
  parseNumero,
  resolverDatosDesdeFilas,
} from "@/lib/features/pagos/ocr";
import { bancoPorCodigo, bancoPorCodigoEnTexto } from "@/lib/features/pagos/domain/bancos";

describe("ocr — parseNumero (separadores latinos/anglos)", () => {
  it("acepta formato latino (punto miles, coma decimal)", () => {
    expect(parseNumero("1.500.000,00")).toBe(1_500_000);
    expect(parseNumero("1.500.000")).toBe(1_500_000);
    expect(parseNumero("25,50")).toBe(25.5);
  });

  it("acepta formato anglo (coma miles, punto decimal)", () => {
    expect(parseNumero("1,500,000.00")).toBe(1_500_000);
    expect(parseNumero("1,500,000")).toBe(1_500_000);
  });

  it("acepta números simples", () => {
    expect(parseNumero("1500000")).toBe(1_500_000);
    expect(parseNumero("0")).toBe(0);
    expect(parseNumero("")).toBe(0);
    expect(parseNumero("abc")).toBe(0);
  });
});

describe("ocr — extraerMonto", () => {
  it("toma el monto de la línea con etiqueta 'Monto'", () => {
    const texto = "Pago recibido\nReferencia: 001234\nMonto: 1.500.000,00 Bs";
    expect(extraerMonto(texto)).toBe(1_500_000);
  });

  it("ignora códigos pequeños (referencias)", () => {
    const texto = "Ref 001234\nMonto Bs 250000";
    expect(extraerMonto(texto)).toBe(250_000);
  });

  it("devuelve 0 si no hay etiqueta de monto ni Bs", () => {
    expect(extraerMonto("sin montos aquí")).toBe(0);
  });

  it("prefiere el número con Bs sobre un código más largo", () => {
    const texto = "Nro. de operación: 2026031512345678\nMonto: 1.500.000,00 Bs";
    expect(extraerMonto(texto)).toBe(1_500_000);
  });

  it("nunca toma el número de operación como monto", () => {
    const texto = "Banco emisor: BDV\nNro. de operación: 0012345678\nImporte: 2.000.000,00 Bs";
    expect(extraerMonto(texto)).toBe(2_000_000);
  });

  it("acepta el monto con Bs antepuesto", () => {
    expect(extraerMonto("Operación: 9999999999\nTotal Bs 1.250.000,50")).toBe(1_250_000.5);
  });

  it("no confunde el número de destino con el monto", () => {
    const texto = "Destino: 01340123456789012345\nMonto: 1.500.000,00 Bs";
    expect(extraerMonto(texto)).toBe(1_500_000);
  });

  it("sin monto identificable devuelve 0 (no adivina con el número más grande)", () => {
    expect(extraerMonto("Cuenta destino: 01340123456789012345")).toBe(0);
    expect(extraerMonto("Destino: 01340123456789012345")).toBe(0);
  });

  it("acepta el monto etiquetado aunque no lleve Bs", () => {
    expect(extraerMonto("Nro. de operación: 0012345678\nMonto: 1.500.000,00")).toBe(1_500_000);
    expect(extraerMonto("Monto total: 1.500.000,00 Bs")).toBe(1_500_000);
  });

  it("la etiqueta 'Monto' gana sobre otro número con Bs", () => {
    const texto = "Saldo: 5.000.000,00 Bs\nMonto: 1.500.000,00 Bs";
    expect(extraerMonto(texto)).toBe(1_500_000);
  });
});

describe("ocr — extraerBanco", () => {
  it("detecta bancos venezolanos conocidos", () => {
    expect(extraerBanco("BANCO MERCANTIL\nComprobante")).toBe("Mercantil");
    expect(extraerBanco("Banesco Universal")).toBe("Banesco");
    expect(extraerBanco("BANCO PROVINCIAL")).toBe("BBVA Provincial");
  });

  it("devuelve vacío si no reconoce el banco", () => {
    expect(extraerBanco("Transferencia desconocida")).toBe("");
  });

  it("prioriza el banco emisor sobre el destino", () => {
    const texto = "Banco destino: 0134 Mercantil\nBanco emisor: 0102 Banco de Venezuela";
    expect(extraerBanco(texto)).toBe("Banco de Venezuela");
  });

  it("reconoce la sigla BDV como Banco de Venezuela", () => {
    expect(extraerBanco("Banco destino: Banesco\nBanco emisor: BDV")).toBe("Banco de Venezuela");
  });

  it("soporta la etiqueta de emisor con el valor en la línea siguiente", () => {
    expect(extraerBanco("Banco emisor\n0102 Banco de Venezuela")).toBe("Banco de Venezuela");
  });

  it("sin etiqueta de emisor usa el primer banco del texto", () => {
    expect(extraerBanco("Banco de Venezuela\nBanco destino: Mercantil")).toBe("Banco de Venezuela");
  });

  it("ignora el banco destino cuando la etiqueta y el valor están apilados", () => {
    const recibo = `
      TPAGO
      MERCANTIL
      Banco destino:
      0102 - Banco De Venezuela S.a.c.a. Banco Universal
      Monto (Bs.):
      1.000,00
    `;
    expect(extraerBanco(recibo)).toBe("Mercantil");
  });

  it("no toma el banco genérico de destino en un recibo Bancamiga", () => {
    expect(extraerBanco("BANCAMIGA\nBANCO:\nMERCANTIL")).toBe("Bancamiga");
  });
});

describe("ocr — extraerReferencia", () => {
  it("extrae el número tras una etiqueta típica", () => {
    expect(extraerReferencia("Referencia: 00987654")).toBe("00987654");
    expect(extraerReferencia("Nro. Operación # ABC12345")).toBe("ABC12345");
    expect(extraerReferencia("Código de operación: 555888")).toBe("555888");
  });

  it("devuelve vacío sin etiqueta (no adivina)", () => {
    expect(extraerReferencia("solo texto libre 12345")).toBe("");
  });

  it("reconoce variantes de 'Nro. de operación'", () => {
    expect(extraerReferencia("Nro. de operación: 0012345678")).toBe("0012345678");
    expect(extraerReferencia("Nro de operacion 0012345678")).toBe("0012345678");
    expect(extraerReferencia("N° de operación: 0012345678")).toBe("0012345678");
    expect(extraerReferencia("Número de la operación: 0012345678")).toBe("0012345678");
  });

  it("lee la referencia cuando la etiqueta está arriba y el valor abajo", () => {
    expect(extraerReferencia("Nro. de referencia:\n630932395023")).toBe("630932395023");
    expect(extraerReferencia("NUMERO DE REFERENCIA:\n065056329555")).toBe("065056329555");
  });

  it("no adivina la referencia si debajo de la etiqueta viene otra fila", () => {
    expect(extraerReferencia("Referencia:\nCuenta origen\n630932395023")).toBe("");
  });
});

describe("ocr — extraerDatos (integración)", () => {
  it("parsea un recibo completo", () => {
    const recibo = `
      BANCO MERCANTIL
      Pago a Gimnasio Fitness
      Monto: 1.500.000,00 Bs
      Referencia: 00112233
    `;
    const datos = extraerDatos(recibo);
    expect(datos.amount_bs).toBe(1_500_000);
    expect(datos.bank).toBe("Mercantil");
    expect(datos.reference_number).toBe("00112233");
    expect(datos.paid_at).toBe("");
    expect(datos.payment_note).toBe("");
  });

  it("no lanza con texto vacío", () => {
    const datos = extraerDatos("");
    expect(datos.amount_bs).toBe(0);
    expect(datos.bank).toBe("");
    expect(datos.reference_number).toBe("");
    expect(datos.paid_at).toBe("");
    expect(datos.payment_note).toBe("");
  });

  it("parsea un comprobante de pago móvil BDV (destino ≠ emisor)", () => {
    const recibo = `
      COMPROBANTE DE PAGO MÓVIL
      Banco destino: 0134 Mercantil
      Cédula/RIF destino: V-12345678
      Banco emisor: 0102 Banco de Venezuela
      Cédula/RIF emisor: V-87654321
      Monto: 1.500.000,00 Bs
      Nro. de operación: 0012345678
      Fecha: 15/03/2026
    `;
    const datos = extraerDatos(recibo);
    expect(datos.amount_bs).toBe(1_500_000);
    expect(datos.bank).toBe("Banco de Venezuela");
    expect(datos.reference_number).toBe("0012345678");
    expect(datos.paid_at).toBe("2026-03-15");
  });
});

describe("ocr — JSON de filas y aprendizaje por banco", () => {
  it("convierte el comprobante en filas de JSON (clave + valor) y pre-casa los 3 campos", () => {
    const recibo = `
      COMPROBANTE DE PAGO MÓVIL
      Banco destino: 0134 Mercantil
      Banco emisor: 0102 Banco de Venezuela
      Monto: 1.500.000,00 Bs
      Nro. de operación: 0012345678
    `;
    const analisis = analizarTextoComprobante(recibo);
    expect(analisis.bancoDetectado).toBe("Banco de Venezuela");
    expect(analisis.filas.find((f) => f.campo === "bank")?.claveNormalizada).toBe("banco emisor");
    expect(analisis.filas.find((f) => f.campo === "amount_bs")?.claveNormalizada).toBe("monto");
    expect(analisis.filas.find((f) => f.campo === "reference_number")?.claveNormalizada).toBe(
      "nro. de operacion"
    );
    expect(analisis.datos).toEqual({
      amount_bs: 1_500_000,
      bank: "Banco de Venezuela",
      reference_number: "0012345678",
      paid_at: "",
      payment_note: "",
    });
  });

  it("extrae pares cuando la etiqueta viene en una línea y el valor en la siguiente", () => {
    const recibo = `
      Banco emisor
      0102 Banco de Venezuela
      Monto
      2.350,50 Bs
      Referencia
      99887766
    `;
    const filas = extraerFilasJson(recibo);
    expect(filas.map((f) => [f.claveNormalizada, f.valor])).toEqual([
      ["banco emisor", "0102 Banco de Venezuela"],
      ["monto", "2.350,50 Bs"],
      ["referencia", "99887766"],
    ]);
  });

  it("aprende las etiquetas de un banco nuevo manteniendo 1 solo registro por banco y las aplica en el siguiente comprobante", () => {
    const reciboBancamiga = `
      Institución pagadora: Bancamiga
      Comprobante interno: 77441122
      Débito aplicado: 3.400,00
    `;
    const inicial = analizarTextoComprobante(reciboBancamiga, obtenerCatalogoPatronesBase());
    // El usuario casa cada fila en la modal con el selector
    const filasMapeadas = inicial.filas.map((f) => {
      if (f.claveNormalizada === "institucion pagadora") return { ...f, campo: "bank" as const };
      if (f.claveNormalizada === "comprobante interno") {
        return { ...f, campo: "reference_number" as const };
      }
      if (f.claveNormalizada === "debito aplicado") return { ...f, campo: "amount_bs" as const };
      return f;
    });

    const datosSeleccionados = resolverDatosDesdeFilas(filasMapeadas);
    expect(datosSeleccionados).toEqual({
      bank: "Bancamiga",
      reference_number: "77441122",
      amount_bs: 3400,
      paid_at: "",
      payment_note: "",
    });

    // Aprende el patrón para Bancamiga
    const catalogoAprendido = aprenderPatronDeFilas(
      obtenerCatalogoPatronesBase(),
      datosSeleccionados.bank,
      filasMapeadas
    );
    // Verifica que solo exista 1 registro para Bancamiga incluso si se vuelve a entrenar
    const catalogoReentrenado = aprenderPatronDeFilas(
      catalogoAprendido,
      "Bancamiga",
      filasMapeadas
    );
    expect(catalogoReentrenado.bancos.filter((b) => b.banco === "Bancamiga")).toHaveLength(1);

    // Próximo comprobante de Bancamiga con ese formato: lo reconoce automáticamente
    const segundoRecibo = `
      Institución pagadora: Bancamiga
      Comprobante interno: 88990011
      Débito aplicado: 5.120,75
    `;
    const segundoAnalisis = analizarTextoComprobante(segundoRecibo, catalogoReentrenado);
    expect(segundoAnalisis.datos).toEqual({
      bank: "Bancamiga",
      reference_number: "88990011",
      amount_bs: 5120.75,
      paid_at: "",
      payment_note: "",
    });
  });

  it("detecta el monto suelto con Bs sin etiqueta en un Pago Móvil del Banco de Venezuela", () => {
    const reciboBdvSinEtiquetaMonto = `
      PagomóvilBDV
      Comprobante de operación
      1.000,00 Bs
      Fecha: 15/03/2026
      Operación: 0034567890
      Origen: 0102****1234 Banco de Venezuela
      Destino: 04141234567 - 0134 Mercantil
    `;
    const analisis = analizarTextoComprobante(reciboBdvSinEtiquetaMonto);
    const filaMonto = analisis.filas.find((f) => f.campo === "amount_bs");
    expect(filaMonto?.clave).toBe("Monto Bs");
    expect(filaMonto?.valor).toBe("1.000,00 Bs");
    expect(analisis.datos).toEqual({
      amount_bs: 1000,
      bank: "Banco de Venezuela",
      reference_number: "0034567890",
      paid_at: "2026-03-15",
      payment_note: "",
    });
  });

  it("tolera espacios internos del OCR en montos con Bs y montos menores a 100 Bs", () => {
    const reciboEspaciado = `
      Banco de Venezuela
      1. 000, 00 Bs.
      Operación: 0011223344
    `;
    expect(analizarTextoComprobante(reciboEspaciado).datos.amount_bs).toBe(1000);

    const reciboMontoPequeno = `
      Banco de Venezuela
      45,50 Bs
      Operación: 0011223344
    `;
    expect(analizarTextoComprobante(reciboMontoPequeno).datos.amount_bs).toBe(45.5);
  });
});

describe("ocr — banco por código SUDEBAN", () => {
  it("resuelve códigos de 4 dígitos a nombre canónico", () => {
    expect(bancoPorCodigo("0102")).toBe("Banco de Venezuela");
    expect(bancoPorCodigo("0105")).toBe("Mercantil");
    expect(bancoPorCodigo("9999")).toBeNull();
  });

  it("encuentra el código SUDEBAN en un número enmascarado", () => {
    expect(bancoPorCodigoEnTexto("Origen: 0102****6152")).toBe("Banco de Venezuela");
    expect(bancoPorCodigoEnTexto("007916968163")).toBe("");
  });

  it("usa el código del emisor cuando la línea no tiene nombre de banco", () => {
    expect(extraerBanco("Origen: 0102****6152")).toBe("Banco de Venezuela");
  });

  it("prefiere el nombre explícito sobre el código en una celda", () => {
    expect(parseBancoDeValor("0105 - BANCO MERCANTIL")).toBe("Mercantil");
    expect(parseBancoDeValor("0102****6152")).toBe("Banco de Venezuela");
  });
});

describe("ocr — fecha de pago", () => {
  it("parsea fechas DMY, ISO y año de 2 dígitos", () => {
    expect(parseFechaDeValor("05/11/2026")).toBe("2026-11-05");
    expect(parseFechaDeValor("05-11-2026")).toBe("2026-11-05");
    expect(parseFechaDeValor("2026-11-05")).toBe("2026-11-05");
    expect(parseFechaDeValor("05/11/26")).toBe("2026-11-05");
    expect(parseFechaDeValor("operación 007916968163")).toBe("");
    expect(parseFechaDeValor("31/02/2026")).toBe("");
  });

  it("toma la fecha desde la etiqueta y descarta vencimientos", () => {
    expect(extraerFecha("Fecha: 05/11/2026")).toBe("2026-11-05");
    expect(extraerFecha("Expira: 01/01/2027")).toBe("");
    expect(extraerFecha("sin fechas")).toBe("");
  });

  it("lee la fecha de campos apilados con hora sin guardar la hora", () => {
    expect(extraerFecha("Fecha y hora del envío:\n05/11/2026 a las 6:48:20 AM")).toBe("2026-11-05");
    expect(extraerFecha("FECHA:\n05/11/26 06:50 am")).toBe("2026-11-05");
  });
});

describe("ocr — nota/concepto", () => {
  it("extrae el concepto del pago", () => {
    expect(extraerNota("Concepto: alonso")).toBe("alonso");
    expect(extraerNota("Nota\npago mensual")).toBe("pago mensual");
    expect(extraerNota("comprobante de pago")).toBe("");
  });
});

describe("ocr — monto suelto sin etiqueta", () => {
  it("lee una línea que solo tiene el número con formato de monto", () => {
    expect(extraerMonto("1.000,00")).toBe(1000);
    expect(extraerMonto("1.000,00 Bs")).toBe(1000);
    expect(extraerMonto("1000,00")).toBe(1000);
  });

  it("no confunde un número de operación o destino suelto con el monto", () => {
    expect(extraerMonto("007916968163")).toBe(0);
    expect(extraerMonto("04242805326")).toBe(0);
  });
});

describe("ocr — comprobante real BDV (modo oscuro)", () => {
  // Texto real del comprobante 5161482291367316724.jpg (Pago Móvil BDV, píldora gris
  // con texto blanco sobre fondo oscuro: el monto no se lee sin rescate OCR).
  const reciboReal = `
    PagomóvilBDV Personas
    1.000,00 Bs
    Fecha:        05/11/2026
    Operación:    007916968163
    Identificación: 21467578
    Origen:       0102****6152
    Destino:      04242805326
    Banco:        0105 - BANCO MERCANTIL
    Concepto:     alonso
  `;

  it("extrae los 5 campos: emisor por código, no el banco destino", () => {
    const analisis = analizarTextoComprobante(reciboReal);
    expect(analisis.datos).toEqual({
      amount_bs: 1000,
      bank: "Banco de Venezuela",
      reference_number: "007916968163",
      paid_at: "2026-11-05",
      payment_note: "alonso",
    });
  });

  it("asigna cada fila al campo correcto (sin colar el banco destino)", () => {
    const analisis = analizarTextoComprobante(reciboReal);
    expect(analisis.filas.find((f) => f.campo === "bank")?.claveNormalizada).toBe("origen");
    expect(analisis.filas.find((f) => f.campo === "amount_bs")?.clave).toBe("Monto Bs");
    expect(analisis.filas.find((f) => f.campo === "reference_number")?.valor).toBe(
      "007916968163"
    );
    expect(analisis.filas.find((f) => f.campo === "paid_at")?.valor).toBe("05/11/2026");
    expect(analisis.filas.find((f) => f.campo === "payment_note")?.valor).toBe("alonso");
    // La fila "Banco: 0105 - BANCO MERCANTIL" (destino) NO debe quedar como banco.
    const filasBanco = analisis.filas.filter((f) => f.campo === "bank");
    expect(filasBanco).toHaveLength(1);
  });
});

describe("ocr — comprobantes apilados (Mercantil Tpago y Bancamiga)", () => {
  const reciboMercantil = `
    TPAGO
    MERCANTIL
    Comprobante de pago
    Monto (Bs.):
    1.000,00
    Nro. de referencia:
    630932395023
    Fecha y hora del envío:
    05/11/2026 a las 6:48:20 AM
    Cuenta origen:
    Cta. Corriente *5643
    Beneficiario:
    0424-2805326
    Documento de identidad:
    V-21.467.578
    Banco destino:
    0102 - Banco De Venezuela S.a.c.a. Banco Universal
    Concepto:
    Sophia
  `;

  const reciboBancamiga = `
    BANCAMIGA
    Comprobante de pago móvil
    NUMERO DE REFERENCIA:
    065056329555
    MONTO DE LA OPERACIÓN:
    Bs. 1.000,00
    CI /RIF BENEFICIARIO:
    V-21467578
    TELF BENEFICIARIO:
    04242805326
    BANCO:
    MERCANTIL
    FECHA:
    05/11/26 06:50 am
    CONCEPTO:
    Anthuan Medina
  `;

  it("Mercantil Tpago: etiqueta arriba, valor abajo; emisor no es el banco destino", () => {
    expect(extraerDatos(reciboMercantil)).toEqual({
      amount_bs: 1000,
      bank: "Mercantil",
      reference_number: "630932395023",
      paid_at: "2026-11-05",
      payment_note: "Sophia",
    });

    const analisis = analizarTextoComprobante(reciboMercantil);
    expect(analisis.datos).toEqual(extraerDatos(reciboMercantil));
    expect(analisis.filas.find((f) => f.campo === "bank")?.valor).toBe("TPAGO");
    expect(analisis.filas.find((f) => f.campo === "amount_bs")?.claveNormalizada).toBe("monto (bs.)");
    expect(analisis.filas.find((f) => f.campo === "paid_at")?.claveNormalizada).toBe(
      "fecha y hora del envio"
    );
  });

  it("Bancamiga: BANCO: MERCANTIL es destino, la fecha con hora se guarda solo como fecha", () => {
    expect(extraerDatos(reciboBancamiga)).toEqual({
      amount_bs: 1000,
      bank: "Bancamiga",
      reference_number: "065056329555",
      paid_at: "2026-11-05",
      payment_note: "Anthuan Medina",
    });

    const analisis = analizarTextoComprobante(reciboBancamiga);
    expect(analisis.datos).toEqual(extraerDatos(reciboBancamiga));
    expect(analisis.filas.find((f) => f.campo === "bank")?.valor).toBe("BANCAMIGA");
    expect(analisis.filas.find((f) => f.campo === "amount_bs")?.claveNormalizada).toBe(
      "monto de la operacion"
    );
    expect(analisis.filas.filter((f) => f.campo === "bank")).toHaveLength(1);
  });
});

describe("ocr — rescate de campos apilados en modo oscuro", () => {
  it("agrega al texto líneas de fecha, referencia y concepto además del monto", () => {
    const base = "BANCO MERCANTIL\nMonto: 1.000,00";
    const extra = "Fecha:\n05/11/2026\nNro. de referencia:\n630932395023\nConcepto:\nSophia\n1.000,00";
    const unido = agregarLineasRescate(base, extra);

    expect(unido).toContain("05/11/2026");
    expect(unido).toContain("630932395023");
    expect(unido).toContain("Sophia");
    expect(extraerDatos(unido).paid_at).toBe("2026-11-05");
    expect(extraerDatos(unido).reference_number).toBe("630932395023");
    expect(extraerDatos(unido).payment_note).toBe("Sophia");
  });
});
describe("comprobantes reales (Bancaribe, Banesco apilado, BBVA Provincial, BDV claro)", () => {
  it("Bancaribe: extrae banco/ref/monto/nota del texto real (fecha ausente en OCR base)", () => {
    const texto = [
      "BANCARIBE <p”",
      "¡Operación exitosa!",
      "",
      "Monto: Bs. 2.500,00",
      "Referencia: 34795365",
      "Celular de origen: 04242028657",
      "Celular de destino: 04263057550",
      "Banco del beneficiario: BANCO DE VENEZUELA",
      "Identificación del V-17757607",
      "beneficiario:",
      "",
      "Concepto: pago",
      "",
      "Procesado por Suiche 7B",
    ].join("\n");

    const analisis = analizarTextoComprobante(texto);
    const vista = resolverDatosDesdeFilas(analisis.filas, analisis.bancoDetectado);

    expect(analisis.bancoDetectado).toBe("Bancaribe");
    expect(vista.bank).toBe("Bancaribe");
    expect(analisis.datos.reference_number).toBe("34795365");
    expect(vista.reference_number).toBe("34795365");
    expect(analisis.datos.amount_bs).toBe(2500);
    expect(vista.amount_bs).toBe(2500);
    expect(analisis.datos.payment_note.toLowerCase()).toBe("pago");
  });

  it("Bancaribe: si el OCR lee la fecha de la píldora, la parsea (dd-mm-aaaa + hora)", () => {
    const texto = [
      "BANCARIBE",
      "Tipo de operación: Pago Móvil Emisor: Moncada Contreras Johansy Andrea",
      "Fecha: 01-12-2026 08:16 PM",
      "Monto: Bs. 2.500,00",
      "Referencia: 34795365",
      "Banco del beneficiario: BANCO DE VENEZUELA",
      "Concepto: pago",
    ].join("\n");

    const analisis = analizarTextoComprobante(texto);
    const vista = resolverDatosDesdeFilas(analisis.filas, analisis.bancoDetectado);

    expect(vista.bank).toBe("Bancaribe");
    expect(vista.paid_at).toBe("2026-12-01");
    expect(vista.amount_bs).toBe(2500);
    expect(vista.reference_number).toBe("34795365");
  });

  it("Banesco: fecha apilada con hora (FECHA / 01/12/2026 07:48PM) se asigna en la vista", () => {
    const texto = [
      "¡Operación Exitosa!",
      "NÚMERO DE REFERENCIA",
      "063354006591",
      "FECHA",
      "01/12/2026 07:48PM",
      "NÚMERO CELULAR DE ORIGEN",
      "04**-**0194",
      "NÚMERO CELULAR DE DESTINO",
      "0426-3057550",
      "IDENTIFICACIÓN RECEPTOR",
      "V-17757607",
      "BANCO EMISOR",
      "BANESCO BANCO UNIVERSAL S.A.C.A.",
      "BANCO RECEPTOR",
      "BANCO DE VENEZUELA",
      "MONTO DE LA OPERACIÓN",
      "Bs. 2.500,00",
      "CONCEPTO",
      "Pago arbitraje thiago",
    ].join("\n");

    const analisis = analizarTextoComprobante(texto);
    const vista = resolverDatosDesdeFilas(analisis.filas, analisis.bancoDetectado);

    expect(analisis.bancoDetectado).toBe("Banesco");
    expect(vista.bank).toBe("Banesco");
    expect(vista.reference_number).toBe("063354006591");
    expect(vista.paid_at).toBe("2026-12-01");
    expect(vista.amount_bs).toBe(2500);
    expect(vista.payment_note).toBe("Pago arbitraje thiago");
    expect(analisis.filas.find((f) => f.campo === "paid_at")?.claveNormalizada).toBe("fecha");
  });

  it("BBVA Provincial: banco correcto, fecha '1 dic 2026' y monto bajo 'Monto enviado'", () => {
    const texto = [
      "Pago móvil",
      "",
      "Operación exitosa",
      "Fecha",
      "",
      "1 dic 2026",
      "",
      "Hora",
      "",
      "20:20",
      "",
      "Tipo de operación",
      "Pago móvil",
      "",
      "Monto",
      "",
      "Monto enviado",
      "",
      "Bs. 2.500,00",
      "",
      "Destino",
      "",
      "Número de documento",
      "V 17757607",
      "",
      "Número de celular",
      "04263057550",
      "",
      "Banco",
      "",
      "BANCO VENEZUELA",
      "Concepto",
      "",
      "Pago",
      "",
      "Número de referencia",
      "000004210",
      "",
      "Centro Financiero Provincial - Av. Este O San Bernardino - Caracas Venezuela RIF",
      "J-00002967-9.",
    ].join("\n");

    const analisis = analizarTextoComprobante(texto);
    const vista = resolverDatosDesdeFilas(analisis.filas, analisis.bancoDetectado);

    expect(analisis.bancoDetectado).toBe("BBVA Provincial");
    expect(vista.bank).toBe("BBVA Provincial");
    expect(vista.paid_at).toBe("2026-12-01");
    expect(vista.amount_bs).toBe(2500);
    expect(vista.reference_number).toBe("000004210");
    expect(vista.payment_note).toBe("Pago");
    // el monto real debe estar seleccionado, no la fila "Monto enviado"
    expect(analisis.filas.find((f) => f.campo === "amount_bs")?.valor).toContain("2.500,00");
  });

  it("BDV PagomóvilBDV Personas (fondo blanco): regresión, todos los campos", () => {
    const texto = [
      "PagomóvilBDV Personas",
      "2.500,00 Bs",
      "Fecha: 01/12/2026",
      "Operación: 008229872801 nm)",
      "Identificación: 17757607",
      "Origen: 0102 18843",
      "Destino: 04263057550",
      "Banco: 0102 - BANCO DE VENEZUELA",
      "Concepto: arbitraje Mathias Gutierrez",
    ].join("\n");

    const analisis = analizarTextoComprobante(texto);
    const vista = resolverDatosDesdeFilas(analisis.filas, analisis.bancoDetectado);

    expect(analisis.bancoDetectado).toBe("Banco de Venezuela");
    expect(vista.bank).toBe("Banco de Venezuela");
    expect(vista.paid_at).toBe("2026-12-01");
    expect(vista.amount_bs).toBe(2500);
    expect(vista.reference_number).toBe("008229872801");
    expect(vista.payment_note).toBe("arbitraje Mathias Gutierrez");
  });

  it("Banco Digital de los Trabajadores: BDT no se confunde con Tesoro", () => {
    const texto = [
      "Banco Digital de los Trabajadores",
      "Pago Móvil",
      "Monto: 1.500,00 Bs",
      "Fecha: 15/03/2026",
      "Banco emisor: BDT",
      "Nro. de referencia: 00012345678",
      "Concepto: mensualidad",
    ].join("\n");

    const analisis = analizarTextoComprobante(texto);
    const vista = resolverDatosDesdeFilas(analisis.filas, analisis.bancoDetectado);

    expect(analisis.bancoDetectado).toBe("Banco Digital de los Trabajadores");
    expect(vista.bank).toBe("Banco Digital de los Trabajadores");
    expect(vista.reference_number).toBe("00012345678");
    expect(vista.amount_bs).toBe(1500);
  });
});
