import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {LayoutDashboard, Route, Package, Users, Wallet, ChartNoAxesCombined, Settings2, ChevronRight, ArrowUpRight, Plus, RefreshCw, LogOut, ShieldCheck, CircleHelp, Menu, X, Truck, LoaderCircle, CircleCheck, Layers} from 'lucide-react';
import {createClient} from './api.js';
import {demoUser, resetDemo, DEMO_IDS} from './demo.js';
import {can} from './permissions.js';
import {cycleResources, requiredResources} from './workspace.js';
import {money, date, label, initials, addMoney, isMoney} from './format.js';
import Settings from './Settings.jsx';
import DriverWorkspace from './DriverWorkspace.jsx';
import Login from './Login.jsx';
import {Brand, Badge, Empty} from './components.jsx';
import {Routes, Station, Drivers, Payroll, Budget} from './Pages.jsx';
import ScopeOverview from './ScopeOverview.jsx';
import {defaultScope, pruneScope} from './scope.js';
import {Sheet, ActionForm, createCycleSpec} from './Workflows.jsx';

const sections = [
  ['overview', 'Overview', LayoutDashboard, null],
  ['routes', 'Routes & staffing', Route, 'operationsRead'],
  ['station', 'Station induction', Package, 'operationsRead'],
  ['drivers', 'Drivers', Users, 'driversRead'],
  ['payroll', 'Payroll', Wallet, 'payrollRead'],
  ['budget', 'Budget & reports', ChartNoAxesCombined, 'financeRead'],
  ['settings', 'Administration', Settings2, 'administration'],
  ['imports', 'Data imports', Layers, 'operationsWrite'],
];
const titles = {
  overview: ['Your operation, in focus.', 'A clear view from station induction to driver payroll.'],
  routes: ['Every route. The right capacity.', 'Authorize drivers, review workload and reconcile returns.'],
  station: ['Start at the station.', 'Track induction and shipment outcomes across the cycle.'],
  drivers: ['The people behind the routes.', 'Manage driver profiles and availability.'],
  payroll: ['Accurate pay. Clear approvals.', 'Daily earnings and adjustments, with Owner-only approval.'],
  budget: ['Stay inside the plan.', 'Cycle spending and weekly limits, without double-counting payroll.'],
  settings: ['Rules that keep things moving.', 'Versioned rules, team access and a traceable audit history.'],
  imports: ['Bring your operation together.', 'Upload station, assignment and return files with Owner approval.'],
};
const administration = user => can(user, 'owner') || can(user, 'auditRead') || can(user, 'configRead');

export default function App() {
  const [session, setSession] = useState(null), [reason, setReason] = useState('');
  const [page, setPage] = useState('overview'), [mobile, setMobile] = useState(false);
  const [cycles, setCycles] = useState([]), [cycleId, setCycleId] = useState('');
  const [loadedData, setData] = useState(null), [drivers, setDrivers] = useState(null);
  const [loading, setLoading] = useState(false), [listLoading, setListLoading] = useState(false);
  const [error, setError] = useState(''), [driverError, setDriverError] = useState('');
  const [scope, setScope] = useState(null), [revision, setRevision] = useState(0), [action, setActionState] = useState(null);
  const [detail, setDetail] = useState(null), [toast, setToast] = useState(null), [help, setHelp] = useState(false);
  const detailRequest = useRef(0);
  const setAction = useCallback(spec => setActionState(spec ? {...spec, _key: crypto.randomUUID()} : null), []);
  const logout = useCallback((message = '') => {
    detailRequest.current++;
    setSession(null); setReason(message); setCycles([]); setCycleId(''); setScope(null); setData(null); setDrivers(null);
    setAction(null); setDetail(null); setPage('overview'); setMobile(false); setHelp(false); setToast(null);
    setLoading(false); setListLoading(false); setError(''); setDriverError('');
  }, [setAction]);
  const client = useMemo(() => createClient({token: session?.token || '', demo: session?.demo || false,
    onUnauthorized: () => logout('Your session expired. Please sign in again.')}), [session, logout]);
  const notify = useCallback((message, type = 'success') => setToast({message, type}), []);
  useEffect(() => { if (!toast) return; const timer = setTimeout(() => setToast(null), 6500); return () => clearTimeout(timer); }, [toast]);
  const refresh = useCallback(() => setRevision(n => n + 1), []);
  const user = session?.user;

  useEffect(() => {
    if (!session || !can(user, 'cyclesRead')) return;
    let active = true; const controller = new AbortController(); setListLoading(true);
    client.list('/cycles', {signal: controller.signal}).then(items => {
      if (!active) return;
      items.sort((a,b) => new Date(b.date) - new Date(a.date)); setCycles(items);
      const pick = id => items.some(x => x.id === id) ? id : (session.demo ? items.find(x => x.id === DEMO_IDS.cycles.review)?.id : null) || items[0]?.id || '';
      setCycleId(pick);
      setScope(current => current ? pruneScope(current, items) : defaultScope(items, {demo: session.demo, workingCycleId: pick('')}));
      setError('');
    }).catch(e => { if (active) setError(e.message); }).finally(() => { if (active) setListLoading(false); });
    return () => { active = false; controller.abort(); };
  }, [client, session, user, revision]);

  useEffect(() => {
    if (!session || !can(user, 'driversRead')) return;
    let active = true; const controller = new AbortController();
    client.list('/drivers', {signal: controller.signal}).then(rows => { if (active) {setDrivers(rows); setDriverError('');} })
      .catch(e => { if (active) setDriverError(e.message); });
    return () => { active = false; controller.abort(); };
  }, [client, session, user, revision]);

  useEffect(() => {
    if (!session || !cycleId || can(user, 'driverSelf')) { setLoading(false); return; }
    let active = true; const controller = new AbortController(); setLoading(true);
    setData(prev => prev?._cycleId === cycleId ? prev : null);
    const entries = Object.entries(cycleResources(user, cycleId));
    Promise.allSettled(entries.map(([, job]) => client[job.list ? 'list' : 'request'](job.path, {signal: controller.signal}))).then(results => {
      if (!active) return;
      const values = {}, failures = {};
      results.forEach((result, i) => { const key = entries[i][0]; if (result.status === 'fulfilled') values[key] = result.value; else failures[key] = result.reason.message; });
      setData(prev => ({...(prev?._cycleId === cycleId ? prev : {}), ...values, _cycleId: cycleId, _resourceErrors: failures}));
    }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; controller.abort(); };
  }, [client, session, user, cycleId, revision]);

  if (!session) return <Login reason={reason} onLogin={res => {setReason(''); setSession({...res, demo: false});}}
    onDemo={() => {resetDemo(); setSession({user: demoUser, token: '', demo: true}); setReason('');}}/>;

  const driverMode = can(user, 'driverSelf');
  const allowed = driverMode ? [['driver', 'My workspace', Truck]] : sections.filter(([id,,, capability]) =>
    (!capability || (capability === 'administration' ? administration(user) : can(user, capability))));
  const currentPage = allowed.some(([id]) => id === page) ? page : allowed[0]?.[0] || 'overview';
  const cycle = cycles.find(c => c.id === cycleId);
  const data = {...(loadedData?._cycleId === cycleId ? loadedData : {}), ...(drivers !== null ? {drivers} : {})};
  const overview = currentPage === 'overview';
  const resourceErrors = !overview && loadedData?._cycleId === cycleId ? loadedData._resourceErrors || {} : {};
  const missing = overview ? [] : requiredResources(currentPage, user).filter(key => data[key] === undefined);
  const busy = loading || listLoading;
  const changePage = p => {setPage(p); setMobile(false);};
  const success = message => {notify(message); refresh();};
  const openDetail = async record => {
    const request = ++detailRequest.current; setDetail({loading: true});
    try { const result = await client.request(`/payroll/${encodeURIComponent(record.id)}`); if (request === detailRequest.current) setDetail(result); }
    catch(e) { if (request === detailRequest.current) setDetail({error: e.message}); }
  };
  const closeDetail = () => {detailRequest.current++; setDetail(null);};
  const openCycle = (id, target) => {setCycleId(id); closeDetail(); changePage(target);};
  const heading = driverMode ? ['Your route. Your progress.', 'Claim shipments, record outcomes and see your own earnings.'] : titles[currentPage];

  return <div className="app-shell">
    <a className="skip-link" href="#main">Skip to workspace</a>
    {mobile && <button className="nav-scrim" aria-label="Close navigation" onClick={() => setMobile(false)}/>}
    <aside className={`sidebar ${mobile ? 'is-open' : ''}`}>
      <Brand/><div className="workspace-tag"><span className="workspace-icon"><Truck size={18}/></span><div><strong>{driverMode ? 'Driver workspace' : 'Operations workspace'}</strong><small>Last mile · Egypt</small></div></div>
      <p className="nav-label">WORKSPACE</p><nav aria-label="Main navigation">{allowed.map(([id, title, Icon]) => <button key={id} className={`nav-item ${currentPage === id ? 'active' : ''}`} aria-current={currentPage === id ? 'page' : undefined} onClick={() => changePage(id)}><Icon size={19}/><span>{title}</span></button>)}</nav>
      <div className="sidebar-bottom"><div className="sidebar-note"><ShieldCheck size={20}/><strong>Rules are protected.</strong><p>Every assignment keeps its own pay-rule snapshot.</p><button onClick={() => setHelp(true)}>How RoutePay works <ArrowUpRight size={14}/></button></div>
        <button className="user-profile" onClick={() => logout()} title="Sign out"><span className="avatar">{initials(user.name || user.email)}</span><span><strong>{user.name || user.email}</strong><small>{label(user.role)}</small></span><LogOut size={17}/></button></div>
    </aside>
    <div className="workspace-main"><header className="topbar"><div className="inline"><button className="icon-button mobile-menu" aria-label="Open navigation" onClick={() => setMobile(true)}><Menu size={21}/></button><span className="breadcrumb">Workspace <ChevronRight size={14}/><strong>{allowed.find(x => x[0] === currentPage)?.[1]}</strong></span></div><div className="topbar-right"><span className="timezone">Africa/Cairo · EGP</span><button className="icon-button" aria-label="Workspace help" onClick={() => setHelp(true)}><CircleHelp size={19}/></button><span className="top-avatar">{initials(user.name || user.email)}</span></div></header>
      {session.demo && <div className="demo-banner"><span><span className="status-dot"/><strong>Demo workspace</strong><span className="demo-description"> Sample data. Changes reset when you leave.</span></span><button onClick={() => logout()}>Connect your account <ArrowUpRight size={14}/></button></div>}
      <main id="main" className="main-content">
        <div className="page-heading"><div><p className="eyebrow">ROUTEPAY / {driverMode ? 'DRIVER SELF-SERVICE' : allowed.find(x => x[0] === currentPage)?.[1].toUpperCase()}</p><h1>{heading[0]}</h1><p className="muted">{heading[1]}</p></div>{can(user, 'owner') && <button className="button primary" onClick={() => setAction(createCycleSpec(client))}><Plus size={17}/> New cycle</button>}</div>
        {driverMode ? <DriverWorkspace client={client} user={user} notify={notify}/> : <>
          {can(user, 'cyclesRead') && <div className="cycle-bar"><div className="cycle-picker"><span className="cycle-icon"><Layers size={18}/></span>{overview ? <div className="working-cycle-note"><span>WORKING CYCLE</span><strong>{cycle ? `${cycle.name} · ${date(cycle.date)}` : 'None selected'}</strong><small>Overview reports use the filters below. Other pages act on this one cycle.</small></div> : <label><span>WORKING CYCLE · ACTIONS APPLY HERE</span><select aria-label="Working cycle" value={cycleId} onChange={e => {setCycleId(e.target.value); closeDetail();}} disabled={!cycles.length || busy}><option value="" disabled>Select a cycle</option>{cycles.map(c => <option key={c.id} value={c.id}>{c.name} · {date(c.date)}</option>)}</select></label>}</div><div className="inline">{cycle && <Badge value={cycle.status}/>}<button className="button small refresh-button" onClick={refresh} disabled={busy} aria-label="Refresh workspace"><RefreshCw size={15} className={busy ? 'spin' : ''}/><span>Refresh</span></button></div></div>}
          {(error || Object.keys(resourceErrors).length > 0 || driverError) && <div className="notice error" role="alert"><strong>{Object.keys(data).some(key => !key.startsWith('_') && data[key] !== undefined) ? 'Some records could not be refreshed. Existing records may be out of date.' : 'Could not load all workspace records.'}</strong><p>{[error, ...Object.entries(resourceErrors).map(([key, message]) => `${label(key)}: ${message}`), driverError && `Drivers: ${driverError}`].filter(Boolean).join(' · ')}</p><button className="button small" onClick={refresh}>Try again</button></div>}
          {currentPage === 'settings' || currentPage === 'imports' ? <Settings key={`${cycleId}-${currentPage}`} client={client} user={user} cycleId={cycleId} config={data.config} initialTab={currentPage === 'imports' ? 'imports' : can(user, 'owner') || can(user, 'configRead') ? 'rules' : 'audit'} onChanged={refresh} notify={notify}/>
            : currentPage === 'drivers' ? drivers === null ? <Empty title={driverError ? 'Driver records unavailable' : 'Loading drivers…'}>The directory is available even before your first cycle.</Empty> : <Drivers data={data} user={user} client={client} onAction={setAction}/>
            : overview && cycles.length && scope ? <ScopeOverview client={client} user={user} cycles={cycles} scope={scope} onApply={setScope} revision={revision} onOpenCycle={openCycle} onNavigate={changePage}/>
            : busy && (!cycleId || missing.length > 0) ? <div className="loading-state" role="status"><LoaderCircle className="spin" size={27}/><p>Bringing your operation into focus…</p></div>
            : !cycleId && error ? <Empty title="Cycle list unavailable">Try Refresh to load your cycles. Existing cycles may still be present on the server.</Empty>
            : !cycleId ? <Empty title={can(user, 'cyclesRead') ? 'Your first cycle starts here' : 'Your access is scoped'}>{can(user, 'owner') ? 'Choose New cycle to set operating rules. Administration is available now for users and integrations.' : can(user, 'cyclesRead') ? 'Ask your Owner to create an operating cycle.' : administration(user) ? 'Open Administration for your granted configuration or audit access.' : 'Ask your Owner to grant the read permissions you need.'}</Empty>
            : missing.length ? <Empty title="These records are currently unavailable">{missing.map(label).join(', ')} could not be loaded. Use Refresh to try again.</Empty>
            : <>
              {currentPage === 'routes' && <Routes data={data} user={user} cycle={cycle} client={client} onAction={setAction}/>}
              {currentPage === 'station' && <Station data={data} user={user} cycle={cycle} client={client} onAction={setAction} onImports={() => changePage('imports')}/>}
              {currentPage === 'payroll' && <Payroll data={data} user={user} client={client} onAction={setAction} onDetail={openDetail}/>}
              {currentPage === 'budget' && <Budget data={data} client={client} cycleId={cycleId}/>}
            </>}
        </>}
        <footer className="workspace-footer"><span><span className="status-dot"/>{session.demo ? 'Sample operation · not connected to Neon' : 'Authenticated RoutePay workspace'}</span><span>One operation. One source of truth.</span></footer>
      </main>
    </div>
    {action && <ActionForm key={action._key} spec={action} onClose={() => setAction(null)} onSuccess={success}/>}
    {detail && <Sheet title="Payroll record" subtitle="Original earnings and audited adjustments" onClose={closeDetail}>{detail.loading ? <p role="status">Loading record…</p> : detail.error ? <p className="notice error" role="alert">{detail.error}</p> : <div className="stack"><div className="split"><h3>{detail.driver?.name || detail.driver?.driverId}</h3><Badge value={detail.status}/></div><div className="payroll-total"><span>BASE EARNINGS · EGP</span><strong>{money(detail.totalAmount)}</strong></div><dl className="detail-list"><dt>Route earnings</dt><dd>EGP {money(detail.routeEarnings)}</dd><dt>Shipment incentive</dt><dd>EGP {money(detail.shipmentIncentive)}</dd><dt>Net with adjustments</dt><dd>EGP {money([detail.totalAmount, ...(detail.adjustments || []).map(a => a.amount)].every(isMoney) ? addMoney(detail.totalAmount, ...(detail.adjustments || []).map(a => a.amount)) : null)}</dd><dt>Delivered shipments</dt><dd>{detail.deliveredShipments}</dd><dt>Assignment type</dt><dd>{label(detail.type)}</dd><dt>Period</dt><dd>{date(detail.periodStart)}</dd></dl><h3>Adjustments</h3>{detail.adjustments?.length ? detail.adjustments.map(a => <div className="adjustment-row" key={a.id}><span>{a.reason}</span><strong>EGP {money(a.amount)}</strong></div>) : <p className="muted">No adjustments recorded.</p>}<details><summary>Calculation snapshot</summary><pre className="json-view">{JSON.stringify(detail.calculationBreakdown, null, 2)}</pre></details><p className="notice">Approved and locked earnings are immutable. Corrections are recorded as separate adjustments.</p></div>}</Sheet>}
    {help && <Sheet title="From station to payroll" subtitle="How RoutePay connects operations and earnings" onClose={() => setHelp(false)}><ol className="help-steps"><li><strong>Configure a cycle</strong><p>The Owner sets rules and publishes immutable configuration versions. Finance proposes changes outside the app.</p></li><li><strong>Induct and authorize</strong><p>Operations records station events and authorizes linked Driver accounts for routes. The existing On-Road feed remains available.</p></li><li><strong>Claim and report</strong><p>Drivers claim shipments and explicitly report outcomes. The final result calculates their earnings from the stored rules.</p></li><li><strong>Review, approve, lock</strong><p>Operations submits payroll for review without seeing money. Only the Owner approves, locks and adjusts pay. Viewers read only their granted areas.</p></li></ol><p className="notice">RoutePay receives pushed events or approved uploads. It does not connect directly to Station, On-Road, banks or payout systems.</p></Sheet>}
    {toast && <div className={`toast ${toast.type}`} role="status"><CircleCheck size={18}/>{toast.message}<button className="icon-button" aria-label="Dismiss notification" onClick={() => setToast(null)}><X size={16}/></button></div>}
  </div>;
}
