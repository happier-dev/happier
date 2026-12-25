import { expect, it } from 'vitest';
import { createActionExecutor, readHostReviewedChildOperationV1 } from '@happier-dev/protocol/actions/actionExecutor';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol/actions/actionSettings';
import { createExternalActionRuntime } from '@/daemon/externalActions/externalActionRuntime.testkit';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { createProductionPluginInvocationServiceOwners } from '../services/production';
import { executeContributedAction } from './executeContributedAction';

const CAPTURE = { id: 'scm.diffSummary.capture', input: { cwd: '/repo', source: { kind: 'workingTree' } } } as const;
const APPLY = { id: 'scm.stash.apply', input: { cwd: '/repo', stashRef: 'stash@{0}' } } as const;
const DROP = { id: 'scm.stash.drop', input: { cwd: '/repo', stashRef: 'stash@{0}' } } as const;

// The person asks for a plugin's Action once. Its host steps don't ask again, except where the person saved "Ask first".
it.each([
  { surface: 'ui', step: CAPTURE, savedAsk: [], outcome: 'admitted' },
  { surface: 'ui', step: APPLY, savedAsk: [], outcome: 'admitted' },
  { surface: 'ui', step: DROP, savedAsk: [], outcome: 'admitted' },
  { surface: 'ui', step: APPLY, savedAsk: ['cli'], outcome: 'admitted' },
  { surface: 'ui', step: APPLY, savedAsk: ['ui'], outcome: 'asked' },
  { surface: 'ui', step: APPLY, savedAsk: ['plugin'], outcome: 'asked' },
] as const)('$surface: $step.id with a saved Ask for $savedAsk $outcome', async ({ surface, step, savedAsk, outcome }) => {
  const seen: string[] = [];
  const settings = ActionsSettingsV1Schema.parse({ v: 1,
    actions: savedAsk.length === 0 ? {} : { [step.id]: { approvalRequiredSurfaces: savedAsk } } });
  const services = createProductionPluginInvocationServiceOwners({
    actionExecutor: createActionExecutor({
      ...createUnavailableActionTransportDeps(),
      readActionsSettings: () => settings,
      approvalsCreate: async () => { seen.push('asked'); return { artifactId: 'step-approval' }; },
      scmActionExecute: async ({ actionId, input, context }) => {
        seen.push(readHostReviewedChildOperationV1(context, actionId, input) ? 'admitted' : 'not admitted');
        return { success: false, error: 'The fixture ends here', errorCode: 'COMMAND_FAILED' };
      },
    }),
    invokeContributedAction: async () => { throw new Error('Unexpected contributed step'); },
  });
  const runtime = createExternalActionRuntime('global', 'acme.persons-press', undefined, undefined, undefined, undefined, services, 'safe', undefined,
    { surfaces: ['ui', 'cli'], placementBindings: [], run: async (_input, context) => {
      await context.services.actions.execute(step.id, step.input);
      return {};
    } });
  const context = { surface, authority: 'present_user', actionCaller: { kind: 'host' }, serverId: 'home',
    runtimeAccountId: 'account', actionRequestId: 'persons-request' } as const;
  try {
    const result = await executeContributedAction({ runtimeRegistry: runtime, actionId: 'acme.persons-press/inspect', input: {},
      context: { surface, invocationSurface: surface }, approvalContext: context, actionsSettings: settings });
    expect(seen, JSON.stringify(result)).toEqual([outcome]);
  } finally { await services.dispose(); }
});
