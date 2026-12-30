import { expect, it } from 'vitest';
import { createActionExecutor, readHostReviewedChildOperationV1 } from '@happier-dev/protocol/actions/actionExecutor';
import { ActionsSettingsV1Schema, setScopedActionApprovalPreference, type ActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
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
  { surface: 'cli', step: CAPTURE, savedAsk: [], outcome: 'admitted' },
  { surface: 'cli', step: APPLY, savedAsk: [], outcome: 'admitted' },
  // Typed itself, this one still asks; so it does inside a plugin's Action.
  { surface: 'cli', step: DROP, savedAsk: [], outcome: 'asked' },
  { surface: 'cli', step: APPLY, savedAsk: ['ui'], outcome: 'admitted' },
  { surface: 'cli', step: APPLY, savedAsk: ['cli'], outcome: 'asked' },
  { surface: 'cli', step: APPLY, savedAsk: ['plugin'], outcome: 'asked' },
  // Nobody typed these.
  { surface: 'cli', authority: 'account_automation', step: CAPTURE, savedAsk: [], outcome: 'not admitted' },
  { surface: 'agent', authority: 'account_automation', step: CAPTURE, savedAsk: [], outcome: 'not admitted' },
] as const)('$surface: $step.id with a saved Ask for $savedAsk: $outcome', async ({ surface, step, savedAsk, outcome, authority = 'present_user' as const }) => {
  const settings = ActionsSettingsV1Schema.parse({ v: 1,
    actions: savedAsk.length === 0 ? {} : { [step.id]: { approvalRequiredSurfaces: savedAsk } } });
  expect(await runPluginStep(surface, authority, step, settings)).toEqual([outcome]);
});

const watchOn = (machineId: string) => ({ id: 'machines.services.watch', input: {
  serverId: 'home', machineId, candidateId: 'web', expectedRevision: '1', lifecyclePurpose: 'infrastructure' } }) as const;
const maintenanceOf = (environmentId: string) => ({ id: 'deployments.environments.maintenance.set', input: {
  serverId: 'home', environmentId, enabled: false } }) as const;

type ScopedApprovalCase = {
  surface: 'ui' | 'cli';
  step: ReturnType<typeof watchOn> | ReturnType<typeof maintenanceOf>;
  place: string;
  outcome: 'asked' | 'ran';
  saved?: string;
  times?: number;
};

// "Ask first" saved for one computer or one Environment is asked there and nowhere else, as when the step runs by itself.
it.each((['ui', 'cli'] as const).flatMap<ScopedApprovalCase>(surface => [
  { surface, step: watchOn('a'), place: 'computer a', outcome: 'asked' },
  { surface, step: watchOn('b'), place: 'computer b', outcome: 'ran' },
  { surface, step: maintenanceOf('a'), place: 'Environment a', outcome: 'asked' },
  { surface, step: maintenanceOf('b'), place: 'Environment b', outcome: 'ran', times: 2 },
  // The switch asks once for both Domains when changing a Domain asks.
  { surface, step: maintenanceOf('a'), saved: 'deployments.domains.add' as const, place: 'a Domain of Environment a', outcome: 'asked' },
  { surface, step: maintenanceOf('b'), saved: 'deployments.domains.add' as const, place: 'a Domain of Environment b', outcome: 'ran', times: 2 },
]))('$surface: $step.id on $place, "Ask first" saved for a: $outcome', async ({ surface, step, saved = step.id, outcome, times = 1 }) => {
  const scope = step.id === 'machines.services.watch'
    ? { kind: 'machine', machineId: 'a' } as const : { kind: 'environment', environmentId: 'a' } as const;
  const settings = setScopedActionApprovalPreference({ settings: ActionsSettingsV1Schema.parse({ v: 1, actions: {} }),
    actionId: saved, scope, surface, mode: 'required' });
  const expected = Array.from({ length: times }, () => outcome);
  expect(await runPluginStep(surface, 'present_user', step, settings)).toEqual(expected);
  expect(await runPluginStep(surface, 'present_user', step, settings, 'itself')).toEqual(expected);
});

type PluginStep = typeof CAPTURE | typeof APPLY | typeof DROP | ReturnType<typeof watchOn> | ReturnType<typeof maintenanceOf>;

async function runPluginStep(surface: 'ui' | 'cli' | 'agent', authority: 'present_user' | 'account_automation',
  step: PluginStep, settings: ActionsSettingsV1,
  by: 'plugin' | 'itself' = 'plugin'): Promise<string[]> {
  const seen: string[] = [];
  const actionExecutor = createActionExecutor({
    ...createUnavailableActionTransportDeps(),
    readActionsSettings: () => settings,
    approvalsCreate: async () => { seen.push('asked'); return { artifactId: 'step-approval' }; },
    scmActionExecute: async ({ actionId, input, context }) => {
      seen.push(readHostReviewedChildOperationV1(context, actionId, input) ? 'admitted' : 'not admitted');
      return { success: false, error: 'The fixture ends here', errorCode: 'COMMAND_FAILED' };
    },
    machineServiceAction: async () => {
      seen.push('ran');
      return { ok: false, error: 'The fixture ends here', errorCode: 'machine_unavailable' };
    },
    resolveEnvironmentApprovalScope: async ({ input }) => ({
      scope: { kind: 'environment', environmentId: (input as { environmentId: string }).environmentId } }),
    // The switch lists the Environment's Domains before it asks; only a Domain write has run.
    deploymentAction: async (actionId, input) => {
      const { environmentId } = input as { environmentId: string };
      const row = { v: 1 as const, contentArtifactId: 'content', contentHeaderVersion: 1, contentBodyVersion: 1, revision: 1,
        createdByAccountId: 'account', createdAtMs: 1, updatedAtMs: 1 };
      if (actionId === 'deployments.environments.get') return { ok: true, targetLinks: [{ ...row, id: 'link', environmentId, role: 'runtime',
        state: 'deployed', source: { kind: 'host', id: 'own-server' }, targetKind: 'ownServer', machines: ['controller'],
        members: [{ machineId: 'controller', installationId: 'installation', state: 'active' }] }],
      environment: { ...row, id: environmentId, serverId: 'home', projectSourceId: 'app', owner: { kind: 'account', accountId: 'account' },
        protection: 'nonProduction', purpose: 'standard', deployerMode: 'managers', dataEditorMode: 'off', dataAgentAccess: 'read',
        controllerMachineId: 'controller', runtimeTargetLinkId: 'link', capabilities: { role: 'manager', read: true, editData: false,
          deploy: true, manage: true, manageBindings: true, manageTargets: true, delete: true } } };
      if (actionId === 'deployments.domains.list') return { ok: true, environmentId, revision: 1, nextCursor: null,
        domains: ['shop', 'blog'].map(id => ({ ...row, id, environmentId, targetLinkId: 'link', state: 'active' as const })) };
      seen.push('ran');
      return { ok: false, error: 'The fixture ends here', errorCode: 'deployment_unavailable' };
    },
  });
  const services = createProductionPluginInvocationServiceOwners({
    actionExecutor,
    invokeContributedAction: async () => { throw new Error('Unexpected contributed step'); },
  });
  const runtime = createExternalActionRuntime('global', 'acme.persons-press', undefined, undefined, undefined, undefined, services, 'safe', undefined,
    { surfaces: ['ui', 'cli', 'agent'], placementBindings: [], run: async (_input, context) => {
      await context.services.actions.execute(step.id, step.input);
      return {};
    } });
  const context = { surface, authority, actionCaller: { kind: 'host' }, serverId: 'home',
    runtimeAccountId: 'account', actionRequestId: 'persons-request' } as const;
  try {
    if (by === 'itself') {
      const result = await actionExecutor.execute(step.id, step.input, { ...context, actionsSettings: settings });
      // The App puts this question on screen.
      if (!result.ok && result.errorCode === 'action_interactive_review_required') seen.push('asked');
      return seen;
    }
    const result = await executeContributedAction({ runtimeRegistry: runtime, actionId: 'acme.persons-press/inspect', input: {},
      context: { surface, invocationSurface: surface }, approvalContext: context, actionsSettings: settings });
    return seen.length ? seen : [JSON.stringify(result)];
  } finally { await services.dispose(); }
}
