import { expect, it } from 'vitest';

import { deriveArmedActionKeyV1 } from '../crypto/keyDerivation.js';
import { commitArmedActionsV1, isArmedActionV1 } from './armedActionCommitmentV1.js';

const scope = { homeId: 'srv_home', accountId: 'person', automationId: 'trigger', armingGrantId: 'first-save' };
const seed = new Uint8Array(32).fill(3);
const renewed = new Uint8Array(32).fill(4);
const list = 'projects.sources.list';
const read = 'projects.sources.read';

it('knows exactly the Actions of one save by the key each of them has there', () => {
  const armed = { ...scope, actionCommitments: commitArmedActionsV1(scope, [read, list, read], seed) };
  expect(armed.actionCommitments).toHaveLength(2);
  expect(armed.actionCommitments).toEqual([...armed.actionCommitments].sort());
  // The Home keeps these. No Action and no key is readable in them.
  expect(JSON.stringify(armed.actionCommitments)).not.toContain('projects');
  expect(isArmedActionV1(armed, list, deriveArmedActionKeyV1(seed, list))).toBe(true);
  expect(isArmedActionV1(armed, read, deriveArmedActionKeyV1(seed, read))).toBe(true);

  // Another Action, one Action's key for another, the value all keys come from, and a key from before a renewal.
  expect(isArmedActionV1(armed, 'notifications.notify_me', deriveArmedActionKeyV1(seed, 'notifications.notify_me'))).toBe(false);
  expect(isArmedActionV1(armed, list, deriveArmedActionKeyV1(seed, read))).toBe(false);
  expect(isArmedActionV1(armed, list, seed)).toBe(false);
  const next = { ...scope, armingGrantId: 'second-save' };
  const again = { ...next, actionCommitments: commitArmedActionsV1(next, [list, read], renewed) };
  expect(isArmedActionV1(again, list, deriveArmedActionKeyV1(seed, list))).toBe(false);
  expect(isArmedActionV1(again, list, deriveArmedActionKeyV1(renewed, list))).toBe(true);

  // Moved to another Home, person, trigger or save, the same hashes and keys say nothing. Neither does a trigger saved without them.
  for (const elsewhere of [{ homeId: 'srv_other' }, { accountId: 'somebody' }, { automationId: 'other' }, { armingGrantId: 'second-save' }]) {
    expect(isArmedActionV1({ ...armed, ...elsewhere }, list, deriveArmedActionKeyV1(seed, list)), JSON.stringify(elsewhere)).toBe(false);
  }
  expect(isArmedActionV1(scope, list, deriveArmedActionKeyV1(seed, list))).toBe(false);
});
