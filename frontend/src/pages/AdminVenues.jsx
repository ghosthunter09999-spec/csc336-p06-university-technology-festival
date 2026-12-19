import { useCallback, useEffect, useState } from 'react';
import { api } from '../services/api.js';
import { ConflictList } from '../components/ProgramBits.jsx';

export default function AdminVenues() {
  const [venues, setVenues] = useState(null);
  const [form, setForm] = useState({ code: '', name: '', seats: '' });
  const [editing, setEditing] = useState(null); // {code,name,seats}
  const [busy, setBusy] = useState('');
  const [conflicts, setConflicts] = useState(null);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  const load = useCallback(async () => {
    try {
      const data = await api('/admin/venues');
      setVenues(data.venues || []);
    } catch (err) {
      setError(err.message);
    }
  }, []);
  useEffect(() => { load(); }, [load]);

  async function run(action, work, successMessage) {
    if (busy) return;
    setBusy(action);
    setError('');
    setSuccess('');
    setConflicts(null);
    try {
      await work();
      setSuccess(successMessage);
      await load();
    } catch (err) {
      setError(err.message);
      if (err.conflicts) setConflicts(err.conflicts);
    } finally {
      setBusy('');
    }
  }

  function createVenue(e) {
    e.preventDefault();
    run('create', async () => {
      await api('/admin/venues', {
        method: 'POST',
        body: { code: form.code.trim(), name: form.name.trim(), seats: Number(form.seats) },
      });
      setForm({ code: '', name: '', seats: '' });
    }, `Venue ${form.code.trim()} created.`);
  }

  function saveVenue(e) {
    e.preventDefault();
    run(`edit-${editing.code}`, async () => {
      await api(`/admin/venues/${editing.code}`, {
        method: 'PUT',
        body: { name: editing.name.trim(), seats: Number(editing.seats) },
      });
      setEditing(null);
    }, `Venue ${editing.code} saved.`);
  }

  function deleteVenue(venue) {
    if (!window.confirm(`Delete venue ${venue.code} (${venue.name})?`)) return;
    run(`delete-${venue.code}`,
      () => api(`/admin/venues/${venue.code}`, { method: 'DELETE' }),
      `Venue ${venue.code} deleted.`);
  }

  return (
    <main className="page">
      <h1>Venues</h1>
      {error && <p className="error">{error}</p>}
      <ConflictList conflicts={conflicts} />
      {success && <p className="success">{success}</p>}
      <p>Venue codes are unique (case-insensitive) and immutable. Seats must be positive;
        reducing seats below an allocated event&apos;s need is rejected, and a venue with
        allocated events cannot be deleted.</p>

      <form className="form-card" onSubmit={createVenue} style={{ marginBottom: '1.5rem' }}>
        <h2>Create Venue</h2>
        <div className="field">
          <label htmlFor="venueCode">Code</label>
          <input id="venueCode" value={form.code} onChange={(e) => setForm({ ...form, code: e.target.value })} required />
        </div>
        <div className="field">
          <label htmlFor="venueName">Name</label>
          <input id="venueName" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} required />
        </div>
        <div className="field">
          <label htmlFor="venueSeats">Seats</label>
          <input
            id="venueSeats" type="number" min="1" step="1" value={form.seats}
            onChange={(e) => setForm({ ...form, seats: e.target.value })} required
          />
        </div>
        <button type="submit" disabled={Boolean(busy)}>{busy === 'create' ? 'Creating…' : 'Create Venue'}</button>
      </form>

      {editing && (
        <form className="form-card" onSubmit={saveVenue} style={{ marginBottom: '1.5rem' }}>
          <h2>Edit Venue {editing.code}</h2>
          <div className="field">
            <label htmlFor="editVenueCode">Code</label>
            <input id="editVenueCode" value={editing.code} disabled />
          </div>
          <div className="field">
            <label htmlFor="editVenueName">Name</label>
            <input
              id="editVenueName" value={editing.name}
              onChange={(e) => setEditing({ ...editing, name: e.target.value })} required
            />
          </div>
          <div className="field">
            <label htmlFor="editVenueSeats">Seats</label>
            <input
              id="editVenueSeats" type="number" min="1" step="1" value={editing.seats}
              onChange={(e) => setEditing({ ...editing, seats: e.target.value })} required
            />
          </div>
          <div className="actions">
            <button type="submit" disabled={Boolean(busy)}>Save</button>
            <button type="button" className="secondary" onClick={() => setEditing(null)}>Cancel</button>
          </div>
        </form>
      )}

      {!venues && !error && <p>Loading…</p>}
      {venues && venues.length === 0 && <p>No venues yet.</p>}
      {venues && venues.length > 0 && (
        <div className="table-wrap">
          <table>
            <thead>
              <tr><th>Code</th><th>Name</th><th>Seats</th><th>Allocated Events</th><th>Actions</th></tr>
            </thead>
            <tbody>
              {venues.map((venue) => (
                <tr key={venue.code}>
                  <td>{venue.code}</td>
                  <td>{venue.name}</td>
                  <td>{venue.seats}</td>
                  <td>
                    {venue.allocationCount ?? 0}
                    {venue.allocatedEventCodes?.length ? ` (${venue.allocatedEventCodes.join(', ')})` : ''}
                  </td>
                  <td>
                    <div className="actions" style={{ marginTop: 0 }}>
                      <button
                        type="button" className="secondary" disabled={Boolean(busy)}
                        onClick={() => setEditing({ code: venue.code, name: venue.name, seats: venue.seats })}
                      >
                        Edit
                      </button>
                      <button
                        type="button" className="danger" disabled={Boolean(busy)}
                        onClick={() => deleteVenue(venue)}
                      >
                        {busy === `delete-${venue.code}` ? 'Deleting…' : 'Delete'}
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </main>
  );
}
