import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api, formatDateTime } from '../services/api.js';
import { ExcludedList, RankingTable } from '../components/ProgramBits.jsx';

export default function Results() {
  const [searchParams, setSearchParams] = useSearchParams();
  const [competitions, setCompetitions] = useState(null);
  const [code, setCode] = useState(searchParams.get('code') || '');
  const [version, setVersion] = useState(searchParams.get('version') || '');
  const [data, setData] = useState(null);
  const [error, setError] = useState('');

  useEffect(() => {
    api('/results')
      .then((result) => {
        setCompetitions(result.competitions || []);
        setCode((current) => current
          || result.competitions?.find((c) => c.published)?.code
          || result.competitions?.[0]?.code
          || '');
      })
      .catch((err) => setError(err.message));
  }, []);

  useEffect(() => {
    if (!code) return;
    const params = new URLSearchParams();
    if (version) params.set('version', version);
    api(`/results/${code}?${params}`)
      .then((result) => { setData(result); setError(''); })
      .catch((err) => { setData(null); setError(err.message); });
  }, [code, version]);

  function choose(nextCode, nextVersion) {
    setCode(nextCode);
    setVersion(nextVersion);
    const params = {};
    if (nextCode) params.code = nextCode;
    if (nextVersion) params.version = nextVersion;
    setSearchParams(params);
  }

  return (
    <main className="page">
      <h1>Results</h1>
      {error && <p className="error">{error}</p>}
      <p>Select a competition and a publication version. Scores use Design 20%, Execution 35%
        and Impact 45%, shown to two decimal places.</p>

      <div className="filters">
        <div className="field">
          <label htmlFor="resultCompetition">Competition</label>
          <select
            id="resultCompetition"
            value={code}
            onChange={(e) => choose(e.target.value, '')}
          >
            <option value="">Select a competition</option>
            {(competitions || []).map((competition) => (
              <option key={competition.code} value={competition.code}>
                {competition.code} — {competition.title}
                {competition.published ? ` (version ${competition.latestVersion})` : ' (not published)'}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor="resultVersion">Publication Version</label>
          <select
            id="resultVersion"
            value={version}
            onChange={(e) => choose(code, e.target.value)}
            disabled={!data?.versions?.length}
          >
            <option value="">Latest version</option>
            {(data?.versions || []).map((v) => (
              <option key={v.version} value={v.version}>
                Version {v.version} — {formatDateTime(v.publishedAt)}
              </option>
            ))}
          </select>
        </div>
      </div>

      {competitions && competitions.length === 0 && <p>No published competitions yet.</p>}
      {code && !data && !error && <p>Loading…</p>}
      {data && (
        <>
          <h2>{data.eventCode} — {data.title}</h2>
          <p><Link to={`/events/${data.eventCode}`}>Event Details</Link></p>
          {!data.published && <p>Results for this competition have not been published yet.</p>}
          {data.published && data.ranking && (
            <>
              <p>
                Publication version {data.ranking.version}
                {data.ranking.publishedAt ? ` · Published: ${formatDateTime(data.ranking.publishedAt)}` : ''}
                {data.firstPublishedAt ? ` · First published: ${formatDateTime(data.firstPublishedAt)}` : ''}
              </p>
              <RankingTable rows={data.rows || data.ranking.rows} />
            </>
          )}
          <ExcludedList excluded={data.excluded} />
        </>
      )}
    </main>
  );
}
