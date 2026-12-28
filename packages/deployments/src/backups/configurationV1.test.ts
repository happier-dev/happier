import { describe, expect, it } from 'vitest';
import { createDeploymentSecretVariableBindingV1 } from '@happier-dev/deployment-protocol/testing/v1';
import * as owners from '../index.js';
import { reconcileDeploymentRemovedDataServicesV1 } from '../artifacts/deploymentEnvironmentContent.js';
import { DeploymentEnvironmentContentV1Schema } from '@happier-dev/deployments/contracts/v1';

const descriptor = {
    id: 'storage', title: 'External storage',
    configSchema: { type: 'object', properties: { bucket: { type: 'string', minLength: 1 } },
        required: ['bucket'], additionalProperties: false },
    credentialRoles: [{ role: 'repositoryPassword' }], resticTransport: 's3', locality: 'offHost',
    actions: { test: { pluginId: 'example.storage', localId: 'test' }, open: { pluginId: 'example.storage', localId: 'open' } },
};
const destination = { ref: { pluginId: 'example.storage', localId: 'storage' }, occurrenceId: 'occurrence-1', descriptor };
const configuration = {
    configRevision: 1, destinationRef: destination.ref, occurrenceId: destination.occurrenceId,
    config: { bucket: 'recovery' },
    credentialBindings: [{ purpose: 'backupDestination', configKey: 'destination', role: 'repositoryPassword' }],
    sources: [{ kind: 'dump', sourceId: 'database', service: 'db', consistency: 'logical' }],
    ownership: { environmentId: 'environment-a', prefix: 'environments/a' },
    retention: { kind: 'keepEverything' },
};
const secret = createDeploymentSecretVariableBindingV1({ name: 'UNUSED', phase: 'runtime', resourceId: 'secret-a', resourceRevision: 1 }).source;
const bindings = [{ purpose: 'backupDestination', configKey: 'destination', role: 'repositoryPassword', source: secret }];

function prepare(input: unknown): unknown {
    const owner = Reflect.get(owners, 'prepareDeploymentBackupConfigurationV1');
    return typeof owner === 'function' ? owner(input) : undefined;
}
const input = { environmentId: 'environment-a', configuration, destination, bindings };

describe('backup configuration preparation', () => {
    it('offers logical backup for both MySQL-family and MongoDB template adapters', () => {
        const data = [
            { engine: 'mysql', service: 'mysql', logicalBackup: { adapter: 'mysql-v1' } },
            { engine: 'mariadb', service: 'mariadb', logicalBackup: { adapter: 'mysql-v1' } },
            { engine: 'mongo', service: 'mongodb', logicalBackup: { adapter: 'mongo-v1', database: 'MONGO_DATABASE' } },
        ] as const;
        expect(owners.createDeploymentLogicalBackupSourceChoicesV1([...data], ['mysql', 'mariadb', 'mongodb']))
            .toEqual(data.map(row => owners.createDeploymentDumpBackupSourceV1(row.service)));
    });

    it('keeps review and configure aligned when the SQLite helper is unpublished', () => {
        const data = [{ engine: 'sqlite', service: 'db', logicalBackup: { adapter: 'sqlite-v1', path: '/data/database.sqlite' } }] as const;
        expect(owners.createDeploymentLogicalBackupSourceChoicesV1([...data], ['db'])).toEqual([]);
        expect(prepare({ ...input, data })).toMatchObject({ ok: false, code: 'deployment_sqlite_runtime_unavailable',
            reason: 'sqlite_backup_helper_not_published', remedy: 'wait_for_sqlite_backup_helper_publication' });
        const postgres = [{ engine: 'postgres', service: 'db', logicalBackup: { adapter: 'postgres-v1' } }] as const;
        expect(owners.createDeploymentLogicalBackupSourceChoicesV1([...postgres], ['db']))
            .toEqual([owners.createDeploymentDumpBackupSourceV1('db')]);
        expect(prepare({ ...input, data: postgres })).toMatchObject({ ok: true });
        expect(prepare({ ...input, data, configuration: { ...configuration, sources: [{ kind: 'volume',
            sourceId: 'data', service: 'db', volume: 'data', consistency: 'stopDuringCopy' }] } })).toMatchObject({ ok: true });
    });

    it('takes a database added later into the saved backups, and nothing it can\u2019t dump or was told to leave out', () => {
        const template = (data: readonly unknown[]) => ({ templateRef: { sourceId: 'apps', itemId: 'postgresql', version: '1',
            ref: { kind: 'content', digest: `sha256:${'a'.repeat(64)}` } },
            definition: { kind: 'stored', contentRevision: 1, composeDigest: `sha256:${'b'.repeat(64)}` }, services: ['db'], data });
        const content = (patch: object) => DeploymentEnvironmentContentV1Schema.parse({ name: 'Bakery', retainPreviousDeployments: 1, bindings: [],
            definition: { kind: 'stored', contentRevision: 1, composeDigest: `sha256:${'b'.repeat(64)}`, document: 'services: {}', profiles: [], services: [] },
            backup: configuration, ...patch });
        const added = (before: ReturnType<typeof content>, data: readonly unknown[]) =>
            owners.reconcileDeploymentAddedDataServicesV1(before, content({ template: template(data) }).template!).backup;
        const postgres = { engine: 'postgres', service: 'database', logicalBackup: { adapter: 'postgres-v1' } };
        expect(added(content({}), [postgres])).toEqual({ ...configuration, configRevision: 2,
            sources: [...configuration.sources, owners.createDeploymentDumpBackupSourceV1('database')] });
        // A database that was already there and isn't copied was left out by someone; a cache has nothing to dump.
        expect(added(content({ template: template([postgres]) }), [postgres])).toEqual(configuration);
        expect(added(content({}), [{ engine: 'redis', service: 'cache' }])).toEqual(configuration);
        expect(added(content({ backup: { notNeeded: true } }), [postgres])).toEqual({ notNeeded: true });
        expect(added(content({ backup: undefined }), [postgres])).toBeUndefined();
        const managed = { ...configuration, sources: [owners.createDeploymentManagedPostgresqlBackupSourceV1('link-a')] };
        expect(added(content({ backup: managed }), [postgres])).toEqual(managed);
    });

    it('names the databases and volumes the saved backups do not copy', async () => {
        const volume = (service: string, name: string) => ({ kind: 'volume' as const, sourceId: name, service, volume: name, consistency: 'stopDuringCopy' as const });
        const document = `services:
  web: { image: web, volumes: ['uploads:/uploads', './site:/site', { type: volume, source: cache-files, target: /cache }] }
  worker: { image: web, volumes: ['uploads:/uploads:ro'] }
  database: { image: postgres, volumes: ['postgres-data:/var/lib/postgresql/data'] }
  idle: { image: idle, volumes: ['idle-data:/idle'] }
volumes: { uploads: {}, cache-files: {}, postgres-data: {}, idle-data: {} }
`;
        const content = DeploymentEnvironmentContentV1Schema.parse({ name: 'Bakery', retainPreviousDeployments: 1, bindings: [],
            definition: { kind: 'stored', contentRevision: 1, composeDigest: `sha256:${'b'.repeat(64)}`, document, profiles: [], services: ['web', 'worker', 'database'] },
            template: { templateRef: { sourceId: 'apps', itemId: 'postgresql', version: '1', ref: { kind: 'content', digest: `sha256:${'a'.repeat(64)}` } },
                definition: { kind: 'stored', contentRevision: 1, composeDigest: `sha256:${'b'.repeat(64)}` }, services: ['database'],
                data: [{ engine: 'postgres', service: 'database', logicalBackup: { adapter: 'postgres-v1' } }] } });
        expect(await owners.readDeploymentDataOutsideBackupV1(content, [volume('worker', 'uploads')]))
            .toEqual({ databases: ['database'], volumes: [{ service: 'web', volume: 'cache-files' }] });
        expect(await owners.readDeploymentDataOutsideBackupV1(content, [volume('web', 'uploads'), volume('web', 'cache-files'),
            owners.createDeploymentDumpBackupSourceV1('database')])).toEqual({ databases: [], volumes: [] });
        // The file itself can't be read: the databases are still known, and nothing is made up about volumes.
        expect(await owners.readDeploymentDataOutsideBackupV1({ ...content, definition: { ...content.definition, document: 'services: [' } as typeof content.definition }, []))
            .toEqual({ databases: ['database'], volumes: [] });
    });

    it('reports a database and its added Compose volume independently of which source is copied', async () => {
        const document = `services:
  db: { image: postgres, volumes: ['postgres-data:/var/lib/postgresql/data'] }
volumes: { postgres-data: {} }
`;
        const definition = { kind: 'stored' as const, contentRevision: 1, composeDigest: `sha256:${'b'.repeat(64)}`,
            document, profiles: [], services: ['db'] };
        const content = DeploymentEnvironmentContentV1Schema.parse({ name: 'Bakery', retainPreviousDeployments: 1, bindings: [],
            definition, backup: configuration,
            template: { templateRef: { sourceId: 'apps', itemId: 'postgresql', version: '1', ref: { kind: 'content', digest: `sha256:${'a'.repeat(64)}` } },
                definition: { kind: 'stored', contentRevision: 1, composeDigest: definition.composeDigest }, services: ['db'],
                data: [{ engine: 'postgres', service: 'db', logicalBackup: { adapter: 'postgres-v1' } }],
                volumes: [{ id: 'postgres-data', service: 'db', target: '/var/lib/postgresql/data',
                    persistent: true, backup: true, consistency: 'logicalDump' }] } });
        const edited = await reconcileDeploymentRemovedDataServicesV1(content, { ...definition, contentRevision: 2,
            document: document.replace("data']", "data', 'exports:/exports']").replace('postgres-data: {}', 'postgres-data: {}, exports: {}') });
        const reopened = DeploymentEnvironmentContentV1Schema.parse(JSON.parse(JSON.stringify(edited)));
        const dump = owners.createDeploymentDumpBackupSourceV1('db');
        const exportsCopy = { kind: 'volume' as const, sourceId: owners.createDeploymentVolumeBackupSourceIdV1('db', 'exports'),
            service: 'db', volume: 'exports', consistency: 'stopDuringCopy' as const };
        const warnings = (sources: Parameters<typeof owners.readDeploymentDataOutsideBackupV1>[1]) =>
            owners.readDeploymentDataOutsideBackupV1(reopened, sources);
        const dumpOnly = await warnings([dump]);
        const exportsOnly = await warnings([exportsCopy]);
        expect({ dumpOnly, exportsOnly, both: await warnings([dump, exportsCopy]) }).toEqual({
            dumpOnly: { databases: [], volumes: [{ service: 'db', volume: 'exports' }] },
            exportsOnly: { databases: ['db'], volumes: [] },
            both: { databases: [], volumes: [] },
        });
    });

    it('changes only person-selected retention counts while retaining capture identity and rejects a stale choice', () => {
        const owner = Reflect.get(owners, 'prepareDeploymentBackupRetentionV1');
        const change = (value: unknown) => typeof owner === 'function' ? owner(value) : undefined;
        const selected = { currentBackup: configuration, configRevision: configuration.configRevision,
            retention: { kind: 'keep', last: 12, daily: 14, weekly: 8, monthly: 6 } };
        expect(change(selected)).toEqual({ ok: true, configuration: { ...configuration, retention: selected.retention } });
        expect(change({ ...selected, configRevision: 2 })).toEqual({ ok: false, code: 'stale_input' });
        expect(change({ ...selected, currentBackup: undefined })).toEqual({ ok: false, code: 'backup_required' });
        expect(change({ ...selected, currentBackup: { notNeeded: true } })).toEqual({ ok: false, code: 'backup_required' });
        expect(change({ ...selected, retention: { kind: 'keepEverything' } })).toEqual({ ok: true, configuration });
    });

    it('validates the selected external descriptor and reports binding presence without claiming runtime readiness', () => {
        expect(prepare(input)).toEqual({ ok: true, configuration, bindingState: 'bound', missingRoles: [] });
        expect(prepare({ ...input, bindings: [] })).toEqual({ ok: true, configuration,
            bindingState: 'needsBinding', missingRoles: ['repositoryPassword'] });
        expect(prepare({ ...input, destination: { ...destination,
            descriptor: { ...descriptor, credentialRoles: [{ role: 'repositoryPassword' }, { role: 'sessionToken', optional: true }] } } }))
            .toEqual({ ok: true, configuration, bindingState: 'bound', missingRoles: [] });
        expect(prepare({ ...input, bindings: [createDeploymentSecretVariableBindingV1({ name: 'PASSWORD', phase: 'runtime',
            resourceId: 'secret-a', resourceRevision: 1 })] }))
            .toMatchObject({ ok: true, bindingState: 'needsBinding', missingRoles: ['repositoryPassword'] });
    });

    it('captures current provenance without turning plugin reload into a permission fence', () => {
        expect(prepare({ ...input, configuration: { ...configuration, occurrenceId: 'retired' } }))
            .toEqual({ ok: true, configuration, bindingState: 'bound', missingRoles: [] });
    });

    it('keeps a pending person choice unbound until the secret reference is settled', () => {
        expect(prepare({ ...input, bindings: [{ ...bindings[0], source: { kind: 'secret', ref: 'person_selects' } }] }))
            .toMatchObject({ ok: true, bindingState: 'needsBinding', missingRoles: ['repositoryPassword'] });
    });

    it('keeps descriptor-required credential selectors when a caller omits them', () => {
        const omitted = { ...configuration, credentialBindings: [] };
        expect(prepare({ ...input, configuration: omitted, bindings: [] })).toEqual({ ok: true,
            configuration, bindingState: 'needsBinding', missingRoles: ['repositoryPassword'] });
        expect(prepare({ ...input, configuration: omitted })).toEqual({ ok: true,
            configuration, bindingState: 'bound', missingRoles: [] });
    });

    it('refuses foreign ownership, undeclared roles and fields outside the selected descriptor', () => {
        for (const [patch, code] of [
            [{ configuration: { ...configuration, destinationRef: { ...configuration.destinationRef, pluginId: 'foreign.storage' } } }, 'destination_changed'],
            [{ configuration: { ...configuration, ownership: { ...configuration.ownership, environmentId: 'foreign' } } }, 'environment_mismatch'],
            [{ configuration: { ...configuration, sources: [] } }, 'invalid_backup_sources'],
            [{ configuration: { ...configuration, config: { bucket: 'recovery', password: 'not-admitted' } } }, 'invalid_destination_config'],
            [{ configuration: { ...configuration, credentialBindings: [...configuration.credentialBindings,
                { purpose: 'backupDestination', configKey: 'destination', role: 'sshPrivateKey' }] } }, 'unsupported_credential_role'],
        ] as const) expect(prepare({ ...input, ...patch })).toEqual({ ok: false, code });
    });

    it('makes omitted retention visible as Keep everything and never guesses a finite policy', () => {
        const { retention: _retention, ...withoutRetention } = configuration;
        expect(prepare({ ...input, configuration: withoutRetention })).toMatchObject({ ok: true,
            configuration: { retention: { kind: 'keepEverything' } } });
    });

    it('marks Not needed only without an active configuration or Automation', () => {
        const owner = Reflect.get(owners, 'prepareDeploymentBackupNotNeededV1');
        const mark = (value: unknown) => typeof owner === 'function' ? owner(value) : undefined;
        expect(mark({ activeAutomationIds: [] })).toEqual({ ok: true, backup: { notNeeded: true } });
        expect(mark({ currentBackup: { notNeeded: true }, activeAutomationIds: [] }))
            .toEqual({ ok: true, backup: { notNeeded: true } });
        expect(mark({ currentBackup: configuration, activeAutomationIds: [] }))
            .toEqual({ ok: false, code: 'active_backup_configuration' });
        expect(mark({ activeAutomationIds: ['automation-a'] }))
            .toEqual({ ok: false, code: 'active_backup_automation' });
    });
});
