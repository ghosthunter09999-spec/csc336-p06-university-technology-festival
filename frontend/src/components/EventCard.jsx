import { Link } from 'react-router-dom';
import { formatDateTime } from '../services/api.js';

export default function EventCard({ event }) {
  return (
    <article className="card">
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
