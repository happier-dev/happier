import { createHmac } from 'node:crypto';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { DeploymentImageV1 } from '@happier-dev/deployments/contracts/v1';
import type { DeploymentSourceMaterializationV1 } from '@happier-dev/plugin-sdk';
import { createProjectNativeToolchainIoForHost, createStablePluginExecService,
    type ProjectNativeEffectCaptureForHost } from '@/plugins/runtime/invocation/services/exec';
import { createDeploymentExecEnvPortForHost } from '@/deployments/secrets/deploymentExecEnvPort';
import { createOwnServerDockerBoundary } from '@/deployments/targets/ownServer/ownServerDeployment.testkit';
import { createNativeComposeLifecycle } from './nativeComposeLifecycle';
import { machineNativeEffectAdmission } from './machineNativeEffectAdmission';

describe('Environment changed-service recreation', () => {
    // The executable fixture is the Docker/OS boundary. Admission, phase rendering,
    // image archive verification and activation use their real production owners.
    it.skipIf(process.platform === 'win32')('keeps the database generation through a web image change and live copy changes', async () => {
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
            async function activate(deploymentId: string, web: DeploymentImageV1, copiesPerComputer?: number, exerciseLiveCopies = false) {
                const rootPath = join(root, deploymentId);
                await mkdir(rootPath);
                const composePath = join(rootPath, 'compose.yaml');
                const document = JSON.stringify({ services: {
                    web: { image: web.registryReference, deploy: { replicas: 1 } }, db: { image: database.registryReference },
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
                const project = createNativeComposeLifecycle({ kind: 'environmentProject', source, exec, envPort,
                    sourceKind: 'repository', ...(copiesPerComputer === undefined ? {} : { copiesPerComputer: [{ service: 'web', copies: copiesPerComputer }] }),
                    files: ['compose.yaml'], services: ['web', 'db'], images: [web, database], io,
                    async settleNative() { await Promise.all([...captures].map(capture => capture.waitForSettlement())); } });
                try {
                    const rendered = await project.render();
                    const beforeActivation = (await docker.readInvocations()).length;
                    const activated = await machineNativeEffectAdmission.run({
                        operation: { operationId: deploymentId, kind: 'deployments.deploy' }, keys: rendered.keys,
                    }, context => project.activate({ render: rendered, context }));
                    // The unchanged render is reused: image effects, activation
                    // and native waits do not identify the engine again.
                    expect((await docker.readInvocations()).slice(beforeActivation)
                        .filter(invocation => invocation.args.includes('info'))).toHaveLength(0);
                    if (exerciseLiveCopies) {
                        const db = activated.nativeIdsForService('db');
                        const first = activated.nativeIdsForService('web')[0];
                        const switches: Array<{ before: readonly string[]; upstreams: readonly string[] }> = [];
                        const changeCopies = (copies: number) => machineNativeEffectAdmission.run({
                            operation: { operationId: `copies-${copies}`, kind: 'deployments.services.copies' },
                            keys: rendered.keys,
                        }, context => project.setServiceCopies({ render: rendered, context, service: 'web', copies, routes: {
                            async switch({ candidate }) {
                                const before = (await docker.readInvocations()).filter(call => call.args.includes('--scale')).map(call => call.args[call.args.indexOf('--scale') + 1]!);
                                switches.push({ before, upstreams: candidate.services.find(service => service.service === 'web')!.replicas.map(replica => replica.id) });
                                return { kind: 'switched' };
                            },
                        } }));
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
                    }
                    expect(await readFile(composePath, 'utf8')).toBe(document);
                    return { web: activated.nativeIdsForService('web'), db: activated.nativeIdsForService('db'),
                        review: rendered.review.services,
                        webFacts: activated.nativeFactsForService('web'), dbFacts: activated.nativeFactsForService('db') };
                } finally { await project.dispose(); }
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
