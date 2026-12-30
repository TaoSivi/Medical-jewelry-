/* Cloudflare entry: static app files are served by the assets binding; /api goes to one Durable Object that runs the ST POS server. */
import { DurableObject } from 'cloudflare:workers';
import fsq from './fs-sqlite.js';
import httpShim from './http-shim.js';

const isApi = (p) => p === '/api' || p.startsWith('/api/');
const KEYS = ['API_TOKEN', 'ADMIN_KEY', 'CRON_KEY'];
const MAX_BODY = 30 * 1024 * 1024;

export class Shop extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.ready = KEYS.every((k) => String(env[k] || '').length >= 16);
    if (!this.ready) return; /* no secrets = stay closed: ST POS is open to everyone when API_TOKEN is empty */
    fsq.init(ctx.storage.sql);
    KEYS.forEach((k) => { process.env[k] = env[k]; });
    require('./server/app.js');
  }
  async fetch(req) {
    if (!this.ready) return new Response('server not configured', { status: 503 });
    if (+(req.headers.get('content-length') || 0) > MAX_BODY) return new Response('too large', { status: 413 });
    const body = Buffer.from(await req.arrayBuffer());
    if (body.length > MAX_BODY) return new Response('too large', { status: 413 });
    const u = new URL(req.url);
    fsq.clearLocks();
    const r = httpShim.run(req.method, u.pathname + u.search, Object.fromEntries(req.headers), body);
    return new Response(r.body, { status: r.code, headers: r.headers });
  }
  async cron() {
    if (!this.ready) return;
    fsq.clearLocks();
    const r = httpShim.run('GET', '/api?cron=' + encodeURIComponent(this.env.CRON_KEY), {}, Buffer.alloc(0));
    console.log('cron', r.code, String(r.body).slice(0, 500));
  }
}

const shop = (env) => env.SHOP.get(env.SHOP.idFromName('shop'), { locationHint: 'apac' });

export default {
  async fetch(req, env) {
    const u = new URL(req.url);
    if (!isApi(u.pathname)) return new Response('Not found', { status: 404 });
    const h = new Headers(req.headers); /* never trust client-sent proxy headers: the PIN lockout counts by IP */
    h.set('x-forwarded-for', req.headers.get('cf-connecting-ip') || '');
    h.set('x-forwarded-host', u.host);
    h.set('x-forwarded-proto', u.protocol.replace(':', ''));
    return shop(env).fetch(new Request(req, { headers: h }));
  },
  async scheduled(ev, env) { await shop(env).cron(); }
};
