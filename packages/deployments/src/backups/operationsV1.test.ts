import { BACKUP_VAULT_DESTINATION_REF_V1 } from '@happier-dev/protocol/plugins/contributions/backupDestinations';
import { describe, expect, it } from 'vitest';
import * as owners from '../index.js';
import type { DeploymentBackupConfigurationV1, DeploymentBackupManifestV1 } from '@happier-dev/deployments/contracts/v1';
import type { DeploymentBackupRunInputV1 } from '../actions/backups.js';
import type { ResticRequestV1 } from './resticExecutor.js';
import { DeploymentBackupFailureDetailsV1Schema, readDeploymentBackupMaintenanceFailureEvidenceV1 }
    from '@happier-dev/protocol/deployments/deploymentBackupActionsV1';

const environmentId = 'environment-a';
const snapshotId = 'a'.repeat(64), treeId = 'b'.repeat(64), repositoryId = 'c'.repeat(64), checksum = 'd'.repeat(64);
const otherId = 'e'.repeat(64), protectedId = 'f'.repeat(64);
const configuration: DeploymentBackupConfigurationV1 = { configRevision: 1,
    destinationRef: { pluginId: 'example.storage', localId: 's3' }, occurrenceId: 'storage', config: { bucket: 'recovery' },
    credentialBindings: [{ purpose: 'backupDestination', configKey: 'destination', role: 'repositoryPassword' }],
    sources: [{ kind: 'dump', sourceId: 'main', service: 'db', consistency: 'logical' }],
    ownership: { environmentId, prefix: environmentId }, retention: { kind: 'keep', last: 2 } };
const access: DeploymentBackupRunInputV1['access'] = { repository: 's3:https://storage.invalid/recovery/environment-a',
    passwordFilePath: '/run/secrets/password', credentialFiles: [], environmentVariableNames: [] };
const snapshot = { snapshotId, treeId, hostname: `happier-env-${environmentId}`, time: '2026-10-30T19:00:00Z',
    paths: ['/db.dump'], tags: ['happier', `env:${environmentId}`, 'kind:dump', 'src:main'] };
const manifest: DeploymentBackupManifestV1 = { schemaVersion: 1, environmentId, sourceId: 'main', kind: 'dump',
    configRevision: 1, repositoryId, snapshot, totalBytesProcessed: 123, totalFilesProcessed: 1, producerChecksumSha256: checksum };
const rawSnapshot = (id = snapshotId) => ({ id, tree: treeId, hostname: snapshot.hostname, time: snapshot.time,
    paths: snapshot.paths, tags: snapshot.tags, summary: { total_bytes_processed: 123, total_files_processed: 1 } });
function boundary(options: Readonly<{ inventory?: unknown[]; repository?: string; readBackChecksum?: string;
    candidates?: unknown[]; fail?: string; unknown?: string; truncated?: string; repositoryExitCode?: number }> = {}) {
    const requests: ResticRequestV1[] = [];
    // Substitute only the native process boundary; all request and evidence owners remain real.
    const execute: DeploymentBackupRunInputV1['execute'] = async request => {
        requests.push(request);
        const command = request.argv.includes('config') ? 'config' : request.argv.includes('blob') ? 'tree'
            : ['snapshots', 'dump', 'forget', 'prune', 'check'].find(command => request.argv.includes(command));
        if (!command) throw new Error('Unexpected native command');
        if (options.unknown === command) return { kind: 'outcome_unknown' };
        const value = command === 'config' ? { id: options.repository ?? repositoryId, version: 2 }
            : command === 'snapshots' ? options.inventory ?? [rawSnapshot()]
            : command === 'tree' ? { nodes: [{ name: 'db.dump', type: 'file', size: 123, content: ['1'.repeat(64)] }] }
            : command === 'forget' && request.argv.includes('--dry-run')
                ? [{ remove: options.candidates ?? [rawSnapshot(), rawSnapshot(otherId), rawSnapshot(protectedId)] }]
            : null;
        return { kind: 'completed', exitCode: options.fail === command ? 7 : command === 'config' ? options.repositoryExitCode ?? 0 : 0,
            stdout: value === null ? '' : JSON.stringify(value), stdoutTruncated: options.truncated === command,
            ...(command === 'dump' ? { stdoutChecksumSha256: options.readBackChecksum ?? checksum, stdoutBytes: 123 } : {}) };
    };
    return { execute, requests };
}
function operation(name: string) {
    const result = Reflect.get(owners, name);
    expect(result, `${name} must execute the actual native contract`).toBeTypeOf('function');
    return result;
}
const input = (native: ReturnType<typeof boundary>) => ({ environmentId, operationId: 'probe-operation', configuration, access,
    signal: new AbortController().signal, execute: native.execute });
const verification = { kind: 'verified' as const, level: 'manifestReadBack' as const, manifest };

describe('selected repository backup operations', () => {
    it.each(['success', 'wrongSuccessor', 'foreignRepository', 'addFailed', 'unknownAdd', 'cancelled'] as const)(
        'adds and verifies a successor repository key without removing old access (%s)', async mode => {
        const controller = new AbortController();
        if (mode === 'cancelled') controller.abort();
        const successorFile = { hostPath: '/protected/successor-password',
            containerPath: '/run/happier/backup/new-repository-password', readOnly: true } as const;
        const sharedAccess = { ...access, credentialFiles: [
            { hostPath: '/protected/current-password', containerPath: access.passwordFilePath, readOnly: true } as const, successorFile] };
        const successorAccess = { ...sharedAccess, passwordFilePath: successorFile.containerPath };
        const requests: ResticRequestV1[] = [];
        const execute: DeploymentBackupRunInputV1['execute'] = async request => {
            requests.push(request);
            if (request.argv.includes('key')) {
                expect(request.passwordFilePath).toBe(access.passwordFilePath);
                expect(request.credentialFiles).toContainEqual(successorFile);
                expect(request.argv).toEqual(['--repo', access.repository, '--json', 'key', 'add',
                    '--new-password-file', successorFile.containerPath]);
                return mode === 'unknownAdd' ? { kind: 'outcome_unknown' } : {
                    kind: 'completed', exitCode: mode === 'addFailed' ? 1 : 0,
                    stdout: 'saved new key with ID opaque-native-output', stdoutTruncated: false };
            }
            const successor = request.passwordFilePath === successorFile.containerPath;
            return { kind: 'completed', exitCode: successor && mode === 'wrongSuccessor' ? 12 : 0,
                stdout: JSON.stringify({ version: 2, id: successor && mode === 'foreignRepository' ? otherId : repositoryId }),
                stdoutTruncated: false };
        };
        const effect = operation('addDeploymentBackupRepositoryKeyV1')({ environmentId, access: sharedAccess,
            successorAccess, execute, signal: controller.signal });
        if (mode === 'foreignRepository') {
            await expect(effect).rejects.toMatchObject({ code: 'backup_integrity_failed', step: 'repository' });
        } else {
            expect(await effect).toMatchObject(mode === 'success' ? { kind: 'reachable', repositoryId }
                : { kind: 'failed', reason: mode === 'wrongSuccessor' ? 'repository_password_incorrect'
                    : mode === 'cancelled' ? 'cancelled' : mode === 'unknownAdd' ? 'outcome_unknown' : 'native_failed' });
        }
        expect(requests.some(request => request.argv.includes('remove'))).toBe(false);
        expect(requests.map(request => request.passwordFilePath)).toEqual(mode === 'cancelled' ? []
            : mode === 'addFailed' || mode === 'unknownAdd' ? [access.passwordFilePath, access.passwordFilePath]
                : [access.passwordFilePath, access.passwordFilePath, successorFile.containerPath]);
    });

    it('lists encoded canonical source IDs and legacy percent-containing IDs without conflating them', async () => {
        const sourceId = JSON.stringify(['dump', 'database-2']);
        const encoded = { ...rawSnapshot(), tags: ['happier', `env:${environmentId}`, 'kind:dump',
            `src-v1:${encodeURIComponent(sourceId)}`] };
        const legacy = { ...rawSnapshot(otherId), tags: ['happier', `env:${environmentId}`, 'kind:dump', 'src:%5Bdump%5D'] };
        const native = boundary({ inventory: [encoded, legacy] });
        const result = await owners.inventoryDeploymentBackupsV1(input(native));
        expect(result.entries.map(entry => entry.sourceId)).toEqual([sourceId, '%5Bdump%5D']);
    });

    it.each(['run', 'verify', 'prune'] as const)('retains completed native failure evidence through the %s catch and closed Details decoder', async mode => {
        const nativeFailure = { exitCode: 1, stderr: 'Fatal: could not find snapshot [REDACTED]', stderrTruncated: true };
        const native = boundary();
        const step = mode === 'prune' ? 'prune' : 'tree';
        const execute: DeploymentBackupRunInputV1['execute'] = async request => {
            if (request.argv.includes(mode === 'prune' ? 'prune' : 'blob')) return { kind: 'completed', stdout: '', stdoutTruncated: false, ...nativeFailure };
            if (request.argv.includes('backup')) return { kind: 'completed', exitCode: 0, stdoutTruncated: false,
                stdout: JSON.stringify({ message_type: 'summary', snapshot_id: snapshotId, total_bytes_processed: 123, total_files_processed: 1 }),
                producer: { exitCode: 0, checksumSha256: checksum } };
            return native.execute(request);
        };
        const effect = mode === 'run' ? owners.runDeploymentBackupV1({ ...input(native), execute,
            data: [{ engine: 'postgres', service: 'db', logicalBackup: { adapter: 'postgres-v1', database: 'DATABASE_NAME' } }] })
            : mode === 'verify' ? owners.verifyDeploymentBackupV1({ ...input(native), execute, configRevision: 1, manifest, level: 'manifestReadBack' })
                : owners.pruneDeploymentBackupsV1({ ...input(native), execute, verification, protectedSnapshotIds: [protectedId] });
        const error = await effect.then(() => { throw new Error('Expected the native failure'); }, error => error);
        expect(error).toMatchObject({ code: 'backup_failed', step, details: { nativeFailure } });
        const evidence = readDeploymentBackupMaintenanceFailureEvidenceV1(error);
        expect(evidence).toMatchObject({ nativeFailure });
        expect(DeploymentBackupFailureDetailsV1Schema.parse({ step, code: 'backup_failed', ...evidence })).toMatchObject({ nativeFailure });
        expect(readDeploymentBackupMaintenanceFailureEvidenceV1({ details: { nativeFailure: { ...nativeFailure, argv: 'private' } } })).toBeUndefined();
    });

    it('reports the recovery phrase needed when Run backup cannot open its Vault', async () => {
        const native = boundary({ repositoryExitCode: 12 });
        const settled: unknown[][] = [];
        await expect(owners.runDeploymentBackupV1({
            ...input(native), configuration: { ...configuration, destinationRef: BACKUP_VAULT_DESTINATION_REF_V1 },
            data: [{ engine: 'postgres', service: 'db', logicalBackup: { adapter: 'postgres-v1', database: 'DATABASE_NAME' } }],
            onSettled: async (...facts) => { settled.push(facts); },
        })).rejects.toMatchObject({ code: 'backup_vault_recovery_required', step: 'repository' });
        expect(settled).toEqual([['failed', configuration.configRevision, 'backup_vault_recovery_required']]);
    });

    it('never initializes an absent repository from inventory, verification or pruning', async () => {
        for (const name of ['inventoryDeploymentBackupsV1', 'verifyDeploymentBackupV1', 'pruneDeploymentBackupsV1']) {
            const native = boundary({ repositoryExitCode: 10 });
            await expect(operation(name)({ ...input(native), configRevision: manifest.configRevision,
                manifest, level: 'manifestReadBack', verification, protectedSnapshotIds: [] }))
                .rejects.toMatchObject({ code: 'backup_repository_missing', step: 'repository' });
            expect(native.requests.some(request => request.argv.includes('init'))).toBe(false);
            if (name === 'inventoryDeploymentBackupsV1') {
                expect(native.requests.map(request => request.argv)).toEqual([
                    ['--repo', access.repository, '--json', 'cat', 'config'],
                    ['--repo', access.repository, '--json', 'snapshots', '--host', `happier-env-${environmentId}`, '--tag', `happier,env:${environmentId}`],
                ]);
            } else {
                expect(native.requests.map(request => request.argv)).toEqual([
                    ['--repo', access.repository, '--json', 'cat', 'config'],
                ]);
            }
        }
    });

    it('keeps an existing snapshot verifiable after a retention-only policy change', async () => {
        const prepared = operation('prepareDeploymentBackupRetentionV1')({ currentBackup: configuration,
            configRevision: configuration.configRevision, retention: { kind: 'keep', last: 5 } });
        expect(prepared.ok).toBe(true);
        const native = boundary();
        expect(await operation('verifyDeploymentBackupV1')({ ...input(native), configuration: prepared.configuration,
            configRevision: manifest.configRevision, manifest, level: 'manifestReadBack' }))
            .toEqual({ kind: 'verified', level: 'manifestReadBack', manifest });
    });

    it.each([
        { repositoryMissing: false, initializeIfMissing: false },
        { repositoryMissing: true, initializeIfMissing: true },
        { repositoryMissing: false, initializeIfMissing: true },
    ])('proves owned write/read/delete access, initializing only when explicitly chosen ($repositoryMissing, $initializeIfMissing)', async ({ repositoryMissing, initializeIfMissing }) => {
        const requests: ResticRequestV1[] = [];
        const execute: DeploymentBackupRunInputV1['execute'] = async request => {
            requests.push(request);
            if (request.argv.includes('config')) return repositoryMissing
                ? { kind: 'completed', exitCode: 10, stdout: '', stdoutTruncated: false } : boundary().execute(request);
            if (request.argv.includes('init')) return { kind: 'completed', exitCode: 0, stdoutTruncated: false,
                stdout: JSON.stringify({ message_type: 'initialized', id: repositoryId }) };
            if (request.argv.includes('backup')) return { kind: 'completed', exitCode: 0, stdoutTruncated: false,
                stdout: JSON.stringify({ message_type: 'summary', snapshot_id: snapshotId, total_bytes_processed: 36, total_files_processed: 1 }) };
            if (request.argv.includes('dump')) {
                const written = requests.find(value => value.argv.includes('backup'));
                const bytes = Reflect.get(written ?? {}, 'stdin');
                expect(bytes).toBeInstanceOf(Uint8Array);
                const digest = await crypto.subtle.digest('SHA-256', bytes);
                return { kind: 'completed', exitCode: 0, stdout: '', stdoutTruncated: false,
                    stdoutBytes: bytes.length, stdoutChecksumSha256: Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('') };
            }
            if (request.argv.includes('forget')) return { kind: 'completed', exitCode: 0, stdout: '', stdoutTruncated: false };
            throw new Error('Unexpected native request');
        };
        expect(await operation('testDeploymentBackupDestinationV1')({ ...input(boundary()), operationId: 'probe-operation', initializeIfMissing, execute }))
            .toEqual({ kind: 'reachable', repositoryId });
        expect(requests.some(request => request.argv.includes('backup'))).toBe(true);
        expect(requests.some(request => request.argv.includes('init'))).toBe(repositoryMissing && initializeIfMissing);
        expect(requests.filter(request => request.argv.includes('config'))).toHaveLength(1);
        const deletion = requests.find(request => request.argv.includes('forget'));
        expect(deletion?.argv.slice(-2)).toEqual(['forget', snapshotId]);
        expect(requests.some(request => request.argv.includes('prune'))).toBe(false);
        const probe = requests.find(request => request.argv.includes('backup'));
        expect(probe?.argv).not.toContain('env:environment-a');
    });

    it('reports an interrupted initial repository read as a test that did not start', async () => {
        const native = boundary({ unknown: 'config' });
        await expect(operation('testDeploymentBackupDestinationV1')({ ...input(native), initializeIfMissing: true }))
            .rejects.toMatchObject({ code: 'deployment_operation_not_started' });
        expect(native.requests.map(request => request.argv.at(-1))).toEqual(['config']);
    });

    it.each(['read', 'cleanup', 'unknownWrite', 'cancelled'] as const)('retains exact owned probe cleanup evidence after %s failure', async mode => {
        const requests: ResticRequestV1[] = [];
        const controller = new AbortController();
        const execute: DeploymentBackupRunInputV1['execute'] = async request => {
            requests.push(request);
            if (request.argv.includes('config')) return boundary().execute(request);
            if (request.argv.includes('backup')) {
                if (mode === 'unknownWrite') return { kind: 'outcome_unknown' };
                if (mode === 'cancelled') controller.abort();
                return { kind: 'completed', exitCode: 0, stdoutTruncated: false,
                    stdout: JSON.stringify({ message_type: 'summary', snapshot_id: snapshotId, total_bytes_processed: 34, total_files_processed: 1 }) };
            }
            if (request.argv.includes('dump')) return { kind: 'completed', exitCode: 0, stdout: '', stdoutTruncated: false,
                stdoutBytes: 0, stdoutChecksumSha256: '0'.repeat(64) };
            if (request.argv.includes('forget')) return { kind: 'completed', exitCode: mode === 'cleanup' ? 1 : 0, stdout: '', stdoutTruncated: false };
            throw new Error('Unexpected native request');
        };
        await expect(operation('testDeploymentBackupDestinationV1')({ ...input(boundary()), execute, signal: controller.signal }))
            .rejects.toMatchObject({ details: { probe: {
                key: mode === 'unknownWrite' ? 'happier-probe-probe-operation' : snapshotId,
                cleanup: mode === 'read' ? 'deleted' : mode === 'cleanup' ? 'failed' : 'unknown',
            } } });
        const deletions = requests.filter(request => request.argv.includes('forget'));
        expect(deletions.map(request => request.argv.at(-1))).toEqual(mode === 'unknownWrite' || mode === 'cancelled' ? [] : [snapshotId]);
    });

    it('requires Vault recovery when the existing repository rejects the provisional password', async () => {
        const requested: string[][] = [];
        const execute: DeploymentBackupRunInputV1['execute'] = async request => {
            requested.push([...request.argv]);
            return { kind: 'completed', exitCode: 12, stdout: '', stdoutTruncated: false };
        };
        await expect(operation('testDeploymentBackupDestinationV1')({
            ...input(boundary()), destinationRef: BACKUP_VAULT_DESTINATION_REF_V1,
            operationId: 'probe-operation', initializeIfMissing: true, execute,
        })).rejects.toMatchObject({ code: 'backup_vault_recovery_required', step: 'repository' });
        expect(requested).toHaveLength(1);
        expect(requested[0]).toContain('config');
    });

    it.each([
        [10, 'repository_missing', 'review_destination'], [11, 'repository_locked', 'retry_after_operation'],
        [12, 'repository_password_incorrect', 'review_credentials'], [1, 'native_failed', 'review_destination'],
    ] as const)('keeps restic failure %i and its remedy without native output or retries', async (exitCode, reason, remedy) => {
        let requests = 0;
        const execute: DeploymentBackupRunInputV1['execute'] = async () => {
            requests += 1;
            return { kind: 'completed', exitCode, stdout: 'private native payload', stdoutTruncated: false };
        };
        expect(await operation('testDeploymentBackupDestinationV1')({ ...input(boundary()), execute }))
            .toEqual({ kind: 'failed', reason, step: 'repository', nativeExitCode: exitCode, remedy });
        expect(requests).toBe(1);
    });

    it.each([
        [{ exitCode: 1 }, { reason: 'native_failed' }],
        [{ exitCode: 0, stdoutTruncated: true }, { reason: 'outcome_unknown' }],
        [{ exitCode: 0, stdout: '{"message_type":"initialized","id":"invalid"}' }, { reason: 'outcome_unknown' }],
        [{ exitCode: 0, stdout: JSON.stringify({ id: repositoryId }) }, { reason: 'outcome_unknown' }],
    ] as const)('writes nothing after a creation that failed or is uncertain: %j', async (created, expected) => {
        const commands: string[] = [];
        const execute: DeploymentBackupRunInputV1['execute'] = async request => {
            const init = request.argv.includes('init');
            commands.push(init ? 'init' : request.argv.includes('config') ? 'config' : 'other');
            return { kind: 'completed', exitCode: 10, stdoutTruncated: false,
                stdout: JSON.stringify({ message_type: 'initialized', id: repositoryId }), ...(init ? created : {}) };
        };
        expect(await operation('testDeploymentBackupDestinationV1')({ ...input(boundary()), initializeIfMissing: true, execute }))
            .toMatchObject({ kind: 'failed', step: 'repository', ...expected });
        expect(commands).toEqual(['config', 'init']);
    });

    it('settles cancelled and malformed repository probes without claiming reachability', async () => {
        const controller = new AbortController();
        controller.abort();
        const native = boundary();
        expect(await operation('testDeploymentBackupDestinationV1')({ ...input(native), signal: controller.signal }))
            .toEqual({ kind: 'failed', reason: 'cancelled', step: 'repository', remedy: 'retry' });
        expect(native.requests).toEqual([]);
        expect(await operation('testDeploymentBackupDestinationV1')(input(boundary({ truncated: 'config' }))))
            .toEqual({ kind: 'failed', reason: 'outcome_unknown', step: 'repository', remedy: 'retry' });
    });

    it('lists only exact Environment snapshots with native size and exact receipt verification, in one scoped inventory read', async () => {
        const native = boundary({ inventory: [rawSnapshot(), rawSnapshot(otherId)] });
        const result = await operation('inventoryDeploymentBackupsV1')({ ...input(native), verificationEvidence: [manifest] });
        expect(result).toMatchObject({ kind: 'listed', entries: [
            { snapshot: { snapshotId }, sourceId: 'main', kind: 'dump', totalBytesProcessed: 123, verified: true },
            { snapshot: { snapshotId: otherId }, sourceId: 'main', kind: 'dump', totalBytesProcessed: 123, verified: false },
        ] });
        const snapshots = native.requests.filter(request => request.argv.includes('snapshots'));
        expect(snapshots).toHaveLength(1);
        expect(snapshots[0]!.argv).toEqual(expect.arrayContaining(['--host', 'happier-env-environment-a', '--tag', 'happier,env:environment-a']));
        expect(native.requests.some(request => request.argv.some(arg => ['backup', 'forget', 'prune', 'dump'].includes(arg)))).toBe(false);
    });

    it('never presents foreign inventory or a matching snapshot from another repository as verified', async () => {
        const native = boundary({ repository: otherId });
        expect(await operation('inventoryDeploymentBackupsV1')({ ...input(native), verificationEvidence: [manifest] }))
            .toMatchObject({ entries: [{ verified: false }] });
        const foreign = boundary({ inventory: [{ ...rawSnapshot(), hostname: 'happier-env-foreign' }] });
        await expect(operation('inventoryDeploymentBackupsV1')(input(foreign))).rejects.toMatchObject({ code: 'backup_integrity_failed', step: 'inventory' });
    });

    it('preserves historical verification and leaves absent native size unknown when no exact receipt supplies it', async () => {
        const withoutSummary = { ...rawSnapshot(), summary: undefined };
        const native = boundary({ inventory: [withoutSummary, { ...withoutSummary, id: otherId }] });
        const result = await operation('inventoryDeploymentBackupsV1')({ ...input(native),
            configuration: { ...configuration, configRevision: 2 }, verificationEvidence: [manifest] });
        expect(result.entries[0]).toMatchObject({ verified: true, totalBytesProcessed: 123, manifest });
        expect(result.entries[1]).toMatchObject({ verified: false });
        expect(result.entries[1]).not.toHaveProperty('totalBytesProcessed');
    });

    it.each(['writable', 'readOnly'] as const)('verifies the exact backup through repositoryCheck with %s access', async mode => {
        const native = boundary();
        const result = await owners.verifyDeploymentBackupV1({ ...input(native),
            access: mode === 'readOnly' ? { ...access, readOnly: true } : access,
            configRevision: 1, manifest, level: 'repositoryCheck' });
        expect(result).toEqual({ kind: 'verified', level: 'repositoryCheck', manifest });
        expect(native.requests.find(request => request.argv.includes('snapshots'))!.argv).toContain(snapshotId);
        expect(native.requests.find(request => request.argv.includes('blob'))!.argv).toContain(treeId);
        expect(native.requests.at(-1)!.argv).toContain('check');
        expect(native.requests.at(-1)!.argv.includes('--no-lock')).toBe(mode === 'readOnly');
        expect(native.requests.at(-1)!.writesRepository).toBe(mode === 'readOnly' ? undefined : true);
        expect(native.requests.some(request => request.argv.some(arg => ['backup', 'forget', 'prune', 'restore'].includes(arg)))).toBe(false);
    });

    it.each([
        [{ repository: otherId }, 'repository'], [{ inventory: [{ ...rawSnapshot(), tree: otherId }] }, 'snapshot'],
        [{ readBackChecksum: otherId }, 'payload'], [{ fail: 'check' }, 'repositoryCheck'],
    ] as const)('refuses exact verification mismatch/failure at its named step', async (options, step) => {
        const native = boundary(options);
        await expect(operation('verifyDeploymentBackupV1')({ ...input(native), configRevision: 1, manifest, level: 'repositoryCheck' }))
            .rejects.toMatchObject({ code: options.fail ? 'backup_failed' : 'backup_integrity_failed', step });
    });

    it('applies the configured native policy and protects verified and unsettled recovery snapshots before exact forget', async () => {
        const native = boundary();
        const result = await operation('pruneDeploymentBackupsV1')({ ...input(native), verification, protectedSnapshotIds: [protectedId] });
        expect(result).toEqual({ kind: 'pruned', removedSnapshotIds: [otherId] });
        const forget = native.requests.filter(request => request.argv.includes('forget'));
        expect(forget[0]!.argv).toEqual(expect.arrayContaining(['--group-by', 'host,tags', '--keep-last', '2', '--dry-run']));
        expect(forget[1]!.argv).toEqual(['--repo', access.repository, '--json', 'forget', otherId]);
        expect(native.requests.slice(-2).map(request => request.argv.at(-1))).toEqual(['prune', 'check']);
    });

    it('refuses foreign deletion candidates and stale verification before any deletion', async () => {
        const native = boundary({ candidates: [{ ...rawSnapshot(otherId), hostname: 'happier-env-foreign' }] });
        await expect(operation('pruneDeploymentBackupsV1')({ ...input(native), verification, protectedSnapshotIds: [] }))
            .rejects.toMatchObject({ code: 'backup_integrity_failed', step: 'retention' });
        expect(native.requests.some(request => request.argv.includes('forget') && !request.argv.includes('--dry-run'))).toBe(false);
        const stale = boundary();
        await expect(operation('pruneDeploymentBackupsV1')({ ...input(stale), verification: { ...verification,
            manifest: { ...manifest, configRevision: 2 } }, protectedSnapshotIds: [] })).rejects.toMatchObject({ code: 'stale_input', step: 'verification' });
        expect(stale.requests).toEqual([]);
    });

    it('keeps everything without native deletion, and exposes post-forget maintenance failure with exact removed ids', async () => {
        const keep = boundary();
        expect(await operation('pruneDeploymentBackupsV1')({ ...input(keep), configuration: { ...configuration, retention: { kind: 'keepEverything' } },
            verification, protectedSnapshotIds: [] })).toEqual({ kind: 'kept', removedSnapshotIds: [] });
        expect(keep.requests).toEqual([]);
        const partial = boundary({ fail: 'prune' });
        await expect(operation('pruneDeploymentBackupsV1')({ ...input(partial), verification, protectedSnapshotIds: [protectedId] }))
            .rejects.toMatchObject({ code: 'backup_failed', step: 'prune', details: { removedSnapshotIds: [otherId] } });
    });

    it('keeps all protected points and reports uncertain exact deletions without claiming removed data', async () => {
        const protectedOnly = boundary({ candidates: [rawSnapshot(), rawSnapshot(protectedId)] });
        expect(await operation('pruneDeploymentBackupsV1')({ ...input(protectedOnly), verification, protectedSnapshotIds: [protectedId] }))
            .toEqual({ kind: 'kept', removedSnapshotIds: [] });
        expect(protectedOnly.requests.some(request => request.argv.includes('prune'))).toBe(false);
        const native = boundary();
        const execute: DeploymentBackupRunInputV1['execute'] = async request => request.argv.includes('forget') && !request.argv.includes('--dry-run')
            ? { kind: 'outcome_unknown' } : native.execute(request);
        await expect(operation('pruneDeploymentBackupsV1')({ ...input(native), execute, verification, protectedSnapshotIds: [protectedId] }))
            .rejects.toMatchObject({ code: 'outcome_unknown', step: 'forget', details: { removedSnapshotIds: [], uncertainSnapshotIds: [otherId] } });
        expect(native.requests.some(request => request.argv.includes('prune'))).toBe(false);
    });

    it('projects only exact native deletion evidence from maintenance failures without exposing other details', async () => {
        const native = boundary({ fail: 'prune' });
        let failure: unknown;
        try { await operation('pruneDeploymentBackupsV1')({ ...input(native), verification, protectedSnapshotIds: [protectedId] }); }
        catch (error) { failure = error; }
        const read = operation('readDeploymentBackupMaintenanceFailureEvidenceV1');
        expect(read(failure)).toEqual({ removedSnapshotIds: [otherId], uncertainSnapshotIds: [] });
        expect(read({ details: { removedSnapshotIds: [], uncertainSnapshotIds: [snapshotId],
            secret: 'never-return-native-payload' } })).toEqual({ removedSnapshotIds: [], uncertainSnapshotIds: [snapshotId] });
        for (const error of [null, {}, { details: { removedSnapshotIds: ['latest'], uncertainSnapshotIds: [] } },
            { details: { removedSnapshotIds: [], uncertainSnapshotIds: ['repository-password'] } }]) expect(read(error)).toBeUndefined();
    });

    it('retains only closed probe cleanup evidence and excludes native output', () => {
        const read = operation('readDeploymentBackupMaintenanceFailureEvidenceV1');
        const probe = { key: 'happier-destination-probe-5c933c77-66a9-41c2-9a47-068b2b795ce9', cleanup: 'failed' };
        expect(read({ details: { probe, privateValue: 'never-return-native-payload' } })).toEqual({ probe });
        expect(read({ details: { probe: { ...probe, privateValue: 'secret' } } })).toBeUndefined();
        expect(read({ details: { probe: { ...probe, cleanup: 'eventually' } } })).toBeUndefined();
    });

    it('distinguishes unavailable/truncated inventory from a successful empty inventory and honors local cancellation', async () => {
        const empty = boundary({ inventory: [] });
        expect(await operation('inventoryDeploymentBackupsV1')(input(empty))).toEqual({ kind: 'listed', repositoryId, entries: [] });
        for (const options of [{ unknown: 'snapshots' }, { truncated: 'snapshots' }]) {
            const native = boundary(options);
            await expect(operation('inventoryDeploymentBackupsV1')(input(native))).rejects.toMatchObject({ code: 'outcome_unknown', step: 'inventory' });
        }
        const cancelled = boundary(), controller = new AbortController(); controller.abort();
        await expect(operation('verifyDeploymentBackupV1')({ ...input(cancelled), signal: controller.signal,
            configRevision: 1, manifest, level: 'manifestReadBack' })).rejects.toMatchObject({ code: 'cancelled' });
        expect(cancelled.requests).toEqual([]);
    });

    it('runs cat config and snapshots concurrently during inventoryDeploymentBackupsV1', async () => {
        const native = boundary();
        let inFlight = 0;
        let maxConcurrent = 0;
        const execute: DeploymentBackupRunInputV1['execute'] = async request => {
            inFlight++;
            maxConcurrent = Math.max(maxConcurrent, inFlight);
            await new Promise(resolve => setTimeout(resolve, 10));
            try { return await native.execute(request); }
            finally { inFlight--; }
        };
        const result = await owners.inventoryDeploymentBackupsV1({ ...input(native), execute });
        expect(result.kind).toBe('listed');
        expect(result.entries).toHaveLength(1);
        expect(maxConcurrent).toBe(2);
    });

    it('runs tree blob and dump read-back concurrently during verifyDeploymentBackupV1', async () => {
        const native = boundary();
        let inFlight = 0;
        let maxConcurrent = 0;
        const execute: DeploymentBackupRunInputV1['execute'] = async request => {
            const isReadBack = request.argv.includes('blob') || request.argv.includes('dump');
            if (isReadBack) {
                inFlight++;
                maxConcurrent = Math.max(maxConcurrent, inFlight);
                await new Promise(resolve => setTimeout(resolve, 10));
            }
            try { return await native.execute(request); }
            finally { if (isReadBack) inFlight--; }
        };
        await owners.verifyDeploymentBackupV1({ ...input(native), execute, configRevision: 1, manifest, level: 'manifestReadBack' });
        expect(maxConcurrent).toBe(2);
    });
});
