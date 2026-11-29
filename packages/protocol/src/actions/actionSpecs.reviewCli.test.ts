import { expect, it } from 'vitest';
import { getActionSpec } from './actionSpecs.js';

it.each([
  ['review.start', ['review', 'start']],
  ['review.apply', ['review', 'apply']],
  ['review.prepare_round', ['review', 'prepare-round']],
  ['review.settle_round', ['review', 'settle-round']],
  ['review.new_round', ['review', 'new-round']],
] as const)('advertises the canonical CLI command for %s', (id, path) => {
  const spec = getActionSpec(id);
  expect(spec.surfaces.cli).toBe(true);
  expect(spec.cli).toMatchObject({ acceptsServerId: true, commands: [{ path, visibility: 'canonical' }] });
});
