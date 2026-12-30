import { createHmac } from 'node:crypto';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { DeploymentImageV1 } from '@happier-dev/deployments/contracts/v1';
import { readDeploymentSavedServiceCopiesV1, type DeploymentCopiesPerComputerV1 } from '@happier-dev/protocol/deployments/storedAppInputV1';
import type { DeploymentSourceMaterializationV1 } from '@happier-dev/plugin-sdk';
import { createProjectNativeToolchainIoForHost, createStablePluginExecService,
    type ProjectNativeEffectCaptureForHost } from '@/plugins/runtime/invocation/services/exec';
import { createDeploymentExecEnvPortForHost } from '@/deployments/secrets/deploymentExecEnvPort';
import { createOwnServerDockerBoundary } from '@/deployments/targets/ownServer/ownServerDeployment.testkit';
import { createNativeComposeLifecycle, readNativeComposeAccountingBatches } from './nativeComposeLifecycle';
import { openNativeComposeCopyFacts } from './nativeComposeAutomaticCopies';
import { machineNativeEffectAdmission } from './machineNativeEffectAdmission';

describe('Environment changed-service recreation', () => {
    // The executable fixture is the Docker/OS boundary. Admission, phase rendering,
    // image archive verification and activation use their real production owners.
    it.skipIf(process.platform === 'win32').each([
        { name: 'keeps the database generation through a web image change and live copy changes', initDependency: false },
        { name: 'serves the automatic copies after the init dependency exits successfully', initDependency: true },
    ])('$name', async ({ initDependency }) => {
        const root = await mkdtemp(join(tmpdir(), 'happier-compose-recreate-'));
        const captures = new Set<ProjectNativeEffectCaptureForHost>();
        try {
            const docker = await createOwnServerDockerBoundary(join(root, 'docker'));
            const database = await docker.registerImage('db', 'A');
            const webA = await docker.registerImage('web', 'A');
            const webB = await docker.registerImage('web', 'B');
            const io = createProjectNativeToolchainIoForHost({
                async resolveTool() { return { executablePath: docker.executablePath, version: 'fixture' }; },
            }).createInvocation({ signal: new AbortController().signal, retainCapture(capture) { captures.add(capture); } });
            async function activate(deploymentId: string, web: DeploymentImageV1, copiesPerComputer?: DeploymentCopiesPerComputerV1,
                exerciseLiveCopies = false, servingDeploymentId?: string) {
                const rootPath = join(root, deploymentId);
                await mkdir(rootPath);
                const composePath = join(rootPath, 'compose.yaml');
                const document = JSON.stringify({ services: {
                    web: { image: web.registryReference, restart: 'no', deploy: { replicas: 1, restart_policy: { condition: 'any' } },
                        ...(initDependency ? { depends_on: { db: { condition: 'service_completed_successfully' } } } : {}) },
                    db: { image: database.registryReference },
                } });
                await writeFile(composePath, document);
                const source: DeploymentSourceMaterializationV1 = {
                    environmentId: 'environment', environmentInstanceId: 'instance', deploymentId,
                    machineId: 'machine', installationId: 'installation', rootPath,
                    manifestFingerprint: deploymentId, async assertCurrent() {}, async commit() {}, async abort() {},
                };
                const executable = { kind: 'systemTool', id: 'docker' } as const;
                const signal = new AbortController().signal;
                const exec = createStablePluginExecService({ signal,
                    isOccurrenceCurrent: () => true,
                    async resolveExecutable() { return { command: docker.executablePath }; },
                    async resolvePath() { return rootPath; },
                    systemTools: { async resolve(request) { return { grantId: 'docker-fixture', toolId: request.toolId, displayName: 'Docker fixture', source: 'system', executablePath: docker.executablePath,
                        launch: { kind: 'binary', executablePath: docker.executablePath } }; } },
                });
                const envPort = createDeploymentExecEnvPortForHost({ source, phase: 'runtime', signal,
                    isCurrent: () => true, async prepare() {
                        return { env: { PATH: process.env.PATH ?? '', HOME: root }, secretValues: [], refs: [],
                            async recheck() {}, dispose() {} };
                    },
                });
                let initExited = false;
                let afterStart: (() => Promise<void>) | undefined;
                const nativeIo = { ...io, async run(request: Parameters<typeof io.run>[0]) {
                    const result = await io.run(request);
                    if (request.args[0] === 'container' && request.args[1] === 'start') await afterStart?.();
                    if (initDependency && !initExited && request.args.length === 4 && request.args[0] === 'inspect'
                        && request.args[2] === 'container') {
                        const [row] = JSON.parse(result.stdout);
                        if (row?.Config.Labels['com.docker.compose.service'] === 'db' && row.State.Status === 'running') {
                            // Return the running inspect response, then deliver Docker's exit event during the wait.
                            initExited = true;
                            await docker.stopCurrentContainers('db');
                        }
                    }
                    return result;
                } };
                const project = createNativeComposeLifecycle({ kind: 'environmentProject', source, exec, envPort,
                    sourceKind: 'repository', ...(copiesPerComputer === undefined ? {} : { copiesPerComputer: [{ service: 'web', copies: copiesPerComputer }] }),
                    ...(servingDeploymentId ? { servingCopies: { deploymentId: servingDeploymentId, startFirst: false } } : {}),
                    files: ['compose.yaml'], services: ['web', 'db'], images: [web, database], databaseServices: initDependency ? [] : ['db'], io: nativeIo,
                    copyFacts: { environmentRoot: root, receipt: deploymentId },
                    async settleNative() { await Promise.all([...captures].map(capture => capture.waitForSettlement())); } });
                try {
                    const rendered = await project.render();
                    const beforeActivation = (await docker.readInvocations()).length;
                    const activated = await machineNativeEffectAdmission.run({
                        operation: { operationId: deploymentId, kind: 'deployments.deploy' }, keys: rendered.keys,
                    }, context => project.activate({ render: rendered, context }));
                    if (initDependency) expect(initExited).toBe(true);
                    // The unchanged render is reused: image effects, activation
                    // and native waits do not identify the engine again.
                    expect((await docker.readInvocations()).slice(beforeActivation)
                        .filter(invocation => invocation.args.includes('info'))).toHaveLength(0);
                    if (exerciseLiveCopies) {
                        const db = activated.nativeIdsForService('db');
                        const first = activated.nativeIdsForService('web')[0];
                        const switches: Array<{ before: readonly string[]; upstreams: readonly string[] }> = [];
                        const changeCopies = (copies: Parameters<typeof project.setServiceCopies>[0]['copies'], service = 'web') => machineNativeEffectAdmission.run({
                            operation: { operationId: `copies-${JSON.stringify(copies)}`, kind: 'deployments.services.copies' },
                            keys: rendered.keys,
                        }, context => project.setServiceCopies({ render: rendered, context, service, copies, ...(service === 'web' ? { routes: {
                            async switch({ candidate }) {
                                const before = (await docker.readInvocations()).filter(call => call.args.includes('--scale')).map(call => call.args[call.args.indexOf('--scale') + 1]!);
                                switches.push({ before, upstreams: candidate.services.find(service => service.service === 'web')!.replicas.map(replica => replica.id) });
                                return { kind: 'switched' };
                            },
                        } } : {}) }));
                        await expect(changeCopies({ least: 1, most: 1, targetCpu: 80 }, 'db'))
                            .rejects.toMatchObject({ errorCode: 'deployment_service_copies_unavailable' });
                        expect(await changeCopies(4)).toBe(4);
                        const grown = await project.observeActivated({ render: rendered });
                        expect(grown.kind).toBe('active');
                        if (grown.kind !== 'active') throw new Error(grown.kind);
                        const grownWeb = grown.activation.nativeIdsForService('web');
                        expect(grownWeb).toHaveLength(4);
                        expect(grownWeb).toContain(first);
                        expect(grown.activation.nativeIdsForService('db')).toEqual(db);
                        expect(await changeCopies(1)).toBe(1);
                        const shrunk = await project.observeActivated({ render: rendered });
                        expect(shrunk.kind).toBe('active');
                        if (shrunk.kind !== 'active') throw new Error(shrunk.kind);
                        expect(shrunk.activation.nativeIdsForService('web')).toEqual([first]);
                        expect(shrunk.activation.nativeIdsForService('db')).toEqual(db);
                        expect(switches).toEqual([
                            { before: ['web=4'], upstreams: grownWeb },
                            { before: ['web=4'], upstreams: [first] },
                        ]);
                        const up = (await docker.readInvocations()).filter(call => call.args.includes('--scale'));
                        for (const call of up) expect(call.args).toEqual(expect.arrayContaining([
                            '--no-deps', '--no-recreate', '--no-build', '--pull', 'never', '--wait',
                        ]));

                        const [saved] = await readDeploymentSavedServiceCopiesV1({ kind: 'folder', workspaceId: 'workspace',
                            copiesPerComputer: [{ service: 'web', copies: { least: 2, most: 3, targetCpu: 80 } }] });
                        expect(await changeCopies(saved!.copies)).toBe(2);
                        const afterAutomatic = await project.observeActivated({ render: rendered });
                        expect(afterAutomatic.kind).toBe('active');
                        if (afterAutomatic.kind !== 'active') throw new Error(afterAutomatic.kind);
                        const replicas = afterAutomatic.activation.nativeIdsForService('web');
                        expect(replicas).toHaveLength(3);
                        expect(afterAutomatic.activation.routingGeneration().services.find(row => row.service === 'web')?.replicas)
                            .toHaveLength(2);
                        expect(replicas).toContain(first);
                        expect(afterAutomatic.activation.nativeIdsForService('db')).toEqual(db);
                        expect(await changeCopies({ least: 1, most: 3, targetCpu: 80 })).toBe(2);
                        expect(switches.at(-1)?.upstreams).toEqual(replicas.slice(0, 2));
                        expect(await changeCopies({ least: 1, most: 1, targetCpu: 80 })).toBe(1);
                        expect(await changeCopies(3)).toBe(3);
                        expect((await docker.readInvocations()).find(call => call.args.includes('--restart=always'))?.args)
                            .toEqual(expect.arrayContaining(replicas.slice(0, 1)));
                        const servingBeforeStop = await project.observeActivated({ render: rendered });
                        if (servingBeforeStop.kind !== 'active') throw new Error(servingBeforeStop.kind);
                        const servingIds = servingBeforeStop.activation.nativeIdsForService('web');
                        await docker.stopCurrentContainers();
                        expect(await changeCopies({ least: 1, most: 3, targetCpu: 80 })).toBe(3);
                        expect(switches.at(-1)?.upstreams).toEqual(servingIds);
                    }
                    expect(await readFile(composePath, 'utf8')).toBe(document);
                    const reserved = activated.nativeIdsForService('web');
                    const routed = activated.routingGeneration().services.find(row => row.service === 'web')?.replicas.map(replica => replica.id);
                    if (deploymentId === 'deployment-E') {
                        expect(routed).toHaveLength(3);
                        const facts = openNativeComposeCopyFacts({ environmentRoot: root, receipt: deploymentId,
                            project: rendered.projectName, engineId: rendered.engineId });
                        const [rule] = await facts.read();
                        expect(rule?.preference).toEqual(copiesPerComputer);
                        await docker.changeNativeHealth('web', 'not_reported');
                        const launch = activated.authorizeServiceObserver();
                        const observer = createNativeComposeLifecycle({ args: activated.composeArgs, io: nativeIo, engineId: rendered.engineId,
                            environment: { composeService: 'web', containerIds: reserved, facts: activated.nativeFactsForService('web'),
                                automaticCopies: { facts, rule: rule!, key: rendered.keys[0]! } } });
                        observer.bindLaunch(launch);
                        const subscription = await observer.lifecycle.observe!(() => {});
                        try {
                            const sample = async (now: number) => {
                                await observer.lifecycle.inspect({ refresh: true });
                                const capture = observer.lifecycle.captureAccounting!();
                                expect(capture).toBeTruthy();
                                const signal = new AbortController().signal;
                                await readNativeComposeAccountingBatches([capture!], signal, now).get(capture!);
                            };
                            const now = Date.now();
                            expect(observer.lifecycle.runtimeFacts!()).toMatchObject({ runningCopies: 3, freshness: 'current' });
                            const logs = await observer.lifecycle.logs!({ kind: 'read', maxBytes: 8192 });
                            if (!('kind' in logs) || logs.kind !== 'page') throw new Error('Expected the original log page');
                            await docker.setCpuPercent(100);
                            await machineNativeEffectAdmission.run({
                                operation: { operationId: 'concurrent-deploy', kind: 'deployments.deploy' }, keys: rendered.keys,
                            }, async () => { await sample(now); });
                            expect((await facts.read())[0]?.lastChange.to).toBe(3);
                            // Let the start event reach the long-lived observer before the
                            // command returns and the exact-ID readiness wait subscribes.
                            let readinessFrom = 0;
                            afterStart = async () => {
                                afterStart = undefined;
                                await vi.waitFor(() => expect(observer.lifecycle.runtimeFacts!().runningCopies).toBe(4));
                                readinessFrom = (await docker.readInvocations()).length;
                            };
                            await sample(now + 1_000);
                            await expect.poll(async () => (await facts.read())[0]?.lastChange).toMatchObject({
                                from: 3, to: 4, reason: 'cpu', cpuPercent: 100,
                            });
                            const readinessInspects = (await docker.readInvocations()).slice(readinessFrom)
                                .filter(call => call.args.slice(0, 3).join(' ') === 'inspect --type container');
                            expect(readinessInspects.map(call => call.args.slice(3))).toEqual([[reserved[3]]]);
                            expect.soft(observer.lifecycle.runtimeFacts!()).toMatchObject({ runningCopies: 4, freshness: 'current' });
                            await expect.soft(observer.lifecycle.inspect()).resolves.toMatchObject({ phase: 'running', readiness: 'not_reported' });
                            expect.soft(observer.lifecycle.captureAccounting!()?.containers).toHaveLength(4);
                            await expect.soft(observer.lifecycle.logs!({ kind: 'read', maxBytes: 8192,
                                cursor: { sourceRevision: logs.page.sourceRevision, token: '' } })).resolves.toMatchObject({
                                kind: 'page', page: { sourceRevision: logs.page.sourceRevision },
                            });
                            await docker.setCpuPercent(20);
                            for (const minute of [1, 2, 3, 4, 5]) {
                                await sample(now + minute * 60_000);
                                expect((await facts.read())[0]?.lastChange.to).toBe(4);
                            }
                            await sample(now + 360_000);
                            await expect.poll(async () => (await facts.read())[0]?.lastChange).toMatchObject({
                                from: 4, to: 1, reason: 'cpu', cpuPercent: 20,
                            });
                            await docker.changeNativeHealth('web', 'unhealthy');
                            await docker.setCpuPercent(100);
                            await sample(now + 420_000);
                            await expect.poll(async () => (await facts.read())[0]?.lastChange).toMatchObject({
                                from: 1, to: 1, reason: 'unhealthy',
                            });
                            expect((await docker.readInvocations()).some(call => call.args[0] === 'container'
                                && call.args[1] === 'stop' && call.args.slice(2).join() === reserved[1])).toBe(true);
                            await docker.changeNativeHealth('web', 'healthy');
                            await sample(now + 480_000);
                            expect((await facts.read())[0]?.lastChange).toMatchObject({ to: 1, reason: 'unhealthy' });
                            expect((await docker.readInvocations()).find(call =>
                                call.args.includes('--restart=unless-stopped') && reserved.every(id => call.args.includes(id)))).toBeDefined();
                        } finally {
                            await subscription.dispose();
                            await launch.release();
                        }
                    }
                    return { web: reserved, routed, db: activated.nativeIdsForService('db'),
                        review: rendered.review.services,
                        webFacts: activated.nativeFactsForService('web'), dbFacts: activated.nativeFactsForService('db') };
                } finally { await project.dispose(); }
            }

            if (initDependency) {
                const initialized = await activate('deployment-with-init', webB, { least: 2, most: 3, targetCpu: 80 });
                expect(initialized.routed).toHaveLength(2);
                return;
            }
            const first = await activate('deployment-A', webA);
            // An unchanged native dependency keeps its historical restart
            // counter; Compose convergence does not erase earlier crashes.
            await docker.setNativeRestartCount('db', 3);
            const second = await activate('deployment-B', webB);
            expect(second.db).toEqual(first.db);
            expect(second.web).not.toEqual(first.web);
            expect(first.webFacts).toMatchObject({ configuration: { name: 'web' },
                containerImages: [{ id: first.web[0], imageConfigDigest: webA.configDigest }] });
            expect(second.webFacts).toMatchObject({ configuration: { name: 'web' },
                containerImages: [{ id: second.web[0], imageConfigDigest: webB.configDigest }] });
            // The private configuration matcher is a fresh closure for each
            // capture; unchanged native identity is the public generation fact.
            expect(second.dbFacts.containerImages).toMatchObject(first.dbFacts.containerImages.map(
                ({ id, nativeImageId, imageConfigDigest }) => ({ id, nativeImageId, imageConfigDigest })));
            expect(second.dbFacts.containerImages[0]?.imageConfigDigest).toBe(database.configDigest);
            const scaled = await activate('deployment-C', webB, 3);
            expect(scaled.review).toContainEqual(expect.objectContaining({ name: 'web', replicas: 3, replicasFromEnvironment: true }));
            expect(scaled.web).toHaveLength(3);
            expect(scaled.db).toEqual(first.db);
            const invocations = await docker.readInvocations();
            expect(invocations.filter(invocation => invocation.args.includes('up'))).toHaveLength(3);
            expect(invocations.some(invocation => invocation.args.includes('stop') || invocation.args.includes('down')
                || invocation.args.includes('--force-recreate') || invocation.args.includes('--no-recreate'))).toBe(false);
            await activate('deployment-D', webB, 3, true);
            const next = await activate('deployment-E', webB, { least: 1, most: 4, targetCpu: 80 }, false, 'deployment-D');
            expect(next.web).toHaveLength(4);
            expect(next.db).toEqual(first.db);
            const clamped = await activate('deployment-F', webB, { least: 1, most: 2, targetCpu: 80 }, false, 'deployment-E');
            expect(clamped.web).toHaveLength(2);
            expect(clamped.db).toEqual(first.db);
        } finally {
            try { await Promise.all([...captures].map(capture => capture.release())); }
            finally { await rm(root, { recursive: true, force: true }); }
        }
    });

    it.skipIf(process.platform === 'win32')('replaces only the services whose mounted config or secret changed', async () => {
        const root = await mkdtemp(join(tmpdir(), 'happier-compose-mounted-'));
        const captures = new Set<ProjectNativeEffectCaptureForHost>();
        try {
            const docker = await createOwnServerDockerBoundary(join(root, 'docker'));
            const database = await docker.registerImage('db', 'A');
            const web = await docker.registerImage('web', 'A');
            const cache = await docker.registerImage('cache', 'A');
            const io = createProjectNativeToolchainIoForHost({
                async resolveTool() { return { executablePath: docker.executablePath, version: 'fixture' }; },
            }).createInvocation({ signal: new AbortController().signal, retainCapture(capture) { captures.add(capture); } });
            async function activate(deploymentId: string, page: string, password: string, unused = 'unused') {
                const rootPath = join(root, deploymentId);
                await mkdir(rootPath);
                await writeFile(join(rootPath, 'compose.yaml'), JSON.stringify({
                    services: {
                        web: { image: web.registryReference, configs: [{ source: 'page', target: '/srv/index.html' }] },
                        db: { image: database.registryReference, secrets: [{ source: 'password', target: '/run/secrets/password' }] },
                        cache: { image: cache.registryReference },
                    },
                    configs: { page: { content: page } }, secrets: { password: { environment: 'DB_PASSWORD' } },
                }));
                const source: DeploymentSourceMaterializationV1 = {
                    environmentId: 'environment', environmentInstanceId: 'instance', deploymentId,
                    machineId: 'machine', installationId: 'installation', rootPath,
                    manifestFingerprint: deploymentId, async assertCurrent() {}, async commit() {}, async abort() {},
                };
                const executable = { kind: 'systemTool', id: 'docker' } as const;
                const signal = new AbortController().signal;
                const exec = createStablePluginExecService({ signal,
                    isOccurrenceCurrent: () => true,
                    async resolveExecutable() { return { command: docker.executablePath }; },
                    async resolvePath() { return rootPath; },
                    systemTools: { async resolve(request) { return { grantId: 'docker-fixture', toolId: request.toolId, displayName: 'Docker fixture', source: 'system', executablePath: docker.executablePath,
                        launch: { kind: 'binary', executablePath: docker.executablePath } }; } },
                });
                const envPort = createDeploymentExecEnvPortForHost({ source, phase: 'runtime', signal,
                    isCurrent: () => true, async prepare() {
                        return { env: { PATH: process.env.PATH ?? '', HOME: root, DB_PASSWORD: password, UNUSED: unused },
                            fingerprintMountedFiles: (content: string) => createHmac('sha256', 'installation key').update(content).digest('hex'),
                            secretValues: [password], refs: [], async recheck() {}, dispose() {} };
                    },
                });
                const project = createNativeComposeLifecycle({ kind: 'environmentProject', source, exec, envPort,
                    files: ['compose.yaml'], services: ['web', 'db', 'cache'], images: [web, database, cache], io,
                    async settleNative() { await Promise.all([...captures].map(capture => capture.waitForSettlement())); } });
                try {
                    const rendered = await project.render();
                    const activated = await machineNativeEffectAdmission.run({
                        operation: { operationId: deploymentId, kind: 'deployments.deploy' }, keys: rendered.keys,
                    }, context => project.activate({ render: rendered, context }));
                    return { web: activated.nativeIdsForService('web'), db: activated.nativeIdsForService('db'),
                        cache: activated.nativeIdsForService('cache') };
                } finally { await project.dispose(); }
            }

            const first = await activate('version-A', 'Version A', 'first password');
            const changedPage = await activate('version-B', 'Version B', 'first password');
            expect(changedPage.web).not.toEqual(first.web);
            expect({ db: changedPage.db, cache: changedPage.cache }).toEqual({ db: first.db, cache: first.cache });

            const renewedPassword = await activate('renewed-password', 'Version B', 'second password');
            expect(renewedPassword.db).not.toEqual(changedPage.db);
            expect({ web: renewedPassword.web, cache: renewedPassword.cache })
                .toEqual({ web: changedPage.web, cache: changedPage.cache });

            expect(await activate('renewed-unused', 'Version B', 'second password', 'changed')).toEqual(renewedPassword);
            expect((await activate('back-to-A', 'Version A', 'second password')).web).not.toEqual(renewedPassword.web);
        } finally {
            try { await Promise.all([...captures].map(capture => capture.release())); }
            finally { await rm(root, { recursive: true, force: true }); }
        }
    });
});
