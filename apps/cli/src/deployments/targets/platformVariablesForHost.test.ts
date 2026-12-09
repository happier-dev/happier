import { describe, expect, it } from 'vitest';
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

        await platformVariables.sync({
            environment: { ok: true, environment: detail.environment, targetLinks: [targetLink] },
            targetLink,
            previousContent,
            content: nextContent,
            linkContent: {
                ...detail.targetLinks[0]!.content!,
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

        expect(syncedInput).toBeDefined();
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
