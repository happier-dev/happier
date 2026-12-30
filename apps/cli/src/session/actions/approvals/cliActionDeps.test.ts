import { describe, expect, it } from 'vitest';
import { SessionSpawnNewActionInputV2Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/executor/types';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { ApprovalRequestV2Schema, type ApprovalRequestV2 } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { createCliApprovalActionDeps } from './cliActionDeps';

function createDeps() {
  return createCliApprovalActionDeps({}, {
    approvalsStore: null, managedMachineReferences: async () => { throw new Error('unexpected_machine_reference_read'); },
    normalizeStringValue: value => typeof value === 'string' ? value : null,
    pluginInstallApprovalChangeServices: {}, readPackageScriptName: async () => null, readRecord: () => ({}),
    resolvePluginInstallWorkspaceRoot: async () => undefined,
    resolvePluginInstallRegistry: async () => ({ ok: true, registry: null }),
  });
}

/** Home-issued authorization for a Machine-owned spawn; Home alone decides the effective class it stamps. */
function homeAdmittedSpawn(requesterAccountId: string, restrictedTarget: boolean): NonNullable<ActionExecutorContext['externalActionExecutionAuthorization']> {
  return { v: 1, token: 'home-admitted-spawn', binding: {
    accountId: requesterAccountId, custodianAccountId: 'alice', custodianDisplayName: 'Alice', authentication: { kind: 'account', tokenEpoch: 1 },
    accountEncryptionMode: 'plain', serverIdentityId: 'home', machineId: 'alice-machine', installationId: 'installation',
    actionId: 'session.spawn_new', requestId: 'request', target: { kind: 'machine', machineId: 'alice-machine' },
    requestEnvelopeDigest: 'a'.repeat(43), ...(restrictedTarget ? { restrictedTarget: true as const } : {}),
  } };
}

it('creates an inventory Delete Ask from an Agent without a retained Machine census', async () => {
  const input = {
    homeId: 'home', providerInventory: { providerId: 'provider', managedId: 'unrecorded', nativeId: 'native' },
    intent: 'delete', reviewedDependencies: true,
  };
  let stored: ApprovalRequestV2 | undefined;
  const executor = createActionExecutor({
    ...createDeps(),
    approvalsCreate: async ({ request }) => { stored = ApprovalRequestV2Schema.parse(request); return { artifactId: 'inventory-ask' }; },
    managedInventoryDelete: async () => { throw new Error('unexpected_unapproved_delete'); },
  });
  const result = await executor.execute('machines.managed.delete', input, {
    surface: 'agent', authority: 'account_automation', serverId: 'server', serverIdentityId: 'home',
    runtimeAccountId: 'requester', actionRequestId: 'agent-inventory-delete',
    defaultSessionId: 'agent-session', defaultSessionMachineId: 'agent-machine',
    actionCaller: { kind: 'session', sessionId: 'agent-session', starterDepth: 0, turnDepth: 0 },
  });

  expect(result).toEqual({ ok: true, result: { kind: 'approval_request_created', artifactId: 'inventory-ask', actionId: 'machines.managed.delete' } });
  expect(stored).toMatchObject({ status: 'open', actionArgs: input });
});

describe('Daemon-created Session creation Approval preview', () => {
  const input = SessionSpawnNewActionInputV2Schema.parse({ directory: { kind: 'path', path: '/repo' },
    executionTarget: { serverId: 'home', machineId: 'alice-machine' },
    agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } });
  const defaultPreview = { actionId: 'session.spawn_new' as const, actionArgs: input, summary: 'Start Session' };

  it.each([{ restricted: false, effectiveAccessClass: 'full' }, { restricted: true, effectiveAccessClass: 'restricted' }] as const)(
    'names the custodian and Home-stamped $effectiveAccessClass class of a voice-started spawn with no requester Account carrier',
    async ({ restricted, effectiveAccessClass }) => {
      const preview = await createDeps().buildApprovalPreview!({ actionId: 'session.spawn_new', input, defaultPreview,
        context: { surface: 'voice', externalActionExecutionAuthorization: homeAdmittedSpawn('bob', restricted) } });
      expect(preview).toMatchObject({ requesterCredentialDisclosure: {
        disposition: 'ordinary_requester', accountId: 'bob', machineId: 'alice-machine',
        custodian: { accountId: 'alice', displayName: 'Alice' }, effectiveAccessClass,
        fullSignIn: !restricted, hostCanInspectLocalProcess: true,
      } });
    });

  it('adds no requester disclosure to a spawn on the requester\'s own Machine', async () => {
    const preview = await createDeps().buildApprovalPreview!({ actionId: 'session.spawn_new', input, defaultPreview,
      context: { surface: 'voice', externalActionExecutionAuthorization: homeAdmittedSpawn('alice', false) } });
    expect(preview).toEqual(defaultPreview);
  });
});

describe('Session creation approval preview', () => {
  it('accepts authoring intent before placement selects an execution target', async () => {
    const deps = createCliApprovalActionDeps({ requesterSessionBootstrap: {
      attribution: { serverId: 'home', accountId: 'requester', machineId: 'machine', installationId: 'installation' },
      isCurrent: async () => true,
    } }, {
      approvalsStore: null, managedMachineReferences: async () => { throw new Error('unexpected_machine_reference_read'); },
      normalizeStringValue: value => typeof value === 'string' ? value : null,
      pluginInstallApprovalChangeServices: {}, readPackageScriptName: async () => null, readRecord: () => ({}),
      resolvePluginInstallWorkspaceRoot: async () => undefined,
      resolvePluginInstallRegistry: async () => ({ ok: true, registry: null }),
    });
    const input = SessionSpawnNewActionInputV2Schema.parse({ directory: { kind: 'path', path: '/repo' } });
    const preview = { actionId: 'session.spawn_new' as const, actionArgs: input, summary: 'Start Session' };
    await expect(deps.buildApprovalPreview!({ actionId: 'session.spawn_new', input,
      context: { surface: 'cli' }, defaultPreview: preview })).resolves.toEqual(preview);
  });
});
