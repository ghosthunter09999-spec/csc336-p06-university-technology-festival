import { useEffect, useState } from 'react';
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
      <h2>Open Events</h2>
      {data && data.openEvents.length === 0 && <p>No events are currently open.</p>}
      <div className="grid">
        {data?.openEvents.map((event) => <EventCard key={event.code} event={event} />)}
      </div>
    </main>
  );
}
