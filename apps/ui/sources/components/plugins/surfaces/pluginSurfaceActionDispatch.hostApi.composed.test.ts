import {
    CALLER_PLUGIN_ID,
    CLIENT_ACTION_ARTIFACT_GRAPH,
    CLIENT_ACTION_ORIGIN,
    COMPOSED_HOST_ORIGIN,
    COMPOSED_IDENTITY,
    COMPOSED_SURFACE,
    COMPOSED_TARGETED_CONTRIBUTIONS,
    COMPOSED_TARGETED_OPERATION,
    HOST_ACTION_ID,
    TARGET_SOURCE_CUSTODY,
    accountBrowserRelay,
    answerActionSchemasRead,
    answerDiscussionThreadForTests,
    clearPluginAccountAvailabilityProjection,
    clientAccountLifetime,
    clientActionExecutionOrigin,
    clientActionSchemasByQualifiedId,
    composedRealmHref,
    createAccountTokenForTests,
    createActionExecutorBoundaryFixture,
    createBoundPluginSurfaceController,
    createCanonicalPluginReactNativeHostApiAdapter,
    createClientActionActivation,
    createHomeGovernanceHarness,
    createPluginHostedWebHostApiBridgeHandler,
    createPluginSurfaceActionHostApi,
    createPluginSurfaceContextFixture,
    daemonRpc,
    dispatchPluginSurfaceAction,
    getMachineContributionRegistryProjectionRevision,
    getStorage,
    installHomeGovernanceBoundaries,
    machinePluginStructuredMessageActionExecute,
    mountedCallerBinding,
    nestedActionConfirmation,
    network,
    physicalHostApiCarrier,
    publishManageMachine,
    readPluginAccountAvailability,
    replacePluginAccountAvailabilityProjection,
    resolveDaemonTargetAction,
    resolveExactClientAction,
    resolveReasonCopy,
    resolveServerProfileScopeIdForIdentifier,
    rpcHomes,
    settleComposed,
    surfaceContext,
} from '@/dev/testkit/fixtures/pluginSurfaceActionDispatch';
import type { ComposedSettlement } from '@/dev/testkit/fixtures/pluginSurfaceActionDispatch';

import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { PluginActionContributionV2Schema } from '@happier-dev/protocol/plugins/actions/v2';
import { prepareCanvasDiscussionMutationV1 } from '@happier-dev/protocol/artifacts/artifactCollaborationActionsV1';
import {
    afterAll,
    beforeAll,
    describe,
    expect,
    it,
    onTestFinished,
    vi,
} from 'vitest';
import { act } from 'react-test-renderer';
import * as React from 'react';
import { renderHook } from '@/dev/testkit';
import { serveItemShareRecord } from '@/dev/testkit/harness/itemShareRecordHome';
import { createPluginUiHostApiClient } from '@happier-dev/plugin-sdk/ui/client';
import { PluginError, definePlugin } from '@happier-dev/plugin-sdk';
import { ingestPluginManifestV2 } from '@happier-dev/protocol/plugins/manifest';
import { PLUGIN_ACTION_CURRENT_INTENT_REJECTED_CODE } from '@happier-dev/protocol/plugins/actions/invocation';
import type { PluginUiHostApi, SurfaceContext } from '@happier-dev/plugin-sdk/ui';
import {
    buildQualifiedPluginContributionKey} from '@happier-dev/protocol/plugins/contribution-key';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { ApprovalRequestV2Schema } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import {
    DaemonPluginStructuredMessageActionExecuteRequestSchema} from '@happier-dev/protocol/plugins/actions/daemonInvocationV1';
import { PluginProjectionV2Schema, PluginProjectedActionV2Schema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import {
    normalizeActionsSettingsV1} from '@happier-dev/protocol/actions/actionSettings';
import { type ActionExecutorContext } from '@happier-dev/protocol/actions/executor/types';
import {
    type PluginContributionIdentityV1} from '@happier-dev/protocol/plugins/contribution-identity';
import type { PluginAccountActionHandler } from '@happier-dev/plugin-sdk/actions';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import {
    PluginUiArtifactsManifestEntryV2Schema,
    PluginHostedWebBridgeEnvelopeV1Schema,
    PluginUiExecuteActionRequestV1Schema,
    PluginUiJsonValueV1Schema,
    PluginUiHostApiRequestEnvelopeV1,
    PluginUiJsonValueV1,
} from '@happier-dev/protocol/plugins/ui';
import { resolveThemeProfile } from '@/theme/profiles/resolveThemeProfile';
import { projectPluginUiTheme } from './pluginUiThemeProjection';
import { createPluginUiProjectedActionResolver, type PluginUiProjectionModel } from '@/sync/domains/plugins/ui/projection';
import type { PluginSurfaceContributedActionTransport, PluginSurfaceHostActionExecute } from './pluginSurfaceActionDispatch';
import { DOC_EDIT_PROPOSAL_HTTP_PATHS_V1, DocCollaborationActionOutputSchemasV1,
    DocEditAcceptTransportInputV1Schema, DocEditDeclineTransportInputV1Schema,
    DocEditDecisionResultV1Schema } from '@happier-dev/protocol/artifacts/artifactCollaborationActionsV1';
import { captureDocPassageV1 } from '@happier-dev/protocol/artifacts/artifactPassageV1';
import { DiscussionReadResultV1Schema } from '@happier-dev/protocol/discussions/actions';
import { externalAuthoringPlugin, readExternalDoc, commentOnExternalDoc, proposeExternalDocEdit,
    requestExternalDocAcceptance, requestExternalDocDecline } from '../../../../../../packages/plugin-ui/fixtures/external-authoring/src/index';
import { createSealingLegacyAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';

const COMPOSED_MOUNTED_BINDING = {
    pluginId: COMPOSED_SURFACE.pluginId,
    contributionLocalId: COMPOSED_SURFACE.contributionId,
    occurrenceId: `${COMPOSED_SURFACE.pluginId}:current`,
    materializationRef: {
        machineId: 'machine-composed',
        materializationId: 'materialization-composed-current',
        pluginId: COMPOSED_SURFACE.pluginId,
    },
} as const;

/**
 * The canonical surface snapshot the mount projects. Its `theme` comes from the
 * canonical projection owner rather than a literal, so this suite cannot pass
 * against a hand-built neighbour envelope that the real host would never emit.
 */
const COMPOSED_CANONICAL_SURFACE: PluginUiJsonValueV1 = {
    // The public SDK sees the canonical destination-or-embedded mount union;
    // the bridge address below remains the host-private request classification.
    mount: {
        kind: 'destination',
        destination: { pluginId: CALLER_PLUGIN_ID, localId: COMPOSED_SURFACE.contributionId },
        container: 'appPage',
    },
    target: { kind: 'app' },
    accountEncryptionMode: 'plain',
    platform: 'web',
    locale: 'en',
    direction: 'ltr',
    colorScheme: 'light',
    contrast: 'normal',
    textScale: 1,
    reducedMotion: false,
    screenReaderEnabled: false,
    safeAreaInsets: { top: 0, right: 0, bottom: 0, left: 0 },
    theme: PluginUiJsonValueV1Schema.parse(projectPluginUiTheme(
        resolveThemeProfile({ mode: 'light', profile: null }),
    )),
    translations: {},
    targetedContributions: COMPOSED_TARGETED_CONTRIBUTIONS,
};

describe('composed public SDK client to canonical plugin-surface dispatcher', () => {
    const executeHostAction = vi.fn<PluginSurfaceHostActionExecute>(async () => ({
        ok: true as const,
        result: { plugins: [] },
    }));
    const contributedActionExecute = vi.fn<PluginSurfaceContributedActionTransport>(async () => ({
        supported: true as const,
        result: { ok: true as const, result: { refreshed: true } },
    }));
    const previousGlobals = {
        window: Reflect.get(globalThis, 'window'),
        location: Reflect.get(globalThis, 'location'),
        parent: Reflect.get(globalThis, 'parent'),
        addEventListener: Reflect.get(globalThis, 'addEventListener'),
        removeEventListener: Reflect.get(globalThis, 'removeEventListener'),
    };
    let client: PluginUiHostApi;
    let bridge: ReturnType<typeof createPluginHostedWebHostApiBridgeHandler>;
    const emittedExecuteActionPayloads: PluginUiJsonValueV1[] = [];
    const emittedTargetedOperations: unknown[] = [];

    beforeAll(async () => {
        const listeners = new Set<(event: unknown) => void>();
        const deliverFromHost = (message: unknown): void => {
            // Browser `postMessage` does not re-enter the guest while it is
            // sending `ready`; preserve that ordering so bootstrap can clear
            // the client timeout that is armed immediately afterwards.
            queueMicrotask(() => {
                for (const listener of [...listeners]) {
                    listener({ data: message, origin: COMPOSED_HOST_ORIGIN, source: parent });
                }
            });
        };
        const parent = {
            postMessage(message: unknown, targetOrigin: string): void {
                // Match the browser boundary: an incorrectly addressed guest
                // message never reaches the host bridge.
                if (targetOrigin !== COMPOSED_HOST_ORIGIN) return;
                const envelope = PluginHostedWebBridgeEnvelopeV1Schema.safeParse(message);
                if (!envelope.success) return;
                void Promise.resolve(bridge(envelope.data)).then((response) => {
                    deliverFromHost(response);
                });
            },
        };
        const hostApi = createPluginSurfaceActionHostApi({
            surfaceContext: COMPOSED_SURFACE,
            callerSourceCustody: TARGET_SOURCE_CUSTODY,
            targetSourceCustody: TARGET_SOURCE_CUSTODY,
            callerBinding: COMPOSED_MOUNTED_BINDING,
            hostAction: { execute: executeHostAction, context: { serverId: 'server-composed' } },
            contributedAction: {
                machineId: 'machine-composed',
                serverId: 'server-composed',
                execute: contributedActionExecute,
            },
            selectActionInput: async (request): Promise<PluginUiJsonValueV1> => {
                const operation = (request.payload as { operation?: unknown } | undefined)?.operation;
                if (JSON.stringify(operation) !== JSON.stringify(COMPOSED_TARGETED_OPERATION)) {
                    return { code: 'invalid_payload', diagnostics: ['targeted_operation_missing'] };
                }
                return {
                    kind: 'submitted',
                    action: COMPOSED_TARGETED_OPERATION.action,
                    input: { repository: 'happier-dev/happier' },
                    selection: {
                        target: {
                            pluginId: COMPOSED_TARGETED_CONTRIBUTIONS.target.pluginId,
                            sourceCustody: COMPOSED_TARGETED_CONTRIBUTIONS.target.sourceCustody,
                        },
                        point: COMPOSED_TARGETED_OPERATION.point,
                        contributor: {
                            pluginId: COMPOSED_TARGETED_OPERATION.contributor.pluginId,
                            contributionId: COMPOSED_TARGETED_OPERATION.contributor.contributionId,
                            sourceCustody: COMPOSED_TARGETED_OPERATION.contributor.sourceCustody,
                        },
                    },
                    connectedAccount: { kind: 'none' },
                    presentation: {
                        connectedAccountLabel: null,
                        machineDisplayName: 'Development Mac',
                    },
                };
            },
        });
        bridge = createPluginHostedWebHostApiBridgeHandler({
            surface: COMPOSED_SURFACE,
            requestIdPrefix: 'composed',
            identity: COMPOSED_IDENTITY,
            handleRequest: async (request, options) => {
                if (request.method === 'executeAction' && request.payload !== undefined) {
                    emittedExecuteActionPayloads.push(request.payload);
                    emittedTargetedOperations.push(options?.targetedOperation);
                }
                return await hostApi.handleRequest(request, options);
            },
            canonicalHostApi: {
                identity: COMPOSED_IDENTITY,
                surface: COMPOSED_CANONICAL_SURFACE,
                methods: ['context', 'executeAction', 'selectActionInput'],
            },
            // The real frame adapter owns a distinct host->frame delivery
            // channel. `ready` is acknowledged on the request path, but only
            // this channel carries the post-ready bootstrap.
            postToFrame: deliverFromHost,
            bootstrap: {
                frameOrigin: new URL(composedRealmHref()).origin,
            },
        });

        // The plugin realm: the SDK's own hosted-web bootstrap installs the real
        // transport from these host-issued query parameters, so the wire and
        // bridge envelopes the client sends are production-built, not fixtures.
        Reflect.set(globalThis, 'location', { href: composedRealmHref() });
        Reflect.set(globalThis, 'parent', parent);
        Reflect.set(globalThis, 'addEventListener', (_type: string, listener: (event: unknown) => void): void => {
            listeners.add(listener);
        });
        Reflect.set(globalThis, 'removeEventListener', (_type: string, listener: (event: unknown) => void): void => {
            listeners.delete(listener);
        });
        Reflect.set(globalThis, 'window', globalThis);

        client = await createPluginUiHostApiClient();
    });

    afterAll(async () => {
        bridge?.dispose();
        // Disposal sends the real terminal host message on the simulated
        // browser task queue. Keep the realm boundary installed until that
        // message releases the SDK listener, just as a browser realm remains
        // alive while its frame is being torn down.
        await new Promise<void>((resolve) => queueMicrotask(resolve));
        for (const [key, value] of Object.entries(previousGlobals)) {
            if (value === undefined) Reflect.deleteProperty(globalThis, key);
            else Reflect.set(globalThis, key, value);
        }
    });

    it('carries a plugin-surfaced ActionSpec from the public client to the canonical executor', async () => {
        executeHostAction.mockClear();
        emittedExecuteActionPayloads.length = 0;

        await expect(client.executeAction(HOST_ACTION_ID, { pluginId: CALLER_PLUGIN_ID }))
            .resolves.toEqual({ plugins: [] });

        expect(emittedExecuteActionPayloads).toEqual([{
            action: HOST_ACTION_ID,
            input: { pluginId: CALLER_PLUGIN_ID },
        }]);
        expect(PluginUiExecuteActionRequestV1Schema.safeParse(
            emittedExecuteActionPayloads[0],
        ).success).toBe(true);
        expect(executeHostAction).toHaveBeenCalledTimes(1);
        expect(executeHostAction).toHaveBeenCalledWith(HOST_ACTION_ID, { pluginId: CALLER_PLUGIN_ID }, {
            actionRequestId: expect.any(String),
            actionCaller: {
                kind: 'plugin',
                pluginId: CALLER_PLUGIN_ID,
                contributionLocalId: COMPOSED_SURFACE.contributionId,
                occurrenceId: COMPOSED_MOUNTED_BINDING.occurrenceId,
                materialization: COMPOSED_MOUNTED_BINDING.materializationRef,
                sourceCustody: TARGET_SOURCE_CUSTODY,
            },
            signal: expect.any(AbortSignal),
            surface: 'plugin',
            authority: 'account_automation',
            serverId: 'server-composed',
            externalActionTarget: { kind: 'machine', machineId: 'machine-composed' },
        });
    });

    it('rejects a malformed structured Action reference before it crosses the hosted transport', async () => {
        executeHostAction.mockClear();
        contributedActionExecute.mockClear();
        emittedExecuteActionPayloads.length = 0;
        // Plugin code crosses a runtime boundary; strict Protocol validation
        // must reject this rather than silently projecting it to two fields.
        const malformedAction = {
            pluginId: CALLER_PLUGIN_ID,
            localId: 'refresh-index',
            unexpected: true,
        };

        await expect(client.executeAction(malformedAction, null)).rejects.toMatchObject({
            code: 'invalid_payload',
        });
        expect(emittedExecuteActionPayloads).toEqual([]);
        expect(executeHostAction).not.toHaveBeenCalled();
        expect(contributedActionExecute).not.toHaveBeenCalled();
    });

    // The public client legitimately encodes a contributed-action reference as
    // `{ pluginId, localId }`. It must reach the contributed-action route, NOT the
    // first-party ActionId executor.
    it('routes a structured plugin reference to the contributed-action front door', async () => {
        executeHostAction.mockClear();
        contributedActionExecute.mockClear();

        await expect(client.executeAction(
            { pluginId: 'acme.reviewer', localId: 'refresh-index' },
            { reason: 'composed-seam' },
        )).resolves.toEqual({ refreshed: true });

        expect(executeHostAction).not.toHaveBeenCalled();
        expect(contributedActionExecute).toHaveBeenCalledWith('machine-composed', {
            serverId: 'server-composed',
            requestId: expect.any(String),
            expectedContributorOccurrenceId: 'occurrence-acme.reviewer',
            qualifiedActionId: 'acme.reviewer/refresh-index',
            isCurrent: expect.any(Function),
            input: { reason: 'composed-seam' },
            executionSurface: 'ui',
            invocation: {
                kind: 'mountedPluginSurface',
                mountedBinding: COMPOSED_MOUNTED_BINDING,
            },
            signal: expect.anything(),
        });
    });

    it('carries a public SDK selected target operation through hosted execution only after host selection', async () => {
        contributedActionExecute.mockClear();
        emittedExecuteActionPayloads.length = 0;
        emittedTargetedOperations.length = 0;

        const selected = await client.selectActionInput({
            operation: COMPOSED_TARGETED_OPERATION,
        });
        expect(selected).toEqual({
            kind: 'submitted',
            action: COMPOSED_TARGETED_OPERATION.action,
            input: { repository: 'happier-dev/happier' },
            selection: {
                target: {
                    pluginId: COMPOSED_TARGETED_CONTRIBUTIONS.target.pluginId,
                    sourceCustody: COMPOSED_TARGETED_CONTRIBUTIONS.target.sourceCustody,
                },
                point: COMPOSED_TARGETED_OPERATION.point,
                contributor: {
                    pluginId: COMPOSED_TARGETED_OPERATION.contributor.pluginId,
                    contributionId: COMPOSED_TARGETED_OPERATION.contributor.contributionId,
                    sourceCustody: COMPOSED_TARGETED_OPERATION.contributor.sourceCustody,
                },
            },
            connectedAccount: { kind: 'none' },
            presentation: {
                connectedAccountLabel: null,
                machineDisplayName: 'Development Mac',
            },
        });
        if (selected.kind !== 'submitted') throw new Error('expected submitted selection');

        await expect(client.executeAction(selected.action, selected.input))
            .resolves.toEqual({ refreshed: true });

        expect(emittedExecuteActionPayloads).toEqual([{
            action: COMPOSED_TARGETED_OPERATION.action,
            input: { repository: 'happier-dev/happier' },
        }]);
        expect(emittedTargetedOperations).toEqual([COMPOSED_TARGETED_OPERATION]);
        expect(contributedActionExecute).toHaveBeenCalledWith('machine-composed', {
            serverId: 'server-composed',
            requestId: expect.any(String),
            expectedContributorOccurrenceId: 'occurrence-acme.reviewer',
            qualifiedActionId: 'acme.reviewer/prepare-v1',
            isCurrent: expect.any(Function),
            input: { repository: 'happier-dev/happier' },
            executionSurface: 'ui',
            invocation: {
                kind: 'mountedPluginSurface',
                mountedBinding: COMPOSED_MOUNTED_BINDING,
            },
            signal: expect.anything(),
        });
    });

    // UI-D26: the `executionSurface: 'ui'` stamp is an invariant of the canonical
    // dispatcher, not an optional field each mounted transport must remember. A
    // request that reaches the daemon front door without it is evaluated on the
    // wrong surface, denying `surfaces:['ui']` actions and admitting agent-only
    // ones. Driving the real public client through the real mounted contract is
    // the only oracle that can observe the omission — a hand-built envelope
    // proves nothing.
    it('stamps the ui execution surface for a caller-local contributed action id', async () => {
        executeHostAction.mockClear();
        contributedActionExecute.mockClear();

        await expect(client.executeAction('refresh-index', { reason: 'local-ref' }))
            .resolves.toEqual({ refreshed: true });

        expect(executeHostAction).not.toHaveBeenCalled();
        expect(contributedActionExecute).toHaveBeenCalledWith('machine-composed', {
            serverId: 'server-composed',
            requestId: expect.any(String),
            expectedContributorOccurrenceId: `occurrence-${CALLER_PLUGIN_ID}`,
            isCurrent: expect.any(Function),
            qualifiedActionId: `${CALLER_PLUGIN_ID}/refresh-index`,
            input: { reason: 'local-ref' },
            executionSurface: 'ui',
            invocation: {
                kind: 'mountedPluginSurface',
                mountedBinding: COMPOSED_MOUNTED_BINDING,
            },
            signal: expect.anything(),
        });
    });

    it('rejects a failed host ActionSpec instead of resolving the failure envelope as a result', async () => {
        executeHostAction.mockClear();
        executeHostAction.mockResolvedValueOnce({
            ok: false as const,
            errorCode: 'plugins_reload_failed',
            error: 'reload failed',
        });

        const settlement = await settleComposed(client.executeAction(HOST_ACTION_ID, {
            pluginId: CALLER_PLUGIN_ID,
        }));

        expect(settlement.settled).toBe('rejected');
        expect(settlement.settled === 'rejected' ? settlement.diagnostics : [])
            .toContain('plugins_reload_failed');
    });

    it('rejects a failed contributed action instead of resolving the failure envelope as a result', async () => {
        const scope = { serverId: 'server-composed', machineId: 'machine-composed' };
        const before = getMachineContributionRegistryProjectionRevision(scope);
        contributedActionExecute.mockClear();
        contributedActionExecute.mockResolvedValueOnce({
            supported: true as const,
            result: { ok: false as const, code: 'plugin_action_surface_unavailable', message: 'Reconnect the integration account before continuing.' },
        });

        const settlement = await settleComposed(client.executeAction('refresh-index', {}));

        expect(settlement.settled).toBe('rejected');
        expect(settlement.settled === 'rejected' ? settlement.diagnostics : [])
            .toContain('plugin_action_surface_unavailable');
        expect(settlement).toMatchObject({ message: 'Reconnect the integration account before continuing.' });
        expect(getMachineContributionRegistryProjectionRevision(scope)).toBe(before);
        await expect(client.executeAction('refresh-index', {})).resolves.toEqual({ refreshed: true });
    });

    it.each(['plugin_generation_stale', 'plugin_occurrence_stale'])('refreshes the superseded projection for %s without exposing daemon diagnostics', async (code) => {
        const scope = { serverId: 'server-composed', machineId: 'machine-composed' };
        const before = getMachineContributionRegistryProjectionRevision(scope);
        contributedActionExecute.mockResolvedValueOnce({
            supported: true as const,
            result: { ok: false as const, code, message: 'Plugin occurrenceId is stale' },
        });
        const settlement = await settleComposed(client.executeAction('refresh-index', {}));
        expect(settlement).toMatchObject({
            settled: 'rejected', code: 'stale_surface',
            message: resolveReasonCopy({ kind: 'pluginRuntime', reasonCode: code }).body,
        });
        expect(settlement.settled === 'rejected' ? settlement.diagnostics : []).toContain(code);
        expect(getMachineContributionRegistryProjectionRevision(scope)).toBeGreaterThan(before);
    });

    it('preserves canonical contributed-action remediation on the generic dispatch outcome', async () => {
        const execute = vi.fn<PluginSurfaceContributedActionTransport>(async () => ({
            supported: true as const,
            result: {
                ok: false as const,
                code: 'channels_connection_required',
                retryable: false,
                remediation: { kind: 'openSettings' as const, path: '/settings/channels' },
            },
        }));

        await expect(dispatchPluginSurfaceAction({
            action: { pluginId: CALLER_PLUGIN_ID, localId: 'refresh-index' },
            contributedAction: {
                machineId: 'machine-1',
                execute,
            },
        })).resolves.toEqual({
            ok: false,
            code: 'channels_connection_required',
            reason: 'channels_connection_required',
            retryable: false,
            remediation: { kind: 'openSettings', path: '/settings/channels' },
        });
    });

    it('rejects an unreachable daemon front door as a typed failure', async () => {
        contributedActionExecute.mockClear();
        contributedActionExecute.mockResolvedValueOnce({
            supported: false as const,
            reason: 'not-supported' as const,
        });

        const settlement = await settleComposed(client.executeAction('refresh-index', {}));

        expect(settlement.settled).toBe('rejected');
        expect(settlement.settled === 'rejected' ? settlement.diagnostics : [])
            .toContain('plugin_ui_action_host_unavailable');
    });
});

/**
 * Composed React Native seam (plan §7 layer 3 / EU-2 gate).
 *
 * The canonical RN adapter is the public `PluginUiHostApi` an author holds
 * inside a React Native surface. Driving it over the real mounted host API
 * proves the same two branches and the same UI-D26 stamp reach the daemon front
 * door from RN, and that a failed dispatch REJECTS on this transport rather than
 * resolving the error envelope as an action result (UI-D08).
 */
describe('composed React Native host API to canonical plugin-surface dispatcher', () => {
    const canonicalSurface = {
        mount: {
            kind: 'embedded',
            role: 'plugin-surface-action-dispatch-test',
            presentation: 'content',
        },
        target: { kind: 'app' as const },
        accountEncryptionMode: 'e2ee' as const,
        theme: projectPluginUiTheme(resolveThemeProfile({ mode: 'light', profile: null })),
        translations: {},
        platform: 'ios' as const,
        locale: 'en',
        direction: 'ltr' as const,
        colorScheme: 'light' as const,
        contrast: 'normal' as const,
        textScale: 1,
        reducedMotion: false,
        screenReaderEnabled: false,
        safeAreaInsets: { top: 0, right: 0, bottom: 0, left: 0 },
        targetedContributions: {
            target: {
                pluginId: CALLER_PLUGIN_ID,
                occurrenceId: 'target-generation-a',
                sourceCustody: TARGET_SOURCE_CUSTODY,
            },
            points: [],
        },
    } as const satisfies SurfaceContext;

    function createReactNativeSurface(input: Readonly<{
        executeHostAction: PluginSurfaceHostActionExecute;
        contributedActionExecute: PluginSurfaceContributedActionTransport;
    }>) {
        const requestSurface = surfaceContext();
        const mountedBinding = {
            pluginId: requestSurface.pluginId,
            contributionLocalId: requestSurface.contributionId,
            occurrenceId: `${requestSurface.pluginId}:current`,
            materializationRef: {
                machineId: 'machine-rn',
                materializationId: 'materialization-rn-current',
                pluginId: requestSurface.pluginId,
            },
        } as const;
        const hostApi = createPluginSurfaceActionHostApi({
            surfaceContext: requestSurface,
            callerBinding: mountedBinding,
            hostAction: { execute: input.executeHostAction, context: { serverId: 'server-rn' } },
            contributedAction: {
                machineId: 'machine-rn',
                serverId: 'server-rn',
                execute: input.contributedActionExecute,
            },
        });
        const requests: PluginUiHostApiRequestEnvelopeV1[] = [];
        const adapter = createCanonicalPluginReactNativeHostApiAdapter({
            surface: canonicalSurface,
            requestSurface,
            requestIdPrefix: 'rn-dispatch',
            handleRequest: (request, options) => {
                requests.push(request);
                return hostApi.handleRequest(request, options);
            },
            installedMethods: hostApi.installedMethods,
        });
        return { ...adapter, requests };
    }

    it('correlates a declaration-free daemon refusal with the Request ID exposed by the native API', async () => {
        let daemonRequest: ReturnType<typeof DaemonPluginStructuredMessageActionExecuteRequestSchema.parse> | undefined;
        // The physical daemon RPC is the boundary; the public adapter, dispatcher and serializer stay real.
        daemonRpc.mockImplementationOnce(async (request: { payload: unknown }) => {
            daemonRequest = DaemonPluginStructuredMessageActionExecuteRequestSchema.parse(request.payload);
            return { ok: false, code: 'plugin_action_current_intent_mismatch' };
        });
        const adapter = createReactNativeSurface({
            executeHostAction: async () => ({ ok: true, result: null }),
            contributedActionExecute: machinePluginStructuredMessageActionExecute,
        });
        try {
            const refusal: unknown = await adapter.api.executeAction('refresh-index', { reason: 'correlation' })
                .catch(error => error);
            expect(refusal).toMatchObject({ details: { requestId: adapter.requests[0]?.requestId },
                diagnostics: [{ code: 'plugin_action_current_intent_mismatch' }] });
            expect(daemonRequest).toMatchObject({ requestId: adapter.requests[0]?.requestId });
        } finally { adapter.dispose(); }
    });

    it('exposes the issued native read identity without changing the domain failure or daemon identity', async () => {
        const failure = { kind: 'unavailable', failure: { class: 'rateLimited', code: 'provider-rate-limited' } };
        let daemonRequestId: string | undefined;
        const adapter = createReactNativeSurface({
            executeHostAction: async () => ({ ok: true, result: null }),
            contributedActionExecute: async (_machineId, request) => {
                daemonRequestId = request.requestId;
                return { supported: true, result: { ok: true, result: failure } };
            },
        });
        const onIssued = vi.fn();
        try {
            await expect(adapter.api.executeAction('refresh-index', {}, { onIssued })).resolves.toEqual(failure);
            expect(onIssued).toHaveBeenCalledWith(adapter.requests[0]?.requestId);
            expect(daemonRequestId).toBe(adapter.requests[0]?.requestId);
        } finally { adapter.dispose(); }
    });

    it('does not issue a diagnostic identity for a locally refused native read', async () => {
        const adapter = createReactNativeSurface({
            executeHostAction: async () => ({ ok: true, result: null }),
            contributedActionExecute: async () => ({ supported: true, result: { ok: true, result: null } }),
        });
        const onIssued = vi.fn();
        const controller = new AbortController();
        controller.abort();
        try {
            await expect(adapter.api.executeAction('refresh-index', {}, { signal: controller.signal, onIssued }))
                .rejects.toMatchObject({ code: 'unavailable', diagnostics: [{ code: 'aborted', severity: 'error' }] });
            expect(onIssued).not.toHaveBeenCalled();
            expect(adapter.requests).toEqual([]);
        } finally { adapter.dispose(); }
    });

    it('carries both branches from the React Native public API with the host stamps intact', async () => {
        const executeHostAction = vi.fn<PluginSurfaceHostActionExecute>(async () => ({ ok: true as const, result: { reloaded: true } }));
        const contributedActionExecute = vi.fn<PluginSurfaceContributedActionTransport>(async () => ({
            supported: true as const,
            result: { ok: true as const, result: { refreshed: true } },
        }));
        const adapter = createReactNativeSurface({
            executeHostAction,
            contributedActionExecute,
        });

        // The advertised set is EU-1's contract (`watchContext` is served locally
        // from the one context snapshot); this lane asserts only that the action
        // method is factually installed by the mount.
        expect(adapter.api.version().methods).toContain('executeAction');

        await expect(adapter.api.executeAction(HOST_ACTION_ID, { pluginId: CALLER_PLUGIN_ID }))
            .resolves.toEqual({ reloaded: true });
        expect(executeHostAction).toHaveBeenCalledWith(HOST_ACTION_ID, { pluginId: CALLER_PLUGIN_ID }, {
            actionRequestId: adapter.requests[0]?.requestId,
            serverId: 'server-rn',
            externalActionTarget: { kind: 'machine', machineId: 'machine-rn' },
            surface: 'plugin',
            authority: 'account_automation',
            actionCaller: {
                kind: 'plugin',
                pluginId: CALLER_PLUGIN_ID,
                contributionLocalId: surfaceContext().contributionId,
                occurrenceId: `${CALLER_PLUGIN_ID}:current`,
                materialization: {
                    machineId: 'machine-rn',
                    materializationId: 'materialization-rn-current',
                    pluginId: CALLER_PLUGIN_ID,
                },
            },
        });

        await expect(adapter.api.executeAction(HOST_ACTION_ID, { pluginId: CALLER_PLUGIN_ID }))
            .resolves.toEqual({ reloaded: true });
        expect(adapter.requests[0]?.requestId).toBeTruthy();
        expect(adapter.requests[1]?.requestId).toBeTruthy();
        expect(adapter.requests[1]?.requestId).not.toBe(adapter.requests[0]?.requestId);
        expect(executeHostAction.mock.calls[1]?.[2]?.actionRequestId).toBe(adapter.requests[1]?.requestId);

        await expect(adapter.api.executeAction('refresh-index', { reason: 'rn' }))
            .resolves.toEqual({ refreshed: true });
        expect(contributedActionExecute).toHaveBeenCalledWith('machine-rn', {
            serverId: 'server-rn',
            requestId: adapter.requests[2]?.requestId,
            isCurrent: expect.any(Function),
            expectedContributorOccurrenceId: `occurrence-${CALLER_PLUGIN_ID}`,
            qualifiedActionId: `${CALLER_PLUGIN_ID}/refresh-index`,
            input: { reason: 'rn' },
            executionSurface: 'ui',
            invocation: {
                kind: 'mountedPluginSurface',
                mountedBinding: {
                    pluginId: CALLER_PLUGIN_ID,
                    contributionLocalId: surfaceContext().contributionId,
                    occurrenceId: `${CALLER_PLUGIN_ID}:current`,
                    materializationRef: {
                        machineId: 'machine-rn',
                        materializationId: 'materialization-rn-current',
                        pluginId: CALLER_PLUGIN_ID,
                    },
                },
            },
        });
    });

    it('rejects a failed dispatch on the React Native transport instead of resolving the envelope', async () => {
        const adapter = createReactNativeSurface({
            executeHostAction: vi.fn<PluginSurfaceHostActionExecute>(async () => ({
                ok: false as const,
                errorCode: 'plugins_reload_failed',
                error: 'reload failed',
            })),
            contributedActionExecute: vi.fn<PluginSurfaceContributedActionTransport>(async () => ({
                supported: true as const,
                result: { ok: false as const, code: 'plugin_action_surface_unavailable', message: 'Reconnect the integration account before continuing.' },
            })),
        });

        await expect(adapter.api.executeAction(HOST_ACTION_ID, {
            pluginId: CALLER_PLUGIN_ID,
        })).rejects.toMatchObject({
            code: 'plugins_reload_failed',
            diagnostics: [{ code: 'plugins_reload_failed', severity: 'error' }],
        });
        await expect(adapter.api.executeAction('refresh-index', {})).rejects.toMatchObject({
            code: 'plugin_action_surface_unavailable',
            message: 'Reconnect the integration account before continuing.',
            diagnostics: [{ code: 'plugin_action_surface_unavailable', severity: 'error' }],
        });
    });
});

describe('mounted Design hosted-web confirmation', () => {
    it.each(['person', 'person on a Board card', 'agent', 'mcp', 'cli', 'automation', 'cross-plugin', 'inactive', 'inactive Board card', 'destructive', 'explicit Ask', 'previous Account'] as const)(
        'applies the Design write policy for %s', async mode => {
            const { DESIGN_ACTION_IDS, DESIGN_PLUGIN_ID } = await import('../../../../../../packages/plugins/design/src/actions/designActionIds');
            const { plugin } = await import('../../../../../../packages/plugins/design/src/manifest');
            const localId = DESIGN_ACTION_IDS.create;
            const authored = plugin.manifest.contributes?.actions?.find(action => action.id === localId);
            expect(authored).toBeDefined();
            const declaration = PluginActionContributionV2Schema.parse({ ...authored, id: localId,
                ...(mode === 'destructive' ? { dangerLevel: 'destructive', confirmationWhen: undefined } : {}) });
            const home = rpcHomes.get('server-client-action')!;
            const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
            const account = await captureLazyActionAccountContext(home.id);
            onTestFinished(() => account.dispose());
            const lifetime = mode === 'previous Account' ? { ...account.accountLifetime,
                scope: { ...account.accountLifetime.scope, accountId: 'previous-mounted-account' } } : account.accountLifetime;
            const pluginId = DESIGN_PLUGIN_ID;
            const effects = vi.fn(async () => ({ artifactId: 'new-design' }));
            const activation = createClientActionActivation({ pluginId, localId, accountPlacement: true, accountLifetime: lifetime,
                accountActionDeclaration: declaration, confirmationWhen: declaration.confirmationWhen, accountHandler: effects,
                dangerLevel: declaration.dangerLevel, inputSchema: declaration.inputSchema, readOnly: declaration.readOnly,
                artifactGraph: PluginUiArtifactsManifestEntryV2Schema.parse({
                    ...CLIENT_ACTION_ARTIFACT_GRAPH, artifactId: 'account-runtime', executable: { exports: ['activateAccount'] },
                    entry: 'react-native/account-runtime/entry.cjs.bundle',
                    files: CLIENT_ACTION_ARTIFACT_GRAPH.files.map(file => ({ ...file, relativePath: 'react-native/account-runtime/entry.cjs.bundle' })),
                }),
            });
            const previous = getStorage().getState();
            getStorage().setState(state => ({ ...state, settings: { ...state.settings,
                actionsSettingsV1: normalizeActionsSettingsV1({ v: 1, actions: mode === 'explicit Ask'
                    ? { [formatQualifiedPluginActionId({ pluginId, localId })]: { approvalRequiredSurfaces: ['ui'] } } : {} }),
            } }));
            const prompts = vi.fn((approve: () => void) => approve());
            nestedActionConfirmation.onShow = prompts;
            const authority = mode === 'automation' || mode === 'agent' || mode === 'mcp' || mode === 'cli'
                ? 'account_automation' as const : 'present_user' as const;
            // A Board card's host already carries the owner of the person's automations.
            const { createUiActionAutomationPortV1 } = await import('@/sync/ops/actions/actionAutomations');
            const hostAction = { execute: vi.fn(), context: { serverId: lifetime.scope.serverId, authority,
                ...(mode.endsWith('Board card') ? { actionAutomationPort: createUiActionAutomationPortV1(account) } : {}) } };
            const target = { pluginId, localId };
            const input = { title: 'New design' };
            const resolveContributedAction = resolveExactClientAction(activation.action);
            try {
                expect((await activation.composition.reconcile([activation.activation])).map(attempt => attempt.result))
                    .toEqual([{ ok: true }]);
                if (mode === 'agent' || mode === 'mcp' || mode === 'cli') {
                    expect(await dispatchPluginSurfaceAction({ action: target, input, invocationSurface: mode,
                        hostAction, clientAction: {}, resolveContributedAction })).toEqual({ ok: true, result: { artifactId: 'new-design' } });
                } else {
                    const callerId = mode === 'cross-plugin' ? 'acme.other-plugin' : pluginId;
                    const requestSurface = { ...COMPOSED_SURFACE, pluginId: callerId, contributionId: 'design-page' };
                    const host = createPluginSurfaceActionHostApi({ surfaceContext: requestSurface, hostAction,
                        callerBinding: { pluginId: callerId, contributionLocalId: requestSurface.contributionId,
                            occurrenceId: activation.action.occurrenceId, pluginVersion: '1.2.3' },
                        callerPageOrigin: { kind: 'account' }, actionAccountLifetime: lifetime, clientAction: {}, resolveContributedAction,
                    });
                    const carrier = await physicalHostApiCarrier('hosted-web', host, () => true, 'plain', requestSurface, !mode.startsWith('inactive'));
                    try {
                        if (mode === 'previous Account') {
                            await expect(carrier.api.executeAction(target, input)).rejects.toMatchObject({
                                code: 'unavailable',
                                diagnostics: [{ code: 'action_account_scope_changed', severity: 'error' }],
                            });
                            expect(effects).not.toHaveBeenCalled();
                            expect(prompts).not.toHaveBeenCalled();
                            return;
                        }
                        await expect(carrier.api.executeAction(target, input)).resolves.toEqual({ artifactId: 'new-design' });
                    } finally { await carrier.dispose(); host.dispose?.(); }
                }
                expect(effects).toHaveBeenCalledOnce();
                // The declaration takes the person's press, whichever plugin's page they pressed it in.
                expect(prompts).toHaveBeenCalledTimes(mode.startsWith('person') || mode === 'cross-plugin' ? 0 : 1);
            } finally {
                nestedActionConfirmation.onShow = null;
                getStorage().setState(previous);
                await activation.composition.unload();
            }
        });
});

describe('external author Doc collaboration through physical SDK carriers', () => {
    it.each([['hosted-web', 'plain'], ['react-native', 'e2ee']] as const)(
        'reads, comments and proposes through %s with %s content without acquiring person authority', async (transport, mode) => {
        const homes = createHomeGovernanceHarness();
        installHomeGovernanceBoundaries(homes);
        await homes.reset();
        const homeIdentity = `srv_external_doc_${transport.replace('-', '_')}`;
        const serverId = await homes.addHome({ name: 'External Doc review', serverUrl: `https://external-doc-${transport}.test`,
            accountId: 'alice', currentAccount: true, accountEncryptionMode: mode,
            ...(mode === 'e2ee' ? { serverIdentityId: homeIdentity, credentials: { token: createAccountTokenForTests('alice', { currentAccount: true }),
                secret: Buffer.from(new Uint8Array(32).fill(24)).toString('base64url') } } : {}) });
        // A current Home signs the Account's X-Wing recipient; own-Account Artifact keys seal to it.
        if (mode === 'e2ee') homes.answer(serverId, 'GET /v1/account/encryption/currentness', {
            body: await createSealingLegacyAccountEncryptionCurrentnessFixture({ secret: new Uint8Array(32).fill(24), homeId: homeIdentity, accountId: 'alice' }) });
        // Whom the owner chose to share this Doc with decides who receives its comment key.
        if (mode === 'e2ee') serveItemShareRecord(homes, serverId, 'artifact');
        const network = answerDiscussionThreadForTests(homes, serverId, { mode, loseCreate: false, loseFirstRejoin: false });
        // Only the Home HTTP decision boundary is substituted. Proposal lookup,
        // acceptance preparation, encryption and Action policy remain real.
        for (const decision of ['accept', 'decline'] as const) {
            homes.answer(serverId, `POST ${DOC_EDIT_PROPOSAL_HTTP_PATHS_V1[decision]}`, { select: input => {
                const accepting = decision === 'accept' ? DocEditAcceptTransportInputV1Schema.parse(input) : null;
                const request = accepting ?? DocEditDeclineTransportInputV1Schema.parse(input);
                const message = network.messages.find(row => row.id === request.proposalRef.messageId
                    && row.discussionId === request.proposalRef.discussion.discussionId);
                if (!message?.docEditProposalDispositionV1) return { status: 404, body: { error: 'not_found' } };
                if (message.docEditProposalDispositionV1.state === 'open') {
                    const decidedBy = { accountId: 'alice', atMs: 20 };
                    if (accepting) {
                        expect(accepting.preparation).toBeDefined();
                        const preparation = accepting.preparation!;
                        const store = homes.artifacts(serverId);
                        const artifact = store.read(preparation.doc.ref.artifactId)!;
                        expect(preparation.doc.revision).toEqual({ headerVersion: artifact.headerVersion, bodyVersion: artifact.bodyVersion });
                        // updateArtifactTx clears old revision provenance when
                        // a body write supplies no replacement attribution.
                        store.replaceStoredRow({ ...artifact, body: preparation.body, bodyVersion: artifact.bodyVersion! + 1,
                            provenance: null, seq: artifact.seq + 1, updatedAt: artifact.updatedAt + 1 });
                        message.docEditProposalDispositionV1 = { state: 'accepted', decidedBy,
                            acceptedRevision: { headerVersion: artifact.headerVersion, bodyVersion: artifact.bodyVersion! + 1 } };
                    } else message.docEditProposalDispositionV1 = { state: 'declined', decidedBy };
                }
                return { body: DocEditDecisionResultV1Schema.parse({ proposalRef: request.proposalRef,
                    docEditProposalDispositionV1: message.docEditProposalDispositionV1 }) };
            } });
        }
        const [{ captureLazyActionAccountContext }, { createUiArtifactAction }, { executeDiscussionActionInAccountContext },
            { createFrontDoorActionExecute }] = await Promise.all([
            import('@/sync/ops/actions/actionAccountContext'), import('@/sync/ops/actions/artifactActionDeps'),
            import('@/sync/api/discussions/discussionActions'), import('@/sync/ops/actions/frontDoorRuntimeActionExecutor'),
        ]);
        const account = await captureLazyActionAccountContext(serverId);
        const source = 'Keep this. Review this passage. Keep that.';
        const created = await account.createArtifactDocument({ header: { kind: 'artifact.legacy', title: 'Author review' }, body: source });
        // Hosts hand Actions the Home scope id (identity when known), not the profile routing id.
        const scopeServerId = resolveServerProfileScopeIdForIdentifier(serverId);
        const ref = { kind: 'doc' as const, serverId: scopeServerId, artifactId: created.artifactId };
        let enabled = true;
        const actionsSettings = normalizeActionsSettingsV1({ v: 1, approvalWaivedSurfaces: {
            'doc.comment.reply': ['plugin'], 'doc.edit.propose': ['plugin'], 'doc.edit.accept': ['plugin'], 'doc.edit.decline': ['plugin'],
        } });
        const executor = createFrontDoorActionExecute(createActionExecutor(createActionExecutorBoundaryFixture({
            isActionEnabled: () => enabled,
            readActionsSettings: () => actionsSettings,
            artifactAction: createUiArtifactAction(account),
            discussionAction: args => executeDiscussionActionInAccountContext(account, 'available', args),
        })));
        const lifetime = new AbortController();
        let current = true;
        const pluginId = externalAuthoringPlugin.manifest.id;
        const host = createPluginSurfaceActionHostApi({ surfaceContext: { ...COMPOSED_SURFACE, pluginId, contributionId: 'external-authoring-semantic' },
            callerBinding: mountedCallerBinding({ pluginId, contributionLocalId: 'external-authoring-semantic', occurrenceId: 'external-doc-occurrence' }),
            callerSourceCustody: TARGET_SOURCE_CUSTODY, resourceLifetimeSignal: lifetime.signal, isCurrent: () => current,
            hostAction: { execute: executor, context: { serverId: scopeServerId, runtimeAccountId: 'alice', actionsSettings,
                // A mounted plugin must not inherit this host's present person or bypass.
                authority: 'present_user', bypassApprovals: true } } });
        const carrier = await physicalHostApiCarrier(transport, host, () => current, mode);
        try {
            const read = DocCollaborationActionOutputSchemasV1['doc.read'].parse(await readExternalDoc(carrier.api, { ref }));
            expect(read.artifact.body).toBe(source);
            expect(read.artifact.revision).toEqual(created.revision);
            const target = captureDocPassageV1({ ref: read.ref, revision: read.artifact.revision, source,
                range: { start: 11, end: 30 } });
            const comment = DocCollaborationActionOutputSchemasV1['doc.comment.reply'].parse(await commentOnExternalDoc(carrier.api, {
                target, localId: 'external-comment', content: { v: 1, parts: [{ t: 'text', text: 'Please clarify this passage.' }] },
            }));
            const proposalInput = { target, discussionRef: comment.message.messageRef.discussion,
                replyTo: comment.message.messageRef, localId: 'external-proposal', baseRevision: target.revision,
                before: target.quote, after: 'Reviewed replacement.', reason: 'Explain the point directly.' };
            const proposal = DocCollaborationActionOutputSchemasV1['doc.edit.propose'].parse(await proposeExternalDocEdit(carrier.api, proposalInput));
            expect(proposal.message.content).toMatchObject({ kind: 'doc_edit_proposal', proposal: { before: target.quote,
                after: proposalInput.after, target } });
            expect(proposal.message.docEditProposalDispositionV1).toEqual({ state: 'open' });
            expect(await proposeExternalDocEdit(carrier.api, proposalInput)).toEqual(proposal);
            const reopened = DiscussionReadResultV1Schema.parse(await carrier.api.executeAction('discussion.read', {
                discussionId: comment.message.discussionId,
            }));
            expect(reopened.messages.find(message => message.id === proposal.message.id)).toEqual(proposal.message);
            expect(network.messages).toHaveLength(2);
            if (mode === 'e2ee') {
                const wire = JSON.stringify(homes.requestsFor('/v1/discussions').map(request => request.input));
                expect(wire).not.toContain(target.quote);
                expect(wire).not.toContain(proposalInput.after);
            }
            expect((await readExternalDoc(carrier.api, { ref }))).toEqual({ ...read, openCommentCount: 1 });
            const proposalRef = proposal.message.messageRef;
            expect(await requestExternalDocDecline(carrier.api, { proposalRef })).toMatchObject({
                proposalRef, docEditProposalDispositionV1: { state: 'declined' },
            });
            expect(homes.artifacts(serverId).read(created.artifactId)?.bodyVersion).toBe(created.revision.bodyVersion);
            const acceptedProposal = DocCollaborationActionOutputSchemasV1['doc.edit.propose'].parse(await proposeExternalDocEdit(carrier.api, {
                ...proposalInput, localId: 'external-accepted-proposal',
            }));
            expect(await requestExternalDocAcceptance(carrier.api, {
                proposalRef: acceptedProposal.message.messageRef, expectedRevision: created.revision,
            })).toMatchObject({ proposalRef: acceptedProposal.message.messageRef,
                docEditProposalDispositionV1: { state: 'accepted', acceptedRevision: {
                    headerVersion: created.revision.headerVersion, bodyVersion: created.revision.bodyVersion + 1,
                } },
            });
            expect(await account.readArtifact(created.artifactId)).toMatchObject({ isDecrypted: true,
                body: source.replace(target.quote, proposalInput.after),
                headerVersion: created.revision.headerVersion, bodyVersion: created.revision.bodyVersion + 1,
            });
            const discussionId = comment.message.discussionId;
            homes.answer(serverId, `GET /v1/discussions/${discussionId}/messages`, {
                status: 503, body: { error: 'upstream_unavailable' },
            });
            await expect(carrier.api.executeAction('discussion.read', { discussionId, throughSeq: 2 }))
                .rejects.toMatchObject({ code: 'plugin_ui_action_read_failed' });

            const cancellation = new AbortController(); cancellation.abort();
            const beforeCancellation = homes.requests.length;
            expect(await settleComposed(commentOnExternalDoc(carrier.api, { target, localId: 'cancelled',
                content: { v: 1, parts: [{ t: 'text', text: 'Do not publish.' }] } }, { signal: cancellation.signal })))
                .toMatchObject({ settled: 'rejected' });
            expect(homes.requests).toHaveLength(beforeCancellation);
            enabled = false;
            expect(await settleComposed(readExternalDoc(carrier.api, { ref }))).toMatchObject({ settled: 'rejected' });
            enabled = true;
            current = false; lifetime.abort(); carrier.retire();
            expect(await settleComposed(readExternalDoc(carrier.api, { ref }))).toMatchObject({ settled: 'rejected',
                code: transport === 'hosted-web' ? 'host_api_handler_disposed' : 'stale_surface' });
            expect(network.messages).toHaveLength(3);
            expect(homes.artifacts(serverId).read(created.artifactId)?.bodyVersion).toBe(created.revision.bodyVersion + 1);
        } finally { await carrier.dispose(); host.dispose?.(); account.dispose(); await homes.reset(); }
    });
});

it('preserves GitHub Settings caller and admitted source for Account Triage create without source id', async () => {
    const { createTriageAdministerSourceInstanceActionHandler } = await import('../../../../../../packages/plugins/triage/src/actions/administerSourceInstanceAction');
    const { createTestkitCorpusCollections } = await import('../../../../../../packages/plugins/triage/src/corpus/testkit/corpusCollections.test-support');
    const { GITHUB_CONNECTED_ACCOUNT_PURPOSE, GITHUB_CONNECTED_ACCOUNT_ID } = await import('../../../../../../packages/plugins/scm-github/src/observations/githubProviderContracts');
    const { encodeGithubTriageConfiguration } = await import('../../../../../../packages/plugins/scm-github/src/triage/configuration');
    const { collections } = createTestkitCorpusCollections();
    const administer = createTriageAdministerSourceInstanceActionHandler({ mintSourceInstanceId: () => '11111111-1111-4111-8111-111111111111', nowMs: () => 1 });
    const [{ PLUGIN_MANIFEST: triage }, { PLUGIN_MANIFEST: github }] = await Promise.all([
        import('../../../../../../packages/plugins/triage/src/manifest'),
        import('../../../../../../packages/plugins/scm-github/src/manifest'),
    ]);
    const accountLifetime = clientAccountLifetime(rpcHomes.get('server-client-action')!.id);
    const manifests = [triage, github].map(manifest => {
        const parsed = ingestPluginManifestV2(manifest);
        if (!parsed.ok) throw new Error(JSON.stringify(parsed));
        return parsed.manifest;
    });
    replacePluginAccountAvailabilityProjection({ scope: accountLifetime.scope, snapshot: {
        availabilityCursor: 1, materializations: [], snapshots: [], intentReads: manifests.map(manifest => ({ pluginId: manifest.id, response: {
            availabilityCursor: 1, hostingCapability: { enabled: false }, packageAssets: [], uiArtifacts: [],
            intent: { pluginId: manifest.id, desiredVersion: manifest.version, enabled: true,
                offlineUiHosting: 'disabled', writableCollections: [], revision: 'one' },
            release: { ref: { pluginId: manifest.id, version: manifest.version },
                archiveDigestSha256: `sha256:${'a'.repeat(64)}`, normalizedManifest: manifest,
                collectionContracts: [], uiSlots: [],
                packageAssetArchive: { archiveDigestSha256: `sha256:${'b'.repeat(64)}`, resources: [] } },
        } })),
    } });
    const availability = readPluginAccountAvailability(accountLifetime.scope);
    const target = availability.readCurrentAccountExecution(triage.id);
    const source = availability.readCurrentAccountExecution(github.id);
    if (target.kind !== 'available' || source.kind !== 'available') throw new Error('Expected admitted Account releases');
    let receivedCaller: unknown;
    let receivedRequestId: string | undefined;
    const normalizedTarget = manifests[0]!;
    const declaration = normalizedTarget.contributes.actions.find(action => action.id === 'sources/administer-v1')!;
    if (declaration.execution.target !== 'account') throw new Error('Expected Account administration');
    const activation = createClientActionActivation({ pluginId: triage.id, localId: 'sources/administer-v1',
        accountPlacement: true, accountLifetime, // Load only this real declaration in the diagnostic executable; admission above uses both complete manifests.
        accountManifest: { ...normalizedTarget, contributes: { ...normalizedTarget.contributes, actions: [declaration], resources: [] } }, occurrenceId: target.custodyId,
        inputSchema: declaration.inputSchema,
        artifactGraph: PluginUiArtifactsManifestEntryV2Schema.parse({ ...CLIENT_ACTION_ARTIFACT_GRAPH,
            artifactId: declaration.execution.account.artifactId, executable: { exports: [declaration.execution.account.exportName] },
            entry: `react-native/${declaration.execution.account.artifactId}/entry.cjs.bundle`,
            files: CLIENT_ACTION_ARTIFACT_GRAPH.files.map(file => ({ ...file, relativePath: `react-native/${declaration.execution.account.artifactId}/entry.cjs.bundle` })) }),
        accountHandler: async (value, context) => {
            receivedCaller = context.caller;
            receivedRequestId = context.requestId;
            const { TriageSourceAdministrationActionInputV1Schema } = await import('@happier-dev/triage-protocol/v1');
            return administer(TriageSourceAdministrationActionInputV1Schema.parse(value), { ...context, services: {
                ...context.services, storage: { account: { collection: definition => {
                    if (definition.id === 'source-instances') return collections.sourceInstances;
                    if (definition.id === 'session-links') return collections.sessionLinks;
                    if (definition.id === 'user-marks') return collections.userMarks;
                    throw new Error(`Unexpected collection: ${definition.id}`);
                } } },
            } });
        } });
    await activation.composition.unload();
    nestedActionConfirmation.onShow = approve => approve();
    try {
        expect((await activation.composition.reconcile([activation.activation])).map(attempt => attempt.result)).toEqual([{ ok: true }]);
        const controller = createBoundPluginSurfaceController({ facts: {
            ...surfaceContext(github.id), contributionId: 'triage-sources',
            serverId: accountLifetime.scope.serverId, occurrenceId: source.custodyId,
            accountExecutionOrigin: { ...accountLifetime.scope, custodyId: source.custodyId, sourceCustody: source.sourceCustody },
            accountLifetime, interactionEnabled: true, daemonInteractionEnabled: false,
            pluginUiProjection: activation.projection,
            resolveContributedAction: createPluginUiProjectedActionResolver(activation.projection.actionsById),
        } });
        onTestFinished(() => controller.dispose());
        const outcome = await controller.hostApi.handleRequest({ version: 1, method: 'executeAction',
            requestId: 'source-caller-create', surface: controller.surfaceContext,
            payload: { action: { pluginId: triage.id, localId: activation.action.id },
            input: { v: 1, kind: 'create', draft: { v: 1,
                binding: { purpose: GITHUB_CONNECTED_ACCOUNT_PURPOSE, source: 'native', service: { pluginId: github.id, localId: GITHUB_CONNECTED_ACCOUNT_ID } },
                localInstanceKey: 'github.com', keyStability: 'locatorDerived',
                configuration: { v: 1, token: encodeGithubTriageConfiguration({ v: 1,
                    selection: { kind: 'selected', unitIds: ['leeroybrun/test-happier-scm'] } }) },
                locator: { v: 1, displayLabel: 'Use this machine’s GitHub CLI login' } } },
            },
        });
        expect(outcome).toEqual({ kind: 'active', sourceInstanceId: '11111111-1111-4111-8111-111111111111' });
        expect(receivedCaller).toMatchObject({ kind: 'plugin', pluginId: github.id, contribution: { id: 'triage-sources' } });
        expect(receivedRequestId).toBe('source-caller-create');
    } finally {
        nestedActionConfirmation.onShow = null;
        await activation.composition.unload(); accountLifetime.retire(); clearPluginAccountAvailabilityProjection();
    }
});

describe('mounted Social native Trigger approval', () => {
    it.each([
        { decision: 'default', cloud: false, stopWaiting: false },
        { decision: 'approve', cloud: false, stopWaiting: false },
        { decision: 'reject', cloud: false, stopWaiting: false },
        { decision: 'approve', cloud: true, stopWaiting: false },
        { decision: 'approve', cloud: false, stopWaiting: true },
        { decision: 'reject', cloud: false, stopWaiting: true },
    ] as const)('settles the mounted Social schedule with the Trigger policy ($decision, Cloud: $cloud, stopped waiter: $stopWaiting)', async ({ decision, cloud, stopWaiting }) => {
        const [{ PLUGIN_MANIFEST }, { SOCIAL_ACTIONS, SOCIAL_PLUGIN_ID, SOCIAL_POSTS_PAGE }, { socialAccountActions },
            { installPortableAccountPluginReleaseForTest }, { scopedHomeActionExecutor },
            { WORKFLOW_TRIGGER_ADD_ACTION_ID }, { isPluginActionApprovalRequestCreated }, { createWorkflowAutomationHttpBoundary },
            { answerExternalActionAccountForHome },
            { scheduledWorkflow }] = await Promise.all([
            import('../../../../../../packages/plugins/social/src/manifest'),
            import('@happier-dev/plugins-social/action-ids'),
            import('../../../../../../packages/plugins/social/src/socialAccountActions'),
            import('@/dev/testkit/harness/portableAccountPlugin'),
            import('@/sync/ops/actions/scopedHomeActionExecutor'),
            import('@happier-dev/protocol/actions/workflowTriggerActionIds'),
            import('@happier-dev/plugin-sdk/actions'),
            import('@/dev/testkit/harness/workflowAutomationHttpBoundary'),
            import('@/dev/testkit/harness/externalActionAccountHttpBoundary'),
            import('../../../../../../packages/plugins/social/src/scheduleAuthoring'),
        ]);
        const homes = createHomeGovernanceHarness();
        installHomeGovernanceBoundaries(homes);
        await homes.reset();
        const accountId = 'test-account';
        const serverId = await homes.addHome({ name: 'Social approval', serverUrl: 'https://social-approval.test',
            serverIdentityId: 'srv_social_approval', accountId, currentAccount: true, accountEncryptionMode: 'plain', hostedEscrowEnabled: true });
        const lifetime = clientAccountLifetime(serverId);
        const action = { pluginId: SOCIAL_PLUGIN_ID, localId: SOCIAL_ACTIONS.schedule };
        const project = { machineId: 'publisher-computer', directory: '/work/social' };
        const scheduledAt = Date.now() + 60_000;
        const automations = createWorkflowAutomationHttpBoundary();
        const stagedSocialPostId = 'staged-social-post';
        const handoffs: { slot: { automationId: string; triggerId: string; triggerRevision: number; scheduledAt: number };
            timersAlreadyStored: number }[] = [];
        for (const route of ['/v3/automations', '/v3/automations/query']) {
            homes.answer(serverId, `POST ${route}`, { select: async (_raw, http) => {
                const response = await automations.handle(new URL(http.url), http.init);
                if (!response) throw new Error('Missing Automation HTTP boundary');
                return { status: response.status, body: await response.json() };
            } });
        }
        const installationId = 'publisher-installation';
        const machine = await answerExternalActionAccountForHome(homes, serverId, {
            actionId: WORKFLOW_TRIGGER_ADD_ACTION_ID, machineId: project.machineId, installationId, tokenEpoch: 0,
            execute() { throw new Error('The App timer reached the Machine Action boundary'); },
        });
        await publishManageMachine(lifetime.scope, project.machineId, { activeAt: Date.now(),
            access: machine.machine.access, installationId, installationMlDsa65PublicKey: machine.machine.installationMlDsa65PublicKey });
        if (decision !== 'default') await homes.requireUiApproval(serverId, WORKFLOW_TRIGGER_ADD_ACTION_ID);
        // The plugin fixture reaches the same native child without needing a provider or Broker.
        const schedule: PluginAccountActionHandler = async (_input, context) => {
            const result = await context.services.actions.execute(WORKFLOW_TRIGGER_ADD_ACTION_ID, {
                target: { kind: 'inline', definition: scheduledWorkflow('contributedAccount') },
                project, inputs: { scheduledPostId: stagedSocialPostId,
                    contributedAccount: { service: { pluginId: 'fixture.publisher', localId: 'publish' }, accountId: 'publisher' } },
                trigger: { kind: 'schedule', enabled: true, schedule: { kind: 'once', scheduledAt } },
                ...(cloud ? { cloudGrowth: { siteId: 'social-site', teamId: null, jobKind: 'social_publish' as const,
                    scheduledPostId: stagedSocialPostId } } : {}),
            }, { signal: context.signal, ...(cloud ? { cloudSocialPost: {
                prepareSchedule: async slot => { handoffs.push({ slot, timersAlreadyStored: automations.rows.size }); },
            } } : {}) });
            if (isPluginActionApprovalRequestCreated(result)) throw new PluginError({ code: 'approval_required' });
            return { automationId: result.set.automationId, scheduledPostId: stagedSocialPostId };
        };
        let accountWork: Promise<ComposedSettlement> | undefined;
        const run: PluginAccountActionHandler = (input, context) => {
            const work = schedule(input, context);
            accountWork = settleComposed(Promise.resolve(work));
            return work;
        };
        const { activateAccount } = definePlugin({ id: SOCIAL_PLUGIN_ID, version: PLUGIN_MANIFEST.version, displayName: 'Social',
            actions: { ...socialAccountActions, [action.localId]: { ...socialAccountActions[action.localId], run } } });
        const installed = await installPortableAccountPluginReleaseForTest({ manifest: PLUGIN_MANIFEST,
            activate: activateAccount, accountLifetime: lifetime });
        const projection = readPluginAccountAvailability(lifetime.scope).readAccountUiProjection();
        const resolveContributedAction = createPluginUiProjectedActionResolver(projection?.actionsById);
        const declaration = resolveContributedAction(action);
        if (!declaration?.available) throw new Error('Expected the installed Social schedule Action');
        const requestSurface = { ...COMPOSED_SURFACE, pluginId: SOCIAL_PLUGIN_ID, contributionId: SOCIAL_POSTS_PAGE };
        const surface = createPluginSurfaceContextFixture({ accountEncryptionMode: 'plain', mount: { kind: 'destination',
            destination: { pluginId: SOCIAL_PLUGIN_ID, localId: SOCIAL_POSTS_PAGE }, container: 'appPage' }, target: { kind: 'app' } });
        const accountContext = { serverId, expectedAccountId: accountId, authority: 'present_user' as const,
            surface: 'ui' as const, actionCaller: { kind: 'host' as const } };
        const host = createPluginSurfaceActionHostApi({ surfaceContext: requestSurface,
            callerBinding: { pluginId: SOCIAL_PLUGIN_ID, contributionLocalId: requestSurface.contributionId,
                occurrenceId: declaration.occurrenceId, pluginVersion: PLUGIN_MANIFEST.version },
            callerPageOrigin: { kind: 'account' }, actionAccountLifetime: lifetime, clientAction: {}, resolveContributedAction,
            hostAction: { execute: scopedHomeActionExecutor(lifetime.scope, {}), context: accountContext },
        });
        const artifacts = homes.artifacts(serverId);
        const questions = createDeferred<string>();
        const stop = homes.subscribe(() => {
            for (const artifact of artifacts.list()) {
                const parsed = ApprovalRequestV2Schema.safeParse(JSON.parse(artifacts.readPlainBody(artifact.id) ?? 'null'));
                if (parsed.success && parsed.data.actionId === WORKFLOW_TRIGGER_ADD_ACTION_ID && parsed.data.status === 'open') {
                    questions.resolve(artifact.id);
                }
            }
        });
        accountBrowserRelay.enabled = true;
        nestedActionConfirmation.onShow = approve => approve();
        const caller = new AbortController();
        try {
            const mount = stopWaiting ? 'hosted-web' : 'react-native';
            const carrier = await physicalHostApiCarrier(mount, host, lifetime.isCurrent, 'plain', requestSurface, true, surface);
            try {
                let settled = false;
                const pending = settleComposed(carrier.api.executeAction(action, {
                    project, scheduledAt, parts: [{ text: 'Publish the saved post' }],
                }, { signal: caller.signal })).then(result => { settled = true; return result; });
                const initial = await Promise.race([questions.promise.then(id => ({ id })), pending]);
                const requests = () => homes.requests.map(request => [request.method, request.path]);
                const expectTimer = (outcome: unknown) => {
                    expect(automations.creates, JSON.stringify({ outcome, requests: requests() })).toMatchObject([{
                        triggers: [{ trigger: { kind: 'schedule', schedule: { kind: 'once', scheduledAt } } }],
                    }]);
                    const [automation] = automations.creates;
                    expect(outcome).toMatchObject({ settled: 'fulfilled',
                        result: { automationId: automation.automationId, scheduledPostId: stagedSocialPostId } });
                    expect(automations.rows.size).toBe(1);
                    if (cloud) {
                        expect(automation).toMatchObject({ cloudGrowth: { scheduledPostId: stagedSocialPostId }, assignments: [] });
                        expect(handoffs).toEqual([{ slot: { automationId: automation.automationId, triggerId: automation.triggers[0].triggerId,
                            triggerRevision: 0, scheduledAt }, timersAlreadyStored: 0 }]);
                    } else {
                        expect(automation.assignments).toMatchObject([{ machineId: project.machineId }]);
                        expect(handoffs).toHaveLength(0);
                    }
                };
                if (decision === 'default') {
                    expectTimer(initial);
                    expect(artifacts.list()).toHaveLength(0);
                    return;
                }
                if (!('id' in initial)) throw new Error(`Social settled before the Trigger Ask: ${JSON.stringify({ initial, requests: requests() })}`);
                const approvalId = initial.id;
                const stored = ApprovalRequestV2Schema.parse(JSON.parse(artifacts.readPlainBody(approvalId)!));
                expect(stored).toMatchObject({ actionId: WORKFLOW_TRIGGER_ADD_ACTION_ID, status: 'open', approval: { flow: 'blocking' },
                    executionOriginV1: { accountId, caller: { kind: 'plugin', pluginId: SOCIAL_PLUGIN_ID } } });
                expect(artifacts.list()).toHaveLength(1);
                expect(settled).toBe(false);
                expect(automations.creates).toHaveLength(0);
                expect(handoffs).toHaveLength(0);
                if (stopWaiting) {
                    caller.abort();
                    expect(await pending).toMatchObject({ settled: 'rejected' });
                    expect(ApprovalRequestV2Schema.parse(JSON.parse(artifacts.readPlainBody(approvalId)!)))
                        .toMatchObject({ status: 'open' });
                    expect(automations.creates).toHaveLength(0);
                }
                // The Inbox belongs to the Account, independent of the mounted Social executor.
                const decide = scopedHomeActionExecutor(lifetime.scope);
                expect(await decide('approval.request.decide', { artifactId: approvalId, decision }, accountContext)).toMatchObject({ ok: true });
                if (!accountWork) throw new Error('Expected the mounted Account handler to start');
                const outcome = await (stopWaiting ? accountWork : pending);
                const answered = ApprovalRequestV2Schema.parse(JSON.parse(artifacts.readPlainBody(approvalId)!));
                if (decision === 'approve') {
                    expectTimer(outcome);
                    expect(['approved', 'executed']).toContain(answered.status);
                } else {
                    expect(outcome).toMatchObject({ settled: 'rejected', code: 'approval_rejected' });
                    expect(automations.creates).toHaveLength(0);
                    expect(answered.status).toBe('rejected');
                }
                expect(artifacts.list()).toHaveLength(1);
            } finally { caller.abort(); await carrier.dispose(); }
        } finally {
            stop(); accountBrowserRelay.enabled = false; nestedActionConfirmation.onShow = null;
            host.dispose?.(); await installed.dispose(); clearPluginAccountAvailabilityProjection(); lifetime.retire(); await homes.reset();
        }
    });
});

describe('Task change request posting from a mounted Triage page', () => {
    it.each(['active', 'agent', 'inactive'] as const)('uses the person’s authority only for the active page (%s)', async invocation => {
        const { TRIAGE_SOURCES_TARGET_PLUGIN_ID_V1: pluginId } = await import('@happier-dev/triage-protocol/v1');
        const { INTERNAL_TASK_SOURCE_V1, internalTaskLocalRefV1 } = await import('../../../../../../packages/plugins/triage/src/internalTasks/identity');
        const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
        const account = await captureLazyActionAccountContext(rpcHomes.get('server-client-action')!.id);
        onTestFinished(() => account.dispose());
        const lifetime = account.accountLifetime;
        const contributionLocalId = 'tasks';
        const post = vi.fn(async (_input: unknown, context: ActionExecutorContext | undefined) => ({ ok: true as const, result: { authority: context?.authority, caller: context?.actionCaller?.kind } }));
        const outcome = await dispatchPluginSurfaceAction({
            action: 'discussion.post',
            input: { anchorTask: { source: INTERNAL_TASK_SOURCE_V1, ...internalTaskLocalRefV1('task', lifetime.scope.accountId) },
                localId: 'task-change-1', content: { v: 1, parts: [{ t: 'text', text: 'Change the title' }], taskChangeRequest: true } },
            callerBinding: mountedCallerBinding({ pluginId, contributionLocalId }),
            callerPluginId: pluginId, callerContributionLocalId: contributionLocalId,
            callerPageOrigin: { kind: 'account' }, actionAccountLifetime: lifetime,
            activeMountedUi: invocation !== 'inactive', invocationSurface: invocation === 'agent' ? 'agent' : 'ui',
            hostAction: { execute: (_action, input, context) => post(input, context),
                context: { surface: 'ui', authority: 'present_user', serverId: lifetime.scope.serverId } },
        });
        if (invocation === 'active') expect(outcome).toMatchObject({ ok: true, result: { authority: 'present_user', caller: 'host' } });
        else expect(outcome).not.toMatchObject({ ok: true, result: { authority: 'present_user', caller: 'host' } });
    });
});

describe('mounted Design browser Account placement', () => {
    it.each(['plain', 'e2ee'] as const)('sends a reply from the Design comment card as the person (%s)', async mode => {
        const { JSDOM } = await import('jsdom');
        const { act: domAct } = await import('react');
        const { DESIGN_PLUGIN_ID } = await import('../../../../../../packages/plugins/design/src/actions/designActionIds');
        const { DESIGN_STUDIO_ID } = await import('../../../../../../packages/plugins/design/src/ui/designPage');
        const { createPricingWork, layerIdByName } = await import('../../../../../../packages/plugins/design/src/testkit/pricingWork');
        const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
        const { executeDiscussionActionInAccountContext } = await import('@/sync/api/discussions/discussionActions');
        const { createFrontDoorActionExecute } = await import('@/sync/ops/actions/frontDoorRuntimeActionExecutor');
        const { DiscussionPostRequestV1Schema } = await import('@happier-dev/protocol/discussions/api');
        const homes = createHomeGovernanceHarness();
        installHomeGovernanceBoundaries(homes);
        await homes.reset();
        const accountId = 'design-reviewer';
        const homeIdentity = 'srv_design_reply';
        const serverId = await homes.addHome({ name: 'Design Home', serverUrl: 'https://design-reply.test',
            accountId, currentAccount: true, accountEncryptionMode: mode,
            ...(mode === 'e2ee' ? { serverIdentityId: homeIdentity, credentials: { token: createAccountTokenForTests(accountId, { currentAccount: true }),
                secret: Buffer.from(new Uint8Array(32).fill(24)).toString('base64url') } } : {}) });
        if (mode === 'e2ee') {
            homes.answer(serverId, 'GET /v1/account/encryption/currentness', {
                body: await createSealingLegacyAccountEncryptionCurrentnessFixture({ secret: new Uint8Array(32).fill(24), homeId: homeIdentity, accountId }),
            });
            serveItemShareRecord(homes, serverId, 'artifact');
        }
        const network = answerDiscussionThreadForTests(homes, serverId, { mode, accountId, loseCreate: false, loseFirstRejoin: false });
        const account = await captureLazyActionAccountContext(serverId);
        onTestFinished(() => account.dispose());
        const lifetime = account.accountLifetime;
        const scopeServerId = lifetime.scope.serverId;
        const work = createPricingWork();
        const artifact = await account.createArtifactDocument({ header: { kind: work.kind, title: 'Pricing' }, body: JSON.stringify(work) });
        const frameId = 'pricing-page';
        const target = { v: 1 as const, ref: { serverId: scopeServerId, artifactId: artifact.artifactId }, baseRevision: artifact.revision,
            frameId, frameRevision: work.frames[frameId]!.frameRevision, nodeId: layerIdByName(work, frameId, 'Start a Team') };
        const root = prepareCanvasDiscussionMutationV1({ target, localId: 'owner-canvas-comment',
            content: { v: 1, parts: [{ t: 'text', text: 'Is the contrast enough?' }] } }, scopeServerId);
        const context = { surface: 'ui' as const, serverId: scopeServerId, runtimeAccountId: accountId, authority: 'present_user' as const };
        const execute = createFrontDoorActionExecute(createActionExecutor(createActionExecutorBoundaryFixture({
            discussionAction: args => executeDiscussionActionInAccountContext(account, 'available', args),
        })));
        expect(await execute(root.actionId, root.input, context)).toMatchObject({ ok: true });
        const stored = network.stored()!;
        const rootMessage = stored.firstMessage;
        const discussionId = stored.discussion.id;
        homes.answer(serverId, 'GET /v1/discussions', { body: { discussions: [{ ...stored.discussion, firstMessage: rootMessage }], nextCursor: null } });
        const outbound = vi.fn((header: string | null, contentType: string) => ({ header, contentType }));
        homes.answer(serverId, `POST /v1/discussions/${discussionId}/messages`, { select: (input, request) => {
            const post = DiscussionPostRequestV1Schema.parse(input);
            const { header } = outbound(new Headers(request.init?.headers).get('x-happier-authority-ceiling'), post.content.t);
            if (header) return { status: 403, body: { error: 'discussion_post_denied' } };
            const message = { ...rootMessage, id: 'committed-reply', seq: 2, localId: post.localId,
                content: post.content, replyTarget: post.replyTarget };
            network.messages.push(message);
            return { body: { message, messageSeq: 2 } };
        } });
        const requestSurface = { ...COMPOSED_SURFACE, pluginId: DESIGN_PLUGIN_ID, contributionId: DESIGN_STUDIO_ID };
        const host = createPluginSurfaceActionHostApi({ surfaceContext: requestSurface, callerPageOrigin: { kind: 'account' },
            callerBinding: mountedCallerBinding({ pluginId: DESIGN_PLUGIN_ID, contributionLocalId: DESIGN_STUDIO_ID }),
            callerSourceCustody: TARGET_SOURCE_CUSTODY, actionAccountLifetime: lifetime, hostAction: { execute, context },
        });
        onTestFinished(() => host.dispose?.());
        const dom = new JSDOM('<main></main>', { url: 'https://design-reply.test' });
        for (const key of ['window', 'document', 'HTMLElement', 'HTMLInputElement', 'HTMLTextAreaElement', 'Element', 'Node', 'ShadowRoot',
            'MouseEvent', 'CustomEvent', 'DOMParser', 'XMLSerializer', 'HTMLImageElement', 'HTMLButtonElement', 'HTMLDivElement', 'SVGElement',
            'MutationObserver', 'getComputedStyle'] as const) {
            vi.stubGlobal(key, key === 'getComputedStyle' ? dom.window.getComputedStyle.bind(dom.window) : dom.window[key]);
        }
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        const view = new AbortController();
        const mounted = createPluginSurfaceContextFixture({ accountEncryptionMode: mode, accountScope: lifetime.scope, target: { kind: 'app' },
            mount: { kind: 'destination', destination: { pluginId: DESIGN_PLUGIN_ID, localId: DESIGN_STUDIO_ID }, container: 'appPage' },
        });
        const carrier = await physicalHostApiCarrier('hosted-web', host, lifetime.isCurrent, mode, requestSurface, true, mounted);
        Reflect.set(globalThis, 'window', dom.window);
        let detach: (() => void) | undefined;
        try {
            const { mountDesignEditor } = await import('../../../../../../packages/plugins/design/src/ui/mountDesignEditor');
            const element = document.querySelector<HTMLElement>('main')!;
            await domAct(async () => { detach = mountDesignEditor({
                element, executeAction: (id, input, options) => carrier.api.executeAction(id, input, options), signal: view.signal,
                serverId: scopeServerId, chrome: 'studio', opened: { artifactId: artifact.artifactId, revision: artifact.revision,
                    title: 'Pricing', work, canEdit: false }, canEdit: false, readOnly: true, selfAccountId: accountId, onStatus() {},
            }); });
            await vi.waitFor(() => expect(element.querySelector('.dce-pin'), element.dataset.status).not.toBeNull());
            const pin = element.querySelector<HTMLButtonElement>('.dce-pin');
            expect(pin, element.dataset.status).not.toBeNull();
            await domAct(async () => pin!.click());
            const composer = element.querySelector<HTMLTextAreaElement>('.dce-thread textarea');
            expect(composer).not.toBeNull();
            // This Node suite imports React before JSDOM exists, so React uses its input-event fallback.
            Object.assign(composer!, { attachEvent() {}, detachEvent() {} });
            await domAct(async () => {
                composer!.focus();
                Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(composer, 'The contrast reads well.');
                composer!.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
                composer!.dispatchEvent(new dom.window.KeyboardEvent('keyup', { key: '.', bubbles: true }));
            });
            const send = element.querySelector<HTMLButtonElement>('.dce-thread [aria-label="Send"]')!;
            expect(send.disabled).toBe(false);
            await domAct(async () => send.click());
            await vi.waitFor(() => expect(outbound).toHaveBeenCalledExactlyOnceWith(null, mode === 'e2ee' ? 'encrypted' : 'plain'));
            expect(element.querySelector('.dce-thread')?.textContent).toContain('The contrast reads well.');
            // The send settles its draft before the page closes.
            await vi.waitFor(() => expect(element.querySelector<HTMLTextAreaElement>('.dce-thread textarea')?.readOnly).toBe(false));
        } finally {
            await domAct(async () => detach?.());
            view.abort();
            await carrier.dispose();
            dom.window.close();
            vi.unstubAllGlobals();
        }
    });

    it('saves a shared Studio Text layer using the editing member’s present-user credential', async () => {
        const { JSDOM } = await import('jsdom');
        const { act: domAct } = await import('react');
        const { plugin, activateAccount } = await import('../../../../../../packages/plugins/design/src/manifest');
        const { DESIGN_ACTION_IDS, DESIGN_PLUGIN_ID } = await import('../../../../../../packages/plugins/design/src/actions/designActionIds');
        const { DESIGN_STUDIO_ID } = await import('../../../../../../packages/plugins/design/src/ui/designPage');
        const { createStarterDesignWork } = await import('../../../../../../packages/plugins/design/src/ui/native/designNativeActions');
        const { readDesignWorkDocument } = await import('../../../../../../packages/plugins/design/src/ui/designArtifactReads');
        const { designWorkDocument } = await import('../../../../../../packages/plugins/design/src/artifacts/designWorkCreation');
        const { hasResourceAccessLevelV1 } = await import('@happier-dev/protocol/teams/resourceGrantAccessV1');
        const { AUTHORITY_CEILING_HEADER_V1 } = await import('@happier-dev/protocol/actions/invocationAuthority');
        const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
        const { createUiArtifactAction } = await import('@/sync/ops/actions/artifactActionDeps');
        const { createFrontDoorActionExecute } = await import('@/sync/ops/actions/frontDoorRuntimeActionExecutor');
        const homes = createHomeGovernanceHarness();
        installHomeGovernanceBoundaries(homes);
        await homes.reset();
        const serverId = await homes.addHome({ name: 'Studio Home', serverUrl: 'https://studio-work.test',
            accountId: 'test-account', currentAccount: true, accountEncryptionMode: 'plain' });
        const owner = await captureLazyActionAccountContext(serverId);
        const { header, snapshot } = designWorkDocument({ title: 'Untitled design', work: createStarterDesignWork() });
        const created = await owner.createArtifactDocument({ header, body: snapshot });
        owner.dispose();
        const memberId = 'studio-member';
        const artifacts = homes.artifacts(serverId);
        artifacts.seedAccountGrant(created.artifactId, memberId, 'edit');
        const memberToken = createAccountTokenForTests(memberId, { currentAccount: true });
        await homes.switchAccount(serverId, memberId, { token: memberToken });
        const writePath = `/v1/artifacts/${created.artifactId}`;
        const ceilings: (string | null)[] = [];
        homes.answer(serverId, `POST ${writePath}`, {
            select: async (_input, { init }) => {
                ceilings.push(new Headers(init?.headers).get(AUTHORITY_CEILING_HEADER_V1));
                const response = await artifacts.handle(writePath, init);
                if (!response) throw new Error('Artifact update did not reach Home');
                return { status: response.status, body: await response.json() };
            },
        });
        const account = await captureLazyActionAccountContext(serverId);
        const lifetime = account.accountLifetime;
        const localId = DESIGN_ACTION_IDS.edit;
        const declaration = PluginActionContributionV2Schema.parse(plugin.manifest.contributes.actions.find(action => action.id === localId));
        if (declaration.execution.target !== 'account') throw new Error('Expected the shipped Design Account Action');
        const target = declaration.execution.account;
        const entry = `react-native/${target.artifactId}/entry.cjs.bundle`;
        const activation = createClientActionActivation({
            pluginId: DESIGN_PLUGIN_ID, pluginVersion: plugin.manifest.version, localId,
            accountPlacement: true, accountLifetime: lifetime, accountManifest: plugin.manifest, accountActivate: activateAccount,
            artifactGraph: PluginUiArtifactsManifestEntryV2Schema.parse({ ...CLIENT_ACTION_ARTIFACT_GRAPH,
                artifactId: target.artifactId, executable: { exports: [target.exportName] }, entry,
                files: CLIENT_ACTION_ARTIFACT_GRAPH.files.map(file => ({ ...file, relativePath: entry })),
            }),
        });
        const execute = createFrontDoorActionExecute(createActionExecutor(createActionExecutorBoundaryFixture({
            artifactAction: createUiArtifactAction(account),
            // The person's press saves the Work without a second Ask.
            readActionsSettings: () => normalizeActionsSettingsV1({ v: 1 }),
        })));
        const requestSurface = { ...COMPOSED_SURFACE, pluginId: DESIGN_PLUGIN_ID, contributionId: DESIGN_STUDIO_ID };
        const host = createPluginSurfaceActionHostApi({ surfaceContext: requestSurface, callerPageOrigin: { kind: 'account' },
            callerBinding: { pluginId: DESIGN_PLUGIN_ID, contributionLocalId: requestSurface.contributionId,
                occurrenceId: activation.action.occurrenceId, pluginVersion: plugin.manifest.version },
            actionAccountLifetime: lifetime, clientAction: {},
            resolveContributedAction: identity => activation.projection.actionsById[buildQualifiedPluginContributionKey(identity)] ?? null,
            hostAction: { execute, context: { serverId, runtimeAccountId: lifetime.scope.accountId, authority: 'present_user' } },
        });
        const dom = new JSDOM('<main></main>', { url: 'https://studio-work.test' });
        Object.defineProperty(dom.window, 'innerWidth', { value: 1440 });
        for (const key of ['window', 'document', 'HTMLElement', 'HTMLInputElement', 'HTMLTextAreaElement', 'Element', 'Node', 'ShadowRoot', 'MouseEvent', 'CustomEvent', 'DOMParser', 'XMLSerializer', 'HTMLImageElement', 'HTMLButtonElement', 'HTMLDivElement', 'SVGElement', 'MutationObserver', 'getComputedStyle'] as const) {
            vi.stubGlobal(key, key === 'getComputedStyle' ? dom.window.getComputedStyle.bind(dom.window) : dom.window[key]);
        }
        vi.stubGlobal('innerWidth', 1440);
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        const view = new AbortController();
        let carrier: Awaited<ReturnType<typeof physicalHostApiCarrier>> | undefined;
        let detach: (() => void) | undefined;
        accountBrowserRelay.enabled = true;
        nestedActionConfirmation.onShow = approve => approve();
        try {
            expect((await activation.composition.reconcile([activation.activation])).map(attempt => attempt.result))
                .toEqual([{ ok: true }]);
            const surface = createPluginSurfaceContextFixture({ accountEncryptionMode: 'plain', accountScope: lifetime.scope,
                target: { kind: 'app' }, mount: { kind: 'destination', destination: {
                    pluginId: DESIGN_PLUGIN_ID, localId: DESIGN_STUDIO_ID,
                }, container: 'appPage' },
            });
            carrier = await physicalHostApiCarrier('hosted-web', host, lifetime.isCurrent, 'plain', requestSurface, true, surface);
            const api = carrier.api;
            Reflect.set(globalThis, 'window', dom.window);
            const { mountDesignEditor } = await import('../../../../../../packages/plugins/design/src/ui/mountDesignEditor');
            const readWork = () => readDesignWorkDocument((id, input, options) => api.executeAction(id, input, options),
                undefined, created.artifactId, {}, { signal: view.signal });
            const reopen = async () => {
                const { artifact, work } = await readWork();
                expect(artifact.access).toBe('edit');
                return { artifactId: artifact.artifactId, revision: artifact.revision,
                    title: typeof artifact.header.title === 'string' ? artifact.header.title : '',
                    canEdit: hasResourceAccessLevelV1(artifact.access, 'edit'), work };
            };
            const opened = await reopen();
            expect(opened).toMatchObject({ canEdit: true, revision: created.revision });
            expect(opened.work.frames['frame-1']?.layerTree.roots).toEqual([]);
            const edited = vi.fn((input: PluginUiJsonValueV1, options?: Parameters<typeof api.executeAction>[2]) =>
                api.executeAction(DESIGN_ACTION_IDS.edit, input, options));
            const element = document.querySelector<HTMLElement>('main')!;
            const status: string[] = [];
            await domAct(async () => { detach = mountDesignEditor({
                element, signal: view.signal, serverId: lifetime.scope.serverId, chrome: 'studio', opened, reopen,
                executeAction: (id, input, options) => id === DESIGN_ACTION_IDS.edit ? edited(input, options) : api.executeAction(id, input, options),
                onStatus: message => status.push(message),
            }); });
            const readsSince = homes.requests.length;
            const textTool = element.querySelector<HTMLButtonElement>('button[aria-label="Text"]');
            expect(textTool).toBeTruthy();
            await domAct(async () => textTool!.click());
            const canvas = element.querySelector('.dce-canvas')!;
            await domAct(async () => {
                for (const type of ['pointerdown', 'pointerup'] as const) {
                    const event = new MouseEvent(type, { bubbles: true, composed: true, cancelable: true,
                        clientX: 76, clientY: 134, button: 0, buttons: type === 'pointerdown' ? 1 : 0 });
                    Object.defineProperty(event, 'pointerId', { value: 1 });
                    canvas.dispatchEvent(event);
                }
            });
            await vi.waitFor(() => expect(edited.mock.results, status.join('\n')).toHaveLength(1));
            const settlement = await settleComposed(edited.mock.results[0]!.value);
            expect(settlement, JSON.stringify(settlement)).toMatchObject({
                settled: 'fulfilled', result: { verdict: 'committed', artifactId: created.artifactId,
                    revision: { bodyVersion: created.revision.bodyVersion + 1 } },
            });
            const editRequests = homes.requests.slice(readsSince);
            expect(ceilings).toEqual([null]);
            const workWrites = () => homes.requestsFor(writePath).filter(request => request.method === 'POST');
            const isWrite = (request: (typeof editRequests)[number]) => request.method === 'POST' && request.path === writePath;
            expect(editRequests.filter(isWrite).map(request => request.token === memberToken))
                .toEqual([true]);
            const writeIndex = editRequests.findIndex(isWrite);
            // The plaintext Home serves this Work body on the single-Artifact endpoint.
            const workBodies = (requests: typeof editRequests) => requests.filter(request => request.method === 'GET' && request.path === writePath);
            const saved = await reopen();
            expect(settlement).toMatchObject({ result: { revision: saved.revision } });
            expect(Object.values(saved.work.frames['frame-1']!.layerTree.nodes))
                .toContainEqual({ kind: 'text', text: 'Text' });

            const writes = workWrites().length;
            const stale = await settleComposed(api.executeAction(DESIGN_ACTION_IDS.edit, edited.mock.calls[0]![0]));
            expect(stale).toMatchObject({ settled: 'rejected', code: 'version_mismatch' });
            expect(workWrites()).toHaveLength(writes);
            expect((await reopen()).revision).toEqual(saved.revision);

            expect(workBodies(editRequests.slice(writeIndex + 1)), 'The direct acknowledgement folds the scene without reopening it').toHaveLength(0);
            expect(workBodies(editRequests.slice(0, writeIndex)), 'One Design open and one Artifact admission feed the same write').toHaveLength(2);

            // Serve the committed version to the real revision reader using the bytes persisted by the write.
            homes.answer(serverId, `GET ${writePath}/revisions`, {
                select: () => {
                    const row = artifacts.read(created.artifactId)!;
                    return { body: { retentionCount: 1, revisions: [{ bodyVersion: row.bodyVersion, body: row.body,
                        createdAt: row.updatedAt, sizeBytes: Buffer.byteLength(row.body!), provenance: row.provenance }] } };
                },
            });
            const assertSavedByMember = async (bodyVersion: number) => {
                const { revisions } = await account.listArtifactRevisions({ artifactId: created.artifactId });
                expect(revisions).toContainEqual(expect.objectContaining({ bodyVersion,
                    provenance: { savedBy: { kind: 'person', accountId: memberId } } }));
            };

            const layer = [...element.querySelectorAll('[data-dce-placement]')]
                .map(placement => placement.shadowRoot?.querySelector<HTMLElement>('[data-sc-layer]')).find(Boolean)!;
            await domAct(async () => {
                layer.dispatchEvent(new dom.window.MouseEvent('dblclick', { bubbles: true, composed: true }));
                expect(layer.getAttribute('contenteditable')).toBe('plaintext-only');
                layer.textContent = 'Text typed by the member';
                layer.dispatchEvent(new dom.window.FocusEvent('blur'));
            });
            await vi.waitFor(() => expect(edited.mock.results, status.join('\n')).toHaveLength(2));
            expect(await settleComposed(edited.mock.results[1]!.value)).toMatchObject({
                settled: 'fulfilled', result: { verdict: 'committed', revision: { bodyVersion: saved.revision.bodyVersion + 1 } },
            });
            const typed = await reopen();
            expect(Object.values(typed.work.frames['frame-1']!.layerTree.nodes))
                .toContainEqual({ kind: 'text', text: 'Text typed by the member' });
            await assertSavedByMember(typed.revision.bodyVersion);

            await domAct(async () => element.querySelector<HTMLButtonElement>('button[aria-label="Undo"]')!.click());
            await vi.waitFor(() => expect(edited.mock.results, status.join('\n')).toHaveLength(3));
            expect(await settleComposed(edited.mock.results[2]!.value)).toMatchObject({
                settled: 'fulfilled', result: { verdict: 'committed', revision: { bodyVersion: typed.revision.bodyVersion + 1 } },
            });
            const undone = await reopen();
            expect(Object.values(undone.work.frames['frame-1']!.layerTree.nodes))
                .toContainEqual({ kind: 'text', text: 'Text' });
            await assertSavedByMember(undone.revision.bodyVersion);
        } finally {
            await domAct(async () => detach?.());
            view.abort();
            await carrier?.dispose();
            dom.window.close();
            vi.unstubAllGlobals();
            accountBrowserRelay.enabled = false;
            nestedActionConfirmation.onShow = null;
            host.dispose?.();
            await activation.composition.unload();
            account.dispose();
            await homes.reset();
        }
    });

    it.each([
        { caller: 'Decline in the open review', prompts: 0, decides: true },
        { caller: 'Accept in the open review', decision: 'accept', prompts: 0, decides: true },
        { caller: 'the open review with a saved Ask', savedAsk: true, prompts: 1, decides: true },
        { caller: 'the open review with a saved Ask declined', savedAsk: true, cancels: true, prompts: 1, decides: false },
        { caller: 'a page that is no longer active', inactive: true, prompts: 0, decides: false },
        { caller: 'another plugin’s active page', foreignPlugin: true, prompts: 0, decides: false },
        { caller: 'an agent', agent: true, prompts: 0, decides: false },
        { caller: 'another person’s Session page', foreignPage: true, prompts: 0, decides: false },
    ])('decides a mounted Design proposal only for the person in its own review ($caller)', async scenario => {
        const { prompts, decides } = scenario;
        const accepting = 'decision' in scenario;
        const { plugin, activateAccount } = await import('../../../../../../packages/plugins/design/src/manifest');
        const { installPortableAccountPluginReleaseForTest } = await import('@/dev/testkit/harness/portableAccountPlugin');
        const { DESIGN_ACTION_IDS, DESIGN_PLUGIN_ID } = await import('../../../../../../packages/plugins/design/src/actions/designActionIds');
        const { CANVAS_EDIT_PROPOSAL_HTTP_PATHS_V1 } = await import('@happier-dev/protocol/artifacts/artifactCollaborationActionsV1');
        const homes = createHomeGovernanceHarness();
        installHomeGovernanceBoundaries(homes);
        await homes.reset();
        const accountId = 'test-account';
        const serverId = await homes.addHome({ name: 'Design proposal Home', serverUrl: 'https://design-proposal.test',
            accountId, currentAccount: true, accountEncryptionMode: 'plain' });
        const lifetime = clientAccountLifetime(serverId);
        const localId = DESIGN_ACTION_IDS.proposalsDecide;
        const installed = await installPortableAccountPluginReleaseForTest({ manifest: plugin.manifest,
            activate: activateAccount, accountLifetime: lifetime });
        const projection = readPluginAccountAvailability(lifetime.scope).readAccountUiProjection();
        const resolveContributedAction = createPluginUiProjectedActionResolver(projection?.actionsById);
        const action = { pluginId: DESIGN_PLUGIN_ID, localId };
        const decision = resolveContributedAction(action);
        if (!decision?.available) throw new Error('Expected the installed Design Account decision');
        const proposalRef = { kind: 'discussion' as const, discussion: { serverId: lifetime.scope.serverId,
            discussionId: 'original-discussion' }, messageId: 'selected-proposal' };
        const result = { proposalRef, docEditProposalDispositionV1: { state: 'declined', decidedBy: { accountId, atMs: 20 } } };
        const declinePath = CANVAS_EDIT_PROPOSAL_HTTP_PATHS_V1.decline;
        // The Home HTTP fixture records the effect. All mounted admission and canvas decision logic run unchanged.
        homes.answer(serverId, `POST ${declinePath}`, { select: input => {
            expect(input).toEqual({ proposalRef });
            return { body: result };
        } });
        const callerId = 'foreignPlugin' in scenario ? 'acme.other-plugin' : DESIGN_PLUGIN_ID;
        const requestSurface = { ...COMPOSED_SURFACE, pluginId: callerId, contributionId: 'design-studio' };
        const previousState = getStorage().getState();
        if ('savedAsk' in scenario) getStorage().setState(state => ({ ...state, settings: { ...state.settings,
            actionsSettingsV1: normalizeActionsSettingsV1({ v: 1, actions: {
                [formatQualifiedPluginActionId(action)]: { approvalRequiredSurfaces: ['ui'] } } }),
        } }));
        const host = createPluginSurfaceActionHostApi({ surfaceContext: requestSurface,
            callerBinding: { pluginId: callerId, contributionLocalId: requestSurface.contributionId,
                occurrenceId: decision.occurrenceId, pluginVersion: plugin.manifest.version },
            callerPageOrigin: { kind: 'account' }, actionAccountLifetime: lifetime, clientAction: {}, resolveContributedAction,
            hostAction: { execute: vi.fn(), context: { serverId, runtimeAccountId: accountId, authority: 'present_user' } },
        });
        const asked = vi.fn((confirm: () => void, cancel: () => void) => 'cancels' in scenario ? cancel() : confirm());
        nestedActionConfirmation.onShow = asked;
        try {
            const input = accepting ? { proposalRef, decision: 'accept', expectedRevision: { headerVersion: 1, bodyVersion: 1 } }
                : { proposalRef, decision: 'decline' };
            if ('agent' in scenario || 'foreignPage' in scenario) {
                // An agent's call, and content on a Session page someone else shares, never carry the active page mark.
                expect(await dispatchPluginSurfaceAction({ action, input, invocationSurface: 'agent' in scenario ? 'agent' : 'ui',
                    clientAction: {}, resolveContributedAction, actionAccountLifetime: lifetime,
                    hostAction: { execute: vi.fn(), context: { serverId, runtimeAccountId: accountId, authority: 'account_automation',
                        ...('foreignPage' in scenario ? { callerSurface: 'foreign_session_html' as const } : {}) } },
                })).toMatchObject({ ok: false });
            } else {
                const carrier = await physicalHostApiCarrier('hosted-web', host, lifetime.isCurrent, 'plain', requestSurface, !('inactive' in scenario));
                try {
                    const outcome = await settleComposed(carrier.api.executeAction(action, input));
                    if (decides && !accepting) expect(outcome).toEqual({ settled: 'fulfilled', result });
                    if (!decides) expect(outcome).toMatchObject({ settled: 'rejected' });
                } finally { await carrier.dispose(); }
            }
            expect(asked).toHaveBeenCalledTimes(prompts);
            expect(homes.requestsFor(declinePath)).toHaveLength(decides && !accepting ? 1 : 0);
            // Accept reaches the decision owner, which reads the committed proposal first.
            expect(homes.requests.some(request => request.path.startsWith('/v1/discussions/original-discussion'))).toBe(accepting);
        } finally {
            getStorage().setState(previousState);
            nestedActionConfirmation.onShow = null;
            host.dispose?.(); await installed.dispose(); clearPluginAccountAvailabilityProjection(); lifetime.retire(); await homes.reset();
        }
    });

    it.each(['Computer', 'Broker'] as const)('records a Social %s publication after the App stops waiting', async route => {
        const [{ PLUGIN_MANIFEST, plugin }, { SOCIAL_ACTIONS, SOCIAL_PLUGIN_ID, SOCIAL_POSTS_PAGE }, { socialAccountActions },
            { scheduledPosts }, { createInMemoryAccountCollection, PLUGIN_COLLECTION_ROW_RECENCY_INDEX_V1 }, { createPluginTestkit },
            { installPortableAccountPluginReleaseForTest }] = await Promise.all([
            import('../../../../../../packages/plugins/social/src/manifest'),
            import('@happier-dev/plugins-social/action-ids'),
            import('../../../../../../packages/plugins/social/src/socialAccountActions'),
            import('../../../../../../packages/plugins/social/src/postRecords'),
            import('@happier-dev/plugin-sdk/collections'),
            import('@happier-dev/plugin-sdk/testing'),
            import('@/dev/testkit/harness/portableAccountPlugin'),
        ]);
        const homes = createHomeGovernanceHarness();
        installHomeGovernanceBoundaries(homes);
        await homes.reset();
        const accountId = 'test-account';
        const serverUrl = 'https://social-disconnect.test';
        const credentials = { token: createAccountTokenForTests(accountId, { currentAccount: true }) };
        await network.addHome(serverUrl, accountId, { credentials });
        const serverId = await homes.addHome({ name: 'Social Home', serverUrl, credentials,
            accountId, currentAccount: true, accountEncryptionMode: 'plain' });
        const lifetime = clientAccountLifetime(serverId);
        const machineId = 'social-machine';
        if (route === 'Computer') {
            const { createPlainMachineRowFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
            homes.answer(serverId, `/v1/machines/${machineId}`, {
                body: { machine: createPlainMachineRowFixture({ id: machineId, accountId }) },
            });
            await publishManageMachine(lifetime.scope, machineId);
        }
        const account = { service: { pluginId: SOCIAL_PLUGIN_ID, localId: route === 'Broker' ? 'x' : 'mastodon' }, accountId: 'publisher' };
        const post = { id: 'public-post', url: 'https://publisher.test/@fixture/public-post' };
        const firstPart = { text: 'Keep the receipt' };
        const parts = route === 'Broker' ? [firstPart, { text: 'A reply to finish later' }] : [firstPart];
        const outcome = route === 'Broker'
            ? { status: 'partial' as const, posts: [post], failedIndex: 1, cause: { code: 'rate_limited' } }
            : { status: 'published' as const, posts: [post] };
        const sent = Promise.withResolvers<void>();
        const releaseProvider = Promise.withResolvers<void>();
        let sends = 0;
        const publishAtProvider = async () => {
            sends += 1;
            sent.resolve();
            // The provider can finish sending after the App leaves.
            await releaseProvider.promise;
        };

        // This fixture represents the retained collection behind both hosts.
        const { collection } = createInMemoryAccountCollection({ definition: scheduledPosts, pluginId: SOCIAL_PLUGIN_ID });
        const put = async (value: Parameters<typeof collection.put>[0], options: Parameters<typeof collection.put>[1]) => {
            options.signal?.throwIfAborted();
            return collection.put(value, options);
        };
        type AccountStorage = Parameters<PluginAccountActionHandler>[1]['services']['storage']['account'];
        const retainedCollection = { ...collection, put };
        const bindCollection: AccountStorage['collection'] = definition => {
            expect(definition.id).toBe(scheduledPosts.id);
            // The testkit's in-memory adapter erases the admitted definition's row type.
            return retainedCollection as unknown as import('@happier-dev/plugin-sdk/collections').PluginAccountCollectionForDefinition<typeof definition>;
        };
        const getBinding: Parameters<PluginAccountActionHandler>[1]['services']['connectedAccounts']['getBinding'] = async purpose => ({
            purpose, account, service: account.service, target: { kind: 'account', displayName: 'Fixture' },
            ...(route === 'Broker' ? { secretLocation: 'broker' as const } : {}),
        });
        const computer = route === 'Computer' ? await createPluginTestkit({ manifest: PLUGIN_MANIFEST, module: plugin, services: {
            storage: { account: { collection: bindCollection } },
            connectedAccounts: {
                getBinding,
                async materialize() {
                    return { kind: 'environment', env: { HAPPIER_SOCIAL_GRANT: JSON.stringify({
                        origin: 'https://publisher.test', token: 'access', scopes: [],
                        identity: { id: 'publisher', handle: 'fixture', displayName: 'Fixture', profileUrl: 'https://publisher.test/@fixture' },
                    }) } };
                },
            },
            http: {
                async request(request: import('@happier-dev/plugin-sdk/http').HttpRequest) {
                    await publishAtProvider();
                    return { status: 200, finalUrl: request.url, headers: {}, body: Buffer.from(JSON.stringify(post)) };
                },
            },
        } as NonNullable<Parameters<typeof createPluginTestkit>[0]['services']> }) : null;
        onTestFinished(() => computer?.dispose());

        const publish = socialAccountActions[SOCIAL_ACTIONS.publish];
        let accountWork: ReturnType<typeof publish.run> | undefined;
        const { activateAccount } = definePlugin({ id: SOCIAL_PLUGIN_ID, version: PLUGIN_MANIFEST.version, displayName: 'Social',
            actions: { ...socialAccountActions, [SOCIAL_ACTIONS.publish]: { ...publish, run(input, context) {
                accountWork = publish.run(input, { ...context, services: { ...context.services,
                    storage: { account: { ...context.services.storage.account, collection: bindCollection } },
                    connectedAccounts: { ...context.services.connectedAccounts, getBinding },
                    actions: { ...context.services.actions, ...(route === 'Broker' ? {
                        cloudSocialSchedule: {
                            async review() { throw new Error('Immediate publication requested a schedule'); },
                            async withdraw() { throw new Error('Immediate publication withdrew a schedule'); },
                            async publish(request) {
                                expect(request.targets).toEqual([{ account, parts }]);
                                await publishAtProvider();
                                return { operationId: request.operationId, targets: [{
                                    entryDigest: 'fixture-entry', reviewedPartsDigest: 'fixture-parts',
                                    outcome: { ...outcome, publishedAt: context.invokedAtMs },
                                }] };
                            },
                        },
                    } : {}) },
                } });
                return accountWork;
            } } } });
        const installed = await installPortableAccountPluginReleaseForTest({ manifest: PLUGIN_MANIFEST,
            activate: activateAccount, accountLifetime: lifetime });
        onTestFinished(async () => { await installed.dispose(); clearPluginAccountAvailabilityProjection(); lifetime.retire(); await homes.reset(); });
        const identity = { pluginId: SOCIAL_PLUGIN_ID, localId: SOCIAL_ACTIONS.publish };
        const computerId = { pluginId: SOCIAL_PLUGIN_ID, localId: SOCIAL_ACTIONS.publishOnComputer };
        const computerQualifiedId = buildQualifiedPluginContributionKey(computerId);
        const ingested = ingestPluginManifestV2(PLUGIN_MANIFEST);
        if (!ingested.ok) throw new Error('Expected the authored Social manifest to ingest');
        const computerDeclaration = ingested.manifest.contributes.actions.find(action => action.id === computerId.localId);
        if (!computerDeclaration?.inputSchema || !computerDeclaration.operation) throw new Error('Expected the observable Computer send');
        const projectedComputer = PluginProjectedActionV2Schema.parse({ ...resolveDaemonTargetAction(computerId),
            scopes: computerDeclaration.scopes, surfaces: computerDeclaration.surfaces, dangerLevel: computerDeclaration.dangerLevel,
            confirmation: computerDeclaration.confirmation, confirmationWhen: computerDeclaration.confirmationWhen,
            operation: computerDeclaration.operation,
        });
        clientActionSchemasByQualifiedId.set(computerQualifiedId, { inputSchema: computerDeclaration.inputSchema });
        onTestFinished(() => { clientActionSchemasByQualifiedId.delete(computerQualifiedId); });
        const accountProjection = readPluginAccountAvailability(lifetime.scope).readAccountUiProjection();
        const resolveAccountAction = createPluginUiProjectedActionResolver(accountProjection?.actionsById);
        const parent = resolveAccountAction(identity);
        if (!parent?.available) throw new Error('Expected the installed Social publish Action');
        const resolveContributedAction = (action: PluginContributionIdentityV1) => resolveAccountAction(action)
            ?? (buildQualifiedPluginContributionKey(action) === computerQualifiedId ? projectedComputer : null);
        const execute = vi.fn<PluginSurfaceContributedActionTransport>(async (_machine, request) => {
            if (!computer) throw new Error('Broker publication reached the Computer');
            expect(request).toMatchObject({ qualifiedActionId: computerQualifiedId, invocation: { kind: 'clientPluginAction' } });
            const result = await computer.invokeAction(computerId.localId, PluginUiJsonValueV1Schema.parse(request.input), {
                surface: 'plugin', signal: request.signal,
            });
            return { supported: true, result: { ok: true, result } };
        });
        const requestSurface = { ...COMPOSED_SURFACE, pluginId: SOCIAL_PLUGIN_ID, contributionId: SOCIAL_POSTS_PAGE };
        const host = createPluginSurfaceActionHostApi({ surfaceContext: requestSurface, callerPageOrigin: { kind: 'account' },
            callerBinding: { pluginId: SOCIAL_PLUGIN_ID, contributionLocalId: SOCIAL_POSTS_PAGE,
                occurrenceId: parent.occurrenceId, pluginVersion: PLUGIN_MANIFEST.version },
            actionAccountLifetime: lifetime, clientAction: {}, resolveContributedAction,
            contributedAction: { machineId, serverId, accountLifetime: lifetime, execute },
            hostAction: { execute: vi.fn(), context: { serverId, runtimeAccountId: accountId, authority: 'present_user' } },
        });
        const caller = new AbortController();
        const prior = getStorage().getState();
        getStorage().setState(state => ({ ...state, settings: { ...state.settings, actionsSettingsV1: normalizeActionsSettingsV1({ v: 1, actions: {} }) } }));
        try {
            const surface = createPluginSurfaceContextFixture({ accountEncryptionMode: 'plain', mount: { kind: 'destination',
                destination: { pluginId: SOCIAL_PLUGIN_ID, localId: SOCIAL_POSTS_PAGE }, container: 'appPage' }, target: { kind: 'app' } });
            const carrier = await physicalHostApiCarrier('hosted-web', host, lifetime.isCurrent, 'plain', requestSurface, true, surface);
            try {
                const waiting = settleComposed(carrier.api.executeAction(identity, { parts }, { signal: caller.signal }));
                expect(await Promise.race([sent.promise.then(() => 'provider started'), waiting])).toBe('provider started');
                caller.abort();
                expect(await waiting).toMatchObject({ settled: 'rejected' });
                releaseProvider.resolve();
                if (!accountWork) throw new Error('Expected the admitted Account Action to start');
                await expect(accountWork).resolves.toEqual(outcome);
                expect(sends).toBe(1);
                expect(execute).toHaveBeenCalledTimes(route === 'Computer' ? 1 : 0);
                const stored = await collection.query({ index: PLUGIN_COLLECTION_ROW_RECENCY_INDEX_V1, order: 'desc' });
                expect(stored.rows.map(row => row.value)).toEqual([
                    expect.objectContaining({ account, parts, outcome: expect.objectContaining(outcome) }),
                ]);
            } finally { caller.abort(); releaseProvider.resolve(); await carrier.dispose(); }
        } finally {
            await Promise.allSettled([accountWork]);
            getStorage().setState(prior);
            host.dispose?.();
        }
    });

    it('passes the Broker signing service to a settled press in the active Social page', async () => {
        const [{ PLUGIN_MANIFEST }, { SOCIAL_ACTIONS, SOCIAL_PLUGIN_ID, SOCIAL_POSTS_PAGE }, { socialAccountActions },
            { installPortableAccountPluginReleaseForTest }, { useExecutePluginAction }, { PluginUiProvider }] = await Promise.all([
            import('../../../../../../packages/plugins/social/src/manifest'),
            import('@happier-dev/plugins-social/action-ids'),
            import('../../../../../../packages/plugins/social/src/socialAccountActions'),
            import('@/dev/testkit/harness/portableAccountPlugin'),
            import('@happier-dev/plugin-ui'),
            import('@happier-dev/plugin-ui/advanced'),
        ]);
        const homes = createHomeGovernanceHarness();
        installHomeGovernanceBoundaries(homes);
        await homes.reset();
        const accountId = 'test-account';
        const serverId = await homes.addHome({ name: 'Social Home', serverUrl: 'https://social-press.test',
            accountId, currentAccount: true, accountEncryptionMode: 'plain' });
        const lifetime = clientAccountLifetime(serverId);
        const previousState = getStorage().getState();
        const localId = SOCIAL_ACTIONS.scheduledCancel;
        const effect = vi.fn<PluginAccountActionHandler>((_input, context) => ({
            signerAvailable: !!context.services.actions.cloudSocialSchedule,
        }));
        const { activateAccount } = definePlugin({ id: SOCIAL_PLUGIN_ID, version: PLUGIN_MANIFEST.version, displayName: 'Social',
            actions: { ...socialAccountActions, [localId]: { ...socialAccountActions[localId], run: effect } } });
        const installed = await installPortableAccountPluginReleaseForTest({ manifest: PLUGIN_MANIFEST,
            activate: activateAccount, accountLifetime: lifetime });
        const projection = readPluginAccountAvailability(lifetime.scope).readAccountUiProjection();
        const resolveContributedAction = createPluginUiProjectedActionResolver(projection?.actionsById);
        const action = { pluginId: SOCIAL_PLUGIN_ID, localId };
        const declaration = resolveContributedAction(action);
        if (!declaration?.available) throw new Error('Expected the installed Social Account action');
        const requestSurface = { ...COMPOSED_SURFACE, pluginId: SOCIAL_PLUGIN_ID, contributionId: SOCIAL_POSTS_PAGE };
        const host = createPluginSurfaceActionHostApi({ surfaceContext: requestSurface,
            callerBinding: { pluginId: SOCIAL_PLUGIN_ID, contributionLocalId: requestSurface.contributionId,
                occurrenceId: declaration.occurrenceId, pluginVersion: PLUGIN_MANIFEST.version },
            callerPageOrigin: { kind: 'account' }, actionAccountLifetime: lifetime, clientAction: {}, resolveContributedAction,
            hostAction: { execute: vi.fn(), context: { serverId, runtimeAccountId: accountId, authority: 'present_user' } },
        });
        const asked = vi.fn((approve: () => void) => approve());
        nestedActionConfirmation.onShow = asked;
        try {
            const surface = createPluginSurfaceContextFixture({ accountEncryptionMode: 'plain', mount: { kind: 'destination',
                destination: { pluginId: SOCIAL_PLUGIN_ID, localId: SOCIAL_POSTS_PAGE }, container: 'appPage' }, target: { kind: 'app' } });
            const carrier = await physicalHostApiCarrier('hosted-web', host, lifetime.isCurrent, 'plain', requestSurface, true, surface);
            try {
                const hook = await renderHook(() => useExecutePluginAction(action), {
                    wrapper: ({ children }) => React.createElement(PluginUiProvider, { context: surface, hostApi: carrier.api }, children),
                });
                try {
                    const press = async () => {
                        await act(async () => { await hook.getCurrent().execute({ scheduledPostId: 'schedule-1' }); });
                        return hook.getCurrent().execution;
                    };
                    expect(await press()).toMatchObject({ status: 'success', result: { signerAvailable: true } });
                    expect(asked).toHaveBeenCalledTimes(0);
                    getStorage().setState(state => ({ ...state, settings: { ...state.settings, actionsSettingsV1: normalizeActionsSettingsV1({ v: 1,
                        actions: { [formatQualifiedPluginActionId(action)]: { approvalRequiredSurfaces: ['ui'] } },
                    }) } }));
                    expect(await press()).toMatchObject({ status: 'success', result: { signerAvailable: true } });
                    expect(asked).toHaveBeenCalledTimes(1);
                    getStorage().setState(state => ({ ...state, settings: { ...state.settings, actionsSettingsV1: normalizeActionsSettingsV1({ v: 1,
                        actions: { [formatQualifiedPluginActionId(action)]: { enabled: false } },
                    }) } }));
                    expect(await press()).toMatchObject({ status: 'error' });
                    expect(asked).toHaveBeenCalledTimes(1);
                    expect(effect).toHaveBeenCalledTimes(2);
                } finally { await hook.unmount(); }
            } finally { await carrier.dispose(); }
        } finally {
            getStorage().setState(previousState);
            nestedActionConfirmation.onShow = null;
            host.dispose?.(); await installed.dispose(); clearPluginAccountAvailabilityProjection(); lifetime.retire(); await homes.reset();
        }
    });

    it.each(['no Machine', 'connected own Machine'] as const)(
        'creates a Work through the real Artifact owner with %s', async inventory => {
        const { plugin } = await import('../../../../../../packages/plugins/design/src/manifest');
        const { designActions } = await import('../../../../../../packages/plugins/design/src/actions/designActions');
        const { DESIGN_ACTION_IDS, DESIGN_PLUGIN_ID } = await import('../../../../../../packages/plugins/design/src/actions/designActionIds');
        const { createStarterDesignWork } = await import('../../../../../../packages/plugins/design/src/ui/native/designNativeActions');
        const { ArtifactActionOutputSchemasV1 } = await import('@happier-dev/protocol/artifacts/artifactActionsV1');
        const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
        const { createUiArtifactAction } = await import('@/sync/ops/actions/artifactActionDeps');
        const { createFrontDoorActionExecute } = await import('@/sync/ops/actions/frontDoorRuntimeActionExecutor');
        const { publishMachineInventoryForTest } = await import('@/dev/testkit/harness/machinePresence');
        const { createHydratedPlainMachineFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
        const homes = createHomeGovernanceHarness();
        installHomeGovernanceBoundaries(homes);
        await homes.reset();
        const serverId = await homes.addHome({ name: 'Design creator', serverUrl: 'https://design-creator.test',
            accountId: 'test-account', currentAccount: true, accountEncryptionMode: 'plain' });
        const lifetime = clientAccountLifetime(serverId);
        const account = await captureLazyActionAccountContext(serverId);
        const localId = DESIGN_ACTION_IDS.create;
        const declaration = PluginActionContributionV2Schema.parse(plugin.manifest.contributes.actions.find(action => action.id === localId));
        if (declaration.execution.target !== 'account') throw new Error('Expected the shipped Account create Action');
        const target = declaration.execution.account;
        const entry = `react-native/${target.artifactId}/entry.cjs.bundle`;
        // Reuse the shipped declaration and handler. Only executable loading and
        // Home HTTP are substituted; placement, admission and Artifact writes stay real.
        const activation = createClientActionActivation({ pluginId: DESIGN_PLUGIN_ID, pluginVersion: plugin.manifest.version, localId,
            accountPlacement: true, accountLifetime: lifetime, accountActionDeclaration: declaration,
            confirmationWhen: declaration.confirmationWhen, dangerLevel: declaration.dangerLevel,
            readOnly: declaration.readOnly, inputSchema: declaration.inputSchema,
            accountHandler: designActions[localId].run,
            artifactGraph: PluginUiArtifactsManifestEntryV2Schema.parse({ ...CLIENT_ACTION_ARTIFACT_GRAPH,
                artifactId: target.artifactId, executable: { exports: [target.exportName] }, entry,
                files: CLIENT_ACTION_ARTIFACT_GRAPH.files.map(file => ({ ...file, relativePath: entry })),
            }),
        });
        const execute = createFrontDoorActionExecute(createActionExecutor(createActionExecutorBoundaryFixture({
            artifactAction: createUiArtifactAction(account),
            // The person's press creates the Work without a second Ask.
            readActionsSettings: () => normalizeActionsSettingsV1({ v: 1 }),
        })));
        const requestSurface = { ...COMPOSED_SURFACE, pluginId: DESIGN_PLUGIN_ID, contributionId: 'design-home-native' };
        const host = createPluginSurfaceActionHostApi({ surfaceContext: requestSurface, callerPageOrigin: { kind: 'account' },
            callerBinding: { pluginId: DESIGN_PLUGIN_ID, contributionLocalId: requestSurface.contributionId,
                occurrenceId: activation.action.occurrenceId, pluginVersion: plugin.manifest.version },
            actionAccountLifetime: lifetime, clientAction: {}, resolveContributedAction: resolveExactClientAction(activation.action),
            hostAction: { execute, context: { serverId, runtimeAccountId: lifetime.scope.accountId, authority: 'present_user' } },
        });
        nestedActionConfirmation.onShow = approve => approve();
        try {
            await publishMachineInventoryForTest(lifetime.scope, inventory === 'no Machine' ? [] : [
                createHydratedPlainMachineFixture({ id: 'design-creators-own-machine', accountId: lifetime.scope.accountId,
                    machine: { activeAt: Date.now() } }),
            ]);
            expect((await activation.composition.reconcile([activation.activation])).map(attempt => attempt.result))
                .toEqual([{ ok: true }]);
            const carrier = await physicalHostApiCarrier('react-native', host, lifetime.isCurrent, 'plain', requestSurface, true);
            try {
                // The native HTTP host is the same-fixture positive control. The
                // browser must retain the exact mounted create intent without a daemon.
                for (const httpHost of ['native', 'browser'] as const) {
                    accountBrowserRelay.enabled = httpHost === 'browser';
                    const outcome = await settleComposed(carrier.api.executeAction({ pluginId: DESIGN_PLUGIN_ID, localId }, {
                        title: 'Untitled design', work: createStarterDesignWork(),
                    }));
                    expect(outcome, `${httpHost}: ${JSON.stringify(outcome)}`).toMatchObject({ settled: 'fulfilled' });
                    if (outcome.settled !== 'fulfilled') throw new Error('Design create did not settle successfully');
                    const created = ArtifactActionOutputSchemasV1['artifact.create'].parse(outcome.result);
                    const artifact = await account.readArtifact(created.artifactId);
                    expect(artifact).toMatchObject({ isDecrypted: true, ownerAccountId: lifetime.scope.accountId,
                        header: { title: 'Untitled design' } });
                    if (!artifact?.isDecrypted || typeof artifact.body !== 'string') throw new Error('Created Work is unavailable');
                    expect(JSON.parse(artifact.body)).toMatchObject({ roots: ['page-1'], frames: { 'frame-1': { frameId: 'frame-1' } } });
                    const row = homes.artifacts(serverId).read(created.artifactId)!;
                    expect(row.bodyVersion).toBe(1);
                    homes.answer(serverId, `GET /v1/artifacts/${created.artifactId}/revisions`, {
                        body: { retentionCount: 1, revisions: [{ bodyVersion: row.bodyVersion, body: row.body,
                            createdAt: row.updatedAt, sizeBytes: Buffer.byteLength(row.body!), provenance: row.provenance }] },
                    });
                    await expect(account.listArtifactRevisions({ artifactId: created.artifactId })).resolves.toMatchObject({
                        revisions: [{ bodyVersion: 1, provenance: { savedBy: { kind: 'person', accountId: lifetime.scope.accountId } } }],
                    });
                }
            } finally { await carrier.dispose(); }
        } finally {
            accountBrowserRelay.enabled = false;
            nestedActionConfirmation.onShow = null;
            await publishMachineInventoryForTest(lifetime.scope, []);
            host.dispose?.(); await activation.composition.unload(); account.dispose(); lifetime.retire(); await homes.reset();
        }
    });
});

it.each([
    { operation: 'create', decision: 'approve', retire: false },
    { operation: 'recipient duplicate', decision: 'approve', retire: false },
    { operation: 'image', decision: 'approve', retire: false },
    { operation: 'image', decision: 'reject', retire: false },
    { operation: 'project link', decision: 'approve', retire: false },
    { operation: 'project link', decision: 'reject', retire: false },
    { operation: 'project unlink', decision: 'approve', retire: false },
    { operation: 'project unlink', decision: 'reject', retire: false },
    { operation: 'image under retired Account', decision: 'approve', retire: true },
    { operation: 'image with sibling upload', decision: 'approve', retire: false },
] as const)('settles the mounted Design $operation after its Artifact child decision ($decision)', async ({ operation, decision, retire }) => {
    const { plugin } = await import('../../../../../../packages/plugins/design/src/manifest');
    const { designActions } = await import('../../../../../../packages/plugins/design/src/actions/designActions');
    const { designMediaActions } = await import('../../../../../../packages/plugins/design/src/actions/designMediaActions');
    const { designWorkDocument } = await import('../../../../../../packages/plugins/design/src/artifacts/designWorkCreation');
    const { decodeDesignPackageV1 } = await import('../../../../../../packages/plugins/design/src/artifacts/designPackageV1');
    const { DESIGN_ACTION_IDS, DESIGN_PLUGIN_ID } = await import('../../../../../../packages/plugins/design/src/actions/designActionIds');
    const { createStarterDesignWork } = await import('../../../../../../packages/plugins/design/src/ui/native/designNativeActions');
    const { ArtifactActionInputSchemasV1, ArtifactActionOutputSchemasV1 } = await import('@happier-dev/protocol/artifacts/artifactActionsV1');
    const { ARTIFACT_UPLOAD_PATH_V1, decodeArtifactUploadMetadataV1 } = await import('@happier-dev/transfers');
    const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
    const { scopedHomeActionExecutor } = await import('@/sync/ops/actions/scopedHomeActionExecutor');
    const { captureActiveServerAccountScopeLifetime, retireActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
    const homes = createHomeGovernanceHarness();
    installHomeGovernanceBoundaries(homes);
    await homes.reset();
    const duplicating = operation === 'recipient duplicate';
    const unlinkingProject = operation === 'project unlink';
    const changingProject = operation === 'project link' || unlinkingProject;
    const project = { projectKey: crypto.randomUUID(), projectSourceId: `project-${crypto.randomUUID()}` };
    const sourceAccountId = duplicating ? 'owner-account' : 'test-account';
    const actorAccountId = duplicating ? 'recipient-account' : sourceAccountId;
    const serverUrl = 'https://design-approval.test';
    const serverId = await homes.addHome({ name: 'Design approval', serverUrl,
        accountId: sourceAccountId, currentAccount: true, accountEncryptionMode: 'plain' });
    const artifacts = homes.artifacts(serverId);
    const sourceContext = { serverId, expectedAccountId: sourceAccountId,
        authority: 'present_user' as const, surface: 'ui' as const, actionCaller: { kind: 'host' as const } };
    const work = createStarterDesignWork();
    const initial = operation === 'create' ? null : designWorkDocument({
        title: 'Existing Work', work, ...(unlinkingProject ? project : {}),
    });
    const sourceExecute = scopedHomeActionExecutor({ serverId, accountId: sourceAccountId });
    const seed = initial && await sourceExecute('artifact.create', { header: initial.header, body: initial.snapshot, filing: initial.filing }, sourceContext);
    if (seed && !seed.ok) throw new Error(JSON.stringify(seed));
    const source = seed && ArtifactActionOutputSchemasV1['artifact.create'].parse(seed.result);
    if (duplicating && source) {
        artifacts.seedAccountGrant(source.artifactId, actorAccountId, 'view');
        await homes.switchAccount(serverId, actorAccountId, { currentAccount: true });
    }
    const account = await captureLazyActionAccountContext(serverId);
    if (retire) {
        const { getAppliedActiveServerSnapshot, isAppliedActiveServerRuntimeAvailable, publishAppliedActiveServerSnapshot }
            = await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');
        const previousScope = getStorage().getState().profileScope;
        const previousSnapshot = getAppliedActiveServerSnapshot();
        const previousAvailable = isAppliedActiveServerRuntimeAvailable();
        onTestFinished(() => {
            retireActiveServerAccountScopeLifetime();
            getStorage().setState({ profileScope: previousScope });
            publishAppliedActiveServerSnapshot(previousSnapshot, previousAvailable);
        });
        getStorage().setState({ profileScope: { serverId, accountId: actorAccountId } });
        publishAppliedActiveServerSnapshot({ serverId, serverUrl, generation: 0 });
    }
    const lifetime = retire ? captureActiveServerAccountScopeLifetime() : clientAccountLifetime(serverId, actorAccountId);
    if (!lifetime?.isCurrent()) throw new Error('The originating Account lifetime is unavailable');
    expect(lifetime.scope).toEqual({ serverId, accountId: actorAccountId });
    const accountContext = { ...sourceContext, expectedAccountId: actorAccountId };
    const decide = scopedHomeActionExecutor(lifetime.scope);
    const created = !duplicating ? source : null;
    const storedAssets: string[] = [];
    if (created) homes.answer(serverId, `POST ${ARTIFACT_UPLOAD_PATH_V1}`, { async select(_input, { init }) {
        // The Home fixture serves JSON Artifact CAS. Decode the real binary request at the HTTP boundary.
        const body = init?.body;
        const frame = body && typeof body === 'object' && 'uri' in body && typeof body.uri === 'string'
            ? await new (await import('expo-file-system')).File(body.uri).bytes()
            : new Uint8Array(await new Response(body).arrayBuffer());
        const separator = frame.indexOf(10);
        const metadata = decodeArtifactUploadMetadataV1(frame.subarray(0, separator));
        if (metadata.kind !== 'update' || metadata.t !== 'plain' || metadata.artifactId !== created.artifactId) {
            return { status: 400, body: { error: 'invalid_parameters' } };
        }
        const { header, expectedHeaderVersion, body: storedBody, expectedBodyVersion, updateOperationId } = metadata;
        const response = await artifacts.handle(`/v1/artifacts/${metadata.artifactId}`, { method: 'POST',
            body: JSON.stringify({ header, expectedHeaderVersion, body: storedBody, expectedBodyVersion, updateOperationId }),
        });
        if (!response) throw new Error('Artifact fixture did not recognize the update');
        const ack: unknown = await response.json();
        if (response.ok && ack && typeof ack === 'object' && Reflect.get(ack, 'success') === true) {
            storedAssets.push(...decodeDesignPackageV1(frame.subarray(separator + 1)).assets.keys());
        }
        return { status: response.status, body: ack };
    } });
    const childId = created ? 'artifact.update' : 'artifact.create';
    await homes.requireActionApproval(serverId, childId, 'plugin');
    const localId = changingProject ? DESIGN_ACTION_IDS.update : created ? DESIGN_ACTION_IDS.assetsAdd
        : duplicating ? DESIGN_ACTION_IDS.duplicate : DESIGN_ACTION_IDS.create;
    const declaration = PluginActionContributionV2Schema.parse(plugin.manifest.contributes.actions.find(action => action.id === localId));
    if (declaration.execution.target !== 'account') throw new Error('Expected the shipped Design Account Action');
    const target = declaration.execution.account;
    const entry = `react-native/${target.artifactId}/entry.cjs.bundle`;
    const mounted = createDeferred<string>();
    const siblingMounted = createDeferred<string>();
    const siblingSettled = createDeferred<ComposedSettlement>();
    const siblingUploadHandle = operation === 'image with sibling upload' ? crypto.randomUUID() : null;
    const siblingSawReader: boolean[] = [];
    const runImage = designMediaActions[DESIGN_ACTION_IDS.assetsAdd].run;
    const accountHandler: PluginAccountActionHandler = siblingUploadHandle && created && initial ? async (value, context) => {
        const sibling = mounted.promise.then(async () => {
            // Both writes reach the same Action and revision before the original reader is used.
            const result = await settleComposed(context.services.actions.execute('artifact.update', {
                artifactId: created.artifactId, expectedRevision: created.revision,
                header: initial.header, uploadHandle: siblingUploadHandle,
            }, { signal: context.signal }));
            siblingSettled.resolve(result);
        });
        const [saved] = await Promise.all([runImage(value, context), sibling]);
        return saved;
    } : changingProject ? designActions[DESIGN_ACTION_IDS.update].run
        : created ? runImage : duplicating ? designActions[DESIGN_ACTION_IDS.duplicate].run : designActions[DESIGN_ACTION_IDS.create].run;
    const activation = createClientActionActivation({ pluginId: DESIGN_PLUGIN_ID, pluginVersion: plugin.manifest.version, localId,
        accountPlacement: true, accountLifetime: lifetime, accountActionDeclaration: declaration,
        confirmationWhen: declaration.confirmationWhen, dangerLevel: declaration.dangerLevel,
        readOnly: declaration.readOnly, inputSchema: declaration.inputSchema,
        accountHandler,
        artifactGraph: PluginUiArtifactsManifestEntryV2Schema.parse({ ...CLIENT_ACTION_ARTIFACT_GRAPH,
            artifactId: target.artifactId, executable: { exports: [target.exportName] }, entry,
            files: CLIENT_ACTION_ARTIFACT_GRAPH.files.map(file => ({ ...file, relativePath: entry })),
        }),
    });
    const requestSurface = { ...COMPOSED_SURFACE, pluginId: DESIGN_PLUGIN_ID, contributionId: 'design-home-native' };
    const executeMounted = scopedHomeActionExecutor(lifetime.scope, {});
    const executeWithSiblingWitness = siblingUploadHandle ? Object.assign(async (...args: Parameters<typeof executeMounted>) => {
        const [id, value, context] = args;
        if (id === 'artifact.update') {
            const update = ArtifactActionInputSchemasV1['artifact.update'].parse(value);
            if ('uploadHandle' in update && update.uploadHandle === siblingUploadHandle) {
                siblingSawReader.push(typeof context?.artifactBinaryTransfer?.consume === 'function');
            }
        }
        return executeMounted(...args);
    }, { confirmed: executeMounted.confirmed, prepare: executeMounted.prepare }) : executeMounted;
    const host = createPluginSurfaceActionHostApi({ surfaceContext: requestSurface,
        callerBinding: { pluginId: DESIGN_PLUGIN_ID, contributionLocalId: requestSurface.contributionId,
            occurrenceId: activation.action.occurrenceId, pluginVersion: plugin.manifest.version },
        callerPageOrigin: { kind: 'account' }, actionAccountLifetime: lifetime, clientAction: {},
        resolveContributedAction: resolveExactClientAction(activation.action),
        hostAction: { execute: executeWithSiblingWitness, context: accountContext },
    });
    const before = artifacts.list().map(row => row.id);
    const stop = homes.subscribe(() => {
        for (const artifact of artifacts.list()) {
            if (before.includes(artifact.id)) continue;
            const parsed = ApprovalRequestV2Schema.safeParse(JSON.parse(artifacts.readPlainBody(artifact.id) ?? 'null'));
            if (!parsed.success || parsed.data.actionId !== childId || parsed.data.status !== 'open') continue;
            const update = siblingUploadHandle && ArtifactActionInputSchemasV1['artifact.update'].safeParse(parsed.data.actionArgs);
            if (update && update.success && 'uploadHandle' in update.data && update.data.uploadHandle === siblingUploadHandle) {
                siblingMounted.resolve(artifact.id);
            } else {
                mounted.resolve(artifact.id);
            }
        }
    });
    nestedActionConfirmation.onShow = approve => approve();
    accountBrowserRelay.enabled = true;
    try {
        expect((await activation.composition.reconcile([activation.activation])).map(attempt => attempt.result)).toEqual([{ ok: true }]);
        const carrier = await physicalHostApiCarrier(duplicating || changingProject ? 'hosted-web' : 'react-native', host, () => lifetime.isCurrent(), 'plain', requestSurface, true);
        try {
            if (changingProject && created) {
                const { JSDOM } = await import('jsdom');
                const { act: domAct } = await import('react');
                const { mountDesignEditor } = await import('../../../../../../packages/plugins/design/src/ui/mountDesignEditor');
                const { readDesignWorkDocument } = await import('../../../../../../packages/plugins/design/src/ui/designArtifactReads');
                const dom = new JSDOM('<main></main>', { url: 'https://studio-work.test' });
                for (const key of ['window', 'document', 'HTMLElement', 'HTMLInputElement', 'Element', 'Node', 'ShadowRoot', 'MouseEvent', 'CustomEvent', 'DOMParser', 'HTMLImageElement', 'HTMLButtonElement', 'SVGElement', 'MutationObserver'] as const) {
                    vi.stubGlobal(key, dom.window[key]);
                }
                vi.stubGlobal('getComputedStyle', dom.window.getComputedStyle.bind(dom.window));
                vi.stubGlobal('innerWidth', 1440);
                vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
                const element = document.querySelector<HTMLElement>('main')!;
                const view = new AbortController();
                const workspaceAddress = { serverId, workspaceId: 'web-checkout', machineId: 'machine', rootPath: '/work/web' };
                const execute: Parameters<typeof mountDesignEditor>[0]['executeAction'] = (id, value, options) => {
                    // The checkout list is a fixture at the Studio host boundary. Artifact reads and writes go through the App.
                    if (id === 'projects.list') return Promise.resolve({ coverage: 'complete', truncated: false, items: [{
                        serverId, rootPath: workspaceAddress.rootPath, machineId: workspaceAddress.machineId,
                        workspaceAddress, label: 'Website', sourceId: project.projectSourceId,
                        projectKey: { serverId, id: project.projectKey }, project: { serverId, projectKey: project.projectKey },
                        hidden: false, pinned: false, listed: true, reachable: true, worktrees: [],
                    }] });
                    return carrier.api.executeAction(id, value, options);
                };
                const reopen = async () => {
                    const { artifact, work } = await readDesignWorkDocument(execute, undefined, created.artifactId, {}, { signal: view.signal });
                    return {
                        artifactId: artifact.artifactId, revision: artifact.revision, work,
                        title: String(artifact.header.title), canEdit: artifact.access === 'owner',
                        projectKey: artifact.provenance?.projectKey,
                    };
                };
                const statuses: { message: string; action?: string }[] = [];
                let detach: (() => void) | undefined;
                const mount = async () => {
                    const opened = await reopen();
                    await domAct(async () => {
                        detach = mountDesignEditor({ element, executeAction: execute, signal: view.signal,
                            serverId, chrome: 'studio', opened, reopen,
                            onStatus: (message, action) => statuses.push({ message, action: action?.label }),
                        });
                    });
                };
                const openPicker = async () => {
                    await domAct(async () => element.querySelector<HTMLButtonElement>('[aria-label="Existing Work: rename or link to a Project"]')!.click());
                    await domAct(async () => element.querySelector<HTMLButtonElement>('.dce-workrows [aria-label^="Project"]')!.click());
                    return [...element.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')];
                };
                const beforeWork = artifacts.read(created.artifactId)!;
                try {
                    await mount();
                    const choices = await openPicker();
                    const choice = choices.find(button => button.textContent?.includes(unlinkingProject ? 'Not linked to a Project' : 'Website'));
                    expect(choice).toBeDefined();
                    await domAct(async () => choice!.click());
                    await vi.waitFor(() => expect(statuses).toContainEqual({
                        message: 'Approve the request to finish updating the design.', action: undefined,
                    }));
                    expect(statuses.map(status => status.action)).not.toContain('Retry');
                    const approvalId = await mounted.promise;
                    const approval = ApprovalRequestV2Schema.parse(JSON.parse(artifacts.readPlainBody(approvalId)!));
                    expect(approval).toMatchObject({ actionId: childId, status: 'open', approval: { flow: 'deferred' },
                        executionOriginV1: { authority: 'account_automation', accountId: actorAccountId,
                            caller: { kind: 'plugin', pluginId: DESIGN_PLUGIN_ID } },
                    });
                    expect(artifacts.list()).toHaveLength(before.length + 1);
                    expect(artifacts.read(created.artifactId)).toEqual(beforeWork);
                    await domAct(async () => { detach?.(); detach = undefined; });

                    // A fresh Inbox executor has no mounted Studio waiter or binary reader.
                    const inbox = scopedHomeActionExecutor({ ...lifetime.scope });
                    expect(await inbox('approval.request.decide', { artifactId: approvalId, decision }, accountContext))
                        .toMatchObject({ ok: true });
                    const afterWork = artifacts.read(created.artifactId)!;
                    expect(afterWork).toMatchObject({
                        headerVersion: beforeWork.headerVersion + (decision === 'approve' ? 1 : 0),
                        bodyVersion: beforeWork.bodyVersion, body: beforeWork.body,
                    });
                    const linked = decision === 'approve' ? !unlinkingProject : unlinkingProject;
                    const artifact = await account.readArtifact(created.artifactId);
                    expect(artifact?.rawHeader).toMatchObject({ title: 'Existing Work' });
                    expect(artifact?.rawHeader).not.toHaveProperty('projectKey');
                    expect(artifact?.rawHeader).not.toHaveProperty('projectSourceId');
                    expect(artifact?.provenance?.projectKey).toBe(linked ? project.projectKey : undefined);
                    expect(artifact?.provenance?.projectSourceId).toBe(linked ? project.projectSourceId : undefined);
                    await mount();
                    const reopened = await openPicker();
                    expect(reopened.find(button => button.getAttribute('aria-checked') === 'true')?.textContent)
                        .toContain(linked ? 'Website' : 'Not linked to a Project');
                    expect(storedAssets).toEqual([]);
                    await inbox('approval.request.decide', { artifactId: approvalId, decision }, accountContext);
                    expect(artifacts.read(created.artifactId)).toEqual(afterWork);
                } finally {
                    await domAct(async () => detach?.());
                    view.abort();
                    dom.window.close();
                    vi.unstubAllGlobals();
                }
                return;
            }
            const png = 'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGO4MSXiSJ4TQ56T4pIYcwAqkQVBjz5ZkAAAAABJRU5ErkJggg==';
            if (duplicating) expect(await account.readArtifact(source!.artifactId)).toMatchObject({
                isDecrypted: true, access: 'view', ownerAccountId: sourceAccountId,
            });
            const input = created ? { ref: { artifactId: created.artifactId, serverId }, expectedRevision: created.revision,
                mime: 'image/png', data: png } : duplicating && source
                ? { ref: { artifactId: source.artifactId, serverId }, title: 'Recipient copy', destination: 'personal' }
                : { title: 'Awaited Work', work };
            const pending = settleComposed(carrier.api.executeAction({ pluginId: DESIGN_PLUGIN_ID, localId }, input));
            const earlySettlement = pending.then(result => {
                expect.fail(`The mounted call completed before its child requested approval: ${JSON.stringify(result)}`);
            });
            const approvalId = await Promise.race([mounted.promise, earlySettlement]);
            const storedBefore = ApprovalRequestV2Schema.parse(JSON.parse(artifacts.readPlainBody(approvalId)!));
            expect(storedBefore).toMatchObject({ actionId: childId, status: 'open', executionOriginV1: {
                authority: 'account_automation', accountId: actorAccountId, caller: { kind: 'plugin', pluginId: DESIGN_PLUGIN_ID },
            } });
            if (!siblingUploadHandle) expect(artifacts.list()).toHaveLength(before.length + 1);
            if (created) expect(artifacts.read(created.artifactId)?.bodyVersion).toBe(created.revision.bodyVersion);
            if (retire) {
                retireActiveServerAccountScopeLifetime();
                expect(lifetime.isCurrent()).toBe(false);
                expect(await pending).toMatchObject({ settled: 'rejected', code: 'approval_canceled' });
                await decide('approval.request.decide', { artifactId: approvalId, decision }, accountContext);
                expect(artifacts.read(created!.artifactId)?.bodyVersion).toBe(created!.revision.bodyVersion);
                expect(storedAssets).toEqual([]);
                return;
            }
            if (siblingUploadHandle) {
                const siblingId = await Promise.race([siblingMounted.promise, earlySettlement]);
                expect(siblingId).not.toBe(approvalId);
                expect(artifacts.list()).toHaveLength(before.length + 2);
                expect(siblingSawReader).toEqual([false]);
                expect(await decide('approval.request.decide', { artifactId: siblingId, decision }, accountContext)).toMatchObject({ ok: true });
                expect(await Promise.race([siblingSettled.promise, earlySettlement])).toMatchObject({ settled: 'rejected', code: 'artifact_blob_stage_unavailable' });
                expect(artifacts.read(created!.artifactId)?.bodyVersion).toBe(created!.revision.bodyVersion);
                expect(storedAssets).toEqual([]);
            }
            expect(await decide('approval.request.decide', { artifactId: approvalId, decision }, accountContext)).toMatchObject({ ok: true });
            const result = await pending;
            if (decision === 'reject') {
                expect(result).toMatchObject({ settled: 'rejected', code: 'approval_rejected' });
                expect(artifacts.read(created!.artifactId)?.bodyVersion).toBe(created!.revision.bodyVersion);
                expect(storedAssets).toEqual([]);
                return;
            }
            expect(result).toMatchObject({ settled: 'fulfilled', result: { artifactId: expect.any(String) } });
            if (result.settled !== 'fulfilled') throw new Error('The caller did not receive the approved effect');
            if (created) {
                expect(storedAssets).toEqual([expect.any(String)]);
                expect(result.result).toMatchObject({ artifactId: created.artifactId,
                    revision: { bodyVersion: created.revision.bodyVersion + 1 }, assetIds: storedAssets });
                expect(artifacts.read(created.artifactId)?.bodyVersion).toBe(created.revision.bodyVersion + 1);
            } else {
                const saved = ArtifactActionOutputSchemasV1['artifact.create'].parse(result.result);
                expect(artifacts.list()).toHaveLength(before.length + 2);
                expect(await account.readArtifact(saved.artifactId)).toMatchObject({
                    isDecrypted: true, header: { title: duplicating ? 'Recipient copy' : 'Awaited Work' },
                    ...(duplicating ? { access: 'owner', ownerAccountId: actorAccountId } : {}),
                });
                if (duplicating) {
                    expect(saved.artifactId).not.toBe(source!.artifactId);
                    expect(artifacts.read(source!.artifactId)?.bodyVersion).toBe(source!.revision.bodyVersion);
                }
            }
        } finally { await carrier.dispose(); }
    } finally {
        stop(); accountBrowserRelay.enabled = false; nestedActionConfirmation.onShow = null;
        host.dispose?.(); await activation.composition.unload(); account.dispose(); await homes.reset();
    }
});

describe('mounted Design exact repo Machine placement', () => {
    it.each(['online', 'offline'] as const)('reads the selected repo Machine when it is %s and another own Machine is first', async availability => {
        const { plugin } = await import('../../../../../../packages/plugins/design/src/manifest');
        const { designActions } = await import('../../../../../../packages/plugins/design/src/actions/designActions');
        const { DESIGN_ACTION_IDS, DESIGN_PLUGIN_ID } = await import('../../../../../../packages/plugins/design/src/actions/designActionIds');
        const { DesignRepoReadResultSchema } = await import('../../../../../../packages/plugins/design/src/actions/designRepoContracts');
        const { createStarterDesignWork } = await import('../../../../../../packages/plugins/design/src/ui/native/designNativeActions');
        const { createFrontDoorActionExecute } = await import('@/sync/ops/actions/frontDoorRuntimeActionExecutor');
        const { publishMachineInventoryForTest } = await import('@/dev/testkit/harness/machinePresence');
        const { createHydratedPlainMachineFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
        const { resolveUiAccountActionFallbackMachineId } = await import('@/sync/ops/actions/accountActionDeps');
        const lifetime = clientAccountLifetime(resolveServerProfileScopeIdForIdentifier(rpcHomes.get('server-client-action')!.id));
        const previous = getStorage().getState();
        const localId = DESIGN_ACTION_IDS.layers;
        const declaration = PluginActionContributionV2Schema.parse(plugin.manifest.contributes.actions.find(action => action.id === localId));
        const repoDeclaration = PluginActionContributionV2Schema.parse(plugin.manifest.contributes.actions.find(action => action.id === DESIGN_ACTION_IDS.repoRead));
        if (declaration.execution.target !== 'account') throw new Error('Expected the shipped mixed Account Action');
        const target = declaration.execution.account;
        const entry = `react-native/${target.artifactId}/entry.cjs.bundle`;
        const activation = createClientActionActivation({ pluginId: DESIGN_PLUGIN_ID, pluginVersion: plugin.manifest.version, localId,
            accountPlacement: true, accountLifetime: lifetime, accountActionDeclaration: declaration,
            confirmationWhen: declaration.confirmationWhen, dangerLevel: declaration.dangerLevel,
            readOnly: declaration.readOnly, inputSchema: declaration.inputSchema,
            accountHandler: designActions[localId].run,
            artifactGraph: PluginUiArtifactsManifestEntryV2Schema.parse({ ...CLIENT_ACTION_ARTIFACT_GRAPH,
                artifactId: target.artifactId, executable: { exports: [target.exportName] }, entry,
                files: CLIENT_ACTION_ARTIFACT_GRAPH.files.map(file => ({ ...file, relativePath: entry })),
            }),
        });
        const firstMachineId = 'design-first-own-machine';
        const selectedMachineId = 'design-selected-repo-machine';
        const ref = { kind: 'repo' as const, workspaceId: 'selected-workspace', machineId: selectedMachineId,
            path: '.happier/designs/selected/work.json' };
        const repoReads: string[] = [];
        clientActionSchemasByQualifiedId.set(`${DESIGN_PLUGIN_ID}/${DESIGN_ACTION_IDS.repoRead}`, {
            inputSchema: repoDeclaration.inputSchema,
            ...(repoDeclaration.resultSchema ? { outputSchema: repoDeclaration.resultSchema } : {}),
        });
        const repoIdentity = { pluginId: DESIGN_PLUGIN_ID, localId: DESIGN_ACTION_IDS.repoRead };
        const projectionForMachine = (machineId: string) => {
            const origin = clientActionExecutionOrigin(DESIGN_PLUGIN_ID);
            const executionOrigin = { ...origin, materializationRef: { ...origin.materializationRef, machineId } };
            const occurrenceId = `design-repo-${machineId}`;
            const action = PluginProjectedActionV2Schema.parse({ ...resolveDaemonTargetAction(repoIdentity),
                title: repoDeclaration.title, scopes: repoDeclaration.scopes, surfaces: repoDeclaration.surfaces,
                execution: repoDeclaration.execution, dangerLevel: repoDeclaration.dangerLevel, readOnly: repoDeclaration.readOnly,
                occurrenceId, executionOrigin });
            return PluginProjectionV2Schema.parse({ v: 2, generation: 1,
                installedPackagesById: { [DESIGN_PLUGIN_ID]: { id: DESIGN_PLUGIN_ID, displayName: 'Design', version: plugin.manifest.version,
                    enabled: true, source: { kind: 'local', locator: '/plugins/design' }, occurrenceId, executionOrigin,
                    declaresContributionPoints: false } },
                actionsById: { [buildQualifiedPluginContributionKey(repoIdentity)]: action }, familiesById: {},
            });
        };
        // Build and validate the network fixtures before dispatch so a malformed
        // reply fails as fixture setup, rather than as an unavailable Machine.
        const projections = new Map([
            [firstMachineId, projectionForMachine(firstMachineId)],
            [selectedMachineId, projectionForMachine(selectedMachineId)],
        ]);
        // Only physical daemon projection/RPC replies are substituted. The
        // shipped mixed handler still chooses and invokes the real nested repo Action.
        daemonRpc.mockImplementation(async (request: { method: string; machineId: string; payload?: unknown }) => {
            if (request.method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) {
                const projection = projections.get(request.machineId);
                if (!projection) throw new Error('Unexpected Machine projection request: ' + request.machineId);
                return { protocolVersion: 1, projection };
            }
            if (request.method !== RPC_METHODS.DAEMON_PLUGIN_STRUCTURED_MESSAGE_ACTION_EXECUTE) return answerActionSchemasRead(request);
            const invocation = DaemonPluginStructuredMessageActionExecuteRequestSchema.parse({ machineId: request.machineId,
                ...(request.payload as Record<string, unknown>) });
            expect(invocation.qualifiedActionId).toBe(`${DESIGN_PLUGIN_ID}/${DESIGN_ACTION_IDS.repoRead}`);
            expect(invocation.input).toMatchObject({ ref, includeAssets: false });
            repoReads.push(request.machineId);
            const work = createStarterDesignWork();
            work.frames['frame-1']!.stylesheet = request.machineId === selectedMachineId ? '.selected-machine { color: blue; }' : '.wrong-first-machine { color: red; }';
            return { ok: true, result: DesignRepoReadResultSchema.parse({ ref, title: request.machineId,
                work, diagnostics: [], repoSaveBasis: { manifestHash: 'b'.repeat(64), files: {} } }) };
        });
        const execute = createFrontDoorActionExecute(createActionExecutor(createActionExecutorBoundaryFixture({})));
        const requestSurface = { ...COMPOSED_SURFACE, pluginId: DESIGN_PLUGIN_ID, contributionId: 'design-home-native' };
        const host = createPluginSurfaceActionHostApi({ surfaceContext: requestSurface,
            callerBinding: { pluginId: DESIGN_PLUGIN_ID, contributionLocalId: requestSurface.contributionId,
                occurrenceId: activation.action.occurrenceId, pluginVersion: plugin.manifest.version },
            actionAccountLifetime: lifetime, clientAction: {}, resolveContributedAction: resolveExactClientAction(activation.action),
            hostAction: { execute, context: { serverId: lifetime.scope.serverId, runtimeAccountId: lifetime.scope.accountId, authority: 'present_user' } },
        });
        try {
            await publishMachineInventoryForTest(lifetime.scope, [
                createHydratedPlainMachineFixture({ id: firstMachineId, accountId: lifetime.scope.accountId,
                    machine: { createdAt: 2, activeAt: Date.now() } }),
                createHydratedPlainMachineFixture({ id: selectedMachineId, accountId: lifetime.scope.accountId,
                    machine: { createdAt: 1, active: availability === 'online', activeAt: Date.now(), presenceProtocolVersion: 1 } }),
            ]);
            expect(resolveUiAccountActionFallbackMachineId(lifetime.scope)).toBe(firstMachineId);
            expect((await activation.composition.reconcile([activation.activation])).map(attempt => attempt.result)).toEqual([{ ok: true }]);
            const carrier = await physicalHostApiCarrier('react-native', host, lifetime.isCurrent, 'plain', requestSurface, true);
            try {
                for (const httpHost of ['native', 'browser'] as const) {
                    accountBrowserRelay.enabled = httpHost === 'browser';
                    repoReads.length = 0;
                    const outcome = await settleComposed(carrier.api.executeAction({ pluginId: DESIGN_PLUGIN_ID, localId }, { ref, frameId: 'frame-1' }));
                    if (availability === 'offline') {
                        expect(outcome, `${httpHost}: ${JSON.stringify(outcome)}`).toMatchObject({ settled: 'rejected', code: 'source_unavailable' });
                        expect(repoReads).toEqual([]);
                    } else {
                        expect(outcome, `${httpHost}: ${JSON.stringify(outcome)}`).toMatchObject({ settled: 'fulfilled', result: {
                            repoSaveBasis: { manifestHash: 'b'.repeat(64) }, frame: { frameId: 'frame-1', stylesheet: '.selected-machine { color: blue; }' },
                        } });
                        expect(repoReads).toEqual([selectedMachineId]);
                    }
                }
            } finally { await carrier.dispose(); }
        } finally {
            accountBrowserRelay.enabled = false;
            host.dispose?.(); await activation.composition.unload(); lifetime.retire();
            getStorage().setState({ profileScope: previous.profileScope, machines: previous.machines,
                machineRecordsByServerId: previous.machineRecordsByServerId, machineDisplayById: previous.machineDisplayById,
                machinePresenceById: previous.machinePresenceById, machinePresenceByServerId: previous.machinePresenceByServerId,
                machineListByServerId: previous.machineListByServerId, machineListStatusByServerId: previous.machineListStatusByServerId });
        }
    });
});

describe('mounted person-only Action admission', () => {
    it.each([
        ['account', false], ['account', true], ['client', false], ['client', true],
    ] as const)('admits the owning person and refuses delegated callers for %s (readOnly=%s)', async (placement, readOnly) => {
        const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
        const account = await captureLazyActionAccountContext(rpcHomes.get('server-client-action')!.id);
        onTestFinished(() => account.dispose());
        const lifetime = account.accountLifetime;
        const effects = vi.fn(async () => ({ completed: true }));
        const activation = createClientActionActivation({ pluginId: 'acme.person-only', localId: 'export',
            personOnly: true, accountPlacement: placement === 'account', accountLifetime: lifetime,
            surfaces: ['ui', 'agent'], readOnly,
            ...(placement === 'account' ? { accountHandler: effects } : { handler: effects }) });
        const requestSurface = { ...COMPOSED_SURFACE, pluginId: activation.action.pluginId,
            contributionId: 'person-only-page' };
        const host = createPluginSurfaceActionHostApi({ surfaceContext: requestSurface,
            hostAction: { execute: vi.fn(), context: { serverId: lifetime.scope.serverId } },
            callerBinding: { pluginId: activation.action.pluginId, contributionLocalId: requestSurface.contributionId,
                occurrenceId: activation.action.occurrenceId, pluginVersion: '1.2.3' },
            callerPageOrigin: { kind: 'account' },
            actionAccountLifetime: lifetime, clientAction: {}, resolveContributedAction: resolveExactClientAction(activation.action) });
        try {
            expect((await activation.composition.reconcile([activation.activation])).map(attempt => attempt.result))
                .toEqual([{ ok: true }]);
            const carrier = await physicalHostApiCarrier('react-native', host, lifetime.isCurrent, 'plain', requestSurface, true);
            try {
                await expect(carrier.api.executeAction({ pluginId: activation.action.pluginId, localId: activation.action.id }, {}))
                    .resolves.toEqual({ completed: true });
            } finally { await carrier.dispose(); }
            expect(effects).toHaveBeenCalledOnce();
            if (placement === 'client') {
                // The host draws a declarative page's controls itself, so their press never crosses the native carrier.
                await publishManageMachine(lifetime.scope, CLIENT_ACTION_ORIGIN.materializationRef.machineId, { activeAt: Date.now() });
                const drawn = createBoundPluginSurfaceController({ facts: {
                    ...surfaceContext(activation.action.pluginId), contributionId: requestSurface.contributionId,
                    serverId: lifetime.scope.serverId, accountLifetime: lifetime,
                    machineId: CLIENT_ACTION_ORIGIN.materializationRef.machineId,
                    executionOrigin: { ...CLIENT_ACTION_ORIGIN, materializationRef: {
                        ...CLIENT_ACTION_ORIGIN.materializationRef, pluginId: activation.action.pluginId } },
                    occurrenceId: activation.action.occurrenceId, interactionEnabled: true, daemonInteractionEnabled: true,
                    resolveContributedAction: resolveExactClientAction(activation.action),
                }, binding: { executeHostAction: vi.fn() } });
                try {
                    expect(await drawn.dispatchAction({ pluginId: activation.action.pluginId, localId: activation.action.id }, {}))
                        .toEqual({ completed: true });
                } finally { drawn.dispose(); }
            }
            const presses = placement === 'client' ? 2 : 1;
            expect(effects).toHaveBeenCalledTimes(presses);
            expect(await dispatchPluginSurfaceAction({ action: { pluginId: activation.action.pluginId, localId: activation.action.id },
                input: {}, invocationSurface: 'agent', clientAction: {},
                hostAction: { execute: vi.fn(), context: { serverId: lifetime.scope.serverId } },
                resolveContributedAction: resolveExactClientAction(activation.action) }))
                .toMatchObject({ ok: false, reason: 'present_user_required' });
            expect(effects).toHaveBeenCalledTimes(presses);
        } finally { host.dispose?.(); await activation.composition.unload(); }
    });

    it.each([['account', true], ['account', false], ['client', true], ['client', false]] as const)(
        'asks the person before a page from another person’s computer runs one (%s, answer=%s)', async (placement, answer) => {
        const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
        const account = await captureLazyActionAccountContext(rpcHomes.get('server-client-action')!.id);
        onTestFinished(() => account.dispose());
        const lifetime = account.accountLifetime;
        const effects = vi.fn(async () => ({ completed: true }));
        const activation = createClientActionActivation({ pluginId: 'acme.person-only', localId: 'export',
            personOnly: true, accountPlacement: placement === 'account', accountLifetime: lifetime, surfaces: ['ui'],
            ...(placement === 'account' ? { accountHandler: effects } : { handler: effects }) });
        const asked = vi.fn();
        await activation.composition.reconcile([activation.activation]);
        try {
            const outcome = await dispatchPluginSurfaceAction({
                action: { pluginId: activation.action.pluginId, localId: activation.action.id }, input: {}, clientAction: {},
                activeMountedUi: true, callerPluginId: activation.action.pluginId, callerContributionLocalId: 'person-only-page',
                callerBinding: { pluginId: activation.action.pluginId, contributionLocalId: 'person-only-page',
                    occurrenceId: activation.action.occurrenceId!, pluginVersion: '1.2.3' },
                actionAccountLifetime: lifetime, resolveContributedAction: resolveExactClientAction(activation.action),
                hostAction: { execute: vi.fn(), context: { serverId: lifetime.scope.serverId } },
                requestCurrentIntent: async ({ fingerprint }) => { asked(); return answer ? { status: 'approved', fingerprint }
                    : { status: 'rejected', code: PLUGIN_ACTION_CURRENT_INTENT_REJECTED_CODE }; },
            });
            expect(asked, JSON.stringify(outcome)).toHaveBeenCalledOnce();
            expect(outcome).toMatchObject(answer ? { ok: true, result: { completed: true } } : { ok: false, code: 'denied' });
            expect(effects).toHaveBeenCalledTimes(answer ? 1 : 0);
        } finally { await activation.composition.unload(); }
    });

    it.each([['account', 'agent'], ['account', 'plugin'], ['client', 'agent'], ['client', 'plugin']] as const)(
        'keeps refusing one, without a question, when no person pressed on that page (%s, %s)', async (placement, caller) => {
        const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
        const account = await captureLazyActionAccountContext(rpcHomes.get('server-client-action')!.id);
        onTestFinished(() => account.dispose());
        const lifetime = account.accountLifetime;
        const effects = vi.fn(async () => ({ completed: true }));
        const activation = createClientActionActivation({ pluginId: 'acme.person-only', localId: 'export',
            personOnly: true, accountPlacement: placement === 'account', accountLifetime: lifetime, surfaces: ['ui', 'agent', 'plugin'],
            ...(placement === 'account' ? { accountHandler: effects } : { handler: effects }) });
        const asked = vi.fn();
        await activation.composition.reconcile([activation.activation]);
        try {
            // The Agent may even work in the open page; a background program has none in front.
            const outcome = await dispatchPluginSurfaceAction({
                action: { pluginId: activation.action.pluginId, localId: activation.action.id }, input: {}, clientAction: {},
                ...(caller === 'agent' ? { activeMountedUi: true as const, invocationSurface: 'agent' as const } : {}),
                callerPluginId: activation.action.pluginId, callerContributionLocalId: 'person-only-page',
                callerBinding: { pluginId: activation.action.pluginId, contributionLocalId: 'person-only-page',
                    occurrenceId: activation.action.occurrenceId!, pluginVersion: '1.2.3' },
                actionAccountLifetime: lifetime, resolveContributedAction: resolveExactClientAction(activation.action),
                hostAction: { execute: vi.fn(), context: { serverId: lifetime.scope.serverId } },
                requestCurrentIntent: async ({ fingerprint }) => { asked(); return { status: 'approved', fingerprint }; },
            });
            expect(outcome).toMatchObject({ ok: false, reason: 'present_user_required' });
            expect(asked).not.toHaveBeenCalled();
            expect(effects).not.toHaveBeenCalled();
        } finally { await activation.composition.unload(); }
    });
});

describe('an Action that the pressed plugin Action starts', () => {
    it('measures speed on the Site\'s computer without asking twice for one press', async () => {
        const [{ PLUGIN_MANIFEST }, { captureLazyActionAccountContext }] = await Promise.all([
            import('../../../../../../packages/plugins/seo/src/manifest'), import('@/sync/ops/actions/actionAccountContext')]);
        const declare = (localId: string) => {
            const declared = PLUGIN_MANIFEST.contributes.actions.find(entry => entry.id === localId);
            if (!declared) throw new Error(`Expected the SEO ${localId} declaration`);
            const { dangerLevel, confirmation, confirmationWhen } = PluginProjectedActionV2Schema.parse({
                ...resolveDaemonTargetAction({ pluginId: PLUGIN_MANIFEST.id, localId }), dangerLevel: declared.dangerLevel,
                // The host asks with the title when the author wrote no question.
                confirmation: declared.confirmation ?? { title: declared.title }, confirmationWhen: declared.confirmationWhen });
            return { dangerLevel, confirmation, confirmationWhen };
        };
        const pluginId = PLUGIN_MANIFEST.id;
        const measure = { pluginId, localId: 'cwv/local-lab-run' };
        const account = await captureLazyActionAccountContext(rpcHomes.get('server-client-action')!.id);
        onTestFinished(() => account.dispose());
        const accountLifetime = account.accountLifetime;
        clientActionSchemasByQualifiedId.set(buildQualifiedPluginContributionKey(measure), { inputSchema: { type: 'object' } });
        onTestFinished(() => { clientActionSchemasByQualifiedId.delete(buildQualifiedPluginContributionKey(measure)); });
        const machineId = CLIENT_ACTION_ORIGIN.materializationRef.machineId;
        const run = createClientActionActivation({ ...declare('cwv/lab-run'), pluginId, localId: 'cwv/lab-run', accountPlacement: true,
            invokingUi: true, accountLifetime, surfaces: ['ui', 'agent', 'plugin'],
            accountHandler: async (value, context) => context.services.actions.execute(measure, value) });
        const machineAction = PluginProjectedActionV2Schema.parse({ ...resolveDaemonTargetAction(measure), ...declare(measure.localId),
            scopes: ['global'], surfaces: ['plugin'] });
        const sent = vi.fn<PluginSurfaceContributedActionTransport>(async () => ({
            supported: true, result: { ok: true, result: { status: 'measured' } } }));
        const asked: string[] = [];
        nestedActionConfirmation.onShow = approve => { asked.push('dialog'); approve(); };
        await run.composition.reconcile([run.activation]);
        try {
            expect(await dispatchPluginSurfaceAction({
                action: { pluginId, localId: 'cwv/lab-run' }, input: {}, clientAction: {}, pluginUiProjection: run.projection,
                actionAccountLifetime: accountLifetime, invocationSurface: 'ui', activeMountedUi: true,
                callerPageOrigin: { kind: 'account' }, callerPluginId: pluginId, callerContributionLocalId: 'speed-page',
                callerBinding: mountedCallerBinding({ pluginId, contributionLocalId: 'speed-page', machineId }),
                resolveContributedAction: identity => identity.localId === measure.localId
                    ? machineAction : resolveExactClientAction(run.action)(identity),
                contributedAction: { machineId, serverId: accountLifetime.scope.serverId, accountLifetime, execute: sent },
                hostAction: { execute: vi.fn(), context: { serverId: accountLifetime.scope.serverId, authority: 'present_user', surface: 'ui' } },
                requestCurrentIntent: async request => {
                    asked.push(request.action.id);
                    return { status: 'approved', fingerprint: request.fingerprint };
                },
            })).toEqual({ ok: true, result: { status: 'measured' } });
            expect(asked).toEqual([]);
            expect(sent).toHaveBeenCalledOnce();
        } finally {
            nestedActionConfirmation.onShow = null;
            await run.composition.unload();
        }
    });

    it.each([
        { from: 'the plugin page', savedAsk: false, asks: false },
        { from: 'a host control', savedAsk: false, asks: false },
        { from: 'a confirmed host control', savedAsk: false, asks: false },
        { from: 'a second Account Action after the plugin page press', savedAsk: false, asks: true },
        // The second Action had a question of its own, which the press answered.
        { from: 'an answered second Action of the same plugin', savedAsk: false, asks: false },
        { from: 'an answered second Action of the same plugin', savedAsk: true, asks: true },
        { from: 'an answered second Action of the same plugin, itself on Ask', savedAsk: true, asks: true },
        // Anybody may call this one, so it isn't a step of the Action that was answered.
        { from: 'an answered second Action of the same plugin, before a public Action', savedAsk: false, asks: true },
        { from: 'an answered second Action of another plugin', savedAsk: false, asks: true },
        { from: 'a second Action of the same plugin that needed no answer', savedAsk: false, asks: true },
        { from: 'the plugin page', savedAsk: true, asks: true },
        { from: 'the plugin page on another person\'s computer', savedAsk: false, asks: true },
        { from: 'an Agent', savedAsk: false, asks: true },
        // Nobody pressed these, although they run on the App's own surface.
        { from: 'an Automation', savedAsk: false, asks: true },
        { from: 'the plugin page while it is not in front', savedAsk: false, asks: true },
        { from: 'the plugin itself', savedAsk: false, asks: true },
    ] as const)('asks unless the person pressed it: $from (saved Ask: $savedAsk)', async ({ from, savedAsk, asks }) => {
        const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
        const account = await captureLazyActionAccountContext(rpcHomes.get('server-client-action')!.id);
        onTestFinished(() => account.dispose());
        const accountLifetime = account.accountLifetime;
        const child = { pluginId: 'acme.entry-followup', localId: 'follow-up' };
        const throughSecondAction = from.includes('second');
        const start = { pluginId: from.includes('of the same plugin') ? child.pluginId : CALLER_PLUGIN_ID, localId: 'start-entry' };
        clientActionSchemasByQualifiedId.set(buildQualifiedPluginContributionKey(start), { inputSchema: { type: 'object' } });
        onTestFinished(() => { clientActionSchemasByQualifiedId.delete(buildQualifiedPluginContributionKey(start)); });
        const storage = getStorage();
        const previous = storage.getState();
        if (savedAsk) storage.setState(state => ({ ...state, settings: { ...state.settings,
            actionsSettingsV1: normalizeActionsSettingsV1({ v: 1, actions: {
                [from.endsWith('itself on Ask') ? `${child.pluginId}/actions/${child.localId}` : `${start.pluginId}/actions/start-entry`]:
                    { approvalRequiredSurfaces: ['ui'] } } }) } }));
        // As Triage declares both: the person's own press runs, everyone else is asked.
        const declared = { dangerLevel: 'writesLocal' as const, confirmationWhen: { presentUserUi: false } };
        const second = throughSecondAction ? createClientActionActivation({ ...child,
            ...(from.startsWith('an answered') ? declared : {}), accountPlacement: true, invokingUi: true,
            accountLifetime, surfaces: ['plugin'], accountHandler: async (_input, context) =>
                context.services.actions.execute(start, {}) }) : null;
        const run = createClientActionActivation({ ...declared, accountPlacement: true, invokingUi: true, accountLifetime,
            surfaces: ['ui', 'agent', 'plugin'], accountHandler: async (_input, context) =>
                throughSecondAction ? context.services.actions.execute(child, {}) : context.ui!.executeAction(start, {}) });
        const projection = second ? { ...run.projection, actionsById: { ...run.projection.actionsById, ...second.projection.actionsById } }
            : run.projection;
        const machineAction = PluginProjectedActionV2Schema.parse({ ...resolveDaemonTargetAction(start), ...declared,
            scopes: ['global'], surfaces: throughSecondAction && !from.endsWith('public Action') ? ['plugin'] : ['ui', 'agent', 'plugin'],
            confirmation: { title: 'Start a session on this entry?' } });
        const sent = vi.fn<PluginSurfaceContributedActionTransport>(async () => ({
            supported: true, result: { ok: true, result: { started: true } } }));
        let asked = 0;
        nestedActionConfirmation.onShow = approve => { asked += 1; approve(); };
        const agent = from === 'an Agent';
        const program = agent || from === 'an Automation';
        // A plugin's board source, for example, calls Actions while the App loads its tasks.
        const direct = from === 'the plugin itself';
        const machineId = CLIENT_ACTION_ORIGIN.materializationRef.machineId;
        await run.composition.reconcile(second ? [run.activation, second.activation] : [run.activation]);
        try {
            expect(await dispatchPluginSurfaceAction({
                action: direct ? start : { pluginId: run.action.pluginId, localId: run.action.id }, input: {}, clientAction: {},
                pluginUiProjection: projection, actionAccountLifetime: accountLifetime,
                invocationSurface: agent ? 'agent' : direct ? 'plugin' : 'ui',
                ...(direct ? { originSurface: 'ui' as const, callerPluginId: CALLER_PLUGIN_ID, invocation: {
                    kind: 'clientPluginAction' as const, clientActionBinding: {
                        pluginId: CALLER_PLUGIN_ID, contributionLocalId: run.action.id, occurrenceId: run.action.occurrenceId! } } } : {}),
                ...(from === 'the plugin page' || throughSecondAction ? { activeMountedUi: true as const, callerPageOrigin: { kind: 'account' as const } } : {}),
                ...(from === 'the plugin page on another person\'s computer' ? { activeMountedUi: true as const } : {}),
                ...(from.startsWith('the plugin page') || throughSecondAction ? { callerPluginId: CALLER_PLUGIN_ID,
                    callerContributionLocalId: 'inspector-app', callerBinding: mountedCallerBinding({ machineId }) } : {}),
                resolveContributedAction: identity => identity.localId === start.localId
                    ? machineAction : createPluginUiProjectedActionResolver(projection.actionsById)(identity),
                contributedAction: { machineId, serverId: accountLifetime.scope.serverId, accountLifetime, execute: sent },
                hostAction: { execute: vi.fn(), context: { serverId: accountLifetime.scope.serverId,
                    ...(from === 'a confirmed host control' ? { approvedActionReplay: { personDecision: true } } : {}),
                    ...(program ? { authority: 'account_automation', surface: agent ? 'agent' : 'ui' } : { authority: 'present_user', surface: 'ui' }) } },
                // The run itself; only the start it makes is under test.
                requestCurrentIntent: async request => {
                    if (direct) asked += 1;
                    return { status: 'approved', fingerprint: request.fingerprint };
                },
            })).toEqual({ ok: true, result: { started: true } });
            expect(asked).toBe(asks ? 1 : 0);
            expect(sent).toHaveBeenCalledOnce();
            expect(sent.mock.calls[0]?.[1].presentUserIntent).toBe(asks ? 'confirmed' : undefined);
        } finally {
            nestedActionConfirmation.onShow = null;
            storage.setState(previous);
            await run.composition.unload();
        }
    });
});

it.each([{ pressed: true }, { pressed: false }])('records only a person’s mounted Task press (pressed: $pressed)', async ({ pressed }) => {
    const { createTodoItemV1 } = await import('@happier-dev/protocol/todos/todoSessionLinkV1');
    const { executeInternalTaskAction } = await import('@happier-dev/protocol/todos/todoActionOperationsV1');
    const home = rpcHomes.get('server-client-action')!;
    const accountLifetime = clientAccountLifetime(home.id, home.accountId);
    const scope = accountLifetime.scope;
    const taskId = 'mounted-completion';
    const key = `todo.${taskId}`;
    const rows = new Map<string, { value: unknown; version: number }>([
        [key, { value: createTodoItemV1({ id: taskId, title: 'Review the report' }, 1), version: 1 }],
    ]);
    const executor = createActionExecutor(createActionExecutorBoundaryFixture({
        internalTaskAction: args => executeInternalTaskAction({ ...args, scope, requireCurrent() {}, createId: () => 'unused', port: {
            read: async id => rows.get(id) ?? { value: null, version: 0 },
            list: async prefix => [...rows].filter(([id]) => id.startsWith(prefix)).map(([key, row]) => ({ key, ...row })),
            mutate: async mutations => {
                const results = mutations.map(({ key, value, version }) => {
                    rows.set(key, { value, version: version + 1 });
                    return { key, version: version + 1 };
                });
                return { success: true, results };
            },
        } }),
    }));
    const run = createClientActionActivation({ accountPlacement: true, invokingUi: true, accountLifetime,
        surfaces: ['ui', 'plugin'], accountHandler: async (_input, context) =>
            context.services.actions.execute('tasks.internal.transition', { taskId, state: 'completed' }) });
    await run.composition.reconcile([run.activation]);
    try {
        expect(await dispatchPluginSurfaceAction({
            action: { pluginId: run.action.pluginId, localId: run.action.id }, input: {}, clientAction: {},
            // The executable fixture validates the manifest at registration, where its titles are narrowed.
            pluginUiProjection: run.projection as unknown as PluginUiProjectionModel, actionAccountLifetime: accountLifetime, invocationSurface: 'ui',
            ...(pressed ? { activeMountedUi: true as const, callerPageOrigin: { kind: 'account' as const },
                callerPluginId: CALLER_PLUGIN_ID, callerContributionLocalId: 'inspector-app', callerBinding: mountedCallerBinding() } : {}),
            resolveContributedAction: resolveExactClientAction(run.action),
            hostAction: { execute: executor.execute, context: { serverId: scope.serverId, runtimeAccountId: scope.accountId,
                surface: 'ui', authority: pressed ? 'present_user' : 'account_automation' } },
            requestCurrentIntent: async request => ({ status: 'approved', fingerprint: request.fingerprint }),
        })).toMatchObject({ ok: true, result: { status: 'applied' } });
        const completed = rows.get(key)?.value;
        expect(completed).toMatchObject({ state: 'completed', completedAt: expect.any(Number) });
        if (pressed) expect(completed).toHaveProperty('completedBy', { kind: 'person', accountId: scope.accountId });
        else expect(completed).not.toHaveProperty('completedBy');
    } finally { await run.composition.unload(); }
});

it.each(['own page', 'saved Ask', 'Agent', 'Automation', 'another plugin page', 'foreign page', 'approval replay', 'resource',
    'Board press', 'plugin without a press', 'Board plugin without a press'] as const)(
    'records Task attribution through the real Triage Actions for %s',
    async from => {
        const { createTodoItemV1 } = await import('@happier-dev/protocol/todos/todoSessionLinkV1');
        const { executeInternalTaskAction } = await import('@happier-dev/protocol/todos/todoActionOperationsV1');
        const { installPortableAccountPluginReleaseForTest } = await import('@/dev/testkit/harness/portableAccountPlugin');
        const { PLUGIN_MANIFEST: manifest } = await import('../../../../../../packages/plugins/triage/src/manifest');
        const { activate } = await import('../../../../../../packages/plugins/triage/src/accountRuntime');
        const { TRIAGE_TASKS_TRANSITION_ACTION_LOCAL_ID_V1 } = await import('../../../../../../packages/plugins/triage/src/actions/tasksProtocol');
        const { TRIAGE_WORK_ITEMS_TRANSITION_ACTION_LOCAL_ID_V1 } = await import('../../../../../../packages/plugins/triage/src/workItems/runtime');
        const { INTERNAL_TASK_SOURCE_V1, INTERNAL_TASK_SOURCE_INSTANCE_ID_V1, buildTriageEntryRouteSegmentV1 } = await import('@happier-dev/triage-protocol/v1');
        const home = rpcHomes.get('server-client-action')!;
        const accountLifetime = clientAccountLifetime(home.id, home.accountId);
        const scope = accountLifetime.scope;
        const taskId = 'mounted-completion';
        const key = `todo.${taskId}`;
        const rows = new Map<string, { value: unknown; version: number }>([
            [key, { value: createTodoItemV1({ id: taskId, title: 'Review the report' }, 1), version: 1 }],
        ]);
        const executor = createActionExecutor(createActionExecutorBoundaryFixture({
            internalTaskAction: args => executeInternalTaskAction({ ...args, scope, requireCurrent() {}, createId: () => 'unused', port: {
                read: async id => rows.get(id) ?? { value: null, version: 0 },
                list: async prefix => [...rows].filter(([id]) => id.startsWith(prefix)).map(([key, row]) => ({ key, ...row })),
                mutate: async mutations => {
                    const results = mutations.map(({ key, value, version }) => {
                        rows.set(key, { value, version: version + 1 });
                        return { key, version: version + 1 };
                    });
                    return { success: true, results };
                },
            } }),
        }));
        const installed = await installPortableAccountPluginReleaseForTest({ manifest, activate, accountLifetime });
        onTestFinished(async () => { await installed.dispose(); clearPluginAccountAvailabilityProjection(); accountLifetime.retire(); });
        const pluginId = from === 'another plugin page' ? CALLER_PLUGIN_ID : manifest.id;
        const contributionLocalId = 'tasks';
        const mounted = from === 'own page' || from === 'saved Ask' || from === 'another plugin page' || from === 'foreign page';
        const board = from === 'Board press' || from === 'Board plugin without a press';
        const plugin = from === 'plugin without a press' || from === 'Board plugin without a press';
        const pressed = from === 'own page' || from === 'saved Ask' || from === 'Board press';
        const localId = board ? TRIAGE_WORK_ITEMS_TRANSITION_ACTION_LOCAL_ID_V1 : TRIAGE_TASKS_TRANSITION_ACTION_LOCAL_ID_V1;
        const identity = { pluginId: manifest.id, localId };
        const resolveContributedAction = createPluginUiProjectedActionResolver(installed.projection.actionsById);
        const entryRef = { source: INTERNAL_TASK_SOURCE_V1, kindId: 'task', collisionScope: 'personal', entryId: taskId } as const;
        const pluginCaller = resolveContributedAction({ pluginId: manifest.id,
            localId: TRIAGE_WORK_ITEMS_TRANSITION_ACTION_LOCAL_ID_V1 })!;
        const replayCaller = { kind: 'session', sessionId: 'asking-agent-session' } as const;
        const program = from === 'Agent' || from === 'Automation';
        const invocationSurface = from === 'Agent' ? 'agent' : plugin || from === 'resource' ? 'plugin' : 'ui';
        const actionsSettings = from === 'saved Ask' ? normalizeActionsSettingsV1({ v: 1, actions: {
            [formatQualifiedPluginActionId({ pluginId: manifest.id, localId: 'internal/tasks/transition-v1' })]:
                { approvalRequiredSurfaces: ['plugin'] },
        } }) : undefined;
        const asked = vi.fn();
        nestedActionConfirmation.onShow = approve => { asked(rows.get(key)?.version); approve(); };
        try {
            const outcome = await dispatchPluginSurfaceAction({
                action: identity,
                input: board ? { serverId: scope.serverId, itemId: buildTriageEntryRouteSegmentV1(entryRef), transitionId: 'completed' }
                    : { v: 1, sourceInstanceId: INTERNAL_TASK_SOURCE_INSTANCE_ID_V1, transitionId: 'completed', entryRef },
                clientAction: {}, pluginUiProjection: installed.projection, actionAccountLifetime: accountLifetime, invocationSurface,
                ...(mounted ? { activeMountedUi: true as const,
                    callerPageOrigin: from === 'foreign page' ? { kind: 'machine', machineId: 'foreign-computer' } : { kind: 'account' },
                    callerPluginId: pluginId, callerContributionLocalId: contributionLocalId,
                    callerBinding: mountedCallerBinding({ pluginId, contributionLocalId }) } : {}),
                ...(plugin ? { originSurface: 'ui' as const, callerPluginId: manifest.id,
                    invocation: { kind: 'clientPluginAction' as const, clientActionBinding: { pluginId: manifest.id,
                        contributionLocalId: pluginCaller.id, occurrenceId: pluginCaller.occurrenceId!,
                        sourceCustody: pluginCaller.hostAccountOrigin!.sourceCustody } } } : {}),
                ...(from === 'resource' ? { originSurface: 'ui' as const, callerPluginId: CALLER_PLUGIN_ID, requiredReadOnly: true as const,
                    resourceCaller: { pluginId: CALLER_PLUGIN_ID, serverId: scope.serverId, contributionLocalId: 'status-resource',
                        occurrenceId: 'resource-occurrence', sourceCustody: TARGET_SOURCE_CUSTODY } } : {}),
                resolveContributedAction,
                hostAction: { execute: executor.execute, context: { serverId: scope.serverId, runtimeAccountId: scope.accountId,
                    surface: invocationSurface, authority: program || plugin ? 'account_automation' : 'present_user', actionsSettings,
                    ...(from === 'approval replay' ? { actionCaller: { kind: 'host' as const }, approvedActionReplay: {
                        artifactId: 'approved-agent-request',
                        personDecision: true as const,
                        origin: { surface: 'agent' as const, authority: 'account_automation' as const,
                            accountId: 'requester-account', caller: replayCaller },
                    } } : {}) } },
                requestCurrentIntent: async request => ({ status: 'approved', fingerprint: request.fingerprint }),
            });
            if (from === 'foreign page') {
                expect(outcome).toMatchObject({ ok: false, details: { cause: 'page_from_other_computer' } });
            } else if (from === 'resource') {
                expect(outcome).toMatchObject({ ok: false, reason: 'plugin_action_read_only_required' });
            } else {
                expect(outcome).toMatchObject({ ok: true, result: { kind: 'applied' } });
                const completed = rows.get(key)?.value;
                expect(completed).toMatchObject({ state: 'completed', completedAt: expect.any(Number) });
                if (pressed) expect(completed).toHaveProperty('completedBy', { kind: 'person', accountId: scope.accountId });
                else if (from === 'approval replay') expect(completed).toHaveProperty('completedBy', replayCaller);
                else expect(completed).not.toHaveProperty('completedBy');
            }
            if (from === 'foreign page' || from === 'resource') {
                expect(rows.get(key)?.version).toBe(1);
            }
            if (from === 'saved Ask') {
                expect(asked).toHaveBeenCalledExactlyOnceWith(1);
            }
        } finally { nestedActionConfirmation.onShow = null; }
    });

describe('a Workflow that a plugin Action starts from the App', () => {
    it.each([
        { from: 'the plugin page', startedBy: 'user' },
        { from: 'a host control', startedBy: 'user' },
        { from: 'a confirmed host control', startedBy: 'user' },
        { from: 'the plugin page on another person\'s computer', startedBy: undefined },
        { from: 'the plugin page while it is not in front', startedBy: undefined },
        { from: 'an Agent', startedBy: undefined },
        { from: 'an Automation', startedBy: undefined },
    ] as const)('says that a person started it only after their press: $from', async ({ from, startedBy }) => {
        const accountLifetime = clientAccountLifetime(rpcHomes.get('server-client-action')!.id);
        const { resolveWorkflowRunStartedByForActionCallerV1 } = await import(
            '@happier-dev/protocol/workflows/materializeWorkflowAcceptedSnapshotV1');
        const started: ActionExecutorContext[] = [];
        const run = createClientActionActivation({ accountPlacement: true, invokingUi: true, accountLifetime,
            surfaces: ['ui', 'agent', 'plugin'], accountHandler: async (_input, context) => context.services.actions.execute('workflow.run.start', {
                runId: '1283b2cc-47fb-4324-b19a-3053514b5002', source: { kind: 'inline', definition: { version: 1, defaults: {}, blocks: [
                    { kind: 'wait', id: 'review', document: { text: 'Review', references: [], attachments: [] } }] } } }) });
        const program = from === 'an Agent' || from === 'an Automation';
        await run.composition.reconcile([run.activation]);
        try {
            await dispatchPluginSurfaceAction({
                action: { pluginId: run.action.pluginId, localId: run.action.id }, input: {}, clientAction: {},
                pluginUiProjection: run.projection, actionAccountLifetime: accountLifetime,
                invocationSurface: from === 'an Agent' ? 'agent' : 'ui',
                ...(from === 'the plugin page' ? { activeMountedUi: true as const, callerPageOrigin: { kind: 'account' as const } } : {}),
                ...(from === 'the plugin page on another person\'s computer' ? { activeMountedUi: true as const } : {}),
                ...(from.startsWith('the plugin page') ? { callerPluginId: CALLER_PLUGIN_ID,
                    callerContributionLocalId: 'inspector-app', callerBinding: mountedCallerBinding() } : {}),
                resolveContributedAction: resolveExactClientAction(run.action),
                hostAction: { execute: async (_actionId, _input, context) => {
                    started.push(context!);
                    return { ok: true, result: null };
                }, context: { serverId: accountLifetime.scope.serverId,
                    ...(from === 'a confirmed host control' ? { approvedActionReplay: { personDecision: true } } : {}),
                    ...(program ? { authority: 'account_automation', surface: from === 'an Agent' ? 'agent' : 'ui' }
                        : { authority: 'present_user', surface: 'ui' }) } },
                requestCurrentIntent: async request => ({ status: 'approved', fingerprint: request.fingerprint }),
            });
            expect(started).toHaveLength(1);
            // It stays the plugin's call; only who began it is added.
            expect(started[0]).toMatchObject({ surface: 'plugin', authority: 'account_automation', actionCaller: { kind: 'plugin', pluginId: run.action.pluginId } });
            expect(started[0]!.actionCaller).toEqual(startedBy ? expect.objectContaining({ startedBy }) : expect.not.objectContaining({ startedBy: expect.anything() }));
            if (from === 'a confirmed host control') {
                expect(resolveWorkflowRunStartedByForActionCallerV1(started[0]!.actionCaller!)).toBe('user');
            }
        } finally { await run.composition.unload(); }
    });
});

describe('mounted Design picture saving', () => {
    it.each([
        { name: 'one owned computer online', mode: 'plain', supply: 'online' },
        { name: 'both owned computers offline', mode: 'plain', supply: 'offline' },
        { name: 'both owned computers offline on an encrypted Home', mode: 'e2ee', supply: 'offline' },
        { name: 'no computer', mode: 'plain', supply: 'account' },
        { name: 'a viewer whose permission changed while the page was open', mode: 'plain', supply: 'account', viewer: true },
        { name: 'another person supplies the code', mode: 'plain', supply: 'foreign' },
        { name: 'the App supplies its own code on another person’s computer', mode: 'plain', supply: 'app-code' },
        { name: 'another person supplies the code at dispatch', mode: 'plain', supply: 'foreign', dispatch: 'foreign' },
        { name: 'a different plugin calls from its own page', mode: 'plain', supply: 'account', dispatch: 'other-plugin' },
        { name: 'Design calls without a press', mode: 'plain', supply: 'account', dispatch: 'without-press' },
    ] satisfies readonly { name: string; mode: 'plain' | 'e2ee'; supply: 'online' | 'offline' | 'account' | 'foreign' | 'app-code';
        viewer?: true; dispatch?: 'foreign' | 'other-plugin' | 'without-press' }[])(
        'handles Add a picture for $name', async ({ mode, supply, viewer, dispatch }) => {
        const { manifest, activateAccount } = await import('../../../../../../packages/plugins/design/src/manifest');
        const { DESIGN_ACTION_IDS } = await import('../../../../../../packages/plugins/design/src/actions/designActionIds');
        const { DESIGN_STUDIO_ID } = await import('../../../../../../packages/plugins/design/src/ui/designPage');
        const { designWorkDocument } = await import('../../../../../../packages/plugins/design/src/artifacts/designWorkCreation');
        const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
        const { installPortableAccountPluginReleaseForTest } = await import('@/dev/testkit/harness/portableAccountPlugin');
        const { createHydratedPlainMachineFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
        const { readOwnMachines } = await import('@/sync/store/domains/machines/ownMachines');
        const { readPluginUiAccountExecutableOrigin, readPluginUiContributionSupplies } = await import('@/sync/domains/plugins/ui/projectionOrigins');
        const { projectPluginPortableUiDeclarationsV1 } = await import('@happier-dev/protocol/plugins/contributions/ui');
        const { PluginPortableReleaseManifestV1Schema } = await import('@happier-dev/protocol/plugins/availability');
        const { normalizePluginInstalledUiDeclarations } = await import('@/sync/domains/plugins/ui/projection');
        const { mergeInstalledPluginUiProjections, unionPluginUiProjections } = await import('@/sync/domains/plugins/ui/projectionUnion');
        const { ARTIFACT_VIEW_ONLY_V1 } = await import('@happier-dev/protocol/artifacts/artifactAccessV1');
        const { designActionFailureWords, designBuildPictureFailureText, sayRefusedDesignActions } = await import('../../../../../../packages/plugins/design/src/ui/designMessages');
        const { ARTIFACT_UPLOAD_CONTENT_TYPE_V1, decodeBinaryUploadMetadataV1 } = await import('@happier-dev/transfers');
        const { ArtifactDesignBuildUploadV1Schema } = await import('@happier-dev/protocol/artifacts/artifactDesignBuildUploadV1');
        const { AUTOMATION_ACTION_INDEX_HTTP_PATH_V1 } = await import('@happier-dev/protocol/automations/automationActionTriggerV1');

        const homes = createHomeGovernanceHarness();
        installHomeGovernanceBoundaries(homes);
        await homes.reset();
        onTestFinished(() => homes.reset());
        const accountId = 'test-account';
        const homeId = 'srv_design_picture';
        const secret = new Uint8Array(32).fill(24);
        const serverId = await homes.addHome({ name: 'Picture Home', serverUrl: 'https://design-picture.test',
            accountId, currentAccount: true, accountEncryptionMode: mode,
            ...(mode === 'e2ee' ? { serverIdentityId: homeId, credentials: {
                token: createAccountTokenForTests(accountId, { currentAccount: true }),
                secret: Buffer.from(secret).toString('base64url'),
            } } : {}) });
        if (mode === 'e2ee') {
            homes.answer(serverId, 'GET /v1/account/encryption/currentness', {
                body: await createSealingLegacyAccountEncryptionCurrentnessFixture({ accountId, homeId, secret }),
            });
            serveItemShareRecord(homes, serverId, 'artifact');
        }
        const account = await captureLazyActionAccountContext(serverId);
        onTestFinished(() => account.dispose());
        const lifetime = account.accountLifetime;
        const installed = await installPortableAccountPluginReleaseForTest({ manifest, activate: activateAccount, accountLifetime: lifetime });
        onTestFinished(async () => { await installed.dispose(); clearPluginAccountAvailabilityProjection(); });
        const { header, snapshot } = designWorkDocument({ title: 'Blank Design' });
        const created = await account.createArtifactDocument({ header, body: snapshot });
        const uploadPath = `/v1/artifacts/${created.artifactId}/design-builds`;
        const uploads: { contentType: string | null; frame?: Uint8Array }[] = [];
        homes.answer(serverId, `POST ${uploadPath}`, { async select(_input, { init }) {
            // The Home decides edit access when the upload arrives, even if the page was already open.
            if (viewer) return { status: 403, body: { error: ARTIFACT_VIEW_ONLY_V1 } };
            const body = init?.body;
            const frame = mode !== 'e2ee' ? undefined
                : body && typeof body === 'object' && 'uri' in body && typeof body.uri === 'string'
                    ? await new (await import('expo-file-system')).File(body.uri).bytes()
                    : new Uint8Array(await new Response(body).arrayBuffer());
            uploads.push({ contentType: new Headers(init?.headers).get('content-type'), frame });
            return { body: { number: 1 } };
        } });

        const accountProjection = readPluginAccountAvailability(lifetime.scope).readAccountUiProjection();
        if (!accountProjection) throw new Error('Expected the installed Design Account projection');
        const studioId = `surfacePlacement:${manifest.id}:${DESIGN_STUDIO_ID}`;
        const ownsMachine = supply === 'online' || supply === 'offline';
        const inOwnPage = ownsMachine || supply === 'account';
        if (ownsMachine) {
            const active = supply === 'online';
            const machine = { active, activeAt: active ? Date.now() : 0 };
            await publishManageMachine(lifetime.scope, 'picture-owner-1', machine, active ? [] : [
                createHydratedPlainMachineFixture({ id: 'picture-owner-2', accountId, machine }),
            ]);
        }
        const ownMachineIds = readOwnMachines(lifetime.scope).map(machine => machine.id).sort();
        expect(ownMachineIds).toEqual(supply === 'online' ? ['picture-owner-1']
            : supply === 'offline' ? ['picture-owner-1', 'picture-owner-2'] : []);
        const machineId = supply === 'online' ? 'picture-owner-1' : inOwnPage ? null : 'picture-other';
        const entries = projectPluginPortableUiDeclarationsV1(PluginPortableReleaseManifestV1Schema.parse(manifest));
        const declaredStudio = normalizePluginInstalledUiDeclarations(entries, 'web').surfacePlacementsById[studioId];
        if (!declaredStudio) throw new Error('Expected the authored Studio placement');
        const retained = supply === 'offline' ? unionPluginUiProjections(ownMachineIds.map(id => ({
            machineId: id, serverId: lifetime.scope.serverId, phase: 'retainedOffline', interactionEnabled: false,
            projection: { ...installed.projection, surfacePlacementsById: { [studioId]: declaredStudio } },
        }))).pluginUiProjection : null;
        // Use the shell's merged descriptor for both Account custody and optional Machine supplies.
        const projection = mergeInstalledPluginUiProjections([accountProjection], retained);
        const resolveContributedAction = createPluginUiProjectedActionResolver(projection?.actionsById);
        const action = { pluginId: manifest.id, localId: DESIGN_ACTION_IDS.builtAddPicture };
        const declaration = resolveContributedAction(action);
        if (!declaration?.available) throw new Error('Expected the installed Design Account Action');
        const studio = projection?.surfacePlacementsById[studioId];
        const accountMounted = supply === 'account' || supply === 'offline';
        const accountExecutionOrigin = accountMounted
            ? readPluginUiAccountExecutableOrigin(studio) ?? undefined : undefined;
        const supplyMachineIds = machineId === null ? readPluginUiContributionSupplies(studio).map(item => item.machineId) : undefined;
        if (accountMounted) expect(accountExecutionOrigin).toBeDefined();
        if (supply === 'offline') expect([...(supplyMachineIds ?? [])].sort()).toEqual(ownMachineIds);
        const scope = lifetime.scope;

        const controller = createBoundPluginSurfaceController({ facts: {
            ...surfaceContext(manifest.id), contributionId: DESIGN_STUDIO_ID, surfaceId: studioId, serverId, accountLifetime: lifetime,
            machineId, supplyMachineIds, accountExecutionOrigin,
            rendererKind: supply === 'app-code' ? 'reactNative' : 'hostedWeb',
            occurrenceId: accountMounted ? studio?.occurrenceId : declaration.occurrenceId, interactionEnabled: true,
            daemonInteractionEnabled: supply === 'online', pluginUiProjection: projection, resolveContributedAction,
        } });
        onTestFinished(() => controller.dispose());
        const png = {
            width: 1, height: 1, mime: 'image/png',
            data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACklEQVR4nGNgAAIAAAUAAen63NgAAAAASUVORK5CYII=',
        };
        const confirm = vi.fn((accept: () => void, cancel: () => void) => {
            if (dispatch === 'foreign') accept();
            else cancel();
        });
        nestedActionConfirmation.onShow = confirm;
        onTestFinished(() => { nestedActionConfirmation.onShow = null; });
        const pictureInput = {
            designArtifactRef: { kind: 'artifact', serverId: lifetime.scope.serverId, artifactId: created.artifactId },
            requestId: '11111111-1111-4111-8111-111111111111', pickedPicture: png,
            reference: { kind: 'rendered', selection: { kind: 'revision', revision: { headerVersion: 1, bodyVersion: 1 } },
                viewId: 'phone', views: [{ id: 'phone', frameId: 'frame', viewportId: 'phone', modeId: 'light', reference: png }] },
        } satisfies PluginUiJsonValueV1;
        const requestStart = homes.requests.length;
        const buildRoute = `/v1/artifacts/${created.artifactId}/design-builds`;
        if (dispatch) {
            const pluginId = dispatch === 'other-plugin' ? 'example.other-picture-plugin' : manifest.id;
            const authority = dispatch === 'without-press' ? 'account_automation' : 'present_user';
            const executor = createActionExecutor(createActionExecutorBoundaryFixture({}));
            const result = await dispatchPluginSurfaceAction({
                action, input: pictureInput, clientAction: {}, actionAccountLifetime: lifetime,
                callerPluginId: pluginId, callerContributionLocalId: DESIGN_STUDIO_ID,
                callerPageOrigin: dispatch === 'foreign'
                    ? { kind: 'machine', machineId: 'picture-other', hasOwnCode: () => false } : { kind: 'account' },
                callerBinding: { pluginId, contributionLocalId: DESIGN_STUDIO_ID, occurrenceId: declaration.occurrenceId },
                ...(dispatch === 'without-press'
                    ? { invocationSurface: 'plugin', originSurface: 'agent' } : { activeMountedUi: true }),
                pluginUiProjection: projection, resolveContributedAction,
                hostAction: { execute: executor.execute, context: { serverId, authority } },
            });
            expect(result).toMatchObject({ ok: false });
            if (dispatch === 'foreign') {
                expect(result, JSON.stringify(result)).toMatchObject({ ok: false, code: 'artifact_content_unavailable' });
                expect(result).not.toHaveProperty('actionHandlerInvocation', 'notStarted');
                expect(confirm).toHaveBeenCalledTimes(1);
            } else {
                expect(confirm).not.toHaveBeenCalled();
            }
            expect(homes.requestsFor(buildRoute)).toEqual([]);
            expect(uploads).toEqual([]);
            return;
        }
        const mountedResult = async () => {
            if (supply === 'offline') return await controller.dispatchAction(action, pictureInput);
            const surface = createPluginSurfaceContextFixture({ accountEncryptionMode: mode,
                accountScope: scope, target: { kind: 'app' },
                mount: { kind: 'destination', destination: { pluginId: manifest.id, localId: DESIGN_STUDIO_ID }, container: 'appPage' },
            });
            const carrier = await physicalHostApiCarrier(supply === 'app-code' ? 'react-native' : 'hosted-web',
                controller.hostApi, controller.isCurrent, mode, controller.surfaceContext, true, surface);
            onTestFinished(() => carrier.dispose());
            const execute = sayRefusedDesignActions(carrier.api.executeAction.bind(carrier.api),
                (error, signal) => designActionFailureWords(carrier.api, error, signal), new AbortController().signal);
            return await execute(action, pictureInput);
        };
        let presented: string | undefined;
        const outcome = await settleComposed(mountedResult().catch(async error => {
            if (viewer) presented = await designBuildPictureFailureText(error);
            throw error;
        }));
        expect.soft(confirm).not.toHaveBeenCalled();
        if (viewer) {
            expect(outcome).toMatchObject({ settled: 'rejected', code: ARTIFACT_VIEW_ONLY_V1 });
            expect(presented).toBe('View only');
            expect(uploads).toEqual([]);
        } else if (inOwnPage) {
            expect(outcome, JSON.stringify(outcome)).toEqual({ settled: 'fulfilled', result: { number: 1 } });
            expect(uploads).toHaveLength(1);
            expect(uploads[0]?.contentType).toBe(ARTIFACT_UPLOAD_CONTENT_TYPE_V1);
            if (mode === 'e2ee') {
                const uploaded = uploads[0]?.frame;
                if (!uploaded) throw new Error('Expected an encrypted binary upload');
                const frame = Buffer.from(uploaded);
                const headerEnd = frame.indexOf(10);
                expect(headerEnd).toBeGreaterThan(0);
                const metadata = ArtifactDesignBuildUploadV1Schema.parse(decodeBinaryUploadMetadataV1(frame.subarray(0, headerEnd)));
                expect(metadata.manifest).toEqual({ t: 'encrypted', c: expect.any(String) });
                const storedParts = metadata.blobs.flatMap(blob => blob.upload ? [blob.upload] : []);
                expect(storedParts.length).toBeGreaterThan(0);
                expect(storedParts.every(part => part.t === 'encrypted')).toBe(true);
                expect(frame.byteLength - headerEnd - 1).toBe(storedParts.reduce((total, part) => total + part.storedSizeBytes, 0));
                expect(frame.includes(Buffer.from(png.data, 'base64'))).toBe(false);
                expect(frame.includes(Buffer.from(png.data))).toBe(false);
                expect(frame.includes(Buffer.from('"pictureBy"'))).toBe(false);
            }
            expect(homes.requestsFor(buildRoute)).toHaveLength(1);
            expect(homes.requests.slice(requestStart).filter(({ path }) => path === AUTOMATION_ACTION_INDEX_HTTP_PATH_V1))
                .toHaveLength(1);
        } else {
            expect(outcome).toMatchObject({ settled: 'rejected' });
            expect(homes.requestsFor(buildRoute)).toEqual([]);
            expect(uploads).toEqual([]);
        }
    });
});
