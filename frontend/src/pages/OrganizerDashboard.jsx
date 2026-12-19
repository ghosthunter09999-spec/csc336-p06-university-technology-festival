import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, formatDateTime } from '../services/api.js';

export default function OrganizerDashboard() {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');

  useEffect(() => {
    api('/organizer/dashboard').then(setData).catch((err) => setError(err.message));
  }, []);

  return (
    <main className="page">
      <h1>Organizer Dashboard</h1>
      {error && <p className="error">{error}</p>}
      {data?.festival && <p>Current Festival Time: {formatDateTime(data.festival.clock)}</p>}
      {data && (
        <div className="counts">
          {['Draft', 'Upcoming', 'Open', 'Closed', 'Cancelled'].map((state) => (
            <div className="count-card" key={state}>
              <strong>{data.counts[state]}</strong>
              {state} Events
            </div>
          ))}
        </div>
      )}
      <Link className="button" to="/manage-events">Manage Events</Link>
    </main>
  );
}
