import { describe, expect, it } from 'vitest';
import * as owner from './resticExecutor.js';
import { createDeploymentDumpBackupSourceV1, createDeploymentVolumeBackupSourceIdV1 } from './configurationV1.js';
import { RESTIC_RUNTIME_V1, type ResticCommandV1 } from './resticExecutor.js';
const buildResticRequestV1 = (...args: unknown[]) => {
    const implementation = Reflect.get(owner, 'buildResticRequestV1');
    expect(implementation, 'buildResticRequestV1 is the required owner behavior').toBeTypeOf('function');
    return implementation(...args);
};

const access = { repository: 's3:https://s3.example.test/bucket/env', passwordFilePath: '/run/secrets/repository-password',
    credentialFiles: [{ hostPath: '/run/owned/repository-password', containerPath: '/run/secrets/repository-password', readOnly: true }] as const,
    environmentVariableNames: ['AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY'] as const,
    s3: { region: 'eu-west-1', addressing: 'path' as const } };
const request = (command: ResticCommandV1) => buildResticRequestV1({ access, environmentId: 'env-one', command });

describe('restic request contract', () => {
    it('transports canonical dump and volume source identities as one lossless Restic tag', () => {
        const dump = createDeploymentDumpBackupSourceV1('database-2');
        const volumeSourceId = createDeploymentVolumeBackupSourceIdV1('database-2', 'data');
        for (const command of [
            { kind: 'backupStdin', sourceId: dump.sourceId, filename: 'db.dump' },
            { kind: 'backupPaths', sourceId: volumeSourceId, paths: ['/source/data'] },
            { kind: 'backupStdin', sourceId: 'archive\n', filename: 'db.dump' },
            { kind: 'backupStdin', sourceId: 'archive\u0085', filename: 'db.dump' },
        ] as const) {
            const argv = request(command).argv as readonly string[];
            const tags = argv.flatMap((arg, index) => arg === '--tag' ? argv[index + 1]!.split(',').map(tag => tag.trim()) : []);
            const sourceTags = tags.filter(tag => tag.startsWith('src-v1:'));
            expect(sourceTags).toHaveLength(1);
            expect(decodeURIComponent(sourceTags[0]!.slice(7))).toBe(command.sourceId);
        }
    });

    it('retains lossless legacy tags and their native retention groups', () => {
        for (const sourceId of ['plain', '%5Bdump%5D', ' leading']) {
            expect(request({ kind: 'backupStdin', sourceId, filename: 'db.dump' }).argv).toContain(`src:${sourceId}`);
        }
    });

    it('uses the protected SSH config and passes one writable local repository mount through the same request', () => {
        const sftp = buildResticRequestV1({ access: { ...access, s3: undefined,
            repository: 'sftp://archive@receiver/repository', sftp: { configFilePath: '/run/happier/backup/ssh-config' },
            environmentVariableNames: [] }, environmentId: 'env-one', command: { kind: 'config' } });
        expect(sftp.argv).toContain('sftp.command=ssh -F /run/happier/backup/ssh-config -s backup sftp');
        const local = buildResticRequestV1({ access: { ...access, s3: undefined,
            repository: '/authored-repository-locator', local: { path: '/srv/recovery' },
            environmentVariableNames: [] }, environmentId: 'env-one', command: { kind: 'config' } });
        expect(local.repositoryMount).toEqual({ hostPath: '/srv/recovery', containerPath: '/run/happier/backup/repository' });
        expect(local.argv.slice(0, 2)).toEqual(['--repo', local.repositoryMount.containerPath]);
        expect(local.argv).not.toContain('-o');
    });
    it('uses one digest pin and stable host/source tags with protected-file credentials for a dump', () => {
        const dump = request({ kind: 'backupStdin', sourceId: 'postgres-main', filename: 'db.dump' });
        expect(dump.runtime).toBe(RESTIC_RUNTIME_V1);
        expect(dump.argv).toEqual(['--repo', access.repository, '--json', '-o', 's3.region=eu-west-1', '-o', 's3.bucket-lookup=path',
            'backup', '--host', 'happier-env-env-one', '--tag', 'happier', '--tag', 'env:env-one', '--tag', 'kind:dump',
            '--tag', 'src:postgres-main', '--stdin', '--stdin-filename', 'db.dump']);
        expect(dump.passwordFilePath).toBe(access.passwordFilePath);
        expect(dump.environmentVariableNames).toEqual(access.environmentVariableNames);
        expect(dump.credentialFiles).toEqual(access.credentialFiles);
        expect(JSON.stringify(dump)).not.toContain('RESTIC_PASSWORD=');
    });

    it('uses a single AND ownership selector and explicit grouping/retention independent of container paths', () => {
        const forget = request({ kind: 'forget', retention: { kind: 'keep', last: 2, daily: 7 }, dryRun: true });
        expect(forget.argv.slice(7)).toEqual(['forget', '--host', 'happier-env-env-one', '--tag', 'happier,env:env-one',
            '--group-by', 'host,tags', '--keep-last', '2', '--keep-daily', '7', '--dry-run']);
        expect(request({ kind: 'backupPaths', sourceId: 'data', paths: ['/source/data'] }).argv.slice(-3)).toEqual(['src:data', '--', '/source/data']);
        expect(request({ kind: 'snapshots', snapshotId: 'a'.repeat(64) }).argv.slice(-1)).toEqual(['a'.repeat(64)]);
    });

    it('builds format-v2 init, native metadata/integrity and restore-read requests through the same pin', () => {
        const cases: readonly ResticCommandV1[] = [{ kind: 'init' }, { kind: 'config' }, { kind: 'check' },
            { kind: 'tree', treeId: 'b'.repeat(64) }, { kind: 'dump', snapshotId: 'a'.repeat(64), path: '/db.dump' }, { kind: 'prune' }];
        expect(cases.map(command => request(command).runtime)).toEqual(cases.map(() => RESTIC_RUNTIME_V1));
        expect(request({ kind: 'init' }).argv.slice(-3)).toEqual(['init', '--repository-version', '2']);
        expect(request({ kind: 'config' }).argv.slice(-2)).toEqual(['cat', 'config']);
        expect(request({ kind: 'tree', treeId: 'b'.repeat(64) }).argv.slice(-3)).toEqual(['cat', 'blob', 'b'.repeat(64)]);
        expect(request({ kind: 'dump', snapshotId: 'a'.repeat(64), path: '/db.dump' }).argv).not.toContain('--json');
    });

    it('rejects ambiguous snapshot aliases and ownership delimiters before a native request exists', () => {
        expect(() => request({ kind: 'dump', snapshotId: 'latest', path: '/db.dump' })).toThrow();
        expect(() => buildResticRequestV1({ access, environmentId: 'one,two', command: { kind: 'init' } })).toThrow();
        expect(() => request({ kind: 'backupStdin', sourceId: '', filename: 'db.dump' })).toThrow();
        expect(() => request({ kind: 'forget', retention: { kind: 'keepEverything' }, dryRun: true })).toThrow();
    });

    it('opens a read-only Vault repository without a lock and rejects native writes', () => {
        const readOnly = { ...access, readOnly: true as const };
        const restore = buildResticRequestV1({ access: readOnly, environmentId: 'env-one',
            command: { kind: 'restoreVolume', snapshotId: 'a'.repeat(64) } });
        expect(restore.argv).toContain('--no-lock');
        expect(() => buildResticRequestV1({ access: readOnly, environmentId: 'env-one',
            command: { kind: 'backupStdin', sourceId: 'postgres-main', filename: 'db.dump' } }))
            .toThrow('Read-only repository access');
    });
});
