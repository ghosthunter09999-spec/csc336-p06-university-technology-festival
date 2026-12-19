import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, formatDateTime } from '../services/api.js';

function JsonCell({ value }) {
  if (value === null || value === undefined) return <>—</>;
  return <pre className="json">{JSON.stringify(value, null, 2)}</pre>;
}

export default function AdminAudit() {
  const [eventCode, setEventCode] = useState('');
  const [action, setAction] = useState('');
  const [data, setData] = useState(null);
  const [error, setError] = useState('');

  useEffect(() => {
    const params = new URLSearchParams();
    if (eventCode.trim()) params.set('eventCode', eventCode.trim());
    if (action) params.set('action', action);
    api(`/admin/audit?${params}`)
      .then((result) => { setData(result); setError(''); })
      .catch((err) => setError(err.message));
  }, [eventCode, action]);

  const entries = data?.audit || data?.entries || [];

  return (
    <main className="page">
      <h1>Audit</h1>
      {error && <p className="error">{error}</p>}
      {data?.festival && <p>Current Festival Time: {formatDateTime(data.festival.clock)}</p>}
      <p>Audit trace for allocations, payments, cancellations, rulings, refunds, attendance,
        publication and appeals. Automated actions are recorded as System.</p>

      <div className="filters">
        <div className="field">
          <label htmlFor="auditEventCode">Event Code</label>
          <input
            id="auditEventCode" value={eventCode}
            onChange={(e) => setEventCode(e.target.value)} placeholder="Event code"
          />
        </div>
        <div className="field">
          <label htmlFor="auditAction">Action</label>
          <select id="auditAction" value={action} onChange={(e) => setAction(e.target.value)}>
            <option value="">All Actions</option>
            {(data?.actions || []).map((item) => (
              <option key={item} value={item}>{item}</option>
            ))}
          </select>
        </div>
        <button
          type="button" className="secondary"
          onClick={() => { setEventCode(''); setAction(''); }}
        >
          Clear Filters
        </button>
      </div>

      {!data && !error && <p>Loading…</p>}
      {data && entries.length === 0 && <p>No audit entries match these filters.</p>}
      {entries.length > 0 && (
        <div className="table-wrap">
          <table>
            <thead>
              <tr><th>Festival Time</th><th>Event</th><th>Action</th><th>Actor</th><th>Before</th><th>After</th></tr>
            </thead>
            <tbody>
              {entries.map((entry) => (
                <tr key={entry.id}>
                  <td>{formatDateTime(entry.at)}</td>
                  <td>{entry.eventCode
                    ? <Link to={`/events/${entry.eventCode}`}>{entry.eventCode}</Link>
                    : '—'}</td>
                  <td>{entry.action}</td>
                  <td>{entry.actor || 'System'}</td>
                  <td><JsonCell value={entry.before} /></td>
                  <td><JsonCell value={entry.after} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </main>
  );
}
