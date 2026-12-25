import '../../../../ui/sources/dev/vitestSetup';
import { encodeBase64 } from '@happier-dev/protocol';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, onTestFinished, vi } from 'vitest';
import { createDeploymentSocketHome } from '../../../../server/sources/testkit/deploymentSocketHome.testkit.mjs';
import { db } from '../../../../server/sources/storage/db';
import { auth } from '../../../../server/sources/app/auth/auth';
import { inTx } from '../../../../server/sources/storage/inTx';
import { decodeStoredText } from '../../../../server/sources/storage/storedContent';
import { sealMachineRecipientEnvelopeFixture, setEligibleMachineAccessGrantInTx } from '../../../../server/sources/testkit/machineAccessGrant.testkit';
import { createEnrolledE2eeFixtureAccount } from '../../../../server/sources/testkit/accountEncryption';
import { commitMachineRecipientKeyEnvelopesInTx, readMachineRecipientCensusInTx } from '../../../../server/sources/app/machines/machineAccess';
import { createMachineContentCodec } from '@/api/machine/machineStoredContent';
import { reloadConfiguration } from '@/configuration';
import { createTempDir, removeTempDir } from '@/testkit/fs/tempDir';
import * as installationStore from '@/daemon/identity/store';
import { createS0DeploymentDaemonIngress, installationBoundary, readS0Installation } from '@/deployments/deploymentDaemonIngress.composed.testkit';
import { dispatchOriginalAccountAction } from '@/api/externalActionExecutionAuthorization';
import { decodeStoredCredentials, encodeStoredCredentials } from '@/persistence';
import { computeActionInputApprovalDigestV1 } from '@happier-dev/protocol/actions/decisionAuthority';
import { ActionIdSchema } from '@happier-dev/protocol/actions/actionIds';
import { randomUUID } from 'node:crypto';
import { createMemberInstallJourney } from './memberInstallJourney.agentInstall.composed.testkit';
import { acquireEnrollmentJourneyGuest, createEnrollmentJourneyIsolationReadinessSystem } from './enrollmentJourney.testkit';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { readMachineRolesV1 } from '@happier-dev/protocol/machines/roles/machineRolesV1';

import { installApprovalCommonModuleMocks } from '../../../../ui/sources/components/approvals/approvalsTestHelpers';
import { TokenStorage } from '../../../../ui/sources/auth/storage/tokenStorage';
import { upsertServerProfile, setServerProfileIdentityForUrl } from '../../../../ui/sources/sync/domains/server/serverProfiles';
import { createDefaultActionExecutor } from '../../../../ui/sources/sync/ops/actions/defaultActionExecutor';
import { readMachineSecretGrantTestSeedForIdentity } from '@/deployments/secrets/machineSecretGrant.testkit';

installApprovalCommonModuleMocks();
const readiness = createEnrollmentJourneyIsolationReadinessSystem(999);

export async function runMemberInstallJourney(): Promise<void> {
    const directory = await createTempDir('composed-member-install-');
    onTestFinished(async () => { vi.restoreAllMocks(); vi.unstubAllEnvs(); reloadConfiguration(); await removeTempDir(directory); });
    vi.stubEnv('HAPPIER_HOME_DIR', directory);
    vi.stubEnv('HAPPIER_ACCOUNT_SETTINGS_MODE', 'never');
    reloadConfiguration();
    const plugin = await createAdmittedPluginRuntimeFixture({ happyHomeDir: directory,
        controller: pluginReloadController, runtimeOptions: { pluginIds: ['happier.agent.claude'] } });
    onTestFinished(() => plugin.dispose());
    const home = await createDeploymentSocketHome({ encryptionMode: 'e2ee',
        prepareMachineContent: (key, metadata) => createMachineContentCodec({ encryptionMode: 'e2ee', encryptionKey: key,
            encryptionVariant: 'dataKey' }).encodeStored(metadata) });
    onTestFinished(() => home.close());
    vi.spyOn(installationStore, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity);
    vi.spyOn(installationStore, 'readInstallationIdentityIfExistsSync').mockImplementation(
        () => installationBoundary.getStore() ?? readS0Installation(home));
    const member = await createEnrolledE2eeFixtureAccount();
    const token = await auth.createToken(member.id, undefined, { signIn: 'new', kind: 'account', authority: 'present_user',
        authenticationEvidence: [{ kind: 'home_method', methodId: 'key_challenge' }] });
    let controller: Awaited<ReturnType<typeof createS0DeploymentDaemonIngress>> | undefined;
    let receiver: Awaited<ReturnType<typeof createS0DeploymentDaemonIngress>> | undefined;
    let memberJourney: Awaited<ReturnType<typeof createMemberInstallJourney>> | undefined;
    const guest = await acquireEnrollmentJourneyGuest(home, {
        confirmWholeOperation: true,
        startController: async managedMachineAction => {
            controller = await createS0DeploymentDaemonIngress({ home, managedMachineAction });
            onTestFinished(() => controller!.close());
            return controller;
        },
        startGuest: async (guest, nativeBoundary) => {
            const workspace = join(directory, 'workspace');
            await mkdir(workspace);
            memberJourney = await createMemberInstallJourney({ home: guest, memberAccountId: member.id });
            onTestFinished(() => memberJourney!.close());
            receiver = await createS0DeploymentDaemonIngress({ home: guest, nativeBoundary, installRolesReceiver: true,
                operationProtocolCapabilities: { requesterExecutionIsolation: { protocolVersions: [1] } },
                isolationWorkspace: { rootId: 'member-journey', path: workspace }, isolationReadinessSystem: readiness, configureRpc: memberJourney.register });
            onTestFinished(() => receiver!.close());
        },
    });
    const records = await db.managedMachine.findMany({ where: { controllerMachineId: home.machineId } });
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({ enrolledMachineId: guest.machineId, allocation: 'bound' });
    const operations = controller!.actionOperations.store.list({ accountId: home.accountId, machineId: home.machineId }).items
        .filter(operation => operation.actionId === 'machines.managed.acquire');
    expect(operations).toHaveLength(1);
    expect(operations[0]).toMatchObject({ state: 'succeeded' });
    expect(receiver!.readIsolation()).toMatchObject({ enabled: true, memberProvisioning: 'linuxUsersV1', status: { kind: 'effective' } });
    if (!guest.machineEncryptionKey) throw new Error('Missing enrolled guest content key');
    const storedGuest = await db.machine.findUniqueOrThrow({ where: { id: guest.machineId } });
    const guestMetadata = createMachineContentCodec({ encryptionMode: 'e2ee', encryptionKey: guest.machineEncryptionKey,
        encryptionVariant: 'dataKey' }).decodeStored(decodeStoredText(storedGuest.metadata, storedGuest.metadataBytes));
    expect(readMachineRolesV1(guestMetadata)).toMatchObject({ status: 'ready',
        source: 'stored', policy: { active: ['deployments', 'sessions'] } });
    // Sharing uses the owning grant and envelope writers, never a fabricated
    // machineAdmission or signed authorization supplied by the fixture.
    expect(await inTx(tx => setEligibleMachineAccessGrantInTx(tx, { actorAccountId: home.accountId,
        machineId: guest.machineId, principal: { kind: 'account', accountId: member.id }, level: 'view' }))).toMatchObject({ kind: 'saved' });
    const census = await inTx(tx => readMachineRecipientCensusInTx(tx, { actorAccountId: home.accountId, machineId: guest.machineId }));
    if ('kind' in census || !guest.machineEncryptionKey) throw new Error('Missing enrolled guest share census');
    const memberEnvelope = await sealMachineRecipientEnvelopeFixture(member.id, guest.machineEncryptionKey);
    expect(await inTx(tx => commitMachineRecipientKeyEnvelopesInTx(tx, {
        actorAccountId: home.accountId, machineId: guest.machineId,
        expectedMachineOwnerEnvelopeFingerprint: census.machineOwnerEnvelopeFingerprint!, expectedCallerDataEncryptionKey: census.callerDataEncryptionKey!,
        expectedMetadataVersion: census.content.metadataVersion, expectedDaemonStateVersion: census.content.daemonStateVersion,
        recipientKeyEnvelopes: [memberEnvelope],
    }))).toMatchObject({ appliedRecipientAccountIds: [member.id] });
    const credentials = decodeStoredCredentials(encodeStoredCredentials({ token,
        encryption: member.cliEncryption }));
    if (!credentials) throw new Error('Missing member credential');
    const profile = await upsertServerProfile({ serverUrl: home.baseUrl });
    await setServerProfileIdentityForUrl(home.baseUrl, home.serverId);
    // Device credential storage is the boundary; UI capture, codec, HTTP, Home
    // admission, daemon dispatch and job ownership all stay real.
    vi.spyOn(TokenStorage, 'getCredentialsForServerUrl').mockResolvedValue({ token,
        encryption: { machineKey: encodeBase64(member.cliEncryption.machineKey), publicKey: encodeBase64(member.cliEncryption.publicKey),
            contentRoot: encodeBase64(member.cliEncryption.contentRoot) } });
    const executor = createDefaultActionExecutor();
    await memberJourney!.run(async (rawActionId, input) => {
        const actionId = ActionIdSchema.parse(rawActionId);
        const requestId = randomUUID();
        const target = { kind: 'machine' as const, machineId: guest.machineId };
        if (actionId === 'machines.agents.install.cancel' || actionId === 'machines.agents.install.status') {
            // Match the mounted browser entry: no manufactured confirmation,
            // invocation stamp, receipt or admission. The UI owner must emit it.
            return executor.execute(actionId, input, { serverId: profile.id,
                expectedAccountId: member.id, surface: 'ui', authority: 'present_user', actionRequestId: requestId });
        }
        return dispatchOriginalAccountAction({ actionId, input, requestId, target, credentials,
            serverHttpBaseUrl: home.baseUrl, serverIdentityId: home.serverId,
            invocation: { surface: 'ui', authority: 'present_user', caller: { kind: 'host' },
                presentUserConfirmation: { actionId, requestId, accountId: member.id, serverId: home.serverId, target,
                    inputDigest: computeActionInputApprovalDigestV1(actionId, input) } } });
    });
}
