import { useCallback, useEffect, useState } from 'react';
import { api } from '../services/api.js';

export default function Users() {
  const [users, setUsers] = useState([]);
  const [search, setSearch] = useState('');
  const [roleFilter, setRoleFilter] = useState('');
  const [form, setForm] = useState({ name: '', email: '', password: '', role: 'organizer' });
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  const load = useCallback(async () => {
    try {
      const params = new URLSearchParams({ search, role: roleFilter });
      const data = await api(`/admin/users?${params}`);
      setUsers(data.users);
    } catch (err) {
      setError(err.message);
    }
  }, [search, roleFilter]);

  useEffect(() => { load(); }, [load]);

  function change(name, value) {
    setForm((current) => ({ ...current, [name]: value }));
  }

  async function handleCreate(e) {
    e.preventDefault();
    setError('');
    setSuccess('');
    try {
      await api('/admin/users', { method: 'POST', body: form });
      setSuccess(`User ${form.email} created.`);
      setForm({ name: '', email: '', password: '', role: 'organizer' });
      await load();
    } catch (err) {
      setError(err.message);
    }
  }

  return (
    <main className="page">
      <h1>Users</h1>
      {error && <p className="error">{error}</p>}
      {success && <p className="success">{success}</p>}

      <form className="form-card" onSubmit={handleCreate} style={{ marginBottom: '1.5rem' }}>
        <h2>Create User</h2>
        <div className="field">
          <label htmlFor="name">Name</label>
          <input id="name" value={form.name} onChange={(e) => change('name', e.target.value)} required />
        </div>
        <div className="field">
          <label htmlFor="email">Email</label>
          <input id="email" type="email" value={form.email} onChange={(e) => change('email', e.target.value)} required />
        </div>
        <div className="field">
          <label htmlFor="password">Password</label>
          <input id="password" type="password" value={form.password} onChange={(e) => change('password', e.target.value)} required />
        </div>
        <div className="field">
          <label htmlFor="role">Role</label>
          <select id="role" value={form.role} onChange={(e) => change('role', e.target.value)}>
            <option value="organizer">organizer</option>
            <option value="judge">judge</option>
          </select>
        </div>
        <button type="submit">Create User</button>
      </form>

      <div className="filters">
        <div className="field">
          <label htmlFor="search">Search by Name or Email</label>
          <input id="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Name or email" />
        </div>
        <div className="field">
          <label htmlFor="roleFilter">Role</label>
          <select id="roleFilter" value={roleFilter} onChange={(e) => setRoleFilter(e.target.value)}>
            <option value="">All Roles</option>
            <option value="participant">participant</option>
            <option value="organizer">organizer</option>
            <option value="admin">admin</option>
            <option value="judge">judge</option>
          </select>
        </div>
      </div>

      {users.length === 0 && <p>No users found.</p>}
      <div className="table-wrap">
        <table>
          <thead>
            <tr><th>Name</th><th>Email</th><th>Role</th><th>University</th><th>Academic Division</th></tr>
          </thead>
          <tbody>
            {users.map((user) => (
              <tr key={user.id}>
                <td>{user.name}</td>
                <td>{user.email}</td>
                <td>{user.role}</td>
                <td>{user.university}</td>
                <td>{user.academicDivision}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </main>
  );
}
