// Pestaña «Control remoto»: TV box de la empresa con el agente (estado en vivo y órdenes).
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Eye, FolderUp, Pencil, Plug, Power, Radar, RefreshCw, Search, Send, Trash2, TvMinimal, Wand2 } from 'lucide-react';
import { api, errorMessage } from '../../api';
import { useAsync } from '../../hooks/useAsync';
import { useDebounce } from '../../hooks/useDebounce';
import { useInterval } from '../../hooks/useInterval';
import { ActionMenu } from '../../components/ActionMenu';
import { BulkBar, DataTable, type Column } from '../../components/DataTable';
import { useConfirm } from '../../components/ConfirmDialog';
import { useToast } from '../../components/Toast';
import { Badge, ChipGroup } from '../../components/ui';
import type { DecoAgent, DecoCommandType } from '../../types';
import { formatNumber, timeAgo } from '../../utils/format';
import { DecoAdbModal } from './DecoAdbModal';
import { DecoCommandModal, DecoDetailModal, DecoEditModal, DecoFilesModal, DecoSetupModal } from './DecoModals';
import { DecoPrepareModal } from './DecoPrepare';
import { formatKb, tempTone } from './decoLabels';

type StatusFilter = '' | 'online' | 'offline' | 'hot';

const REFRESH_MS = 15000;

export function DecosTab({ refreshKey }: { refreshKey: number }) {
  const toast = useToast();
  const confirm = useConfirm();
  const [search, setSearch] = useState('');
  const debouncedSearch = useDebounce(search);
  const [status, setStatus] = useState<StatusFilter>('');
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [detailId, setDetailId] = useState<number | null>(null);
  const [composer, setComposer] = useState<{ ids: number[]; type?: DecoCommandType } | null>(null);
  const [editing, setEditing] = useState<DecoAgent | null>(null);
  const [setupOpen, setSetupOpen] = useState(false);
  const [adbOpen, setAdbOpen] = useState(false);
  const [preparing, setPreparing] = useState<number | null>(null);
  const [filesOpen, setFilesOpen] = useState(false);

  const list = useAsync(() => api.decos.list({ search: debouncedSearch, status }), [debouncedSearch, status, refreshKey]);
  const paused = detailId !== null || composer !== null || editing !== null || setupOpen || filesOpen || adbOpen || preparing !== null;
  useInterval(() => void list.reload(true), paused ? null : REFRESH_MS);

  const rows = list.data?.data ?? [];
  const summary = list.data?.summary;

  const quick = async (ids: number[], type: DecoCommandType, label: string) => {
    if (type === 'reboot') {
      const ok = await confirm({
        title: ids.length === 1 ? 'Reiniciar equipo' : `Reiniciar ${formatNumber(ids.length)} equipos`,
        message: 'Se reinician al recoger la orden (en menos de un minuto si están en línea). Quien esté viendo TV pierde la imagen un momento.',
        confirmText: 'Reiniciar',
        danger: true,
      });
      if (!ok) return;
    }
    try {
      const res = await api.decos.send({ agent_ids: ids, type });
      toast.success(`${label}: orden enviada a ${formatNumber(res.created)} ${res.created === 1 ? 'equipo' : 'equipos'}`);
      void list.reload(true);
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };

  const remove = async (a: DecoAgent) => {
    const ok = await confirm({
      title: 'Quitar equipo',
      message: (
        <>
          ¿Quitar <strong>{a.display_name}</strong> del control remoto con su historial de órdenes? Si el agente sigue instalado, el equipo se
          registra de nuevo en su próximo reporte. Para que no vuelva, bloquéalo en lugar de quitarlo.
        </>
      ),
      confirmText: 'Quitar',
      danger: true,
    });
    if (!ok) return;
    try {
      await api.decos.remove(a.id);
      toast.success('Equipo quitado');
      setSelected((s) => {
        const n = new Set(s);
        n.delete(a.id);
        return n;
      });
      void list.reload(true);
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };

  const columns: Column<DecoAgent>[] = [
    {
      key: 'name',
      header: 'Equipo',
      render: (a) => (
        <button type="button" className="cell-main cell-button" onClick={() => setDetailId(a.id)}>
          <span className="strong">
            {a.display_name}
            {!a.enabled && <span className="text-red text-xs"> · bloqueado</span>}
          </span>
          <span className="muted text-xs">
            {[a.name ? a.kind?.label ?? a.model : null, a.android ? `Android ${a.android}` : null, a.status.ip || a.local_ip].filter(Boolean).join(' · ') || '—'}
          </span>
        </button>
      ),
    },
    {
      key: 'online',
      header: 'Estado',
      render: (a) => (
        <div className="badge-stack">
          <Badge tone={a.online ? 'green' : 'gray'} dot>
            {a.online ? 'En línea' : 'Sin reportar'}
          </Badge>
          {a.online && a.status.screen === 'off' && <Badge tone="gray">Pantalla apagada</Badge>}
          {a.agent_outdated && <Badge tone="amber">Agente viejo</Badge>}
        </div>
      ),
    },
    {
      key: 'temp',
      header: 'Temp.',
      render: (a) =>
        a.status.temp !== null && a.status.temp !== undefined ? (
          <Badge tone={a.online ? tempTone(a.status.temp) : 'gray'}>{a.status.temp} °C</Badge>
        ) : (
          <span className="muted">—</span>
        ),
    },
    {
      key: 'ram',
      header: 'Memoria libre',
      hideOnMobile: true,
      render: (a) => (
        <span className={a.status.ram_free_kb !== null && a.status.ram_free_kb !== undefined && a.status.ram_free_kb < 120 * 1024 ? 'text-red' : ''}>
          {formatKb(a.status.ram_free_kb)}
          {a.status.ram_total_kb ? <span className="muted text-xs"> de {formatKb(a.status.ram_total_kb)}</span> : null}
        </span>
      ),
    },
    {
      key: 'storage',
      header: 'Espacio libre',
      hideOnMobile: true,
      render: (a) => (
        <span className={a.status.data_free_kb !== null && a.status.data_free_kb !== undefined && a.status.data_free_kb < 300 * 1024 ? 'text-red' : ''}>
          {formatKb(a.status.data_free_kb)}
        </span>
      ),
    },
    {
      key: 'app',
      header: 'En pantalla',
      hideOnMobile: true,
      render: (a) => (a.status.app ? <span className="mono-soft">{a.status.app}</span> : <span className="muted">—</span>),
    },
    {
      key: 'client',
      header: 'Cliente',
      hideOnMobile: true,
      render: (a) =>
        a.device?.username ? (
          <div className="cell-main">
            <Link className="link strong" to={`/clientes?search=${encodeURIComponent(a.device.username)}`}>
              {a.device.username}
            </Link>
            {a.device.full_name && <span className="muted text-xs">{a.device.full_name}</span>}
          </div>
        ) : (
          <span className="muted">—</span>
        ),
    },
    {
      key: 'last_seen',
      header: 'Último reporte',
      render: (a) => (
        <div className="cell-main">
          <span className={a.online ? 'text-green' : ''}>{timeAgo(a.last_seen_at)}</span>
          {a.pending_commands > 0 && (
            <span className="text-xs text-amber">
              {formatNumber(a.pending_commands)} {a.pending_commands === 1 ? 'orden pendiente' : 'órdenes pendientes'}
            </span>
          )}
        </div>
      ),
    },
    {
      key: 'actions',
      header: '',
      className: 'col-actions',
      render: (a) => (
        <div className="row-actions">
          <button type="button" className="btn btn-ghost btn-icon btn-sm" title="Ver equipo" onClick={() => setDetailId(a.id)}>
            <Eye size={15} />
          </button>
          <ActionMenu
            items={[
              { label: 'Ver equipo', icon: <Eye size={15} />, onClick: () => setDetailId(a.id) },
              { label: 'Preparar con PTOVISION…', icon: <Wand2 size={15} />, onClick: () => setPreparing(a.id) },
              { label: 'Enviar orden…', icon: <Send size={15} />, onClick: () => setComposer({ ids: [a.id] }) },
              { label: 'Actualizar datos', icon: <RefreshCw size={15} />, onClick: () => void quick([a.id], 'refresh', 'Actualizar datos') },
              { label: 'Reiniciar', icon: <Power size={15} />, onClick: () => void quick([a.id], 'reboot', 'Reiniciar') },
              { label: 'Nombre y ajustes', icon: <Pencil size={15} />, onClick: () => setEditing(a), divider: true },
              { label: 'Quitar', icon: <Trash2 size={15} />, onClick: () => void remove(a), danger: true, divider: true },
            ]}
          />
        </div>
      ),
    },
  ];

  const ids = [...selected].filter((id) => rows.some((r) => r.id === id));

  return (
    <>
      <div className="toolbar">
        <div className="input-icon toolbar-search">
          <Search size={16} />
          <input
            className="input"
            placeholder="Buscar por nombre, IP, MAC o cliente…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
        <div className="grow" />
        <button type="button" className="btn btn-secondary" onClick={() => setFilesOpen(true)}>
          <FolderUp size={16} /> Archivos para enviar
        </button>
        <button type="button" className="btn btn-secondary" onClick={() => setAdbOpen(true)}>
          <Radar size={16} /> Instalar por red
        </button>
        <button type="button" className="btn btn-primary" onClick={() => setSetupOpen(true)}>
          <Plug size={16} /> Conectar TV box
        </button>
      </div>
      <ChipGroup<StatusFilter>
        value={status}
        onChange={setStatus}
        options={[
          { value: '', label: `Todos${summary ? ` (${formatNumber(summary.total)})` : ''}` },
          { value: 'online', label: `En línea${summary ? ` (${formatNumber(summary.online)})` : ''}`, tone: 'green' },
          { value: 'offline', label: `Sin reportar${summary ? ` (${formatNumber(summary.total - summary.online)})` : ''}` },
          { value: 'hot', label: `Calientes, 80 °C o más${summary ? ` (${formatNumber(summary.hot)})` : ''}`, tone: 'red' },
        ]}
      />
      {summary && summary.outdated > 0 && (
        <p className="muted text-sm">
          {formatNumber(summary.outdated)} {summary.outdated === 1 ? 'equipo tiene' : 'equipos tienen'} un agente más viejo que el del panel (
          {list.data?.agent_version}). Selecciónalos y envía «Actualizar agente».
        </p>
      )}

      <BulkBar count={ids.length} onClear={() => setSelected(new Set())}>
        <button type="button" className="btn btn-primary btn-sm" onClick={() => setComposer({ ids })}>
          <Send size={14} /> Enviar orden
        </button>
        <button type="button" className="btn btn-secondary btn-sm" onClick={() => void quick(ids, 'refresh', 'Actualizar datos')}>
          <RefreshCw size={14} /> Actualizar datos
        </button>
        <button type="button" className="btn btn-secondary btn-sm" onClick={() => void quick(ids, 'reboot', 'Reiniciar')}>
          <Power size={14} /> Reiniciar
        </button>
      </BulkBar>

      <DataTable
        columns={columns}
        rows={rows}
        rowKey={(a) => a.id}
        loading={list.loading && !list.data}
        error={list.error}
        onRetry={() => void list.reload()}
        selectable
        selected={selected}
        onSelectedChange={setSelected}
        rowClassName={(a) => (a.enabled ? '' : 'row-muted')}
        emptyTitle={search || status ? 'Ningún equipo coincide' : 'Todavía no hay TV box con el agente'}
        emptyDescription={
          search || status ? undefined : (
            <>
              <TvMinimal size={16} /> Instala el agente en un TV box con root y aparecerá aquí solo, con su estado en vivo.
            </>
          )
        }
        emptyAction={
          search || status ? undefined : (
            <button type="button" className="btn btn-primary" onClick={() => setSetupOpen(true)}>
              <Plug size={16} /> Cómo conectar un TV box
            </button>
          )
        }
      />

      <DecoDetailModal
        agentId={detailId}
        onClose={() => {
          setDetailId(null);
          void list.reload(true);
        }}
        onCompose={(id, type) => setComposer({ ids: [id], type })}
        onEdit={(a) => setEditing(a)}
        onPrepare={setPreparing}
      />
      <DecoPrepareModal
        agentId={preparing}
        onClose={() => setPreparing(null)}
        onSent={() => {
          setPreparing(null);
          void list.reload(true);
        }}
      />
      <DecoCommandModal
        target={composer}
        agents={rows}
        onClose={() => setComposer(null)}
        onSent={() => {
          setComposer(null);
          void list.reload(true);
        }}
      />
      <DecoEditModal
        agent={editing}
        onClose={() => setEditing(null)}
        onSaved={() => {
          setEditing(null);
          void list.reload(true);
        }}
      />
      <DecoSetupModal open={setupOpen} onClose={() => setSetupOpen(false)} />
      <DecoAdbModal open={adbOpen} onClose={() => setAdbOpen(false)} onDone={() => void list.reload(true)} />
      <DecoFilesModal open={filesOpen} onClose={() => setFilesOpen(false)} />
    </>
  );
}
