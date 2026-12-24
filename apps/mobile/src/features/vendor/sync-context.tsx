import * as Crypto from 'expo-crypto';
import * as Network from 'expo-network';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { AppState } from 'react-native';

import { useAuth } from '@/features/auth/auth-context';
import { api, ApiError, NetworkError } from '@/lib/api';
import { LocalDb } from '@/lib/db';
import { settle, toBatches, withPending, newTaskIds, type CommandResult, type OutboxRow, type Photo, type QueuedCommand, type Task } from '@/lib/sync-logic';
import type { ISSUE_KINDS } from '@exora/shared';

export type IssueKind = (typeof ISSUE_KINDS)[number];

interface Sync {
  ready: boolean;
  /** Tasks with queued, not-yet-sent pieces already added, so the screen is right even offline. */
  tasks: Task[];
  online: boolean;
  syncing: boolean;
  pending: number;
  rejected: OutboxRow[];
  lastSync: string | null;
  newIds: ReadonlySet<string>;
  refresh: () => Promise<void>;
  markSeen: () => Promise<void>;
  recordProgress: (t: Task, qtyDone: number, qtyRejected: number, note: string | null, photo: Photo | null) => Promise<void>;
  completeStage: (t: Task) => Promise<void>;
  reportIssue: (lotStageId: string | null, kind: IssueKind, description: string, photo: Photo | null) => Promise<void>;
  dismissRejected: (key: string) => Promise<void>;
}
const Ctx = createContext<Sync | null>(null);
const deviceId = async (db: LocalDb) => { const d = await db.getKv<string>('deviceId'); if (d) return d; const n = `dev_${Crypto.randomUUID()}`; await db.setKv('deviceId', n); return n; };

export function SyncProvider({ children }: { children: ReactNode }) {
  const { session } = useAuth();
  const userId = session?.user.id;
  const db = useRef<LocalDb | null>(null);
  const flushing = useRef(false);
  const [ready, setReady] = useState(false);
  const [base, setBase] = useState<Task[]>([]);
  const [queue, setQueue] = useState<OutboxRow[]>([]);
  const [online, setOnline] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [lastSync, setLastSync] = useState<string | null>(null);
  const [seen, setSeen] = useState<ReadonlySet<string>>(new Set());

  const reload = useCallback(async () => { if (db.current) setQueue(await db.current.rows()); }, []);

  /** Sends what is queued, then pulls the fresh task list. Safe to call at any time: a second call while one runs does nothing. */
  const refresh = useCallback(async () => {
    const d = db.current;
    if (!d || flushing.current) return;
    flushing.current = true; setSyncing(true);
    try {
      const dev = await deviceId(d);
      for (const batch of toBatches(await d.rows('pending'))) {
        const res = await api<{ results: CommandResult[] }>('/v1/mobile/sync/push', { body: { deviceId: dev, commands: batch.map(({ idempotencyKey, type, occurredAt, data }) => ({ idempotencyKey, type, occurredAt, data })) } });
        const s = settle(batch, res.results);
        await d.remove(s.done);
        for (const r of s.rejected) await d.markRejected(r.key, r.code, r.message);
        await d.bumpAttempts(s.unanswered);
      }
      const pull = await api<{ serverTime: string; tasks: Task[] }>('/v1/mobile/sync/pull');
      await d.saveTasks(pull.tasks); setBase(pull.tasks);
      await d.setKv('lastSync', pull.serverTime); setLastSync(pull.serverTime);
      setOnline(true);
    } catch (e) {
      // No network, a 5xx or an expired session: everything stays queued and the next trigger tries again.
      if (e instanceof NetworkError || (e instanceof ApiError && e.status >= 500)) setOnline(false);
    } finally { flushing.current = false; setSyncing(false); await reload(); }
  }, [reload]);

  useEffect(() => {
    if (!userId) return;
    let dead = false;
    (async () => {
      const d = await LocalDb.open(userId);
      if (dead) { await d.close(); return; }
      db.current = d;
      setBase(await d.tasks()); setLastSync(await d.getKv<string>('lastSync'));
      setSeen(new Set((await d.getKv<string[]>('seen')) ?? []));
      await reload(); setReady(true);
      void refresh();
    })();
    return () => { dead = true; setReady(false); const d = db.current; db.current = null; void d?.close(); };
  }, [userId, refresh, reload]);

  // F-WRK-08: come back to the app, or get the network back, and the queue is sent and new assignments appear. No push in Expo Go.
  useEffect(() => {
    const a = AppState.addEventListener('change', (s) => { if (s === 'active') void refresh(); });
    const n = Network.addNetworkStateListener((s) => { const up = !!s.isConnected && s.isInternetReachable !== false; setOnline(up); if (up) void refresh(); });
    const t = setInterval(() => { void refresh(); }, 60_000);
    return () => { a.remove(); n.remove(); clearInterval(t); };
  }, [refresh]);

  const push = useCallback(async (c: Omit<QueuedCommand, 'idempotencyKey' | 'occurredAt'>) => {
    await db.current?.enqueue({ ...c, idempotencyKey: Crypto.randomUUID(), occurredAt: new Date().toISOString() });
    await reload();
    void refresh();
  }, [reload, refresh]);

  const value = useMemo<Sync>(() => {
    const pendingRows = queue.filter((q) => q.state === 'pending');
    const tasks = base.map((t) => withPending(t, pendingRows));
    return {
      ready, tasks, online, syncing, pending: pendingRows.length, rejected: queue.filter((q) => q.state === 'rejected'), lastSync,
      newIds: new Set(newTaskIds(base, seen)),
      refresh,
      markSeen: async () => { const ids = new Set(base.map((t) => t.lotStageId)); setSeen(ids); await db.current?.setKv('seen', [...ids]); },
      recordProgress: (t, qtyDone, qtyRejected, note, photo) => push({ type: 'progress.record', data: { lotStageId: t.lotStageId, qtyDone, qtyRejected, note, photos: photo ? [photo] : [] } }),
      completeStage: (t) => push({ type: 'stage.complete', data: { lotStageId: t.lotStageId } }),
      reportIssue: (lotStageId, kind, description, photo) => push({ type: 'issue.report', data: { lotStageId, kind, description, photos: photo ? [photo] : [] } }),
      dismissRejected: async (key) => { await db.current?.remove([key]); await reload(); },
    };
  }, [ready, base, queue, online, syncing, lastSync, seen, refresh, push, reload]);

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useSync(): Sync {
  const v = useContext(Ctx);
  if (!v) throw new Error('useSync outside SyncProvider');
  return v;
}
