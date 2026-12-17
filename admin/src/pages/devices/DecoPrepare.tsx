// Preparar un TV box: instalar PTOVISION, quitar las otras apps de IPTV y ponerle la cuenta del cliente.
// El formulario se usa en la ficha del equipo y en «Buscar TV box».
import { useEffect, useState } from 'react';
import { Search, Wand2, X } from 'lucide-react';
import { api, errorMessage } from '../../api';
import { Modal } from '../../components/Modal';
import { useToast } from '../../components/Toast';
import { Badge, ErrorState, FormField, PageLoader, Spinner } from '../../components/ui';
import { useAsync } from '../../hooks/useAsync';
import { useDebounce } from '../../hooks/useDebounce';
import type { DecoPrepareInput, DecoRemovableApp } from '../../types';

export interface DecoPrepareValue {
  install: boolean;
  remove: string[];
  user: { id: number; username: string } | null;
  /** Imagen de PTOVISION (logo, video, fondo y optimización), como el .bat del técnico. */
  brand: boolean;
}

export const PREPARE_INICIAL: DecoPrepareValue = { install: true, remove: [], user: null, brand: false };

/** Modelos en los que se puede poner la imagen de PTOVISION (el servidor lo vuelve a revisar). */
export const MODELOS_CON_MARCA = ['p281', 'tvn01'];

/** Las otras apps de IPTV conocidas vienen marcadas; las demás se muestran por si hay que quitarlas. */
export const marcadasDeFabrica = (apps: DecoRemovableApp[]) => apps.filter((a) => a.iptv).map((a) => a.package);

export const hayQueHacer = (v: DecoPrepareValue) => v.install || v.remove.length > 0 || v.user !== null || v.brand;

export const comoPeticion = (v: DecoPrepareValue): DecoPrepareInput => ({
  install_app: v.install,
  remove: v.remove,
  user_id: v.user?.id ?? null,
  brand: v.brand,
});

function BuscarCliente({ value, onChange }: { value: DecoPrepareValue['user']; onChange: (u: DecoPrepareValue['user']) => void }) {
  const [texto, setTexto] = useState('');
  const busqueda = useDebounce(texto.trim());
  const lista = useAsync(
    async () => (busqueda.length >= 2 ? (await api.users.list({ search: busqueda, status: 'active', page: 1, limit: 8 })).data : []),
    [busqueda],
  );

  if (value) {
    return (
      <div className="input-group">
        <span className="strong grow">{value.username}</span>
        <button type="button" className="btn btn-ghost btn-sm" onClick={() => onChange(null)}>
          <X size={14} /> Cambiar
        </button>
      </div>
    );
  }
  return (
    <>
      <div className="input-icon">
        <Search size={16} />
        <input
          id="deco-cliente"
          className="input"
          value={texto}
          onChange={(e) => setTexto(e.target.value)}
          placeholder="Buscar por usuario o nombre…"
          autoComplete="off"
        />
      </div>
      {busqueda.length >= 2 && (
        <div className="checklist-items">
          {lista.loading && <span className="muted text-sm">Buscando…</span>}
          {lista.error && <span className="text-red text-sm">{lista.error}</span>}
          {!lista.loading && !lista.error && lista.data?.length === 0 && (
            <span className="muted text-sm">Ningún cliente activo coincide.</span>
          )}
          {(lista.data ?? []).map((u) => (
            <button key={u.id} type="button" className="btn btn-secondary btn-sm" onClick={() => onChange({ id: u.id, username: u.username })}>
              {u.username}
              {u.full_name ? <span className="muted"> · {u.full_name}</span> : null}
            </button>
          ))}
        </div>
      )}
    </>
  );
}

export function DecoPrepareFields({
  apps,
  value,
  onChange,
  sinCuenta,
  marca,
}: {
  apps: DecoRemovableApp[];
  /**
   * Modelo para la imagen de PTOVISION: su nombre si se puede, `null` si es otro modelo (se explica por qué no).
   * Sin el dato, la opción no se muestra.
   */
  marca?: string | null;
  value: DecoPrepareValue;
  onChange: (v: DecoPrepareValue) => void;
  /** Motivo por el que aquí no se puede elegir la cuenta (p. ej. varios equipos a la vez). */
  sinCuenta?: string;
}) {
  const alternar = (p: string) =>
    onChange({ ...value, remove: value.remove.includes(p) ? value.remove.filter((x) => x !== p) : [...value.remove, p] });

  return (
    <div className="stack">
      <label className="check-row">
        <input className="checkbox" type="checkbox" checked={value.install} onChange={(e) => onChange({ ...value, install: e.target.checked })} />
        <span className="check-text">
          <span className="check-label">Instalar o actualizar PTOVISION</span>
          <span className="muted text-xs">La última versión publicada en «Actualizaciones de la app». Si ya la tiene, no se repite.</span>
        </span>
      </label>

      {marca !== undefined && (
        marca ? (
          <label className="check-row">
            <input className="checkbox" type="checkbox" checked={value.brand} onChange={(e) => onChange({ ...value, brand: e.target.checked })} />
            <span className="check-text">
              <span className="check-label">Optimizar y poner la imagen de PTOVISION</span>
              <span className="muted text-xs">
                Como el .bat del técnico ({marca}): logo y video de arranque, fondo del menú, YouTube para TV y optimización en cada
                encendido. Baja unos 110 MB y se ve al próximo encendido. El equipo revisa su modelo antes de tocar nada.
              </span>
            </span>
          </label>
        ) : (
          <p className="muted text-xs">
            La imagen de PTOVISION (logo y video de arranque) solo se pone en Sinergy p281 y TVN 01. Este equipo es de otro modelo.
          </p>
        )
      )}

      <div>
        <div className="field-label">Quitar otras apps</div>
        {apps.length === 0 ? (
          <p className="muted text-sm">No se ven otras apps instaladas en este equipo.</p>
        ) : (
          <div className="checklist-items">
            {apps.map((a) => (
              <label key={a.package} className={`check-row checklist-item ${value.remove.includes(a.package) ? 'is-checked' : ''}`}>
                <input className="checkbox" type="checkbox" checked={value.remove.includes(a.package)} onChange={() => alternar(a.package)} />
                <span className="check-text grow">
                  <span className="check-label">
                    {a.name ?? a.package} {a.iptv && <Badge tone="amber">Otra IPTV</Badge>}
                  </span>
                  {a.name && <span className="muted text-xs mono">{a.package}</span>}
                </span>
              </label>
            ))}
          </div>
        )}
        <p className="muted text-xs">Se borran con sus datos (listas y claves guardadas). Solo se quitan si PTOVISION quedó instalada y con una cuenta: así el cliente no se queda sin canales.</p>
      </div>

      <FormField
        label="Cuenta del cliente"
        htmlFor="deco-cliente"
        hint={sinCuenta ?? 'La app entra sola con esta cuenta. Reemplaza la que tuviera. Déjalo vacío para no cambiarla.'}
      >
        {sinCuenta ? null : <BuscarCliente value={value.user} onChange={(user) => onChange({ ...value, user })} />}
      </FormField>
    </div>
  );
}

export function DecoPrepareModal({ agentId, user = null, onClose, onSent }: { agentId: number | null; user?: DecoPrepareValue['user']; onClose: () => void; onSent: () => void }) {
  const toast = useToast();
  const detail = useAsync(async () => (agentId === null ? null : api.decos.get(agentId)), [agentId]);
  const [value, setValue] = useState<DecoPrepareValue>(PREPARE_INICIAL);
  const [busy, setBusy] = useState(false);
  const a = detail.data && detail.data.id === agentId ? detail.data : null;

  useEffect(() => {
    if (a) setValue({ ...PREPARE_INICIAL, remove: marcadasDeFabrica(a.removable), user });
  }, [a]); // eslint-disable-line react-hooks/exhaustive-deps

  const enviar = async () => {
    if (agentId === null) return;
    setBusy(true);
    try {
      const r = await api.decos.prepare(agentId, comoPeticion(value));
      toast.success(`${r.commands.length} órdenes enviadas: se ven avanzar en la ficha del equipo`);
      onSent();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open={agentId !== null}
      title={a ? `Preparar con PTOVISION · ${a.display_name}` : 'Preparar con PTOVISION'}
      onClose={onClose}
      dismissible={!busy}
      size="lg"
      onSubmit={() => void enviar()}
      footer={
        <>
          <button type="button" className="btn btn-ghost" onClick={onClose} disabled={busy}>
            Cancelar
          </button>
          <button type="submit" className="btn btn-primary" disabled={busy || !a || !hayQueHacer(value)}>
            {busy ? <Spinner size={14} /> : <Wand2 size={15} />} Preparar equipo
          </button>
        </>
      }
    >
      {detail.error && !a ? (
        <ErrorState message={detail.error} onRetry={() => void detail.reload()} />
      ) : !a ? (
        <PageLoader />
      ) : (
        <DecoPrepareFields
          apps={a.removable}
          value={value}
          onChange={setValue}
          marca={a.kind && MODELOS_CON_MARCA.includes(a.kind.id) ? a.kind.label : null}
        />
      )}
    </Modal>
  );
}
