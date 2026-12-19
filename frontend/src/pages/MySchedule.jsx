import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, formatDateTime } from '../services/api.js';
import { allocationLabel } from '../components/ProgramBits.jsx';
import { eventImage } from '../components/EventCard.jsx';

function ScheduleSection({ title, items, emptyText }) {
  return (
    <>
      <h2>{title}</h2>
      {items.length === 0 && <p>{emptyText}</p>}
      <div className="grid">
        {items.map((item) => (
          <article className="card" key={item.entry.id}>
            <Link to={`/events/${item.event.code}`}>
              <img className="card-image" src={eventImage(item.event)} alt={item.event.title} loading="lazy" />
            </Link>
            <div className="card-head">
              <span className="code">{item.event.code}</span>
              <span className="badge">Status: {item.entry.status}</span>
            </div>
            <h3><Link to={`/events/${item.event.code}`}>{item.event.title}</Link></h3>
            <p>Format: {item.event.format}{item.entry.teamName ? ` · Team: ${item.entry.teamName}` : ''}</p>
            <p>Session: {item.allocation ? allocationLabel(item.allocation) : 'Unscheduled'}</p>
            <p>Remaining Places: {item.event.remainingPlaces}</p>
            <div className="actions">
              <Link className="button secondary" to={`/events/${item.event.code}`}>Event Details</Link>
              <Link className="button secondary" to={`/my-statements?entryId=${item.entry.id}`}>Statement</Link>
            </div>
          </article>
        ))}
      </div>
    </>
  );
}

export default function MySchedule() {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');

  useEffect(() => {
    api('/participant/schedule').then(setData).catch((err) => setError(err.message));
  }, []);

  return (
    <main className="page">
      <h1>My Schedule</h1>
      {error && <p className="error">{error}</p>}
      {data?.festival && <p>Current Festival Time: {formatDateTime(data.festival.clock)}</p>}
      {!data && !error && <p>Loading…</p>}
      {data && (
        <>
          <ScheduleSection
            title="Confirmed Sessions"
            items={data.confirmedSessions || []}
            emptyText="No confirmed sessions have been scheduled yet."
          />
          <ScheduleSection
            title="Unscheduled Commitments"
            items={data.unscheduledCommitments || data.unscheduled || []}
            emptyText="No confirmed entries are awaiting allocation."
          />
          <ScheduleSection
            title="Waiting List"
            items={data.waitingEntries || data.waiting || []}
            emptyText="You are not on any waiting list."
          />
        </>
      )}
    </main>
  );
}
