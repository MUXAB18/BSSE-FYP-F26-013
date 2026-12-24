import * as SQLite from 'expo-sqlite';

import type { OutboxRow, QueuedCommand, Task } from '@/lib/sync-logic';

/**
 * The phone's own copy: the task list as last pulled, and the outbox of commands not yet accepted by the server (F-WRK-04).
 * One database file per signed-in user, so two people sharing a phone never see each other's queue.
 */
export class LocalDb {
  private constructor(private readonly db: SQLite.SQLiteDatabase) {}

  static async open(userId: string): Promise<LocalDb> {
    const db = await SQLite.openDatabaseAsync(`exora-${userId}.db`);
    await db.execAsync(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY NOT NULL, v TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS outbox (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        key TEXT NOT NULL UNIQUE,
        type TEXT NOT NULL,
        occurred_at TEXT NOT NULL,
        data TEXT NOT NULL,
        state TEXT NOT NULL DEFAULT 'pending',
        code TEXT,
        message TEXT,
        attempts INTEGER NOT NULL DEFAULT 0
      );
    `);
    return new LocalDb(db);
  }

  async getKv<T>(k: string): Promise<T | null> {
    const r = await this.db.getFirstAsync<{ v: string }>('SELECT v FROM kv WHERE k = ?', [k]);
    return r ? (JSON.parse(r.v) as T) : null;
  }
  async setKv(k: string, v: unknown) { await this.db.runAsync('INSERT OR REPLACE INTO kv (k, v) VALUES (?, ?)', [k, JSON.stringify(v)]); }

  async tasks(): Promise<Task[]> { return (await this.getKv<Task[]>('tasks')) ?? []; }
  async saveTasks(t: Task[]) { await this.setKv('tasks', t); }

  /** A queued command survives an app kill: it is on disk before the screen says "saved". */
  async enqueue(c: QueuedCommand) {
    await this.db.runAsync('INSERT OR IGNORE INTO outbox (key, type, occurred_at, data) VALUES (?, ?, ?, ?)', [c.idempotencyKey, c.type, c.occurredAt, JSON.stringify(c.data)]);
  }
  async rows(state?: 'pending' | 'rejected'): Promise<OutboxRow[]> {
    const r = await this.db.getAllAsync<{ key: string; type: QueuedCommand['type']; occurred_at: string; data: string; state: 'pending' | 'rejected'; code: string | null; message: string | null; attempts: number }>(
      `SELECT key, type, occurred_at, data, state, code, message, attempts FROM outbox ${state ? 'WHERE state = ?' : ''} ORDER BY seq`, state ? [state] : []);
    return r.map((x) => ({ idempotencyKey: x.key, type: x.type, occurredAt: x.occurred_at, data: JSON.parse(x.data) as OutboxRow['data'], state: x.state, code: x.code, message: x.message, attempts: x.attempts }));
  }
  async remove(keys: string[]) { for (const k of keys) await this.db.runAsync('DELETE FROM outbox WHERE key = ?', [k]); }
  async markRejected(key: string, code: string, message: string) { await this.db.runAsync("UPDATE outbox SET state = 'rejected', code = ?, message = ? WHERE key = ?", [code, message, key]); }
  async bumpAttempts(keys: string[]) { for (const k of keys) await this.db.runAsync('UPDATE outbox SET attempts = attempts + 1 WHERE key = ?', [k]); }
  async close() { await this.db.closeAsync(); }
}
