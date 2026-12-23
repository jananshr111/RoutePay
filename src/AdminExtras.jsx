import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { dateTime } from './format.js';

export const VIEWER_PERMISSIONS = ['OPERATIONS_READ', 'PAYROLL_READ', 'FINANCIAL_READ', 'CONFIG_READ', 'AUDIT_READ'];
const CREDENTIAL_SCOPES = ['STATION_INDUCT', 'ON_ROAD_ASSIGN', 'ON_ROAD_RETURN'];
const MAX_CREDENTIAL_CYCLES = 100;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const FREEZE_PATTERN = /frozen|can no longer change/i;

export function errorInfo(err) {
  const body = err?.body ?? err?.data ?? err?.payload ?? null;
  return {
    message: (body && typeof body.error === 'string' && body.error) || err?.message || String(err),
    status: err?.status ?? err?.statusCode,
    code: err?.code,
    body: body && typeof body === 'object' ? body : null,
  };
}

export function isFreezeError(error) {
  return error?.status === 409 && FREEZE_PATTERN.test(error.message || '');
}

export function isUuid(value) {
  return UUID_PATTERN.test(value);
}

export async function refreshAfter(onChanged, notify) {
  try {
    await onChanged?.();
  } catch (err) {
    notify(`Saved, but refreshing the app failed: ${errorInfo(err).message}`, 'error');
  }
}

export function ErrorNotice({ error }) {
  if (!error) return null;
  const { message, status, body } = error;
  const rows = Array.isArray(body?.errors) ? body.errors : null;
  const extra = body?.details ?? body?.policyException;
  return (
    <div className="notice error" role="alert">
      <strong>{status ? `Error ${status}: ` : 'Error: '}</strong>{message}
      {body?.errorCount !== undefined && <p>{body.errorCount} validation error(s); {body.applied ?? 0} rows applied.</p>}
      {rows && rows.length > 0 && (
        <div className="table-wrap">
          <table className="data-table">
            <thead><tr><th scope="col">Row</th><th scope="col">Field</th><th scope="col">Message</th></tr></thead>
            <tbody>
              {rows.map((r, i) => (
                <tr key={i}><td>{r.row ?? '—'}</td><td className="mono">{r.field ?? '—'}</td><td>{r.message}</td></tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {extra !== undefined && extra !== null && <pre className="mono">{JSON.stringify(extra, null, 2)}</pre>}
    </div>
  );
}

export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const run = useCallback(async (fn) => {
    setBusy(true);
    setError(null);
    try {
      return await fn();
    } catch (err) {
      setError(errorInfo(err));
      return undefined;
    } finally {
      setBusy(false);
    }
  }, []);
  return { busy, error, setError, run };
}

export function Field({ label, children, hint, span }) {
  const id = useId();
  const hintId = `${id}-hint`;
  return (
    <div className={span ? 'field span-2' : 'field'}>
      <label htmlFor={id}>{label}</label>
      {children(id, hint ? hintId : undefined)}
      {hint && <small id={hintId} className="muted">{hint}</small>}
    </div>
  );
}

export function ReasonField({ value, onChange, disabled, label = 'Audit reason (required)', required = true }) {
  return (
    <Field label={label} span>
      {(id) => <textarea id={id} required={required} maxLength={1000} rows={2} value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)} />}
    </Field>
  );
}

export function Check({ label, checked, disabled, onChange }) {
  return (
    <div className="field">
      <label className="inline"><input type="checkbox" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} /> {label}</label>
    </div>
  );
}

export function PermissionChecks({ value, onChange, disabled }) {
  const toggle = (perm, on) => onChange(on ? [...new Set([...value, perm])].sort() : value.filter((p) => p !== perm));
  return (
    <fieldset className="span-2 form-grid" disabled={disabled}>
      <legend className="eyebrow">Viewer grants (read-only)</legend>
      {VIEWER_PERMISSIONS.map((p) => (
        <Check key={p} label={p} checked={value.includes(p)} onChange={(on) => toggle(p, on)} />
      ))}
      <small className="muted span-2">A Finance user is a VIEWER with FINANCIAL_READ and PAYROLL_READ. Grants apply to GET requests only.</small>
    </fieldset>
  );
}

function versionState(v, currentVersion) {
  if (v.status !== 'DRAFT') return v.status;
  if (v.snapshot?.baseVersion !== undefined && v.snapshot?.baseVersion !== null && v.snapshot.baseVersion !== currentVersion) return 'STALE';
  if (v.effectiveFrom && new Date(v.effectiveFrom) > new Date()) return 'SCHEDULED';
  return 'DRAFT';
}

export function ConfigVersions({ client, cycleId, currentVersion, frozen, onFrozen, onPublished, notify, revision }) {
  const [rows, setRows] = useState([]);
  const [publish, setPublish] = useState({ version: null, reason: '' });
  const { busy: loading, error: loadError, run: runLoad } = useAction();
  const { busy, error, setError, run } = useAction();

  const reload = useCallback(async () => {
    const res = await runLoad(() => client.request(`/config/cycles/${cycleId}/versions`));
    if (res) setRows(Array.isArray(res) ? res : res.items || []);
  }, [client, cycleId, runLoad]);
  useEffect(() => { reload(); }, [reload, currentVersion, revision]);
  useEffect(() => { if (isFreezeError(error)) onFrozen(error.message); }, [error, onFrozen]);

  const doPublish = async (e) => {
    e.preventDefault();
    if (!publish.reason.trim()) return setError({ message: 'A publish reason is required.' });
    const res = await run(() => client.request(`/config/cycles/${cycleId}/versions/${publish.version}/publish`, { method: 'POST', body: { reason: publish.reason.trim() } }));
    if (!res) return reload();
    notify(`Published version ${res.version?.version ?? publish.version}${res.changed?.length ? `: ${res.changed.join(', ')}` : ''}`);
    setPublish({ version: null, reason: '' });
    await onPublished();
    await reload();
  };

  return (
    <section className="panel stack" aria-labelledby="versions-title">
      <div className="panel-head split">
        <h3 id="versions-title">Configuration versions</h3>
        <button type="button" className="button small" onClick={reload} disabled={loading}>{loading ? 'Loading…' : 'Refresh'}</button>
      </div>
      <p className="muted">
        Current published version {currentVersion ?? '—'}. A draft can be published only when its effective time has passed, it was drafted
        against the current version, and the cycle is not frozen.
      </p>
      <ErrorNotice error={loadError} />
      {publish.version !== null && (
        <form className="notice warning stack" onSubmit={doPublish} aria-busy={busy}>
          <p>Publish draft version <strong>{publish.version}</strong>? It replaces the live configuration immediately.</p>
          <ReasonField value={publish.reason} disabled={busy} onChange={(reason) => setPublish({ ...publish, reason })} />
          <ErrorNotice error={error} />
          <div className="inline">
            <button type="submit" className="button primary" disabled={busy || frozen}>{busy ? 'Publishing…' : 'Confirm publish'}</button>
            <button type="button" className="button" disabled={busy} onClick={() => { setPublish({ version: null, reason: '' }); setError(null); }}>Cancel</button>
          </div>
        </form>
      )}
      {rows.length === 0 ? <p className="empty">{loading ? 'Loading versions…' : 'No versions recorded.'}</p> : (
        <div className="table-wrap">
          <table className="data-table">
            <thead><tr><th scope="col">Version</th><th scope="col">Status</th><th scope="col">Base</th><th scope="col">Effective from</th><th scope="col">Published</th><th scope="col">Reason</th><th scope="col">Changes</th><th scope="col">Action</th></tr></thead>
            <tbody>
              {rows.map((v) => {
                const state = versionState(v, currentVersion);
                return (
                  <tr key={v.id}>
                    <td>{v.version}</td>
                    <td><span className="pill">{state}</span></td>
                    <td>{v.snapshot?.baseVersion ?? '—'}</td>
                    <td>{v.effectiveFrom ? dateTime(v.effectiveFrom) : '—'}</td>
                    <td>{v.publishedAt ? dateTime(v.publishedAt) : '—'}</td>
                    <td>{v.reason}</td>
                    <td>{v.snapshot?.changes ? (
                      <details><summary>View</summary><pre className="mono">{JSON.stringify(v.snapshot.changes, null, 2)}</pre></details>
                    ) : v.snapshot?.legacyBaseline ? 'Legacy baseline' : '—'}</td>
                    <td>{state === 'DRAFT' && (
                      <button type="button" className="button small primary" disabled={busy || frozen} aria-label={`Publish version ${v.version}`}
                        onClick={() => { setError(null); setPublish({ version: v.version, reason: '' }); }}>Publish</button>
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

function credentialState(c) {
  if (c.revokedAt) return 'REVOKED';
  if (c.expiresAt && new Date(c.expiresAt) <= new Date()) return 'EXPIRED';
  return 'ACTIVE';
}

function parseCycleIds(text) {
  return [...new Set(text.split(/[\s,]+/).map((s) => s.trim()).filter(Boolean))];
}

const EMPTY_CREDENTIAL = { name: '', scopes: [], cycleIds: '', expiresAt: '' };

// The API key lives only in this component's state: never in storage, props or toasts.
function OneTimeKey({ apiKey, credential, onClose }) {
  const [copied, setCopied] = useState('');
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(apiKey);
      setCopied('Copied to clipboard.');
    } catch {
      setCopied('Copy failed; select the key and copy it manually.');
    }
  };
  return (
    <div className="notice warning stack" role="alert">
      <p><strong>Store this API key now.</strong> It is shown once for <strong>{credential?.name}</strong> and cannot be retrieved again; closing this box or leaving this tab discards it.</p>
      <input className="mono" readOnly value={apiKey} aria-label="New API key" autoComplete="off" spellCheck={false} onFocus={(e) => e.target.select()} />
      <div className="inline">
        <button type="button" className="button small" onClick={copy}>Copy key</button>
        <button type="button" className="button small primary" onClick={onClose}>I have stored it — close</button>
        <span className="muted" aria-live="polite">{copied}</span>
      </div>
    </div>
  );
}

export function IntegrationCredentials({ client, cycleId, notify }) {
  const [items, setItems] = useState([]);
  const [includeRevoked, setIncludeRevoked] = useState(false);
  const [form, setForm] = useState(EMPTY_CREDENTIAL);
  const [secret, setSecret] = useState(null);
  const [revoke, setRevoke] = useState({ id: null, reason: '' });
  const mounted = useRef(true);
  const { busy: loading, error: loadError, run: runLoad } = useAction();
  const { busy, error, setError, run } = useAction();

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const reload = useCallback(async () => {
    const res = await runLoad(() => client.list(`/integrations/credentials${includeRevoked ? '?includeRevoked=true' : ''}`));
    if (res && mounted.current) setItems([...res].sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt)));
  }, [client, includeRevoked, runLoad]);
  useEffect(() => { reload(); }, [reload]);

  const toggleScope = (scope, on) => setForm({ ...form, scopes: on ? [...form.scopes, scope] : form.scopes.filter((s) => s !== scope) });

  const create = async (e) => {
    e.preventDefault();
    const name = form.name.trim();
    if (!name || name.length > 100) return setError({ message: 'Name is required (at most 100 characters).' });
    if (!form.scopes.length) return setError({ message: 'Choose at least one scope.' });
    const cycleIds = parseCycleIds(form.cycleIds);
    if (cycleIds.length > MAX_CREDENTIAL_CYCLES) return setError({ message: `At most ${MAX_CREDENTIAL_CYCLES} cycle IDs are allowed.` });
    const bad = cycleIds.filter((id) => !isUuid(id));
    if (bad.length) return setError({ message: `Not a cycle UUID: ${bad.join(', ')}` });
    const body = { name, scopes: form.scopes, cycleIds };
    if (form.expiresAt) {
      const expires = new Date(form.expiresAt);
      if (Number.isNaN(expires.getTime()) || expires <= new Date()) return setError({ message: 'Expiry must be a future date and time.' });
      body.expiresAt = expires.toISOString();
    }
    const res = await run(() => client.request('/integrations/credentials', { method: 'POST', body }));
    if (!res || !mounted.current) return;
    setSecret({ apiKey: res.apiKey, credential: res.credential });
    setForm(EMPTY_CREDENTIAL);
    notify(`Credential ${res.credential?.name ?? name} created; copy its key now`);
    await reload();
  };

  const doRevoke = async (e) => {
    e.preventDefault();
    const reason = revoke.reason.trim();
    const res = await run(() => client.request(`/integrations/credentials/${revoke.id}/revoke`, { method: 'POST', body: reason ? { reason } : {} }));
    if (!res) return;
    notify('Credential revoked');
    setRevoke({ id: null, reason: '' });
    await reload();
  };

  return (
    <div className="stack">
      <section className="panel stack" aria-labelledby="credentials-title">
        <div className="panel-head split">
          <h3 id="credentials-title">Integration credentials</h3>
          <div className="inline">
            <label className="inline muted"><input type="checkbox" checked={includeRevoked} onChange={(e) => setIncludeRevoked(e.target.checked)} /> Show revoked</label>
            <button type="button" className="button small" onClick={reload} disabled={loading}>{loading ? 'Loading…' : 'Refresh'}</button>
          </div>
        </div>
        <p className="muted">Machine API keys for the station and On-Road event feeds only. Keys are not users, have no role, and only their hash is stored.</p>
        {secret && <OneTimeKey apiKey={secret.apiKey} credential={secret.credential} onClose={() => setSecret(null)} />}
        <ErrorNotice error={loadError} />
        {revoke.id && (
          <form className="notice warning stack" onSubmit={doRevoke} aria-busy={busy}>
            <p>Revoke credential <span className="mono">{revoke.id}</span>? Systems using its key stop working immediately.</p>
            <ReasonField label="Revoke reason (optional)" required={false} value={revoke.reason} disabled={busy} onChange={(reason) => setRevoke({ ...revoke, reason })} />
            <ErrorNotice error={error} />
            <div className="inline">
              <button type="submit" className="button danger" disabled={busy}>{busy ? 'Revoking…' : 'Confirm revoke'}</button>
              <button type="button" className="button" disabled={busy} onClick={() => { setRevoke({ id: null, reason: '' }); setError(null); }}>Cancel</button>
            </div>
          </form>
        )}
        {items.length === 0 ? <p className="empty">{loading ? 'Loading credentials…' : 'No credentials.'}</p> : (
          <div className="table-wrap">
            <table className="data-table">
              <thead><tr><th scope="col">Name</th><th scope="col">Scopes</th><th scope="col">Cycles</th><th scope="col">Status</th><th scope="col">Expires</th><th scope="col">Created</th><th scope="col">Action</th></tr></thead>
              <tbody>
                {items.map((c) => {
                  const state = credentialState(c);
                  return (
                    <tr key={c.id}>
                      <td>{c.name}</td>
                      <td>{(c.scopes || []).map((s) => <span key={s} className="pill">{s}</span>)}</td>
                      <td>{c.cycleIds?.length ? <span className="mono">{c.cycleIds.join(', ')}</span> : 'All cycles'}</td>
                      <td><span className="pill">{state}</span></td>
                      <td>{c.expiresAt ? dateTime(c.expiresAt) : 'Never'}</td>
                      <td>{dateTime(c.createdAt)}</td>
                      <td>{!c.revokedAt && (
                        <button type="button" className="button small danger" disabled={busy} aria-label={`Revoke credential ${c.name}`}
                          onClick={() => { setError(null); setRevoke({ id: c.id, reason: '' }); }}>Revoke</button>
                      )}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
      <form className="panel stack" onSubmit={create} aria-busy={busy}>
        <div className="panel-head"><h3>Create credential</h3></div>
        <fieldset className="form-grid" disabled={busy}>
          <legend className="muted">The key is displayed once after creation.</legend>
          <Field label="Name">{(id) => <input id={id} required maxLength={100} autoComplete="off" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />}</Field>
          <Field label="Expires at (optional)" hint="Your local time. Leave blank for no expiry.">
            {(id, hintId) => <input id={id} type="datetime-local" aria-describedby={hintId} value={form.expiresAt} onChange={(e) => setForm({ ...form, expiresAt: e.target.value })} />}
          </Field>
          <fieldset className="span-2 form-grid">
            <legend className="eyebrow">Scopes</legend>
            {CREDENTIAL_SCOPES.map((s) => <Check key={s} label={s} checked={form.scopes.includes(s)} onChange={(on) => toggleScope(s, on)} />)}
          </fieldset>
          <Field label="Allowed cycle IDs (optional)" span hint="Cycle UUIDs separated by commas or new lines, up to 100. Blank allows every cycle.">
            {(id, hintId) => (
              <>
                <textarea id={id} className="mono" rows={2} aria-describedby={hintId} value={form.cycleIds} onChange={(e) => setForm({ ...form, cycleIds: e.target.value })} />
                {cycleId && (
                  <button type="button" className="button small" onClick={() => setForm({ ...form, cycleIds: [...new Set([...parseCycleIds(form.cycleIds), cycleId])].join('\n') })}>Add current cycle</button>
                )}
              </>
            )}
          </Field>
        </fieldset>
        {!revoke.id && <ErrorNotice error={error} />}
        <div><button type="submit" className="button primary" disabled={busy}>{busy ? 'Creating…' : 'Create credential'}</button></div>
      </form>
    </div>
  );
}
