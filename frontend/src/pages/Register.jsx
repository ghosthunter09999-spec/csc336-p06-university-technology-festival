import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../services/AuthContext.jsx';

export default function Register() {
  const { register } = useAuth();
  const navigate = useNavigate();
  const [form, setForm] = useState({ name: '', email: '', password: '', university: '', academicDivision: 'A' });
  const [error, setError] = useState('');

  function change(name, value) {
    setForm((current) => ({ ...current, [name]: value }));
  }

  async function handleSubmit(e) {
    e.preventDefault();
    setError('');
    try {
      await register(form);
      navigate('/participant-dashboard');
    } catch (err) {
      setError(err.message);
    }
  }

  return (
    <main className="page">
      <h1>Register</h1>
      {error && <p className="error">{error}</p>}
      <form className="form-card" onSubmit={handleSubmit}>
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
          <label htmlFor="university">University</label>
          <input id="university" value={form.university} onChange={(e) => change('university', e.target.value)} required />
        </div>
        <div className="field">
          <label htmlFor="academicDivision">Academic Division</label>
          <select id="academicDivision" value={form.academicDivision} onChange={(e) => change('academicDivision', e.target.value)}>
            <option value="A">A</option>
            <option value="B">B</option>
            <option value="C">C</option>
          </select>
        </div>
        <button type="submit">Register</button>
      </form>
    </main>
  );
}
