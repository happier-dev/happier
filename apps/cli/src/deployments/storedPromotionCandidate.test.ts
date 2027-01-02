import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { createDeploymentEnvironmentDetailV1, createDeploymentReceiptDetailV1 } from '@happier-dev/deployments/testing/v1';
import { createStoredPromotionReceiptContentForHost, prepareStoredPromotionCandidate, readPromotionSelectionForHost, readStoredPromotionCandidateForHost, usesCapturedPromotionImages, usesCapturedPromotionSource } from './storedPromotionCandidate';
import { projectDeploymentFailure } from './deploymentFailure';
import { preparePromotionForHost } from './preparePromotionForHost';
import { readDeploymentSourceIntentForHost } from './readDeploymentSourceIntentForHost';
import { createDeploymentSecretVariableBindingV1 } from '@happier-dev/deployment-protocol/testing/v1';
import { environmentSecretMarkFixture } from './secrets/machineSecretGrant.testkit';
import { readDeploymentFailureRecoveryV1 } from '@happier-dev/protocol/deployments/deploymentFailureRecoveryV1';

const definition = (document: string, contentRevision: number) => ({ kind: 'stored' as const, document, contentRevision,
    composeDigest: `sha256:${createHash('sha256').update(document).digest('hex')}`, profiles: [], services: ['app'] });

describe('stored promotion destination candidate', () => {
    it('refuses a platform rebuild while allowing image promotion to the same target', async () => {
        const source = createDeploymentReceiptDetailV1();
        const destination = createDeploymentEnvironmentDetailV1();
        const link = destination.targetLinks[0].targetLink;
        link.source = { kind: 'plugin', contribution: { pluginId: 'happier.deploy.cloudflare', localId: 'workers' } };
        link.targetKind = 'cloudflare-workers';
        destination.environment.runtimeTargetLinkId = link.id;
        const input = { serverId: destination.environment.serverId, environmentId: destination.environment.id,
            sourceEnvironmentId: source.deployment.environmentId, sourceDeploymentId: source.deployment.id };
        const readers = {
            async readEnvironmentMetadata() { return { ...destination.environment, id: source.deployment.environmentId }; },
            async readEnvironment() { return destination; },
            async readReceipt() { return source; },
        };
        await expect(readPromotionSelectionForHost({ input: { ...input, artifact: 'image' }, context: {} }, readers))
            .resolves.toMatchObject({ link: { id: link.id }, artifact: 'image' });
        await expect(readPromotionSelectionForHost({ input: { ...input, artifact: 'rebuild' }, context: {} }, readers))
            .rejects.toMatchObject({ code: 'unsupported' });
    });

    it('promotes a deployment with its new Environment mark only when it was prepared for the Environment it comes from', async () => {
        const source = createDeploymentReceiptDetailV1();
        Object.assign(source.content, { futureReceiptField: { revision: 2 } });
        source.content.sourceIntent = definition('{"services":{"app":{"image":"app:receipt"}}}', 1);
        const destination = createDeploymentEnvironmentDetailV1();
        destination.content.definition = definition('{"services":{"app":{"image":"app:old"}}}', 1);
        destination.environment.runtimeTargetLinkId = destination.targetLinks[0].targetLink.id;
        const [from, to] = ['A'.repeat(43), 'B'.repeat(43)];
        let current: NonNullable<typeof source.content.sourceRepository> | undefined;
        const promote = async (secretMark: string | undefined, sourceContent: Readonly<{ secretAnchor?: { value: string }; trusted: boolean }>) => {
            source.content.secretMark = secretMark;
            const published: unknown[] = [];
            return preparePromotionForHost({ input: { serverId: destination.environment.serverId, environmentId: destination.environment.id,
                sourceEnvironmentId: source.deployment.environmentId, sourceDeploymentId: source.deployment.id, artifact: 'image' }, context: {} }, {
                async readEnvironmentMetadata() { return { ...destination.environment, id: source.deployment.environmentId, protection: 'nonProduction' }; },
                async readEnvironment() { return destination; }, async readReceipt() { return source; },
                async readSourceContent() { return sourceContent; }, async readProjectRepository() { return current; },
                async createCandidate(_environment, content) {
                    expect(content).not.toHaveProperty('futureReceiptField');
                    published.push('secretMark' in content ? content.secretMark : undefined);
                    return { contentArtifactId: 'candidate', contentHeaderVersion: 1, contentBodyVersion: 1 };
                },
            }).then(() => published, error => error.details?.projectRepository ?? error.details?.requiredFact ?? error);
        };
        // A plain destination asks nothing.
        expect(await promote(undefined, { trusted: false })).toEqual([undefined]);
        destination.content.secretAnchor = { value: to };
        expect(await promote(environmentSecretMarkFixture(from, 'deployment'), { secretAnchor: { value: from }, trusted: true }))
            .toEqual([environmentSecretMarkFixture(to, 'deployment')]);
        expect(await promote(undefined, { secretAnchor: { value: from }, trusted: true })).toBe('deploymentPreparedForEnvironment');
        expect(await promote(environmentSecretMarkFixture(to, 'deployment'), { secretAnchor: { value: from }, trusted: true }))
            .toBe('deploymentPreparedForEnvironment');
        expect(await promote(environmentSecretMarkFixture(from, 'deployment'), { secretAnchor: { value: from }, trusted: false }))
            .toBe('environmentVariablesSavedForContent');

        // Production's secrets go only to the repository its variables were saved with, not to the one the Project names now.
        const repository = (nameWithOwner: string) => ({ provider: { id: 'happier.scm.forge.github/github', kind: 'github' as const, displayName: 'GitHub', baseUrl: 'https://github.com' },
            repository: { nameWithOwner, cloneUrl: `https://github.com/${nameWithOwner}.git` }, protocol: 'https' as const });
        const own = { secretAnchor: { value: from }, trusted: true }, mark = environmentSecretMarkFixture(from, 'deployment');
        source.content.sourceIntent = { kind: 'repository', projectSourceId: destination.environment.projectSourceId, sha: 'a'.repeat(40), sourceRevision: 1,
            compose: { path: 'compose.yml', profiles: [], services: ['app'] } };
        destination.environment.id = 'production';
        destination.environment.protection = 'production';
        destination.targetLinks[0].targetLink.environmentId = 'production';
        destination.content.secretAnchor = { value: to, repository: repository('owner/app') };
        source.content.sourceRepository = repository('owner/app');
        expect(await promote(mark, own)).toEqual([environmentSecretMarkFixture(to, 'deployment')]);
        destination.content.bindings = [createDeploymentSecretVariableBindingV1({ name: 'TOKEN', phase: 'runtime', resourceId: 'secret', resourceRevision: 1 })];
        expect(await promote(mark, own)).toEqual([environmentSecretMarkFixture(to, 'deployment')]);
        // The Project moved on: the variables are saved for the former repository, or the deployment comes from it.
        current = source.content.sourceRepository = repository('owner/other');
        expect(await promote(mark, own)).toBe('owner/other');
        current = repository('owner/app');
        expect(await promote(mark, own)).toBe('deploymentPreparedForEnvironment');
        delete source.content.sourceRepository;
        expect(await promote(mark, own)).toBe('deploymentPreparedForEnvironment');
    });

    it('refuses promotion when the destination Environment content is unavailable', () => {
        const source = createDeploymentReceiptDetailV1();
        const destination = { ...createDeploymentEnvironmentDetailV1(), content: null };
        expect(() => prepareStoredPromotionCandidate(source, destination)).toThrow(
            expect.objectContaining({ code: 'deployment_content_unavailable' }),
        );
    });

    it('names the missing destination builder and allows the same running-unverified receipt after configuring it', async () => {
        const source = createDeploymentReceiptDetailV1();
        source.deployment.state = 'running_unverified';
        source.content.sourceIntent = definition('{"services":{"app":{"image":"app:receipt"}}}', 1);
        const destination = createDeploymentEnvironmentDetailV1();
        destination.content.definition = definition('{"services":{"app":{"image":"app:old"}}}', 1);
        delete destination.environment.buildMachineId;
        destination.environment.runtimeTargetLinkId = destination.targetLinks[0].targetLink.id;
        const request = { input: { serverId: destination.environment.serverId, environmentId: destination.environment.id,
            sourceEnvironmentId: source.deployment.environmentId, sourceDeploymentId: source.deployment.id,
            artifact: 'image' as const }, context: {} };
        // Persisted Environment/Receipt reads are the boundary; preparation and failure presentation stay real.
        const readers = { async readEnvironmentMetadata() { return { ...destination.environment, id: source.deployment.environmentId }; },
            async readEnvironment() { return destination; }, async readReceipt() { return source; } };
        const failure = await readStoredPromotionCandidateForHost(request, readers).then(() => null,
            error => projectDeploymentFailure(error.code, error));
        expect(failure).toMatchObject({ ok: false, errorCode: 'required_fact_unavailable', details: { requiredFact: 'buildMachineId' } });
        if (!failure) throw new Error('Missing builder must refuse preparation');
        expect(readDeploymentFailureRecoveryV1(failure.errorCode, failure.details)).toMatchObject({
            requiredFact: 'buildMachineId', nextAction: { kind: 'navigate', destination: 'settings' } });
        destination.environment.buildMachineId = 'configured-builder';
        expect(await readStoredPromotionCandidateForHost(request, readers)).toMatchObject({ buildMachineId: 'configured-builder',
            sourceReceipt: { deployment: { id: source.deployment.id, state: 'running_unverified' } } });
    });

    it.each(['repository', 'folder', 'stored'] as const)('pins the %s release and retained images for the Production review', async kind => {
        const source = createDeploymentReceiptDetailV1();
        const destination = createDeploymentEnvironmentDetailV1();
        destination.environment.id = 'production';
        destination.environment.protection = 'production';
        destination.environment.runtimeTargetLinkId = destination.targetLinks[0].targetLink.id;
        destination.targetLinks[0].targetLink.environmentId = destination.environment.id;
        if (source.content.sourceIntent.kind !== 'repository') throw new Error('Expected repository fixture');
        const compose = { path: 'compose.release.yml', profiles: [], services: ['app'] };
        source.content.sourceIntent = kind === 'repository' ? { ...source.content.sourceIntent, projectSourceId: destination.environment.projectSourceId,
            sha: 'a'.repeat(40), sourceRevision: 12, compose }
            : kind === 'folder' ? { kind, workspaceId: 'reviewed-folder', manifestFingerprint: `sha256:${'f'.repeat(64)}`,
                fileCount: 2, totalBytes: 128, excludedPaths: [], compose }
                : definition('{"services":{"app":{"image":"app:captured"}}}', 19);
        destination.environment.capabilities.manage = false;
        const sourceEnvironment = { ...destination.environment, id: source.deployment.environmentId, protection: 'nonProduction' as const };
        const request = { input: {
            serverId: destination.environment.serverId, environmentId: destination.environment.id,
            sourceEnvironmentId: sourceEnvironment.id, sourceDeploymentId: source.deployment.id, artifact: 'image' as const,
        }, context: {} };
        const readers = {
            async readEnvironmentMetadata() { return sourceEnvironment; },
            async readEnvironment() { return destination; },
            async readReceipt() { return source; },
        };
        const candidate = await readStoredPromotionCandidateForHost(request, readers);
        expect(candidate.candidateEnvironmentContent).toEqual(destination.content);
        expect(candidate.artifact).toBe('image');
        expect(usesCapturedPromotionSource('deployments.promote', destination.environment.protection)).toBe(true);
        expect(usesCapturedPromotionImages('deployments.promote', destination.environment.protection, request.input)).toBe(true);
        expect(createStoredPromotionReceiptContentForHost(candidate, 'rollbackAll')).toMatchObject({
            sourceIntent: source.content.sourceIntent, images: source.content.images,
        });
        await expect(readStoredPromotionCandidateForHost(request, { ...readers,
            async readEnvironmentMetadata() { return { ...sourceEnvironment, projectSourceId: 'different-app' }; },
        })).rejects.toMatchObject({ code: 'target_mismatch' });
    });

    it('admits retry through Promote when the present source version differs from the Production Compose definition', async () => {
        const source = createDeploymentReceiptDetailV1();
        source.content.sourceIntent = definition('{"services":{"app":{"image":"app:source"}}}', 1);
        const destination = createDeploymentEnvironmentDetailV1();
        destination.environment.id = 'production';
        destination.environment.protection = 'production';
        destination.environment.runtimeTargetLinkId = destination.targetLinks[0].targetLink.id;
        destination.targetLinks[0].targetLink.environmentId = destination.environment.id;
        destination.content.definition = definition('{"services":{"app":{"image":"app:destination"}}}', 2);
        const sourceEnvironment = { ...destination.environment, id: source.deployment.environmentId, protection: 'nonProduction' as const };
        const intent = { serverId: destination.environment.serverId, environmentId: destination.environment.id,
            sourceEnvironmentId: sourceEnvironment.id, sourceDeploymentId: source.deployment.id, artifact: 'image' as const };
        const readers = {
            async readEnvironmentMetadata() { return sourceEnvironment; },
            async readEnvironment() { return destination; },
            async readReceipt() { return source; },
        };
        const first = await readStoredPromotionCandidateForHost({ input: intent, context: {} }, readers);
        const failed = { ...createStoredPromotionReceiptContentForHost(first, 'rollbackAll'),
            failure: { code: 'native_health_check_failed', phase: 'observe' } };
        const host = { credentials: { token: 'fixture', encryption: null }, serverId: 'home',
            serverHttpBaseUrl: 'https://home.test', machineId: 'controller', async assertAuthority() {},
            async resolveRequesterIdentity(): Promise<never> { throw new Error('Stored source needs no workspace'); } };

        await expect(readDeploymentSourceIntentForHost({ host, request: {
            environment: destination, sourceIntent: failed.sourceIntent, actionId: 'deployments.deploy', context: {},
        } })).rejects.toMatchObject({ code: 'deployment_conflict' });
        const retry = await readStoredPromotionCandidateForHost({ input: { ...intent, requestKey: 'retry' }, context: {} }, readers);
        expect(createStoredPromotionReceiptContentForHost(retry, 'rollbackAll')).toMatchObject({
            sourceIntent: failed.sourceIntent, images: source.content.images,
        });
        expect(retry.candidateEnvironmentContent.definition).toEqual(destination.content.definition);
    });

    it('admits explicitly reviewed exact-definition rebuild promotion without rejecting before reading Environments', async () => {
        const source = createDeploymentReceiptDetailV1();
        const destination = createDeploymentEnvironmentDetailV1();
        destination.environment.id = 'production';
        destination.environment.protection = 'production';
        destination.environment.capabilities.manage = false;
        destination.environment.runtimeTargetLinkId = destination.targetLinks[0].targetLink.id;
        destination.targetLinks[0].targetLink.environmentId = destination.environment.id;
        if (source.content.sourceIntent.kind !== 'repository') throw new Error('Expected repository fixture');
        source.content.sourceIntent = { ...source.content.sourceIntent, projectSourceId: destination.environment.projectSourceId,
            sha: 'b'.repeat(40), sourceRevision: 15, compose: { path: 'compose.release.yml', profiles: [], services: ['app'] } };
        const sourceEnvironment = { ...destination.environment, id: source.deployment.environmentId, protection: 'nonProduction' as const };
        const request = { input: {
            serverId: destination.environment.serverId, environmentId: destination.environment.id,
            sourceEnvironmentId: sourceEnvironment.id, sourceDeploymentId: source.deployment.id, artifact: 'rebuild' as const,
        }, context: {} };
        const readers = {
            async readEnvironmentMetadata() { return sourceEnvironment; },
            async readEnvironment() { return destination; },
            async readReceipt() { return source; },
        };
        const candidate = await readStoredPromotionCandidateForHost(request, readers);
        expect(candidate.candidateEnvironmentContent).toEqual(destination.content);
        expect(candidate.artifact).toBe('rebuild');
        expect(usesCapturedPromotionSource('deployments.promote', destination.environment.protection)).toBe(true);
        expect(usesCapturedPromotionImages('deployments.promote', destination.environment.protection, { artifact: 'image' })).toBe(true);
        expect(usesCapturedPromotionImages('deployments.promote', destination.environment.protection, request.input)).toBe(false);
        expect(createStoredPromotionReceiptContentForHost(candidate, 'rollbackAll')).toMatchObject({
            sourceIntent: source.content.sourceIntent, images: source.content.images,
        });
    });

    it('copies the captured receipt definition while retaining every destination-owned choice', () => {
        const source = createDeploymentReceiptDetailV1();
        source.content.sourceIntent = definition('{"services":{"app":{"image":"app:receipt-X"}}}', 19);
        const destination = createDeploymentEnvironmentDetailV1();
        destination.content.definition = definition('{"services":{"app":{"image":"app:incumbent"}}}', 3);
        destination.content.bindings = [{ purpose: 'variable', name: 'DESTINATION_ONLY', phase: 'runtime',
            source: { kind: 'value', value: 'production' } }];
        destination.content.ownServer = { rollout: 'startFirst', autoRestorePreviousRelease: false };
        const before = structuredClone(destination);
        const candidate = prepareStoredPromotionCandidate(source, destination);
        expect(candidate).toEqual({ ...destination.content,
            definition: { ...source.content.sourceIntent, contentRevision: 4 } });
        expect(destination).toEqual(before);
        expect(candidate.bindings).toBe(destination.content.bindings);
        expect(candidate.ownServer).toBe(destination.content.ownServer);
    });
    it('keeps the destination definition revision for equal captured bytes and refuses a deployer-only writer at admission', async () => {
        const source = createDeploymentReceiptDetailV1();
        const destination = createDeploymentEnvironmentDetailV1();
        source.content.sourceIntent = definition('{"services":{"app":{"image":"app:X"}}}', 19);
        destination.content.definition = { ...source.content.sourceIntent, contentRevision: 3 };
        expect(prepareStoredPromotionCandidate(source, destination).definition).toEqual(destination.content.definition);
        destination.environment.capabilities.manage = false;
        await expect(readStoredPromotionCandidateForHost({ input: {
            serverId: destination.environment.serverId, environmentId: destination.environment.id,
            sourceEnvironmentId: source.deployment.environmentId, sourceDeploymentId: source.deployment.id, artifact: 'image',
        }, context: {} }, {
            async readEnvironmentMetadata() { return { ...destination.environment, capabilities: { ...destination.environment.capabilities, deploy: true } }; },
            async readEnvironment() { return destination; }, async readReceipt() { return source; },
        })).rejects.toMatchObject({ code: 'deployment_access_denied' });
    });
});
