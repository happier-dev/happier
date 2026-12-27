import { rename, symlink } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { withNativeComposeBuildAdmission as admitted, withNativeComposeBuildFixture as withBuilder } from './nativeComposeBuild.testkit';
import { projectDeploymentException } from '@/deployments/deploymentFailure';

const platforms = ['linux/amd64', 'linux/arm64'];
// Managed root-owned binary discovery is the OS boundary. The native planner
// and Docker process requests are exercised by the existing CLI testkit IO.
vi.mock('@/packagedRuntime/installables/sourceAdapters/railpack', async importOriginal => ({
    ...await importOriginal<typeof import('@/packagedRuntime/installables/sourceAdapters/railpack')>(),
    resolveRailpackExecutable: async () => ({ ok: true, executablePath: '/railpack', version: '77.1.2' }),
}));

const build = { noCacheServices: [], secretVariableNames: ['BUILD_SECRET'], railpackBuildVariableNames: ['BUILD_PUBLIC'],
    railpackBuildBindingRevision: '1' };

describe('admitted Railpack source builds', () => {
    it('carries one structured plan and its immutable archive per effective platform from a bare repository', async () => {
        const log: string[] = [];
        await withBuilder(async ({ project, requests, readRuntimeProjection }) => {
            await expect(project.prepareImages({ planOnly: true })).resolves.toEqual({ images: [] });
            await expect(project.describeBuild()).resolves.toMatchObject({ services: ['web'], buildServices: ['web'],
                buildSecretVariables: [{ service: 'web', names: [] }] });
            expect(requests.some(request => request.args[0] === 'prepare' || request.args.includes('bake'))).toBe(false);

            const result = await admitted(project, async context => {
                const result = await project.prepareImages({ context, platforms, build });
                await expect(project.exportImages({ context, images: result.images })).resolves.toHaveLength(2);
                return result;
            });
            const prepares = requests.filter(request => request.args[0] === 'prepare');
            const builds = requests.filter(request => request.args[0] === 'buildx' && request.args[1] === 'build');
            expect(prepares).toHaveLength(1);
            expect(builds).toHaveLength(2);
            expect(builds.every(request => request.args.some(arg => /^BUILDKIT_SYNTAX=ghcr\.io\/railwayapp\/railpack-frontend:v77\.1\.2@sha256:[a-f0-9]{64}$/u.test(arg)))).toBe(true);
            const planPath = prepares[0]!.args[prepares[0]!.args.indexOf('--plan-out') + 1];
            expect(builds.map(request => request.args[request.args.indexOf('--file') + 1])).toEqual([planPath, planPath]);
            expect(builds.every(request => request.args.some(arg => /^secrets-hash=.+:1$/u.test(arg)))).toBe(true);
            expect(result).toMatchObject({
                buildSupport: { status: 'built', builtPlatforms: platforms },
                railpackBuilds: platforms.map((platform, index) => ({ service: 'web', platform, root: 'application',
                    framework: 'node', start: 'node server.cjs', port: 3000, railpackVersion: '77.1.2',
                    manifestDigest: result.images[index]!.manifestDigest,
                    plan: { steps: [{ name: 'build', secretNames: ['BUILD_PUBLIC'] }], secretNames: ['BUILD_PUBLIC'] } })),
            });
            expect(JSON.stringify(result)).not.toMatch(/visible-build-value|PRIVATE_PROCESS_SENTINEL|NODE_ENV|runtime-only-fixture-secret/u);
            expect(log.join('')).toContain('building image with');
            expect(log.join('')).not.toContain('visible-build-value');
            await expect(readRuntimeProjection({ images: result.images, railpackBuilds: result.railpackBuilds }))
                .resolves.toMatchObject({ services: ['web'] });
        }, { railpack: { root: 'application', framework: 'node', start: 'node server.cjs' }, railpackDetectedPort: 3000,
            stageOutput: { appendRedacted: (_stream, chunk) => log.push(Buffer.from(chunk).toString()), assertWritten() {} } });
    });

    it('serves an app on port 3000 when neither the person nor its plan names a port', async () => {
        await withBuilder(async ({ project }) => {
            const result = await admitted(project, context => project.prepareImages({ context, platforms, build }));
            expect(result.railpackBuilds).toMatchObject(platforms.map(platform => ({ platform, port: 3000 })));
        }, { railpack: { root: 'application' } });
    });

    it('settles a typed recovery before starting Buildx when the planned start command is missing', async () => {
        await withBuilder(async ({ project, requests }) => {
            const error = await admitted(project, context => project.prepareImages({ context, platforms, build })).catch((failure: unknown) => failure);
            const failure = projectDeploymentException(error, { phase: 'deployment.native.railpack.prepare' });
            expect(failure).toMatchObject({ errorCode: 'railpack_missing_start' });
            expect(requests.filter(request => request.args[0] === 'prepare')).toHaveLength(1);
            expect(requests.some(request => request.args[0] === 'buildx' && request.args[1] === 'build')).toBe(false);
            expect(JSON.stringify(failure)).not.toContain('PRIVATE_PROCESS_SENTINEL');
        }, { railpack: { root: 'application', port: 3000 }, railpackMissingStart: true });
    });

    it('renders the port from the retained plan for the selected runtime image', async () => {
        const models: unknown[] = [];
        await withBuilder(async ({ project, readRuntimeProjection }) => {
            const result = await admitted(project, context => project.prepareImages({ context, platforms, build }));
            const plans = result.railpackBuilds!;
            // Retained receipts may enumerate platforms in a different order.
            const railpackBuilds = [{ ...plans[1]!, port: 8081 }, plans[0]!];
            await readRuntimeProjection({ images: result.images, railpackBuilds });
            expect(models.at(-1)).toMatchObject({ services: { web: { environment: { PORT: '4123' }, expose: ['4123'] } } });
        }, { railpack: { root: 'application' }, railpackDetectedPort: 4123, onRailpackRuntimeConfig: config => models.push(config) });
    });

    it('does not start Buildx or another platform after cancellation during prepare', async () => {
        const cancellation = new AbortController();
        const reason = new DOMException('Cancelled during Railpack prepare', 'AbortError');
        await withBuilder(async ({ project, requests }) => {
            await expect(admitted(project, context =>
                project.prepareImages({ context, platforms, build, signal: cancellation.signal })))
                .rejects.toBe(reason);
            expect(requests.filter(request => request.args[0] === 'prepare')).toHaveLength(1);
            expect(requests.some(request => request.args[0] === 'buildx' && request.args[1] === 'build')).toBe(false);
        }, { railpack: { root: 'application', port: 3000 }, onRailpackPrepared: signal => {
            expect(signal).toBe(cancellation.signal);
            cancellation.abort(reason);
        } });
    });

    it.skipIf(process.platform === 'win32')('refuses a selected root replaced by a symlink outside the retained source', async () => {
        await withBuilder(async ({ project, source, requests }) => {
            const root = join(source.rootPath, 'application');
            await rename(root, join(source.rootPath, 'previous-application'));
            await symlink(dirname(source.rootPath), root, 'dir');
            await expect(admitted(project, context => project.prepareImages({ context, platforms, build })))
                .rejects.toMatchObject({ code: 'deployment_source_unavailable' });
            expect(requests.some(request => request.args[0] === 'prepare')).toBe(false);
        }, { railpack: { root: 'application', port: 3000 } });
    });
});
