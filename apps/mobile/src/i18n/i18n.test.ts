import { describe, expect, it } from 'vitest';

import { en } from './en';
import { isRtl, translate } from './index';
import { ur } from './ur';

describe('i18n', () => {
  it('has every English key in Urdu and no extras', () => {
    expect(Object.keys(ur).sort()).toEqual(Object.keys(en).sort());
  });
  it('never leaves an Urdu string empty', () => {
    for (const [k, v] of Object.entries(ur)) expect(v.trim(), k).not.toBe('');
  });
  it('keeps the same {placeholders} in both languages', () => {
    const ph = (s: string) => (s.match(/\{\w+\}/g) ?? []).sort().join();
    for (const k of Object.keys(en) as (keyof typeof en)[]) expect(ph(ur[k]), k).toBe(ph(en[k]));
  });
  it('fills placeholders and leaves unknown ones visible', () => {
    expect(translate('en', 'tasks.pieces', { done: 5, total: 20 })).toBe('5 of 20 pieces');
    expect(translate('ur', 'tasks.lot', { n: 3 })).toContain('3');
    expect(translate('en', 'tasks.lot')).toBe('Lot {n}');
  });
  it('only Urdu is right-to-left', () => {
    expect(isRtl('ur')).toBe(true);
    expect(isRtl('en')).toBe(false);
  });
});
