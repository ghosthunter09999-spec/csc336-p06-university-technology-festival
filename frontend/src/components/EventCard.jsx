import { Link } from 'react-router-dom';
import { formatDateTime } from '../services/api.js';

export function eventImage(event) {
  if (event.code === 'COMP102') return '/images/robotics.webp';
  if (event.format === 'Workshop') return '/images/workshop.webp';
  if (event.format === 'Competition') return '/images/coding.webp';
  return '/images/hero.webp';
}

export default function EventCard({ event }) {
  return (
    <article className="card">
      <Link to={`/events/${event.code}`}>
        <img className="card-image" src={eventImage(event)} alt={event.title} loading="lazy" />
      </Link>
      <div className="card-head">
        <span className="code">{event.code}</span>
        <span className={`badge badge-${event.state.toLowerCase()}`}>{event.state}</span>
      </div>
      <h3><Link to={`/events/${event.code}`}>{event.title}</Link></h3>
      <p>Format: {event.format}</p>
      <p>Entry Fee: PKR {event.fee}</p>
      <p>Closing: {formatDateTime(event.closing)}</p>
    </article>
  );
}
