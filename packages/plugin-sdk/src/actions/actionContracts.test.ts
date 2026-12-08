import { describe, expect, expectTypeOf, it } from 'vitest';
import { definePlugin, type PluginActionDefinition } from '../definePlugin.js';
import {
    defineProtocolLiteral,
    defineProtocolObject,
    defineProtocolString,
    defineProtocolUnion,
} from '../protocol/index.js';
import type {
    JsonValue,
    PluginContributionRef,
    PluginIdentity,
    PluginInvocationContributionIdentity,
} from '../identity.js';
import type { PluginInvocationContext } from '../invocation.js';
import type { PluginApi, PluginClientApi } from '../activation.js';
import type {
    AdmittedTargetedOperationExecutionHandle,
    ActionsService,
    PluginActionResultById,
    PluginActionExecutionV2,
    PluginClientActionContext,
} from './index.js';

const publishInputSchema = defineProtocolObject({
    title: defineProtocolString(),
}, { policy: 'closed' });
const publishResultSchema = defineProtocolObject({
    accepted: defineProtocolUnion([
        defineProtocolLiteral(true),
        defineProtocolLiteral(false),
    ]),
}, { policy: 'closed' });
const archiveInputSchema = defineProtocolObject({
    id: defineProtocolString(),
}, { policy: 'closed' });
const archiveResultSchema = defineProtocolObject({
    archived: defineProtocolUnion([
        defineProtocolLiteral(true),
        defineProtocolLiteral(false),
    ]),
    id: defineProtocolString(),
}, { policy: 'closed' });

const producer = definePlugin({
    id: 'acme.action-contracts',
    version: '1.0.0',
    actions: {
        publish: {
            title: 'Publish',
            execution: { target: 'daemon' },
            surfaces: ['plugin'],
            inputSchema: publishInputSchema,
            resultSchema: publishResultSchema,
            run: async (input) => ({ accepted: input.title.length > 0 }),
        },
        archive: {
            title: 'Archive',
            execution: { target: 'daemon' },
            surfaces: ['plugin'],
            inputSchema: archiveInputSchema,
            resultSchema: archiveResultSchema,
            run: async (input) => ({ archived: input.id.length > 0, id: input.id }),
        },
    },
});

describe('single-declaration Action contracts', () => {
    it.each([
        { authored: ['ui'] as const, expected: ['ui'] },
        { authored: ['ui', 'agent', 'mcp', 'cli'] as const, expected: ['ui', 'agent', 'mcp', 'cli'] },
        { authored: ['agent'] as const, expected: ['agent'] },
        { authored: ['plugin'] as const, expected: ['plugin'] },
    ])('preserves the authored Action surface exposure: $authored', ({ authored, expected }) => {
        const plugin = definePlugin({
            id: 'acme.surface-parity', version: '1.0.0',
            actions: {
                archive: {
                    title: 'Archive', surfaces: authored, placementBindings: [],
                    dangerLevel: 'writesRemote',
                    confirmation: { title: 'Archive', body: 'Archive this record?' },
                    inputSchema: archiveInputSchema, resultSchema: archiveResultSchema,
                    run: async (input) => ({ archived: true, id: input.id }),
                },
            },
        });
        expect(plugin.manifest.contributes.actions?.[0]).toMatchObject({
            surfaces: expected, dangerLevel: 'writesRemote',
            confirmation: { title: 'Archive', body: 'Archive this record?' },
        });
    });
    it('projects authored Session target metadata through the canonical manifest declaration', () => {
        const plugin = definePlugin({
            id: 'acme.session-target', version: '1.0.0',
            actions: {
                inspect: {
                    title: 'Inspect Sessions', surfaces: ['agent'],
                    sessionTarget: { field: 'sessionId', cardinality: 'many' },
                    inputSchema: defineProtocolObject({ sessionId: defineProtocolString() }, { policy: 'closed' }),
                    run: async () => null,
                },
            },
        });
        expect(plugin.manifest.contributes?.actions?.[0]).toMatchObject({
            sessionTarget: { field: 'sessionId', cardinality: 'many' },
        });
    });
    it('keeps admitted targeted-operation handles structurally compatible across SDK copies', () => {
        type Input = Readonly<{ id: string }>;
        type Result = Readonly<{ accepted: true }>;
        type LocalHandle = AdmittedTargetedOperationExecutionHandle<Input, Result, 'inspect'>;
        type IndependentSdkCopy = Readonly<{
            typeProjection: Readonly<{ input: Input; result: Result }> | undefined;
            identity: LocalHandle['identity'];
        }>;

        if (false) {
            const local = null as unknown as LocalHandle;
            const independent = null as unknown as IndependentSdkCopy;
            const acceptsIndependentCopy: LocalHandle = independent;
            const acceptsLocalCopy: IndependentSdkCopy = local;
            void acceptsIndependentCopy;
            void acceptsLocalCopy;
        }

        expect(true).toBe(true);
    });

    it('requires one closed author execution target with an artifact and named export', () => {
        if (false) {
            const daemonExecution: PluginActionExecutionV2 = { target: 'daemon' };
            const clientExecution: PluginActionExecutionV2 = {
                target: 'client',
                client: {
                    artifactId: 'action-client',
                    exportName: 'runAction',
                },
                platforms: ['web'],
            };
            const missingArtifactClientExecution: PluginActionExecutionV2 = {
                target: 'client',
                // @ts-expect-error Client Action execution requires an Artifact id.
                client: {
                    exportName: 'runAction',
                },
                platforms: ['web'],
            };
            void daemonExecution;
            void clientExecution;
            void missingArtifactClientExecution;

            // A root handler selects the daemon target; `execution` may be omitted.
            definePlugin({
                id: 'acme.action-target-inferred',
                version: '1.0.0',
                actions: {
                    inferredTarget: {
                        title: 'Inferred target',
                        run: async () => null,
                    },
                },
            });

            const invalidClientAction: PluginActionDefinition<{
                title: 'Open details';
                execution: {
                    target: 'client';
                    client: {
                        artifactId: 'action-client';
                        exportName: 'activate';
                    };
                    platforms: readonly ['web'];
                };
                surfaces: readonly ['ui'];
            }> = {
                title: 'Open details',
                execution: {
                    target: 'client',
                    client: {
                        artifactId: 'action-client',
                        exportName: 'activate',
                    },
                    platforms: ['web'],
                },
                surfaces: ['ui'],
                // @ts-expect-error Client Action handlers belong only to the client artifact activation.
                run: async () => null,
            };
            void invalidClientAction;
        }

        const daemonExecution = { target: 'daemon' } satisfies PluginActionExecutionV2;
        expectTypeOf(daemonExecution).toMatchTypeOf<PluginActionExecutionV2>();
    });

    it('selects a client-safe handler context from the declared execution target', () => {
        if (false) {
            const clientApi = {} as PluginClientApi;
            clientApi.actions.register('openDetails', async (_input, context) => {
                const clientContext: PluginClientActionContext = context;
                const plugin: PluginIdentity = context.plugin;
                const contribution: PluginInvocationContributionIdentity = context.contribution;
                void context.signal;
                void context.invocationSurface;
                void context.currentUiContext;
                void context.ephemeralSharedScope;
                await context.ui.executeAction('openDetails');
                const erased = await context.ui.executeAction('account.plugins.data.erase', {
                    pluginId: 'acme.action-contracts',
                });
                expectTypeOf(erased).toEqualTypeOf<PluginActionResultById['account.plugins.data.erase']>();
                // @ts-expect-error The input cannot widen this known Action reference to the JSON fallback.
                await context.ui.executeAction('account.plugins.data.erase', { machineId: 'machine' });
                const secretRequest = { purpose: 'Read an authorized value', delivery: { kind: 'session_commands', variable: 'API_TOKEN' } } as const;
                await context.ui.executeAction('secrets.request', secretRequest);
                // @ts-expect-error The confidential continuation alone carries the answer.
                await context.ui.executeAction('secrets.request', { ...secretRequest, value: 'public-input-canary' });
                // @ts-expect-error A known Action retains its exact non-nullable result.
                const nullableErased: typeof erased = null;
                void nullableErased;
                await context.ui.openSurface('details');
                // @ts-expect-error Client Action handlers never receive daemon services.
                void context.services;
                void clientContext;
                void plugin;
                void contribution;
                return null;
            });

            // @ts-expect-error Client activation does not expose daemon Agent registration.
            void clientApi.agents;
            // @ts-expect-error Client activation does not expose daemon Hook registration.
            void clientApi.hooks;

            const daemonApi = {} as PluginApi;
            daemonApi.actions.register('daemonAction', async (_input, context) => {
                const daemonContext: PluginInvocationContext = context;
                void daemonContext.services;
                return null;
            });
        }

        expect(true).toBe(true);
    });

    it('derives frozen qualified refs from the one definePlugin declaration', () => {
        expect(producer.actionContracts).toEqual({
            publish: { pluginId: 'acme.action-contracts', localId: 'publish' },
            archive: { pluginId: 'acme.action-contracts', localId: 'archive' },
        });
        expect(Object.isFrozen(producer.actionContracts)).toBe(true);
        expect(Object.isFrozen(producer.actionContracts.publish)).toBe(true);
        expect(Object.isFrozen(producer.actionContracts.archive)).toBe(true);
        expect(Object.keys(producer.actionContracts)).toEqual(['publish', 'archive']);
    });

    it('keeps runtime Action refs structural while preserving declaration-only input and result inference', () => {
        const contract = producer.actionContracts.publish;
        type IndependentSdkCopy = Readonly<{
            pluginId: 'acme.action-contracts';
            localId: 'publish';
            typeProjection: Readonly<{
                input: Readonly<{ title: string }>;
                result: Readonly<{ accepted: boolean }>;
            }> | undefined;
        }>;
        expectTypeOf<typeof contract>().toMatchTypeOf<Readonly<{
            pluginId: 'acme.action-contracts';
            localId: 'publish';
            typeProjection: Readonly<{
                input: Readonly<{ title: string }>;
                result: Readonly<{ accepted: boolean }>;
            }> | undefined;
        }>>();

        if (false) {
            const independent = null as unknown as IndependentSdkCopy;
            const acceptsIndependentCopy: typeof contract = independent;
            const acceptsLocalCopy: IndependentSdkCopy = contract;
            const actions = {} as ActionsService;
            const result = actions.execute(contract, { title: 'Release' });
            expectTypeOf(result).toEqualTypeOf<Promise<Readonly<{ accepted: boolean }>>>();
            const resultWithOrigin = actions.executeWithExecutionOrigin(contract, { title: 'Release' });
            expectTypeOf<Awaited<typeof resultWithOrigin>['result']>()
                .toEqualTypeOf<Readonly<{ accepted: boolean }>>();
            // @ts-expect-error The contract's declaration requires a title string.
            void actions.execute(contract, { id: 'release-1' });
            const raw: PluginContributionRef = {
                pluginId: 'acme.action-contracts',
                localId: 'publish',
            };
            const dynamicResult: Promise<JsonValue | void> = actions.execute(raw, { title: 'Release' });
            void dynamicResult;

            const archiveResult = actions.execute(producer.actionContracts.archive, { id: 'release-1' });
            expectTypeOf(archiveResult).toEqualTypeOf<Promise<Readonly<{
                archived: boolean;
                id: string;
            }>>>();
            void acceptsIndependentCopy;
            void acceptsLocalCopy;
        }
    });

    it('keeps admitted targeted operations on their opaque dedicated execution path', () => {
        if (false) {
            const operation = {} as AdmittedTargetedOperationExecutionHandle<
                { title: string },
                { accepted: boolean },
                'publish'
            >;
            const actions = {} as ActionsService;
            const result = actions.executeAdmittedTargetedOperation(operation, { title: 'Release' });
            expectTypeOf(result).toEqualTypeOf<Promise<{ accepted: boolean }>>();
            const resultWithOrigin = actions.executeAdmittedTargetedOperationWithExecutionOrigin(
                operation,
                { title: 'Release' },
            );
            expectTypeOf<Awaited<typeof resultWithOrigin>['result']>()
                .toEqualTypeOf<{ accepted: boolean }>();
            expectTypeOf<typeof operation.identity.role>().toEqualTypeOf<'publish'>();

            const reconstructedOperation = { identity: operation.identity };
            /* @sdk-negative-type-case:src-actions-actionContracts-test-ts-reconstructed:QSBkZXNjcmlwdGl2ZSBpZGVudGl0eSBjYW5ub3QgcmVjb25zdHJ1Y3QgYW4gYWRtaXR0ZWQgZXhlY3V0aW9uIGhhbmRsZS4:dm9pZCBhY3Rpb25zLmV4ZWN1dGVBZG1pdHRlZFRhcmdldGVkT3BlcmF0aW9uKHJlY29uc3RydWN0ZWRPcGVyYXRpb24sIHsgdGl0bGU6ICdSZWxlYXNlJyB9KTs */
            void undefined; /* @sdk-negative-type-case-end */

            /* @sdk-negative-type-case:src-actions-actionContracts-test-ts-generic:QW4gYWRtaXR0ZWQgb3BlcmF0aW9uIGNhbm5vdCBleGVjdXRlIHRocm91Z2ggdGhlIGdlbmVyaWMgQWN0aW9uIHBhdGgu:dm9pZCBhY3Rpb25zLmV4ZWN1dGUob3BlcmF0aW9uLCB7IHRpdGxlOiAnUmVsZWFzZScgfSk7 */
            void undefined; /* @sdk-negative-type-case-end */
            /* @sdk-negative-type-case:src-actions-actionContracts-test-ts-origin:QW4gYWRtaXR0ZWQgb3BlcmF0aW9uIGNhbm5vdCByZXF1ZXN0IGdlbmVyaWMgQWN0aW9uIG9yaWdpbiBjYXB0dXJlLg:dm9pZCBhY3Rpb25zLmV4ZWN1dGVXaXRoRXhlY3V0aW9uT3JpZ2luKG9wZXJhdGlvbiwgeyB0aXRsZTogJ1JlbGVhc2UnIH0pOw */
            void undefined; /* @sdk-negative-type-case-end */
        }
    });
});
