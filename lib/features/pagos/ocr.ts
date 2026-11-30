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
 * - monto en Bs: número grande (> 100) con posible separador de miles / "Bs".
 * - banco: nombre de los bancos venezolanos conocidos (Mercantil, Banesco…).
 * - referencia: número junto a "referencia", "nro. operación", "transacción".
 */

import { bancosEnTexto, canonicalizarBanco } from "./domain/bancos";
import catalogoBaseJson from "./domain/ocr-bancos.json";

/** Resultado del OCR — campos editables por el usuario antes de enviar. */
export interface DatosComprobante {
  /** Monto en Bs detectado (0 si no se encontró). */
  amount_bs: number;
  /** Banco detectado ("" si no se encontró). */
  bank: string;
  /** Referencia / nro. de operación detectado ("" si no se encontró). */
  reference_number: string;
}

/** Campo del formulario de pago al que puede casarse una fila del JSON del comprobante. */
export type CampoDestinoOcr = "bank" | "reference_number" | "amount_bs" | "";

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
      },
    })),
  };
}

/** Busca un banco conocido (nombre o alias) en un fragmento de texto. */
function buscarBancoEn(texto: string): string {
  return bancosEnTexto(texto)[0]?.nombre ?? "";
}

/** Primer banco conocido según su posición en el texto. */
function primerBancoEnTexto(texto: string): string {
  return bancosEnTexto(texto)[0]?.nombre ?? "";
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

/** Etiquetas que preceden a la referencia/operación en recibos. */
const ETIQUETAS_OPERACION =
  /(?:operaci[oó]n|secuencia|confirmaci[oó]n|receipt|operation)[\s:#]*([A-Z0-9][A-Z0-9-]{3,})/i;

const ETIQUETAS_REFERENCIA =
  /(?:referencia|transacci[oó]n)[\s:#]*([A-Z0-9][A-Z0-9-]{3,})/i;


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

/** OCR puro: devuelve el texto completo de la imagen. */
async function reconocerTexto(file: File): Promise<string> {
  // Lazy: tesseract.js pesa; solo se carga cuando el miembro sube una imagen.
  const { createWorker } = await import("tesseract.js");
  const worker = await createWorker("spa"); // español: recibos en Bs
  try {
    const { data } = await worker.recognize(file);
    return data.text || "";
  } finally {
    await worker.terminate();
  }
}

/**
 * Parsea el texto del OCR → datos del comprobante.
 * Exportada para unit-tests sin ejecutar tesseract.
 */
export function extraerDatos(texto: string): DatosComprobante {
  const limpio = texto.replace(/\u00a0/g, " ");
  return {
    amount_bs: extraerMonto(limpio),
    bank: extraerBanco(limpio),
    reference_number: extraerReferencia(limpio),
  };
}

/**
 * Monto en Bs. El recibo siempre lo identifica de alguna de estas formas:
 * 1. Número junto a la etiqueta "Monto" ("Monto: 1.500.000,00").
 * 2. Número marcado con "Bs" en una línea de monto/total/importe.
 * 3. Número marcado con "Bs" (al inicio o al final) en cualquier otra línea.
 * Sin ninguna de esas señales devuelve 0: preferimos dejar el campo vacío a
 * colar el número de operación, destino o cuenta.
 */
export function extraerMonto(texto: string): number {
  const lineas = texto
    .split("\n")
    .map((l) => l.replace(/\s+/g, " ").trim())
    .filter((l) => l !== "");

  // 1. El número que sigue a la etiqueta "Monto".
  for (const linea of lineas) {
    const m = linea.match(ETIQUETA_MONTO_NUM);
    const valor = parseNumero(m?.[1] ?? "");
    if (valor >= 100) return valor;
  }

  // 2. Número con "Bs" en una línea de monto/total/importe.
  for (const linea of lineas) {
    if (!LINEA_MONTO.test(linea)) continue;
    const valor = mayorConMoneda(linea);
    if (valor > 0) return valor;
  }

  // 3. Número con "Bs" en cualquier otra línea (evitando operación/datos/destino).
  const permitidas = lineas.filter((l) => !LINEA_NO_MONTO.test(l));
  return mayorConMoneda(permitidas.join("\n"));
}

/** Mayor número marcado como moneda (Bs antes o después) en un texto. */
function mayorConMoneda(texto: string): number {
  if (!texto) return 0;
  const patrones = [/(\d[\d.,]*)\s*bs\b/gi, /\bbs\.?\s*(\d[\d.,]*)/gi];
  let mejor = 0;
  for (const patron of patrones) {
    for (const m of texto.matchAll(patron)) {
      const valor = parseNumero(m[1] ?? "");
      if (valor > mejor && valor >= 100) mejor = valor;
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
 * (etiqueta "banco emisor/origen"; sigla BDV → Banco de Venezuela). Si no hay
 * etiqueta de emisor, se usa el primer banco conocido del texto.
 */
export function extraerBanco(texto: string): string {
  // Etiqueta de emisor/origen: el banco puede estar en la misma línea o en la
  // siguiente (recibos con etiqueta y valor en líneas separadas).
  let buscarEnSiguiente = false;
  for (const linea of texto.split("\n")) {
    if (buscarEnSiguiente) {
      const enSiguiente = buscarBancoEn(linea);
      if (enSiguiente) return enSiguiente;
      buscarEnSiguiente = false;
    }
    if (!ETIQUETA_EMISOR.test(linea)) continue;
    const enLinea = buscarBancoEn(linea);
    if (enLinea) return enLinea;
    buscarEnSiguiente = true;
  }

  // Fallback: el primer banco que aparece en el recibo (suele ser el emisor).
  return primerBancoEnTexto(texto);
}

/** Referencia: número de operación (o referencia/transacción) del recibo. */
export function extraerReferencia(texto: string): string {
  for (const patron of [ETIQUETAS_OPERACION, ETIQUETAS_REFERENCIA]) {
    const m = texto.match(patron);
    const codigo = (m?.[1] ?? "").trim();
    if (/\d/.test(codigo)) return codigo;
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
  "concepto",
]);

function esEtiquetaSola(linea: string): boolean {
  return ETIQUETAS_SOLAS.has(normalizarClaveOcr(linea));
}

const PREFIJO_SIN_DOS_PUNTOS =
  /^(monto\s+total|monto\s+bs|monto|importe|total|nro\.?\s*de\s*operaci[oó]n|n[uú]mero\s*de\s*la\s*operaci[oó]n|n°\s*de\s*operaci[oó]n|c[oó]digo\s*de\s*operaci[oó]n|nro\.?\s*operaci[oó]n|referencia|ref|operaci[oó]n|banco\s+emisor|banco\s+origen|banco\s+destino)\s+(#?\s*\S.*)$/i;

/**
 * Convierte el texto crudo del OCR en una lista estructurada de pares
 * `{ id, clave, claveNormalizada, valor }` (el JSON del comprobante).
 */
export function extraerFilasJson(
  texto: string
): Array<Omit<FilaJsonComprobante, "campo">> {
  const lineas = texto
    .replace(/\u00a0/g, " ")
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
        // "Etiqueta:" al final y el valor viene en la línea siguiente.
        const siguiente = lineas.at(i + 1) ?? "";
        if (siguiente && !siguiente.includes(":")) {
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
      !siguiente.includes(":") &&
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

    // 4) Línea suelta (encabezado de banco, monto suelto, etc.).
    pushFila(`linea_${indice + 1}`, linea);
  }

  return filas;
}

/** Extrae el primer monto numérico de una celda individual seleccionada como monto. */
export function parseMontoDeValor(valor: string): number {
  const directo = extraerMonto(valor);
  if (directo > 0) return directo;
  const m = valor.match(/\d[\d.,]*/);
  return m?.[0] ? parseNumero(m[0]) : 0;
}

/** Extrae el nombre canónico del banco desde el valor de una celda. */
export function parseBancoDeValor(valor: string): string {
  const canonico = canonicalizarBanco(valor);
  if (canonico) return canonico;
  return buscarBancoEn(valor);
}

/** Extrae solo los dígitos de referencia desde el valor de una celda. */
export function parseReferenciaDeValor(valor: string): string {
  const porEtiqueta = extraerReferencia(valor);
  if (porEtiqueta) {
    const soloDigitos = porEtiqueta.replace(/\D/g, "");
    return soloDigitos || porEtiqueta;
  }
  const digitos = valor.replace(/\D/g, "");
  return digitos || valor.trim();
}

/**
 * Calcula los 3 datos finales del formulario a partir de las filas del JSON
 * según el selector (`campo`) elegido en cada fila.
 */
export function resolverDatosDesdeFilas(
  filas: FilaJsonComprobante[],
  bancoFallback = ""
): DatosComprobante {
  const filaBanco = filas.find((f) => f.campo === "bank");
  const filaRef = filas.find((f) => f.campo === "reference_number");
  const filaMonto = filas.find((f) => f.campo === "amount_bs");

  const bancoDeFila = filaBanco ? parseBancoDeValor(filaBanco.valor) : "";
  const bank = bancoDeFila || canonicalizarBanco(bancoFallback) || bancoFallback;
  const reference_number = filaRef ? parseReferenciaDeValor(filaRef.valor) : "";
  const amount_bs = filaMonto ? parseMontoDeValor(filaMonto.valor) : 0;

  return {
    amount_bs,
    bank,
    reference_number,
  };
}

/**
 * Analiza el texto del comprobante, construye las filas del JSON y pre-selecciona
 * qué fila corresponde a Banco, Referencia y Monto en Bs:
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

  const filas: FilaJsonComprobante[] = filasCrudas.map((f) => ({ ...f, campo: "" }));

  const asignarPrimeroPorClave = (claves: Set<string>, destino: CampoDestinoOcr): boolean => {
    if (claves.size === 0 || !destino) return false;
    const encontrada = filas.find((f) => f.campo === "" && claves.has(f.claveNormalizada));
    if (!encontrada) return false;
    encontrada.campo = destino;
    return true;
  };

  // Paso 1: casar usando las etiquetas aprendidas del banco en ocr-bancos.json
  let tieneBank = asignarPrimeroPorClave(clavesBank, "bank");
  let tieneRef = asignarPrimeroPorClave(clavesRef, "reference_number");
  let tieneMonto = asignarPrimeroPorClave(clavesMonto, "amount_bs");

  // Paso 2: fallback heurístico para los campos que no hayan casado por plantilla
  if (!tieneBank && heuristica.bank) {
    const filaEmisor =
      filas.find(
        (f) =>
          f.campo === "" &&
          !/destino/i.test(f.clave) &&
          parseBancoDeValor(`${f.clave} ${f.valor}`) === heuristica.bank
      ) ??
      filas.find((f) => f.campo === "" && parseBancoDeValor(f.valor) === heuristica.bank);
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

  const datosResueltos = resolverDatosDesdeFilas(filas, bancoDetectado);
  return {
    textoCrudo: limpio,
    bancoDetectado: datosResueltos.bank || bancoDetectado,
    filas,
    datos: {
      amount_bs: datosResueltos.amount_bs || heuristica.amount_bs,
      bank: datosResueltos.bank || heuristica.bank,
      reference_number: datosResueltos.reference_number || heuristica.reference_number,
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
          bank: [...existente.campos.bank],
          reference_number: [...existente.campos.reference_number],
          amount_bs: [...existente.campos.amount_bs],
        },
      }
    : {
        banco: bancoCanonico,
        campos: { bank: [], reference_number: [], amount_bs: [] },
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
    }
  }

  const otros = catalogo.bancos.filter((b) => b.banco !== bancoCanonico);
  return {
    bancos: [...otros, actual],
  };
}
