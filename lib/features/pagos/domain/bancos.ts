/**
 * Catálogo canónico de bancos venezolanos.
 *
 * Fuente única para el OCR (`lib/features/pagos/ocr.ts`) y para el combobox del
 * formulario de pago en Bs. Normalizar aquí evita guardar variantes del mismo
 * banco ("bdv", "banco provincial", "BANCO DE VENEZUELA", …).
 */

export interface BancoAlias {
  nombre: string;
  alias: string[];
}

/**
 * Lista canónica (nombre comercial a mostrar/guardar).
 * Basada en el listado del BCV (27 instituciones en la cámara de compensación).
 */
export const BANCOS_CANONICOS: string[] = [
  "100% Banco",
  "Banco Activo",
  "Banco Agrícola de Venezuela",
  "Banco Caroní",
  "Banco de la Fuerza Armada Nacional Bolivariana",
  "Banco de Venezuela",
  "Banco del Tesoro",
  "Banco Digital de los Trabajadores",
  "Banco Exterior",
  "Banco Fondo Común",
  "Banco Internacional de Desarrollo",
  "Banco Nacional de Crédito",
  "Banco Plaza",
  "Banco Sofitasa",
  "Bancamiga",
  "Bancaribe",
  "Bancrecer",
  "Banesco",
  "Bangente",
  "Banplus",
  "BBVA Provincial",
  "Delsur",
  "Instituto Municipal de Crédito Popular",
  "Mercantil",
  "N58 Banco Digital",
  "R4",
  "Venezolano de Crédito",
];

/**
 * Alias/variantes → nombre canónico. Solo sirven para encontrar/normalizar;
 * el combobox siempre muestra el nombre comercial.
 */
export const ALIAS_BANCOS: BancoAlias[] = [
  { nombre: "100% Banco", alias: ["100 banco", "cien por ciento banco"] },
  { nombre: "Banco Agrícola de Venezuela", alias: ["banco agricola"] },
  { nombre: "Banco Caroní", alias: ["caroni", "banco caroni"] },
  {
    nombre: "Banco de la Fuerza Armada Nacional Bolivariana",
    alias: ["banfanb", "fuerza armada", "banco de la fuerza armada"],
  },
  { nombre: "Banco de Venezuela", alias: ["bdv", "banco venezuela", "bco venezuela"] },
  { nombre: "Banco del Tesoro", alias: ["tesoro"] },
  {
    nombre: "Banco Digital de los Trabajadores",
    alias: ["bdt", "bicentenario", "banco bicentenario", "digital de los trabajadores"],
  },
  { nombre: "Banco Fondo Común", alias: ["bfc", "fondo comun", "banco fondo comun"] },
  {
    nombre: "Banco Internacional de Desarrollo",
    alias: ["bid", "internacional de desarrollo"],
  },
  { nombre: "Banco Nacional de Crédito", alias: ["bnc", "nacional de credito"] },
  { nombre: "Banco Sofitasa", alias: ["sofitasa"] },
  { nombre: "Bancamiga", alias: ["banco amiga"] },
  { nombre: "Bancaribe", alias: ["banco del caribe"] },
  { nombre: "Bangente", alias: ["banco de la gente emprendedora"] },
  { nombre: "Banplus", alias: ["banco plus"] },
  { nombre: "BBVA Provincial", alias: ["provincial", "banco provincial", "bbva"] },
  { nombre: "Delsur", alias: ["banco del sur", "banco delsur"] },
  {
    nombre: "Instituto Municipal de Crédito Popular",
    alias: ["imcp", "credito popular"],
  },
  { nombre: "Mercantil", alias: ["banco mercantil", "tpago"] },
  { nombre: "N58 Banco Digital", alias: ["n58"] },
  { nombre: "R4", alias: ["r4", "mi banco", "r4 banco microfinanciero"] },
  {
    nombre: "Venezolano de Crédito",
    alias: ["venezolano de credito", "banco venezolano de credito"],
  },
];

/**
 * Códigos SUDEBAN de 4 dígitos → nombre canónico.
 * Los comprobantes de Pago Móvil muestran el banco emisor como código
 * ("Origen: 0102****6152"), sin nombre: 0102 es Banco de Venezuela.
 */
const CODIGOS_SUDEBAN: Array<{ codigo: string; nombre: string }> = [
  { codigo: "0102", nombre: "Banco de Venezuela" },
  { codigo: "0104", nombre: "BBVA Provincial" },
  { codigo: "0105", nombre: "Mercantil" },
  { codigo: "0108", nombre: "Banco Nacional de Crédito" },
  { codigo: "0114", nombre: "Bancaribe" },
  { codigo: "0115", nombre: "Banco Exterior" },
  { codigo: "0128", nombre: "Banco Caroní" },
  { codigo: "0134", nombre: "Banco del Tesoro" },
  { codigo: "0137", nombre: "Banco Sofitasa" },
  { codigo: "0138", nombre: "Banco Plaza" },
  { codigo: "0146", nombre: "Banco de la Fuerza Armada Nacional Bolivariana" },
  { codigo: "0151", nombre: "Banco Fondo Común" },
  { codigo: "0156", nombre: "100% Banco" },
  { codigo: "0157", nombre: "Banco Activo" },
  { codigo: "0163", nombre: "Instituto Municipal de Crédito Popular" },
  { codigo: "0166", nombre: "Banco Agrícola de Venezuela" },
  { codigo: "0168", nombre: "Banplus" },
  { codigo: "0169", nombre: "Bangente" },
  { codigo: "0171", nombre: "R4" },
  { codigo: "0172", nombre: "Delsur" },
  { codigo: "0174", nombre: "Banco Internacional de Desarrollo" },
  { codigo: "0177", nombre: "Bancamiga" },
  { codigo: "0178", nombre: "Banco Digital de los Trabajadores" },
  { codigo: "0190", nombre: "N58 Banco Digital" },
  { codigo: "0191", nombre: "Venezolano de Crédito" },
];

/** Nombre canónico de un código SUDEBAN ("0102"), o null si no se conoce. */
export function bancoPorCodigo(codigo: string): string | null {
  const limpio = codigo.trim();
  const encontrado = CODIGOS_SUDEBAN.find((c) => c.codigo === limpio);
  return encontrado?.nombre ?? null;
}

/**
 * Primer banco conocido citado por su código SUDEBAN en un texto
 * ("Origen: 0102****6152" → Banco de Venezuela). Vacío si no hay ninguno.
 */
export function bancoPorCodigoEnTexto(texto: string): string {
  const codigos = texto.match(/\b\d{4}\b/g);
  if (!codigos) return "";
  for (const codigo of codigos) {
    const nombre = bancoPorCodigo(codigo);
    if (nombre) return nombre;
  }
  return "";
}

/** Normaliza para comparar: minúsculas, sin acentos, espacios simples. */
export function normalizarBanco(texto: string): string {
  return texto
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function clavesPorBanco(): Array<{ nombre: string; claves: string[] }> {
  return BANCOS_CANONICOS.map((nombre) => {
    const alias = ALIAS_BANCOS.find((a) => a.nombre === nombre)?.alias ?? [];
    return { nombre, claves: [normalizarBanco(nombre), ...alias.map(normalizarBanco)] };
  });
}

/**
 * Devuelve el nombre canónico si el texto coincide (exacto) con un banco o alias.
 * `null` si no coincide: el formulario debe rechazarlo para no guardar variantes.
 */
export function canonicalizarBanco(texto: string): string | null {
  const consulta = normalizarBanco(texto);
  if (!consulta) return null;
  for (const { nombre, claves } of clavesPorBanco()) {
    if (claves.includes(consulta)) return nombre;
  }
  return null;
}

/** Filtra el catálogo por nombre o alias (para el dropdown del combobox). */
export function buscarBancos(consulta: string): string[] {
  const q = normalizarBanco(consulta);
  const claves = clavesPorBanco();
  if (!q) return claves.map((c) => c.nombre);
  return claves.filter((c) => c.claves.some((clave) => clave.includes(q))).map((c) => c.nombre);
}

export interface CoincidenciaBanco {
  nombre: string;
  indice: number;
}

/**
 * Bancos mencionados en un texto libre (OCR), ordenados por posición.
 * Solo la primera aparición de cada banco.
 */
export function bancosEnTexto(texto: string): CoincidenciaBanco[] {
  const normalizado = normalizarBanco(texto);
  if (!normalizado) return [];
  const encontrados: CoincidenciaBanco[] = [];
  for (const { nombre, claves } of clavesPorBanco()) {
    let indice = Number.POSITIVE_INFINITY;
    for (const clave of claves) {
      const i = normalizado.indexOf(clave);
      if (i !== -1 && i < indice) indice = i;
    }
    if (indice !== Number.POSITIVE_INFINITY) encontrados.push({ nombre, indice });
  }
  return encontrados.sort((a, b) => a.indice - b.indice);
}
