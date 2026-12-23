import { handleDemoRequest } from './demo.js';

export const API_PREFIX = '/api';
export const MAX_PAGE_SIZE = 200;
export const MAX_PAGES = 50;
export const DEFAULT_TIMEOUT_MS = 30000;
export const MAX_TIMEOUT_MS = 600000;

const LOGIN_PATH = '/auth/login';
const METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']);

export class ApiError extends Error {
  constructor(message, { status = 0, code = 'HTTP', details = null, body = null, cause } = {}) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
    this.body = body;
  }
}

function badPath(path) {
  return new ApiError(`Invalid API path: ${String(path)}`, { code: 'BAD_PATH' });
}

// Only relative, same-origin paths under /api are allowed, so a crafted value
// can never send the bearer token to another host or escape the API prefix.
function assertPath(path) {
  if (typeof path !== 'string' || !path.startsWith('/') || path.startsWith('//')) throw badPath(path);
  if (/[\\#\s]/.test(path) || /^\/api(?:[/?]|$)/.test(path)) throw badPath(path);
  for (const segment of path.split('?')[0].split('/')) {
    let decoded;
    try {
      decoded = decodeURIComponent(segment);
    } catch {
      throw badPath(path);
    }
    if (decoded === '.' || decoded === '..' || decoded.includes('/') || decoded.includes('\\')) throw badPath(path);
  }
}

function isFormData(body) {
  return typeof FormData !== 'undefined' && body instanceof FormData;
}

function abortReason(signal) {
  return signal.reason ?? new DOMException('The operation was aborted.', 'AbortError');
}

async function readBody(response) {
  if (response.status === 204) return null;
  const text = await response.text();
  if (!text) return null;
  const type = response.headers?.get?.('content-type') || '';
  if (type.includes('json')) {
    try {
      return JSON.parse(text);
    } catch (cause) {
      throw new ApiError('The server returned malformed JSON', { status: response.status, code: 'BAD_RESPONSE', cause });
    }
  }
  return text;
}

function errorFrom(status, body) {
  const payload = body && typeof body === 'object' ? body : null;
  const message = payload && typeof payload.policyException === 'string' && payload.policyException
    ? payload.policyException
    : payload && typeof payload.error === 'string' && payload.error
    ? payload.error
    : typeof body === 'string' && body && body.length < 300 ? body : `Request failed with status ${status}`;
  return new ApiError(message, { status, details: payload?.details ?? null, body });
}

export function createClient({ token = '', demo = false, onUnauthorized = () => {}, timeoutMs: defaultTimeout = DEFAULT_TIMEOUT_MS, fetch: fetchImpl } = {}) {
  async function send(path, method, body, signal, timeoutMs) {
    if (demo) {
      // Demo never touches the network; it is an explicit opt-in.
      const result = await handleDemoRequest({ method, path, body, token });
      if (signal?.aborted) throw abortReason(signal);
      return result;
    }
    const doFetch = fetchImpl ?? globalThis.fetch;
    if (typeof doFetch !== 'function') throw new ApiError('fetch is not available', { code: 'NETWORK' });

    const headers = { Accept: 'application/json' };
    if (token && path !== LOGIN_PATH) headers.Authorization = `Bearer ${token}`;
    const init = { method, headers, credentials: 'same-origin', redirect: 'error' };
    if (body !== undefined && method !== 'GET') {
      if (isFormData(body)) {
        // The browser must set the multipart boundary itself.
        init.body = body;
      } else {
        headers['Content-Type'] = 'application/json';
        init.body = JSON.stringify(body);
      }
    }

    const controller = new AbortController();
    let timedOut = false;
    const timer = timeoutMs > 0 ? setTimeout(() => { timedOut = true; controller.abort(); }, timeoutMs) : null;
    const forwardAbort = () => controller.abort(abortReason(signal));
    signal?.addEventListener('abort', forwardAbort, { once: true });
    init.signal = controller.signal;
    try {
      const response = await doFetch(`${API_PREFIX}${path}`, init);
      return { status: response.status, body: await readBody(response) };
    } catch (err) {
      if (err instanceof ApiError) throw err;
      if (signal?.aborted) throw abortReason(signal);
      if (timedOut) throw new ApiError(`Request timed out after ${timeoutMs} ms`, { code: 'TIMEOUT', cause: err });
      throw new ApiError('Network error: the RoutePay API could not be reached', { code: 'NETWORK', cause: err });
    } finally {
      if (timer) clearTimeout(timer);
      signal?.removeEventListener('abort', forwardAbort);
    }
  }

  async function request(path, { method = 'GET', body, signal, timeoutMs = defaultTimeout } = {}) {
    assertPath(path);
    if (!Number.isFinite(timeoutMs) || timeoutMs < 0 || timeoutMs > MAX_TIMEOUT_MS) {
      throw new ApiError(`timeoutMs must be between 0 (disabled) and ${MAX_TIMEOUT_MS}`, { code: 'BAD_REQUEST' });
    }
    const verb = String(method).toUpperCase();
    if (!METHODS.has(verb)) throw new ApiError(`Unsupported HTTP method: ${method}`, { code: 'BAD_REQUEST' });
    if (signal?.aborted) throw abortReason(signal);

    const { status, body: payload } = await send(path, verb, body, signal, timeoutMs);
    if (status >= 200 && status < 300) return payload;

    const error = errorFrom(status, payload);
    if (status === 401 && path.split('?')[0] !== LOGIN_PATH) {
      try {
        onUnauthorized(error);
      } catch {
        // A failing handler must not hide the original 401 from the caller.
      }
    }
    throw error;
  }

  async function list(path, { signal, maxPages = MAX_PAGES, timeoutMs } = {}) {
    assertPath(path);
    const [base, query = ''] = path.split('?');
    const items = [];
    for (let page = 1; page <= maxPages; page++) {
      const params = new URLSearchParams(query);
      params.set('page', String(page));
      params.set('limit', String(MAX_PAGE_SIZE));
      const result = await request(`${base}?${params}`, { signal, ...(timeoutMs === undefined ? {} : { timeoutMs }) });
      if (Array.isArray(result)) {
        if (page === 1) return result;
        throw new ApiError(`Inconsistent list response from ${base}`, { code: 'PAGINATION' });
      }
      if (!result || !Array.isArray(result.items)) {
        throw new ApiError(`Expected a list response from ${base}`, { code: 'PAGINATION', body: result });
      }
      items.push(...result.items);
      const limit = Number.isSafeInteger(result.limit) ? result.limit : MAX_PAGE_SIZE;
      const total = Number.isSafeInteger(result.total) ? result.total : null;
      if (result.items.length < limit || (total !== null && items.length >= total)) return items;
    }
    // Truncating silently would show partial data as if it were complete.
    throw new ApiError(`List ${base} has more than ${maxPages * MAX_PAGE_SIZE} records`, { code: 'PAGINATION' });
  }

  return { request, list };
}
