import { expect, it, onTestFinished, vi } from 'vitest';
import { createDeploymentSocketHome } from '../../../../server/sources/testkit/deploymentSocketHome.testkit.mjs';
import { db } from '../../../../server/sources/storage/db';
import { createMachineContentCodec } from '@/api/machine/machineStoredContent';
import { reloadConfiguration } from '@/configuration';
import * as installationStore from '@/daemon/identity/store';
import { createS0DeploymentDaemonIngress, installationBoundary, readS0Installation } from '@/deployments/deploymentDaemonIngress.composed.testkit';
import { readMachineSecretGrantTestSeedForIdentity } from '@/deployments/secrets/machineSecretGrant.testkit';
import { createTempDir, removeTempDir } from '@/testkit/fs/tempDir';
import { acquireEnrollmentJourneyGuest } from './enrollmentJourney.testkit';

it.each([
    { title: 'ends both encrypted attempts when the installer is missing', installerMissing: true },
    { title: 'keeps the encrypted creation when the provisioner cannot confirm its outcome', installerMissing: false },
])('$title', async ({ installerMissing }) => {
    const directory = await createTempDir('managed-acquire-payload-refusal-');
    onTestFinished(async () => { vi.restoreAllMocks(); vi.unstubAllEnvs(); reloadConfiguration(); await removeTempDir(directory); });
    vi.stubEnv('HAPPIER_HOME_DIR', directory);
    vi.stubEnv('HAPPIER_ACCOUNT_SETTINGS_MODE', 'never');
    reloadConfiguration();
    const home = await createDeploymentSocketHome({ encryptionMode: 'e2ee',
        dbProvider: process.env.HAPPIER_DB_PROVIDER === 'postgres' ? 'postgres' : 'sqlite',
        prepareMachineContent: (key, metadata) => createMachineContentCodec({ encryptionMode: 'e2ee', encryptionKey: key,
            encryptionVariant: 'dataKey' }).encodeStored(metadata) });
    onTestFinished(() => home.close());
    vi.spyOn(installationStore, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity);
    vi.spyOn(installationStore, 'readInstallationIdentityIfExistsSync').mockImplementation(
        () => installationBoundary.getStore() ?? readS0Installation(home));

    const recovery = { reference: 'native-create', reason: 'native_acquisition_unconfirmed' };
    const execute = vi.fn(async () => ({ kind: 'unknown', recovery }));
    const startGuest = vi.fn(async () => { throw new Error('An unconfirmed creation cannot enroll a guest'); });
    let refusals = 0;
    await expect(acquireEnrollmentJourneyGuest(home, {
        confirmWholeOperation: true,
        acquireInput: { enrollmentIdentity: { kind: 'existingUser', role: 'personal' }, selection: {
            kind: 'one-off', homeId: home.serverId, controller: { machineId: home.machineId, installationId: home.installationId },
            launch: { provider: { pluginId: 'examples.machine-provisioner', localId: 'guest' }, schemaVersion: 1,
                name: 'Local guest', choices: { name: 'local' } }, retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false } },
        native: { publicAuthor: true, ...(installerMissing ? { payloadRoot: null } : {}), execute },
        startController: managedMachineAction => createS0DeploymentDaemonIngress({ home, managedMachineAction }),
        startGuest,
        ...(installerMissing ? { onAcquisitionRefusal: async (failure, retry) => {
            expect(failure.errorCode).toBe('guest_payload_missing');
            refusals++;
            expect(await retry()).toMatchObject({ ok: false, errorCode: 'guest_payload_missing' });
            refusals++;
        } } : {}),
    })).rejects.toThrow(installerMissing ? 'guest_payload_missing' : 'native_acquisition_unconfirmed');
    expect(startGuest).not.toHaveBeenCalled();
    const rows = await db.managedMachine.findMany({ where: { controllerMachineId: home.machineId } });
    if (installerMissing) {
        expect(refusals).toBe(2);
        expect(execute).not.toHaveBeenCalled();
        expect(rows.filter(row => row.creationState === 'active' && row.allocation !== 'confirmed-absent')
            .map(row => row.allocation)).toEqual([]);
    } else {
        expect(rows).toMatchObject([{ creationState: 'active', allocation: 'may-exist', recovery }]);
    }
});
