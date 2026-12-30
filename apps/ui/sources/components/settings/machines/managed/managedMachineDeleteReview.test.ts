import { describe, expect, it, vi } from 'vitest';
import type { ManagedMachineV1 } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import type { MachineReferenceCensusV1 } from '@happier-dev/protocol/machines/machineReferenceCensusV1';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createManagedMachineSelectionDraft } from '@/sync/domains/state/newSessionManagedMachineDraft';
import { storage } from '@/sync/domains/state/storage';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);
const { t } = await import('@/text');
const { Modal } = await import('@/modal');
const { confirmManagedMachineDeleteReview } = await import('./managedMachineDeleteReview');

const homeId = 'home';
const controller = { machineId: 'controller', installationId: 'installation' };
const launch = { provider: { pluginId: 'machine.example', localId: 'box' }, schemaVersion: 1, name: 'Box', choices: {} };
const base = { launch, controller, retention: { kind: 'until-delete' as const }, wakeOnAcceptedMessage: false };
const made = { ...base, id: 'made', homeId, custodianAccountId: 'person', allocation: 'bound', creationState: 'active', desired: 'start', desiredWhen: 'now',
    intentRevision: 1, resource: { contributionRef: launch.provider, schemaVersion: 1, value: { id: 'native' } } } satisfies ManagedMachineV1;

async function question(facts: Readonly<{ deleteKeepsWorkspace?: boolean }>, machine: ManagedMachineV1, references: MachineReferenceCensusV1['references'] = []) {
    storage.setState({ machineListByServerId: { [homeId]: [createMachineFixture({ id: controller.machineId, metadata: {
        host: 'studio-host', platform: 'linux', happyCliVersion: '1', happyHomeDir: '/h', homeDir: '/h', displayName: 'Studio' } })] } });
    const draft = createManagedMachineSelectionDraft({ selection: { kind: 'preset', homeId, id: 'preset', revision: 1 },
        receipt: { ...base, optionStatus: 'current', prerequisites: [], billing: { location: 'local', stoppedBilling: 'not-billed' },
            retentionCapabilities: { supportedIntents: ['delete'], ...facts } } });
    vi.mocked(Modal.confirm).mockClear().mockResolvedValue(true);
    await confirmManagedMachineDeleteReview(draft, { serverId: homeId, accountId: 'person' },
        { homeId, machineId: null, coverage: 'complete', references, unavailable: [] }, machine);
    return String(vi.mocked(Modal.confirm).mock.calls[0]?.[1]);
}

describe('the question before a computer is deleted', () => {
    it('says that the disk goes with a sandbox a computer runs for a session, whose files are inside it', async () => {
        const sandbox = { ...made, enrolledMachineId: 'guest', acquisitionMode: 'resource-bound' as const };
        expect(await question({ deleteKeepsWorkspace: true }, sandbox)).toContain(t('managedMachines.dependencies.help', { name: 'Box' }));
    });

    it('names the computer that keeps the workspace even when container setup was not confirmed', async () => {
        const joined = { ...made, enrolledMachineId: 'guest' };
        expect(await question({ deleteKeepsWorkspace: true }, joined)).toContain('Studio');
        expect(await question({}, joined)).not.toContain('Studio');
        const { resource: _resource, enrolledMachineId: _guest, ...pending } = joined;
        const failedSetup = { ...pending, allocation: 'may-exist' } satisfies ManagedMachineV1;
        expect(await question({ deleteKeepsWorkspace: true }, failedSetup))
            .toContain(t('managedMachines.dependencies.helpKeepsWorkspace', { name: 'Box', computer: 'Studio' }));
    });

    it('names what is deleted, and speaks of references only when there are some', async () => {
        const joined = { ...made, enrolledMachineId: 'guest' };
        // Beside the computer that keeps the files, "this machine" could be read as that computer.
        expect(await question({ deleteKeepsWorkspace: true }, joined)).toBe(['Box',
            t('managedMachines.dependencies.helpKeepsWorkspace', { name: 'Box', computer: 'Studio' })].join('\n\n'));
        const referred = await question({}, joined, [{ kind: 'machine_pool', id: 'pool', name: 'Builders' }]);
        expect(referred).toContain('Builders');
        expect(referred).toContain(t('managedMachines.dependencies.unchanged'));
    });
});
