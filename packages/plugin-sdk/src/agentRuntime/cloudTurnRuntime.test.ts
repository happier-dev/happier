import { expect, it } from 'vitest';

import { createCloudTurnRuntime } from './cloudTurnRuntime.js';
import type { AgentSessionConfigurationSnapshot, AgentSessionConfigurationUpdate, AgentSessionRuntime, AgentSessionSendRequest } from './session.js';

const openedConfiguration = {
  permissionIntent: { value: 'default', updatedAtMs: 1 },
  mode: { value: null, updatedAtMs: 1 },
  model: { value: 'model', updatedAtMs: 1 },
  options: { first: { value: true, updatedAtMs: 1 }, second: { value: 2, updatedAtMs: 1 } },
  allowedTools: ['tool'],
  nativeSandbox: 'on',
} as const satisfies AgentSessionConfigurationSnapshot;

const unchangedConfiguration = {
  permissionIntent: { value: null, updatedAtMs: 2 },
  workspaceWrites: 'allow',
  mode: { value: null, updatedAtMs: 2 },
  model: { value: 'model', updatedAtMs: 2, selectionSource: 'inherited' },
  options: { second: { value: 2, updatedAtMs: 2 }, first: { value: true, updatedAtMs: 2 }, absent: { value: null, updatedAtMs: 2 } },
  allowedTools: ['tool'],
  nativeSandbox: 'on',
} as const satisfies AgentSessionConfigurationUpdate;

function openCloudConfiguration(configuration?: AgentSessionConfigurationSnapshot): Pick<AgentSessionRuntime, 'dispose' | 'updateConfiguration'> {
  const { signal } = new AbortController();
  return createCloudTurnRuntime({ kind: 'create', sessionId: 'session', cwd: '/fixture', configuration }, signal).runtime;
}

it('acknowledges the saved values without changing the open configuration after either decision', async () => {
  const runtime = openCloudConfiguration(openedConfiguration);
  const changedOption = { ...unchangedConfiguration, options: { ...unchangedConfiguration.options, first: { value: false, updatedAtMs: 3 } } };
  const accepted = { status: 'applied', changed: [] };
  await expect(runtime.updateConfiguration?.(unchangedConfiguration)).resolves.toEqual(accepted);
  await expect(runtime.updateConfiguration?.(changedOption)).resolves.toMatchObject({
    status: 'unsupported', diagnostic: { code: 'cloud_configuration_unsupported' },
  });
  await expect(runtime.updateConfiguration?.(unchangedConfiguration)).resolves.toEqual(accepted);
  await expect(runtime.updateConfiguration?.(changedOption)).resolves.toMatchObject({ status: 'unsupported' });
});

const policyChanges = [
  { workspaceWrites: 'deny' },
  { unlistedTools: 'ask' },
  { unlistedTools: 'deny' },
  { allowedTools: [] },
  { nativeSandbox: 'off' },
  { permissionIntent: { value: 'yolo', updatedAtMs: 2 } },
  { providerBinding: { connectionId: 'connection', upstream: { protocol: 'openai-chat', normalizedUrl: 'https://example.test', credential: 'none' },
    model: { id: 'model', name: 'Model' }, materialization: { v: 1, kind: 'spawnEnv' } } },
  { mcpToolPolicy: { fixture: { unlisted: 'deny', tools: {} } } },
] as const satisfies ReadonlyArray<Partial<AgentSessionConfigurationUpdate>>;

it('refuses each fixed policy or grant change with the shared policy diagnostic', async () => {
  const runtime = openCloudConfiguration(openedConfiguration);
  for (const change of policyChanges) {
    const result = await runtime.updateConfiguration?.({ ...unchangedConfiguration, ...change });
    expect(result, Object.keys(change).join(', ')).toMatchObject({
      status: 'unsupported', diagnostic: { code: 'cloud_permission_policy_unsupported' },
    });
  }
});

it('refuses an actual mode, model or model provenance change and updates with an unavailable open baseline', async () => {
  const runtime = openCloudConfiguration(openedConfiguration);
  for (const change of [
    { mode: { value: 'other', updatedAtMs: 2 } },
    { model: { value: 'other', updatedAtMs: 2 } },
    { model: { value: 'model', updatedAtMs: 2, selectionSource: 'explicit' as const } },
  ]) {
    await expect(runtime.updateConfiguration?.({ ...unchangedConfiguration, ...change })).resolves.toMatchObject({
      status: 'unsupported', diagnostic: { code: 'cloud_configuration_unsupported' },
    });
  }
  await expect(openCloudConfiguration().updateConfiguration?.(unchangedConfiguration)).resolves.toMatchObject({
    status: 'unsupported', diagnostic: { code: 'cloud_configuration_unsupported' },
  });
});

it('admits only original Default with a verified owner and a compatible Cloud policy', () => {
  const { signal } = new AbortController();
  const open = { kind: 'create', sessionId: 'session', cwd: '/fixture', configuration: openedConfiguration } as const;
  const originalDefault = { ...open, originalStartRequestedDefault: true } as const;
  const scope = createCloudTurnRuntime(originalDefault, signal);
  const withoutStartProof = createCloudTurnRuntime(open, signal);
  const machineLimited = createCloudTurnRuntime({ ...originalDefault, machineAllowedPermissionIntents: ['default'] }, signal);
  const unverified = {
    inputIds: ['pending'], input: { text: 'Proceed' }, delivery: { kind: 'newTurn', turnId: 'turn' },
    causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'default' },
  } satisfies AgentSessionSendRequest;
  const input = { ...unverified, verifiedPresentOwner: true } satisfies AgentSessionSendRequest;
  const invalidInput = { code: 'invalid_fixture_input', message: 'Invalid input', severity: 'error' } as const;
  try {
    expect(scope.readTurnRefusal(input, signal, invalidInput)).toBeUndefined();
    expect(scope.readTurnRefusal(unverified, signal, invalidInput))
      .toMatchObject({ code: 'cloud_permission_policy_unsupported' });
    expect(withoutStartProof.readTurnRefusal(input, signal, invalidInput))
      .toMatchObject({ code: 'cloud_permission_policy_unsupported' });
    for (const [cloud, authority] of [
      [scope, { ...input.causalPermissionAuthority, admittedPermissionCeiling: 'read-only' }],
      [scope, { ...input.causalPermissionAuthority, sourceAuthority: { kind: 'mediatedExternal',
        mediatorPluginId: 'fixture.mediator', sourceRef: 'source', sourceRevisionOrEpoch: '1',
        admittedPermissionCeiling: 'default', remoteApprovalMaxScope: 'off' } }],
      [machineLimited, input.causalPermissionAuthority],
    ] as const) {
      expect(cloud.readTurnRefusal({ ...input, causalPermissionAuthority: authority }, signal, invalidInput))
        .toMatchObject({ code: 'cloud_permission_policy_unsupported' });
    }
  } finally {
    scope.runtime.dispose();
    withoutStartProof.runtime.dispose();
    machineLimited.runtime.dispose();
  }
});
