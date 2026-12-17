// Ficha del cliente: sus datos, sus equipos, lo que ve y lo que se ha hecho con su cuenta.
import { useState, type ReactNode } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import {
  Activity, ArrowLeft, Ban, CalendarClock, CalendarPlus, KeyRound, MessageSquare, MonitorSmartphone, Pencil, Play, Plus,
  Power, PowerOff, RefreshCw, ShieldCheck, Trash2, UserRoundPlus, Wand2,
} from 'lucide-react';
import { api, asList, errorMessage } from '../../api';
import { useAuth } from '../../context/AuthContext';
import { useAsync } from '../../hooks/useAsync';
import { useAdmins, usePackages } from '../../hooks/useResources';
import { useConfirm } from '../../components/ConfirmDialog';
import { DataTable } from '../../components/DataTable';
import { DeviceIcon } from '../../components/DeviceIcon';
import { StatusBadge } from '../../components/StatusBadge';
import { useToast } from '../../components/Toast';
import { Badge, ChipGroup, CopyButton, ErrorState, PageHeader, PageLoader, StatCard, Tabs } from '../../components/ui';
import type { Device, LogEntry, User, UserProfile, UserViews } from '../../types';
import { formatDate, formatDateTime, formatNumber, logDetails, relativeExpiry, timeAgo, truncate } from '../../utils/format';
import { conexionesDeEquipo, contentSectionsText, DEVICE_OWNERSHIP, DEVICE_TYPE_LABEL, LOG_ACTION_LABEL } from '../../utils/labels';
import { AddDeviceModal, DeviceAccessModal } from '../devices/AddDeviceModal';
import { LugarEquipo } from '../devices/LugarEquipo';
import { AssignDeviceModal, DeviceDetailModal, DeviceFormModal } from '../devices/DeviceModals';
import { DecoPrepareModal } from '../devices/DecoPrepare';
import { actionTone } from '../LogsPage';
import { MessageFormModal } from '../messages/MessagesTab';
import { billingConfigured, useUserRefresh } from '../wisphub/AutoSync';
import { ExtendModal, SuspendModal, UserAccessModal, UserConnectionsModal } from './UserActionModals';
import { UserFormModal } from './UserFormModal';

type TabKey = 'informacion' | 'dispositivos' | 've' | 'registro';
const TABS: TabKey[] = ['informacion', 'dispositivos', 've', 'registro'];
type Dialogo = null | 'editar' | 'acceso' | 'conexiones' | 'suspender' | 'extender' | 'mensaje';

function Dato({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="detail-row">
      <dt>{label}</dt>
      <dd>{children || <span className="muted">—</span>}</dd>
    </div>
  );
}

export function ClientDetailPage() {
  const { id } = useParams();
  const userId = Number(id);
  const { isAdmin } = useAuth();
  const navigate = useNavigate();
  const toast = useToast();
  const confirm = useConfirm();
  const [params, setParams] = useSearchParams();
  const raw = params.get('tab') as TabKey | null;
  const tab: TabKey = raw && TABS.includes(raw) ? raw : 'informacion';
  const [dialogo, setDialogo] = useState<Dialogo>(null);

  const perfil = useAsync(() => api.users.profile(userId), [userId]);
  const { packages, byId: paquete, loading: packagesLoading } = usePackages();
  const { admins } = useAdmins(isAdmin);
  const billing = useAsync(async () => (isAdmin ? api.billing.get().catch(() => null) : null), [isAdmin]);
  const refrescar = useUserRefresh();

  const u = perfil.data?.user;
  if (perfil.error && !u) return <ErrorState message={perfil.error} onRetry={() => void perfil.reload()} />;
  if (!u || !perfil.data) return <PageLoader />;

  const p = perfil.data;
  const servicio = p.services[0];
  const deLaPlataforma = billing.data?.cut_mode === 'external' && Boolean(u.external_id);
  const recargar = () => void perfil.reload(true);
  const cerrar = () => setDialogo(null);
  const setTab = (t: TabKey) => setParams(t === 'informacion' ? {} : { tab: t }, { replace: true });

  const hacer = async (accion: () => Promise<unknown>, listo: string) => {
    try {
      await accion();
      toast.success(listo);
      cerrar();
      recargar();
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };

  const alternar = async () => {
    const ok = !u.enabled || await confirm({
      title: 'Deshabilitar la cuenta',
      message: <>La cuenta <strong>{u.username}</strong> no podrá ver nada hasta que la habilite de nuevo.</>,
      confirmText: 'Deshabilitar',
      danger: true,
    });
    if (ok) await hacer(() => api.users.update(u.id, { enabled: !u.enabled }), u.enabled ? 'Cuenta deshabilitada' : 'Cuenta habilitada');
  };

  const eliminar = async () => {
    const ok = await confirm({
      title: 'Eliminar cliente',
      message: <>Se eliminará la cuenta <strong>{u.username}</strong> para siempre. No se puede deshacer.</>,
      confirmText: 'Eliminar',
      danger: true,
    });
    if (!ok) return;
    try {
      await api.users.remove(u.id);
      toast.success('Cliente eliminado');
      navigate('/clientes');
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };

  return (
    <>
      <PageHeader
        title={
          <span className="row-inline">
            {u.full_name || u.username} <CopyButton text={u.full_name || u.username} />
          </span>
        }
        subtitle={
          <span className="row-inline">
            Cuenta <span className="mono">{u.username}</span> {u.full_name && <CopyButton text={u.username} />} · #{u.id}
          </span>
        }
        actions={
          <>
            <Link to="/clientes" className="btn btn-ghost">
              <ArrowLeft size={16} /> Clientes
            </Link>
            <button type="button" className="btn btn-primary" onClick={() => setDialogo('editar')}>
              <Pencil size={16} /> Editar
            </button>
          </>
        }
      />

      <div className="stat-grid stat-grid-compact">
        <StatCard
          label="Estado"
          value={<StatusBadge status={u.status} />}
          hint={u.suspended ? u.suspension_reason || undefined : undefined}
          icon={u.status === 'active' ? <ShieldCheck size={20} /> : <Ban size={20} />}
          tone={u.status === 'active' ? 'green' : 'red'}
        />
        <StatCard
          label="Viendo ahora"
          value={`${u.active_connections} / ${u.max_connections || '∞'}`}
          icon={<Activity size={20} />}
          tone={u.active_connections > 0 ? 'green' : 'gray'}
          onClick={() => setDialogo('conexiones')}
        />
        <StatCard label="Dispositivos" value={formatNumber(u.device_count ?? 0)} icon={<MonitorSmartphone size={20} />} tone="blue" onClick={() => setTab('dispositivos')} />
        <StatCard
          label="Última vez que vio"
          value={timeAgo(u.last_seen_at)}
          icon={<CalendarClock size={20} />}
          tone={u.last_seen_at ? 'blue' : 'gray'}
        />
      </div>

      <Tabs
        value={tab}
        onChange={setTab}
        tabs={[
          { value: 'informacion', label: 'Información' },
          { value: 'dispositivos', label: <>Dispositivos {Boolean(u.device_count) && <span className="tab-count">{formatNumber(u.device_count)}</span>}</> },
          { value: 've', label: 'Lo que ve' },
          { value: 'registro', label: 'Registro' },
        ]}
      />

      <div className="mt">
        {tab === 'dispositivos' ? (
          <Dispositivos user={u} agents={p.agents} canEdit={isAdmin} onChanged={recargar} />
        ) : tab === 've' ? (
          <LoQueVe userId={u.id} />
        ) : tab === 'registro' ? (
          <Registro userId={u.id} />
        ) : (
          <div className="client-grid">
            <section className="card">
              <h2 className="card-title">Datos personales</h2>
              <dl className="detail-grid">
                <Dato label="Nombre">{u.full_name}</Dato>
                <Dato label="Cédula">{u.document_id}</Dato>
                <Dato label="Teléfono">{u.phone}</Dato>
                <Dato label="Correo">{u.email}</Dato>
                <Dato label="Dirección">{servicio?.address}</Dato>
                <Dato label="Se conecta desde">
                  {p.ips.length > 0 && (
                    <div className="stack-sm">
                      {p.ips.slice(0, 5).map((i) => (
                        <span key={i.ip}>
                          <span className="mono">{i.ip}</span> <span className="muted text-xs">· {timeAgo(i.last_seen_at)}</span>
                        </span>
                      ))}
                    </div>
                  )}
                </Dato>
                <Dato label="Notas">{u.notes && <span className="pre-wrap">{u.notes}</span>}</Dato>
              </dl>
            </section>

            <section className="card">
              <h2 className="card-title">Suscripción</h2>
              <dl className="detail-grid">
                <Dato label="Paquetes">{u.package_ids.map((x) => paquete.get(x)?.name ?? `#${x}`).join(', ')}</Dato>
                <Dato label="Contenido">{contentSectionsText(u.content_sections, true) || 'Según sus paquetes'}</Dato>
                <Dato label="Vence">{u.exp_date === null ? 'Sin vencimiento' : `${formatDate(u.exp_date)} (${relativeExpiry(u.exp_date)})`}</Dato>
                <Dato label="Puede ver en">{u.max_connections === 0 ? 'Sin límite' : `${u.max_connections} ${u.max_connections === 1 ? 'equipo' : 'equipos a la vez'}`}</Dato>
                <Dato label="Creada">{formatDate(u.created_at)}{u.source === 'xtreamui' ? ' · traída de XtreamUI' : ''}</Dato>
                {isAdmin && <Dato label="Revendedor">{u.owner_username}</Dato>}
                <Dato label="WispHub">
                  {p.services.length === 0 ? (
                    isAdmin ? <Link className="link" to="/migracion-wisphub?tab=comparar">Sin vincular: buscar quién es</Link> : 'Sin vincular'
                  ) : (
                    <div className="stack-sm">
                      {p.services.map((s) => (
                        <span key={s.external_id}>
                          <strong>{s.status || 'Sin estado'}</strong>
                          {s.plan ? ` · ${s.plan}` : ''}
                          <span className="muted text-xs"> · servicio {s.external_id}{s.ip ? ` · ${s.ip}` : ''}</span>
                        </span>
                      ))}
                    </div>
                  )}
                </Dato>
              </dl>
            </section>

            <section className="card">
              <h2 className="card-title">Acciones</h2>
              <div className="client-actions">
                <button type="button" className="btn btn-secondary" onClick={() => setDialogo('acceso')}>
                  <KeyRound size={16} /> Código y datos de acceso
                </button>
                {isAdmin && (
                  <button type="button" className="btn btn-secondary" onClick={() => setDialogo('mensaje')}>
                    <MessageSquare size={16} /> Enviar un mensaje
                  </button>
                )}
                {u.exp_date !== null && (
                  <button type="button" className="btn btn-secondary" onClick={() => setDialogo('extender')}>
                    <CalendarPlus size={16} /> Extender el vencimiento
                  </button>
                )}
                {isAdmin && u.external_id && billingConfigured(billing.data) && (
                  <button type="button" className="btn btn-secondary" onClick={() => void refrescar(u).then((r) => r && recargar())}>
                    <RefreshCw size={16} /> Actualizar desde WispHub
                  </button>
                )}
                {u.suspended ? (
                  <button type="button" className="btn btn-secondary" disabled={deLaPlataforma} onClick={() => void hacer(() => api.users.reactivate(u.id), 'Servicio reactivado')}>
                    <Play size={16} /> Reactivar el servicio
                  </button>
                ) : (
                  <button type="button" className="btn btn-secondary" disabled={deLaPlataforma} onClick={() => setDialogo('suspender')}>
                    <Ban size={16} /> Suspender el servicio
                  </button>
                )}
                {deLaPlataforma && <p className="muted text-xs no-margin">Los cortes de este cliente los maneja WispHub.</p>}
                <button type="button" className="btn btn-secondary" onClick={() => void alternar()}>
                  {u.enabled ? <PowerOff size={16} /> : <Power size={16} />} {u.enabled ? 'Deshabilitar la cuenta' : 'Habilitar la cuenta'}
                </button>
                <button type="button" className="btn btn-danger-ghost" onClick={() => void eliminar()}>
                  <Trash2 size={16} /> Eliminar cliente
                </button>
              </div>
            </section>
          </div>
        )}
      </div>

      <UserFormModal
        open={dialogo === 'editar'}
        user={u}
        packages={packages}
        packagesLoading={packagesLoading}
        admins={admins}
        isAdmin={isAdmin}
        platformName={isAdmin && billingConfigured(billing.data) ? 'WispHub' : null}
        onRefreshExternal={async (x) => {
          if (await refrescar(x)) recargar();
        }}
        onClose={cerrar}
        onSaved={() => {
          cerrar();
          recargar();
        }}
      />
      <UserAccessModal user={dialogo === 'acceso' ? u : null} onClose={cerrar} />
      <UserConnectionsModal user={dialogo === 'conexiones' ? u : null} onClose={cerrar} />
      <MessageFormModal open={dialogo === 'mensaje'} message={null} user={u} packages={packages} onClose={cerrar} onSaved={cerrar} />
      <SuspendModal
        open={dialogo === 'suspender'}
        title={`Suspender a ${u.full_name || u.username}`}
        onClose={cerrar}
        onConfirm={(motivo) => hacer(() => api.users.suspend(u.id, motivo), 'Servicio suspendido')}
      />
      <ExtendModal
        open={dialogo === 'extender'}
        title={`Extender a ${u.full_name || u.username}`}
        onClose={cerrar}
        onConfirm={(n, unidad) => hacer(() => api.users.extend(u.id, n, unidad), 'Vencimiento extendido')}
      />
    </>
  );
}

function Dispositivos({ user, agents, canEdit, onChanged }: { user: User; agents: UserProfile['agents']; canEdit: boolean; onChanged: () => void }) {
  const lista = useAsync(() => api.devices.list({ user_id: user.id, page: 1, limit: 200, sort: 'last_seen_at', order: 'desc' }), [user.id]);
  const [detalle, setDetalle] = useState<number | null>(null);
  const [form, setForm] = useState<Device | null>(null);
  const [agregar, setAgregar] = useState(false);
  const [acceso, setAcceso] = useState<Device | null>(null);
  const [asignar, setAsignar] = useState<Device | null>(null);
  const [preparar, setPreparar] = useState<number | null>(null);
  const toast = useToast();
  const confirm = useConfirm();
  const agente = new Map(agents.map((a) => [a.device_id, a.id]));
  const cambio = () => {
    setForm(null);
    setAsignar(null);
    setPreparar(null);
    void lista.reload(true);
    onChanged();
  };
  const eliminar = async (d: Device) => {
    const ok = await confirm({
      title: 'Eliminar dispositivo',
      message:
        d.connect_by === 'm3u' ? (
          <>
            <strong>{d.display_name}</strong> dejará de ver: su lista y su contraseña ya no servirán. Los demás equipos del cliente siguen igual.
          </>
        ) : (
          <>
            Se quita <strong>{d.display_name}</strong> de la lista. Si ya tiene la cuenta puesta sigue viendo, y vuelve a aparecer cuando se conecte.
          </>
        ),
      confirmText: 'Eliminar',
      danger: true,
    });
    if (!ok) return;
    try {
      await api.devices.remove(d.id);
      toast.success('Dispositivo eliminado');
      cambio();
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };

  return (
    <>
      {canEdit && (
        <div className="row row-end">
          <button type="button" className="btn btn-primary" onClick={() => setAgregar(true)}>
            <Plus size={16} /> Agregar dispositivo
          </button>
        </div>
      )}
      <div className="mt-sm">
        <DataTable<Device>
          rows={lista.data?.data ?? []}
          rowKey={(d) => d.id}
          loading={lista.loading}
          error={lista.error}
          onRetry={() => void lista.reload()}
          emptyTitle="Sin dispositivos"
          emptyDescription="Aparecen solos cuando el cliente se conecta, o puede agregar uno a mano."
          columns={[
            {
              key: 'device',
              header: 'Dispositivo',
              render: (d) => (
                <div className="row-inline">
                  <DeviceIcon type={d.type} online={d.online} />
                  <div className="cell-main">
                    <button type="button" className="link strong client-device" onClick={() => setDetalle(d.id)}>
                      {d.display_name}
                    </button>
                    <span className="muted text-xs">{[d.type_label || DEVICE_TYPE_LABEL[d.type], d.brand, d.model].filter(Boolean).join(' · ')}</span>
                  </div>
                </div>
              ),
            },
            {
              key: 'status',
              header: 'Estado',
              render: (d) => (
                <div className="cell-main">
                  <span>
                    <Badge tone={d.online ? 'green' : 'gray'} dot>
                      {d.online ? 'En línea' : 'Desconectado'}
                    </Badge>
                  </span>
                  <span className="muted text-xs">{timeAgo(d.last_seen_at)}</span>
                  {conexionesDeEquipo(d) && <span className={`text-xs ${d.max_connections === 0 ? 'text-red' : 'muted'}`}>{conexionesDeEquipo(d)}</span>}
                  {d.location && <span className="text-xs"><LugarEquipo location={d.location} /></span>}
                </div>
              ),
            },
            {
              key: 'app',
              header: 'App',
              hideOnMobile: true,
              render: (d) => (d.app ? `${truncate(d.app, 24)}${d.app_version ? ` ${d.app_version}` : ''}` : <span className="muted">—</span>),
            },
            {
              key: 'ids',
              header: 'MAC / IP',
              hideOnMobile: true,
              render: (d) => (
                <div className="cell-main mono text-sm">
                  <span>{d.mac || '—'}</span>
                  <span className="muted">{d.last_ip || '—'}</span>
                </div>
              ),
            },
            {
              key: 'ownership',
              header: 'Es de',
              hideOnMobile: true,
              render: (d) => <Badge tone={DEVICE_OWNERSHIP[d.ownership]?.tone ?? 'gray'}>{DEVICE_OWNERSHIP[d.ownership]?.label ?? d.ownership}</Badge>,
            },
            {
              key: 'notes',
              header: 'Nota',
              hideOnMobile: true,
              render: (d) => (
                <span className="muted text-sm" title={d.notes}>
                  {truncate(d.notes, 40) || '—'}
                </span>
              ),
            },
            ...(canEdit
              ? [
                  {
                    key: 'actions',
                    header: '',
                    className: 'col-actions',
                    render: (d: Device) => (
                      <div className="row-actions">
                        {agente.has(d.id) && (
                          <button
                            type="button"
                            className="btn btn-secondary btn-sm"
                            title="Instalar PTOVISION, quitar otras apps y poner la cuenta"
                            onClick={() => setPreparar(agente.get(d.id) ?? null)}
                          >
                            <Wand2 size={14} /> Preparar
                          </button>
                        )}
                        {d.connect_by && (
                          <button type="button" className="btn btn-ghost btn-icon btn-sm" title="Cómo se conecta" onClick={() => setAcceso(d)}>
                            <KeyRound size={15} />
                          </button>
                        )}
                        <button type="button" className="btn btn-ghost btn-icon btn-sm" title="Editar" onClick={() => setForm(d)}>
                          <Pencil size={15} />
                        </button>
                        <button type="button" className="btn btn-ghost btn-icon btn-sm" title="Pasar a otro cliente" onClick={() => setAsignar(d)}>
                          <UserRoundPlus size={15} />
                        </button>
                        <button type="button" className="btn btn-ghost btn-icon btn-sm" title="Eliminar" onClick={() => void eliminar(d)}>
                          <Trash2 size={15} />
                        </button>
                      </div>
                    ),
                  },
                ]
              : []),
          ]}
        />
      </div>
      <DeviceDetailModal
        deviceId={detalle}
        canEdit={canEdit}
        onClose={() => setDetalle(null)}
        onEdit={(d) => {
          setDetalle(null);
          setForm(d);
        }}
        onAssign={(d) => {
          setDetalle(null);
          setAsignar(d);
        }}
      />
      <AddDeviceModal
        open={agregar}
        user={user}
        onClose={() => setAgregar(false)}
        onSaved={() => {
          void lista.reload(true);
          onChanged();
        }}
      />
      <DeviceAccessModal device={acceso} canEdit={canEdit} onClose={() => setAcceso(null)} />
      <DeviceFormModal open={form !== null} device={form} onClose={() => setForm(null)} onSaved={cambio} />
      <AssignDeviceModal device={asignar} onClose={() => setAsignar(null)} onSaved={cambio} onAccess={setAcceso} />
      <DecoPrepareModal agentId={preparar} user={user} onClose={() => setPreparar(null)} onSent={cambio} />
    </>
  );
}

const DIAS: { value: string; label: string }[] = [
  { value: '7', label: 'Última semana' },
  { value: '30', label: 'Último mes' },
  { value: '90', label: 'Últimos 3 meses' },
];
const TIPO: Record<string, string> = { live: 'Canal', movie: 'Película', series: 'Serie' };

function LoQueVe({ userId }: { userId: number }) {
  const [dias, setDias] = useState('30');
  const v = useAsync(() => api.users.views(userId, Number(dias)), [userId, dias]);
  return (
    <>
      <ChipGroup value={dias} onChange={setDias} options={DIAS} />
      <DataTable<UserViews['items'][number]>
        rows={v.data?.items ?? []}
        rowKey={(i) => i.stream_id}
        loading={v.loading}
        error={v.error}
        onRetry={() => void v.reload()}
        emptyTitle="Nada todavía"
        emptyDescription="Se empieza a anotar desde que se instaló esta versión del panel."
        columns={[
          { key: 'name', header: 'Qué vio', render: (i) => <span className="strong">{i.name}</span> },
          { key: 'type', header: 'Tipo', hideOnMobile: true, render: (i) => TIPO[i.type ?? ''] ?? '—' },
          { key: 'views', header: 'Veces', render: (i) => formatNumber(i.views) },
          { key: 'last', header: 'Última vez', render: (i) => <span title={formatDateTime(i.last_at)}>{timeAgo(i.last_at)}</span> },
        ]}
      />
    </>
  );
}

function Registro({ userId }: { userId: number }) {
  const l = useAsync(async () => asList(await api.users.logs(userId)), [userId]);
  return (
    <DataTable<LogEntry>
      rows={l.data ?? []}
      rowKey={(x) => x.id}
      loading={l.loading}
      error={l.error}
      onRetry={() => void l.reload()}
      emptyTitle="Nadie ha cambiado nada en esta cuenta"
      columns={[
        { key: 'date', header: 'Fecha', render: (x) => <span className="nowrap">{formatDateTime(x.created_at)}</span> },
        { key: 'action', header: 'Qué se hizo', render: (x) => <Badge tone={actionTone(x.action)}>{LOG_ACTION_LABEL[x.action] ?? x.action}</Badge> },
        { key: 'by', header: 'Quién', render: (x) => x.admin_username ?? 'Sistema' },
        {
          key: 'details',
          header: 'Detalles',
          hideOnMobile: true,
          render: (x) => <span className="muted text-sm">{truncate(logDetails(x.details), 110) || '—'}</span>,
        },
      ]}
    />
  );
}
