// Comparar las cuentas del panel con los clientes de WispHub: de quién es cada una y cuáles sobran.
import { useMemo, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { CircleCheck, CircleHelp, CopyCheck, Download, GitCompareArrows, Link2, PowerOff, Search, UserPlus, UserRoundX, UserX, WifiOff } from 'lucide-react';
import { api, errorMessage } from '../../api';
import { BulkBar, DataTable, type Column } from '../../components/DataTable';
import { useConfirm } from '../../components/ConfirmDialog';
import { ExternalStatusBadge } from '../../components/ExternalStatus';
import { StatusBadge } from '../../components/StatusBadge';
import { useToast } from '../../components/Toast';
import { Alert, Badge, EmptyState, Spinner, StatCard } from '../../components/ui';
import type { BillingOverview, CompareClient, CompareGroup, CompareItem, CompareResult } from '../../types';
import { formatDateTime, formatNumber, timeAgo } from '../../utils/format';
import type { Tone } from '../../utils/labels';
import { csvCell, stamp } from './BulkLinkWizard';

type Vista = CompareGroup | 'missing';

const GRUPOS: { key: Vista; label: string; hint: string; tone: Tone; icon: ReactNode }[] = [
  { key: 'ok', label: 'Coinciden', hint: 'Se sabe de qué cliente son', tone: 'green', icon: <CircleCheck size={20} /> },
  { key: 'repeated', label: 'Repetidas', hint: 'Su cliente ya usa otra', tone: 'amber', icon: <CopyCheck size={20} /> },
  { key: 'cancelled', label: 'De retirados', hint: 'Cancelados en WispHub', tone: 'red', icon: <UserRoundX size={20} /> },
  { key: 'no_client', label: 'En uso, sin dueño', hint: 'Se conectan y no están en WispHub', tone: 'red', icon: <UserX size={20} /> },
  { key: 'never_used', label: 'Nunca usadas', hint: 'Sin cliente y sin conexiones', tone: 'gray', icon: <WifiOff size={20} /> },
  { key: 'review', label: 'Por revisar', hint: 'Podrían ser de varios', tone: 'purple', icon: <CircleHelp size={20} /> },
  { key: 'missing', label: 'Clientes sin cuenta', hint: 'Están solo en WispHub', tone: 'blue', icon: <UserPlus size={20} /> },
];

const COMO: Record<string, string> = { linked: 'Ya vinculada', document: 'Por cédula', code: 'Por su número', ip: 'Por IP' };

function bajarCsv(nombre: string, filas: (string | number | null)[][]) {
  // «;» y la marca UTF-8 para que Excel en español lo abra bien.
  const url = URL.createObjectURL(new Blob([`﻿${filas.map((f) => f.map(csvCell).join(';')).join('\r\n')}`], { type: 'text/csv;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = `${nombre}-${stamp()}.csv`;
  a.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function CompareTab({ overview, onGoToConnection, onChanged }: { overview: BillingOverview; onGoToConnection: () => void; onChanged: () => void }) {
  const toast = useToast();
  const confirm = useConfirm();
  const [r, setR] = useState<CompareResult | null>(null);
  const [vista, setVista] = useState<Vista>('ok');
  const [texto, setTexto] = useState('');
  const [elegidas, setElegidas] = useState<Set<number>>(new Set());
  const [pagina, setPagina] = useState(1);
  const [porPagina, setPorPagina] = useState(50);
  const [ocupado, setOcupado] = useState(false);

  const t = texto.trim().toLowerCase();
  const filas = useMemo(
    () =>
      (r?.items ?? []).filter(
        (i) => i.group === vista && (!t || [i.username, i.full_name, i.ip, i.client?.name, i.client?.document_id, i.client?.ip].some((v) => v?.toLowerCase().includes(t))),
      ),
    [r, vista, t],
  );
  const faltan = useMemo(() => (r?.missing ?? []).filter((c) => !t || [c.name, c.document_id, c.ip, c.external_id].some((v) => v?.toLowerCase().includes(t))), [r, t]);

  const ver = (v: Vista) => {
    setVista(v);
    setPagina(1);
    setElegidas(new Set());
  };

  const comparar = async () => {
    setOcupado(true);
    try {
      setR(await api.billing.compare());
      setElegidas(new Set());
      onChanged();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setOcupado(false);
    }
  };

  if (!overview.config.api_key_set) {
    return (
      <EmptyState
        icon={<GitCompareArrows size={28} />}
        title="Primero conecte WispHub"
        description="Pegue la API Key de WispHub en la pestaña «Conexión». Comparar no corta ni cambia a nadie."
        action={
          <button type="button" className="btn btn-primary" onClick={onGoToConnection}>
            Ir a Conexión
          </button>
        }
      />
    );
  }
  if (!r) {
    return (
      <EmptyState
        icon={<GitCompareArrows size={28} />}
        title="¿De quién es cada cuenta y cuáles sobran?"
        description="Se traen los clientes de WispHub y se comparan con las cuentas del panel por cédula, por su número y por la IP desde la que se conectan. Solo mira: no corta ni borra nada."
        action={
          <button type="button" className="btn btn-primary" disabled={ocupado} onClick={() => void comparar()}>
            {ocupado ? <Spinner size={14} /> : <GitCompareArrows size={16} />} {ocupado ? 'Comparando…' : 'Comparar ahora'}
          </button>
        }
      />
    );
  }

  const marcadas = r.items.filter((i) => elegidas.has(i.user_id));
  const unibles = marcadas.filter((i) => i.client && !i.linked);

  const unir = async () => {
    const ok = await confirm({
      title: 'Unir con WispHub',
      message: (
        <>
          Se unirán <strong>{formatNumber(unibles.length)}</strong> cuentas con su cliente de WispHub y se completarán los datos que falten (nombre,
          cédula, teléfono). No se cambia lo que ya esté escrito.
          {overview.cut_mode !== 'manual' && ' Desde la próxima sincronización, WispHub podrá cortarlas y reactivarlas.'}
        </>
      ),
      confirmText: 'Unir',
    });
    if (!ok) return;
    setOcupado(true);
    try {
      const x = await api.billing.compareLink(unibles.map((i) => ({ user_id: i.user_id, external_id: i.client?.external_id ?? '' })));
      const extras = [x.named ? `${formatNumber(x.named)} repetidas con el nombre puesto` : '', x.skipped ? `${formatNumber(x.skipped)} sin cambios` : ''].filter(Boolean);
      toast.success([`${formatNumber(x.linked)} unidas`, ...extras].join(', '));
      await comparar();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setOcupado(false);
    }
  };

  const deshabilitar = async () => {
    const ok = await confirm({
      title: 'Deshabilitar cuentas',
      message: (
        <>
          <strong>{formatNumber(marcadas.length)}</strong> cuentas dejarán de funcionar. No se borran: se pueden habilitar otra vez en Clientes si
          alguien llama.
        </>
      ),
      confirmText: 'Deshabilitar',
      danger: true,
    });
    if (!ok) return;
    setOcupado(true);
    try {
      const x = await api.users.bulk({ action: 'disable', ids: marcadas.map((i) => i.user_id) });
      toast.success(`${formatNumber(x.affected)} cuentas deshabilitadas${x.skipped ? `; ${formatNumber(x.skipped)} las maneja WispHub` : ''}`);
      await comparar();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setOcupado(false);
    }
  };

  const exportar = () => {
    if (vista === 'missing') {
      bajarCsv('clientes-sin-cuenta', [['Cliente', 'Cédula', 'Estado', 'Plan', 'IP', 'Servicio'], ...faltan.map((c) => [c.name, c.document_id, c.status, c.plan, c.ip, c.external_id])]);
      return;
    }
    const grupo = GRUPOS.find((x) => x.key === vista)?.label ?? vista;
    bajarCsv(`cuentas-${grupo.toLowerCase().replace(/[^a-zñáéíóú]+/g, '-')}`, [
      ['Cuenta', 'Nombre en el panel', 'Última conexión', 'IP', 'Cliente en WispHub', 'Cédula', 'Estado en WispHub', 'Cómo se reconoció', 'Nota'],
      ...filas.map((i) => [
        i.username, i.full_name, i.last_seen_at ? formatDateTime(i.last_seen_at) : 'Nunca', i.ip, i.client?.name ?? '', i.client?.document_id ?? '',
        i.client?.status ?? '', i.method ? COMO[i.method] : '', i.note,
      ]),
    ]);
  };

  const columnas: Column<CompareItem>[] = [
    {
      key: 'account',
      header: 'Cuenta del panel',
      render: (i) => (
        <div className="cell-main">
          <span className="row-inline">
            <Link className="link strong" to={`/clientes/${i.user_id}`}>
              {i.username}
            </Link>
            {i.status !== 'active' && <StatusBadge status={i.status} />}
          </span>
          {i.full_name && <span className="muted text-xs">{i.full_name}</span>}
        </div>
      ),
    },
    {
      key: 'seen',
      header: 'Última conexión',
      render: (i) => (
        <div className="cell-main">
          <span className={i.last_seen_at ? '' : 'muted'}>{timeAgo(i.last_seen_at)}</span>
          {i.ip && <span className="muted text-xs mono">{i.ip}</span>}
        </div>
      ),
    },
    {
      key: 'client',
      header: 'Cliente en WispHub',
      render: (i) =>
        i.client ? (
          <div className="cell-main">
            <span className="row-inline">
              <span className="strong">{i.client.name || i.client.external_id}</span>
              <ExternalStatusBadge status={i.client.status} mapped={i.client.status_mapped} />
            </span>
            <span className="muted text-xs">{[i.client.document_id, i.client.plan, i.note].filter(Boolean).join(' · ')}</span>
          </div>
        ) : (
          <span className="muted">{i.note || '—'}</span>
        ),
    },
    {
      key: 'method',
      header: 'Cómo se reconoció',
      hideOnMobile: true,
      render: (i) => (i.method ? <Badge tone={i.linked ? 'green' : 'blue'}>{COMO[i.method]}</Badge> : <span className="muted">—</span>),
    },
  ];
  const columnasFaltan: Column<CompareClient>[] = [
    {
      key: 'name',
      header: 'Cliente en WispHub',
      render: (c) => (
        <div className="cell-main">
          <span className="strong">{c.name || c.external_id}</span>
          <span className="muted text-xs">{[c.document_id, `servicio ${c.external_id}`].filter(Boolean).join(' · ')}</span>
        </div>
      ),
    },
    { key: 'status', header: 'Estado', render: (c) => <ExternalStatusBadge status={c.status} mapped={c.status_mapped} /> },
    { key: 'plan', header: 'Plan', hideOnMobile: true, render: (c) => c.plan || '—' },
    { key: 'ip', header: 'IP', render: (c) => <span className="mono">{c.ip || '—'}</span> },
  ];
  const desde = (pagina - 1) * porPagina;
  const paginacion = (total: number) => ({
    page: pagina,
    limit: porPagina,
    total,
    onPageChange: setPagina,
    onLimitChange: (n: number) => {
      setPorPagina(n);
      setPagina(1);
    },
  });

  return (
    <>
      <div className="row row-between">
        <p className="muted text-sm no-margin">
          {formatNumber(r.accounts)} cuentas en el panel y {formatNumber(r.clients_active)} clientes vigentes en WispHub · comparado {timeAgo(r.compared_at)}
          {r.username_field && <> · el número de cuenta está en el dato «{r.username_field.field}» de WispHub</>}
        </p>
        <button type="button" className="btn btn-secondary btn-sm" disabled={ocupado} onClick={() => void comparar()}>
          {ocupado ? <Spinner size={14} /> : <GitCompareArrows size={14} />} Comparar de nuevo
        </button>
      </div>

      <div className="stat-grid stat-grid-compact compare-grid mt">
        {GRUPOS.map((x) => (
          <StatCard
            key={x.key}
            label={x.label}
            hint={x.hint}
            tone={x.tone}
            icon={x.icon}
            active={vista === x.key}
            value={formatNumber(x.key === 'missing' ? r.missing.length : r.summary[x.key])}
            onClick={() => ver(x.key)}
          />
        ))}
      </div>

      {r.clients_with_ip === 0 && (
        <Alert tone="amber" title="WispHub no envió las IP">
          Sin ellas solo se puede comparar por cédula y por el número de la cuenta.
        </Alert>
      )}
      {vista === 'never_used' && (
        <Alert tone="amber" title="No las borre todavía">
          Nunca se han conectado a este panel, pero algunas pueden ser de clientes que siguen entrando por el servidor anterior. Deshabilite solo las
          que reconozca, o espere unas semanas y compare de nuevo.
        </Alert>
      )}
      {vista === 'no_client' && (
        <Alert tone="blue">Alguien las está usando. Busque la IP en su red para saber qué casa es antes de deshabilitarlas.</Alert>
      )}

      <div className="toolbar mt">
        <div className="input-icon toolbar-search">
          <Search size={16} />
          <input
            className="input"
            placeholder="Buscar por cuenta, nombre, cédula o IP…"
            value={texto}
            onChange={(e) => {
              setTexto(e.target.value);
              setPagina(1);
            }}
          />
        </div>
        <button type="button" className="btn btn-secondary" onClick={exportar}>
          <Download size={16} /> Descargar esta lista
        </button>
      </div>

      {vista === 'missing' ? (
        <DataTable<CompareClient, string>
          columns={columnasFaltan}
          rows={faltan.slice(desde, desde + porPagina)}
          rowKey={(c) => c.external_id}
          emptyTitle="Todos los clientes de WispHub tienen cuenta"
          pagination={paginacion(faltan.length)}
        />
      ) : (
        <>
          <BulkBar count={elegidas.size} onClear={() => setElegidas(new Set())}>
            {elegidas.size < filas.length && (
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => setElegidas(new Set(filas.map((i) => i.user_id)))}>
                Elegir las {formatNumber(filas.length)}
              </button>
            )}
            {unibles.length > 0 && (
              <button type="button" className="btn btn-primary btn-sm" disabled={ocupado} onClick={() => void unir()}>
                <Link2 size={14} /> Unir con WispHub ({formatNumber(unibles.length)})
              </button>
            )}
            {vista !== 'ok' && (
              <button type="button" className="btn btn-danger-ghost btn-sm" disabled={ocupado} onClick={() => void deshabilitar()}>
                <PowerOff size={14} /> Deshabilitar
              </button>
            )}
          </BulkBar>
          <DataTable<CompareItem>
            columns={columnas}
            rows={filas.slice(desde, desde + porPagina)}
            rowKey={(i) => i.user_id}
            selectable
            selected={elegidas}
            onSelectedChange={setElegidas}
            emptyTitle="Ninguna cuenta en este grupo"
            pagination={paginacion(filas.length)}
          />
        </>
      )}
    </>
  );
}
