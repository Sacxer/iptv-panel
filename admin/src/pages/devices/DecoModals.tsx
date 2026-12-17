// Ventanas del control remoto de TV box: ficha en vivo, enviar orden, nombre y ajustes, conectar equipos y archivos.
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import {
  ChevronDown, ChevronLeft, ChevronRight, ChevronUp, CircleX, Download, FolderUp, House, KeyRound, Pencil, Power,
  RefreshCw, Send, ShieldAlert, Terminal, Trash2, Tv, Undo2, Upload, Volume1, Volume2, VolumeX, Wand2,
} from 'lucide-react';
import { api, downloadWithToken, errorMessage, uploadDecoFile, uploadDecoPackage } from '../../api';
import { useAsync } from '../../hooks/useAsync';
import { useInterval } from '../../hooks/useInterval';
import { useConfirm } from '../../components/ConfirmDialog';
import { Modal } from '../../components/Modal';
import { useToast } from '../../components/Toast';
import { Alert, Badge, CopyButton, CopyField, ErrorState, FormField, PageLoader, Select, Spinner, Switch } from '../../components/ui';
import type { DecoAgent, DecoAgentDetail, DecoCommand, DecoCommandType, DecoFile, DecoPackage } from '../../types';
import { formatDateTime, formatMB, formatNumber, formatUptime, timeAgo } from '../../utils/format';
import {
  DECO_COMMANDS, DECO_COMMAND_STATUS, QUICK_COMMANDS, REMOTE_KEY_LABEL, formatKb, tempTone, wifiQuality,
} from './decoLabels';

function DetailRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="detail-row">
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

function saveText(filename: string, text: string) {
  const href = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = href;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(href), 2000);
}

/* ------------------------------------ Historial de órdenes ------------------------------------ */

function CommandItem({ c, onCancel }: { c: DecoCommand; onCancel?: (c: DecoCommand) => void }) {
  const [open, setOpen] = useState(false);
  const st = DECO_COMMAND_STATUS[c.status] ?? { label: c.status, tone: 'gray' as const };
  const hasOutput = c.output.trim().length > 0;
  return (
    <li className="deco-cmd">
      <div className="deco-cmd-head">
        <Badge tone={st.tone}>{st.label}</Badge>
        <span className="strong grow deco-cmd-label">{c.label}</span>
        {c.exit_code !== null && c.exit_code !== 0 && <span className="text-red text-xs">código {c.exit_code}</span>}
        {c.status === 'pending' && onCancel && (
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => onCancel(c)}>
            <CircleX size={14} /> Cancelar
          </button>
        )}
        {hasOutput && (
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => setOpen((v) => !v)}>
            {open ? 'Ocultar' : 'Ver salida'}
          </button>
        )}
      </div>
      <div className="muted text-xs">
        {c.created_by ? `${c.created_by} · ` : ''}
        {formatDateTime(c.created_at)}
        {c.finished_at ? ` · terminó ${timeAgo(c.finished_at)}` : c.sent_at ? ` · recogida ${timeAgo(c.sent_at)}` : ''}
        {c.status === 'pending' && c.expires_at ? ` · vence ${formatDateTime(c.expires_at)}` : ''}
      </div>
      {open && hasOutput && (
        <div className="input-group">
          <pre className="code-block grow deco-output">{c.output}</pre>
          <CopyButton text={c.output} />
        </div>
      )}
    </li>
  );
}

/* ------------------------------------ Ficha del equipo ------------------------------------ */

const PAD: { key: string; icon: ReactNode; title: string; area: string }[] = [
  { key: 'up', icon: <ChevronUp size={18} />, title: 'Arriba', area: 'up' },
  { key: 'left', icon: <ChevronLeft size={18} />, title: 'Izquierda', area: 'left' },
  { key: 'ok', icon: <span className="strong">OK</span>, title: 'OK', area: 'ok' },
  { key: 'right', icon: <ChevronRight size={18} />, title: 'Derecha', area: 'right' },
  { key: 'down', icon: <ChevronDown size={18} />, title: 'Abajo', area: 'down' },
  { key: 'back', icon: <Undo2 size={16} />, title: 'Atrás', area: 'back' },
  { key: 'home', icon: <House size={16} />, title: 'Inicio', area: 'home' },
  { key: 'vol_down', icon: <Volume1 size={16} />, title: 'Bajar volumen', area: 'vdown' },
  { key: 'vol_up', icon: <Volume2 size={16} />, title: 'Subir volumen', area: 'vup' },
  { key: 'mute', icon: <VolumeX size={16} />, title: 'Silencio', area: 'mute' },
];

export function DecoDetailModal({
  agentId,
  onClose,
  onCompose,
  onEdit,
  onPrepare,
}: {
  agentId: number | null;
  onClose: () => void;
  onCompose: (id: number, type?: DecoCommandType) => void;
  onEdit: (a: DecoAgent) => void;
  onPrepare: (id: number) => void;
}) {
  const toast = useToast();
  const confirm = useConfirm();
  // Con la ficha abierta, el equipo consulta cada pocos segundos (live=1).
  const detail = useAsync(async () => (agentId === null ? null : api.decos.get(agentId, true)), [agentId]);
  useInterval(() => void detail.reload(true), agentId === null ? null : 5000);
  const [showApps, setShowApps] = useState(false);
  const a: DecoAgentDetail | null = detail.data && detail.data.id === agentId ? detail.data : null;

  const send = async (type: DecoCommandType, params?: Record<string, unknown>, what?: string) => {
    if (agentId === null) return;
    if (type === 'reboot') {
      const ok = await confirm({
        title: 'Reiniciar equipo',
        message: 'Se reinicia al recoger la orden. Quien esté viendo TV pierde la imagen un momento.',
        confirmText: 'Reiniciar',
        danger: true,
      });
      if (!ok) return;
    }
    try {
      await api.decos.send({ agent_ids: [agentId], type, params });
      if (what) toast.success(what);
      void detail.reload(true);
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };

  const cancel = async (c: DecoCommand) => {
    try {
      await api.decos.cancel(c.id);
      void detail.reload(true);
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };

  const st = a?.status ?? {};
  const wq = wifiQuality(st.wifi_rssi);
  const packages = a?.inventory?.packages ?? [];

  return (
    <Modal
      open={agentId !== null}
      title={a ? a.display_name : 'TV box'}
      onClose={onClose}
      size="xl"
      footer={
        a ? (
          <>
            <button type="button" className="btn btn-secondary" onClick={() => onEdit(a)}>
              <Pencil size={15} /> Nombre y ajustes
            </button>
            <button type="button" className="btn btn-primary" onClick={() => onCompose(a.id)}>
              <Send size={15} /> Enviar orden
            </button>
          </>
        ) : undefined
      }
    >
      {detail.loading && !a ? (
        <PageLoader />
      ) : detail.error && !a ? (
        <ErrorState message={detail.error} onRetry={() => void detail.reload()} />
      ) : a ? (
        <div className="stack">
          <div className="device-hero">
            <span className="deco-hero-icon">
              <Tv size={24} />
            </span>
            <div className="cell-main">
              <span className="strong">{a.display_name}</span>
              <span className="muted text-sm">
                {[a.brand, a.model, a.android ? `Android ${a.android}` : null].filter(Boolean).join(' · ') || 'Sin datos todavía'}
              </span>
            </div>
            <div className="grow" />
            <div className="badge-stack">
              <Badge tone={a.online ? 'green' : 'gray'} dot>
                {a.online ? 'En línea' : `Sin reportar desde ${timeAgo(a.last_seen_at).toLowerCase()}`}
              </Badge>
              {st.temp !== null && st.temp !== undefined && <Badge tone={a.online ? tempTone(st.temp) : 'gray'}>{st.temp} °C</Badge>}
              {!a.enabled && <Badge tone="red">Bloqueado</Badge>}
              {a.live && a.online && <Badge tone="blue">En vivo · cada 5 s</Badge>}
            </div>
          </div>

          {!a.online && (
            <Alert tone="amber" title="El equipo no está reportando">
              Las órdenes quedan en espera y se ejecutan cuando vuelva a conectarse (vencen a los 3 días).
            </Alert>
          )}
          {st.adb_port === 5555 && (
            <Alert tone="red" icon={<ShieldAlert size={18} />} title="Depuración ADB abierta en la red">
              Cualquiera en la misma red puede controlar este equipo sin clave por el puerto 5555. Con el agente ya no hace falta: conviene
              cerrarla.
            </Alert>
          )}

          <div className="deco-actions">
            <button type="button" className="btn btn-primary btn-sm" onClick={() => onPrepare(a.id)}>
              <Wand2 size={14} /> Preparar con PTOVISION
            </button>
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => void send('refresh', undefined, 'Pidiendo datos al equipo')}>
              <RefreshCw size={14} /> Actualizar datos
            </button>
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => void send('reboot', undefined, 'Orden de reinicio enviada')}>
              <Power size={14} /> Reiniciar
            </button>
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => onCompose(a.id, 'install_apk')}>
              <Upload size={14} /> Instalar APK
            </button>
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => onCompose(a.id, 'shell')}>
              <Terminal size={14} /> Comando
            </button>
            {a.agent_outdated && (
              <button type="button" className="btn btn-primary btn-sm" onClick={() => void send('update_agent', undefined, 'Actualizando el agente')}>
                <Download size={14} /> Actualizar agente
              </button>
            )}
          </div>

          <div className="deco-main">
            <dl className="detail-grid">
              <DetailRow label="App en pantalla">
                {st.app ? <span className="mono-soft">{st.app}</span> : '—'}
                {st.screen === 'off' && <span className="muted"> · pantalla apagada</span>}
              </DetailRow>
              <DetailRow label="Encendido hace">{formatUptime(st.uptime)}</DetailRow>
              <DetailRow label="Memoria libre">
                {formatKb(st.ram_free_kb)}
                {st.ram_total_kb ? <span className="muted"> de {formatKb(st.ram_total_kb)}</span> : null}
              </DetailRow>
              <DetailRow label="Espacio libre">
                {formatKb(st.data_free_kb)}
                {st.data_total_kb ? <span className="muted"> de {formatKb(st.data_total_kb)}</span> : null}
                {st.system_free_kb !== null && st.system_free_kb !== undefined && (
                  <span className="muted text-xs"> · sistema {formatKb(st.system_free_kb)}</span>
                )}
              </DetailRow>
              <DetailRow label="Carga del procesador">{st.load ?? '—'}</DetailRow>
              <DetailRow label="Conexión">
                {st.network === 'ethernet' ? 'Cable' : st.network === 'wifi' ? 'Wi-Fi' : '—'}
                {st.network === 'wifi' && st.wifi_ssid ? ` · ${st.wifi_ssid}` : ''}
                {wq && (
                  <span className={`text-${wq.tone === 'green' ? 'green' : wq.tone === 'red' ? 'red' : 'amber'}`}>
                    {' '}
                    · señal {wq.label} ({st.wifi_rssi} dBm{st.wifi_speed ? `, ${st.wifi_speed} Mbps` : ''})
                  </span>
                )}
              </DetailRow>
              <DetailRow label="IP en su red">
                <span className="mono">{st.ip || a.local_ip || '—'}</span>
              </DetailRow>
              <DetailRow label="IP que ve el panel">
                <span className="mono">{a.last_ip || '—'}</span>
              </DetailRow>
              <DetailRow label="MAC">
                <span className="mono">{a.mac || '—'}</span>
              </DetailRow>
              <DetailRow label="Serie">
                <span className="mono">{a.serial || '—'}</span>
              </DetailRow>
              <DetailRow label="Cliente">
                {a.device?.username ? (
                  <Link className="link" to={`/clientes?search=${encodeURIComponent(a.device.username)}`} onClick={onClose}>
                    {a.device.username}
                    {a.device.full_name ? ` · ${a.device.full_name}` : ''}
                  </Link>
                ) : (
                  <span className="muted">{a.device ? 'Equipo sin cliente asignado' : 'Sin la app propia o sin vincular'}</span>
                )}
              </DetailRow>
              <DetailRow label="Agente">
                {a.agent_version || '—'}
                {a.agent_outdated && <span className="text-amber"> · hay una versión más nueva</span>}
                <span className="muted text-xs"> · reporta cada {a.effective_poll_seconds} s</span>
              </DetailRow>
              <DetailRow label="Último reporte">
                {formatDateTime(a.last_seen_at)} ({timeAgo(a.last_seen_at)})
              </DetailRow>
              <DetailRow label="Registrado">{formatDateTime(a.created_at)}</DetailRow>
            </dl>

            <div className="deco-remote">
              <div className="field-label">Control remoto</div>
              <div className="deco-pad">
                {PAD.map((k) => (
                  <button
                    key={k.key}
                    type="button"
                    className={`btn btn-secondary deco-pad-${k.area}`}
                    title={k.title}
                    aria-label={k.title}
                    onClick={() => void send('key', { key: k.key })}
                  >
                    {k.icon}
                  </button>
                ))}
              </div>
              <div className="muted text-xs">Cada tecla llega en unos segundos.</div>
            </div>
          </div>

          {a.notes && <Alert tone="gray" title="Notas">{a.notes}</Alert>}

          <div>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setShowApps((v) => !v)}>
              {showApps ? <ChevronUp size={14} /> : <ChevronDown size={14} />} Apps instaladas ({formatNumber(packages.length)})
              {a.inventory_at ? <span className="muted text-xs"> · lista de {timeAgo(a.inventory_at).toLowerCase()}</span> : null}
            </button>
            {showApps && (
              <ul className="deco-apps">
                {packages.length === 0 && <li className="muted">Todavía no ha enviado la lista. Usa «Actualizar datos».</li>}
                {packages.map((p) => (
                  <li key={p.package}>
                    <span className="mono-soft grow">{p.package}</span>
                    <span className="muted text-xs">{p.version || '—'}</span>
                    <button type="button" className="btn btn-ghost btn-sm" onClick={() => void send('open_app', { package: p.package }, `Abriendo ${p.package}`)}>
                      Abrir
                    </button>
                    <button type="button" className="btn btn-ghost btn-sm" onClick={() => void send('stop_app', { package: p.package }, `Cerrando ${p.package}`)}>
                      Cerrar
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div>
            <div className="field-label">Órdenes</div>
            {a.commands.length === 0 ? (
              <p className="muted text-sm">Todavía no se le ha enviado nada.</p>
            ) : (
              <ul className="deco-cmds">
                {a.commands.map((c) => (
                  <CommandItem key={c.id} c={c} onCancel={(x) => void cancel(x)} />
                ))}
              </ul>
            )}
          </div>
        </div>
      ) : null}
    </Modal>
  );
}

/* ------------------------------------ Enviar orden ------------------------------------ */

export function DecoCommandModal({
  target,
  agents,
  onClose,
  onSent,
}: {
  target: { ids: number[]; type?: DecoCommandType } | null;
  agents: DecoAgent[];
  onClose: () => void;
  onSent: () => void;
}) {
  const toast = useToast();
  const confirm = useConfirm();
  const [type, setType] = useState<DecoCommandType>('refresh');
  const [pkg, setPkg] = useState('');
  const [fileId, setFileId] = useState('');
  const [dest, setDest] = useState('/sdcard/Download/');
  const [key, setKey] = useState('ok');
  const [command, setCommand] = useState('');
  const [timeout, setTimeoutSec] = useState('120');
  const [expires, setExpires] = useState('72');
  const [busy, setBusy] = useState(false);
  const commandRef = useRef<HTMLTextAreaElement | null>(null);

  const ids = target?.ids ?? [];
  useEffect(() => {
    if (!target) return;
    setType(target.type ?? 'refresh');
    setPkg('');
    setFileId('');
    setCommand('');
    setBusy(false);
  }, [target]);

  const needsFiles = type === 'install_apk' || type === 'send_file';
  const files = useAsync(async () => (target && needsFiles ? api.decos.files() : null), [target, needsFiles]);
  const fileOptions = (files.data ?? []).filter((f) => !f.missing && (type !== 'install_apk' || f.kind === 'apk'));
  // Apps conocidas: las de la ficha del equipo (si es uno solo) o las que reportan los seleccionados.
  const single = useAsync(async () => (target && ids.length === 1 ? api.decos.get(ids[0]) : null), [target]);
  const knownPackages = useMemo(() => {
    const set = new Set<string>();
    for (const p of single.data?.inventory?.packages ?? []) set.add(p.package);
    for (const a of agents) if (ids.includes(a.id) && a.status.app) set.add(a.status.app);
    return [...set].sort();
  }, [single.data, agents, ids]);

  const names = agents.filter((a) => ids.includes(a.id)).map((a) => a.display_name);
  const option = DECO_COMMANDS.find((c) => c.value === type);
  const offline = agents.filter((a) => ids.includes(a.id) && !a.online).length;

  const submit = async () => {
    const params: Record<string, unknown> = {};
    if (type === 'open_app' || type === 'stop_app' || type === 'uninstall_app') params.package = pkg.trim();
    if (type === 'install_apk' || type === 'send_file') params.file_id = Number(fileId);
    if (type === 'send_file') {
      const f = fileOptions.find((x) => String(x.id) === fileId);
      params.dest = dest.endsWith('/') && f ? `${dest}${f.name.replace(/[^\w.+-]/g, '_')}` : dest.trim();
    }
    if (type === 'key') params.key = key;
    if (type === 'shell') {
      params.command = command;
      params.timeout_seconds = Number(timeout) || 120;
    }
    if (option?.danger) {
      const ok = await confirm({
        title: option.label,
        message: (
          <>
            {option.description} Se enviará a <strong>{ids.length === 1 ? names[0] ?? '1 equipo' : `${formatNumber(ids.length)} equipos`}</strong>.
            {type === 'shell' && (
              <pre className="code-block deco-output">{command}</pre>
            )}
          </>
        ),
        confirmText: 'Enviar',
        danger: true,
      });
      if (!ok) return;
    }
    setBusy(true);
    try {
      const res = await api.decos.send({ agent_ids: ids, type, params, expires_hours: Number(expires) || 72 });
      toast.success(`Orden enviada a ${formatNumber(res.created)} ${res.created === 1 ? 'equipo' : 'equipos'}${res.blocked ? ` (${res.blocked} bloqueados no la recibirán)` : ''}`);
      if (res.skipped?.length) {
        toast.info(`No se envió a ${res.skipped.map((s) => s.name).join(', ')}: la imagen de PTOVISION solo va en Sinergy p281 y TVN 01.`);
      }
      onSent();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open={target !== null}
      title={ids.length === 1 ? `Enviar orden · ${names[0] ?? 'TV box'}` : `Enviar orden a ${formatNumber(ids.length)} equipos`}
      onClose={onClose}
      dismissible={!busy}
      size="lg"
      onSubmit={() => void submit()}
      footer={
        <>
          <button type="button" className="btn btn-ghost" onClick={onClose} disabled={busy}>
            Cancelar
          </button>
          <button type="submit" className={`btn ${option?.danger ? 'btn-danger' : 'btn-primary'}`} disabled={busy}>
            {busy ? <Spinner size={14} /> : <Send size={15} />} Enviar
          </button>
        </>
      }
    >
      <div className="stack">
        <FormField label="Qué hacer" hint={option?.description}>
          <Select value={type} onChange={(v) => setType(v as DecoCommandType)} options={DECO_COMMANDS.map((c) => ({ value: c.value, label: c.label }))} />
        </FormField>

        {(type === 'open_app' || type === 'stop_app' || type === 'uninstall_app') && (
          <FormField label="App (nombre del paquete)" hint="Por ejemplo com.niklabs.pp. Las apps de la lista son las que reportó el equipo.">
            <input className="input mono" list="deco-known-packages" value={pkg} onChange={(e) => setPkg(e.target.value)} required />
            <datalist id="deco-known-packages">
              {knownPackages.map((p) => (
                <option key={p} value={p} />
              ))}
            </datalist>
          </FormField>
        )}

        {needsFiles && (
          <FormField
            label={type === 'install_apk' ? 'APK' : 'Archivo'}
            hint={fileOptions.length === 0 && !files.loading ? 'No hay archivos subidos: súbelos en «Archivos para enviar».' : undefined}
          >
            <Select
              value={fileId}
              onChange={setFileId}
              placeholder={files.loading ? 'Cargando…' : 'Elige un archivo'}
              options={fileOptions.map((f) => ({
                value: String(f.id),
                label: f.kind === 'apk' && f.package_name ? `${f.name} · ${f.package_name} ${f.version_name ?? ''}` : `${f.name} · ${formatMB(f.size)}`,
              }))}
            />
          </FormField>
        )}

        {type === 'send_file' && (
          <FormField label="Dónde dejarlo en el equipo" hint="Carpeta (terminada en /) o ruta completa dentro de /sdcard, /storage o /data.">
            <input className="input mono" value={dest} onChange={(e) => setDest(e.target.value)} />
          </FormField>
        )}

        {type === 'key' && (
          <FormField label="Tecla">
            <Select value={key} onChange={setKey} options={Object.entries(REMOTE_KEY_LABEL).map(([value, label]) => ({ value, label }))} />
          </FormField>
        )}

        {type === 'shell' && (
          <>
            <FormField label="Comando (sh, como root)">
              <textarea
                ref={commandRef}
                className="input mono"
                rows={5}
                value={command}
                onChange={(e) => setCommand(e.target.value)}
                placeholder="dumpsys meminfo | head -n 30"
              />
            </FormField>
            <div className="chips">
              {QUICK_COMMANDS.map((q) => (
                <button
                  key={q.label}
                  type="button"
                  className="chip"
                  onClick={() => {
                    setCommand(q.command);
                    commandRef.current?.focus();
                  }}
                >
                  {q.label}
                </button>
              ))}
            </div>
            <FormField label="Tiempo máximo (segundos)" hint="Si se pasa, se detiene y se guarda lo que alcanzó a escribir.">
              <input className="input" type="number" min={10} max={3600} value={timeout} onChange={(e) => setTimeoutSec(e.target.value)} />
            </FormField>
          </>
        )}

        <FormField label="Si el equipo está apagado, esperar hasta" hint="Pasado este tiempo la orden se descarta.">
          <Select
            value={expires}
            onChange={setExpires}
            options={[
              { value: '1', label: '1 hora' },
              { value: '24', label: '1 día' },
              { value: '72', label: '3 días' },
              { value: '168', label: '1 semana' },
              { value: '720', label: '30 días' },
            ]}
          />
        </FormField>

        {offline > 0 && (
          <Alert tone="amber">
            {offline === ids.length ? 'El equipo no está reportando' : `${formatNumber(offline)} de los equipos no están reportando`}: la orden queda en
            espera hasta que vuelvan.
          </Alert>
        )}
      </div>
    </Modal>
  );
}

/* ------------------------------------ Nombre y ajustes ------------------------------------ */

export function DecoEditModal({ agent, onClose, onSaved }: { agent: DecoAgent | null; onClose: () => void; onSaved: () => void }) {
  const toast = useToast();
  const [name, setName] = useState('');
  const [notes, setNotes] = useState('');
  const [poll, setPoll] = useState('');
  const [enabled, setEnabled] = useState(true);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!agent) return;
    setName(agent.name ?? '');
    setNotes(agent.notes ?? '');
    setPoll(agent.poll_seconds === null ? '' : String(agent.poll_seconds));
    setEnabled(agent.enabled);
  }, [agent]);

  const save = async () => {
    if (!agent) return;
    setBusy(true);
    try {
      await api.decos.update(agent.id, { name: name.trim() || null, notes, enabled, poll_seconds: poll.trim() === '' ? null : Number(poll) });
      toast.success('Guardado');
      onSaved();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open={agent !== null}
      title="Nombre y ajustes del equipo"
      onClose={onClose}
      dismissible={!busy}
      onSubmit={() => void save()}
      footer={
        <>
          <button type="button" className="btn btn-ghost" onClick={onClose} disabled={busy}>
            Cancelar
          </button>
          <button type="submit" className="btn btn-primary" disabled={busy}>
            {busy && <Spinner size={14} />} Guardar
          </button>
        </>
      }
    >
      <div className="stack">
        <FormField label="Nombre" hint={`Si lo dejas vacío se muestra «${[agent?.brand, agent?.model].filter(Boolean).join(' ') || 'TV box'}».`}>
          <input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="Ej.: Oficina Cartagena · recepción" />
        </FormField>
        <FormField label="Notas">
          <textarea className="input" rows={3} value={notes} onChange={(e) => setNotes(e.target.value)} />
        </FormField>
        <FormField label="Reportar cada (segundos)" hint="Vacío = el valor general de «Conectar TV box». Mínimo 10.">
          <input className="input" type="number" min={10} max={3600} value={poll} onChange={(e) => setPoll(e.target.value)} />
        </FormField>
        <Switch
          checked={enabled}
          onChange={setEnabled}
          label="Equipo habilitado"
          description="Bloqueado: el panel deja de aceptar sus reportes y no le entrega órdenes, aunque tenga el agente."
        />
      </div>
    </Modal>
  );
}

/* ------------------------------------ Conectar TV box ------------------------------------ */

/** Paquetes .bat por modelo: se descargan listos, con la clave de este portal adentro. */
function PackageList({ ready }: { ready: boolean }) {
  const toast = useToast();
  const list = useAsync(() => api.decos.packages(), []);
  const [busy, setBusy] = useState<{ id: string; text: string } | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const target = useRef<DecoPackage | null>(null);

  const download = async (p: DecoPackage) => {
    setBusy({ id: p.id, text: 'Preparando…' });
    try {
      await downloadWithToken(api.decos.packageUrl(p.id), `PTOVISION ${p.label}.zip`);
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(null);
    }
  };

  const upload = async (files: FileList | null) => {
    const p = target.current;
    const file = files?.[0];
    if (!p || !file) return;
    setBusy({ id: p.id, text: 'Subiendo 0%' });
    try {
      await uploadDecoPackage(p.id, file, (f) => setBusy({ id: p.id, text: `Subiendo ${Math.round(f * 100)}%` })).promise;
      toast.success(`Paquete de ${p.label} guardado`);
      void list.reload(true);
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(null);
      if (inputRef.current) inputRef.current.value = '';
    }
  };

  return (
    <div>
      <div className="field-label">Paquete para el técnico (.bat)</div>
      <input ref={inputRef} type="file" accept=".zip" hidden onChange={(e) => void upload(e.target.files)} />
      {list.error && <p className="text-red text-sm">{list.error}</p>}
      {(list.data ?? []).map((p) => (
        <div key={p.id} className="input-group mt">
          <span className="grow">
            <span className="strong">{p.label}</span>{' '}
            <span className="muted text-xs">
              {p.size === null ? 'Sin paquete todavía' : `${formatMB(p.size)} · ${formatDateTime(p.updated_at)}`}
            </span>
          </span>
          {p.size !== null && (
            <button type="button" className="btn btn-primary btn-sm" onClick={() => void download(p)} disabled={!ready || busy !== null}>
              {busy?.id === p.id ? <Spinner size={14} /> : <Download size={14} />} {busy?.id === p.id ? busy.text : 'Descargar'}
            </button>
          )}
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            disabled={busy !== null}
            onClick={() => {
              target.current = p;
              inputRef.current?.click();
            }}
          >
            <Upload size={14} /> {busy?.id === p.id && p.size === null ? busy.text : p.size === null ? 'Subir' : 'Cambiar'}
          </button>
        </div>
      ))}
      <p className="muted text-xs">
        Descomprime y ejecuta el .bat con el PC en la misma red del TV box: instala PTOVISION, quita las otras apps de IPTV, optimiza el equipo y lo
        conecta a este panel. La descarga ya lleva la clave de registro: compártela solo con los técnicos.
      </p>
    </div>
  );
}

export function DecoSetupModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const toast = useToast();
  const confirm = useConfirm();
  const setup = useAsync(async () => (open ? api.decos.setup() : null), [open]);
  const [url, setUrl] = useState('');
  const [poll, setPoll] = useState('60');
  const [auto, setAuto] = useState(true);
  const [busy, setBusy] = useState(false);
  const s = setup.data;

  useEffect(() => {
    if (!s) return;
    setUrl(s.agent_url_custom || s.agent_url || '');
    setPoll(String(s.poll_seconds));
    setAuto(s.auto_app);
  }, [s]);

  const save = async () => {
    setBusy(true);
    try {
      setup.setData(await api.decos.updateSetup({ agent_url: url.trim(), poll_seconds: Number(poll) || 60, auto_app: auto }));
      toast.success('Guardado');
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const rotate = async () => {
    const ok = await confirm({
      title: 'Cambiar la clave de registro',
      message:
        'Los equipos ya registrados siguen funcionando. Los paquetes o archivos agente.conf que tengas guardados con la clave anterior dejarán de servir para registrar equipos nuevos.',
      confirmText: 'Cambiar clave',
      danger: true,
    });
    if (!ok) return;
    try {
      setup.setData(await api.decos.rotateToken());
      toast.success('Clave cambiada: descarga de nuevo agente.conf');
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };

  const download = async (name: string) => {
    try {
      await downloadWithToken(api.decos.setupFileUrl(name), name);
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };

  const commands = 'adb push iptv-agente /data/local/tmp/\nadb shell sh /data/local/tmp/iptv-agente/instalar-agente.sh\nadb reboot';

  return (
    <Modal open={open} title="Conectar TV box al control remoto" onClose={onClose} size="lg">
      {setup.loading && !s ? (
        <PageLoader />
      ) : setup.error ? (
        <ErrorState message={setup.error} onRetry={() => void setup.reload()} />
      ) : s ? (
        <div className="stack">
          <p className="muted">
            Los TV box con root llevan un agente pequeño que reporta su estado al panel y recoge las órdenes. El equipo es el que pregunta: no hay
            que abrir puertos en él ni en el router del cliente.
          </p>

          <div className="grid-2 align-start">
            <FormField
              label="Dirección del portal para los TV box"
              hint={
                <>
                  Una dirección que los equipos alcancen desde su red, con el puerto (cualquiera del portal sirve). Vacía = la URL para clientes
                  {s.agent_url && !s.agent_url_custom ? ` (${s.agent_url})` : ''}.
                </>
              }
            >
              <input className="input mono" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="http://192.168.1.10:25461" />
            </FormField>
            <FormField label="Reportar cada (segundos)" hint="Con la ficha de un equipo abierta, reporta cada 5 s.">
              <input className="input" type="number" min={10} max={3600} value={poll} onChange={(e) => setPoll(e.target.value)} />
            </FormField>
          </div>
          <label className="check-row">
            <input className="checkbox" type="checkbox" checked={auto} onChange={(e) => setAuto(e.target.checked)} />
            <span className="check-text">
              <span className="check-label">Mantener PTOVISION al día y sin otras apps de IPTV</span>
              <span className="muted text-xs">
                Todos los equipos conectados instalan la última versión publicada y quitan Perfect Player y las demás apps de IPTV conocidas, sin
                que nadie acepte nada en el televisor. Las otras apps se quitan solo cuando PTOVISION ya
                tiene una cuenta. Se hace al encender, con la pantalla apagada o de madrugada, para no cortar el programa.
              </span>
            </span>
          </label>
          <div>
            <button type="button" className="btn btn-secondary" onClick={() => void save()} disabled={busy}>
              {busy && <Spinner size={14} />} Guardar
            </button>
          </div>

          <PackageList ready={Boolean(s.agent_url)} />

          <details>
            <summary>Otro modelo o instalación a mano</summary>
            <div className="stack mt">
          <div>
            <CopyField label="Clave de registro" value={s.enroll_token} />
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => void rotate()}>
              <KeyRound size={14} /> Cambiar clave
            </button>
          </div>

          <div>
            <div className="field-label">1. Descarga los archivos en una carpeta llamada «iptv-agente»</div>
            <div className="deco-downloads">
              <button type="button" className="btn btn-primary btn-sm" onClick={() => saveText('agente.conf', s.conf)} disabled={!s.agent_url}>
                <Download size={14} /> agente.conf
              </button>
              {['iptv-agente.sh', 'iptv-agente.rc', 'instalar-agente.sh', 'README.md'].map((f) => (
                <button key={f} type="button" className="btn btn-secondary btn-sm" onClick={() => void download(f)}>
                  <Download size={14} /> {f}
                </button>
              ))}
            </div>
            {!s.agent_url && <p className="text-red text-sm">Primero guarda la dirección del portal para los TV box.</p>}
            <p className="muted text-xs">agente.conf lleva la dirección y la clave de registro: compártelo solo con los técnicos.</p>
          </div>

          <div>
            <div className="field-label">2. Con el equipo conectado por ADB (como root), desde esa carpeta:</div>
            <div className="input-group">
              <pre className="code-block grow deco-output">{commands}</pre>
              <CopyButton text={commands} />
            </div>
          </div>

          <p>
            3. El equipo aparece solo en esta lista. El agente queda en <span className="mono">/system/iptv-agente</span>: sigue ahí aunque el
            equipo se restablezca de fábrica. Versión del agente en este panel: <strong>{s.agent_version || '—'}</strong>.
          </p>
            </div>
          </details>

          <Alert tone="amber" title="Dentro de la red de la empresa">
            El agente habla con el portal por HTTP sin cifrar (es lo que permite el Android de estos equipos). Úsalo en la red interna o por VPN, no
            a través de internet abierto.
          </Alert>
        </div>
      ) : null}
    </Modal>
  );
}

/* ------------------------------------ Archivos para enviar ------------------------------------ */

export function DecoFilesModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const toast = useToast();
  const confirm = useConfirm();
  const files = useAsync(async () => (open ? api.decos.files() : null), [open]);
  const [upload, setUpload] = useState<{ name: string; progress: number; abort: () => void } | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const pick = async (list: FileList | null) => {
    if (!list || list.length === 0) return;
    for (const file of Array.from(list)) {
      const job = uploadDecoFile(file, (p) => setUpload((u) => (u ? { ...u, progress: p } : u)));
      setUpload({ name: file.name, progress: 0, abort: job.abort });
      try {
        const f = await job.promise;
        toast.success(f.kind === 'apk' ? `Subido ${f.name} (${f.package_name} ${f.version_name ?? ''})` : `Subido ${f.name}`);
      } catch (e) {
        toast.error(`${file.name}: ${errorMessage(e)}`);
      }
    }
    setUpload(null);
    if (inputRef.current) inputRef.current.value = '';
    void files.reload(true);
  };

  const remove = async (f: DecoFile) => {
    const ok = await confirm({
      title: 'Borrar archivo',
      message: (
        <>
          ¿Borrar <strong>{f.name}</strong> del panel? Las órdenes que ya lo usan y no se han ejecutado fallarán.
        </>
      ),
      confirmText: 'Borrar',
      danger: true,
    });
    if (!ok) return;
    try {
      await api.decos.removeFile(f.id);
      void files.reload(true);
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };

  const rows = files.data ?? [];

  return (
    <Modal open={open} title="Archivos para enviar a los TV box" onClose={onClose} size="lg" dismissible={!upload}>
      <div className="stack">
        <p className="muted">
          Sube aquí los APK (o cualquier otro archivo) y luego envíalos con «Instalar APK» o «Enviar archivo». El equipo los baja del panel y
          comprueba que lleguen completos.
        </p>
        <div>
          <input ref={inputRef} type="file" multiple hidden onChange={(e) => void pick(e.target.files)} />
          <button type="button" className="btn btn-primary" onClick={() => inputRef.current?.click()} disabled={Boolean(upload)}>
            <FolderUp size={16} /> Subir archivos
          </button>
        </div>
        {upload && (
          <div>
            <div className="progress-label">
              <span>Subiendo {upload.name}</span>
              <span>{Math.round(upload.progress * 100)}%</span>
            </div>
            <div className="progress">
              <div className="progress-bar" style={{ width: `${Math.round(upload.progress * 100)}%` }} />
            </div>
            <button type="button" className="btn btn-ghost btn-sm mt" onClick={upload.abort}>
              Cancelar subida
            </button>
          </div>
        )}
        {files.loading && !files.data ? (
          <PageLoader />
        ) : files.error ? (
          <ErrorState message={files.error} onRetry={() => void files.reload()} />
        ) : rows.length === 0 ? (
          <p className="muted">Todavía no hay archivos.</p>
        ) : (
          <ul className="deco-apps">
            {rows.map((f) => (
              <li key={f.id}>
                <div className="cell-main grow">
                  <span className="strong">{f.name}</span>
                  <span className="muted text-xs">
                    {f.kind === 'apk' && f.package_name ? `${f.package_name} · versión ${f.version_name ?? '—'} · ` : ''}
                    {formatMB(f.size)} · subido {timeAgo(f.created_at).toLowerCase()}
                    {f.created_by ? ` por ${f.created_by}` : ''}
                  </span>
                  {f.missing && <span className="text-red text-xs">El archivo ya no está en el servidor</span>}
                </div>
                {f.kind === 'apk' && <Badge tone="purple">APK</Badge>}
                <button
                  type="button"
                  className="btn btn-ghost btn-icon btn-sm"
                  title="Descargar"
                  onClick={() => void downloadWithToken(api.decos.fileUrl(f.id), f.name).catch((e) => toast.error(errorMessage(e)))}
                >
                  <Download size={15} />
                </button>
                <button type="button" className="btn btn-ghost btn-icon btn-sm" title="Borrar" onClick={() => void remove(f)}>
                  <Trash2 size={15} />
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Modal>
  );
}
