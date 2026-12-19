import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, formatDateTime } from '../services/api.js';
import { RankingTable } from '../components/ProgramBits.jsx';

function AppealCard({ appeal, onRuled }) {
  const [decision, setDecision] = useState('rejected');
  const [reason, setReason] = useState('');
  const [certifiedScore, setCertifiedScore] = useState('');
  const [currentVersionReviewed, setCurrentVersionReviewed] = useState(
    appeal.latestRankingVersion ?? '',
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [supersededRanking, setSupersededRanking] = useState(null);

  useEffect(() => {
    setCurrentVersionReviewed(appeal.latestRankingVersion ?? '');
  }, [appeal.latestRankingVersion]);

  async function rule(e) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError('');
    setSuccess('');
    setSupersededRanking(null);
    const body = { decision, reason: reason.trim() };
    if (decision === 'accepted') body.certifiedScore = Number(certifiedScore);
    if (currentVersionReviewed !== '') body.currentVersionReviewed = Number(currentVersionReviewed);
    try {
      const result = await api(`/admin/appeals/${appeal.id}/rule`, { method: 'POST', body });
      setSuccess(decision === 'accepted'
        ? `Appeal accepted. Ranking version ${result.ranking?.version} published.`
        : 'Appeal rejected. The ranking is unchanged.');
      await onRuled();
    } catch (err) {
      setError(err.message);
      if (err.superseded) {
        setSupersededRanking(err.ranking || appeal.ranking);
        if (err.currentVersion) setCurrentVersionReviewed(err.currentVersion);
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <article className="card" style={{ marginBottom: '1.25rem' }}>
      <div className="card-head">
        <span className="code">{appeal.eventCode}</span>
        <span className="badge">Status: {appeal.status}</span>
      </div>
      <h3>{appeal.teamName || appeal.captain?.name}</h3>
      <p>Captain: {appeal.captain?.name} · Criterion: {appeal.criterionLabel}</p>
      <p>Grounds: {appeal.grounds}</p>
      <p>
        Submitted: {formatDateTime(appeal.createdAt)}
        {' '}· Ranking version at appeal: {appeal.rankingVersionAtAppeal}
        {' '}· Latest ranking version: {appeal.latestRankingVersion ?? '—'}
      </p>
      {appeal.superseded && appeal.status === 'pending' && (
        <p className="error">
          The ranking has been superseded since this appeal. Review the current version
          ({appeal.latestRankingVersion}) below and confirm it before ruling.
        </p>
      )}
      {appeal.status !== 'pending' && (
        <p>
          Ruled {appeal.ruledAt ? formatDateTime(appeal.ruledAt) : ''}
          {appeal.ruledByName ? ` by ${appeal.ruledByName}` : ''}
          {appeal.rulingReason ? ` · Reason: ${appeal.rulingReason}` : ''}
          {appeal.certifiedScore !== null && appeal.certifiedScore !== undefined
            ? ` · Certified score: ${appeal.certifiedScore}` : ''}
          {appeal.resultingRankingVersion
            ? ` · Resulting ranking version: ${appeal.resultingRankingVersion}` : ''}
        </p>
      )}
      <p><Link to={`/results?code=${appeal.eventCode}`}>View Results</Link></p>

      {error && <p className="error">{error}</p>}
      {success && <p className="success">{success}</p>}
      {supersededRanking && (
        <>
          <h4>Current Ranking (version {supersededRanking.version})</h4>
          <RankingTable rows={supersededRanking.rows} />
        </>
      )}
      {appeal.superseded && appeal.status === 'pending' && appeal.ranking && !supersededRanking && (
        <>
          <h4>Current Ranking (version {appeal.ranking.version})</h4>
          <RankingTable rows={appeal.ranking.rows} />
        </>
      )}

      {appeal.status === 'pending' && (
        <form className="form-card" onSubmit={rule} style={{ marginTop: '1rem' }}>
          <h4>Rule on Appeal</h4>
          <div className="field">
            <label htmlFor={`decision-${appeal.id}`}>Decision</label>
            <select
              id={`decision-${appeal.id}`} value={decision}
              onChange={(e) => setDecision(e.target.value)}
            >
              <option value="accepted">accepted</option>
              <option value="rejected">rejected</option>
            </select>
          </div>
          <div className="field">
            <label htmlFor={`reason-${appeal.id}`}>Reason</label>
            <textarea
              id={`reason-${appeal.id}`} value={reason}
              onChange={(e) => setReason(e.target.value)} required
            />
          </div>
          {decision === 'accepted' && (
            <div className="field">
              <label htmlFor={`certified-${appeal.id}`}>Certified Score (whole number 0–100, different from the disputed average)</label>
              <input
                id={`certified-${appeal.id}`} type="number" min="0" max="100" step="1"
                value={certifiedScore}
                onChange={(e) => setCertifiedScore(e.target.value)} required
              />
            </div>
          )}
          <div className="field">
            <label htmlFor={`reviewed-${appeal.id}`}>Current Version Reviewed</label>
            <input
              id={`reviewed-${appeal.id}`} type="number" min="1" step="1"
              value={currentVersionReviewed}
              onChange={(e) => setCurrentVersionReviewed(e.target.value)}
              required={appeal.superseded}
            />
          </div>
          <button type="submit" disabled={busy}>{busy ? 'Ruling…' : 'Rule on Appeal'}</button>
        </form>
      )}
    </article>
  );
}

export default function AdminAppeals() {
  const [eventCode, setEventCode] = useState('');
  const [status, setStatus] = useState('');
  const [data, setData] = useState(null);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    try {
      const params = new URLSearchParams();
      if (eventCode.trim()) params.set('eventCode', eventCode.trim());
      if (status) params.set('status', status);
      setData(await api(`/admin/appeals?${params}`));
      setError('');
    } catch (err) {
      setError(err.message);
    }
  }, [eventCode, status]);
  useEffect(() => { load(); }, [load]);

  return (
    <main className="page">
      <h1>Appeals</h1>
      {error && <p className="error">{error}</p>}
      {data?.festival && <p>Current Festival Time: {formatDateTime(data.festival.clock)}</p>}
      <p>Rule once per appeal, with reasons. Acceptance replaces the disputed criterion average
        with a different certified whole score and publishes one new ranking version; rejection
        leaves the ranking unchanged.</p>

      <div className="filters">
        <div className="field">
          <label htmlFor="appealEventCode">Event Code</label>
          <input
            id="appealEventCode" value={eventCode}
            onChange={(e) => setEventCode(e.target.value)} placeholder="Event code"
          />
        </div>
        <div className="field">
          <label htmlFor="appealStatus">Status</label>
          <select id="appealStatus" value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="">All Statuses</option>
            <option value="pending">pending</option>
            <option value="accepted">accepted</option>
            <option value="rejected">rejected</option>
          </select>
        </div>
      </div>

      {!data && !error && <p>Loading…</p>}
      {data && (data.appeals || []).length === 0 && <p>No appeals match these filters.</p>}
      {(data?.appeals || []).map((appeal) => (
        <AppealCard key={appeal.id} appeal={appeal} onRuled={load} />
      ))}
    </main>
  );
}
