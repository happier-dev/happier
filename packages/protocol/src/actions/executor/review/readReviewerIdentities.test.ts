import { expect, it } from 'vitest';
import { BUILT_IN_ROLES_V1 } from '../../../prompts/roles/builtInRolesV1.js';
import { ReviewStartInputSchema } from '../../../reviews/reviewStart.js';
import type { ActionExecuteResult } from '../types.js';
import { readReviewReviewerIdentitiesV1 } from './readReviewerIdentities.js';

it('names saved reviewers by their Preset and Role, and still starts when a Role cannot be read', async () => {
  const placement = { executionTarget: { serverId: 'home', machineId: 'machine' }, directory: { kind: 'path', path: '/repo' } };
  const input = ReviewStartInputSchema.parse({ instructions: 'Review the change', reviewers: [
    { kind: 'agent', choice: { kind: 'preset', presetId: 'release', presetName: 'Release reviewer' }, placement },
    { kind: 'agent', choice: { kind: 'role', roleId: 'inspector' }, placement },
    { kind: 'agent', choice: { kind: 'role', roleId: 'gone' }, placement },
    // The form sends a Role picked for its suggested Agent as that Agent with the Role on it.
    { kind: 'engine', engineId: 'opencode', roleId: 'inspector' },
    { kind: 'engine', engineId: 'opencode' },
  ] });
  const read = async (_actionId: string, value: unknown): Promise<ActionExecuteResult> => (value as { roleId: string }).roleId === 'inspector'
    ? { ok: true, result: { roleId: 'inspector', role: { ...BUILT_IN_ROLES_V1.builder, name: 'Release inspector' },
      shared: false, viewOnly: false, migratedFromV0_2: false } }
    : { ok: false, errorCode: 'role_target_unavailable', error: 'role_target_unavailable' };
  expect((await readReviewReviewerIdentitiesV1(input, { surface: 'ui', serverId: 'home' }, read)).reviewerDisplayNames).toEqual({
    'step-1-reviewer-1': 'Release reviewer', 'step-1-reviewer-2': 'Release inspector', 'step-1-reviewer-4': 'Release inspector',
  });
});
