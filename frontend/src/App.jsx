import { useState } from 'react';
import { Link, NavLink, Navigate, Route, Routes, useNavigate } from 'react-router-dom';
import { useAuth } from './services/AuthContext.jsx';
import Home from './pages/Home.jsx';
import Events from './pages/Events.jsx';
import EventDetails from './pages/EventDetails.jsx';
import SignIn from './pages/SignIn.jsx';
import Register from './pages/Register.jsx';
import ParticipantDashboard from './pages/ParticipantDashboard.jsx';
import MyProfile from './pages/MyProfile.jsx';
import OrganizerDashboard from './pages/OrganizerDashboard.jsx';
import ManageEvents from './pages/ManageEvents.jsx';
import AdminDashboard from './pages/AdminDashboard.jsx';
import Users from './pages/Users.jsx';

function Protected({ roles, children }) {
  const { user } = useAuth();
  if (!user) {
    return (
      <main className="page">
        <p className="error">You must sign in to access this view.</p>
        <p><Link className="button" to="/sign-in">Sign In</Link></p>
      </main>
    );
  }
  if (roles && !roles.includes(user.role)) {
    return (
      <main className="page">
        <p className="error">This view is not permitted for the {user.role} role.</p>
      </main>
    );
  }
  return children;
}

function Navigation() {
  const { user, signOut } = useAuth();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const close = () => setOpen(false);

  function handleSignOut() {
    signOut();
    close();
    navigate('/');
  }

  return (
    <header className="site-header">
      <Link to="/" className="brand" onClick={close}>University Technology Festival</Link>
      <button type="button" className="menu-button" aria-label="Toggle menu" onClick={() => setOpen(!open)}>
        Menu
      </button>
      <nav className={open ? 'nav open' : 'nav'}>
        <NavLink to="/" onClick={close}>Home</NavLink>
        <NavLink to="/events" onClick={close}>Events</NavLink>
        {!user && <NavLink to="/register" onClick={close}>Register</NavLink>}
        {!user && <NavLink to="/sign-in" onClick={close}>Sign In</NavLink>}
        {user?.role === 'participant' && <NavLink to="/participant-dashboard" onClick={close}>Participant Dashboard</NavLink>}
        {(user?.role === 'participant' || user?.role === 'judge') && <NavLink to="/my-profile" onClick={close}>My Profile</NavLink>}
        {user?.role === 'organizer' && <NavLink to="/organizer-dashboard" onClick={close}>Organizer Dashboard</NavLink>}
        {user?.role === 'organizer' && <NavLink to="/manage-events" onClick={close}>Manage Events</NavLink>}
        {user?.role === 'admin' && <NavLink to="/admin-dashboard" onClick={close}>Admin Dashboard</NavLink>}
        {user?.role === 'admin' && <NavLink to="/users" onClick={close}>Users</NavLink>}
        {user && <span className="nav-user">{user.name} ({user.role})</span>}
        {user && <button type="button" onClick={handleSignOut}>Sign Out</button>}
      </nav>
    </header>
  );
}

export default function App() {
  return (
    <>
      <Navigation />
      <Routes>
        <Route path="/" element={<Home />} />
        <Route path="/events" element={<Events />} />
        <Route path="/events/:code" element={<EventDetails />} />
        <Route path="/sign-in" element={<SignIn />} />
        <Route path="/register" element={<Register />} />
        <Route path="/participant-dashboard" element={<Protected roles={['participant']}><ParticipantDashboard /></Protected>} />
        <Route path="/my-profile" element={<Protected roles={['participant', 'judge']}><MyProfile /></Protected>} />
        <Route path="/organizer-dashboard" element={<Protected roles={['organizer']}><OrganizerDashboard /></Protected>} />
        <Route path="/manage-events" element={<Protected roles={['organizer']}><ManageEvents /></Protected>} />
        <Route path="/admin-dashboard" element={<Protected roles={['admin']}><AdminDashboard /></Protected>} />
        <Route path="/users" element={<Protected roles={['admin']}><Users /></Protected>} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
      <footer className="site-footer">
        <strong>University Technology Festival</strong> · Profile ID: P06 · Workshops &amp; Competitions
      </footer>
    </>
  );
}
