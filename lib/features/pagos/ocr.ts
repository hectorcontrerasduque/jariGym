/**
 * OCR del comprobante de pago en Bs — extrae datos para PRELLENAR el formulario.
 *
 * IMPORTANTE (requisito del módulo): el OCR solo sugiere; el miembro EDITA y
 * confirma antes de enviar. Nunca se guarda lo que salga de aquí sin revisión.
 *
 * tesseract.js se importa de forma LAZY (dynamic import) para no ensuciar el
 * bundle inicial ni el entorno de tests/server.
 *
 * Estrategia de extracción (heurística simple sobre el texto del recibo):
 * - monto en Bs: número grande con separador de miles / "Bs" / etiqueta "Monto".
 * - banco: nombre de los bancos venezolanos conocidos o código SUDEBAN (0102…).
 * - referencia: número junto a "referencia", "nro. de operación", "transacción".
 * - fecha de pago: fecha junto a la etiqueta "Fecha" (→ ISO YYYY-MM-DD).
 * - nota: texto junto a "Concepto", "Motivo", "Nota"…
 *
 * Si la pasada por defecto no encuentra el monto (típico en modo oscuro: texto
 * blanco sobre píldora gris), se rescatan dos pasadas de preprocesado:
 * "otsu-medio" (fondos oscuros) y "mediana-celdas" (píldoras con texto claro
 * sobre fondo claro). Solo se agregan líneas de monto, fecha, referencia o nota.
 */

import { bancosEnTexto, bancoPorCodigoEnTexto, canonicalizarBanco } from "./domain/bancos";
import catalogoBaseJson from "./domain/ocr-bancos.json";

/** Resultado del OCR — campos editables por el usuario antes de enviar. */
export interface DatosComprobante {
  /** Monto en Bs detectado (0 si no se encontró). */
  amount_bs: number;
  /** Banco detectado ("" si no se encontró). */
  bank: string;
  /** Referencia / nro. de operación detectado ("" si no se encontró). */
  reference_number: string;
  /** Fecha de pago en ISO YYYY-MM-DD ("" si no se encontró). */
  paid_at: string;
  /** Nota/concepto del pago ("" si no se encontró). */
  payment_note: string;
}

/** Campo del formulario de pago al que puede casarse una fila del JSON del comprobante. */
export type CampoDestinoOcr =
  | "bank"
  | "reference_number"
  | "amount_bs"
  | "paid_at"
  | "payment_note"
  | "";

/** Fila individual del JSON extraído de la imagen del comprobante. */
export interface FilaJsonComprobante {
  id: string;
  /** Nombre original del campo/etiqueta detectado en la imagen. */
  clave: string;
  /** Etiqueta normalizada (minúsculas, sin acentos) para casar con el catálogo del banco. */
  claveNormalizada: string;
  /** Valor capturado en la imagen (editable en la modal). */
  valor: string;
  /** Campo del formulario de pago asignado a esta fila ("" = no usar). */
  campo: CampoDestinoOcr;
}

/** Registro único de aprendizaje por banco en ocr-bancos.json. */
export interface PatronBancoOcr {
  banco: string;
  campos: {
    bank: string[];
    reference_number: string[];
    amount_bs: string[];
    paid_at: string[];
    payment_note: string[];
  };
}

/** Estructura del archivo ocr-bancos.json (1 registro por banco canónico). */
export interface CatalogoPatronesOcr {
  bancos: PatronBancoOcr[];
}

/**Resultado completo para la modal interactiva: JSON de filas + banco + datos prellenados. */
export interface AnalisisComprobanteOcr {
  textoCrudo: string;
  bancoDetectado: string;
  filas: FilaJsonComprobante[];
  datos: DatosComprobante;
}

/** Devuelve una copia limpia del catálogo base incluido en el repositorio. */
export function obtenerCatalogoPatronesBase(): CatalogoPatronesOcr {
  return {
    bancos: (catalogoBaseJson.bancos ?? []).map((item) => ({
      banco: item.banco,
      campos: {
        bank: [...item.campos.bank],
        reference_number: [...item.campos.reference_number],
        amount_bs: [...item.campos.amount_bs],
        // tolera catálogos guardados antes de existir estos campos
        paid_at: [...(item.campos.paid_at ?? [])],
        payment_note: [...(item.campos.payment_note ?? [])],
      },
    })),
  };
}

/** Busca un banco conocido (nombre o alias) en un fragmento de texto. */
function buscarBancoEn(texto: string): string {
  return bancosEnTexto(texto)[0]?.nombre ?? "";
}

/** Primer banco emisor conocido, ignorando destino/beneficiario y el "BANCO:" genérico. */
function primerBancoEmisorEnTexto(texto: string): string {
  const lineas = texto
    .split("\n")
    .map((l) => l.replace(/\s+/g, " ").trim())
    .filter((l) => l !== "");
  const principales: string[] = [];
  const genericas: string[] = [];

  for (let i = 0; i < lineas.length; i += 1) {
    const linea = lineas.at(i) ?? "";
    const tieneDosPuntos = linea.includes(":");
    if (ETIQUETA_DESTINO.test(linea)) {
      // La etiqueta puede traer el valor en la misma línea o en la siguiente.
      if (!tieneDosPuntos && i + 1 < lineas.length) i += 1;
      continue;
    }
    const esBancoGenerico = ETIQUETA_BANCO_GENERICA.test(linea) || /^banco$/i.test(linea);
    if (esBancoGenerico) {
      genericas.push(linea);
      const valor = tieneDosPuntos ? linea.slice(linea.indexOf(":") + 1).trim() : "";
      if (!valor && i + 1 < lineas.length) {
        genericas.push(lineas.at(i + 1) ?? "");
        i += 1;
      }
      continue;
    }
    principales.push(linea);
  }

  const porNombre = bancosEnTexto(principales.join("\n"))[0]?.nombre ?? "";
  if (porNombre) return porNombre;
  const porCodigo = bancoPorCodigoEnTexto(principales.join("\n"));
  if (porCodigo) return porCodigo;
  const porNombreGenerico = bancosEnTexto(genericas.join("\n"))[0]?.nombre ?? "";
  return porNombreGenerico || bancoPorCodigoEnTexto(genericas.join("\n"));
}

/** Líneas con etiquetas que NO contienen un monto (operación, referencia, etc.). */
const LINEA_NO_MONTO =
  /operaci[oó]n|referencia|transacci[oó]n|secuencia|confirmaci[oó]n|control|c[eé]dula|rif|tel[eé]fono|cuenta|tarjeta|destino|origen|emisor|fecha|hora/i;

/** Líneas donde suele aparecer el importe principal. */
const LINEA_MONTO = /monto|total|importe|pagad/i;

/** El importe precedido por la etiqueta "Monto" (admite "Monto total:"). */
const ETIQUETA_MONTO_NUM = /monto\s*(?:total)?\s*:?\s*(\d[\d.,]*)/i;

/** Etiquetas del banco desde el que paga el miembro (el emisor). */
const ETIQUETA_EMISOR = /emisor|origen/i;

/** Etiquetas de banco destino/beneficiario: NO son el banco que paga. */
const ETIQUETA_DESTINO = /destino|beneficiario|receptor|a favor|abono/i;

/** "BANCO:" sin calificador suele ser el destino en los recibos de pago móvil. */
const ETIQUETA_BANCO_GENERICA = /^banco\s*:/i;

/** Etiquetas de fecha (el valor puede venir en la línea siguiente). */
const ETIQUETA_FECHA = /fecha/i;

/** Fechas de vencimiento/expiración: NO son la fecha de pago. */
const FECHA_DESCARTAR = /expira|vencimiento|caducidad|vigencia/i;

/** Etiquetas de la nota/concepto del pago. */
const ETIQUETA_NOTA = /concepto|motivo|descripci[oó]n|nota|comentario/i;

/** Etiquetas que preceden a la referencia/operación en recibos. */
const ETIQUETAS_OPERACION =
  /(?:operaci[oó]n|secuencia|confirmaci[oó]n|receipt|operation)[ \t:#]*([A-Z0-9][A-Z0-9-]{3,})/i;

const ETIQUETAS_REFERENCIA =
  /(?:referencia|transacci[oó]n)[ \t:#]*([A-Z0-9][A-Z0-9-]{3,})/i;

/** Igual que las anteriores, pero para comparar una etiqueta sin valor. */
const ETIQUETA_REFERENCIA_SOLA =
  /referencia|operaci[oó]n|secuencia|confirmaci[oó]n|receipt|operation|transacci[oó]n/i;

/** Código de referencia suelto (la línea siguiente a la etiqueta). */
const CODIGO_REFERENCIA = /^[A-Z0-9][A-Z0-9-]{3,}$/i;
const CODIGO_REFERENCIA_INICIO = /^([A-Z0-9][A-Z0-9-]{3,})/i;

// NOTA: los regex de arriba son lineales (sin anidamiento ni cuantificadores
// ambiguos) — detect-unsafe-regex los acepta.

/**
 * Ejecuta OCR sobre un archivo de imagen y devuelve los datos detectados.
 * Lanza si tesseract no está disponible o el OCR falla (el caller muestra un
 * mensaje y deja los campos vacíos para edición manual).
 */
export async function leerComprobante(file: File): Promise<DatosComprobante> {
  const texto = await reconocerTexto(file);
  return extraerDatos(texto);
}

/** Compacta espacios que el OCR suele introducir junto a separadores numéricos ("1. 000, 00" -> "1.000,00"). */
function compactarNumerosConEspacios(texto: string): string {
  return texto
    .replace(/(\d)\s+([.,])\s*(\d)/g, "$1$2$3")
    .replace(/(\d)\s*([.,])\s+(\d)/g, "$1$2$3");
}

/* eslint-disable security/detect-object-injection -- índices numéricos sobre arrays tipados de píxeles */

/** Modos de preprocesado de rescate (solo corren si la pasada por defecto no ve el monto). */
type ModoPreprocesado = "otsu-medio" | "mediana-celdas";

/** Píxeles máximos al normalizar (evita OOM en fotos de varios MP). */
const MAX_PX_PREPROCESO = 8_000_000;

/**
 * En navegador, genera una imagen binarizada con el modo indicado:
 * - `otsu-medio`: Otsu global + corte en el punto medio (fondos oscuros con
 *   texto blanco sobre píldora gris, como el monto de Pago Móvil BDV).
 * - `mediana-celdas`: umbral por celda 16px con mediana ±45 (captura el texto
 *   blanco sobre píldora en recibos de fondo claro, sin ensuciar el resto).
 */
async function preprocesarImagenOcr(file: File, modo: ModoPreprocesado): Promise<Blob | File> {
  if (typeof document === "undefined" || typeof createImageBitmap !== "function") {
    return file;
  }
  try {
    const bitmap = await createImageBitmap(file);
    const escala =
      bitmap.width * bitmap.height > MAX_PX_PREPROCESO
        ? Math.sqrt(MAX_PX_PREPROCESO / (bitmap.width * bitmap.height))
        : 1;
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(bitmap.width * escala));
    canvas.height = Math.max(1, Math.round(bitmap.height * escala));
    const ctx = canvas.getContext("2d");
    if (!ctx) return file;
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const w = canvas.width;
    const h = canvas.height;
    const imgData = ctx.getImageData(0, 0, w, h);
    const d = imgData.data;
    const n = w * h;
    const lum = new Float32Array(n);
    for (let i = 0; i < n; i += 1) {
      const o = i * 4;
      const a = d[o + 3] / 255;
      const l = 0.299 * d[o] + 0.587 * d[o + 1] + 0.114 * d[o + 2];
      lum[i] = l * a + 255 * (1 - a); // alfa 0 → blanco (canvas sobre fondo claro)
    }
    const suave = suavizarLum(lum, w, h);
    const bin = modo === "otsu-medio" ? binarizarOtsuMedio(suave) : binarizarMedianaCeldas(suave, w, h);
    for (let i = 0; i < n; i += 1) {
      const v = bin[i];
      const o = i * 4;
      d[o] = v;
      d[o + 1] = v;
      d[o + 2] = v;
      d[o + 3] = 255;
    }
    ctx.putImageData(imgData, 0, 0);
    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob((b) => resolve(b), "image/png")
    );
    return blob ?? file;
  } catch {
    return file;
  }
}

/** Desenfoque de caja radio 1 (suaviza el ruido JPEG sin perder el texto). */
function suavizarLum(lum: Float32Array, w: number, h: number): Float32Array {
  const n = w * h;
  const tmp = new Float32Array(n);
  const out = new Float32Array(n);
  for (let y = 0; y < h; y += 1) {
    const base = y * w;
    for (let x = 0; x < w; x += 1) {
      const i = base + x;
      tmp[i] = (lum[base + Math.max(0, x - 1)] + lum[i] + lum[base + Math.min(w - 1, x + 1)]) / 3;
    }
  }
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const i = y * w + x;
      out[i] =
        (tmp[Math.max(0, y - 1) * w + x] + tmp[i] + tmp[Math.min(h - 1, y + 1) * w + x]) / 3;
    }
  }
  return out;
}

/** Umbral de Otsu: maximiza la varianza entre fondo y texto. */
function umbralOtsu(lum: Float32Array): number {
  const n = lum.length;
  const hist = new Float64Array(256);
  for (let i = 0; i < n; i += 1) {
    hist[Math.max(0, Math.min(255, Math.round(lum[i])))] += 1;
  }
  let sumaTotal = 0;
  for (let t = 0; t < 256; t += 1) sumaTotal += t * hist[t];
  let sumaFondo = 0;
  let pesoFondo = 0;
  let mejor = -1;
  let umbral = 128;
  for (let t = 0; t < 256; t += 1) {
    pesoFondo += hist[t];
    if (pesoFondo === 0) continue;
    const pesoFrente = n - pesoFondo;
    if (pesoFrente === 0) break;
    sumaFondo += t * hist[t];
    const mediaFondo = sumaFondo / pesoFondo;
    const mediaFrente = (sumaTotal - sumaFondo) / pesoFrente;
    const varianza = pesoFondo * pesoFrente * (mediaFondo - mediaFrente) ** 2;
    if (varianza > mejor) {
      mejor = varianza;
      umbral = t;
    }
  }
  return umbral;
}

/**
 * Otsu + corte en el punto medio con el extremo de la minoría:
 * fondo oscuro → texto claro = minoría (corte alto, la píldora gris no pasa);
 * fondo claro → texto oscuro = minoría (corte bajo, los grises no pasan).
 */
function binarizarOtsuMedio(lum: Float32Array): Uint8Array {
  const n = lum.length;
  const t1 = umbralOtsu(lum);
  let arriba = 0;
  for (let i = 0; i < n; i += 1) {
    if (lum[i] > t1) arriba += 1;
  }
  const claroEsMinoria = arriba < n - arriba;
  const corte = claroEsMinoria ? (t1 + 255) / 2 : t1 / 2;
  const out = new Uint8Array(n);
  for (let i = 0; i < n; i += 1) {
    const l = lum[i];
    out[i] = claroEsMinoria ? (l > corte ? 0 : 255) : (l < corte ? 0 : 255);
  }
  return out;
}

/** Umbral adaptativo por celda 16px usando la mediana local ±45. */
function binarizarMedianaCeldas(lum: Float32Array, w: number, h: number): Uint8Array {
  const n = w * h;
  const c = 16;
  const cw = Math.ceil(w / c);
  const ch = Math.ceil(h / c);
  const medianas = new Float32Array(cw * ch);
  const hist = new Uint32Array(256);
  for (let cy = 0; cy < ch; cy += 1) {
    for (let cx = 0; cx < cw; cx += 1) {
      hist.fill(0);
      let total = 0;
      const y0 = cy * c;
      const y1 = Math.min(h, y0 + c);
      const x0 = cx * c;
      const x1 = Math.min(w, x0 + c);
      for (let y = y0; y < y1; y += 1) {
        for (let x = x0; x < x1; x += 1) {
          hist[Math.max(0, Math.min(255, Math.round(lum[y * w + x])))] += 1;
          total += 1;
        }
      }
      let acum = 0;
      const mitad = total / 2;
      let mediana = 128;
      for (let v = 0; v < 256; v += 1) {
        acum += hist[v];
        if (acum >= mitad) {
          mediana = v;
          break;
        }
      }
      medianas[cy * cw + cx] = mediana;
    }
  }
  const out = new Uint8Array(n);
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const i = y * w + x;
      const med = medianas[Math.floor(y / c) * cw + Math.floor(x / c)];
      const l = lum[i];
      out[i] = l > med + 45 || l < med - 45 ? 0 : 255;
    }
  }
  return out;
}

/* eslint-enable security/detect-object-injection */

/**
 * Une SOLO las líneas útiles de una pasada de rescate (sin duplicar las ya
 * leídas): monto, fecha, referencia y nota/concepto. Se añaden al final para
 * que las líneas correctas de la pasada por defecto ganen en el "primer match"
 * de los extractores.
 */
export function agregarLineasRescate(base: string, extra: string): string {
  if (!extra.trim()) return base;
  const existentes = new Set(
    base
      .split("\n")
      .map((l) => l.replace(/\s+/g, " ").trim().toLowerCase())
      .filter(Boolean)
  );
  const lineasExtra = extra
    .split("\n")
    .map((l) => l.replace(/\s+/g, " ").trim())
    .filter((l) => l !== "");
  const nuevas: string[] = [];

  for (let i = 0; i < lineasExtra.length; i += 1) {
    const linea = lineasExtra.at(i) ?? "";
    const anterior = lineasExtra.at(i - 1) ?? "";
    const valorTrasEtiqueta =
      esEtiquetaRescate(anterior) &&
      !linea.includes(":") &&
      !esEtiquetaRescate(linea) &&
      /[A-Za-z0-9]/.test(linea);
    if (
      !existentes.has(linea.toLowerCase()) &&
      (esLineaUtilRescate(linea) || valorTrasEtiqueta)
    ) {
      nuevas.push(linea);
    }
  }

  return nuevas.length > 0 ? `${base}\n${nuevas.join("\n")}` : base;
}

/** ¿La línea es una etiqueta de campo que queremos rescatar? */
function esEtiquetaRescate(linea: string): boolean {
  return (
    ETIQUETA_FECHA.test(linea) ||
    ETIQUETA_REFERENCIA_SOLA.test(linea) ||
    ETIQUETA_NOTA.test(linea) ||
    LINEA_MONTO.test(linea)
  );
}

/** ¿La línea contiene un valor/rescate útil (o la etiqueta de uno)? */
function esLineaUtilRescate(linea: string): boolean {
  if (esEtiquetaRescate(linea)) return true;
  return (
    extraerMonto(linea) > 0 ||
    Boolean(parseFechaDeValor(linea)) ||
    CODIGO_REFERENCIA.test(linea.trim())
  );
}

/** ¿Falta alguno de los campos clave? La fecha se rescata siempre que falte
 * (la etiqueta puede no haberse leído en el primer OCR). */
function necesitaRescate(texto: string): boolean {
  return (
    extraerMonto(texto) === 0 ||
    !extraerFecha(texto) ||
    (!extraerReferencia(texto) && ETIQUETA_REFERENCIA_SOLA.test(texto)) ||
    (!extraerNota(texto) && ETIQUETA_NOTA.test(texto))
  );
}

/** OCR puro: devuelve el texto completo de la imagen. */
async function reconocerTexto(file: File): Promise<string> {
  // Lazy: tesseract.js pesa; solo se carga cuando el miembro sube una imagen.
  const { createWorker } = await import("tesseract.js");
  const worker = await createWorker("spa"); // español: recibos en Bs
  try {
    const { data } = await worker.recognize(file);
    let texto = data.text || "";

    // Si la pasada por defecto no lee un campo clave (típico en modo oscuro:
    // texto blanco sobre píldora gris), se rescatan pasadas con preprocesado.
    // Solo se añaden líneas de monto/fecha/referencia/nota para no contaminar.
    if (necesitaRescate(texto)) {
      await worker.setParameters({ user_defined_dpi: "300" });

      const imgOtsu = await preprocesarImagenOcr(file, "otsu-medio");
      const { data: dataOtsu } = await worker.recognize(imgOtsu);
      texto = agregarLineasRescate(texto, dataOtsu.text || "");

      if (necesitaRescate(texto)) {
        const imgMediana = await preprocesarImagenOcr(file, "mediana-celdas");
        const { data: dataMediana } = await worker.recognize(imgMediana);
        texto = agregarLineasRescate(texto, dataMediana.text || "");
      }
    }

    return texto;
  } finally {
    await worker.terminate();
  }
}

/**
 * Parsea el texto del OCR → datos del comprobante.
 * Exportada para unit-tests sin ejecutar tesseract.
 */
export function extraerDatos(texto: string): DatosComprobante {
  const limpio = compactarNumerosConEspacios(texto.replace(/\u00a0/g, " "));
  return {
    amount_bs: extraerMonto(limpio),
    bank: extraerBanco(limpio),
    reference_number: extraerReferencia(limpio),
    paid_at: extraerFecha(limpio),
    payment_note: extraerNota(limpio),
  };
}

/** Detecta una fecha en un valor libre y la devuelve en ISO (YYYY-MM-DD). */
const MESES_ES: Record<string, number> = {
  enero: 1, ene: 1, febrero: 2, feb: 2, marzo: 3, mar: 3, abril: 4, abr: 4,
  mayo: 5, may: 5, junio: 6, jun: 6, julio: 7, jul: 7, agosto: 8, ago: 8,
  septiembre: 9, setiembre: 9, sep: 9, sept: 9, octubre: 10, oct: 10,
  noviembre: 11, nov: 11, diciembre: 12, dic: 12,
};

export function parseFechaDeValor(valor: string): string {
  // Tolera confusión OCR O/o ↔ 0 cuando es adyacente a un dígito (p.ej. "O1-12-2026").
  const t = valor
    .trim()
    .replace(/([0-9])[Oo]/g, "$10")
    .replace(/[Oo]([0-9])/g, "0$1");
  // DD/MM/YYYY (o DD-MM-YYYY / DD.MM.YYYY), año de 2 o 4 dígitos.
  const dmy = t.match(/\b(\d{1,2})[/.\-](\d{1,2})[/.\-](\d{2,4})\b/);
  if (dmy) {
    const dia = Number(dmy[1]);
    const mes = Number(dmy[2]);
    let anio = Number(dmy[3]);
    if (anio < 100) anio += 2000;
    if (esFechaValida(anio, mes, dia)) return aIso(anio, mes, dia);
  }
  // YYYY-MM-DD (o YYYY/MM/DD).
  const iso = t.match(/\b(\d{4})[-/](\d{2})[-/](\d{2})\b/);
  if (iso) {
    const anio = Number(iso[1]);
    const mes = Number(iso[2]);
    const dia = Number(iso[3]);
    if (esFechaValida(anio, mes, dia)) return aIso(anio, mes, dia);
  }
  // "1 dic 2026" / "1 de diciembre de 2026" (mes en español).
  const mesEs = t.match(
    // eslint-disable-next-line security/detect-unsafe-regex -- alternancia de literales
    /\b(\d{1,2})\s+(?:de\s+)?(enero|febrero|marzo|abril|mayo|junio|julio|agosto|septiembre|setiembre|octubre|noviembre|diciembre|ene|feb|mar|abr|may|jun|jul|ago|sep|sept|oct|nov|dic)\b(?:\s+de)?\s+(\d{4})\b/i
  );
  if (mesEs) {
    const dia = Number(mesEs[1]);
    const mes = MESES_ES[mesEs[2].toLowerCase()];
    const anio = Number(mesEs[3]);
    if (mes && esFechaValida(anio, mes, dia)) return aIso(anio, mes, dia);
  }
  return "";
}

function esFechaValida(anio: number, mes: number, dia: number): boolean {
  if (anio < 2000 || anio > 2100 || mes < 1 || mes > 12 || dia < 1) return false;
  const d = new Date(Date.UTC(anio, mes - 1, dia));
  return d.getUTCFullYear() === anio && d.getUTCMonth() === mes - 1 && d.getUTCDate() === dia;
}

function aIso(anio: number, mes: number, dia: number): string {
  return `${anio}-${String(mes).padStart(2, "0")}-${String(dia).padStart(2, "0")}`;
}

/** Fecha de pago del recibo: la etiqueta "Fecha" (o "Fecha y hora", "Fecha de pago"). */
export function extraerFecha(texto: string): string {
  const lineas = texto
    .split("\n")
    .map((l) => l.replace(/\s+/g, " ").trim())
    .filter((l) => l !== "");
  for (let i = 0; i < lineas.length; i += 1) {
    const linea = lineas.at(i) ?? "";
    if (!ETIQUETA_FECHA.test(linea) || FECHA_DESCARTAR.test(linea)) continue;
    const iso = parseFechaDeValor(linea);
    if (iso) return iso;

    // Campos apilados: "Fecha y hora del envío:" en una línea y el valor en la
    // siguiente. Solo se guarda la fecha (ISO), nunca la hora.
    const siguiente = lineas.at(i + 1) ?? "";
    const isoSiguiente = parseFechaDeValor(siguiente);
    if (isoSiguiente && !FECHA_DESCARTAR.test(siguiente) && !ETIQUETA_FECHA.test(siguiente)) {
      return isoSiguiente;
    }
  }
  return "";
}

/** Nota/concepto del pago ("Concepto: alonso" → "alonso"). */
export function extraerNota(texto: string): string {
  const lineas = texto
    .split("\n")
    .map((l) => l.replace(/\s+/g, " ").trim())
    .filter((l) => l !== "");
  for (let i = 0; i < lineas.length; i += 1) {
    const linea = lineas.at(i) ?? "";
    if (!ETIQUETA_NOTA.test(linea)) continue;
    const pos = linea.indexOf(":");
    if (pos >= 0) {
      const valor = linea.slice(pos + 1).trim();
      if (valor) return valor;
    } else {
      // Etiqueta sin ":": el valor puede seguir en la misma línea.
      const resto = linea.replace(ETIQUETA_NOTA, "").replace(/^[:\s]+/, "").trim();
      if (resto) return resto;
    }
    // Etiqueta sola: el valor viene en la línea siguiente (si es texto simple).
    const siguiente = lineas.at(i + 1) ?? "";
    if (siguiente && !siguiente.includes(":") && !ETIQUETA_NOTA.test(siguiente)) {
      return siguiente;
    }
  }
  return "";
}

/**
 * Monto en Bs. El recibo siempre lo identifica de alguna de estas formas:
 * 1. Número junto a la etiqueta "Monto" ("Monto: 1.500.000,00").
 * 2. Número marcado con "Bs" en una línea de monto/total/importe.
 * 3. Número marcado con "Bs" (al inicio o al final) en cualquier otra línea
 *    (como el monto suelto "1.000,00 Bs" sin etiqueta en Pago Móvil BDV).
 * 4. Línea que SOLO contiene un número con formato de monto ("1.000,00"):
 *    el OCR a veces pierde la "Bs" del banner del comprobante.
 * Sin ninguna de esas señales devuelve 0: preferimos dejar el campo vacío a
 * colar el número de operación, destino o cuenta.
 */
export function extraerMonto(texto: string): number {
  const lineas = compactarNumerosConEspacios(texto)
    .split("\n")
    .map((l) => l.replace(/\s+/g, " ").trim())
    .filter((l) => l !== "");

  // 1. El número que sigue a la etiqueta "Monto".
  for (const linea of lineas) {
    const m = linea.match(ETIQUETA_MONTO_NUM);
    const valor = parseNumero(m?.[1] ?? "");
    if (valor > 0) return valor;
  }

  // 2. Número con "Bs" en una línea de monto/total/importe.
  for (const linea of lineas) {
    if (!LINEA_MONTO.test(linea)) continue;
    const valor = mayorConMoneda(linea);
    if (valor > 0) return valor;
  }

  // 3. Número con "Bs" en cualquier otra línea (evitando líneas de operación/destino),
  //    y si aún no hay, en cualquier línea que tenga explícitamente "Bs".
  const permitidas = lineas.filter((l) => !LINEA_NO_MONTO.test(l));
  const enPermitidas = mayorConMoneda(permitidas.join("\n"));
  if (enPermitidas > 0) return enPermitidas;

  // 4. Línea que solo es un número con formato de monto ("1.000,00" / "1000,00").
  for (const linea of lineas) {
    if (!esLineaMontoSuelto(linea)) continue;
    const valor = parseNumero(linea.replace(/bs$/i, "").trim());
    if (valor > 0) return valor;
  }

  return mayorConMoneda(lineas.join("\n"));
}

/** Línea con solo un monto ("1.000,00", "1000,00", opcionalmente "… bs"). */
const MONTO_SUELTO = /^\d[\d.]*,\d{1,2}\s*(?:bs)?$/i;

/** ¿La línea es únicamente un número con formato de monto (sin etiqueta)? */
function esLineaMontoSuelto(linea: string): boolean {
  if (!MONTO_SUELTO.test(linea)) return false;
  const entero = linea.split(",")[0];
  // ≥4 dígitos enteros o separador de miles: evita tasas sueltas ("36,50").
  return entero.replace(/\./g, "").length >= 4 || entero.includes(".");
}

/** Mayor número marcado como moneda (Bs antes o después) en un texto. */
function mayorConMoneda(texto: string): number {
  if (!texto) return 0;
  const compactado = compactarNumerosConEspacios(texto);
  // `[ \t]*` (no `\s*`) evita que un número de la línea anterior se case con
  // el "Bs" de la línea del monto en recibos apilados.
  const patrones = [
    /(\d[\d.,]*)[ \t]*(?:bs|b5|8s)\b\.?/gi,
    /\b(?:bs|b5)\.?[ \t]*(\d[\d.,]*)/gi,
  ];
  let mejor = 0;
  for (const patron of patrones) {
    for (const m of compactado.matchAll(patron)) {
      const valor = parseNumero(m[1] ?? "");
      if (valor > mejor && valor > 0) mejor = valor;
    }
  }
  return mejor;
}

/**
 * Interpreta un número con separadores latinos/anglos:
 * - "1.500.000,00" → 1500000 (punto = miles, coma = decimal)
 * - "1,500,000.00" → 1500000 (coma = miles, punto = decimal)
 * - "1,500,000"    → 1500000 (solo comas en grupos de 3 → miles)
 * - "1500000"      → 1500000
 */
export function parseNumero(texto: string): number {
  const t = texto.trim();
  if (!t) return 0;

  const coma = t.lastIndexOf(",");
  const punto = t.lastIndexOf(".");
  let normalizado: string;

  if (coma !== -1 && punto !== -1) {
    // Ambos presentes: el que vaya ÚLTIMO es el decimal.
    if (coma > punto) {
      normalizado = t.replace(/\./g, "").replace(/,/g, ".");
    } else {
      normalizado = t.replace(/,/g, "");
    }
  } else if (coma !== -1) {
    // Solo comas: si todas las colas tienen 3 dígitos → separador de miles.
    normalizado = esMiles(t, ",") ? t.replace(/,/g, "") : t.replace(/,/g, ".");
  } else if (punto !== -1) {
    // Solo puntos: colas de 3 → miles; si no, el punto es decimal (Number lo lee).
    normalizado = esMiles(t, ".") ? t.replace(/\./g, "") : t;
  } else {
    normalizado = t;
  }

  const n = Number(normalizado);
  return Number.isFinite(n) ? n : 0;
}

/** ¿Todas las colas tras el separador tienen exactamente 3 dígitos? (miles) */
function esMiles(texto: string, sep: string): boolean {
  const partes = texto.split(sep);
  if (partes.length < 2) return false;
  // La última parte NO cuenta como cola de miles si tiene ≠ 3 (p.ej. "25,50").
  return partes.slice(1).every((p) => p.length === 3);
}

/**
 * Banco: el recibo de pago móvil muestra banco destino y banco emisor. El
 * miembro paga DESDE su banco (emisor), así que se prioriza el banco emisor
 * (etiqueta "banco emisor/origen"; sigla BDV → Banco de Venezuela, código
 * SUDEBAN 0102 → Banco de Venezuela). Si no hay etiqueta de emisor, se usa el
 * primer banco conocido ignorando destino/beneficiario (incluso apilados) y el
 * "BANCO:" genérico, que en estos recibos suele ser el destino.
 */
export function extraerBanco(texto: string): string {
  // Etiqueta de emisor/origen: el banco puede estar en la misma línea (nombre
  // o código SUDEBAN "0102****6152") o en la siguiente.
  let buscarEnSiguiente = false;
  for (const linea of texto.split("\n")) {
    if (buscarEnSiguiente) {
      const enSiguiente = buscarBancoEn(linea);
      if (enSiguiente) return enSiguiente;
      const codigoSiguiente = bancoPorCodigoEnTexto(linea);
      if (codigoSiguiente) return codigoSiguiente;
      buscarEnSiguiente = false;
    }
    if (!ETIQUETA_EMISOR.test(linea)) continue;
    const enLinea = buscarBancoEn(linea);
    if (enLinea) return enLinea;
    const codigoEnLinea = bancoPorCodigoEnTexto(linea);
    if (codigoEnLinea) return codigoEnLinea;
    buscarEnSiguiente = true;
  }

  // Fallback: el primer banco que aparece en el recibo (suele ser el emisor).
  return primerBancoEmisorEnTexto(texto);
}

/** ¿El valor parece una referencia/operación (no una fecha ni un monto)? */
function esCodigoReferencia(valor: string): boolean {
  const limpio = valor.trim();
  return CODIGO_REFERENCIA.test(limpio) && /\d/.test(limpio);
}

/** Referencia: número de operación (o referencia/transacción) del recibo. */
export function extraerReferencia(texto: string): string {
  const lineas = texto
    .split("\n")
    .map((l) => l.replace(/\s+/g, " ").trim())
    .filter((l) => l !== "");

  for (let i = 0; i < lineas.length; i += 1) {
    const linea = lineas.at(i) ?? "";
    for (const patron of [ETIQUETAS_OPERACION, ETIQUETAS_REFERENCIA]) {
      const codigo = (linea.match(patron)?.[1] ?? "").trim();
      if (esCodigoReferencia(codigo)) return codigo;
    }

    // Campos apilados: "Nro. de referencia:" en una línea y el código en la
    // siguiente. Se exige que la línea siguiente empiece por un código válido
    // para no casar "Referencia:" con la etiqueta del campo siguiente.
    if (!ETIQUETA_REFERENCIA_SOLA.test(linea)) continue;
    const siguiente = lineas.at(i + 1) ?? "";
    const codigoSiguiente = (siguiente.match(CODIGO_REFERENCIA_INICIO)?.[1] ?? "").trim();
    if (esCodigoReferencia(codigoSiguiente)) return codigoSiguiente;
  }
  return "";
}

/** Normaliza el nombre de un campo del JSON del comprobante para compararlo con el catálogo. */
export function normalizarClaveOcr(clave: string): string {
  return clave
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[:#.\-]+$/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

const ETIQUETAS_SOLAS = new Set([
  "banco",
  "banco emisor",
  "banco origen",
  "banco destino",
  "emisor",
  "origen",
  "monto",
  "monto total",
  "monto bs",
  "monto (bs)",
  "monto (bs.)",
  "monto de la operacion",
  "importe",
  "total",
  "referencia",
  "nro. de operacion",
  "nro de operacion",
  "nro. de referencia",
  "nro de referencia",
  "numero de operacion",
  "numero de la operacion",
  "numero de referencia",
  "operacion",
  "secuencia",
  "recibo",
  "transaccion",
  "fecha",
  "fecha de pago",
  "fecha y hora",
  "fecha y hora del envio",
  "concepto",
  "motivo",
  "descripcion",
  "nota",
  "comentario",
]);

function esEtiquetaSola(linea: string): boolean {
  return ETIQUETAS_SOLAS.has(normalizarClaveOcr(linea));
}

const PREFIJO_SIN_DOS_PUNTOS =
  /^(monto\s+total|monto\s+bs|monto\s*\(bs\.?\)|monto|importe|total|nro\.?\s*de\s*operaci[oó]n|n[uú]mero\s*de\s*la\s*operaci[oó]n|n°\s*de\s*operaci[oó]n|c[oó]digo\s*de\s*operaci[oó]n|nro\.?\s*operaci[oó]n|referencia|ref|operaci[oó]n|banco\s+emisor|banco\s+origen|banco\s+destino)\s+(#?\s*\S.*)$/i;

/**
 * Convierte el texto crudo del OCR en una lista estructurada de pares
 * `{ id, clave, claveNormalizada, valor }` (el JSON del comprobante).
 */
export function extraerFilasJson(
  texto: string
): Array<Omit<FilaJsonComprobante, "campo">> {
  const lineas = compactarNumerosConEspacios(texto.replace(/\u00a0/g, " "))
    .split("\n")
    .map((l) => l.replace(/\s+/g, " ").trim())
    .filter((l) => l !== "");

  const filas: Array<Omit<FilaJsonComprobante, "campo">> = [];
  let indice = 0;

  const pushFila = (clave: string, valor: string) => {
    const c = clave.trim();
    const v = valor.trim();
    if (!v) return;
    indice += 1;
    filas.push({
      id: `fila_${indice}`,
      clave: c,
      claveNormalizada: normalizarClaveOcr(c),
      valor: v,
    });
  };

  for (let i = 0; i < lineas.length; i += 1) {
    const linea = lineas.at(i) ?? "";
    const posDosPuntos = linea.indexOf(":");

    // 1) Par "Etiqueta: Valor" en la misma línea (evita partir horas como 14:30 si la etiqueta tiene dígitos).
    if (posDosPuntos > 0) {
      const posibleClave = linea.slice(0, posDosPuntos).trim();
      const posibleValor = linea.slice(posDosPuntos + 1).trim();
      if (posibleClave.length <= 40 && !/^\d+$/.test(posibleClave)) {
        if (posibleValor) {
          pushFila(posibleClave, posibleValor);
          continue;
        }
        // "Etiqueta:" al final y el valor viene en la línea siguiente. Las
        // fechas con hora ("05/11/2026 a las 6:48:20 AM") sí llevan ":".
        const siguiente = lineas.at(i + 1) ?? "";
        const esFechaApilada =
          ETIQUETA_FECHA.test(posibleClave) && Boolean(parseFechaDeValor(siguiente));
        if (siguiente && (!siguiente.includes(":") || esFechaApilada)) {
          pushFila(posibleClave, siguiente);
          i += 1;
          continue;
        }
      }
    }

    // 2) Etiqueta sola en una línea y su valor en la línea siguiente.
    const siguiente = lineas.at(i + 1) ?? "";
    if (
      esEtiquetaSola(linea) &&
      siguiente &&
      (!siguiente.includes(":") || Boolean(parseFechaDeValor(siguiente))) &&
      !esEtiquetaSola(siguiente)
    ) {
      pushFila(linea, siguiente);
      i += 1;
      continue;
    }

    // 3) Prefijo conocido sin ":" en la misma línea ("Nro de operacion 001234", "Total Bs 1.250,00").
    const mPrefijo = linea.match(PREFIJO_SIN_DOS_PUNTOS);
    if (mPrefijo?.[1] && mPrefijo?.[2]) {
      pushFila(mPrefijo[1], mPrefijo[2].replace(/^#\s*/, ""));
      continue;
    }

    // 4) Monto suelto sin nombre de campo (ej. "1.000,00 Bs" o "1.000,00" en Pago Móvil BDV).
    if (mayorConMoneda(linea) > 0 || esLineaMontoSuelto(linea)) {
      pushFila("Monto Bs", linea);
      continue;
    }

    // 5) Línea suelta (encabezado de banco, texto informativo, etc.).
    pushFila(`linea_${indice + 1}`, linea);
  }

  return filas;
}

/** Extrae el primer monto numérico de una celda individual seleccionada como monto. */
export function parseMontoDeValor(valor: string): number {
  const limpio = compactarNumerosConEspacios(valor);
  const directo = extraerMonto(limpio);
  if (directo > 0) return directo;
  const m = limpio.match(/\d[\d.,]*/);
  return m?.[0] ? parseNumero(m[0]) : 0;
}

/** Extrae el nombre canónico del banco desde el valor de una celda. */
export function parseBancoDeValor(valor: string): string {
  const canonico = canonicalizarBanco(valor);
  if (canonico) return canonico;
  // Nombre/sigla explícito gana sobre el código ("0105 - BANCO MERCANTIL").
  const porNombre = buscarBancoEn(valor);
  if (porNombre) return porNombre;
  // Código SUDEBAN solo ("0102****6152", "0102").
  return bancoPorCodigoEnTexto(valor);
}

/** Extrae la referencia desde el valor de una celda (sin tomar texto como "exitosa"). */
export function parseReferenciaDeValor(valor: string): string {
  const porEtiqueta = extraerReferencia(valor);
  if (porEtiqueta) {
    const soloDigitos = porEtiqueta.replace(/\D/g, "");
    if (soloDigitos.length >= 4) return soloDigitos;
  }
  const m = valor.match(/\d[\d\s-]{3,}\d/);
  if (m) {
    const digitos = m[0].replace(/\D/g, "");
    if (digitos.length >= 4) return digitos;
  }
  const soloDigitos = valor.replace(/\D/g, "");
  if (soloDigitos.length >= 4 && soloDigitos.length === valor.trim().replace(/[\s-]/g, "").length) {
    return soloDigitos;
  }
  return "";
}

/**
 * Calcula los 5 datos finales del formulario a partir de las filas del JSON
 * según el selector (`campo`) elegido en cada fila.
 */
export function resolverDatosDesdeFilas(
  filas: FilaJsonComprobante[],
  bancoFallback = ""
): DatosComprobante {
  const filaBanco = filas.find((f) => f.campo === "bank");
  const filaRef = filas.find((f) => f.campo === "reference_number");
  const filaMonto = filas.find((f) => f.campo === "amount_bs");
  const filaFecha = filas.find((f) => f.campo === "paid_at");
  const filaNota = filas.find((f) => f.campo === "payment_note");

  const bancoDeFila = filaBanco ? parseBancoDeValor(filaBanco.valor) : "";
  const bank = bancoDeFila || canonicalizarBanco(bancoFallback) || bancoFallback;
  const reference_number = filaRef ? parseReferenciaDeValor(filaRef.valor) : "";
  const amount_bs = filaMonto ? parseMontoDeValor(filaMonto.valor) : 0;
  const paid_at = filaFecha ? parseFechaDeValor(filaFecha.valor) : "";
  const payment_note = filaNota ? filaNota.valor.trim() : "";

  return {
    amount_bs,
    bank,
    reference_number,
    paid_at,
    payment_note,
  };
}

/**
 * Analiza el texto del comprobante, construye las filas del JSON y pre-selecciona
 * qué fila corresponde a Banco, Referencia, Monto en Bs, Fecha de pago y Nota:
 * 1. Primero aplica las etiquetas aprendidas para el banco detectado en `catalogo`.
 * 2. Si algún campo no casó por etiqueta aprendida, usa la heurística por defecto.
 */
export function analizarTextoComprobante(
  texto: string,
  catalogo: CatalogoPatronesOcr = obtenerCatalogoPatronesBase()
): AnalisisComprobanteOcr {
  const limpio = texto.replace(/\u00a0/g, " ");
  const filasCrudas = extraerFilasJson(limpio);
  const heuristica = extraerDatos(limpio);
  const bancoDetectado = heuristica.bank;

  const patronBanco = bancoDetectado
    ? catalogo.bancos.find((b) => b.banco === bancoDetectado)
    : undefined;

  const clavesBank = new Set((patronBanco?.campos.bank ?? []).map(normalizarClaveOcr));
  const clavesRef = new Set((patronBanco?.campos.reference_number ?? []).map(normalizarClaveOcr));
  const clavesMonto = new Set((patronBanco?.campos.amount_bs ?? []).map(normalizarClaveOcr));
  const clavesFecha = new Set((patronBanco?.campos.paid_at ?? []).map(normalizarClaveOcr));
  const clavesNota = new Set((patronBanco?.campos.payment_note ?? []).map(normalizarClaveOcr));

  const filas: FilaJsonComprobante[] = filasCrudas.map((f) => ({ ...f, campo: "" }));

  const asignarPrimeroPorClave = (
    claves: Set<string>,
    destino: CampoDestinoOcr,
    validar?: (f: FilaJsonComprobante) => boolean
  ): boolean => {
    if (claves.size === 0 || !destino) return false;
    const candidatos = filas.filter((f) => f.campo === "" && claves.has(f.claveNormalizada));
    const encontrada = validar ? candidatos.find(validar) : candidatos[0];
    if (!encontrada) return false;
    encontrada.campo = destino;
    return true;
  };

  // Paso 1: casar usando las etiquetas aprendidas del banco en ocr-bancos.json.
  // Bank/monto/ref se validan contra la heurística para no asignar destino/etiqueta equivocada.
  let tieneBank = asignarPrimeroPorClave(
    clavesBank,
    "bank",
    heuristica.bank ? (f) => parseBancoDeValor(f.valor) === heuristica.bank : undefined
  );
  let tieneRef = asignarPrimeroPorClave(
    clavesRef,
    "reference_number",
    heuristica.reference_number
      ? (f) =>
          parseReferenciaDeValor(f.valor).replace(/\D/g, "") ===
          heuristica.reference_number.replace(/\D/g, "")
      : (f) => parseReferenciaDeValor(f.valor).length >= 4
  );
  let tieneMonto = asignarPrimeroPorClave(clavesMonto, "amount_bs", (f) => {
    const m = parseMontoDeValor(f.valor);
    return m > 0 && (heuristica.amount_bs === 0 || m === heuristica.amount_bs);
  });
  let tieneFecha = asignarPrimeroPorClave(clavesFecha, "paid_at");
  let tieneNota = asignarPrimeroPorClave(clavesNota, "payment_note");

  // Paso 2: fallback heurístico para los campos que no hayan casado por plantilla
  if (!tieneBank && heuristica.bank) {
    const filaEmisor =
      filas.find(
        (f) =>
          f.campo === "" &&
          !/destino|beneficiario|receptor/i.test(f.clave) &&
          parseBancoDeValor(`${f.clave} ${f.valor}`) === heuristica.bank
      ) ??
      filas.find(
        (f) =>
          f.campo === "" &&
          !/destino|beneficiario|receptor/i.test(`${f.clave} ${f.valor}`) &&
          parseBancoDeValor(f.valor) === heuristica.bank
      );
    if (filaEmisor) {
      filaEmisor.campo = "bank";
      tieneBank = true;
    }
  }

  if (!tieneMonto && heuristica.amount_bs > 0) {
    const filaMonto =
      filas.find(
        (f) =>
          f.campo === "" &&
          LINEA_MONTO.test(f.clave) &&
          parseMontoDeValor(f.valor) === heuristica.amount_bs
      ) ??
      filas.find(
        (f) =>
          f.campo === "" &&
          !LINEA_NO_MONTO.test(f.clave) &&
          parseMontoDeValor(f.valor) === heuristica.amount_bs
      );
    if (filaMonto) {
      filaMonto.campo = "amount_bs";
      tieneMonto = true;
    }
  }

  if (!tieneRef && heuristica.reference_number) {
    const refLimpia = heuristica.reference_number.replace(/\D/g, "") || heuristica.reference_number;
    const filaRef = filas.find(
      (f) =>
        f.campo === "" &&
        (f.valor.includes(heuristica.reference_number) ||
          (refLimpia.length >= 4 && f.valor.replace(/\D/g, "") === refLimpia))
    );
    if (filaRef) {
      filaRef.campo = "reference_number";
      tieneRef = true;
    }
  }
  if (!tieneRef) {
    const filaRefEtiqueta = filas.find(
      (f) =>
        f.campo === "" &&
        !/cedula|identificaci[oó]n|documento|celular|tel[eé]fono|cuenta|tarjeta/i.test(f.clave) &&
        /referencia|operaci[oó]n|secuencia|transacci[oó]n/i.test(f.clave) &&
        parseReferenciaDeValor(f.valor).length >= 4
    );
    if (filaRefEtiqueta) {
      filaRefEtiqueta.campo = "reference_number";
      tieneRef = true;
    }
  }

  if (!tieneFecha && heuristica.paid_at) {
    const filaFecha = filas.find(
      (f) => f.campo === "" && parseFechaDeValor(f.valor) === heuristica.paid_at
    );
    if (filaFecha) {
      filaFecha.campo = "paid_at";
      tieneFecha = true;
    }
  }

  if (!tieneNota && heuristica.payment_note) {
    const nota = heuristica.payment_note;
    const filaNota = filas.find(
      (f) => f.campo === "" && f.valor.trim().toLowerCase() === nota.toLowerCase()
    );
    if (filaNota) {
      filaNota.campo = "payment_note";
      tieneNota = true;
    }
  }

  const datosResueltos = resolverDatosDesdeFilas(filas, bancoDetectado);
  return {
    textoCrudo: limpio,
    bancoDetectado: datosResueltos.bank || bancoDetectado,
    filas,
    datos: {
      amount_bs: datosResueltos.amount_bs || heuristica.amount_bs,
      bank: datosResueltos.bank || heuristica.bank,
      reference_number: datosResueltos.reference_number || heuristica.reference_number,
      paid_at: datosResueltos.paid_at || heuristica.paid_at,
      payment_note: datosResueltos.payment_note || heuristica.payment_note,
    },
  };
}

/**
 * Ejecuta Tesseract sobre el archivo de imagen y devuelve el análisis completo
 * (JSON de filas + banco detectado + pre-mapeo).
 */
export async function analizarComprobante(
  file: File,
  catalogo?: CatalogoPatronesOcr
): Promise<AnalisisComprobanteOcr> {
  const texto = await reconocerTexto(file);
  return analizarTextoComprobante(texto, catalogo);
}

/**
 * Actualiza el catálogo de aprendizaje con las etiquetas (`claveNormalizada`)
 * que el usuario confirmó en la modal para un banco canónico.
 * Garantiza **un único registro por banco**.
 */
export function aprenderPatronDeFilas(
  catalogo: CatalogoPatronesOcr,
  banco: string,
  filas: FilaJsonComprobante[]
): CatalogoPatronesOcr {
  const bancoCanonico = canonicalizarBanco(banco);
  if (!bancoCanonico) return catalogo;

  const existente = catalogo.bancos.find((b) => b.banco === bancoCanonico);
  const actual: PatronBancoOcr = existente
    ? {
        banco: bancoCanonico,
        campos: {
          bank: [...(existente.campos.bank ?? [])],
          reference_number: [...(existente.campos.reference_number ?? [])],
          amount_bs: [...(existente.campos.amount_bs ?? [])],
          paid_at: [...(existente.campos.paid_at ?? [])],
          payment_note: [...(existente.campos.payment_note ?? [])],
        },
      }
    : {
        banco: bancoCanonico,
        campos: { bank: [], reference_number: [], amount_bs: [], paid_at: [], payment_note: [] },
      };

  const registrarClave = (lista: string[], claveNorm: string): string[] => {
    const limpia = normalizarClaveOcr(claveNorm);
    if (!limpia) return lista;
    return [limpia, ...lista.filter((item) => normalizarClaveOcr(item) !== limpia)];
  };

  for (const fila of filas) {
    if (!fila.claveNormalizada) continue;
    if (fila.campo === "bank") {
      actual.campos.bank = registrarClave(actual.campos.bank, fila.claveNormalizada);
    } else if (fila.campo === "reference_number") {
      actual.campos.reference_number = registrarClave(
        actual.campos.reference_number,
        fila.claveNormalizada
      );
    } else if (fila.campo === "amount_bs") {
      actual.campos.amount_bs = registrarClave(actual.campos.amount_bs, fila.claveNormalizada);
    } else if (fila.campo === "paid_at") {
      actual.campos.paid_at = registrarClave(actual.campos.paid_at, fila.claveNormalizada);
    } else if (fila.campo === "payment_note") {
      actual.campos.payment_note = registrarClave(actual.campos.payment_note, fila.claveNormalizada);
    }
  }

  const otros = catalogo.bancos.filter((b) => b.banco !== bancoCanonico);
  return {
    bancos: [...otros, actual],
  };
}
