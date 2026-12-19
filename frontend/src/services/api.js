const BASE = import.meta.env.VITE_API_URL || '/api';

export async function api(path, options = {}) {
  const token = localStorage.getItem('token');
  const response = await fetch(`${BASE}${path}`, {
    method: options.method || 'GET',
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const err = new Error(data.message || 'Something went wrong.');
    err.status = response.status;
    err.data = data;
    // Conflict payloads (allocation conflicts, obsolete version, superseded
    // ranking) ride along so pages can list affected records / current state.
    err.conflicts = data.conflicts || null;
    err.allocation = data.allocation || null;
    err.obsolete = Boolean(data.obsolete);
    err.superseded = Boolean(data.superseded);
    err.currentVersion = data.currentVersion ?? null;
    err.ranking = data.ranking || null;
    throw err;
  }
  return data;
}

export function formatDateTime(iso) {
  if (!iso) return '';
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Karachi',
    day: '2-digit', month: 'short', year: 'numeric',
    hour: '2-digit', minute: '2-digit', hour12: true,
  }).format(new Date(iso)) + ' PKT';
}

export function formatDate(dateString) {
  if (!dateString) return '';
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: 'UTC', day: '2-digit', month: 'short', year: 'numeric',
  }).format(new Date(`${dateString}T00:00:00Z`));
}

// Convert an ISO instant to a Pakistan wall-clock datetime-local value.
export function toPktInputValue(iso) {
  if (!iso) return '';
  return new Date(new Date(iso).getTime() + 5 * 60 * 60 * 1000).toISOString().slice(0, 16);
}

export function roleHome(role) {
  if (role === 'organizer') return '/organizer-dashboard';
  if (role === 'admin') return '/admin-dashboard';
  if (role === 'judge') return '/judge';
  return '/participant-dashboard';
}
