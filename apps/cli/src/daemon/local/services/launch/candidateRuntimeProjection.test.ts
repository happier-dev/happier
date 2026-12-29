import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { TELEMETRY_EXPORT_ENVIRONMENT_KEYS_V1 } from '@happier-dev/deployments/telemetry';
import { createNativeRuntimeProjectionForHost, type NativeComposeTelemetryProjectionFact } from './candidateRuntimeProjection';
import { createProviderRedactionLease } from '@/providers/spawn/redaction';
import type { ProjectNativeToolchainIo } from '@/workspaces/toolchain/prepareProjectNativeToolchain';
import { createAttachmentRuntimeCarrierForHost } from '@/deployments/secrets/deploymentRuntimeCarrier';

const nativeDocker = process.env.HAPPIER_TEST_NATIVE_COMPOSE_DOCKER;
it.runIf(!!nativeDocker)('discovers and renders required app bindings for Docker controls without changing the admitted endpoint', async () => {
    const root = await mkdtemp(join(tmpdir(), 'happier-compose-control-bindings-'));
    const redaction = createProviderRedactionLease({ values: [] });
    const source = { environmentId: 'env', environmentInstanceId: 'instance', deploymentId: 'deploy',
        machineId: 'machine', installationId: 'installation', rootPath: root, manifestFingerprint: 'manifest',
        async assertCurrent() {}, async commit() {}, async abort() {} };
    const home = process.platform === 'win32' ? 'USERPROFILE' : 'HOME';
    const endpoint = 'tcp://127.0.0.1:1';
    const host = { command: nativeDocker!, prefix: [], args: [], cwd: root,
        env: { PATH: process.env.PATH ?? '', DOCKER_HOST: endpoint, [home]: root } };
    const run: ProjectNativeToolchainIo['run'] = async request => {
        const result = spawnSync(request.command, [...request.args], {
            cwd: request.cwd, env: request.env, input: request.stdin, encoding: 'utf8',
        });
        if (result.error) throw result.error;
        if (result.status === null) throw new Error('Compose process did not return an exit status');
        return { exitCode: result.status, stdout: result.stdout.toString(), stderr: result.stderr.toString() };
    };
    const project = async (required: string) => {
        const carrier = createAttachmentRuntimeCarrierForHost({ source, redaction, assertCurrent: source.assertCurrent,
            environment: { DOCKER_HOST: 'app-endpoint', [home]: 'app-home' } });
        try {
            const projection = createNativeRuntimeProjectionForHost({ kind: 'configuration', source, bindRuntimeEnvironment: true,
                composeArguments: ['compose', '--project-name', 'control-bindings'], services: ['web'],
                assertCurrent: source.assertCurrent, io: { run, resolveTool: async () => null },
                model: { services: { web: { image: 'nginx:1', environment: {
                    REQUIRED: required, ORDINARY: '${DOCKER_HOST}', APP_HOME: '${' + home + ':?required}',
                } } } } });
            const native = await carrier.project(projection, host, async request => ({ command: host.command,
                cwd: root, env: request.env, stdin: request.stdin,
                args: [...(request.nativePrefix ?? host.prefix), ...request.prefixArguments ?? [], ...request.args], release() {} }));
            const prefix = [...(native.nativePrefix ?? host.prefix), ...native.prefixArguments ?? []];
            expect(prefix).toEqual(expect.arrayContaining(['--host', endpoint]));
            const rendered = await run({ command: host.command, cwd: root, args: [...prefix, ...native.args], env: native.env });
            expect(rendered.exitCode, rendered.stderr).toBe(0);
            return JSON.parse(rendered.stdout).services.web.environment;
        } finally {
            await carrier.dispose();
        }
    };
    try {
        await expect(project('${DOCKER_HOST:?required}')).resolves.toEqual({
            REQUIRED: 'app-endpoint', ORDINARY: 'app-endpoint', APP_HOME: 'app-home',
        });
        await expect(project('${ABSENT_BINDING:?required}')).rejects.toMatchObject({
            code: 'secret_missing', data: { details: { missingRequiredSecretNames: ['ABSENT_BINDING'] } },
        });
    } finally {
        redaction.close();
        await rm(root, { recursive: true, force: true });
    }
});

describe('createNativeRuntimeProjectionForHost own-collector sampler preservation', () => {
    it.each(['record', 'array'] as const)(
        'suppresses collector export keys while preserving non-authored sampler keys in %s environment form',
        async form => {
            const root = await mkdtemp(join(tmpdir(), 'happier-candidate-projection-'));
            const redaction = createProviderRedactionLease({ values: [] });
            try {
                const projectionFile = join(root, 'projection.json');
                const includeFile = join(root, 'include.json');
                const interpolationFile = join(root, 'interpolation.env');
                const emptyEnvironmentFile = join(root, 'empty.env');
                const facts: NativeComposeTelemetryProjectionFact[] = [];
                let selectedNames: readonly string[] = [];

                const telemetryKeys = [
                    ...TELEMETRY_EXPORT_ENVIRONMENT_KEYS_V1,
                    'OTEL_TRACES_SAMPLER',
                    'OTEL_TRACES_SAMPLER_ARG',
                ];
                const environmentNames = ['APP_MODE', ...telemetryKeys];

                const model = {
                    services: {
                        web: {
                            image: 'example/app:1',
                            environment: form === 'record'
                                ? {
                                    APP_MODE: null,
                                    OTEL_EXPORTER_OTLP_ENDPOINT: 'https://own-collector.example',
                                    OTEL_EXPORTER_OTLP_PROTOCOL: null,
                                    OTEL_EXPORTER_OTLP_HEADERS: null,
                                    OTEL_SERVICE_NAME: null,
                                    OTEL_RESOURCE_ATTRIBUTES: null,
                                    OTEL_METRICS_EXPORTER: null,
                                    OTEL_TRACES_SAMPLER: null,
                                    OTEL_TRACES_SAMPLER_ARG: null,
                                }
                                : [
                                    'APP_MODE',
                                    'OTEL_EXPORTER_OTLP_ENDPOINT=https://own-collector.example',
                                    'OTEL_EXPORTER_OTLP_PROTOCOL',
                                    'OTEL_EXPORTER_OTLP_HEADERS',
                                    'OTEL_SERVICE_NAME',
                                    'OTEL_RESOURCE_ATTRIBUTES',
                                    'OTEL_METRICS_EXPORTER',
                                    'OTEL_TRACES_SAMPLER',
                                    'OTEL_TRACES_SAMPLER_ARG',
                                ],
                        },
                    },
                };

                const io: ProjectNativeToolchainIo = {
                    resolveTool: async () => ({ executablePath: '/docker', version: '29.9.0' }),
                    async run(request) {
                        if (request.args.includes('--variables')) {
                            return {
                                exitCode: 0,
                                stdout: JSON.stringify({
                                    APP_MODE: {},
                                    OTEL_TRACES_SAMPLER: {},
                                    OTEL_TRACES_SAMPLER_ARG: {},
                                }),
                            };
                        }
                        if (request.args.includes('config')) {
                            return {
                                exitCode: 0,
                                stdout: JSON.stringify({
                                    services: {
                                        web: {
                                            image: 'example/app:1',
                                            environment: Object.fromEntries(environmentNames.map(key => [key, ''])),
                                        },
                                    },
                                }),
                            };
                        }
                        throw new Error(`Unexpected command: ${request.args.join(' ')}`);
                    },
                };

                const projection = createNativeRuntimeProjectionForHost({
                    kind: 'configuration',
                    source: {
                        environmentId: 'env',
                        environmentInstanceId: 'instance',
                        deploymentId: 'deploy',
                        machineId: 'machine',
                        installationId: 'installation',
                        rootPath: root,
                        manifestFingerprint: 'manifest',
                        async assertCurrent() {},
                        async commit() {},
                        async abort() {},
                    },
                    composeArguments: ['compose', '--project-name', 'test'],
                    io,
                    assertCurrent: async () => {},
                    onTelemetryProjection: next => { facts.push(...next); },
                    model,
                    services: ['web'],
                    bindRuntimeEnvironment: true,
                });

                await projection.prepare({
                    host: { command: '/docker', args: [], prefix: [], cwd: root, env: { PATH: '/usr/bin' } },
                    environmentNames,
                    telemetryEnvironmentNames: telemetryKeys,
                    redaction,
                    assertCurrent: async () => {},
                    retainBytes() {},
                    emptyEnvironmentFile: async () => emptyEnvironmentFile,
                    emptyValueAlias: async () => 'EMPTY_ALIAS',
                    files: async names => {
                        selectedNames = [...names];
                        return { projectionFile, includeFile, interpolationFile, emptyEnvironmentFile };
                    },
                    admitNormalization: async request => ({
                        command: '/docker',
                        args: request.args,
                        cwd: root,
                        env: request.env,
                        stdin: request.stdin,
                        async release() {},
                    }),
                });

                const written = JSON.parse(await readFile(projectionFile, 'utf8')) as {
                    services: { web: { environment: string[] } };
                };

                expect(facts).toEqual([{
                    service: 'web',
                    declaredEnvironmentNames: new Set(environmentNames),
                    usesOwnCollector: true,
                    samplingProvenance: 'managed',
                    requiresTelemetryEndpoint: false,
                    receivesTelemetry: false,
                }]);

                expect(selectedNames).toEqual(expect.arrayContaining([
                    'APP_MODE',
                    'OTEL_TRACES_SAMPLER',
                    'OTEL_TRACES_SAMPLER_ARG',
                ]));
                for (const exportKey of TELEMETRY_EXPORT_ENVIRONMENT_KEYS_V1) {
                    expect(selectedNames).not.toContain(exportKey);
                }

                expect(written.services.web.environment).toContain('OTEL_EXPORTER_OTLP_ENDPOINT=https://own-collector.example');
                expect(written.services.web.environment).toContain('OTEL_TRACES_SAMPLER=${OTEL_TRACES_SAMPLER}');
                expect(written.services.web.environment).toContain('OTEL_TRACES_SAMPLER_ARG=${OTEL_TRACES_SAMPLER_ARG}');
                for (const exportKey of TELEMETRY_EXPORT_ENVIRONMENT_KEYS_V1) {
                    if (exportKey === 'OTEL_EXPORTER_OTLP_ENDPOINT') continue;
                    expect(written.services.web.environment).not.toContain(exportKey);
                    expect(written.services.web.environment).not.toContain(`${exportKey}=\${${exportKey}}`);
                }
            } finally {
                redaction.close();
                await rm(root, { recursive: true, force: true });
            }
        },
    );

    it('keeps authored sampler precedence under usesOwnCollector without projecting managed sampler keys', async () => {
        const root = await mkdtemp(join(tmpdir(), 'happier-candidate-projection-authored-'));
        const redaction = createProviderRedactionLease({ values: [] });
        try {
            const projectionFile = join(root, 'projection.json');
            const includeFile = join(root, 'include.json');
            const interpolationFile = join(root, 'interpolation.env');
            const emptyEnvironmentFile = join(root, 'empty.env');
            const facts: NativeComposeTelemetryProjectionFact[] = [];
            let selectedNames: readonly string[] = [];

            const telemetryKeys = [
                'OTEL_EXPORTER_OTLP_ENDPOINT',
                'OTEL_EXPORTER_OTLP_HEADERS',
                'OTEL_TRACES_SAMPLER',
                'OTEL_TRACES_SAMPLER_ARG',
            ];
            const model = {
                services: {
                    web: {
                        image: 'example/app:1',
                        environment: {
                            OTEL_EXPORTER_OTLP_ENDPOINT: 'https://own-collector.example',
                            OTEL_EXPORTER_OTLP_HEADERS: null,
                            OTEL_TRACES_SAMPLER: 'always_off',
                            OTEL_TRACES_SAMPLER_ARG: null,
                        },
                    },
                },
            };

            const io: ProjectNativeToolchainIo = {
                resolveTool: async () => ({ executablePath: '/docker', version: '29.9.0' }),
                async run(request) {
                    if (request.args.includes('--variables')) {
                        return { exitCode: 0, stdout: JSON.stringify({ OTEL_TRACES_SAMPLER_ARG: {} }) };
                    }
                    return {
                        exitCode: 0,
                        stdout: JSON.stringify({
                            services: {
                                web: {
                                    image: 'example/app:1',
                                    environment: Object.fromEntries(telemetryKeys.map(key => [key, ''])),
                                },
                            },
                        }),
                    };
                },
            };

            const projection = createNativeRuntimeProjectionForHost({
                kind: 'configuration',
                source: {
                    environmentId: 'env',
                    environmentInstanceId: 'instance',
                    deploymentId: 'deploy',
                    machineId: 'machine',
                    installationId: 'installation',
                    rootPath: root,
                    manifestFingerprint: 'manifest',
                    async assertCurrent() {},
                    async commit() {},
                    async abort() {},
                },
                composeArguments: ['compose', '--project-name', 'test'],
                io,
                assertCurrent: async () => {},
                onTelemetryProjection: next => { facts.push(...next); },
                model,
                services: ['web'],
                bindRuntimeEnvironment: true,
            });

            await projection.prepare({
                host: { command: '/docker', args: [], prefix: [], cwd: root, env: { PATH: '/usr/bin' } },
                environmentNames: telemetryKeys,
                telemetryEnvironmentNames: telemetryKeys,
                redaction,
                assertCurrent: async () => {},
                retainBytes() {},
                emptyEnvironmentFile: async () => emptyEnvironmentFile,
                emptyValueAlias: async () => 'EMPTY_ALIAS',
                files: async names => {
                    selectedNames = [...names];
                    return { projectionFile, includeFile, interpolationFile, emptyEnvironmentFile };
                },
                admitNormalization: async request => ({
                    command: '/docker',
                    args: request.args,
                    cwd: root,
                    env: request.env,
                    stdin: request.stdin,
                    async release() {},
                }),
            });

            const written = JSON.parse(await readFile(projectionFile, 'utf8')) as {
                services: { web: { environment: string[] } };
            };

            expect(facts).toEqual([{
                service: 'web',
                declaredEnvironmentNames: new Set(telemetryKeys),
                usesOwnCollector: true,
                samplingProvenance: 'authored',
                requiresTelemetryEndpoint: false,
                receivesTelemetry: false,
            }]);
            expect(selectedNames).toEqual(['OTEL_TRACES_SAMPLER_ARG']);
            expect(written.services.web.environment).toContain('OTEL_TRACES_SAMPLER=always_off');
            expect(written.services.web.environment).not.toContain('OTEL_TRACES_SAMPLER=${OTEL_TRACES_SAMPLER}');
            expect(written.services.web.environment).toContain('OTEL_TRACES_SAMPLER_ARG=${OTEL_TRACES_SAMPLER_ARG}');
            expect(written.services.web.environment).not.toContain('OTEL_EXPORTER_OTLP_HEADERS');
        } finally {
            redaction.close();
            await rm(root, { recursive: true, force: true });
        }
    });

    it.each(['record', 'array'] as const)(
        'preserves aliased service environment bindings without appending a same-name project variable override in %s form (P42-C23)',
        async form => {
            const root = await mkdtemp(join(tmpdir(), 'happier-candidate-projection-c23-'));
            const redaction = createProviderRedactionLease({ values: [] });
            try {
                const projectionFile = join(root, 'projection.json');
                const includeFile = join(root, 'include.json');
                const interpolationFile = join(root, 'interpolation.env');
                const emptyEnvironmentFile = join(root, 'empty.env');
                let selectedNames: readonly string[] = [];

                const model = {
                    services: {
                        web: {
                            image: 'example/app:1',
                            command: 'use ${K}',
                            environment: form === 'record'
                                ? { K: '${web_K:?required}', PG: '${PG:?required}' }
                                : ['K=${web_K:?required}', 'PG=${PG:?required}'],
                        },
                        worker: {
                            image: 'example/app:1',
                            environment: form === 'record'
                                ? { K: '${worker_K:?required}', PG: '${PG:?required}' }
                                : ['K=${worker_K:?required}', 'PG=${PG:?required}'],
                        },
                    },
                };

                const io: ProjectNativeToolchainIo = {
                    resolveTool: async () => ({ executablePath: '/docker', version: '29.9.0' }),
                    async run(request) {
                        if (request.args.includes('--variables')) {
                            return {
                                exitCode: 0,
                                stdout: JSON.stringify({ K: {}, web_K: {}, worker_K: {}, PG: {} }),
                            };
                        }
                        if (request.args.includes('config')) {
                            return {
                                exitCode: 0,
                                stdout: JSON.stringify({
                                    services: {
                                        web: { image: 'example/app:1', environment: { K: '', PG: '' } },
                                        worker: { image: 'example/app:1', environment: { K: '', PG: '' } },
                                    },
                                }),
                            };
                        }
                        throw new Error(`Unexpected command: ${request.args.join(' ')}`);
                    },
                };

                const projection = createNativeRuntimeProjectionForHost({
                    kind: 'configuration',
                    source: {
                        environmentId: 'env',
                        environmentInstanceId: 'instance',
                        deploymentId: 'deploy',
                        machineId: 'machine',
                        installationId: 'installation',
                        rootPath: root,
                        manifestFingerprint: 'manifest',
                        async assertCurrent() {},
                        async commit() {},
                        async abort() {},
                    },
                    composeArguments: ['compose', '--project-name', 'test'],
                    io,
                    assertCurrent: async () => {},
                    model,
                    services: ['web', 'worker'],
                    bindRuntimeEnvironment: true,
                });

                await projection.prepare({
                    host: { command: '/docker', args: [], prefix: [], cwd: root, env: { PATH: '/usr/bin' } },
                    environmentNames: ['K', 'web_K', 'worker_K', 'PG'],
                    telemetryEnvironmentNames: [],
                    redaction,
                    assertCurrent: async () => {},
                    retainBytes() {},
                    emptyEnvironmentFile: async () => emptyEnvironmentFile,
                    emptyValueAlias: async () => 'EMPTY_ALIAS',
                    files: async names => {
                        selectedNames = [...names];
                        return { projectionFile, includeFile, interpolationFile, emptyEnvironmentFile };
                    },
                    admitNormalization: async request => ({
                        command: '/docker',
                        args: request.args,
                        cwd: root,
                        env: request.env,
                        stdin: request.stdin,
                        async release() {},
                    }),
                });

                const written = JSON.parse(await readFile(projectionFile, 'utf8')) as {
                    services: { web: { environment: string[] }; worker: { environment: string[] } };
                };

                expect(selectedNames).toEqual(['K', 'web_K', 'worker_K', 'PG']);
                expect(written.services.web.environment).toContain('K=${web_K:?required}');
                expect(written.services.web.environment).not.toContain('K=${K}');
                expect(written.services.worker.environment).toContain('K=${worker_K:?required}');
                expect(written.services.worker.environment).not.toContain('K=${K}');
            } finally {
                redaction.close();
                await rm(root, { recursive: true, force: true });
            }
        },
    );

    it.each(['record', 'array'] as const)(
        'gives the managed telemetry values to an app that passes each variable on by its own name in %s form',
        async form => {
            const root = await mkdtemp(join(tmpdir(), 'happier-candidate-projection-own-name-'));
            const redaction = createProviderRedactionLease({ values: [] });
            try {
                const names = ['OTEL_EXPORTER_OTLP_ENDPOINT', 'OTEL_EXPORTER_OTLP_HEADERS'];
                const files = { projectionFile: join(root, 'projection.json'), includeFile: join(root, 'include.json'),
                    interpolationFile: join(root, 'interpolation.env'), emptyEnvironmentFile: join(root, 'empty.env') };
                const facts: NativeComposeTelemetryProjectionFact[] = [];
                let selectedNames: readonly string[] = [];
                const projection = createNativeRuntimeProjectionForHost({
                    kind: 'configuration',
                    source: { environmentId: 'env', environmentInstanceId: 'instance', deploymentId: 'deploy', machineId: 'machine',
                        installationId: 'installation', rootPath: root, manifestFingerprint: 'manifest',
                        async assertCurrent() {}, async commit() {}, async abort() {} },
                    composeArguments: ['compose', '--project-name', 'test'],
                    io: {
                        resolveTool: async () => ({ executablePath: '/docker', version: '29.9.0' }),
                        run: async request => ({ exitCode: 0, stdout: JSON.stringify(request.args.includes('--variables')
                            ? Object.fromEntries(names.map(name => [name, {}]))
                            : { services: { web: { image: 'example/app:1', environment: Object.fromEntries(names.map(name => [name, ''])) } } }) }),
                    },
                    assertCurrent: async () => {},
                    onTelemetryProjection: next => { facts.push(...next); },
                    model: { services: { web: { image: 'example/app:1', environment: form === 'record'
                        ? Object.fromEntries(names.map(name => [name, `\${${name}}`])) : names.map(name => `${name}=\${${name}}`) } } },
                    services: ['web'],
                    bindRuntimeEnvironment: true,
                });
                await projection.prepare({
                    host: { command: '/docker', args: [], prefix: [], cwd: root, env: { PATH: '/usr/bin' } },
                    environmentNames: names, telemetryEnvironmentNames: names, redaction,
                    assertCurrent: async () => {}, retainBytes() {},
                    emptyEnvironmentFile: async () => files.emptyEnvironmentFile, emptyValueAlias: async () => 'EMPTY_ALIAS',
                    files: async selected => { selectedNames = [...selected]; return files; },
                    admitNormalization: async request => ({ command: '/docker', args: request.args, cwd: root,
                        env: request.env, stdin: request.stdin, async release() {} }),
                });
                expect(facts).toMatchObject([{ service: 'web', usesOwnCollector: false, requiresTelemetryEndpoint: true, receivesTelemetry: true }]);
                expect(selectedNames).toEqual(names);
            } finally {
                redaction.close();
                await rm(root, { recursive: true, force: true });
            }
        },
    );

    it('reads which variables a service gets when a port or a memory limit is a variable too', async () => {
        const root = await mkdtemp(join(tmpdir(), 'happier-candidate-projection-typed-'));
        const redaction = createProviderRedactionLease({ values: [] });
        try {
            const files = { projectionFile: join(root, 'projection.json'), includeFile: join(root, 'include.json'),
                interpolationFile: join(root, 'interpolation.env'), emptyEnvironmentFile: join(root, 'empty.env') };
            const model = { services: { web: { image: 'nginx:1', environment: { GREETING: '${GREETING:?required}' },
                env_file: ['web.env'], ports: ['127.0.0.1:${WEB_PORT}:80'], mem_limit: '${WEB_MEMORY}' } } };
            const facts: NativeComposeTelemetryProjectionFact[] = [];
            let selectedNames: readonly string[] = [];
            const projection = createNativeRuntimeProjectionForHost({
                kind: 'configuration',
                source: { environmentId: 'env', environmentInstanceId: 'instance', deploymentId: 'deploy', machineId: 'machine',
                    installationId: 'installation', rootPath: root, manifestFingerprint: 'manifest',
                    async assertCurrent() {}, async commit() {}, async abort() {} },
                composeArguments: ['compose', '--project-name', 'test'],
                io: {
                    resolveTool: async () => ({ executablePath: '/docker', version: '29.9.0' }),
                    async run(request) {
                        if (request.args.includes('--variables')) {
                            return { exitCode: 0, stdout: JSON.stringify({ GREETING: {}, WEB_PORT: {}, WEB_MEMORY: {} }) };
                        }
                        // Compose 5.6 fills variables in first, then refuses a port or a size that isn't one.
                        const asked = Buffer.from(request.stdin ?? new Uint8Array()).toString('utf8');
                        if (asked.includes('${WEB_PORT}') && !/^[0-9]+$/u.test(request.env?.WEB_PORT ?? '')) {
                            return { exitCode: 1, stdout: '', stderr: `invalid hostPort: ${request.env?.WEB_PORT}` };
                        }
                        if (asked.includes('${WEB_MEMORY}') && !/^[0-9]+[kmg]?$/u.test(request.env?.WEB_MEMORY ?? '')) {
                            return { exitCode: 1, stdout: '', stderr: `invalid size: '${request.env?.WEB_MEMORY}'` };
                        }
                        const web = JSON.parse(asked).services.web;
                        return { exitCode: 0, stdout: JSON.stringify({ services: { web: { environment: {
                            ...web.environment, ...(web.env_file ? { FROM_FILE: 'yes' } : {}) } } } }) };
                    },
                },
                assertCurrent: async () => {},
                onTelemetryProjection: next => { facts.push(...next); },
                model,
                services: ['web'],
                bindRuntimeEnvironment: true,
            });
            await projection.prepare({
                host: { command: '/docker', args: [], prefix: [], cwd: root, env: { PATH: '/usr/bin' } },
                environmentNames: ['GREETING', 'FROM_FILE', 'WEB_PORT', 'WEB_MEMORY'], telemetryEnvironmentNames: [], redaction,
                assertCurrent: async () => {}, retainBytes() {},
                emptyEnvironmentFile: async () => files.emptyEnvironmentFile, emptyValueAlias: async () => 'EMPTY_ALIAS',
                files: async selected => { selectedNames = [...selected]; return files; },
                admitNormalization: async request => ({ command: '/docker', args: request.args, cwd: root,
                    env: request.env, stdin: request.stdin, async release() {} }),
            });
            expect([...facts[0]!.declaredEnvironmentNames!].sort()).toEqual(['FROM_FILE', 'GREETING']);
            expect(selectedNames).toEqual(['GREETING', 'WEB_PORT', 'WEB_MEMORY']);
            const deployed = JSON.parse(await readFile(files.projectionFile, 'utf8')).services.web;
            expect(deployed).toMatchObject({ ports: ['127.0.0.1:${WEB_PORT}:80'], mem_limit: '${WEB_MEMORY}' });
            expect(deployed.environment).toContain('FROM_FILE=${FROM_FILE}');
        } finally {
            redaction.close();
            await rm(root, { recursive: true, force: true });
        }
    });
});
