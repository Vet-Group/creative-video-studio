import { expect, test } from 'vitest';
import { isLanding, LANDINGS } from './landing';

test('only the listed pages are landings, never a key of Object.prototype', () => {
  for (const route of Object.keys(LANDINGS)) expect(isLanding(route)).toBe(true);
  for (const v of ['constructor', '__proto__', 'toString', 'hasOwnProperty', '/unknown', '', undefined, null, 1]) expect(isLanding(v)).toBe(false);
});
