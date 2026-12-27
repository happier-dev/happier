import { DeploymentBackupConfigurationV1Schema } from '@happier-dev/deployments/contracts/v1';
import { describe, expect, it } from 'vitest';
import { selectRestoreSafetyBackupForHost } from './backupDestination';

const configuration = DeploymentBackupConfigurationV1Schema.parse({ configRevision: 4,
    destinationRef: { pluginId: 'happier.backup.destinations', localId: 'local' }, occurrenceId: 'occurrence', config: { path: '/backups' }, credentialBindings: [],
    sources: [{ kind: 'dump', sourceId: 'reports', service: 'reports', consistency: 'logical' },
        { kind: 'volume', sourceId: 'files', service: 'app', volume: 'uploads', consistency: 'stopDuringCopy' }],
    ownership: { environmentId: 'env', prefix: 'env' }, retention: { kind: 'keepEverything' } });
const replaced = { environmentId: 'env', revision: 1, hasMeaningfulData: true, writerServices: ['app'] };

describe('the safety copy of a restore', () => {
    it('saves the recorded MongoDB database, not what the setup saves now', () => {
        expect(selectRestoreSafetyBackupForHost(configuration, { ...replaced, service: 'documents', adapter: 'mongo-v1', database: 'earlier' }))
            .toMatchObject({ configuration: { config: { path: '/backups' }, sources: [{ kind: 'dump', service: 'documents' }] },
                data: [{ service: 'documents', engine: 'mongo' }], restoreTargets: [{ service: 'documents', database: 'earlier' }] });
    });

    it('saves the SQLite file that is replaced', () => {
        expect(selectRestoreSafetyBackupForHost(configuration, { ...replaced, service: 'reports', adapter: 'sqlite-v1',
            path: '/data/earlier.db', stagingVolume: 'staging' })).toMatchObject({ configuration: { sources: [configuration.sources[0]] },
            data: [{ service: 'reports', engine: 'sqlite', logicalBackup: { adapter: 'sqlite-v1', path: '/data/earlier.db' } }],
            restoreTargets: [{ service: 'reports', path: '/data/earlier.db' }] });
    });

    it('saves the replaced volume the way the setup saves it, and one the setup leaves out too', () => {
        const volume = { ...replaced, service: 'app', adapter: 'volume-v1' as const, currentVolume: 'current', stagingVolume: 'staging',
            runningServices: ['app'] };
        expect(selectRestoreSafetyBackupForHost(configuration, { ...volume, volume: 'uploads' }).configuration.sources)
            .toEqual([configuration.sources[1]]);
        expect(selectRestoreSafetyBackupForHost(configuration, { ...volume, volume: 'cache' }).configuration.sources)
            .toEqual([expect.objectContaining({ kind: 'volume', service: 'app', volume: 'cache', consistency: 'stopDuringCopy' })]);
    });
});
