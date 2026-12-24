import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Route, ClipboardCheck, Wallet, RefreshCw, LoaderCircle, AlertTriangle, ArrowRight } from 'lucide-react';
import { money, number, date, dateTime, label, addMoney } from './format.js';
import { Badge, Empty, Metric } from './components.jsx';
import { Sheet, eventId } from './Workflows.jsx';

export const MAX_BATCH = 500;
export const OUTCOMES = ['DELIVERED', 'RETURNED', 'UNRESOLVED'];
const MAX_REASON = 1000;
const PAGE = 50;

// The request may have been applied even though no response arrived, so the
// exact payload (and its sourceEventId) must be replayed rather than rebuilt.
export function isUncertain(err) {
  if (!err) return false;
  return ['TIMEOUT', 'NETWORK', 'BAD_RESPONSE'].includes(err.code) || err.status >= 500 || err.status === 429;
}

const aborted = err => err?.name === 'AbortError';

export function sumMoney(values) {
  try {
    return addMoney('0', ...values.map(v => String(v ?? '0')));
  } catch {
    return null;
  }
}

function cairoOffset(day) {
  const part = new Intl.DateTimeFormat('en-US', { timeZone: 'Africa/Cairo', timeZoneName: 'longOffset' })
    .formatToParts(new Date(`${day}T12:00:00Z`)).find(p => p.type === 'timeZoneName')?.value || '';
  const m = /GMT([+-]\d{2}):?(\d{2})?/.exec(part);
  return m ? `${m[1]}:${m[2] || '00'}` : '+02:00';
}

export function cairoBound(day, end = false) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day || '')) return '';
  return `${day}T${end ? '23:59:59.999' : '00:00:00.000'}${cairoOffset(day)}`;
}

export function earningsQuery({ from, to }) {
  const params = new URLSearchParams();
  if (cairoBound(from)) params.set('from', cairoBound(from));
  if (cairoBound(to, true)) params.set('to', cairoBound(to, true));
  const q = params.toString();
  return q ? `/driver/earnings?${q}` : '/driver/earnings';
}

// /driver/assignments omits results for open assignments; anything the API
// does return, plus results this session saw confirmed, counts as reported.
export function reportedIds(assignment, confirmed = []) {
  const fromApi = (assignment?.results || assignment?.deliveryResults || [])
    .map(r => r?.shipment?.shipmentId ?? r?.shipmentId).filter(Boolean);
  return new Set([...fromApi, ...confirmed]);
}

export function remainingShipments(assignment, known) {
  if (assignment?.returnedAt) return [];
  return (assignment?.assignedShipmentIds || []).filter(id => !known.has(id));
}

export function buildResultsBody(rows, selectedIds, sourceEventId) {
  const ids = [...selectedIds];
  const errors = [];
  if (!ids.length) errors.push('Select at least one shipment.');
  if (ids.length > MAX_BATCH) errors.push(`A batch can hold at most ${MAX_BATCH} shipments.`);
  const results = ids.sort().map(shipmentId => {
    const row = rows[shipmentId] || {};
    const outcome = row.outcome || '';
    const reason = String(row.reason || '').trim();
    if (!OUTCOMES.includes(outcome)) errors.push(`${shipmentId}: choose an outcome.`);
    else if (outcome !== 'DELIVERED' && !reason) errors.push(`${shipmentId}: a reason is required for ${label(outcome).toLowerCase()}.`);
    if (reason.length > MAX_REASON) errors.push(`${shipmentId}: reason is longer than ${MAX_REASON} characters.`);
    return reason ? { shipmentId, outcome, reason } : { shipmentId, outcome };
  });
  return errors.length ? { errors } : { body: { results, sourceEventId } };
}

export function earningsTotals(earnings) {
  const daily = earnings?.daily || [];
  return {
    base: sumMoney(daily.map(d => d.totalAmount)),
    adjustments: sumMoney(daily.map(d => d.adjustmentAmount)),
    net: sumMoney(daily.map(d => d.netAmount)),
    records: daily.length,
    delivered: daily.reduce((n, d) => n + (Number(d.deliveredShipments) || 0), 0),
  };
}

function useResource(load, enabled = true) {
  const [state, setState] = useState({ status: enabled ? 'loading' : 'idle', data: null, error: null });
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    if (!enabled) return undefined;
    const controller = new AbortController();
    let active = true;
    setState(s => ({ ...s, status: 'loading', error: null }));
    load(controller.signal)
      .then(data => { if (active) setState({ status: 'ready', data, error: null }); })
      .catch(error => { if (active && !aborted(error)) setState(s => ({ status: 'error', data: s.data, error })); });
    return () => { active = false; controller.abort(); };
  }, [load, enabled, revision]);
  return [state, useCallback(() => setRevision(n => n + 1), [])];
}

function Loading({ what }) {
  return <div className="loading-state" role="status"><LoaderCircle className="spin" size={20} />Loading {what}…</div>;
}

function Gate({ state, retry, what, children }) {
  if (state.status === 'loading' && !state.data) return <Loading what={what} />;
  return <>
    {state.status === 'error' && <div className="notice error" role="alert">
      <strong>Couldn't load {what}.</strong> {state.error?.message || 'Unknown error.'}
      {state.data && ' Showing the last loaded copy, which may be out of date.'}
      <div><button type="button" className="button small" onClick={retry}><RefreshCw size={14} /> Retry</button></div>
    </div>}
    {state.data && children(state.data)}
  </>;
}

function failureText(err, what) {
  if (isUncertain(err)) return `${err.message}. The ${what} may already have been recorded. Retry sends the identical request with the same event ID, so it can't be applied twice.`;
  return err?.message || 'Request failed.';
}

function Pager({ page, pages, total, onPage }) {
  return <footer className="table-footer">
    <span>{number(total)} records{pages > 1 ? ` · Page ${page} of ${pages}` : ''}</span>
    <div className="inline">
      <button type="button" className="button small" disabled={page <= 1} onClick={() => onPage(page - 1)}>Previous</button>
      <button type="button" className="button small" disabled={page >= pages} onClick={() => onPage(page + 1)}>Next</button>
    </div>
  </footer>;
}

function claimState(route, frozenLocally) {
  if (route.cycle?.status === 'CLOSED') return ['CLOSED', 'Cycle closed'];
  if (!route.claimsOpen || frozenLocally) return ['LOCKED', 'Frozen · results started'];
  return ['OPEN', 'Open'];
}

function RoutesTab({ routes, retry, frozen, onClaim }) {
  return <section className="panel">
    <div className="panel-head"><div><p className="eyebrow">ROUTE AUTHORIZATIONS</p><h2>My routes</h2><p className="muted small-text">Claim inducted shipments on routes you're authorized for. Claims freeze once you start reporting results.</p></div></div>
    <Gate state={routes} retry={retry} what="your routes">{data => {
      const items = data.items || [];
      if (!items.length) return <Empty title="No active route authorizations">Operations will authorize you for routes before a cycle starts.</Empty>;
      return <div className="table-wrap"><table className="data-table"><caption className="sr-only">My authorized routes</caption>
        <thead><tr><th scope="col">Route</th><th scope="col">Cycle</th><th scope="col" className="text-right">Claimed</th><th scope="col">Claims</th><th scope="col"><span className="sr-only">Action</span></th></tr></thead>
        <tbody>{items.map(r => {
          const [status, text] = claimState(r, frozen.has(r.id));
          return <tr key={r.id} data-route-id={r.routeId}>
            <td><strong className="mono">{r.routeId}</strong> <Badge value={r.type} /></td>
            <td>{r.cycle?.name || '—'}<br /><span className="muted small-text">{date(r.cycle?.date)} · {label(r.cycle?.status)}</span></td>
            <td className="text-right">{number(r.claimedCount)} / {number(r.routeShipmentCount)}</td>
            <td><span className={`pill ${status.toLowerCase()}`}>{text}</span></td>
            <td className="text-right">{status === 'OPEN' && <button type="button" className="button primary small" aria-label={`Claim shipments on ${r.routeId}`} onClick={() => onClaim(r)}>Claim shipments <ArrowRight size={14} /></button>}</td>
          </tr>;
        })}</tbody></table></div>;
    }}</Gate>
  </section>;
}

function ClaimSheet({ client, route, onClose, onChanged, notify }) {
  const load = useCallback(signal => client.list(`/driver/routes/${encodeURIComponent(route.id)}/shipments`, { signal }), [client, route.id]);
  const [shipments, reload] = useResource(load);
  const [selected, setSelected] = useState(() => new Set());
  const [sourceEventId, setSourceEventId] = useState(eventId);
  const [pending, setPending] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const locked = busy || !!pending;
  const all = shipments.data || [];
  const visible = useMemo(() => all.filter(s => s.shipmentId.toLowerCase().includes(q.trim().toLowerCase())), [all, q]);
  const pages = Math.max(1, Math.ceil(visible.length / PAGE));
  useEffect(() => setPage(1), [q, shipments.data]);
  useEffect(() => {
    if (!shipments.data || pending) return;
    const available = new Set(shipments.data.map(s => s.shipmentId));
    setSelected(prev => { const next = new Set([...prev].filter(id => available.has(id))); return next.size === prev.size ? prev : next; });
  }, [shipments.data, pending]);

  const toggle = id => setSelected(prev => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id); else if (next.size < MAX_BATCH) next.add(id);
    return next;
  });
  const selectVisible = () => setSelected(prev => {
    const next = new Set(prev);
    for (const s of visible) { if (next.size >= MAX_BATCH) break; next.add(s.shipmentId); }
    return next;
  });
  const discard = () => { setPending(null); setSourceEventId(eventId()); setSelected(new Set()); setError(''); reload(); };

  async function submit(e) {
    e.preventDefault();
    if (busy) return;
    const body = pending || { routeAuthorizationId: route.id, shipmentIds: [...selected].sort(), sourceEventId };
    if (!body.shipmentIds.length || body.shipmentIds.length > MAX_BATCH) { setError(`Select 1 to ${MAX_BATCH} shipments.`); return; }
    setPending(body); setBusy(true); setError('');
    try {
      const res = await client.request('/driver/claims', { method: 'POST', body });
      const count = res?.claimedShipmentIds?.length ?? body.shipmentIds.length;
      notify(res?.duplicate ? `This claim was already recorded (${number(count)} shipments).` : `Claimed ${number(count)} shipment${count === 1 ? '' : 's'} on ${route.routeId}.`);
      onChanged();
      onClose();
    } catch (err) {
      if (isUncertain(err)) { setError(failureText(err, 'claim')); return; }
      setPending(null);
      setSourceEventId(eventId());
      const gone = err?.details?.unavailableShipmentIds;
      if (err?.status === 409 && Array.isArray(gone) && gone.length) {
        setSelected(prev => new Set([...prev].filter(id => !gone.includes(id))));
        setError(`${err.message}: ${gone.join(', ')}. They were removed from your selection; review and submit again.`);
        reload();
      } else {
        setError(err?.message || 'Claim failed.');
        if (err?.status === 409 || err?.status === 403 || err?.status === 404) onChanged();
      }
    } finally {
      setBusy(false);
    }
  }

  return <Sheet title={`Claim shipments · ${route.routeId}`} subtitle={`${route.cycle?.name || 'Cycle'} · ${label(route.type)} · ${number(route.claimedCount)} already claimed`} closeOnBackdrop={false} onClose={() => { if (!busy) onClose(); }}>
    <form className="stack" onSubmit={submit}>
      <p className="notice">Only inducted, unclaimed shipments on this route are listed. Up to {MAX_BATCH} per claim. Once you report any result on this route, further claims are frozen.</p>
      <Gate state={shipments} retry={reload} what="available shipments">{() => !all.length
        ? <Empty title="No shipments available">Every inducted shipment on this route is already claimed.</Empty>
        : <>
          <div className="split wrap">
            <label className="search-box"><input aria-label="Filter shipments" placeholder="Filter shipment IDs…" value={q} onChange={e => setQ(e.target.value)} /></label>
            <div className="inline wrap">
              <button type="button" className="button small" disabled={locked || selected.size >= MAX_BATCH} onClick={selectVisible}>Select {q ? 'filtered' : 'all'}{visible.length > MAX_BATCH ? ` (max ${MAX_BATCH})` : ''}</button>
              <button type="button" className="button small" disabled={locked || !selected.size} onClick={() => setSelected(new Set())}>Clear</button>
            </div>
          </div>
          <div className="table-wrap"><table className="data-table"><caption className="sr-only">Available shipments</caption>
            <thead><tr><th scope="col"><span className="sr-only">Select</span></th><th scope="col">Shipment</th><th scope="col">Inducted</th></tr></thead>
            <tbody>{visible.slice((page - 1) * PAGE, page * PAGE).map(s => <tr key={s.shipmentId}>
              <td><input type="checkbox" aria-label={s.shipmentId} checked={selected.has(s.shipmentId)} disabled={locked || (!selected.has(s.shipmentId) && selected.size >= MAX_BATCH)} onChange={() => toggle(s.shipmentId)} /></td>
              <td className="mono">{s.shipmentId}</td>
              <td>{dateTime(s.inductedAt)}</td>
            </tr>)}</tbody></table></div>
          <Pager page={page} pages={pages} total={visible.length} onPage={setPage} />
        </>}</Gate>
      {error && <div className={`notice ${pending ? 'warning' : 'error'}`} role="alert">{error}{pending && <div><button type="button" className="button small" disabled={busy} onClick={discard}>Discard and reload</button></div>}</div>}
      <p className="muted small-text">{number(pending ? pending.shipmentIds.length : selected.size)} of {MAX_BATCH} selected · Event ID <span className="mono">{pending ? pending.sourceEventId : sourceEventId}</span></p>
      <div className="form-actions">
        <button type="button" className="button" disabled={busy} onClick={onClose}>Cancel</button>
        <button type="submit" className="button primary" disabled={busy || (!pending && !selected.size)}>{busy ? <LoaderCircle className="spin" size={16} /> : null}{pending ? 'Retry same claim' : `Claim ${number(selected.size)} selected`}</button>
      </div>
    </form>
  </Sheet>;
}

function assignmentStatus(a) {
  if (a.returnedAt) return ['DELIVERED', 'Final'];
  if (!a.claimMode) return ['NEUTRAL', 'On-Road return feed'];
  if (a.cycle?.status === 'CLOSED') return ['CLOSED', 'Cycle closed'];
  return ['ASSIGNED', 'In progress'];
}

export function canReport(a) {
  return !!a && a.claimMode === true && !a.returnedAt && a.cycle?.status !== 'CLOSED';
}

function AssignmentsTab({ assignments, retry, knownFor, onReport }) {
  return <section className="panel">
    <div className="panel-head"><div><p className="eyebrow">CLAIMED WORK</p><h2>Assignments &amp; results</h2><p className="muted small-text">Report outcomes in one or more batches. The batch that covers your last shipment finalizes the assignment and calculates your pay.</p></div></div>
    <Gate state={assignments} retry={retry} what="your assignments">{items => {
      if (!items.length) return <Empty title="No assignments yet">Claim shipments from My routes to start an assignment.</Empty>;
      return <div className="table-wrap"><table className="data-table"><caption className="sr-only">My assignments</caption>
        <thead><tr><th scope="col">Assignment</th><th scope="col">Cycle</th><th scope="col" className="text-right">Shipments</th><th scope="col" className="text-right">Outcomes</th><th scope="col">Status</th><th scope="col"><span className="sr-only">Action</span></th></tr></thead>
        <tbody>{items.map(a => {
          const [tone, text] = assignmentStatus(a);
          const known = knownFor(a);
          return <tr key={a.id} data-assignment-id={a.assignmentId}>
            <td><strong className="mono">{a.routeId}</strong> <Badge value={a.type} /><br /><span className="muted small-text mono">{a.assignmentId}</span></td>
            <td>{a.cycle?.name || '—'}<br /><span className="muted small-text">{date(a.cycle?.date)} · assigned {dateTime(a.assignedAt)}</span></td>
            <td className="text-right">{number(a.assignedCount)}</td>
            <td className="text-right">{a.returnedAt
              ? <span className="small-text">{number(a.deliveredCount)} delivered · {number(a.returnedCount)} returned · {number(a.unresolvedCount)} unresolved</span>
              : a.claimMode ? <span className="small-text">{known.size ? `${number(known.size)} reported this session` : 'No results known this session'}</span> : '—'}</td>
            <td><span className={`pill ${tone.toLowerCase()}`}>{text}</span></td>
            <td className="text-right">{canReport(a) && <button type="button" className="button primary small" aria-label={`Report results for ${a.assignmentId}`} onClick={() => onReport(a)}>Report results <ArrowRight size={14} /></button>}</td>
          </tr>;
        })}</tbody></table></div>;
    }}</Gate>
  </section>;
}

function ResultsSheet({ client, assignment, known, resultsStartedEarlier, onReported, onClose, onChanged, notify }) {
  const remaining = useMemo(() => remainingShipments(assignment, known), [assignment, known]);
  const [rows, setRows] = useState({});
  const [selected, setSelected] = useState(() => new Set());
  const [sourceEventId, setSourceEventId] = useState(eventId);
  const [pending, setPending] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [info, setInfo] = useState('');
  const [bulk, setBulk] = useState({ outcome: '', reason: '' });
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const locked = busy || !!pending;
  const visible = useMemo(() => remaining.filter(id => id.toLowerCase().includes(q.trim().toLowerCase())), [remaining, q]);
  const pages = Math.max(1, Math.ceil(visible.length / PAGE));
  useEffect(() => setPage(1), [q]);
  useEffect(() => {
    if (pending) return;
    setSelected(prev => { const next = new Set([...prev].filter(id => !known.has(id))); return next.size === prev.size ? prev : next; });
  }, [known, pending]);

  const setRow = (id, patch) => setRows(r => ({ ...r, [id]: { outcome: '', reason: '', ...r[id], ...patch } }));
  const toggle = id => setSelected(prev => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id); else if (next.size < MAX_BATCH) next.add(id);
    return next;
  });
  const selectVisible = () => setSelected(prev => {
    const next = new Set(prev);
    for (const id of visible) { if (next.size >= MAX_BATCH) break; next.add(id); }
    return next;
  });
  const applyBulk = () => {
    if (!bulk.outcome) return;
    setRows(r => {
      const next = { ...r };
      for (const id of selected) next[id] = { ...next[id], outcome: bulk.outcome, reason: bulk.reason || next[id]?.reason || '' };
      return next;
    });
  };
  const discard = () => { setPending(null); setSourceEventId(eventId()); setError(''); onChanged(); };

  async function submit(e) {
    e.preventDefault();
    if (busy) return;
    let body = pending;
    if (!body) {
      const built = buildResultsBody(rows, selected, sourceEventId);
      if (built.errors) { setError(built.errors.slice(0, 8).join(' ') + (built.errors.length > 8 ? ` …and ${built.errors.length - 8} more.` : '')); return; }
      body = built.body;
    }
    const ids = body.results.map(r => r.shipmentId);
    setPending(body); setBusy(true); setError(''); setInfo('');
    try {
      const res = await client.request(`/driver/assignments/${encodeURIComponent(assignment.id)}/results`, { method: 'POST', body });
      onReported(assignment.id, ids);
      setPending(null);
      setSourceEventId(eventId());
      setSelected(new Set());
      onChanged();
      const replay = res?.duplicate ? ' (already recorded earlier)' : '';
      if (res?.finalized) {
        const pay = res.payroll ? ` Daily pay ${money(res.payroll.totalAmount)} EGP (${label(res.payroll.status)}).` : ' Pay will appear under Earnings once calculated.';
        notify(`Assignment finalized${replay}: ${number(res.delivered)} delivered, ${number(res.returned)} returned, ${number(res.unresolved)} unresolved.${pay}`);
        onClose();
      } else {
        const msg = `Recorded ${number(res?.recorded ?? ids.length)} result(s)${replay}. ${number(res?.pendingCount)} shipment(s) still pending.`;
        setInfo(msg);
        notify(msg);
      }
    } catch (err) {
      if (isUncertain(err)) { setError(failureText(err, 'results batch')); return; }
      setPending(null);
      setSourceEventId(eventId());
      const already = err?.status === 409 && Array.isArray(err?.details?.shipmentIds) ? err.details.shipmentIds : null;
      if (already?.length) {
        onReported(assignment.id, already);
        setError(`${err.message}: ${already.join(', ')}. They're now marked as reported and removed from this form; submit the rest again.`);
      } else {
        setError(err?.message || 'Results were not recorded.');
        if (err?.status === 409 || err?.status === 403 || err?.status === 404) onChanged();
      }
    } finally {
      setBusy(false);
    }
  }

  const finalizesIfAll = selected.size === remaining.length && !resultsStartedEarlier;
  return <Sheet title={`Report results · ${assignment.routeId}`} subtitle={`${assignment.assignmentId} · ${number(assignment.assignedCount)} claimed · ${number(remaining.length)} without known results`} closeOnBackdrop={false} onClose={() => { if (!busy) onClose(); }}>
    <form className="stack" onSubmit={submit}>
      <p className="notice">Choose an outcome for each selected shipment. Returned and unresolved shipments need a reason. You can report in batches of up to {MAX_BATCH}; after your first result, no more shipments can be claimed on this route. Results can't be edited once recorded.</p>
      {resultsStartedEarlier && <p className="notice warning"><AlertTriangle size={14} /> Some results on this assignment were reported earlier, but the API's assignment list doesn't say which. If a selected shipment was already reported, the server rejects the batch and those shipments are removed here.</p>}
      {info && <p className="notice success" role="status">{info}</p>}
      {!remaining.length ? <Empty title="Nothing left to report">All claimed shipments known to this session are reported. Refresh to see the final status.</Empty> : <>
        <div className="split wrap">
          <label className="search-box"><input aria-label="Filter shipments" placeholder="Filter shipment IDs…" value={q} onChange={e => setQ(e.target.value)} /></label>
          <div className="inline wrap">
            <button type="button" className="button small" disabled={locked || selected.size >= MAX_BATCH} onClick={selectVisible}>Select {q ? 'filtered' : 'all'}{visible.length > MAX_BATCH ? ` (max ${MAX_BATCH})` : ''}</button>
            <button type="button" className="button small" disabled={locked || !selected.size} onClick={() => setSelected(new Set())}>Clear</button>
          </div>
        </div>
        <div className="form-grid">
          <label className="field compact"><span>Set outcome for selected</span><select value={bulk.outcome} disabled={locked} onChange={e => setBulk({ ...bulk, outcome: e.target.value })}><option value="">Choose outcome</option>{OUTCOMES.map(o => <option key={o} value={o}>{label(o)}</option>)}</select></label>
          <label className="field compact"><span>Reason for selected (optional)</span><input value={bulk.reason} maxLength={MAX_REASON} disabled={locked} onChange={e => setBulk({ ...bulk, reason: e.target.value })} /></label>
          <div className="span-2"><button type="button" className="button small" disabled={locked || !bulk.outcome || !selected.size} onClick={applyBulk}>Apply to {number(selected.size)} selected</button></div>
        </div>
        <div className="table-wrap"><table className="data-table"><caption className="sr-only">Shipments awaiting results</caption>
          <thead><tr><th scope="col"><span className="sr-only">Select</span></th><th scope="col">Shipment</th><th scope="col">Outcome</th><th scope="col">Reason</th></tr></thead>
          <tbody>{visible.slice((page - 1) * PAGE, page * PAGE).map(id => {
            const row = rows[id] || { outcome: '', reason: '' };
            const isSelected = selected.has(id);
            const needsReason = isSelected && row.outcome && row.outcome !== 'DELIVERED' && !row.reason.trim();
            return <tr key={id}>
              <td><input type="checkbox" aria-label={id} checked={isSelected} disabled={locked || (!isSelected && selected.size >= MAX_BATCH)} onChange={() => toggle(id)} /></td>
              <td className="mono">{id}</td>
              <td><select aria-label={`Outcome for ${id}`} value={row.outcome} disabled={locked} onChange={e => { setRow(id, { outcome: e.target.value }); if (e.target.value && !isSelected && selected.size < MAX_BATCH) toggle(id); }}><option value="">Choose…</option>{OUTCOMES.map(o => <option key={o} value={o}>{label(o)}</option>)}</select></td>
              <td><input aria-label={`Reason for ${id}`} aria-invalid={needsReason || undefined} placeholder={row.outcome && row.outcome !== 'DELIVERED' ? 'Required' : 'Optional'} maxLength={MAX_REASON} value={row.reason} disabled={locked} onChange={e => setRow(id, { reason: e.target.value })} /></td>
            </tr>;
          })}</tbody></table></div>
        <Pager page={page} pages={pages} total={visible.length} onPage={setPage} />
      </>}
      {error && <div className={`notice ${pending ? 'warning' : 'error'}`} role="alert">{error}{pending && <div><button type="button" className="button small" disabled={busy} onClick={discard}>Discard and refresh</button></div>}</div>}
      <p className="muted small-text">{number(pending ? pending.results.length : selected.size)} of {MAX_BATCH} selected{!pending && finalizesIfAll && selected.size ? ' · this batch finalizes the assignment' : ''} · Event ID <span className="mono">{pending ? pending.sourceEventId : sourceEventId}</span></p>
      <div className="form-actions">
        <button type="button" className="button" disabled={busy} onClick={onClose}>Close</button>
        <button type="submit" className="button primary" disabled={busy || (!pending && !selected.size)}>{busy ? <LoaderCircle className="spin" size={16} /> : null}{pending ? 'Retry same batch' : `Submit ${number(selected.size)} result${selected.size === 1 ? '' : 's'}`}</button>
      </div>
    </form>
  </Sheet>;
}

function MoneyTable({ rows, columns, empty, caption }) {
  const [page, setPage] = useState(1);
  useEffect(() => setPage(1), [rows]);
  if (!rows.length) return <Empty title={empty} />;
  const pages = Math.max(1, Math.ceil(rows.length / PAGE));
  return <>
    <div className="table-wrap"><table className="data-table"><caption className="sr-only">{caption}</caption>
      <thead><tr>{columns.map(([title, , right]) => <th key={title} scope="col" className={right ? 'text-right' : ''}>{title}</th>)}</tr></thead>
      <tbody>{rows.slice((page - 1) * PAGE, page * PAGE).map((r, i) => <tr key={r.id || r.cycleId || r.weekStart || i}>{columns.map(([title, render, right]) => <td key={title} className={right ? 'text-right' : ''}>{render(r)}</td>)}</tr>)}</tbody>
    </table></div>
    <Pager page={page} pages={pages} total={rows.length} onPage={setPage} />
  </>;
}

function EarningsPanel({ earnings, retry, range, onRange, cycleNames }) {
  const [view, setView] = useState('daily');
  const [draft, setDraft] = useState(range);
  useEffect(() => setDraft(range), [range]);
  const cycleName = id => cycleNames.get(id) || `Cycle ${String(id).slice(0, 8)}`;
  const invalid = !!(draft.from && draft.to && draft.from > draft.to);
  return <section className="panel">
    <div className="panel-head"><div><p className="eyebrow">MY PAY · EGP</p><h2>Earnings</h2><p className="muted small-text">Calculated daily pay plus Owner-recorded adjustments. Draft records aren't shown.</p></div>
      <form className="inline wrap" onSubmit={e => { e.preventDefault(); if (!invalid) onRange(draft); }}>
        <label className="field compact"><span>From</span><input type="date" value={draft.from} onChange={e => setDraft({ ...draft, from: e.target.value })} /></label>
        <label className="field compact"><span>To</span><input type="date" value={draft.to} onChange={e => setDraft({ ...draft, to: e.target.value })} /></label>
        <button type="submit" className="button small" disabled={invalid}>Apply</button>
        {(range.from || range.to) && <button type="button" className="text-button" onClick={() => onRange({ from: '', to: '' })}>Clear dates</button>}
      </form>
    </div>
    {invalid && <p className="notice error">From must be on or before To.</p>}
    <Gate state={earnings} retry={retry} what="your earnings">{data => {
      const t = earningsTotals(data);
      return <>
        <div className="facts-band inner">
          <Metric title="Net pay · EGP" value={money(t.net)} detail="Base + adjustments" />
          <Metric title="Base pay · EGP" value={money(t.base)} detail={`${number(t.records)} daily records`} />
          <Metric title="Adjustments · EGP" value={money(t.adjustments)} detail="Recorded corrections" />
          <Metric title="Delivered shipments" value={number(t.delivered)} detail="On paid assignments" />
        </div>
        <p className="notice">Totals come from your daily records only. The weekly and per-cycle views regroup those same records, so don't add them together.</p>
        {data.truncated && <p className="notice warning">This range has more records than can be shown at once (500 daily, 104 weekly). Narrow the dates for complete totals.</p>}
        <div className="table-toolbar"><div className="tabs" role="tablist" aria-label="Earnings views">
          {[['daily', 'Daily', data.daily], ['weekly', 'Weekly', data.weekly], ['cycles', 'By cycle', data.cycles]].map(([id, title, list]) =>
            <button key={id} type="button" role="tab" aria-selected={view === id} className={view === id ? 'active' : ''} onClick={() => setView(id)}>{title} <span>{number((list || []).length)}</span></button>)}
        </div></div>
        {view === 'daily' && <MoneyTable caption="Daily pay records" rows={data.daily || []} empty="No paid days in this range" columns={[
          ['Day', r => date(r.periodStart)], ['Cycle', r => cycleName(r.cycleId)], ['Type', r => <Badge value={r.type} />],
          ['Delivered', r => number(r.deliveredShipments), true], ['Base', r => money(r.totalAmount), true],
          ['Adjustments', r => money(r.adjustmentAmount), true], ['Net', r => <strong>{money(r.netAmount)}</strong>, true], ['Status', r => <Badge value={r.status} />]]} />}
        {view === 'weekly' && <MoneyTable caption="Weekly summaries" rows={data.weekly || []} empty="No weekly summaries in this range" columns={[
          ['Week', r => `${date(r.weekStart)} – ${date(r.weekEnd)}`], ['Base', r => money(r.baseAmount), true],
          ['Adjustments', r => money(r.adjustmentAmount), true], ['Net', r => <strong>{money(r.totalAmount)}</strong>, true], ['Updated', r => dateTime(r.updatedAt)]]} />}
        {view === 'cycles' && <MoneyTable caption="Per-cycle totals" rows={data.cycles || []} empty="No cycles in this range" columns={[
          ['Cycle', r => cycleName(r.cycleId)], ['Records', r => number(r.records), true], ['Delivered', r => number(r.deliveredShipments), true],
          ['Base', r => money(r.baseAmount), true], ['Adjustments', r => money(r.adjustmentAmount), true], ['Net', r => <strong>{money(r.totalAmount)}</strong>, true]]} />}
      </>;
    }}</Gate>
  </section>;
}

function HistoryPanel({ history, retry, onOpen }) {
  return <section className="panel">
    <div className="panel-head"><div><p className="eyebrow">COMPLETED WORK</p><h2>History</h2><p className="muted small-text">Finalized assignments and every reported outcome.</p></div></div>
    <Gate state={history} retry={retry} what="your history">{items => !items.length
      ? <Empty title="No finalized assignments yet">Assignments appear here once every claimed shipment has a result.</Empty>
      : <MoneyTable caption="Finalized assignments" rows={items} empty="No finalized assignments" columns={[
        ['Route', a => <><strong className="mono">{a.routeId}</strong> <Badge value={a.type} /></>], ['Cycle', a => a.cycle?.name || '—'],
        ['Returned', a => dateTime(a.returnedAt)], ['Delivered', a => number(a.deliveredCount), true], ['Returned / unresolved', a => `${number(a.returnedCount)} / ${number(a.unresolvedCount)}`, true],
        ['Results', a => <button type="button" className="text-button" aria-label={`View results for ${a.assignmentId}`} onClick={() => onOpen(a)}>View {number((a.results || []).length)}</button>, true]]} />}</Gate>
  </section>;
}

function HistorySheet({ assignment, onClose }) {
  return <Sheet title={`Results · ${assignment.routeId}`} subtitle={`${assignment.assignmentId} · returned ${dateTime(assignment.returnedAt)}`} onClose={onClose}>
    <MoneyTable caption="Reported outcomes" rows={assignment.results || []} empty="No results recorded" columns={[
      ['Shipment', r => <span className="mono">{r.shipmentId}</span>], ['Outcome', r => <Badge value={r.outcome} />],
      ['Reason', r => r.reason || '—'], ['Occurred', r => dateTime(r.occurredAt)]]} />
  </Sheet>;
}

export function DriverWorkspace({ client, user, notify = () => {} }) {
  const isDriver = user?.role === 'DRIVER';
  const [tab, setTab] = useState('routes');
  const [range, setRange] = useState({ from: '', to: '' });
  const [confirmed, setConfirmed] = useState({});
  const [claimFor, setClaimFor] = useState(null);
  const [reportFor, setReportFor] = useState(null);
  const [historyFor, setHistoryFor] = useState(null);

  // /driver/routes is unpaginated (server caps at 200), so client.list would re-request the same page.
  const loadRoutes = useCallback(signal => client.request('/driver/routes', { signal }), [client]);
  const loadAssignments = useCallback(signal => client.list('/driver/assignments', { signal }), [client]);
  const loadHistory = useCallback(signal => client.list('/driver/history', { signal }), [client]);
  const loadEarnings = useCallback(signal => client.request(earningsQuery(range), { signal }), [client, range]);
  const [routes, reloadRoutes] = useResource(loadRoutes, isDriver);
  const [assignments, reloadAssignments] = useResource(loadAssignments, isDriver);
  const [history, reloadHistory] = useResource(loadHistory, isDriver);
  const [earnings, reloadEarnings] = useResource(loadEarnings, isDriver);

  const markReported = useCallback((assignmentId, ids) => setConfirmed(m => ({ ...m, [assignmentId]: [...new Set([...(m[assignmentId] || []), ...ids])] })), []);
  const knownFor = useCallback(a => reportedIds(a, confirmed[a.id]), [confirmed]);
  const reloadAll = () => { reloadRoutes(); reloadAssignments(); reloadHistory(); reloadEarnings(); };
  const afterClaim = () => { reloadRoutes(); reloadAssignments(); };

  const assignmentList = useMemo(() => assignments.data || [], [assignments.data]);
  const frozen = useMemo(() => new Set(assignmentList.filter(a => a.routeAuthorizationId && (a.returnedAt || knownFor(a).size)).map(a => a.routeAuthorizationId)), [assignmentList, knownFor]);
  const routeByGrant = useMemo(() => new Map((routes.data?.items || []).map(r => [r.id, r])), [routes.data]);
  const cycleNames = useMemo(() => {
    const names = new Map();
    for (const a of [...assignmentList, ...(history.data || [])]) if (a.cycle?.id) names.set(a.cycle.id, `${a.cycle.name} · ${date(a.cycle.date)}`);
    for (const r of routes.data?.items || []) if (r.cycleId && r.cycle) names.set(r.cycleId, `${r.cycle.name} · ${date(r.cycle.date)}`);
    return names;
  }, [assignmentList, history.data, routes.data]);
  const liveReport = reportFor ? assignmentList.find(a => a.id === reportFor.id) || reportFor : null;
  const liveKnown = useMemo(() => (liveReport ? knownFor(liveReport) : new Set()), [liveReport, knownFor]);

  if (!isDriver) return <section className="panel"><p className="notice warning">The driver workspace needs a driver account. Sign in with the DRIVER user linked to your driver profile.</p></section>;

  const busy = [routes, assignments, history, earnings].some(r => r.status === 'loading');
  const openRoutes = (routes.data?.items || []).filter(r => claimState(r, frozen.has(r.id))[0] === 'OPEN').length;
  const openAssignments = assignmentList.filter(canReport).length;
  const tabs = [['routes', 'My routes', Route, openRoutes], ['assignments', 'Assignments & results', ClipboardCheck, openAssignments], ['earnings', 'Earnings & history', Wallet, null]];
  return <div className="stack driver-workspace">
    <div className="split wrap">
      <div className="tabs" role="tablist" aria-label="Driver workspace">
        {tabs.map(([id, title, Icon, count]) => <button key={id} type="button" role="tab" aria-selected={tab === id} className={tab === id ? 'active' : ''} onClick={() => setTab(id)}><Icon size={14} /> {title}{count ? <span>{number(count)}</span> : null}</button>)}
      </div>
      <button type="button" className="button small refresh-button" disabled={busy} onClick={reloadAll}><RefreshCw size={14} className={busy ? 'spin' : ''} /> Refresh</button>
    </div>
    {tab === 'routes' && <RoutesTab routes={routes} retry={reloadRoutes} frozen={frozen} onClaim={setClaimFor} />}
    {tab === 'assignments' && <AssignmentsTab assignments={assignments} retry={reloadAssignments} knownFor={knownFor} onReport={setReportFor} />}
    {tab === 'earnings' && <>
      <EarningsPanel earnings={earnings} retry={reloadEarnings} range={range} onRange={setRange} cycleNames={cycleNames} />
      <HistoryPanel history={history} retry={reloadHistory} onOpen={setHistoryFor} />
    </>}
    {claimFor && <ClaimSheet client={client} route={claimFor} notify={notify} onChanged={afterClaim} onClose={() => setClaimFor(null)} />}
    {liveReport && <ResultsSheet client={client} assignment={liveReport} known={liveKnown} notify={notify}
      resultsStartedEarlier={!liveKnown.size && routeByGrant.get(liveReport.routeAuthorizationId)?.claimsOpen === false && liveReport.cycle?.status !== 'CLOSED'}
      onReported={markReported} onChanged={reloadAll} onClose={() => setReportFor(null)} />}
    {historyFor && <HistorySheet assignment={historyFor} onClose={() => setHistoryFor(null)} />}
  </div>;
}

export default DriverWorkspace;
