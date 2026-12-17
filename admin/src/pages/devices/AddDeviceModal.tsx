// Agregar un dispositivo a un cliente eligiendo cómo se va a conectar, y volver a ver esos datos después.
import { useEffect, useState, type ReactNode } from 'react';
import { Hash, KeyRound, ListVideo, Network } from 'lucide-react';
import { api, errorMessage } from '../../api';
import { useAsync } from '../../hooks/useAsync';
import { notifyDevicesChanged } from '../../components/DeviceIcon';
import { Modal } from '../../components/Modal';
import { useToast } from '../../components/Toast';
import { Alert, CopyButton, CopyField, ErrorState, FormField, PageLoader, Select, Spinner } from '../../components/ui';
import { DEVICE_CONNECTION_OPTIONS } from '../../utils/labels';
import { UserSearchSelect } from '../../components/UserSearchSelect';
import type { ConnectBy, Device, DeviceAccess } from '../../types';
import { formatDateTime, isValidMac } from '../../utils/format';

const FORMAS: { key: ConnectBy; label: string; app: string; hint: string; icon: ReactNode }[] = [
  { key: 'code', label: 'Código', app: 'App PTOVISION', hint: 'Se escriben seis números una sola vez.', icon: <Hash size={18} /> },
  { key: 'm3u', label: 'Lista M3U o usuario', app: 'TiviMate, Smarters y otras', hint: 'Un acceso solo para este equipo.', icon: <ListVideo size={18} /> },
  { key: 'mac', label: 'MAC', app: 'App PTOVISION 1.3.0 o más nueva', hint: 'Entra sola, sin escribir nada.', icon: <Network size={18} /> },
];

/** Lo que hay que poner en el equipo, según cómo se conecta. */
function Acceso({ a, onNewCode }: { a: DeviceAccess; onNewCode?: () => Promise<void> }) {
  const [ocupado, setOcupado] = useState(false);
  if (a.connect_by === 'code') {
    return (
      <div className="stack">
        {a.code ? (
          <>
            <CopyField label="Código para escribir en PTOVISION" value={a.code.code} />
            <p className="muted text-sm no-margin">
              Sirve una sola vez{a.code.expires_at ? ` y vence el ${formatDateTime(a.code.expires_at)}` : ''}. Al usarlo, la marca, el modelo y la
              versión del equipo aparecen solos en Dispositivos.
            </p>
          </>
        ) : (
          <p className="no-margin">
            {a.connected ? 'Ya se conectó con su código.' : 'El código venció o ya se usó.'} Genere otro si reinstalaron la app o cambiaron de equipo.
          </p>
        )}
        {onNewCode && (
          <div>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              disabled={ocupado}
              onClick={() => {
                setOcupado(true);
                void onNewCode().finally(() => setOcupado(false));
              }}
            >
              {ocupado ? <Spinner size={14} /> : <KeyRound size={14} />} Generar otro código
            </button>
          </div>
        )}
      </div>
    );
  }
  if (a.connect_by === 'mac') {
    return (
      <div className="stack">
        <CopyField label="MAC registrada" value={a.mac ?? ''} />
        <p className="muted text-sm no-margin">
          Abra PTOVISION en ese equipo, sin cuenta puesta: entra sola en unos segundos. Solo funciona conectado a su red. Si el equipo es Android 10
          o más nuevo puede que no deje leer la MAC; en ese caso agréguelo con código.
        </p>
      </div>
    );
  }
  if (!a.xtream) return <p className="no-margin">Este dispositivo usa el usuario y la contraseña de la cuenta.</p>;
  return (
    <div className="stack">
      <CopyField label="Lista M3U" value={a.m3u_url ?? ''} />
      <p className="muted text-sm no-margin">O con usuario y contraseña, si la app lo pide así (Xtream Codes):</p>
      <CopyField label="Servidor" value={a.xtream.server} />
      <div className="grid-2">
        <CopyField label="Usuario" value={a.xtream.username} />
        <CopyField label="Contraseña de este equipo" value={a.xtream.password} />
      </div>
      <p className="muted text-sm no-margin">
        Úselo en un solo equipo. Si borra el dispositivo deja de funcionar, sin afectar a los demás del cliente.
      </p>
      <div className="row row-end">
        <CopyButton
          text={[`Servidor: ${a.xtream.server}`, `Usuario: ${a.xtream.username}`, `Contraseña: ${a.xtream.password}`, `Lista M3U: ${a.m3u_url}`].join('\n')}
          label="Copiar todo"
          size="md"
        />
      </div>
    </div>
  );
}

export function AddDeviceModal({
  open,
  user = null,
  onClose,
  onSaved,
}: {
  open: boolean;
  /** Cliente ya elegido (desde su ficha). */
  user?: { id: number; username: string } | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const toast = useToast();
  const [forma, setForma] = useState<ConnectBy>('code');
  const [cliente, setCliente] = useState<{ id: number; username: string } | null>(null);
  const [nombre, setNombre] = useState('');
  const [nota, setNota] = useState('');
  const [mac, setMac] = useState('');
  const [conexiones, setConexiones] = useState('1');
  const [error, setError] = useState<string | null>(null);
  const [ocupado, setOcupado] = useState(false);
  const [listo, setListo] = useState<DeviceAccess | null>(null);

  useEffect(() => {
    if (!open) return;
    setForma('code');
    setCliente(user);
    setNombre('');
    setNota('');
    setMac('');
    setConexiones('1');
    setError(null);
    setListo(null);
  }, [open, user?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const guardar = async () => {
    if (listo) return onClose();
    if (!cliente) return setError('Elija el cliente');
    if (forma === 'mac' && !isValidMac(mac.trim().toUpperCase().replace(/-/g, ':'))) return setError('Escriba la MAC así: AA:BB:CC:DD:EE:FF');
    setOcupado(true);
    setError(null);
    try {
      const a = await api.users.addDevice(cliente.id, {
        connect_by: forma, name: nombre.trim(), notes: nota.trim(), max_connections: conexiones === '' ? null : Number(conexiones),
        ...(forma === 'mac' ? { mac: mac.trim() } : {}),
      });
      setListo(a);
      toast.success('Dispositivo agregado');
      notifyDevicesChanged();
      onSaved();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setOcupado(false);
    }
  };

  return (
    <Modal
      open={open}
      title={listo ? 'Ahora conecte el equipo' : 'Agregar dispositivo'}
      onClose={onClose}
      dismissible={!ocupado}
      onSubmit={() => void guardar()}
      footer={
        listo ? (
          <button type="submit" className="btn btn-primary">
            Listo
          </button>
        ) : (
          <>
            <button type="button" className="btn btn-ghost" onClick={onClose} disabled={ocupado}>
              Cancelar
            </button>
            <button type="submit" className="btn btn-primary" disabled={ocupado}>
              {ocupado && <Spinner size={14} />} Agregar
            </button>
          </>
        )
      }
    >
      {listo ? (
        <Acceso a={listo} />
      ) : (
        <div className="stack">
          {error && <Alert tone="red">{error}</Alert>}
          {!user && (
            <FormField label="Cliente" required>
              <UserSearchSelect
                userId={cliente?.id ?? null}
                label={cliente?.username ?? ''}
                onChange={(u) => setCliente(u ? { id: u.id, username: u.username } : null)}
              />
            </FormField>
          )}
          <FormField label="¿Cómo se va a conectar?">
            <div className="connect-options" role="radiogroup">
              {FORMAS.map((f) => (
                <button
                  key={f.key}
                  type="button"
                  role="radio"
                  aria-checked={forma === f.key}
                  className={`connect-option ${forma === f.key ? 'is-active' : ''}`}
                  onClick={() => {
                    setForma(f.key);
                    setError(null);
                  }}
                >
                  {f.icon}
                  <span className="cell-main">
                    <strong>{f.label}</strong>
                    <span className="text-sm">{f.app}</span>
                    <span className="muted text-xs">{f.hint}</span>
                  </span>
                </button>
              ))}
            </div>
          </FormField>
          {forma === 'mac' && (
            <FormField label="MAC del equipo" required hint="PTOVISION la muestra en la pantalla donde pide el código.">
              <input className="input mono" value={mac} autoFocus placeholder="AA:BB:CC:DD:EE:FF" onChange={(e) => setMac(e.target.value)} />
            </FormField>
          )}
          <FormField label="Nombre" hint="Para distinguirlo. Ej.: TV de la sala">
            <input className="input" value={nombre} onChange={(e) => setNombre(e.target.value)} />
          </FormField>
          <FormField label="Conexiones de este equipo" hint="Cuántos canales puede ver a la vez. El total del cliente sigue siendo el tope.">
            <Select value={conexiones} onChange={setConexiones} options={DEVICE_CONNECTION_OPTIONS.filter((o) => o.value !== '0')} />
          </FormField>
          <FormField label="Nota">
            <textarea className="input textarea" rows={2} value={nota} onChange={(e) => setNota(e.target.value)} />
          </FormField>
        </div>
      )}
    </Modal>
  );
}

/** Volver a ver cómo se conecta un dispositivo ya agregado. */
export function DeviceAccessModal({ device, canEdit, onClose }: { device: Device | null; canEdit: boolean; onClose: () => void }) {
  const toast = useToast();
  const a = useAsync(async () => (device ? api.devices.access(device.id) : null), [device?.id]);
  const otroCodigo = async () => {
    if (!device) return;
    try {
      await api.devices.newCode(device.id);
      await a.reload(true);
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };
  return (
    <Modal open={device !== null} title={`Cómo se conecta: ${device?.display_name ?? ''}`} onClose={onClose}>
      {a.error ? (
        <ErrorState message={a.error} onRetry={() => void a.reload()} />
      ) : a.data && a.data.device_id === device?.id ? (
        <Acceso a={a.data} onNewCode={canEdit ? otroCodigo : undefined} />
      ) : (
        <PageLoader />
      )}
    </Modal>
  );
}
