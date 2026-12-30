import { installationRecipientAnswerFixture } from '../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { createHash } from 'node:crypto';
import nacl from 'tweetnacl';
import * as React from 'react';
import { act } from 'react-test-renderer';
import { projectDeploymentReadAdmissionV1 } from '@happier-dev/protocol/deployments/deploymentReadAdmissionV1';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ManagedServiceNativeLogResultV1 } from '@happier-dev/protocol';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { RPC_ERROR_CODES } from '@happier-dev/protocol/rpcErrors';
import { ExternalActionExecutionAuthorizationRequestV1Schema, ExternalActionRequestEnvelopeV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import type { LogViewerControlsV1 } from '@happier-dev/forge-ci/ui';
import type { ForgeCiLogLineV1 } from '@happier-dev/forge-ci/runtime';
import { renderHook, renderScreen, flushHookEffects, standardCleanup, createRenderCommitCounter, useRenderCommitCounter } from '@/dev/testkit';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, type HomeDomainAnswer } from '@/dev/testkit/harness/homeGovernanceHarness';
import { createMachineReadBatchResponseFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { installHostResourceWatchSocket } from '@/components/projects/deployments/resourceWatchSocket.testFixture';
import { createExternalActionAccountHttpBoundary } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import { initializeRealAppRuntimeForTests } from '@/dev/testkit/harness/realAppRuntimeHarness';

// The log viewport's recycler depends on native layout; render its rows deterministically at that boundary.
vi.mock('@legendapp/list/react-native', async () =>
    (await import('@/dev/testkit/mocks/legendList')).createLegendListModuleMock({ renderItems: true }));

// The Home HTTP, socket and credential boundaries serve the real viewer,
// Actions, Resource store and Forge index/Find model.
const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
const { useServiceOccurrenceLogViewer } = await import('./useMachineServiceLogViewer');
let serverId: string;
let restoreScope: () => void | Promise<void> = () => {};
beforeEach(async () => {
    await homes.reset();
    const { storage } = await import('@/sync/domains/state/storage');
    const runtime = await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');
    const priorStorage = storage.getState();
    const priorSnapshot = runtime.getAppliedActiveServerSnapshot();
    const priorAvailable = runtime.isAppliedActiveServerRuntimeAvailable();
    await initializeRealAppRuntimeForTests();
    installHomeGovernanceBoundaries(homes);
    serverId = await homes.addHome({ name: 'Log viewer currentness', serverUrl: 'https://log-viewer-current.test',
        serverIdentityId: 'srv_log_viewer_current', accountId: 'account', currentAccount: true, active: false });
    const { TokenStorage } = await import('@/auth/storage/tokenStorage');
    const { setActiveServerId } = await import('@/sync/domains/server/serverProfiles');
    const { restoreConnectionToActiveServer, disconnectActiveServerConnection } = await import('@/sync/runtime/orchestration/connectionManager');
    await setActiveServerId(serverId, { scope: 'device' });
    const credentials = await TokenStorage.getCredentialsForServerUrl('https://log-viewer-current.test', { serverId });
    if (!credentials) throw new Error('Expected stored log viewer credentials');
    await restoreConnectionToActiveServer(credentials);
    restoreScope = async () => {
        await disconnectActiveServerConnection();
        storage.setState(priorStorage, true);
        runtime.publishAppliedActiveServerSnapshot(priorSnapshot, priorAvailable);
    };
});
afterEach(async () => { standardCleanup(); await restoreScope(); await homes.reset(); });

describe('native log viewer authority withdrawal', () => {
    it('counts arrivals with only changed line renders and no line renders for viewport-only changes', async () => {
        const { useNativeLogViewer } = await import('./useMachineServiceLogViewer');
        const { createNativeLogView } = await import('./MachineServiceLogs');
        const { useServerCredentialAccountScopeBinding } = await import('@/sync/domains/scope/useServerCredentialAccountScopes');
        const view = createNativeLogView();
        const read = async () => {};
        const containsFocus = () => true;
        const isInputFocused = () => false;
        const rows = createRenderCommitCounter();
        const modelRenders = createRenderCommitCounter();
        const Row = React.memo(function Row({ line }: { line: ForgeCiLogLineV1 }) {
            useRenderCommitCounter(rows);
            return React.createElement('Text', null, line.plainText);
        });
        let current: ReturnType<typeof useNativeLogViewer> | undefined;
        let credentialBinding: ReturnType<typeof useServerCredentialAccountScopeBinding>['binding'] = null;
        // A scale-shaped, all-row consumer deliberately makes identity loss visible:
        // even without virtualization an append must render only the changed/new lines.
        function Consumer({ text }: { text: string }) {
            useRenderCommitCounter(modelRenders);
            const { binding } = useServerCredentialAccountScopeBinding(serverId);
            credentialBinding = binding;
            const first = React.useMemo(() => ({ kind: 'read' as const, readAt: 1,
                value: { kind: 'page' as const, page: { sourceRevision: 'source', text, nextCursor: null, truncated: false } } }), [text]);
            current = useNativeLogViewer({ first, read, accountLifetime: binding, reference: null,
                sourceKey: 'cost-contract', active: true, fileName: 'worker.log', view,
                surfaceId: 'busy-cost', containsFocus, isInputFocused });
            return React.createElement(React.Fragment, null,
                current.viewer?.lines.map(line => React.createElement(Row, { key: line.id, line })));
        }
        const text = Array.from({ length: 1000 }, (_, i) => `row ${i}`).join('\n');
        const screen = await renderScreen(React.createElement(Consumer, { text }));
        await vi.waitFor(() => {
            expect(credentialBinding?.isCurrent()).toBe(true);
            expect(current!.viewer!.lines).toHaveLength(1000);
        });
        rows.reset();
        await act(async () => current!.navigation.setAtLatest(false));
        expect(rows.read().renders).toBe(0);
        modelRenders.reset();
        await act(async () => current!.navigation.setAtLatest(false));
        expect(modelRenders.read().commits).toBe(0);
        await screen.update(React.createElement(Consumer, { text: `${text}\narrival` }));
        expect(current!.navigation.newLineCount).toBe(1);
        expect(rows.read().renders).toBeLessThanOrEqual(2); // Previous partial line plus the new line.
        expect(rows.read().renders).toBeGreaterThan(0);
        rows.reset();
        await act(async () => current!.navigation.jumpToLatest());
        expect(current!.navigation.newLineCount).toBe(0);
        expect(rows.read().renders).toBe(0);
        await screen.update(React.createElement(Consumer, { text: `${text}\narrival` }));
        expect(rows.read().renders).toBe(0);
        await screen.unmount();
    });

    it('counts arrivals while reading above the tail, resumes latest, and reveals loaded context from Find', async () => {
        const revealed: number[] = [];
        const onRevealLine = (line: ForgeCiLogLineV1) => { revealed.push(line.number); };
        const { useNativeLogViewer } = await import('./useMachineServiceLogViewer');
        const { createNativeLogView } = await import('./MachineServiceLogs');
        const { useServerCredentialAccountScopeBinding } = await import('@/sync/domains/scope/useServerCredentialAccountScopes');
        const view = createNativeLogView();
        const read = async () => {};
        const containsFocus = () => true;
        const isInputFocused = () => false;
        const first = (text: string) => ({ kind: 'read' as const, readAt: 1,
            value: { kind: 'page' as const, page: { sourceRevision: 'source', text, nextCursor: null, truncated: false } } });
        const hook = await renderHook(({ text, sourceKey }: { text: string; sourceKey: string }) => {
            const { binding } = useServerCredentialAccountScopeBinding(serverId);
            const model = useNativeLogViewer({ first: React.useMemo(() => first(text), [text]), read, accountLifetime: binding, reference: null,
                sourceKey, active: true, fileName: 'worker.log', view, surfaceId: 'busy-log', containsFocus, isInputFocused, onRevealLine });
            return { ...model, accountLifetime: binding };
        }, { initialProps: { text: 'before\nneedle\nafter', sourceKey: 'source' } });
        await vi.waitFor(() => expect(hook.getCurrent().accountLifetime?.isCurrent()).toBe(true));
        await flushHookEffects();
        const leaveTail = () => hook.getCurrent().navigation.setAtLatest(false);
        expect(hook.getCurrent().navigation.newLineCount).toBe(0);
        await act(async () => leaveTail());
        await hook.rerender({ text: 'before\nneedle\nafter\nnew one\nnew two', sourceKey: 'source' });
        expect(hook.getCurrent().navigation.newLineCount).toBe(2);
        expect(hook.getCurrent().navigation.jumpTarget).toBe(hook.getCurrent().index!.lines.at(-1));
        expect(hook.getCurrent().follow).toBe(true); // Viewport pause keeps the pushed acquisition.
        await act(async () => hook.getCurrent().navigation.setAtLatest(false));
        expect(hook.getCurrent().navigation.newLineCount).toBe(2);
        expect(hook.getCurrent().navigation.following).toBe(false);
        const retainedLines = hook.getCurrent().viewer!.lines;
        await act(async () => hook.getCurrent().navigation.jumpToLatest());
        expect(hook.getCurrent().navigation.newLineCount).toBe(0);
        expect(hook.getCurrent().navigation.following).toBe(true);
        expect(hook.getCurrent().viewer!.lines).toBe(retainedLines);
        await act(async () => hook.getCurrent().viewer!.find.open());
        await act(async () => hook.getCurrent().viewer!.find.setQuery('needle'));
        await act(async () => { hook.getCurrent().navigation.showContext({ before: 1, after: 1 }); });
        expect(hook.getCurrent().viewer!.findSnapshot.isOpen).toBe(false);
        expect(hook.getCurrent().viewer!.viewState?.revealedLine).toBe(2);
        expect(hook.getCurrent().viewer!.lines.map(line => line.plainText)).toEqual(['before', 'needle', 'after']);
        expect(hook.getCurrent().navigation.contextWindow).toEqual({ startLine: 1, endLine: 3 });
        expect(hook.getCurrent().navigation.following).toBe(false);
        await act(async () => hook.getCurrent().navigation.jumpToLatest());
        expect(hook.getCurrent().navigation.contextWindow).toBeNull();
        expect(hook.getCurrent().viewer!.lines).toHaveLength(5);
        expect(hook.getCurrent().viewer!.viewState?.revealedLine).toBe(5);
        await act(async () => hook.getCurrent().viewer!.find.setQuery('new two'));
        await act(async () => { hook.getCurrent().navigation.showContext({ before: 1, after: 1 }); });
        expect(hook.getCurrent().navigation.contextWindow).toEqual({ startLine: 4, endLine: 5 });
        const twoHits = 'before\nneedle needle\nafter\nnew one\nnew two';
        await hook.rerender({ text: twoHits, sourceKey: 'source' });
        await act(async () => {
            const find = hook.getCurrent().viewer!.find;
            find.setQuery('needle');
            find.step(1);
        });
        expect(hook.getCurrent().viewer!.find.status).toMatchObject({ current: 2, total: 2 });
        const beforeAppend = revealed.length;
        await hook.rerender({ text: `${twoHits}\narrival`, sourceKey: 'source' });
        const viewer = hook.getCurrent().viewer!;
        expect(viewer.find.status).toMatchObject({ current: 2, total: 2 });
        expect(viewer.getLineRanges(viewer.index.lines[1]!.id)).toEqual([
            { start: 0, end: 6, current: false }, { start: 7, end: 13, current: true },
        ]);
        expect(revealed).toHaveLength(beforeAppend);
        await hook.rerender({ text: 'replacement', sourceKey: 'other-source' });
        expect(hook.getCurrent().navigation.newLineCount).toBe(0);
        expect(hook.getCurrent().navigation.contextWindow).toBeNull();
        expect(hook.getCurrent().viewer!.lines.map(line => line.plainText)).toEqual(['replacement']);
        await hook.rerender({ text: '', sourceKey: 'empty-source' });
        expect(hook.getCurrent().navigation.jumpTarget).toBeNull();
        expect(hook.getCurrent().navigation.showContext({ before: 1, after: 1 })).toBe(false);
        await hook.unmount();
    });

    it('retains the build log on reopen and settles a refused readmission', async () => {
        const { useDeploymentStepLog } = await import('@/components/projects/deployments/useDeploymentStepLog');
        const { useServerCredentialAccountScopeBinding } = await import('@/sync/domains/scope/useServerCredentialAccountScopes');
        const { createNativeLogView } = await import('./MachineServiceLogs');
        const actionId = 'deployments.logs.read';
        const reference = { environmentId: 'environment', deploymentId: 'deployment', targetLinkId: 'target',
            kind: 'build' } as const;
        const { machine } = await createExternalActionAccountHttpBoundary({
            serverUrl: 'https://log-viewer-current.test', serverIdentityId: 'srv_log_viewer_current',
            accountId: 'account', machineId: 'machine', installationId: 'installation',
            actionId, tokenEpoch: 0, requesterInvocation: 'none',
            execute: () => { throw new Error('Tests serve log execution at their HTTP boundary'); },
        });
        homes.answer(serverId, '/v1/machines/machine', { body: { machine } });
        homes.answer(serverId, 'POST /v1/machines/read-batch', { select: async body => ({
            body: await createMachineReadBatchResponseFixture(body, () => machine).json(),
        }) });
        let attempts = 0;
        let refused = false;
        const recipient = installationRecipientAnswerFixture(nacl.sign.keyPair.fromSeed(new Uint8Array(32).fill(27)), 'installation');
        const actionPath = `/v1/actions/${actionId}`;
        homes.answer(serverId, `${actionPath}/execution-authorization`, { select: body => {
            const envelope = ExternalActionRequestEnvelopeV1Schema.parse((body as { envelope: unknown }).envelope);
            if (envelope.resourceContinuation?.method === RPC_METHODS.DAEMON_PLUGIN_UI_RESOURCE_WATCH_OPEN) {
                attempts++;
                if (refused) return { status: 409, body: { error: 'invalid_request', code: 'target_unavailable',
                    requestId: envelope.requestId } };
            }
            return { body: { v: 1, token: 'build-proof', installationRecipient: recipient, binding: {
                serverIdentityId: 'srv_log_viewer_current', accountId: 'account', authentication: { kind: 'account', tokenEpoch: 0 },
                actionId, requestId: envelope.requestId, target: { kind: 'machine', machineId: 'machine' },
                machineId: 'machine', installationId: 'installation', custodianAccountId: 'account', accountEncryptionMode: 'plain',
                deploymentReadAdmission: projectDeploymentReadAdmissionV1(actionId, { ...reference, serverId, tail: true }),
                requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
            } } };
        } });
        const logs = { kind: 'page', page: {
            sourceRevision: 'deployment', text: 'first', nextCursor: null, truncated: false,
        } } satisfies ManagedServiceNativeLogResultV1;
        let current = logs;
        const content = () => {
            const bytes = Buffer.from(JSON.stringify(current));
            const digest = `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
            return { contentType: 'application/json', bytesBase64: bytes.toString('base64'), digest };
        };
        homes.answer(serverId, actionPath, { select: body => {
            const request = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
            const envelope = ExternalActionRequestEnvelopeV1Schema.parse(request.envelope);
            if (envelope.resourceContinuation?.method !== RPC_METHODS.DAEMON_PLUGIN_UI_RESOURCE_READ) {
                throw new Error('Expected a finite build Resource read');
            }
            return { body: { v: 1, actionId, requestId: envelope.requestId, execution: { ok: true, result: {
                ok: true, resource: envelope.resourceContinuation.params.resource, ...content(),
            } } } };
        } });
        const ends: Array<(retired?: boolean) => void> = [];
        let invalidate: ((digest: string) => void) | undefined;
        installHostResourceWatchSocket({ actionId, digest: () => content().digest, onOpen(follow) {
            invalidate = follow.invalidate;
            ends.push(retired => {
                if (retired) follow.error('expired_resource', []);
                follow.refuse(RPC_ERROR_CODES.OUTCOME_UNKNOWN);
            });
        } });
        const view = createNativeLogView();
        const readLogs = async () => ({ ok: true as const, ...reference, serverId, logs });
        const hook = await renderHook(() => {
            const { binding: lifetime } = useServerCredentialAccountScopeBinding(serverId);
            return useDeploymentStepLog({ view, lifetime, serverId, readLogs, reference, controllerMachineId: 'machine',
                followable: true, ended: false,
                active: true, fileName: 'build.log', surfaceId: 'build-log', containsFocus: () => true, isInputFocused: () => false });
        });
        await vi.waitFor(() => expect(attempts, JSON.stringify(hook.getCurrent().followed?.error)).toBe(1));
        await vi.waitFor(() => expect(ends, JSON.stringify(hook.getCurrent().followed?.error)).toHaveLength(1));
        const lines = () => hook.getCurrent().viewer?.lines.map(line => line.plainText);
        expect(lines()).toEqual(['first']);
        current = { ...logs, page: { ...logs.page, text: 'first\nsecond' } };
        invalidate!(content().digest);
        await vi.waitFor(() => expect(lines()).toEqual(['first', 'second']));
        const loaded = hook.getCurrent().viewer?.lines;
        ends[0]!();
        await vi.waitFor(() => expect(ends).toHaveLength(2));
        expect(hook.getCurrent().viewer?.lines).toBe(loaded);
        ends[1]!(true);
        await vi.waitFor(() => expect(ends).toHaveLength(3));
        await vi.waitFor(() => expect(lines()).toEqual(['first', 'second']));
        refused = true;
        ends[2]!();
        await vi.waitFor(() => expect(hook.getCurrent().followed?.error?.code).toBe('target_unavailable'));
        await new Promise(resolve => setTimeout(resolve, 1_100));
        expect(attempts).toBe(4);
        expect(ends).toHaveLength(3);
        await hook.unmount();
    });

    it('renders runtime rows from native pages through the shared viewer and releases hidden demand without a separate Action read', async () => {
        // A platform receipt's log reference names no Machine: the Environment's controller reads it.
        const reference = { hostRead: 'deployments.logs', input: { serverId, environmentId: 'environment', deploymentId: 'deployment',
            targetLinkId: 'target', kind: 'runtime' }, sourceRevision: 'deployment' } as const;
        const controllerMachineId = 'machine';
        const actionId = 'deployments.logs.read';
        const actionPath = `/v1/actions/${actionId}`;
        const { machine: row } = await createExternalActionAccountHttpBoundary({
            serverUrl: 'https://log-viewer-current.test', serverIdentityId: 'srv_log_viewer_current',
            accountId: 'account', machineId: 'machine', installationId: 'installation',
            actionId, tokenEpoch: 0, requesterInvocation: 'none',
            execute: () => { throw new Error('Tests serve log execution at their HTTP boundary'); },
        });
        homes.answer(serverId, 'POST /v1/machines/read-batch', { select: async body => ({
            body: await createMachineReadBatchResponseFixture(body, () => row).json(),
        }) });
        homes.answer(serverId, `${actionPath}/execution-authorization`, { select: body => {
            const envelope = ExternalActionRequestEnvelopeV1Schema.parse((body as { envelope: unknown }).envelope);
            return { body: { v: 1, token: 'runtime-proof', installationRecipient: installationRecipientAnswerFixture(nacl.sign.keyPair.fromSeed(new Uint8Array(32).fill(27)), 'installation'), binding: {
                serverIdentityId: 'srv_log_viewer_current', accountId: 'account', authentication: { kind: 'account', tokenEpoch: 0 },
                actionId, requestId: envelope.requestId, target: { kind: 'machine', machineId: 'machine' },
                machineId: 'machine', installationId: 'installation', custodianAccountId: 'account', accountEncryptionMode: 'plain',
                deploymentReadAdmission: projectDeploymentReadAdmissionV1(actionId, reference.input),
                requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
            } } };
        } });
        let reads = 0;
        let opens = 0;
        let closes = 0;
        let deliver: ((results?: ManagedServiceNativeLogResultV1[]) => void) | undefined;
        let current: ManagedServiceNativeLogResultV1 = { kind: 'page', page: {
            sourceRevision: 'deployment', text: '', nextCursor: null, truncated: false,
        } };
        const content = (result: unknown): { contentType: string; bytesBase64: string; digest: `sha256:${string}` } => {
            const bytes = Buffer.from(JSON.stringify(result));
            return { contentType: 'application/json', bytesBase64: bytes.toString('base64'),
                digest: `sha256:${createHash('sha256').update(bytes).digest('hex')}` };
        };
        homes.answer(serverId, actionPath, { select: body => {
            const authorized = ExternalActionExecutionAuthorizationRequestV1Schema.safeParse(body);
            const envelope = ExternalActionRequestEnvelopeV1Schema.parse(authorized.success ? authorized.data.envelope : body);
            if (envelope.resourceContinuation?.method !== RPC_METHODS.DAEMON_PLUGIN_UI_RESOURCE_READ) {
                throw new Error('Expected a finite Runtime Resource read');
            }
            reads++;
            return { body: { v: 1, actionId, requestId: envelope.requestId, execution: { ok: true,
                result: { ok: true, resource: reference, ...content(current) } },
            } };
        } });
        installHostResourceWatchSocket({ actionId, digest: () => content(current).digest,
            onOpen(watch) {
                opens++;
                deliver = results => {
                    if (results) watch.pages(results.map(content));
                    else watch.complete();
                };
            },
            onDisconnect() { closes++; deliver = undefined; },
        });
        const { DeploymentRuntimeLogs } = await import('@/components/projects/deployments/DeploymentRuntimeLogs');
        const { NativeLogLines } = await import('./MachineServiceLogs');
        const screen = await renderScreen(React.createElement(DeploymentRuntimeLogs, { serverId, controllerMachineId, reference, active: false }));
        const loadedLines = (): ReadonlyArray<ForgeCiLogLineV1> => screen.findByType(NativeLogLines).props.lines;
        expect([reads, opens]).toEqual([0, 0]);
        await screen.update(React.createElement(DeploymentRuntimeLogs, { serverId, controllerMachineId, reference, active: true }));
        await vi.waitFor(() => expect(deliver).toBeTypeOf('function'));
        const initialReads = reads;
        const frame = (rowId: string, message: string): ManagedServiceNativeLogResultV1 => ({ kind: 'page', page: {
            sourceRevision: 'deployment', rowId, text: `${JSON.stringify({ rowId, timestampInMs: 1000, level: 'info', message,
                messageTruncated: false, source: 'function', domain: 'example.test', requestMethod: 'GET',
                requestPath: '/health', responseStatusCode: 200 })}\n`, nextCursor: null, truncated: true,
        } });
        deliver!([frame('row-1', 'first')]);
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('first'));
        const admittedFirst = loadedLines()[0];
        await vi.waitFor(() => expect(deliver).toBeTypeOf('function'));
        deliver!([frame('row-2', 'second'), frame('row-1', 'first')]);
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('second'));
        expect(screen.getTextContent().match(/first/g)).toHaveLength(1);
        expect(loadedLines()[0]).toBe(admittedFirst);
        const admittedLines = loadedLines();
        expect(screen.getTextContent()).toContain('/health');
        await vi.waitFor(() => expect(deliver).toBeTypeOf('function'));
        deliver!([frame('row-1', 'first')]);
        await vi.waitFor(() => expect(deliver).toBeTypeOf('function'));
        expect(loadedLines()).toBe(admittedLines);
        deliver!([frame('row-3', 'first')]);
        await vi.waitFor(() => expect(screen.getTextContent().match(/first/g)).toHaveLength(2));
        await vi.waitFor(() => expect(deliver).toBeTypeOf('function'));
        deliver!([frame('', 'unidentified'), frame('', 'unidentified')]);
        await vi.waitFor(() => expect(screen.getTextContent().match(/unidentified/g)).toHaveLength(2));
        await vi.waitFor(() => expect(deliver).toBeTypeOf('function'));
        expect(reads).toBe(initialReads);
        deliver!();
        await vi.waitFor(() => expect(screen.findHostByTestId('deployment-runtime-logs-stale')).not.toBeNull());
        expect(loadedLines()[0]).toBe(admittedFirst);
        await screen.pressByTestIdAsync('deployment-runtime-logs-stale-action');
        await vi.waitFor(() => expect(opens).toBe(2));
        await vi.waitFor(() => expect(deliver).toBeTypeOf('function'));
        expect(reads).toBe(initialReads);
        deliver!([{ kind: 'unavailable', reason: 'unavailable' }]);
        await vi.waitFor(() => expect(screen.findHostByTestId('deployment-runtime-logs-stale')).not.toBeNull());
        const beforePauseCloses = closes;
        await screen.pressByTestIdAsync('deployment-runtime-logs-follow');
        await vi.waitFor(() => expect(closes).toBe(beforePauseCloses + 1));
        await flushHookEffects();
        expect(reads).toBe(initialReads);
        const pausedCounts = [reads, opens];
        await flushHookEffects();
        expect([reads, opens]).toEqual(pausedCounts);
        current = { kind: 'page', page: { sourceRevision: 'deployment', text: 'first\nsecond', nextCursor: null, truncated: false } };
        await screen.pressByTestIdAsync('deployment-runtime-logs-stale-action');
        await vi.waitFor(() => expect(opens).toBe(3));
        expect(reads).toBe(initialReads);
        expect(screen.getTextContent()).toContain('first');
        expect(screen.getTextContent()).toContain('second');
        const beforeHideCloses = closes;
        await screen.update(React.createElement(DeploymentRuntimeLogs, { serverId, controllerMachineId, reference, active: false }));
        await vi.waitFor(() => expect(closes).toBe(beforeHideCloses + 1));
        const hiddenCounts = [reads, opens];
        await flushHookEffects();
        expect([reads, opens]).toEqual(hiddenCounts);
        expect(screen.getTextContent()).toContain('first');
        expect(screen.getTextContent()).toContain('second');
        await screen.unmount();
    });

    it.each(['expired_resource', 'action_forbidden', 'action_home_signed_out'] as const)(
        'preserves bounded logs through unavailable and hidden demand, then retires and readmits on %s', async reason => {
            const actionId = 'machines.services.logs.read';
            const actionPath = `/v1/actions/${actionId}`;
            const page: ManagedServiceNativeLogResultV1 = { kind: 'page', page: {
                sourceRevision: 'native-source', text: 'bounded redacted log sentinel', nextCursor: null, truncated: false,
            } };
            let current: ManagedServiceNativeLogResultV1 = page;
            let terminal = false;
            let transportUnavailable = false;
            let holdRefresh = false;
            let finishRefresh: (() => void) | undefined;
            let freshAdmission = false;
            let firstReads = 0;
            let pendingReplacementReads = 0;
            let pendingReplacementOpens = 0;
            const acquisitions: string[] = [];
            let watchCloses = 0;
            let captureWithdrawnRenders = false;
            const withdrawnRenders: string[] = [];
            let finishFreshFirst: (() => void) | undefined;
            // A read still at the Home when the fresh Action is admitted is answered then.
            const heldReads = new Set<() => void>();
            let deliver: (() => void) | undefined;
            const content = () => {
                const bytes = Buffer.from(JSON.stringify(current));
                return { contentType: 'application/json' as const, bytesBase64: bytes.toString('base64'),
                    digest: `sha256:${createHash('sha256').update(bytes).digest('hex')}` };
            };
            const { machine: row } = await createExternalActionAccountHttpBoundary({
                serverUrl: 'https://log-viewer-current.test', serverIdentityId: 'srv_log_viewer_current',
                accountId: 'account', machineId: 'machine', installationId: 'installation',
                actionId, tokenEpoch: 0, requesterInvocation: 'none',
                execute: () => { throw new Error('Tests serve log execution at their HTTP boundary'); },
            });
            homes.answer(serverId, '/v1/machines/machine', { body: { machine: row } });
            homes.answer(serverId, 'POST /v1/machines/read-batch', { select: async body => ({
                body: await createMachineReadBatchResponseFixture(body, () => row).json(),
            }) });
            homes.answer(serverId, `${actionPath}/execution-authorization`, { select: body => {
                const envelope = ExternalActionRequestEnvelopeV1Schema.parse((body as { envelope: unknown }).envelope);
                return { body: { v: 1, token: 'home-log-currentness-proof', installationRecipient: installationRecipientAnswerFixture(nacl.sign.keyPair.fromSeed(new Uint8Array(32).fill(27)), 'installation'), binding: {
                    serverIdentityId: 'srv_log_viewer_current', accountId: 'account', authentication: { kind: 'account', tokenEpoch: 0 },
                    actionId, requestId: envelope.requestId, target: { kind: 'machine', machineId: 'machine' },
                    machineId: 'machine', installationId: 'installation', custodianAccountId: 'account', accountEncryptionMode: 'plain',
                    requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
                } } };
            } });
            homes.answer(serverId, actionPath, { select: (body, request) => {
                const authorized = ExternalActionExecutionAuthorizationRequestV1Schema.safeParse(body);
                const envelope = ExternalActionRequestEnvelopeV1Schema.parse(authorized.success ? authorized.data.envelope : body);
                const reply = (result: unknown): HomeDomainAnswer => ({ body: {
                    v: 1, actionId, requestId: envelope.requestId, execution: { ok: true, result },
                } });
                const continuation = envelope.resourceContinuation;
                acquisitions.push(continuation?.method ?? 'first-action');
                if (!continuation) {
                    firstReads++;
                    if (!terminal) return reply(page);
                    return new Promise<HomeDomainAnswer>(resolve => {
                        const aborted = () => resolve(reply({ kind: 'unavailable', reason: 'cancelled' }));
                        finishFreshFirst = () => {
                            freshAdmission = true;
                            current = { kind: 'page', page: { ...page.page, text: 'freshly admitted replacement' } };
                            request.signal?.removeEventListener('abort', aborted);
                            resolve(reply({ kind: 'page', page: { ...page.page, text: 'freshly admitted replacement' } }));
                            heldReads.forEach(answer => answer());
                        };
                        request.signal?.addEventListener('abort', aborted, { once: true });
                        if (request.signal?.aborted) aborted();
                    });
                }
                if (continuation.method !== RPC_METHODS.DAEMON_PLUGIN_UI_RESOURCE_READ) {
                    throw new Error('Expected a finite log Resource read');
                }
                if (transportUnavailable) return { status: 503, body: { error: 'home_unreachable' } };
                if (terminal && !freshAdmission) {
                    pendingReplacementReads++;
                    return new Promise<HomeDomainAnswer>(resolve => {
                        const aborted = () => resolve(reply({ ok: false, code: 'service_unavailable', reason: 'unavailable' }));
                        heldReads.add(() => resolve(reply({ ok: true, resource: continuation.params.resource, ...content() })));
                        request.signal?.addEventListener('abort', aborted, { once: true });
                        if (request.signal?.aborted) aborted();
                    });
                }
                const refreshed = reply({ ok: true, resource: continuation.params.resource, ...content() });
                if (!holdRefresh) return refreshed;
                return new Promise<HomeDomainAnswer>(resolve => { finishRefresh = () => resolve(refreshed); });
            } });
            installHostResourceWatchSocket(() => ({
                actionId,
                digest: () => content().digest,
                holdOpen: terminal && !freshAdmission,
                onOpen(watch) {
                    acquisitions.push(RPC_METHODS.DAEMON_PLUGIN_UI_RESOURCE_WATCH_OPEN);
                    if (terminal && !freshAdmission) pendingReplacementOpens++;
                    deliver = () => {
                        if (terminal && !freshAdmission) {
                            watch.error(reason === 'expired_resource' ? 'expired_resource' : 'unavailable', [reason]);
                        } else {
                            watch.invalidate(transportUnavailable ? `sha256:${'0'.repeat(64)}` : content().digest);
                        }
                    };
                },
                onDisconnect() { watchCloses++; deliver = undefined; },
            }));
            // Controlled presentation state belongs to this native host. No view or Find owner is mocked.
            const view: LogViewerControlsV1['view'] = {
                getSnapshot: () => state, subscribe: () => () => {}, invoke() {},
            };
            const state: NonNullable<ReturnType<typeof view.getSnapshot>> = {
                selection: { kind: 'all' }, groupExpanded: {}, revealedLine: null, timestampsVisible: true,
            };
            const hook = await renderHook((props: { active: boolean }) => {
                const value = useServiceOccurrenceLogViewer({ serverId, machineId: 'machine',
                    serviceId: 'service', expectedGeneration: 'generation-a', name: 'Worker',
                    active: props.active, view, surfaceId: 'native-currentness', containsFocus: () => true, isInputFocused: () => false });
                if (captureWithdrawnRenders) withdrawnRenders.push(JSON.stringify({
                    first: value.first, index: value.index?.plainText,
                    viewer: value.viewer?.lines.map(line => line.plainText),
                }));
                return value;
            }, { initialProps: { active: false } });
            expect(firstReads).toBe(0);
            await hook.rerender({ active: true });
            await flushHookEffects();
            await vi.waitFor(() => expect(hook.getCurrent().index?.plainText).toBe('bounded redacted log sentinel'));
            await vi.waitFor(() => expect(deliver).toBeTypeOf('function'));
            const beforePauseCloses = watchCloses;
            await hook.getCurrent().setFollow(false);
            await vi.waitFor(() => expect(watchCloses).toBe(beforePauseCloses + 1));
            await flushHookEffects();
            // Switching to the existing static subscription may read through
            // once. Once settled, paused demand must not keep acquiring work.
            const pausedAcquisitions = acquisitions.length;
            await flushHookEffects();
            expect(acquisitions).toHaveLength(pausedAcquisitions);
            await hook.getCurrent().setFollow(true);
            await vi.waitFor(() => expect(deliver).toBeTypeOf('function'));
            const beforeHide = { acquisitions: acquisitions.length, closes: watchCloses };
            await hook.rerender({ active: false });
            await vi.waitFor(() => expect(watchCloses).toBe(beforeHide.closes + 1));
            await flushHookEffects();
            expect(acquisitions).toHaveLength(beforeHide.acquisitions);
            expect(hook.getCurrent().index?.plainText).toBe('bounded redacted log sentinel');
            await hook.rerender({ active: true });
            await vi.waitFor(() => expect(deliver).toBeTypeOf('function'));
            current = { kind: 'source-changed', sourceRevision: 'replacement-source' };
            deliver!();
            await vi.waitFor(() => expect(hook.getCurrent().projection?.kind).toBe('sourceChanged'));
            expect(hook.getCurrent().index?.plainText).toBe('bounded redacted log sentinel');
            expect(hook.getCurrent().followed?.lastGoodPage).toBeUndefined();
            current = page;
            await hook.getCurrent().followed?.refresh();
            await vi.waitFor(() => expect(hook.getCurrent().projection?.kind).toBe('index'));
            await vi.waitFor(() => expect(deliver).toBeTypeOf('function'));
            if (reason === 'expired_resource') {
                holdRefresh = true;
                current = { kind: 'page', page: { ...page.page, text: 'updated live log' } };
                deliver!();
                await vi.waitFor(() => expect(finishRefresh).toBeTypeOf('function'));
                expect(hook.getCurrent().followed?.pending).toBe('refresh');
                expect(hook.getCurrent().index?.plainText).toBe('bounded redacted log sentinel');
                expect(hook.getCurrent().stale).toBe(false);
                finishRefresh!();
                await vi.waitFor(() => expect(hook.getCurrent().index?.plainText).toBe('updated live log'));
                expect(hook.getCurrent().stale).toBe(false);
                holdRefresh = false;
            }
            const lastGood = hook.getCurrent().index?.plainText;
            transportUnavailable = true;
            deliver!();
            await vi.waitFor(() => expect(hook.getCurrent().followed?.error).toBeDefined());
            expect(hook.getCurrent().stale).toBe(true);
            expect(hook.getCurrent().index?.plainText).toBe(lastGood);
            transportUnavailable = false;
            current = page;
            holdRefresh = reason === 'expired_resource';
            finishRefresh = undefined;
            const recovery = hook.getCurrent().followed?.refresh();
            if (holdRefresh) {
                await vi.waitFor(() => expect(finishRefresh).toBeTypeOf('function'));
                expect(hook.getCurrent().followed?.pending).toBe('refresh');
                expect(hook.getCurrent().stale).toBe(true);
                expect(hook.getCurrent().index?.plainText).toBe(lastGood);
                holdRefresh = false;
                finishRefresh!();
            }
            await recovery;
            await vi.waitFor(() => expect(hook.getCurrent().stale).toBe(false));
            await vi.waitFor(() => expect(deliver).toBeTypeOf('function'));
            current = { kind: 'unavailable', reason: 'unavailable' };
            deliver!();
            await vi.waitFor(() => expect(hook.getCurrent().followUnavailable).toBe('unavailable'));
            expect(hook.getCurrent().index?.plainText).toBe('bounded redacted log sentinel');
            expect(hook.getCurrent().viewer?.lines.map(line => line.plainText)).toEqual(['bounded redacted log sentinel']);
            await vi.waitFor(() => expect(deliver).toBeTypeOf('function'));
            current = { kind: 'unavailable', reason: 'admission_unavailable' };
            deliver!();
            await vi.waitFor(() => expect(hook.getCurrent().followUnavailable).toBe('admission_unavailable'));
            expect(hook.getCurrent().index?.plainText).toBe('bounded redacted log sentinel');
            await vi.waitFor(() => expect(deliver).toBeTypeOf('function'));
            terminal = true; captureWithdrawnRenders = true;
            deliver!();
            await vi.waitFor(() => expect(hook.getCurrent().projection).toEqual({ kind: 'unavailable',
                reason: 'admission_unavailable' }));
            captureWithdrawnRenders = true;
            expect(hook.getCurrent().index).toBeNull();
            expect(hook.getCurrent().viewer).toBeNull();
            expect(JSON.stringify(hook.getCurrent().first)).not.toContain('bounded redacted log sentinel');
            expect(hook.getCurrent().followed?.lastGoodPage).toBeUndefined();
            expect(await hook.getCurrent().copyLoaded()).toBe(false);
            expect(await hook.getCurrent().exportLoaded()).toBe('canceled');
            {
                // Expiry synchronously replaces the Resource watch/read. Keep
                // BOTH replacement admissions pending: an error-free pending
                // snapshot must never resurrect the separate first page.
                if (reason === 'expired_resource') {
                    await vi.waitFor(() => expect(pendingReplacementReads).toBeGreaterThan(0));
                    await vi.waitFor(() => expect(pendingReplacementOpens).toBeGreaterThan(0));
                }
                await hook.rerender({ active: false });
                await hook.rerender({ active: true });
                await hook.getCurrent().setFollow(false);
                await flushHookEffects();
                await hook.getCurrent().setFollow(true);
                await flushHookEffects();
                expect(firstReads).toBe(1);
                expect(hook.getCurrent().index).toBeNull();
                expect(hook.getCurrent().viewer).toBeNull();
                expect(withdrawnRenders.every(render => !render.includes('bounded redacted log sentinel'))).toBe(true);
                // Only the next deliberate first Action can admit new bytes.
                const freshRead = hook.getCurrent().readAgain();
                await vi.waitFor(() => expect(finishFreshFirst).toBeTypeOf('function'));
                expect(hook.getCurrent().index).toBeNull();
                finishFreshFirst!();
                await freshRead;
                await hook.getCurrent().followed?.refresh();
                await vi.waitFor(() => expect(hook.getCurrent().index?.plainText).toBe('freshly admitted replacement'));
                expect(firstReads).toBe(2);
            }
            await hook.unmount();
        },
    );
});

describe('native log viewport (#9)', () => {
    it('says how many lines arrived while the reader is above the tail, and takes them back to the latest line', async () => {
        const { useNativeLogViewer } = await import('./useMachineServiceLogViewer');
        const { createNativeLogView, NativeLogLines } = await import('./MachineServiceLogs');
        const { NativeLogToolbar } = await import('./NativeLogToolbar');
        const { useServerCredentialAccountScopeBinding } = await import('@/sync/domains/scope/useServerCredentialAccountScopes');
        const { t } = await import('@/text');
        const view = createNativeLogView();
        const read = async () => {};
        const containsFocus = () => true;
        const isInputFocused = () => false;
        const first = (text: string) => ({ kind: 'read' as const, readAt: 1,
            value: { kind: 'page' as const, page: { sourceRevision: 'source', text, nextCursor: null, truncated: false } } });
        function Surface(props: Readonly<{ text: string }>) {
            const { binding } = useServerCredentialAccountScopeBinding(serverId);
            const firstRead = React.useMemo(() => first(props.text), [props.text]);
            const model = useNativeLogViewer({ first: firstRead, read, accountLifetime: binding, reference: null,
                sourceKey: 'source', active: true, fileName: 'worker.log', view, surfaceId: 'viewport-log', containsFocus, isInputFocused });
            const inputFocused = React.useRef(false);
            if (!model.viewer) return null;
            return React.createElement(React.Fragment, null,
                React.createElement(NativeLogToolbar, { viewer: model.viewer, findOpen: false, partTestID: (part: string) => `log-${part}`,
                    inputFocused, onCopy: () => {}, onSave: () => {}, navigation: model.navigation }),
                React.createElement(NativeLogLines, { testID: 'log-lines', lines: model.viewer.lines, getLineRanges: model.viewer.getLineRanges,
                    revealedLine: model.viewer.viewState?.revealedLine ?? null, navigation: model.navigation }));
        }
        const screen = await renderScreen(React.createElement(Surface, { text: 'one\ntwo\nthree' }));
        try {
            await vi.waitFor(async () => { await flushHookEffects(); expect(screen.findByTestId('log-lines')).not.toBeNull(); });
            expect(screen.findByTestId('log-unseen')).toBeNull();
            // The reader scrolls up: the viewport reports it, and pushed lines keep arriving.
            const scroller = screen.root.findAll(node => typeof node.props.onScroll === 'function')[0]!;
            await act(async () => {
                const scroll = (y: number) => scroller.props.onScroll({ nativeEvent: {
                    contentOffset: { x: 0, y }, layoutMeasurement: { width: 300, height: 100 },
                    contentSize: { width: 300, height: 1000 },
                } });
                scroll(900);
                scroll(0);
            });
            await screen.update(React.createElement(Surface, { text: 'one\ntwo\nthree\nfour\nfive' }));
            await flushHookEffects();
            expect(screen.findByTestId('log-unseen')).not.toBeNull();
            expect(screen.getTextContent()).toContain(t('machineServices.logs.newLines', { count: 2 }));
            await screen.pressByTestIdAsync('log-unseen');
            expect(screen.findByTestId('log-unseen')).toBeNull();
        } finally { await screen.unmount(); }
    });
});
