import { describe, expect, it } from 'vitest';
import { createDeploymentReceiptDetailV1, createDeploymentTargetLinkHeaderV1 } from '@happier-dev/deployments/testing/v1';
import { createDeploymentReceiptHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';
import { DeploymentDataTeardownContentV1Schema, readDeploymentReceiptActionFactsV1 } from '@happier-dev/deployments/contracts/v1';
import { deploymentRevisionLabelV1, projectDeploymentReceiptFactsV1, projectDeploymentReceiptHistoryEntryV1, projectDeploymentReceiptSourceFactsV1, projectOpenedDeploymentHistoryEntryV1, selectDeploymentReceiptRetainedHistoryV1 } from './deploymentReceiptFacts';

describe('receipt facts', () => {
    it.each([
        { actorKind: 'person', accountId: 'ana' },
        { actorKind: 'agent', sessionId: 'claude-session', onBehalfOf: { serverId: 'home', accountId: 'ana' } },
        { actorKind: 'workflow', runId: 'release-run', onBehalfOf: { serverId: 'home', accountId: 'ana' } },
    ] as const)('carries captured $actorKind attribution through private receipt and latest-deploy reads', async actor => {
        const { DeploymentContentV1Schema, DeploymentReceiptHistoryV1Schema } = await import('@happier-dev/deployments/contracts/v1');
        const receipt = createDeploymentReceiptDetailV1();
        receipt.content = DeploymentContentV1Schema.parse({ ...receipt.content, actor });
        const facts = projectDeploymentReceiptHistoryEntryV1(receipt);
        const history = DeploymentReceiptHistoryV1Schema.parse({ ok: true, nextCursor: null,
            items: [{ ...receipt.deployment, actor: 'actor' in facts ? facts.actor : undefined }] });
        expect(history.items[0]).toHaveProperty('actor', actor);
        expect(projectDeploymentReceiptSourceFactsV1(receipt.content)).toHaveProperty('actor', actor);
        expect(projectDeploymentReceiptFactsV1(receipt)).toHaveProperty('actor', actor);
    });
    it('keeps historical actor kind unknown instead of inferring it from the requesting Account', () => {
        const receipt = createDeploymentReceiptDetailV1();
        expect(projectDeploymentReceiptSourceFactsV1(receipt.content)).toHaveProperty('actor', null);
    });
    it.each(['running', 'failed'] as const)('carries controller and %s member step timing through the parsed history read', async state => {
        const { DeploymentReceiptHistoryV1Schema } = await import('@happier-dev/deployments/contracts/v1');
        const receipt = createDeploymentReceiptDetailV1();
        receipt.content.steps = [{ id: 'prepare', label: 'Prepare', state: 'succeeded', startedAtMs: 100, settledAtMs: 200, durationMs: 100 }];
        receipt.content.machineResults = [{ machineId: 'machine-a', installationId: 'installation-a',
            steps: [{ id: 'activate', label: 'Activate', state, startedAtMs: 200 }],
            activation: 'pending', health: 'unknown' }];
        const facts = projectDeploymentReceiptHistoryEntryV1(receipt);
        const page = DeploymentReceiptHistoryV1Schema.parse({ ok: true, nextCursor: null,
            items: [{ ...receipt.deployment, steps: facts.steps }] });
        expect(page.items[0]?.steps).toEqual([
            { id: 'prepare', label: 'Prepare', state: 'succeeded', startedAtMs: 100, settledAtMs: 200, durationMs: 100 },
            { id: 'activate', label: 'Activate', state, startedAtMs: 200, machineId: 'machine-a' },
        ]);
    });
    it('projects historical Machines from opened receipt content without consulting current placement', () => {
        const receipt = createDeploymentReceiptDetailV1();
        receipt.content.machines = ['former-runtime'];
        receipt.content.buildMachineId = 'former-builder';
        receipt.deployment.acceptedExecution = { v: 1,
            controller: { machineId: 'former-controller', installationId: 'install-controller' } };
        expect(projectDeploymentReceiptHistoryEntryV1(receipt).machineIds)
            .toEqual(['former-runtime', 'former-builder', 'former-controller']);
    });
    it.each([
        { phase: 'restore', restoration: 'succeeded', health: 'unverified', expected: { kind: 'failed' } },
        { phase: 'activate', restoration: 'succeeded', health: 'unhealthy', expected: { kind: 'failed' } },
        { phase: 'activate', restoration: 'failed', health: 'unknown', expected: { kind: 'failed' } },
        { phase: 'activate', restoration: 'outcome_unknown', health: 'unknown', expected: { kind: 'outcome_unknown' } },
        { phase: 'activate', restoration: 'succeeded', health: 'unknown', expected: { kind: 'outcome_unknown' } },
        { phase: 'activate', restoration: 'succeeded', health: 'unverified', expected: { kind: 'succeeded', health: 'unverified' } },
        { phase: 'activate', restoration: 'succeeded', health: 'healthy', expected: { kind: 'succeeded', health: 'healthy' } },
    ] as const)('projects one restoration consequence from phase=$phase, restoration=$restoration and health=$health', ({ phase, restoration, health, expected }) => {
        const receipt = createDeploymentReceiptDetailV1();
        receipt.content.failure = { code: 'deployment_failed', phase };
        receipt.content.machineResults = receipt.content.machines.map(machineId => ({ machineId, installationId: 'installation-a',
            steps: [], activation: 'failed', restoration, health }));
        expect(projectDeploymentReceiptFactsV1(receipt).restoration).toEqual(expected);
        receipt.content.machineResults = [...receipt.content.machineResults,
            { machineId: 'second-machine', installationId: 'installation-b', steps: [], activation: 'failed', health: 'unknown' }];
        receipt.content.machines = [...receipt.content.machines, 'second-machine'];
        if (expected.kind === 'succeeded') expect(projectDeploymentReceiptFactsV1(receipt).restoration).toEqual({ kind: 'outcome_unknown' });
    });

    describe('a server that could not join', () => {
        const revision = (letter: string) => ({ kind: 'repository' as const, sha: letter.repeat(40) });
        const pending = (machineId: string, overrides: object = {}) => ({ machineId, installationId: `install-${machineId}`,
            steps: [], activation: 'pending' as const, health: 'unknown' as const, ...overrides });
        const serving = pending('server-a', { currentDeploymentId: 'serving' });
        const refused = pending('server-b', { restoration: 'failed' });
        // The receipt a real "Add server" left: the serving server untouched, the new one refused while it fetched the release.
        const failedJoin = (overrides: Partial<Pick<ReturnType<typeof createDeploymentReceiptDetailV1>['content'],
            'machineResults' | 'failure' | 'steps'>> & { servingRevision?: string } = {}) => {
            const { servingRevision = 'a', ...content } = overrides;
            const base = createDeploymentReceiptDetailV1();
            return createDeploymentReceiptDetailV1({ deployment: createDeploymentReceiptHeaderV1({ id: 'join', state: 'failed',
                requestedAtMs: 3000, startedAtMs: 3001, settledAtMs: 3002, predecessorDeploymentId: 'serving' }),
            content: { ...base.content, machines: ['server-a', 'server-b'], machineResults: [serving, refused],
                failure: { code: 'action_request_input_conflict', phase: 'restore' }, ...content,
                ownServer: { approvedInputBasis: {
                    v: 1 as const, environmentId: base.deployment.environmentId, environmentRevision: 1, targetLinkId: base.deployment.targetLinkId,
                    targetLinkRevision: 1, sourceIntent: base.content.sourceIntent, manifestFingerprint: 'manifest', configInputDigests: [],
                    physicalProjectName: 'project', toolVersion: '2.40.1', services: ['app'], profiles: [], bindings: [], images: [],
                    members: ['server-a', 'server-b'].map(machineId => ({ machineId, installationId: `install-${machineId}` })),
                    ownServer: { rollout: 'recreate' as const, autoRestorePreviousRelease: true },
                }, rollbackTarget: { deploymentId: 'serving', revision: revision(servingRevision) } } } });
        };
        it.each([
            { name: 'refused while it fetched the release', overrides: {},
                expected: { machineIds: ['server-b'], servingMachineIds: ['server-a'], sameRelease: true } },
            { name: 'unreachable', overrides: { machineResults: [serving, pending('server-b', { restoration: 'unreachable' })] },
                expected: { machineIds: ['server-b'], servingMachineIds: ['server-a'], sameRelease: true } },
            { name: 'started but refused its address', overrides: { failure: { code: 'deployment_failed', phase: 'activate' as const },
                machineResults: [serving, pending('server-b', { restoration: 'succeeded', health: 'healthy' })] },
                expected: { machineIds: ['server-b'], servingMachineIds: ['server-a'], sameRelease: true } },
            { name: 'refused ahead of a new release', overrides: { servingRevision: 'b' },
                expected: { machineIds: ['server-b'], servingMachineIds: ['server-a'], sameRelease: false } },
            { name: 'refused before any server was touched', overrides: { machineResults: [] },
                expected: { machineIds: [], servingMachineIds: [], sameRelease: true } },
            { name: 'refused beside a server that stopped answering', overrides: { machineResults: [{ ...serving, health: 'unhealthy' as const }, refused] },
                expected: { machineIds: ['server-b'], servingMachineIds: [], sameRelease: true } },
        ])('is its own fact, never a failed restore ($name)', ({ overrides, expected }) => {
            const facts = projectDeploymentReceiptFactsV1(failedJoin(overrides));
            expect(facts.serverJoin).toEqual({ outcome: 'failed', ...expected });
            expect(facts.restoration).toEqual({ kind: 'not_attempted' });
        });
        it.each([
            { name: 'the running version was stopped and not put back', overrides: { failure: { code: 'deployment_failed', phase: 'activate' as const },
                machineResults: [serving, pending('server-b', { activation: 'failed', restoration: 'failed' })] } },
            { name: 'a backup was not restored', overrides: { steps: [{ id: 'own-server-database-restore', label: 'Restore', state: 'failed' as const }],
                machineResults: [serving, pending('server-b')] } },
        ])('keeps a real failed restore ($name)', ({ overrides }) => {
            const facts = projectDeploymentReceiptFactsV1(failedJoin(overrides));
            expect(facts).not.toHaveProperty('serverJoin');
            expect(facts.restoration).toEqual({ kind: 'failed' });
        });
        it('offers no rollback to the release still serving, nor to the one before it', () => {
            const release = (id: string, requestedAtMs: number, letter: string) => ({ ...createDeploymentReceiptHeaderV1({ id, requestedAtMs,
                startedAtMs: requestedAtMs + 1, settledAtMs: requestedAtMs + 2 }), source: revision(letter) });
            const join = failedJoin();
            const host = createDeploymentTargetLinkHeaderV1({ activeDeploymentId: 'serving' });
            const runtime = { ...host, members: [{ machineId: 'server-a', installationId: 'install-server-a', state: 'active' as const },
                { machineId: 'server-b', installationId: 'install-server-b', state: 'joining' as const }] };
            const facts = selectDeploymentReceiptRetainedHistoryV1({ receipt: join.deployment, content: join.content,
                items: [projectOpenedDeploymentHistoryEntryV1(join, 'Site'), release('serving', 2000, 'a'), release('older', 1000, 'c')],
                complete: true, runtime, targetLinks: [runtime], retainPreviousDeployments: 2, placement: 'machine' });
            expect(facts.retainedRollbackTarget).toBeNull();
            expect(facts).not.toHaveProperty('retainedRollbackContentMissing');
        });
        // Live Run c3a9330f: the same release went onto one more server and the first was never touched.
        const added = (overrides: object = {}) => {
            const { deployment, content } = failedJoin({ machineResults: [{ ...serving, health: 'healthy' },
                pending('server-b', { restoration: 'succeeded', health: 'healthy', currentDeploymentId: 'serving', ...overrides })] });
            const { failure: _failure, ...settled } = content;
            return createDeploymentReceiptDetailV1({ deployment: { ...deployment, state: 'succeeded' }, content: settled });
        };
        it('is a server added to the same release, with no version replaced and none to go back to', () => {
            const join = added();
            const host = createDeploymentTargetLinkHeaderV1({ activeDeploymentId: 'serving' });
            const runtime = { ...host, members: ['server-a', 'server-b'].map(machineId => ({ machineId,
                installationId: `install-${machineId}`, state: 'active' as const })) };
            const facts = projectDeploymentReceiptFactsV1(join, { receipt: join.deployment, complete: true, runtime, targetLinks: [runtime],
                retainPreviousDeployments: 2, items: [projectOpenedDeploymentHistoryEntryV1(join, 'Site'),
                    { ...createDeploymentReceiptHeaderV1({ id: 'serving', requestedAtMs: 2000, startedAtMs: 2001, settledAtMs: 2002 }), source: revision('a') }] });
            expect(facts).toMatchObject({ serverJoin: { outcome: 'succeeded', machineIds: ['server-b'], servingMachineIds: ['server-a'], sameRelease: true },
                restoration: { kind: 'not_attempted' }, downtime: null, previousVersion: undefined, retainedPreviousCount: null, retainedRollbackTarget: null });
            expect(facts).not.toHaveProperty('releasePruned');
        });
        it('names every server it added, also one without a health check', () => {
            const join = added();
            expect(projectDeploymentReceiptFactsV1({ ...join, content: { ...join.content, machineResults: [...join.content.machineResults,
                pending('server-c', { restoration: 'succeeded', currentDeploymentId: 'serving' })] } }).serverJoin?.machineIds).toEqual(['server-b', 'server-c']);
        });
        it('names the added server when the joined release runs without a health check', () => {
            const join = added({ health: 'unknown' });
            const facts = projectDeploymentReceiptFactsV1({
                ...join,
                deployment: { ...join.deployment, state: 'running_unverified' },
            });
            expect(facts.serverJoin).toEqual({ outcome: 'succeeded', machineIds: ['server-b'],
                servingMachineIds: ['server-a'], sameRelease: true });
        });
        it('keeps a deploy that also activated a new version on the added server', () => {
            expect(projectDeploymentReceiptFactsV1(added({ activation: 'succeeded', currentDeploymentId: 'join' }))).not.toHaveProperty('serverJoin');
        });
    });

    it('projects observed platform addresses and the existing log reference without native stage files', () => {
        const receipt = createDeploymentReceiptDetailV1();
        receipt.content.ownServer = undefined;
        receipt.content.platform = { targetLinkRevision: 1,
            credentialPrincipal: { kind: 'account', accountId: 'actor',
                purpose: { consumer: { pluginId: 'acme.alpha', localId: 'inspect' }, purpose: 'deploy' },
                target: { kind: 'account', account: { service: { pluginId: 'acme.alpha', localId: 'account' }, accountId: 'provider' } } },
            providerIdentity: { providerAccountId: 'provider', providerResourceId: 'project', providerEnvironment: 'production' },
            providerEnvironment: { kind: 'native', selection: { kind: 'production' } }, observation: { v: 1, state: 'succeeded', observedAtMs: 1,
                providerDeploymentId: 'dpl_exact', urls: ['https://app-exact.vercel.app'],
                builtInUrls: ['https://app.vercel.app'] } };
        receipt.deployment.acceptedExecution = undefined;
        expect(projectDeploymentReceiptFactsV1(receipt).logs).toEqual([{ scope: 'operation', excerpt: null, reference: {
            kind: 'build', environmentId: receipt.deployment.environmentId, deploymentId: receipt.deployment.id,
            targetLinkId: receipt.deployment.targetLinkId } }]);
        expect(projectDeploymentReceiptFactsV1(receipt)).toMatchObject({ urls: ['https://app-exact.vercel.app'],
            builtInUrls: ['https://app.vercel.app'] });
        receipt.content.platform.observation.builtInUrls = [];
        expect(projectDeploymentReceiptFactsV1(receipt).builtInUrls).toEqual([]);
        delete receipt.content.platform.observation.builtInUrls;
        expect(projectDeploymentReceiptFactsV1(receipt).builtInUrls).toBeNull();
    });

    it.each([{ builtSha: 'b'.repeat(40) }, { builtSha: undefined }])('labels Pages Git History and private Action investigation with the observed built commit $builtSha', async ({ builtSha }) => {
        const receipt = createDeploymentReceiptDetailV1();
        receipt.content.ownServer = undefined;
        receipt.content.sourceMethod = 'gitIntegration';
        receipt.content.commitSubject = 'Requested commit';
        receipt.content.platform = {
            targetLinkRevision: 1,
            credentialPrincipal: { kind: 'account', accountId: 'actor',
                purpose: { consumer: { pluginId: 'happier.deploy-cloudflare', localId: 'deploy' }, purpose: 'deploy' },
                target: { kind: 'account', account: { service: { pluginId: 'happier.deploy-cloudflare', localId: 'account' }, accountId: 'provider' } } },
            providerIdentity: { providerAccountId: 'provider', providerResourceId: 'project', providerEnvironment: 'production' },
            providerEnvironment: { kind: 'native', selection: { kind: 'production' } },
            preparedNative: { projectName: 'project', pages: { projectMode: 'gitIntegration', productionBranch: 'main' } },
            observation: { v: 1, state: 'succeeded', observedAtMs: 1, builtSha,
                volumeRemoval: { kind: 'kept', otherEnvironments: 2, url: 'https://railway.com/project/example' } },
        };

        expect(projectDeploymentReceiptHistoryEntryV1(receipt)).toMatchObject({
            source: builtSha ? { kind: 'repository', sha: builtSha } : null,
            historyTitle: builtSha?.slice(0, 7) ?? null,
        });
        expect(receipt.content.sourceIntent).toMatchObject({ kind: 'repository', sha: 'a'.repeat(40) });
        const investigation = await readDeploymentReceiptActionFactsV1({ ok: true, deployment: receipt.deployment }, {
            deploymentId: receipt.deployment.id, projection: 'investigation',
        }, async () => receipt);
        const { DeploymentReceiptGetResultV1Schema } = await import('@happier-dev/protocol/deployments/deploymentActionsV1');
        expect(DeploymentReceiptGetResultV1Schema.parse(investigation)).toMatchObject({ investigation: {
            sourceLabel: builtSha ? { kind: 'repository', sha: builtSha } : null,
            volumeRemoval: receipt.content.platform.observation.volumeRemoval,
        } });
        receipt.content.sourceMethod = 'upload';
        expect(projectDeploymentReceiptHistoryEntryV1(receipt).historyTitle).toBe('aaaaaaa · Requested commit');
    });

    it('projects failed controller build output before a provider deployment exists', async () => {
        const { DeploymentContentV1Schema } = await import('@happier-dev/deployments/contracts/v1');
        const receipt = createDeploymentReceiptDetailV1();
        receipt.deployment.state = 'failed';
        receipt.content = DeploymentContentV1Schema.parse({ sourceIntent: receipt.content.sourceIntent, sourceMethod: 'upload',
            machines: [], images: [], machineResults: [], steps: [], failure: { code: 'deployment_failed', phase: 'build' },
            platform: { targetLinkRevision: 1, providerEnvironment: { kind: 'native', selection: { kind: 'production' } },
                credentialPrincipal: { kind: 'account', accountId: 'actor',
                    purpose: { consumer: { pluginId: 'acme.alpha', localId: 'upload' }, purpose: 'deploy' },
                    target: { kind: 'account', account: { service: { pluginId: 'acme.alpha', localId: 'account' }, accountId: 'provider' } } },
                providerIdentity: { providerAccountId: 'provider', providerResourceId: 'project', providerEnvironment: 'production' },
                observation: { v: 1, state: 'queued', observedAtMs: 1 }, stageLogs: [{ machineId: 'controller', installationId: 'install',
                    relativePath: '.happier/deploy.log', excerpt: { text: 'stdout\\nstderr\\n', truncated: false },
                    steps: [{ ref: 'build', range: { start: 0, end: null } }] }] } });
        expect(projectDeploymentReceiptFactsV1(receipt)).toMatchObject({ failure: { phase: 'build' },
            logs: [{ excerpt: { text: 'stdout\\nstderr\\n', truncated: false }, reference: {
                kind: 'build', machineId: 'controller', installationId: 'install', deploymentId: receipt.deployment.id } }],
            stageLogs: [{ ref: 'build', reference: { ref: 'build', machineId: 'controller' } }] });
    });

    it('keeps the captured controller build log without offering a second platform build log for an upload', async () => {
        const { DeploymentPlatformContentV1Schema } = await import('@happier-dev/deployments/contracts/v1');
        const { deployment } = createDeploymentReceiptDetailV1();
        const platform = {
            targetLinkRevision: 1,
            credentialPrincipal: { kind: 'account', accountId: 'actor',
                purpose: { consumer: { pluginId: 'acme.alpha', localId: 'upload' }, purpose: 'deploy' },
                target: { kind: 'account', account: { service: { pluginId: 'acme.alpha', localId: 'account' }, accountId: 'provider' } } },
            providerIdentity: { providerAccountId: 'provider', providerResourceId: 'site', providerEnvironment: 'production' },
            providerEnvironment: { kind: 'native', selection: { kind: 'production' } },
            observation: { v: 1, state: 'succeeded', observedAtMs: 1, providerDeploymentId: 'native-version' },
            stageLogs: [{ machineId: 'controller', installationId: 'installation', relativePath: '.happier/deploy.log' }],
        };
        const receipt = (build: object) => ({ deployment, content: DeploymentPlatformContentV1Schema.parse({
            sourceMethod: 'upload',
            sourceIntent: { kind: 'repository', projectSourceId: 'source', sourceRevision: 1, sha: 'a'.repeat(40) },
            machines: [], images: [], machineResults: [], steps: [],
            platform: { ...platform, observation: { ...platform.observation,
                uploadProvenance: { sourceManifestFingerprint: 'source', build } } },
        }) });
        const controllerBuilt = receipt({ location: 'controller', image: 'builder',
            toolchain: { name: 'wrangler', version: '4.156.0' }, outputManifestFingerprint: 'assets' });
        expect(projectDeploymentReceiptFactsV1(controllerBuilt).logs.map(log => log.reference.machineId)).toEqual(['controller']);
        expect(projectDeploymentReceiptFactsV1(receipt({ location: 'provider' })).logs.map(log => log.reference.machineId))
            .toEqual(['controller', undefined]);
    });

    it.each(['queued', 'succeeded', 'running_unverified'] as const)(
        'returns a default %s receipt even when private content cannot be opened', async state => {
            const { deployment } = createDeploymentReceiptDetailV1();
            deployment.state = state;
            const response = { ok: true as const, deployment };
            const address = { deploymentId: deployment.id };
            const unavailable = { ok: false as const, errorCode: 'deployment_content_unavailable', error: 'deployment_content_unavailable' };
            const open = async () => unavailable;

            expect(await readDeploymentReceiptActionFactsV1(response,
                { ...address, projection: 'investigation' }, open)).toEqual(unavailable);
            expect(await readDeploymentReceiptActionFactsV1(response, address, open)).toEqual(response);
        },
    );

    it('opens the default receipt when Stop has been requested', async () => {
        const { deployment } = createDeploymentReceiptDetailV1();
        deployment.state = 'running_unverified';
        deployment.cancelRequestedAtMs = 2;
        const unavailable = { ok: false as const, errorCode: 'deployment_content_unavailable', error: 'deployment_content_unavailable' };

        expect(await readDeploymentReceiptActionFactsV1({ ok: true, deployment },
            { deploymentId: deployment.id }, async () => unavailable)).toEqual(unavailable);
    });

    it('stops advertising Cancel on the running native receipt when signed activation starts', async () => {
        const receipt = createDeploymentReceiptDetailV1();
        const deployment = { ...receipt.deployment, state: 'running' as const, revision: 10, startedAtMs: 2 };
        const read = () => readDeploymentReceiptActionFactsV1({ ok: true, deployment, cancellable: true },
            { deploymentId: deployment.id }, async () => ({ deployment, content: receipt.content }));

        expect(await read()).toMatchObject({ ok: true, deployment: { state: 'running', revision: 10 }, cancellable: true });

        const { sourceIntent } = receipt.content;
        if (sourceIntent.kind !== 'repository') throw new Error('Expected repository fixture');
        receipt.content.ownServer = {
            approvedInputBasis: {
                v: 1, environmentId: deployment.environmentId, environmentRevision: 1,
                targetLinkId: deployment.targetLinkId, targetLinkRevision: 1, sourceIntent,
                manifestFingerprint: 'manifest', configInputDigests: [], physicalProjectName: 'project', toolVersion: '2.40.1',
                services: ['app'], profiles: [], members: [{ machineId: 'machine-a', installationId: 'installation-a' }],
                bindings: [], images: [],
            },
            stageLogs: [{
                machineId: 'machine-a', installationId: 'installation-a', relativePath: '.happier/deploy.log',
                steps: [{ ref: 'activate', range: { start: 0, end: null } }],
            }],
        };
        expect(await read()).toMatchObject({ ok: true, deployment: { state: 'running', revision: 10 }, cancellable: false });
    });

    it('carries Cancel for a controller build and for an exact provider handle', async () => {
        const { DeploymentPlatformContentV1Schema } = await import('@happier-dev/deployments/contracts/v1');
        const deployment = createDeploymentReceiptDetailV1().deployment;
        deployment.state = 'running';
        const content = DeploymentPlatformContentV1Schema.parse({
            sourceIntent: { kind: 'repository', projectSourceId: 'site', sourceRevision: 1, sha: 'a'.repeat(40) },
            sourceMethod: 'upload', machines: [], images: [], machineResults: [],
            steps: [{ id: 'build', label: 'Build', state: 'running', startedAtMs: 1 }],
            platform: { targetLinkRevision: 1,
                providerEnvironment: { kind: 'native', selection: { kind: 'script', scriptName: 'site' } },
                credentialPrincipal: { kind: 'account', accountId: 'actor',
                    purpose: { consumer: { pluginId: 'happier.deploy.cloudflare', localId: 'workers-inspect' }, purpose: 'deploy.manage' },
                    target: { kind: 'account', account: { service: { pluginId: 'happier.deploy.cloudflare', localId: 'cloudflare' }, accountId: 'fixture' } } },
                providerIdentity: { providerAccountId: 'provider', providerResourceId: 'site', providerEnvironment: 'site' },
                observation: { v: 1, state: 'running', observedAtMs: 1 },
                stageLogs: [{ machineId: 'machine-a', installationId: 'installation-a', relativePath: '.happier/deploy.log' }] },
        });
        const read = () => readDeploymentReceiptActionFactsV1({ ok: true, deployment, cancellable: true },
            { deploymentId: deployment.id, projection: 'investigation' }, async () => ({ deployment, content }));
        expect(await read()).toMatchObject({ ok: true, cancellable: true });
        content.steps[0]!.state = 'succeeded';
        expect(await read()).toMatchObject({ ok: true, cancellable: false });
        content.platform.observation.providerDeploymentId = 'provider-deploy';
        expect(await read()).toMatchObject({ ok: true, cancellable: true });
    });

    it('says where a receipt ran from its target kind: a platform keeps its own releases, so no Machine keep count (COR4B ui-60)', () => {
        const machine = createDeploymentReceiptDetailV1();
        const runtime = createDeploymentTargetLinkHeaderV1({ activeDeploymentId: 'serving' });
        const retainedHistory = { receipt: machine.deployment, items: [{ ...machine.deployment, source: projectDeploymentReceiptFactsV1(machine).source }],
            complete: true, runtime, targetLinks: [runtime], retainPreviousDeployments: 0 };
        expect(projectDeploymentReceiptFactsV1(machine, retainedHistory)).toMatchObject({ placement: 'machine', retainedPreviousCount: 0 });
        const platform = createDeploymentReceiptDetailV1();
        platform.content.ownServer = undefined;
        platform.content.platform = { targetLinkRevision: 1,
            credentialPrincipal: { kind: 'account', accountId: 'actor',
                purpose: { consumer: { pluginId: 'acme.alpha', localId: 'inspect' }, purpose: 'deploy' },
                target: { kind: 'account', account: { service: { pluginId: 'acme.alpha', localId: 'account' }, accountId: 'provider' } } },
            providerIdentity: { providerAccountId: 'provider', providerResourceId: 'project', providerEnvironment: 'production' },
            providerEnvironment: { kind: 'native', selection: { kind: 'production' } }, observation: { v: 1, state: 'succeeded', observedAtMs: 1, providerDeploymentId: 'dpl_exact' } };
        // The same history and retention setting: a platform release is not "kept on a Machine", so nothing reads "Off".
        expect(projectDeploymentReceiptFactsV1(platform, { ...retainedHistory, receipt: platform.deployment }))
            .toMatchObject({ placement: 'platform', retainedPreviousCount: null });
    });

    it('joins previous, retained count and rollback to the same history instead of captured admission and configured capacity', () => {
        const base = createDeploymentReceiptDetailV1();
        if (base.content.sourceIntent.kind !== 'repository') throw new Error('Expected repository fixture');
        const sourceIntent = { ...base.content.sourceIntent, sha: 'b'.repeat(40) };
        const current = createDeploymentReceiptDetailV1({ deployment: createDeploymentReceiptHeaderV1({
            id: 'current', requestedAtMs: 2000, startedAtMs: 2001, settledAtMs: 2002,
        }), content: { ...base.content, sourceIntent, ownServer: { rollbackTarget: null, approvedInputBasis: {
            v: 1, environmentId: base.deployment.environmentId, environmentRevision: 1,
            targetLinkId: base.deployment.targetLinkId, targetLinkRevision: 1, sourceIntent,
            manifestFingerprint: 'manifest', configInputDigests: [], physicalProjectName: 'project', toolVersion: '2.40.1',
            services: ['app'], profiles: [], members: [{ machineId: 'machine-a', installationId: 'installation-a' }],
            bindings: [], images: [], ownServer: { rollout: 'recreate', autoRestorePreviousRelease: true },
        } } } });
        const previous = createDeploymentReceiptDetailV1({ deployment: createDeploymentReceiptHeaderV1({ id: 'previous' }) });
        const runtime = createDeploymentTargetLinkHeaderV1({ activeDeploymentId: current.deployment.id });
        const row = (receipt: typeof current) => ({ ...receipt.deployment, source: projectDeploymentReceiptFactsV1(receipt).source });
        const retainedHistory = { receipt: current.deployment, items: [row(current), row(previous)], complete: true,
            runtime, targetLinks: [runtime], retainPreviousDeployments: 1 };
        expect(projectDeploymentReceiptFactsV1(current, retainedHistory)).toMatchObject({
            rollbackTarget: null,
            previousVersion: { deploymentId: 'previous', revision: { kind: 'repository', sha: 'a'.repeat(40) } },
            retainedPreviousCount: 1,
            retainedRollbackTarget: { deploymentId: 'previous', revision: { kind: 'repository', sha: 'a'.repeat(40) } },
        });
        // A second receipt of the already-serving commit must not offer a rollback to that commit.
        const sameVersion = createDeploymentReceiptDetailV1({ deployment: previous.deployment, content: current.content });
        expect(projectDeploymentReceiptFactsV1(sameVersion, { ...retainedHistory, receipt: sameVersion.deployment,
            items: [row(current), row(sameVersion)] }))
            .toMatchObject({ retainedRollbackTarget: null });
        // A retention setting of one with no retained predecessor is still a first deployment.
        expect(projectDeploymentReceiptFactsV1(current, { ...retainedHistory, items: [row(current)] }))
            .toMatchObject({ previousVersion: null, retainedPreviousCount: 0, retainedRollbackTarget: null });
    });
    it('selects retained successful predecessors in order, excluding failed attempts, removals, other links and the serving receipt', () => {
        const runtime = createDeploymentTargetLinkHeaderV1({ activeDeploymentId: 'current' });
        const current = createDeploymentReceiptHeaderV1({ id: 'current', requestedAtMs: 2000,
            startedAtMs: 2001, settledAtMs: 2002 });
        const previous = createDeploymentReceiptHeaderV1({ id: 'previous' });
        const previousVersion = { deploymentId: previous.id, revision: { kind: 'repository' as const, sha: 'a'.repeat(40) } };
        const items = [{ ...current, source: { kind: 'repository' as const, sha: 'b'.repeat(40) } },
            { ...createDeploymentReceiptHeaderV1({ id: 'removed', operation: 'teardown', requestedAtMs: 1500,
                startedAtMs: 1501, settledAtMs: 1502 }), source: { kind: 'repository' as const, sha: 'c'.repeat(40) } },
            createDeploymentReceiptHeaderV1({ id: 'failed', state: 'failed' }),
            createDeploymentReceiptHeaderV1({ id: 'other-link', targetLinkId: 'unrelated' }), { ...previous, source: previousVersion.revision }];
        expect(selectDeploymentReceiptRetainedHistoryV1({ receipt: current, items, complete: true,
            runtime, targetLinks: [runtime], retainPreviousDeployments: 1, placement: 'machine' }))
            .toEqual({ previousVersion, retainedPreviousCount: 1, retainedRollbackTarget: previousVersion });
        expect(selectDeploymentReceiptRetainedHistoryV1({ receipt: current, items: [current], complete: true,
            runtime, targetLinks: [runtime], retainPreviousDeployments: 1, placement: 'machine' }))
            .toEqual({ previousVersion: null, retainedPreviousCount: 0, retainedRollbackTarget: null });
        expect(selectDeploymentReceiptRetainedHistoryV1({ receipt: current, items: [current], complete: false,
            runtime, targetLinks: [runtime], retainPreviousDeployments: 1, placement: 'machine' }))
            .toEqual({ previousVersion: undefined, retainedPreviousCount: null, retainedRollbackTarget: null });
        // Older pages can't add to a full retention, so a long history still says how many it keeps.
        expect(selectDeploymentReceiptRetainedHistoryV1({ receipt: current, items, complete: false,
            runtime, targetLinks: [runtime], retainPreviousDeployments: 1, placement: 'machine' }))
            .toEqual({ previousVersion, retainedPreviousCount: 1, retainedRollbackTarget: previousVersion });
    });
    it('reports the settled serving release after a failed attempt, without treating the nearest older receipt as serving', () => {
        const receipt = createDeploymentReceiptHeaderV1({ id: 'failed', state: 'failed', requestedAtMs: 3000,
            startedAtMs: 3001, settledAtMs: 3002 });
        const nearer = { ...createDeploymentReceiptHeaderV1({ id: 'nearer', requestedAtMs: 2000, startedAtMs: 2001, settledAtMs: 2002 }),
            source: { kind: 'repository' as const, sha: 'b'.repeat(40) } };
        const serving = { ...createDeploymentReceiptHeaderV1({ id: 'serving', requestedAtMs: 1000, startedAtMs: 1001, settledAtMs: 1002 }),
            source: { kind: 'repository' as const, sha: 'a'.repeat(40) } };
        const runtime = createDeploymentTargetLinkHeaderV1({ activeDeploymentId: serving.id });
        const input = { receipt, items: [receipt, nearer, serving], complete: true, runtime, targetLinks: [runtime],
            retainPreviousDeployments: 2, placement: 'machine' as const };
        expect(selectDeploymentReceiptRetainedHistoryV1(input)).toMatchObject({ previousVersion: undefined,
            servingVersion: { deploymentId: serving.id, revision: serving.source } });
        const withoutServing = { ...runtime, activeDeploymentId: undefined };
        const facts = selectDeploymentReceiptRetainedHistoryV1({ ...input, runtime: withoutServing, targetLinks: [withoutServing] });
        expect(facts.previousVersion).toBeUndefined();
        expect(facts).not.toHaveProperty('servingVersion');
    });
    it.each(['running', 'unconfirmed'] as const)('reports only proved versions after failed native health (%s)', outcome => {
        const runtime = createDeploymentTargetLinkHeaderV1({ activeDeploymentId: 'incumbent' });
        const a = { ...createDeploymentReceiptHeaderV1({ id: 'incumbent' }),
            source: { kind: 'repository' as const, sha: 'a'.repeat(40) } };
        const deployment = createDeploymentReceiptHeaderV1({ id: 'replacement', state: 'failed',
            requestedAtMs: 2000, startedAtMs: 2001, settledAtMs: 2002 });
        const sample = createDeploymentReceiptDetailV1();
        const member = runtime.members[0]!;
        const b = projectOpenedDeploymentHistoryEntryV1({ deployment,
            content: { ...sample.content, machineResults: [{ machineId: member.machineId,
                installationId: member.installationId, activation: 'succeeded', health: 'unhealthy', steps: [],
                ...(outcome === 'running' ? { currentDeploymentId: deployment.id } : {}),
            }] } }, 'Replacement');
        const facts = selectDeploymentReceiptRetainedHistoryV1({ receipt: deployment, items: [b, a], complete: true, runtime,
            targetLinks: [runtime], retainPreviousDeployments: 1, placement: 'machine' });
        expect(facts.servingVersion?.deploymentId).toBe(outcome === 'running' ? deployment.id : undefined);
    });

    it('reopens hosted rollback by exact provider deployment when the branch has no captured SHA', () => {
        const former = createDeploymentTargetLinkHeaderV1({ id: 'former-link' });
        const runtime = createDeploymentTargetLinkHeaderV1({
            activeDeploymentId: 'serving', predecessorTargetLinkId: former.id,
        });
        const release = (id: string, requestedAtMs: number, providerDeploymentId: string,
            overrides: Parameters<typeof createDeploymentReceiptHeaderV1>[0] = {}) => {
            const receipt = createDeploymentReceiptDetailV1();
            receipt.deployment = createDeploymentReceiptHeaderV1({ id, requestedAtMs, startedAtMs: requestedAtMs + 1,
                settledAtMs: requestedAtMs + 2, ...overrides });
            receipt.content = { sourceMethod: 'gitIntegration', sourceIntent: {
                kind: 'repositoryRef', projectSourceId: 'site', sourceRevision: 1, branch: 'main',
            }, images: [], machines: [], machineResults: [], steps: [], platform: {
                targetLinkRevision: 1,
                credentialPrincipal: { kind: 'account', accountId: 'actor',
                    purpose: { consumer: { pluginId: 'acme.alpha', localId: 'inspect' }, purpose: 'deploy' },
                    target: { kind: 'account', account: { service: { pluginId: 'acme.alpha', localId: 'account' }, accountId: 'provider' } } },
                providerIdentity: { providerAccountId: 'provider', providerResourceId: 'project', providerEnvironment: 'production' },
                providerEnvironment: { kind: 'native', selection: { kind: 'production' } },
                observation: { v: 1, state: 'succeeded', observedAtMs: requestedAtMs + 2, providerDeploymentId },
            } };
            return receipt;
        };
        const prior = release('prior', 1000, 'dpl_prior');
        const serving = release('serving', 3000, 'dpl_serving');
        const retry = release('failed', 4000, 'dpl_failed', {
            state: 'failed', operation: 'rollback', rollbackOfDeploymentId: prior.deployment.id,
        });
        retry.content.platform!.observation.state = 'failed';
        const intervening = release('intervening', 2000, 'dpl_intervening');
        const read = (viewed: typeof prior, history: readonly (typeof prior)[]) =>
            projectDeploymentReceiptFactsV1(viewed, { receipt: viewed.deployment,
                items: history.map(row => projectOpenedDeploymentHistoryEntryV1(row, 'Site')),
                complete: true, runtime, controllerMachineId: null, targetLinks: [runtime, former], retainPreviousDeployments: 0 });
        const target = { deploymentId: prior.deployment.id, revision: null, hostedPrior: {
            environmentId: prior.deployment.environmentId, deploymentId: prior.deployment.id,
            expectedRevision: prior.deployment.revision, providerDeploymentId: 'dpl_prior',
        } };

        for (const viewed of [prior, serving, retry]) {
            const history = viewed === retry ? [retry, serving, intervening, prior] : [serving, prior];
            const facts = read(viewed, history);
            expect.soft(facts.source).toBeNull();
            expect.soft(facts.retainedRollbackTarget).toEqual(target);
            if (facts.retainedRollbackTarget) expect(deploymentRevisionLabelV1(facts.retainedRollbackTarget)).toBe('dpl_prior');
            expect.soft(facts).not.toHaveProperty('retainedRollbackContentMissing');
        }
        expect(read(retry, [retry, serving, intervening])).toMatchObject({
            retainedRollbackTarget: null, retainedRollbackContentMissing: prior.deployment.id,
        });
        const laterServing = release('serving', 5000, 'dpl_serving');
        expect(read(retry, [laterServing, retry, prior]).servingVersion).toMatchObject({
            deploymentId: laterServing.deployment.id, revision: null, requestedAtMs: laterServing.deployment.requestedAtMs,
        });
        const earlierLink = release('earlier-link', 2500, 'dpl_earlier', { targetLinkId: former.id });
        earlierLink.content.sourceIntent = { ...earlierLink.content.sourceIntent!, commitSha: 'a'.repeat(40) };
        expect(read(serving, [serving, earlierLink, prior]).retainedRollbackTarget).toEqual(target);
        expect(read(serving, [serving, earlierLink])).toMatchObject({
            previousVersion: { deploymentId: earlierLink.deployment.id }, retainedRollbackTarget: null,
        });
        expect(read(earlierLink, [serving, earlierLink, prior]).retainedRollbackTarget).toBeNull();
        expect(read(serving, [serving, release('duplicate', 2000, 'dpl_serving')]).retainedRollbackTarget).toBeNull();
        expect(read(serving, [serving, release('elsewhere', 2000, 'dpl_elsewhere', {
            targetLinkId: 'other-link',
        })]).retainedRollbackTarget).toBeNull();
    });

    it('does not offer a rollback to a successful receipt whose private content was removed', () => {
        const runtime = createDeploymentTargetLinkHeaderV1({ activeDeploymentId: 'current' });
        const current = createDeploymentReceiptHeaderV1({ id: 'current', requestedAtMs: 2000,
            startedAtMs: 2001, settledAtMs: 2002 });
        const previous = createDeploymentReceiptHeaderV1({ id: 'previous', contentArtifactId: null });
        const items = [{ ...current, source: { kind: 'repository' as const, sha: 'b'.repeat(40) } },
            { ...previous, source: { kind: 'repository' as const, sha: 'a'.repeat(40) } }];
        expect(selectDeploymentReceiptRetainedHistoryV1({ receipt: current, items, complete: true,
            runtime, targetLinks: [runtime], retainPreviousDeployments: 1, placement: 'machine' }))
            .toMatchObject({ retainedRollbackTarget: null, retainedRollbackContentMissing: 'previous' });
    });
    it('omits the serving folder manifest from retained rollback targets', () => {
        const runtime = createDeploymentTargetLinkHeaderV1({ activeDeploymentId: 'current' });
        const current = createDeploymentReceiptHeaderV1({ id: 'current', requestedAtMs: 2000, startedAtMs: 2001, settledAtMs: 2002 });
        const previous = createDeploymentReceiptHeaderV1({ id: 'previous', requestedAtMs: 1000 });
        const folder = { kind: 'folder' as const, manifestFingerprint: 'sha256:' + 'a'.repeat(64),
            fileCount: 1, totalBytes: 10, excludedPaths: [] };
        const select = (manifestFingerprint: string) => selectDeploymentReceiptRetainedHistoryV1({
            receipt: current, items: [{ ...current, source: folder }, { ...previous, source: { ...folder, manifestFingerprint } }],
            complete: true, runtime, targetLinks: [runtime], retainPreviousDeployments: 1, placement: 'machine',
        });
        expect(select(folder.manifestFingerprint).retainedRollbackTarget).toBeNull();
        expect(select('sha256:' + 'b'.repeat(64)).retainedRollbackTarget).toMatchObject({ deploymentId: 'previous' });
    });
    it('compares stored releases by their Compose content and treats missing labels as unavailable', async () => {
        const { areDeploymentSourceLabelsEqualV1 } = await import('@happier-dev/protocol/deployments/deploymentReviewV1');
        const release = { kind: 'stored' as const, contentRevision: 1, composeDigest: 'sha256:' + 'a'.repeat(64) };
        expect(areDeploymentSourceLabelsEqualV1(release, { ...release, contentRevision: 2 })).toBe(true);
        expect(areDeploymentSourceLabelsEqualV1(release, null)).toBeNull();
    });
    it.each(['machine', 'platform'] as const)('uses %s retention when selecting a rollback with Docker retention off', placement => {
        const runtime = createDeploymentTargetLinkHeaderV1({ activeDeploymentId: 'current' });
        const current = createDeploymentReceiptHeaderV1({ id: 'current', requestedAtMs: 2000, startedAtMs: 2001, settledAtMs: 2002 });
        const previous = createDeploymentReceiptHeaderV1({ id: 'previous', requestedAtMs: 1000 });
        const revision = { kind: 'repository' as const, sha: 'a'.repeat(40) };
        const input = { receipt: current, items: [{ ...current, source: { kind: 'repository' as const, sha: 'b'.repeat(40) } },
            { ...previous, source: revision }], complete: true, runtime, targetLinks: [runtime],
            retainPreviousDeployments: 0, placement };
        expect(selectDeploymentReceiptRetainedHistoryV1(input)).toMatchObject(placement === 'platform'
            ? { retainedPreviousCount: null, previousVersion: { deploymentId: 'previous', revision },
                retainedRollbackTarget: { deploymentId: 'previous', revision } }
            : { retainedPreviousCount: 0, previousVersion: { deploymentId: 'previous', revision }, retainedRollbackTarget: null });
    });
    it('names the version an older receipt replaced after retention let go of it', () => {
        const revision = (letter: string) => ({ kind: 'repository' as const, sha: letter.repeat(40) });
        const row = (id: string, atMs: number, letter: string) => ({ ...createDeploymentReceiptHeaderV1({ id, requestedAtMs: atMs,
            startedAtMs: atMs + 1, settledAtMs: atMs + 2 }), source: revision(letter) });
        const first = row('first', 1000, 'a');
        const second = row('second', 2000, 'b');
        const third = row('third', 3000, 'b');
        const runtime = createDeploymentTargetLinkHeaderV1({ activeDeploymentId: third.id });
        const facts = (receipt: typeof first) => selectDeploymentReceiptRetainedHistoryV1({ receipt, items: [third, second, first],
            complete: true, runtime, targetLinks: [runtime], retainPreviousDeployments: 1, placement: 'machine' });
        // One version is kept, the second receipt's own; its page still says what it replaced and that one is kept.
        expect(facts(second)).toMatchObject({ previousVersion: { deploymentId: 'first', revision: first.source }, retainedPreviousCount: 1 });
        expect(facts(first)).toMatchObject({ previousVersion: null, releasePruned: true });
    });
    it('names a history attempt by its revision and carries its recorded failure as a fact, never a title word', () => {
        const base = createDeploymentReceiptDetailV1();
        const failure = { code: 'native_activate_failed', phase: 'activate' } as const;
        const failed = createDeploymentReceiptDetailV1({ deployment: createDeploymentReceiptHeaderV1({ state: 'failed' }),
            content: { ...base.content, failure } });
        expect(projectDeploymentReceiptHistoryEntryV1(failed)).toMatchObject({ historyTitle: 'aaaaaaa', failure });
        expect(projectDeploymentReceiptHistoryEntryV1(base)).toMatchObject({ historyTitle: 'aaaaaaa', failure: null });
    });
    it('keeps data teardown outcome evidence without inventing an app source revision', () => {
        const receipt = createDeploymentReceiptDetailV1();
        const content = DeploymentDataTeardownContentV1Schema.parse({ machines: [], images: [], machineResults: [],
            steps: [{ id: 'delete', label: 'Delete branch', state: 'failed' }],
            platform: { credentialPrincipal: { kind: 'account', accountId: 'actor',
                purpose: { consumer: { pluginId: 'acme.alpha', localId: 'branch' }, purpose: 'account' },
                target: { kind: 'account', account: { service: { pluginId: 'acme.alpha', localId: 'account' }, accountId: 'provider' } } },
                providerIdentity: { providerAccountId: 'provider', providerResourceId: 'project', providerEnvironment: 'branch:A' },
                providerEnvironment: { kind: 'native', selection: { branchId: 'A' } }, targetLinkRevision: 1,
                observation: { v: 1, state: 'failed', observedAtMs: 1000 },
                dataCreation: { reference: { runId: 'run:one', invocationId: 'inv:one' }, retainedProviderResource: true,
                    deleteAction: { pluginId: 'acme.alpha', localId: 'delete' }, operands: { branchId: 'A' } } } });
        expect(projectDeploymentReceiptFactsV1({ ...receipt, content })).toMatchObject({ source: null,
            steps: [{ id: 'delete', state: 'failed' }] });
    });
    it('treats a retained stored image release with different captured image digests as an eligible rollback target even when the Compose digest matches', () => {
        const composeDigest = `sha256:${'a'.repeat(64)}`;
        const stored = {
            kind: 'stored' as const,
            document: 'services:\n  app:\n    image: ghcr.io/acme/app:latest\n',
            contentRevision: 1,
            composeDigest,
            profiles: [],
            services: ['app'],
        };
        const imageB = {
            service: 'app',
            platform: 'linux/amd64',
            configDigest: `sha256:${'b'.repeat(64)}`,
            manifestDigest: `sha256:${'1'.repeat(64)}`,
            registryReference: `ghcr.io/acme/app@sha256:${'1'.repeat(64)}`,
        };
        const imageD = {
            service: 'app',
            platform: 'linux/amd64',
            configDigest: `sha256:${'d'.repeat(64)}`,
            manifestDigest: `sha256:${'2'.repeat(64)}`,
            registryReference: `ghcr.io/acme/app@sha256:${'2'.repeat(64)}`,
        };
        const base = createDeploymentReceiptDetailV1();
        const releaseB = createDeploymentReceiptDetailV1({
            deployment: createDeploymentReceiptHeaderV1({ id: 'release-b', requestedAtMs: 1000, startedAtMs: 1001, settledAtMs: 1002 }),
            content: { ...base.content, sourceIntent: stored, images: [imageB] },
        });
        const releaseD = createDeploymentReceiptDetailV1({
            deployment: createDeploymentReceiptHeaderV1({ id: 'release-d', requestedAtMs: 2000, startedAtMs: 2001, settledAtMs: 2002 }),
            content: { ...base.content, sourceIntent: stored, images: [imageD] },
        });
        const runtime = createDeploymentTargetLinkHeaderV1({ activeDeploymentId: releaseD.deployment.id });
        const rowB = projectOpenedDeploymentHistoryEntryV1(releaseB, 'Release B');
        const rowD = projectOpenedDeploymentHistoryEntryV1(releaseD, 'Release D');
        const expectedRevision = { kind: 'stored' as const, contentRevision: 1, composeDigest };
        // Viewing retained release B while release D serves: same Compose digest, distinct image digests -> eligible.
        expect(projectDeploymentReceiptFactsV1(releaseB, {
            receipt: releaseB.deployment, items: [rowD, rowB], complete: true,
            runtime, targetLinks: [runtime], retainPreviousDeployments: 1,
        })).toMatchObject({
            retainedRollbackTarget: { deploymentId: releaseB.deployment.id, revision: expectedRevision },
        });
        // Viewing currently serving release D: previous retained release B is also eligible for rollback.
        expect(projectDeploymentReceiptFactsV1(releaseD, {
            receipt: releaseD.deployment, items: [rowD, rowB], complete: true,
            runtime, targetLinks: [runtime], retainPreviousDeployments: 1,
        })).toMatchObject({
            retainedRollbackTarget: { deploymentId: releaseB.deployment.id, revision: expectedRevision },
        });
        // Pruned release B must NOT promise its image is still available.
        expect(projectDeploymentReceiptFactsV1(releaseB, {
            receipt: releaseB.deployment, items: [rowD, rowB], complete: true,
            runtime, targetLinks: [runtime], retainPreviousDeployments: 0,
        })).toMatchObject({
            retainedRollbackTarget: null,
        });
        // Same Compose digest AND identical captured image digests -> not distinct.
        const sameImageAsD = createDeploymentReceiptDetailV1({
            deployment: releaseB.deployment,
            content: { ...base.content, sourceIntent: stored, images: [imageD] },
        });
        const rowSame = projectOpenedDeploymentHistoryEntryV1(sameImageAsD, 'Same image');
        expect(projectDeploymentReceiptFactsV1(sameImageAsD, {
            receipt: sameImageAsD.deployment, items: [rowD, rowSame], complete: true,
            runtime, targetLinks: [runtime], retainPreviousDeployments: 1,
        })).toMatchObject({
            retainedRollbackTarget: null,
        });
    });
});
