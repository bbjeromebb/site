import { describe, expect, it } from 'vitest';
import { defaultLayout, readLayout } from '../src/ui/layout';

describe('indeling', () => {
  it('bewaart wat open stond', () => expect(readLayout({ group: 'measure', left: false, right: false }, false)).toEqual({ group: 'measure', left: false, right: false, side: 'area' }));
  it('valt terug op de standaard bij onbekende waarden', () => { for (const v of [null, 'x', { group: 'weg', left: 'ja' }]) expect(readLayout(v, false)).toEqual(defaultLayout(false)); });
  it('start op een smal scherm zonder rapport over het paneel', () => expect(readLayout({ left: true, right: true }, true).right).toBe(false));
});
