import { installationKeyPairFixture } from '../../../protocol/src/machines/identity/installationRecipientV1.testkit';
import { afterEach, expect, it, vi } from 'vitest';
import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';
import { ManagedMachineV1Schema } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { projectSessionAccessCapabilitiesV1 } from '@happier-dev/protocol/sessions/access/sessionEffectiveAccessV1';
import { withManagedHandoffAuthorizationServerFixture } from '@happier-tests/server-managed-handoff-authorization';
import { projectExternalActionRequesterHttpAuthorization } from '../../../../apps/cli/src/api/externalActionExecutionAuthorization';
import { projectRequesterAccountActionAuthorization } from '../../../../apps/cli/src/daemon/sessionEncryption/requesterAccountActionProjection';
import { createCliActionExecutor } from '../../../../apps/cli/src/session/actions/createCliActionExecutor';
import { createActionSettingsProvider } from '../../../../apps/cli/src/settings/actionsSettingsProvider';
import { createCurrentSessionProjectionRecordFixture } from '../../../../apps/cli/src/testkit/backends/sessionFixtures';

afterEach(() => vi.unstubAllEnvs());

it('commits an admitted handoff to a managed Machine without a signed Machine inventory read', async () => {
  vi.stubEnv('HAPPIER_DB_PROVIDER', 'postgres');
  vi.stubEnv('HANDY_MASTER_SECRET', 'managed-handoff-test-secret');
  vi.stubEnv('AUTH_REQUIRED_LOGIN_PROVIDERS', '');
  const installation = installationKeyPairFixture(new Uint8Array(32).fill(29));
  const actionId = 'session.handoff';
  const requestId = 'managed-handoff-request';
  await withManagedHandoffAuthorizationServerFixture({
    actionId, requestId, installationMlDsa65PublicKey: installation.publicKey,
    createSessionRecord: ({ sessionId, machineId }) => createCurrentSessionProjectionRecordFixture({
      id: sessionId, encryptionMode: 'plain', share: null, metadata: JSON.stringify({ machineId, path: '/repo' }),
      effectiveAccess: { v: 1, level: 'owner', sources: [{ kind: 'owner' }],
        capabilities: projectSessionAccessCapabilitiesV1({ owner: true, grants: [] }) },
    }),
  }, async ({ accountId, homeId, machineId, installationId, sessionId, target, destination, managedId,
    envelope, token, serverHttpBaseUrl, signedReads }) => {
    const actionInput = { sessionId, targetMachineId: destination.machineId, workspaceAction: { kind: 'none' } };
    const credentials = { token, encryption: null };
    const accountAuthorization = await projectRequesterAccountActionAuthorization({
      authorization: envelope, serverIdentityId: homeId,
      bootstrap: { attribution: { serverId: homeId, accountId, machineId, installationId },
        credentials, serverHttpBaseUrl, isCurrent: async () => true },
    });
    if (!accountAuthorization) throw new Error('Requester Account custody must project');
    const authorization = await projectExternalActionRequesterHttpAuthorization({
      authorization: accountAuthorization, serverId: homeId, serverIdentityId: homeId, serverHttpBaseUrl,
      target, installationId, privateKey: installation.secretKey, rootAdmitted: true, resolvedTargetAdmitted: true,
    });
    if (!authorization) throw new Error('Requester HTTP custody must project');

    // Keep host preparation, source enrichment and authorization real. The native
    // source Machine transport supplies the terminal Handoff result.
    const committed = vi.fn(async (_method: string, _request: unknown) => ({
      handoffId: 'moved', status: { handoffId: 'moved', status: 'completed', phase: 'finalizing', recoveryActions: [] },
      workspace: { kind: 'none' },
    }));
    const managedGuest = ManagedMachineV1Schema.parse({ id: managedId, homeId, custodianAccountId: accountId,
      enrolledMachineId: destination.machineId, allocation: 'bound', creationState: 'active', desired: 'start',
      desiredWhen: 'now', intentRevision: 4, retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false,
      launch: { provider: { pluginId: 'custom.compute', localId: 'vm' }, schemaVersion: 1, name: 'Guest', choices: {} },
      resource: { contributionRef: { pluginId: 'custom.compute', localId: 'vm' }, schemaVersion: 1, value: {} },
      controller: { machineId, installationId },
      observation: { availability: 'present', power: 'running', storage: 'retained', observedAt: 1 },
    });
    let reachedManagedWake = false;
    const executor = createCliActionExecutor({
      token: credentials.token, credentials, sessionId, mode: 'plain', ctx: null,
      serverId: homeId, serverIdentityId: homeId, serverHttpBaseUrl,
      externalActionMachineInstallationId: installationId, externalActionMachineRequestPrivateKey: installation.secretKey,
      actionsSettingsProvider: createActionSettingsProvider({ accountSettings: accountSettingsParse({}) }),
      machineActionDirectTargetTransport: { machineId, invoke: committed },
      managedMachineAction: async request => {
        expect(request).toMatchObject({ actionId: 'machines.managed.get', input: { homeId, managedId } });
        reachedManagedWake = true;
        return managedGuest;
      },
    });
    const result = await executor.execute(actionId, actionInput, {
      surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' },
      externalActionExecutionAuthorization: authorization, externalActionTarget: target,
      machineAdmission: { actorAccountId: accountId, custodianAccountId: authorization.binding.custodianAccountId,
        machineId, installationId, role: authorization.binding.admittedMachineRole ?? 'manage', encryptionMode: 'plain' },
      verifyMachineAdmissionCurrent: authorization.requesterHttpProjection?.isCurrent,
      serverId: homeId, serverIdentityId: homeId, actionRequestId: requestId,
      presentUserConfirmation: { actionId },
    });
    const outcome = result.ok ? result : { ok: result.ok, errorCode: result.errorCode };
    expect({ outcome, signedReads, nativeStarts: committed.mock.calls.length }).toMatchObject({
      outcome: { ok: true, result: { handoffId: 'moved', status: { status: 'completed' } } },
      signedReads: [],
      nativeStarts: 1,
    });
    expect(reachedManagedWake).toBe(true);
    expect(committed.mock.calls[0]?.slice(0, 2)).toEqual([RPC_METHODS.DAEMON_SESSION_HANDOFF_START_V3,
      expect.objectContaining({ sessionId, sourceMachineId: machineId, targetMachineId: destination.machineId })]);
  });
});
