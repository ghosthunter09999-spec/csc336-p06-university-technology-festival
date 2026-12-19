import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, formatDateTime } from '../services/api.js';
import { StatementView, money } from '../components/ProgramBits.jsx';

export default function AdminPayments() {
  const [status, setStatus] = useState('');
  const [eventCode, setEventCode] = useState('');
  const [payments, setPayments] = useState(null);
  const [rejectReasons, setRejectReasons] = useState({});
  const [lookupEntryId, setLookupEntryId] = useState('');
  const [lookupReference, setLookupReference] = useState('');
  const [statement, setStatement] = useState(null);
  const [refundForm, setRefundForm] = useState({ transactionId: '', amount: '' });
  const [cancelForm, setCancelForm] = useState({ code: '', reason: '' });
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  const load = useCallback(async () => {
    try {
      const params = new URLSearchParams();
      if (status) params.set('status', status);
      if (eventCode.trim()) params.set('eventCode', eventCode.trim());
      const data = await api(`/admin/payments?${params}`);
      setPayments(data.payments || []);
    } catch (err) {
      setError(err.message);
    }
  }, [status, eventCode]);
  useEffect(() => { load(); }, [load]);

  async function run(action, work, successMessage) {
    if (busy) return null;
    setBusy(action);
    setError('');
    setSuccess('');
    try {
      const result = await work();
      if (successMessage) setSuccess(successMessage);
      return result;
    } catch (err) {
      setError(err.message);
      return null;
    } finally {
      setBusy('');
    }
  }

  async function decide(payment, decision) {
    const reason = (rejectReasons[payment.id] || '').trim();
    if (decision === 'reject' && !reason) {
      setError('A reason is required to reject a payment.');
      return;
    }
    const result = await run(`${decision}-${payment.id}`,
      () => api(`/admin/payments/${payment.id}/${decision}`, {
        method: 'POST',
        body: decision === 'reject' ? { reason } : {},
      }),
      decision === 'verify'
        ? `Payment ${payment.reference} verified.`
        : `Payment ${payment.reference} rejected.`);
    if (result) {
      if (result.statement) setStatement(result.statement);
      await load();
    }
  }

  async function lookupStatement(e) {
    e.preventDefault();
    const params = new URLSearchParams();
    if (lookupEntryId.trim()) params.set('entryId', lookupEntryId.trim());
    else if (lookupReference.trim()) params.set('reference', lookupReference.trim());
    else {
      setError('Provide an entry ID or a payment reference.');
      return;
    }
    const result = await run('lookup', () => api(`/admin/statements?${params}`), 'Statement found.');
    if (result) {
      setStatement(result.statement);
      setRefundForm({ transactionId: '', amount: result.statement.refundDue > 0 ? String(result.statement.refundDue) : '' });
    }
  }

  async function submitRefund(e) {
    e.preventDefault();
    if (!statement?.invoice) return;
    const result = await run('refund',
      () => api(`/admin/invoices/${statement.invoice.id}/refunds`, {
        method: 'POST',
        body: {
          transactionId: refundForm.transactionId.trim(),
          amount: Number(refundForm.amount),
        },
      }),
      `Refund installment of ${money(Number(refundForm.amount))} recorded.`);
    if (result) {
      if (result.statement) setStatement(result.statement);
      setRefundForm({ transactionId: '', amount: '' });
      await load();
    }
  }

  async function cancelEvent(e) {
    e.preventDefault();
    const code = cancelForm.code.trim();
    if (!window.confirm(`Cancel event ${code}? This cannot be reopened.`)) return;
    const result = await run('cancel-event',
      () => api(`/admin/events/${code}/cancel`, {
        method: 'POST',
        body: { reason: cancelForm.reason.trim() },
      }),
      `Event ${code} cancelled. Verified payments are fully refundable.`);
    if (result) {
      setCancelForm({ code: '', reason: '' });
      await load();
    }
  }

  return (
    <main className="page">
      <h1>Payments</h1>
      {error && <p className="error">{error}</p>}
      {success && <p className="success">{success}</p>}
      <p>Verify or reject pending simulated payments. Rejection requires a reason, frees the
        pending slot, and the reference stays consumed forever.</p>

      <div className="filters">
        <div className="field">
          <label htmlFor="paymentStatus">Status</label>
          <select id="paymentStatus" value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="">All Statuses</option>
            <option value="pending">pending</option>
            <option value="verified">verified</option>
            <option value="rejected">rejected</option>
            <option value="void">void</option>
          </select>
        </div>
        <div className="field">
          <label htmlFor="paymentEventCode">Event Code</label>
          <input
            id="paymentEventCode" value={eventCode}
            onChange={(e) => setEventCode(e.target.value)} placeholder="Event code"
          />
        </div>
      </div>

      {!payments && !error && <p>Loading…</p>}
      {payments && payments.length === 0 && <p>No payments match these filters.</p>}
      {payments && payments.length > 0 && (
        <div className="table-wrap" style={{ marginBottom: '1.5rem' }}>
          <table>
            <thead>
              <tr>
                <th>Reference</th><th>Event</th><th>Payer</th><th>Amount</th>
                <th>Status</th><th>Submitted</th><th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {payments.map((payment) => (
                <tr key={payment.id}>
                  <td>{payment.reference}</td>
                  <td>
                    <Link to={`/events/${payment.eventCode}`}>{payment.eventCode}</Link>
                    {payment.eventCancelled ? ' (cancelled)' : ''}
                    {payment.teamName ? ` · ${payment.teamName}` : ''}
                  </td>
                  <td>{payment.payerName || payment.submittedByName}</td>
                  <td>{money(payment.amount)}</td>
                  <td>
                    {payment.status}
                    {payment.verifiedBeforeCancellation ? ' (verified before cancellation)' : ''}
                    {payment.pendingAtCancellation ? ' (pending at cancellation)' : ''}
                    {payment.rejectionReason ? ` · Reason: ${payment.rejectionReason}` : ''}
                  </td>
                  <td>{formatDateTime(payment.submittedAt)}</td>
                  <td>
                    {payment.status === 'pending' ? (
                      <div>
                        <div className="field">
                          <label htmlFor={`reject-${payment.id}`}>Rejection Reason</label>
                          <input
                            id={`reject-${payment.id}`}
                            value={rejectReasons[payment.id] || ''}
                            onChange={(e) => setRejectReasons({
                              ...rejectReasons, [payment.id]: e.target.value,
                            })}
                            placeholder="Required to reject"
                          />
                        </div>
                        <div className="actions" style={{ marginTop: 0 }}>
                          <button
                            type="button" disabled={Boolean(busy)}
                            onClick={() => decide(payment, 'verify')}
                          >
                            {busy === `verify-${payment.id}` ? 'Verifying…' : 'Verify'}
                          </button>
                          <button
                            type="button" className="danger" disabled={Boolean(busy)}
                            onClick={() => decide(payment, 'reject')}
                          >
                            {busy === `reject-${payment.id}` ? 'Rejecting…' : 'Reject'}
                          </button>
                        </div>
                      </div>
                    ) : (
                      <button
                        type="button" className="secondary" disabled={Boolean(busy)}
                        onClick={async () => {
                          setLookupEntryId(payment.entryId);
                          setLookupReference('');
                          const result = await run('lookup',
                            () => api(`/admin/statements?entryId=${payment.entryId}`),
                            'Statement found.');
                          if (result) {
                            setStatement(result.statement);
                            setRefundForm({
                              transactionId: '',
                              amount: result.statement.refundDue > 0
                                ? String(result.statement.refundDue) : '',
                            });
                          }
                        }}
                      >
                        View Statement
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <section className="section-card">
        <h2>Statement Lookup</h2>
        <form className="form-card" onSubmit={lookupStatement}>
          <div className="field">
            <label htmlFor="lookupEntryId">Entry ID</label>
            <input id="lookupEntryId" value={lookupEntryId} onChange={(e) => setLookupEntryId(e.target.value)} />
          </div>
          <div className="field">
            <label htmlFor="lookupReference">Payment Reference</label>
            <input id="lookupReference" value={lookupReference} onChange={(e) => setLookupReference(e.target.value)} />
          </div>
          <button type="submit" disabled={Boolean(busy)}>
            {busy === 'lookup' ? 'Searching…' : 'Find Statement'}
          </button>
        </form>
        {statement && (
          <>
            <h3>Statement — {statement.entry.eventCode}</h3>
            <StatementView statement={statement} />
            {statement.refundDue > 0 && statement.invoice && (
              <form className="form-card" onSubmit={submitRefund} style={{ marginTop: '1.25rem' }}>
                <h3>Refund Installment</h3>
                <p>Refund due: {money(statement.refundDue)}. Each installment needs a distinct
                  transaction ID and must not exceed the unpaid entitlement.</p>
                <div className="field">
                  <label htmlFor="refundTransactionId">Transaction ID</label>
                  <input
                    id="refundTransactionId" value={refundForm.transactionId}
                    onChange={(e) => setRefundForm({ ...refundForm, transactionId: e.target.value })}
                    required
                  />
                </div>
                <div className="field">
                  <label htmlFor="refundAmount">Amount (PKR)</label>
                  <input
                    id="refundAmount" type="number" min="1" step="1" value={refundForm.amount}
                    onChange={(e) => setRefundForm({ ...refundForm, amount: e.target.value })}
                    required
                  />
                </div>
                <button type="submit" disabled={Boolean(busy)}>
                  {busy === 'refund' ? 'Recording…' : 'Record Refund Installment'}
                </button>
              </form>
            )}
          </>
        )}
      </section>

      <section className="section-card">
        <h2>Cancel Event</h2>
        <p>A published event can be cancelled until attendance opens. Cancellation releases the
          venue and judges, withdraws active entries, voids balances and pending payments, and
          makes every verified payment fully refundable. It cannot be reopened.</p>
        <form className="form-card" onSubmit={cancelEvent}>
          <div className="field">
            <label htmlFor="cancelCode">Event Code</label>
            <input
              id="cancelCode" value={cancelForm.code}
              onChange={(e) => setCancelForm({ ...cancelForm, code: e.target.value })} required
            />
          </div>
          <div className="field">
            <label htmlFor="cancelReason">Cancellation Reason</label>
            <textarea
              id="cancelReason" value={cancelForm.reason}
              onChange={(e) => setCancelForm({ ...cancelForm, reason: e.target.value })} required
            />
          </div>
          <button type="submit" className="danger" disabled={Boolean(busy)}>
            {busy === 'cancel-event' ? 'Cancelling…' : 'Cancel Event'}
          </button>
        </form>
      </section>
    </main>
  );
}
