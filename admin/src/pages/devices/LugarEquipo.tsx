import { Globe, House, MapPin, Network } from 'lucide-react';
import type { DeviceLocation } from '../../types';

/** Texto, color y explicación del lugar de un equipo. */
export function lugarDe(l: DeviceLocation) {
  const quien = l.client ? l.client.name || `cliente ${l.client.external_id}` : '';
  switch (l.kind) {
    case 'casa':
      return { texto: 'En la casa del cliente', tono: 'text-green', ayuda: 'Se conecta desde la IP que el cliente tiene en WispHub.' };
    case 'otra_casa':
      return {
        texto: `En la casa de ${quien}`,
        tono: 'text-red',
        ayuda: `Se conecta desde la IP de otro cliente${l.client?.username ? ` (cuenta ${l.client.username})` : ''}: se prestó, se vendió o se lo llevaron.`,
      };
    case 'por_unir':
      return {
        texto: `En la casa de ${quien}`,
        tono: 'text-amber',
        ayuda: 'Su dueño no está unido a WispHub, así que no se puede saber si esa es su casa. Únalo en Comparar cuentas.',
      };
    case 'red':
      return { texto: 'En su red, casa sin identificar', tono: 'muted', ayuda: 'Esa IP no aparece en WispHub.' };
    default:
      return { texto: 'Fuera de su red', tono: 'text-amber', ayuda: 'Se conecta por internet de otra empresa.' };
  }
}

/** Dónde está el equipo según la red desde la que se conecta (los TV box no tienen GPS). */
export function LugarEquipo({ location, links = false }: { location: DeviceLocation | null; links?: boolean }) {
  if (!location) return <span className="muted">—</span>;
  const l = lugarDe(location);
  const Icono = location.kind === 'fuera' ? Globe : location.kind === 'red' ? Network : House;
  return (
    <span className="lugar-equipo" title={l.ayuda}>
      <span className={l.tono}>
        <Icono size={13} /> {l.texto}
      </span>
      {links && location.coords && (
        <a className="link" href={`https://www.google.com/maps?q=${location.coords.lat},${location.coords.lng}`} target="_blank" rel="noreferrer">
          <MapPin size={13} /> Ver en el mapa
        </a>
      )}
      {links && location.kind === 'fuera' && (
        <a className="link" href={`https://ipinfo.io/${encodeURIComponent(location.ip)}`} target="_blank" rel="noreferrer">
          Ver empresa y ciudad
        </a>
      )}
    </span>
  );
}
