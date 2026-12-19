import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, formatDateTime } from '../services/api.js';
import EventCard from '../components/EventCard.jsx';

export default function ParticipantDashboard() {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');

  useEffect(() => {
    api('/participant/dashboard').then(setData).catch((err) => setError(err.message));
  }, []);

  return (
    <main className="page">
      <h1>Participant Dashboard</h1>
      {error && <p className="error">{error}</p>}
      {data?.festival && <p>Current Festival Time: {formatDateTime(data.festival.clock)}</p>}
      {data?.allowance && (
        <p>
          Confirmed entries: {data.allowance.confirmed} of {data.allowance.limit} ·
          Remaining allowance: {data.allowance.remaining} ·
          Unread notices: {data.unreadNotices}
        </p>
      )}
      <div className="actions">
        <Link className="button" to="/my-entries">My Entries</Link>
        <Link className="button secondary" to="/my-teams">My Teams</Link>
        <Link className="button secondary" to="/my-schedule">My Schedule</Link>
        <Link className="button secondary" to="/my-statements">My Statements</Link>
        <Link className="button secondary" to="/my-results">My Results</Link>
        <Link className="button secondary" to="/notices">Notices</Link>
      </div>
      {data?.confirmations?.length > 0 && (
        <>
          <h2>My Confirmations</h2>
          <ul>
            {data.confirmations.map((entry) => (
              <li key={entry.id}>
                <Link to={`/events/${entry.eventCode}`}>{entry.eventCode}</Link>
                {entry.teamName ? ` — ${entry.teamName}` : ''} (confirmed)
              </li>
            ))}
          </ul>
        </>
      )}
      <h2>Open Events</h2>
      {data && data.openEvents.length === 0 && <p>No events are currently open.</p>}
      <div className="grid">
        {data?.openEvents.map((event) => <EventCard key={event.code} event={event} />)}
      </div>
    </main>
  );
}
