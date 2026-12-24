import React, {useEffect, useState} from 'react';
import {Package, Users, Truck, Wallet, AlertTriangle, ArrowRight, ArrowUpRight, ChartNoAxesCombined, ShieldCheck, LoaderCircle} from 'lucide-react';
import {can} from './permissions.js';
import {money, number, label, date, percent} from './format.js';
import {Badge, Empty, Metric, Table} from './components.jsx';
import ScopeFilters, {rangeText} from './ScopeFilters.jsx';
import {UNASSIGNED, scopeQuery, checkOperational, checkFinancial, mergeCycleRows} from './scope.js';

const STATUSES = ['DELIVERED', 'ASSIGNED', 'INDUCTED', 'RETURNED', 'UNRESOLVED'];
const REPORTS = [
  ['operational', 'operationsRead', '/reports/scope/operational', checkOperational],
  ['financial', 'financeRead', '/reports/scope/financial', checkFinancial],
];
const plural = (n, word) => `${number(n)} ${n === 1 ? word : `${word}s`}`;
const stationName = code => code === UNASSIGNED ? 'Unassigned' : code;

function useScopeReports(client, user, query, revision) {
  const [reports, setReports] = useState({});
  useEffect(() => {
    const jobs = REPORTS.filter(([, capability]) => can(user, capability));
    if (query === null || !jobs.length) { setReports({}); return; }
    const controller = new AbortController();
    setReports(prev => Object.fromEntries(jobs.map(([key]) => [key, {key: query, loading: true, value: prev[key]?.key === query ? prev[key].value : undefined}])));
    for (const [key,, path, check] of jobs) {
      client.request(query ? `${path}?${query}` : path, {signal: controller.signal}).then(check)
        .then(value => { if (!controller.signal.aborted) setReports(prev => ({...prev, [key]: {key: query, value}})); })
        .catch(e => { if (!controller.signal.aborted) setReports(prev => ({...prev, [key]: {key: query, error: e.message || 'Report unavailable', value: prev[key]?.key === query ? prev[key].value : undefined}})); });
    }
    return () => controller.abort();
  }, [client, user, query, revision]);
  return reports;
}

function ShipmentBar({shipments, total}) {
  const shown = STATUSES.filter(s => shipments?.[s]);
  return <div><div className="shipment-bar" role="img" aria-label={`Shipment status: ${shown.map(s => `${label(s)} ${shipments[s]}`).join(', ') || 'none'}`}>{shown.map(s => <span key={s} className={s.toLowerCase()} style={{width: `${total ? shipments[s] / total * 100 : 0}%`}}/>)}</div>
    <div className="shipment-legend">{shown.map(s => <span key={s}><i className={s.toLowerCase()}/>{label(s)} <strong>{number(shipments[s])}</strong></span>)}</div></div>;
}

function ReportProblem({title, report}) {
  if (report?.error) return <div className="notice error" role="alert"><strong>{title} unavailable.</strong> {report.error} No figures are shown until it loads.</div>;
  return <div className="loading-state compact" role="status"><LoaderCircle className="spin" size={22}/><p>Loading {title.toLowerCase()}…</p></div>;
}

function Shifts({title, required, assigned, people, kind}) {
  return <div className="shift-row"><h3>{title}</h3><dl className="detail-list">
    <dt>Shifts required (automatic)</dt><dd>{number(required)}</dd>
    <dt>Shifts assigned</dt><dd>{number(assigned)}</dd>
    <dt>Unique {kind} drivers (by Operations)</dt><dd>{number(people)}</dd></dl></div>;
}

function Operational({report, scopeLabel}) {
  const s = report.summary;
  const gaps = [['regular', s.requiredRegularDrivers - s.regularDriverShiftsAssigned], ['rescue', s.requiredRescueDrivers - s.rescueDriverShiftsAssigned]].filter(([, n]) => n > 0);
  const open = report.exceptions.filter(e => e.status === 'OPEN');
  return <>
    <div className="overview-layout">
      <section className="panel operations-panel" aria-labelledby="delivery-momentum"><div className="panel-head"><div><p className="eyebrow">THE BIG PICTURE · {scopeLabel}</p><h2 id="delivery-momentum">Delivery momentum</h2></div><span className="pill neutral">{number(s.routeCount)} routes</span></div>
        <div className="momentum"><div><span className="big-number">{s.inductedShipments && s.deliverySuccessRate !== null ? percent(s.deliverySuccessRate, 0) : '—'}</span><p>{s.inductedShipments ? 'of inducted shipments delivered' : 'No shipments were inducted in this scope.'}</p></div>
          <div className="momentum-side"><span className="mini-line"><span className="status-dot"/> {number(s.shipments.DELIVERED ?? 0)} delivered</span><span>{number(s.completedAssignments)} assignments returned</span></div></div>
        {s.inductedShipments > 0 && <ShipmentBar shipments={s.shipments} total={s.inductedShipments}/>}
        <p className="panel-foot muted small-text">Shipments are counted by induction date in Africa/Cairo.</p>
      </section>
      <section className="staffing-spotlight scope-staffing" aria-labelledby="staffing-check"><span className="eyebrow">STAFFING CHECK</span><h2 id="staffing-check">{gaps.length ? 'A little more cover.' : 'Ready for the road.'}</h2>
        {gaps.length > 0 && <p className="staffing-gap">{gaps.map(([kind, n]) => `${number(n)} more ${kind} driver ${n === 1 ? 'shift' : 'shifts'}`).join(' · ')} needed.</p>}
        <p>Required shifts are calculated automatically per cycle day and summed. Unique drivers are the distinct people Operations assigned.</p>
        <Shifts title="Regular" kind="regular" required={s.requiredRegularDrivers} assigned={s.regularDriverShiftsAssigned} people={s.distinctRegularDrivers}/>
        <Shifts title="Rescue" kind="rescue" required={s.requiredRescueDrivers} assigned={s.rescueDriverShiftsAssigned} people={s.distinctRescueDrivers}/>
      </section>
    </div>
    {open.length > 0 && <section className="panel"><div className="panel-head"><div><p className="eyebrow">NEEDS ATTENTION</p><h2>Open exceptions</h2></div><span className="pill open">{open.length} open</span></div>
      <ul className="scope-exceptions">{open.slice(0, 8).map(e => <li key={e.id}><AlertTriangle size={16}/><span><strong>{label(e.type)}</strong><small>{e.description}</small></span><span className="muted small-text">{report.cycles.find(c => c.cycleId === e.cycleId)?.name || e.cycleId}</span></li>)}</ul>
      {open.length > 8 && <p className="panel-foot muted small-text">Showing 8 of {open.length}. Open a cycle to review the rest.</p>}</section>}
  </>;
}

function Financial({report}) {
  const s = report.summary;
  return <section className="panel scope-financial" aria-labelledby="wages-spent"><div className="panel-head"><div><p className="eyebrow">RECORDED PAYROLL · NOT PAYMENT CONFIRMATION</p><h2 id="wages-spent">Where wages come from</h2></div><span className="pill neutral">{number(s.recordCount)} daily records</span></div>
    <div className="stack"><dl className="detail-list">
      <dt>Regular route wages</dt><dd>EGP {money(s.regularRouteWages)}</dd>
      <dt>Rescue wages</dt><dd>EGP {money(s.rescueWages)}</dd>
      <dt>Delivered-shipment fees</dt><dd>EGP {money(s.shipmentFees)}</dd>
      <dt>Adjustments</dt><dd>EGP {money(s.adjustmentAmount)}</dd>
      <dt className="total">Total wages spent</dt><dd className="total">EGP {money(s.totalWagesSpent)}</dd></dl>
      <p className="small-text muted">{s.recordCount ? 'Daily payroll records by period start plus their adjustments. Drafts and weekly summaries are excluded.' : 'No payroll has been recorded for this scope yet.'}</p></div></section>;
}

export default function ScopeOverview({client, user, cycles, scope, onApply, revision, onOpenCycle, onNavigate}) {
  const ops = can(user, 'operationsRead'), fin = can(user, 'financeRead');
  const query = scopeQuery(scope, cycles);
  const reports = useScopeReports(client, user, query, revision);
  const current = key => reports[key]?.key === query ? reports[key] : (ops && key === 'operational') || (fin && key === 'financial') ? {loading: true} : undefined;
  const o = current('operational'), f = current('financial');
  const busy = !!(o?.loading || f?.loading);
  const scopeLabel = rangeText(scope.period).toUpperCase();
  const openTarget = ops ? ['routes', 'Open routes'] : fin ? ['budget', 'Open budget'] : can(user, 'payrollRead') ? ['payroll', 'Open payroll'] : null;
  const rows = mergeCycleRows(o?.value, f?.value, cycles);
  const authorized = [ops && o, fin && f].filter(r => r !== false);
  const empty = authorized.every(r => r?.value && !r.error && !r.loading && !r.value.cycles.length);

  const stale = [[o, 'Operational report'], [f, 'Financial report']].filter(([r]) => r?.error && r.value);
  const granted = <ScopedAccess user={user} onNavigate={onNavigate}/>;
  if (!ops && !fin) return granted;
  return <>
    <ScopeFilters key={JSON.stringify(scope)} cycles={cycles} applied={scope} onApply={onApply} busy={busy}/>
    {query === null ? <Empty title="This scope is no longer available">The selected stations or cycles were removed. Choose a new scope and apply it.</Empty>
      : empty ? <Empty title="No cycles in this scope">No selected cycle has records for {rangeText(scope.period)}. Try another period or All dates.</Empty>
      : <>
        {stale.map(([r, title]) => <div key={title} className="notice warning" role="alert"><strong>{title} could not be refreshed.</strong> {r.error} Showing the last figures loaded for this same scope; they may be out of date.</div>)}
        <div className={`facts-band ${busy ? 'is-refreshing' : ''}`} aria-busy={busy}>
          {ops && o?.value ? <>
            <Metric title="Inducted shipments" value={number(o.value.summary.inductedShipments)} detail={`${plural(o.value.summary.cycleCount, 'cycle')} · ${plural(o.value.summary.stationCount, 'station')}`} icon={Package}/>
            <Metric title="Regular driver shifts" value={`${number(o.value.summary.regularDriverShiftsAssigned)} / ${number(o.value.summary.requiredRegularDrivers)}`} detail="Assigned / required" icon={Users}/>
            <Metric title="Rescue driver shifts" value={`${number(o.value.summary.rescueDriverShiftsAssigned)} / ${number(o.value.summary.requiredRescueDrivers)}`} detail="Assigned / required" icon={Truck}/>
          </> : ops && <div className="facts-span"><ReportProblem title="Operational report" report={o}/></div>}
          {fin ? f?.value ? <Metric title="Total wages spent · EGP" value={money(f.value.summary.totalWagesSpent)} detail="Recorded payroll · not payment confirmation" icon={Wallet}/> : <div className="facts-span narrow"><ReportProblem title="Financial report" report={f}/></div>
            : o?.value && <Metric title="Open exceptions" value={number(o.value.exceptions.filter(e => e.status === 'OPEN').length)} detail="Awaiting operational review" icon={AlertTriangle}/>}
        </div>
        {ops && o?.value && <Operational report={o.value} scopeLabel={scopeLabel}/>}
        {fin && f?.value && <Financial report={f.value}/>}
        {rows.length > 0 && <section className="panel"><div className="panel-head"><div><p className="eyebrow">CYCLES IN SCOPE</p><h2>Cycle breakdown</h2></div><span className="muted small-text">Open a cycle to work on it. Changes always apply to one working cycle.</span></div>
          <Table rows={rows} caption="Cycles in the selected scope" columns={[
            {key: 'name', title: 'Cycle', render: r => <strong>{r.name}</strong>},
            {key: 'stationCode', title: 'Station', render: r => <span className="mono">{stationName(r.stationCode)}</span>},
            {key: 'date', title: 'Date', render: r => date(r.date)},
            ...(o?.value ? [
              {key: 'inductedShipments', title: 'Inducted', align: 'right', render: r => r.operational ? number(r.operational.inductedShipments) : '—'},
              {key: 'regular', title: 'Regular shifts', align: 'right', render: r => r.operational ? `${number(r.operational.regularDriverShiftsAssigned)} / ${number(r.operational.requiredRegularDrivers)}` : '—'},
              {key: 'rescue', title: 'Rescue shifts', align: 'right', render: r => r.operational ? `${number(r.operational.rescueDriverShiftsAssigned)} / ${number(r.operational.requiredRescueDrivers)}` : '—'},
            ] : []),
            ...(f?.value ? [{key: 'wages', title: 'Wages spent · EGP', align: 'right', render: r => <strong className="money">{r.financial ? money(r.financial.totalWagesSpent) : '—'}</strong>}] : []),
            {key: 'open', title: '', align: 'right', render: r => openTarget && cycles.some(c => c.id === r.cycleId) ? <button className="text-button" aria-label={`${openTarget[1]} for ${r.name}`} onClick={() => onOpenCycle(r.cycleId, openTarget[0])}>{openTarget[1]} <ArrowUpRight size={14}/></button> : null},
          ]}/></section>}
      </>}
    {user.role === 'VIEWER' && granted}
  </>;
}

function ScopedAccess({user, onNavigate}) {
  const cards = [
    can(user, 'payrollRead') && ['payroll', Wallet, 'Daily payroll', 'Original earnings and adjustments stay distinct for one working cycle.', 'Open payroll'],
    can(user, 'financeRead') && ['budget', ChartNoAxesCombined, 'Budget & reports', 'Cycle budgets and weekly limits, without adding weekly summaries.', 'Open budget & reports'],
    (can(user, 'configRead') || can(user, 'auditRead')) && ['settings', ShieldCheck, 'Configuration & audit', 'Only your granted information is returned. Financial audit detail needs Payroll read and Financial read.', 'Open administration'],
  ].filter(Boolean);
  return <section className="panel scoped-overview"><div className="panel-head"><div><p className="eyebrow">YOUR GRANTED WORKSPACE</p><h2>Read what you need. Keep decisions clear.</h2><p className="muted">Viewer access is read-only. Finance proposes changes outside RoutePay; only the Owner makes financial changes.</p></div></div>
    {cards.length ? <div className="access-summary">{cards.map(([page, Icon, title, text, action]) => <div key={page}><Icon size={21}/><h3>{title}</h3><p>{text}</p><button className="button" onClick={() => onNavigate(page)}>{action} <ArrowRight size={15}/></button></div>)}</div>
      : <Empty title="Your access is scoped">Ask your Owner to grant the read permissions you need.</Empty>}</section>;
}
