// Instalar el agente en los TV box por la red, desde el servidor: sin llevar un PC hasta el equipo.
import { useCallback, useEffect, useMemo, useState } from 'react';
import { CheckCircle2, Download, Radar, XCircle } from 'lucide-react';
import { api, errorMessage } from '../../api';
import { Modal } from '../../components/Modal';
import { useToast } from '../../components/Toast';
import { Badge, FormField, Spinner } from '../../components/ui';
import type { DecoAdbDevice, DecoAdbJob, DecoAdbStatus, DecoRemovableApp } from '../../types';
import {
  DecoPrepareFields, PREPARE_INICIAL, comoPeticion, hayQueHacer, marcadasDeFabrica, type DecoPrepareValue,
} from './DecoPrepare';

const SEGUIMIENTO_MS = 2000;

const nombreDe = (d: DecoAdbDevice) =>
  d.kind?.label || [d.brand, d.model].filter(Boolean).join(' ') || 'Equipo sin identificar';

export function DecoAdbModal({ open, onClose, onDone }: { open: boolean; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const [estado, setEstado] = useState<DecoAdbStatus | null>(null);
  const [rango, setRango] = useState('');
  const [buscando, setBuscando] = useState(false);
  const [equipos, setEquipos] = useState<DecoAdbDevice[] | null>(null);
  const [elegidos, setElegidos] = useState<string[]>([]);
  const [cerrarAdb, setCerrarAdb] = useState(false);
  const [preparar, setPreparar] = useState<DecoPrepareValue>(PREPARE_INICIAL);
  const [trabajo, setTrabajo] = useState<DecoAdbJob | null>(null);
  const [detalle, setDetalle] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setEquipos(null);
    setElegidos([]);
    setTrabajo(null);
    setDetalle(null);
    api.decos.adb()
      .then((s) => {
        setEstado(s);
        setRango((r) => r || s.suggested_range);
      })
      .catch((e) => toast.error(errorMessage(e)));
  }, [open, toast]);

  // Sigue el avance mientras el trabajo no haya terminado.
  const idTrabajo = trabajo?.id;
  const terminado = Boolean(trabajo?.finished_at);
  useEffect(() => {
    if (idTrabajo === undefined || terminado) return undefined;
    const t = window.setTimeout(() => {
      api.decos.adbJob(idTrabajo).then(setTrabajo).catch((e) => toast.error(errorMessage(e)));
    }, SEGUIMIENTO_MS);
    return () => window.clearTimeout(t);
  }, [idTrabajo, terminado, trabajo, toast]);

  // Al terminar, refresca la lista: los equipos recién instalados reportan solos.
  const avisar = useCallback(() => onDone(), [onDone]);
  useEffect(() => {
    if (terminado) avisar();
  }, [terminado, avisar]);

  // Apps de los equipos elegidos, sin repetir: en cada uno se quitan solo las que tenga.
  const apps = useMemo(() => {
    const porPaquete = new Map<string, DecoRemovableApp>();
    for (const d of equipos ?? []) {
      if (elegidos.includes(d.ip)) for (const a of d.removable ?? []) porPaquete.set(a.package, a);
    }
    return [...porPaquete.values()].sort((a, b) => Number(b.iptv) - Number(a.iptv) || a.package.localeCompare(b.package));
  }, [equipos, elegidos]);
  // Al cambiar los equipos elegidos cambian las apps: se vuelven a marcar las de IPTV conocidas.
  useEffect(() => {
    setPreparar((v) => ({ ...v, remove: marcadasDeFabrica(apps), user: elegidos.length === 1 ? v.user : null }));
  }, [apps, elegidos.length]);

  const buscar = async () => {
    setBuscando(true);
    setEquipos(null);
    try {
      const r = await api.decos.adbScan(rango.trim());
      setEquipos(r.devices);
      setElegidos(r.devices.filter((d) => d.authorized && !d.has_agent).map((d) => d.ip));
      if (!r.devices.length) toast.info(`Ningún TV box con la depuración abierta en ${r.scanned} direcciones`);
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBuscando(false);
    }
  };

  const instalar = async () => {
    try {
      setTrabajo(await api.decos.adbInstall({
        ips: elegidos, close_adb: cerrarAdb, prepare: hayQueHacer(preparar) ? comoPeticion(preparar) : null,
      }));
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };

  const bien = trabajo?.devices.filter((d) => d.status === 'done').length ?? 0;
  const mal = trabajo?.devices.filter((d) => d.status === 'failed').length ?? 0;

  const pie = (
    <>
      <button type="button" className="btn btn-secondary" onClick={onClose}>
        {trabajo && !terminado ? 'Dejar corriendo' : 'Cerrar'}
      </button>
      {!trabajo && (
        <button type="button" className="btn btn-primary" onClick={() => void instalar()} disabled={!elegidos.length}>
          <Download size={16} /> Instalar en {elegidos.length} {elegidos.length === 1 ? 'equipo' : 'equipos'}
        </button>
      )}
    </>
  );

  return (
    <Modal open={open} title="Instalar el agente por la red" onClose={onClose} size="lg" footer={pie}>
      <div className="stack">
        {estado && !estado.available && (
          <p className="text-red">
            Falta <span className="mono">adb</span> en el servidor. Instálalo con{' '}
            <span className="mono">sudo apt-get install -y adb</span> y vuelve a abrir esta ventana.
          </p>
        )}

        {!trabajo && (
          <>
            <p className="muted">
              El servidor se conecta a los TV box por su depuración ADB, les copia el agente y los reinicia: no hay que
              llevar un PC hasta el equipo. Hace falta que el TV box tenga root y la depuración por red encendida.
              Para un equipo en casa del cliente, reenvía en su router un puerto hacia el 5555 del TV box y escribe
              aquí esa dirección con el puerto; deja marcado «cerrar la depuración al terminar» y quita el reenvío
              después.
            </p>

            <div className="grid-2 align-start">
              <FormField
                label="Dónde buscar"
                hint="Una IP, un tramo (192.168.30.10-60) o una red (192.168.30.0/24). Si el router del cliente reenvía la depuración a otro puerto, escríbelo: 190.40.1.2:15555. Máximo 1024 direcciones."
              >
                <input
                  className="input mono"
                  value={rango}
                  onChange={(e) => setRango(e.target.value)}
                  placeholder="192.168.30.0/24"
                  disabled={buscando}
                />
              </FormField>
              <div>
                <div className="field-label">&nbsp;</div>
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() => void buscar()}
                  disabled={buscando || !rango.trim() || !estado?.available}
                >
                  {buscando ? <Spinner size={14} /> : <Radar size={16} />} Buscar equipos
                </button>
              </div>
            </div>

            {equipos && equipos.length > 0 && (
              <>
                <div className="field-label">
                  {equipos.length === 1 ? '1 equipo encontrado' : `${equipos.length} equipos encontrados`}
                </div>
                <div className="checklist-items">
                  {equipos.map((d) => (
                    <label key={d.ip} className={`check-row checklist-item ${elegidos.includes(d.ip) ? 'is-checked' : ''}`}>
                      <input
                        className="checkbox"
                        type="checkbox"
                        checked={elegidos.includes(d.ip)}
                        disabled={!d.authorized}
                        onChange={() => setElegidos((prev) => (
                          prev.includes(d.ip) ? prev.filter((x) => x !== d.ip) : [...prev, d.ip]
                        ))}
                      />
                      <span className="check-text grow">
                        <span className="check-label">
                          <span className="mono">{d.ip}</span> · {nombreDe(d)}
                          {d.android ? ` · Android ${d.android}` : ''}
                        </span>
                        {!d.authorized && (
                          <span className="muted text-xs">{d.detail || 'El equipo no aceptó la conexión'}</span>
                        )}
                        {d.has_agent && <span className="muted text-xs">Ya tiene el agente: se vuelve a instalar.</span>}
                      </span>
                      {d.has_app && <Badge tone="blue">Con PTOVISION</Badge>}
                      {d.has_agent && <Badge tone="green">Con agente</Badge>}
                    </label>
                  ))}
                </div>

                {elegidos.length > 0 && (
                  <DecoPrepareFields
                    apps={apps}
                    value={preparar}
                    onChange={setPreparar}
                    sinCuenta={elegidos.length > 1 ? 'La cuenta se manda a un equipo a la vez: elige uno solo, o ponla después desde su ficha.' : undefined}
                  />
                )}

                <label className="check-row">
                  <input
                    className="checkbox"
                    type="checkbox"
                    checked={cerrarAdb}
                    onChange={(e) => setCerrarAdb(e.target.checked)}
                  />
                  <span className="check-text">
                    <span className="check-label">Cerrar la depuración ADB al terminar</span>
                    <span className="muted text-xs">
                      Recomendado: con el agente puesto ya no hace falta dejarla abierta en la red.
                    </span>
                  </span>
                </label>
              </>
            )}
          </>
        )}

        {trabajo && (
          <>
            <div className="checklist-items">
              {trabajo.devices.map((d) => (
                <div key={d.ip} className="checklist-item">
                  <span className="check-text grow">
                    <span className="check-label">
                      <span className="mono">{d.ip}</span>
                      {d.status === 'pending' && <span className="muted"> · en espera</span>}
                      {d.status === 'running' && <span className="muted"> · instalando…</span>}
                      {d.status === 'done' && <span className="muted"> · listo, reiniciando</span>}
                    </span>
                    {d.error && <span className="text-red text-xs">{d.error}</span>}
                    {d.queued && d.queued.length > 0 && (
                      <span className="muted text-xs">Al encender hará: {d.queued.join(' · ')}</span>
                    )}
                  </span>
                  {d.status === 'running' && <Spinner size={14} />}
                  {d.status === 'done' && <CheckCircle2 size={16} />}
                  {d.status === 'failed' && <XCircle size={16} />}
                  {d.log && (
                    <button type="button" className="btn btn-ghost btn-sm" onClick={() => setDetalle(d.log)}>
                      Ver detalle
                    </button>
                  )}
                </div>
              ))}
            </div>
            <p className="muted text-sm">
              {terminado
                ? `Terminado: ${bien} ${bien === 1 ? 'equipo instalado' : 'equipos instalados'}${mal > 0 ? `, ${mal} con problemas` : ''}. Los equipos se reinician y aparecen en esta lista en un minuto.`
                : 'Puedes cerrar esta ventana: la instalación sigue en el servidor.'}
            </p>
          </>
        )}
      </div>

      {detalle !== null && (
        <Modal open title="Lo que respondió el equipo" onClose={() => setDetalle(null)} size="lg">
          <pre className="code-block deco-output">{detalle}</pre>
        </Modal>
      )}
    </Modal>
  );
}
