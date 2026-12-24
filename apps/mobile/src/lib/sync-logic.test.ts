import { describe, expect, it } from 'vitest';

import { newTaskIds, pickScanned, remaining, ringFraction, settle, toBatches, typeDigit, withPending, type QueuedCommand, type Task } from './sync-logic';

const cmd = (key: string, extra: Partial<QueuedCommand> = {}): QueuedCommand => ({ idempotencyKey: key, type: 'progress.record', occurredAt: '2027-01-01T00:00:00Z', data: { lotStageId: 's1', qtyDone: 5, qtyRejected: 1 }, ...extra });
const task = (o: Partial<Task> = {}): Task => ({ lotStageId: 's1', lotId: 'l1', lotNo: 1, lotQty: 100, qrToken: 'qr', orderCode: 'EX-1', description: 'Ball', sku: null, stage: { code: 'stitch', seq: 2, nameEn: 'Stitching', nameUr: 'سلائی' }, status: 'pending', qtyDone: 10, qtyRejected: 2, shipBy: null, ...o });

describe('toBatches', () => {
  it('keeps order and caps the command count', () => {
    const rows = Array.from({ length: 45 }, (_, i) => cmd(`k${i}`));
    const b = toBatches(rows, 20);
    expect(b.map((x) => x.length)).toEqual([20, 20, 5]);
    expect(b.flat().map((x) => x.idempotencyKey)).toEqual(rows.map((x) => x.idempotencyKey));
  });
  it('splits on payload size so photo commands travel in small batches', () => {
    const big = (k: string) => cmd(k, { data: { lotStageId: 's1', qtyDone: 1, qtyRejected: 0, photos: [{ id: 'p', mime: 'image/jpeg', base64: 'x'.repeat(1_000_000) }] } });
    expect(toBatches([big('a'), big('b'), big('c')], 20, 2_500_000).map((x) => x.length)).toEqual([2, 1]);
  });
  it('sends one oversized command alone rather than dropping it', () => {
    expect(toBatches([cmd('a', { data: { photos: [{ id: 'p', mime: 'image/jpeg', base64: 'x'.repeat(3_000_000) }] } })], 20, 2_500_000)).toHaveLength(1);
  });
});

describe('settle', () => {
  it('forgets applied, duplicate and late commands, flags refused ones, and keeps unanswered ones queued', () => {
    const sent = ['a', 'b', 'c', 'd', 'e'].map((k) => cmd(k));
    const r = settle(sent, [
      { idempotencyKey: 'a', status: 'applied' }, { idempotencyKey: 'b', status: 'duplicate' }, { idempotencyKey: 'c', status: 'late_entry' },
      { idempotencyKey: 'd', status: 'rejected', code: 'over_quantity', message: 'More' },
    ]);
    expect(r.done).toEqual(['a', 'b', 'c']);
    expect(r.rejected).toEqual([{ key: 'd', code: 'over_quantity', message: 'More' }]);
    expect(r.unanswered).toEqual(['e']);
  });
});

describe('withPending', () => {
  it('adds queued pieces to the server numbers and moves a waiting task to in progress', () => {
    const t = withPending(task(), [cmd('a'), cmd('b', { data: { lotStageId: 's2', qtyDone: 99 } })]);
    expect(t).toMatchObject({ qtyDone: 15, qtyRejected: 3, status: 'in_progress' });
  });
  it('shows a queued completion as done', () => {
    expect(withPending(task({ status: 'in_progress' }), [cmd('a', { type: 'stage.complete', data: { lotStageId: 's1' } })]).status).toBe('done');
  });
});

describe('number pad and helpers', () => {
  it('types digits, drops leading zeros, deletes, and caps', () => {
    expect(typeDigit('', '0')).toBe('0');
    expect(typeDigit('0', '5')).toBe('5');
    expect(typeDigit('12', '3')).toBe('123');
    expect(typeDigit('123', 'back')).toBe('12');
    expect(typeDigit('', 'back')).toBe('');
    expect(typeDigit('999999', '9')).toBe('999999');
    expect(typeDigit('5', 'x')).toBe('5');
  });
  it('knows how many pieces are left, from the lot or from what the earlier stage handed over', () => {
    expect(remaining(task())).toBe(88);
    expect(remaining(task({ qtyIn: 30 }))).toBe(18);
    expect(remaining(task({ qtyDone: 95, qtyRejected: 9 }))).toBe(0);
  });
  it('draws the ring', () => {
    expect(ringFraction(task())).toBe(0.1);
    expect(ringFraction(task({ status: 'done' }))).toBe(1);
    expect(ringFraction(task({ qtyDone: 500 }))).toBe(1);
  });
  it('picks the stage to open after a scan', () => {
    const a = task({ lotStageId: 'a', status: 'pending' }), b = task({ lotStageId: 'b', status: 'in_progress' });
    expect(pickScanned([a, b])?.lotStageId).toBe('b');
    expect(pickScanned([a])?.lotStageId).toBe('a');
    expect(pickScanned([])).toBeNull();
  });
  it('spots new assignments', () => {
    expect(newTaskIds([task({ lotStageId: 'a' }), task({ lotStageId: 'b' })], new Set(['a']))).toEqual(['b']);
  });
});
