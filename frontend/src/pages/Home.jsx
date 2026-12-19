import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, formatDate, formatDateTime } from '../services/api.js';
import EventCard from '../components/EventCard.jsx';

export default function Home() {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');

  useEffect(() => {
    api('/home').then(setData).catch((err) => setError(err.message));
  }, []);

  const festival = data?.festival;
  return (
    <main className="page">
      <h1>Home</h1>
      {error && <p className="error">{error}</p>}
      <section className="hero">
        <h2>{festival ? festival.title : 'University Technology Festival'}</h2>
        <div className="hero-meta">
          <p>Profile ID: P06</p>
          {festival && <p>Festival Dates: {festival.dates.map((d) => formatDate(d)).join(', ')}</p>}
          {festival && <p>Current Festival Time: {formatDateTime(festival.clock)}</p>}
          <p>Total Published Events: {data ? data.totalPublishedEvents : 0}</p>
        </div>
        <div className="actions">
          <Link className="button" to="/events">Browse Events</Link>
          <Link className="button secondary" to="/register">Register</Link>
          <Link className="button secondary" to="/sign-in">Sign In</Link>
        </div>
      </section>
      <h2>Next Registration Deadlines</h2>
      {data && data.nextDeadlines.length === 0 && <p>No upcoming registration deadlines.</p>}
      <div className="grid">
        {data?.nextDeadlines.map((event) => <EventCard key={event.code} event={event} />)}
      </div>
    </main>
  );
}
