import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { verifyDeploymentBackupRepositoryAccessV1, type ResticAccessV1 } from '@happier-dev/deployments';
import { prepareS3Destination } from '@happier-dev/plugins-backup-destinations';
import { withNativeBackupRepositoryForHost } from '@/daemon/local/services/launch/nativeResticCommand';
import { createDeploymentExecEnvPortForHost } from '@/deployments/secrets/deploymentExecEnvPort';
import { createEnvironmentBackupDestinationConfigForHost } from '@/deployments/secrets/environmentBackupDestinationConfig';
import { createOwnServerNativeRuntime } from '@/deployments/targets/ownServer/nativeRuntime';
import type { BackupVaultTermsAcceptance } from '@happier-dev/protocol/auth/hostedTermsAcceptance';
import { readBackupVaultAccessForHost } from './vaultAccess';
import { settleDeploymentCleanup } from '@/deployments/settleDeploymentCleanup';

export async function verifyVaultRecoveryRepository(input: Readonly<{
    accountId: string; token: string; serverHttpBaseUrl: string; password: string; signal: AbortSignal;
    termsAcceptance?: BackupVaultTermsAcceptance;
}>): Promise<'verified' | 'incorrect' | 'empty'> {
    const { accountId, token, serverHttpBaseUrl, password, signal } = input;
    const vault = await readBackupVaultAccessForHost({ accountId, token, serverHttpBaseUrl, signal,
        requestedBytes: 0, operation: 'recover', termsAcceptance: input.termsAcceptance });
    // Stored bytes without a repository are an initialization that stopped halfway: nothing to open yet.
    if (vault.repositoryPrefix === null) return 'empty';
    if (typeof vault.repositoryPrefix !== 'string') throw new Error('backup_vault_recovery_repository_unavailable');
    const destination = prepareS3Destination(vault.config, undefined, vault.repositoryPrefix);
    const directory = await mkdtemp(join(tmpdir(), 'happier-vault-recovery-'));
    const operationId = randomUUID();
    try {
        const runtime = createOwnServerNativeRuntime({ cwd: directory, signal, isCurrent: () => !signal.aborted });
        const result = await withNativeBackupRepositoryForHost({
            cwd: directory, directory, environmentInstanceId: operationId, projectName: 'happier-vault-recovery',
            operation: { operationId, kind: 'vault-recovery', signal }, runtime, keys: [],
            prepareDestination: async nativeSignal => {
                let access: ResticAccessV1 | undefined;
                const execEnv = createDeploymentExecEnvPortForHost({
                    signal: nativeSignal, isCurrent: () => !nativeSignal.aborted,
                    backupDestination: { configKey: 'destination' },
                    async prepare() {
                        const material = await createEnvironmentBackupDestinationConfigForHost({ baseDir: directory,
                            repositoryPassword: password, accessKeyId: vault.accessKeyId, secretAccessKey: vault.secretAccessKey });
                        access = { repository: destination.repository, readOnly: true,
                            s3: { region: destination.config.region, addressing: destination.config.addressing },
                            passwordFilePath: material.credentialFiles[0].containerPath, credentialFiles: material.credentialFiles,
                            environmentVariableNames: ['AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY'] };
                        return { env: material.env, secretValues: [password, vault.accessKeyId, vault.secretAccessKey],
                            refs: [], recheck: async () => nativeSignal.throwIfAborted(), dispose: material.dispose };
                    },
                });
                return { execEnv, readAccess() {
                    if (!access) throw new Error('backup_vault_recovery_repository_unavailable');
                    return access;
                } };
            },
        }, native => verifyDeploymentBackupRepositoryAccessV1({ ...native, environmentId: accountId }));
        if (result.kind === 'reachable') return 'verified';
        if (result.reason === 'repository_password_incorrect') return 'incorrect';
        signal.throwIfAborted();
        throw new Error('backup_vault_recovery_repository_unavailable');
    } finally {
        await settleDeploymentCleanup('vault_recovery_directory', () => rm(directory, { recursive: true, force: true }), 'deployment.vault_recovery.cleanup');
    }
}
