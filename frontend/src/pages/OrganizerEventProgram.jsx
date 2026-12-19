import { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api, formatDate, formatDateTime } from '../services/api.js';
import {
  ConflictList, ExcludedList, RankingTable, allocationLabel,
} from '../components/ProgramBits.jsx';

const TIME_OPTIONS = [];
for (let minutes = 9 * 60; minutes <= 18 * 60; minutes += 30) {
  TIME_OPTIONS.push(`${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`);
}

export default function OrganizerEventProgram() {
  const { code } = useParams();
  const [allocationData, setAllocationData] = useState(null);
  const [venues, setVenues] = useState([]);
  const [judges, setJudges] = useState([]);
  const [attendance, setAttendance] = useState(null);
  const [progress, setProgress] = useState(null);
  const [results, setResults] = useState(null);
  const [resultsVersion, setResultsVersion] = useState('');
  const [scheduleForm, setScheduleForm] = useState({ venueCode: '', day: '', start: '09:00', end: '10:00' });
  const [judgeIds, setJudgeIds] = useState(['', '', '']);
  const [decisions, setDecisions] = useState({});
  const [conflicts, setConflicts] = useState(null);
  const [obsoleteAllocation, setObsoleteAllocation] = useState(null);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  const event = allocationData?.event;
  const allocation = allocationData?.allocation;
  const festival = allocationData?.festival;
  const isCompetition = event?.format === 'Competition';
  // Locked states the server would reject, disabled up front with reason.
  const evaluationsStarted = Boolean(progress?.published)
    || (progress?.progress || []).some((item) => item.submittedCount > 0);
  const judgesLockedReason = !allocation
    ? 'Schedule the competition before assigning judges.'
    : evaluationsStarted
      ? 'Assignments became fixed when the first evaluation was submitted.'
      : '';
  const publishLockedReason = progress?.published
    ? 'Results are already published.'
    : !progress?.complete
      ? 'Publish is available once attendance is final, at least one team qualifies, and every eligible team has three submitted evaluations.'
      : '';
  const attendanceStatus = attendance?.attendance?.status || allocation?.attendance?.status || 'not-open';

  const load = useCallback(async (version = resultsVersion) => {
    const resultsPath = version
      ? `/organizer/events/${code}/results?version=${version}`
      : `/organizer/events/${code}/results`;
    const [alloc, venueList, judgeList, att, prog, res] = await Promise.allSettled([
      api(`/organizer/events/${code}/allocation`),
      api('/organizer/venues'),
      api('/organizer/judges'),
      api(`/organizer/events/${code}/attendance`),
      api(`/organizer/events/${code}/evaluation-progress`),
      api(resultsPath),
    ]);
    if (alloc.status === 'fulfilled') {
      setAllocationData(alloc.value);
      const current = alloc.value.allocation;
      setScheduleForm((form) => ({
        venueCode: current?.venueCode || form.venueCode,
        day: current?.day || alloc.value.festival?.dates?.[0] || form.day,
        start: current?.start || form.start,
        end: current?.end || form.end,
      }));
      const assigned = (current?.judges || []).map((judge) => judge.id);
      setJudgeIds([assigned[0] || '', assigned[1] || '', assigned[2] || '']);
    } else {
      setError(alloc.reason.message);
    }
    if (venueList.status === 'fulfilled') {
      setVenues(venueList.value.venues || []);
      setScheduleForm((form) => ({
        ...form,
        venueCode: form.venueCode || venueList.value.venues?.[0]?.code || '',
      }));
    }
    if (judgeList.status === 'fulfilled') setJudges(judgeList.value.judges || []);
    if (att.status === 'fulfilled') {
      setAttendance(att.value);
      const next = {};
      for (const item of att.value.entries || []) {
        for (const member of item.members) {
          if (member.present !== null && member.present !== undefined) {
            next[`${item.entryId}:${member.id}`] = member.present;
          }
        }
      }
      setDecisions(next);
    }
    if (prog.status === 'fulfilled') setProgress(prog.value);
    if (res.status === 'fulfilled') setResults(res.value);
  }, [code, resultsVersion]);

  useEffect(() => { load(''); }, [code]); // eslint-disable-line react-hooks/exhaustive-deps

  async function run(action, work, successMessage) {
    if (busy) return;
    setBusy(action);
    setError('');
    setSuccess('');
    setConflicts(null);
    setObsoleteAllocation(null);
    try {
      await work();
      setSuccess(successMessage);
      await load();
    } catch (err) {
      setError(err.message);
      if (err.conflicts) setConflicts(err.conflicts);
      if (err.obsolete) setObsoleteAllocation(err.allocation || 'none');
      if (err.allocation && !err.obsolete) setObsoleteAllocation(err.allocation);
    } finally {
      setBusy('');
    }
  }

  function submitSchedule(e) {
    e.preventDefault();
    run('schedule', () => api(`/organizer/events/${code}/allocation`, {
      method: 'PUT',
      body: { ...scheduleForm, expectedVersion: allocation?.version ?? 0 },
    }), allocation ? `Session for ${code} moved.` : `${code} scheduled.`);
  }

  function submitJudges(e) {
    e.preventDefault();
    if (judgeIds.some((id) => !id) || new Set(judgeIds).size !== 3) {
      setError('Select exactly three distinct judges.');
      return;
    }
    run('judges', () => api(`/organizer/events/${code}/judges`, {
      method: 'PUT',
      body: { judgeIds },
    }), `Judges assigned to ${code}.`);
  }

  function saveAttendance() {
    const list = Object.entries(decisions).map(([key, present]) => {
      const [entryId, userId] = key.split(':');
      return { entryId, userId, present };
    });
    run('attendance-save', () => api(`/organizer/events/${code}/attendance`, {
      method: 'PUT',
      body: { decisions: list },
    }), 'Attendance decisions saved.');
  }

  async function chooseResultsVersion(version) {
    setResultsVersion(version);
    try {
      const path = version
        ? `/organizer/events/${code}/results?version=${version}`
        : `/organizer/events/${code}/results`;
      setResults(await api(path));
    } catch (err) {
      setError(err.message);
    }
  }

  return (
    <main className="page">
      <h1>Event Program — {code}</h1>
      {error && <p className="error">{error}</p>}
      <ConflictList conflicts={conflicts} />
      {obsoleteAllocation && (
        <div className="error" role="alert">
          <p style={{ marginTop: 0 }}>
            Current allocation: {obsoleteAllocation === 'none'
              ? 'Unscheduled'
              : `${allocationLabel(obsoleteAllocation)} (version ${obsoleteAllocation.version})`}
          </p>
          <button
            type="button"
            className="secondary"
            disabled={Boolean(busy)}
            onClick={() => run('retrieve', async () => {}, 'Current allocation retrieved. Review it and try again.')}
          >
            Retrieve Current Allocation
          </button>
        </div>
      )}
      {success && <p className="success">{success}</p>}
      {!allocationData && !error && <p>Loading…</p>}
      {event && (
        <p>
          {event.title} · {event.format} · State: {event.state}
          {event.cancelled ? ' · Cancelled' : ''}
          {' '}· Remaining Places: {event.remainingPlaces}
          {' '}· <Link to={`/events/${code}`}>Event Details</Link>
          {' '}· <Link to={`/manage-events/${code}/claims`}>Claims</Link>
          {' '}· <Link to="/manage-events">Manage Events</Link>
        </p>
      )}
      {festival && <p>Current Festival Time: {formatDateTime(festival.clock)}</p>}
      <p>
        Order of work: schedule the session first
        {isCompetition ? ', assign the three judges next (assignments become fixed when the first evaluation is submitted),' : ''}
        {' '}then open attendance after registration closes.
      </p>

      <section className="section-card" id="schedule">
        <h2>Schedule</h2>
        <p>
          Current allocation: {allocation
            ? `${allocationLabel(allocation)} (version ${allocation.version})`
            : 'Unscheduled'}
          {allocationData?.seatNeed !== undefined && allocationData?.seatNeed !== null
            ? ` · Seats needed: ${allocationData.seatNeed}` : ''}
        </p>
        <p>Sessions run on one festival day between 09:00 and 18:00 PKT, on the hour or half
          hour. A session may be moved but never reverts to unscheduled. Back-to-back sessions
          are allowed; venue, confirmed participant and assigned judge overlaps are rejected.</p>
        <form className="form-card" onSubmit={submitSchedule}>
          <div className="field">
            <label htmlFor="scheduleVenue">Venue</label>
            <select
              id="scheduleVenue"
              value={scheduleForm.venueCode}
              onChange={(e) => setScheduleForm({ ...scheduleForm, venueCode: e.target.value })}
              required
            >
              <option value="">Select a venue</option>
              {venues.map((venue) => (
                <option key={venue.code} value={venue.code}>
                  {venue.name} ({venue.code}) — {venue.seats} seats
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor="scheduleDay">Festival Day</label>
            <select
              id="scheduleDay"
              value={scheduleForm.day}
              onChange={(e) => setScheduleForm({ ...scheduleForm, day: e.target.value })}
              required
            >
              <option value="">Select a festival day</option>
              {(festival?.dates || []).map((day) => (
                <option key={day} value={day}>{formatDate(day)}</option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor="scheduleStart">Start (PKT)</label>
            <select
              id="scheduleStart"
              value={scheduleForm.start}
              onChange={(e) => setScheduleForm({ ...scheduleForm, start: e.target.value })}
              required
            >
              {TIME_OPTIONS.map((time) => <option key={time} value={time}>{time}</option>)}
            </select>
          </div>
          <div className="field">
            <label htmlFor="scheduleEnd">End (PKT)</label>
            <select
              id="scheduleEnd"
              value={scheduleForm.end}
              onChange={(e) => setScheduleForm({ ...scheduleForm, end: e.target.value })}
              required
            >
              {TIME_OPTIONS.map((time) => <option key={time} value={time}>{time}</option>)}
            </select>
          </div>
          <button type="submit" disabled={Boolean(busy)}>
            {busy === 'schedule' ? 'Saving…' : allocation ? 'Move Session' : 'Schedule Session'}
          </button>
        </form>
      </section>

      {isCompetition && (
        <section className="section-card" id="judges">
          <h2>Judges</h2>
          <p>
            Currently assigned: {allocation?.judges?.length
              ? allocation.judges.map((judge) => judge.name).join(', ')
              : 'none'}
          </p>
          <p>Assign exactly three distinct judges to the scheduled competition. Judges may be
            assigned or changed after attendance opens; assignments become fixed only when
            the first evaluation is submitted.</p>
          {judgesLockedReason && <p className="error">{judgesLockedReason}</p>}
          <form className="form-card" onSubmit={submitJudges}>
            {[0, 1, 2].map((index) => (
              <div className="field" key={index}>
                <label htmlFor={`judge-${index}`}>Judge {index + 1}</label>
                <select
                  id={`judge-${index}`}
                  value={judgeIds[index]}
                  onChange={(e) => {
                    const next = [...judgeIds];
                    next[index] = e.target.value;
                    setJudgeIds(next);
                  }}
                  required
                  disabled={Boolean(judgesLockedReason)}
                >
                  <option value="">Select a judge</option>
                  {judges.map((judge) => (
                    <option key={judge.id} value={judge.id}>{judge.name} ({judge.email})</option>
                  ))}
                </select>
              </div>
            ))}
            <button type="submit" disabled={Boolean(busy) || Boolean(judgesLockedReason)}>
              {busy === 'judges' ? 'Saving…' : 'Assign Judges'}
            </button>
          </form>
        </section>
      )}

      <section className="section-card" id="attendance">
        <h2>Attendance</h2>
        <p>Status: {attendanceStatus}
          {attendance?.attendance?.openedAt ? ` · Opened: ${formatDateTime(attendance.attendance.openedAt)}` : ''}
          {attendance?.attendance?.finalizedAt ? ` · Finalized: ${formatDateTime(attendance.attendance.finalizedAt)}` : ''}
        </p>
        <p>Attendance opens after registration closes for a scheduled event and fixes the venue,
          session and roster. Only members of fully settled entries may be marked present.
          Every confirmed member needs a present or absent decision before attendance becomes
          final, and final attendance cannot be revised.</p>
        {attendanceStatus === 'not-open' && (
          <button
            type="button"
            disabled={Boolean(busy) || !allocation}
            onClick={() => run('attendance-open',
              () => api(`/organizer/events/${code}/attendance/open`, { method: 'POST' }),
              `Attendance opened for ${code}.`)}
          >
            {busy === 'attendance-open' ? 'Opening…' : 'Open Attendance'}
          </button>
        )}
        {!allocation && <p>Schedule this event before opening attendance.</p>}

        {(attendance?.entries || []).length === 0 && <p>No confirmed entries.</p>}
        {(attendance?.entries || []).map((item) => (
          <article className="card" key={item.entryId} style={{ marginBottom: '1rem' }}>
            <h3>{item.teamName || item.entry.captain.name}</h3>
            <p>
              Captain: {item.entry.captain.name} · Invoice: {item.settled ? 'settled' : 'not fully settled'}
              {item.invoice ? ` · Balance: PKR ${item.invoice.balance}` : ''}
            </p>
            {!item.settled && (
              <p>Only fully settled entries may be marked present, so these members can only be
                marked absent until the invoice is settled.</p>
            )}
            {item.members.map((member) => {
              const key = `${item.entryId}:${member.id}`;
              return (
                <div className="check-row" key={member.id}>
                  <span>{member.name}{member.isCaptain ? ' (captain)' : ''}</span>
                  <label>
                    <input
                      type="radio"
                      name={key}
                      checked={decisions[key] === true}
                      disabled={attendanceStatus !== 'open' || !item.settled}
                      onChange={() => setDecisions({ ...decisions, [key]: true })}
                    /> Present
                  </label>
                  <label>
                    <input
                      type="radio"
                      name={key}
                      checked={decisions[key] === false}
                      disabled={attendanceStatus !== 'open'}
                      onChange={() => setDecisions({ ...decisions, [key]: false })}
                    /> Absent
                  </label>
                </div>
              );
            })}
          </article>
        ))}

        {attendanceStatus === 'open' && (
          <div className="actions">
            <button type="button" disabled={Boolean(busy)} onClick={saveAttendance}>
              {busy === 'attendance-save' ? 'Saving…' : 'Save Attendance'}
            </button>
            <button
              type="button"
              className="secondary"
              disabled={Boolean(busy)}
              onClick={() => run('attendance-finalize', async () => {
                const list = Object.entries(decisions).map(([key, present]) => {
                  const [entryId, userId] = key.split(':');
                  return { entryId, userId, present };
                });
                if (list.length > 0) {
                  await api(`/organizer/events/${code}/attendance`, {
                    method: 'PUT',
                    body: { decisions: list },
                  });
                }
                await api(`/organizer/events/${code}/attendance/finalize`, { method: 'POST' });
              }, `Attendance for ${code} is final.`)}
            >
              {busy === 'attendance-finalize' ? 'Finalizing…' : 'Finalize Attendance'}
            </button>
          </div>
        )}
        {attendanceStatus === 'final' && (attendance?.qualification || []).length > 0 && (
          <>
            <h3>Qualification</h3>
            <ul>
              {attendance.qualification.map((item) => (
                <li key={item.entryId}>
                  {item.teamName || item.captain.name}: {item.eligible ? 'eligible' : 'excluded'}
                  {' '}({item.presentCount} of {item.rosterSize} present, {item.requiredPresent} required
                  {item.captainPresent ? ', captain present' : ', captain absent'})
                  {item.reason ? ` — ${item.reason}` : ''}
                </li>
              ))}
            </ul>
          </>
        )}
      </section>

      {isCompetition && (
        <section className="section-card" id="evaluation-progress">
          <h2>Evaluation Progress</h2>
          {progress ? (
            <>
              <p>
                Attendance: {progress.attendanceStatus} · Judges assigned: {progress.judgesAssigned}
                {' '}· Eligible teams: {progress.eligibleTeams}
                {' '}· {progress.complete ? 'All evaluations submitted.' : 'Evaluations incomplete.'}
                {progress.published ? ' Results published.' : ''}
              </p>
              {(progress.progress || []).length === 0 && <p>No eligible teams yet.</p>}
              {(progress.progress || []).length > 0 && (
                <div className="table-wrap">
                  <table>
                    <thead><tr><th>Team</th><th>Submitted Evaluations</th></tr></thead>
                    <tbody>
                      {progress.progress.map((item) => (
                        <tr key={item.entryId}>
                          <td>{item.teamName || item.entryId}</td>
                          <td>{item.submittedCount} of {item.requiredCount}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              <ExcludedList excluded={progress.excluded} />
            </>
          ) : <p>Loading…</p>}
        </section>
      )}

      {isCompetition && (
        <section className="section-card" id="results">
          <h2>Results</h2>
          <p>Publish once every eligible team has three submitted evaluations and at least one
            team qualifies. Publication creates an immutable ranking version.</p>
          <div className="actions" style={{ marginBottom: '1rem' }}>
            <button
              type="button"
              disabled={Boolean(busy) || Boolean(publishLockedReason)}
              title={publishLockedReason || undefined}
              onClick={() => run('publish-results',
                () => api(`/organizer/events/${code}/publish-results`, { method: 'POST' }),
                `Results for ${code} published.`)}
            >
              {busy === 'publish-results' ? 'Publishing…' : 'Publish Results'}
            </button>
            <Link className="button secondary" to={`/results?code=${code}`}>Public Results</Link>
          </div>
          {publishLockedReason && <p>{publishLockedReason}</p>}
          {results && !results.published && <p>Results have not been published yet.</p>}
          {results?.versions?.length > 0 && (
            <div className="filters">
              <div className="field">
                <label htmlFor="organizerResultsVersion">Publication Version</label>
                <select
                  id="organizerResultsVersion"
                  value={resultsVersion}
                  onChange={(e) => chooseResultsVersion(e.target.value)}
                >
                  <option value="">Latest version</option>
                  {results.versions.map((v) => (
                    <option key={v.version} value={v.version}>
                      Version {v.version} — {formatDateTime(v.publishedAt)}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          )}
          {results?.ranking && (
            <>
              <p>Version {results.ranking.version} · Published: {formatDateTime(results.ranking.publishedAt)}</p>
              <RankingTable rows={results.rows || results.ranking.rows} />
            </>
          )}
          <ExcludedList excluded={results?.excluded} />
        </section>
      )}
    </main>
  );
}
