// Real committed Agent/Provider and native Home/control boundary fixture.
import { createAttachedManagedRunFixture } from './startDaemonSessionControlRuntime.accountManagedRun.testkit';
import { expect, it, vi } from 'vitest';
import axios from 'axios';
import { ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1, AccountEncryptionCurrentnessResponseSchema } from '@happier-dev/protocol/account/encryptionMode';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { logger } from '@/ui/logger';
import { ProviderConnectionIdSchema } from '@happier-dev/protocol';
import { adoptTrackedSessionRunnerIdentity } from '@/daemon/sessions/sessionReportCorrelation';


it('carries the managed gateway execution-origin refusal in the typed response and file diagnostics', async () => {
  const log = vi.spyOn(logger, 'warnLocalFile');
  const fixture = await createAttachedManagedRunFixture({ browserStartup: {
    resolveCurrentMachineExecutionOriginContext: async () => null,
  } });
  const homeUrl = 'https://home.test';
  const home = vi.spyOn(axios, 'get').mockImplementation(async (url: string, config) => {
    if (url !== homeUrl + ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1
      || config?.headers?.Authorization !== `Bearer ${fixture.credentials.token}`) {
      throw new Error('Unexpected installed Account Home request');
    }
    return { status: 200, data: AccountEncryptionCurrentnessResponseSchema.parse({
      mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1,
      recipientEnvelopeReadiness: { status: 'unavailable', reason: 'plain_account' },
    }) };
  });
  try {
    adoptTrackedSessionRunnerIdentity(fixture.tracked, fixture.context.runner);
    fixture.tracked.runnerAgentSourceCustodyV1 = fixture.context.retainedAgent.sourceCustody;
    const retainedOptions = fixture.tracked.spawnOptions;
    if (!retainedOptions) throw new Error('The attached Session has no spawn options');
    fixture.tracked.spawnOptions = { ...retainedOptions,
      modelSelection: { v: 1, updatedAt: 1, ref: { agentTargetKey: fixture.fixture.agentTargetKey,
        providerConnectionId: ProviderConnectionIdSchema.parse('run-gateway'), modelId: 'example' } },
      providerBindingMetadataV1: fixture.authorization.sessionBindingMetadata };
    fixture.tracked.runnerAgentInvocationContext = { ...fixture.context.invocationContext, providerBindingActive: true };
    const response = await runWithServerHttpBaseUrl(homeUrl, () =>
      fixture.dispatch({ kind: 'plugin_services.prepare_v1', requestId: 'missing-origin', invocationId: 'missing-origin' }));
    const code = 'plugin_services_managed_provider_authority_unavailable';
    expect(response).toMatchObject({ ok: false, error: {
      code,
      failureCause: { errorCode: code, phase: 'plugin_services.managed_provider.gateway_execution_identity.execution_origin' },
    } });
    const diagnostics = log.mock.calls.map(([line]) => JSON.parse(String(line)))
      .filter(row => row.kind === 'runner_plugin_services_prepare_refused');
    expect(diagnostics).toContainEqual(expect.objectContaining({
      cause: { code: 'plugin_services_managed_provider_authority_unavailable', stage: 'managed_provider' },
      refusalSite: 'gateway_execution_identity',
    }));
  } finally {
    home.mockRestore();
    await fixture.cleanup();
    log.mockRestore();
  }
});

it('prepares Plugin Services for the admitted requester runner while the former runner settles its exit', async () => {
  const fixture = await createAttachedManagedRunFixture({
    issuedRequester: true, requesterAccountId: 'wave-a-requester', retainRetiringRunner: true,
  });
  try {
    expect(fixture.requester?.bootstrap.attribution.accountId).toBe('wave-a-requester');
    adoptTrackedSessionRunnerIdentity(fixture.tracked, fixture.context.runner);
    const requestId = 'replacement-runner-preparation';
    const response = await fixture.dispatch({ kind: 'plugin_services.prepare_v1', requestId, invocationId: requestId });
    expect(response.ok, !response.ok ? response.error.code : undefined).toBe(true);
    expect(response).toMatchObject({ ok: true, result: { kind: 'plugin_services.result_v1', requestId } });
  } finally {
    await fixture.cleanup();
  }
});
