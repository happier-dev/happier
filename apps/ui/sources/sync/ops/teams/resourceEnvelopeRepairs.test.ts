import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createDeferred } from '@/dev/testkit';

const logSpy = vi.fn();
const repairSavedSecretsMock = vi.fn();
const prepareOwedTaskKeysMock = vi.fn();
const prepareOwedArtifactRecipientKeysMock = vi.fn();
const prepareOwedMachinePresetKeysMock = vi.fn();
const createServerFetchForActiveServerMock = vi.fn(() => vi.fn());

vi.mock('@/log', () => ({
    log: {
        log: (...args: unknown[]) => logSpy(...args),
    },
}));

vi.mock('../settings/savedSecretResourceOperations', () => ({
    repairCustodiedSavedSecretResourceEnvelopesBestEffort: (...args: unknown[]) => repairSavedSecretsMock(...args),
}));

vi.mock('@/sync/domains/todos/taskResourceTransport', () => ({
    prepareOwedTaskKeys: (...args: unknown[]) => prepareOwedTaskKeysMock(...args),
}));

vi.mock('@/sync/engine/artifacts/syncArtifacts', () => ({
    prepareOwedArtifactRecipientKeys: (...args: unknown[]) => prepareOwedArtifactRecipientKeysMock(...args),
}));

vi.mock('../machines/machinePresetRecipientRepair', () => ({
    prepareOwedMachinePresetKeys: (...args: unknown[]) => prepareOwedMachinePresetKeysMock(...args),
}));

vi.mock('@/sync/http/client', () => ({
    createServerFetchForActiveServer: (...args: unknown[]) => createServerFetchForActiveServerMock(...args),
}));

const { repairTeamResourceEnvelopes } = await import('./resourceEnvelopeRepairs');

function createBaseParams(overrides: Partial<Parameters<typeof repairTeamResourceEnvelopes>[0]> = {}): Parameters<typeof repairTeamResourceEnvelopes>[0] {
    return {
        scope: { serverId: 'srv_1', accountId: 'acc_1' },
        credentials: { token: 'tok_1', secret: 'sec_1' },
        encryption: {
            decryptEncryptionKey: vi.fn(async () => new Uint8Array([1, 2, 3])),
        } as unknown as Parameters<typeof repairTeamResourceEnvelopes>[0]['encryption'],
        isCurrent: () => true,
        artifactDataKeys: new Map(),
        ...overrides,
    };
}

describe('repairTeamResourceEnvelopes', () => {
    beforeEach(() => {
        logSpy.mockReset();
        repairSavedSecretsMock.mockReset();
        prepareOwedTaskKeysMock.mockReset();
        prepareOwedArtifactRecipientKeysMock.mockReset();
        prepareOwedMachinePresetKeysMock.mockReset();
        createServerFetchForActiveServerMock.mockClear();
    });

    it('starts all four independent resource envelope repairs concurrently before any resolves', async () => {
        const savedSecrets = createDeferred<void>();
        const tasks = createDeferred<void>();
        const artifacts = createDeferred<void>();
        const presets = createDeferred<void>();

        repairSavedSecretsMock.mockReturnValue(savedSecrets.promise);
        prepareOwedTaskKeysMock.mockReturnValue(tasks.promise);
        prepareOwedArtifactRecipientKeysMock.mockReturnValue(artifacts.promise);
        prepareOwedMachinePresetKeysMock.mockReturnValue(presets.promise);

        const run = repairTeamResourceEnvelopes(createBaseParams());

        // Allow dynamic imports inside each branch to settle, while all four repairs remain pending.
        for (let tick = 0; tick < 10; tick++) {
            await Promise.resolve();
        }

        expect(repairSavedSecretsMock).toHaveBeenCalledTimes(1);
        expect(prepareOwedTaskKeysMock).toHaveBeenCalledTimes(1);
        expect(prepareOwedArtifactRecipientKeysMock).toHaveBeenCalledTimes(1);
        expect(prepareOwedMachinePresetKeysMock).toHaveBeenCalledTimes(1);

        savedSecrets.resolve();
        tasks.resolve();
        artifacts.resolve();
        presets.resolve();

        await run;
        expect(logSpy).not.toHaveBeenCalled();
    });

    it('isolates a failure in one repair so the remaining three still complete and logs the deferred reason', async () => {
        const completed: string[] = [];
        repairSavedSecretsMock.mockImplementation(async () => { completed.push('savedSecrets'); });
        prepareOwedTaskKeysMock.mockRejectedValue(new Error('task census unavailable'));
        prepareOwedArtifactRecipientKeysMock.mockImplementation(async () => { completed.push('artifacts'); });
        prepareOwedMachinePresetKeysMock.mockImplementation(async () => { completed.push('presets'); });

        await expect(repairTeamResourceEnvelopes(createBaseParams())).resolves.toBeUndefined();

        expect(completed).toEqual(expect.arrayContaining(['savedSecrets', 'artifacts', 'presets']));
        expect(completed).toHaveLength(3);
        expect(logSpy).toHaveBeenCalledWith('Task key repair deferred: task census unavailable');
    });

    it('skips starting any repair when isCurrent() is false', async () => {
        await repairTeamResourceEnvelopes(createBaseParams({ isCurrent: () => false }));

        expect(repairSavedSecretsMock).not.toHaveBeenCalled();
        expect(prepareOwedTaskKeysMock).not.toHaveBeenCalled();
        expect(prepareOwedArtifactRecipientKeysMock).not.toHaveBeenCalled();
        expect(prepareOwedMachinePresetKeysMock).not.toHaveBeenCalled();
    });
});
