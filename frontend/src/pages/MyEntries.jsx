import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, formatDateTime } from '../services/api.js';
import { useAuth } from '../services/AuthContext.jsx';

export default function MyEntries() {
  const { user } = useAuth();
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [busy, setBusy] = useState('');

  const load = useCallback(() => {
    api('/participant/entries').then(setData).catch((err) => setError(err.message));
  }, []);
  useEffect(load, [load]);

  async function withdraw(entry) {
    if (busy) return;
    setBusy(entry.id);
    setError('');
    setSuccess('');
    try {
      await api(`/participant/entries/${entry.id}/withdraw`, { method: 'POST' });
      setSuccess(`Entry for ${entry.eventCode} withdrawn.`);
      load();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy('');
    }
  }

  return (
    <main className="page">
      <h1>My Entries</h1>
      {error && <p className="error">{error}</p>}
      {success && <p className="success">{success}</p>}
      {data?.festival && <p>Current Festival Time: {formatDateTime(data.festival.clock)}</p>}
      {data && (
        <p>
          Confirmed entries: {data.allowance.confirmed} of {data.allowance.limit} ·
          Remaining allowance: {data.allowance.remaining}
        </p>
      )}
      {data && data.entries.length === 0 && (
        <p>No entries yet. <Link to="/events">Browse Events</Link> to request a place.</p>
      )}
      <div className="grid">
        {data?.entries.map((entry) => (
          <article className="card" key={entry.id}>
            <div className="card-head">
              <span className="code">{entry.eventCode}</span>
              <span className="badge">Status: {entry.status}</span>
            </div>
            <p>Entry ID: {entry.id}</p>
            <p>Format: {entry.format}{entry.teamName ? ` · Team: ${entry.teamName}` : ''}</p>
            <p>Captain: {entry.captain.name}</p>
            <p>Roster: {entry.roster.map((member) => member.name).join(', ')}</p>
            <p>Submitted: {formatDateTime(entry.submittedAt)}</p>
            {entry.confirmedAt && <p>Confirmed: {formatDateTime(entry.confirmedAt)}</p>}
            {entry.withdrawReason && <p>Withdrawal reason: {entry.withdrawReason}</p>}
            <div className="actions">
              <Link className="button secondary" to={`/events/${entry.eventCode}`}>Event Details</Link>
              {entry.confirmedAt && (
                <Link className="button secondary" to={`/my-statements?entryId=${entry.id}`}>Statement</Link>
              )}
              {entry.format === 'Competition' && entry.status === 'confirmed' && (
                <Link className="button secondary" to={`/my-results?code=${entry.eventCode}`}>My Results</Link>
              )}
              {(entry.status === 'confirmed' || entry.status === 'waiting')
                && entry.captain.id === user?.id && (
                <button type="button" disabled={Boolean(busy)} onClick={() => withdraw(entry)}>
                  {busy === entry.id ? 'Withdrawing…' : 'Withdraw'}
                </button>
              )}
            </div>
          </article>
        ))}
      </div>
    </main>
  );
}
