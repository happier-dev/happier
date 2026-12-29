import * as React from 'react';
import type { RuntimeActionExecute } from '@happier-dev/protocol/actions/executor/types';
import { DEFAULT_LOCAL_SERVICE_CAPABILITIES } from '@happier-dev/protocol/features/payload/capabilities/localServiceCapabilities';
import { createProjectServiceDeclarationTargetIdV1 } from '@happier-dev/protocol/local/services/actions/v1';
import { RPC_ERROR_CODES } from '@happier-dev/protocol/rpcErrors';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type {
    LocalServiceLaunchTargetV1} from '@happier-dev/protocol/local/services/launcher/v1';
import type {
    LocalServicePublicExposureV1,
    LocalServicePublicPreviewSnapshotV1,
} from '@happier-dev/protocol/local/services/public/v1';

import { pressTestInstanceAsync, renderScreen, renderWithAppProviders } from '@/dev/testkit';
import type { CustomModalChromeConfig, IModal } from '@/modal/types';
import { ShareSheet } from '@happier-dev/plugin-ui/components';
import { act } from 'react-test-renderer';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import {
    applyLocalServicePublicPreviewSnapshot,
    createLocalServicePublicPreviewState,
} from '@/sync/domains/local/services/publicPreview/store';

import { LocalServicePublicPreviewControls, resolveLocalServicePublicLinkOffer } from './LocalServicePublicPreviewControls';
import { storage } from '@/sync/domains/state/storage';
import { createBrowserWorkspaceOpeningFixture } from '@/dev/testkit/fixtures/browserWorkspaceOpening';
import { createLocalServicesRuntimeActionExecutor } from '@/sync/domains/local/services/actions/runtimeActionExecutor';
import { createFrontDoorRuntimeActionExecutor, type FrontDoorRuntimeActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { createLocalServicePublicPreviewActions } from './publicPreviewActions';
import { t } from '@/text';
import { createActionExecutorBoundaryFixture, createUiActionExecutorBoundary } from '@/dev/testkit/fixtures/actionExecutorBoundary';
import { copyLocalServicePublicPreviewUrlViaMachineRpc } from '@/sync/domains/local/services/publicPreview/machineRpc';
import * as machineRpc from '@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc';
import { primeServerFeaturesSnapshot } from '@/sync/api/capabilities/serverFeaturesClient';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { useLocalServicePresentationFeatures } from './useLocalServicePublicPreviewFeature';

const executeOnMachine = vi.fn<RuntimeActionExecute>();
// The Account Action transport and modal host are genuine boundaries; Action admission,
// preview registration, public-preview actions and control logic remain real.

const originalSettings = storage.getState().settings;
afterEach(() => storage.setState({ settings: originalSettings }));

const modalSpies = vi.hoisted(() => ({
    alert: vi.fn<IModal['alert']>(),
    confirm: vi.fn<IModal['confirm']>(async () => true),
    alertAsync: vi.fn<IModal['alertAsync']>(async () => {}),
    show: vi.fn<IModal['show']>(() => 'modal-id'),
}));

vi.mock('@/modal', async () => {
    const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
    return createModalModuleMock({
        spies: { alert: modalSpies.alert, confirm: modalSpies.confirm, alertAsync: modalSpies.alertAsync, show: modalSpies.show },
    }).module;
});

type ExposureSheetProps = Readonly<{
    modeChoices: readonly { mode: string; label: string }[];
    ttlChoices: readonly { ttlMs: number; label: string }[];
    onResolve: (decision: { mode: string; ttlMs: number } | null) => void;
}>;

/**
 * Let the create chain settle.
 *
 * The create control's `onPress` returns immediately — the flow is a detached async IIFE (sheet →
 * decision → `runner.run` → `actions.create`), so pressing and asserting in the same tick sees a
 * spy that has not been called yet. This drains the microtask queue those awaits sit on.
 */
async function flushCreateChain(): Promise<void> {
    for (let i = 0; i < 8; i += 1) await Promise.resolve();
}

/** The props the component handed the consequence sheet on its most recent create press. */
function lastExposureSheetProps(): ExposureSheetProps {
    const call = modalSpies.show.mock.calls.at(-1);
    const config = call?.[0] as unknown as Readonly<{ props?: ExposureSheetProps }> | undefined;
    if (!config?.props) throw new Error('the consequence sheet was never shown');
    return config.props;
}

/**
 * Answer the consequence sheet the next time it is shown.
 *
 * The create flow is ONE `Modal.show` card now, not `Modal.confirm` followed by two `alertAsync`
 * choice prompts (F0 §3.D): the user reads the three consequences and picks the lifetime and link
 * type in the same moment they commit. `chooseTtlIndex` picks from the lifetimes the component
 * actually offered, so the test asserts the policy-narrowed choice rather than restating a constant.
 * Pass `null` to back out, which must create nothing.
 */
function answerExposureSheet(answer: null | { chooseTtlIndex?: number; chooseModeIndex?: number }): void {
    modalSpies.show.mockImplementationOnce((config) => {
        // `Modal.show`'s config is generic over any custom modal component, so it does not overlap
        // this sheet's concrete props type. Narrowing through `unknown` at the mocked-boundary is
        // the only honest route; the shape is asserted immediately below by using every field.
        const props = (config as unknown as Readonly<{ props: ExposureSheetProps }>).props;
        if (answer === null) {
            props.onResolve(null);
            return 'modal-id';
        }
        const mode = props.modeChoices[answer.chooseModeIndex ?? 0];
        const ttl = props.ttlChoices[answer.chooseTtlIndex ?? 0];
        props.onResolve(mode && ttl ? { mode: mode.mode, ttlMs: ttl.ttlMs } : null);
        return 'modal-id';
    });
}

const target = {
    id: 'preview:preview_1',
    source: 'registered_preview',
    machineId: 'machine_1',
    sessionId: 'session_1',
    title: 'Dashboard',
    confidence: 'high',
    state: 'available',
    actions: [],
    browserTarget: {
        kind: 'localServicePreview',
        targetId: 'preview_1',
        sessionId: 'session_1',
        machineId: 'machine_1',
    },
} satisfies LocalServiceLaunchTargetV1;

const snapshot = {
    v: 1,
    machineId: 'machine_1',
    sessionId: 'session_1',
    previewId: 'preview_1',
    generatedAt: 2_000,
    refreshState: 'idle',
    policy: {
        enabled: true,
        allowedModes: ['secret_link'],
        maxTtlMs: 600_000,
        maxConcurrentExposures: 1,
        dnsTlsRequired: true,
        auditRequired: true,
        rateLimitProfileIds: ['default'],
    },
    exposures: [],
    diagnostics: [],
} satisfies LocalServicePublicPreviewSnapshotV1;

const previewState = applyLocalServicePublicPreviewSnapshot(
    createLocalServicePublicPreviewState(),
    snapshot,
);

const activeDifferentPreviewExposure = {
    exposureId: 'public_preview_2',
    previewId: 'preview_2',
    sessionId: 'session_1',
    machineId: 'machine_1',
    mode: 'secret_link',
    state: 'active',
    publicUrl: 'https://preview.example.test/s/public_preview_2',
    issuedAt: Date.now(),
    expiresAt: Date.now() + 600_000,
    rateLimitProfileId: 'default',
} satisfies LocalServicePublicExposureV1;

const activeCurrentPreviewExposure = {
    ...activeDifferentPreviewExposure,
    exposureId: 'public_preview_1',
    previewId: 'preview_1',
    publicUrl: 'https://preview.example.test/s/public_preview_1',
} satisfies LocalServicePublicExposureV1;

const activePreviewState = applyLocalServicePublicPreviewSnapshot(
    createLocalServicePublicPreviewState(),
    {
        ...snapshot,
        exposures: [activeCurrentPreviewExposure],
    },
);

const policyDisabledPreviewState = applyLocalServicePublicPreviewSnapshot(
    createLocalServicePublicPreviewState(),
    {
        ...snapshot,
        policy: {
            ...snapshot.policy,
            enabled: false,
        },
    },
);

const dnsTlsDisabledPreviewState = applyLocalServicePublicPreviewSnapshot(
    createLocalServicePublicPreviewState(),
    {
        ...snapshot,
        refreshState: 'error',
        policy: {
            ...snapshot.policy,
            enabled: false,
        },
        diagnostics: [{
            v: 1,
            code: 'public_policy_denied',
            severity: 'error',
            scope: 'publicPreview',
            previewId: 'preview_1',
            emittedAtMs: 2_000,
            details: {
                reasonCode: 'dns_tls_unavailable',
            },
        }],
    },
);

function findCreatePressable(result: Awaited<ReturnType<typeof renderWithAppProviders>>) {
    return result.tree.root.findAll((node) =>
        node.props?.testID === 'local-service-public-preview-controls-target:preview_1-create'
        && typeof node.props?.onPress === 'function')[0];
}

const clipboardUnavailable = { ok: false, errorCode: 'clipboard_unavailable', error: 'clipboard_unavailable' } as const;
const clipboardCopied = { ok: true, result: { status: 'copied' } } as const;

describe('LocalServicePublicPreviewControls (consequence sheet before create)', () => {
    beforeEach(() => {
        modalSpies.alert.mockReset();
        modalSpies.confirm.mockReset();
        modalSpies.confirm.mockResolvedValue(true);
        modalSpies.alertAsync.mockReset();
        modalSpies.alertAsync.mockImplementation(async () => {});
        modalSpies.show.mockReset();
        modalSpies.show.mockImplementation(() => 'modal-id');
        executeOnMachine.mockReset();
    });

    it('keeps the Copy Link refusal through the Action adapter and shared failure presenter', async () => {
        const failureCause = { phase: 'rpc.handler', errorClass: 'RpcError' as const,
            errorCode: RPC_ERROR_CODES.FORBIDDEN, httpStatus: 403 };
        const rpc = vi.spyOn(machineRpc, 'machineRpcWithServerScope').mockResolvedValue({ ok: false, errorCode: RPC_ERROR_CODES.FORBIDDEN,
            error: 'private transport details', failureCause });
        const serverId = 'copy-refusal-home';
        primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready', features: createRootLayoutFeaturesResponse({
            features: { localServices: { enabled: true, publicPreview: { enabled: true } } },
        }) } });
        const runtimeActionExecute = createFrontDoorRuntimeActionExecutor(createUiActionExecutorBoundary(createActionExecutorBoundaryFixture({
            runtimeActionExecute: createLocalServicesRuntimeActionExecutor({ copyPublicPreviewUrl: copyLocalServicePublicPreviewUrlViaMachineRpc }),
        }), 'account_1'));
        const copyToClipboard = vi.fn(async () => clipboardCopied);
        const actions = createLocalServicePublicPreviewActions({ runtimeActionExecute, serverId,
            expectedAccountId: 'account_1', copyToClipboard });
        const now = Date.now();
        const state = applyLocalServicePublicPreviewSnapshot(createLocalServicePublicPreviewState(), {
            ...snapshot, generatedAt: now, exposures: [{ ...activeCurrentPreviewExposure, issuedAt: now, expiresAt: now + 600_000 }],
        });
        const result = await renderWithAppProviders(<LocalServicePublicPreviewControls launchTargets={[target]} state={state} actions={actions} />);
        try {
            const copy = result.tree.root.findAll(node => node.props?.testID === 'local-service-public-preview-controls-exposure:public_preview_1-copy'
                && typeof node.props.onPress === 'function')[0];
            expect(copy).toBeTruthy();
            const { act } = await import('react-test-renderer');
            await act(async () => {
                copy.props.onPress();
                await vi.waitFor(() => expect(modalSpies.alert).toHaveBeenCalled());
            });
            expect(rpc).toHaveBeenCalledOnce();
            expect(modalSpies.alert.mock.calls.at(-1)?.[1]).toBe(t('localServices.actions.failure.refused', {}));
            expect(copyToClipboard).not.toHaveBeenCalled();
            const details = modalSpies.alert.mock.calls.at(-1)?.[2]?.find(button => button.text === t('common.details'));
            expect(details).toBeTruthy();
            details?.onPress?.();
            expect(modalSpies.alert.mock.calls.at(-1)?.[1]).toContain(RPC_ERROR_CODES.FORBIDDEN);
            expect(modalSpies.alert.mock.calls.at(-1)?.[1]).toContain('rpc.handler');
            expect(modalSpies.alert.mock.calls.at(-1)?.[1]).not.toContain('private transport details');
        } finally { await result.unmount(); rpc.mockRestore(); }
    });

    it('does not offer Share for a Ready managed Service without registration intent', () => {
        const ready = { ...target, source: 'managed_service', sourceClass: { kind: 'managed_service', managedServiceId: 'managed_1' },
            cwd: '/workspace/web', sessionId: undefined, browserTarget: undefined, actions: ['manage'],
        } satisfies LocalServiceLaunchTargetV1;
        expect(resolveLocalServicePublicLinkOffer({ state: previewState, launchTarget: ready })).toBeNull();
    });

    it.each([true, false])('registers a running Sessionless Service before offering sharing choices (registration enabled=%s)', async (registrationEnabled) => {
        const serviceTarget = { kind: 'managed_service' as const, machineId: 'machine_1', managedServiceId: 'managed_1',
            workspaceId: 'workspace_1', cwd: '/workspace/web',
            declaration: { workspaceRefId: 'workspace_1', selection: { kind: 'manifest' as const, name: 'web' } } };
        // Same typed shape captured from #54: running, register_preview, no private preview or Session.
        const launchTarget = { ...target, id: 'managed:managed_1', source: 'managed_service',
            sourceClass: { kind: 'managed_service', managedServiceId: 'managed_1' }, serviceState: 'running',
            actions: ['manage', 'register_preview'], browserTarget: undefined, sessionId: undefined,
            cwd: serviceTarget.cwd, declaration: serviceTarget.declaration, workspaceId: serviceTarget.workspaceId,
        } satisfies LocalServiceLaunchTargetV1;
        const resource = { previewId: 'preview_1', machineId: 'machine_1', serviceTarget,
            owner: { kind: 'user', id: 'account_1' }, target: { scheme: 'http', host: '127.0.0.1', port: 42514 },
            initialPath: { pathname: '/', search: '' }, display: { title: 'Dashboard', addressLabel: 'localhost:42514' }, originMode: 'host' } as const;
        const preview = { previewId: resource.previewId, resource, expiresAt: 61_000, diagnostics: [] };
        executeOnMachine.mockResolvedValue({ protocolVersion: 1, status: 'created', preview,
            snapshot: { v: 1, machineId: 'machine_1', generatedAt: 1_000, refreshState: 'idle', resources: [resource], previews: [preview], diagnostics: [] } });
        const openDetailsTab = vi.fn();
        const fixture = createBrowserWorkspaceOpeningFixture({ openDetailsTab, scope: 'workspaceDetails', platform: 'web' }, {
            isActionEnabled: id => id !== 'localServices.preview.openOrCreate' || registrationEnabled,
            runtimeActionExecute: createLocalServicesRuntimeActionExecutor({ executeOnMachine }),
        });
        const runtimeActionExecute = createFrontDoorRuntimeActionExecutor({
            execute: (id, input, context) => fixture.executor.execute(id, input, { ...context, ...fixture.context }),
        });
        const actions = createLocalServicePublicPreviewActions({ runtimeActionExecute, serverId: fixture.context.serverId,
            expectedAccountId: 'account_1', copyToClipboard: async () => clipboardUnavailable });
        const state = applyLocalServicePublicPreviewSnapshot(createLocalServicePublicPreviewState(), {
            ...snapshot, policy: { ...snapshot.policy, allowedModes: ['secret_link', 'people'] },
        });
        storage.setState({ settings: { ...originalSettings, actionsSettingsV1: {
            v: 1, actions: {}, approvalWaivedSurfaces: { 'localServices.publicPreview.create': ['ui'] },
        } } });
        answerExposureSheet(null);
        const result = await renderWithAppProviders(<LocalServicePublicPreviewControls launchTargets={[launchTarget]} state={state} actions={actions} />);
        try {
            const share = result.tree.root.findAll(node => node.props?.testID === 'local-service-public-preview-controls-target:managed:managed_1-create'
                && typeof node.props.onPress === 'function')[0];
            expect(share, 'a running register_preview Service must offer Share before its first Open').toBeTruthy();
            const { act } = await import('react-test-renderer');
            await act(async () => {
                await share.props.onPress();
                await vi.waitFor(() => {
                    if (registrationEnabled) {
                        expect(modalSpies.alert.mock.calls, 'registration must succeed before the exposure sheet').toEqual([]);
                        expect(modalSpies.show).toHaveBeenCalledTimes(1);
                    } else expect(modalSpies.alert).toHaveBeenCalled();
                });
            });
            if (registrationEnabled) {
                expect(lastExposureSheetProps().modeChoices.map(choice => choice.mode)).toEqual(['secret_link', 'people']);
                expect(executeOnMachine).toHaveBeenCalledWith(expect.objectContaining({
                    actionId: 'localServices.preview.openOrCreate',
                    input: { machineId: 'machine_1', serviceTarget },
                }));
            } else {
                expect(modalSpies.show).not.toHaveBeenCalled();
                expect(executeOnMachine).not.toHaveBeenCalled();
            }
            expect(openDetailsTab).not.toHaveBeenCalled();
        } finally {
            await result.unmount();
            fixture.dispose();
        }
    });

    it('registers a declared Service published with a stable browser locator, then shares its exact occurrence', async () => {
        // #131 C41: the launcher feed and the registration both publish the stable
        // `project-service:` locator for Open. Share must still register first and
        // bind the exposure to the registered preview and its exact occurrence.
        const serviceTarget = { kind: 'managed_service' as const, machineId: 'machine_1', managedServiceId: 'managed_1',
            workspaceId: 'workspace_1', cwd: '/workspace/web',
            declaration: { workspaceRefId: 'workspace_1', selection: { kind: 'manifest' as const, name: 'web' } } };
        const stableLocator = { kind: 'localServicePreview' as const, targetId: createProjectServiceDeclarationTargetIdV1({
                id: serviceTarget.workspaceId, serverId: 'home_1', machineId: serviceTarget.machineId,
            }, serviceTarget.declaration.selection),
            machineId: 'machine_1', display: { title: 'Web' } };
        const launchTarget = { ...target, id: stableLocator.targetId, source: 'managed_service',
            sourceClass: { kind: 'managed_service', managedServiceId: 'managed_1' }, serviceState: 'running',
            actions: ['open_preview', 'register_preview'], browserTarget: stableLocator, sessionId: undefined,
            cwd: serviceTarget.cwd, declaration: serviceTarget.declaration, workspaceId: serviceTarget.workspaceId,
        } satisfies LocalServiceLaunchTargetV1;
        const resource = { previewId: 'managed_1', machineId: 'machine_1', serviceTarget, browserTarget: stableLocator,
            owner: { kind: 'user', id: 'account_1' }, target: { scheme: 'http', host: '127.0.0.1', port: 42514 },
            initialPath: { pathname: '/', search: '' }, display: { title: 'Web', addressLabel: 'localhost:42514' }, originMode: 'host' } as const;
        const preview = { previewId: resource.previewId, resource, expiresAt: 61_000, diagnostics: [] };
        const now = Date.now();
        const created = { exposureId: 'exposure_c41', previewId: resource.previewId, machineId: 'machine_1', serviceTarget,
            mode: 'secret_link' as const, state: 'active' as const, publicUrl: 'https://preview.happier.test/v1/local-services/public/exposure_c41',
            issuedAt: now, expiresAt: now + 600_000, rateLimitProfileId: 'default' };
        // Registration runs through the real Action executor down to the Machine RPC boundary.
        executeOnMachine.mockResolvedValue({ protocolVersion: 1, status: 'created', preview,
            snapshot: { v: 1, machineId: 'machine_1', generatedAt: 1_000, refreshState: 'idle', resources: [resource], previews: [preview], diagnostics: [] } });
        const fixture = createBrowserWorkspaceOpeningFixture({ openDetailsTab: vi.fn(), scope: 'workspaceDetails', platform: 'web' }, {
            runtimeActionExecute: createLocalServicesRuntimeActionExecutor({ executeOnMachine }),
        });
        const frontDoor = createFrontDoorRuntimeActionExecutor({
            execute: (id, input, context) => fixture.executor.execute(id, input, { ...context, ...fixture.context }),
        });
        // The create Action is observed at the front-door transport boundary; its approval owner is not under test.
        const createRequests: Parameters<typeof frontDoor>[0][] = [];
        const runtimeActionExecute: FrontDoorRuntimeActionExecute = async request => {
            if (request.actionId !== 'localServices.publicPreview.create') return frontDoor(request);
            createRequests.push(request);
            return { protocolVersion: 1, exposure: created };
        };
        const actions = createLocalServicePublicPreviewActions({ runtimeActionExecute, serverId: fixture.context.serverId,
            expectedAccountId: 'account_1', copyToClipboard: async () => clipboardUnavailable });
        storage.setState({ settings: { ...originalSettings, actionsSettingsV1: {
            v: 1, actions: {}, approvalWaivedSurfaces: { 'localServices.publicPreview.create': ['ui'] },
        } } });
        answerExposureSheet({});
        const result = await renderWithAppProviders(<LocalServicePublicPreviewControls launchTargets={[launchTarget]} state={previewState} actions={actions} />);
        try {
            const share = result.tree.root.findAll(node => typeof node.props?.testID === 'string'
                && node.props.testID.endsWith('-create') && typeof node.props.onPress === 'function')[0];
            expect(share, 'a running declared Service must offer Share before its first Open').toBeTruthy();
            const { act } = await import('react-test-renderer');
            await act(async () => {
                await share.props.onPress();
                await vi.waitFor(() => expect(createRequests).toHaveLength(1));
            });
            expect(modalSpies.alert.mock.calls, 'registration and share must both succeed').toEqual([]);
            expect(executeOnMachine).toHaveBeenCalledWith(expect.objectContaining({
                actionId: 'localServices.preview.openOrCreate', input: { machineId: 'machine_1', serviceTarget } }));
            expect(createRequests[0]!.input).toMatchObject({ machineId: 'machine_1', previewId: resource.previewId, serviceTarget });
            expect(createRequests[0]!.input).not.toHaveProperty('sessionId');
        } finally {
            await result.unmount();
            fixture.dispose();
        }

        // Reopening reconstructs the row from the stable launcher feed and a Home snapshot.
        const otherOccurrence = { ...created, exposureId: 'other_occurrence', previewId: 'managed_2',
            serviceTarget: { ...serviceTarget, managedServiceId: 'managed_2' } };
        const reopenedState = applyLocalServicePublicPreviewSnapshot(createLocalServicePublicPreviewState(), {
            ...snapshot, generatedAt: now, exposures: [otherOccurrence, created],
        });
        const reopened = await renderWithAppProviders(
            <LocalServicePublicPreviewControls launchTargets={[launchTarget]} state={reopenedState} actions={actions} shareInActionLine />,
        );
        try {
            const ids = reopened.tree.root.findAll(node => typeof node.props.testID === 'string').map(node => node.props.testID);
            expect(ids).toContain('local-service-public-preview-controls-exposure:exposure_c41-copy');
            expect(ids).toContain('local-service-public-preview-controls-exposure:exposure_c41-revoke');
            expect(ids.some(id => id.includes('other_occurrence'))).toBe(false);
            expect(resolveLocalServicePublicLinkOffer({ state: reopenedState, launchTarget })).toBeNull();
        } finally {
            await reopened.unmount();
        }
    });

    it('states the consequences and creates only what the sheet returned', async () => {
        const create = vi.fn(async () => undefined);

        answerExposureSheet({});

        const result = await renderWithAppProviders(
            <LocalServicePublicPreviewControls
                launchTargets={[]}
                browserTarget={target.browserTarget}
                serviceTitle={target.title}
                state={previewState}
                actions={{ create, copyUrl: vi.fn(async () => true), revoke: vi.fn(async () => undefined) }}
            />,
        );

        const pressable = findCreatePressable(result);
        expect(pressable).toBeTruthy();
        await pressable.props.onPress();
        await flushCreateChain();

        // ONE dialog, not three. The old flow was `confirm` → mode `alertAsync` → ttl `alertAsync`,
        // which asked the user to commit before telling them what they were committing to.
        expect(modalSpies.show).toHaveBeenCalledTimes(1);
        expect(modalSpies.confirm).not.toHaveBeenCalled();
        expect(modalSpies.alertAsync).not.toHaveBeenCalled();

        // The sheet names the service and is the surface that carries the consent.
        const config = modalSpies.show.mock.calls[0]?.[0] as Readonly<{
            chrome?: Readonly<{ title?: string }>;
        }>;
        expect(config.chrome?.title).toContain('Dashboard');

        // The policy admits exactly one lifetime here, so the sheet offers exactly that one and the
        // exposure shape is explicit rather than a hard-coded 10 minutes.
        expect(create).toHaveBeenCalledWith(target.browserTarget, { mode: 'secret_link', ttlMs: 600_000 });
        await result.unmount();
    });

    it('creates nothing when the user backs out of the sheet', async () => {
        const create = vi.fn(async () => undefined);

        answerExposureSheet(null);

        const result = await renderWithAppProviders(
            <LocalServicePublicPreviewControls
                launchTargets={[target]}
                state={previewState}
                actions={{ create, copyUrl: vi.fn(async () => true), revoke: vi.fn(async () => undefined) }}
            />,
        );

        const pressable = findCreatePressable(result);
        await pressable.props.onPress();

        await flushCreateChain();

        expect(modalSpies.show).toHaveBeenCalledTimes(1);
        expect(create).not.toHaveBeenCalled();
        await result.unmount();
    });

    it('offers the modes admitted by the server policy, named for who can open the link', async () => {
        const create = vi.fn(async () => undefined);
        answerExposureSheet({ chooseModeIndex: 1 });
        const state = applyLocalServicePublicPreviewSnapshot(createLocalServicePublicPreviewState(), {
            ...snapshot,
            policy: { ...snapshot.policy, allowedModes: ['people', 'secret_link'] },
        });
        const result = await renderWithAppProviders(
            <LocalServicePublicPreviewControls launchTargets={[target]} state={state}
                actions={{ create, copyUrl: vi.fn(async () => true), revoke: vi.fn(async () => undefined) }} />,
        );
        try {
            await findCreatePressable(result).props.onPress();
            await flushCreateChain();
            expect(lastExposureSheetProps().modeChoices).toEqual([
                { mode: 'people', label: t('localServices.publicPreview.peopleMode') },
                { mode: 'secret_link', label: t('localServices.publicPreview.anyoneWithLinkMode') },
            ]);
            expect(create).toHaveBeenCalledWith(target, { mode: 'secret_link', ttlMs: 600_000 });
        } finally { await result.unmount(); }
    });

    it('shares with a person from the background Service Home without switching Homes', async () => {
        const home = createHomeGovernanceHarness();
        installHomeGovernanceBoundaries(home);
        const focused = await home.addHome({ name: 'Focused', serverUrl: 'https://focused-preview.test',
            accountId: 'owner-a', currentAccount: true });
        const background = await home.addHome({ name: 'Services', serverUrl: 'https://background-preview.test',
            accountId: 'owner-b', currentAccount: true, active: false });
        const recipient = { kind: 'account', accountId: 'reader-b' } as const;
        home.answer(background, 'GET /v1/user/search', { body: { users: [{
            id: recipient.accountId, firstName: 'Reader B', lastName: null, username: 'reader_b',
            avatar: null, bio: null, badges: [], status: 'none', publicKey: null,
        }], nextCursor: null } });
        const execute = vi.fn<FrontDoorRuntimeActionExecute>(async () => undefined);
        const actions = createLocalServicePublicPreviewActions({ serverId: background, expectedAccountId: 'owner-b',
            runtimeActionExecute: execute, copyToClipboard: async () => clipboardCopied });
        const state = applyLocalServicePublicPreviewSnapshot(createLocalServicePublicPreviewState(), {
            ...snapshot, policy: { ...snapshot.policy, allowedModes: ['people'] },
        });
        try {
            const controls = await renderWithAppProviders(
                <LocalServicePublicPreviewControls launchTargets={[target]} state={state} actions={actions} />,
            );
            try {
                await findCreatePressable(controls).props.onPress();
                const config = modalSpies.show.mock.calls.at(-1)?.[0];
                if (!config) throw new Error('expected the Service exposure sheet');
                const Sheet = config.component as React.ComponentType<Record<string, unknown>>;
                const closeSheet = () => {};
                function SheetWithChrome() {
                    const [chrome, setChrome] = React.useState<CustomModalChromeConfig | null>(null);
                    return <><Sheet {...config!.props} onClose={closeSheet} setChrome={setChrome} />
                        {chrome?.kind === 'card' ? chrome.footer : null}</>;
                }
                const sheet = await renderScreen(<SheetWithChrome />);
                try {
                    const picker = sheet.tree.root.findAllByType(ShareSheet)[0];
                    expect(picker).toBeDefined();
                    const people = picker!.props.model.directory.sections.find(
                        (section: { kind: string }) => section.kind === 'account');
                    if (!people?.resolveCandidates) throw new Error('Expected the Account directory search');
                    const rows = await people.resolveCandidates('reader_b', new AbortController().signal);
                    expect(rows).toEqual([expect.objectContaining({ principal: expect.objectContaining({ ref: recipient }) })]);
                    await act(async () => { picker!.props.actions.addPrincipal(rows[0].principal.ref); });
                    await pressTestInstanceAsync(sheet.findByTestId(`local-service-exposure-sheet:${target.browserTarget.targetId}-commit`), 'Share');
                    await vi.waitFor(() => expect(execute).toHaveBeenCalledWith(expect.objectContaining({
                        actionId: 'localServices.publicPreview.create',
                        input: expect.objectContaining({ mode: 'people', audience: [recipient] }),
                        context: expect.objectContaining({ serverId: background, expectedAccountId: 'owner-b' }),
                    })));
                    expect(getActiveServerSnapshot().serverId).toBe(focused);
                } finally {
                    await sheet.unmount();
                    config.onRequestClose?.();
                }
            } finally { await controls.unmount(); }
        } finally { await home.reset(); }
    });

    it.each([
        { home: 'one lifetime', maxTtlMs: 600_000, latest: '10 minutes' },
        { home: 'several lifetimes', maxTtlMs: 24 * 60 * 60_000, latest: '24 hours' },
    ])('says on the sheet when the link ends at the latest, with $home', async ({ maxTtlMs, latest }) => {
        const state = applyLocalServicePublicPreviewSnapshot(createLocalServicePublicPreviewState(), {
            ...snapshot, policy: { ...snapshot.policy, maxTtlMs },
        });
        const result = await renderWithAppProviders(
            <LocalServicePublicPreviewControls launchTargets={[target]} state={state}
                actions={{ create: vi.fn(), copyUrl: vi.fn(async () => true), revoke: vi.fn() }} />,
        );
        try {
            await findCreatePressable(result).props.onPress();
            await flushCreateChain();
            const config = modalSpies.show.mock.calls[0]?.[0];
            if (!config) throw new Error('the consequence sheet was never shown');
            const sheet = await renderScreen(React.createElement(
                config.component as React.ComponentType<Record<string, unknown>>, { ...config.props, onClose: () => {} }));
            expect(sheet.getTextContent()).toContain(t('localServices.publicPreview.whileItRunsDetail', { duration: latest }));
        } finally { await result.unmount(); }
    });

    it('asks who may open the link and for how long even when creating one needs no approval', async () => {
        storage.setState({ settings: { ...originalSettings, actionsSettingsV1: {
            v: 1, actions: {}, approvalWaivedSurfaces: { 'localServices.publicPreview.create': ['ui'] },
        } } });
        const hour = 60 * 60_000;
        const state = applyLocalServicePublicPreviewSnapshot(createLocalServicePublicPreviewState(), {
            ...snapshot,
            policy: { ...snapshot.policy, allowedModes: ['secret_link', 'people'], maxTtlMs: 24 * hour },
        });
        const create = vi.fn(async () => undefined);
        const result = await renderWithAppProviders(
            <LocalServicePublicPreviewControls launchTargets={[target]} state={state}
                actions={{ create, copyUrl: vi.fn(async () => true), revoke: vi.fn() }} />,
        );
        try {
            answerExposureSheet(null);
            await findCreatePressable(result).props.onPress();
            await flushCreateChain();
            expect(modalSpies.show).toHaveBeenCalledTimes(1);
            expect(create).not.toHaveBeenCalled();

            const offered = lastExposureSheetProps().ttlChoices.map((choice) => choice.ttlMs);
            const shortest = offered.length - 1;
            expect(offered[shortest]).toBeLessThan(offered[0]!);
            answerExposureSheet({ chooseTtlIndex: shortest });
            await findCreatePressable(result).props.onPress();
            await flushCreateChain();
            expect(create).toHaveBeenCalledExactlyOnceWith(target, expect.objectContaining({ ttlMs: offered[shortest] }));
        } finally { await result.unmount(); }
    });

    it.each([
        { home: 'a configured cap', maxTtlMs: 600_000, offeredTtls: [600_000] },
        // With no cap the Home admits a tailnet share for 24 hours, so "while it runs" must ask for that long.
        { home: 'no configured cap', maxTtlMs: undefined, offeredTtls: [24 * 60 * 60_000, 8 * 60 * 60_000, 60 * 60_000, 600_000] },
    ])('reviews a tailnet route for as long as a Home with $home allows when Home sharing is unavailable', async ({ maxTtlMs, offeredTtls }) => {
        storage.setState({ settings: { ...originalSettings, actionsSettingsV1: {
            v: 1, actions: {}, approvalWaivedSurfaces: { 'localServices.publicPreview.create': ['ui'] },
        } } });
        const state = applyLocalServicePublicPreviewSnapshot(createLocalServicePublicPreviewState(), {
            ...snapshot,
            // Temporary-only daemon status has no Home policy, but the Home features reply carries its cap.
            policy: { ...snapshot.policy, enabled: false, maxTtlMs: undefined },
            temporaryOffers: [{ provider: 'tailscaleServe', audience: 'tailnet', testOnly: false, availability: 'available' }],
        });
        const runtimeActionExecute = vi.fn<FrontDoorRuntimeActionExecute>(async () => undefined);
        const actions = createLocalServicePublicPreviewActions({ runtimeActionExecute, copyToClipboard: async () => clipboardCopied });
        const serverId = 'temporary-preview-only-home';
        primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready', features: createRootLayoutFeaturesResponse({
            features: { localServices: { enabled: true, inventory: { enabled: true }, preview: { enabled: true }, publicPreview: { enabled: false },
                temporaryPreview: { enabled: true, quickTunnel: { enabled: false } } } },
            capabilities: { localServices: { publicPreview: {
                ...DEFAULT_LOCAL_SERVICE_CAPABILITIES.publicPreview,
                enabled: false,
                maxTtlMs,
            } } },
        }) } });
        function PreviewControls() {
            const { publicPreviewCapabilityDisabledReasons } = useLocalServicePresentationFeatures(serverId);
            return <LocalServicePublicPreviewControls launchTargets={[target]} state={state} actions={actions}
                capabilityDisabledReasons={publicPreviewCapabilityDisabledReasons} />;
        }
        const result = await renderWithAppProviders(<PreviewControls />);
        try {
            const { act } = await import('react-test-renderer');
            await act(async () => {
                const share = findCreatePressable(result);
                expect(share, 'an available provider must offer sharing with Home sharing disabled').toBeTruthy();
                await share.props.onPress();
                await flushCreateChain();
            });
            const config = modalSpies.show.mock.calls[0]?.[0];
            if (!config) throw new Error('the consequence sheet was never shown');
            // The longest lifetime the Home allows comes first, as "while it runs".
            expect(lastExposureSheetProps().ttlChoices.map((choice) => choice.ttlMs)).toEqual(offeredTtls);
            const sheet = await renderScreen(React.createElement(
                config.component as React.ComponentType<Record<string, unknown>>,
                { ...config.props, onClose: () => {} },
            ));
            const prefix = 'local-service-exposure-sheet:preview_1';
            const commit = () => sheet.findByTestId(`${prefix}-commit`);
            // It opens on a way that works, so the primary is never a dead end.
            expect(commit()?.props.disabled).toBe(false);
            expect(sheet.getTextContent()).toContain(t('localServices.publicPreview.temporary.reachTailnet'));
            expect(sheet.findByTestId(`${prefix}-route:tailnet`)?.props.accessibilityState?.checked).toBe(true);
            expect(runtimeActionExecute).not.toHaveBeenCalled();

            await pressTestInstanceAsync(commit(), 'share with the tailnet');
            await flushCreateChain();
            expect(runtimeActionExecute).toHaveBeenCalledWith(expect.objectContaining({
                actionId: 'localServices.publicPreview.create',
                input: { machineId: 'machine_1', sessionId: 'session_1', previewId: 'preview_1', mode: 'tailnet',
                    temporaryProvider: 'tailscaleServe', ttlMs: offeredTtls[0], confirmation: { acknowledged: true } },
            }));
        } finally {
            await result.unmount();
        }
    });

    it('shares through the Home, saying it opens a quick tunnel, when the Home has no public address', async () => {
        const state = applyLocalServicePublicPreviewSnapshot(createLocalServicePublicPreviewState(), {
            ...snapshot,
            policy: { ...snapshot.policy, allowedModes: ['secret_link', 'people'] },
            temporaryOffers: [{ provider: 'tailscaleServe', audience: 'tailnet', testOnly: false, availability: 'available' }],
        });
        const runtimeActionExecute = vi.fn<FrontDoorRuntimeActionExecute>(async () => undefined);
        const actions = createLocalServicePublicPreviewActions({ runtimeActionExecute, copyToClipboard: async () => clipboardCopied });
        const serverId = 'home-without-public-address';
        // The Home's feature reply is the one place that says it has no public address.
        primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready', features: createRootLayoutFeaturesResponse({
            features: { localServices: { enabled: true, inventory: { enabled: true }, preview: { enabled: true }, publicPreview: { enabled: true },
                temporaryPreview: { enabled: true, quickTunnel: { enabled: true } } } },
            capabilities: { localServices: { publicPreview: {
                ...DEFAULT_LOCAL_SERVICE_CAPABILITIES.publicPreview,
                enabled: true,
                allowedModes: ['secret_link', 'people'],
                maxTtlMs: 600_000,
                dnsTlsHostModeAvailable: false,
                disabledReasons: [],
            } } },
        }) } });
        function PreviewControls() {
            const { publicPreviewCapabilityDisabledReasons } = useLocalServicePresentationFeatures(serverId);
            return <LocalServicePublicPreviewControls launchTargets={[target]} state={state} actions={actions}
                capabilityDisabledReasons={publicPreviewCapabilityDisabledReasons} />;
        }
        const result = await renderWithAppProviders(<PreviewControls />);
        try {
            const { act } = await import('react-test-renderer');
            await act(async () => {
                await findCreatePressable(result).props.onPress();
                await flushCreateChain();
            });
            const config = modalSpies.show.mock.calls[0]?.[0];
            if (!config) throw new Error('the consequence sheet was never shown');
            const sheet = await renderScreen(React.createElement(
                config.component as React.ComponentType<Record<string, unknown>>,
                { ...config.props, onClose: () => {} },
            ));
            const prefix = 'local-service-exposure-sheet:preview_1';
            // One way through: the Home, with one line about its tunnel. No Cloudflare route of the Machine's own.
            expect(sheet.findByTestId(`${prefix}-route:home`)?.props.accessibilityState?.checked).toBe(true);
            expect(sheet.getTextContent()).toContain(t('localServices.publicPreview.temporary.homeQuickTunnel'));
            expect(sheet.findByTestId(`${prefix}-route:cloudflareQuick`)).toBeNull();
            // The tailnet stays a way to share: the second value of the same row.
            expect(sheet.findByTestId(`${prefix}-route:tailnet`)).not.toBeNull();

            await pressTestInstanceAsync(sheet.findByTestId(`${prefix}-mode:secret_link`), 'anyone with the link');
            await pressTestInstanceAsync(sheet.findByTestId(`${prefix}-commit`), 'share through the Home');
            await flushCreateChain();
            // An ordinary Home share: the Home, not the request, decides the tunnel.
            expect(runtimeActionExecute).toHaveBeenCalledWith(expect.objectContaining({
                actionId: 'localServices.publicPreview.create',
                input: { machineId: 'machine_1', sessionId: 'session_1', previewId: 'preview_1', mode: 'secret_link',
                    ttlMs: 600_000, confirmation: { acknowledged: true } },
            }));
        } finally {
            await result.unmount();
        }
    });

    it('lets the Home admit or refuse a share independently of existing tailnet links', async () => {
        const { rateLimitProfileId: _homeProfile, ...binding } = activeDifferentPreviewExposure;
        const tailnet = { ...binding, mode: 'tailnet',
            publicUrl: 'https://machine.fixture.ts.net/',
            temporaryRoute: { provider: 'tailscaleServe', audience: 'tailnet', testOnly: false },
        } satisfies LocalServicePublicExposureV1;
        const create = vi.fn<FrontDoorRuntimeActionExecute>()
            .mockResolvedValueOnce({ protocolVersion: 1, exposure: activeCurrentPreviewExposure })
            .mockResolvedValueOnce({ ok: false, errorCode: 'local_services_preview_refused:too_many_public_exposures',
                error: 'too_many_public_exposures', details: { reasonCode: 'too_many_public_exposures' } });
        const actions = createLocalServicePublicPreviewActions({ runtimeActionExecute: create, copyToClipboard: async () => clipboardUnavailable });
        const third = { ...target, id: 'preview:preview_3', browserTarget: { ...target.browserTarget, targetId: 'preview_3' } };

        async function share(service: typeof target, exposures: LocalServicePublicExposureV1[]) {
            const state = applyLocalServicePublicPreviewSnapshot(createLocalServicePublicPreviewState(), { ...snapshot, exposures });
            const rendered = await renderWithAppProviders(<LocalServicePublicPreviewControls launchTargets={[service]} state={state} actions={actions} />);
            try {
                const pressable = rendered.tree.root.findAll(node => node.props?.testID
                    === `local-service-public-preview-controls-target:${service.browserTarget.targetId}-create` && typeof node.props.onPress === 'function')[0];
                expect(pressable, 'the Home decides whether to admit the next share').toBeTruthy();
                answerExposureSheet({});
                await pressTestInstanceAsync(pressable, 'request a Home share');
                await flushCreateChain();
            } finally { await rendered.unmount(); }
        }

        await share(target, [tailnet]);
        expect(create).toHaveBeenNthCalledWith(1, expect.objectContaining({ input: expect.objectContaining({ previewId: 'preview_1', mode: 'secret_link' }) }));
        expect(modalSpies.alert).not.toHaveBeenCalled();
        await share(third, [tailnet, activeCurrentPreviewExposure]);
        expect(create).toHaveBeenNthCalledWith(2, expect.objectContaining({ input: expect.objectContaining({ previewId: 'preview_3', mode: 'secret_link' }) }));
        const details = modalSpies.alert.mock.calls.at(-1)?.[2]?.find(button => button.text === t('common.details'));
        expect(details).toBeTruthy();
        details?.onPress?.();
        expect(modalSpies.alert.mock.calls.at(-1)?.[1]).toContain('too_many_public_exposures');
    });

    it('keeps public preview controls visible with a disabled reason when policy disables creation', async () => {
        const result = await renderWithAppProviders(
            <LocalServicePublicPreviewControls
                launchTargets={[target]}
                state={policyDisabledPreviewState}
                actions={{ create: vi.fn(), copyUrl: vi.fn(async () => true), revoke: vi.fn() }}
            />,
        );

        expect(result.tree.root.findByProps({
            testID: 'local-service-public-preview-controls-target:preview_1-disabled',
        })).toBeTruthy();
        await result.unmount();
    });

    it('surfaces the server disabled reason instead of the generic policy fallback', async () => {
        const result = await renderWithAppProviders(
            <LocalServicePublicPreviewControls
                launchTargets={[target]}
                state={dnsTlsDisabledPreviewState}
                actions={{ create: vi.fn(), copyUrl: vi.fn(async () => true), revoke: vi.fn() }}
            />,
        );

        const text = result.tree.toJSON();
        expect(JSON.stringify(text)).toContain('DNS/TLS');
        expect(JSON.stringify(text)).not.toContain('Public previews are disabled for this service.');
        await result.unmount();
    });

    it('claims nothing about sharing before the computer has reported it', async () => {
        const unread = createLocalServicePublicPreviewState();
        const capabilityDisabledReasons = { preview: [], publicPreview: [],
            sharing: { home: true, temporary: false, homeQuickTunnel: false } };
        expect(resolveLocalServicePublicLinkOffer({ state: unread, launchTarget: target, capabilityDisabledReasons })).toBeNull();
        const result = await renderWithAppProviders(
            <LocalServicePublicPreviewControls launchTargets={[target]} state={unread}
                actions={{ create: vi.fn(), copyUrl: vi.fn(async () => true), revoke: vi.fn() }}
                capabilityDisabledReasons={capabilityDisabledReasons} />,
        );
        expect(result.tree.toJSON()).toBeNull();
        await result.unmount();
    });

    it('leaves a page in the Browser free of a standing note about sharing that is turned off', async () => {
        const result = await renderWithAppProviders(
            <LocalServicePublicPreviewControls launchTargets={[]} browserTarget={target.browserTarget}
                state={policyDisabledPreviewState}
                actions={{ create: vi.fn(), copyUrl: vi.fn(async () => true), revoke: vi.fn() }} />,
        );
        expect(result.tree.toJSON()).toBeNull();
        await result.unmount();
    });

    it('disables creation when the Home has no allowed tunnel ports', async () => {
        const result = await renderWithAppProviders(
            <LocalServicePublicPreviewControls
                launchTargets={[target]}
                state={policyDisabledPreviewState}
                actions={{ create: vi.fn(), copyUrl: vi.fn(async () => true), revoke: vi.fn() }}
                capabilityDisabledReasons={{ preview: [], publicPreview: ['pms_allowed_ports_empty'] }}
            />,
        );

        expect(findCreatePressable(result)).toBeUndefined();
        expect(result.tree.root.findByProps({
            testID: 'local-service-public-preview-controls-target:preview_1-disabled',
        })).toBeTruthy();
        await result.unmount();
    });

    it('lets the user choose the link lifetime within the server policy (UB-4)', async () => {
        const create = vi.fn(async () => undefined);
        const generousPolicyState = applyLocalServicePublicPreviewSnapshot(
            createLocalServicePublicPreviewState(),
            { ...snapshot, policy: { ...snapshot.policy, maxTtlMs: 24 * 60 * 60_000 } },
        );

        answerExposureSheet({ chooseTtlIndex: 2 }); // a shorter limit than the default: 1 hour

        const result = await renderWithAppProviders(
            <LocalServicePublicPreviewControls
                launchTargets={[target]}
                state={generousPolicyState}
                actions={{ create, copyUrl: vi.fn(async () => true), revoke: vi.fn(async () => undefined) }}
            />,
        );

        await findCreatePressable(result).props.onPress();
        await flushCreateChain();

        // A generous ceiling opens up real choice, and the sheet offers it inline rather than as a
        // second dialog. The user's pick is what reaches the daemon.
        // The default is the Home's maximum ("while it runs"); the shorter limits follow, longest first.
        expect(lastExposureSheetProps().ttlChoices.map((choice) => choice.ttlMs)).toEqual([24, 8, 1].map((hours) => hours * 60 * 60_000).concat(10 * 60_000));
        expect(create).toHaveBeenCalledWith(target, { mode: 'secret_link', ttlMs: 60 * 60_000 });
        await result.unmount();
    });

    it.each([
        { ttlMs: 90_125, duration: '90.125 seconds' },
        { ttlMs: 90 * 60_000, duration: '90 minutes' },
        { ttlMs: 36 * 60 * 60_000, duration: '36 hours' },
    ])('discloses the exact policy cap $ttlMs in the default lifetime', async ({ ttlMs, duration }) => {
        const create = vi.fn(async () => undefined);
        const shortPolicyState = applyLocalServicePublicPreviewSnapshot(createLocalServicePublicPreviewState(), {
            ...snapshot,
            policy: { ...snapshot.policy, maxTtlMs: ttlMs },
        });

        answerExposureSheet({});

        const result = await renderWithAppProviders(
            <LocalServicePublicPreviewControls
                launchTargets={[target]}
                state={shortPolicyState}
                actions={{ create, copyUrl: vi.fn(async () => true), revoke: vi.fn(async () => undefined) }}
            />,
        );

        await pressTestInstanceAsync(findCreatePressable(result), 'create a link with the admitted lifetime');
        expect(lastExposureSheetProps().ttlChoices[0]).toEqual({ ttlMs, label: t('localServices.publicPreview.whileItRuns'),
            detail: t('localServices.publicPreview.whileItRunsDetail', { duration }) });
        expect(create).toHaveBeenCalledWith(target, { mode: 'secret_link', ttlMs });
        await result.unmount();
    });

    it('shows the remaining lifetime of a live exposure instead of an open-ended "active" (G15)', async () => {
        const now = Date.now();
        const liveState = applyLocalServicePublicPreviewSnapshot(
            createLocalServicePublicPreviewState(),
            {
                ...snapshot,
                exposures: [{
                    ...activeCurrentPreviewExposure,
                    issuedAt: now - 60_000,
                    expiresAt: now + 30 * 60_000,
                }],
            },
        );

        const result = await renderWithAppProviders(
            <LocalServicePublicPreviewControls
                launchTargets={[target]}
                state={liveState}
                actions={{ create: vi.fn(), copyUrl: vi.fn(async () => true), revoke: vi.fn() }}
            />,
        );

        const countdown = result.tree.root.findByProps({
            testID: 'local-service-public-preview-controls-exposure:public_preview_1-countdown',
        });
        expect(String(countdown.props.children)).toContain('29');
        await result.unmount();
    });

    /**
     * F-PLAN-22: the live countdown is presentation. In a retained pane that is hidden (a closed
     * right-sidebar tab keeps its rows mounted) it stops ticking; shown again, it reads the clock anew.
     */
    it('stops ticking the countdown while its pane is hidden and ticks while it is shown', async () => {
        const { PluginSurfaceFocusEligibilityProvider } = await import('@/components/ui/presentation/PluginSurfaceFocusEligibility');
        const { act } = await import('react-test-renderer');
        vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
        try {
            const start = new Date('2026-10-01T10:00:00.000Z').getTime();
            vi.setSystemTime(start);
            const liveState = applyLocalServicePublicPreviewSnapshot(
                createLocalServicePublicPreviewState(),
                {
                    ...snapshot,
                    exposures: [{ ...activeCurrentPreviewExposure, issuedAt: start - 60_000, expiresAt: start + 30 * 60_000 }],
                },
            );
            const renderIn = async (active: boolean) => await renderWithAppProviders(
                <PluginSurfaceFocusEligibilityProvider active={active}>
                    <LocalServicePublicPreviewControls
                        launchTargets={[target]}
                        state={liveState}
                        actions={{ create: vi.fn(), copyUrl: vi.fn(async () => true), revoke: vi.fn() }}
                    />
                </PluginSurfaceFocusEligibilityProvider>,
            );
            const countdownText = (result: Awaited<ReturnType<typeof renderWithAppProviders>>) => String(result.tree.root.findByProps({
                testID: 'local-service-public-preview-controls-exposure:public_preview_1-countdown',
            }).props.children);

            const hidden = await renderIn(false);
            const hiddenBefore = countdownText(hidden);
            await act(async () => { vi.advanceTimersByTime(5 * 60_000); });
            expect(countdownText(hidden)).toBe(hiddenBefore);
            await hidden.unmount();

            vi.setSystemTime(start);
            const shown = await renderIn(true);
            const shownBefore = countdownText(shown);
            await act(async () => { vi.advanceTimersByTime(5 * 60_000); });
            expect(countdownText(shown)).not.toBe(shownBefore);
            await shown.unmount();
        } finally {
            vi.useRealTimers();
        }
    });

    it('stops claiming a lapsed exposure is active and refuses to copy a dead link (G15)', async () => {
        const now = Date.now();
        const lapsedState = applyLocalServicePublicPreviewSnapshot(
            createLocalServicePublicPreviewState(),
            {
                ...snapshot,
                exposures: [{
                    ...activeCurrentPreviewExposure,
                    issuedAt: now - 20 * 60_000,
                    expiresAt: now - 60_000,
                }],
            },
        );

        const result = await renderWithAppProviders(
            <LocalServicePublicPreviewControls
                launchTargets={[target]}
                state={lapsedState}
                actions={{ create: vi.fn(), copyUrl: vi.fn(async () => true), revoke: vi.fn() }}
            />,
        );

        const rendered = JSON.stringify(result.tree.toJSON());
        expect(rendered).toContain('Link expired');
        expect(rendered).not.toContain('Shareable link active');
        // It reads as ended: nobody can open it, there is nothing left to revoke, and a new link can be shared.
        expect(rendered).not.toContain(t('localServices.publicPreview.consequenceReach'));
        expect(result.tree.root.findAll((node) =>
            node.props?.testID === 'local-service-public-preview-controls-exposure:public_preview_1-revoke')).toHaveLength(0);
        expect(resolveLocalServicePublicLinkOffer({ state: lapsedState, launchTarget: target })?.kind).toBe('create');
        const copy = result.tree.root.findAll((node) =>
            node.props?.testID === 'local-service-public-preview-controls-exposure:public_preview_1-copy'
            && node.props?.disabled !== undefined)[0];
        expect(copy?.props.disabled).toBe(true);
        await result.unmount();
    });

    it.each([
        { exposure: { state: 'stopped', stopReason: 'connector_exited' }, subtitle: 'localServices.publicPreview.temporary.providerExited' },
        { exposure: { state: 'revoked' }, subtitle: 'localServices.publicPreview.temporary.stopped' },
    ] as const)('shows a $exposure.state temporary route with Copy disabled and a replacement available', async ({ exposure, subtitle }) => {
        const now = Date.now();
        const state = applyLocalServicePublicPreviewSnapshot(createLocalServicePublicPreviewState(), {
            ...snapshot,
            policy: { ...snapshot.policy, enabled: false },
            temporaryOffers: [{ provider: 'tailscaleServe', audience: 'tailnet', testOnly: false, availability: 'available' }],
            exposures: [{ ...activeCurrentPreviewExposure, issuedAt: now - 60_000, expiresAt: now + 60_000, mode: 'tailnet',
                rateLimitProfileId: undefined, ...exposure,
                temporaryRoute: { provider: 'tailscaleServe', audience: 'tailnet', testOnly: false } }],
        });
        const screen = await renderScreen(
            <LocalServicePublicPreviewControls launchTargets={[target]} state={state}
                actions={{ create: vi.fn(), copyUrl: vi.fn(), revoke: vi.fn() }} shareInActionLine />,
        );
        expect(screen.getTextContent()).toContain(t('localServices.publicPreview.temporary.tailnet'));
        expect(screen.getTextContent()).toContain(t(subtitle));
        expect(screen.findByTestId('local-service-public-preview-controls-exposure:public_preview_1-copy')?.props.disabled).toBe(true);
        expect(screen.getTextContent()).not.toContain(t('localServices.publicPreview.temporary.reachTailnet'));
        expect(resolveLocalServicePublicLinkOffer({ state, launchTarget: target })?.kind).toBe('create');
    });

    it('shows the live link alone once it replaces an ended one', async () => {
        const now = Date.now();
        const state = applyLocalServicePublicPreviewSnapshot(createLocalServicePublicPreviewState(), {
            ...snapshot,
            exposures: [
                { ...activeCurrentPreviewExposure, exposureId: 'public_preview_old', issuedAt: now - 120_000, expiresAt: now - 60_000, state: 'expired' },
                { ...activeCurrentPreviewExposure, issuedAt: now - 30_000, expiresAt: now + 60_000 },
            ],
        });
        const screen = await renderScreen(
            <LocalServicePublicPreviewControls launchTargets={[target]} state={state}
                actions={{ create: vi.fn(), copyUrl: vi.fn(), revoke: vi.fn() }} shareInActionLine />,
        );
        expect(screen.findByTestId('local-service-public-preview-controls-exposure:public_preview_1')).not.toBeNull();
        expect(screen.findByTestId('local-service-public-preview-controls-exposure:public_preview_old')).toBeNull();
        expect(resolveLocalServicePublicLinkOffer({ state, launchTarget: target })).toBeNull();
    });

    it('renders the active exposure mode as localized product copy, not a raw protocol id', async () => {
        const result = await renderWithAppProviders(
            <LocalServicePublicPreviewControls
                launchTargets={[target]}
                state={activePreviewState}
                actions={{ create: vi.fn(), copyUrl: vi.fn(async () => true), revoke: vi.fn() }}
            />,
        );

        // What the issued link allows is a sentence ("Anyone who has the link…"), not the protocol id.
        expect(result.tree.root.findAll((node) => typeof node.props?.children === 'string'
            && node.props.children.includes('Anyone who has the link can open'))).not.toHaveLength(0);
        expect(result.tree.root.findAll((node) => node.props?.children === 'secret_link')).toHaveLength(0);
        await result.unmount();
    });

    it('titles a people share for its audience, never as a public link', async () => {
        const peopleState = applyLocalServicePublicPreviewSnapshot(
            createLocalServicePublicPreviewState(),
            {
                ...snapshot,
                policy: { ...snapshot.policy, allowedModes: ['secret_link', 'people'] },
                exposures: [{ ...activeCurrentPreviewExposure, mode: 'people',
                    audience: [{ kind: 'account', accountId: 'account_b' }] }],
            },
        );
        const result = await renderWithAppProviders(
            <LocalServicePublicPreviewControls
                launchTargets={[target]}
                state={peopleState}
                actions={{ create: vi.fn(), copyUrl: vi.fn(async () => true), revoke: vi.fn() }}
            />,
        );
        const texts = result.tree.root.findAll((node) => typeof node.props?.children === 'string')
            .map((node) => node.props.children as string);
        expect(texts).toContain('Link for specific people');
        expect(texts.some((text) => /public link/i.test(text))).toBe(false);
        await result.unmount();
    });
});
