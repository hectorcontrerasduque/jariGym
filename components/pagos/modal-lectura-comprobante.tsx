"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Check, ChevronDown, ChevronRight, Sparkles } from "lucide-react";
import { Modal } from "@/components/ui/modal";
import { Button } from "@/components/ui/button";
import { ComprobanteInput } from "@/components/pagos/comprobante-input";
import { showToast } from "@/components/ui/toast";
import { messages } from "@/lib/messages";
import {
  analizarComprobante,
  aprenderPatronDeFilas,
  obtenerCatalogoPatronesBase,
  resolverDatosDesdeFilas,
  type CampoDestinoOcr,
  type CatalogoPatronesOcr,
  type DatosComprobante,
  type FilaJsonComprobante,
} from "@/lib/features/pagos/ocr";
import {
  guardarPatronBancoOcr,
  leerCatalogoPatronesOcr,
} from "@/lib/features/pagos/ocr-patrones.actions";

const STORAGE_KEY_PATRONES = "gym_ocr_bancos_v1";

interface ModalLecturaComprobanteProps {
  isOpen: boolean;
  onClose: () => void;
  onApply: (datos: DatosComprobante, file: File | null) => void;
}

export function ModalLecturaComprobante({
  isOpen,
  onClose,
  onApply,
}: ModalLecturaComprobanteProps) {
  const [file, setFile] = useState<File | null>(null);
  const [procesando, setProcesando] = useState(false);
  const [catalogo, setCatalogo] = useState<CatalogoPatronesOcr>(() =>
    obtenerCatalogoPatronesBase()
  );
  const [filas, setFilas] = useState<FilaJsonComprobante[]>([]);
  const [bancoDetectado, setBancoDetectado] = useState("");
  const [mostrarCamposCapturados, setMostrarCamposCapturados] = useState(false);
  const [datosHeuristica, setDatosHeuristica] = useState<DatosComprobante | null>(null);
  const versionRef = useRef(0);

  // Al abrir la modal, sincroniza el catálogo de patrones desde disco (+ fallback localStorage).
  useEffect(() => {
    if (!isOpen) return;
    let cancelado = false;
    (async () => {
      try {
        const desdeDisco = await leerCatalogoPatronesOcr();
        if (cancelado) return;
        let combinado = desdeDisco;
        if (typeof window !== "undefined") {
          const guardado = window.localStorage.getItem(STORAGE_KEY_PATRONES);
          if (guardado) {
            const local = JSON.parse(guardado) as Partial<CatalogoPatronesOcr>;
            if (Array.isArray(local.bancos)) {
              const mapa = new Map(combinado.bancos.map((b) => [b.banco, b]));
              for (const b of local.bancos) {
                if (b?.banco && b?.campos) mapa.set(b.banco, b);
              }
              combinado = { bancos: Array.from(mapa.values()) };
            }
          }
        }
        setCatalogo(combinado);
      } catch {
        // Conserva el catálogo base en memoria
      }
    })();
    return () => {
      cancelado = true;
    };
  }, [isOpen]);

  const limpiarEstado = () => {
    versionRef.current += 1;
    setFile(null);
    setProcesando(false);
    setFilas([]);
    setBancoDetectado("");
    setMostrarCamposCapturados(false);
    setDatosHeuristica(null);
  };

  const handleClose = () => {
    limpiarEstado();
    onClose();
  };

  const handleSelectFile = async (seleccionado: File | null) => {
    if (!seleccionado) {
      limpiarEstado();
      return;
    }
    const version = ++versionRef.current;
    setFile(seleccionado);
    setProcesando(true);
    try {
      const resultado = await analizarComprobante(seleccionado, catalogo);
      if (version !== versionRef.current) return;
      setFilas(resultado.filas);
      setBancoDetectado(resultado.bancoDetectado);
      setDatosHeuristica(resultado.datos);

      const yaConfigurado = Boolean(
        resultado.datos.bank &&
          catalogo.bancos.some((b) => b.banco === resultado.datos.bank) &&
          resultado.datos.reference_number &&
          resultado.datos.amount_bs > 0
      );
      // Cerrada si el banco ya está configurado y los 3 datos se reconocieron;
      // abierta si es primera vez o falta casar algún campo.
      setMostrarCamposCapturados(!yaConfigurado);

      if (
        resultado.filas.length === 0 ||
        (!resultado.datos.bank &&
          !resultado.datos.reference_number &&
          resultado.datos.amount_bs <= 0 &&
          !resultado.datos.paid_at &&
          !resultado.datos.payment_note)
      ) {
        showToast(messages.bolivares.ocrSinResultado, "warning");
      }
    } catch {
      if (version !== versionRef.current) return;
      showToast(messages.bolivares.ocrError, "warning");
    } finally {
      if (version === versionRef.current) setProcesando(false);
    }
  };

  const handleCambiarCampo = (id: string, nuevoCampo: CampoDestinoOcr) => {
    setFilas((prev) =>
      prev.map((fila) => {
        if (fila.id === id) {
          return { ...fila, campo: nuevoCampo };
        }
        // Garantiza asignación 1 a 1 por campo del formulario
        if (nuevoCampo !== "" && fila.campo === nuevoCampo) {
          return { ...fila, campo: "" };
        }
        return fila;
      })
    );
  };

  const handleCambiarValor = (id: string, nuevoValor: string) => {
    setFilas((prev) =>
      prev.map((fila) => (fila.id === id ? { ...fila, valor: nuevoValor } : fila))
    );
  };

  const datosResueltos = useMemo(() => {
    const desdeFilas = resolverDatosDesdeFilas(filas, bancoDetectado);
    const heuristica = datosHeuristica;
    return {
      amount_bs: desdeFilas.amount_bs || heuristica?.amount_bs || 0,
      bank: desdeFilas.bank || heuristica?.bank || "",
      reference_number: desdeFilas.reference_number || heuristica?.reference_number || "",
      paid_at: desdeFilas.paid_at || heuristica?.paid_at || "",
      payment_note: desdeFilas.payment_note || heuristica?.payment_note || "",
    };
  }, [filas, bancoDetectado, datosHeuristica]);

  const bancoTienePatron = useMemo(
    () =>
      Boolean(
        datosResueltos.bank &&
          catalogo.bancos.some((b) => b.banco === datosResueltos.bank)
      ),
    [catalogo.bancos, datosResueltos.bank]
  );

  const hayAlgunDato =
    Boolean(datosResueltos.bank) ||
    Boolean(datosResueltos.reference_number) ||
    datosResueltos.amount_bs > 0 ||
    Boolean(datosResueltos.paid_at) ||
    Boolean(datosResueltos.payment_note);

  const handleAceptar = () => {
    if (datosResueltos.bank && filas.length > 0) {
      const nuevoCatalogo = aprenderPatronDeFilas(
        catalogo,
        datosResueltos.bank,
        filas
      );
      setCatalogo(nuevoCatalogo);
      try {
        if (typeof window !== "undefined") {
          window.localStorage.setItem(
            STORAGE_KEY_PATRONES,
            JSON.stringify(nuevoCatalogo)
          );
        }
      } catch {
        // Ignorar si localStorage no está disponible
      }
      void guardarPatronBancoOcr(datosResueltos.bank, filas);
    }

    onApply(datosResueltos, file);
    showToast(messages.bolivares.lecturaImagen.datosAplicados, "success");
    handleClose();
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={handleClose}
      title={messages.bolivares.lecturaImagen.modalTitulo}
      className="max-w-lg"
    >
      <div className="space-y-4">
        <p className="text-xs text-gym-muted">
          {messages.bolivares.lecturaImagen.instruccion}
        </p>

        {/* 1. Carga de la imagen del comprobante */}
        <ComprobanteInput
          id="comprobante-modal-bs"
          file={file}
          onSelect={(f) => void handleSelectFile(f)}
          procesando={procesando}
          label={messages.bolivares.comprobanteLabel}
          textoVacio={messages.bolivares.subirComprobante}
        />

        {procesando && (
          <div className="flex items-center gap-2 p-3 rounded-xl bg-gym-bg border border-gym-border text-xs text-gym-primary">
            <div className="w-4 h-4 border-2 border-gym-primary border-t-transparent rounded-full animate-spin flex-shrink-0" />
            <span>{messages.bolivares.ocrLeyendo}</span>
          </div>
        )}

        {/* 2. Previsualización de los 5 datos a llevar a Mis Pagos */}
        {file && !procesando && (
          <div className="p-3 rounded-xl bg-gym-bg border border-gym-border space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-1.5">
              <p className="text-xs font-semibold text-gym-text">
                {messages.bolivares.lecturaImagen.resumenTitulo}
              </p>
              {datosResueltos.bank && (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium bg-gym-primary/15 text-gym-primary">
                  <Sparkles className="w-3 h-3" />
                  {bancoTienePatron
                    ? messages.bolivares.lecturaImagen.patronAprendido.replace(
                        "{banco}",
                        datosResueltos.bank
                      )
                    : messages.bolivares.lecturaImagen.patronNuevo}
                </span>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-xs">
              <div className="p-2 rounded-lg bg-gym-surface border border-gym-border">
                <span className="block text-[11px] text-gym-muted">
                  {messages.bolivares.bancoEmisor}
                </span>
                <span className="font-medium text-gym-text break-words">
                  {datosResueltos.bank ||
                    messages.bolivares.lecturaImagen.sinValor}
                </span>
              </div>
              <div className="p-2 rounded-lg bg-gym-surface border border-gym-border">
                <span className="block text-[11px] text-gym-muted">
                  {messages.bolivares.lecturaImagen.selectorReferencia}
                </span>
                <span className="font-mono font-medium text-gym-text break-all">
                  {datosResueltos.reference_number ||
                    messages.bolivares.lecturaImagen.sinValor}
                </span>
              </div>
              <div className="p-2 rounded-lg bg-gym-surface border border-gym-border">
                <span className="block text-[11px] text-gym-muted">
                  {messages.bolivares.montoBs}
                </span>
                <span className="font-medium text-gym-text">
                  {datosResueltos.amount_bs > 0
                    ? `${datosResueltos.amount_bs.toLocaleString("es-VE", {
                        minimumFractionDigits: 2,
                        maximumFractionDigits: 2,
                      })} Bs`
                    : messages.bolivares.lecturaImagen.sinValor}
                </span>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
              <div className="p-2 rounded-lg bg-gym-surface border border-gym-border">
                <span className="block text-[11px] text-gym-muted">
                  {messages.bolivares.lecturaImagen.selectorFecha}
                </span>
                <span className="font-medium text-gym-text">
                  {datosResueltos.paid_at
                    ? datosResueltos.paid_at.split("-").reverse().join("/")
                    : messages.bolivares.lecturaImagen.sinValor}
                </span>
              </div>
              <div className="p-2 rounded-lg bg-gym-surface border border-gym-border">
                <span className="block text-[11px] text-gym-muted">
                  {messages.bolivares.lecturaImagen.selectorNotas}
                </span>
                <span className="font-medium text-gym-text break-words">
                  {datosResueltos.payment_note ||
                    messages.bolivares.lecturaImagen.sinValor}
                </span>
              </div>
            </div>
          </div>
        )}

        {/* 3. Formulario colapsable de filas capturadas del JSON (Valor + Selector de campo) */}
        {file && !procesando && (
          <div className="rounded-xl border border-gym-border bg-gym-bg/60 overflow-hidden">
            <button
              type="button"
              onClick={() => setMostrarCamposCapturados((prev) => !prev)}
              aria-expanded={mostrarCamposCapturados}
              className="w-full flex items-center justify-between gap-2 p-3 text-left hover:bg-gym-surface/60 transition-colors"
            >
              <div className="min-w-0">
                <p className="text-xs font-semibold text-gym-text">
                  {messages.bolivares.lecturaImagen.camposCapturadosTitulo}
                </p>
                <p className="text-[11px] text-gym-muted">
                  {mostrarCamposCapturados
                    ? messages.bolivares.lecturaImagen.camposCapturadosSubtitulo
                    : messages.bolivares.lecturaImagen.notaRepararSeleccion}
                </p>
              </div>
              {mostrarCamposCapturados ? (
                <ChevronDown className="w-4 h-4 text-gym-muted flex-shrink-0" />
              ) : (
                <ChevronRight className="w-4 h-4 text-gym-muted flex-shrink-0" />
              )}
            </button>

            {mostrarCamposCapturados && (
              <div className="p-3 pt-0 border-t border-gym-border/60">
                {filas.length === 0 ? (
                  <p className="p-3 mt-2 rounded-xl bg-gym-bg border border-gym-border text-xs text-gym-muted text-center">
                    {messages.bolivares.lecturaImagen.sinFilas}
                  </p>
                ) : (
                  <div className="max-h-64 overflow-y-auto space-y-2 pr-1 mt-2">
                    {filas.map((fila) => {
                      const activa = fila.campo !== "";
                      return (
                        <div
                          key={fila.id}
                          className={`p-2.5 rounded-xl border transition-colors space-y-2 sm:space-y-0 sm:grid sm:grid-cols-12 sm:items-center sm:gap-2 ${
                            activa
                              ? "bg-gym-primary/10 border-gym-primary/50"
                              : "bg-gym-bg border-gym-border"
                          }`}
                        >
                          {/* En móvil: etiqueta del JSON + selector en la fila superior */}
                          <div className="flex items-center justify-between gap-2 sm:col-span-4">
                            <span
                              className="text-xs font-medium text-gym-muted truncate"
                              title={fila.clave}
                            >
                              {fila.clave}
                            </span>
                            <select
                              aria-label={fila.clave}
                              value={fila.campo}
                              onChange={(e) =>
                                handleCambiarCampo(
                                  fila.id,
                                  e.target.value as CampoDestinoOcr
                                )
                              }
                              className="sm:hidden px-2.5 py-1.5 rounded-lg bg-gym-surface border border-gym-border text-xs text-gym-text focus:outline-none focus:ring-2 focus:ring-gym-primary"
                            >
                              <option value="">
                                {messages.bolivares.lecturaImagen.selectorNoUsar}
                              </option>
                              <option value="bank">
                                {messages.bolivares.lecturaImagen.selectorBanco}
                              </option>
                              <option value="reference_number">
                                {messages.bolivares.lecturaImagen.selectorReferencia}
                              </option>
                              <option value="amount_bs">
                                {messages.bolivares.lecturaImagen.selectorMonto}
                              </option>
                              <option value="paid_at">
                                {messages.bolivares.lecturaImagen.selectorFecha}
                              </option>
                              <option value="payment_note">
                                {messages.bolivares.lecturaImagen.selectorNotas}
                              </option>
                            </select>
                          </div>

                          {/* Valor editable */}
                          <div className="sm:col-span-5">
                            <input
                              type="text"
                              value={fila.valor}
                              onChange={(e) =>
                                handleCambiarValor(fila.id, e.target.value)
                              }
                              className="w-full px-2.5 py-1.5 rounded-lg bg-gym-surface border border-gym-border text-xs text-gym-text focus:outline-none focus:ring-2 focus:ring-gym-primary"
                            />
                          </div>

                          {/* En escritorio: selector a la derecha */}
                          <div className="hidden sm:block sm:col-span-3">
                            <select
                              aria-label={`${fila.clave} desktop`}
                              value={fila.campo}
                              onChange={(e) =>
                                handleCambiarCampo(
                                  fila.id,
                                  e.target.value as CampoDestinoOcr
                                )
                              }
                              className="w-full px-2 py-1.5 rounded-lg bg-gym-surface border border-gym-border text-xs text-gym-text focus:outline-none focus:ring-2 focus:ring-gym-primary"
                            >
                              <option value="">
                                {messages.bolivares.lecturaImagen.selectorNoUsar}
                              </option>
                              <option value="bank">
                                {messages.bolivares.lecturaImagen.selectorBanco}
                              </option>
                              <option value="reference_number">
                                {messages.bolivares.lecturaImagen.selectorReferencia}
                              </option>
                              <option value="amount_bs">
                                {messages.bolivares.lecturaImagen.selectorMonto}
                              </option>
                              <option value="paid_at">
                                {messages.bolivares.lecturaImagen.selectorFecha}
                              </option>
                              <option value="payment_note">
                                {messages.bolivares.lecturaImagen.selectorNotas}
                              </option>
                            </select>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {/* Botones de acción (responsive en móvil) */}
        <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2 pt-2 border-t border-gym-border">
          <Button
            type="button"
            variant="secondary"
            onClick={handleClose}
            className="w-full sm:w-auto"
          >
            {messages.common.cancelar}
          </Button>
          <Button
            type="button"
            onClick={handleAceptar}
            disabled={!file || procesando || !hayAlgunDato}
            className="w-full sm:w-auto inline-flex items-center justify-center gap-1.5"
          >
            <Check className="w-4 h-4" />
            {messages.bolivares.lecturaImagen.aceptar}
          </Button>
        </div>
      </div>
    </Modal>
  );
}
