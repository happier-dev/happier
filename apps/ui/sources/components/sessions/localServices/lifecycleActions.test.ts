import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { isLocalServiceActionConfirmationNonceV1, LocalServiceActionRequestV1Schema } from '@happier-dev/protocol/local/services/actions/v1';
import { renderHook, renderScreen, standardCleanup } from '@/dev/testkit';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { answerExternalActionAccountForHome } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import type { LocalServiceLaunchTarget } from '@/sync/domains/local/services/launch';
import type { FrontDoorRuntimeActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
type RuntimeActionExecute = FrontDoorRuntimeActionExecute;

vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
installDisconnectedServerSocketBoundary();
const home = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(home);
const { storage } = await import('@/sync/domains/state/storage');
const { Modal } = await import('@/modal');
const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
const { publishAppliedActiveServerSnapshot } = await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');
const { readPresentationNotice, retirePresentationNotice } = await import('@/components/sessions/presentation/presentationNotices');
const { areServerProfileIdentifiersEquivalent, removeServerProfile, resolveServerProfileScopeIdForIdentifier, setServerProfileIdentityForUrl, upsertServerProfile } = await import('@/sync/domains/server/serverProfiles');
const { createFrontDoorRuntimeActionExecutor } = await import('@/sync/ops/actions/frontDoorRuntimeActionExecutor');
const { useActionApprovalContinuation } = await import('@/components/approvals/useActionApprovalContinuation');
const { readLocalServiceActionOutcome } = await import('./localServiceActionOutcome');
const { copyLocalServiceAddress } = await import('./localServiceEntryActions');
const {
    buildDetectedLocalServiceTerminateRequest,
    buildLocalServiceCopyUrlRequest,
    createLocalServiceActionRequestId,
    useDetectedLocalServiceForgetAction,
    useDetectedLocalServiceTerminateAction,
    useLocalServiceCopyUrlAction,
    useManagedLocalServiceControlAction,
} = await import('./lifecycleActions');

const clipboardCopied = { ok: true, result: { status: 'copied' } } as const satisfies ActionExecuteResult;

function managedCopyTarget(): LocalServiceLaunchTarget {
    return { id: 'logical-display-not-the-instance', source: 'managed_service',
        sourceClass: { kind: 'managed_service', managedServiceId: 'actual-owned-instance' },
        machineId: 'machine-a', workspaceId: ' accepted-workspace ',
        workspace: { serverId: 'home-a', machineId: 'machine-a', workspaceId: ' accepted-workspace ', rootPath: '/accepted' },
        cwd: '/accepted/web', declaration: { workspaceRefId: ' accepted-workspace ', selection: { kind: 'manifest', name: ' web ' } },
        title: 'Web', confidence: 'high', state: 'available', serviceState: 'running', actions: ['manage'], endpointUrl: 'http://localhost:5173/' };
}

describe('local service lifecycle action helpers', () => {
    beforeEach(async () => { await home.reset(); });
    afterEach(async () => { standardCleanup(); retirePresentationNotice(); await home.reset(); });

    it('preserves unsupported and uncertain canonical control outcomes in the shared result owner', () => {
        expect(readLocalServiceActionOutcome({ kind: 'unsupported', reason: 'unsupported' }))
            .toEqual({ kind: 'failed', reasonCode: 'unsupported' });
        expect(readLocalServiceActionOutcome({ kind: 'outcome_unknown', operation: { operationId: 'control' } }))
            .toEqual({ kind: 'outcome_unknown', reasonCode: 'action_outcome_unknown' });
        expect(readLocalServiceActionOutcome({ kind: 'observed', serviceId: 'instance/web', generation: 'generation',
            state: 'stopped', operation: { operationId: 'control' } })).toEqual({ kind: 'succeeded' });
    });

    it('stops the Session-owned background identity without substituting a correlated listener', async () => {
        const requests: Parameters<RuntimeActionExecute>[0][] = [];
        const runtimeActionExecute: RuntimeActionExecute = async request => {
            requests.push(request);
            return { status: 'succeeded' };
        };
        const hook = await renderHook(() => useDetectedLocalServiceTerminateAction({ runtimeActionExecute,
            machineId: 'machine-a', sessionId: 'session-a', serverId: 'home-a' }));
        const stop = hook.getCurrent()!;
        await Reflect.apply(stop, undefined, [{ kind: 'background_program', id: 'bg:foreign', sessionId: 'session-b' }]);
        await Reflect.apply(stop, undefined, [{ kind: 'background_program', id: 'bg:session-a:term-a:7711', sessionId: 'session-a' }]);
        expect(requests).toHaveLength(1);
        expect(LocalServiceActionRequestV1Schema.parse(requests[0]!.input)).toMatchObject({ action: 'terminate_detected',
            target: { kind: 'inventory_entry', inventoryEntryId: 'bg:session-a:term-a:7711', machineId: 'machine-a', sessionId: 'session-a' } });
    });

    it('uses the background program’s owning Session for Machine-scope Stop', async () => {
        const requests: Parameters<RuntimeActionExecute>[0][] = [];
        const surface = { machineId: 'machine-a', sessionId: 'session-a', serverId: 'home-a', scope: 'machine' } as const;
        const hook = await renderHook(() => useDetectedLocalServiceTerminateAction({ ...surface, runtimeActionExecute: async request => {
            requests.push(request);
            return { status: 'succeeded' };
        } }));
        await hook.getCurrent()!({ kind: 'background_program', id: 'bg:session-b:term-b:7712', sessionId: 'session-b' });
        expect(requests).toHaveLength(1);
        expect(requests[0]?.context?.defaultSessionId).toBe('session-b');
        expect(LocalServiceActionRequestV1Schema.parse(requests[0]!.input)).toMatchObject({
            action: 'terminate_detected',
            target: { kind: 'inventory_entry', inventoryEntryId: 'bg:session-b:term-b:7712', machineId: 'machine-a', sessionId: 'session-b' },
        });
    });

    it('uses the classified listener’s own Session when another Session is open', async () => {
        const requests: Parameters<RuntimeActionExecute>[0][] = [];
        const hook = await renderHook(() => useDetectedLocalServiceTerminateAction({ runtimeActionExecute: async request => {
            requests.push(request);
            return { status: 'succeeded' };
        }, machineId: 'machine-a', sessionId: 'session-a', serverId: 'home-a' }));
        const listener: LocalServiceLaunchTarget = { id: 'inventory:entry-a', source: 'inventory_entry', title: 'Python HTTP server',
            kind: 'python-http-server', sourceClass: { kind: 'inventory_entry', inventoryEntryId: 'entry-a' }, machineId: 'machine-a',
            state: 'available', confidence: 'high', actions: ['terminate_detected'] };
        await hook.getCurrent()!(listener);
        await hook.getCurrent()!({ ...listener, sessionId: 'session-b' });
        expect(requests.map(request => LocalServiceActionRequestV1Schema.parse(request.input).target)).toEqual([
            { kind: 'inventory_entry', inventoryEntryId: 'entry-a', machineId: 'machine-a' },
            { kind: 'inventory_entry', inventoryEntryId: 'entry-a', machineId: 'machine-a', sessionId: 'session-b' },
        ]);
    });

    it('uses the Session program Stop click as confirmation while leaving the Account approval preference in force', async () => {
        const serverId = await home.addHome({ name: 'Services', serverUrl: 'https://services-stop.test', accountId: 'owner',
            serverIdentityId: 'srv_services_stop', currentAccount: true });
        const scope = { serverId: resolveServerProfileScopeIdForIdentifier(serverId), accountId: 'owner' };
        storage.setState({ profileScope: scope, settingsScope: scope });
        publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
        const stopped: string[] = [];
        await answerExternalActionAccountForHome(home, serverId, { machineId: 'machine-a', installationId: 'installation-a',
            actionId: 'localServices.actions.terminateDetected', tokenEpoch: 0, requesterInvocation: 'optional', execute: input => {
                const request = LocalServiceActionRequestV1Schema.parse(input);
                if (request.target.kind !== 'inventory_entry' || !isLocalServiceActionConfirmationNonceV1(request)) {
                    throw new Error('Expected the exact Session program termination target');
                }
                stopped.push(request.target.inventoryEntryId);
                return { v: 1, requestId: request.requestId, action: request.action, status: 'succeeded' };
            } });
        const runtimeActionExecute = createFrontDoorRuntimeActionExecutor();
        const hook = await renderHook(() => useDetectedLocalServiceTerminateAction({ runtimeActionExecute, machineId: 'machine-a',
            serverId, sessionId: 'session-a', expectedAccountId: 'owner' }));
        const program = { kind: 'background_program', id: 'bg:session-a:term-a:7711', sessionId: 'session-a' } as const;
        vi.mocked(Modal.confirm).mockClear().mockResolvedValue(false);
        const result = await hook.getCurrent()!(program);
        expect(stopped, JSON.stringify(result)).toEqual([program.id]);
        expect(Modal.confirm).not.toHaveBeenCalled();

        await home.requireUiApproval(serverId, 'localServices.actions.terminateDetected');
        await hook.getCurrent()!(program);
        expect(Modal.confirm).toHaveBeenCalledTimes(1);
        expect(stopped).toEqual([program.id]);
    });

    it('controls an Environment occurrence through the canonical service Action without Workspace review', async () => {
        const target: LocalServiceLaunchTarget = { id: 'instance/web', source: 'managed_service',
            sourceClass: { kind: 'managed_service', managedServiceId: 'native-generation' }, machineId: 'machine-a',
            environment: { environmentId: 'environment', environmentInstanceId: 'instance', deploymentId: 'deployment', composeService: 'web' },
            lifecyclePurpose: 'deployment', title: 'Web', confidence: 'high', state: 'available', actions: ['manage'] };
        const requests: Parameters<FrontDoorRuntimeActionExecute>[0][] = [];
        const runtimeActionExecute: FrontDoorRuntimeActionExecute = async request => {
            requests.push(request);
            return { kind: 'observed', serviceId: target.id, generation: 'native-generation', state: 'running', operation: { operationId: 'control' } };
        };
        const reviewEffect = vi.fn(async () => true);
        const reviewSetupConsent = vi.fn(async () => true);
        const hook = await renderHook(() => useManagedLocalServiceControlAction({ runtimeActionExecute,
            serverId: 'home-a', expectedAccountId: 'account', reviewEffect, reviewSetupConsent }));
        expect(await hook.getCurrent()!(target, 'localServices.actions.restartManaged')).toMatchObject({ kind: 'observed' });
        expect(requests).toEqual([{ actionId: 'machines.services.control', input: { serverId: 'home-a', machineId: 'machine-a',
            serviceId: 'instance/web', expectedGeneration: 'native-generation', operation: 'restart' },
            context: { serverId: 'home-a', surface: 'ui', expectedAccountId: 'account' } }]);
        expect(reviewEffect).not.toHaveBeenCalled();
        expect(reviewSetupConsent).not.toHaveBeenCalled();
    });

    it.each(['accept', 'decline', 'retire'] as const)('joins Setup consent before Restart effect review without disrupting its occurrence (%s)', async decision => {
        const target = managedCopyTarget();
        const cancellation = new AbortController();
        const requests: Parameters<RuntimeActionExecute>[0][] = [];
        const setupEffect = { v: 1, purpose: 'setup', steps: [{ source: { kind: 'command', command: 'prepare' } }] };
        const setupDigest = 'a'.repeat(64);
        const serviceDigest = 'b'.repeat(64);
        const order: string[] = [];
        const runtimeActionExecute: RuntimeActionExecute = async request => {
            requests.push(request);
            const parsed = LocalServiceActionRequestV1Schema.parse(request.input);
            return { v: 1, requestId: parsed.requestId, action: 'restart_managed',
                ...(requests.length === 1
                    ? { status: 'denied', reasonCode: 'project_setup_consent_required', reviewedEffect: setupEffect, reviewedEffectDigest: setupDigest }
                    : requests.length === 2
                        ? { status: 'denied', reasonCode: 'project_service_effect_review_required', reviewedEffect: { v: 1, purpose: 'service' }, reviewedEffectDigest: serviceDigest }
                        : { status: 'succeeded' }) };
        };
        const reviewSetupConsent = vi.fn(async (_review: unknown) => {
            order.push('setup');
            if (decision === 'retire') cancellation.abort();
            return decision !== 'decline';
        });
        const reviewEffect = vi.fn(async (_review: unknown) => { order.push('service'); return true; });
        const context = { runtimeActionExecute, serverId: 'home-a', expectedAccountId: 'initiating-account',
            signal: cancellation.signal, reviewSetupConsent, reviewEffect };
        const hook = await renderHook(() => useManagedLocalServiceControlAction(context));
        const result = await hook.getCurrent()!(target, 'localServices.actions.restartManaged');
        expect(reviewSetupConsent).toHaveBeenCalledWith(expect.objectContaining({ target,
            consent: { kind: 'pendingApproval', code: 'project_setup_consent_required', reviewedEffect: setupEffect, reviewedEffectDigest: setupDigest } }));
        expect(order).toEqual(decision === 'accept' ? ['setup', 'service'] : ['setup']);
        expect(requests).toHaveLength(decision === 'accept' ? 3 : 1);
        expect(requests.every(request => request.actionId === 'localServices.actions.restartManaged')).toBe(true);
        expect(target.serviceState).toBe('running');
        if (decision === 'accept') {
            expect(requests[1]?.input).toEqual(requests[0]?.input);
            const reviewedRequest = LocalServiceActionRequestV1Schema.parse(requests[2]!.input);
            expect(reviewedRequest).toMatchObject({ expectedEffectDigest: serviceDigest,
                target: LocalServiceActionRequestV1Schema.parse(requests[0]!.input).target });
            expect(isLocalServiceActionConfirmationNonceV1(reviewedRequest)).toBe(true);
            expect(result).toMatchObject({ status: 'succeeded' });
        }
    });

    it('reviews the current Restart effect before resubmitting the same qualified occurrence', async () => {
        const target = managedCopyTarget();
        const requests: Parameters<RuntimeActionExecute>[0][] = [];
        const digest = 'a'.repeat(64);
        const reviewedEffect = { v: 1, purpose: 'service', declaration: target.declaration };
        const runtimeActionExecute: RuntimeActionExecute = async request => {
            requests.push(request);
            const parsed = LocalServiceActionRequestV1Schema.parse(request.input);
            return requests.length === 1
                ? { v: 1, requestId: parsed.requestId, action: 'restart_managed', status: 'denied',
                    reasonCode: 'project_service_effect_review_required', reviewedEffect, reviewedEffectDigest: digest }
                : { v: 1, requestId: parsed.requestId, action: 'restart_managed', status: 'succeeded' };
        };
        const reviewEffect = vi.fn(async (_review: unknown) => true);
        const context = { runtimeActionExecute, serverId: 'home-a', expectedAccountId: 'initiating-account', reviewEffect };
        const hook = await renderHook(() => useManagedLocalServiceControlAction(context));
        const result = await hook.getCurrent()?.(target, 'localServices.actions.restartManaged');
        expect(reviewEffect).toHaveBeenCalledWith(expect.objectContaining({ target, reviewedEffect, reviewedEffectDigest: digest }));
        expect(requests).toHaveLength(2);
        const reviewedRequest = LocalServiceActionRequestV1Schema.parse(requests[1]!.input);
        expect(reviewedRequest).toMatchObject({ action: 'restart_managed', expectedEffectDigest: digest,
            target: LocalServiceActionRequestV1Schema.parse(requests[0]!.input).target });
        expect(isLocalServiceActionConfirmationNonceV1(reviewedRequest)).toBe(true);
        expect(requests.every(request => Reflect.get(request.context, 'expectedAccountId') === 'initiating-account')).toBe(true);
        expect(result).toMatchObject({ status: 'succeeded' });
    });

    it('projects managed Copy through its actual occurrence and exact declaration rather than display or Session identity', () => {
        const request = LocalServiceActionRequestV1Schema.parse(Reflect.apply(buildLocalServiceCopyUrlRequest, undefined,
            [{ target: managedCopyTarget(), requestId: 'copy-owned' }]));
        expect(request).toMatchObject({ action: 'copy_url', requestId: 'copy-owned', target: {
            kind: 'managed_service', managedServiceId: 'actual-owned-instance', machineId: 'machine-a',
            workspaceId: ' accepted-workspace ', cwd: '/accepted/web',
            declaration: { workspaceRefId: ' accepted-workspace ', selection: { kind: 'manifest', name: ' web ' } },
        } });
        expect(request.target).not.toHaveProperty('sessionId');
        expect(isLocalServiceActionConfirmationNonceV1(request)).toBe(true);
    });

    it('preserves the typed managed Copy refusal without writing the clipboard', async () => {
        const requests: Parameters<RuntimeActionExecute>[0][] = [];
        // The remote Machine Action receipt and OS clipboard are the boundaries;
        // exact request projection and the mounted hook remain real.
        const runtimeActionExecute: RuntimeActionExecute = async request => {
            requests.push(request);
            return { ok: false, errorCode: 'approval_required', error: 'approval_required', details: { artifactId: 'copy-approval' } };
        };
        const clipboard = vi.fn(async () => clipboardCopied);
        const hook = await renderHook(() => useLocalServiceCopyUrlAction({ runtimeActionExecute, copyToClipboard: clipboard,
            machineId: 'another-context-machine', sessionId: 'invoking-session', workspaceId: 'another-context-workspace', serverId: 'home-a' }));
        vi.mocked(Modal.alert).mockClear();
        const target = managedCopyTarget();
        const fallbackClipboard = vi.fn(async () => true);
        expect(await copyLocalServiceAddress(target, target.endpointUrl!, hook.getCurrent(), fallbackClipboard)).toBe(false);
        expect(clipboard).not.toHaveBeenCalled();
        expect(fallbackClipboard).not.toHaveBeenCalled();
        const buttons = vi.mocked(Modal.alert).mock.lastCall?.[2];
        expect(buttons?.at(-1)?.onPress).toBeTypeOf('function');
        buttons?.at(-1)?.onPress?.();
        expect(vi.mocked(Modal.alert).mock.lastCall?.[1]).toContain('approval_required');
        expect(requests[0]).toMatchObject({ actionId: 'localServices.actions.copyUrl',
            input: { target: { kind: 'managed_service', managedServiceId: 'actual-owned-instance', machineId: 'machine-a', workspaceId: ' accepted-workspace ', cwd: '/accepted/web' } },
            context: { serverId: 'home-a', defaultSessionId: 'invoking-session', surface: 'ui' } });
        expect(LocalServiceActionRequestV1Schema.parse(requests[0]!.input).target).not.toHaveProperty('sessionId');
    });

    it('copies the admitted private destination instead of the displayed local listener', async () => {
        const destinationUrl = 'https://home.test/browser/local-service?targetId=project-web';
        const runtimeActionExecute: RuntimeActionExecute = async request => ({
            v: 1, requestId: LocalServiceActionRequestV1Schema.parse(request.input).requestId,
            action: 'copy_url', status: 'succeeded', destinationUrl,
        });
        const clipboard = vi.fn(async () => clipboardCopied);
        const hook = await renderHook(() => useLocalServiceCopyUrlAction({
            runtimeActionExecute, copyToClipboard: clipboard, serverId: 'home-a',
        }));
        const target = managedCopyTarget();
        expect(await hook.getCurrent()(target, target.endpointUrl!)).toEqual({ kind: 'succeeded' });
        expect(clipboard).toHaveBeenCalledExactlyOnceWith(destinationUrl);
    });

    it('leaves the clipboard untouched when an older Machine omits the declaration destination', async () => {
        const runtimeActionExecute: RuntimeActionExecute = async request => ({
            v: 1, requestId: LocalServiceActionRequestV1Schema.parse(request.input).requestId,
            action: 'copy_url', status: 'succeeded',
        });
        const clipboard = vi.fn(async () => clipboardCopied);
        const hook = await renderHook(() => useLocalServiceCopyUrlAction({
            runtimeActionExecute, copyToClipboard: clipboard, serverId: 'home-a',
        }));
        const target = managedCopyTarget();
        expect(await hook.getCurrent()(target, target.endpointUrl!)).toMatchObject({ kind: 'failed', reasonCode: 'clipboard_unavailable' });
        expect(clipboard).not.toHaveBeenCalled();
    });

    it('hides a managed occurrence through Forget while retaining exact source and avoiding Stop', async () => {
        const requests: Parameters<RuntimeActionExecute>[0][] = [];
        const runtimeActionExecute: RuntimeActionExecute = async request => {
            requests.push(request);
            return { v: 1, requestId: 'hidden', action: 'forget', status: 'succeeded' };
        };
        const hook = await renderHook(() => useDetectedLocalServiceForgetAction({ runtimeActionExecute,
            machineId: 'other-context-machine', sessionId: 'invoking-session', serverId: 'home-a' }));
        await expect(hook.getCurrent()?.(managedCopyTarget())).resolves.toMatchObject({ status: 'succeeded' });
        expect(requests.map(request => request.actionId)).toEqual(['localServices.actions.forget']);
        expect(LocalServiceActionRequestV1Schema.parse(requests[0]!.input)).toMatchObject({ action: 'forget', target: {
            kind: 'managed_service', managedServiceId: 'actual-owned-instance', machineId: 'machine-a',
            workspaceId: ' accepted-workspace ', cwd: '/accepted/web', declaration: managedCopyTarget().declaration,
        } });
        expect(LocalServiceActionRequestV1Schema.parse(requests[0]!.input).target).not.toHaveProperty('sessionId');
    });

    it('never copies a managed address when its audited Action transport is unavailable', async () => {
        const clipboard = vi.fn(async () => clipboardCopied);
        const hook = await renderHook(() => useLocalServiceCopyUrlAction({ copyToClipboard: clipboard }));
        expect(await hook.getCurrent()(managedCopyTarget(), 'http://localhost:5173/')).toEqual({ kind: 'failed', reasonCode: null });
        expect(clipboard).not.toHaveBeenCalled();
    });

    it('refuses managed controls and disclosure for a stale row from another Home', async () => {
        const requests: Parameters<RuntimeActionExecute>[0][] = [];
        const runtimeActionExecute: RuntimeActionExecute = async request => { requests.push(request); return {}; };
        const clipboard = vi.fn(async () => clipboardCopied);
        const context = { runtimeActionExecute, serverId: 'home-b', machineId: 'machine-a' };
        const hook = await renderHook(() => ({
            copy: useLocalServiceCopyUrlAction({ ...context, copyToClipboard: clipboard }),
            forget: useDetectedLocalServiceForgetAction(context),
            control: useManagedLocalServiceControlAction(context),
        }));
        const target = managedCopyTarget();
        expect(await hook.getCurrent().copy(target, target.endpointUrl!)).toEqual({ kind: 'failed', reasonCode: null });
        await hook.getCurrent().forget?.(target);
        await hook.getCurrent().control?.(target, 'localServices.actions.stopManaged');
        expect(requests).toEqual([]);
        expect(clipboard).not.toHaveBeenCalled();
    });

    it('accepts the saved profile and portable identity of the same Home without losing source qualification', async () => {
        const home = await upsertServerProfile({ serverUrl: 'https://managed-service-alias.test', name: 'Service Home' });
        await setServerProfileIdentityForUrl(home.serverUrl, 'srv_managed_service_home');
        try {
            expect(areServerProfileIdentifiersEquivalent(home.id, 'srv_managed_service_home')).toBe(true);
            const requests: Parameters<RuntimeActionExecute>[0][] = [];
            const runtimeActionExecute: RuntimeActionExecute = async request => {
                requests.push(request);
                const parsed = LocalServiceActionRequestV1Schema.parse(request.input);
                return { v: 1, requestId: parsed.requestId, action: parsed.action, status: 'succeeded',
                    ...(parsed.action === 'copy_url' ? { destinationUrl: 'https://managed-service-alias.test/browser/local-service?targetId=web' } : {}) };
            };
            const clipboard = vi.fn(async () => clipboardCopied);
            const context = { runtimeActionExecute, serverId: home.id };
            const hook = await renderHook(() => ({
                copy: useLocalServiceCopyUrlAction({ ...context, copyToClipboard: clipboard }),
                forget: useDetectedLocalServiceForgetAction(context),
                control: useManagedLocalServiceControlAction(context),
            }));
            const base = managedCopyTarget();
            const target = { ...base, workspace: { ...base.workspace!, serverId: 'srv_managed_service_home' } };
            expect(await hook.getCurrent().copy(target, target.endpointUrl!)).toEqual({ kind: 'succeeded' });
            await hook.getCurrent().forget?.(target);
            await hook.getCurrent().control?.(target, 'localServices.actions.stopManaged');
            expect(requests.map(request => request.actionId)).toEqual(['localServices.actions.copyUrl', 'localServices.actions.forget', 'localServices.actions.stopManaged']);
            expect(requests.every(request => request.context.serverId === 'srv_managed_service_home')).toBe(true);
        } finally { await removeServerProfile(home.id); }
    });

    it('dispatches exact managed Stop and reviewed Restart without inventing a stopped state', async () => {
        const requests: Parameters<RuntimeActionExecute>[0][] = [];
        const runtimeActionExecute: RuntimeActionExecute = async request => {
            requests.push(request);
            return { v: 1, requestId: 'unconfirmed', action: LocalServiceActionRequestV1Schema.parse(request.input).action,
                status: 'failed', reasonCode: 'native_stop_unconfirmed' };
        };
        const hook = await renderHook(() => useManagedLocalServiceControlAction({ runtimeActionExecute,
            machineId: 'ambient-machine', sessionId: 'invoking-session', serverId: 'home-a' }));
        const target = managedCopyTarget();
        await expect(hook.getCurrent()?.(target, 'localServices.actions.stopManaged')).resolves.toMatchObject({ status: 'failed', reasonCode: 'native_stop_unconfirmed' });
        await hook.getCurrent()?.(target, 'localServices.actions.restartManaged', { expectedEffectDigest: 'reviewed-current-effect' });
        expect(requests.map(request => request.actionId)).toEqual(['localServices.actions.stopManaged', 'localServices.actions.restartManaged']);
        for (const request of requests) {
            const parsed = LocalServiceActionRequestV1Schema.parse(request.input);
            expect(parsed.target).toMatchObject({ kind: 'managed_service', managedServiceId: 'actual-owned-instance', machineId: 'machine-a',
                workspaceId: ' accepted-workspace ', cwd: '/accepted/web', declaration: target.declaration });
            expect(parsed.target).not.toHaveProperty('sessionId');
            expect(isLocalServiceActionConfirmationNonceV1(parsed)).toBe(true);
        }
        expect(requests[1]!.input).toMatchObject({ action: 'restart_managed', expectedEffectDigest: 'reviewed-current-effect' });
        expect(target.serviceState).toBe('running');
    });

    it('completes a submitted managed Restart when the Services view closes during Stop', async () => {
        const view = new AbortController();
        const oldListenerStopped = Promise.withResolvers<void>();
        const finishStop = Promise.withResolvers<void>();
        // The daemon at the transport boundary starts a replacement only if its request survives Stop.
        const replacement = Promise.withResolvers<'running' | 'stopped'>();
        const runtimeActionExecute: RuntimeActionExecute = async request => {
            const input = LocalServiceActionRequestV1Schema.parse(request.input);
            oldListenerStopped.resolve();
            await finishStop.promise;
            const cancelled = request.context.signal?.aborted === true;
            replacement.resolve(cancelled ? 'stopped' : 'running');
            return { v: 1, requestId: input.requestId, action: input.action,
                ...(cancelled ? { status: 'failed', reasonCode: 'plugin_managed_server_aborted' } : { status: 'succeeded' }) };
        };
        const hook = await renderHook(() => useManagedLocalServiceControlAction({
            runtimeActionExecute, machineId: 'machine-a', serverId: 'home-a', signal: view.signal,
        }));
        const restart = hook.getCurrent()!(managedCopyTarget(), 'localServices.actions.restartManaged',
            { expectedEffectDigest: 'reviewed-current-effect' });
        await oldListenerStopped.promise;
        view.abort();
        finishStop.resolve();
        await expect(replacement.promise).resolves.toBe('running');
        expect(readLocalServiceActionOutcome(await restart)).toMatchObject({ kind: 'outcome_unknown' });
    });

    it('terminates a classified Project listener only by the inventory identity it was offered', async () => {
        const requests: Parameters<RuntimeActionExecute>[0][] = [];
        const runtimeActionExecute: RuntimeActionExecute = async request => { requests.push(request); return {}; };
        const hook = await renderHook(() => useDetectedLocalServiceTerminateAction({ runtimeActionExecute, machineId: 'machine-a' }));
        const listener: LocalServiceLaunchTarget = { id: 'inventory:entry-a', source: 'inventory_entry', title: 'Python HTTP server',
            kind: 'python-http-server', machineId: 'machine-a', confidence: 'high', state: 'available', actions: ['terminate_detected'] };
        await hook.getCurrent()!({ ...listener, sourceClass: { kind: 'inventory_entry', inventoryEntryId: 'entry-a' } });
        await hook.getCurrent()!(listener);
        expect(requests.map(request => LocalServiceActionRequestV1Schema.parse(request.input).target)).toEqual([
            { kind: 'inventory_entry', inventoryEntryId: 'entry-a', machineId: 'machine-a' },
        ]);
    });

    it('offers Undo after a successful Forget and keeps its exact remote target after the row unmounts', async () => {
        const requests: Parameters<RuntimeActionExecute>[0][] = [];
        // Remote daemon Action receipts are the system boundary; the hook and notice owner stay real.
        const runtimeActionExecute: RuntimeActionExecute = async (request) => {
            requests.push(request);
            return { v: 1, requestId: 'receipt', action: 'forget', status: 'succeeded',
                ...(requests.length === 1 ? { undoKey: 'machine-a:tcp:loopback:127.0.0.1:5173' } : {}) };
        };
        let forget: ReturnType<typeof useDetectedLocalServiceForgetAction>;
        function Harness() {
            forget = useDetectedLocalServiceForgetAction({ runtimeActionExecute, machineId: 'machine-a', serverId: 'server-a' });
            return React.createElement('View');
        }
        const screen = await renderScreen(React.createElement(Harness));
        const target: LocalServiceLaunchTarget = {
            id: 'inventory:entry-a', source: 'inventory_entry', title: 'Web',
            sourceClass: { kind: 'inventory_entry', inventoryEntryId: 'entry-a' },
            machineId: 'machine-a', confidence: 'high', state: 'available', actions: [],
        };
        await act(async () => { await forget?.(target); });
        const notice = readPresentationNotice();
        expect(notice?.undo).toBeDefined();
        await act(async () => { screen.unmount(); });
        await act(async () => { await notice?.undo?.run(); });
        expect(requests[1]).toMatchObject({
            actionId: 'localServices.actions.forget',
            input: {
                action: 'forget', undoKey: 'machine-a:tcp:loopback:127.0.0.1:5173',
                target: { inventoryEntryId: 'machine-a:tcp:loopback:127.0.0.1:5173', machineId: 'machine-a' },
            },
            context: { serverId: 'server-a', surface: 'ui' },
        });
    });

    it.each(['cancel', 'refused', 'succeeds', 'account switched'] as const)('handles the Undo outcome after leaving Services (%s)', async decision => {
        const serverId = await home.addHome({ name: 'Services', serverUrl: 'https://services-undo.test', accountId: 'owner',
            serverIdentityId: 'srv_services_undo', currentAccount: true });
        // Restore the signed-in Account scope used by the mounted Services page.
        const scope = { serverId: resolveServerProfileScopeIdForIdentifier(serverId), accountId: 'owner' };
        storage.setState({ profileScope: scope, settingsScope: scope });
        publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
        // The installed Machine's HTTP carrier and native presentation are boundaries; Action policy and notices stay real.
        const requests: ReturnType<typeof LocalServiceActionRequestV1Schema.parse>[] = [];
        await answerExternalActionAccountForHome(home, serverId, { machineId: 'machine-a', installationId: 'installation-a',
            actionId: 'localServices.actions.forget', tokenEpoch: 0, requesterInvocation: 'optional', execute: input => {
                const request = LocalServiceActionRequestV1Schema.parse(input);
                requests.push(request);
                const refused = decision === 'refused' && request.undoKey !== undefined;
                return { v: 1, requestId: request.requestId, action: request.action,
                    status: refused ? 'denied' : 'succeeded', ...(refused ? { reasonCode: 'wrong_machine' } : { undoKey: 'suppression' }) };
            } });
        const runtimeActionExecute = createFrontDoorRuntimeActionExecutor();
        const page = new AbortController();
        let forget: ReturnType<typeof useDetectedLocalServiceForgetAction>;
        function Harness() {
            React.useEffect(() => () => page.abort(), []);
            const continuation = useActionApprovalContinuation({ scopeKey: serverId, serverId, onExecuted: () => {} });
            forget = useDetectedLocalServiceForgetAction({ runtimeActionExecute, machineId: 'machine-a', serverId,
                expectedAccountId: 'owner', signal: page.signal, onApprovalPending: continuation.requestApproval });
            return React.createElement('View');
        }
        const screen = await renderScreen(React.createElement(Harness));
        let forgetResult: unknown;
        await act(async () => {
            forgetResult = await forget?.({ id: 'inventory:entry-a', source: 'inventory_entry', title: 'Web',
                sourceClass: { kind: 'inventory_entry', inventoryEntryId: 'entry-a' },
                machineId: 'machine-a', confidence: 'high', state: 'available', actions: [] });
        });
        const notice = readPresentationNotice();
        expect(notice?.undo, JSON.stringify(forgetResult)).toBeDefined();
        await screen.unmount();
        if (decision === 'account switched') {
            await home.switchAccount(serverId, 'another-account', { currentAccount: true });
            await act(async () => { await notice?.undo?.run(); });
            expect(requests).toHaveLength(1);
            expect(readPresentationNotice()?.severity).toBe('error');
        } else if (decision === 'succeeds') {
            await act(async () => { await notice?.undo?.run(); });
            expect(requests[1]?.undoKey).toBe('suppression');
        } else if (decision === 'refused') {
            await act(async () => { await notice?.undo?.run(); });
            expect(requests[1]?.undoKey).toBe('suppression');
            const failure = readPresentationNotice();
            expect(failure?.severity).toBe('error');
            // The host retires the clicked notice, not the newer remote-failure notice.
            retirePresentationNotice(notice?.key);
            expect(readPresentationNotice()).toBe(failure);
        } else {
            await home.requireUiApproval(serverId, 'localServices.actions.forget');
            vi.mocked(Modal.confirm).mockClear().mockResolvedValueOnce(false);
            await act(async () => { await notice?.undo?.run(); });
            expect(Modal.confirm).toHaveBeenCalledTimes(1);
            expect(home.artifacts(serverId).list()).toHaveLength(0);
            expect(readPresentationNotice()).toBe(notice);
            expect(requests).toHaveLength(1);
        }
    });

    it('generates bounded request ids for action correlation', () => {
        const first = createLocalServiceActionRequestId();
        const second = createLocalServiceActionRequestId();

        expect(first).toMatch(/^local-service-action-request:/);
        expect(second).toMatch(/^local-service-action-request:/);
        expect(first).not.toBe(second);
        expect(first.length).toBeLessThanOrEqual(256);
    });



    it('builds the canonical terminate-detected LocalServiceActionRequestV1 input', () => {
        const request = buildDetectedLocalServiceTerminateRequest({
            inventoryEntryId: 'inventory-entry-1',
            machineId: 'machine-a',
            sessionId: 'session-a',
            requestId: 'request-terminate',
        });

        expect(request).toEqual({
            requestId: 'request-terminate',
            target: {
                kind: 'inventory_entry',
                inventoryEntryId: 'inventory-entry-1',
                machineId: 'machine-a',
                sessionId: 'session-a',
            },
            action: 'terminate_detected',
            force: false,
            confirmationNonce: expect.stringMatching(/^lsact1_/),
        });
        expect(isLocalServiceActionConfirmationNonceV1(request)).toBe(true);
    });
});
