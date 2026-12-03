import { createDeploymentEnvironmentHeaderV1, createDeploymentReceiptHeaderV1 } from '@happier-dev/deployment-protocol/testing/v1';
import { describe, expect, it, vi } from 'vitest';
import { createActionExecutor } from '../actionExecutor.js';
import { normalizeActionsSettingsV1, setActionApprovalOverride, setScopedActionApprovalPreference } from '../actionSettings.js';
import { createDeploymentApprovalScopeResolverV1 } from '../../deployments/deploymentApprovalScopeV1.js';
import type { ActionExecutorDeps } from './types.js';

describe('deployment receipt list Action', () => {
  it('projects header-based recovery without opening retained content', async () => {
    const failed = createDeploymentReceiptHeaderV1({ id: 'failed', state: 'failed' });
    const succeeded = createDeploymentReceiptHeaderV1({ id: 'succeeded' });
    const input = { serverId: 'home', environmentId: failed.environmentId };
    const environment = createDeploymentEnvironmentHeaderV1({ id: input.environmentId, serverId: input.serverId });
    // The Home metadata transport is the boundary. Both callers use the real Action executor.
    const deploymentAction: NonNullable<ActionExecutorDeps['deploymentAction']> = async actionId =>
      actionId === 'deployments.environments.get' ? { ok: true, environment, targetLinks: [] }
        : { ok: true, items: [failed, succeeded], nextCursor: 'next-page' };
    const executor = createActionExecutor({
      deploymentAction,
      resolveEnvironmentApprovalScope: createDeploymentApprovalScopeResolverV1(deploymentAction),
    });
    const ui = await executor.execute('deployments.receipts.list', input, {
      surface: 'ui', authority: 'present_user', serverId: input.serverId,
    });
    const cli = await executor.execute('deployments.receipts.list', input, {
      surface: 'cli', authority: 'present_user', serverId: input.serverId,
    });
    expect(ui).toEqual({ ok: true, result: { ok: true, items: [
      { ...failed, requiredFact: 'deploymentActionResult', remedy: expect.any(String) },
      succeeded,
    ], nextCursor: 'next-page' } });
    expect(cli).toEqual(ui);
  });
});

describe('present-user deployment read approval', () => {
  it('lets the native transport admit a direct build log read when no scoped Ask applies', async () => {
    const environment = createDeploymentEnvironmentHeaderV1();
    const actionId = 'deployments.logs.read';
    const target = { environmentId: environment.id, deploymentId: 'historical-receipt', targetLinkId: 'build-target',
      machineId: 'build-machine', installationId: 'build-installation' };
    const input = { serverId: environment.serverId, ...target, kind: 'build', tail: true };
    const result = { ok: true, ...target, kind: 'build', logs: { kind: 'unavailable', reason: 'secret_redaction_unavailable' } };
    const requests: string[] = [];
    const deploymentAction: NonNullable<ActionExecutorDeps['deploymentAction']> = async id => {
      requests.push(id);
      return id === 'deployments.environments.get' ? { ok: true, environment, targetLinks: [] } : result;
    };
    const executor = createActionExecutor({ deploymentAction, readActionsSettings: () => normalizeActionsSettingsV1({ v: 1 }),
      resolveEnvironmentApprovalScope: createDeploymentApprovalScopeResolverV1(deploymentAction) });
    await expect(executor.execute(actionId, input, { surface: 'ui', authority: 'present_user', serverId: input.serverId }))
      .resolves.toEqual({ ok: true, result });
    expect(requests).toEqual([actionId]);
  });

  it('resolves inherited Ask before reading a native preview build log', async () => {
    const environment = createDeploymentEnvironmentHeaderV1({ purpose: 'preview', previewTemplateEnvironmentId: 'template',
      previewRepositoryId: 'source-app', previewPullRequestId: '17', previewTargetLinkId: 'template-runtime' });
    const actionId = 'deployments.logs.read';
    const input = { serverId: environment.serverId, environmentId: environment.id, deploymentId: 'historical-receipt',
      kind: 'build', targetLinkId: 'build-target', machineId: 'build-machine', installationId: 'build-installation', tail: true };
    const settings = setScopedActionApprovalPreference({ settings: normalizeActionsSettingsV1({ v: 1 }),
      scope: { kind: 'environment', environmentId: 'template' }, actionId, surface: 'ui', mode: 'required' });
    const requests: string[] = [];
    const deploymentAction: NonNullable<ActionExecutorDeps['deploymentAction']> = async id => {
      requests.push(id);
      if (id !== 'deployments.environments.get') throw new Error('Review must settle before the log read');
      return { ok: true, environment, targetLinks: [] };
    };
    const reviews: unknown[] = [];
    const executor = createActionExecutor({ deploymentAction, readActionsSettings: () => settings,
      resolveEnvironmentApprovalScope: createDeploymentApprovalScopeResolverV1(deploymentAction),
      presentUserActionConfirmation: async review => {
        reviews.push({ actionId: review.actionId, input: review.input });
        return false;
      },
    });
    await expect(executor.execute(actionId, input, { surface: 'ui', authority: 'present_user', serverId: input.serverId }))
      .resolves.toMatchObject({ ok: false, errorCode: 'approval_canceled' });
    expect(reviews).toEqual([{ actionId, input }]);
    expect(requests).toEqual(['deployments.environments.get']);
  });

  it.each([
    { scope: 'Account', nativeConfirmation: true },
    { scope: 'Account', nativeConfirmation: false },
    { scope: 'Environment', nativeConfirmation: true },
    { scope: 'Preview template', nativeConfirmation: true },
  ])('honors an explicit $scope Ask before listing Domains (native confirmation: $nativeConfirmation)', async ({ scope: selectedScope, nativeConfirmation }) => {
    const environment = selectedScope === 'Preview template'
      ? createDeploymentEnvironmentHeaderV1({ purpose: 'preview', previewTemplateEnvironmentId: 'template',
        previewRepositoryId: 'source-app', previewPullRequestId: '17', previewTargetLinkId: 'template-runtime' })
      : createDeploymentEnvironmentHeaderV1();
    const scope = { kind: 'environment' as const,
      environmentId: environment.previewTemplateEnvironmentId ?? environment.id };
    const actionId = 'deployments.domains.list';
    const input = { serverId: environment.serverId, environmentId: environment.id };
    const baseSettings = normalizeActionsSettingsV1({ v: 1 });
    const settings = selectedScope === 'Account'
      ? setActionApprovalOverride({ settings: baseSettings, actionId, surface: 'ui', approvalRequired: true })
      : setScopedActionApprovalPreference({ settings: baseSettings, scope, actionId, surface: 'ui', mode: 'required' });
    const requests: string[] = [];
    const deploymentAction: NonNullable<ActionExecutorDeps['deploymentAction']> = async id => {
      requests.push(id);
      return id === 'deployments.environments.get' ? { ok: true, environment, targetLinks: [] }
        : { ok: true, environmentId: environment.id, revision: environment.revision, domains: [], nextCursor: null };
    };
    const reviewed: unknown[] = [];
    const approvalsCreate = vi.fn<NonNullable<ActionExecutorDeps['approvalsCreate']>>();
    const executor = createActionExecutor({
      deploymentAction, readActionsSettings: () => settings, approvalsCreate,
      resolveEnvironmentApprovalScope: createDeploymentApprovalScopeResolverV1(deploymentAction),
      ...(nativeConfirmation ? { presentUserActionConfirmation: async ({ actionId, input }) => {
        reviewed.push({ actionId, input });
        return false;
      } } : {}),
    });
    const result = await executor.execute(actionId, input, { surface: 'ui', authority: 'present_user', serverId: input.serverId });
    expect(result).toMatchObject(nativeConfirmation ? { ok: false, errorCode: 'approval_canceled' }
      : { ok: false, errorCode: 'action_interactive_review_required', details: { review: { actionArgs: input } } });
    expect(reviewed).toEqual(nativeConfirmation ? [{ actionId, input }] : []);
    expect(approvalsCreate).not.toHaveBeenCalled();
    expect(requests).toEqual(['deployments.environments.get']);
  });
});

describe('plugin composer deployment reads', () => {
  it('uses the admitted plain Environment GET and still reads Receipt investigation', async () => {
    const environment = createDeploymentEnvironmentHeaderV1();
    const deployment = createDeploymentReceiptHeaderV1({ environmentId: environment.id });
    const address = { serverId: environment.serverId, environmentId: environment.id };
    const context = { surface: 'plugin', actionCaller: { kind: 'plugin', pluginId: 'happier.triage',
      contributionLocalId: 'surface' }, serverId: environment.serverId } as const;
    const requests: string[] = [];
    let current = environment;
    const receipt = { ok: true as const, deployment };
    const deploymentAction: NonNullable<ActionExecutorDeps['deploymentAction']> = async (id, input) => {
      if (id === 'deployments.environments.get') {
        requests.push('environment');
        return { ok: true, environment: current, targetLinks: [] };
      }
      requests.push('projection' in input ? 'investigation' : 'receipt');
      return receipt;
    };
    const executor = createActionExecutor({
      deploymentAction,
      resolveEnvironmentApprovalScope: createDeploymentApprovalScopeResolverV1(deploymentAction, undefined, () => {}),
    });
    await expect(executor.execute('deployments.receipts.get', { ...address, deploymentId: deployment.id,
      projection: 'investigation' }, context)).resolves.toEqual({ ok: true, result: receipt });
    await expect(executor.execute('deployments.environments.get', address, context))
      .resolves.toEqual({ ok: true, result: { ok: true, environment, targetLinks: [] } });
    expect(requests).toEqual(['receipt', 'environment', 'investigation', 'environment']);

    const prepared = await executor.prepare('deployments.environments.get', address, context);
    if (prepared.kind !== 'ready') throw new Error('Expected prepared Environment read');
    current = { ...environment, revision: environment.revision + 1 };
    await expect(prepared.invocation.run())
      .resolves.toEqual({ ok: true, result: { ok: true, environment: current, targetLinks: [] } });
    expect(requests.slice(4)).toEqual(['environment', 'environment']);
  });


  it('reads the current Environment after an explicit Ask settles', async () => {
    const environment = createDeploymentEnvironmentHeaderV1();
    const actionId = 'deployments.environments.get';
    const address = { serverId: environment.serverId, environmentId: environment.id };
    let current = environment;
    const revisions: number[] = [];
    const deploymentAction: NonNullable<ActionExecutorDeps['deploymentAction']> = async () => {
      revisions.push(current.revision);
      return { ok: true, environment: current, targetLinks: [] };
    };
    const settings = setScopedActionApprovalPreference({ settings: normalizeActionsSettingsV1({ v: 1 }),
      scope: { kind: 'environment', environmentId: environment.id }, actionId, surface: 'ui', mode: 'required' });
    const executor = createActionExecutor({
      deploymentAction, readActionsSettings: () => settings,
      resolveEnvironmentApprovalScope: createDeploymentApprovalScopeResolverV1(deploymentAction, undefined, () => {}),
      presentUserActionConfirmation: async () => {
        current = { ...environment, revision: environment.revision + 1 };
        return true;
      },
    });
    await expect(executor.execute(actionId, address, { surface: 'ui', authority: 'present_user', serverId: environment.serverId }))
      .resolves.toEqual({ ok: true, result: { ok: true, environment: { ...environment, revision: environment.revision + 1 }, targetLinks: [] } });
    expect(revisions).toEqual([environment.revision, environment.revision + 1]);
  });
});
