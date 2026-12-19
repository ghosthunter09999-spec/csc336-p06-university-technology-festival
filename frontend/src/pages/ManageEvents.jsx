import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, formatDateTime, toPktInputValue } from '../services/api.js';

const EMPTY_FORM = {
  code: '', title: '', description: '', format: 'Workshop',
  capacity: 30, fee: 0, opening: '', closing: '',
};

export default function ManageEvents() {
  const [events, setEvents] = useState([]);
  const [festival, setFestival] = useState(null);
  const [search, setSearch] = useState('');
  const [form, setForm] = useState(null); // null = form hidden
  const [editingCode, setEditingCode] = useState(null);
  const [editingOpened, setEditingOpened] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [busy, setBusy] = useState('');

  const load = useCallback(async () => {
    try {
      const data = await api(`/organizer/events?search=${encodeURIComponent(search)}`);
      setEvents(data.events);
      setFestival(data.festival);
    } catch (err) {
      setError(err.message);
    }
  }, [search]);

  useEffect(() => { load(); }, [load]);

  function change(name, value) {
    setForm((current) => ({ ...current, [name]: value }));
  }

  function startCreate() {
    setForm(EMPTY_FORM);
    setEditingCode(null);
    setEditingOpened(false);
    setError('');
    setSuccess('');
  }

  function startEdit(event) {
    setForm({
      code: event.code,
      title: event.title,
      description: event.description,
      format: event.format,
      capacity: event.capacity,
      fee: event.fee,
      opening: toPktInputValue(event.opening),
      closing: toPktInputValue(event.closing),
    });
    setEditingCode(event.code);
    setEditingOpened(event.status === 'published' && festival && new Date(festival.clock) >= new Date(event.opening));
    setError('');
    setSuccess('');
  }

  async function handleSave(e) {
    e.preventDefault();
    if (busy) return;
    setBusy('save');
    setError('');
    setSuccess('');
    const body = { ...form, capacity: Number(form.capacity), fee: Number(form.fee) };
    try {
      if (editingCode) {
        await api(`/organizer/events/${editingCode}`, { method: 'PUT', body });
        setSuccess(`Event ${editingCode} saved.`);
      } else {
        await api('/organizer/events', { method: 'POST', body });
        setSuccess(`Event ${form.code} created as a draft.`);
      }
      setForm(null);
      setEditingCode(null);
      await load();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy('');
    }
  }

  async function handlePublishToggle(event) {
    if (busy) return;
    setBusy(`publish-${event.code}`);
    setError('');
    setSuccess('');
    const action = event.status === 'published' ? 'unpublish' : 'publish';
    try {
      await api(`/organizer/events/${event.code}/${action}`, { method: 'POST' });
      setSuccess(`Event ${event.code} ${action === 'publish' ? 'published' : 'unpublished'}.`);
      await load();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy('');
    }
  }

  return (
    <main className="page">
      <h1>Manage Events</h1>
      {festival && <p>Current Festival Time: {formatDateTime(festival.clock)}</p>}
      {error && <p className="error">{error}</p>}
      {success && <p className="success">{success}</p>}

      <div className="filters">
        <div className="field">
          <label htmlFor="search">Search by Title or Code</label>
          <input id="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Title or code" />
        </div>
        <button type="button" onClick={startCreate}>Create Event</button>
      </div>

      {form && (
        <form className="form-card" onSubmit={handleSave} style={{ marginBottom: '1.5rem' }}>
          <h2>{editingCode ? `Edit Event ${editingCode}` : 'Create Event'}</h2>
          {editingOpened && <p>After a published event opens, only title and description remain editable.</p>}
          <div className="field">
            <label htmlFor="code">Code</label>
            <input id="code" value={form.code} onChange={(e) => change('code', e.target.value)} disabled={Boolean(editingCode)} required />
          </div>
          <div className="field">
            <label htmlFor="title">Title</label>
            <input id="title" value={form.title} onChange={(e) => change('title', e.target.value)} required />
          </div>
          <div className="field">
            <label htmlFor="description">Description</label>
            <textarea id="description" value={form.description} onChange={(e) => change('description', e.target.value)} required />
          </div>
          <div className="field">
            <label htmlFor="format">Format</label>
            <select id="format" value={form.format} onChange={(e) => change('format', e.target.value)} disabled={editingOpened}>
              <option value="Workshop">Workshop</option>
              <option value="Competition">Competition</option>
            </select>
          </div>
          <div className="field">
            <label htmlFor="capacity">Capacity</label>
            <input id="capacity" type="number" min="1" max="30" step="1" value={form.capacity} onChange={(e) => change('capacity', e.target.value)} disabled={editingOpened} required />
          </div>
          <div className="field">
            <label htmlFor="fee">Entry Fee</label>
            <input id="fee" type="number" min="0" max="4000" step="1" value={form.fee} onChange={(e) => change('fee', e.target.value)} disabled={editingOpened} required />
          </div>
          <div className="field">
            <label htmlFor="opening">Opening</label>
            <input id="opening" type="datetime-local" step="60" value={form.opening} onChange={(e) => change('opening', e.target.value)} disabled={editingOpened} required />
          </div>
          <div className="field">
            <label htmlFor="closing">Closing</label>
            <input id="closing" type="datetime-local" step="60" value={form.closing} onChange={(e) => change('closing', e.target.value)} disabled={editingOpened} required />
          </div>
          <div className="actions">
            <button type="submit" disabled={Boolean(busy)}>{busy === 'save' ? 'Saving…' : 'Save'}</button>
            <button type="button" className="secondary" onClick={() => { setForm(null); setEditingCode(null); }}>Cancel</button>
          </div>
        </form>
      )}

      {events.length === 0 && <p>No events found.</p>}
      <div className="table-wrap">
        <table>
          <thead>
            <tr><th>Code</th><th>Title</th><th>Format</th><th>Entry Fee</th><th>Opening</th><th>Closing</th><th>State</th><th>Occupancy</th><th>Vacancies</th><th>Queue Size</th><th>Actions</th></tr>
          </thead>
          <tbody>
            {events.map((event) => (
              <tr key={event.code}>
                <td><Link to={`/events/${event.code}`}>{event.code}</Link></td>
                <td>{event.title}</td>
                <td>{event.format}</td>
                <td>PKR {event.fee}</td>
                <td>{formatDateTime(event.opening)}</td>
                <td>{formatDateTime(event.closing)}</td>
                <td><span className={`badge badge-${event.state.toLowerCase()}`}>State: {event.state}</span></td>
                <td>{event.registration ? event.registration.occupancy : '—'}</td>
                <td>{event.registration ? event.registration.vacancies : '—'}</td>
                <td>{event.registration ? event.registration.queueSize : '—'}</td>
                <td>
                  <div className="actions" style={{ marginTop: 0 }}>
                    {!event.cancelled && (
                      <button type="button" className="secondary" onClick={() => startEdit(event)}>Edit</button>
                    )}
                    {event.status === 'published' && !event.cancelled ? (
                      <>
                        <Link className="button secondary" to={`/manage-events/${event.code}/claims`}>Claims</Link>
                        <Link className="button secondary" to={`/manage-events/${event.code}/program`}>Schedule / Judges / Attendance / Results</Link>
                      </>
                    ) : event.cancelled
                      ? <span>Cancelled — cannot be reopened</span>
                      : <span>Claims available after publishing</span>}
                    {!event.cancelled && (event.status === 'draft'
                      ? <button type="button" disabled={Boolean(busy)} onClick={() => handlePublishToggle(event)}>Publish</button>
                      : <button type="button" disabled={Boolean(busy)} onClick={() => handlePublishToggle(event)}>Unpublish</button>)}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </main>
  );
}
