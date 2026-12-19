import { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api, formatDateTime } from '../services/api.js';
import { eventImage } from '../components/EventCard.jsx';
import { useAuth } from '../services/AuthContext.jsx';
import { allocationLabel } from '../components/ProgramBits.jsx';

export default function EventDetails() {
  const { code } = useParams();
  const { user } = useAuth();
  const [event, setEvent] = useState(null);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    api(`/events/${code}`)
      .then((data) => setEvent(data.event))
      .catch((err) => setError(err.message));
  }, [code]);
  useEffect(load, [load]);

  async function requestPlace() {
    if (busy) return;
    setBusy(true);
    setError('');
    setSuccess('');
    try {
      const data = await api(`/participant/events/${code}/enter`, { method: 'POST' });
      setSuccess(data.entry.status === 'confirmed'
        ? 'You are confirmed for this event.'
        : 'You are on the waiting list for this event.');
      load();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  const registration = event?.registration;
  const isParticipant = user?.role === 'participant';
  const hasActiveEntry = registration
    && (registration.myStatus === 'confirmed' || registration.myStatus === 'waiting');

  return (
    <main className="page">
      <h1>Event Details</h1>
      {error && <p className="error">{error}</p>}
      {success && <p className="success">{success}</p>}
      {!event && !error && <p>Loading…</p>}
      {event && (
        <>
        <img className="details-image" src={eventImage(event)} alt={event.title} />
        {event.cancelled && (
          <p className="error" role="alert">
            This event has been cancelled
            {event.cancellation?.cancelledAt ? ` on ${formatDateTime(event.cancellation.cancelledAt)}` : ''}
            {event.cancellation?.reason ? `. Reason: ${event.cancellation.reason}` : ''}
            {event.cancellation?.cancelledByName ? ` Cancelled by ${event.cancellation.cancelledByName}.` : ''}
            {' '}It cannot be reopened and nobody can be admitted to it.
          </p>
        )}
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
          {registration && <><dt>Occupancy</dt><dd>{registration.occupancy}</dd></>}
          {registration && <><dt>Vacancies</dt><dd>{registration.vacancies}</dd></>}
          {registration && <><dt>Queue Size</dt><dd>{registration.queueSize}</dd></>}
          <dt>Session</dt>
          <dd>{event.cancelled ? 'Cancelled' : event.allocation ? allocationLabel(event.allocation) : 'Unscheduled'}</dd>
          {event.allocation?.judges?.length > 0 && (
            <><dt>Judges</dt><dd>{event.allocation.judges.map((judge) => judge.name).join(', ')}</dd></>
          )}
          <dt>Remaining Places</dt><dd>{event.remainingPlaces ?? registration?.remainingPlaces ?? '—'}</dd>
          <dt>My Status</dt><dd>{registration?.myStatus || 'Not entered'}</dd>
        </dl>
        {isParticipant && !event.cancelled && event.state === 'Open' && event.format === 'Workshop' && !hasActiveEntry && (
          <div className="actions">
            <button type="button" onClick={requestPlace} disabled={busy}>
              {registration && registration.vacancies > 0 ? 'Request a Place' : 'Join Waiting List'}
            </button>
          </div>
        )}
        {isParticipant && !event.cancelled && event.state === 'Open' && event.format === 'Competition' && (
          <div className="actions">
            <Link className="button" to={`/my-teams?competition=${event.code}`}>Form or Enter a Team</Link>
          </div>
        )}
        {isParticipant && hasActiveEntry && (
          <div className="actions">
            <Link className="button secondary" to="/my-entries">My Entries</Link>
          </div>
        )}
        <div className="actions">
          <Link className="button secondary" to="/program">Program</Link>
          {event.format === 'Competition' && (
            <Link className="button secondary" to={`/results?code=${event.code}`}>Results</Link>
          )}
          {isParticipant && hasActiveEntry && (
            <Link className="button secondary" to="/my-schedule">My Schedule</Link>
          )}
        </div>
        {!user && !event.cancelled && event.state === 'Open' && (
          <div className="actions">
            <Link className="button" to="/sign-in">Sign In</Link>
            <Link className="button secondary" to="/register">Register</Link>
          </div>
        )}
        </>
      )}
    </main>
  );
}
