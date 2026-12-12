import { afterEach, describe, expect, it, vi } from 'vitest';
import * as fsPromises from 'node:fs/promises';
import { logger } from '@/ui/logger';
import * as vaultAccess from './vaultAccess';
import * as nativeResticCommand from '@/daemon/local/services/launch/nativeResticCommand';
import { verifyVaultRecoveryRepository } from './vaultRecoveryRepository';

vi.mock('node:fs/promises', async (importOriginal) => {
    const actual = await importOriginal<typeof import('node:fs/promises')>();
    return {
        ...actual,
        rm: vi.fn(actual.rm),
    };
});

describe('vaultRecoveryRepository cleanup never replaces primary result', () => {
    const createdDirs: string[] = [];

    afterEach(async () => {
        const actualFs = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
        for (const dir of createdDirs.splice(0)) {
            await actualFs.rm(dir, { recursive: true, force: true });
        }
        vi.restoreAllMocks();
    });

    it('preserves verified result when temporary recovery directory rm rejects in finally', async () => {
        const warnLocalFile = vi.spyOn(logger, 'warnLocalFile').mockImplementation(() => {});
        vi.spyOn(vaultAccess, 'readBackupVaultAccessForHost').mockResolvedValue({
            repositoryPrefix: 'vault/prefix',
            usageBytes: 128,
            accessKeyId: 'ak-1',
            secretAccessKey: 'sk-1',
            config: {
                endpoint: 'https://s3.example.test',
                bucket: 'vault-bucket',
                prefix: '',
                region: 'us-east-1',
                addressing: 'path',
            },
        } as never);
        vi.spyOn(nativeResticCommand, 'withNativeBackupRepositoryForHost').mockImplementation(async (input) => {
            createdDirs.push(input.directory);
            return { kind: 'reachable' } as never;
        });
        vi.mocked(fsPromises.rm).mockRejectedValueOnce(new Error('ebusy_rm_failed'));

        const controller = new AbortController();
        const result = await verifyVaultRecoveryRepository({
            accountId: 'acc-1',
            token: 'tok-1',
            serverHttpBaseUrl: 'https://home.test',
            password: 'secret-password',
            signal: controller.signal,
        });

        expect(result).toBe('verified');
        expect(warnLocalFile).toHaveBeenCalledWith(
            expect.stringContaining('Cleanup failed'),
            expect.objectContaining({
                step: 'vault_recovery_directory',
                failureCause: expect.objectContaining({ phase: 'deployment.vault_recovery.cleanup' }),
            }),
        );
    });

    it('preserves primary error when temporary recovery directory rm rejects in finally', async () => {
        const warnLocalFile = vi.spyOn(logger, 'warnLocalFile').mockImplementation(() => {});
        vi.spyOn(vaultAccess, 'readBackupVaultAccessForHost').mockResolvedValue({
            repositoryPrefix: 'vault/prefix',
            usageBytes: 128,
            accessKeyId: 'ak-1',
            secretAccessKey: 'sk-1',
            config: {
                endpoint: 'https://s3.example.test',
                bucket: 'vault-bucket',
                prefix: '',
                region: 'us-east-1',
                addressing: 'path',
            },
        } as never);
        vi.spyOn(nativeResticCommand, 'withNativeBackupRepositoryForHost').mockImplementation(async (input) => {
            createdDirs.push(input.directory);
            throw new Error('primary_vault_probe_failed');
        });
        vi.mocked(fsPromises.rm).mockRejectedValueOnce(new Error('ebusy_rm_failed'));

        const controller = new AbortController();
        await expect(verifyVaultRecoveryRepository({
            accountId: 'acc-1',
            token: 'tok-1',
            serverHttpBaseUrl: 'https://home.test',
            password: 'secret-password',
            signal: controller.signal,
        })).rejects.toThrow('primary_vault_probe_failed');

        expect(warnLocalFile).toHaveBeenCalledWith(
            expect.stringContaining('Cleanup failed'),
            expect.objectContaining({
                step: 'vault_recovery_directory',
                failureCause: expect.objectContaining({ phase: 'deployment.vault_recovery.cleanup' }),
            }),
        );
    });
});
