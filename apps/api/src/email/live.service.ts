import { Inject, Injectable, type OnApplicationBootstrap, type OnModuleDestroy } from "@nestjs/common";
import { HttpAdapterHost } from "@nestjs/core";
import { jwtVerify, SignJWT } from "jose";
import { randomUUID } from "node:crypto";
import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import pg from "pg";
import { WebSocketServer, type WebSocket } from "ws";
import { can } from "@exora/shared";
import { CONFIG, type ApiConfig } from "../tokens";
import type { Actor } from "./accounts.service";

/**
 * Live email screens. The database announces every change to an email message or a mailbox (a trigger, so it does not matter who made the
 * change: this API, the worker, or a person) on the channel `exora_email`. This service listens and pushes a small note, ids and a status only,
 * to the screens that are allowed to see that row. The screen then asks for the details through the normal, permission-checked routes, so
 * nothing private ever travels over the socket.
 *
 * A person opens the socket with a one-minute ticket from `POST /v1/email/live/ticket` (made under their normal sign-in), so the socket needs
 * no sign-in of its own and a leaked address is useless after a minute. The socket carries nothing the screen could not fetch anyway.
 */
const CHANNEL = "exora_email", PATH = "/v1/email/live", AUDIENCE = "exora-email-live";

interface Client { ws: WebSocket; orgId: string; userId: string; manage: boolean; alive: boolean }
interface Note { k: "message" | "account"; op: string; org: string; id: string; status: string; by: string | null; owner?: string | null; pending?: boolean }

@Injectable()
export class EmailLiveService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly clients = new Set<Client>();
  private readonly wss = new WebSocketServer({ noServer: true });
  private readonly used = new Map<string, number>();       // tickets already opened: one use each
  private listener: pg.Client | null = null;
  private closed = false;
  /** True only once we are listening AND the database trigger that sends the notes exists. Until then screens keep polling. */
  private armed = false;
  private retryMs = 1000;
  private timers: NodeJS.Timeout[] = [];
  private upgrade?: (req: IncomingMessage, socket: Duplex, head: Buffer) => void;

  constructor(@Inject(CONFIG) private readonly config: ApiConfig, @Inject(HttpAdapterHost) private readonly host: HttpAdapterHost) {}

  private key() { return new TextEncoder().encode(this.config.jwtSecret); }
  private wsBase() { return (this.config.apiBaseUrl ?? "http://localhost:4000").replace(/^http/, "ws").replace(/\/$/, ""); }

  /** A one-minute ticket, and where to open the socket. Only people who may read email get one. */
  async ticket(a: Actor): Promise<{ ticket: string; url: string; live: boolean }> {
    const ticket = await new SignJWT({ org: a.orgId, uid: a.userId, mg: can(a.role, "email.manage") })
      .setProtectedHeader({ alg: "HS256" }).setIssuer("exora").setAudience(AUDIENCE).setJti(randomUUID()).setExpirationTime("60s").sign(this.key());
    return { ticket, url: `${this.wsBase()}${PATH}`, live: this.armed };
  }

  onApplicationBootstrap() {
    const server = this.host.httpAdapter?.getHttpServer();
    if (server) {
      this.upgrade = (req, socket, head) => { void this.handleUpgrade(req, socket, head); };
      server.on("upgrade", this.upgrade);
    }
    this.timers.push(setInterval(() => this.beat(), 25_000).unref());
    if (this.config.liveDatabaseUrl) void this.listen();
  }

  async onModuleDestroy() {
    this.closed = true;
    for (const t of this.timers) clearInterval(t);
    this.host.httpAdapter?.getHttpServer()?.off("upgrade", this.upgrade as never);
    for (const c of this.clients) c.ws.terminate();
    this.clients.clear();
    this.wss.close();
    const l = this.listener; this.listener = null;
    if (l) await l.end().catch(() => undefined);
  }

  private async handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer) {
    const url = new URL(req.url ?? "/", "http://x");
    if (url.pathname !== PATH) return;                      // not ours
    const refuse = (code: number, why: string) => { socket.write(`HTTP/1.1 ${code} ${why}\r\nConnection: close\r\n\r\n`); socket.destroy(); };
    // A page on another website must not be able to open this for a visitor, so a browser's Origin has to be ours.
    const origin = req.headers.origin;
    try { if (origin && new URL(origin).origin !== new URL(this.config.webBaseUrl).origin) return refuse(403, "Forbidden"); } catch { return refuse(403, "Forbidden"); }
    try {
      const { payload } = await jwtVerify(url.searchParams.get("ticket") ?? "", this.key(), { issuer: "exora", audience: AUDIENCE, algorithms: ["HS256"] });
      const jti = String(payload.jti ?? "");
      if (!jti || this.used.has(jti)) return refuse(401, "Unauthorized");
      this.used.set(jti, Date.now());
      const client = { orgId: String(payload.org), userId: String(payload.uid), manage: payload.mg === true };
      this.wss.handleUpgrade(req, socket, head, (ws) => this.add(ws, client));
    } catch { refuse(401, "Unauthorized"); }
  }

  private add(ws: WebSocket, who: { orgId: string; userId: string; manage: boolean }) {
    const c: Client = { ws, ...who, alive: true };
    this.clients.add(c);
    ws.on("pong", () => { c.alive = true; });
    ws.on("close", () => this.clients.delete(c));
    ws.on("error", () => { this.clients.delete(c); ws.terminate(); });
    ws.on("message", () => { /* the socket only listens */ });
    ws.send(JSON.stringify({ type: "ready", live: this.armed }));
  }

  private beat() {
    const cutoff = Date.now() - 120_000;
    for (const [k, at] of this.used) if (at < cutoff) this.used.delete(k);
    for (const c of this.clients) {
      if (!c.alive) { c.ws.terminate(); this.clients.delete(c); continue; }
      c.alive = false; try { c.ws.ping(); } catch { /* closed */ }
    }
  }

  /** Same visibility rules as the lists: drafts and unfinished sign-ins are only their writer's; a company owner sees the rest of the company's. */
  private sees(c: Client, n: Note) {
    if (c.orgId !== n.org) return false;
    if (n.k === "message") return n.status === "draft" ? n.by === c.userId : c.manage || n.by === c.userId;
    if (n.pending) return n.by === c.userId;
    return c.manage || n.owner == null || n.owner === c.userId;
  }

  /** Public for tests: what the database announced. */
  dispatch(payload: string) {
    let n: Note; try { n = JSON.parse(payload); } catch { return; }
    if (!n || (n.k !== "message" && n.k !== "account")) return;
    const msg = JSON.stringify({ type: n.k, op: n.op, id: n.id, status: n.status, at: Date.now() });
    for (const c of this.clients) if (this.sees(c, n) && c.ws.readyState === 1) c.ws.send(msg);
  }

  private async listen() {
    if (this.closed || !this.config.liveDatabaseUrl) return;
    const c = new pg.Client({ connectionString: this.config.liveDatabaseUrl });
    const lost = () => { if (this.listener === c) { this.listener = null; this.armed = false; this.later(); } };
    c.on("notification", (m) => { if (m.channel === CHANNEL && m.payload) this.dispatch(m.payload); });
    c.on("error", () => { void c.end().catch(() => undefined); lost(); });
    c.on("end", lost);
    try {
      await c.connect(); await c.query(`LISTEN ${CHANNEL}`);
      if (this.closed) { await c.end().catch(() => undefined); return; }
      this.listener = c; this.retryMs = 1000;
      // The trigger arrives with a migration. Without it nothing would ever be announced, so do not tell screens to stop polling.
      this.armed = ((await c.query("select 1 from pg_trigger where tgname = 'email_messages_notify'")).rowCount ?? 0) > 0;
      if (!this.armed) this.recheck();
      // Anything announced while we were not listening was missed: tell every screen to look again.
      const resync = JSON.stringify({ type: "resync", at: Date.now() });
      for (const cl of this.clients) if (cl.ws.readyState === 1) cl.ws.send(resync);
    } catch { void c.end().catch(() => undefined); this.later(); }
  }

  private recheck() {
    const t = setTimeout(async () => {
      const c = this.listener; if (this.closed || !c || this.armed) return;
      try { this.armed = ((await c.query("select 1 from pg_trigger where tgname = 'email_messages_notify'")).rowCount ?? 0) > 0; } catch { /* the connection is being replaced */ }
      if (!this.armed) this.recheck();
    }, 30_000); t.unref();
  }

  private later() {
    if (this.closed) return;
    const t = setTimeout(() => void this.listen(), this.retryMs); t.unref();
    this.retryMs = Math.min(this.retryMs * 2, 30_000);
  }
}
