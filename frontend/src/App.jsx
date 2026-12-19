import { useEffect, useState } from 'react';
import { Link, NavLink, Navigate, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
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
import MyEntries from './pages/MyEntries.jsx';
import MyTeams from './pages/MyTeams.jsx';
import Notices from './pages/Notices.jsx';
import OrganizerClaims from './pages/OrganizerClaims.jsx';
import Program from './pages/Program.jsx';
import Results from './pages/Results.jsx';
import MySchedule from './pages/MySchedule.jsx';
import MyStatements from './pages/MyStatements.jsx';
import MyResults from './pages/MyResults.jsx';
import OrganizerEventProgram from './pages/OrganizerEventProgram.jsx';
import AdminVenues from './pages/AdminVenues.jsx';
import AdminPayments from './pages/AdminPayments.jsx';
import AdminReports from './pages/AdminReports.jsx';
import AdminAudit from './pages/AdminAudit.jsx';
import AdminAppeals from './pages/AdminAppeals.jsx';
import JudgeDashboard from './pages/JudgeDashboard.jsx';
import { api } from './services/api.js';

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
  const location = useLocation();
  const [open, setOpen] = useState(false);
  const [unread, setUnread] = useState(0);
  const close = () => setOpen(false);

  // Refetch on every route change so Mark as Read (and new notices)
  // are reflected in the nav count immediately.
  useEffect(() => {
    if (user?.role !== 'participant') { setUnread(0); return; }
    api('/participant/notices')
      .then((data) => setUnread(data.unreadCount))
      .catch(() => setUnread(0));
  }, [user, location.pathname]);

  function handleSignOut() {
    signOut();
    close();
    navigate('/');
  }

  return (
    <header className="site-header">
      <Link to="/" className="brand" onClick={close}>
        <span className="brand-mark" aria-hidden="true">⚡</span>
        <span className="brand-text">University Technology Festival<span className="brand-sub">Profile P06</span></span>
      </Link>
      <button type="button" className="menu-button" aria-label="Toggle menu" onClick={() => setOpen(!open)}>
        Menu
      </button>
      <nav className={open ? 'nav open' : 'nav'}>
        <NavLink to="/" onClick={close}>Home</NavLink>
        <NavLink to="/events" onClick={close}>Events</NavLink>
        <NavLink to="/program" onClick={close}>Program</NavLink>
        <NavLink to="/results" onClick={close}>Results</NavLink>
        {!user && <NavLink to="/register" onClick={close}>Register</NavLink>}
        {!user && <NavLink to="/sign-in" onClick={close}>Sign In</NavLink>}
        {user?.role === 'participant' && <NavLink to="/participant-dashboard" onClick={close}>Participant Dashboard</NavLink>}
        {user?.role === 'participant' && <NavLink to="/my-entries" onClick={close}>My Entries</NavLink>}
        {user?.role === 'participant' && <NavLink to="/my-teams" onClick={close}>My Teams</NavLink>}
        {user?.role === 'participant' && <NavLink to="/my-schedule" onClick={close}>My Schedule</NavLink>}
        {user?.role === 'participant' && <NavLink to="/my-statements" onClick={close}>My Statements</NavLink>}
        {user?.role === 'participant' && <NavLink to="/my-results" onClick={close}>My Results</NavLink>}
        {user?.role === 'participant' && <NavLink to="/notices" onClick={close}>Notices ({unread}){unread > 0 && <span className="unread-dot" aria-hidden="true" />}</NavLink>}
        {(user?.role === 'participant' || user?.role === 'judge') && <NavLink to="/my-profile" onClick={close}>My Profile</NavLink>}
        {user?.role === 'organizer' && <NavLink to="/organizer-dashboard" onClick={close}>Organizer Dashboard</NavLink>}
        {user?.role === 'organizer' && <NavLink to="/manage-events" onClick={close}>Manage Events</NavLink>}
        {user?.role === 'admin' && <NavLink to="/admin-dashboard" onClick={close}>Admin Dashboard</NavLink>}
        {user?.role === 'admin' && <NavLink to="/users" onClick={close}>Users</NavLink>}
        {user?.role === 'admin' && <NavLink to="/admin/venues" onClick={close}>Venues</NavLink>}
        {user?.role === 'admin' && <NavLink to="/admin/payments" onClick={close}>Payments</NavLink>}
        {user?.role === 'admin' && <NavLink to="/admin/reports" onClick={close}>Reports</NavLink>}
        {user?.role === 'admin' && <NavLink to="/admin/audit" onClick={close}>Audit</NavLink>}
        {user?.role === 'admin' && <NavLink to="/admin/appeals" onClick={close}>Appeals</NavLink>}
        {user?.role === 'judge' && <NavLink to="/judge" onClick={close}>Judge Dashboard</NavLink>}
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
        <Route path="/program" element={<Program />} />
        <Route path="/results" element={<Results />} />
        <Route path="/sign-in" element={<SignIn />} />
        <Route path="/register" element={<Register />} />
        <Route path="/participant-dashboard" element={<Protected roles={['participant']}><ParticipantDashboard /></Protected>} />
        <Route path="/my-profile" element={<Protected roles={['participant', 'judge']}><MyProfile /></Protected>} />
        <Route path="/organizer-dashboard" element={<Protected roles={['organizer']}><OrganizerDashboard /></Protected>} />
        <Route path="/manage-events" element={<Protected roles={['organizer']}><ManageEvents /></Protected>} />
        <Route path="/admin-dashboard" element={<Protected roles={['admin']}><AdminDashboard /></Protected>} />
        <Route path="/users" element={<Protected roles={['admin']}><Users /></Protected>} />
        <Route path="/my-entries" element={<Protected roles={['participant']}><MyEntries /></Protected>} />
        <Route path="/my-teams" element={<Protected roles={['participant']}><MyTeams /></Protected>} />
        <Route path="/notices" element={<Protected roles={['participant']}><Notices /></Protected>} />
        <Route path="/manage-events/:code/claims" element={<Protected roles={['organizer']}><OrganizerClaims /></Protected>} />
        <Route path="/my-schedule" element={<Protected roles={['participant']}><MySchedule /></Protected>} />
        <Route path="/my-statements" element={<Protected roles={['participant']}><MyStatements /></Protected>} />
        <Route path="/my-results" element={<Protected roles={['participant']}><MyResults /></Protected>} />
        <Route path="/manage-events/:code/program" element={<Protected roles={['organizer']}><OrganizerEventProgram /></Protected>} />
        <Route path="/admin/venues" element={<Protected roles={['admin']}><AdminVenues /></Protected>} />
        <Route path="/admin/payments" element={<Protected roles={['admin']}><AdminPayments /></Protected>} />
        <Route path="/admin/reports" element={<Protected roles={['admin']}><AdminReports /></Protected>} />
        <Route path="/admin/audit" element={<Protected roles={['admin']}><AdminAudit /></Protected>} />
        <Route path="/admin/appeals" element={<Protected roles={['admin']}><AdminAppeals /></Protected>} />
        <Route path="/judge" element={<Protected roles={['judge']}><JudgeDashboard /></Protected>} />
        <Route path="/judge/:code" element={<Protected roles={['judge']}><JudgeDashboard /></Protected>} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
      <footer className="site-footer">
        <span className="footer-mark" aria-hidden="true">⚡</span>
        <span className="footer-line"><strong>University Technology Festival</strong> · Profile ID: P06 · Workshops &amp; Competitions</span>
        <span className="footer-sub">Three days of coding, robotics, hackathons and ideas.</span>
      </footer>
    </>
  );
}
