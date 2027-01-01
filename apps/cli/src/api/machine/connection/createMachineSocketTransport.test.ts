import { installationKeyPairFixture } from '../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION } from '@happier-dev/protocol';
import { createApiSessionSocketStub } from '@/testkit/backends/apiSessionSocketHarness';

const ioMock = vi.hoisted(() => vi.fn());

vi.mock('socket.io-client', () => ({
    io: ioMock,
}));


describe('createMachineSocketTransport', () => {
    beforeEach(() => {
        vi.restoreAllMocks();
        ioMock.mockClear();
        ioMock.mockImplementation((_url: string, options: { auth: Record<string, unknown> }) => {
            return Object.assign(createApiSessionSocketStub({ disconnectReason: 'io client disconnect' }), {
                auth: options.auth,
            });
        });
    });

    it('declares only the account-storage contract on the machine-scoped socket', async () => {
        const { createMachineSocketTransport } = await import('./createMachineSocketTransport');

        createMachineSocketTransport({
            serverUrl: 'https://api.example.com',
            token: 'token',
            machineId: 'machine-1',
            env: {},
        });

        expect(ioMock).toHaveBeenLastCalledWith('https://api.example.com/', expect.objectContaining({
            auth: expect.objectContaining({
                accountStoredContentCompatibility: CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION,
            }),
        }));
        expect((ioMock.mock.calls.at(-1)?.[1] as { auth?: Record<string, unknown> })?.auth)
            .not.toHaveProperty('clientCompatibility');
    });

    it('includes installation identity fields in machine-scoped socket auth when provided', async () => {
        const installationPublicKey = Buffer.from(
            installationKeyPairFixture(new Uint8Array(32)).ed25519PublicKey,
        ).toString('base64url');
        const installationProofSignature = Buffer.from(new Uint8Array(3309)).toString('base64url');
        const { createMachineSocketTransport } = await import('./createMachineSocketTransport');

        createMachineSocketTransport({
            serverUrl: 'https://api.example.com',
            token: 'token',
            machineId: 'machine-1',
            installationId: 'installation-1',
            installationPublicKey,
            installationProof: {
                version: 1,
                algorithm: 'ml-dsa-65',
                signature: installationProofSignature,
            },
            env: {},
        });

        expect(ioMock).toHaveBeenCalledWith('https://api.example.com/', expect.objectContaining({
            auth: expect.objectContaining({
                clientType: 'machine-scoped',
                machineId: 'machine-1',
                installationId: 'installation-1',
                installationPublicKey,
                installationProof: {
                    version: 1,
                    algorithm: 'ml-dsa-65',
                    signature: installationProofSignature,
                },
            }),
        }));
    });

});
