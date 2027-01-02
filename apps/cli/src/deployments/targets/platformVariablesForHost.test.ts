import { describe, expect, it } from 'vitest';
import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { ActionExecutorContext } from '@happier-dev/protocol';
import { createDeploymentVariableBindingV1 } from '@happier-dev/deployment-protocol/testing/v1';
import { DeploymentEnvironmentContentV1Schema } from '@happier-dev/deployments/contracts/v1';
import { TELEMETRY_EXPORT_ENVIRONMENT_KEYS_V1 } from '@happier-dev/deployments/telemetry';
import { createDeploymentTargetRoleAdmissionFixture } from './deploymentTargetRoleAdmission.testkit';
import { createPlatformVariablesForHost } from './platformVariablesForHost';

describe('createPlatformVariablesForHost ownCollector sampler preservation', () => {
    it('suppresses telemetry collector export keys under ownCollector while preserving independent sampler keys', async () => {
        const fixture = createDeploymentTargetRoleAdmissionFixture('variables.sync');
        const detail = fixture.state.environment;
        const targetLink = detail.targetLinks[0]!.targetLink;
        targetLink.targetKind = 'vercel';
        detail.environment.runtimeTargetLinkId = targetLink.id;

        const previousContent = DeploymentEnvironmentContentV1Schema.parse({
            ...detail.content,
            bindings: [
                {
                    ...createDeploymentVariableBindingV1({
                        phase: 'runtime',
                        name: 'OTEL_SERVICE_NAME',
                        source: { kind: 'value', value: 'old-service' },
                    }),
                    managedBy: 'telemetry',
                },
            ],
        });

        const nextContent = DeploymentEnvironmentContentV1Schema.parse({
            ...detail.content,
            bindings: [
                createDeploymentVariableBindingV1({
                    phase: 'build',
                    name: 'MODE',
                    source: { kind: 'value', value: 'release' },
                }),
                {
                    ...createDeploymentVariableBindingV1({
                        phase: 'runtime',
                        name: 'OTEL_EXPORTER_OTLP_ENDPOINT',
                        source: { kind: 'value', value: 'https://collector.example.test/' },
                    }),
                    managedBy: 'telemetry',
                },
                {
                    ...createDeploymentVariableBindingV1({
                        phase: 'runtime',
                        name: 'OTEL_EXPORTER_OTLP_PROTOCOL',
                        source: { kind: 'value', value: 'http/protobuf' },
                    }),
                    managedBy: 'telemetry',
                },
                {
                    ...createDeploymentVariableBindingV1({
                        phase: 'runtime',
                        name: 'OTEL_EXPORTER_OTLP_HEADERS',
                        source: { kind: 'secret', ref: 'happier:shared-secret:v1:telemetry', resourceRevision: 1 },
                    }),
                    managedBy: 'telemetry',
                    valueFormat: 'otelAuthorizationHeader',
                },
                {
                    ...createDeploymentVariableBindingV1({
                        phase: 'runtime',
                        name: 'OTEL_SERVICE_NAME',
                        source: { kind: 'value', value: 'Project/Prod' },
                    }),
                    managedBy: 'telemetry',
                },
                {
                    ...createDeploymentVariableBindingV1({
                        phase: 'runtime',
                        name: 'OTEL_RESOURCE_ATTRIBUTES',
                        source: { kind: 'value', value: 'deployment.environment.name=Prod' },
                    }),
                    managedBy: 'telemetry',
                },
                {
                    ...createDeploymentVariableBindingV1({
                        phase: 'runtime',
                        name: 'OTEL_METRICS_EXPORTER',
                        source: { kind: 'value', value: 'otlp' },
                    }),
                    managedBy: 'telemetry',
                },
                {
                    ...createDeploymentVariableBindingV1({
                        phase: 'runtime',
                        name: 'OTEL_TRACES_SAMPLER',
                        source: { kind: 'value', value: 'parentbased_traceidratio' },
                    }),
                    managedBy: 'telemetry',
                },
                {
                    ...createDeploymentVariableBindingV1({
                        phase: 'runtime',
                        name: 'OTEL_TRACES_SAMPLER_ARG',
                        source: { kind: 'value', value: '0.25' },
                    }),
                    managedBy: 'telemetry',
                },
            ],
        });

        let syncedInput: Record<string, unknown> | undefined;
        const platformVariables = createPlatformVariablesForHost({
            withTargetRole: async (_selector, _env, _role, run) => run({
                action: { pluginId: fixture.request.pluginId, localId: fixture.request.localId },
                common: fixture.input,
                admit: async () => {},
            } as never),
            readEnvironment: async () => detail,
        });

        const context = {
            hostReviewedChild: {
                invoke: async (request: { input: Record<string, unknown> }) => {
                    syncedInput = request.input;
                    return {
                        ok: true,
                        result: {
                            v: 1,
                            owned: [],
                            variables: [],
                            failures: [],
                        },
                    };
                },
            },
        } as unknown as ActionExecutorContext;

        const newerLink = { ...detail.targetLinks[0]!.content!, futureTargetLinkField: { generation: 1 } };
        const synced = await platformVariables.sync({
            environment: { ok: true, environment: detail.environment, targetLinks: [targetLink] },
            targetLink,
            previousContent,
            content: nextContent,
            linkContent: {
                ...newerLink,
                ownedVariables: [{ key: 'OTEL_SERVICE_NAME', providerId: 'env_otel_service_name', desiredRevision: 1 }],
            },
            input: {
                serverId: 'home',
                environmentId: detail.environment.id,
                expectedRevision: 1,
                set: [],
                remove: [],
                providerVariables: {
                    keepTheirs: ['OTEL_EXPORTER_OTLP_ENDPOINT'],
                    useOurs: [],
                },
            },
            context,
        });

        expect(synced.linkContent).toMatchObject({ futureTargetLinkField: newerLink.futureTargetLinkField });
        expect(syncedInput).toBeDefined();
        expect(syncedInput).not.toHaveProperty('futureTargetLinkField');
        const setNames = (syncedInput!.set as { name: string }[]).map(binding => binding.name);
        expect(setNames).toEqual(['MODE', 'OTEL_TRACES_SAMPLER', 'OTEL_TRACES_SAMPLER_ARG']);
        for (const exportKey of TELEMETRY_EXPORT_ENVIRONMENT_KEYS_V1) {
            expect(setNames).not.toContain(exportKey);
        }
        expect(syncedInput!.remove).toEqual(['OTEL_SERVICE_NAME']);
        const keepTheirs = syncedInput!.keepTheirs as string[];
        expect(keepTheirs).toContain('OTEL_EXPORTER_OTLP_ENDPOINT');
        expect(keepTheirs).toContain('OTEL_EXPORTER_OTLP_HEADERS');
        expect(keepTheirs).not.toContain('OTEL_SERVICE_NAME');
        expect(keepTheirs).not.toContain('OTEL_TRACES_SAMPLER');
        expect(keepTheirs).not.toContain('OTEL_TRACES_SAMPLER_ARG');
    });
});

describe('createPlatformVariablesForHost prepareRead telemetry destinations', () => {
    it('forwards ownedTelemetryDestinations on variables.read and returns live telemetryDestinations when present', async () => {
        const fixture = createDeploymentTargetRoleAdmissionFixture('variables.read');
        const detail = fixture.state.environment;
        detail.environment = JSON.parse(JSON.stringify(detail.environment));
        const targetLink = detail.targetLinks[0]!.targetLink;
        targetLink.targetKind = 'cloudflare-workers';
        const ownedDestinations = [
            { type: 'traces' as const, slug: 'trace-owned' },
            { type: 'logs' as const, slug: 'logs-owned' },
        ];
        detail.targetLinks[0]!.content!.ownedTelemetryDestinations = ownedDestinations;

        let admittedInput: Record<string, unknown> | undefined;
        let invokedInput: Record<string, unknown> | undefined;
        const platformVariables = createPlatformVariablesForHost({
            withTargetRole: async (_selector, _env, _role, run) => run({
                action: { pluginId: fixture.request.pluginId, localId: fixture.request.localId },
                common: fixture.input,
                admit: async (input: Record<string, unknown>) => { admittedInput = input; },
            } as never),
            readEnvironment: async () => detail,
        });

        const prepared = await platformVariables.prepareRead({
            input: { serverId: 'home', environmentId: detail.environment.id, targetLinkId: targetLink.id, variables: true },
            context: fixture.request.context,
        });
        expect(prepared).not.toBeNull();
        expect(admittedInput?.ownedTelemetryDestinations).toEqual(ownedDestinations);

        const configured = [
            { type: 'traces' as const, slug: 'trace-owned', name: 'happier-link-traces-11111111-1111-4111-8111-111111111111' },
            { type: 'logs' as const, slug: 'logs-owned', name: 'happier-link-logs-22222222-2222-4222-8222-222222222222' },
        ];
        const execution = await prepared!.executeAdmittedAction({
            context: {
                hostReviewedChild: {
                    invoke: async (request: { input: Record<string, unknown> }) => {
                        invokedInput = request.input;
                        return { ok: true, result: { v: 1, variables: [], telemetryDestinations: configured } };
                    },
                },
            } as unknown as ActionExecutorContext,
        });
        expect(invokedInput?.ownedTelemetryDestinations).toEqual(ownedDestinations);
        expect(execution).toMatchObject({
            ok: true,
            result: {
                ok: true,
                providerVariables: {
                    v: 1,
                    variables: [],
                    telemetryDestinations: configured,
                },
            },
        });
    });

    it('omits ownedTelemetryDestinations from variables.read when the target link has none', async () => {
        const fixture = createDeploymentTargetRoleAdmissionFixture('variables.read');
        const detail = fixture.state.environment;
        detail.environment = JSON.parse(JSON.stringify(detail.environment));
        const targetLink = detail.targetLinks[0]!.targetLink;
        delete detail.targetLinks[0]!.content!.ownedTelemetryDestinations;

        let admittedInput: Record<string, unknown> | undefined;
        const platformVariables = createPlatformVariablesForHost({
            withTargetRole: async (_selector, _env, _role, run) => run({
                action: { pluginId: fixture.request.pluginId, localId: fixture.request.localId },
                common: fixture.input,
                admit: async (input: Record<string, unknown>) => { admittedInput = input; },
            } as never),
            readEnvironment: async () => detail,
        });

        const prepared = await platformVariables.prepareRead({
            input: { serverId: 'home', environmentId: detail.environment.id, targetLinkId: targetLink.id, variables: true },
            context: fixture.request.context,
        });
        expect(prepared).not.toBeNull();
        expect('ownedTelemetryDestinations' in (admittedInput ?? {})).toBe(false);
    });
});

it.each([
    { targetKind: 'vercel', errorCode: 'secret_missing', details: { key: 'OTEL_EXPORTER_OTLP_HEADERS' } },
    { targetKind: 'cloudflare-workers', errorCode: 'secret_missing', details: { key: 'OTEL_EXPORTER_OTLP_HEADERS' } },
    { targetKind: 'cloudflare-workers', errorCode: 'action_forbidden', details: { requiredFact: 'action_access' } },
] as const)('preserves $errorCode before invoking $targetKind collector sync', async ({ targetKind, errorCode, details }) => {
    const fixture = createDeploymentTargetRoleAdmissionFixture('variables.sync');
    const detail = fixture.state.environment;
    const targetLink = { ...detail.targetLinks[0]!.targetLink, targetKind };
    const content = DeploymentEnvironmentContentV1Schema.parse({ ...detail.content, bindings: [
        { ...createDeploymentVariableBindingV1({ phase: 'runtime', name: 'OTEL_EXPORTER_OTLP_ENDPOINT',
            source: { kind: 'value', value: 'https://collector.example.test/' } }), managedBy: 'telemetry' },
        { ...createDeploymentVariableBindingV1({ phase: 'runtime', name: 'OTEL_EXPORTER_OTLP_HEADERS',
            source: { kind: 'secret', ref: 'happier:shared-secret:v1:telemetry', resourceRevision: 7 } }),
            managedBy: 'telemetry', valueFormat: 'otelAuthorizationHeader' },
    ] });
    const platform = createPlatformVariablesForHost({ readEnvironment: async () => detail,
        withTargetRole: async (_selector, _environment, _role, run) => run({ common: fixture.input,
            action: { pluginId: fixture.request.pluginId, localId: fixture.request.localId }, admit: async () => {} } as never) });
    const calls: string[] = [];
    const context = { hostReviewedChild: { invoke: async () => {
        calls.push('provider');
        throw new Error('Provider child must stay untouched on a custody refusal');
    } } } as unknown as ActionExecutorContext;
    await expect(platform.sync({ context, environment: { ok: true, environment: detail.environment, targetLinks: [targetLink] },
        targetLink, previousContent: detail.content, content, linkContent: detail.targetLinks[0]!.content!,
        input: { serverId: 'home', environmentId: detail.environment.id, expectedRevision: detail.environment.revision,
            telemetryMachineId: 'collector', set: [], remove: [] },
        async acknowledgeTelemetryBearer(reference) {
            calls.push(`custody:${reference.resourceRevision}`);
            throw createActionExecuteFailureError({ ok: false, errorCode, error: errorCode, effectAttempted: false,
                ...(errorCode === 'action_forbidden' ? { details } : {}) });
        },
    })).rejects.toMatchObject({ errorCode, effectAttempted: false, details });
    expect(calls).toEqual(['custody:7']);
});
