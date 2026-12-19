import { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api, formatDateTime } from '../services/api.js';

function ClaimTable({ title, claims, onWithdraw, reasons, setReasons }) {
  return (
    <>
      <h2>{title}</h2>
      {claims.length === 0 && <p>None.</p>}
      {claims.length > 0 && (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Position</th><th>Entry ID</th><th>Team / Entrant</th><th>Captain</th>
                <th>Roster</th><th>Division</th><th>Status</th><th>Submitted</th>
                <th>Confirmed</th><th>Withdrawal Reason</th>
                <th>Blocking Members</th><th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {claims.map((claim) => (
                <tr key={claim.id}>
                  <td>{claim.position || '—'}</td>
                  <td>{claim.id}</td>
                  <td>{claim.teamName || claim.roster[0]?.name}</td>
                  <td>{claim.captain.name}</td>
                  <td>{claim.roster.map((member) => member.name).join(', ')}</td>
                  <td>{claim.division}</td>
                  <td>Status: {claim.status}</td>
                  <td>{formatDateTime(claim.submittedAt)}</td>
                  <td>{claim.confirmedAt ? formatDateTime(claim.confirmedAt) : '—'}</td>
                  <td>{claim.withdrawReason || '—'}</td>
                  <td>{claim.blockingMembers.map((member) => `${member.name} (${member.confirmed} of ${member.limit} confirmed)`).join(', ') || '—'}</td>
                  <td>
                    {(claim.status === 'confirmed' || claim.status === 'waiting') && (
                      <div>
                        <input
                          aria-label="Withdrawal reason"
                          placeholder="Reason (required)"
                          value={reasons[claim.id] || ''}
                          onChange={(e) => setReasons({ ...reasons, [claim.id]: e.target.value })}
                        />
                        <button type="button" onClick={() => onWithdraw(claim)}>Withdraw</button>
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}

export default function OrganizerClaims() {
  const { code } = useParams();
  const [data, setData] = useState(null);
  const [reasons, setReasons] = useState({});
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  const load = useCallback(() => {
    api(`/organizer/events/${code}/claims`).then(setData).catch((err) => setError(err.message));
  }, [code]);
  useEffect(load, [load]);

  async function withdraw(claim) {
    setError('');
    setSuccess('');
    try {
      await api(`/organizer/events/${code}/entries/${claim.id}/withdraw`, {
        method: 'POST', body: { reason: reasons[claim.id] || '' },
      });
      setSuccess('Entry withdrawn.');
      load();
    } catch (err) {
      setError(err.message);
    }
  }

  return (
    <main className="page">
      <h1>Event Claims</h1>
      {error && <p className="error">{error}</p>}
      {success && <p className="success">{success}</p>}
      {data && (
        <>
          <p>
            <Link to={`/events/${data.event.code}`}>{data.event.code}</Link> — {data.event.title}
            {' '}({data.event.format}, {data.event.state})
          </p>
          {data.festival && <p>Current Festival Time: {formatDateTime(data.festival.clock)}</p>}
          <div className="counts">
            <div className="count-card"><strong>{data.capacity}</strong>Capacity</div>
            <div className="count-card"><strong>{data.occupancy}</strong>Occupancy</div>
            <div className="count-card"><strong>{data.vacancies}</strong>Vacancies</div>
            <div className="count-card"><strong>{data.queueSize}</strong>Queue Size</div>
          </div>
          <ClaimTable title="Waiting List (Priority Order)" claims={data.waiting} onWithdraw={withdraw} reasons={reasons} setReasons={setReasons} />
          <ClaimTable title="Confirmed Entries" claims={data.confirmed} onWithdraw={withdraw} reasons={reasons} setReasons={setReasons} />
          <ClaimTable title="Withdrawn and Expired Entries" claims={data.history} onWithdraw={withdraw} reasons={reasons} setReasons={setReasons} />
        </>
      )}
    </main>
  );
}
