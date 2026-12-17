import { useState } from 'react';
import { useAuth } from '../services/AuthContext.jsx';
import { api } from '../services/api.js';

export default function MyProfile() {
  const { user, updateUser } = useAuth();
  const [name, setName] = useState(user.name);
  const [university, setUniversity] = useState(user.university || '');
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  async function handleSubmit(e) {
    e.preventDefault();
    setError('');
    setSuccess('');
    try {
      const data = await api('/auth/profile', { method: 'PUT', body: { name, university } });
      updateUser(data.user);
      setSuccess('Profile saved.');
    } catch (err) {
      setError(err.message);
    }
  }

  return (
    <main className="page">
      <h1>My Profile</h1>
      {error && <p className="error">{error}</p>}
      {success && <p className="success">{success}</p>}
      <dl className="details" style={{ marginBottom: '1.5rem' }}>
        <dt>Name</dt><dd>{user.name}</dd>
        <dt>Email</dt><dd>{user.email}</dd>
        <dt>Role</dt><dd>{user.role}</dd>
        {user.university && <><dt>University</dt><dd>{user.university}</dd></>}
        {user.academicDivision && <><dt>Academic Division</dt><dd>{user.academicDivision}</dd></>}
      </dl>
      {user.role === 'participant' && (
        <form className="form-card" onSubmit={handleSubmit}>
          <div className="field">
            <label htmlFor="name">Name</label>
            <input id="name" value={name} onChange={(e) => setName(e.target.value)} required />
          </div>
          <div className="field">
            <label htmlFor="university">University</label>
            <input id="university" value={university} onChange={(e) => setUniversity(e.target.value)} required />
          </div>
          <button type="submit">Save</button>
        </form>
      )}
    </main>
  );
}
