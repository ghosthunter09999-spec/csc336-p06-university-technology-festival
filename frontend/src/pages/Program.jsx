import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, formatDate, formatDateTime } from '../services/api.js';
import { allocationLabel } from '../components/ProgramBits.jsx';
import { eventImage } from '../components/EventCard.jsx';

function ProgramCard({ event }) {
  return (
    <article className="card">
      <Link to={`/events/${event.code}`}>
        <img className="card-image" src={eventImage(event)} alt={event.title} loading="lazy" />
      </Link>
      <div className="card-head">
        <span className="code">{event.code}</span>
        <span className={`badge badge-${event.state.toLowerCase()}`}>State: {event.state}</span>
      </div>
      <h3><Link to={`/events/${event.code}`}>{event.title}</Link></h3>
      <p>Format: {event.format}</p>
      <p>Session: {event.allocation ? allocationLabel(event.allocation) : 'Unscheduled'}</p>
      <p>Remaining Places: {event.remainingPlaces}</p>
      <p>Entry Fee: PKR {event.fee}</p>
      <div className="actions">
        <Link className="button secondary" to={`/events/${event.code}`}>Event Details</Link>
      </div>
    </article>
  );
}

export default function Program() {
  const [day, setDay] = useState('');
  const [venue, setVenue] = useState('');
  const [data, setData] = useState(null);
  const [cancellations, setCancellations] = useState([]);
  const [error, setError] = useState('');

  useEffect(() => {
    const params = new URLSearchParams();
    if (day) params.set('day', day);
    if (venue) params.set('venue', venue);
    api(`/program?${params}`)
      .then((result) => { setData(result); setError(''); })
      .catch((err) => setError(err.message));
  }, [day, venue]);

  useEffect(() => {
    api('/cancellations')
      .then((result) => setCancellations(result.cancellations || []))
      .catch(() => setCancellations([]));
  }, []);

  const scheduled = data?.scheduled || [];
  const unscheduled = data?.unscheduled || [];
  const filtering = Boolean(day || venue);

  return (
    <main className="page">
      <h1>Program</h1>
      {error && <p className="error">{error}</p>}
      {data?.festival && <p>Current Festival Time: {formatDateTime(data.festival.clock)}</p>}
      <p>Browse published sessions by festival day and venue. Sessions are listed in time order.
        Published events awaiting allocation are Unscheduled and can still be registered for.</p>

      <div className="filters">
        <div className="field">
          <label htmlFor="programDay">Festival Day</label>
          <select id="programDay" value={day} onChange={(e) => setDay(e.target.value)}>
            <option value="">All Festival Days</option>
            {(data?.days || []).map((d) => (
              <option key={d} value={d}>{formatDate(d)}</option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor="programVenue">Venue</label>
          <select id="programVenue" value={venue} onChange={(e) => setVenue(e.target.value)}>
            <option value="">All Venues</option>
            {(data?.venues || []).map((v) => (
              <option key={v.code} value={v.code}>{v.name} ({v.code}) — {v.seats} seats</option>
            ))}
          </select>
        </div>
        <button type="button" className="secondary" onClick={() => { setDay(''); setVenue(''); }}>
          Clear Filters
        </button>
      </div>

      {!data && !error && <p>Loading…</p>}
      {data && (
        <>
          <h2>Scheduled Sessions</h2>
          {scheduled.length === 0 && <p>No scheduled sessions match these filters.</p>}
          <div className="grid">
            {scheduled.map((event) => <ProgramCard key={event.code} event={event} />)}
          </div>

          <h2>Unscheduled</h2>
          {unscheduled.length === 0 && (
            <p>{filtering
              ? 'Unscheduled events have no day or venue yet, so they do not match a day/venue filter. Clear the filters to see them.'
              : 'No published events are awaiting allocation.'}</p>
          )}
          {unscheduled.length > 0 && (
            <p>These published events are still registrable while awaiting allocation.</p>
          )}
          <div className="grid">
            {unscheduled.map((event) => <ProgramCard key={event.code} event={event} />)}
          </div>
        </>
      )}

      {cancellations.length > 0 && (
        <>
          <h2>Cancelled Events</h2>
          <div className="grid">
            {cancellations.map((event) => (
              <article className="card" key={event.code}>
                <Link to={`/events/${event.code}`}>
                  <img className="card-image" src={eventImage(event)} alt={event.title} loading="lazy" />
                </Link>
                <div className="card-head">
                  <span className="code">{event.code}</span>
                  <span className="badge badge-cancelled">State: Cancelled</span>
                </div>
                <h3><Link to={`/events/${event.code}`}>{event.title}</Link></h3>
                <p>Cancelled: {formatDateTime(event.cancelledAt)}</p>
                {event.cancellationReason && <p>Reason: {event.cancellationReason}</p>}
                <div className="actions">
                  <Link className="button secondary" to={`/events/${event.code}`}>Event Details</Link>
                </div>
              </article>
            ))}
          </div>
        </>
      )}
    </main>
  );
}
