import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, formatDateTime } from '../services/api.js';
import { money } from '../components/ProgramBits.jsx';

function Totals({ totals }) {
  if (!totals) return null;
  const counts = totals.entryCounts || totals.countsByStatus || {};
  return (
    <>
      <h2>Entry Counts by Status</h2>
      <div className="counts">
        {['confirmed', 'waiting', 'withdrawn', 'expired', 'total'].map((status) => (
          <div className="count-card" key={status}>
            <strong>{counts[status] ?? 0}</strong>
            {status}
          </div>
        ))}
      </div>
      <h2>Money</h2>
      <div className="counts">
        <div className="count-card"><strong>{money(totals.verifiedReceipts)}</strong>Verified Receipts</div>
        <div className="count-card"><strong>{money(totals.refundsPaid)}</strong>Refunds Paid</div>
        <div className="count-card"><strong>{money(totals.refundsOutstanding)}</strong>Refunds Outstanding</div>
        <div className="count-card"><strong>{money(totals.netCashRetained)}</strong>Net Cash Retained</div>
      </div>
    </>
  );
}

export default function AdminReports() {
  const [organizerId, setOrganizerId] = useState('');
  const [eventCode, setEventCode] = useState('');
  const [allEvents, setAllEvents] = useState([]);
  const [data, setData] = useState(null);
  const [error, setError] = useState('');

  useEffect(() => {
    const params = new URLSearchParams();
    if (organizerId) params.set('organizerId', organizerId);
    if (eventCode) params.set('eventCode', eventCode);
    api(`/admin/reports?${params}`)
      .then((result) => {
        setData(result);
        setError('');
        if (!organizerId && !eventCode) setAllEvents(result.events || []);
      })
      .catch((err) => setError(err.message));
  }, [organizerId, eventCode]);

  const eventOptions = allEvents.length > 0 ? allEvents : (data?.events || []);

  return (
    <main className="page">
      <h1>Reports</h1>
      {error && <p className="error">{error}</p>}
      {data?.festival && <p>Current Festival Time: {formatDateTime(data.festival.clock)}</p>}
      <p>Filter jointly by organizer and event. Counts are by entry status; money shows verified
        receipts, refunds paid and outstanding, and net cash retained.</p>

      <div className="filters">
        <div className="field">
          <label htmlFor="reportOrganizer">Organizer</label>
          <select id="reportOrganizer" value={organizerId} onChange={(e) => setOrganizerId(e.target.value)}>
            <option value="">All Organizers</option>
            {(data?.organizers || []).map((organizer) => (
              <option key={organizer.id} value={organizer.id}>
                {organizer.name} ({organizer.email})
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor="reportEvent">Event</label>
          <select id="reportEvent" value={eventCode} onChange={(e) => setEventCode(e.target.value)}>
            <option value="">All Events</option>
            {eventOptions.map((event) => (
              <option key={event.eventCode} value={event.eventCode}>
                {event.eventCode} — {event.title}
              </option>
            ))}
          </select>
        </div>
        <button
          type="button" className="secondary"
          onClick={() => { setOrganizerId(''); setEventCode(''); }}
        >
          Clear Filters
        </button>
      </div>

      {!data && !error && <p>Loading…</p>}
      {data && <Totals totals={data.totals || data} />}

      {data && (
        <>
          <h2>Per-Event Breakdown</h2>
          {(data.events || []).length === 0 && <p>No events match these filters.</p>}
          {(data.events || []).length > 0 && (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Event</th><th>Organizer</th><th>Confirmed</th><th>Waiting</th>
                    <th>Withdrawn</th><th>Expired</th><th>Verified Receipts</th>
                    <th>Refunds Paid</th><th>Refunds Outstanding</th><th>Net Cash Retained</th>
                  </tr>
                </thead>
                <tbody>
                  {data.events.map((event) => {
                    const counts = event.entryCounts || event.countsByStatus || {};
                    return (
                      <tr key={event.eventCode}>
                        <td>
                          <Link to={`/events/${event.eventCode}`}>{event.eventCode}</Link>
                          {' '}— {event.title}{event.cancelled ? ' (cancelled)' : ''}
                        </td>
                        <td>{event.organizerName}</td>
                        <td>{counts.confirmed ?? 0}</td>
                        <td>{counts.waiting ?? 0}</td>
                        <td>{counts.withdrawn ?? 0}</td>
                        <td>{counts.expired ?? 0}</td>
                        <td>{money(event.verifiedReceipts)}</td>
                        <td>{money(event.refundsPaid)}</td>
                        <td>{money(event.refundsOutstanding)}</td>
                        <td>{money(event.netCashRetained)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </main>
  );
}
