import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@/dev/testkit/hooks/renderHook';
import { standardCleanup } from '@/dev/testkit';

import { DEPLOYMENT_DEPLOY_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { requireActionSuccess } from '@/sync/ops/actions/actionResult';
import { HappyError } from '@/utils/errors/errors';

import { deploymentPartialRecoveryTab, readDeploymentActionResult, runDeploymentAction, useDeploymentChangePress, useDeploymentPress } from './deploymentActionOutcome';
import { DeploymentTemplateInstantiationPartialV1Schema } from '@happier-dev/protocol/deployments/deploymentTemplateInstantiationV1';
import { readDeploymentRefusalRecoveryV1 } from '@happier-dev/protocol/deployments/deploymentFailureRecoveryV1';

afterEach(standardCleanup);

it('refreshes a successful save while preserving unavailable preview enrollment as a followup', async () => {
  const refreshed = vi.fn();
  const followup = { status: 'unavailable' as const, errorCode: 'credential_unavailable' };
  const hook = await renderHook(() => useDeploymentChangePress(null, refreshed));
  try {
    let saved: boolean | undefined;
    await act(async () => { saved = await hook.getCurrent().press(async () => ({ ok: true, previewEnrollment: followup })); });
    expect(saved).toBe(true);
    expect(refreshed).toHaveBeenCalledTimes(1);
    expect(hook.getCurrent().outcome).toBeNull();
    expect(hook.getCurrent().followup).toEqual(followup);
    await act(async () => { await hook.getCurrent().press(async () => ({ ok: true, previewEnrollment: { status: 'enrolled' } })); });
    expect(hook.getCurrent().followup).toBeNull();
  } finally { await hook.unmount(); }
});

it('keeps the native Domain save and the outside check refusal together', async () => {
  const refreshed = vi.fn();
  const healthCoverage = {
    status: 'unavailable' as const,
    errorCode: 'credential_scope_denied',
    failureCause: { phase: 'deployment.reviewed_child', errorClass: 'Error' as const, errorCode: 'child_mismatch', httpStatus: null },
  };
  const hook = await renderHook(() => useDeploymentChangePress(null, refreshed));
  try {
    await act(async () => {
      expect(await hook.getCurrent().press(async () => ({ ok: true, healthCoverage }))).toBe(true);
    });
    expect(refreshed).toHaveBeenCalledOnce();
    expect(hook.getCurrent().outcome).toBeNull();
    expect(hook.getCurrent().followup).toEqual(healthCoverage);
  } finally { await hook.unmount(); }
});

it('reports nothing when the person answers their own review with Cancel', async () => {
  const declined = async () => { throw new HappyError('approval_canceled', false, { code: 'approval_canceled' }); };
  const settled = vi.fn();
  const hook = await renderHook(() => ({ deploy: useDeploymentPress({ request: vi.fn() }, vi.fn()), change: useDeploymentChangePress(null, settled) }));
  try {
    await act(async () => { await hook.getCurrent().deploy.press(declined); await hook.getCurrent().change.press(declined); });
    expect(hook.getCurrent().deploy).toMatchObject({ running: false, outcome: null });
    expect(hook.getCurrent().change).toMatchObject({ running: false, outcome: null });
    expect(settled).not.toHaveBeenCalled();
  } finally { await hook.unmount(); }
});

it('reports nothing where a person stopped the deploy they pressed; its receipt says it was stopped', async () => {
  const hook = await renderHook(() => useDeploymentPress({ request: vi.fn() }, vi.fn()));
  try {
    await act(async () => { await hook.getCurrent().press(async () => ({ ok: false, error: 'cancelled', deploymentId: 'stopped' })); });
    expect(hook.getCurrent()).toMatchObject({ running: false, outcome: null });
    // Any other failure still reports where they pressed.
    await act(async () => { await hook.getCurrent().press(async () => ({ ok: false, error: 'native_build_failed' })); });
    expect(hook.getCurrent().outcome).toMatchObject({ kind: 'refused', code: 'native_build_failed' });
  } finally { await hook.unmount(); }
});

describe('deployment press outcome', () => {
  it('opens managed data recovery at Overview when the failed link identifies its data role', () => {
    const progress = DeploymentTemplateInstantiationPartialV1Schema.parse({
      kind: 'partial', phase: 'target', errorCode: 'credential_unavailable', savedSecrets: [], environmentId: 'copied', revision: 1,
      continuation: { actionId: 'deployments.targets.link', input: {
        serverId: 'home', environmentId: 'copied', expectedRevision: 1, requestKey: 'link-created-data',
        targetId: 'database', targetKind: 'database', role: 'data', machines: [],
        source: { kind: 'plugin', contribution: { pluginId: 'example.data', localId: 'database' } },
        provider: {
          credentialPrincipal: { kind: 'account', accountId: 'owner',
            purpose: { consumer: { pluginId: 'example.data', localId: 'provision' }, purpose: 'manage' },
            target: { kind: 'account', account: { service: { pluginId: 'example.data', localId: 'account' }, accountId: 'selected' } } },
          providerIdentity: { providerAccountId: 'selected', providerResourceId: 'created', providerEnvironment: 'new' },
          providerEnvironment: { kind: 'native', selection: { branchId: 'new' } },
        },
      } },
    });
    expect(deploymentPartialRecoveryTab(progress)).toBe('overview');
    expect(deploymentPartialRecoveryTab({ ...progress, continuation: undefined })).toBe('settings');
  });

  it('keeps Domain recovery facts for returned and thrown failures outside template creation', async () => {
    const details = { environmentId: 'environment-a', domainId: 'domain-a', step: 'native_execution',
      requiredFact: 'domainIngress', remedy: 'Restore the ingress controller and retry Stop and remove.' };
    const failureCause = { phase: 'deployments.domains.remove', errorClass: 'Error' as const,
      errorCode: 'ECONNREFUSED', httpStatus: null };
    for (const thrown of [false, true]) {
      const outcome = await runDeploymentAction(async () => {
        if (thrown) throw new HappyError('Domain retirement failed', false, {
          code: 'deployment_domain_native_unavailable', details, failureCause,
        });
        return { ok: false, error: 'deployment_domain_native_unavailable', details, failureCause };
      });
      expect(outcome).toMatchObject({ kind: 'refused', code: 'deployment_domain_native_unavailable',
        failure: { errorCode: 'deployment_domain_native_unavailable', details, failureCause } });
    }
  });

  it('keeps a Home request reference when it is the only diagnostic on a deployment refusal', async () => {
    const errorCode = 'deployment_access_denied';
    const requestId = 'deploy-refused-a';
    const outcome = await runDeploymentAction(async () => {
      requireActionSuccess({ ok: false, error: errorCode, errorCode, requestId }, DEPLOYMENT_DEPLOY_ACTION_ID_V1);
      return { ok: true };
    }, DEPLOYMENT_DEPLOY_ACTION_ID_V1);
    expect(outcome).toMatchObject({ kind: 'refused', code: errorCode, failure: { errorCode, requestId } });
  });

  it('keeps the Home answer that an offline Cancel is pending on its accepted receipt', async () => {
    // Home supplies the pending marker when the controller did not answer the press.
    const pending = { ok: true as const, deploymentId: 'native-receipt', cancellation: 'pending_controller' as const };
    await expect(runDeploymentAction(async () => pending)).resolves.toEqual({ kind: 'receipt',
      deploymentId: pending.deploymentId, cancellation: 'pending_controller' });
  });

  it('keeps a cancelled Deploy distinct from refusals across the Action result boundary', async () => {
    // The CLI Action publishes the typed result of its settled cancelled receipt.
    const code = 'cancelled';
    const refusal = { ok: false as const, error: code };
    const returnedCancellation = async () => refusal;
    const thrownCancellation = async () => {
      throw new HappyError(code, false, { code });
    };
    for (const press of [returnedCancellation, thrownCancellation]) {
      await expect(runDeploymentAction(press, DEPLOYMENT_DEPLOY_ACTION_ID_V1)).resolves.toEqual({ kind: 'cancelled' });
      await expect(runDeploymentAction(press)).resolves.toMatchObject({ kind: 'refused', code });
    }
  });

  it('turns a held review into the approval the person still has to open, not a refusal', async () => {
    const held = new HappyError('approval_request_created', false, {
      code: 'approval_request_created',
      details: {
        kind: 'approval_request_created',
        artifactId: 'approval-a',
        actionId: 'deployments.deploy',
      },
    });
    expect(
      await runDeploymentAction(async () => {
        throw held;
      }),
    ).toEqual({ kind: 'approval', artifactId: 'approval-a' });
  });

  it('opens the receipt that is already running instead of reporting a conflict', async () => {
    expect(
      await runDeploymentAction(async () => ({
        ok: false,
        error: 'deployment_in_progress',
        deploymentId: 'running-a',
      })),
    ).toEqual({ kind: 'receipt', deploymentId: 'running-a' });
    expect(
      await runDeploymentAction(async () => ({
        ok: true,
        deploymentId: 'new-a',
      })),
    ).toEqual({ kind: 'receipt', deploymentId: 'new-a' });
    expect(
      await runDeploymentAction(async () => ({ ok: true, kind: 'pending' })),
    ).toEqual({ kind: 'started' });
  });

  it('names the refusals a person answers differently: no access, Machine away, target not supported', async () => {
    expect(
      await runDeploymentAction(async () => ({
        ok: false,
        error: 'deployment_access_denied',
      })),
    ).toMatchObject({ kind: 'refused', reason: 'permission' });
    expect(
      await runDeploymentAction(async () => ({
        ok: false,
        error: 'machine_unavailable',
      })),
    ).toMatchObject({ kind: 'refused', reason: 'machine' });
    expect(
      await runDeploymentAction(async () => {
        throw Object.assign(new Error('unsupported'), { code: 'unsupported' });
      }),
    ).toEqual({ kind: 'refused', reason: 'unsupported', code: 'unsupported' });
    expect(
      await runDeploymentAction(async () => ({
        ok: false,
        error: 'deployment_conflict',
      })),
    ).toEqual({
      kind: 'refused',
      reason: 'other',
      code: 'deployment_conflict',
    });
  });

  it('preserves placement diagnostics from non-ok results into failure.details for recovery', () => {
    const diagnostic = { reason: 'source_machine_access_missing', requiredFact: 'source_machine_use',
      remedy: 'share_machine_with_source_owner' } as const;
    const outcome = readDeploymentActionResult({ ok: false, error: 'machine_unavailable', diagnostic, effectAttempted: false }, 'refused');
    expect(outcome).toMatchObject({ kind: 'refused', reason: 'machine', code: 'machine_unavailable',
      failure: { errorCode: 'machine_unavailable', details: { diagnostic }, effectAttempted: false } });
    if (outcome.kind !== 'refused') throw new Error('Expected refused outcome');
    expect(readDeploymentRefusalRecoveryV1(outcome.code, outcome.failure?.details)).toMatchObject({
      remedy: expect.stringMatching(/share the machine with the team/i),
      nextAction: { kind: 'navigate', destination: 'machines', label: 'Check machines' },
    });
  });
});
