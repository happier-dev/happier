import { describe, expect, it } from 'vitest';
import { createNativeRailpackComposeModel } from '@/daemon/local/services/launch/nativeComposeRailpack';
import { nativeComposeSourceVariables } from '@/workspaces/projectSetup/nativeComposeInterpolation';
import { projectNativeComposeReview } from '@/workspaces/projectSetup/nativeComposeReview';
import { ownServerDeployRequiresConfirmation, projectOwnServerDeploymentReview } from './ownServerDeploymentReview';
import { createDeploymentEnvironmentDetailV1, createDeploymentReceiptDetailV1 } from '@happier-dev/deployments/testing/v1';
import { DeploymentBackupConfigurationV1Schema, OwnServerDeploymentInputBasisV1Schema } from '@happier-dev/deployments/contracts/v1';
import { DeploymentMachineReviewV1Schema } from '@happier-dev/protocol/deployments/deploymentReviewV1';
import { createDeploymentSecretVariableBindingV1 } from '@happier-dev/deployment-protocol/testing/v1';

describe('own-server deployment review reference changes', () => {
    it.each([
        { name: 'first clean Deploy', first: true, direct: true },
        { name: 'same deployment operands', direct: true },
        { name: 'retries a failed receipt with unchanged operands', retry: true, direct: true },
        { name: 'changed manifest', changed: true, direct: false },
        { name: 'changed failure policy', changedFailurePolicy: true, direct: false },
        { name: 'privileged service', privileged: true, direct: false },
        { name: 'missing restart policy', missingRestart: true, direct: false },
        { name: 'another build Machine', remote: true, direct: false },
    ])('decides whether $name needs a question after native inspection', async ({ first, changed, changedFailurePolicy, retry, privileged, remote, missingRestart, direct }) => {
        const environment = createDeploymentEnvironmentDetailV1();
        const receipt = createDeploymentReceiptDetailV1();
        const link = environment.targetLinks[0]!.targetLink;
        const machineId = environment.environment.controllerMachineId;
        if (!machineId) throw new Error('Expected the control Machine');
        const approved = OwnServerDeploymentInputBasisV1Schema.parse({ v: 1,
            environmentId: environment.environment.id, environmentRevision: 1, targetLinkId: link.id, targetLinkRevision: 1,
            sourceIntent: receipt.content.sourceIntent, members: [{ machineId, installationId: 'installation-a' }],
            bindings: [], images: [], manifestFingerprint: 'review-fixture', configInputDigests: [],
            physicalProjectName: 'review-fixture', toolVersion: '2.39.4', services: ['app'], profiles: [] });
        const inputBasis = { ...approved, environmentRevision: 3, targetLinkRevision: 2,
            ...(changed ? { manifestFingerprint: 'edited-compose' } : {}) };
        const previous = { ...receipt, content: { ...receipt.content, ownServer: { approvedInputBasis: approved } } };
        const servingReceipt = first || retry ? null : previous;
        const content = { ...receipt.content, onFailure: changedFailurePolicy
            ? receipt.content.onFailure === 'rollbackAll' ? 'keepPartial' as const : 'rollbackAll' as const
            : receipt.content.onFailure };
        const baseline = first ? undefined : previous.content;
        if (servingReceipt) link.activeDeploymentId = servingReceipt.deployment.id;
        const review = projectOwnServerDeploymentReview({ machineId, environment, inputBasis, servingReceipt,
            nativeReview: projectNativeComposeReview({ services: { app: { privileged: privileged ?? false, ...(missingRestart ? {} : { restart: 'unless-stopped' }) } } }, '/release', value => value),
            target: { engine: 'native', requiresAwakeComputerAndDockerDesktop: false, domains: 'notDetermined' } });
        const inspected = { review, inputBasis, content, readBaselineContent: async () => baseline,
            hasPriorDeployment: !first, controllerMachineId: machineId, buildMachineId: remote ? 'another-machine' : machineId };
        expect(await ownServerDeployRequiresConfirmation(inspected)).toBe(!direct);
    });

    it('says nothing about variable use for a Railpack app, which receives every variable it is given', () => {
        const environment = createDeploymentEnvironmentDetailV1();
        const receipt = createDeploymentReceiptDetailV1();
        const link = environment.targetLinks[0]!.targetLink;
        if (receipt.content.sourceIntent.kind !== 'repository') throw new Error('Expected a repository fixture');
        const variable = { purpose: 'variable' as const, name: 'API_URL', phase: 'runtime' as const,
            source: { kind: 'value' as const, value: 'https://api.test' } };
        const basisFor = (railpack?: { port: number }) => OwnServerDeploymentInputBasisV1Schema.parse({ v: 1,
            environmentId: environment.environment.id, environmentRevision: environment.environment.revision,
            targetLinkId: link.id, targetLinkRevision: link.revision,
            sourceIntent: { ...receipt.content.sourceIntent, ...(railpack ? { railpack } : {}) },
            members: link.members.map(({ machineId, installationId }) => ({ machineId, installationId })),
            bindings: [variable], images: [], manifestFingerprint: 'review-fixture', configInputDigests: [],
            physicalProjectName: 'review-fixture', toolVersion: '2.39.4', services: ['app'], profiles: [] });
        const reviewOf = (inputBasis: ReturnType<typeof basisFor>, model: Record<string, unknown>) =>
            projectOwnServerDeploymentReview({ machineId: 'runtime-a', environment, inputBasis, servingReceipt: null,
                nativeReview: projectNativeComposeReview(model, '/release', value => value, nativeComposeSourceVariables(model)),
                target: { engine: 'native', requiresAwakeComputerAndDockerDesktop: false, domains: 'notDetermined' } });
        const railpackModel = createNativeRailpackComposeModel({ projectName: 'app', sourceRoot: '/release', overrides: { port: 3000 },
            runtimeVariableNames: [variable.name] });
        expect(reviewOf(basisFor({ port: 3000 }), railpackModel)).not.toHaveProperty('variableUseWarnings');
        // Happier writes this Compose file, so the review never asks the person to repair it.
        expect(reviewOf(basisFor({ port: 3000 }), railpackModel).risks).toEqual([]);
        // The same variable in a Compose file that never reads it is still worth saying.
        expect(reviewOf(basisFor(), { services: { app: {} } }))
            .toMatchObject({ variableUseWarnings: [{ kind: 'unusedBinding', name: 'API_URL' }] });
    });
    it('does not suspect a misspelling in the connection variables a database template declares itself', () => {
        const base = createDeploymentEnvironmentDetailV1();
        const link = base.targetLinks[0]!.targetLink;
        const receipt = createDeploymentReceiptDetailV1();
        const environment = createDeploymentEnvironmentDetailV1({ ...base, content: { ...base.content, template: {
            templateRef: { sourceId: 'apps', itemId: 'postgresql', version: '1', ref: { kind: 'content', digest: `sha256:${'a'.repeat(64)}` } },
            definition: { kind: 'stored', contentRevision: 1, composeDigest: `sha256:${'b'.repeat(64)}` }, services: ['database'],
            data: [{ engine: 'postgres', service: 'database', port: 5432, variables: { host: 'DB_HOST' } }],
        } } });
        const variable = (name: string) => ({ purpose: 'variable' as const, name, phase: 'runtime' as const,
            source: { kind: 'value' as const, value: 'database' } });
        const inputBasis = OwnServerDeploymentInputBasisV1Schema.parse({ v: 1,
            environmentId: environment.environment.id, environmentRevision: environment.environment.revision,
            targetLinkId: link.id, targetLinkRevision: link.revision, sourceIntent: receipt.content.sourceIntent,
            members: link.members.map(({ machineId, installationId }) => ({ machineId, installationId })),
            bindings: [variable('DB_HOST'), variable('DB_HOTS')], images: [], manifestFingerprint: 'review-fixture', configInputDigests: [],
            physicalProjectName: 'review-fixture', toolVersion: '2.39.4', services: ['database'], profiles: [] });
        const model = { services: { database: {} } };
        expect(projectOwnServerDeploymentReview({ machineId: 'runtime-a', environment, inputBasis, servingReceipt: null,
            nativeReview: projectNativeComposeReview(model, '/release', value => value, nativeComposeSourceVariables(model)),
            target: { engine: 'native', requiresAwakeComputerAndDockerDesktop: false, domains: 'notDetermined' } }).variableUseWarnings)
            .toEqual([{ kind: 'unusedBinding', name: 'DB_HOTS' }]);
    });
    it('reviews requested build platforms without claiming that a different CPU means emulation', () => {
        const environment = createDeploymentEnvironmentDetailV1();
        const receipt = createDeploymentReceiptDetailV1();
        const link = environment.targetLinks[0]!.targetLink;
        const inputBasis = OwnServerDeploymentInputBasisV1Schema.parse({ v: 1,
            environmentId: environment.environment.id, environmentRevision: environment.environment.revision,
            targetLinkId: link.id, targetLinkRevision: link.revision, sourceIntent: receipt.content.sourceIntent,
            members: link.members.map(({ machineId, installationId }) => ({ machineId, installationId })),
            bindings: [], images: [], manifestFingerprint: 'review-fixture', configInputDigests: [],
            physicalProjectName: 'review-fixture', toolVersion: '2.39.4', services: ['app'], profiles: [],
            buildServices: ['app'], servicePlatforms: [{ service: 'app', platform: 'linux/arm64/v8' }] });
        const input = { machineId: 'runtime-a', environment, inputBasis, servingReceipt: null,
            nativeReview: { inspection: 'complete' as const, services: [], risks: [] },
            target: { engine: 'native' as const, requiresAwakeComputerAndDockerDesktop: false, domains: 'notDetermined' as const } };
        const reviewed = DeploymentMachineReviewV1Schema.parse(projectOwnServerDeploymentReview(input));
        expect(reviewed).toHaveProperty('buildSupport', { status: 'notObserved', requestedPlatforms: ['linux/arm64'] });
        expect(projectOwnServerDeploymentReview({ ...input, inputBasis: { ...inputBasis, buildServices: [] } }))
            .not.toHaveProperty('buildSupport');
    });
    it('compares the rendered reference with the exact serving launch and leaves absent evidence unknown', () => {
        const environment = createDeploymentEnvironmentDetailV1();
        const receipt = createDeploymentReceiptDetailV1();
        const link = environment.targetLinks[0]!.targetLink;
        const inputBasis = OwnServerDeploymentInputBasisV1Schema.parse({ v: 1,
            environmentId: environment.environment.id, environmentRevision: environment.environment.revision,
            targetLinkId: link.id, targetLinkRevision: link.revision, sourceIntent: receipt.content.sourceIntent,
            members: link.members.map(({ machineId, installationId }) => ({ machineId, installationId })),
            bindings: [], images: receipt.content.images, manifestFingerprint: 'review-fixture', configInputDigests: [],
            physicalProjectName: 'review-fixture', toolVersion: '2.39.4', services: ['app'], profiles: [] });
        const address = { machineId: 'builder-c', installationId: 'installation-c', name: 'DATABASE_URL',
            phase: 'runtime' as const, source: { kind: 'reference' as const, environmentId: 'source-database',
                export: 'database', via: 'privateNetwork' as const }, address: 'postgres://100.64.0.7:25432' };
        receipt.content.ownServer = { approvedInputBasis: inputBasis, referenceAddresses: [address] };
        const changedAddress = { ...address, address: 'postgres://100.64.0.7:35432' };
        const input = { machineId: 'builder-c', environment, inputBasis, servingReceipt: receipt,
            nativeReview: { inspection: 'complete' as const, services: [], risks: [] },
            target: { engine: 'native' as const, requiresAwakeComputerAndDockerDesktop: false,
                domains: 'notDetermined' as const },
            referenceAddresses: [changedAddress] };
        expect(projectOwnServerDeploymentReview(input)).toMatchObject({
            referenceChanges: [{ name: 'DATABASE_URL', phase: 'runtime' }],
        });
        for (const referenceAddresses of [[address], [{ ...changedAddress, installationId: 'new-installation' }],
            [{ ...changedAddress, source: { ...address.source, export: 'other-database' } }]]) {
            expect(projectOwnServerDeploymentReview({ ...input, referenceAddresses })).not.toHaveProperty('referenceChanges');
        }
        receipt.content.ownServer!.referenceAddresses!.push({ ...address, address: 'postgres://100.64.0.7:45432' });
        expect(projectOwnServerDeploymentReview(input)).not.toHaveProperty('referenceChanges');
        delete receipt.content.ownServer!.referenceAddresses;
        expect(projectOwnServerDeploymentReview(input)).not.toHaveProperty('referenceChanges');
        expect(projectOwnServerDeploymentReview({ ...input, servingReceipt: null })).not.toHaveProperty('referenceChanges');
    });

    it('names the services the serving version runs and the reviewed one no longer has', () => {
        const environment = createDeploymentEnvironmentDetailV1();
        const receipt = createDeploymentReceiptDetailV1();
        const link = environment.targetLinks[0]!.targetLink;
        const running = (services: readonly string[]) => OwnServerDeploymentInputBasisV1Schema.parse({ v: 1,
            environmentId: environment.environment.id, environmentRevision: environment.environment.revision,
            targetLinkId: link.id, targetLinkRevision: link.revision, sourceIntent: receipt.content.sourceIntent,
            members: link.members.map(({ machineId, installationId }) => ({ machineId, installationId })),
            bindings: [], images: [], manifestFingerprint: 'review-fixture', configInputDigests: [],
            physicalProjectName: 'review-fixture', toolVersion: '2.39.4', services, profiles: [] });
        receipt.content.ownServer = { approvedInputBasis: running(['db', 'database-2']) };
        const input = { machineId: 'machine-a', environment, inputBasis: running(['db']), servingReceipt: receipt,
            nativeReview: { inspection: 'complete' as const, services: [], risks: [] },
            target: { engine: 'native' as const, requiresAwakeComputerAndDockerDesktop: false, domains: 'notDetermined' as const } };
        const review = projectOwnServerDeploymentReview(input);
        expect(review.stoppedServices).toEqual(['database-2']);
        expect(DeploymentMachineReviewV1Schema.parse(review)).toEqual(review);
        // Choosing some services leaves the others running; the same services, or a first deploy, stop nothing.
        expect(projectOwnServerDeploymentReview({ ...input, selectedServices: ['db'] })).not.toHaveProperty('stoppedServices');
        expect(projectOwnServerDeploymentReview({ ...input, inputBasis: running(['db', 'database-2', 'web']) })).not.toHaveProperty('stoppedServices');
        expect(projectOwnServerDeploymentReview({ ...input, servingReceipt: null })).not.toHaveProperty('stoppedServices');
    });

    it('carries the resolver\'s route for a changed Happier network reference, and none for a native one', () => {
        const environment = createDeploymentEnvironmentDetailV1();
        const receipt = createDeploymentReceiptDetailV1();
        const link = environment.targetLinks[0]!.targetLink;
        const inputBasis = OwnServerDeploymentInputBasisV1Schema.parse({ v: 1,
            environmentId: environment.environment.id, environmentRevision: environment.environment.revision,
            targetLinkId: link.id, targetLinkRevision: link.revision, sourceIntent: receipt.content.sourceIntent,
            members: link.members.map(({ machineId, installationId }) => ({ machineId, installationId })),
            bindings: [], images: receipt.content.images, manifestFingerprint: 'review-fixture', configInputDigests: [],
            physicalProjectName: 'review-fixture', toolVersion: '2.39.4', services: ['app'], profiles: [] });
        const reference = (name: string, address: string, component?: 'port') => ({ machineId: 'builder-c', installationId: 'installation-c', name,
            phase: 'runtime' as const, source: { kind: 'reference' as const, environmentId: 'source-database',
                export: name, via: 'auto' as const, ...(component ? { component } : {}) }, address });
        receipt.content.ownServer = { approvedInputBasis: inputBasis, referenceAddresses: [
            reference('DATABASE_PORT', '41000', 'port'), reference('CACHE_URL', 'redis://100.64.0.7:6379')] };
        const review = projectOwnServerDeploymentReview({ machineId: 'builder-c', environment, inputBasis, servingReceipt: receipt,
            nativeReview: { inspection: 'complete' as const, services: [], risks: [] },
            target: { engine: 'native' as const, requiresAwakeComputerAndDockerDesktop: false, domains: 'notDetermined' as const },
            referenceAddresses: [{ ...reference('DATABASE_PORT', '41001', 'port'),
                route: { kind: 'iroh', observedPath: 'relay', listenerUrl: 'postgres://127.0.0.1:41001' } },
                reference('CACHE_URL', 'redis://100.64.0.8:6379')] });
        expect(review.referenceChanges).toEqual([
            { name: 'DATABASE_PORT', phase: 'runtime', route: { kind: 'iroh', observedPath: 'relay' } },
            { name: 'CACHE_URL', phase: 'runtime' },
        ]);
        expect(DeploymentMachineReviewV1Schema.parse(review)).toEqual(review);
    });

    it('projects canonical P45 pre-migration backup owner and availability without widening secret access', () => {
        const makeCase = () => {
            const environment = createDeploymentEnvironmentDetailV1();
            const receipt = createDeploymentReceiptDetailV1();
            const link = environment.targetLinks[0]!.targetLink;
            const databaseBinding = { purpose: 'variable' as const, name: 'DB_NAME', phase: 'runtime' as const,
                source: { kind: 'value' as const, value: 'private-db-name-sentinel' } };
            const destinationBinding = { purpose: 'backupDestination' as const, configKey: 'destination' as const, role: 'repositoryPassword' as const,
                source: createDeploymentSecretVariableBindingV1({ name: 'BACKUP_PW', phase: 'runtime', resourceId: 'pw', resourceRevision: 1 }).source };
            const templateBase = {
                templateRef: { sourceId: 'apps', itemId: 'postgresql', version: '17', ref: { kind: 'content' as const, digest: `sha256:${'a'.repeat(64)}` as const } },
                services: ['app', 'db'],
                definition: { kind: 'stored' as const, contentRevision: 1, composeDigest: `sha256:${'a'.repeat(64)}` as const },
            };
            environment.content.template = {
                ...templateBase,
                data: [{ engine: 'postgres', service: 'db', logicalBackup: { adapter: 'postgres-v1', database: 'DB_NAME' } }],
            };
            environment.content.backup = DeploymentBackupConfigurationV1Schema.parse({
                configRevision: 1,
                destinationRef: { pluginId: 'example.storage', localId: 's3' },
                occurrenceId: 's3-main',
                config: { endpoint: 'https://s3.example.invalid' },
                credentialBindings: [{ purpose: 'backupDestination', configKey: 'destination', role: 'repositoryPassword' }],
                sources: [{ kind: 'dump', sourceId: JSON.stringify(['dump', 'db']), service: 'db', consistency: 'logical' }],
                ownership: { environmentId: environment.environment.id, prefix: 'env/db' },
                retention: { kind: 'keepEverything' },
            });
            environment.content.bindings = [databaseBinding, destinationBinding];
            environment.content.ownServer = {
                rollout: 'recreate', autoRestorePreviousRelease: true,
                migration: { service: 'app', argv: ['pnpm', 'db:migrate'] },
                backupBeforeMigration: true, migrationFailurePolicy: 'rollbackCodeOnly',
            };
            const inputBasis = OwnServerDeploymentInputBasisV1Schema.parse({ v: 1,
                environmentId: environment.environment.id, environmentRevision: environment.environment.revision,
                targetLinkId: link.id, targetLinkRevision: link.revision, sourceIntent: receipt.content.sourceIntent,
                members: link.members.map(({ machineId, installationId }) => ({ machineId, installationId })),
                bindings: environment.content.bindings, images: receipt.content.images, manifestFingerprint: 'review-fixture',
                configInputDigests: [], physicalProjectName: 'review-fixture', toolVersion: '2.39.4', services: ['app', 'db'], profiles: [],
                ownServer: environment.content.ownServer });
            const base = { machineId: 'runtime-a', environment, inputBasis, servingReceipt: receipt,
                nativeReview: { inspection: 'complete' as const, services: [], risks: [] },
                target: { engine: 'native' as const, requiresAwakeComputerAndDockerDesktop: false, domains: 'notDetermined' as const } };
            return { environment, inputBasis, base };
        };

        // Available: bound P45 postgres-v1 owner with serving receipt and required bindings, never leaking values.
        const available = makeCase();
        const availableReview = DeploymentMachineReviewV1Schema.parse(projectOwnServerDeploymentReview(available.base));
        expect(availableReview).toHaveProperty('preMigrationBackup', { status: 'available', service: 'db', adapter: 'postgres-v1' });
        expect(JSON.stringify(availableReview)).not.toContain('private-db-name-sentinel');

        // First deploy (no serving receipt): pre-migration backup is unavailable.
        const firstDeploy = DeploymentMachineReviewV1Schema.parse(projectOwnServerDeploymentReview({ ...available.base, servingReceipt: null }));
        expect(firstDeploy).toHaveProperty('preMigrationBackup', { status: 'unavailable', reason: 'no_serving_deployment' });

        // Deliberately off: discloses disabled choice with bound owner.
        const disabled = makeCase();
        disabled.environment.content.ownServer!.backupBeforeMigration = false;
        expect(DeploymentMachineReviewV1Schema.parse(projectOwnServerDeploymentReview(disabled.base)))
            .toHaveProperty('preMigrationBackup', { status: 'disabled', service: 'db' });

        // Unconfigured backup: unavailable, never claims backup is available.
        const unconfigured = makeCase();
        delete unconfigured.environment.content.backup;
        expect(DeploymentMachineReviewV1Schema.parse(projectOwnServerDeploymentReview(unconfigured.base)))
            .toHaveProperty('preMigrationBackup', { status: 'unavailable', reason: 'no_backup_configuration' });

        // Backup explicitly marked notNeeded: unavailable.
        const notNeeded = makeCase();
        notNeeded.environment.content.backup = { notNeeded: true };
        expect(DeploymentMachineReviewV1Schema.parse(projectOwnServerDeploymentReview(notNeeded.base)))
            .toHaveProperty('preMigrationBackup', { status: 'unavailable', reason: 'backup_not_needed' });

        // Non-postgres data owner (mysql-v1): unsupported for pre-migration backup.
        const unsupported = makeCase();
        unsupported.environment.content.template = {
            ...unsupported.environment.content.template!,
            data: [{ engine: 'mysql', service: 'db', logicalBackup: { adapter: 'mysql-v1', database: 'DB_NAME' } }],
        };
        expect(DeploymentMachineReviewV1Schema.parse(projectOwnServerDeploymentReview(unsupported.base)))
            .toHaveProperty('preMigrationBackup', { status: 'unavailable', reason: 'unsupported_data_owner' });

        // Another database listed first doesn't hide the PostgreSQL one behind it.
        const documentsFirst = makeCase();
        const documentsBackup = documentsFirst.environment.content.backup;
        if (!documentsBackup || 'notNeeded' in documentsBackup) throw new Error('Expected configured backups');
        documentsBackup.sources.unshift({ kind: 'dump', sourceId: 'documents', service: 'documents', consistency: 'logical' });
        documentsFirst.environment.content.template!.data!.unshift({ engine: 'mongo', service: 'documents',
            logicalBackup: { adapter: 'mongo-v1', database: 'MONGO_NAME' } });
        expect(DeploymentMachineReviewV1Schema.parse(projectOwnServerDeploymentReview(documentsFirst.base)))
            .toHaveProperty('preMigrationBackup', { status: 'available', service: 'db', adapter: 'postgres-v1' });

        // Missing required binding: unavailable.
        const missingBinding = makeCase();
        missingBinding.inputBasis = { ...missingBinding.inputBasis, bindings: [] };
        expect(DeploymentMachineReviewV1Schema.parse(projectOwnServerDeploymentReview({ ...missingBinding.base, inputBasis: missingBinding.inputBasis })))
            .toHaveProperty('preMigrationBackup', { status: 'unavailable', reason: 'missing_binding' });

        // No migration configured: preMigrationBackup omitted.
        const noMigration = makeCase();
        delete noMigration.environment.content.ownServer!.migration;
        expect(DeploymentMachineReviewV1Schema.parse(projectOwnServerDeploymentReview(noMigration.base)))
            .not.toHaveProperty('preMigrationBackup');

        // Only other services deploy: the migration doesn't run, so nothing is said about it.
        const otherService = DeploymentMachineReviewV1Schema.parse(projectOwnServerDeploymentReview({ ...available.base, selectedServices: ['db'] }));
        expect(otherService).not.toHaveProperty('preMigrationBackup');
        expect(otherService.ownServer).not.toHaveProperty('migration');
        expect(DeploymentMachineReviewV1Schema.parse(projectOwnServerDeploymentReview({ ...available.base, selectedServices: ['app'] })))
            .toHaveProperty('ownServer.migration');
    });
});
