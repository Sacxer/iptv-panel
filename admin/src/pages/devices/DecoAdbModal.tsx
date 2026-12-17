// Buscar TV box por la red (en todos los clientes o en una dirección) e instalarles el agente desde el
// servidor: sin llevar un PC hasta el equipo.
import { useCallback, useEffect, useMemo, useState } from 'react';
import { CheckCircle2, Download, Radar, SlidersHorizontal, XCircle } from 'lucide-react';
import { api, errorMessage } from '../../api';
import { Modal } from '../../components/Modal';
import { useToast } from '../../components/Toast';
import { Badge, ChipGroup, FormField, Spinner } from '../../components/ui';
import type {
  DecoAdbClient, DecoAdbDevice, DecoAdbJob, DecoAdbSearch, DecoAdbStatus, DecoRemovableApp,
} from '../../types';
import { formatDateTime, formatNumber } from '../../utils/format';
import {
  DecoPrepareFields, MODELOS_CON_MARCA, PREPARE_INICIAL, comoPeticion, hayQueHacer, marcadasDeFabrica, type DecoPrepareValue,
} from './DecoPrepare';

const SEGUIMIENTO_MS = 2000;

const nombreDe = (d: DecoAdbDevice) =>
  d.kind?.label || [d.brand, d.model].filter(Boolean).join(' ') || 'Equipo sin identificar';

const clientes = (users: DecoAdbClient[], wisphub: { name: string }[] = []) => {
  const cuentas = users.map((u) => (u.full_name ? `${u.username} (${u.full_name})` : u.username));
  // Sin cuenta en el panel: se sabe de quién es la casa por WispHub.
  const sinCuenta = wisphub.filter((w) => w.name && !users.some((u) => u.full_name === w.name)).map((w) => `${w.name} (WispHub, sin cuenta)`);
  return [...cuentas, ...sinCuenta].join(' · ');
};

type Donde = 'clientes' | 'rango';

export function DecoAdbModal({ open, onClose, onDone }: { open: boolean; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const [estado, setEstado] = useState<DecoAdbStatus | null>(null);
  const [rango, setRango] = useState('');
  const [donde, setDonde] = useState<Donde>('clientes');
  const [buscando, setBuscando] = useState(false);
  const [busqueda, setBusqueda] = useState<DecoAdbSearch | null>(null);
  const [delRango, setDelRango] = useState<DecoAdbDevice[] | null>(null);
  const [elegidos, setElegidos] = useState<string[]>([]);
  const [cadaCuenta, setCadaCuenta] = useState(true);
  const [cerrarAdb, setCerrarAdb] = useState(true);
  const [preparar, setPreparar] = useState<DecoPrepareValue>(PREPARE_INICIAL);
  const [trabajo, setTrabajo] = useState<DecoAdbJob | null>(null);
  const [detalle, setDetalle] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setDelRango(null);
    setElegidos([]);
    setTrabajo(null);
    setDetalle(null);
    api.decos.adb()
      .then((s) => {
        setEstado(s);
        setRango((r) => r || s.suggested_range);
      })
      .catch((e) => toast.error(errorMessage(e)));
    api.decos.adbSearch().then(setBusqueda).catch((e) => toast.error(errorMessage(e)));
  }, [open, toast]);

  // La búsqueda en los clientes corre en el servidor: aquí se sigue su avance.
  const enCurso = Boolean(busqueda && !busqueda.finished_at);
  useEffect(() => {
    if (!open || !enCurso) return undefined;
    const t = window.setTimeout(() => {
      api.decos.adbSearch().then(setBusqueda).catch((e) => toast.error(errorMessage(e)));
    }, SEGUIMIENTO_MS);
    return () => window.clearTimeout(t);
  }, [open, enCurso, busqueda, toast]);

  // Primero los que dejan entrar; el orden no baila mientras avanza la búsqueda.
  const equipos = useMemo(() => {
    const lista = donde === 'clientes' ? busqueda?.devices ?? null : delRango;
    return lista && [...lista].sort((a, b) => Number(b.authorized) - Number(a.authorized)
      || a.ip.localeCompare(b.ip, undefined, { numeric: true }));
  }, [donde, busqueda, delRango]);
  const dejanEntrar = equipos?.filter((d) => d.authorized).length ?? 0;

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
  const clave = apps.map((a) => a.package).join(' ');
  const unico = elegidos.length === 1 ? elegidos[0] : null;
  // La imagen de PTOVISION, con varios equipos, solo si todos son de un modelo que la admite.
  const marcaDeVarios = (() => {
    const kinds = elegidos.map((ip) => equipos?.find((d) => d.ip === ip)?.kind ?? null);
    if (!kinds.length || kinds.some((k) => !k || !MODELOS_CON_MARCA.includes(k.id))) return null;
    return [...new Set(kinds.map((k) => k!.label))].join(' y ');
  })();
  const suCliente = unico ? equipos?.find((d) => d.ip === unico)?.user ?? null : null;
  const suClienteId = suCliente?.id;
  useEffect(() => {
    setPreparar((v) => ({ ...v, remove: marcadasDeFabrica(apps), user: suCliente }));
    // La lista se rehace mientras avanza la búsqueda: solo cuenta si cambió de verdad.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clave, unico, suClienteId]);

  // Con varios elegidos, la cuenta de cada uno es la del cliente identificado en su dirección.
  const cuentas = useMemo(() => {
    const out: Record<string, number> = {};
    for (const d of equipos ?? []) if (d.user && elegidos.includes(d.ip)) out[d.ip] = d.user.id;
    return out;
  }, [equipos, elegidos]);
  const conCuenta = Object.keys(cuentas).length;

  const cambiarDonde = (v: Donde) => {
    setDonde(v);
    setElegidos([]);
  };

  const buscarClientes = async () => {
    setElegidos([]);
    try {
      setBusqueda(await api.decos.adbSearchStart());
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };

  const buscar = async () => {
    setBuscando(true);
    setDelRango(null);
    setElegidos([]);
    try {
      const r = await api.decos.adbScan(rango.trim());
      setDelRango(r.devices);
      if (!r.devices.length) toast.info(`Ningún TV box con la depuración abierta en ${r.scanned} direcciones`);
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBuscando(false);
    }
  };

  const instalar = async () => {
    const porCliente = elegidos.length > 1 && cadaCuenta && conCuenta > 0;
    try {
      setTrabajo(await api.decos.adbInstall({
        ips: elegidos,
        close_adb: cerrarAdb,
        prepare: hayQueHacer(preparar) || porCliente
          ? { ...comoPeticion(preparar), ...(porCliente ? { accounts: cuentas } : {}) }
          : null,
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
          <Download size={16} />{' '}
          {elegidos.length === 0 ? 'Instalar' : `Instalar en ${elegidos.length} ${elegidos.length === 1 ? 'equipo' : 'equipos'}`}
        </button>
      )}
    </>
  );

  return (
    <Modal open={open} title="Buscar TV box por la red" onClose={onClose} size="lg" footer={pie}>
      <div className="stack">
        {estado && !estado.available && (
          <p className="text-red">
            Falta <span className="mono">adb</span> en el servidor. Instálalo con{' '}
            <span className="mono">sudo apt-get install -y adb</span> y vuelve a abrir esta ventana.
          </p>
        )}

        {!trabajo && (
          <>
            <ChipGroup<Donde>
              value={donde}
              onChange={cambiarDonde}
              options={[
                { value: 'clientes', label: 'Todos los clientes' },
                { value: 'rango', label: 'Una dirección o red' },
              ]}
            />

            {donde === 'clientes' ? (
              <>
                <p className="muted">
                  Prueba la casa de cada cliente que se conectó en los últimos 3 días y muestra los TV box a los que se
                  puede entrar. Solo mira: no instala ni cambia nada. Para que uno aparezca, en la ONU del cliente debe
                  estar reenviado el puerto 15555 (TCP) al 5555 de su TV box.
                </p>
                <div>
                  <button
                    type="button"
                    className="btn btn-secondary"
                    onClick={() => void buscarClientes()}
                    disabled={enCurso || !estado?.available}
                  >
                    {enCurso ? <Spinner size={14} /> : <Radar size={16} />}{' '}
                    {busqueda ? 'Buscar otra vez' : 'Buscar en todos los clientes'}
                  </button>
                </div>
                {busqueda && (
                  <p className="muted text-sm" role="status">
                    {enCurso
                      ? busqueda.checked < busqueda.total
                        ? `Probando ${formatNumber(busqueda.checked)} de ${formatNumber(busqueda.total)} direcciones…`
                        : `Identificando equipos: ${busqueda.devices.length} de ${busqueda.found}…`
                      : `${formatDateTime(busqueda.finished_at)}: se puede entrar a ${dejanEntrar} TV box, de ${formatNumber(busqueda.total)} direcciones probadas.`}
                    {busqueda.skipped > 0 && ` De fuera de tu red, sin probar: ${busqueda.skipped}.`}
                  </p>
                )}
                {busqueda?.error && <p className="text-red">{busqueda.error}</p>}
              </>
            ) : (
              <div className="grid-2 align-start">
                <FormField
                  label="Dónde buscar"
                  hint="Una IP, un tramo (192.168.30.10-60) o una red (192.168.30.0/24). Si el router reenvía otro puerto, escríbelo: 172.16.1.2:15555. Máximo 1024 direcciones."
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
            )}

            {equipos && equipos.length > 0 && (
              <>
                <div className="field-label">
                  {equipos.length === 1 ? '1 equipo encontrado' : `${equipos.length} equipos encontrados`}. Toca «Opciones» para elegir
                  qué hacer en uno, o marca varios.
                </div>
                <div className="deco-found">
                  {equipos.map((d) => (
                    <div key={d.ip} className={`deco-found-item ${elegidos.includes(d.ip) ? 'is-checked' : ''}`}>
                      <div className="deco-found-head">
                        <label className="check-row grow">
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
                              {nombreDe(d)}
                              {d.android ? ` · Android ${d.android}` : ''} · <span className="mono">{d.ip}</span>
                            </span>
                            {(d.users || d.wisphub) && <span className="muted text-sm">{clientes(d.users ?? [], d.wisphub)}</span>}
                            {!d.authorized && (
                              <span className="muted text-xs">{d.detail || 'El equipo no aceptó la conexión'}</span>
                            )}
                            {d.has_agent && (
                              <span className="muted text-xs">
                                Ya tiene el agente: manéjalo desde la lista de Control remoto. Si lo eliges aquí, se vuelve a instalar.
                              </span>
                            )}
                          </span>
                        </label>
                        {d.has_app && <Badge tone="blue">Con PTOVISION</Badge>}
                        {d.has_agent && <Badge tone="green">Con agente</Badge>}
                        {(d.removable ?? []).filter((x) => x.iptv).map((x) => (
                          <Badge key={x.package} tone="amber">{x.name ?? x.package}</Badge>
                        ))}
                        {d.authorized && (
                          <button
                            type="button"
                            className="btn btn-secondary btn-sm"
                            aria-expanded={unico === d.ip}
                            onClick={() => setElegidos(unico === d.ip ? [] : [d.ip])}
                          >
                            <SlidersHorizontal size={14} /> Opciones
                          </button>
                        )}
                      </div>
                      {unico === d.ip && (
                        <div className="deco-found-options">
                          <DecoPrepareFields
                            apps={apps}
                            value={preparar}
                            onChange={setPreparar}
                            marca={d.kind && MODELOS_CON_MARCA.includes(d.kind.id) ? d.kind.label : null}
                          />
                        </div>
                      )}
                    </div>
                  ))}
                </div>

                {elegidos.length > 1 && (
                  <>
                    <DecoPrepareFields
                      apps={apps}
                      value={preparar}
                      onChange={setPreparar}
                      marca={marcaDeVarios}
                      sinCuenta={conCuenta > 0
                        ? 'Con varios equipos, cada uno recibe la cuenta de su propio cliente.'
                        : 'No se identificó el cliente de estos equipos: elige uno solo para ponerle la cuenta.'}
                    />
                    {conCuenta > 0 && (
                      <label className="check-row">
                        <input
                          className="checkbox"
                          type="checkbox"
                          checked={cadaCuenta}
                          onChange={(e) => setCadaCuenta(e.target.checked)}
                        />
                        <span className="check-text">
                          <span className="check-label">
                            Poner a cada equipo la cuenta de su cliente ({conCuenta} de {elegidos.length} identificados)
                          </span>
                          <span className="muted text-xs">
                            {equipos.filter((d) => d.user && elegidos.includes(d.ip)).map((d) => `${d.user?.username} → ${d.ip}`).join(' · ')}
                          </span>
                        </span>
                      </label>
                    )}
                  </>
                )}

                {elegidos.length > 0 && (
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
                        Recomendado: nadie más podrá entrar al TV box por ese puerto. Solo se cierra si el agente ya
                        habló con el panel.
                      </span>
                    </span>
                  </label>
                )}
              </>
            )}

            {donde === 'clientes' && busqueda && !enCurso && busqueda.unreachable.length > 0 && (
              <details className="bulk-details">
                <summary>
                  {busqueda.unreachable.length === 1 ? '1 dirección no deja entrar' : `${formatNumber(busqueda.unreachable.length)} direcciones no dejan entrar`}
                </summary>
                <p className="muted text-sm">
                  Falta reenviar el puerto en la ONU, el TV box está apagado o no tiene la depuración abierta.
                </p>
                <ul className="deco-unreachable">
                  {busqueda.unreachable.map((x) => (
                    <li key={x.ip}>
                      <span className="mono">{x.ip}</span> · {clientes(x.users, x.wisphub)}
                    </li>
                  ))}
                </ul>
              </details>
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
