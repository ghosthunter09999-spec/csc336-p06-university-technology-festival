import { useCallback, useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api, formatDateTime } from '../services/api.js';

export default function MyTeams() {
  const [searchParams] = useSearchParams();
  const preselected = searchParams.get('competition') || '';
  const [teams, setTeams] = useState([]);
  const [invitations, setInvitations] = useState({ received: [], sent: [] });
  const [competitions, setCompetitions] = useState([]);
  const [festival, setFestival] = useState(null);
  const [form, setForm] = useState({ eventCode: preselected, name: '' });
  const [inviteEmails, setInviteEmails] = useState({});
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  const load = useCallback(async () => {
    try {
      // Fetch every page of open competitions (6 per page), not just one.
      const firstPage = await api('/events?format=Competition&state=Open&page=1');
      const allCompetitions = [...firstPage.events];
      for (let page = 2; page <= firstPage.totalPages; page += 1) {
        const next = await api(`/events?format=Competition&state=Open&page=${page}`);
        allCompetitions.push(...next.events);
      }
      const [teamData, invitationData] = await Promise.all([
        api('/participant/teams'),
        api('/participant/invitations'),
      ]);
      setTeams(teamData.teams);
      setFestival(teamData.festival);
      setInvitations(invitationData);
      setCompetitions(allCompetitions);
      // Preserve the current selection across reloads/actions; only fill
      // it when empty or no longer an open competition. A ?competition=
      // preselect from Event Details wins on first load.
      setForm((current) => {
        if (current.eventCode && allCompetitions.some((event) => event.code === current.eventCode)) {
          return current;
        }
        const fallback = allCompetitions.find((event) => event.code === preselected)
          || allCompetitions[0];
        return fallback ? { ...current, eventCode: fallback.code } : current;
      });
    } catch (err) {
      setError(err.message);
    }
  }, [preselected]);

  useEffect(() => { load(); }, [load]);

  async function act(action, successMessage) {
    setError('');
    setSuccess('');
    try {
      await action();
      setSuccess(successMessage);
      await load();
    } catch (err) {
      setError(err.message);
    }
  }

  return (
    <main className="page">
      <h1>My Teams</h1>
      {festival && <p>Current Festival Time: {formatDateTime(festival.clock)}</p>}
      {error && <p className="error">{error}</p>}
      {success && <p className="success">{success}</p>}

      <h2>Form a Team</h2>
      {competitions.length === 0
        ? <p>No competition registration is currently open.</p>
        : (
          <form
            className="form-card"
            onSubmit={(e) => {
              e.preventDefault();
              act(() => api('/participant/teams', { method: 'POST', body: form }), 'Team formed.');
            }}
          >
            <div className="field">
              <label htmlFor="competition">Competition</label>
              <select
                id="competition"
                value={form.eventCode}
                onChange={(e) => setForm({ ...form, eventCode: e.target.value })}
              >
                {competitions.map((event) => (
                  <option key={event.code} value={event.code}>{event.code} — {event.title}</option>
                ))}
              </select>
            </div>
            <div className="field">
              <label htmlFor="teamName">Team Name</label>
              <input
                id="teamName"
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
                required
              />
            </div>
            <button type="submit">Form Team</button>
          </form>
        )}

      <h2>Teams</h2>
      {teams.length === 0 && <p>You do not belong to any team yet.</p>}
      <div className="grid">
        {teams.map((team) => {
          const registrationOpen = team.registrationOpen !== false;
          const actionsClosed = !registrationOpen;
          return (
          <article className="card" key={team.id}>
            <div className="card-head">
              <span className="code">{team.competitionCode}</span>
              <span className="badge">Status: {team.registrationStatus}</span>
            </div>
            <h3>{team.name}</h3>
            <p>Captain: {team.captain.name}</p>
            <p>Accepted roster ({team.roster.length} of 5):</p>
            <ul>
              {team.roster.map((member) => (
                <li key={member.id}>
                  {member.name} (Division {member.academicDivision}){member.isCaptain ? ' — Captain' : ''}
                  {team.isCaptain && !member.isCaptain && !team.locked && registrationOpen && (
                    <button
                      type="button"
                      className="secondary"
                      style={{ marginLeft: '0.5rem' }}
                      onClick={() => act(
                        () => api(`/participant/teams/${team.id}/transfer`, { method: 'POST', body: { memberId: member.id } }),
                        `Leadership transferred to ${member.name}.`
                      )}
                    >
                      Transfer Leadership
                    </button>
                  )}
                </li>
              ))}
            </ul>
            <p>Outstanding invitations: {team.outstandingInvitations.length}</p>
            <ul>
              {team.outstandingInvitations.map((invitation) => (
                <li key={invitation.id}>
                  {invitation.recipient.name} ({invitation.recipient.email})
                  {team.isCaptain && registrationOpen && !team.locked && (
                    <button
                      type="button"
                      className="secondary"
                      style={{ marginLeft: '0.5rem' }}
                      onClick={() => act(
                        () => api(`/participant/invitations/${invitation.id}/revoke`, { method: 'POST' }),
                        'Invitation revoked.'
                      )}
                    >
                      Revoke
                    </button>
                  )}
                </li>
              ))}
            </ul>
            {team.locked && <p>Roster and captaincy are locked.</p>}
            {actionsClosed && <p>Registration for {team.competitionCode} is not open; team actions are unavailable.</p>}
            {team.isCaptain && !team.locked && registrationOpen && team.roster.length >= 5 && (
              <p>Team is full (5 of 5); no further invitations can be sent.</p>
            )}
            {team.isCaptain && !team.locked && registrationOpen && (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  act(
                    () => api(`/participant/teams/${team.id}/invitations`, {
                      method: 'POST', body: { email: inviteEmails[team.id] || '' },
                    }),
                    'Invitation sent.'
                  );
                }}
              >
                <div className="field">
                  <label htmlFor={`invite-${team.id}`}>Invite by Email</label>
                  <input
                    id={`invite-${team.id}`}
                    type="email"
                    value={inviteEmails[team.id] || ''}
                    onChange={(e) => setInviteEmails({ ...inviteEmails, [team.id]: e.target.value })}
                    required
                  />
                </div>
                <button type="submit" className="secondary" disabled={team.roster.length >= 5}>Invite</button>
              </form>
            )}
            <div className="actions">
              <Link className="button secondary" to={`/events/${team.competitionCode}`}>Event Details</Link>
              {team.isCaptain && !team.locked && registrationOpen && (
                <>
                  <button
                    type="button"
                    disabled={team.roster.length < 3}
                    onClick={() => act(
                      () => api(`/participant/teams/${team.id}/enter`, { method: 'POST' }),
                      'Team entry submitted.'
                    )}
                  >
                    Enter Team
                  </button>
                  {team.roster.length < 3 && (
                    <span>At least 3 accepted members are required to enter ({team.roster.length} of 3).</span>
                  )}
                </>
              )}
              {!team.locked && registrationOpen && (
                <button
                  type="button"
                  className="secondary"
                  onClick={() => act(
                    () => api(`/participant/teams/${team.id}/leave`, { method: 'POST' }),
                    'You have left the team.'
                  )}
                >
                  Leave Team
                </button>
              )}
            </div>
          </article>
          );
        })}
      </div>

      <h2>Invitations Received</h2>
      {invitations.received.length === 0 && <p>No invitations received.</p>}
      <div className="grid">
        {invitations.received.map((invitation) => (
          <article className="card" key={invitation.id}>
            <div className="card-head">
              <span className="code">{invitation.competitionCode}</span>
              <span className="badge">Outcome: {invitation.status}</span>
            </div>
            <p>Team: {invitation.teamName}</p>
            <p>Sender: {invitation.sender.name}{invitation.sender.email ? ` (${invitation.sender.email})` : ''}</p>
            <p>Recipient: {invitation.recipient.name} ({invitation.recipient.email})</p>
            <p>Direction: {invitation.direction}</p>
            <p>Time sent: {formatDateTime(invitation.sentAt)}</p>
            {invitation.resolvedAt && <p>Outcome time: {formatDateTime(invitation.resolvedAt)}</p>}
            <p>Outcome: {invitation.outcome || invitation.status}</p>
            {invitation.status === 'outstanding' && (
              <div className="actions">
                <button
                  type="button"
                  onClick={() => act(
                    () => api(`/participant/invitations/${invitation.id}/accept`, { method: 'POST' }),
                    'Invitation accepted.'
                  )}
                >
                  Accept
                </button>
                <button
                  type="button"
                  className="secondary"
                  onClick={() => act(
                    () => api(`/participant/invitations/${invitation.id}/decline`, { method: 'POST' }),
                    'Invitation declined.'
                  )}
                >
                  Decline
                </button>
              </div>
            )}
          </article>
        ))}
      </div>

      <h2>Invitations Sent</h2>
      {invitations.sent.length === 0 && <p>No invitations sent.</p>}
      <div className="table-wrap">
        <table>
          <thead>
            <tr><th>Competition</th><th>Team</th><th>Sender</th><th>Recipient</th><th>Direction</th><th>Time Sent</th><th>Outcome</th><th>Outcome Time</th></tr>
          </thead>
          <tbody>
            {invitations.sent.map((invitation) => (
              <tr key={invitation.id}>
                <td>{invitation.competitionCode}</td>
                <td>{invitation.teamName}</td>
                <td>{invitation.sender.name}{invitation.sender.email ? ` (${invitation.sender.email})` : ''}</td>
                <td>{invitation.recipient.name} ({invitation.recipient.email})</td>
                <td>{invitation.direction}</td>
                <td>{formatDateTime(invitation.sentAt)}</td>
                <td>Outcome: {invitation.outcome || invitation.status}</td>
                <td>{invitation.resolvedAt ? formatDateTime(invitation.resolvedAt) : '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </main>
  );
}
