import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { dateTime } from './format.js';
import {
  Check, ConfigVersions, ErrorNotice, Field, IntegrationCredentials, PermissionChecks, ReasonField,
  isFreezeError, isUuid, refreshAfter, useAction,
} from './AdminExtras.jsx';

const MANAGED_ROLES = ['OPERATIONS', 'DRIVER', 'VIEWER'];
const UPLOAD_ROLES = ['OWNER', 'OPERATIONS'];
const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;
const UPLOAD_TIMEOUT_MS = 120000;
const UNCERTAIN_CODES = ['TIMEOUT', 'NETWORK'];

const IMPORT_KINDS = {
  STATION: {
    label: 'Station inductions',
    path: '/station/import',
    headers: ['shipmentId', 'routeId', 'cycleId', 'inductedAt', 'sourceEventId'],
    sample: (c) => ['SHP-1001', 'R-102', c, '2026-11-28T06:11:00+02:00', 'station-SHP-1001-induct'],
  },
  ASSIGNMENTS: {
    label: 'On-Road assignments',
    path: '/on-road/import/assignments',
    headers: ['driverId', 'routeId', 'cycleId', 'assignmentId', 'assignedShipmentIds', 'assignedAt', 'type', 'sourceEventId'],
    sample: (c) => ['DRV-1002', 'R-102', c, 'ASG-R102-DRV1002', 'SHP-1001;SHP-1002', '2026-11-28T08:05:00+02:00', '', 'onroad-assign-ASG-R102-DRV1002'],
  },
  RETURNS: {
    label: 'On-Road returns',
    path: '/on-road/import/returns',
    headers: ['driverId', 'cycleId', 'assignmentId', 'assignedCount', 'returnedAt', 'sourceEventId', 'shipmentId', 'outcome', 'reason'],
    sample: (c) => ['DRV-1002', c, 'ASG-R102-DRV1002', '1', '2026-11-28T19:00:00+02:00', 'onroad-return-ASG-R102-DRV1002', 'SHP-1001', 'DELIVERED', ''],
  },
};

const RULE_FIELDS = [
  { key: 'stationCode', label: 'Station code', type: 'station', group: 'Operational' },
  { key: 'staffingMode', label: 'Staffing calculation', type: 'select', options: ['FIXED', 'VOLUME'], group: 'Operational' },
  { key: 'rescueDriversPerRegularDrivers', label: 'Regular drivers per rescue driver (VOLUME)', type: 'int', min: 1, group: 'Operational' },
  { key: 'regularDriversPerRoute', label: 'Regular drivers per route (FIXED)', type: 'int', min: 1, group: 'Operational' },
  { key: 'minShipmentsPerDriver', label: 'Min shipments per driver', type: 'int', min: 0, group: 'Operational' },
  { key: 'maxShipmentsPerDriver', label: 'Max shipments per driver', type: 'int', min: 1, group: 'Operational' },
  { key: 'maxRescueDrivers', label: 'Max rescue drivers (FIXED)', type: 'int', min: 0, group: 'Operational' },
  { key: 'maxTotalCapacity', label: 'Max total capacity (blank = none)', type: 'int', min: 1, optional: true, group: 'Operational' },
  { key: 'shipmentTargetPerRoute', label: 'Shipment target per route (blank = none)', type: 'int', min: 1, optional: true, group: 'Operational' },
  { key: 'maxDriversPerRoute', label: 'Max drivers per route (blank = none)', type: 'int', min: 1, optional: true, group: 'Operational' },
  { key: 'routeShipmentCapacity', label: 'Route shipment capacity (blank = none)', type: 'int', min: 1, optional: true, group: 'Operational' },
  { key: 'maxConcurrentRoutesPerDriver', label: 'Max concurrent routes per driver (blank = none)', type: 'int', min: 1, optional: true, group: 'Operational' },
  { key: 'multiDriverPerRoute', label: 'Allow multiple regular drivers per route', type: 'bool', group: 'Operational' },
  { key: 'fixedWagePerRegularRoute', label: 'Fixed wage per regular route (EGP)', type: 'money', group: 'Financial' },
  { key: 'incentivePerDeliveredShipment', label: 'Incentive per delivered shipment (EGP)', type: 'money', group: 'Financial' },
  { key: 'fixedRescueWage', label: 'Fixed rescue wage (EGP)', type: 'money', group: 'Financial' },
  { key: 'rescueDeliveryIncentive', label: 'Rescue delivery incentive (EGP, blank = none)', type: 'money', optional: true, group: 'Financial' },
  { key: 'weeklyBudget', label: 'Weekly budget (EGP, blank = none)', type: 'money', optional: true, group: 'Financial' },
  { key: 'cycleBudget', label: 'Cycle budget (EGP, blank = none)', type: 'money', optional: true, group: 'Financial' },
];

function configToForm(config) {
  const form = {};
  for (const f of RULE_FIELDS) {
    const v = config?.[f.key] ?? ({ staffingMode: 'FIXED', rescueDriversPerRegularDrivers: 4, stationCode: 'UNASSIGNED' })[f.key];
    form[f.key] = f.type === 'bool' ? Boolean(v) : v === null || v === undefined ? '' : String(v);
  }
  return form;
}

function parseRule(field, raw) {
  if (field.type === 'bool') return { value: raw };
  const text = raw.trim();
  if (field.type === 'select') return field.options.includes(text) ? { value: text } : { error: `${field.label} is not valid` };
  if (field.type === 'station') return /^[A-Z0-9][A-Z0-9_-]{0,31}$/.test(text.toUpperCase()) ? { value: text.toUpperCase() } : { error: 'Station code must be 1–32 letters, numbers, underscores or hyphens, starting with a letter or number.' };
  if (text === '') return field.optional ? { value: null } : { error: `${field.label} is required` };
  if (field.type === 'int') {
    if (!/^\d+$/.test(text) || Number(text) < field.min) return { error: `${field.label} must be a whole number ≥ ${field.min}` };
    return { value: Number(text) };
  }
  if (!/^\d+(\.\d{1,2})?$/.test(text)) return { error: `${field.label} must be a non-negative amount with at most 2 decimals` };
  return { value: text };
}

function sameRule(field, next, prev) {
  if (field.type === 'money' && next !== null && prev !== null && prev !== undefined) return Number(next) === Number(prev);
  return next === (prev ?? null);
}

function hasFinancialConfig(config) {
  return Boolean(config) && Object.prototype.hasOwnProperty.call(config, 'fixedWagePerRegularRoute');
}

function CycleRules({ client, cycleId, config, isOwner, frozen, onFrozen, onSaved, notify }) {
  const [form, setForm] = useState(() => configToForm(config));
  const [reason, setReason] = useState('');
  const [effectiveFrom, setEffectiveFrom] = useState('');
  const [intent, setIntentState] = useState('publish');
  // Submit fires before React re-renders after the button click, so the handler reads a ref.
  const intentRef = useRef('publish');
  const setIntent = (next) => { intentRef.current = next; setIntentState(next); };
  const { busy, error, setError, run } = useAction();
  const groups = hasFinancialConfig(config) ? ['Operational', 'Financial'] : ['Operational'];
  const editable = isOwner && !frozen;

  // Keyed on version, not identity, so an app refresh doesn't discard unsaved edits.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { setForm(configToForm(config)); }, [cycleId, config?.version]);
  useEffect(() => { if (isFreezeError(error)) onFrozen(error.message); }, [error, onFrozen]);

  const submit = async (e) => {
    e.preventDefault();
    const changes = {};
    for (const f of RULE_FIELDS) {
      const parsed = parseRule(f, form[f.key]);
      if (parsed.error) return setError({ message: parsed.error });
      if (!sameRule(f, parsed.value, config[f.key])) changes[f.key] = parsed.value;
    }
    if (form.staffingMode === 'VOLUME' && !form.multiDriverPerRoute) return setError({ message: 'VOLUME staffing requires Allow multiple regular drivers per route. Enable it or choose FIXED staffing.' });
    if (!Object.keys(changes).length) return setError({ message: 'No rule values changed.' });
    if (!reason.trim()) return setError({ message: 'An audit reason is required.' });
    if (intentRef.current === 'draft') {
      const body = { changes, reason: reason.trim() };
      if (effectiveFrom) {
        const at = new Date(effectiveFrom);
        if (Number.isNaN(at.getTime())) return setError({ message: 'Draft effective time is not a valid date.' });
        body.effectiveFrom = at.toISOString();
      }
      const res = await run(() => client.request(`/config/cycles/${cycleId}/versions`, { method: 'POST', body }));
      if (!res) return;
      notify(`Draft version ${res.version} saved; publish it from Configuration versions`);
      setReason('');
      setEffectiveFrom('');
      setForm(configToForm(config));
      await onSaved(null);
      return;
    }
    const res = await run(() => client.request(`/config/cycles/${cycleId}`, { method: 'PATCH', body: { changes, reason: reason.trim() } }));
    if (!res) return;
    const changed = res.changed || [];
    notify(changed.length ? `Published version ${res.version?.version ?? ''}: ${changed.join(', ')}` : 'Saved; no fields actually changed', changed.length ? 'success' : 'warning');
    setReason('');
    await onSaved(res.config ?? null);
  };

  return (
    <form className="stack" onSubmit={submit} aria-busy={busy}>
      <p className="muted">
        Config version {config.version ?? '—'}{hasFinancialConfig(config) ? ` · currency ${config.currency ?? 'EGP'}` : ''}.
        {isOwner
          ? ' Changes are accepted only while the cycle is ACTIVE and has no assignments or route authorizations; the server rejects them otherwise.'
          : ' Read-only: only the Owner can change rules.'}
        {!hasFinancialConfig(config) && ' Rates and budgets are not visible to your account.'}
      </p>
      <p className="muted">VOLUME: regular drivers = inducted shipments ÷ maximum per driver, rounded up; rescue drivers = regular drivers ÷ rescue ratio, rounded up. Period totals add each day’s requirements. FIXED retains legacy route staffing. Named drivers remain Operations-controlled.</p>
      {isOwner && frozen && <div className="notice warning" role="status"><strong>Configuration frozen:</strong> {frozen}</div>}
      {groups.map((g) => (
        <fieldset key={g} className="form-grid" disabled={!editable || busy}>
          <legend className="eyebrow">{g} rules</legend>
          {RULE_FIELDS.filter((f) => f.group === g).map((f) => (
            f.type === 'bool' ? (
              <div className="field span-2" key={f.key}>
                <label className="inline">
                  <input type="checkbox" checked={form[f.key]} onChange={(e) => setForm({ ...form, [f.key]: e.target.checked })} />
                  {f.label}
                </label>
              </div>
            ) : (
              <Field key={f.key} label={f.label}>
                {(id) => (
                  f.type === 'select' ? <select id={id} value={form[f.key]} onChange={(e) => setForm({ ...form, [f.key]: e.target.value, ...(f.key === 'staffingMode' && e.target.value === 'VOLUME' ? { multiDriverPerRoute: true } : {}) })}>{f.options.map((option) => <option key={option} value={option}>{option}</option>)}</select> :
                  <input id={id} inputMode={f.type === 'int' ? 'numeric' : f.type === 'station' ? 'text' : 'decimal'} maxLength={f.type === 'station' ? 32 : undefined} required={!f.optional} value={form[f.key]}
                    onChange={(e) => setForm({ ...form, [f.key]: e.target.value })} />
                )}
              </Field>
            )
          ))}
        </fieldset>
      ))}
      {editable && (
        <>
          <div className="form-grid">
            <ReasonField value={reason} onChange={setReason} disabled={busy} />
            <Field label="Draft effective from (optional)" hint="Only used by Save as draft. Your local time; blank means now. A draft cannot be published before this time.">
              {(id, hintId) => <input id={id} type="datetime-local" aria-describedby={hintId} value={effectiveFrom} disabled={busy} onChange={(e) => setEffectiveFrom(e.target.value)} />}
            </Field>
          </div>
          <ErrorNotice error={error} />
          <div className="inline">
            <button type="submit" className="button primary" disabled={busy} onClick={() => setIntent('publish')}>{busy && intent === 'publish' ? 'Saving…' : 'Save rules'}</button>
            <button type="submit" className="button" disabled={busy} onClick={() => setIntent('draft')}>{busy && intent === 'draft' ? 'Saving draft…' : 'Save as draft'}</button>
            <button type="button" className="button" disabled={busy} onClick={() => { setForm(configToForm(config)); setReason(''); setEffectiveFrom(''); setError(null); }}>Reset</button>
          </div>
          <p className="muted">Save rules publishes a new version immediately. Save as draft records a version to publish later.</p>
        </>
      )}
      {isOwner && frozen && <ErrorNotice error={error} />}
    </form>
  );
}

function CycleLookup({ onLoad }) {
  const [value, setValue] = useState('');
  const [error, setError] = useState(null);
  const submit = (e) => {
    e.preventDefault();
    const id = value.trim();
    if (!isUuid(id)) return setError({ message: 'Enter a cycle UUID such as 8b1c6f0e-0000-4000-8000-000000000000.' });
    setError(null);
    onLoad(id);
  };
  return (
    <form className="form-grid" onSubmit={submit}>
      <Field label="Cycle ID (UUID)" hint="No cycle is selected. Rules belong to a cycle; enter a known cycle ID to view its configuration.">
        {(id, hintId) => <input id={id} className="mono" autoComplete="off" aria-describedby={hintId} value={value} onChange={(e) => setValue(e.target.value)} />}
      </Field>
      <div className="field"><span aria-hidden="true">&nbsp;</span><button type="submit" className="button">Load config</button></div>
      <div className="span-2"><ErrorNotice error={error} /></div>
    </form>
  );
}

function RulesTab({ client, cycleId, config, isOwner, onChanged, notify }) {
  const [manualId, setManualId] = useState('');
  const [local, setLocal] = useState(null);
  const [frozen, setFrozen] = useState('');
  const [revision, setRevision] = useState(0);
  const [lookupAttempt, setLookupAttempt] = useState(0);
  const { busy, error, run } = useAction();
  const activeId = cycleId || manualId;
  const propConfig = cycleId && config && (!config.cycleId || config.cycleId === cycleId) ? config : null;
  const localConfig = local && local.cycleId === activeId ? local : null;
  const effective = localConfig && (!propConfig || (localConfig.version ?? 0) > (propConfig.version ?? 0)) ? localConfig : propConfig || localConfig;

  const load = useCallback(async () => {
    if (!activeId) return;
    const res = await run(() => client.request(`/config/cycles/${activeId}`));
    if (res) setLocal({ ...res, cycleId: res.cycleId ?? activeId });
  }, [activeId, client, run]);

  useEffect(() => { setFrozen(''); }, [activeId]);
  // lookupAttempt re-runs the fetch when the same UUID is submitted again after a failure.
  useEffect(() => { if (activeId && !propConfig) load(); }, [activeId, propConfig, load, lookupAttempt]);

  const onFrozen = useCallback((message) => setFrozen(message), []);
  const onSaved = useCallback(async (next) => {
    if (next) setLocal({ ...next, cycleId: next.cycleId ?? activeId });
    setRevision((n) => n + 1);
    if (next) await refreshAfter(onChanged, notify);
  }, [activeId, onChanged, notify]);

  return (
    <div className="stack">
      {!cycleId && (
        <section className="stack">
          <p className="notice">{isOwner ? 'No cycle is selected yet. Create a cycle first; imports, team, integrations and audit work without one.' : 'Your account cannot list cycles here.'}</p>
          <CycleLookup onLoad={(id) => { setLocal(null); setManualId(id); setLookupAttempt((n) => n + 1); }} />
          {manualId && <p className="muted">Showing cycle <span className="mono">{manualId}</span>.</p>}
        </section>
      )}
      <ErrorNotice error={error} />
      {activeId && !effective && <p className="empty">{busy ? 'Loading configuration…' : 'No configuration loaded for this cycle.'}</p>}
      {activeId && effective && (
        <>
          <CycleRules client={client} cycleId={activeId} config={effective} isOwner={isOwner} frozen={frozen} onFrozen={onFrozen} onSaved={onSaved} notify={notify} />
          {isOwner && (
            <ConfigVersions client={client} cycleId={activeId} currentVersion={effective.version} frozen={frozen} onFrozen={onFrozen}
              notify={notify} revision={revision} onPublished={async () => { await load(); setRevision((n) => n + 1); await refreshAfter(onChanged, notify); }} />
          )}
          {isOwner && <ConfigHistory client={client} cycleId={activeId} version={`${effective.version}-${revision}`} />}
        </>
      )}
    </div>
  );
}

function approvalState(a) {
  if (a.revokedAt) return 'REVOKED';
  return new Date(a.expiresAt) <= new Date() ? 'EXPIRED' : 'ACTIVE';
}

function downloadTemplate(kind, cycleId) {
  const def = IMPORT_KINDS[kind];
  const esc = (v) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
  const csv = [def.headers, def.sample(cycleId || 'CYCLE-UUID')].map((r) => r.map(esc).join(',')).join('\n') + '\n';
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = `${kind.toLowerCase()}-import-template.csv`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

function Approvals({ client, notify, approvals, reload, loading, loadError }) {
  const [form, setForm] = useState({ kind: 'STATION', expiresAt: '', reason: '' });
  const [revoke, setRevoke] = useState({ id: null, reason: '' });
  const { busy, error, setError, run } = useAction();

  const issue = async (e) => {
    e.preventDefault();
    const expires = new Date(form.expiresAt);
    if (Number.isNaN(expires.getTime()) || expires <= new Date()) return setError({ message: 'Expiry must be a future date and time.' });
    if (!form.reason.trim()) return setError({ message: 'An audit reason is required.' });
    const res = await run(() => client.request('/import-approvals', { method: 'POST', body: { kind: form.kind, expiresAt: expires.toISOString(), reason: form.reason.trim() } }));
    if (!res) return;
    notify(`Approval issued: ${res.id}`);
    setForm({ ...form, reason: '' });
    await reload();
  };

  const doRevoke = async (e) => {
    e.preventDefault();
    if (!revoke.reason.trim()) return setError({ message: 'A revoke reason is required.' });
    const res = await run(() => client.request(`/import-approvals/${revoke.id}/revoke`, { method: 'POST', body: { reason: revoke.reason.trim() } }));
    if (!res) return;
    notify('Approval revoked');
    setRevoke({ id: null, reason: '' });
    await reload();
  };

  return (
    <section className="panel stack" aria-labelledby="approvals-title">
      <div className="panel-head split">
        <h3 id="approvals-title">Import approvals</h3>
        <button type="button" className="button small" onClick={reload} disabled={loading}>{loading ? 'Loading…' : 'Refresh'}</button>
      </div>
      <form className="form-grid" onSubmit={issue} aria-busy={busy}>
        <Field label="Kind">
          {(id) => (
            <select id={id} value={form.kind} disabled={busy} onChange={(e) => setForm({ ...form, kind: e.target.value })}>
              {Object.entries(IMPORT_KINDS).map(([k, d]) => <option key={k} value={k}>{d.label}</option>)}
            </select>
          )}
        </Field>
        <Field label="Expires at" hint="Your local time. One approval covers any number of uploads of its kind until it expires or is revoked.">
          {(id, hintId) => <input id={id} type="datetime-local" required aria-describedby={hintId} value={form.expiresAt} disabled={busy} onChange={(e) => setForm({ ...form, expiresAt: e.target.value })} />}
        </Field>
        <ReasonField value={form.reason} disabled={busy} onChange={(reason) => setForm({ ...form, reason })} />
        <div className="span-2"><button type="submit" className="button primary" disabled={busy}>{busy ? 'Working…' : 'Issue approval'}</button></div>
      </form>
      <ErrorNotice error={error} />
      <ErrorNotice error={loadError} />
      {revoke.id && (
        <form className="notice warning stack" onSubmit={doRevoke} aria-busy={busy}>
          <p>Revoke approval <span className="mono">{revoke.id}</span>?</p>
          <ReasonField value={revoke.reason} disabled={busy} onChange={(reason) => setRevoke({ ...revoke, reason })} />
          <div className="inline">
            <button type="submit" className="button danger" disabled={busy}>{busy ? 'Revoking…' : 'Confirm revoke'}</button>
            <button type="button" className="button" disabled={busy} onClick={() => setRevoke({ id: null, reason: '' })}>Cancel</button>
          </div>
        </form>
      )}
      {approvals.length === 0 ? <p className="empty">{loading ? 'Loading approvals…' : 'No approvals yet.'}</p> : (
        <div className="table-wrap">
          <table className="data-table">
            <thead><tr><th scope="col">ID</th><th scope="col">Kind</th><th scope="col">Status</th><th scope="col">Expires</th><th scope="col">Reason</th><th scope="col">Action</th></tr></thead>
            <tbody>
              {approvals.map((a) => {
                const state = approvalState(a);
                return (
                  <tr key={a.id}>
                    <td className="mono">{a.id}</td><td>{a.kind}</td><td><span className="pill">{state}</span></td>
                    <td>{dateTime(a.expiresAt)}</td><td>{a.reason}</td>
                    <td>{state === 'ACTIVE' && (
                      <button type="button" className="button small danger" disabled={busy} aria-label={`Revoke approval ${a.id}`}
                        onClick={() => { setError(null); setRevoke({ id: a.id, reason: '' }); }}>Revoke</button>
                    )}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function ImportReport({ report }) {
  if (!report) return null;
  const items = Array.isArray(report.items) ? report.items : [];
  const problems = (report.rejected || 0) + (report.failed || 0);
  return (
    <section className="stack" aria-live="polite">
      {report.auditWarning && <div className="notice warning" role="alert"><strong>Audit warning:</strong> {typeof report.auditWarning === 'string' ? report.auditWarning : JSON.stringify(report.auditWarning)}</div>}
      <div className={problems ? 'notice warning' : 'notice'}>
        <strong>{report.fileName}</strong> ({report.kind}) · {report.totalRows} rows, {report.blankRowsIgnored ?? 0} blank ignored, {report.events} events:
        {' '}{report.created} created, {report.duplicates} duplicates, {report.rejected} rejected, {report.failed} failed.
      </div>
      {items.length > 0 && (
        <div className="table-wrap">
          <table className="data-table">
            <thead><tr><th scope="col">Rows</th><th scope="col">Source event</th><th scope="col">Status</th><th scope="col">HTTP</th><th scope="col">Error</th></tr></thead>
            <tbody>
              {items.map((it, i) => (
                <tr key={`${it.sourceEventId}-${i}`}>
                  <td>{Array.isArray(it.rows) ? it.rows.join(', ') : it.rows}</td>
                  <td className="mono">{it.sourceEventId}</td>
                  <td><span className="pill">{it.status}</span></td>
                  <td>{it.httpStatus ?? ''}</td>
                  <td>{typeof it.error === 'string' ? it.error : it.error ? JSON.stringify(it.error) : ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function Uploader({ client, cycleId, approvals, onChanged, notify }) {
  const [kind, setKind] = useState('STATION');
  const [approvalId, setApprovalId] = useState('');
  const [file, setFile] = useState(null);
  const [inputKey, setInputKey] = useState(0);
  const [report, setReport] = useState(null);
  const { busy, error, setError, run } = useAction();
  const listId = useId();
  const activeForKind = approvals.filter((a) => a.kind === kind && approvalState(a) === 'ACTIVE');

  const pickFile = (e) => {
    const f = e.target.files?.[0] || null;
    setReport(null);
    setError(null);
    setFile(null);
    if (!f) return;
    if (!/\.(csv|xlsx)$/i.test(f.name)) return setError({ message: 'Only .csv or .xlsx files are accepted.' });
    if (f.size > MAX_UPLOAD_BYTES) return setError({ message: `File is ${(f.size / 1048576).toFixed(1)} MB; the limit is 5 MB.` });
    setFile(f);
  };

  const upload = async (e) => {
    e.preventDefault();
    if (!file) return setError({ message: 'Choose a file to upload.' });
    if (!approvalId.trim()) return setError({ message: 'An Owner-issued import approval ID is required.' });
    setReport(null);
    const data = new FormData();
    data.append('importApprovalId', approvalId.trim());
    data.append('file', file);
    const res = await run(() => client.request(IMPORT_KINDS[kind].path, { method: 'POST', body: data, timeoutMs: UPLOAD_TIMEOUT_MS }));
    if (!res) return;
    setReport(res);
    setFile(null);
    setInputKey((k) => k + 1);
    const problems = (res.rejected || 0) + (res.failed || 0);
    notify(`Import finished: ${res.created ?? 0} created, ${res.duplicates ?? 0} duplicates, ${problems} not applied`, problems || res.auditWarning ? 'warning' : 'success');
    await refreshAfter(onChanged, notify);
  };

  return (
    <section className="panel stack" aria-labelledby="upload-title">
      <div className="panel-head"><h3 id="upload-title">Upload import file</h3></div>
      <form className="form-grid" onSubmit={upload} aria-busy={busy}>
        <Field label="Import kind">
          {(id) => (
            <select id={id} value={kind} disabled={busy} onChange={(e) => { setKind(e.target.value); setReport(null); }}>
              {Object.entries(IMPORT_KINDS).map(([k, d]) => <option key={k} value={k}>{d.label}</option>)}
            </select>
          )}
        </Field>
        <Field label="Import approval ID" hint="Issued by the Owner for this import kind; reusable until it expires or is revoked.">
          {(id, hintId) => (
            <>
              <input id={id} className="mono" required aria-describedby={hintId} value={approvalId} disabled={busy} list={listId} autoComplete="off" onChange={(e) => setApprovalId(e.target.value)} />
              <datalist id={listId}>{activeForKind.map((a) => <option key={a.id} value={a.id}>{a.reason}</option>)}</datalist>
            </>
          )}
        </Field>
        <Field label="File (.csv or .xlsx, max 5 MB)" span hint="Up to 5000 rows. XLSX cells must be plain text: ISO timestamps, no formulas or date cells.">
          {(id, hintId) => <input key={inputKey} id={id} type="file" required aria-describedby={hintId} accept=".csv,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" disabled={busy} onChange={pickFile} />}
        </Field>
        <div className="span-2 inline">
          <button type="submit" className="button primary" disabled={busy || !file}>{busy ? 'Uploading…' : 'Upload'}</button>
          <span className="muted">Download template:</span>
          {Object.keys(IMPORT_KINDS).map((k) => (
            <button key={k} type="button" className="button small" onClick={() => downloadTemplate(k, cycleId)}>{k.toLowerCase()}.csv</button>
          ))}
        </div>
      </form>
      {UNCERTAIN_CODES.includes(error?.code) && (
        <div className="notice warning" role="alert">
          <strong>The upload may already have been applied.</strong> The connection failed before the server replied, so the
          server may have processed some or all rows. Refresh the app and check the Audit log (or ask the Owner to) for an IMPORT_{kind}_COMPLETED
          entry before retrying. If you retry, keep the file unchanged: rows already applied come back as DUPLICATE, but a reused sourceEventId with edited data is rejected.
        </div>
      )}
      <ErrorNotice error={error} />
      <ImportReport report={report} />
    </section>
  );
}

function Imports({ client, cycleId, isOwner, canUpload, onChanged, notify }) {
  const [approvals, setApprovals] = useState([]);
  const { busy: loading, error: loadError, run } = useAction();
  const reload = useCallback(async () => {
    if (!isOwner) return;
    const items = await run(() => client.list('/import-approvals'));
    if (items) setApprovals([...items].sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt)));
  }, [client, isOwner, run]);
  useEffect(() => { reload(); }, [reload]);

  return (
    <div className="stack">
      {isOwner && <Approvals client={client} notify={notify} approvals={approvals} reload={reload} loading={loading} loadError={loadError} />}
      {canUpload
        ? <Uploader client={client} cycleId={cycleId} approvals={approvals} onChanged={onChanged} notify={notify} />
        : <p className="notice">Only Owner and Operations users can upload imports.</p>}
    </div>
  );
}

const EMPTY_USER = { email: '', name: '', role: 'OPERATIONS', password: '', driverId: '', viewerPermissions: [], reason: '' };

function passwordError(pw) {
  const n = new TextEncoder().encode(pw).length;
  return n < 12 || n > 72 ? 'Password must be 12–72 bytes.' : null;
}

function sameSet(a = [], b = []) {
  return a.length === b.length && [...a].sort().join() === [...b].sort().join();
}

function driverLabel(d) {
  return `${d.driverId}${d.name ? ` — ${d.name}` : ''}`;
}

function useDrivers(client) {
  const [drivers, setDrivers] = useState([]);
  const { busy, error, run } = useAction();
  const reload = useCallback(async () => {
    const items = await run(() => client.list('/drivers'));
    if (items) setDrivers(items);
  }, [client, run]);
  useEffect(() => { reload(); }, [reload]);
  return { drivers, loading: busy, error, reload };
}

function DriverSelect({ value, onChange, drivers, linkedIds, loading, error }) {
  const options = drivers.filter((d) => d.id === value || (d.isActive && !linkedIds.has(d.id)));
  return (
    <Field label="Linked driver" hint={options.length ? 'Active drivers not yet linked to another user.' : loading ? 'Loading drivers…' : 'No linkable active driver. Create one on the Drivers page first.'}>
      {(id, hintId) => (
        <>
          <select id={id} required aria-describedby={hintId} value={value} onChange={(e) => onChange(e.target.value)}>
            <option value="">Select a driver…</option>
            {options.map((d) => <option key={d.id} value={d.id}>{driverLabel(d)}{d.isActive ? '' : ' (inactive)'}</option>)}
          </select>
          <ErrorNotice error={error} />
        </>
      )}
    </Field>
  );
}

function roleFields(form, setForm, driverProps) {
  return (
    <>
      {form.role === 'DRIVER' && <DriverSelect {...driverProps} value={form.driverId} onChange={(driverId) => setForm({ ...form, driverId })} />}
      {form.role === 'VIEWER' && <PermissionChecks value={form.viewerPermissions} onChange={(viewerPermissions) => setForm({ ...form, viewerPermissions })} />}
    </>
  );
}

function UserEditor({ client, target, driverProps, notify, onDone, onCancel }) {
  const [form, setForm] = useState({
    name: target.name, role: target.role, isActive: target.isActive, password: '', reason: '',
    driverId: target.driverId || '', viewerPermissions: target.permissions || [],
  });
  const { busy, error, setError, run } = useAction();
  const isOwnerAccount = target.role === 'OWNER';
  const roleOptions = MANAGED_ROLES.includes(target.role) || isOwnerAccount ? MANAGED_ROLES : [target.role, ...MANAGED_ROLES];

  const save = async (e) => {
    e.preventDefault();
    const body = {};
    const roleChanged = !isOwnerAccount && form.role !== target.role;
    if (form.name.trim() !== target.name) body.name = form.name.trim();
    if (roleChanged) body.role = form.role;
    if (!isOwnerAccount && form.isActive !== target.isActive) body.isActive = form.isActive;
    if (form.role === 'DRIVER' && (roleChanged || form.driverId !== (target.driverId || ''))) {
      if (!form.driverId) return setError({ message: 'Select the driver this user is linked to.' });
      body.driverId = form.driverId;
    }
    if (form.role === 'VIEWER' && (roleChanged || !sameSet(form.viewerPermissions, target.permissions))) body.viewerPermissions = form.viewerPermissions;
    if (form.password) {
      const pwErr = passwordError(form.password);
      if (pwErr) return setError({ message: pwErr });
      body.password = form.password;
    }
    if (!Object.keys(body).length) return setError({ message: 'Nothing changed.' });
    if (!form.reason.trim()) return setError({ message: 'An audit reason is required.' });
    const res = await run(() => client.request(`/auth/users/${target.id}`, { method: 'PATCH', body: { ...body, reason: form.reason.trim() } }));
    if (!res) return;
    const revoked = ['role', 'isActive', 'driverId', 'viewerPermissions', 'password'].some((k) => k in body);
    notify(`Updated ${res.email ?? target.email}${revoked ? '; their existing sessions were revoked' : ''}`);
    await onDone();
  };

  return (
    <form className="panel stack" onSubmit={save} aria-busy={busy}>
      <div className="panel-head"><h3>Edit <span className="mono">{target.email}</span></h3></div>
      <fieldset className="form-grid" disabled={busy}>
        <legend className="muted">{isOwnerAccount ? 'The Owner account cannot change role or be deactivated.' : 'Update user. Role, status, driver link, grant or password changes sign the user out.'}</legend>
        <Field label="Name">{(id) => <input id={id} required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />}</Field>
        <Field label="Role">
          {(id) => (
            <select id={id} value={form.role} disabled={isOwnerAccount} onChange={(e) => setForm({ ...form, role: e.target.value })}>
              {isOwnerAccount ? <option value="OWNER">OWNER</option> : roleOptions.map((r) => <option key={r} value={r} disabled={!MANAGED_ROLES.includes(r)}>{r}</option>)}
            </select>
          )}
        </Field>
        <Check label="Active" checked={form.isActive} disabled={isOwnerAccount} onChange={(isActive) => setForm({ ...form, isActive })} />
        {!isOwnerAccount && roleFields(form, setForm, driverProps)}
        <Field label="New password (optional)" span hint="12–72 bytes. Changing it revokes the user's existing sessions.">
          {(id, hintId) => <input id={id} type="password" autoComplete="new-password" aria-describedby={hintId} value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} />}
        </Field>
        <ReasonField value={form.reason} onChange={(reason) => setForm({ ...form, reason })} />
      </fieldset>
      <ErrorNotice error={error} />
      <div className="inline">
        <button type="submit" className="button primary" disabled={busy}>{busy ? 'Saving…' : 'Save user'}</button>
        <button type="button" className="button" disabled={busy} onClick={onCancel}>Cancel</button>
      </div>
    </form>
  );
}

function userAccess(u) {
  if (u.role === 'DRIVER') return u.driver ? driverLabel(u.driver) : u.driverId ? <span className="mono">{u.driverId}</span> : 'Not linked';
  if (u.role === 'VIEWER') return u.permissions?.length ? u.permissions.map((p) => <span key={p} className="pill">{p}</span>) : 'No grants';
  return u.role === 'OWNER' ? 'Full access' : '—';
}

function Team({ client, notify }) {
  const [users, setUsers] = useState([]);
  const [form, setForm] = useState(EMPTY_USER);
  const [editing, setEditing] = useState(null);
  const { busy: loading, error: loadError, run: runLoad } = useAction();
  const { busy, error, setError, run } = useAction();
  const { drivers, loading: driversLoading, error: driversError, reload: reloadDrivers } = useDrivers(client);

  const reload = useCallback(async () => {
    const res = await runLoad(() => client.request('/auth/users'));
    if (res) setUsers(Array.isArray(res) ? res : res.items || []);
  }, [client, runLoad]);
  useEffect(() => { reload(); }, [reload]);

  const linkedIds = (exceptUserId) => new Set(users.filter((u) => u.driverId && u.id !== exceptUserId).map((u) => u.driverId));
  const driverProps = (exceptUserId) => ({ drivers, linkedIds: linkedIds(exceptUserId), loading: driversLoading, error: driversError });

  const submit = async (e) => {
    e.preventDefault();
    const pwErr = passwordError(form.password);
    if (pwErr) return setError({ message: pwErr });
    if (form.role === 'DRIVER' && !form.driverId) return setError({ message: 'Select the driver this user is linked to.' });
    if (!form.reason.trim()) return setError({ message: 'An audit reason is required.' });
    const body = { email: form.email.trim(), name: form.name.trim(), role: form.role, password: form.password, reason: form.reason.trim() };
    if (form.role === 'DRIVER') body.driverId = form.driverId;
    if (form.role === 'VIEWER') body.viewerPermissions = form.viewerPermissions;
    const res = await run(() => client.request('/auth/users', { method: 'POST', body }));
    if (!res) return;
    notify(`Created ${res.email}`);
    setForm(EMPTY_USER);
    await reload();
  };

  return (
    <div className="stack">
      <section className="panel stack" aria-labelledby="users-title">
        <div className="panel-head split">
          <h3 id="users-title">Users</h3>
          <button type="button" className="button small" onClick={() => { reload(); reloadDrivers(); }} disabled={loading}>{loading ? 'Loading…' : 'Refresh'}</button>
        </div>
        <ErrorNotice error={loadError} />
        {users.length === 0 ? <p className="empty">{loading ? 'Loading users…' : 'No users found.'}</p> : (
          <div className="table-wrap">
            <table className="data-table">
              <thead><tr><th scope="col">Name</th><th scope="col">Email</th><th scope="col">Role</th><th scope="col">Status</th><th scope="col">Driver / grants</th><th scope="col">Action</th></tr></thead>
              <tbody>
                {users.map((u) => (
                  <tr key={u.id}>
                    <td>{u.name}</td><td className="mono">{u.email}</td>
                    <td><span className="pill">{u.role}</span>{u.legacyRole && u.legacyRole !== u.role && <small className="muted"> was {u.legacyRole}</small>}</td>
                    <td>{u.isActive ? 'Active' : 'Inactive'}</td><td>{userAccess(u)}</td>
                    <td><button type="button" className="button small" onClick={() => setEditing(u)} aria-label={`Edit ${u.email}`}>Edit</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
      {editing && (
        <UserEditor key={editing.id} client={client} target={editing} driverProps={driverProps(editing.id)} notify={notify} onCancel={() => setEditing(null)}
          onDone={async () => { setEditing(null); await reload(); }} />
      )}
      <form className="panel stack" onSubmit={submit} aria-busy={busy}>
        <div className="panel-head"><h3>Create user</h3></div>
        <fieldset className="form-grid" disabled={busy}>
          <legend className="muted">New Operations, Driver or Viewer account. The single Owner is created by script, not here; payroll approval stays with the Owner.</legend>
          <Field label="Email">{(id) => <input id={id} type="email" required autoComplete="off" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />}</Field>
          <Field label="Name">{(id) => <input id={id} required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />}</Field>
          <Field label="Role">
            {(id) => (
              <select id={id} value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value })}>
                {MANAGED_ROLES.map((r) => <option key={r} value={r}>{r}</option>)}
              </select>
            )}
          </Field>
          <Field label="Password" hint="12–72 bytes.">
            {(id, hintId) => <input id={id} type="password" required minLength={12} autoComplete="new-password" aria-describedby={hintId} value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} />}
          </Field>
          {roleFields(form, setForm, driverProps(null))}
          <ReasonField value={form.reason} onChange={(reason) => setForm({ ...form, reason })} />
        </fieldset>
        <ErrorNotice error={error} />
        <div><button type="submit" className="button primary" disabled={busy}>{busy ? 'Creating…' : 'Create user'}</button></div>
      </form>
    </div>
  );
}

function Audit({ client }) {
  const [logs, setLogs] = useState([]);
  const [filter, setFilter] = useState('');
  const { busy, error, run } = useAction();
  const filterId = useId();

  const reload = useCallback(async () => {
    const items = await run(() => client.list('/audit-logs'));
    if (items) setLogs([...items].sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt)));
  }, [client, run]);
  useEffect(() => { reload(); }, [reload]);

  const shown = useMemo(() => {
    const q = filter.trim().toLowerCase();
    if (!q) return logs;
    return logs.filter((l) => [l.action, l.entityType, l.entityId, l.actorId, l.reason].some((v) => String(v ?? '').toLowerCase().includes(q)));
  }, [logs, filter]);

  return (
    <section className="panel stack" aria-labelledby="audit-title">
      <div className="panel-head split">
        <h3 id="audit-title">Audit log</h3>
        <div className="inline">
          <label htmlFor={filterId} className="muted">Filter</label>
          <input id={filterId} type="search" value={filter} onChange={(e) => setFilter(e.target.value)} />
          <button type="button" className="button small" onClick={reload} disabled={busy}>{busy ? 'Loading…' : 'Refresh'}</button>
        </div>
      </div>
      <ErrorNotice error={error} />
      <p className="muted" aria-live="polite">{shown.length} of {logs.length} entries, newest first</p>
      {shown.length === 0 ? <p className="empty">{busy ? 'Loading audit log…' : 'No entries.'}</p> : (
        <div className="table-wrap">
          <table className="data-table">
            <thead><tr><th scope="col">Time</th><th scope="col">Action</th><th scope="col">Entity</th><th scope="col">Actor ID</th><th scope="col">Reason</th><th scope="col">Change</th></tr></thead>
            <tbody>
              {shown.map((l) => (
                <tr key={l.id}>
                  <td>{dateTime(l.createdAt)}</td>
                  <td><span className="pill">{l.action}</span></td>
                  <td>{l.entityType} <span className="mono">{l.entityId}</span></td>
                  <td className="mono">{l.actorId ?? l.credentialId ?? '—'}</td>
                  <td>{l.reason}</td>
                  <td>{l.redacted ? (
                    <span className="muted">Redacted{l.redactedRequires?.length ? ` (needs ${l.redactedRequires.join(', ')})` : ''}</span>
                  ) : (l.before || l.after) && (
                    <details><summary>View</summary><pre className="mono">{JSON.stringify({ before: l.before, after: l.after }, null, 2)}</pre></details>
                  )}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function ConfigHistory({ client, cycleId, version }) {
  const [rows, setRows] = useState([]);
  const { busy, error, run } = useAction();

  const reload = useCallback(async () => {
    const res = await run(() => client.request(`/config/cycles/${cycleId}/history`));
    if (res) setRows(Array.isArray(res) ? res : res.items || []);
  }, [client, cycleId, run]);
  useEffect(() => { reload(); }, [reload, version]);

  return (
    <section className="panel stack" aria-labelledby="history-title">
      <div className="panel-head split">
        <h3 id="history-title">Config history</h3>
        <button type="button" className="button small" onClick={reload} disabled={busy}>{busy ? 'Loading…' : 'Refresh'}</button>
      </div>
      <ErrorNotice error={error} />
      {rows.length === 0 ? <p className="empty">{busy ? 'Loading history…' : 'No changes recorded.'}</p> : (
        <div className="table-wrap">
          <table className="data-table">
            <thead><tr><th scope="col">Time</th><th scope="col">Field</th><th scope="col">Previous</th><th scope="col">New</th><th scope="col">Changed by</th><th scope="col">Reason</th></tr></thead>
            <tbody>
              {rows.map((h) => (
                <tr key={h.id}>
                  <td>{dateTime(h.changedAt)}</td>
                  <td className="mono">{h.fieldName}</td>
                  <td className="mono">{h.previousValue ?? '—'}</td>
                  <td className="mono">{h.newValue ?? '—'}</td>
                  <td>{h.changedBy?.name || h.changedBy?.email || h.changedById}</td>
                  <td>{h.reason}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function hasGrant(user, permission) {
  return user?.role === 'VIEWER' && Array.isArray(user.permissions) && user.permissions.includes(permission);
}

export default function Settings({ client, user, cycleId, config, onChanged, notify = () => {}, initialTab = 'rules' }) {
  const active = Boolean(user) && user.isActive !== false;
  const isOwner = active && user.role === 'OWNER';
  const canUpload = active && UPLOAD_ROLES.includes(user.role);
  const canReadConfig = isOwner || (active && user.role === 'OPERATIONS') || (active && hasGrant(user, 'CONFIG_READ'));
  const canReadAudit = isOwner || (active && hasGrant(user, 'AUDIT_READ'));
  const tabs = [
    { id: 'rules', label: 'Cycle rules', show: canReadConfig },
    { id: 'imports', label: 'Imports', show: canUpload },
    { id: 'team', label: 'Team', show: isOwner },
    { id: 'integrations', label: 'Integrations', show: isOwner },
    { id: 'audit', label: 'Audit', show: canReadAudit },
  ].filter((t) => t.show);
  const [tab, setTab] = useState(initialTab);
  const current = tabs.some((t) => t.id === tab) ? tab : tabs[0]?.id;
  const baseId = useId();

  const onTabKey = (e) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault();
    const i = tabs.findIndex((t) => t.id === current);
    const next = tabs[(i + (e.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length];
    setTab(next.id);
    document.getElementById(`${baseId}-${next.id}`)?.focus();
  };

  if (!tabs.length) {
    return (
      <section className="panel stack">
        <div className="panel-head"><div><p className="eyebrow">Settings</p><h2>Configuration &amp; administration</h2></div></div>
        <p className="notice">Your account has no access to configuration or administration.</p>
      </section>
    );
  }

  return (
    <section className="panel stack">
      <div className="panel-head">
        <div><p className="eyebrow">Settings</p><h2>Configuration &amp; administration</h2></div>
      </div>
      <div className="tabs" role="tablist" aria-label="Settings sections" onKeyDown={onTabKey}>
        {tabs.map((t) => (
          <button key={t.id} type="button" role="tab" id={`${baseId}-${t.id}`} aria-selected={current === t.id} tabIndex={current === t.id ? 0 : -1} aria-controls={`${baseId}-panel`}
            className={current === t.id ? 'button small active' : 'button small'} onClick={() => setTab(t.id)}>
            {t.label}
          </button>
        ))}
      </div>
      <div role="tabpanel" id={`${baseId}-panel`} aria-labelledby={`${baseId}-${current}`}>
        {current === 'rules' && <RulesTab client={client} cycleId={cycleId} config={config} isOwner={isOwner} onChanged={onChanged} notify={notify} />}
        {current === 'imports' && <Imports client={client} cycleId={cycleId} isOwner={isOwner} canUpload={canUpload} onChanged={onChanged} notify={notify} />}
        {current === 'team' && <Team client={client} notify={notify} />}
        {current === 'integrations' && <IntegrationCredentials client={client} cycleId={cycleId} notify={notify} />}
        {current === 'audit' && <Audit client={client} />}
      </div>
    </section>
  );
}
