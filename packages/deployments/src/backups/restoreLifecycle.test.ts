import { describe, expect, it } from 'vitest';
import * as owners from '../index.js';
import { createDeploymentDumpBackupSourceV1 } from './configurationV1.js';
import type { DeploymentRestoreConfirmInputV1, DeploymentRestoreNativeRequestV1, DeploymentRestoreNativeResultV1,
    DeploymentRestorePrepareInputV1, DeploymentRestorePrepareReceiptV1 } from '../index.js';
import type { DeploymentBackupRunInputV1 } from '../actions/backups.js';
import { DeploymentRestoreStepV1Schema } from '@happier-dev/deployments/contracts/v1';
import type { DeploymentBackupManifestV1, DeploymentPreMigrationBackupV1 } from '@happier-dev/deployments/contracts/v1';
import { DEPLOYMENT_BACKUP_RESTORE_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { DeploymentRestorePreparationV1Schema, readDeploymentBackupReceiptV1, type DeploymentMysqlBackupV1 } from './deploymentBackupContracts.js';

const snapshotId = 'a'.repeat(64), treeId = 'b'.repeat(64), repositoryId = 'c'.repeat(64), checksum = 'd'.repeat(64);
const manifest: DeploymentBackupManifestV1 = { schemaVersion: 1, environmentId: 'source', sourceId: 'main', kind: 'dump', configRevision: 1,
    repositoryId, snapshot: { snapshotId, treeId, hostname: 'happier-env-source', time: '2026-10-30T19:00:00Z',
        paths: ['/db.dump'], tags: ['happier', 'env:source', 'src:main', 'kind:dump'] },
    totalBytesProcessed: 123, totalFilesProcessed: 1, producerChecksumSha256: checksum };
const access = { repository: '/repository', passwordFilePath: '/run/password', credentialFiles: [], environmentVariableNames: [] } as const;
const destination = { environmentId: 'target', revision: 2, service: 'db', adapter: 'postgres-v1', database: 'app',
    stagingDatabase: 'restore_stage', recoveryDatabase: 'restore_old', databaseExists: true,
    hasMeaningfulData: false, writerServices: ['web'] } as const;
const complete = (stdout = '') => ({ kind: 'completed', exitCode: 0, stdout, stdoutTruncated: false } as const);

function safetyBackup(producerExitCode = 0, onPayloadRead?: () => void): DeploymentBackupRunInputV1 {
    return { environmentId: 'target', access, signal: new AbortController().signal,
        configuration: { configRevision: 1, destinationRef: { pluginId: 'example.storage', localId: 's3' }, occurrenceId: 'storage',
            config: {}, credentialBindings: [], sources: [{ kind: 'dump', sourceId: 'main', service: 'db', consistency: 'logical' }],
            ownership: { environmentId: 'target', prefix: 'target' }, retention: { kind: 'keepEverything' } },
        data: [{ engine: 'postgres', service: 'db', logicalBackup: { adapter: 'postgres-v1', database: 'DATABASE_NAME' } }],
        async execute(request) {
            if (request.argv.includes('config')) return complete(JSON.stringify({ id: repositoryId, version: 2 }));
            if (request.argv.includes('backup')) return { ...complete(JSON.stringify({ message_type: 'summary', snapshot_id: 'e'.repeat(64),
                total_bytes_processed: 123, total_files_processed: 1 })), producer: { exitCode: producerExitCode, checksumSha256: checksum } };
            if (request.argv.includes('snapshots')) return complete(JSON.stringify([{ id: 'e'.repeat(64), tree: treeId,
                hostname: 'happier-env-target', time: manifest.snapshot.time, paths: ['/db.dump'], tags: ['happier', 'env:target', 'src:main', 'kind:dump'] }]));
            if (request.argv.includes('blob')) return complete(JSON.stringify({ nodes: [{ name: 'db.dump', type: 'file', size: 123 }] }));
            onPayloadRead?.();
            return { ...complete(), stdoutChecksumSha256: checksum, stdoutBytes: 123 };
        } };
}

function boundary(options: Readonly<{ healthFails?: boolean; streamFails?: boolean; streamStderr?: string; retirementFails?: boolean; unknownActivation?: boolean;
    unknownObservation?: boolean; failSecondRename?: boolean; wrongRepository?: boolean; integrityFails?: boolean; integrityUnavailable?: boolean;
    abortAfterActivation?: AbortController; abortAfterFirstRename?: AbortController; abortAfterWriterStop?: AbortController; nativeSignal?: AbortSignal;
    comments?: Readonly<Record<string, string>>; initialNames?: readonly string[]; unknownFirstWriterStart?: boolean; source?: DeploymentBackupManifestV1 }> = {}) {
    const source = options.source ?? manifest;
    let names = new Set(options.initialNames ?? ['app']);
    const comments = new Map(Object.entries(options.comments ?? {}));
    let startCount = 0;
    let writersRunning = true;
    let nativeSignal = options.nativeSignal;
    let callsAfterAbort = 0;
    const effects: string[] = [];
    // Substitute only native process, streaming and P41 health IO. All restore decisions and SQL remain real.
    const execute = async (request: DeploymentRestoreNativeRequestV1): Promise<DeploymentRestoreNativeResultV1> => {
        if (nativeSignal?.aborted) {
            callsAfterAbort++;
            throw Object.assign(new Error('cancelled'), { code: 'cancelled' });
        }
        const argv = request.kind === 'service' ? request.argv : request.kind === 'restic' ? request.request.argv : [];
        const retiresLogin = request.kind === 'service' && typeof request.stdin === 'string'
            && request.stdin.includes(' NOLOGIN PASSWORD NULL');
        effects.push(`${request.kind}:${argv.join(' ')}${retiresLogin ? ' NOLOGIN PASSWORD NULL' : ''}`);
        if (retiresLogin && options.retirementFails) {
            return { ...complete(), exitCode: 2, stderr: 'psql: could not retire temporary login', stderrTruncated: false };
        }
        if (request.kind === 'restic') {
            if (argv.includes('config')) return complete(JSON.stringify({ id: options.wrongRepository ? 'f'.repeat(64) : repositoryId, version: 2 }));
            if (argv.includes('snapshots')) return complete(JSON.stringify([{ id: source.snapshot.snapshotId, tree: source.snapshot.treeId,
                hostname: source.snapshot.hostname, time: source.snapshot.time, paths: source.snapshot.paths, tags: source.snapshot.tags }]));
            if (argv.includes('blob')) return complete(JSON.stringify({ nodes: [{ name: source.snapshot.paths[0]!.slice(1), type: 'file', size: 123 }] }));
            return { ...complete(), stdoutChecksumSha256: checksum, stdoutBytes: 123 };
        }
        if (request.kind === 'restoreStream') return { ...complete(), exitCode: options.streamFails ? 1 : 0,
            ...(options.streamFails ? { stderr: options.streamStderr ?? 'pg_restore: native import failed [REDACTED]', stderrTruncated: false } : {}),
            producer: { exitCode: 0, checksumSha256: checksum, bytes: 123 } };
        if (request.kind === 'health') return { kind: 'health', status: options.healthFails ? 'unhealthy' : 'healthy' };
        if (request.kind === 'writers') {
            writersRunning = request.operation === 'start';
            if (request.operation === 'stop') options.abortAfterWriterStop?.abort();
            if (request.operation === 'start' && ++startCount === 1 && options.unknownFirstWriterStart) return { kind: 'outcome_unknown' };
            return complete();
        }
        if (argv[0] === 'createdb') {
            if (names.has('restore_stage')) return { ...complete(), exitCode: 1 };
            names.add('restore_stage'); return complete();
        }
        if (request.kind === 'integrity') return options.integrityUnavailable
            ? { kind: 'unavailable', reason: 'amcheck_extension_missing', nextAction: 'installAmcheckAndRunIntegrityCheck' }
            : { ...complete(), exitCode: options.integrityFails ? 1 : 0 };
        const sql = argv.at(-1) ?? '';
        if (sql.startsWith('SELECT current_user =')) return complete('t');
        // restoreAccess.test.ts asks PostgreSQL itself who may do what.
        if (sql.startsWith('SELECT pg_catalog.json_build_object(')) return complete('{"version":160000,"rights":[],"roles":[],"settings":[]}');
        if (sql.startsWith('SELECT EXISTS (SELECT 1 FROM pg_catalog.pg_extension')) return complete('f');
        // What PostgreSQL answers here is proven on a real server in restoreCopies.integration.test.ts.
        const comment = /^COMMENT ON DATABASE "([^"]+)" IS '(.*)'$/u.exec(sql);
        if (comment) { comments.set(comment[1]!, comment[2]!); return complete(); }
        if (sql.startsWith('SELECT COALESCE(pg_catalog.json_agg(')) return complete(JSON.stringify([...names]
            .flatMap(name => comments.get(name)?.startsWith('{"mark":"happier.restoreCopy"') ? [{ name, mark: comments.get(name) }] : [])));
        if (sql.startsWith('SELECT')) return options.unknownObservation && names.has('restore_old') ? { kind: 'outcome_unknown' }
            : complete(JSON.stringify([...names]));
        const dropped = /^DROP DATABASE "([^"]+)"$/u.exec(sql);
        if (dropped) return names.delete(dropped[1]!) ? complete() : { ...complete(), exitCode: 1 };
        const match = /ALTER DATABASE "([^"]+)" RENAME TO "([^"]+)"/u.exec(sql);
        if (match) {
            if (writersRunning) return { ...complete(), exitCode: 1 };
            const [, from, to] = match;
            if (!names.has(from!) || names.has(to!)) return { ...complete(), exitCode: 1 };
            if (options.failSecondRename && from === 'restore_stage') return { ...complete(), exitCode: 1 };
            names.delete(from!); names.add(to!);
            if (from === 'app') options.abortAfterFirstRename?.abort();
            if (from === 'restore_stage') options.abortAfterActivation?.abort();
            if (options.unknownActivation && from === 'restore_stage') return { kind: 'outcome_unknown' };
        }
        return complete();
    };
    return { execute, effects, get names() { return [...names].sort(); }, get writersRunning() { return writersRunning; },
        get callsAfterAbort() { return callsAfterAbort; }, setNativeSignal(signal: AbortSignal) { nativeSignal = signal; } };
}

describe('MySQL fresh restore', () => {
    const source: DeploymentMysqlBackupV1['source'] = { ...manifest, kind: 'dump', producerChecksumSha256: checksum,
        mysql: { family: 'mysql', version: '8.4.0', imageConfigDigest: `sha256:${'f'.repeat(64)}`,
            objects: { tables: ['accounts'], views: ['visible_accounts'], triggers: ['record_change'],
                procedures: [], functions: [], events: [] } },
        snapshot: { ...manifest.snapshot, paths: ['/db.sql'] } };
    const fresh = { environmentId: 'source', revision: 2, service: 'db', adapter: 'mysql-v1',
        database: 'app', family: 'mysql', targetName: 'private-restore', volumeName: 'private-data', hasMeaningfulData: false } as const;
    const configuration = { ...safetyBackup().configuration, ownership: { environmentId: 'source', prefix: 'source' } };
    const capture = { source, sourceFormat: 'mysqlSql', target: { service: 'db', adapter: 'mysql-v1', database: 'app' },
        repository: { repository: '/repository' }, configuration } as const;

    it('retains only the verified same-family native target through prepare and confirm', async () => {
        const resolution = owners.resolveDeploymentRestoreCaptureV1({ environmentId: 'source', restoreBackupId: snapshotId,
            capture, destination: fresh });
        expect(resolution).toMatchObject({ kind: 'resolved', capture: { source, sourceFormat: 'mysqlSql', destination: fresh } });
        if (resolution.kind !== 'resolved') throw new Error('Expected the exact MySQL capture');
        const native = boundary({ source });
        const targetOperations: DeploymentRestoreNativeRequestV1[] = [];
        const input = { ...resolution.capture, operationId: 'prepare-mysql', access, signal: new AbortController().signal,
            async execute(request: DeploymentRestoreNativeRequestV1) {
                if (request.kind === 'restic') return native.execute(request);
                targetOperations.push(request);
                return { ...complete(), producer: { exitCode: 0, bytes: 123, checksumSha256: checksum } };
            },
        };
        const prepare = await owners.prepareDeploymentRestoreV1(input);
        expect(targetOperations).toEqual([]);
        expect(DeploymentRestorePreparationV1Schema.parse({ prepared: { ...prepare, repository: capture.repository }, configuration }))
            .toMatchObject({ prepared: { source, sourceFormat: 'mysqlSql', destination: fresh } });
        await expect(owners.confirmDeploymentRestoreV1({ ...input, prepare, runProtectedStage: effect => effect() }))
            .resolves.toMatchObject({ kind: 'restored', verified: true, nextAction: 'none', destination: fresh });
        expect(targetOperations).toEqual([expect.objectContaining({ kind: 'mysqlFresh', operation: 'restore',
            destination: fresh, operationId: 'prepare-mysql', metadata: source.mysql,
            producer: expect.objectContaining({ argv: expect.arrayContaining(['dump', snapshotId, '/db.sql']) }),
            expectedPayload: { bytes: 123, checksumSha256: checksum } })]);
    });

    it.each(['backup_integrity_failed', 'outcome_unknown'])('requires a fresh target after %s and refuses a substituted receipt', async code => {
        const native = boundary({ source });
        const input = { source, sourceFormat: 'mysqlSql', destination: fresh, operationId: 'prepare-mysql', access,
            signal: new AbortController().signal,
            async execute(request: DeploymentRestoreNativeRequestV1) {
                if (request.kind === 'restic') return native.execute(request);
                if (code === 'backup_integrity_failed') throw Object.assign(new Error(code), { code });
                return { kind: 'outcome_unknown' as const };
            },
        } as const;
        const prepare = await owners.prepareDeploymentRestoreV1(input);
        const confirm = { ...input, prepare, runProtectedStage: <T>(effect: () => Promise<T>) => effect() };
        await expect(owners.confirmDeploymentRestoreV1({ ...confirm,
            source: { ...source, mysql: { ...source.mysql, version: '9.0.0' } } })).rejects.toMatchObject({ code: 'stale_input' });
        await expect(owners.confirmDeploymentRestoreV1({ ...confirm,
            destination: { ...fresh, family: 'mariadb' } })).rejects.toMatchObject({ code: 'stale_input' });
        await expect(owners.confirmDeploymentRestoreV1(confirm)).resolves.toMatchObject({
            kind: 'notActivated', verified: false, nextAction: 'retryFreshDatabaseRestore', code,
            destination: fresh, steps: [{ id: 'safety', status: 'skipped' }, { id: 'restore', status: 'failed' }],
        });
    });
});

describe('MongoDB logical restore', () => {
    const source = { ...manifest, kind: 'dump' as const, producerChecksumSha256: checksum,
        snapshot: { ...manifest.snapshot, paths: ['/db.archive.gz'] } };
    const destination = { environmentId: 'source', revision: 2, service: 'db', adapter: 'mongo-v1' as const,
        database: 'app', hasMeaningfulData: false, writerServices: ['api'] };
    const configuration = { ...safetyBackup().configuration, ownership: { environmentId: 'source', prefix: 'source' } };
    const capture = { source, sourceFormat: 'mongoArchive' as const, target: { service: 'db', adapter: 'mongo-v1' as const, database: 'app' },
        repository: { repository: '/repository' }, configuration };

    it('resolves, prepares, stops writers, verifies payload checksum, and confirms health for mongo-v1', async () => {
        const resolution = owners.resolveDeploymentRestoreCaptureV1({ environmentId: 'source', restoreBackupId: snapshotId,
            capture, destination });
        expect(resolution).toMatchObject({ kind: 'resolved', capture: { source, sourceFormat: 'mongoArchive', destination } });
        if (resolution.kind !== 'resolved') throw new Error('Expected the exact MongoDB capture');
        // Cross-environment copy is refused for mongo-v1.
        expect(owners.resolveDeploymentRestoreCaptureV1({ environmentId: 'other', restoreBackupId: snapshotId,
            capture, destination: { ...destination, environmentId: 'other' },
            copy: { source: { environmentId: 'source', service: 'db', adapter: 'mongo-v1', database: 'app' },
                destination: { environmentId: 'other', service: 'db', adapter: 'mongo-v1', database: 'app' } } }))
            .toEqual({ kind: 'refused', code: 'unsupported_action' });

        const native = boundary({ source });
        const observedRequests: DeploymentRestoreNativeRequestV1[] = [];
        const input = { ...resolution.capture, operationId: 'prepare-mongo', access, signal: new AbortController().signal,
            async execute(request: DeploymentRestoreNativeRequestV1) {
                if (request.kind === 'restic') return native.execute(request);
                observedRequests.push(request);
                if (request.kind === 'health') return { kind: 'health' as const, status: 'healthy' as const };
                if (request.kind === 'mongoRestore') return { ...complete(), producer: { exitCode: 0, bytes: 123, checksumSha256: checksum } };
                return complete();
            },
        };
        const prepare = await owners.prepareDeploymentRestoreV1(input);
        expect(observedRequests).toEqual([]);
        expect(DeploymentRestorePreparationV1Schema.parse({ prepared: { ...prepare, repository: capture.repository }, configuration }))
            .toMatchObject({ prepared: { source, sourceFormat: 'mongoArchive', destination } });
        await expect(owners.confirmDeploymentRestoreV1({ ...input, prepare, runProtectedStage: effect => effect() }))
            .resolves.toMatchObject({ kind: 'restored', verified: true, nextAction: 'none', destination });
        expect(observedRequests).toEqual([
            { kind: 'writers', operation: 'stop', services: ['api'] },
            expect.objectContaining({ kind: 'mongoRestore', destination,
                producer: expect.objectContaining({ argv: expect.arrayContaining(['dump', snapshotId, '/db.archive.gz']) }) }),
            { kind: 'writers', operation: 'start', services: ['api'] },
            { kind: 'health', service: 'db' },
            { kind: 'health', service: 'api' },
        ]);
    });

    it('requires safety backup when hasMeaningfulData is true and reports checksum mismatch as recoveryRequired', async () => {
        const native = boundary({ source });
        await expect(owners.prepareDeploymentRestoreV1({
            source, sourceFormat: 'mongoArchive', destination: { ...destination, hasMeaningfulData: true },
            operationId: 'prepare-mongo-meaningful', access, signal: new AbortController().signal, execute: native.execute,
        })).rejects.toMatchObject({ code: 'backup_required' });

        const input = { source, sourceFormat: 'mongoArchive' as const, destination, operationId: 'prepare-mongo-mismatch',
            access, signal: new AbortController().signal,
            async execute(request: DeploymentRestoreNativeRequestV1) {
                if (request.kind === 'restic') return native.execute(request);
                if (request.kind === 'mongoRestore') return { ...complete(), producer: { exitCode: 0, bytes: 123, checksumSha256: '0'.repeat(64) } };
                return complete();
            },
        };
        const prepare = await owners.prepareDeploymentRestoreV1(input);
        await expect(owners.confirmDeploymentRestoreV1({ ...input, prepare, runProtectedStage: effect => effect() }))
            .resolves.toMatchObject({ kind: 'recoveryRequired', verified: false, code: 'backup_integrity_failed', nextAction: 'checkServiceHealth' });
    });

    it.each([false, true])('saves what the app wrote until Confirm stopped it, before it replaces the data (copy fails: %s)', async copyFails => {
        const native = boundary({ source });
        // MongoDB itself: the app writes while it runs, a dump reads what is there, the import drops it.
        let documents = ['before the check'], appRuns = true, saved: readonly string[] | undefined;
        const write = (document: string) => { if (appRuns) documents.push(document); };
        const dump = safetyBackup();
        const safety: DeploymentBackupRunInputV1 = { ...dump, environmentId: 'source', configuration,
            data: [{ engine: 'mongo', service: 'db', logicalBackup: { adapter: 'mongo-v1', database: 'app' } }],
            restoreTargets: [{ service: 'db', adapter: 'mongo-v1', database: 'app' }],
            async execute(request, backupSource) {
                const result = await dump.execute(request, backupSource);
                if (request.argv.includes('backup')) {
                    if (copyFails) throw Object.assign(new Error('The destination refused the copy'), { code: 'backup_failed' });
                    saved = [...documents];
                    write('while the copy is made');
                }
                return result.kind === 'completed' ? { ...result, stdout: result.stdout
                    .replaceAll('happier-env-target', 'happier-env-source').replaceAll('env:target', 'env:source')
                    .replaceAll('db.dump', 'db.archive.gz') } : result;
            } };
        const input = { source, sourceFormat: 'mongoArchive' as const, destination: { ...destination, hasMeaningfulData: true },
            operationId: 'restore-mongo-window', access, signal: new AbortController().signal, safetyBackup: safety,
            async execute(request: DeploymentRestoreNativeRequestV1) {
                if (request.kind === 'restic') return native.execute(request);
                if (request.kind === 'writers') appRuns = request.operation === 'start';
                if (request.kind === 'health') return { kind: 'health' as const, status: 'healthy' as const };
                if (request.kind === 'mongoRestore') {
                    documents = ['from the backup'];
                    return { ...complete(), producer: { exitCode: 0, bytes: 123, checksumSha256: checksum } };
                }
                return complete();
            },
        };
        const prepare = await owners.prepareDeploymentRestoreV1(input);
        expect(prepare).not.toHaveProperty('safetyBackup');
        write('between Check backup and Replace data');
        const result = await owners.confirmDeploymentRestoreV1({ ...input, prepare, runProtectedStage: effect => effect() });
        expect(appRuns).toBe(true);
        if (copyFails) {
            expect(result).toMatchObject({ kind: 'notActivated', verified: false, nextAction: 'none', code: 'backup_failed' });
            expect(documents).toEqual(['before the check', 'between Check backup and Replace data']);
            return;
        }
        expect(documents).toEqual(['from the backup']);
        expect(saved).toEqual(['before the check', 'between Check backup and Replace data']);
        expect(result).toMatchObject({ kind: 'restored', verified: true, safetyBackup: { kind: 'verified',
            manifests: [{ snapshot: { snapshotId: 'e'.repeat(64) } }],
            restoreCaptures: [{ sourceFormat: 'mongoArchive', target: { service: 'db', adapter: 'mongo-v1', database: 'app' } }] } });
        // The finished restore is what offers this copy again under "Restore a backup".
        expect(readDeploymentBackupReceiptV1({ actionId: DEPLOYMENT_BACKUP_RESTORE_ACTION_ID_V1, operationId: 'confirm', result: {
            kind: result.kind, verified: result.verified, nextAction: result.nextAction, evidence: result } }))
            .toMatchObject({ operationId: 'confirm', manifests: [{ snapshot: { snapshotId: 'e'.repeat(64) } }] });
        // Without the destination for the copy nothing stops and nothing is replaced.
        await expect(owners.confirmDeploymentRestoreV1({ ...input, safetyBackup: undefined, prepare, runProtectedStage: effect => effect() }))
            .rejects.toMatchObject({ code: 'backup_required' });
    });
});

it.each([false, true])('records sqlite source validation within safety (fails=%s)', async fails => {
    const native = boundary();
    const input: DeploymentRestorePrepareInputV1 = {
        operationId: 'sqlite-prepare', source: manifest, sourceFormat: 'sqlite', access,
        destination: { environmentId: 'target', revision: 2, service: 'db', adapter: 'sqlite-v1',
            path: '/data/app.sqlite', stagingVolume: 'sqlite-staging', hasMeaningfulData: false, writerServices: ['web'] },
        signal: new AbortController().signal,
        async execute(request) {
            if (request.kind === 'sqliteStage') return { ...complete(), exitCode: fails ? 1 : 0 };
            return native.execute(request);
        },
    };
    if (fails) {
        await expect(owners.prepareDeploymentRestoreV1(input)).rejects.toMatchObject({ code: 'restore_failed',
            details: { steps: [{ id: 'safety', status: 'failed' }] } });
    } else {
        const receipt = await owners.prepareDeploymentRestoreV1(input);
        expect(receipt.steps?.every(step => DeploymentRestoreStepV1Schema.safeParse(step).success)).toBe(true);
        expect(receipt.steps).toEqual([{ id: 'safety', status: 'skipped' }]);
    }
});

it('restarts SQLite writers when the incumbent snapshot fails before activation', async () => {
    const source = { kind: 'upload', transferId: 'sqlite-upload', sizeBytes: 123, sha256: checksum } as const;
    const sqlite = { environmentId: 'target', revision: 2, service: 'db', adapter: 'sqlite-v1', path: '/data/app.sqlite',
        stagingVolume: 'sqlite-stage', hasMeaningfulData: true, writerServices: ['db'] } as const;
    const operations: string[] = [];
    const native = boundary();
    const capture = {
        source, destination: sqlite, sourceFormat: 'sqlite' as const, signal: new AbortController().signal,
        async execute(request: DeploymentRestoreNativeRequestV1) {
            if (request.kind === 'sqliteStage') return complete();
            if (request.kind === 'sqlite') {
                operations.push(request.operation);
                return { ...complete(), exitCode: request.operation === 'snapshotRecovery' ? 1 : 0 };
            }
            return native.execute(request);
        },
    };
    const dump = safetyBackup();
    const saved: DeploymentBackupRunInputV1 = { ...dump, data: [{ engine: 'sqlite', service: 'db', logicalBackup: { adapter: 'sqlite-v1', path: '/data/app.sqlite' } }],
        async execute(request, backupSource) {
            const answer = await dump.execute(request, backupSource);
            return answer.kind === 'completed' ? { ...answer, stdout: answer.stdout.replaceAll('db.dump', 'db.sqlite') } : answer;
        } };
    const prepare = await owners.prepareDeploymentRestoreV1({ ...capture, operationId: 'sqlite-restore', safetyBackup: saved });
    const result = await owners.confirmDeploymentRestoreV1({ ...capture, safetyBackup: saved, prepare, runProtectedStage: effect => effect() });
    expect(result).toMatchObject({ kind: 'notActivated', nextAction: 'none', code: 'restore_failed' });
    expect(operations).toEqual(['admitStage', 'snapshotRecovery']);
    expect(native.writersRunning).toBe(true);
});

it('restores a saved SQLite snapshot into its missing file and skips the safety copy', async () => {
    const source = { ...manifest, snapshot: { ...manifest.snapshot, paths: ['/db.sqlite'] } };
    const destination = { environmentId: 'target', revision: 2, service: 'db', adapter: 'sqlite-v1',
        path: '/data/app.sqlite', stagingVolume: 'sqlite-stage', hasMeaningfulData: false, writerServices: [] } as const;
    const native = boundary({ source });
    let stagedSnapshot: string | undefined;
    let liveFile: string | undefined;
    const capture = { source, destination, sourceFormat: 'sqlite' as const, access, signal: new AbortController().signal,
        async execute(request: DeploymentRestoreNativeRequestV1) {
            if (request.kind === 'sqliteStage') {
                expect(request.source).toEqual(source);
                stagedSnapshot = source.snapshot.snapshotId;
                return complete();
            }
            if (request.kind === 'sqlite') {
                if (request.operation === 'admitStage') expect(stagedSnapshot).toBe(source.snapshot.snapshotId);
                else if (request.operation === 'requireAbsent') expect(liveFile).toBeUndefined();
                else if (request.operation === 'activate') liveFile = stagedSnapshot;
                else throw new Error(`Unexpected native SQLite operation: ${request.operation}`);
                return complete();
            }
            return native.execute(request);
        },
    };
    const prepare = await owners.prepareDeploymentRestoreV1({ ...capture, operationId: 'saved-sqlite-restore' });
    expect(prepare.steps).toEqual([{ id: 'safety', status: 'skipped' }]);
    expect(liveFile).toBeUndefined();
    const result = await owners.confirmDeploymentRestoreV1({ ...capture, prepare, runProtectedStage: effect => effect() });
    expect(result).toMatchObject({ kind: 'restored', verified: true, steps: expect.arrayContaining([
        { id: 'safety', status: 'skipped' }, { id: 'restore', status: 'completed' },
    ]) });
    expect(liveFile).toBe(source.snapshot.snapshotId);
});

it('replaces no SQLite database the app created after the restore found none', async () => {
    const source = { kind: 'upload', transferId: 'sqlite-upload', sizeBytes: 123, sha256: checksum } as const;
    const none = { environmentId: 'target', revision: 2, service: 'db', adapter: 'sqlite-v1', path: '/data/app.sqlite',
        stagingVolume: 'sqlite-stage', hasMeaningfulData: false, writerServices: ['db'] } as const;
    const operations: string[] = [];
    const native = boundary();
    const capture = {
        source, destination: none, sourceFormat: 'sqlite' as const, signal: new AbortController().signal,
        async execute(request: DeploymentRestoreNativeRequestV1) {
            if (request.kind === 'sqliteStage') return complete();
            if (request.kind !== 'sqlite') return native.execute(request);
            operations.push(request.operation);
            if (request.operation !== 'requireAbsent') return complete();
            expect(native.writersRunning).toBe(false);
            throw Object.assign(new Error('The app created its database'), { code: 'stale_input' });
        },
    };
    const prepare = await owners.prepareDeploymentRestoreV1({ ...capture, operationId: 'sqlite-restore' });
    expect(await owners.confirmDeploymentRestoreV1({ ...capture, prepare, runProtectedStage: effect => effect() }))
        .toMatchObject({ kind: 'notActivated', code: 'stale_input' });
    expect(operations).toEqual(['admitStage', 'requireAbsent']);
    expect(native.writersRunning).toBe(true);
});

async function prepare(native: ReturnType<typeof boundary>, overrides: Partial<DeploymentRestorePrepareInputV1> = {}) {
    return owners.prepareDeploymentRestoreV1({ operationId: 'prepare-1', source: manifest, sourceFormat: 'postgresCustom', destination, access, signal: new AbortController().signal,
        execute: native.execute, ...overrides });
}
async function confirm(native: ReturnType<typeof boundary>, receipt: DeploymentRestorePrepareReceiptV1, overrides: Partial<DeploymentRestoreConfirmInputV1> = {}) {
    return owners.confirmDeploymentRestoreV1({ prepare: receipt, source: manifest, sourceFormat: 'postgresCustom', destination, access, signal: new AbortController().signal,
        execute: native.execute,
        // Host port only: real cancellation forwarding is exercised by the CLI
        // composed test through createMachineNativeEffectAdmission, not emulated here.
        runProtectedStage: effect => effect(), ...overrides });
}

describe('exact PostgreSQL restore semantic owner', () => {
    it('prepares an admitted SQL upload without repository credentials or effects', async () => {
        const native = boundary();
        const source = { kind: 'upload', transferId: 'completed-requester-upload', sizeBytes: 48,
            sha256: '7'.repeat(64) } as const;
        // The finite-transfer owner lends this host-private capture. Reflect
        // crosses the currently unsupported runtime variant, rather than
        // fabricating a repository manifest or weakening production types.
        const receipt: unknown = await Reflect.apply(owners.prepareDeploymentRestoreV1, undefined, [{
            operationId: 'upload-prepare', source, sourceFormat: 'postgresSql', destination,
            signal: new AbortController().signal, execute: native.execute,
        }]);
        expect(receipt).toMatchObject({ kind: 'prepared', source, sourceFormat: 'postgresSql', destination });
        expect(native.effects).toEqual([]);
        expect(receipt).not.toHaveProperty('repository');
    });

    it.each([false, true])('distinguishes failed volume staging from an unverified volume switch (staging fails=%s)', async stageFails => {
        const volumeSource: DeploymentBackupManifestV1 = { ...manifest, kind: 'volume', producerChecksumSha256: undefined,
            snapshot: { ...manifest.snapshot, paths: ['/happier/source'],
                tags: ['happier', 'env:source', 'src:main', 'kind:volume'] } };
        const volumeDestination = { environmentId: 'target', revision: 2, service: 'web', adapter: 'volume-v1' as const,
            volume: 'content', currentVolume: 'old-content', stagingVolume: 'new-content', hasMeaningfulData: false,
            writerServices: ['web'], runningServices: ['web'] };
        const native = boundary({ source: volumeSource });
        const switches: string[] = [];
        const execute: DeploymentRestorePrepareInputV1['execute'] = async request => {
            if (request.kind === 'stageVolume') return { ...complete(), exitCode: stageFails ? 1 : 0 };
            if (request.kind === 'switchVolume') {
                switches.push(request.physicalName);
                throw Object.assign(new Error('Engine activation unavailable'), { code: 'native_failed',
                    failureCause: { phase: request.physicalName === volumeDestination.stagingVolume
                        ? 'deployment.native.compose.native_compose_command_failed' : 'deployment.native.rollback.failed',
                        errorClass: 'Error', errorCode: 'native_compose_command_failed', httpStatus: null } });
            }
            return native.execute(request);
        };
        const capture = { source: volumeSource, sourceFormat: 'volume' as const, destination: volumeDestination, access,
            signal: new AbortController().signal, execute };
        const prepared = await owners.prepareDeploymentRestoreV1({ ...capture, operationId: 'volume-restore' });
        const result = await owners.confirmDeploymentRestoreV1({ ...capture, prepare: prepared, runProtectedStage: effect => effect() });
        if (stageFails) {
            expect(result).toMatchObject({ kind: 'notActivated', nextAction: 'none', verified: false, code: 'restore_failed' });
            expect(switches).toEqual([]);
            return;
        }
        expect(result).toMatchObject({ kind: 'recoveryRequired', verified: false, nextAction: 'restorePreviousVolume',
            destination: { currentVolume: 'old-content', stagingVolume: 'new-content' }, code: 'restore_failed', replacedCopy: { name: 'new-content' },
            failureCause: { phase: 'deployment.native.compose.native_compose_command_failed',
                errorCode: 'native_compose_command_failed' } });
        expect(switches).toEqual(['new-content', 'old-content']);
    });

    it('restores a volume of an app that declares no health check, and says its health was not read', async () => {
        const volumeSource: DeploymentBackupManifestV1 = { ...manifest, kind: 'volume', producerChecksumSha256: undefined,
            snapshot: { ...manifest.snapshot, paths: ['/happier/source'], tags: ['happier', 'env:source', 'src:main', 'kind:volume'] } };
        const volumeDestination = { environmentId: 'target', revision: 2, service: 'web', adapter: 'volume-v1' as const,
            volume: 'content', currentVolume: 'old-content', stagingVolume: 'new-content', hasMeaningfulData: false,
            writerServices: ['web'], runningServices: ['web'] };
        const native = boundary({ source: volumeSource });
        const switches: string[] = [];
        const capture = { source: volumeSource, sourceFormat: 'volume' as const, destination: volumeDestination, access,
            signal: new AbortController().signal, async execute(request: DeploymentRestoreNativeRequestV1): Promise<DeploymentRestoreNativeResultV1> {
                if (request.kind === 'stageVolume') return complete();
                if (request.kind !== 'switchVolume') return native.execute(request);
                switches.push(request.physicalName);
                return { kind: 'health', status: 'unverified' };
            } };
        const prepared = await owners.prepareDeploymentRestoreV1({ ...capture, operationId: 'volume-restore' });
        const result = await owners.confirmDeploymentRestoreV1({ ...capture, prepare: prepared, runProtectedStage: effect => effect() });
        expect(result).toMatchObject({ kind: 'restored', nextAction: 'none' });
        expect(result.steps?.at(-1)).toEqual({ id: 'health', status: 'skipped' });
        expect(switches).toEqual(['new-content']);
    });

    it.each((['postgres-v1', 'sqlite-v1', 'volume-v1'] as const).flatMap(adapter => (['nothing', 'copy', 'stop'] as const).map(fails => ({ adapter, fails }))))(
        'saves what the app wrote until Confirm stopped it, before $adapter data is replaced (fails: $fails)', async ({ adapter, fails }) => {
        const service = 'db', app = ['db', 'web', 'worker'], volume = adapter === 'volume-v1', file = adapter === 'sqlite-v1' ? 'db.sqlite' : 'db.dump';
        const own = { environmentId: 'target', revision: 2, service, hasMeaningfulData: true };
        const target = adapter === 'postgres-v1' ? { ...destination, ...own, adapter, writerServices: ['web', 'worker'] }
            : adapter === 'sqlite-v1' ? { ...own, adapter, path: '/data/app.sqlite', stagingVolume: 'sqlite-stage', writerServices: app }
                : { ...own, adapter, volume: 'content', currentVolume: 'old-content', stagingVolume: 'new-content', writerServices: app, runningServices: app };
        const source: DeploymentBackupManifestV1 = volume ? { ...manifest, kind: 'volume', producerChecksumSha256: undefined, snapshot: { ...manifest.snapshot,
            paths: ['/happier/source'], tags: ['happier', 'env:source', 'src:main', 'kind:volume'] } }
            : { ...manifest, snapshot: { ...manifest.snapshot, paths: [`/${file}`] } };
        const native = boundary({ source });
        const data = ['before the check'], events: string[] = [];
        let appRuns = true, saved: readonly string[] | undefined;
        const write = (row: string) => { if (appRuns) data.push(row); };
        const dump = safetyBackup();
        const safety: DeploymentBackupRunInputV1 = { ...dump,
            ...(volume ? { data: [], configuration: { ...dump.configuration, sources: [{ kind: 'volume', sourceId: 'main', service, volume: 'content', consistency: 'stopDuringCopy' }] } }
                : adapter === 'sqlite-v1' ? { data: [{ engine: 'sqlite', service, logicalBackup: { adapter, path: '/data/app.sqlite' } }] } : {}),
            async execute(request, backupSource) {
                const result = await dump.execute(request, backupSource);
                if (request.argv.includes('backup')) {
                    if (fails === 'copy') throw Object.assign(new Error('The destination refused the copy'), { code: 'backup_failed' });
                    events.push('save'); saved = [...data];
                    write('while the copy is made');
                }
                return result.kind === 'completed' ? { ...result, stdout: volume
                    ? result.stdout.replaceAll('/db.dump', '/happier/source').replaceAll('kind:dump', 'kind:volume') : result.stdout.replaceAll('db.dump', file) } : result;
            } };
        const input = { source, sourceFormat: volume ? 'volume' as const : adapter === 'sqlite-v1' ? 'sqlite' as const : 'postgresCustom' as const,
            destination: target, operationId: 'restore-window', access, signal: new AbortController().signal, safetyBackup: safety,
            async execute(request: DeploymentRestoreNativeRequestV1): Promise<DeploymentRestoreNativeResultV1> {
                if (request.kind === 'writers') {
                    events.push(`${request.operation} ${request.services.join()}`);
                    if (fails === 'stop' && request.operation === 'stop') {
                        throw Object.assign(new Error('worker did not stop'), { code: 'service_not_stopped', details: { service: 'worker' } });
                    }
                    appRuns = request.operation === 'start';
                }
                if (request.kind === 'sqlite' && request.operation === 'activate' || request.kind === 'switchVolume'
                    || request.kind === 'service' && request.argv.some(value => value.includes('RENAME TO "restore_old"'))) events.push('replace');
                if (request.kind === 'switchVolume') { appRuns = true; return { kind: 'health', status: 'healthy' }; }
                return request.kind === 'stageVolume' || request.kind === 'sqliteStage' || request.kind === 'sqlite' ? complete() : native.execute(request);
            } };
        const prepared = await owners.prepareDeploymentRestoreV1(input);
        expect(prepared).not.toHaveProperty('safetyBackup');
        write('between Check backup and Replace data');
        const result = await owners.confirmDeploymentRestoreV1({ ...input, prepare: prepared, runProtectedStage: effect => effect() });
        const stopped = `stop ${target.writerServices.join()}`, started = `start ${target.writerServices.join()}`;
        expect(appRuns).toBe(true);
        if (fails !== 'nothing') {
            // Nothing is replaced without its copy or beside a running service, and the app runs again as it was.
            expect(result).toMatchObject({ kind: 'notActivated', verified: false, nextAction: 'none',
                ...(fails === 'copy' ? { code: 'backup_failed' } : { code: 'service_not_stopped', runningService: 'worker' }) });
            expect(events).toEqual([stopped, started]);
            return;
        }
        expect(saved).toEqual(['before the check', 'between Check backup and Replace data']);
        expect(events).toEqual([stopped, 'save', 'replace', ...(volume ? [] : [started])]);
        expect(result).toMatchObject({ kind: 'restored', safetyBackup: { manifests: [{ snapshot: { snapshotId: 'e'.repeat(64) } }] } });
        // Without the destination for the copy nothing stops and nothing is replaced.
        events.length = 0;
        await expect(owners.confirmDeploymentRestoreV1({ ...input, safetyBackup: undefined, prepare: prepared, runProtectedStage: effect => effect() }))
            .rejects.toMatchObject({ code: 'backup_required' });
        expect(events).toEqual([]);
    });

    it.each((['postgres-v1', 'sqlite-v1', 'volume-v1'] as const).flatMap(adapter => (['crashes', 'startRefused', 'cannotBeRead'] as const).map(how => ({ adapter, how }))))(
        'keeps restored $adapter data and names a service that only connects to it and does not come up ($how)', async ({ adapter, how }) => {
        const service = 'db', app = ['db', 'web', 'worker'], volume = adapter === 'volume-v1', file = adapter === 'sqlite-v1' ? 'db.sqlite' : 'db.dump';
        const own = { environmentId: 'target', revision: 2, service, hasMeaningfulData: false };
        const target = adapter === 'postgres-v1' ? { ...destination, ...own, adapter, writerServices: ['web', 'worker'] }
            : adapter === 'sqlite-v1' ? { ...own, adapter, path: '/data/app.sqlite', stagingVolume: 'sqlite-stage', writerServices: app }
                : { ...own, adapter, volume: 'content', currentVolume: 'old-content', stagingVolume: 'new-content', writerServices: app, runningServices: app };
        const source: DeploymentBackupManifestV1 = volume ? { ...manifest, kind: 'volume', producerChecksumSha256: undefined, snapshot: { ...manifest.snapshot,
            paths: ['/happier/source'], tags: ['happier', 'env:source', 'src:main', 'kind:volume'] } }
            : { ...manifest, snapshot: { ...manifest.snapshot, paths: [`/${file}`] } };
        const native = boundary({ source });
        const switched: string[] = [], control: string[] = [];
        const input = { source, sourceFormat: volume ? 'volume' as const : adapter === 'sqlite-v1' ? 'sqlite' as const : 'postgresCustom' as const,
            destination: target, operationId: 'restore-client', access, signal: new AbortController().signal,
            async execute(request: DeploymentRestoreNativeRequestV1): Promise<DeploymentRestoreNativeResultV1> {
                if (request.kind === 'switchVolume') { switched.push(request.physicalName); return { kind: 'health', status: 'unverified', notStarted: ['web'] }; }
                if (request.kind === 'writers') {
                    control.push(request.operation);
                    if (request.operation === 'start' && how === 'startRefused') { await native.execute(request); return { kind: 'outcome_unknown' }; }
                }
                if (request.kind === 'health' && request.service === 'web') {
                    if (how === 'cannotBeRead') throw Object.assign(new Error('gone'), { code: 'deployment_generation_unavailable' });
                    return { kind: 'health', status: 'unhealthy' };
                }
                if (request.kind === 'sqlite') control.push(request.operation);
                return request.kind === 'stageVolume' || request.kind === 'sqliteStage' || request.kind === 'sqlite' ? complete() : native.execute(request);
            } };
        const prepared = await owners.prepareDeploymentRestoreV1(input);
        const result = await owners.confirmDeploymentRestoreV1({ ...input, prepare: prepared, runProtectedStage: effect => effect() });
        expect(result).toMatchObject({ kind: 'restored', notStarted: ['web'] });
        // It doesn't read as a full success, and nothing went back to the replaced data.
        expect(result.steps).toContainEqual({ id: 'health', status: 'failed' });
        if (volume) expect(switched).toEqual(['new-content']);
        else expect(control.filter(step => step === 'stop' || step === 'recover')).toEqual(['stop']);
    });

    it.each(['unhealthy', 'refused'] as const)('names the restored volume when its own service makes the restore go back (%s)', async how => {
        const target = { environmentId: 'target', revision: 2, service: 'db', hasMeaningfulData: false, adapter: 'volume-v1' as const, volume: 'content',
            currentVolume: 'old-content', stagingVolume: 'new-content', writerServices: ['db', 'web'], runningServices: ['db', 'web'] };
        const source: DeploymentBackupManifestV1 = { ...manifest, kind: 'volume', producerChecksumSha256: undefined, snapshot: { ...manifest.snapshot,
            paths: ['/happier/source'], tags: ['happier', 'env:source', 'src:main', 'kind:volume'] } };
        const native = boundary({ source });
        const input = { source, sourceFormat: 'volume' as const, destination: target, operationId: 'restore-undone', access, signal: new AbortController().signal,
            async execute(request: DeploymentRestoreNativeRequestV1): Promise<DeploymentRestoreNativeResultV1> {
                if (request.kind !== 'switchVolume') return request.kind === 'stageVolume' ? complete() : native.execute(request);
                if (request.physicalName === 'old-content') return { kind: 'health', status: 'unverified' };
                if (how === 'refused') throw Object.assign(new Error('db stopped'), { code: 'restore_failed' });
                return { kind: 'health', status: 'unhealthy' };
            } };
        const prepared = await owners.prepareDeploymentRestoreV1(input);
        // What the app wrote before it went back is in that volume, so the result says where it is.
        expect(await owners.confirmDeploymentRestoreV1({ ...input, prepare: prepared, runProtectedStage: effect => effect() }))
            .toMatchObject({ kind: 'rolledBack', replacedCopy: { name: 'new-content' } });
    });

    it('names the restored database when going back to the one before fails halfway', async () => {
        const native = boundary({ healthFails: true });
        const review = await prepare(native);
        const result = await confirm(native, review, { execute: async request => request.kind === 'service'
            && request.argv.at(-1)?.includes('ALTER DATABASE "restore_old" RENAME TO "app"')
            ? { ...complete(), exitCode: 1, stderr: 'refused', stderrTruncated: false } : native.execute(request) });
        expect(native.names).toEqual(['restore_old', 'restore_stage']);
        expect(result).toMatchObject({ kind: 'recoveryRequired', nextAction: 'restoreRecoveryDatabase', replacedCopy: { name: 'restore_stage' } });
    });

    const mark = (copy: string, restoredAt: string, of: object = {}) => JSON.stringify({ mark: 'happier.restoreCopy',
        environmentId: 'target', service: 'db', database: 'app', copy, restoredAt, ...of });
    it.each(['first', 'earlierRemoved', 'removalFails', 'appNotHealthy', 'appNotChecked', 'databaseNotChecked', 'restoreUndone',
        'copyMadeAfterTheReview', 'backToASafetyBackup'] as const)(
        'keeps the database it replaced and ends only the marked copies the person read about (%s)', async mode => {
        const others = ['happier_x_old', 'renamed_copy', 'reports_old', 'staging_old'];
        const comments: Record<string, string> = mode === 'first' ? {} : {
            happier_1_old: mark('happier_1_old', '2026-12-01T10:00:00.000Z'), happier_2_old: mark('happier_2_old', '2026-12-02T10:00:00.000Z'),
            renamed_copy: mark('happier_0_old', '2026-11-01T10:00:00.000Z'), reports_old: mark('reports_old', '2026-11-01T10:00:00.000Z', { database: 'reports' }),
            staging_old: mark('staging_old', '2026-11-01T10:00:00.000Z', { environmentId: 'staging' }) };
        const native = boundary({ healthFails: mode === 'restoreUndone', comments,
            ...(mode === 'first' ? {} : { initialNames: ['app', 'happier_1_old', 'happier_2_old', ...others] }) });
        const review = await prepare(mode === 'copyMadeAfterTheReview' ? boundary() : native,
            mode === 'backToASafetyBackup' ? {} : { removeEarlierCopies: true });
        if (mode === 'first' || mode === 'backToASafetyBackup' || mode === 'copyMadeAfterTheReview') expect(review).not.toHaveProperty('earlierCopies');
        else expect(review.earlierCopies).toEqual([{ name: 'happier_2_old', restoredAt: '2026-12-02T10:00:00.000Z' },
            { name: 'happier_1_old', restoredAt: '2026-12-01T10:00:00.000Z' }]);
        const result = await confirm(native, review, {
            execute: async request => {
                if (request.kind === 'health' && request.service === 'web' && mode === 'appNotHealthy') return { kind: 'health', status: 'unhealthy' };
                if (request.kind === 'health' && request.service === (mode === 'appNotChecked' ? 'web' : mode === 'databaseNotChecked' ? 'db' : ''))
                    return { kind: 'health', status: 'unverified' };
                if (mode === 'removalFails' && request.kind === 'service' && request.argv.at(-1) === 'DROP DATABASE "happier_2_old"')
                    return { ...complete(), exitCode: 1, stderr: 'database is being accessed by other users', stderrTruncated: false };
                return native.execute(request);
            } });
        const left = mode === 'first' ? [] : others;
        if (mode === 'restoreUndone') {
            // The app may have written to the restored data before it was taken out again: the result names where that stays.
            expect(result).toMatchObject({ kind: 'rolledBack', replacedCopy: { name: 'restore_stage' } });
            expect(result).not.toHaveProperty('earlierCopies');
            expect(native.names).toEqual(['app', 'happier_1_old', 'happier_2_old', 'restore_stage', ...left].sort());
            return;
        }
        expect(result).toMatchObject({ kind: 'restored', verified: true, nextAction: 'none', replacedCopy: { name: 'restore_old' } });
        const kept = mode === 'first' || mode === 'earlierRemoved' ? [] : mode === 'removalFails' ? ['happier_2_old'] : ['happier_2_old', 'happier_1_old'];
        expect(native.names).toEqual(['app', 'restore_old', ...kept, ...left].sort());
        if (kept.length) expect(result.earlierCopies).toEqual({ names: kept,
            ...(mode === 'removalFails' ? { failureCause: expect.objectContaining({ errorCode: 'restore_failed' }) } : {}) });
        else expect(result).not.toHaveProperty('earlierCopies');
        // The copy just made is announced by the next review.
        expect((await prepare(native, { removeEarlierCopies: true })).earlierCopies).toEqual(['restore_old', ...kept]
            .map(name => ({ name, restoredAt: expect.any(String) })));
    });

    it.each(['earlierRemoved', 'removalFails', 'healthNotRead', 'nothingRunning', 'external'] as const)(
        'keeps the volume it replaced and ends the ones earlier restores left (%s)', async mode => {
        const volumeSource: DeploymentBackupManifestV1 = { ...manifest, kind: 'volume', producerChecksumSha256: undefined,
            snapshot: { ...manifest.snapshot, paths: ['/happier/source'], tags: ['happier', 'env:source', 'src:main', 'kind:volume'] } };
        const running = mode === 'nothingRunning' ? [] : ['web'];
        const volumeDestination = { environmentId: 'target', revision: 2, service: 'web', adapter: 'volume-v1' as const,
            volume: 'content', currentVolume: 'old-content', stagingVolume: 'new-content', hasMeaningfulData: false,
            writerServices: running, runningServices: running };
        const native = boundary({ source: volumeSource });
        const effects: string[] = [];
        const capture = { source: volumeSource, sourceFormat: 'volume' as const, destination: volumeDestination, access,
            signal: new AbortController().signal, async execute(request: DeploymentRestoreNativeRequestV1): Promise<DeploymentRestoreNativeResultV1> {
                if (request.kind === 'stageVolume') return complete();
                if (request.kind === 'switchVolume') {
                    effects.push(`switch:${request.physicalName}`);
                    return { kind: 'health', status: mode === 'healthNotRead' ? 'unverified' : 'healthy' };
                }
                if (request.kind === 'replacedVolumes') return complete(JSON.stringify({ 'new-content': { name: 'old-content', restoredAt: '2026-12-02T10:00:00.000Z' },
                    'old-content': { name: 'first-content', restoredAt: '2026-12-01T10:00:00.000Z', ...(mode === 'external' ? { external: true } : {}) } }));
                if (request.kind === 'removeVolume') {
                    effects.push(`remove:${request.physicalName}`);
                    return mode === 'removalFails' ? { ...complete(), exitCode: 1, stderr: 'volume is in use', stderrTruncated: false } : complete();
                }
                return native.execute(request);
            } };
        const prepared = await owners.prepareDeploymentRestoreV1({ ...capture, operationId: 'volume-restore', removeEarlierCopies: true });
        if (mode === 'nothingRunning' || mode === 'external') expect(prepared).not.toHaveProperty('earlierCopies');
        else expect(prepared.earlierCopies).toEqual([{ name: 'first-content', restoredAt: '2026-12-01T10:00:00.000Z' }]);
        const result = await owners.confirmDeploymentRestoreV1({ ...capture, prepare: prepared, runProtectedStage: effect => effect() });
        expect(result).toMatchObject({ kind: 'restored', nextAction: 'none', replacedCopy: { name: 'old-content' } });
        // A failed removal never switches the app back to the old volume.
        expect(effects).toEqual(mode === 'earlierRemoved' || mode === 'removalFails'
            ? ['switch:new-content', 'remove:first-content'] : ['switch:new-content']);
        if (mode === 'earlierRemoved') expect(result).not.toHaveProperty('earlierCopies');
        else expect(result.earlierCopies).toEqual({ names: ['first-content'],
            ...(mode === 'removalFails' ? { failureCause: expect.objectContaining({ errorCode: 'restore_failed' }) } : {}) });
    });

    it('restores PostgreSQL whose service declares no health check', async () => {
        const native = boundary();
        const receipt = await prepare(native, { safetyBackup: safetyBackup() });
        const result = await confirm(native, receipt, { execute: async request => request.kind === 'health'
            ? { kind: 'health', status: 'unverified' } : native.execute(request) });
        expect(result).toMatchObject({ kind: 'restored', nextAction: 'none' });
        expect(result.steps?.at(-1)).toEqual({ id: 'health', status: 'skipped' });
    });

    it.each([false, true])('copies a produced capture using only destination native effects (import failure: %s)', async streamFails => {
        const backup = safetyBackup();
        const produced = await owners.runDeploymentBackupV1({ ...backup,
            restoreTargets: [{ environmentId: backup.environmentId, service: 'db', adapter: 'postgres-v1', database: 'app' }] });
        const capture = produced.restoreCaptures?.[0];
        if (!capture) throw new Error('Expected the original backup producer capture');
        const copyDestination = { ...destination, environmentId: 'copy-target', service: 'copy-db', writerServices: ['preview-web'] };
        const resolved = owners.resolveDeploymentRestoreCaptureV1({ environmentId: copyDestination.environmentId,
            restoreBackupId: capture.source.snapshot.snapshotId, capture, destination: copyDestination,
            copy: { source: { environmentId: capture.source.environmentId, ...capture.target }, destination: copyDestination } });
        expect(resolved.kind).toBe('resolved');
        if (resolved.kind !== 'resolved') throw new Error('Expected admitted copy mapping');
        const native = boundary({ source: capture.source, streamFails });
        // Only native IO is substituted. A source service command would fail this
        // boundary before it could stop writers or rename production databases.
        const execute: DeploymentRestorePrepareInputV1['execute'] = async request => {
            if (request.kind === 'service' || request.kind === 'integrity' || request.kind === 'health')
                expect(request.service).toBe(copyDestination.service);
            if (request.kind === 'restoreStream') expect(request.consumer.service).toBe(copyDestination.service);
            if (request.kind === 'writers') expect(request.services).toEqual(['preview-web']);
            return native.execute(request);
        };
        const prepared = await prepare(native, { ...resolved.capture, execute });
        const result = await confirm(native, prepared, { ...resolved.capture, execute });
        expect(result.kind).toBe(streamFails ? 'notActivated' : 'restored');
        expect(result.source).toEqual(capture.source);
        expect(result.destination).toEqual(copyDestination);
        expect(native.writersRunning).toBe(true);
        expect(native.names).toEqual(streamFails ? ['app', 'restore_stage'] : ['app', 'restore_old']);
    });

    it('resolves and restores an encoded canonical source capture against its matching configuration', async () => {
        const selected = createDeploymentDumpBackupSourceV1('db');
        const source: DeploymentBackupManifestV1 = { ...manifest, sourceId: selected.sourceId,
            snapshot: { ...manifest.snapshot, tags: ['happier', 'env:source', 'kind:dump',
                `src-v1:${encodeURIComponent(selected.sourceId)}`] } };
        const currentDestination = { ...destination, environmentId: 'source' };
        const resolved = owners.resolveDeploymentRestoreCaptureV1({ environmentId: 'source', restoreBackupId: snapshotId,
            destination: currentDestination, capture: { source, sourceFormat: 'postgresCustom',
                target: { service: 'db', adapter: 'postgres-v1', database: 'app' },
                configuration: { ...safetyBackup().configuration, sources: [selected],
                    ownership: { environmentId: 'source', prefix: 'source' } },
                repository: { repository: access.repository } } });
        expect(resolved.kind).toBe('resolved');
        if (resolved.kind !== 'resolved') throw new Error('Expected the encoded source capture to remain restorable');
        const native = boundary({ source });
        const receipt = await prepare(native, resolved.capture);
        expect(await confirm(native, receipt, resolved.capture)).toMatchObject({ kind: 'restored', verified: true,
            source: { sourceId: selected.sourceId, snapshot: { snapshotId } } });
    });

    it('restores an exact retained scheduled manifest through the existing safety and confirmation lifecycle', async () => {
        const backup = safetyBackup();
        const captured = await owners.runDeploymentBackupV1({ ...backup,
            ...{ restoreTargets: [{ environmentId: 'source', service: 'db', adapter: 'postgres-v1' as const, database: 'app' }] } });
        const captures = captured.restoreCaptures;
        expect(captures).toEqual([{ source: captured.manifests[0], sourceFormat: 'postgresCustom',
            target: { service: 'db', adapter: 'postgres-v1', database: 'app' }, configuration: backup.configuration,
            repository: { repository: access.repository } }]);
        const capture = captures?.[0];
        if (!capture) throw new Error('Expected the original scheduled capture');
        const currentConfiguration = { ...backup.configuration, configRevision: 2 };
        const original = owners.resolveDeploymentRestoreCaptureV1({ environmentId: 'target',
            restoreBackupId: capture.source.snapshot.snapshotId, destination, capture });
        expect(original.kind).toBe('resolved');
        if (original.kind !== 'resolved') throw new Error('Expected the original scheduled capture to remain restorable');
        expect(original.capture).toMatchObject({ source: capture.source, configuration: { configRevision: 1 },
            destination: { service: 'db', database: 'app' }, repository: { repository: access.repository } });
        expect(currentConfiguration.configRevision).toBe(2);
        const capturedNative = boundary({ source: capture.source });
        const capturedReceipt = await prepare(capturedNative, original.capture);
        expect(await confirm(capturedNative, capturedReceipt, original.capture)).toMatchObject({ kind: 'restored', verified: true,
            source: { snapshot: { snapshotId: capture.source.snapshot.snapshotId } } });
        const currentDestination = { ...destination, environmentId: 'source' };
        const resolved = owners.resolveDeploymentRestoreCaptureV1({ environmentId: 'source', restoreBackupId: manifest.snapshot.snapshotId,
            destination: currentDestination, ...{ manifest, configuration: { ...currentConfiguration,
                ownership: { environmentId: 'source', prefix: 'source' } },
                repository: { repository: access.repository } } });
        expect(resolved.kind).toBe('resolved');
        if (resolved.kind !== 'resolved') throw new Error('Expected exact retained scheduled source');
        const native = boundary();
        const receipt = await prepare(native, resolved.capture);
        expect(await confirm(native, receipt, resolved.capture)).toMatchObject({ kind: 'restored', verified: true,
            source: { snapshot: { snapshotId } } });
    });

    it('pushes real restore step facts before native work settles and retains them in the final receipt', async () => {
        const native = boundary();
        const pushed: { id: string; status: string }[] = [];
        const onStep = (step: { id: string; status: string }) => { pushed.push(step); };
        const receipt = await prepare(native, { ...{ onStep } });
        const result = await confirm(native, receipt, { ...{ onStep }, execute: async request => {
            if (request.kind === 'restoreStream') expect(pushed.at(-1)).toEqual({ id: 'restore', status: 'running' });
            if (request.kind === 'writers') expect(pushed.at(-1)).toEqual({ id: request.operation === 'stop' ? 'stop' : 'start', status: 'running' });
            if (request.kind === 'health') expect(pushed.at(-1)).toEqual({ id: 'health', status: 'running' });
            return native.execute(request);
        } });
        expect(receipt).toMatchObject({ steps: [{ id: 'safety', status: 'skipped' }] });
        expect(result).toMatchObject({ kind: 'restored', steps: [
            { id: 'safety', status: 'skipped' }, { id: 'restore', status: 'completed' },
            { id: 'stop', status: 'completed' }, { id: 'start', status: 'completed' }, { id: 'health', status: 'completed' },
        ] });
        expect(pushed.filter(step => step.id === 'health')).toEqual([
            { id: 'health', status: 'running' }, { id: 'health', status: 'completed' },
        ]);
    });

    it('neither stops the app nor saves its data when the backup cannot be read back in', async () => {
        const native = boundary({ streamFails: true });
        const target = { ...destination, hasMeaningfulData: true };
        const receipt = await prepare(native, { destination: target, safetyBackup: safetyBackup() });
        expect(await confirm(native, receipt, { destination: target, safetyBackup: safetyBackup() })).toMatchObject({ kind: 'notActivated', steps: [
            { id: 'safety', status: 'skipped' }, { id: 'restore', status: 'failed' },
        ] });
        expect(native.writersRunning).toBe(true);
    });

    it('verifies the exact repository source, stages and checks before activation, and verifies health before restored', async () => {
        const native = boundary();
        const receipt = await prepare(native);
        expect(receipt).toMatchObject({ operationId: 'prepare-1', source: { repositoryId, snapshot: { snapshotId } }, destination });
        expect(native.effects.every(effect => effect.startsWith('restic:'))).toBe(true);
        expect(await confirm(native, receipt)).toMatchObject({ kind: 'restored', verified: true, source: { snapshot: { snapshotId } }, destination });
        const stage = native.effects.findIndex(effect => effect.startsWith('restoreStream:'));
        const activation = native.effects.findIndex(effect => effect.includes('ALTER DATABASE'));
        expect(stage).toBeGreaterThan(-1);
        expect(activation).toBeGreaterThan(stage);
        expect(native.effects.filter(effect => effect.startsWith('integrity:'))).toHaveLength(2);
        expect(native.effects.filter(effect => effect.includes('SELECT COALESCE(json_agg(datname)'))).toHaveLength(1);
        expect(native.names).toEqual(['app', 'restore_old']);
    });

    it('requires a real verified safety backup before prepare can replace meaningful data', async () => {
        const native = boundary();
        await expect(prepare(native, { destination: { ...destination, hasMeaningfulData: true } }))
            .rejects.toMatchObject({ code: 'backup_required', details: { steps: [{ id: 'safety', status: 'failed' }] } });
        expect(native.effects).toEqual([]);
    });

    it('never replaces the data after a dump that failed', async () => {
        const native = boundary(); const target = { ...destination, hasMeaningfulData: true }, failing = safetyBackup(1);
        const receipt = await prepare(native, { destination: target, safetyBackup: failing });
        expect(await confirm(native, receipt, { destination: target, safetyBackup: failing }))
            .toMatchObject({ kind: 'notActivated', code: 'backup_failed', nextAction: 'none' });
        expect(native.names).toEqual(['app', 'restore_stage']);
        expect(native.writersRunning).toBe(true);
    });

    it.each([
        ['db', 'refuses'], ['db-2', 'goes on'],
    ] as const)('when the service %s is not running, a restore into db %s', async (stopped, outcome) => {
        const native = boundary(); const backup = safetyBackup();
        const configuration = { ...backup.configuration, sources: [...backup.configuration.sources,
            { kind: 'dump' as const, sourceId: 'second', service: 'db-2', consistency: 'logical' as const }] };
        const target = { ...destination, hasMeaningfulData: true };
        const safety: DeploymentBackupRunInputV1 = { ...backup, configuration,
            data: [...backup.data, { ...backup.data[0]!, service: 'db-2' }],
            async execute(request, source) {
                if (source?.service === stopped) throw Object.assign(new Error('not running'), { code: 'backup_source_not_running' });
                return backup.execute(request, source);
            } };
        const result = await confirm(native, await prepare(native, { destination: target, safetyBackup: safety }), { destination: target, safetyBackup: safety });
        expect(result).toMatchObject(outcome === 'refuses' ? { kind: 'notActivated', nextAction: 'none',
            code: 'backup_source_not_running', missingServices: ['db'] }
            : { kind: 'restored', safetyBackup: { kind: 'verified', missingServices: ['db-2'] } });
        expect(native.names).toEqual(['app', outcome === 'refuses' ? 'restore_stage' : 'restore_old']);
        expect(native.writersRunning).toBe(true);
    });

    it('names the finished copy when Stop arrives right after it, and replaces nothing', async () => {
        const native = boundary(); const controller = new AbortController();
        const target = { ...destination, hasMeaningfulData: true };
        let retained: DeploymentPreMigrationBackupV1 | undefined;
        const backup: DeploymentBackupRunInputV1 = { ...safetyBackup(), preMigrationBackup: {
            sourceFormat: 'postgresCustom', target: { service: target.service, adapter: target.adapter, database: target.database },
            async writeCapture(capture) {
                // Substitute receipt persistence, which follows the child's canonical final check.
                retained = capture;
                controller.abort();
            },
        } };
        const receipt = await prepare(native, { destination: target, safetyBackup: backup });
        await expect(confirm(native, receipt, { destination: target, safetyBackup: backup, signal: controller.signal })).resolves.toMatchObject({
            kind: 'notActivated', code: 'cancelled', nextAction: 'checkServiceHealth', safetyBackup: { kind: 'verified', manifests: [{ environmentId: 'target',
                snapshot: { snapshotId: 'e'.repeat(64) }, producerChecksumSha256: checksum }] },
        });
        expect(retained?.source).toMatchObject({ environmentId: 'target', snapshot: { snapshotId: 'e'.repeat(64) } });
        expect(native.names).toEqual(['app', 'restore_stage']);
    });

    it('rejects a different source or destination before any confirm mutation', async () => {
        const native = boundary(); const receipt = await prepare(native); native.effects.length = 0;
        await expect(confirm(native, receipt, { source: { ...manifest, snapshot: { ...manifest.snapshot, snapshotId: 'e'.repeat(64) } } }))
            .rejects.toMatchObject({ code: 'stale_input' });
        await expect(confirm(native, receipt, { destination: { ...destination, revision: 3 } }))
            .rejects.toMatchObject({ code: 'stale_input' });
        expect(native.effects).toEqual([]);
    });

    it('accepts the same exact receipt after JSON transport changes object property order', async () => {
        const native = boundary(); const receipt = await prepare(native);
        const { snapshot, ...sourceFields } = receipt.source;
        const reordered = { ...receipt, source: { snapshot, ...sourceFields } };
        expect(await confirm(native, reordered)).toMatchObject({ kind: 'restored', verified: true });
    });

    it('refuses a source opened from a different repository before any destination effect', async () => {
        const native = boundary({ wrongRepository: true });
        await expect(prepare(native)).rejects.toMatchObject({ code: 'backup_integrity_failed' });
        expect(native.effects.every(effect => effect.startsWith('restic:'))).toBe(true);
    });

    it('never activates a failed import and preserves the original database', async () => {
        const native = boundary({ streamFails: true }); const receipt = await prepare(native);
        expect(await confirm(native, receipt)).toMatchObject({ kind: 'notActivated', verified: false, code: 'restore_failed',
            nativeFailure: { exitCode: 1, stderr: 'pg_restore: native import failed [REDACTED]', stderrTruncated: false } });
        expect(native.names).toContain('app');
        expect(native.effects.some(effect => effect.includes('ALTER DATABASE'))).toBe(false);
    });

    it('identifies a denied amcheck CREATE in the archive without activating the stage', async () => {
        const native = boundary({ streamFails: true, streamStderr: [
            'pg_restore: error: could not execute query: ERROR:  permission denied to create extension "amcheck"',
            'HINT:  Must be superuser to create this extension.',
            'Command was: CREATE EXTENSION IF NOT EXISTS amcheck WITH SCHEMA public;',
        ].join('\n') });
        const receipt = await prepare(native);
        expect(await confirm(native, receipt)).toMatchObject({
            kind: 'notActivated', verified: false, code: 'restore_failed', nextAction: 'none',
            failureCause: { errorCode: 'restore_failed', nativeErrorReason: 'postgresql_amcheck_create_denied' },
        });
        expect(native.names).toContain('app');
        expect(native.effects.some(effect => effect.includes('ALTER DATABASE'))).toBe(false);
    });

    it('keeps the import diagnosis when temporary login retirement also fails', async () => {
        const stderr = 'pg_restore: ERROR:  permission denied to create extension "amcheck"';
        const native = boundary({ streamFails: true, streamStderr: stderr, retirementFails: true });
        const receipt = await prepare(native);
        expect(await confirm(native, receipt)).toMatchObject({
            kind: 'notActivated', verified: false, code: 'restore_failed',
            failureCause: { nativeErrorReason: 'postgresql_amcheck_create_denied' },
            nativeFailure: { exitCode: 1, stderr, stderrTruncated: false },
            recoveryFailureCause: { errorCode: 'restore_failed' },
        });
        expect(native.names).toEqual(['app', 'restore_stage']);
        expect(native.writersRunning).toBe(true);
        expect(native.effects.filter(effect => effect.includes(' NOLOGIN PASSWORD NULL'))).toHaveLength(1);
    });

    it('stops activation after one failed login retirement following a successful import', async () => {
        const native = boundary({ retirementFails: true });
        const receipt = await prepare(native);
        const result = await confirm(native, receipt);
        expect(result).toMatchObject({ kind: 'notActivated', verified: false, code: 'restore_failed',
            nativeFailure: { exitCode: 2, stderr: 'psql: could not retire temporary login' } });
        expect(result.recoveryFailureCause).toBeUndefined();
        expect(native.names).toEqual(['app', 'restore_stage']);
        expect(native.writersRunning).toBe(true);
        expect(native.effects.filter(effect => effect.includes(' NOLOGIN PASSWORD NULL'))).toHaveLength(1);
    });

    it('activates correct data with unavailable integrity and the administrator next action', async () => {
        const native = boundary({ integrityUnavailable: true }); const receipt = await prepare(native);
        const result = await confirm(native, receipt);
        expect(result).toMatchObject({ kind: 'restored', verified: false, nextAction: 'installAmcheckAndRunIntegrityCheck',
            integrity: { kind: 'unavailable', reason: 'amcheck_extension_missing', nextAction: 'installAmcheckAndRunIntegrityCheck' } });
        expect(native.names).toEqual(['app', 'restore_old']);
        expect(native.writersRunning).toBe(true);
    });

    it('does not activate a staged database whose integrity check fails', async () => {
        const native = boundary({ integrityFails: true }); const receipt = await prepare(native);
        expect(await confirm(native, receipt)).toMatchObject({ kind: 'notActivated', verified: false });
        expect(native.effects.some(effect => effect.includes('ALTER DATABASE'))).toBe(false);
    });

    it('restores the incumbent name after a known half-swap or failed activated health', async () => {
        for (const options of [{ failSecondRename: true }, { healthFails: true }]) {
            const native = boundary(options); const receipt = await prepare(native);
            expect(await confirm(native, receipt)).toMatchObject({ kind: 'rolledBack', verified: false });
            expect(native.names).toEqual(['app', 'restore_stage']);
        }
    });

    it('observes names after unknown activation and never blindly replays it', async () => {
        const native = boundary({ unknownActivation: true }); const receipt = await prepare(native);
        expect(await confirm(native, receipt)).toMatchObject({ kind: 'rolledBack', verified: false });
        expect(native.names).toEqual(['app', 'restore_stage']);
        const unknown = boundary({ unknownActivation: true, unknownObservation: true }); const other = await prepare(unknown);
        expect(await confirm(unknown, other)).toMatchObject({ kind: 'outcome_unknown', verified: false, nextAction: 'observeDatabaseNames' });
        expect(unknown.effects.filter(effect => effect.includes('ALTER DATABASE'))).toHaveLength(2);
    });

    it('local cancellation prevents mutation and unsupported adapters never claim native readiness', async () => {
        const native = boundary(); const receipt = await prepare(native); native.effects.length = 0;
        const abort = new AbortController(); abort.abort();
        expect(await confirm(native, receipt, { signal: abort.signal })).toMatchObject({ kind: 'outcome_unknown', verified: false, code: 'cancelled', nextAction: 'observeDatabaseNames' });
        expect(native.effects).toEqual([]);
        // External malformed/unsupported adapter input is refused, not activated.
        await expect(prepare(native, { destination: { ...destination, adapter: 'mysql-v1' as 'postgres-v1' } })).rejects.toMatchObject({ code: 'unsupported_action' });
    });

    it('performs no native recovery after force-stop and repairs the half-swap at the next admission', async () => {
        const abort = new AbortController(); const native = boundary({ abortAfterFirstRename: abort, nativeSignal: abort.signal });
        const receipt = await prepare(native);
        expect(await confirm(native, receipt, { signal: abort.signal })).toMatchObject({ verified: false, code: 'cancelled' });
        expect(native.names).toEqual(['restore_old', 'restore_stage']);
        expect(native.callsAfterAbort).toBe(0);
        const nextAdmission = new AbortController(); native.setNativeSignal(nextAdmission.signal);
        native.effects.length = 0;
        expect(await confirm(native, receipt, { signal: nextAdmission.signal })).toMatchObject({ kind: 'rolledBack', verified: false });
        expect(native.names).toEqual(['app', 'restore_stage']);
        expect(native.writersRunning).toBe(true);
        expect(native.effects.some(effect => effect.includes('createdb') || effect.startsWith('restoreStream:'))).toBe(false);
        expect(native.effects.filter(effect => effect.includes('SELECT COALESCE(json_agg(datname)'))).toHaveLength(1);
    });

    it('repairs a crash half-swap at the next restore admission before attempting a new import', async () => {
        const native = boundary({ initialNames: ['restore_old', 'restore_stage'] }); const receipt = await prepare(native);
        native.effects.length = 0;
        expect(await confirm(native, receipt)).toMatchObject({ kind: 'rolledBack', verified: false });
        expect(native.names).toEqual(['app', 'restore_stage']);
        expect(native.writersRunning).toBe(true);
        expect(native.effects.some(effect => effect.includes('createdb') || effect.startsWith('restoreStream:'))).toBe(false);
    });

    it('restarts writers on next admission after force-stop just before the first rename', async () => {
        const abort = new AbortController(); const native = boundary({ abortAfterWriterStop: abort, nativeSignal: abort.signal });
        const receipt = await prepare(native);
        expect(await confirm(native, receipt, { signal: abort.signal })).toMatchObject({ verified: false, code: 'cancelled' });
        expect(native.names).toEqual(['app', 'restore_stage']);
        expect(native.writersRunning).toBe(false);
        expect(native.callsAfterAbort).toBe(0);
        const nextAdmission = new AbortController(); native.setNativeSignal(nextAdmission.signal);
        native.effects.length = 0;
        expect(await confirm(native, receipt, { signal: nextAdmission.signal })).toMatchObject({ kind: 'notActivated', nextAction: 'none' });
        expect(native.names).toEqual(['app', 'restore_stage']);
        expect(native.writersRunning).toBe(true);
        expect(native.effects.some(effect => effect.includes('ALTER DATABASE') || effect.includes('createdb') || effect.startsWith('restoreStream:'))).toBe(false);
    });

    it('undoes a crash activation into a previously absent database at the next admission', async () => {
        const abort = new AbortController(); const native = boundary({ initialNames: [], abortAfterActivation: abort, nativeSignal: abort.signal });
        const empty = { ...destination, databaseExists: false };
        const receipt = await prepare(native, { destination: empty });
        expect(await confirm(native, receipt, { destination: empty, signal: abort.signal })).toMatchObject({ verified: false, code: 'cancelled' });
        expect(native.names).toEqual(['app']);
        expect(native.callsAfterAbort).toBe(0);
        const nextAdmission = new AbortController(); native.setNativeSignal(nextAdmission.signal);
        native.effects.length = 0;
        expect(await confirm(native, receipt, { destination: empty, signal: nextAdmission.signal })).toMatchObject({ kind: 'rolledBack', verified: false });
        expect(native.names).toEqual(['restore_stage']);
        expect(native.writersRunning).toBe(true);
        expect(native.effects.some(effect => effect.includes('createdb') || effect.startsWith('restoreStream:'))).toBe(false);
    });

    it('keeps the restored data after a lost start acknowledgement, because the app may already write to it', async () => {
        const native = boundary({ unknownFirstWriterStart: true }); const receipt = await prepare(native);
        expect(await confirm(native, receipt)).toMatchObject({ kind: 'restored', verified: true });
        expect(native.names).toEqual(['app', 'restore_old']);
    });
});
