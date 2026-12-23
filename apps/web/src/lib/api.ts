const API_URL = import.meta.env.VITE_API_URL ?? '';

export const session = {
  get token() {
    return localStorage.getItem('mirro.token');
  },
  get user(): { id: string; name: string; email: string | null } | null {
    const raw = localStorage.getItem('mirro.user');
    return raw ? JSON.parse(raw) : null;
  },
  save(token: string, user: { id: string; name: string; email: string | null }) {
    localStorage.setItem('mirro.token', token);
    localStorage.setItem('mirro.user', JSON.stringify(user));
  },
  clear() {
    localStorage.removeItem('mirro.token');
    localStorage.removeItem('mirro.user');
  },
};

export class ApiError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

export async function api<T = any>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(API_URL + '/api' + path, {
    method,
    headers: {
      'content-type': 'application/json',
      ...(session.token ? { authorization: `Bearer ${session.token}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (res.status === 401 && session.token) {
    session.clear();
    location.href = `/login?next=${encodeURIComponent(location.pathname)}`;
  }
  const data = res.status === 204 ? null : await res.json().catch(() => null);
  if (!res.ok) throw new ApiError(res.status, data?.error ?? `Request failed (${res.status})`);
  return data as T;
}

export function syncUrl(boardId: string) {
  const base = API_URL || location.origin;
  // tell the server it may compress the first sync (see MSG.ZIPPED)
  const zip = 'DecompressionStream' in window ? '&z=1' : '';
  return `${base.replace(/^http/, 'ws')}/sync/${boardId}?token=${encodeURIComponent(session.token ?? '')}${zip}`;
}
