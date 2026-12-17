import { useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { api, formatDateTime } from '../services/api.js';
import { eventImage } from '../components/EventCard.jsx';

export default function EventDetails() {
  const { code } = useParams();
  const [event, setEvent] = useState(null);
  const [error, setError] = useState('');

  useEffect(() => {
    api(`/events/${code}`)
      .then((data) => setEvent(data.event))
      .catch((err) => setError(err.message));
  }, [code]);

  return (
    <main className="page">
      <h1>Event Details</h1>
      {error && <p className="error">{error}</p>}
      {!event && !error && <p>Loading…</p>}
      {event && (
        <>
        <img className="details-image" src={eventImage(event)} alt={event.title} />
        <dl className="details">
          <dt>Code</dt><dd>{event.code}</dd>
          <dt>Title</dt><dd>{event.title}</dd>
          <dt>Description</dt><dd>{event.description}</dd>
          <dt>Format</dt><dd>{event.format}</dd>
          <dt>Capacity</dt><dd>{event.capacity}</dd>
          <dt>Entry Fee</dt><dd>PKR {event.fee}</dd>
          <dt>Opening</dt><dd>{formatDateTime(event.opening)}</dd>
          <dt>Closing</dt><dd>{formatDateTime(event.closing)}</dd>
          <dt>Organizer</dt><dd>{event.organizerName}</dd>
          <dt>Registration State</dt><dd>{event.state}</dd>
        </dl>
        </>
      )}
    </main>
  );
}
