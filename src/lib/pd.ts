// A small PagerDuty REST client for the browser. PagerDuty's API allows cross-origin calls
// (Access-Control-Allow-Origin: *), so the key goes straight from this page to api.pagerduty.com.
import type { PDUser } from './rota';

const BASE = 'https://api.pagerduty.com/';

export class PDError extends Error {
  constructor(public status: number, public method: string, public path: string, public body: string) {
    super(`${method} ${path} -> ${status}: ${body.slice(0, 500)}`);
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class PD {
  constructor(public token: string, public dryRun = true, public fromEmail = '') {}

  async call(method: string, path: string, body?: unknown, opts: { ok404?: boolean } = {}): Promise<any> {
    for (let attempt = 0; attempt < 6; attempt++) {
      let res: Response;
      try {
        res = await fetch(BASE + path, {
          method,
          headers: {
            Authorization: 'Token token=' + this.token,
            Accept: 'application/json',
            'Content-Type': 'application/json',
            ...(this.fromEmail ? { From: this.fromEmail } : {}),
          },
          body: body === undefined ? undefined : JSON.stringify(body),
        });
      } catch (e) {
        if (attempt < 4) { await sleep(1000 * (1 + attempt)); continue; }
        throw e;
      }
      if (res.ok) {
        const raw = await res.text();
        return raw ? JSON.parse(raw) : null;
      }
      const raw = await res.text();
      if (res.status === 404 && opts.ok404) return null;
      // 404 right after a create is replication lag; 429 is rate limiting
      if ((res.status === 404 && method !== 'GET' && attempt < 4) || res.status === 429 || res.status >= 500) {
        await sleep(res.status === 429 ? 2000 * (attempt + 1) : 500 * (attempt + 1));
        continue;
      }
      throw new PDError(res.status, method, path, raw);
    }
    throw new Error(`${method} ${path}: gave up after retries`);
  }

  get(path: string, opts?: { ok404?: boolean }) {
    return this.call('GET', path, undefined, opts);
  }

  /** Writes do nothing in a dry run. */
  async write(method: string, path: string, body?: unknown, opts?: { ok404?: boolean }) {
    if (this.dryRun) return null;
    return this.call(method, path, body, opts);
  }

  async listAll(path: string, key: string, limit = 100, onPage?: (n: number) => void): Promise<any[]> {
    const out: any[] = [];
    const sep = path.includes('?') ? '&' : '?';
    for (let offset = 0; ; offset += limit) {
      const body = await this.get(`${path}${sep}limit=${limit}&offset=${offset}`);
      out.push(...(body[key] ?? []));
      onPage?.(out.length);
      if (!body.more) return out;
    }
  }
}

export interface Account { subdomain: string; baseUrl: string; totalUsers: number | null }

/** Checks the key with one cheap call and says which account it belongs to. */
export async function connect(token: string): Promise<Account> {
  const pd = new PD(token);
  const body = await pd.get('users?limit=1&total=true');
  const u = body.users?.[0];
  const baseUrl: string = u?.html_url ? u.html_url.split('/users/')[0] : '';
  const subdomain = baseUrl ? new URL(baseUrl).hostname : '(no users to tell from)';
  return { subdomain, baseUrl, totalUsers: typeof body.total === 'number' ? body.total : null };
}

export async function fetchUsers(pd: PD, onPage?: (n: number) => void): Promise<PDUser[]> {
  const users = await pd.listAll('users?include[]=contact_methods', 'users', 100, onPage);
  const contacts = (u: any, kind: string) => (u.contact_methods ?? [])
    .filter((c: any) => c.type === kind)
    .map((c: any) => (kind === 'email_contact_method' ? c.address : `+${c.country_code ?? ''} ${c.address}`))
    .join('\n');
  return users.map((u: any) => ({
    id: u.id, name: u.name ?? '', email: u.email ?? '', contactEmails: contacts(u, 'email_contact_method'),
    phones: contacts(u, 'phone_contact_method'), sms: contacts(u, 'sms_contact_method'), role: u.role ?? '',
  }));
}
