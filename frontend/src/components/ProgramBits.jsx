import { Link } from 'react-router-dom';
import { formatDate, formatDateTime } from '../services/api.js';

export function money(value) {
  return `PKR ${value ?? 0}`;
}

export function score2(value) {
  if (value === null || value === undefined || value === '') return '—';
  const num = Number(value);
  return Number.isFinite(num) ? num.toFixed(2) : String(value);
}

// One-line session label: venue + festival day + PKT time, or Unscheduled.
export function allocationLabel(allocation) {
  if (!allocation) return 'Unscheduled';
  const venue = allocation.venue
    ? `${allocation.venue.name} (${allocation.venueCode})`
    : allocation.venueCode;
  return `${venue} · ${formatDate(allocation.day)} · ${allocation.start}–${allocation.end} PKT`;
}

export function AllocationText({ event }) {
  if (event?.cancelled) return <span>Cancelled</span>;
  if (event?.allocation) return <span>{allocationLabel(event.allocation)}</span>;
  return <span>Unscheduled</span>;
}

export function ConflictList({ conflicts }) {
  if (!conflicts || conflicts.length === 0) return null;
  return (
    <div className="error" role="alert">
      <p style={{ marginTop: 0 }}>Conflicting records:</p>
      <ul style={{ marginBottom: 0 }}>
        {conflicts.map((conflict, index) => (
          <li key={index}>
            {conflict.message || [
              conflict.type,
              conflict.eventCode,
              conflict.venueCode,
              conflict.memberName,
              conflict.judgeName,
              conflict.day && `${conflict.day} ${conflict.start || ''}–${conflict.end || ''}`,
              conflict.seatNeed !== undefined && `needs ${conflict.seatNeed} seats, venue has ${conflict.seats}`,
            ].filter(Boolean).join(' · ')}
          </li>
        ))}
      </ul>
    </div>
  );
}

export function RankingTable({ rows }) {
  if (!rows || rows.length === 0) return <p>No ranked teams in this version.</p>;
  return (
    <div className="table-wrap">
      <table>
        <thead>
          <tr>
            <th>Rank</th><th>Team</th><th>Captain</th>
            <th>Design Average</th><th>Execution Average</th><th>Impact Average</th>
            <th>Score</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.entryId}>
              <td>{row.rank}</td>
              <td>{row.teamName || row.captain?.name || '—'}</td>
              <td>{row.captain?.name || '—'}</td>
              <td>{score2(row.displayAverages?.design ?? row.averages?.design)}</td>
              <td>{score2(row.displayAverages?.execution ?? row.averages?.execution)}</td>
              <td>{score2(row.displayAverages?.impact ?? row.averages?.impact)}</td>
              <td>{score2(row.score ?? row.displayTotal)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function ExcludedList({ excluded }) {
  if (!excluded || excluded.length === 0) return null;
  return (
    <>
      <h3>Excluded Teams</h3>
      <ul>
        {excluded.map((item) => (
          <li key={item.entryId}>
            {item.teamName || item.captain?.name || item.entryId}
            {item.reason ? ` — ${item.reason}` : ''}
            {(item.reasons || []).length > 0 && !item.reason ? ` — ${item.reasons.join(' ')}` : ''}
          </li>
        ))}
      </ul>
    </>
  );
}

// Full money statement for one entry (participant + admin views share this).
export function StatementView({ statement }) {
  if (!statement) return null;
  const { entry, event, invoice } = statement;
  const installments = statement.refundInstallments || statement.installments || [];
  return (
    <div>
      <dl className="details" style={{ marginBottom: '1rem' }}>
        <dt>Event</dt>
        <dd>
          {event ? (
            <><Link to={`/events/${event.code}`}>{event.code}</Link> — {event.title} ({event.format})</>
          ) : entry?.eventCode}
          {event?.cancelled ? ' · Cancelled' : ''}
        </dd>
        <dt>Entry ID</dt><dd>{entry?.id}</dd>
        <dt>Entry Status</dt><dd>{entry?.status}</dd>
        {entry?.teamName && <><dt>Team</dt><dd>{entry.teamName}</dd></>}
        <dt>Captain / Payer</dt><dd>{entry?.captain?.name}{invoice?.payerName ? ` (${invoice.payerName})` : ''}</dd>
        <dt>Original Fee</dt><dd>{money(statement.originalFee)}</dd>
        <dt>Discount</dt><dd>{money(statement.discount)}</dd>
        <dt>Charge</dt><dd>{money(statement.charge)}</dd>
        <dt>Verified Amount</dt><dd>{money(statement.verifiedAmount)}</dd>
        <dt>Balance</dt><dd>{money(statement.balance)}</dd>
        <dt>Invoice Status</dt><dd>{invoice?.status || '—'}</dd>
        <dt>Refund Entitlement</dt><dd>{money(statement.refundEntitlement)}</dd>
        <dt>Refunded Amount</dt><dd>{money(statement.refundedAmount)}</dd>
        <dt>Refund Due</dt><dd>{money(statement.refundDue)}</dd>
      </dl>

      <h3>Payments</h3>
      {(!statement.payments || statement.payments.length === 0) && <p>No payments submitted.</p>}
      {statement.payments?.length > 0 && (
        <div className="table-wrap" style={{ marginBottom: '1rem' }}>
          <table>
            <thead>
              <tr><th>Reference</th><th>Amount</th><th>Status</th><th>Submitted</th><th>Decision</th></tr>
            </thead>
            <tbody>
              {statement.payments.map((payment) => (
                <tr key={payment.id}>
                  <td>{payment.reference}</td>
                  <td>{money(payment.amount)}</td>
                  <td>
                    {payment.status}
                    {payment.verifiedBeforeCancellation ? ' (verified before cancellation)' : ''}
                    {payment.pendingAtCancellation ? ' (pending at cancellation)' : ''}
                  </td>
                  <td>{formatDateTime(payment.submittedAt)} by {payment.submittedByName}</td>
                  <td>
                    {payment.decidedAt
                      ? `${formatDateTime(payment.decidedAt)}${payment.decidedByName ? ` by ${payment.decidedByName}` : ''}`
                      : '—'}
                    {payment.rejectionReason ? ` · Reason: ${payment.rejectionReason}` : ''}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <h3>Refund Installments</h3>
      {installments.length === 0 && <p>No refund installments paid.</p>}
      {installments.length > 0 && (
        <div className="table-wrap">
          <table>
            <thead><tr><th>Transaction ID</th><th>Amount</th><th>Paid</th><th>By</th></tr></thead>
            <tbody>
              {installments.map((installment) => (
                <tr key={installment.id}>
                  <td>{installment.transactionId}</td>
                  <td>{money(installment.amount)}</td>
                  <td>{formatDateTime(installment.at)}</td>
                  <td>{installment.actorName || '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
