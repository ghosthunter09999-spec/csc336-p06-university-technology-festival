import { Link } from 'react-router-dom';
import { formatDateTime } from '../services/api.js';
import { AllocationText } from './ProgramBits.jsx';

const EVENT_IMAGES = {
  COMP101: '/images/coding.webp', // Speed Coding Challenge
  COMP102: '/images/robotics.webp', // Robotics Race
  COMP201: '/images/hackathon.webp', // Hackathon
  COMP202: '/images/game-dev.webp', // Game Development Contest
  WORK101: '/images/workshop.webp', // Web Development Workshop
  WORK102: '/images/data-science.webp', // Data Science Workshop
  WORK201: '/images/cybersecurity.webp', // Cybersecurity Workshop
  WORK202: '/images/ai.webp', // Artificial Intelligence Workshop
};

const TITLE_IMAGES = [
  [/robot/i, '/images/robotics.webp'],
  [/hackathon/i, '/images/hackathon.webp'],
  [/game/i, '/images/game-dev.webp'],
  [/data/i, '/images/data-science.webp'],
  [/cyber|security/i, '/images/cybersecurity.webp'],
  [/artificial intelligence|\bAI\b|machine learning/i, '/images/ai.webp'],
  [/web|develop|coding|programming|tech/i, '/images/coding.webp'],
];

export function eventImage(event) {
  if (EVENT_IMAGES[event.code]) return EVENT_IMAGES[event.code];
  const match = TITLE_IMAGES.find(([pattern]) => pattern.test(event.title || ''));
  if (match) return match[1];
  if (event.format === 'Workshop') return '/images/workshop.webp';
  if (event.format === 'Competition') return '/images/coding.webp';
  return '/images/hero.webp';
}

export default function EventCard({ event }) {
  return (
    <article className="card">
      <Link to={`/events/${event.code}`}>
        <img className="card-image" src={eventImage(event)} alt={event.title} loading="lazy" />
      </Link>
      <div className="card-head">
        <span className="code">{event.code}</span>
        <span className={`badge badge-${event.state.toLowerCase()}`}>State: {event.state}</span>
      </div>
      <h3><Link to={`/events/${event.code}`}>{event.title}</Link></h3>
      <p>Format: {event.format}</p>
      <p>Entry Fee: PKR {event.fee}</p>
      <p>Closing: {formatDateTime(event.closing)}</p>
      <p>Session: <AllocationText event={event} /></p>
      {event.remainingPlaces !== undefined && event.remainingPlaces !== null && (
        <p>Remaining Places: {event.remainingPlaces}</p>
      )}
      {event.registration ? (
        <p>
          Vacancies: {event.registration.vacancies} · Queue Size: {event.registration.queueSize}
          {' '}· My Status: {event.registration.myStatus || 'Not entered'}
        </p>
      ) : (
        <p>My Status: Not entered</p>
      )}
    </article>
  );
}
