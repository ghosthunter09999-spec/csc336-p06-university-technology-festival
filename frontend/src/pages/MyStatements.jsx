import { useCallback, useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api, formatDateTime } from '../services/api.js';
import { useAuth } from '../services/AuthContext.jsx';
import { StatementView, money } from '../components/ProgramBits.jsx';

export default function MyStatements() {
  const { user } = useAuth();
  const [searchParams, setSearchParams] = useSearchParams();
  const [data, setData] = useState(null);
  const [selectedId, setSelectedId] = useState(searchParams.get('entryId') || '');
  const [detail, setDetail] = useState(null);
  const [reference, setReference] = useState('');
  const [amount, setAmount] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  const load = useCallback(async () => {
    try {
      const result = await api('/participant/statements');
      setData(result);
      return result;
    } catch (err) {
      setError(err.message);
      return null;
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  // Detail always comes from the per-entry endpoint so direct links work
  // even for a withdrawn entry that is no longer in the list.
  useEffect(() => {
    if (!selectedId) { setDetail(null); return; }
    api(`/participant/entries/${selectedId}/statement`)
      .then((result) => {
        setDetail(result.statement);
        setAmount(result.statement.balance > 0 ? String(result.statement.balance) : '');
      })
      .catch((err) => { setDetail(null); setError(err.message); });
  }, [selectedId]);

  function select(entryId) {
    setSelectedId(entryId);
    setReference('');
    setError('');
    setSuccess('');
    setSearchParams(entryId ? { entryId } : {});
  }

  async function submitPayment(e) {
    e.preventDefault();
    if (busy || !detail) return;
    setBusy(true);
    setError('');
    setSuccess('');
    try {
      const result = await api(`/participant/entries/${detail.entry.id}/payments`, {
        method: 'POST',
        body: { reference: reference.trim(), amount: Number(amount) },
      });
      setSuccess(`Payment of ${money(result.payment.amount)} submitted with reference `
        + `${result.payment.reference}. It is pending administrator verification.`);
      setReference('');
      if (result.statement) setDetail(result.statement);
      await load();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  const statements = data?.statements || [];
  const isPayer = detail?.invoice && user && detail.invoice.payerId === user.id;
  const hasPending = detail?.payments?.some((payment) => payment.status === 'pending');
  const canPay = Boolean(detail && isPayer && detail.balance > 0
    && detail.invoice.status !== 'void' && !hasPending);

  return (
    <main className="page">
      <h1>My Statements</h1>
      {error && <p className="error">{error}</p>}
      {success && <p className="success">{success}</p>}
      {data?.festival && <p>Current Festival Time: {formatDateTime(data.festival.clock)}</p>}
      {!data && !error && <p>Loading…</p>}
      {data && statements.length === 0 && (
        <p>No statements yet. A statement is created when an entry is confirmed.</p>
      )}

      <div className="grid">
        {statements.map((statement) => (
          <article className="card" key={statement.entry.id}>
            <div className="card-head">
              <span className="code">{statement.entry.eventCode}</span>
              <span className="badge">Status: {statement.entry.status}</span>
            </div>
            <h3>{statement.event?.title || statement.entry.eventCode}</h3>
            {statement.entry.teamName && <p>Team: {statement.entry.teamName}</p>}
            <p>Charge: {money(statement.charge)} · Verified: {money(statement.verifiedAmount)}</p>
            <p>Balance: {money(statement.balance)} · Refund Due: {money(statement.refundDue)}</p>
            <p>Invoice: {statement.invoice?.status || '—'}</p>
            <div className="actions">
              <button type="button" className="secondary" onClick={() => select(statement.entry.id)}>
                View Statement
              </button>
              <Link className="button secondary" to={`/events/${statement.entry.eventCode}`}>Event Details</Link>
            </div>
          </article>
        ))}
      </div>

      {detail && (
        <section className="section-card">
          <h2>Statement — {detail.entry.eventCode}</h2>
          <StatementView statement={detail} />

          {hasPending && detail.balance > 0 && (
            <p>A payment submission is already pending for this entry. A replacement can be
              submitted with a fresh reference only after it is rejected.</p>
          )}
          {detail.balance > 0 && detail.invoice?.status !== 'void' && !isPayer && (
            <p>Only the {detail.entry.format === 'Competition' ? 'captain recorded at confirmation' : 'workshop entrant'}
              {' '}({detail.entry.captain.name}) may submit a payment for this entry.</p>
          )}
          {detail.balance === 0 && detail.invoice?.status === 'settled' && (
            <p className="success">This invoice is settled.</p>
          )}
          {canPay && (
            <form className="form-card" onSubmit={submitPayment} style={{ marginTop: '1.25rem' }}>
              <h3>Submit Payment</h3>
              <p>Pay the full outstanding balance of {money(detail.balance)}. This is a simulated
                payment; no real payment is taken. The reference must be fresh and is consumed
                forever, even if the payment is rejected.</p>
              <div className="field">
                <label htmlFor="paymentReference">Payment Reference</label>
                <input
                  id="paymentReference"
                  value={reference}
                  onChange={(e) => setReference(e.target.value)}
                  required
                />
              </div>
              <div className="field">
                <label htmlFor="paymentAmount">Amount (PKR)</label>
                <input
                  id="paymentAmount"
                  type="number"
                  min="1"
                  step="1"
                  value={amount}
                  onChange={(e) => setAmount(e.target.value)}
                  required
                />
              </div>
              <button type="submit" disabled={busy}>{busy ? 'Submitting…' : 'Submit Payment'}</button>
            </form>
          )}
        </section>
      )}
    </main>
  );
}
