import { useEffect, useState } from 'react';
import { api } from '../services/api.js';
import EventCard from '../components/EventCard.jsx';

const DEFAULT_FILTERS = { search: '', format: '', state: '', sort: 'default' };

export default function Events() {
  const [filters, setFilters] = useState(DEFAULT_FILTERS);
  const [page, setPage] = useState(1);
  const [data, setData] = useState(null);
  const [error, setError] = useState('');

  useEffect(() => {
    const params = new URLSearchParams({ ...filters, page: String(page) });
    api(`/events?${params}`)
      .then((result) => { setData(result); setError(''); })
      .catch((err) => setError(err.message));
  }, [filters, page]);

  function changeFilter(name, value) {
    setFilters((current) => ({ ...current, [name]: value }));
    setPage(1); // Changing any filter or sort returns to page one.
  }

  function clearFilters() {
    setFilters(DEFAULT_FILTERS);
    setPage(1);
  }

  return (
    <main className="page">
      <h1>Events</h1>
      {error && <p className="error">{error}</p>}
      <div className="filters">
        <div className="field">
          <label htmlFor="search">Search by Title</label>
          <input id="search" value={filters.search} onChange={(e) => changeFilter('search', e.target.value)} placeholder="Title" />
        </div>
        <div className="field">
          <label htmlFor="format">Format</label>
          <select id="format" value={filters.format} onChange={(e) => changeFilter('format', e.target.value)}>
            <option value="">All Formats</option>
            <option value="Workshop">Workshop</option>
            <option value="Competition">Competition</option>
          </select>
        </div>
        <div className="field">
          <label htmlFor="state">State</label>
          <select id="state" value={filters.state} onChange={(e) => changeFilter('state', e.target.value)}>
            <option value="">All States</option>
            <option value="Upcoming">Upcoming</option>
            <option value="Open">Open</option>
            <option value="Closed">Closed</option>
          </select>
        </div>
        <div className="field">
          <label htmlFor="sort">Sort</label>
          <select id="sort" value={filters.sort} onChange={(e) => changeFilter('sort', e.target.value)}>
            <option value="default">Default</option>
            <option value="feeAsc">Entry Fee: Low to High</option>
            <option value="feeDesc">Entry Fee: High to Low</option>
            <option value="closingAsc">Closing Time: Earliest First</option>
            <option value="closingDesc">Closing Time: Latest First</option>
          </select>
        </div>
        <button type="button" className="secondary" onClick={clearFilters}>Clear Filters</button>
      </div>

      <p>{data ? `${data.total} event${data.total === 1 ? '' : 's'} found` : 'Loading…'}</p>
      {data && data.total === 0 && <p>No events match your filters.</p>}
      <div className="grid">
        {data?.events.map((event) => <EventCard key={event.code} event={event} />)}
      </div>
      {data && data.totalPages > 1 && (
        <div className="pagination">
          <button type="button" disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</button>
          <span>Page {data.page} of {data.totalPages}</span>
          <button type="button" disabled={page >= data.totalPages} onClick={() => setPage(page + 1)}>Next</button>
        </div>
      )}
    </main>
  );
}
