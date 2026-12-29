import { describe, expect, it, vi } from 'vitest';
import type { FrontDoorRuntimeActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { installPressBoundClipboardBoundary } from '@/dev/testkit/harness/browserClipboardBoundary';
import { writeClipboardStringSafeResult } from '@/utils/ui/clipboard';
// Load the real clipboard/Action graph during collection, outside a timed assertion.
import './publicPreviewActions';

import type {
    LocalServiceLaunchTargetV1} from '@happier-dev/protocol/local/services/launcher/v1';
import type {
    LocalServicePublicExposureV1,
    LocalServicePublicPreviewSnapshotV1,
} from '@happier-dev/protocol/local/services/public/v1';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());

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

const exposure = {
    exposureId: 'public_preview_1',
    previewId: 'preview_1',
    sessionId: 'session_1',
    machineId: 'machine_1',
    mode: 'secret_link',
    state: 'active',
    publicUrl: 'https://preview.example.test/s/public_preview_1',
    issuedAt: 1_000,
    expiresAt: 601_000,
    rateLimitProfileId: 'default',
} satisfies LocalServicePublicExposureV1;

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
    exposures: [exposure],
    diagnostics: [],
} satisfies LocalServicePublicPreviewSnapshotV1;

const clipboardUnavailable = { ok: false, errorCode: 'clipboard_unavailable', error: 'clipboard_unavailable' } as const;
const clipboardCopied = { ok: true, result: { status: 'copied' } } as const;

describe('local service public preview actions', () => {
    it('shares a declared service after registration returns a stable browser locator', async () => {
        // #130 C41: the daemon publishes an occurrence binding beside a stable
        // browser locator. Registration must retain the binding for the share.
        const serviceTarget = { kind: 'managed_service' as const, machineId: 'machine_1', managedServiceId: 'actual-instance',
            workspaceId: 'accepted-workspace', cwd: '/accepted/web',
            declaration: { workspaceRefId: 'accepted-workspace', selection: { kind: 'manifest' as const, name: 'web' } } };
        const browserTarget = { kind: 'localServicePreview' as const, targetId: 'project-service:' + 'a'.repeat(64),
            machineId: 'machine_1', display: { title: 'Web' } };
        const launchTarget = { ...target, id: browserTarget.targetId, source: 'managed_service' as const, sessionId: undefined,
            workspaceId: serviceTarget.workspaceId, cwd: serviceTarget.cwd, declaration: serviceTarget.declaration,
            sourceClass: { kind: 'managed_service' as const, managedServiceId: serviceTarget.managedServiceId },
            actions: ['open_preview', 'register_preview'], browserTarget } satisfies LocalServiceLaunchTargetV1;
        const resource = { previewId: 'actual-instance', machineId: 'machine_1', serviceTarget, browserTarget,
            owner: { kind: 'user' as const, id: 'account_1' }, target: { scheme: 'http' as const, host: '127.0.0.1', port: 42518 },
            initialPath: { pathname: '/', search: '' }, display: { title: 'Web', addressLabel: '127.0.0.1:42518' }, originMode: 'host' as const };
        const preview = { previewId: resource.previewId, resource, expiresAt: 601_000, diagnostics: [] };
        const { sessionId: _sessionId, ...baseExposure } = exposure;
        const serviceExposure = { ...baseExposure, previewId: resource.previewId, serviceTarget };
        const requests: Parameters<FrontDoorRuntimeActionExecute>[0][] = [];
        // Action transport boundary; registration parsing and share projection stay real.
        const runtimeActionExecute: FrontDoorRuntimeActionExecute = async request => {
            requests.push(request);
            if (request.actionId === 'localServices.preview.openOrCreate') return { protocolVersion: 1, status: 'created', preview,
                snapshot: { v: 1, machineId: 'machine_1', generatedAt: 2_000, refreshState: 'idle', resources: [resource], previews: [preview], diagnostics: [] } };
            return { protocolVersion: 1, exposure: serviceExposure, snapshot: { ...snapshot, sessionId: undefined, exposures: [serviceExposure] } };
        };
        const { createLocalServicePublicPreviewActions } = await import('./publicPreviewActions');
        const actions = createLocalServicePublicPreviewActions({ runtimeActionExecute, serverId: 'server_1',
            sessionId: 'viewing-session', copyToClipboard: async () => clipboardUnavailable });
        const prepared = await actions.preparePreview!(launchTarget);
        expect(prepared).toMatchObject({ status: 'succeeded' });
        if (!('status' in prepared) || prepared.status !== 'succeeded') throw new Error('Registration failed');
        if (prepared.target.kind !== 'localServicePreview') throw new Error('Registration returned a different target kind');
        await expect(actions.create(prepared.target, { mode: 'people', ttlMs: 600_000, audience: [{ kind: 'account', accountId: 'account_b' }] })).resolves.toMatchObject({ exposure: serviceExposure });
        expect(requests.at(-1)).toMatchObject({ actionId: 'localServices.publicPreview.create',
            input: { machineId: 'machine_1', previewId: resource.previewId, serviceTarget } });
        expect(requests.at(-1)!.input).not.toHaveProperty('sessionId');
    });

    it('refuses to share an inventory registration without a Session or managed service', async () => {
        const launchTarget = { ...target, id: 'inventory:listener', source: 'inventory_entry', sessionId: undefined,
            sourceClass: { kind: 'inventory_entry', inventoryEntryId: 'listener' }, actions: ['register_preview'],
            browserTarget: undefined } satisfies LocalServiceLaunchTargetV1;
        const resource = { previewId: 'inventory-preview', machineId: target.machineId,
            owner: { kind: 'user' as const, id: 'account_1' }, target: { scheme: 'http' as const, host: '127.0.0.1', port: 41017 },
            initialPath: { pathname: '/', search: '' }, display: { title: target.title, addressLabel: '127.0.0.1:41017' }, originMode: 'host' as const };
        const preview = { previewId: resource.previewId, resource, expiresAt: 601_000, diagnostics: [] };
        const runtimeActionExecute: FrontDoorRuntimeActionExecute = async () => ({ protocolVersion: 1, status: 'created', preview,
            snapshot: { v: 1, machineId: resource.machineId, generatedAt: 2_000, refreshState: 'idle', resources: [resource], previews: [preview], diagnostics: [] } });
        const { createLocalServicePublicPreviewActions } = await import('./publicPreviewActions');
        const actions = createLocalServicePublicPreviewActions({ runtimeActionExecute, copyToClipboard: async () => clipboardUnavailable });
        await expect(actions.preparePreview!(launchTarget)).resolves.toEqual({ status: 'denied', reasonCode: 'preview_not_eligible' });
    });

    it('does not create a public exposure for a stale qualified row from another Home', async () => {
        const serviceTarget = { kind: 'managed_service' as const, machineId: 'machine_1', managedServiceId: 'actual-instance',
            workspaceId: 'accepted-workspace', cwd: '/accepted/web',
            declaration: { workspaceRefId: 'accepted-workspace', selection: { kind: 'manifest' as const, name: 'web' } } };
        const qualifiedTarget = { ...target, sessionId: undefined,
            workspace: { serverId: 'home-a', machineId: 'machine_1', workspaceId: 'accepted-workspace', rootPath: '/accepted' },
            browserTarget: { kind: 'localServicePreview' as const, targetId: 'preview_1', machineId: 'machine_1', serviceTarget },
        } satisfies LocalServiceLaunchTargetV1;
        const requests: Parameters<FrontDoorRuntimeActionExecute>[0][] = [];
        const runtimeActionExecute: FrontDoorRuntimeActionExecute = async request => {
            requests.push(request);
            return { ok: false, errorCode: 'approval_required', error: 'approval_required' };
        };
        const { createLocalServicePublicPreviewActions } = await import('./publicPreviewActions');
        const actions = createLocalServicePublicPreviewActions({ runtimeActionExecute, serverId: 'home-b', copyToClipboard: async () => clipboardUnavailable });
        expect(await actions.create(qualifiedTarget, { mode: 'secret_link', ttlMs: 600_000 })).toBeUndefined();
        expect(requests).toEqual([]);
    });

    it('creates, copies and revokes a sessionless preview using its exact service binding', async () => {
        const serviceTarget = { kind: 'managed_service' as const, machineId: 'machine_1', managedServiceId: 'actual-instance',
            workspaceId: 'accepted-workspace', cwd: '/accepted/web',
            declaration: { workspaceRefId: 'accepted-workspace', selection: { kind: 'manifest' as const, name: 'web' } } };
        const { sessionId: _sessionId, ...baseExposure } = exposure;
        const serviceExposure = { ...baseExposure, serviceTarget } satisfies LocalServicePublicExposureV1;
        const { sessionId: _snapshotSessionId, ...baseSnapshot } = snapshot;
        const serviceSnapshot = { ...baseSnapshot, exposures: [serviceExposure] } satisfies LocalServicePublicPreviewSnapshotV1;
        const requests: Parameters<FrontDoorRuntimeActionExecute>[0][] = [];
        // The remote Action receipts and OS clipboard are system boundaries; projection stays real.
        const runtimeActionExecute: FrontDoorRuntimeActionExecute = async request => {
            requests.push(request);
            if (request.actionId === 'localServices.publicPreview.create') return { protocolVersion: 1, exposure: serviceExposure, snapshot: serviceSnapshot };
            if (request.actionId === 'localServices.publicPreview.copyUrl') return { protocolVersion: 1, machineId: 'machine_1', previewId: 'preview_1', exposureId: 'public_preview_1', serviceTarget, publicUrl: serviceExposure.publicUrl };
            return { protocolVersion: 1, exposureId: 'public_preview_1', revokedAt: 3_000, snapshot: { ...serviceSnapshot, exposures: [{ ...serviceExposure, state: 'revoked', revokedAt: 3_000 }] } };
        };
        const copyToClipboard = vi.fn(async () => clipboardCopied);
        const { createLocalServicePublicPreviewActions } = await import('./publicPreviewActions');
        const actions = createLocalServicePublicPreviewActions({ runtimeActionExecute, serverId: 'server_1', sessionId: 'invoking-session', copyToClipboard });
        const browserTarget = { kind: 'localServicePreview' as const, targetId: 'preview_1', machineId: 'machine_1', serviceTarget };
        await expect(actions.create(browserTarget, { mode: 'secret_link', ttlMs: 900_000 })).resolves.toMatchObject({ exposure: serviceExposure });
        await expect(actions.copyUrl(serviceExposure)).resolves.toBe(true);
        await expect(actions.revoke(serviceExposure)).resolves.toMatchObject({ exposureId: 'public_preview_1' });
        for (const request of requests) {
            expect(request.input).toMatchObject({ machineId: 'machine_1', previewId: 'preview_1', serviceTarget });
            expect(request.input).not.toHaveProperty('sessionId');
        }
        expect(requests[0]!.input).toMatchObject({ ttlMs: 900_000, confirmation: { acknowledged: true } });
        expect(copyToClipboard).toHaveBeenCalledWith(serviceExposure.publicUrl);
    });

    it('copies the link although the computer answers after the press is over', async () => {
        const clipboard = installPressBoundClipboardBoundary();
        const runtimeActionExecute = vi.fn(async () => ({ protocolVersion: 1, machineId: 'machine_1', sessionId: exposure.sessionId,
            previewId: 'preview_1', exposureId: 'public_preview_1', publicUrl: exposure.publicUrl }));
        const { createLocalServicePublicPreviewActions } = await import('./publicPreviewActions');
        const actions = createLocalServicePublicPreviewActions({ runtimeActionExecute, copyToClipboard: writeClipboardStringSafeResult });
        await expect(clipboard.press(() => actions.copyUrl(exposure))).resolves.toBe(true);
        expect(clipboard.copied).toEqual([exposure.publicUrl]);
    });

    it('refuses a Copy receipt bound to another managed occurrence', async () => {
        const serviceTarget = { kind: 'managed_service' as const, machineId: 'machine_1', managedServiceId: 'actual-instance', cwd: '/accepted/web',
            declaration: { workspaceRefId: 'accepted-workspace', selection: { kind: 'manifest' as const, name: 'web' } } };
        const { sessionId: _sessionId, ...baseExposure } = exposure;
        const serviceExposure = { ...baseExposure, serviceTarget } satisfies LocalServicePublicExposureV1;
        const runtimeActionExecute = vi.fn(async () => ({ protocolVersion: 1, machineId: 'machine_1', previewId: 'preview_1', exposureId: 'public_preview_1',
            serviceTarget: { ...serviceTarget, managedServiceId: 'another-instance' }, publicUrl: exposure.publicUrl }));
        const copyToClipboard = vi.fn(async () => clipboardCopied);
        const { createLocalServicePublicPreviewActions } = await import('./publicPreviewActions');
        const actions = createLocalServicePublicPreviewActions({ runtimeActionExecute, copyToClipboard });
        await expect(actions.copyUrl(serviceExposure)).resolves.toBe(false);
        expect(copyToClipboard).not.toHaveBeenCalled();
    });
    it('creates a link directly from a browser preview target through the same action owner', async () => {
        const runtimeActionExecute = vi.fn(async () => ({ protocolVersion: 1 as const, exposure, snapshot }));
        const { createLocalServicePublicPreviewActions } = await import('./publicPreviewActions');
        const actions = createLocalServicePublicPreviewActions({ runtimeActionExecute, serverId: 'server_1', copyToClipboard: async () => clipboardUnavailable });
        await expect(actions.create(target.browserTarget, { mode: 'secret_link', ttlMs: 600_000 })).resolves.toMatchObject({ exposure });
        expect(runtimeActionExecute).toHaveBeenCalledWith(expect.objectContaining({
            actionId: 'localServices.publicPreview.create',
            input: expect.objectContaining({ machineId: 'machine_1', sessionId: 'session_1', previewId: 'preview_1', confirmation: { acknowledged: true } }),
        }));
    });
    it('sends each share the sheet decides through the one create Action agents use', async () => {
        const runtimeActionExecute = vi.fn<FrontDoorRuntimeActionExecute>(async () => undefined);
        const { createLocalServicePublicPreviewActions } = await import('./publicPreviewActions');
        const actions = createLocalServicePublicPreviewActions({ runtimeActionExecute, serverId: 'server_1', copyToClipboard: async () => clipboardUnavailable });
        const audience = [{ kind: 'account' as const, accountId: 'account_b' }];

        await actions.create(target, { mode: 'people', ttlMs: 3_600_000, audience });
        await actions.create(target, { mode: 'tailnet', ttlMs: 86_400_000, temporaryProvider: 'tailscaleServe' });
        await actions.create(target, { mode: 'secret_link', ttlMs: 86_400_000, audience });

        const binding = { machineId: 'machine_1', sessionId: 'session_1', previewId: 'preview_1', confirmation: { acknowledged: true } };
        expect(runtimeActionExecute.mock.calls.map(([request]) => [request.actionId, request.input])).toEqual([
            ['localServices.publicPreview.create', { ...binding, mode: 'people', ttlMs: 3_600_000, audience }],
            ['localServices.publicPreview.create', { ...binding, mode: 'tailnet', ttlMs: 86_400_000, temporaryProvider: 'tailscaleServe' }],
            // Only a people share names who can open it.
            ['localServices.publicPreview.create', { ...binding, mode: 'secret_link', ttlMs: 86_400_000 }],
        ]);
    });
    it('creates a public preview for daemon-backed local preview targets through the runtime executor', async () => {
        const runtimeActionExecute = vi.fn(async () => ({
            protocolVersion: 1 as const,
            exposure,
            snapshot,
        }));
        const { createLocalServicePublicPreviewActions } = await import('./publicPreviewActions');

        const actions = createLocalServicePublicPreviewActions({
            runtimeActionExecute,
            copyToClipboard: async () => clipboardUnavailable,
            machineId: 'machine_1',
            sessionId: 'session_1',
            serverId: 'server_1',
        });

        await expect(actions.create({ ...target, kind: 'http' }, { mode: 'secret_link', ttlMs: 600_000 })).resolves.toEqual(expect.objectContaining({
            exposure,
        }));
        expect(runtimeActionExecute).toHaveBeenCalledWith({
            actionId: 'localServices.publicPreview.create',
            input: {
                machineId: 'machine_1',
                sessionId: 'session_1',
                previewId: 'preview_1',
                mode: 'secret_link',
                ttlMs: 600_000,
                // UX-5: the create request carries the daemon-required consent acknowledgement.
                confirmation: { acknowledged: true },
            },
            context: {
                defaultSessionId: 'session_1',
                serverId: 'server_1',
                surface: 'ui',
            },
        });
    });

    it('copies a bound public preview URL only after daemon validation succeeds', async () => {
        const runtimeActionExecute = vi.fn(async () => ({
            protocolVersion: 1 as const,
            machineId: 'machine_1',
            sessionId: 'session_1',
            previewId: 'preview_1',
            exposureId: 'public_preview_1',
            publicUrl: exposure.publicUrl,
        }));
        const copyToClipboard = vi.fn(async () => clipboardCopied);
        const { createLocalServicePublicPreviewActions } = await import('./publicPreviewActions');

        const actions = createLocalServicePublicPreviewActions({
            runtimeActionExecute,
            machineId: 'machine_1',
            sessionId: 'session_1',
            serverId: 'server_1',
            copyToClipboard,
        });

        await expect(actions.copyUrl(exposure)).resolves.toBe(true);
        expect(runtimeActionExecute).toHaveBeenCalledWith(expect.objectContaining({
            actionId: 'localServices.publicPreview.copyUrl',
            input: {
                machineId: 'machine_1',
                sessionId: 'session_1',
                previewId: 'preview_1',
                exposureId: 'public_preview_1',
            },
        }));
        expect(copyToClipboard).toHaveBeenCalledWith(exposure.publicUrl);
    });

    it('revokes a public preview through the runtime executor', async () => {
        const revokedSnapshot = {
            ...snapshot,
            exposures: [{ ...exposure, state: 'revoked' as const, revokedAt: 3_000 }],
        };
        const runtimeActionExecute = vi.fn(async () => ({
            protocolVersion: 1 as const,
            exposureId: 'public_preview_1',
            revokedAt: 3_000,
            snapshot: revokedSnapshot,
        }));
        const { createLocalServicePublicPreviewActions } = await import('./publicPreviewActions');

        const actions = createLocalServicePublicPreviewActions({
            runtimeActionExecute,
            machineId: 'machine_1',
            sessionId: 'session_1',
            copyToClipboard: async () => clipboardUnavailable,
        });

        await expect(actions.revoke(exposure)).resolves.toEqual(expect.objectContaining({
            exposureId: 'public_preview_1',
        }));
    });
});
