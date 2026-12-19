import { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api, formatDateTime } from '../services/api.js';
import { allocationLabel } from '../components/ProgramBits.jsx';

const CRITERIA = [
  { value: 'design', label: 'Design' },
  { value: 'execution', label: 'Execution' },
  { value: 'impact', label: 'Impact' },
];

function TeamEvaluation({ code, team, canScore, onSaved }) {
  const initial = team.draft || team.submitted || {};
  const [scores, setScores] = useState({
    design: initial.design ?? '',
    execution: initial.execution ?? '',
    impact: initial.impact ?? '',
  });
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  useEffect(() => {
    const next = team.draft || team.submitted || {};
    setScores({
      design: next.design ?? '',
      execution: next.execution ?? '',
      impact: next.impact ?? '',
    });
  }, [team.entryId, team.draft, team.submitted]);

  async function save(kind) {
    if (busy) return;
    const body = { entryId: team.entryId };
    for (const { value, label } of CRITERIA) {
      if (scores[value] === '' || scores[value] === null) {
        if (kind === 'submit') {
          setError(`A submission requires all three scores; ${label} is missing.`);
          return;
        }
      } else {
        body[value] = Number(scores[value]);
      }
    }
    setBusy(kind);
    setError('');
    setSuccess('');
    try {
      const result = kind === 'draft'
        ? await api(`/judge/competitions/${code}/draft`, { method: 'PUT', body })
        : await api(`/judge/competitions/${code}/evaluations`, { method: 'POST', body });
      setSuccess(kind === 'draft'
        ? 'Private draft saved. It does not replace any submitted evaluation.'
        : 'Evaluation submitted.');
      onSaved(result);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy('');
    }
  }

  return (
    <article className="card" style={{ marginBottom: '1.25rem' }}>
      <h3>{team.teamName || team.captain.name}</h3>
      <p>Captain: {team.captain.name} · Roster: {team.roster.map((member) => member.name).join(', ')}</p>
      {team.submitted && (
        <p>
          Submitted: Design {team.submitted.design} · Execution {team.submitted.execution}
          {' '}· Impact {team.submitted.impact}
          {team.versions.length > 1 ? ` (${team.versions.length} preserved versions)` : ''}
        </p>
      )}
      {team.draft && !team.submitted && <p>A private draft is saved for this team.</p>}
      {error && <p className="error">{error}</p>}
      {success && <p className="success">{success}</p>}
      <form onSubmit={(e) => { e.preventDefault(); save('submit'); }}>
        {CRITERIA.map(({ value, label }) => (
          <div className="field" key={value}>
            <label htmlFor={`${team.entryId}-${value}`}>{label} (whole number 0–100)</label>
            <input
              id={`${team.entryId}-${value}`}
              type="number" min="0" max="100" step="1"
              value={scores[value]}
              disabled={!canScore || Boolean(busy)}
              onChange={(e) => setScores({ ...scores, [value]: e.target.value })}
            />
          </div>
        ))}
        <div className="actions">
          <button
            type="button" className="secondary"
            disabled={!canScore || Boolean(busy)}
            onClick={() => save('draft')}
          >
            {busy === 'draft' ? 'Saving…' : 'Save Draft'}
          </button>
          <button type="submit" disabled={!canScore || Boolean(busy)}>
            {busy === 'submit' ? 'Submitting…' : team.submitted ? 'Revise Evaluation' : 'Submit Evaluation'}
          </button>
        </div>
      </form>
      {team.versions.length > 0 && (
        <>
          <h4>Submitted Versions</h4>
          <ul>
            {team.versions.map((version, index) => (
              <li key={index}>
                Version {index + 1}: Design {version.scores.design} · Execution {version.scores.execution}
                {' '}· Impact {version.scores.impact} — {version.author}, {formatDateTime(version.at)}
              </li>
            ))}
          </ul>
        </>
      )}
    </article>
  );
}

function JudgeCompetitionDetail({ code }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');

  const load = useCallback(() => {
    api(`/judge/competitions/${code}`)
      .then(setData)
      .catch((err) => setError(err.message));
  }, [code]);
  useEffect(load, [load]);

  const canScore = Boolean(data?.attendanceFinal && !data?.published);
  const excluded = (data?.teams || []).filter((team) => !team.eligible);

  return (
    <>
      <p><Link to="/judge">Judge Dashboard</Link></p>
      {error && <p className="error">{error}</p>}
      {!data && !error && <p>Loading…</p>}
      {data && (
        <>
          <h2>{data.event.code} — {data.event.title}</h2>
          <p>Session: {allocationLabel(data.allocation)}</p>
          <p>
            Attendance: {data.attendanceStatus}
            {' '}· Your progress: {data.progress.submitted} of {data.progress.eligible} eligible
            teams submitted{data.progress.drafts ? `, ${data.progress.drafts} draft(s)` : ''}
            {data.published ? ' · Results published; evaluations are locked.' : ''}
          </p>
          {!data.attendanceFinal && (
            <p>Scores may be submitted only after attendance is final. Eligible teams appear
              once qualification is decided.</p>
          )}
          <h3>Eligible Teams</h3>
          {(data.eligibleTeams || []).length === 0 && <p>No eligible teams yet.</p>}
          {(data.eligibleTeams || []).map((team) => (
            <TeamEvaluation
              key={team.entryId}
              code={code}
              team={team}
              canScore={canScore}
              onSaved={setData}
            />
          ))}
          {excluded.length > 0 && (
            <>
              <h3>Excluded Teams</h3>
              <ul>
                {excluded.map((team) => (
                  <li key={team.entryId}>
                    {team.teamName || team.captain.name}
                    {team.reason ? ` — ${team.reason}` : ''}
                  </li>
                ))}
              </ul>
            </>
          )}
        </>
      )}
    </>
  );
}

export default function JudgeDashboard() {
  const { code } = useParams();
  const [data, setData] = useState(null);
  const [error, setError] = useState('');

  useEffect(() => {
    if (code) return;
    api('/judge/competitions').then(setData).catch((err) => setError(err.message));
  }, [code]);

  return (
    <main className="page">
      <h1>Judge Dashboard</h1>
      {code ? <JudgeCompetitionDetail code={code} /> : (
        <>
          {error && <p className="error">{error}</p>}
          {data?.festival && <p>Current Festival Time: {formatDateTime(data.festival.clock)}</p>}
          <p>Competitions assigned to you, with their sessions and your evaluation progress.</p>
          {!data && !error && <p>Loading…</p>}
          {data && (data.competitions || []).length === 0 && (
            <p>No competitions are assigned to you yet.</p>
          )}
          <div className="grid">
            {(data?.competitions || []).map((competition) => (
              <article className="card" key={competition.event.code}>
                <div className="card-head">
                  <span className="code">{competition.event.code}</span>
                  <span className="badge">Attendance: {competition.attendanceStatus}</span>
                </div>
                <h3>
                  <Link to={`/judge/${competition.event.code}`}>{competition.event.title}</Link>
                </h3>
                <p>Session: {allocationLabel(competition.allocation)}</p>
                <p>
                  Your progress: {competition.progress.submitted} of {competition.progress.eligible}
                  {' '}eligible teams submitted
                  {competition.progress.drafts ? `, ${competition.progress.drafts} draft(s)` : ''}
                </p>
                {competition.published && <p>Results published; evaluations are locked.</p>}
                <div className="actions">
                  <Link className="button" to={`/judge/${competition.event.code}`}>Evaluate Teams</Link>
                  <Link className="button secondary" to={`/events/${competition.event.code}`}>Event Details</Link>
                </div>
              </article>
            ))}
          </div>
        </>
      )}
    </main>
  );
}
