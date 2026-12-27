import { describe, expect, it } from 'vitest';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { computeActionInputApprovalDigestV1 } from '@happier-dev/protocol/actions/decisionAuthority';
import { createLiveDeploymentEnvironmentDetailFixture } from '../deploymentEnvironmentForHost.testkit';
import { DeploymentEnvironmentTemplateProvenanceV1Schema } from '@happier-dev/deployments/contracts/v1';
import type { DeploymentBackupConfigurationV1 } from '@happier-dev/deployments/contracts/v1';
import { resolveDeploymentCreationDefaultsV1 } from '@happier-dev/deployments';
import { DeploymentBackupConfigureResultV1Schema } from '@happier-dev/protocol/deployments/deploymentBackupConfigureV1';
import { DEPLOYMENT_BACKUP_CONFIGURE_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { HAPPIER_CLOUD_TERMS_VERSION } from '@happier-dev/protocol/auth/hostedTermsAcceptance';
import { createDeploymentBackupConfigureActionForHost, type DeploymentBackupConfigureHost } from './backupConfigure';
import { createPluginRuntimeOccurrenceId } from '@/plugins/runtime/runtimeSlots';

const currentOccurrenceId = createPluginRuntimeOccurrenceId('example.storage');

const configuration: DeploymentBackupConfigurationV1 = {
    configRevision: 1, destinationRef: { pluginId: 'example.storage', localId: 'local' },
    occurrenceId: 'reviewed', config: { path: '/backups' }, credentialBindings: [{ purpose: 'backupDestination',
        configKey: 'destination', role: 'repositoryPassword' }],
    ownership: { environmentId: 'environment', prefix: 'owned' },
    sources: [{ kind: 'volume', sourceId: 'data', service: 'app', volume: 'data', consistency: 'stopDuringCopy' }],
    retention: { kind: 'keepEverything' },
};

function fixture() {
    const environment = createLiveDeploymentEnvironmentDetailFixture();
    configuration.ownership.environmentId = environment.environment.id;
    environment.content.bindings = [{ purpose: 'backupDestination', configKey: 'destination', role: 'repositoryPassword',
        source: { kind: 'secret', ref: formatSharedSavedSecretRefV1('password'), resourceRevision: 1 } }];
    const counts = { reads: 0, descriptors: 0, native: 0, saves: 0 };
    let nativeResult: { kind: 'reachable'; repositoryId: string } | { kind: 'failed'; step: 'repository';
        reason: 'repository_missing'; nativeExitCode: number; remedy: 'review_destination' } = {
        kind: 'reachable', repositoryId: 'a'.repeat(64) };
    let saved: unknown;
    let automationIds: string[] = [];
    // The host ports stand for Home reads/writes, the installed plugin registry, and native effects.
    const host: DeploymentBackupConfigureHost = {
        serverId: 'home',
        async readEnvironment() { counts.reads++; return { ...environment,
            targetLinks: environment.targetLinks.map(row => row.targetLink) }; },
        async acquirePluginRuntimeRegistryLease() { counts.descriptors++; return { registry: {
            contributes: { backupDestinations: [{ provenance: 'first_party' as const, source: { kind: 'bundled' as const },
                pluginId: configuration.destinationRef.pluginId, manifestPath: '/fixture/plugin.json',
                identity: configuration.destinationRef, definition: {
                id: 'local', title: 'Local', resticTransport: 'local' as const, locality: 'local' as const,
                credentialRoles: [{ role: 'repositoryPassword' }], configSchema: { type: 'object' as const, properties: { path: { type: 'string' as const },
                    region: { type: 'string' as const } }, required: ['path'], additionalProperties: false },
                fieldHints: { fields: [{ path: 'region', title: 'Region', widget: 'text' as const, defaultValue: 'auto' }] },
                actions: { test: configuration.destinationRef, open: configuration.destinationRef },
            } }] }, readPluginOccurrenceId: () => currentOccurrenceId,
        }, async release() {} }; },
        async executeNative() { counts.native++; return { test: nativeResult }; },
        async resolveCreationDefaults(_environment, explicit) { return resolveDeploymentCreationDefaultsV1({
            projectOwner: { kind: 'account', accountId: 'owner' }, target: { kind: 'ownServer', machines: [] }, explicit }); },
        async readActiveBackupAutomationIds() { return automationIds; },
        async saveBackup(input: { backup: unknown }) { counts.saves++; saved = input.backup;
            return { ok: true as const, environmentId: environment.environment.id, revision: environment.environment.revision + 1 }; },
    };
    const input = { serverId: 'home', environmentId: environment.environment.id,
        expectedRevision: environment.environment.revision, configuration };
    return { host, counts, input, environment, saved: () => saved,
        activeAutomation() { automationIds = ['nightly']; },
        failNative() { nativeResult = { kind: 'failed', step: 'repository', reason: 'repository_missing', nativeExitCode: 10,
            remedy: 'review_destination' }; } };
}

describe('backup configure coordinator', () => {
    it('saves the existing repository credential again only for the selected managed link', async () => {
        const f = fixture();
        const source = { kind: 'dump', sourceId: 'managed-postgres', service: 'managed-postgres', consistency: 'logical',
            managedTargetLinkId: 'managed-postgres' } as const;
        const writes: unknown[] = [];
        const configure = createDeploymentBackupConfigureActionForHost({
            ...f.host,
            async readManagedBackupLink(environment, targetLinkId) {
                return environment.environment.id === f.environment.environment.id && targetLinkId === 'managed-postgres';
            },
            async saveBackupBindings(input) {
                writes.push(input.bindings);
                return { ok: true, revision: input.expectedRevision + 1 };
            },
        });
        for (const sources of [
            [{ ...source, managedTargetLinkId: 'another-environment' }],
            [source, ...configuration.sources],
        ]) {
            await expect(configure({ ...f.input, intent: 'save', configuration: { ...configuration, sources } }, {}))
                .resolves.toMatchObject({ ok: false, errorCode: 'invalid_backup_sources' });
        }
        expect(f.counts.native).toBe(0);
        expect(f.counts.saves).toBe(0);
        await expect(configure({ ...f.input, intent: 'save', configuration: { ...configuration, sources: [source] } }, {}))
            .resolves.toMatchObject({ kind: 'configured', revision: f.input.expectedRevision + 2 });
        expect(writes).toEqual([[{ ...f.environment.content.bindings[0], managedTargetLinkId: 'managed-postgres' }]]);
    });

    it.each([
        { edit: 'other keep counts', next: { retention: { kind: 'keep' as const, daily: 7 } }, revision: 4 },
        { edit: 'another place', next: { config: { path: '/mnt/offsite' } }, revision: 5 },
        { edit: 'other data', next: { sources: [{ ...configuration.sources[0]!, sourceId: 'uploads' }] }, revision: 5 },
    ])('tells backups made before $edit apart only when they are not the same copies', async ({ next, revision }) => {
        const f = fixture();
        const current = { ...configuration, configRevision: 4 };
        f.environment.content.backup = current;
        // The caller's own number never decides: an editor may send the one it opened with, or 1.
        for (const configRevision of [4, 1]) {
            await expect(createDeploymentBackupConfigureActionForHost(f.host)({ ...f.input, intent: 'save',
                configuration: { ...current, configRevision, ...next } }, {}))
                .resolves.toMatchObject({ kind: 'configured', configuration: { configRevision: revision } });
            expect(f.saved()).toMatchObject({ configRevision: revision, ...next });
        }
    });

    it.each([
        { region: 'auto', config: { path: '/backups' }, revision: 4 },
        { region: 'eu-central', config: { path: '/backups', region: 'eu-central' }, revision: 5 },
    ])('keeps a destination in place when a form only writes out its default ($region)', async ({ region, config, revision }) => {
        const f = fixture();
        const current = { ...configuration, configRevision: 4 };
        f.environment.content.backup = current;
        await expect(createDeploymentBackupConfigureActionForHost(f.host)({ ...f.input, intent: 'save',
            configuration: { ...current, config: { ...current.config, region } } }, {})).resolves.toMatchObject({ kind: 'configured' });
        expect(f.saved()).toMatchObject({ configRevision: revision });
        // Copies are told apart by the place they carry, so an unchanged one keeps its saved words.
        expect((f.saved() as DeploymentBackupConfigurationV1).config).toEqual(config);
    });

    it('refuses Cloud Vault assent supplied by an unattended caller before contacting Home or the destination', async () => {
        const f = fixture();
        await expect(createDeploymentBackupConfigureActionForHost(f.host)({ ...f.input, intent: 'save',
            termsAcceptance: { version: HAPPIER_CLOUD_TERMS_VERSION },
        }, { surface: 'mcp', authority: 'account_automation', actionCaller: { kind: 'host' } }))
            .resolves.toMatchObject({ ok: false, errorCode: 'present_user_required' });
        expect(f.counts).toMatchObject({ reads: 0, native: 0, saves: 0 });
    });

    it('continues an MCP Vault request after the account holder approves that exact configuration', async () => {
        const f = fixture();
        const configure = createDeploymentBackupConfigureActionForHost(f.host);
        const input = { ...f.input, intent: 'save' as const, termsAcceptance: { version: HAPPIER_CLOUD_TERMS_VERSION } };
        const actionId = 'deployments.backups.configure' as const;
        const review = { surface: 'mcp' as const, authority: 'present_user' as const, bypassApprovals: true,
            runtimeAccountId: 'owner', actionRequestId: 'request', presentUserApproval: {
                actionId, requestId: 'request', decidingAccountId: 'owner',
                inputDigest: computeActionInputApprovalDigestV1(actionId, input),
            } };

        await expect(configure(input, { ...review, runtimeAccountId: 'other' })).resolves
            .toMatchObject({ ok: false, errorCode: 'present_user_required' });
        await expect(configure({ ...input, intent: 'initializeAndSave' }, review)).resolves
            .toMatchObject({ ok: false, errorCode: 'present_user_required' });
        expect(f.counts).toMatchObject({ reads: 0, native: 0, saves: 0 });
        await expect(configure(input, review)).resolves.toMatchObject({ kind: 'configured' });
        expect(f.counts).toMatchObject({ reads: 1, native: 1, saves: 1 });
    });

    it('refuses an unpublished SQLite dump before native effects or configuration publication', async () => {
        const f = fixture();
        f.environment.content.template = DeploymentEnvironmentTemplateProvenanceV1Schema.parse({
            templateRef: { sourceId: 'data', itemId: 'sqlite', version: '1', ref: { kind: 'content', digest: `sha256:${'a'.repeat(64)}` } },
            definition: f.environment.content.definition, services: ['db'],
            data: [{ engine: 'sqlite', service: 'db', logicalBackup: { adapter: 'sqlite-v1', path: '/data/database.sqlite' } }],
        });
        const result = await createDeploymentBackupConfigureActionForHost(f.host)({ ...f.input, intent: 'save',
            configuration: { ...configuration, sources: [{ kind: 'dump', sourceId: 'database', service: 'db', consistency: 'logical' }] } }, {});
        expect(result).toMatchObject({ ok: false, errorCode: 'deployment_sqlite_runtime_unavailable',
            details: { reason: 'sqlite_backup_helper_not_published', remedy: 'wait_for_sqlite_backup_helper_publication' } });
        expect(f.counts.native).toBe(0);
        expect(f.counts.saves).toBe(0);
    });

    it('retains attempted repository initialization when Home publication throws', async () => {
        const f = fixture();
        const result = await createDeploymentBackupConfigureActionForHost({ ...f.host,
            // Home persistence is the failing external boundary; native proof and
            // the configuration coordinator retain their real control flow.
            async saveBackup() { throw Object.assign(new Error('publication failed'), { code: 'ECONNRESET' }); },
        })({ ...f.input, intent: 'initializeAndSave' }, {});
        expect(f.counts.native).toBe(1);
        expect(result).toMatchObject({ ok: false, errorCode: 'ECONNRESET', effectAttempted: true });
    });

    it('settles an uncoded publication throw as an unknown failure, not missing deployment content', async () => {
        const f = fixture();
        const result = await createDeploymentBackupConfigureActionForHost({ ...f.host,
            async saveBackup() { throw new Error('publication failed'); },
        })({ ...f.input, intent: 'initializeAndSave' }, {});
        expect(result).toMatchObject({ ok: false, errorCode: 'action_failed', effectAttempted: true,
            failureCause: { errorClass: 'Error' } });
    });

    it('re-keys with old repository custody before publishing only the successor password binding', async () => {
        const f = fixture();
        f.environment.content.backup = configuration;
        const oldBindings = structuredClone(f.environment.content.bindings);
        const backupBindings = [{ purpose: 'backupDestination' as const, configKey: 'destination' as const,
            role: 'repositoryPassword' as const, source: { kind: 'secret' as const,
                ref: formatSharedSavedSecretRefV1('successor-password'), resourceRevision: 1 } }];
        let published = false;
        const result = await createDeploymentBackupConfigureActionForHost({ ...f.host,
            async executeNative(request) {
                expect(published).toBe(false);
                expect(request.previousEnvironment?.content.bindings).toEqual(oldBindings);
                expect(request.environment.content.bindings).toEqual(backupBindings);
                return { test: { kind: 'reachable', repositoryId: 'a'.repeat(64) } };
            },
            async saveBackupBindings(request) {
                published = true;
                expect(request.expectedRevision).toBe(f.input.expectedRevision);
                expect(request.bindings).toEqual(backupBindings);
                return { ok: true, revision: f.input.expectedRevision + 1 };
            },
        })({ ...f.input, intent: 'rekeyAndSave', replacement: { ref: backupBindings[0]!.source.ref, resourceRevision: 1 } }, {});
        expect(result).toMatchObject({ kind: 'configured', revision: f.input.expectedRevision + 1 });
        expect(published).toBe(true);
        expect(f.counts.saves).toBe(0);
    });

    it('preserves the old password binding when successor repository proof fails', async () => {
        const f = fixture(); f.environment.content.backup = configuration; f.failNative();
        const previousBindings = structuredClone(f.environment.content.bindings);
        const backupBindings = [{ purpose: 'backupDestination' as const, configKey: 'destination' as const,
            role: 'repositoryPassword' as const, source: { kind: 'secret' as const,
                ref: formatSharedSavedSecretRefV1('successor-password'), resourceRevision: 1 } }];
        let published = false;
        const result = await createDeploymentBackupConfigureActionForHost({ ...f.host,
            async saveBackupBindings() { published = true; return { ok: true, revision: 2 }; },
        })({ ...f.input, intent: 'rekeyAndSave', replacement: { ref: backupBindings[0]!.source.ref, resourceRevision: 1 } }, {});
        expect(result).toMatchObject({ kind: 'tested', test: { kind: 'failed' } });
        expect(published).toBe(false);
        expect(f.environment.content.bindings).toEqual(previousBindings);
    });

    it('tests the prepared candidate without persisting or replacing the previous configuration', async () => {
        const f = fixture();
        f.environment.content.backup = { ...configuration, configRevision: 7 };
        expect(await createDeploymentBackupConfigureActionForHost(f.host)({ ...f.input, intent: 'test' }, {}))
            .toMatchObject({ kind: 'tested', test: { kind: 'reachable', repositoryId: 'a'.repeat(64) } });
        expect(f.counts).toEqual({ reads: 1, descriptors: 1, native: 1, saves: 0 });
        expect(f.environment.content.backup.configRevision).toBe(7);
    });

    it.each(['save', 'initializeAndSave'] as const)('persists %s only after the native repository proof succeeds', async intent => {
        const f = fixture();
        const result = await createDeploymentBackupConfigureActionForHost(f.host)({ ...f.input, intent }, {});
        expect(getActionSpec('deployments.backups.configure').outputSchema?.parse(result))
            .toMatchObject({ kind: 'configured', revision: f.input.expectedRevision + 1, configuration: { occurrenceId: currentOccurrenceId } });
        expect(f.counts).toEqual({ reads: 1, descriptors: 1, native: 1, saves: 1 });
        expect(f.saved()).toMatchObject({ occurrenceId: currentOccurrenceId });
    });

    it('preserves the previous configuration when a repository is missing', async () => {
        const f = fixture(); f.failNative();
        expect(await createDeploymentBackupConfigureActionForHost(f.host)({ ...f.input, intent: 'save' }, {}))
            .toMatchObject({ kind: 'tested', test: { kind: 'failed', reason: 'repository_missing' } });
        expect(f.counts.saves).toBe(0);
    });

    it('rejects a stale Environment before descriptor or native effects', async () => {
        const f = fixture();
        expect(await createDeploymentBackupConfigureActionForHost(f.host)({ ...f.input, intent: 'save', expectedRevision: 999 }, {}))
            .toMatchObject({ ok: false, errorCode: 'deployment_conflict' });
        expect(f.counts).toEqual({ reads: 1, descriptors: 0, native: 0, saves: 0 });
    });

    it('returns needsBinding before any probe or persistence', async () => {
        const f = fixture();
        f.environment.content.bindings = [];
        expect(await createDeploymentBackupConfigureActionForHost(f.host)({ ...f.input, intent: 'save' }, {}))
            .toMatchObject({ kind: 'needsBinding', missingRoles: ['repositoryPassword'] });
        expect(f.counts.native).toBe(0); expect(f.counts.saves).toBe(0);
    });

    it('does not probe an incumbent secret when the replacement still requires a person choice', async () => {
        const f = fixture();
        const result = await createDeploymentBackupConfigureActionForHost(f.host)({ ...f.input, intent: 'save',
            backupBindings: [{ purpose: 'backupDestination', configKey: 'destination', role: 'repositoryPassword',
                source: { kind: 'secret', ref: 'person_selects' } }] }, {});
        expect(result).toMatchObject({ kind: 'needsBinding', missingRoles: ['repositoryPassword'] });
        expect(f.counts.native).toBe(0); expect(f.counts.saves).toBe(0);
    });

    it('marks an unconfigured Environment not needed without acquiring or probing a destination', async () => {
        const f = fixture();
        expect(await createDeploymentBackupConfigureActionForHost(f.host)({ serverId: f.input.serverId,
            environmentId: f.input.environmentId, expectedRevision: f.input.expectedRevision, intent: 'markNotNeeded' }, {}))
            .toMatchObject({ kind: 'notNeeded' });
        expect(f.saved()).toEqual({ notNeeded: true });
        expect(f.counts).toEqual({ reads: 1, descriptors: 0, native: 0, saves: 1 });
    });

    it('refuses markNotNeeded while a backup Automation is active', async () => {
        const f = fixture(); f.activeAutomation();
        expect(await createDeploymentBackupConfigureActionForHost(f.host)({ serverId: f.input.serverId,
            environmentId: f.input.environmentId, expectedRevision: f.input.expectedRevision, intent: 'markNotNeeded' }, {}))
            .toMatchObject({ ok: false, errorCode: 'active_backup_automation' });
        expect(f.counts.saves).toBe(0);
    });

    it('uses canonical first-configuration retention defaults and returns their provenance', async () => {
        const f = fixture();
        const { retention: _retention, ...candidate } = f.input.configuration;
        const configured = await createDeploymentBackupConfigureActionForHost({ ...f.host,
            async resolveCreationDefaults(_environment, explicit) { return resolveDeploymentCreationDefaultsV1({
                projectOwner: { kind: 'account', accountId: 'owner' }, target: { kind: 'ownServer', machines: [] },
                explicit, account: { accountId: 'owner', defaults: { backupRetention: { kind: 'keep', last: 7 } } } }); },
        })({ ...f.input, intent: 'save', configuration: candidate }, {});
        expect(configured).toMatchObject({ kind: 'configured', configuration: { retention: { kind: 'keep', last: 7 } },
            review: { creationDefaults: { sources: { backupRetention: 'account', backupDestination: 'explicit' } } } });
    });

    it('does not report configured when the Environment CAS fails after a successful test', async () => {
        const f = fixture();
        expect(await createDeploymentBackupConfigureActionForHost({ ...f.host,
            async saveBackup() { return { ok: false, errorCode: 'deployment_conflict', error: 'deployment_conflict' }; },
        })({ ...f.input, intent: 'save' }, {})).toMatchObject({ ok: false, errorCode: 'deployment_conflict' });
    });

    it('returns the saved revision and reviewed binding references when binding publication fails after the backup CAS', async () => {
        const f = fixture();
        const backupBindings = f.environment.content.bindings.filter(binding => binding.purpose === 'backupDestination');
        let bindingRevision: number | undefined;
        const result = await createDeploymentBackupConfigureActionForHost({ ...f.host,
            async saveBackupBindings(request) {
                bindingRevision = request.expectedRevision;
                return { ok: false, errorCode: 'deployment_conflict', error: 'deployment_conflict' };
            },
        })({ ...f.input, intent: 'save', backupBindings }, {});
        expect(bindingRevision).toBe(f.input.expectedRevision + 1);
        expect(result).toMatchObject({ ok: false, errorCode: 'deployment_conflict', effectAttempted: true,
            details: { environmentId: f.input.environmentId, revision: bindingRevision, backupBindings } });
        expect(f.saved()).toMatchObject({ occurrenceId: currentOccurrenceId });
    });

    it('refuses markNotNeeded when a configuration remains active', async () => {
        const f = fixture(); f.environment.content.backup = configuration;
        expect(await createDeploymentBackupConfigureActionForHost(f.host)({ serverId: f.input.serverId,
            environmentId: f.input.environmentId, expectedRevision: f.input.expectedRevision, intent: 'markNotNeeded' }, {}))
            .toMatchObject({ ok: false, errorCode: 'active_backup_configuration' });
        expect(f.counts.native).toBe(0); expect(f.counts.saves).toBe(0);
    });

    it.each(['test', 'save'] as const)('retains settled Another Machine setup after the %s probe so retries reuse its saved identity', async intent => {
        const f = fixture();
        if (intent === 'save') f.failNative();
        const senderIdentity = { publicKey: 'ssh-ed25519 public-only', sshPrivateKey: {
            kind: 'secret' as const, ref: formatSharedSavedSecretRefV1('sender-key'), resourceRevision: 1 } };
        const destinationSetup = { kind: 'anotherMachine' as const, machineId: 'receiver', expectedInstallationId: 'installed-receiver',
            receiverInputs: {} };
        const setupOperation = { operationId: 'receiver-operation', runId: 'receiver-run' };
        const result = await createDeploymentBackupConfigureActionForHost({ ...f.host,
            async acquirePluginRuntimeRegistryLease() {
                const lease = await f.host.acquirePluginRuntimeRegistryLease();
                return { ...lease, registry: { ...lease.registry, contributes: { backupDestinations:
                    lease.registry.contributes.backupDestinations.map(entry => ({ ...entry,
                        definition: { ...entry.definition, configSchema: { type: 'object' as const,
                            properties: { path: { type: 'string' as const } }, required: ['path'], additionalProperties: true } } })) } } };
            },
            async prepareAnotherMachine() { return { status: 'ready' as const, senderIdentity, setupOperation, fingerprint: 'SHA256:receiver',
                config: { host: 'receiver.private', port: 22, username: 'backup', path: '/backups',
                    hostKey: 'receiver.private ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' } }; },
        })({ ...f.input, intent, destinationSetup }, {});
        expect(DeploymentBackupConfigureResultV1Schema.parse(result)).toMatchObject({ kind: 'tested',
            destinationSetup: { ...destinationSetup, senderIdentity }, setupOperation });
        expect(f.counts.saves).toBe(0);
    });

    it('retains settled setup references when publishing the configuration fails', async () => {
        const f = fixture();
        const senderIdentity = { publicKey: 'ssh-ed25519 public-only', sshPrivateKey: {
            kind: 'secret' as const, ref: formatSharedSavedSecretRefV1('sender-key'), resourceRevision: 1 } };
        const destinationSetup = { kind: 'anotherMachine' as const, machineId: 'receiver', expectedInstallationId: 'installed-receiver',
            receiverInputs: {} };
        const setupOperation = { operationId: 'receiver-operation', runId: 'receiver-run' };
        const result = await createDeploymentBackupConfigureActionForHost({ ...f.host,
            async prepareAnotherMachine() { return { status: 'ready' as const, senderIdentity, setupOperation, fingerprint: 'SHA256:receiver',
                config: { host: 'receiver.private', port: 22, username: 'backup', path: '/backups',
                    hostKey: 'receiver.private ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' } }; },
            async acquirePluginRuntimeRegistryLease() {
                const lease = await f.host.acquirePluginRuntimeRegistryLease();
                return { ...lease, registry: { ...lease.registry, contributes: { backupDestinations:
                    lease.registry.contributes.backupDestinations.map(entry => ({ ...entry,
                        definition: { ...entry.definition, configSchema: { type: 'object' as const,
                            properties: { path: { type: 'string' as const } }, required: ['path'], additionalProperties: true } } })) } } };
            },
            async saveBackup() { return { ok: false, errorCode: 'deployment_conflict', error: 'deployment_conflict' }; },
        })({ ...f.input, intent: 'save', destinationSetup }, {});
        expect(result).toMatchObject({ ok: false, errorCode: 'deployment_conflict', effectAttempted: true,
            details: { destinationSetup: { ...destinationSetup, senderIdentity }, setupOperation } });
    });

    it.each(['test', 'save'] as const)('completes %s with typed approval_required optional capacity when remote Storage asks', async intent => {
        const f = fixture();
        const configure = createDeploymentBackupConfigureActionForHost({
            ...f.host,
            async executeNative() {
                return {
                    test: { kind: 'reachable', repositoryId: 'a'.repeat(64) },
                    capacity: { status: 'unknown', path: '/backups', reason: 'approval_required' },
                };
            },
        });
        const result = await configure({ ...f.input, intent }, {});
        const parsed = DeploymentBackupConfigureResultV1Schema.parse(result);
        expect(parsed).toMatchObject({
            kind: intent === 'save' ? 'configured' : 'tested',
            review: { capacity: { status: 'unknown', path: '/backups', reason: 'approval_required' } },
        });
        expect(f.counts.saves).toBe(intent === 'save' ? 1 : 0);
    });
});
