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
        expect(await question({ deleteKeepsWorkspace: true }, sandbox)).toContain(t('managedMachines.dependencies.help'));
    });

    it('says on which computer the workspace files stay, only when the provider keeps them and the computer was made', async () => {
        const joined = { ...made, enrolledMachineId: 'guest' };
        expect(await question({ deleteKeepsWorkspace: true }, joined)).toContain('Studio');
        expect(await question({}, joined)).not.toContain('Studio');
        const { resource: _resource, ...unmade } = joined;
        expect(await question({ deleteKeepsWorkspace: true }, { ...unmade, allocation: 'may-exist' })).not.toContain('Studio');
    });

    it('says in one sentence what goes when the start never got its computer to join', async () => {
        expect(await question({ deleteKeepsWorkspace: true }, made)).toBe(t('managedMachines.dependencies.unfinishedStart', { name: 'Box' }));
        expect(await question({}, { ...made, enrolledMachineId: 'guest' })).toContain(t('managedMachines.dependencies.empty'));
        expect(await question({}, made, [{ kind: 'board', id: 'board-1', name: 'Release board' }] as never)).toContain('Release board');
    });
});
