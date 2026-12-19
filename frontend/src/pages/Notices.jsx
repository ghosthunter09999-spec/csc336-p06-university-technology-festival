import { useCallback, useEffect, useState } from 'react';
import { api, formatDateTime } from '../services/api.js';

export default function Notices() {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');

  const load = useCallback(() => {
    api('/participant/notices').then(setData).catch((err) => setError(err.message));
  }, []);
  useEffect(load, [load]);

  async function markRead(notice) {
    try {
      await api(`/participant/notices/${notice.id}/read`, { method: 'POST' });
      load();
    } catch (err) {
      setError(err.message);
    }
  }

  return (
    <main className="page">
      <h1>Notices</h1>
      {error && <p className="error">{error}</p>}
      {data && <p>Unread notices: {data.unreadCount}</p>}
      {data && data.notices.length === 0 && <p>No notices yet.</p>}
      <div className="grid">
        {data?.notices.map((notice) => (
          <article className="card" key={notice.id}>
            <div className="card-head">
              <span className="code">{notice.eventCode || 'Festival'}</span>
              <span className="badge">Status: {notice.read ? 'read' : 'unread'}</span>
            </div>
            <p>{notice.message}</p>
            {notice.reason && <p>Reason: {notice.reason}</p>}
            <p>Date: {formatDateTime(notice.date)}</p>
            {!notice.read && (
              <div className="actions">
                <button type="button" onClick={() => markRead(notice)}>Mark as Read</button>
              </div>
            )}
          </article>
        ))}
      </div>
    </main>
  );
}
