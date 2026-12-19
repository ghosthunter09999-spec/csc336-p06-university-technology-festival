import { useCallback, useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api, formatDateTime } from '../services/api.js';
import { useAuth } from '../services/AuthContext.jsx';
import { RankingTable, score2 } from '../components/ProgramBits.jsx';

const CRITERIA = [
  { value: 'design', label: 'Design' },
  { value: 'execution', label: 'Execution' },
  { value: 'impact', label: 'Impact' },
];

function CompetitionResult({ entry, appeals, onAppealSubmitted }) {
  const { user } = useAuth();
  const [data, setData] = useState(null);
  const [criterion, setCriterion] = useState('design');
  const [grounds, setGrounds] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  const load = useCallback(() => {
    api(`/participant/results/${entry.eventCode}`)
      .then(setData)
      .catch((err) => setError(err.message));
  }, [entry.eventCode]);
  useEffect(load, [load]);

  const myAppeal = appeals.find((appeal) => appeal.entryId === entry.id);
  const isCaptain = entry.captain.id === user?.id;
  const clock = data?.festival?.clock ? new Date(data.festival.clock) : null;
  const firstPublishedAt = data?.firstPublishedAt ? new Date(data.firstPublishedAt) : null;
  const windowClosesAt = firstPublishedAt
    ? new Date(firstPublishedAt.getTime() + 24 * 60 * 60 * 1000)
    : null;
  const windowOpen = Boolean(clock && firstPublishedAt && windowClosesAt
    && clock >= firstPublishedAt && clock < windowClosesAt);
  const canAppeal = Boolean(data?.published && data?.mine && isCaptain && !myAppeal && windowOpen);

  async function submitAppeal(e) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError('');
    setSuccess('');
    try {
      await api('/participant/appeals', {
        method: 'POST',
        body: { entryId: entry.id, criterion, grounds: grounds.trim() },
      });
      setSuccess('Appeal submitted. The administrator will rule on it with reasons.');
      setGrounds('');
      await onAppealSubmitted();
      load();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="section-card">
      <h2>{entry.eventCode}{entry.teamName ? ` — ${entry.teamName}` : ''}</h2>
      {error && <p className="error">{error}</p>}
      {success && <p className="success">{success}</p>}
      {!data && !error && <p>Loading…</p>}
      {data && !data.published && <p>Results have not been published for this competition yet.</p>}
      {data?.excluded && (
        <p className="error">
          Your team was excluded from ranking
          {data.excluded.reason ? `: ${data.excluded.reason}` : '.'}
          {' '}Excluded teams receive no rank.
        </p>
      )}
      {data?.qualification && !data.attendanceFinal && (
        <p>Attendance is not final yet, so qualification has not been decided.</p>
      )}
      {data?.mine && (
        <dl className="details" style={{ marginBottom: '1rem' }}>
          <dt>My Rank</dt><dd>{data.mine.rank}</dd>
          <dt>Design Average</dt><dd>{score2(data.mine.displayAverages?.design ?? data.mine.averages?.design)}</dd>
          <dt>Execution Average</dt><dd>{score2(data.mine.displayAverages?.execution ?? data.mine.averages?.execution)}</dd>
          <dt>Impact Average</dt><dd>{score2(data.mine.displayAverages?.impact ?? data.mine.averages?.impact)}</dd>
          <dt>My Score</dt><dd>{score2(data.mine.score ?? data.mine.displayTotal)}</dd>
          <dt>Publication Version</dt><dd>{data.ranking?.version}</dd>
        </dl>
      )}
      {data?.published && data.ranking && (
        <>
          <p>
            First published: {formatDateTime(data.firstPublishedAt)} · Appeal window closes
            (exclusive): {windowClosesAt ? formatDateTime(windowClosesAt.toISOString()) : '—'}
          </p>
          <RankingTable rows={data.rows || data.ranking.rows} />
          <p><Link to={`/results?code=${entry.eventCode}`}>View all publication versions</Link></p>
        </>
      )}

      {myAppeal && (
        <p>
          Your appeal on {myAppeal.criterionLabel} is <strong>{myAppeal.status}</strong>.
          {myAppeal.rulingReason ? ` Ruling reason: ${myAppeal.rulingReason}` : ''}
          {myAppeal.certifiedScore !== null && myAppeal.certifiedScore !== undefined
            ? ` Certified score: ${myAppeal.certifiedScore}.` : ''}
        </p>
      )}
      {data?.published && data?.mine && !myAppeal && !isCaptain && (
        <p>Only the recorded captain ({entry.captain.name}) may challenge one criterion.</p>
      )}
      {data?.published && data?.mine && isCaptain && !myAppeal && !windowOpen && (
        <>
          <p>The appeal window (24 festival hours from first publication, closing instant
            excluded) has closed.</p>
          <button type="button" disabled title="The appeal window has closed.">
            Submit Appeal
          </button>
        </>
      )}
      {canAppeal && (
        <form className="form-card" onSubmit={submitAppeal} style={{ marginTop: '1.25rem' }}>
          <h3>Challenge a Criterion</h3>
          <p>The recorded captain may challenge one criterion once per competition, within
            24 festival hours of first publication.</p>
          <div className="field">
            <label htmlFor={`criterion-${entry.id}`}>Criterion</label>
            <select
              id={`criterion-${entry.id}`}
              value={criterion}
              onChange={(e) => setCriterion(e.target.value)}
            >
              {CRITERIA.map((item) => (
                <option key={item.value} value={item.value}>{item.label}</option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor={`grounds-${entry.id}`}>Grounds</label>
            <textarea
              id={`grounds-${entry.id}`}
              value={grounds}
              onChange={(e) => setGrounds(e.target.value)}
              required
            />
          </div>
          <button type="submit" disabled={busy}>{busy ? 'Submitting…' : 'Submit Appeal'}</button>
        </form>
      )}
    </section>
  );
}

export default function MyResults() {
  const [searchParams] = useSearchParams();
  const focusCode = searchParams.get('code') || '';
  const [entries, setEntries] = useState(null);
  const [appeals, setAppeals] = useState([]);
  const [error, setError] = useState('');

  const loadAppeals = useCallback(async () => {
    try {
      const data = await api('/participant/appeals');
      setAppeals(data.appeals || []);
    } catch (err) {
      setError(err.message);
    }
  }, []);

  useEffect(() => {
    api('/participant/entries')
      .then((data) => setEntries((data.entries || []).filter(
        (entry) => entry.format === 'Competition' && entry.status === 'confirmed'
          && (!focusCode || entry.eventCode === focusCode),
      )))
      .catch((err) => setError(err.message));
    loadAppeals();
  }, [focusCode, loadAppeals]);

  return (
    <main className="page">
      <h1>My Results</h1>
      {error && <p className="error">{error}</p>}
      {!entries && !error && <p>Loading…</p>}
      {entries && entries.length === 0 && (
        <p>No confirmed competition entries. <Link to="/results">Browse published Results</Link>.</p>
      )}
      {entries?.map((entry) => (
        <CompetitionResult
          key={entry.id}
          entry={entry}
          appeals={appeals}
          onAppealSubmitted={loadAppeals}
        />
      ))}
    </main>
  );
}
