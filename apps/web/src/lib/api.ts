/**
 * The one place the browser talks to the API. The access token lives only in memory (never in
 * storage a script could read); the refresh token is an httpOnly cookie the browser sends by itself.
 * A 401 triggers one silent refresh and one retry.
 */

export interface FieldError {
  field: string;
  message: string;
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly fieldErrors: FieldError[] = [],
    readonly details?: Record<string, unknown>,
    readonly requestId?: string,
  ) {
    super(message);
  }
}

const BASE = '/api/v1';
let accessToken: string | null = null;
let refreshing: Promise<boolean> | null = null;
let onSignedOut: (() => void) | null = null;

export const setAccessToken = (token: string | null) => {
  accessToken = token;
};
export const getAccessToken = () => accessToken;
export const onSessionLost = (fn: () => void) => {
  onSignedOut = fn;
};

async function parseError(res: Response): Promise<ApiError> {
  try {
    const body = (await res.json()) as {
      error?: {
        code?: string;
        message?: string;
        fieldErrors?: FieldError[];
        details?: Record<string, unknown>;
        requestId?: string;
      };
    };
    const e = body.error;
    // The company began requiring two-step sign-in while this page was open: go and set it up. This is not a
    // component, so there is no router here; a full page load also starts the screens afresh.
    if (
      e?.code === 'MFA_SETUP_REQUIRED' &&
      typeof window !== 'undefined' &&
      !window.location.pathname.startsWith('/two-step-setup')
    ) {
      // eslint-disable-next-line @next/next/no-location-assign-relative-destination
      window.location.assign('/two-step-setup');
    }
    return new ApiError(
      res.status,
      e?.code ?? 'ERROR',
      e?.message ?? 'Something went wrong',
      e?.fieldErrors,
      e?.details,
      e?.requestId,
    );
  } catch {
    // Not our own JSON answer: the hosting in front of the API answered (too big, too slow, not reachable).
    const message =
      res.status === 413
        ? 'This file is too large to upload. The limit is 4 MB.'
        : res.status === 504 || res.status === 408
          ? 'The server took too long to answer. Please try again in a moment.'
          : res.status === 502 || res.status === 503
            ? 'The server is not reachable right now. Please try again in a moment.'
            : 'Something went wrong. Please try again.';
    return new ApiError(res.status, res.status === 413 ? 'TOO_LARGE' : 'ERROR', message);
  }
}

/**
 * Gets a new access token with the refresh cookie. Several callers at once share one request, and the CRM's tabs in this
 * browser take turns (a Web Lock): each renewal replaces the cookie, so a tab that renewed with the replaced one at the same
 * moment as another tab looked like a stolen token and signed the person out.
 */
export function refreshSession(): Promise<boolean> {
  const renew = async (): Promise<boolean> => {
    try {
      const res = await fetch(`${BASE}/auth/refresh`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: '{}',
      });
      if (!res.ok) return false;
      accessToken = ((await res.json()) as { accessToken: string }).accessToken;
      return true;
    } catch {
      return false;
    }
  };
  refreshing ??= (async () => {
    try {
      const locks = typeof navigator !== 'undefined' ? navigator.locks : undefined;
      return locks ? await locks.request('ah-sign-in-renewal', renew) : await renew();
    } finally {
      setTimeout(() => (refreshing = null), 0);
    }
  })();
  return refreshing;
}

export interface RequestOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  body?: unknown;
  query?: Record<string, string | number | boolean | undefined | null>;
  /** Do not try to refresh on 401 (used by sign-in itself). */
  anonymous?: boolean;
  signal?: AbortSignal;
}

function url(path: string, query?: RequestOptions['query']): string {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(query ?? {}))
    if (v !== undefined && v !== null && v !== '') q.set(k, String(v));
  const s = q.toString();
  return `${BASE}${path}${s ? `?${s}` : ''}`;
}

const BUSY_RETRY_MS = [1500, 4000];

export async function api<T = unknown>(path: string, opts: RequestOptions = {}): Promise<T> {
  const send = () =>
    fetch(url(path, opts.query), {
      method: opts.method ?? 'GET',
      credentials: 'same-origin',
      signal: opts.signal,
      headers: {
        ...(opts.body !== undefined && { 'content-type': 'application/json' }),
        ...(accessToken && !opts.anonymous && { authorization: `Bearer ${accessToken}` }),
      },
      body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
    });

  let res = await send();
  // A read that met a busy server (502/503/504) is asked again twice, a little later: it often passes. Only reads, so
  // nothing is ever saved twice. The live-update check has its own back-off and is left out, so a struggling server is
  // not asked more often than before.
  if ((opts.method ?? 'GET') === 'GET' && !path.startsWith('/realtime/pulse')) {
    for (const wait of BUSY_RETRY_MS) {
      if (![502, 503, 504].includes(res.status) || opts.signal?.aborted) break;
      await new Promise((done) => setTimeout(done, wait + Math.random() * 500));
      res = await send();
    }
  }
  if (res.status === 401 && !opts.anonymous) {
    if (await refreshSession()) res = await send();
    if (res.status === 401) {
      accessToken = null;
      onSignedOut?.();
    }
  }
  if (!res.ok) throw await parseError(res);
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

/** For files (uploads and downloads) that are not JSON. */
export async function apiRaw(
  path: string,
  init: { method?: string; body?: BodyInit; query?: RequestOptions['query'] } = {},
): Promise<Response> {
  const send = () =>
    fetch(url(path, init.query), {
      method: init.method ?? 'GET',
      credentials: 'same-origin',
      body: init.body,
      headers: accessToken ? { authorization: `Bearer ${accessToken}` } : {},
    });
  let res = await send();
  if (res.status === 401 && (await refreshSession())) res = await send();
  if (!res.ok) throw await parseError(res);
  return res;
}

/** Saves a file the API returned (a CSV, Excel sheet or PDF) through the browser's download. */
export async function download(path: string, query?: RequestOptions['query']): Promise<Headers> {
  const res = await apiRaw(path, { query });
  const name =
    /filename="([^"]+)"/.exec(res.headers.get('content-disposition') ?? '')?.[1] ?? 'download';
  const href = URL.createObjectURL(await res.blob());
  const a = document.createElement('a');
  a.href = href;
  a.download = name;
  a.click();
  URL.revokeObjectURL(href);
  return res.headers;
}

/** Downloads the lead list. A list too long for one file arrives as several files, one after the other. */
export async function downloadLeads(query: RequestOptions['query']): Promise<number> {
  let after: string | undefined;
  let part = 0;
  do {
    part += 1;
    const headers = await download('/leads/export', { ...query, part, after });
    after = headers.get('x-next-after') ?? undefined;
  } while (after);
  return part;
}

/** The message to show for a failed request: the server's own words, or that it could not be reached. */
export const errorText = (e: unknown, fallback = 'Cannot reach the server. Try again.'): string =>
  e instanceof ApiError ? e.message : fallback;

/** Any failure as an ApiError, for forms that show field errors: a network failure becomes a NETWORK error with the given text. */
export const asApiError = (
  e: unknown,
  fallback = 'Cannot reach the server. Try again.',
): ApiError => (e instanceof ApiError ? e : new ApiError(0, 'NETWORK', fallback));
