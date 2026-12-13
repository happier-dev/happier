import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { DeploymentSourceMaterializationV1 } from '@happier-dev/plugin-sdk';
import { createNativeComposeImagePreparation } from './nativeComposeImagePreparation';
import { nativeRegistryPause310 as pauseFixture } from './nativeComposeImageRegistry.testkit';

function record(value: unknown): value is Record<string, unknown> {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

async function runDescribeBuildProjection(model: Record<string, unknown>, services: readonly string[]) {
    const dir = await mkdtemp(join(tmpdir(), 'happier-compose-build-secrets-'));
    try {
        const projections: Record<string, unknown>[] = [];
        const bakeSecretsByService = new Map<string, { id: string; env?: string }[]>();
        const source: DeploymentSourceMaterializationV1 = {
            environmentId: 'env-1',
            environmentInstanceId: 'inst-1',
            deploymentId: 'dep-1',
            machineId: 'machine-1',
            installationId: 'install-1',
            rootPath: dir,
            commitSha: '0123456789abcdef0123456789abcdef01234567',
            manifestFingerprint: 'sha256:0000000000000000000000000000000000000000000000000000000000000000',
            async assertCurrent() {},
            async commit() {},
            async abort() {},
        } as unknown as DeploymentSourceMaterializationV1;

        const preparation = createNativeComposeImagePreparation({
            source,
            images: [],
            phase: 'build',
            services,
            projectName: 'test-project',
            composeArgs: ['compose'],
            async normalize() {
                return {
                    model,
                    configInputDigests: [{ path: 'compose.yaml', digest: 'sha256:1111' }],
                    toolVersion: '2.39.4',
                };
            },
            parseComposeModel: stdout => JSON.parse(stdout) as Record<string, unknown>,
            async directory() { return dir; },
            async assertCurrent() {},
            async run(args) {
                if (args[0] === 'version') return { exitCode: 0, stdout: 'linux/amd64' };
                throw new Error(`Unexpected docker command: ${args.join(' ')}`);
            },
            async withOutput(args, _signal, visit) {
                const fileIndex = args.indexOf('--file');
                const projection = JSON.parse(await readFile(args[fileIndex + 1]!, 'utf8')) as Record<string, unknown>;
                projections.push(projection);
                const projectedServices = record(projection.services) ? projection.services : {};
                const projectedTopSecrets = record(projection.secrets) ? projection.secrets : {};
                // Simulate Docker Buildx Bake: resolves build.secrets entries by source key
                // against top-level secrets and uses source as the BuildKit secret ID.
                const target = Object.fromEntries(Object.entries(projectedServices).map(([serviceName, serviceDef]) => {
                    const build = record(serviceDef) && record(serviceDef.build) ? serviceDef.build : {};
                    const rawSecrets = Array.isArray(build.secrets) ? build.secrets : [];
                    const bakeSecrets = rawSecrets.map(entry => {
                        const sourceKey = typeof entry === 'string'
                            ? entry
                            : record(entry) && typeof entry.source === 'string' ? entry.source : '';
                        const topSecret = projectedTopSecrets[sourceKey];
                        const env = record(topSecret) && typeof topSecret.environment === 'string'
                            ? topSecret.environment : undefined;
                        return { id: sourceKey, ...(env ? { env } : {}) };
                    });
                    bakeSecretsByService.set(serviceName, bakeSecrets);
                    return [`${serviceName}-target`, {
                        context: typeof build.context === 'string' ? build.context : '.',
                        tags: Array.isArray(build.tags) ? build.tags : [],
                        secret: bakeSecrets,
                    }];
                }));
                return visit(JSON.stringify({ target }), value => value);
            },
        });

        const description = await preparation.describeBuild();
        return { description, projection: projections[0]!, bakeSecretsByService };
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
}

describe('nativeComposeImagePreparation build.secrets projection', () => {
    it('projects long-syntax build.secrets target alias so Buildx Bake receives the target ID with the source environment backing', async () => {
        const model = {
            services: {
                web: {
                    build: {
                        context: '.',
                        secrets: [{ source: 'build-sentinel', target: 'qa-build' }],
                    },
                },
            },
            secrets: {
                'build-sentinel': { environment: 'QA_BUILD_SECRET' },
                'runtime-only': { environment: 'RUNTIME_ONLY_SECRET' },
            },
        };

        const { description, projection, bakeSecretsByService } = await runDescribeBuildProjection(model, ['web']);

        expect(projection.secrets).toEqual({
            'qa-build': { environment: 'QA_BUILD_SECRET' },
        });
        expect((projection.services as Record<string, { build: { secrets: unknown[] } }>).web.build.secrets).toEqual([
            { source: 'qa-build', target: 'qa-build' },
        ]);
        expect(bakeSecretsByService.get('web')).toEqual([
            { id: 'qa-build', env: 'QA_BUILD_SECRET' },
        ]);
        expect(description.buildSecretVariables).toEqual([
            { service: 'web', names: ['QA_BUILD_SECRET'] },
        ]);
    });

    it('fails closed with native_compose_configuration_invalid when two distinct sources map to the same target ID', async () => {
        const conflictingAliases = {
            services: {
                web: {
                    build: {
                        context: '.',
                        secrets: [{ source: 'build-sentinel-a', target: 'qa-build' }],
                    },
                },
                worker: {
                    build: {
                        context: '.',
                        secrets: [{ source: 'build-sentinel-b', target: 'qa-build' }],
                    },
                },
            },
            secrets: {
                'build-sentinel-a': { environment: 'SECRET_A' },
                'build-sentinel-b': { environment: 'SECRET_B' },
            },
        };

        await expect(runDescribeBuildProjection(conflictingAliases, ['web', 'worker']))
            .rejects.toMatchObject({
                code: 'native_failed',
                details: { reason: 'native_compose_configuration_invalid' },
            });

        const shortVsAliasConflict = {
            services: {
                web: {
                    build: {
                        context: '.',
                        secrets: ['qa-build'],
                    },
                },
                worker: {
                    build: {
                        context: '.',
                        secrets: [{ source: 'other-secret', target: 'qa-build' }],
                    },
                },
            },
            secrets: {
                'qa-build': { environment: 'SECRET_A' },
                'other-secret': { environment: 'SECRET_B' },
            },
        };

        await expect(runDescribeBuildProjection(shortVsAliasConflict, ['web', 'worker']))
            .rejects.toMatchObject({
                code: 'native_failed',
                details: { reason: 'native_compose_configuration_invalid' },
            });
    });

    it('fails closed with native_compose_configuration_invalid when a build secret source is missing from model.secrets', async () => {
        const missingSource = {
            services: {
                web: {
                    build: {
                        context: '.',
                        secrets: [{ source: 'missing-sentinel', target: 'qa-build' }],
                    },
                },
            },
            secrets: {
                'other-secret': { environment: 'OTHER_SECRET' },
            },
        };

        await expect(runDescribeBuildProjection(missingSource, ['web']))
            .rejects.toMatchObject({
                code: 'native_failed',
                details: { reason: 'native_compose_configuration_invalid' },
            });
    });

    it('preserves short-syntax, same-ID long syntax, and path-style target entries unchanged', async () => {
        const model = {
            services: {
                web: {
                    build: {
                        context: '.',
                        secrets: [
                            'build-sentinel',
                            { source: 'foo', target: 'foo' },
                            { source: 'path-secret', target: '/run/secrets/custom-path' },
                        ],
                    },
                },
            },
            secrets: {
                'build-sentinel': { environment: 'BUILD_SENTINEL_ENV' },
                foo: { environment: 'FOO_ENV' },
                'path-secret': { environment: 'PATH_SECRET_ENV' },
            },
        };

        const { description, projection } = await runDescribeBuildProjection(model, ['web']);

        expect(projection.secrets).toEqual({
            'build-sentinel': { environment: 'BUILD_SENTINEL_ENV' },
            foo: { environment: 'FOO_ENV' },
            'path-secret': { environment: 'PATH_SECRET_ENV' },
        });
        expect((projection.services as Record<string, { build: { secrets: unknown[] } }>).web.build.secrets).toEqual([
            'build-sentinel',
            { source: 'foo', target: 'foo' },
            { source: 'path-secret', target: '/run/secrets/custom-path' },
        ]);
        expect(description.buildSecretVariables).toEqual([
            { service: 'web', names: ['BUILD_SENTINEL_ENV', 'FOO_ENV', 'PATH_SECRET_ENV'] },
        ]);
    });
});

describe('nativeComposeImagePreparation requestedReference capture', () => {
    it('captures requestedReference for mutable prebuilt tags, preserves it across index-resolved build platforms, and strips secret-derived references', async () => {
        const dir = await mkdtemp(join(tmpdir(), 'happier-compose-requested-ref-'));
        try {
            const source: DeploymentSourceMaterializationV1 = {
                environmentId: 'env-1',
                environmentInstanceId: 'inst-1',
                deploymentId: 'dep-1',
                machineId: 'machine-1',
                installationId: 'install-1',
                rootPath: dir,
                commitSha: '0123456789abcdef0123456789abcdef01234567',
                manifestFingerprint: 'sha256:0000000000000000000000000000000000000000000000000000000000000000',
                async assertCurrent() {},
                async commit() {},
                async abort() {},
            } as unknown as DeploymentSourceMaterializationV1;
            const variants = pauseFixture.variants.map(variant => ({
                ...variant,
                digest: `sha256:${createHash('sha256').update(variant.manifest).digest('hex')}`,
            }));
            const makePreparation = (imageRef: string, redact: (value: string) => string) => createNativeComposeImagePreparation({
                source,
                images: [],
                phase: 'build',
                services: ['app'],
                projectName: 'test-project',
                composeArgs: ['compose'],
                async normalize() {
                    return {
                        model: { services: { app: { image: imageRef } } },
                        configInputDigests: [{ path: 'compose.yaml', digest: 'sha256:1111' }],
                        toolVersion: '2.39.4',
                    };
                },
                parseComposeModel: stdout => JSON.parse(stdout) as Record<string, unknown>,
                async directory() { return dir; },
                async assertCurrent() {},
                async run(args) {
                    if (args[0] === 'image' && args[1] === 'inspect') return { stdout: '', exitCode: 1 };
                    const ref = args.at(-1);
                    if (args.includes('--raw') && (ref === imageRef || ref === `${imageRef}@${pauseFixture.indexDigest}`)) {
                        return { stdout: pauseFixture.index, exitCode: 0 };
                    }
                    const variant = variants.find(item => ref === `${imageRef}@${item.digest}`);
                    if (!variant) throw new Error(`Unexpected docker command: ${args.join(' ')}`);
                    return { stdout: args.includes('--raw') ? variant.manifest : variant.config, exitCode: 0 };
                },
                async withOutput(args, _signal, visit) {
                    const fileIndex = args.indexOf('--file');
                    const content = await readFile(args[fileIndex + 1]!, 'utf8');
                    return visit(content, redact);
                },
            });

            // Mutable tag records requestedReference beside resolved registryReference.
            const publicPrep = makePreparation(pauseFixture.reference, value => value);
            const planned = await publicPrep.prepareImages({ planOnly: true });
            expect(planned.images).toHaveLength(1);
            expect(planned.images[0]).toMatchObject({
                service: 'app',
                platform: 'linux/amd64',
                registryReference: `${pauseFixture.reference}@${variants[0]!.digest}`,
                requestedReference: pauseFixture.reference,
            });

            // Secret-derived reference must never persist requestedReference or registryReference.
            const secretPrep = makePreparation(pauseFixture.reference, value => value.replace('pause', '[REDACTED]'));
            const redacted = await secretPrep.prepareImages({ planOnly: true });
            expect(redacted.images).toHaveLength(1);
            expect(redacted.images[0]).not.toHaveProperty('registryReference');
            expect(redacted.images[0]).not.toHaveProperty('requestedReference');
        } finally {
            await rm(dir, { recursive: true, force: true });
        }
    });
});
