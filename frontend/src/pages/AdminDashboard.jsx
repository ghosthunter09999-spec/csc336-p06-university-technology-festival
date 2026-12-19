import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, formatDate, formatDateTime, toPktInputValue } from '../services/api.js';

export default function AdminDashboard() {
  const [data, setData] = useState(null);
  const [title, setTitle] = useState('');
  const [firstDate, setFirstDate] = useState('');
  const [initialClock, setInitialClock] = useState('');
  const [advanceTo, setAdvanceTo] = useState('');
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [busy, setBusy] = useState('');
  const [cancelReasons, setCancelReasons] = useState({});

  const load = useCallback(async () => {
    try {
      const result = await api('/admin/dashboard');
      setData(result);
      if (result.festival) {
        setTitle(result.festival.title);
        setFirstDate(result.festival.firstDate);
        setAdvanceTo(toPktInputValue(result.festival.clock));
      }
    } catch (err) {
      setError(err.message);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  async function handleConfigure(e) {
    e.preventDefault();
    if (busy) return;
    setBusy('configure');
    setError('');
    setSuccess('');
    const body = { title, firstDate };
    if (!data?.festival) body.clock = initialClock;
    try {
      await api('/admin/festival', { method: 'PUT', body });
      setSuccess('Festival configuration saved.');
      await load();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy('');
    }
  }

  async function handleCancelEvent(event) {
    if (busy) return;
    const reason = (cancelReasons[event.code] || '').trim();
    if (!reason) {
      setError(`A cancellation reason is required for ${event.code}.`);
      return;
    }
    if (!window.confirm(`Cancel event ${event.code}? This cannot be reopened.`)) return;
    setBusy(`cancel-${event.code}`);
    setError('');
    setSuccess('');
    try {
      await api(`/admin/events/${event.code}/cancel`, { method: 'POST', body: { reason } });
      setSuccess(`Event ${event.code} cancelled. Verified payments are fully refundable.`);
      await load();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy('');
    }
  }

  async function handleAdvanceClock(e) {
    e.preventDefault();
    if (busy) return;
    setBusy('advance-clock');
    setError('');
    setSuccess('');
    try {
      await api('/admin/advance-clock', { method: 'POST', body: { clock: advanceTo } });
      setSuccess('Festival clock advanced.');
      await load();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy('');
    }
  }

  const festival = data?.festival;
  return (
    <main className="page">
      <h1>Admin Dashboard</h1>
      {error && <p className="error">{error}</p>}
      {success && <p className="success">{success}</p>}
      {festival && (
        <>
          <p>Current Festival Time: {formatDateTime(festival.clock)}</p>
          <p>Festival Dates: {formatDate(festival.dates[0])} to {formatDate(festival.dates[2])}
            {festival.datesLocked ? ' (dates locked)' : ''}</p>
        </>
      )}

      {data && (
        <>
          <h2>Account Totals by Role</h2>
          <div className="counts">
            {['participant', 'organizer', 'admin', 'judge'].map((role) => (
              <div className="count-card" key={role}>
                <strong>{data.accountTotals[role]}</strong>
                {role}
              </div>
            ))}
          </div>
          <h2>Event Totals by State</h2>
          <div className="counts">
            {['Draft', 'Upcoming', 'Open', 'Closed', 'Cancelled'].map((state) => (
              <div className="count-card" key={state}>
                <strong>{data.eventTotals[state]}</strong>
                {state} Events
              </div>
            ))}
          </div>
        </>
      )}

      <div className="actions" style={{ marginBottom: '1.5rem' }}>
        <Link className="button" to="/users">Users</Link>
        <Link className="button secondary" to="/admin/venues">Venues</Link>
        <Link className="button secondary" to="/admin/payments">Payments</Link>
        <Link className="button secondary" to="/admin/reports">Reports</Link>
        <Link className="button secondary" to="/admin/audit">Audit</Link>
        <Link className="button secondary" to="/admin/appeals">Appeals</Link>
      </div>

      {data?.events && (
        <>
          <h2>All Events</h2>
          {data.events.length === 0 && <p>No events yet.</p>}
          <div className="table-wrap" style={{ marginBottom: '1.5rem' }}>
            <table>
              <thead><tr><th>Code</th><th>Title</th><th>Format</th><th>State</th><th>Organizer</th><th>Cancel Event</th></tr></thead>
              <tbody>
                {data.events.map((event) => (
                  <tr key={event.code}>
                    <td><Link to={`/events/${event.code}`}>{event.code}</Link></td>
                    <td>{event.title}</td>
                    <td>{event.format}</td>
                    <td>{event.state}</td>
                    <td>{event.organizerName}</td>
                    <td>
                      {event.cancelled || event.state === 'Cancelled' ? (
                        <span>Cancelled{event.cancellationReason ? `: ${event.cancellationReason}` : ''}</span>
                      ) : event.status === 'published' ? (
                        <div>
                          <div className="field">
                            <label htmlFor={`cancel-reason-${event.code}`}>Cancellation Reason</label>
                            <input
                              id={`cancel-reason-${event.code}`}
                              value={cancelReasons[event.code] || ''}
                              onChange={(e) => setCancelReasons({
                                ...cancelReasons, [event.code]: e.target.value,
                              })}
                              placeholder="Required to cancel"
                            />
                          </div>
                          <button
                            type="button" className="danger" disabled={Boolean(busy)}
                            onClick={() => handleCancelEvent(event)}
                          >
                            {busy === `cancel-${event.code}` ? 'Cancelling…' : 'Cancel Event'}
                          </button>
                        </div>
                      ) : <span>Publish before cancelling</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}

      <h2>Configure Festival</h2>
      <form className="form-card" onSubmit={handleConfigure} style={{ marginBottom: '1.5rem' }}>
        <div className="field">
          <label htmlFor="title">Festival Title</label>
          <input id="title" value={title} onChange={(e) => setTitle(e.target.value)} required />
        </div>
        <div className="field">
          <label htmlFor="firstDate">First Date</label>
          <input id="firstDate" type="date" value={firstDate} onChange={(e) => setFirstDate(e.target.value)} disabled={Boolean(festival?.datesLocked)} required />
        </div>
        {!festival && (
          <div className="field">
            <label htmlFor="initialClock">Initial Festival Clock</label>
            <input id="initialClock" type="datetime-local" step="60" value={initialClock} onChange={(e) => setInitialClock(e.target.value)} required />
          </div>
        )}
        <button type="submit">Save</button>
      </form>

      {festival && (
        <>
          <h2>Festival Clock</h2>
          <form className="form-card" onSubmit={handleAdvanceClock}>
            <div className="field">
              <label htmlFor="advanceTo">Date and Time</label>
              <input id="advanceTo" type="datetime-local" step="60" value={advanceTo} onChange={(e) => setAdvanceTo(e.target.value)} required />
            </div>
            <button type="submit" disabled={Boolean(busy)}>Advance Clock</button>
          </form>
        </>
      )}
    </main>
  );
}
