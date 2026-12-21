import { expect, it } from 'vitest';
import { getActionSpecForCatalogSurface, searchActionDiscoveryDefinitionsForSurface } from './actionCatalog.js';
import { REVIEW_SETTLE_ROUND_ACTION_ID_V1 } from './actionIds.js';
import { getActionSpec, SignedRootActionIdSchema } from './actionSpecs.js';

it.each([
  ['review.start', ['review', 'start']],
  ['review.apply', ['review', 'apply']],
  ['review.prepare_round', ['review', 'prepare-round']],
  ['review.new_round', ['review', 'new-round']],
] as const)('advertises the canonical CLI command for %s', (id, path) => {
  const spec = getActionSpec(id);
  expect(spec.surfaces.cli).toBe(true);
  expect(spec.cli).toMatchObject({ acceptsServerId: true, commands: [{ path, visibility: 'canonical' }] });
});

it('advertises Review settlement only as a Workflow step', () => {
  const id = REVIEW_SETTLE_ROUND_ACTION_ID_V1;
  expect(getActionSpecForCatalogSurface({ id, surface: 'cli' })).toBeNull();
  expect(getActionSpecForCatalogSurface({ id, surface: 'mcp' })).toBeNull();
  expect(getActionSpecForCatalogSurface({ id, surface: 'api' })).toBeNull();
  expect(SignedRootActionIdSchema.safeParse(id).success).toBe(false);
  expect(searchActionDiscoveryDefinitionsForSurface({ surface: 'agent', query: id }).map(action => action.id)).not.toContain(id);
  expect(searchActionDiscoveryDefinitionsForSurface({ surface: 'ui', purpose: 'workflow_step', query: id }).map(action => action.id)).toContain(id);
});
