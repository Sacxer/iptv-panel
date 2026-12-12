import { useEffect, useState } from 'react';
import { RefreshCw, Share2 } from 'lucide-react';
import { api, errorMessage } from '../../api';
import { useToast } from '../../components/Toast';
import { Badge, Spinner } from '../../components/ui';
import type { MostWatched, RelayOverview } from '../../types';

/** Relés encendidos ahora mismo: quién los ve, cuánto entra de internet y cuánto se reparte. */
export function RelayCard() {
  const toast = useToast();
  const [datos, setDatos] = useState<RelayOverview | null>(null);
  const [top, setTop] = useState<MostWatched[]>([]);
  const [cargando, setCargando] = useState(true);
  const [repasando, setRepasando] = useState(false);

  const cargar = async () => {
    try {
      const [r, m] = await Promise.all([api.relay.overview(), api.relay.mostWatched({ days: 7, limit: 8 })]);
      setDatos(r);
      setTop(m);
    } catch {
      // Sin ruido: la tarjeta se refresca sola cada diez segundos.
    } finally {
      setCargando(false);
    }
  };

  useEffect(() => {
    void cargar();
    const t = setInterval(() => void cargar(), 10_000);
    return () => clearInterval(t);
  }, []);

  const repasar = async () => {
    setRepasando(true);
    try {
      await api.relay.refresh();
      await cargar();
      toast.success('Repaso hecho');
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setRepasando(false);
    }
  };

  if (cargando) return <div className="card"><Spinner /></div>;

  const t = datos?.totals;
  return (
    <section className="card">
      <h2 className="card-title">
        <Share2 size={18} /> Relé compartido ahora mismo
      </h2>
      {t && t.channels > 0 ? (
        <>
          <div className="stat-grid stat-grid-compact">
            <div className="stat-card">
              <div className="stat-body">
                <div className="stat-value">{t.channels}</div>
                <div className="stat-label">canales encendidos</div>
              </div>
            </div>
            <div className="stat-card">
              <div className="stat-body">
                <div className="stat-value">{t.viewers}</div>
                <div className="stat-label">viendo</div>
              </div>
            </div>
            <div className="stat-card">
              <div className="stat-body">
                <div className="stat-value">{t.in_mbps} Mbps</div>
                <div className="stat-label">entra de internet</div>
              </div>
            </div>
            <div className="stat-card">
              <div className="stat-body">
                <div className="stat-value">{t.out_mbps} Mbps</div>
                <div className="stat-label">se reparte</div>
              </div>
            </div>
            <div className="stat-card">
              <div className="stat-body">
                <div className="stat-value">{t.saved_mbps} Mbps</div>
                <div className="stat-label">ahorrados</div>
              </div>
            </div>
          </div>
          <div className="table-scroll">
            <table className="table">
              <thead>
                <tr>
                  <th>Canal</th>
                  <th>Viendo</th>
                  <th>Entra</th>
                  <th>Reparte</th>
                  <th>Encendido</th>
                </tr>
              </thead>
              <tbody>
                {datos!.relays.map((r) => (
                  <tr key={r.stream_id}>
                    <td>
                      {r.name}{' '}
                      {r.always_on && <Badge tone="green">siempre encendido{r.reason ? ` · ${r.reason}` : ''}</Badge>}
                      {!r.connected && <Badge tone="amber">reconectando</Badge>}
                    </td>
                    <td>{r.viewers}</td>
                    <td>{r.in_mbps} Mbps</td>
                    <td>{r.out_mbps} Mbps</td>
                    <td>{Math.floor(r.uptime_seconds / 60)} min</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      ) : (
        <p className="muted text-sm">
          Ningún canal se está repartiendo en este momento. Aparecen aquí cuando alguien pone un canal marcado
          como «Relé compartido», o cuando se mantienen encendidos solos.
        </p>
      )}

      {top.length > 0 && (
        <>
          <h3 className="section-subtitle">Los más vistos (7 días)</h3>
          <div className="table-scroll">
            <table className="table">
              <thead>
                <tr>
                  <th>Canal</th>
                  <th>Reproducciones</th>
                  <th>Entrega</th>
                </tr>
              </thead>
              <tbody>
                {top.map((m) => (
                  <tr key={m.stream_id}>
                    <td>
                      {m.name} {m.always_on && <Badge tone="green">siempre encendido</Badge>}
                    </td>
                    <td>{m.views}</td>
                    <td>
                      {m.delivery_mode === 'relay' ? (
                        <Badge tone="green">relé</Badge>
                      ) : (
                        <span className="muted text-xs">{m.delivery_mode ?? '—'} · no se puede mantener encendido</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}

      <button type="button" className="btn btn-secondary btn-sm" onClick={() => void repasar()} disabled={repasando}>
        <RefreshCw size={14} /> {repasando ? 'Repasando…' : 'Repasar ahora'}
      </button>
    </section>
  );
}
