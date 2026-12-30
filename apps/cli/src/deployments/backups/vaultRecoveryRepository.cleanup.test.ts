import { afterEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { rmSync } from 'node:fs';
import * as fsPromises from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { RESTIC_RUNTIME_V1 } from '@happier-dev/deployments';
import { logger } from '@/ui/logger';
import { nativeRestic0191 } from '@/daemon/local/services/launch/nativeResticRegistry.testkit';
import { createOwnServerDockerBoundary } from '@/deployments/targets/ownServer/ownServerDeployment.testkit';
import { installRestoreBoundary } from '@/deployments/targets/ownServer/nativeRestore.testkit';
import * as vaultAccess from './vaultAccess';
import * as nativeResticCommand from '@/daemon/local/services/launch/nativeResticCommand';
import { verifyVaultRecoveryRepository } from './vaultRecoveryRepository';
import { createVaultRepositoryPasswordCustody } from './vaultRepositoryPassword';

vi.mock('node:fs', async (importOriginal) => {
    const actual = await importOriginal<typeof import('node:fs')>();
    return { ...actual, rmSync: vi.fn(actual.rmSync) };
});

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
        vi.unstubAllEnvs();
        vi.unstubAllGlobals();
    });

    it('stores a verified import when native credential directory disposal fails', async () => {
        const accountId = '91af2c4a-0fda-4a80-b770-1d42289634c0';
        const root = await fsPromises.mkdtemp(join(tmpdir(), 'happier-vault-cleanup-'));
        createdDirs.push(root);
        const custody = createVaultRepositoryPasswordCustody({ homeDir: root, keyFile: join(root, 'device-key.json') });
        const password = Buffer.alloc(32, 4).toString('base64url');
        const toolDirectory = join(root, 'docker');
        const docker = await createOwnServerDockerBoundary(toolDirectory);
        await docker.registerRecordedImage('restic', RESTIC_RUNTIME_V1.image, nativeRestic0191);
        await installRestoreBoundary(root, 'success', { toolDirectory, environmentId: accountId,
            repositoryPasswordDigest: createHash('sha256').update(password).digest('hex') });
        vi.stubEnv('PATH', `${toolDirectory}${delimiter}${process.env.PATH ?? ''}`);
        const prefix = `accounts/${accountId}/vault`;
        vi.stubGlobal('fetch', vi.fn(async () => Response.json({
            repositoryPrefix: prefix, prefix, usageBytes: 128, storageBytes: 1024,
            accessKeyId: 'fixture-key', secretAccessKey: 'fixture-secret', expiresAt: '2099-01-01T00:00:00Z',
            endpoint: 'https://s3.us-east-005.backblazeb2.com', bucket: 'vault-bucket', region: 'us-east-005',
        })));
        const warnLocalFile = vi.spyOn(logger, 'warnLocalFile').mockImplementation(() => {});
        const actualFs = await vi.importActual<typeof import('node:fs')>('node:fs');
        vi.mocked(rmSync).mockImplementation((path, options) => {
            if (typeof path === 'string' && /happier-vault-recovery-[^/\\]+[/\\]backup-/u.test(path)) {
                throw new Error('fixture credential disposal refused');
            }
            return actualFs.rmSync(path, options);
        });
        const verify = (candidate: string) => verifyVaultRecoveryRepository({ accountId, token: 'fixture-token',
            serverHttpBaseUrl: 'https://home.test', password: candidate, signal: new AbortController().signal });

        try {
            await expect(custody.importRecovery(accountId, `happier-vault-v1:${password}`, verify)).resolves.toBe('verified');
            await expect(custody.read(accountId)).resolves.toBe(password);
            const wrong = Buffer.alloc(32, 5).toString('base64url');
            await expect(custody.importRecovery(accountId, `happier-vault-v1:${wrong}`, verify))
                .rejects.toThrow('backup_vault_recovery_invalid');
            expect(warnLocalFile).toHaveBeenCalledWith(
                expect.stringContaining('Cleanup failed'),
                expect.objectContaining({ step: 'repository_attachment' }),
            );
        } finally {
            vi.mocked(rmSync).mockImplementation(actualFs.rmSync);
        }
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
