import { afterEach, describe, expect, it, vi } from 'vitest';
import { PLUGIN_UI_HOST_API_ASSIGNMENT_START_RANGE_V1, PLUGIN_UI_HOST_API_ASSIGNMENT_START_VERSION_V1, PLUGIN_UI_HOST_API_COMPATIBLE_RANGE_V1, PLUGIN_UI_HOST_API_PAGE_OWNED_NEW_SESSION_RANGE_V1, PLUGIN_UI_HOST_API_PAGE_OWNED_NEW_SESSION_VERSION_V1, PLUGIN_UI_HOST_API_VERSION_V1 } from '@happier-dev/protocol/plugins/ui/client';

import { isPluginUiHostMethodSupportedInVersionV1, PLUGIN_UI_HOST_METHODS_V1, PluginUiExecuteActionRequestV1Schema, PluginUiHostApiSurfaceContextV1Schema, PluginUiSelectActionInputResultV1Schema } from '@happier-dev/protocol/plugins/ui/client';
import { getActionSpec } from '@happier-dev/protocol';
import { ReviewStartInputSchema } from '@happier-dev/protocol/reviews/reviewStart';
import {
    type PluginUiHostApiSurfaceContextV1,
    type PluginUiHostApiWireEnvelopeV1,
} from '@happier-dev/protocol/plugins/ui/client';

import {
    PluginUiHostApiClientError,
    createPluginUiHostApiClientFromTransport,
} from './clientTransport.js';
import { isPluginError } from '../errors.js';
import type { PluginReference } from '../identity.js';
import type { ComposerContentHandleV1, SurfaceContext } from './hostApi.js';
import { createSurfaceContextFixture } from './surfaceContext.fixture.js';
import { createPluginActionHandlerNotStartedError } from '@happier-dev/cli-common/plugins/registration/actionHandlerInvocation';

const surface: SurfaceContext = createSurfaceContextFixture();

const defaultVersionMethods = PLUGIN_UI_HOST_METHODS_V1.filter(method =>
    isPluginUiHostMethodSupportedInVersionV1(method, PLUGIN_UI_HOST_API_VERSION_V1));

const identity = { instanceId: 'mount-1', mountNonce: 'nonce-1' } as const;

it('correlates a malformed selector draft before sending a hosted request', async () => {
    let receive: ((message: unknown) => void) | undefined;
    const send = vi.fn((message: PluginUiHostApiWireEnvelopeV1) => {
        if (message.kind === 'negotiate') receive?.({ wireVersion: 1, kind: 'negotiated', identity,
            apiVersion: PLUGIN_UI_HOST_API_VERSION_V1, methods: ['selectActionInput'] });
    });
    const api = await createPluginUiHostApiClientFromTransport({
        identity,
        createRequestId: () => 'selection-refusal',
        transport: {
            send,
            subscribe(listener) { receive = listener; return { dispose() {} }; },
        },
    });
    send.mockClear();

    // @ts-expect-error A plugin running unchecked JavaScript can supply an array.
    await expect(api.selectActionInput({ hostAction: { action: 'session.spawn_new', projection: 'serverStartDraft' }, draft: [] }))
        .rejects.toMatchObject({ code: 'invalid_payload', details: { field: 'draft', requestId: 'selection-refusal' } });
    expect(send).not.toHaveBeenCalled();
});

describe('Host API negotiation admission', () => {
    it('retains an explicitly requested base generation and refuses a silent default downgrade', async () => {
        const create = (apiRange?: string) => {
            let receive: ((message: unknown) => void) | undefined;
            return createPluginUiHostApiClientFromTransport({ identity, ...(apiRange ? { apiRange } : {}), transport: {
                subscribe(listener) { receive = listener; return { dispose() {} }; },
                send(message) {
                    if (message.kind === 'negotiate') receive?.({ wireVersion: 1, identity, kind: 'negotiated',
                        apiVersion: '1.0.0', methods: ['context'] });
                },
            } });
        };
        const base = await create('^1.0.0');
        expect(base.version().apiVersion).toBe('1.0.0');
        await expect(base.actionControl({ action: 'projects.compute.exec', presentation: { title: 'Run' } },
            { prepare: () => ({ input: null }), onSettled() {} })).rejects.toMatchObject({ code: 'unsupported_method' });
        await expect(create()).rejects.toMatchObject({ code: 'incompatible_api_version' });
    });

    it('keeps question-page methods out of the installed client', async () => {
        let receive: ((message: unknown) => void) | undefined;
        const api = await createPluginUiHostApiClientFromTransport({ identity, transport: {
            subscribe(listener) { receive = listener; return { dispose() {} }; },
            send(message) {
                if (message.kind === 'negotiate') receive?.({ wireVersion: 1, identity, kind: 'negotiated',
                    apiVersion: PLUGIN_UI_HOST_API_VERSION_V1, methods: ['context', 'proposeAnswer'] });
            },
        } });
        expect(api.version().methods).toEqual(['context']);
    });

    it('settles a malformed addressed negotiation instead of waiting for an absent version', async () => {
        let receive: ((message: unknown) => void) | undefined;
        await expect(createPluginUiHostApiClientFromTransport({ identity, negotiationTimeoutMs: 25, transport: {
            subscribe(listener) { receive = listener; return { dispose() {} }; },
            send(message) {
                if (message.kind === 'negotiate') receive?.({ wireVersion: 1, identity, kind: 'negotiated',
                    apiVersion: '1.1.0', methods: ['context', 'future-unknown-method'] });
            },
        } })).rejects.toMatchObject({ code: 'invalid_negotiation' });
    });
});

const FIELD_HEAD = { title: 'Fix #7', detail: 'Becomes your work', placeholder: 'What should be done?',
    brand: { pluginId: 'happier.scm.forge.github' }, attachmentKey: 'issue-7' } as const;
it.each<{ apiVersion: string; pageOwned?: true | typeof FIELD_HEAD; fields: object }>([
    { apiVersion: PLUGIN_UI_HOST_API_PAGE_OWNED_NEW_SESSION_VERSION_V1, fields: { pageOwned: true, taskComposer: 'instructions' } },
    { apiVersion: PLUGIN_UI_HOST_API_PAGE_OWNED_NEW_SESSION_VERSION_V1, pageOwned: FIELD_HEAD,
        fields: { pageOwned: FIELD_HEAD, taskComposer: 'instructions' } },
    { apiVersion: '1.13.0', fields: {} },
])('opens the draft with the fields Host API $apiVersion supports', async ({ apiVersion, fields, pageOwned = true }) => {
    let receive: ((message: unknown) => void) | undefined;
    const sent: PluginUiHostApiWireEnvelopeV1[] = [];
    const api = await createPluginUiHostApiClientFromTransport({
        identity, apiRange: PLUGIN_UI_HOST_API_PAGE_OWNED_NEW_SESSION_RANGE_V1,
        transport: {
            subscribe(listener) { receive = listener; return { dispose() {} }; },
            send(message) {
                sent.push(message);
                if (message.kind === 'negotiate') {
                    receive?.({ wireVersion: 1, kind: 'negotiated', identity, apiVersion, methods: ['openNewSession'] });
                } else if (message.kind === 'request') {
                    receive?.({ wireVersion: 1, kind: 'result', identity, requestId: message.requestId, method: message.method, result: null });
                }
            },
        },
    });
    await expect(api.openNewSession({ prompt: 'Check the cache', taskComposer: 'instructions', pageOwned })).resolves.toBeUndefined();
    expect(sent[1]).toMatchObject({ kind: 'request', method: 'openNewSession' });
    const request = sent[1];
    expect(request?.kind === 'request' && request.payload).toEqual({ prompt: 'Check the cache', ...fields });
});

it.each([
    { apiVersion: '1.17.0', apiRange: '1.17.0 || 1.13.0' },
    { apiVersion: PLUGIN_UI_HOST_API_PAGE_OWNED_NEW_SESSION_VERSION_V1, apiRange: PLUGIN_UI_HOST_API_PAGE_OWNED_NEW_SESSION_RANGE_V1 },
    { apiVersion: '1.13.0', apiRange: '1.17.0 || 1.13.0' },
])('opens ordinary Composer with the Studio record only on a supporting host ($apiVersion)', async ({ apiVersion, apiRange }) => {
    let receive: ((message: unknown) => void) | undefined;
    const draft = { prompt: 'Build this Design', record: { kind: 'happier.design/design-build', id: 'work' } };
    const opened: unknown[] = [];
    const api = await createPluginUiHostApiClientFromTransport({
        identity, apiRange,
        transport: {
            subscribe(listener) { receive = listener; return { dispose() {} }; },
            send(message) {
                if (message.kind === 'negotiate') receive?.({ wireVersion: 1, kind: 'negotiated', identity, apiVersion, methods: ['openNewSession'] });
                else if (message.kind === 'request') {
                    const { payload } = message;
                    opened.push(payload);
                    receive?.({ wireVersion: 1, kind: 'result', identity, requestId: message.requestId, method: message.method, result: null });
                }
            },
        },
    });
    await expect(api.openNewSession(draft)).resolves.toBeUndefined();
    const expected = apiVersion === '1.17.0' ? draft : { prompt: draft.prompt };
    expect(opened).toEqual([expected]);
    expect(Object.keys(opened[0] as object).sort()).toEqual(Object.keys(expected).sort());
});

describe('host Action refusal evidence', () => {
    it('restores the authored cause beside details and remediation from a host refusal', async () => {
        let receive: ((message: unknown) => void) | undefined;
        const failure = { name: 'PluginError' as const, code: 'credential_scope_denied',
            details: { requestId: 'authored-request', itemId: 'review-7' },
            failureCause: { phase: 'execution_authorization', errorClass: 'Error', errorCode: null, httpStatus: null },
            remediation: { kind: 'openSettings', path: '/settings/accounts' } } as const;
        const api = await createPluginUiHostApiClientFromTransport({ identity, transport: {
            subscribe(listener) { receive = listener; return { dispose() {} }; },
            send(message) {
                if (message.kind === 'negotiate') receive?.({ wireVersion: 1, kind: 'negotiated', identity,
                    apiVersion: PLUGIN_UI_HOST_API_VERSION_V1, methods: ['executeAction'] });
                if (message.kind === 'request') receive?.({ wireVersion: 1, kind: 'error', identity,
                    requestId: message.requestId, method: message.method, error: failure });
            },
        } });
        await expect(api.executeAction('discussion.read', { discussionId: 'discussion-1', throughSeq: 0 }))
            .rejects.toMatchObject({ code: failure.code, data: failure });
    });

    it.each([true, false])('preserves canonical pre-dispatch evidence without inferring from code (marked=%s)', async marked => {
        let receive: ((message: unknown) => void) | undefined;
        const failure = marked
            ? createPluginActionHandlerNotStartedError({ code: 'permission_denied' })
            : new Error('permission_denied');
        const api = await createPluginUiHostApiClientFromTransport({ identity, transport: {
            subscribe(listener) { receive = listener; return { dispose() {} }; },
            send(message) {
                if (message.kind === 'negotiate') receive?.({ wireVersion: 1, kind: 'negotiated', identity,
                    apiVersion: PLUGIN_UI_HOST_API_VERSION_V1, methods: ['executeAction'] });
                if (message.kind === 'request') receive?.({ wireVersion: 1, kind: 'error', identity,
                    requestId: message.requestId, method: message.method, error: { name: 'PluginError',
                        code: 'permission_denied', ...(failure instanceof Error && 'actionHandlerInvocation' in failure
                            ? { actionHandlerInvocation: failure.actionHandlerInvocation } : {}) } });
            },
        } });
        const result = api.executeAction('discussion.read', { discussionId: 'discussion-1', throughSeq: 0 });
        if (marked) await expect(result).rejects.toMatchObject({
            code: 'permission_denied', data: { actionHandlerInvocation: 'notStarted' }, actionHandlerInvocation: 'notStarted',
        });
        else {
            let thrown: unknown;
            try { await result; } catch (error) { thrown = error; }
            expect(thrown).toMatchObject({ code: 'permission_denied' });
            expect(thrown).not.toHaveProperty('actionHandlerInvocation');
        }
    });
});

describe('qualified Machine display name', () => {
    it('negotiates the exact read and validates disclosure', async () => {
        let receive: ((message: unknown) => void) | undefined;
        const requests: PluginUiHostApiWireEnvelopeV1[] = [];
        let result: unknown = { status: 'ready', displayName: 'Studio' };
        const api = await createPluginUiHostApiClientFromTransport({ identity, transport: {
            subscribe(listener) { receive = listener; return { dispose() {} }; },
            send(message) {
                if (message.kind === 'negotiate') receive?.({ wireVersion: 1, kind: 'negotiated', identity,
                    apiVersion: PLUGIN_UI_HOST_API_VERSION_V1, methods: defaultVersionMethods });
                if (message.kind === 'request') { requests.push(message); receive?.({ wireVersion: 1, kind: 'result', identity,
                    requestId: message.requestId, method: message.method, result }); }
            },
        } });
        const request = { serverId: 'home-a', machineId: 'machine-1' };
        await expect(api.readMachineDisplayName(request)).resolves.toEqual(result);
        expect(requests).toEqual([expect.objectContaining({ method: 'readMachineDisplayName', payload: request })]);
        result = { status: 'unavailable' };
        await expect(api.readMachineDisplayName(request)).resolves.toEqual(result);
        result = { status: 'ready', displayName: 'Studio', metadata: { homeDir: '/private' } };
        await expect(api.readMachineDisplayName(request)).rejects.toMatchObject({ code: 'invalid_payload' });
        await expect(api.readMachineDisplayName({ ...request, accountId: 'forged' } as never))
            .rejects.toMatchObject({ code: 'invalid_payload' });
        expect(requests).toHaveLength(3);
        const cancelled = new AbortController(); cancelled.abort();
        await expect(api.readMachineDisplayName(request, { signal: cancelled.signal })).rejects.toMatchObject({ code: 'aborted' });
    });
    it('refuses an older host that does not advertise the Machine read', async () => {
        let receive: ((message: unknown) => void) | undefined;
        const requests: PluginUiHostApiWireEnvelopeV1[] = [];
        const api = await createPluginUiHostApiClientFromTransport({ identity, transport: {
            subscribe(listener) { receive = listener; return { dispose() {} }; },
            send(message) {
                if (message.kind === 'negotiate') receive?.({ wireVersion: 1, kind: 'negotiated', identity,
                    apiVersion: PLUGIN_UI_HOST_API_VERSION_V1, methods: ['context'] });
                if (message.kind === 'request') requests.push(message);
            },
        } });
        await expect(api.readMachineDisplayName({ serverId: 'home', machineId: 'machine' }))
            .rejects.toMatchObject({ code: 'unsupported_method' });
        expect(requests).toEqual([]);
    });
});

describe('assignment start handoff', () => {
    it.each([true, false])('opens without a payload only when advertised (advertised=%s)', async advertised => {
        let receive: ((message: unknown) => void) | undefined;
        const requests: PluginUiHostApiWireEnvelopeV1[] = [];
        const api = await createPluginUiHostApiClientFromTransport({ identity, apiRange: PLUGIN_UI_HOST_API_ASSIGNMENT_START_RANGE_V1, transport: {
            subscribe(listener) { receive = listener; return { dispose() {} }; },
            send(message) {
                if (message.kind === 'negotiate') receive?.({ wireVersion: 1, kind: 'negotiated', identity,
                    apiVersion: advertised ? PLUGIN_UI_HOST_API_ASSIGNMENT_START_VERSION_V1 : '1.13.0', methods: advertised ? ['openAssignmentStart'] : ['context'] });
                if (message.kind === 'request') {
                    requests.push(message);
                    receive?.({ wireVersion: 1, kind: 'result', identity,
                        requestId: message.requestId, method: message.method, result: null });
                }
            },
        } });
        if (advertised) {
            if (!api.openAssignmentStart) throw new Error('Expected the advertised method');
            await expect(api.openAssignmentStart()).resolves.toBeUndefined();
            expect(requests).toEqual([expect.objectContaining({ method: 'openAssignmentStart' })]);
            expect(requests[0]).not.toHaveProperty('payload');
        } else {
            expect(api.openAssignmentStart).toBeUndefined();
            expect(requests).toEqual([]);
        }
    });
});

describe('managed Machine configuration handoff', () => {
    it.each([true, false])('requires advertised support and carries only the provisioner (advertised=%s)', async advertised => {
        let receive: ((message: unknown) => void) | undefined;
        const requests: PluginUiHostApiWireEnvelopeV1[] = [];
        const api = await createPluginUiHostApiClientFromTransport({ identity, transport: {
            subscribe(listener) { receive = listener; return { dispose() {} }; },
            send(message) {
                if (message.kind === 'negotiate') receive?.({ wireVersion: 1, kind: 'negotiated', identity,
                    apiVersion: PLUGIN_UI_HOST_API_VERSION_V1, methods: advertised ? ['openManagedMachineConfiguration'] : ['context'] });
                if (message.kind === 'request') {
                    requests.push(message);
                    receive?.({ wireVersion: 1, kind: 'result', identity,
                        requestId: message.requestId, method: message.method, result: null });
                }
            },
        } });
        const request = { provisioner: { pluginId: 'com.acme.compute', localId: 'sandbox' } };
        if (advertised) {
            await expect(api.openManagedMachineConfiguration(request)).resolves.toBeUndefined();
            expect(requests).toEqual([expect.objectContaining({ method: 'openManagedMachineConfiguration', payload: request })]);
            const spoofed = { ...request, serverId: 'other-home', machineId: 'other-controller', href: '/arbitrary' };
            await expect(api.openManagedMachineConfiguration(spoofed)).rejects.toMatchObject({ code: 'invalid_payload' });
            expect(requests).toHaveLength(1);
        } else {
            await expect(api.openManagedMachineConfiguration(request)).rejects.toMatchObject({ code: 'unsupported_method' });
            expect(requests).toEqual([]);
        }
    });
});

describe('exact Session Action addressing', () => {
    it('preserves a caller request identity for exact operation observation', async () => {
        let receive: ((message: unknown) => void) | undefined;
        const sent: PluginUiHostApiWireEnvelopeV1[] = [];
        const api = await createPluginUiHostApiClientFromTransport({ identity, transport: {
            subscribe(listener) { receive = listener; return { dispose() {} }; },
            send(message) {
                if (message.kind === 'negotiate') receive?.({ wireVersion: 1, kind: 'negotiated', identity,
                    apiVersion: PLUGIN_UI_HOST_API_VERSION_V1, methods: ['executeAction', 'openNewSession'] });
                if (message.kind === 'request') { sent.push(message); receive?.({ wireVersion: 1, kind: 'result', identity,
                    requestId: message.requestId, method: message.method, result: null }); }
            },
        } });
        await api.executeAction('plugins.reload', { pluginId: 'com.acme.fixture' }, { requestId: 'exact-operation-request' });
        expect(sent).toEqual([expect.objectContaining({ requestId: 'exact-operation-request' })]);
        await expect(api.executeAction('plugins.reload', { pluginId: 'com.acme.fixture' }, { requestId: '' }))
            .rejects.toMatchObject({ code: 'invalid_request_id' });
        await api.openNewSession({}, { requestId: 'exact-authoring-request' });
        expect(sent.at(-1)).toMatchObject({ method: 'openNewSession', requestId: 'exact-authoring-request' });
    });

    it('serializes the reviewed address separately from strict Action input on the hosted wire', async () => {
        let receive: ((message: unknown) => void) | undefined;
        const sent: PluginUiHostApiWireEnvelopeV1[] = [];
        const api = await createPluginUiHostApiClientFromTransport({ identity, transport: {
            subscribe(listener) { receive = listener; return { dispose() {} }; },
            send(message) {
                if (message.kind === 'negotiate') receive?.({ wireVersion: 1, kind: 'negotiated', identity,
                    apiVersion: PLUGIN_UI_HOST_API_VERSION_V1, methods: defaultVersionMethods });
                if (message.kind === 'request') { sent.push(message); receive?.({ wireVersion: 1, kind: 'result', identity,
                    requestId: message.requestId, method: message.method, result: { status: 'accepted' } }); }
            },
        } });
        const input = { sessionId: 'reviewed', message: 'Repair', idempotencyKey: 'reviewed-message' };
        const sessionAddress = { serverId: 'reviewed-home', sessionId: 'reviewed' };
        await api.executeAction('session.message.send', input, { sessionAddress });
        expect(sent).toEqual([expect.objectContaining({ method: 'executeAction', payload: {
            action: 'session.message.send', input, sessionAddress,
        } })]);
    });
});

describe('host-owned contributed file download', () => {
    it('transports strict Action input without author destination authority and validates settlement', async () => {
        let receive: ((message: unknown) => void) | undefined;
        const sent: PluginUiHostApiWireEnvelopeV1[] = [];
        let result: unknown = { success: false, status: 'unknown', error: 'Acknowledgement unavailable', errorCode: 'indeterminate' };
        const api = await createPluginUiHostApiClientFromTransport({ identity, transport: {
            subscribe(listener) { receive = listener; return { dispose() {} }; },
            send(message) {
                if (message.kind === 'negotiate') receive?.({ wireVersion: 1, kind: 'negotiated', identity,
                    apiVersion: PLUGIN_UI_HOST_API_VERSION_V1, methods: defaultVersionMethods });
                if (message.kind === 'request') { sent.push(message); receive?.({ wireVersion: 1, kind: 'result', identity,
                    requestId: message.requestId, method: message.method, result }); }
            },
        } });
        const request = { action: { pluginId: 'com.acme.source', localId: 'download' }, input: { artifactId: 'original' } };
        await expect(api.downloadFile(request)).resolves.toEqual(result);
        expect(sent).toEqual([expect.objectContaining({ method: 'downloadFile', payload: request })]);
        await expect(api.downloadFile({ ...request, destination: { path: '/tmp/other' } } as never)).rejects.toMatchObject({ code: 'invalid_payload' });
        await expect(api.downloadFile({ ...request, input: { destination: { destinationId: 'forged' } } })).rejects.toMatchObject({ code: 'invalid_payload' });
        expect(sent).toHaveLength(1);
        result = { success: true, status: 'completed', url: 'https://not-a-receipt.test' };
        await expect(api.downloadFile(request)).rejects.toMatchObject({ code: 'invalid_payload' });
        const cancellation = new AbortController(); cancellation.abort();
        await expect(api.downloadFile(request, { signal: cancellation.signal })).rejects.toMatchObject({ code: 'aborted' });
        expect(sent).toHaveLength(2);
    });
});

describe('exact Session input reveal', () => {
    it.each([true, false])('uses negotiated exact-input navigation and refuses unsupported or author routing authority: %s', async supported => {
        let receive: ((message: unknown) => void) | undefined;
        const requests: PluginUiHostApiWireEnvelopeV1[] = [];
        const api = await createPluginUiHostApiClientFromTransport({ identity, transport: {
            subscribe(listener) { receive = listener; return { dispose() {} }; },
            send(message) {
                if (message.kind === 'negotiate') receive?.({ wireVersion: 1, kind: 'negotiated', identity,
                    apiVersion: PLUGIN_UI_HOST_API_VERSION_V1, methods: supported ? defaultVersionMethods : ['context'] });
                if (message.kind === 'request') { requests.push(message); receive?.({ wireVersion: 1,
                    kind: 'result', identity, requestId: message.requestId, method: message.method, result: null }); }
            },
        } });
        const input = { sessionId: 'exact-session', localId: '  opaque/local:input  ' };
        if (!supported) {
            await expect(api.revealSessionInput(input)).rejects.toMatchObject({ code: 'unsupported_method' });
            expect(requests).toEqual([]);
            return;
        }
        await expect(api.revealSessionInput(input)).resolves.toBeUndefined();
        expect(requests).toEqual([expect.objectContaining({ method: 'revealSessionInput', payload: input })]);
        await expect(api.revealSessionInput({ ...input, serverId: 'author-home' } as never)).rejects.toMatchObject({ code: 'invalid_payload' });
        await expect(api.revealSessionInput({ ...input, localId: ' ' })).rejects.toMatchObject({ code: 'invalid_payload' });
        const cancelled = new AbortController(); cancelled.abort();
        await expect(api.revealSessionInput(input, { signal: cancelled.signal })).rejects.toMatchObject({ code: 'aborted' });
        expect(requests).toHaveLength(1);
    });
});

describe('Side Chat presentation', () => {
    it.each([true, false])('opens the exact Session only when the host advertises Side Chat (%s)', async supported => {
        let receive: ((message: unknown) => void) | undefined;
        const requests: PluginUiHostApiWireEnvelopeV1[] = [];
        const apiVersion = supported ? PLUGIN_UI_HOST_API_VERSION_V1 : '1.4.0';
        const api = await createPluginUiHostApiClientFromTransport({ identity, apiRange: apiVersion, transport: {
            subscribe(listener) { receive = listener; return { dispose() {} }; },
            send(message) {
                if (message.kind === 'negotiate') receive?.({ wireVersion: 1, kind: 'negotiated', identity,
                    apiVersion, methods: supported ? ['openSideChat'] : ['openNewSession'] });
                if (message.kind === 'request') {
                    requests.push(message);
                    receive?.({ wireVersion: 1, kind: 'result', identity, requestId: message.requestId,
                        method: message.method, result: null });
                }
            },
        } });
        const target = { kind: 'existing', serverId: 'home', sessionId: 'session' } as const;
        if (!supported) {
            await expect(api.openSideChat(target)).rejects.toMatchObject({ code: 'unsupported_method' });
            expect(requests).toEqual([]);
            return;
        }
        await expect(api.openSideChat(target)).resolves.toBeUndefined();
        await expect(api.openSideChat({ ...target, sessionId: '' })).rejects.toMatchObject({ code: 'invalid_payload' });
        const seed = { kind: 'seed', seed: { prompt: 'Refine this Work' },
            record: { kind: 'design-work', id: 'chosen-work' } } as const;
        await expect(api.openSideChat(seed)).resolves.toBeUndefined();
        expect(requests).toEqual([target, seed].map(payload => expect.objectContaining({ method: 'openSideChat', payload })));
    });
});

describe('Automation Event authoring navigation', () => {
    it.each([[true, true], [true, false], [false, true], [false, false]])('opens a complete or partial editor seed without executing setup and rejects unknown routing fields: %s/%s', async (knownAccount, knownMachine) => {
        let receive: ((message: unknown) => void) | undefined;
        const requests: PluginUiHostApiWireEnvelopeV1[] = [];
        const api = await createPluginUiHostApiClientFromTransport({ identity, transport: {
            subscribe(listener) { receive = listener; return { dispose() {} }; },
            send(message) {
                if (message.kind === 'negotiate') receive?.({ wireVersion: 1, kind: 'negotiated', identity,
                    apiVersion: PLUGIN_UI_HOST_API_VERSION_V1, methods: defaultVersionMethods });
                if (message.kind === 'request') {
                    requests.push(message);
                    receive?.({ wireVersion: 1, kind: 'result', identity, requestId: message.requestId,
                        method: message.method, result: null });
                }
            },
        } });
        const seed = { eventRef: { pluginId: 'com.acme.source', localId: 'deployment-review' },
            ...(knownMachine ? { monitoringMachineId: 'machine-1' } : {}), ...(knownAccount ? { connectedAccount: {
                service: { pluginId: 'com.acme.source', localId: 'account' }, accountId: 'account-1',
            } } : {}), setupInput: { repository: 'acme/widgets' } };
        await expect(api.openAutomationEvent(seed)).resolves.toBeUndefined();
        expect(requests).toEqual([expect.objectContaining({ method: 'openAutomationEvent', payload: seed })]);
        await expect(api.openAutomationEvent({ ...seed, href: '/elsewhere' } as never))
            .rejects.toMatchObject({ code: 'invalid_payload' });
        expect(requests).toHaveLength(1);
    });
});

describe('linked Session activity over the hosted transport', () => {
    it('sends explicit activity demand on Session reads and watches without changing default requests', async () => {
        let receive: ((message: unknown) => void) | undefined;
        const payloads: unknown[] = [];
        const api = await createPluginUiHostApiClientFromTransport({ identity, transport: {
            subscribe(listener) { receive = listener; return { dispose() {} }; },
            send(message) {
                if (message.kind === 'negotiate') receive?.({ wireVersion: 1, kind: 'negotiated', identity,
                    apiVersion: PLUGIN_UI_HOST_API_VERSION_V1, methods: ['readSession', 'watchSession'] });
                if (message.kind === 'request' || message.kind === 'subscribe') {
                    payloads.push(message.payload);
                    receive?.({ wireVersion: 1, kind: 'result', identity, requestId: message.requestId,
                        method: message.method, result: null });
                }
            },
        } });
        await api.readSession('linked', { includeActivity: false });
        const watch = await api.watchSession('linked', () => {}, { includeActivity: false });
        await api.readSession('linked');
        expect(payloads).toEqual([
            { sessionId: 'linked', includeActivity: false },
            { sessionId: 'linked', includeActivity: false },
            { sessionId: 'linked' },
        ]);
        watch.dispose();
    });

    it('returns only a chosen exact Session address from the no-invoke native picker', async () => {
        let receive: ((message: unknown) => void) | undefined;
        const methods: string[] = [];
        const api = await createPluginUiHostApiClientFromTransport({ identity, transport: {
            subscribe(listener) { receive = listener; return { dispose() {} }; },
            send(message) {
                if (message.kind === 'negotiate') receive?.({ wireVersion: 1, kind: 'negotiated', identity,
                    apiVersion: PLUGIN_UI_HOST_API_VERSION_V1, methods: ['selectActionInput'] });
                if (message.kind === 'request') {
                    methods.push(message.method);
                    expect(message.payload).toEqual({ hostAction: { action: 'session.transcript.get', projection: 'sessionAddress' } });
                    receive?.({ wireVersion: 1, kind: 'result', identity, requestId: message.requestId,
                        method: message.method, result: { kind: 'sessionAddress', session: { serverId: 'home', sessionId: 'chosen' } } });
                }
            },
        } });
        expect(await api.selectActionInput({ hostAction: { action: 'session.transcript.get', projection: 'sessionAddress' } }))
            .toEqual({ kind: 'sessionAddress', session: { serverId: 'home', sessionId: 'chosen' } });
        expect(methods).toEqual(['selectActionInput']);
    });
    it('carries activity and unread and rejects an unrecognized nested disclosure', async () => {
        let receive: ((message: unknown) => void) | undefined;
        let extra: Record<string, unknown> = {};
        const api = await createPluginUiHostApiClientFromTransport({ identity, transport: {
            subscribe(listener) { receive = listener; return { dispose() {} }; },
            send(message) {
                if (message.kind === 'negotiate') receive?.({ wireVersion: 1, kind: 'negotiated', identity,
                    apiVersion: PLUGIN_UI_HOST_API_VERSION_V1, methods: ['readSession'],  });
                if (message.kind === 'request') receive?.({ wireVersion: 1, kind: 'result', identity,
                    requestId: message.requestId, method: message.method, result: {
                        sessionId: 'linked', lifecycle: 'active', runtime: 'idle', operational: 'none',
                        workStatus: { state: 'ready', bucket: 'idle', tone: 'neutral', attentionType: null, word: 'Ready' }, pendingPermissions: [],
                        hasUnreadMessages: true, latestActivity: { kind: 'ready', text: 'Shared final', createdAt: 4000, ...extra },
                    } });
            },
        } });
        await expect(api.readSession('linked')).resolves.toMatchObject({ hasUnreadMessages: true,
            latestActivity: { kind: 'ready', text: 'Shared final', createdAt: 4000 } });
        extra = { privateTool: 'must not pass the strict consumer' };
        await expect(api.readSession('linked')).rejects.toMatchObject({ code: 'invalid_payload' });
    });
});

describe('caller-owned Action admission over the hosted transport', () => {
    it.each([true, false, 'invalid'] as const)('settles the strict host admission result: %s', async (answer) => {
        let receive: ((message: unknown) => void) | undefined;
        const api = await createPluginUiHostApiClientFromTransport({ identity, transport: {
            subscribe(listener) { receive = listener; return { dispose() {} }; },
            send(message) {
                if (message.kind === 'negotiate') receive?.({ wireVersion: 1, kind: 'negotiated', identity,
                    apiVersion: PLUGIN_UI_HOST_API_VERSION_V1, methods: ['admitAction'],  });
                if (message.kind === 'request') {
                    expect(PluginUiExecuteActionRequestV1Schema.parse(message.payload)).toEqual({ action: 'save', input: { id: 'view-a' } });
                    receive?.({ wireVersion: 1, kind: 'result', identity, requestId: message.requestId, method: message.method,
                        result: answer === 'invalid' ? { admitted: true, grant: 'unexpected' } : { admitted: answer } });
                }
            },
        } });
        const result = api.admitAction('save', { id: 'view-a' });
        if (answer === 'invalid') await expect(result).rejects.toMatchObject({ code: 'invalid_payload' });
        else await expect(result).resolves.toBe(answer);
    });
});

const preparedOperation = {
    // Grammar-valid local id: the Protocol contribution-id grammar admits
    // lower-case alphanumerics with `-`/`/` separators, not dots.
    point: { pointId: 'sources', protocol: { id: 'sources', version: 1 } },
    contributor: {
        pluginId: 'happier.scm.github',
        contributionId: 'github',
        occurrenceId: 'github-occurrence-1',
        sourceCustody: { kind: 'development' as const, registeredRootId: 'github-root' },
    },
    role: 'prepareReviewWorkspace',
    action: { pluginId: 'happier.scm.github', localId: 'prepare-review-workspace' },
} as const;

const preparedSelection = {
    kind: 'submitted' as const,
    action: preparedOperation.action,
    input: { repository: 'happier-dev/happier' },
    selection: {
        target: {
            pluginId: 'com.acme.fixture',
            sourceCustody: { kind: 'development' as const, registeredRootId: 'fixture-root' },
        },
        point: preparedOperation.point,
        contributor: {
            pluginId: preparedOperation.contributor.pluginId,
            contributionId: preparedOperation.contributor.contributionId,
            sourceCustody: { kind: 'development' as const, registeredRootId: 'github-root' },
        },
    },
    connectedAccount: { kind: 'none' as const },
    presentation: {
        connectedAccountLabel: null,
        machineDisplayName: 'Development Mac',
    },
};

describe('plugin UI domain client transport adapter', () => {
    it.each([false, true])('sends the selected Machine as Action receiver metadata (with Project: %s)', async withProject => {
        let receive: ((message: unknown) => void) | undefined;
        let sent: unknown;
        const project = { machineId: 'picked-machine', directory: '/project', workspaceRefId: 'project-ref' };
        const target = { kind: 'machine' as const, machineId: project.machineId, ...(withProject ? { project } : {}) };
        const api = await createPluginUiHostApiClientFromTransport({ identity, transport: {
            subscribe(listener) { receive = listener; return { dispose() {} }; },
            send(message) {
                if (message.kind === 'negotiate') receive?.({ wireVersion: 1, kind: 'negotiated', identity,
                    apiVersion: PLUGIN_UI_HOST_API_VERSION_V1, methods: ['executeAction'] });
                if (message.kind !== 'request') return;
                sent = message.payload;
                receive?.({ wireVersion: 1, kind: 'result', identity, requestId: message.requestId,
                    method: message.method, result: { admitted: true } });
            },
        } });
        const options = { signal: new AbortController().signal, externalActionTarget: target };
        await api.executeAction('start-panel', { brief: 'New hero' }, options);
        expect(sent).toEqual({ action: 'start-panel', input: { brief: 'New hero' }, externalActionTarget: target });
    });

    it('keeps Discussion producer, principal, Home and cutoff authority outside external Action input', async () => {
        let receive: ((message: unknown) => void) | undefined;
        const api = await createPluginUiHostApiClientFromTransport({ identity, transport: {
            subscribe(listener) { receive = listener; return { dispose() {} }; },
            send(message) {
                if (message.kind === 'negotiate') receive?.({ wireVersion: 1, kind: 'negotiated', identity,
                    apiVersion: PLUGIN_UI_HOST_API_VERSION_V1, methods: ['executeAction'],  });
                if (message.kind !== 'request') return;
                const request = PluginUiExecuteActionRequestV1Schema.parse(message.payload);
                const action = request.action;
                if (action !== 'discussion.post' && action !== 'discussion.read') throw new Error('Unexpected Action');
                const parsed = getActionSpec(action).inputSchema.safeParse(request.input);
                expect(parsed.success).toBe(false);
                receive?.({ wireVersion: 1, kind: 'error', identity, requestId: message.requestId,
                    method: message.method, error: { name: 'PluginError', code: 'invalid_payload', message: 'Invalid Action input' } });
            },
        } });
        const post = { discussionId: 'discussion-1', localId: 'post-1',
            content: { v: 1 as const, parts: [{ t: 'text' as const, text: 'Hello' }] } };
        expect(getActionSpec('discussion.post').inputSchema.safeParse(post).success).toBe(true);
        for (const authority of [
            { producerV1: { kind: 'session', sessionId: 'forged' } },
            { accountId: 'another-person' },
            { serverId: 'another-home' },
            { discussionAddressing: { throughSeq: 999, participantSessionId: 'forged' } },
        ]) await expect(api.executeAction('discussion.post', { ...post, ...authority }))
            .rejects.toMatchObject({ code: 'invalid_payload' });
        const read = { discussionId: 'discussion-1', throughSeq: 999,
            discussionAddressing: { throughSeq: 999, participantSessionId: 'forged' } };
        await expect(api.executeAction('discussion.read', read))
            .rejects.toMatchObject({ code: 'invalid_payload' });
    });

    it('preserves host read identities over the hosted bridge and refuses unadmitted methods', async () => {
        let receive: ((message: unknown) => void) | undefined;
        const reference = { hostRead: 'usage.query' as const, input: { queries: [] } };
        const api = await createPluginUiHostApiClientFromTransport({ identity, transport: {
            subscribe(listener) { receive = listener; return { dispose() {} }; },
            send(message) {
                if (message.kind === 'negotiate') receive?.({ wireVersion: 1, kind: 'negotiated', identity,
                    apiVersion: PLUGIN_UI_HOST_API_VERSION_V1, methods: ['readResource'],  });
                if (message.kind === 'request') receive?.({ wireVersion: 1, kind: 'result', identity,
                    requestId: message.requestId, method: message.method,
                    result: JSON.stringify(message.payload) === JSON.stringify({ resource: reference })
                        ? { contentType: 'application/json', digest: `sha256:${'a'.repeat(64)}`, bytesBase64: 'Nw==' }
                        : { code: 'denied', diagnostics: [] } });
            },
        } });
        await expect(api.readResource(reference)).resolves.toMatchObject({ bytes: new Uint8Array([55]) });
        await expect(api.watchResource(reference, () => {})).rejects.toMatchObject({ code: 'unsupported_method' });
    });
    it('carries declared-area operations without accepting author-chosen host scope', async () => {
        let receive: ((message: unknown) => void) | undefined;
        const sent: PluginUiHostApiWireEnvelopeV1[] = [];
        const api = await createPluginUiHostApiClientFromTransport({
            authorPlugin: { id: 'com.acme.fixture', version: '1.0.0' }, identity, createRequestId: () => 'area-request',
            transport: {
                subscribe(listener) { receive = listener; return { dispose() {} }; },
                send(message) {
                    sent.push(message);
                    if (message.kind === 'negotiate') receive?.({ wireVersion: 1, kind: 'negotiated', identity,
                        apiVersion: PLUGIN_UI_HOST_API_VERSION_V1, methods: ['widgetArea'],  });
                    else if (message.kind === 'request') receive?.({ wireVersion: 1, kind: 'result', identity,
                        requestId: message.requestId, method: message.method,
                        result: { ok: false, errorCode: 'widget_area_not_declared', error: 'widget_area_not_declared' } });
                },
            },
        });
        const request = { area: 'pinned', context: { filter: 'open' }, operation: { actionId: 'widgets.item.list' as const } };
        await expect(api.widgetArea({ ...request, accountId: 'other' } as never)).rejects.toMatchObject({ code: 'invalid_payload' });
        expect(sent.filter(message => message.kind === 'request')).toHaveLength(0);
        await expect(api.widgetArea(request)).resolves.toMatchObject({ ok: false, errorCode: 'widget_area_not_declared' });
        expect(sent.at(-1)).toMatchObject({ kind: 'request', method: 'widgetArea', payload: request });
    });
    afterEach(() => vi.useRealTimers());
    it('negotiates mounted entity commands and rejects author-supplied host scope', async () => {
        let receive: ((message: unknown) => void) | undefined;
        const api = await createPluginUiHostApiClientFromTransport({ identity, transport: {
            subscribe(listener) { receive = listener; return { dispose() {} }; },
            send(message) {
                if (message.kind === 'negotiate') receive?.({ wireVersion: 1, kind: 'negotiated', identity, apiVersion: PLUGIN_UI_HOST_API_VERSION_V1, methods: ['readEntityDragItem', 'updateEntityDragDrop'],  });
                if (message.kind === 'request') receive?.({ wireVersion: 1, kind: 'result', identity, requestId: message.requestId, method: message.method, result: message.method === 'readEntityDragItem' ? null : { accepted: true } });
            },
        } });
        await expect(api.readEntityDragItem({ kind: 'session' })).resolves.toBeNull();
        await expect(api.updateEntityDragDrop({ kind: 'mountSource', mountId: 'row', sourceId: 'issue', reference: { id: 'x' } })).resolves.toEqual({ accepted: true });
        await expect(api.updateEntityDragDrop({ kind: 'mountSource', mountId: 'row', sourceId: 'issue', reference: { id: 'x' }, scope: { accountId: 'other' } } as never)).rejects.toMatchObject({ code: 'invalid_payload' });
    });

    it('reads a native stored-image reference and refuses unknown input or malformed disclosure', async () => {
        let receive: ((message: unknown) => void) | undefined;
        let reads = 0;
        const requests: unknown[] = [];
        const image = { bytesBase64: 'cG5n', mimeType: 'image/png', width: 100, height: 60 };
        const api = await createPluginUiHostApiClientFromTransport({
            authorPlugin: { id: 'com.acme.fixture', version: '1.0.0' }, identity,
            createRequestId: () => `stored-image-${reads}`,
            // Only the external host transport is replaced; request admission and decoding remain real.
            transport: {
                subscribe(listener) { receive = listener; return { dispose() {} }; },
                send(message) {
                    if (message.kind === 'negotiate') receive?.({ wireVersion: 1, kind: 'negotiated', identity,
                        apiVersion: PLUGIN_UI_HOST_API_VERSION_V1, methods: ['readStoredImage'],  });
                    else if (message.kind === 'request' && message.method === 'readStoredImage') {
                        reads += 1;
                        requests.push(message.payload);
                        receive?.({ wireVersion: 1, kind: 'result', identity, requestId: message.requestId,
                            method: message.method, result: reads === 1 ? image : { ...image, mimeType: 'image/jpeg' } });
                    }
                },
            },
        });
        const ref = { mediaId: 'media-1', mediaKind: 'image' as const, width: 100, height: 60, sizeBytes: 24,
            file: { sessionId: 'session-1', storage: 'daemon' as const,
                path: '.happier/uploads/artifacts/session-1/image.png', sha256: 'a'.repeat(64), mimeType: 'image/png' as const } };
        await expect(api.readStoredImage({ ...ref, path: '/private/image.png' } as never))
            .rejects.toMatchObject({ code: 'invalid_payload' });
        expect(reads).toBe(0);
        await expect(api.readStoredImage(ref)).resolves.toEqual(image);
        expect(requests).toEqual([{ image: ref }]);
        await expect(api.readStoredImage(ref)).rejects.toMatchObject({ code: 'invalid_payload' });
    });

    it.each([
        { serverId: 'home', workspaceId: 'checkout', machineId: 'controller', rootPath: '/repo', kind: undefined },
        { v: 2, kind: 'managed', serverId: 'home', workspaceId: 'checkout', rootPath: '/repo',
            managedId: 'guest', controller: { machineId: 'controller', installationId: 'installation' } },
    ] as const)('forwards openNewSession with a wire-safe Project origin ($kind)', async (workspace) => {
        const origin = { kind: 'project', accountId: 'account-a', page: 'overview', workspace } as const;
        const expectedWorkspace = workspace.kind === undefined
            ? { serverId: 'home', workspaceId: 'checkout', machineId: 'controller', rootPath: '/repo' }
            : workspace;
        const expectedPayload = { prompt: 'Repair CI', origin: { ...origin, workspace: expectedWorkspace } };
        const sent: PluginUiHostApiWireEnvelopeV1[] = [];
        let receive: ((message: unknown) => void) | undefined;
        const controller = new AbortController();
        const api = await createPluginUiHostApiClientFromTransport({
            authorPlugin: { id: 'com.acme.fixture', version: '1.0.0' },
            identity,
            createRequestId: () => 'open-new-session-request',
            transport: {
                subscribe(listener) {
                    receive = listener;
                    return { dispose: () => undefined };
                },
                send(message) {
                    sent.push(message);
                    if (message.kind === 'negotiate') {
                        receive?.({
                            wireVersion: 1,
                            kind: 'negotiated',
                            identity,
                            apiVersion: PLUGIN_UI_HOST_API_VERSION_V1,
                            methods: ['openNewSession'],
                        });
                    } else if (message.kind === 'request' && message.method === 'openNewSession') {
                        receive?.({
                            wireVersion: 1,
                            kind: 'result',
                            identity,
                            requestId: message.requestId,
                            method: message.method,
                            result: null,
                        });
                    }
                },
            },
        });

        await expect(api.openNewSession(
            { prompt: 'Repair CI', origin: { ...origin, layoutId: undefined } },
            { signal: controller.signal },
        )).resolves.toBeUndefined();
        expect(sent).toContainEqual(expect.objectContaining({
            kind: 'request',
            method: 'openNewSession',
        }));
        const request = sent.find(message => message.kind === 'request' && message.method === 'openNewSession');
        const payload = request?.kind === 'request' ? request.payload : undefined;
        expect(payload).toEqual(expectedPayload);
        expect(payload).not.toHaveProperty('origin.layoutId');
        if (workspace.kind === undefined) expect(payload).not.toHaveProperty('origin.workspace.kind');
        await expect(api.openNewSession({ prompt: { text: 'retired' } } as never))
            .rejects.toMatchObject({ code: 'invalid_payload' });
    });

    it('uses the shared exact confirmation decoder used by the direct-native carrier', async () => {
        let receive: ((message: unknown) => void) | undefined;
        const api = await createPluginUiHostApiClientFromTransport({
            authorPlugin: { id: 'com.acme.fixture', version: '1.0.0' },
            identity,
            createRequestId: () => 'confirm-response-request',
            transport: {
                subscribe(listener) { receive = listener; return { dispose: () => undefined }; },
                send(message) {
                    if (message.kind === 'negotiate') receive?.({
                        wireVersion: 1, kind: 'negotiated', identity, apiVersion: PLUGIN_UI_HOST_API_VERSION_V1,
                        methods: ['confirm'],
                    });
                    if (message.kind === 'request' && message.method === 'confirm') receive?.({
                        wireVersion: 1, kind: 'result', identity, requestId: message.requestId,
                        method: message.method, result: { confirmed: true, extra: 'drift' },
                    });
                },
            },
        });

        await expect(api.confirm('Delete the preview?')).rejects.toMatchObject({
            code: 'invalid_payload', message: 'confirm_response_invalid',
        });
    });

    it('terminally carries the exact prepared-workspace selection and rejects incomplete requests', async () => {
        const sent: PluginUiHostApiWireEnvelopeV1[] = [];
        let receive: ((message: unknown) => void) | undefined;
        const api = await createPluginUiHostApiClientFromTransport({
            authorPlugin: { id: 'com.acme.fixture', version: '1.0.0' },
            identity,
            createRequestId: () => 'open-prepared-session-request',
            transport: {
                subscribe(listener) {
                    receive = listener;
                    return { dispose: () => undefined };
                },
                send(message) {
                    sent.push(message);
                    if (message.kind === 'negotiate') {
                        receive?.({
                            wireVersion: 1,
                            kind: 'negotiated',
                            identity,
                            apiVersion: PLUGIN_UI_HOST_API_VERSION_V1,
                            methods: ['openNewSession'],
                        });
                    } else if (message.kind === 'request') {
                        receive?.({
                            wireVersion: 1,
                            kind: 'result',
                            identity,
                            requestId: message.requestId,
                            method: message.method,
                            result: null,
                        });
                    }
                },
            },
        });

        await expect(api.openNewSession({ checkoutIntent: 'preparedReviewWorkspace' }))
            .rejects.toMatchObject({ code: 'invalid_payload' });
        await expect(api.openNewSession(
            { checkoutIntent: 'preparedReviewWorkspace' },
            {
                preparedReviewWorkspace: {
                    operation: preparedOperation,
                    result: preparedSelection,
                },
            },
        )).resolves.toBeUndefined();
        expect(sent).toContainEqual(expect.objectContaining({
            kind: 'request',
            method: 'openNewSession',
            targetedOperation: preparedOperation,
            selectedActionInput: preparedSelection,
            consumeSelectedActionInput: true,
        }));
    });

    it.each([
        { kind: 'app' },
        { kind: 'machine', serverId: 'addressed-home', machineId: 'addressed-machine' },
        { kind: 'project', projectKey: 'logical-project',
            checkout: { id: 'checkout', serverId: 'home', machineId: 'machine', rootPath: '/repo',
                createdAtMs: 1, label: null, lastOpenedAtMs: null },
            repository: { kind: 'github', deployment: 'https://github.com', repository: 'owner/repo' }, branch: 'main' },
    ] satisfies readonly PluginUiHostApiSurfaceContextV1['target'][])(
        'keeps the $kind Protocol surface context assignable to the SDK through direct and watched reads', async (target) => {
        const protocolSurface = PluginUiHostApiSurfaceContextV1Schema.parse(createSurfaceContextFixture({
            mount: {
                kind: 'destination',
                destination: { pluginId: 'com.acme.fixture', localId: 'inbox' },
                container: 'appPage',
            },
            target,
            page: { columnVisible: true },
            requesterExecutionReady: false,
        }));
        const sdkSurface: SurfaceContext = protocolSurface;
        let receive: ((message: unknown) => void) | undefined;
        let requestSequence = 0;
        const api = await createPluginUiHostApiClientFromTransport({
            authorPlugin: { id: 'com.acme.fixture', version: '1.0.0' },
            identity,
            createRequestId: () => `surface-context-request-${++requestSequence}`,
            createSubscriptionId: () => 'surface-context-subscription',
            transport: {
                subscribe(listener) {
                    receive = listener;
                    return { dispose: () => undefined };
                },
                send(message) {
                    if (message.kind === 'negotiate') {
                        receive?.({
                            wireVersion: 1,
                            kind: 'negotiated',
                            identity,
                            apiVersion: PLUGIN_UI_HOST_API_VERSION_V1,
                            methods: ['context', 'watchContext'],
                        });
                    }
                    if (message.kind === 'request' && message.method === 'context') {
                        receive?.({
                            wireVersion: 1,
                            kind: 'result',
                            identity,
                            requestId: message.requestId,
                            method: 'context',
                            result: { surface: protocolSurface, activity: { active: true } },
                        });
                    }
                    if (message.kind === 'subscribe' && message.method === 'watchContext') {
                        receive?.({
                            wireVersion: 1,
                            kind: 'result',
                            identity,
                            requestId: message.requestId,
                            method: 'watchContext',
                        });
                    }
                },
            },
        });

        // The render snapshot already admits its nested strict surface. Observe
        // call-through work rather than replace the real transport/parser path.
        const readmission = vi.spyOn(PluginUiHostApiSurfaceContextV1Schema, 'safeParse');
        try {
            const observed: SurfaceContext[] = [];
            const watch = await api.watchContext((context) => observed.push(context));
            receive?.({
                wireVersion: 1,
                kind: 'subscription',
                identity,
                subscriptionId: 'surface-context-subscription',
                event: { surface: protocolSurface, activity: { active: true } },
            });

            await expect(api.context()).resolves.toEqual(sdkSurface);
            expect(observed).toEqual([sdkSurface]);
            expect(observed[0]?.page).toEqual({ columnVisible: true });
            expect(observed[0]?.requesterExecutionReady).toBe(false);
            expect(readmission).not.toHaveBeenCalled();
            watch.dispose();
        } finally {
            readmission.mockRestore();
        }
    });

    it('rejects malformed current-UI enrichment before it can disappear at the host boundary', async () => {
        const sent: PluginUiHostApiWireEnvelopeV1[] = [];
        let receive: ((message: unknown) => void) | undefined;
        const api = await createPluginUiHostApiClientFromTransport({
            authorPlugin: { id: 'com.acme.fixture', version: '1.0.0' },
            identity,
            transport: {
                subscribe(listener) {
                    receive = listener;
                    return { dispose: () => undefined };
                },
                send(message) {
                    sent.push(message);
                    if (message.kind === 'negotiate') {
                        receive?.({
                            wireVersion: 1,
                            kind: 'negotiated',
                            identity,
                            apiVersion: PLUGIN_UI_HOST_API_VERSION_V1,
                            methods: ['publishCurrentUiContext'],
                        });
                    }
                },
            },
        });

        let thrown: unknown;
        try {
            api.publishCurrentUiContext({
                entity: { kind: '', label: 'Review #42' },
            });
        } catch (error) {
            thrown = error;
        }

        expect(thrown).toBeInstanceOf(PluginUiHostApiClientError);
        expect(thrown).toMatchObject({ code: 'invalid_payload' });
        expect(sent).toHaveLength(1);
    });

    it.each([
        { kind: 'session', sessionId: 'session-1' } as const,
        { kind: 'discussion', discussionId: 'discussion-1' } as const,
    ])('round-trips the flat $kind Composer methods and retires observations and locks through one disposer', async (composer) => {
        const stagedMediaContent = {
            kind: 'stagedMedia',
            handle: {
                v: 1,
                id: 'stage-1',
                executionTarget: { serverId: 'server-1', machineId: 'machine-1' },
                owner: { pluginId: 'com.acme.fixture', localId: 'review' },
                mediaKind: 'image',
                mimeType: 'image/png',
                name: 'review.png',
                sizeBytes: 42,
                sha256: 'a'.repeat(64),
            },
        } as const;
        const snapshot = {
            revision: 3,
            ref: composer,
            text: 'Investigate the failure',
            references: [],
            attachments: [{
                v: 1,
                instanceId: 'review-42',
                attachment: { pluginId: 'com.acme.fixture', localId: 'review' },
                key: 'review-42',
                value: { reviewId: '42' },
                presentation: { label: 'Review #42', typeLabel: 'Review' },
                availability: { status: 'ready' },
                content: stagedMediaContent,
            }],
            layout: 'wrap',
            capabilities: { text: true, references: true, attachments: true, submit: true },
            state: { focused: false, editable: true, submittable: true, submitting: false, running: false },
        } as const;
        let receive: ((message: unknown) => void) | undefined;
        let nextId = 0;
        const sent: PluginUiHostApiWireEnvelopeV1[] = [];
        const api = await createPluginUiHostApiClientFromTransport({
            authorPlugin: { id: 'com.acme.fixture', version: '1.0.0' },
            identity,
            createRequestId: () => `composer-request-${++nextId}`,
            createSubscriptionId: () => `composer-subscription-${++nextId}`,
            transport: {
                subscribe(listener) {
                    receive = listener;
                    return { dispose: () => undefined };
                },
                send(message) {
                    sent.push(message);
                    if (message.kind === 'negotiate') {
                        receive?.({
                            wireVersion: 1,
                            kind: 'negotiated',
                            identity,
                            apiVersion: PLUGIN_UI_HOST_API_VERSION_V1,
                            methods: [
                                'activeComposer',
                                'readComposer',
                                'readDiscussionComposer',
                                'watchComposer',
                                'applyComposer',
                                'focusComposer',
                                'setComposerDecorations',
                                'acquireComposerInputLock',
                            ],
                        });
                        return;
                    }
                    if (message.kind === 'request') {
                        const resultByMethod = {
                            activeComposer: composer,
                            readComposer: { status: 'ready', snapshot },
                            readDiscussionComposer: { status: 'ready', snapshot },
                            applyComposer: { status: 'applied', revision: 4 },
                            focusComposer: { status: 'focused' },
                            setComposerDecorations: { status: 'set' },
                        } as const;
                        const result = resultByMethod[message.method as keyof typeof resultByMethod];
                        if (result !== undefined) {
                            receive?.({
                                wireVersion: 1,
                                kind: 'result',
                                identity,
                                requestId: message.requestId,
                                method: message.method,
                                result,
                            });
                        }
                    }
                    if (message.kind === 'subscribe') {
                        receive?.({
                            wireVersion: 1,
                            kind: 'result',
                            identity,
                            requestId: message.requestId,
                            method: message.method,
                        });
                    }
                },
            },
        });

        expect(Reflect.get(api, 'activeComposer')).toEqual(expect.any(Function));
        await expect(api.activeComposer()).resolves.toEqual(composer);
        await expect(api.readComposer(composer)).resolves.toEqual({ status: 'ready', snapshot });

        const observed: unknown[] = [];
        const observation = await api.watchComposer(composer, (next) => observed.push(next));
        const watch = sent.find((message) => message.kind === 'subscribe' && message.method === 'watchComposer');
        expect(watch).toMatchObject({ payload: { ref: composer } });
        if (watch?.kind !== 'subscribe') throw new Error('watchComposer was not established');
        receive?.({
            wireVersion: 1,
            kind: 'subscription',
            identity,
            subscriptionId: watch.subscriptionId,
            event: snapshot,
        });
        expect(observed).toEqual([snapshot]);

        await expect(api.applyComposer(composer, {
            expectedRevision: 3,
            operations: [{
                kind: 'attachment.add',
                attachmentLocalId: 'review',
                value: {
                    key: 'review-42',
                    value: { reviewId: '42' },
                    presentation: { label: 'Review #42' },
                },
                content: stagedMediaContent,
            }],
        })).resolves.toEqual({ status: 'applied', revision: 4 });
        await expect(api.focusComposer(composer)).resolves.toEqual({ status: 'focused' });
        await expect(api.setComposerDecorations(composer, 'acme.diagnostics', null))
            .resolves.toEqual({ status: 'set' });

        const lock = await api.acquireComposerInputLock(composer, {
            reason: 'Checking the selected issue',
            mode: 'submit',
        });
        const lockRequest = sent.find((message) => (
            message.kind === 'subscribe' && message.method === 'acquireComposerInputLock'
        ));
        expect(lockRequest).toMatchObject({
            payload: {
                ref: composer,
                request: { reason: 'Checking the selected issue', mode: 'submit' },
            },
        });

        observation.dispose();
        lock.dispose();
        expect(sent.filter((message) => message.kind === 'disposeHostResource')).toHaveLength(2);
        expect(sent.filter((message) => message.kind === 'request').map((message) => (
            message.kind === 'request' ? [message.method, message.payload] : null
        ))).toEqual(expect.arrayContaining([
            ['activeComposer', undefined],
            [composer.kind === 'discussion' ? 'readDiscussionComposer' : 'readComposer', { ref: composer }],
            ['applyComposer', {
                ref: composer,
                transaction: {
                    expectedRevision: 3,
                    operations: [{
                        kind: 'attachment.add',
                        attachmentLocalId: 'review',
                        value: {
                            key: 'review-42',
                            value: { reviewId: '42' },
                            presentation: { label: 'Review #42' },
                        },
                        content: stagedMediaContent,
                    }],
                },
            }],
            ['focusComposer', { ref: composer }],
            ['setComposerDecorations', {
                ref: composer,
                key: 'acme.diagnostics',
                decorations: null,
            }],
        ]));
    });

    it('refuses Discussion operations before dispatch on a Session-only host while Session reads stay usable', async () => {
        let receive: ((message: unknown) => void) | undefined;
        const sent: PluginUiHostApiWireEnvelopeV1[] = [];
        const api = await createPluginUiHostApiClientFromTransport({ identity, transport: {
            subscribe(listener) { receive = listener; return { dispose() {} }; },
            send(message) {
                sent.push(message);
                if (message.kind === 'negotiate') receive?.({ wireVersion: 1, kind: 'negotiated', identity,
                    apiVersion: PLUGIN_UI_HOST_API_VERSION_V1, methods: ['readComposer', 'watchComposer', 'applyComposer', 'focusComposer',
                        'setComposerDecorations', 'acquireComposerInputLock', 'pickComposerMedia'],  });
                if (message.kind === 'request') receive?.({ wireVersion: 1, kind: 'result', identity,
                    requestId: message.requestId, method: message.method,
                    result: { status: 'unavailable', reason: 'notFound' } });
            },
        } });
        const ref = { kind: 'discussion', discussionId: 'discussion-1' } as const;
        for (const operation of [
            () => api.readComposer(ref),
            () => api.watchComposer(ref, () => undefined),
            () => api.applyComposer(ref, { expectedRevision: 1, operations: [{ kind: 'text.set', text: 'hello' }] }),
            () => api.focusComposer(ref),
            () => api.setComposerDecorations(ref, 'test', null),
            () => api.acquireComposerInputLock(ref, { reason: 'Review', mode: 'submit' }),
        ]) await expect(operation()).rejects.toMatchObject({ code: 'unsupported_method' });
        expect(sent.filter(message => message.kind === 'request' || message.kind === 'subscribe')).toEqual([]);
        await expect(api.readComposer({ kind: 'session', sessionId: 'session-1' }))
            .resolves.toEqual({ status: 'unavailable', reason: 'notFound' });
        expect(sent.filter(message => message.kind === 'request')).toHaveLength(1);
    });

    it('uses one negotiated opaque media-content boundary and fails closed on an older host', async () => {
        const composer = { kind: 'session', sessionId: 'session-1' } as const;
        const handle: ComposerContentHandleV1 = {
            v: 1,
            id: 'staged-image-1',
            executionTarget: { serverId: 'server-1', machineId: 'machine-1' },
            owner: { pluginId: 'com.acme.fixture', localId: 'image' },
            mediaKind: 'image',
            mimeType: 'image/png',
            name: 'hero.png',
            sizeBytes: 2,
            sha256: 'a'.repeat(64),
        };
        let receive: ((message: unknown) => void) | undefined;
        const sent: PluginUiHostApiWireEnvelopeV1[] = [];
        const api = await createPluginUiHostApiClientFromTransport({
            authorPlugin: { id: 'com.acme.fixture', version: '1.0.0' },
            identity,
            createRequestId: (() => {
                let sequence = 0;
                return () => `media-content-${++sequence}`;
            })(),
            transport: {
                subscribe(listener) { receive = listener; return { dispose: () => undefined }; },
                send(message) {
                    sent.push(message);
                    if (message.kind === 'negotiate') {
                        receive?.({
                            wireVersion: 1,
                            kind: 'negotiated',
                            identity,
                            apiVersion: PLUGIN_UI_HOST_API_VERSION_V1,
                            methods: ['pickComposerMedia', 'inspectComposerContent', 'releaseComposerContent'],
                        });
                        return;
                    }
                    if (message.kind !== 'request') return;
                    if (message.method === 'pickComposerMedia') {
                        receive?.({
                            wireVersion: 1,
                            kind: 'result',
                            identity,
                            requestId: message.requestId,
                            method: message.method,
                            result: handle,
                        });
                    }
                    if (message.method === 'inspectComposerContent') {
                        receive?.({
                            wireVersion: 1,
                            kind: 'result',
                            identity,
                            requestId: message.requestId,
                            method: message.method,
                            result: { offset: 0, bytesBase64: 'iVA=', eof: true },
                        });
                    }
                    if (message.method === 'releaseComposerContent') {
                        receive?.({
                            wireVersion: 1,
                            kind: 'result',
                            identity,
                            requestId: message.requestId,
                            method: message.method,
                        });
                    }
                },
            },
        });

        await expect(api.pickComposerMedia(composer, {
            attachmentLocalId: 'image',
            kinds: ['image'],
        })).resolves.toEqual(handle);
        await expect(api.inspectComposerContent(handle, { offset: 0, maxBytes: 2 }))
            .resolves.toEqual({ offset: 0, bytes: new Uint8Array([0x89, 0x50]), eof: true });
        await expect(api.releaseComposerContent(handle)).resolves.toBeUndefined();
        expect(sent.filter((message) => message.kind === 'request').map((message) => (
            message.kind === 'request' ? [message.method, message.payload] : null
        ))).toEqual([
            ['pickComposerMedia', { ref: composer, request: { attachmentLocalId: 'image', kinds: ['image'] } }],
            ['inspectComposerContent', { handle, request: { offset: 0, maxBytes: 2 } }],
            ['releaseComposerContent', { handle }],
        ]);

        let oldHostReceive: ((message: unknown) => void) | undefined;
        const oldHostSent: PluginUiHostApiWireEnvelopeV1[] = [];
        const oldHost = await createPluginUiHostApiClientFromTransport({
            authorPlugin: { id: 'com.acme.fixture', version: '1.0.0' },
            identity,
            transport: {
                subscribe(listener) { oldHostReceive = listener; return { dispose: () => undefined }; },
                send(message) {
                    oldHostSent.push(message);
                    if (message.kind === 'negotiate') {
                        oldHostReceive?.({
                            wireVersion: 1,
                            kind: 'negotiated',
                            identity,
                            apiVersion: PLUGIN_UI_HOST_API_VERSION_V1,
                            methods: [],
                        });
                    }
                },
            },
        });
        await expect(oldHost.pickComposerMedia(composer, {
            attachmentLocalId: 'image',
            kinds: ['image'],
        })).rejects.toMatchObject({ code: 'unsupported_method' });
        expect(oldHostSent.filter((message) => message.kind === 'request')).toHaveLength(0);
    });

    it('negotiates once and exposes the same typed domain API used by injected RN contexts', async () => {
        const sent: PluginUiHostApiWireEnvelopeV1[] = [];
        let receive: ((message: unknown) => void) | undefined;
        const clientPromise = createPluginUiHostApiClientFromTransport({
            authorPlugin: { id: 'com.acme.fixture', version: '1.0.0' },
            identity,
            transport: {
                send(message) {
                    sent.push(message);
                    if (message.kind === 'negotiate') {
                        receive?.({
                            wireVersion: 1,
                            kind: 'negotiated',
                            identity,
                            apiVersion: PLUGIN_UI_HOST_API_VERSION_V1,
                            methods: ['context', 'executeAction', 'readResource', 'watchContext', 'watchResource', 'openSurface', 'diagnostic', 'readClipboard', 'writeClipboard', 'openExternalLink'],
                        });
                    }
                    if (message.kind === 'request' && message.method === 'context') {
                        receive?.({
                            wireVersion: 1,
                            kind: 'result',
                            identity,
                            requestId: message.requestId,
                            method: 'context',
                            result: { surface, activity: { active: true } },
                        });
                    }
                },
                subscribe(listener) {
                    receive = listener;
                    return { dispose: () => { receive = undefined; } };
                },
            },
        });

        const api = await clientPromise;
        expect(api.version()).toEqual({
            apiVersion: PLUGIN_UI_HOST_API_VERSION_V1,
            wireVersion: 1,
            methods: expect.arrayContaining(['executeAction', 'watchContext']),
        });
        expect(api.version().methods).toEqual(
            ['context', 'executeAction', 'readResource', 'watchContext', 'watchResource', 'openSurface', 'diagnostic', 'readClipboard', 'writeClipboard', 'openExternalLink'],
        );
        expect(api.version().apiVersion).toBe(PLUGIN_UI_HOST_API_VERSION_V1);
        expect(sent[0]).toMatchObject({ kind: 'negotiate', identity });
    });

    it('fails closed when a host omits the direct context result instead of reusing negotiation state', async () => {
        let receive: ((message: unknown) => void) | undefined;
        const api = await createPluginUiHostApiClientFromTransport({
            authorPlugin: { id: 'com.acme.fixture', version: '1.0.0' },
            identity,
            createRequestId: () => 'missing-context-result',
            transport: {
                send(message) {
                    if (message.kind === 'negotiate') {
                        receive?.({
                            wireVersion: 1,
                            kind: 'negotiated',
                            identity,
                            apiVersion: PLUGIN_UI_HOST_API_VERSION_V1,
                            methods: ['context'],
                        });
                    }
                    if (message.kind === 'request' && message.method === 'context') {
                        receive?.({
                            wireVersion: 1,
                            kind: 'result',
                            identity,
                            requestId: message.requestId,
                            method: 'context',
                        });
                    }
                },
                subscribe(listener) {
                    receive = listener;
                    return { dispose: () => undefined };
                },
            },
        });

        await expect(api.context()).rejects.toMatchObject({ code: 'invalid_payload' });
    });

    it('keeps hosted-web context current after watch updates and final watcher retirement', async () => {
        const initialSurface = createSurfaceContextFixture({ colorScheme: 'light' });
        const darkSurface = createSurfaceContextFixture({
            colorScheme: 'dark',
            accountEncryptionMode: 'plain',
            theme: {
                ...surface.theme,
                colors: { ...surface.theme.colors, canvas: '#111111' },
            },
        });
        const lightSurface = createSurfaceContextFixture({
            colorScheme: 'light',
            accountEncryptionMode: 'e2ee',
            theme: {
                ...surface.theme,
                colors: { ...surface.theme.colors, canvas: '#eeeeee' },
            },
        });
        const hostOnlySurface = createSurfaceContextFixture({
            colorScheme: 'dark',
            accountEncryptionMode: 'plain',
            theme: {
                ...surface.theme,
                colors: { ...surface.theme.colors, canvas: '#050505' },
            },
        });
        let receive: ((message: unknown) => void) | undefined;
        let nextRequestId = 0;
        let nextSubscriptionId = 0;
        let hostSurface = initialSurface;
        let hostActive = true;
        const activities: boolean[] = [];
        const sent: PluginUiHostApiWireEnvelopeV1[] = [];
        const api = await createPluginUiHostApiClientFromTransport({
            authorPlugin: { id: 'com.acme.fixture', version: '1.0.0' },
            identity,
            onContextActivity: (activity) => activities.push(activity.active),
            createRequestId: () => `request-${++nextRequestId}`,
            createSubscriptionId: () => `subscription-${++nextSubscriptionId}`,
            transport: {
                send(message) {
                    sent.push(message);
                    if (message.kind === 'negotiate') receive?.({
                        wireVersion: 1,
                        kind: 'negotiated',
                        identity,
                        apiVersion: PLUGIN_UI_HOST_API_VERSION_V1,
                        methods: ['context', 'watchContext'],
                    });
                    if (message.kind === 'request' && message.method === 'context') receive?.({
                        wireVersion: 1,
                        kind: 'result',
                        identity,
                        requestId: message.requestId,
                        method: 'context',
                        result: { surface: hostSurface, activity: { active: hostActive } },
                    });
                },
                subscribe(listener) {
                    receive = listener;
                    return { dispose: () => undefined };
                },
            },
        });
        const admitLatestContextWatcher = () => {
            const subscribe = sent.filter((message) => message.kind === 'subscribe').at(-1);
            receive?.({
                wireVersion: 1,
                kind: 'result',
                identity,
                requestId: subscribe && 'requestId' in subscribe ? subscribe.requestId : '',
                method: 'watchContext',
            });
            return subscribe && 'subscriptionId' in subscribe ? subscribe.subscriptionId : '';
        };

        const firstContexts: SurfaceContext[] = [];
        const secondContexts: SurfaceContext[] = [];
        const firstEstablishing = api.watchContext((context) => firstContexts.push(context));
        const firstSubscriptionId = admitLatestContextWatcher();
        const firstSubscription = await firstEstablishing;
        const secondEstablishing = api.watchContext((context) => secondContexts.push(context));
        const secondSubscriptionId = admitLatestContextWatcher();
        const secondSubscription = await secondEstablishing;

        hostSurface = darkSurface;
        receive?.({
            wireVersion: 1,
            kind: 'subscription',
            identity,
            subscriptionId: firstSubscriptionId,
            event: { surface: darkSurface, activity: { active: true } },
        });
        expect(firstContexts).toEqual([darkSurface]);
        await expect(api.context()).resolves.toEqual(darkSurface);

        firstSubscription.dispose();
        hostSurface = lightSurface;
        hostActive = false;
        receive?.({
            wireVersion: 1,
            kind: 'subscription',
            identity,
            subscriptionId: firstSubscriptionId,
            event: { surface: lightSurface, activity: { active: false } },
        });
        receive?.({
            wireVersion: 1,
            kind: 'subscription',
            identity,
            subscriptionId: secondSubscriptionId,
            event: { surface: lightSurface, activity: { active: false } },
        });

        expect(firstContexts).toEqual([darkSurface]);
        expect(secondContexts).toEqual([lightSurface]);
        await expect(api.context()).resolves.toEqual(lightSurface);
        expect(activities).toEqual([true, true, false, false]);
        expect(sent.filter((message) => message.kind === 'disposeHostResource')).toHaveLength(1);
        secondSubscription.dispose();
        hostSurface = hostOnlySurface;
        receive?.({
            wireVersion: 1,
            kind: 'subscription',
            identity,
            subscriptionId: secondSubscriptionId,
            event: hostOnlySurface,
        });
        expect(secondContexts).toEqual([lightSurface]);
        // The final listener is retired, but the direct context contract still
        // reads the host's current snapshot rather than retaining the prior
        // watch-delivered value indefinitely.
        await expect(api.context()).resolves.toEqual(hostOnlySurface);
        expect(sent.filter((message) => message.kind === 'disposeHostResource')).toHaveLength(2);
    });

    it('carries selection currentness only from the exact returned Action object into executeAction', async () => {
        const operation = {
            point: { pointId: 'connection', protocol: { id: 'connection', version: 1 } },
            contributor: {
                pluginId: 'com.acme.provider',
                contributionId: 'github-connection',
                occurrenceId: 'provider-occurrence-a',
                sourceCustody: { kind: 'development' as const, registeredRootId: 'provider-root' },
            },
            role: 'setup',
            action: { pluginId: 'com.acme.provider', localId: 'connection/prepare-v1' },
        } as const;
        const targetedSurface = {
            ...surface,
            targetedContributions: {
                target: {
                    pluginId: 'com.acme.fixture',
                    occurrenceId: 'target-occurrence-a',
                    sourceCustody: { kind: 'development' as const, registeredRootId: 'fixture-root' },
                },
                points: [{
                    pointId: 'connection',
                    protocols: [{
                        protocol: { id: 'connection', version: 1 },
                        contributions: [{
                            contributor: {
                                pluginId: 'com.acme.provider',
                                contributionId: 'github-connection',
                                occurrenceId: 'provider-occurrence-a',
                                sourceCustody: { kind: 'development' as const, registeredRootId: 'provider-root' },
                            },
                            protocol: { id: 'connection', version: 1 },
                            operations: [operation],
                            surfaces: [],
                        }],
                    }],
                }],
            },
        };
        const sent: PluginUiHostApiWireEnvelopeV1[] = [];
        let receive: ((message: unknown) => void) | undefined;
        const api = await createPluginUiHostApiClientFromTransport({
            authorPlugin: { id: 'com.acme.fixture', version: '1.0.0' },
            identity,
            apiRange: PLUGIN_UI_HOST_API_COMPATIBLE_RANGE_V1,
            transport: {
                subscribe(listener) { receive = listener; return { dispose: () => undefined }; },
                send(message) {
                    sent.push(message);
                    if (message.kind === 'negotiate') {
                        receive?.({
                            wireVersion: 1,
                            kind: 'negotiated',
                            identity,
                            apiVersion: PLUGIN_UI_HOST_API_VERSION_V1,
                            methods: ['context', 'selectActionInput', 'executeAction'],
                        });
                    }
                    if (message.kind === 'request') {
                        queueMicrotask(() => receive?.({
                            wireVersion: 1,
                            kind: 'result',
                            identity,
                            requestId: message.requestId,
                            method: message.method,
                            result: message.method === 'selectActionInput'
                                ? {
                                    kind: 'submitted',
                                    action: operation.action,
                                    input: { repository: 'happier-dev/happier', options: { branch: 'main' } },
                                    selection: {
                                        target: {
                                            pluginId: targetedSurface.targetedContributions.target.pluginId,
                                            sourceCustody: { kind: 'development', registeredRootId: 'fixture-root' },
                                        },
                                        point: operation.point,
                                        contributor: {
                                            pluginId: operation.contributor.pluginId,
                                            contributionId: operation.contributor.contributionId,
                                            sourceCustody: { kind: 'development', registeredRootId: 'provider-root' },
                                        },
                                    },
                                    connectedAccount: { kind: 'none' },
                                    presentation: {
                                        connectedAccountLabel: null,
                                        machineDisplayName: 'Development Mac',
                                    },
                                }
                                : null,
                        }));
                    }
                },
            },
        });

        const readmission = vi.spyOn(PluginUiSelectActionInputResultV1Schema, 'parse');
        try {
            const selected = await api.selectActionInput({ operation });
            if (selected.kind !== 'submitted') throw new Error('expected submitted selection');
            expect(() => Object.assign(selected.input.options ?? {}, { branch: 'changed-by-author' })).toThrow(TypeError);
            expect(() => Object.assign(selected.selection.target.sourceCustody, { registeredRootId: 'changed-by-author' })).toThrow(TypeError);
            expect(Object.isFrozen(selected.presentation)).toBe(false);
            Object.assign(selected.presentation, { machineDisplayName: 'Changed by author' });
            await api.executeAction(selected.action, selected.input);
            const selectedExecute = sent.at(-1);
            expect(selectedExecute).toMatchObject({
                kind: 'request',
                method: 'executeAction',
                payload: { action: operation.action, input: selected.input },
                targetedOperation: operation,
                selectedActionInput: {
                    input: { repository: 'happier-dev/happier', options: { branch: 'main' } },
                    selection: { target: { sourceCustody: { registeredRootId: 'fixture-root' } } },
                    presentation: { machineDisplayName: 'Development Mac' },
                },
            });

            await api.executeAction({ ...selected.action }, selected.input);
            const reconstructedExecute = sent.at(-1);
            expect(reconstructedExecute).toMatchObject({
                kind: 'request',
                method: 'executeAction',
                payload: { action: operation.action, input: selected.input },
            });
            expect(reconstructedExecute).not.toHaveProperty('targetedOperation');
            expect(readmission).not.toHaveBeenCalled();
        } finally {
            readmission.mockRestore();
        }
    });

    it('relays the explicit selected-operation carrier when a different Action consumes it', async () => {
        const operation = {
            point: { pointId: 'connection', protocol: { id: 'connection', version: 1 } },
            contributor: {
                pluginId: 'com.acme.provider',
                contributionId: 'github-connection',
                occurrenceId: 'provider-occurrence-a',
                sourceCustody: { kind: 'development' as const, registeredRootId: 'provider-root' },
            },
            role: 'setup',
            action: { pluginId: 'com.acme.provider', localId: 'connection/prepare-v1' },
        } as const;
        const targetedSurface = {
            ...surface,
            targetedContributions: {
                target: {
                    pluginId: 'com.acme.fixture',
                    occurrenceId: 'target-occurrence-a',
                    sourceCustody: { kind: 'development' as const, registeredRootId: 'fixture-root' },
                },
                points: [],
            },
        };
        const accountA = {
            service: { pluginId: 'com.acme.provider', localId: 'github' },
            accountId: 'account-a',
        } as const;
        const accountB = {
            service: { pluginId: 'com.acme.provider', localId: 'github' },
            accountId: 'account-b',
        } as const;
        const selectedResults = [
            {
                kind: 'submitted' as const,
                action: operation.action,
                input: { repository: 'happier-dev/happier' },
                selection: {
                    target: {
                        pluginId: targetedSurface.targetedContributions.target.pluginId,
                        sourceCustody: { kind: 'development' as const, registeredRootId: 'fixture-root' },
                    },
                    point: operation.point,
                    contributor: {
                        pluginId: operation.contributor.pluginId,
                        contributionId: operation.contributor.contributionId,
                        sourceCustody: { kind: 'development' as const, registeredRootId: 'provider-root' },
                    },
                },
                connectedAccount: { kind: 'selected' as const, fieldPath: 'credentialRef', ref: accountA },
                presentation: {
                    connectedAccountLabel: 'Account A',
                    machineDisplayName: 'Development Mac',
                },
            },
            {
                kind: 'submitted' as const,
                action: operation.action,
                input: { repository: 'happier-dev/happier' },
                selection: {
                    target: {
                        pluginId: targetedSurface.targetedContributions.target.pluginId,
                        sourceCustody: { kind: 'development' as const, registeredRootId: 'fixture-root' },
                    },
                    point: operation.point,
                    contributor: {
                        pluginId: operation.contributor.pluginId,
                        contributionId: operation.contributor.contributionId,
                        sourceCustody: { kind: 'development' as const, registeredRootId: 'provider-root' },
                    },
                },
                connectedAccount: { kind: 'selected' as const, fieldPath: 'credentialRef', ref: accountB },
                presentation: {
                    connectedAccountLabel: 'Account B',
                    machineDisplayName: 'Development Mac',
                },
            },
        ];
        const sent: PluginUiHostApiWireEnvelopeV1[] = [];
        let receive: ((message: unknown) => void) | undefined;
        let selectionIndex = 0;
        const api = await createPluginUiHostApiClientFromTransport({
            authorPlugin: { id: 'com.acme.fixture', version: '1.0.0' },
            identity,
            transport: {
                subscribe(listener) { receive = listener; return { dispose: () => undefined }; },
                send(message) {
                    sent.push(message);
                    if (message.kind === 'negotiate') {
                        receive?.({
                            wireVersion: 1,
                            kind: 'negotiated',
                            identity,
                            apiVersion: PLUGIN_UI_HOST_API_VERSION_V1,
                            methods: ['selectActionInput', 'executeAction', 'watchResource'],
                        });
                    }
                    if (message.kind === 'request') {
                        queueMicrotask(() => receive?.({
                            wireVersion: 1,
                            kind: 'result',
                            identity,
                            requestId: message.requestId,
                            method: message.method,
                            result: message.method === 'selectActionInput'
                                ? selectedResults[selectionIndex++]
                                : null,
                        }));
                    }
                },
            },
        });

        const first = await api.selectActionInput({ operation });
        const second = await api.selectActionInput({ operation });
        if (first.kind !== 'submitted' || second.kind !== 'submitted') {
            throw new Error('expected submitted selections');
        }

        // The Channels-style outer action is intentionally different from the
        // selected provider operation. The explicit selection association is
        // what must survive the generic relay; the two results have identical
        // stripped input but different Account refs.
        const outerAction = { pluginId: 'com.acme.channels', localId: 'connection/prepare' } as const;
        const outerInput = {
            providerSetupInput: { repository: 'happier-dev/happier' },
            credentialRef: accountB,
        } as const;
        await api.executeAction(outerAction, outerInput, {
            selectedActionInput: { operation, result: first },
        });
        const firstRelay = sent.filter((message) => (
            message.kind === 'request' && message.method === 'executeAction'
        )).at(-1);
        expect(firstRelay).toMatchObject({
            kind: 'request',
            method: 'executeAction',
            payload: { action: outerAction, input: outerInput },
            targetedOperation: operation,
            selectedActionInput: selectedResults[0],
        });

        await api.executeAction(outerAction, outerInput, {
            selectedActionInput: { operation, result: second },
        });
        const secondRelay = sent.filter((message) => (
            message.kind === 'request' && message.method === 'executeAction'
        )).at(-1);
        expect(secondRelay).toMatchObject({
            kind: 'request',
            method: 'executeAction',
            payload: { action: outerAction, input: outerInput },
            targetedOperation: operation,
            selectedActionInput: selectedResults[1],
        });
        expect(secondRelay).not.toMatchObject({ selectedActionInput: selectedResults[0] });

        // JSON identity does not survive hosted execution. The client only
        // carries a schema-valid value; the mounted host decides whether its
        // exact operation/result pair is currently active.
        const deepEqualSecond = structuredClone(second);
        const sourceWatchPending = api.watchResource(
            { pluginId: 'com.acme.provider', localId: 'changes' },
            () => undefined,
            { input: second.input, selectedActionInput: { operation, result: deepEqualSecond } },
        );
        const sourceWatch = sent.find((message) => message.kind === 'subscribe' && message.method === 'watchResource');
        expect(sourceWatch).toMatchObject({
            kind: 'subscribe', method: 'watchResource',
            payload: { resource: { pluginId: 'com.acme.provider', localId: 'changes' }, input: second.input },
            targetedOperation: operation, selectedActionInput: selectedResults[1],
        });
        if (sourceWatch?.kind !== 'subscribe') throw new Error('expected source watch');
        receive?.({ wireVersion: 1, kind: 'result', identity, requestId: sourceWatch.requestId,
            method: sourceWatch.method, result: { subscriptionId: sourceWatch.subscriptionId,
                digest: `sha256:${'a'.repeat(64)}`, initialActionResult: { findings: [] },
            } });
        const sourceSubscription = await sourceWatchPending;
        expect(sourceSubscription.initialActionResult).toEqual({ findings: [] });
        sourceSubscription.dispose();
        await api.executeAction(outerAction, outerInput, {
            selectedActionInput: { operation, result: deepEqualSecond },
        });
        expect(sent.filter((message) => (
            message.kind === 'request' && message.method === 'executeAction'
        )).at(-1)).toMatchObject({
            targetedOperation: operation,
            selectedActionInput: selectedResults[1],
        });

        const tampered = {
            ...second,
            connectedAccount: {
                ...second.connectedAccount,
                ref: { ...accountB, accountId: 'account-tampered' },
            },
        };
        await api.executeAction(outerAction, outerInput, {
            selectedActionInput: { operation, result: tampered },
        });
        expect(sent.filter((message) => (
            message.kind === 'request' && message.method === 'executeAction'
        )).at(-1)).toMatchObject({
            targetedOperation: operation,
            selectedActionInput: tampered,
        });

        // The result does not carry a role. The explicit carrier must preserve
        // the original admitted operation rather than inventing `setup`.
        const sameActionDifferentRole = { ...operation, role: 'validate' } as const;
        await api.executeAction(outerAction, outerInput, {
            selectedActionInput: { operation: sameActionDifferentRole, result: second },
        });
        expect(sent.filter((message) => (
            message.kind === 'request' && message.method === 'executeAction'
        )).at(-1)).toMatchObject({
            targetedOperation: sameActionDifferentRole,
            selectedActionInput: selectedResults[1],
        });

        const terminalRelayOptions = {
            selectedActionInput: { operation, result: second },
            // This mounted host-private request fact is intentionally not part
            // of PluginUiActionExecutionOptions' public author surface.
            consumeSelectedActionInput: true as const,
        };
        await api.executeAction(outerAction, outerInput, terminalRelayOptions);
        expect(sent.filter((message) => (
            message.kind === 'request' && message.method === 'executeAction'
        )).at(-1)).toMatchObject({
            targetedOperation: operation,
            selectedActionInput: selectedResults[1],
            consumeSelectedActionInput: true,
        });
    });

    it('keeps an exact selection request cancellable after its submitted result settles', async () => {
        const operation = {
            point: { pointId: 'connection', protocol: { id: 'connection', version: 1 } },
            contributor: {
                pluginId: 'com.acme.provider',
                contributionId: 'github-connection',
                occurrenceId: 'provider-occurrence-a',
                sourceCustody: { kind: 'development' as const, registeredRootId: 'provider-root' },
            },
            role: 'setup',
            action: { pluginId: 'com.acme.provider', localId: 'connection/prepare-v1' },
        } as const;
        const targetedSurface = {
            ...surface,
            targetedContributions: {
                target: {
                    pluginId: 'com.acme.fixture',
                    occurrenceId: 'target-occurrence-a',
                    sourceCustody: { kind: 'development' as const, registeredRootId: 'fixture-root' },
                },
                points: [],
            },
        };
        const sent: PluginUiHostApiWireEnvelopeV1[] = [];
        let receive: ((message: unknown) => void) | undefined;
        const selectionLifetime = new AbortController();
        const api = await createPluginUiHostApiClientFromTransport({
            authorPlugin: { id: 'com.acme.fixture', version: '1.0.0' },
            identity,
            createRequestId: () => 'selection-lifetime-request',
            transport: {
                subscribe(listener) { receive = listener; return { dispose: () => undefined }; },
                send(message) {
                    sent.push(message);
                    if (message.kind === 'negotiate') {
                        receive?.({
                            wireVersion: 1,
                            kind: 'negotiated',
                            identity,
                            apiVersion: PLUGIN_UI_HOST_API_VERSION_V1,
                            methods: ['selectActionInput'],
                        });
                    }
                    if (message.kind === 'request' && message.method === 'selectActionInput') {
                        queueMicrotask(() => receive?.({
                            wireVersion: 1,
                            kind: 'result',
                            identity,
                            requestId: message.requestId,
                            method: 'selectActionInput',
                            result: {
                                kind: 'submitted',
                                action: operation.action,
                                input: { repository: 'happier-dev/happier' },
                                selection: {
                                    target: {
                                        pluginId: targetedSurface.targetedContributions.target.pluginId,
                                        sourceCustody: { kind: 'development', registeredRootId: 'fixture-root' },
                                    },
                                    point: operation.point,
                                    contributor: {
                                        pluginId: operation.contributor.pluginId,
                                        contributionId: operation.contributor.contributionId,
                                        sourceCustody: { kind: 'development', registeredRootId: 'provider-root' },
                                    },
                                },
                                connectedAccount: { kind: 'none' },
                                presentation: {
                                    connectedAccountLabel: null,
                                    machineDisplayName: 'Development Mac',
                                },
                            },
                        }));
                    }
                },
            },
        });

        await expect(api.selectActionInput({ operation }, { signal: selectionLifetime.signal }))
            .resolves.toMatchObject({ kind: 'submitted' });
        selectionLifetime.abort('selection_lifetime_retired');
        expect(sent.filter((message) => message.kind === 'cancel')).toEqual([
            expect.objectContaining({ requestId: 'selection-lifetime-request' }),
        ]);
    });

    it('returns the literal no-invoke Session draft without an executable Action', async () => {
        const serverStartDraft = {
            executionTarget: { serverId: 'server-1', machineId: 'machine-1' },
            directory: { kind: 'path' as const, path: '/workspace' },
            agentTarget: {
                kind: 'agent' as const,
                identity: { pluginId: 'happier.agent.claude', localId: 'claude' },
            },
        };
        let receive: ((message: unknown) => void) | undefined;
        const api = await createPluginUiHostApiClientFromTransport({
            authorPlugin: { id: 'com.acme.fixture', version: '1.0.0' },
            identity,
            transport: {
                send(message) {
                    if (message.kind === 'negotiate') {
                        receive?.({
                            wireVersion: 1,
                            kind: 'negotiated',
                            identity,
                            apiVersion: PLUGIN_UI_HOST_API_VERSION_V1,
                            methods: ['context', 'selectActionInput'],
                        });
                    }
                    if (message.kind === 'request' && message.method === 'selectActionInput') {
                        queueMicrotask(() => receive?.({
                            wireVersion: 1,
                            kind: 'result',
                            identity,
                            requestId: message.requestId,
                            method: message.method,
                            result: { kind: 'serverStartDraft', draft: serverStartDraft },
                        }));
                    }
                },
                subscribe(listener) {
                    receive = listener;
                    return { dispose: () => { receive = undefined; } };
                },
            },
        });

        const selected = await api.selectActionInput({
            hostAction: { action: 'session.spawn_new', projection: 'serverStartDraft' },
            draft: { directory: '/workspace' },
        });
        expect(selected).toEqual({ kind: 'serverStartDraft', draft: serverStartDraft });
        expect('action' in selected).toBe(false);
    });

    it.each(['executionRunLaunch', 'composition'] as const)('returns Review %s selection without creating an executable Action', async (projection) => {
        const credentials = {
            secretReferenceOverlay: { v: 1, bindings: { TOKEN: { ref: 'personal-secret' } } },
        };
        const selectedInput = projection === 'composition' ? ReviewStartInputSchema.parse({
            reviewers: [{ kind: 'person', principal: { kind: 'account', accountId: 'reviewer-account' }, required: true }],
            instructions: 'Review this change', then: 'report', ...credentials,
        }) : credentials;
        const kind = projection === 'composition' ? 'reviewComposition' : 'executionRunLaunch';
        const seed = {
            sessionId: 'session-1',
            serverId: 'server-1',
            draft: { reviewers: [{ kind: 'engine' as const, engineId: 'reviewer' }], instructions: 'Review this change' },
        };
        const request = projection === 'composition'
            ? { ...seed, hostAction: { action: 'review.start' as const, projection } }
            : { ...seed, hostAction: { action: 'review.start' as const, projection } };
        let receive: ((message: unknown) => void) | undefined;
        const sent: PluginUiHostApiWireEnvelopeV1[] = [];
        const api = await createPluginUiHostApiClientFromTransport({
            authorPlugin: { id: 'com.acme.fixture', version: '1.0.0' },
            identity,
            transport: {
                send(message) {
                    sent.push(message);
                    if (message.kind === 'negotiate') {
                        receive?.({ wireVersion: 1, kind: 'negotiated', identity, apiVersion: PLUGIN_UI_HOST_API_VERSION_V1, methods: ['selectActionInput'],  });
                    }
                    if (message.kind === 'request' && message.method === 'selectActionInput') {
                        queueMicrotask(() => receive?.({
                            wireVersion: 1,
                            kind: 'result',
                            identity,
                            requestId: message.requestId,
                            method: message.method,
                            result: { kind, input: selectedInput },
                        }));
                    }
                },
                subscribe(listener) {
                    receive = listener;
                    return { dispose: () => { receive = undefined; } };
                },
            },
        });
        const selected = await api.selectActionInput(request);
        expect(selected).toEqual({ kind, input: selectedInput });
        expect(sent.filter((message) => message.kind === 'request'))
            .toEqual([expect.objectContaining({ method: 'selectActionInput', payload: request })]);
        expect('action' in selected).toBe(false);
    });

    it('emits a host ActionSpec through the Protocol mounted-action request grammar', async () => {
        const sent: PluginUiHostApiWireEnvelopeV1[] = [];
        let receive: ((message: unknown) => void) | undefined;
        const api = await createPluginUiHostApiClientFromTransport({
            authorPlugin: { id: 'com.acme.fixture', version: '1.0.0' },
            identity,
            transport: {
                send(message) {
                    sent.push(message);
                    if (message.kind === 'negotiate') {
                        receive?.({
                            wireVersion: 1,
                            kind: 'negotiated',
                            identity,
                            apiVersion: PLUGIN_UI_HOST_API_VERSION_V1,
                            methods: ['executeAction'],
                        });
                    }
                    if (message.kind === 'request') {
                        queueMicrotask(() => {
                            receive?.({
                                wireVersion: 1,
                                kind: 'result',
                                identity,
                                requestId: message.requestId,
                                method: message.method,
                                result: null,
                            });
                        });
                    }
                },
                subscribe(listener) {
                    receive = listener;
                    return { dispose: () => { receive = undefined; } };
                },
            },
        });

        await expect(api.executeAction('plugins.reload', { pluginId: 'com.acme.fixture' })).resolves.toBeNull();

        const request = sent.find((message) => (
            message.kind === 'request' && message.method === 'executeAction'
        ));
        expect(request).toBeDefined();
        if (!request || request.kind !== 'request') throw new Error('executeAction request was not sent.');
        expect(PluginUiExecuteActionRequestV1Schema.safeParse(request.payload).success).toBe(true);
    });

    it('rejects a malformed structured Action reference before sending any transport request', async () => {
        const sent: PluginUiHostApiWireEnvelopeV1[] = [];
        let receive: ((message: unknown) => void) | undefined;
        const api = await createPluginUiHostApiClientFromTransport({
            authorPlugin: { id: 'com.acme.fixture', version: '1.0.0' },
            identity,
            transport: {
                send(message) {
                    sent.push(message);
                    if (message.kind === 'negotiate') {
                        receive?.({
                            wireVersion: 1,
                            kind: 'negotiated',
                            identity,
                            apiVersion: PLUGIN_UI_HOST_API_VERSION_V1,
                            methods: ['executeAction'],
                        });
                    }
                    if (message.kind === 'request') {
                        queueMicrotask(() => {
                            receive?.({
                                wireVersion: 1,
                                kind: 'result',
                                identity,
                                requestId: message.requestId,
                                method: message.method,
                                result: null,
                            });
                        });
                    }
                },
                subscribe(listener) {
                    receive = listener;
                    return { dispose: () => { receive = undefined; } };
                },
            },
        });
        sent.length = 0;
        // Plugin code crosses a runtime boundary; strict Protocol validation
        // must reject this rather than silently projecting it to two fields.
        const malformedAction = {
            pluginId: 'com.acme.fixture',
            localId: 'refresh',
            unexpected: true,
        } as unknown as PluginReference;

        await expect(api.executeAction(malformedAction, null)).rejects.toMatchObject({
            code: 'invalid_payload',
        });
        expect(sent).toEqual([]);
    });

    it('accepts an exact destination mount and rejects an invented container', async () => {
        const readMount = async (surfaceContext: unknown) => {
            let receive: ((message: unknown) => void) | undefined;
            const api = await createPluginUiHostApiClientFromTransport({
            authorPlugin: { id: 'com.acme.fixture', version: '1.0.0' },
                identity,
                transport: {
                    send(message) {
                        if (message.kind === 'negotiate') {
                            receive?.({
                                wireVersion: 1,
                                kind: 'negotiated',
                                identity,
                                apiVersion: PLUGIN_UI_HOST_API_VERSION_V1,
                                methods: ['context'],
                            });
                        }
                        if (message.kind === 'request' && message.method === 'context') {
                            receive?.({
                                wireVersion: 1,
                                kind: 'result',
                                identity,
                                requestId: message.requestId,
                                method: 'context',
                                result: { surface: surfaceContext, activity: { active: true } },
                            });
                        }
                    },
                    subscribe(listener) {
                        receive = listener;
                        return { dispose: () => { receive = undefined; } };
                    },
                },
            });
            return (await api.context()).mount;
        };

        const destination = surface.mount.kind === 'destination'
            ? surface.mount.destination
            : { pluginId: 'com.acme.fixture', localId: 'details' };
        await expect(readMount({
            ...surface,
            mount: { kind: 'destination', destination, container: 'detailsTab' },
        })).resolves.toEqual({ kind: 'destination', destination, container: 'detailsTab' });
        await expect(readMount({
            ...surface,
            mount: { kind: 'destination', destination, container: 'session.preview' },
        })).rejects.toMatchObject({
            code: 'invalid_payload',
        });
    });

    it('requires the exact Account encryption-mode disclosure in every surface context', async () => {
        const readSurface = async (surfaceContext: unknown) => {
            let receive: ((message: unknown) => void) | undefined;
            const api = await createPluginUiHostApiClientFromTransport({
            authorPlugin: { id: 'com.acme.fixture', version: '1.0.0' },
                identity,
                transport: {
                    send(message) {
                        if (message.kind === 'negotiate') {
                            receive?.({
                                wireVersion: 1,
                                kind: 'negotiated',
                                identity,
                                apiVersion: PLUGIN_UI_HOST_API_VERSION_V1,
                                methods: ['context'],
                            });
                        }
                        if (message.kind === 'request' && message.method === 'context') {
                            receive?.({
                                wireVersion: 1,
                                kind: 'result',
                                identity,
                                requestId: message.requestId,
                                method: 'context',
                                result: { surface: surfaceContext, activity: { active: true } },
                            });
                        }
                    },
                    subscribe(listener) {
                        receive = listener;
                        return { dispose: () => { receive = undefined; } };
                    },
                },
            });
            return await api.context();
        };

        await expect(readSurface({
            ...surface,
            accountEncryptionMode: 'plain',
        })).resolves.toMatchObject({ accountEncryptionMode: 'plain' });
        const { accountEncryptionMode: omittedAccountEncryptionMode, ...withoutAccountEncryptionMode } = surface;
        void omittedAccountEncryptionMode;
        await expect(readSurface(withoutAccountEncryptionMode)).rejects.toMatchObject({
            code: 'invalid_payload',
        });
        await expect(readSurface({
            ...surface,
            accountEncryptionMode: 'unknown',
        })).rejects.toMatchObject({
            code: 'invalid_payload',
        });
    });

    it('rejects stale-generation results and makes every operation unavailable after disconnect', async () => {
        let receive: ((message: unknown) => void) | undefined;
        const sent: PluginUiHostApiWireEnvelopeV1[] = [];
        let transportDisposals = 0;
        const apiPromise = createPluginUiHostApiClientFromTransport({
            authorPlugin: { id: 'com.acme.fixture', version: '1.0.0' },
            identity,
            createRequestId: () => 'request-1',
            transport: {
                send(message) {
                    sent.push(message);
                    if (message.kind === 'negotiate') {
                        receive?.({
                            wireVersion: 1,
                            kind: 'negotiated',
                            identity,
                            apiVersion: PLUGIN_UI_HOST_API_VERSION_V1,
                            methods: ['context', 'executeAction'],
                        });
                    }
                },
                subscribe(listener) {
                    receive = listener;
                    return { dispose: () => { transportDisposals += 1; } };
                },
            },
        });
        const api = await apiPromise;
        const action = api.executeAction('summarize', { selection: 'all' });
        receive?.({
            wireVersion: 1,
            kind: 'result',
            identity: { ...identity, generation: 'generation-1' },
            requestId: 'request-1',
            method: 'executeAction',
            result: null,
        });
        receive?.({ wireVersion: 1, kind: 'disconnected', identity, reason: 'daemon_offline' });

        await expect(action).rejects.toMatchObject({ code: 'daemon_offline', details: { layer: 'transport', phase: 'settlement' }, retryable: false });
        await expect(api.context()).rejects.toBeInstanceOf(PluginUiHostApiClientError);
        expect(transportDisposals).toBe(1);
    });

    it('binds subscription events to identity and disposes host subscriptions exactly once', async () => {
        let receive: ((message: unknown) => void) | undefined;
        let nextId = 0;
        const sent: PluginUiHostApiWireEnvelopeV1[] = [];
        const api = await createPluginUiHostApiClientFromTransport({
            authorPlugin: { id: 'com.acme.fixture', version: '1.0.0' },
            identity,
            createRequestId: () => `request-${++nextId}`,
            createSubscriptionId: () => 'subscription-1',
            transport: {
                send(message) {
                    sent.push(message);
                    if (message.kind === 'negotiate') {
                        receive?.({
                            wireVersion: 1,
                            kind: 'negotiated',
                            identity,
                            apiVersion: PLUGIN_UI_HOST_API_VERSION_V1,
                            methods: ['context', 'watchContext'],
                        });
                    }
                },
                subscribe(listener) {
                    receive = listener;
                    return { dispose: () => undefined };
                },
            },
        });
        const contexts: SurfaceContext[] = [];
        const establishing = api.watchContext((context) => contexts.push(context));
        const subscribe = sent.find((message) => message.kind === 'subscribe');
        receive?.({
            wireVersion: 1,
            kind: 'result',
            identity,
            requestId: subscribe && 'requestId' in subscribe ? subscribe.requestId : '',
            method: 'watchContext',
        });
        const subscription = await establishing;
        receive?.({
            wireVersion: 1,
            kind: 'subscription',
            identity,
            subscriptionId: 'subscription-1',
            event: { surface, activity: { active: true } },
        });
        receive?.({
            wireVersion: 1,
            kind: 'subscription',
            identity: { ...identity, generation: 'old' },
            subscriptionId: 'subscription-1',
            event: { ...surface, locale: 'fr' },
        });
        subscription.dispose();
        subscription.dispose();

        expect(contexts).toEqual([surface]);
        expect(sent.filter((message) => message.kind === 'disposeHostResource')).toHaveLength(1);
    });

    it('resolves a context subscription only after host admission and delivers updates in order', async () => {
        let receive: ((message: unknown) => void) | undefined;
        let nextId = 0;
        const sent: PluginUiHostApiWireEnvelopeV1[] = [];
        const api = await createPluginUiHostApiClientFromTransport({
            authorPlugin: { id: 'com.acme.fixture', version: '1.0.0' },
            identity,
            createRequestId: () => `request-${++nextId}`,
            createSubscriptionId: () => 'subscription-ordered',
            transport: {
                send(message) {
                    sent.push(message);
                    if (message.kind === 'negotiate') receive?.({
                        wireVersion: 1, kind: 'negotiated', identity, apiVersion: PLUGIN_UI_HOST_API_VERSION_V1,
                        methods: ['context', 'watchContext'],
                    });
                },
                subscribe(listener) { receive = listener; return { dispose: () => undefined }; },
            },
        });

        const locales: string[] = [];
        let settled = false;
        const establishing = api.watchContext((context) => locales.push(context.locale));
        void establishing.then(() => { settled = true; }, () => { settled = true; });

        // An event that arrives before admission must not be lost, and the
        // establishment promise must not settle until the host acknowledges.
        receive?.({
            wireVersion: 1, kind: 'subscription', identity,
            subscriptionId: 'subscription-ordered',
            event: { surface: { ...surface, locale: 'fr' }, activity: { active: true } },
        });
        await Promise.resolve();
        expect(settled).toBe(false);
        expect(locales).toEqual([]);

        const subscribe = sent.find((message) => message.kind === 'subscribe');
        expect(subscribe).toBeDefined();
        receive?.({
            wireVersion: 1, kind: 'result', identity,
            requestId: subscribe && 'requestId' in subscribe ? subscribe.requestId : '',
            method: 'watchContext',
        });
        const subscription = await establishing;
        receive?.({
            wireVersion: 1, kind: 'subscription', identity,
            subscriptionId: 'subscription-ordered',
            event: { surface: { ...surface, locale: 'de' }, activity: { active: true } },
        });

        expect(locales).toEqual(['fr', 'de']);
        subscription.dispose();
    });

    it('rejects a denied establishment with a typed error instead of yielding a disposable', async () => {
        let receive: ((message: unknown) => void) | undefined;
        let nextId = 0;
        const sent: PluginUiHostApiWireEnvelopeV1[] = [];
        const api = await createPluginUiHostApiClientFromTransport({
            authorPlugin: { id: 'com.acme.fixture', version: '1.0.0' },
            identity,
            createRequestId: () => `request-${++nextId}`,
            createSubscriptionId: () => 'subscription-denied',
            transport: {
                send(message) {
                    sent.push(message);
                    if (message.kind === 'negotiate') receive?.({
                        wireVersion: 1, kind: 'negotiated', identity, apiVersion: PLUGIN_UI_HOST_API_VERSION_V1,
                        methods: ['context', 'watchContext'],
                    });
                },
                subscribe(listener) { receive = listener; return { dispose: () => undefined }; },
            },
        });

        let delivered = 0;
        const establishing = api.watchContext(() => { delivered += 1; });
        const subscribe = sent.find((message) => message.kind === 'subscribe');
        receive?.({
            wireVersion: 1, kind: 'error', identity,
            requestId: subscribe && 'requestId' in subscribe ? subscribe.requestId : '',
            method: 'watchContext',
            error: { name: 'PluginError', code: 'denied' },
        });

        await expect(establishing).rejects.toMatchObject({ code: 'denied' });
        // A denied subscription never delivers, and nothing is left registered
        // for the host to have to retire.
        receive?.({
            wireVersion: 1, kind: 'subscription', identity,
            subscriptionId: 'subscription-denied', event: surface,
        });
        expect(delivered).toBe(0);
        expect(sent.filter((message) => message.kind === 'disposeHostResource')).toHaveLength(0);
    });

    it('retires a late host admission when establishment is abandoned', async () => {
        let receive: ((message: unknown) => void) | undefined;
        let nextId = 0;
        const sent: PluginUiHostApiWireEnvelopeV1[] = [];
        const controller = new AbortController();
        const api = await createPluginUiHostApiClientFromTransport({
            authorPlugin: { id: 'com.acme.fixture', version: '1.0.0' },
            identity,
            createRequestId: () => `request-${++nextId}`,
            createSubscriptionId: () => 'subscription-late',
            transport: {
                send(message) {
                    sent.push(message);
                    if (message.kind === 'negotiate') receive?.({
                        wireVersion: 1, kind: 'negotiated', identity, apiVersion: PLUGIN_UI_HOST_API_VERSION_V1,
                        methods: ['context', 'watchContext'],
                    });
                },
                subscribe(listener) { receive = listener; return { dispose: () => undefined }; },
            },
        });

        let delivered = 0;
        const establishing = api.watchContext(() => { delivered += 1; }, { signal: controller.signal });
        controller.abort();
        await expect(establishing).rejects.toMatchObject({ code: 'aborted' });

        const subscribe = sent.find((message) => message.kind === 'subscribe');
        receive?.({
            wireVersion: 1, kind: 'result', identity,
            requestId: subscribe && 'requestId' in subscribe ? subscribe.requestId : '',
            method: 'watchContext',
        });
        receive?.({
            wireVersion: 1, kind: 'subscription', identity,
            subscriptionId: 'subscription-late', event: surface,
        });

        expect(delivered).toBe(0);
        expect(sent.filter((message) => message.kind === 'disposeHostResource')).toHaveLength(1);
    });

    it('terminates a subscription on a malformed event and isolates a listener that throws', async () => {
        let receive: ((message: unknown) => void) | undefined;
        let nextId = 0;
        const sent: PluginUiHostApiWireEnvelopeV1[] = [];
        const api = await createPluginUiHostApiClientFromTransport({
            authorPlugin: { id: 'com.acme.fixture', version: '1.0.0' },
            identity,
            createRequestId: () => `request-${++nextId}`,
            createSubscriptionId: () => `subscription-${nextId}`,
            transport: {
                send(message) {
                    sent.push(message);
                    if (message.kind === 'negotiate') receive?.({
                        wireVersion: 1, kind: 'negotiated', identity, apiVersion: PLUGIN_UI_HOST_API_VERSION_V1,
                        methods: ['context', 'watchContext', 'diagnostic'],
                    });
                },
                subscribe(listener) { receive = listener; return { dispose: () => undefined }; },
            },
        });

        const admit = () => {
            const subscribe = sent.filter((message) => message.kind === 'subscribe').at(-1);
            receive?.({
                wireVersion: 1, kind: 'result', identity,
                requestId: subscribe && 'requestId' in subscribe ? subscribe.requestId : '',
                method: 'watchContext',
            });
            return subscribe && 'subscriptionId' in subscribe ? subscribe.subscriptionId : '';
        };

        let throwingDeliveries = 0;
        const throwing = api.watchContext(() => {
            throwingDeliveries += 1;
            throw new Error('author listener failed');
        });
        const throwingId = admit();
        await throwing;
        expect(() => receive?.({
            wireVersion: 1, kind: 'subscription', identity,
            subscriptionId: throwingId, event: { surface, activity: { active: true } },
        })).not.toThrow();
        expect(throwingDeliveries).toBe(1);
        // The listener failure is isolated: the subscription stays live.
        receive?.({
            wireVersion: 1, kind: 'subscription', identity,
            subscriptionId: throwingId, event: { surface, activity: { active: true } },
        });
        expect(throwingDeliveries).toBe(2);

        let malformedDeliveries = 0;
        const malformed = api.watchContext(() => { malformedDeliveries += 1; });
        const malformedId = admit();
        await malformed;
        expect(() => receive?.({
            wireVersion: 1, kind: 'subscription', identity,
            subscriptionId: malformedId, event: { ...surface, unexpected: true },
        })).not.toThrow();
        expect(malformedDeliveries).toBe(0);
        // A malformed event terminates THAT subscription: a following valid
        // event is not delivered, and the host was told to retire it.
        receive?.({
            wireVersion: 1, kind: 'subscription', identity,
            subscriptionId: malformedId, event: { surface, activity: { active: true } },
        });
        expect(malformedDeliveries).toBe(0);
        expect(sent.filter((message) => message.kind === 'disposeHostResource')).toHaveLength(1);
    });

    it('accepts late negotiation beyond the former default and retires the exact cancelled transport', async () => {
        vi.useFakeTimers();
        let receive: ((message: unknown) => void) | undefined;
        const disposal = vi.fn();
        const cancellation = new AbortController();
        const disconnected = vi.fn();
        const pending = createPluginUiHostApiClientFromTransport({
            identity,
            signal: cancellation.signal,
            onDisconnected: disconnected,
            transport: {
                send(message) {
                    if (message.kind === 'request' && message.method === 'context') {
                        receive?.({
                            wireVersion: 1, kind: 'result', identity,
                            requestId: message.requestId, method: 'context',
                            result: { surface, activity: { active: true } },
                        });
                    }
                },
                subscribe(listener) { receive = listener; return { dispose: disposal }; },
            },
        });
        const settlements: unknown[] = [];
        void pending.then((value) => settlements.push(value), (error: unknown) => settlements.push(error));
        await vi.advanceTimersByTimeAsync(30_001);
        expect(settlements).toEqual([]);
        receive?.({ wireVersion: 1, kind: 'negotiated', identity, apiVersion: PLUGIN_UI_HOST_API_VERSION_V1, methods: ['context'],  });
        const api = await pending;
        await expect(api.context()).resolves.toEqual(surface);
        cancellation.abort();
        expect(disposal).toHaveBeenCalledOnce();
        expect(disconnected).toHaveBeenCalledWith('aborted');
        await expect(api.context()).rejects.toMatchObject({ code: 'ui_host_unavailable' });
        vi.useRealTimers();
    });

    it('fails boundedly when an explicit caller handshake budget expires', async () => {
        vi.useFakeTimers();
        const pending = createPluginUiHostApiClientFromTransport({
            authorPlugin: { id: 'com.acme.fixture', version: '1.0.0' },
            identity,
            negotiationTimeoutMs: 25,
            transport: {
                send: () => undefined,
                subscribe: () => ({ dispose: () => undefined }),
            },
        });
        const error = pending.catch((cause: unknown) => cause);
        await vi.advanceTimersByTimeAsync(25);
        await expect(error).resolves.toMatchObject({ code: 'negotiation_timeout' });
    });

    it('handles a sticky disconnect replayed during transport subscription', async () => {
        await expect(createPluginUiHostApiClientFromTransport({
            authorPlugin: { id: 'com.acme.fixture', version: '1.0.0' },
            identity,
            transport: {
                send: () => undefined,
                subscribe(listener) {
                    listener({ wireVersion: 1, kind: 'disconnected', identity, reason: 'already_offline' });
                    return { dispose: () => undefined };
                },
            },
        })).rejects.toMatchObject({ code: 'already_offline' });
    });

    it('cancels pending negotiation and ignores a late host response', async () => {
        let receive: ((message: unknown) => void) | undefined;
        const disposal = vi.fn();
        const cancellation = new AbortController();
        const disconnected = vi.fn();
        const pending = createPluginUiHostApiClientFromTransport({
            identity, signal: cancellation.signal, onDisconnected: disconnected,
            transport: {
                send: () => undefined,
                subscribe(listener) { receive = listener; return { dispose: disposal }; },
            },
        });
        const error = pending.catch((cause: unknown) => cause);
        cancellation.abort();
        await expect(error).resolves.toMatchObject({ code: 'aborted' });
        receive?.({ wireVersion: 1, kind: 'negotiated', identity, apiVersion: PLUGIN_UI_HOST_API_VERSION_V1, methods: ['context'],  });
        expect(disposal).toHaveBeenCalledOnce();
        expect(disconnected.mock.calls).toEqual([['aborted']]);
    });

    it('fails closed when an injected request-id generator repeats an in-flight id', async () => {
        let receive: ((message: unknown) => void) | undefined;
        const sent: PluginUiHostApiWireEnvelopeV1[] = [];
        const api = await createPluginUiHostApiClientFromTransport({
            authorPlugin: { id: 'com.acme.fixture', version: '1.0.0' },
            identity,
            createRequestId: () => 'repeated',
            transport: {
                subscribe(listener) { receive = listener; return { dispose: () => undefined }; },
                send(message) {
                    sent.push(message);
                    if (message.kind === 'negotiate') receive?.({
                        wireVersion: 1, kind: 'negotiated', identity, apiVersion: PLUGIN_UI_HOST_API_VERSION_V1,
                        methods: ['executeAction'],
                    });
                },
            },
        });
        const first = api.executeAction('first', null);
        const second = api.executeAction('second', null);
        await expect(second).rejects.toMatchObject({ code: 'duplicate_request_id' });
        expect(sent.filter((message) => message.kind === 'request')).toHaveLength(1);
        receive?.({ wireVersion: 1, kind: 'result', identity, requestId: 'repeated', method: 'executeAction', result: null });
        await expect(first).resolves.toBeNull();
    });

    it('never reuses a settled request id that a late response could target', async () => {
        let receive: ((message: unknown) => void) | undefined;
        const sent: PluginUiHostApiWireEnvelopeV1[] = [];
        const api = await createPluginUiHostApiClientFromTransport({
            authorPlugin: { id: 'com.acme.fixture', version: '1.0.0' },
            identity,
            createRequestId: () => 'settled-id',
            transport: {
                subscribe(listener) { receive = listener; return { dispose: () => undefined }; },
                send(message) {
                    sent.push(message);
                    if (message.kind === 'negotiate') receive?.({
                        wireVersion: 1, kind: 'negotiated', identity, apiVersion: PLUGIN_UI_HOST_API_VERSION_V1,
                        methods: ['executeAction'],
                    });
                },
            },
        });
        const first = api.executeAction('first', null);
        receive?.({ wireVersion: 1, kind: 'result', identity, requestId: 'settled-id', method: 'executeAction', result: null });
        await expect(first).resolves.toBeNull();
        await expect(api.executeAction('second', null)).rejects.toMatchObject({ code: 'duplicate_request_id' });
        expect(sent.filter((message) => message.kind === 'request')).toHaveLength(1);
    });

    it('admits version-only negotiation and validates the current context read', async () => {
        let transportDisposals = 0;
        let receive: ((message: unknown) => void) | undefined;
        const malformedSurface = { ...surface, session: { id: 42 }, ambientCredential: 'secret' };
        const api = await createPluginUiHostApiClientFromTransport({
            authorPlugin: { id: 'com.acme.fixture', version: '1.0.0' },
            identity,
            transport: {
                subscribe(listener) {
                    receive = listener;
                    queueMicrotask(() => listener({
                        wireVersion: 1, kind: 'negotiated', identity, apiVersion: PLUGIN_UI_HOST_API_VERSION_V1,
                        methods: ['context'],
                    }));
                    return { dispose: () => { transportDisposals += 1; } };
                },
                send(message) {
                    if (message.kind === 'request') receive?.({
                        wireVersion: 1, kind: 'result', identity, requestId: message.requestId,
                        method: message.method, result: { surface: malformedSurface, activity: { active: true } },
                    });
                },
            },
        });
        expect(api.version().apiVersion).toBe(PLUGIN_UI_HOST_API_VERSION_V1);
        await expect(api.context()).rejects.toMatchObject({ code: 'invalid_payload' });
        expect(transportDisposals).toBe(0);
    });

    it('never abandons a human-held operation on the handshake deadline', async () => {
        vi.useFakeTimers();
        let receive: ((message: unknown) => void) | undefined;
        const sent: PluginUiHostApiWireEnvelopeV1[] = [];
        const api = await createPluginUiHostApiClientFromTransport({
            authorPlugin: { id: 'com.acme.fixture', version: '1.0.0' },
            identity,
            negotiationTimeoutMs: 25,
            createRequestId: () => 'human-held-request',
            transport: {
                subscribe(listener) { receive = listener; return { dispose: () => undefined }; },
                send(message) {
                    sent.push(message);
                    if (message.kind === 'negotiate') receive?.({
                        wireVersion: 1, kind: 'negotiated', identity, apiVersion: PLUGIN_UI_HOST_API_VERSION_V1,
                        methods: ['selectActionInput'],
                    });
                },
            },
        });
        const settlements: string[] = [];
        const selection = api.selectActionInput({
            hostAction: { action: 'session.spawn_new', projection: 'serverStartDraft' },
        }).then(
            () => 'resolved',
            (error: unknown) => `rejected:${(error as { code?: string }).code ?? 'unknown'}`,
        );
        void selection.then((label) => { settlements.push(label); });
        // A person reading and filling the form takes far longer than any
        // handshake budget. The host still owns the answer.
        await vi.advanceTimersByTimeAsync(10 * 60_000);
        expect(settlements).toEqual([]);
        expect(sent.map((message) => message.kind)).toEqual(['negotiate', 'request']);
        receive?.({
            wireVersion: 1, kind: 'result', identity, requestId: 'human-held-request',
            method: 'selectActionInput', result: { kind: 'cancelled' },
        });
        await expect(selection).resolves.toBe('resolved');
    });

    it('forwards cancellation for an in-flight domain operation before rejecting locally', async () => {
        let receive: ((message: unknown) => void) | undefined;
        const sent: PluginUiHostApiWireEnvelopeV1[] = [];
        const controller = new AbortController();
        const api = await createPluginUiHostApiClientFromTransport({
            authorPlugin: { id: 'com.acme.fixture', version: '1.0.0' },
            identity,
            createRequestId: () => 'cancelled-request',
            transport: {
                subscribe(listener) { receive = listener; return { dispose: () => undefined }; },
                send(message) {
                    sent.push(message);
                    if (message.kind === 'negotiate') receive?.({
                        wireVersion: 1, kind: 'negotiated', identity, apiVersion: PLUGIN_UI_HOST_API_VERSION_V1,
                        methods: ['executeAction'],
                    });
                },
            },
        });
        const operation = api.executeAction('slow-action', null, { signal: controller.signal });
        controller.abort();
        await expect(operation).rejects.toMatchObject({ code: 'aborted' });
        expect(sent.map((message) => message.kind)).toEqual(['negotiate', 'request', 'cancel']);
    });

    // The hosted-web carrier settles caller withdrawal promptly for EVERY
    // method — this matrix pins that policy across the settlement families
    // (an outward navigation, an Action execution, a Composer transaction, a
    // decision, a read, and an outward effect), mirroring the direct RN
    // carrier's matrix so neither carrier can regress to a per-method
    // allowlist. Probes are named here but classified by the canonical
    // outward-effect owner on the RN side; this client has no per-method
    // settlement policy to duplicate.
    it.each([
        {
            method: 'openNewSession',
            invoke: (api: Awaited<ReturnType<typeof createPluginUiHostApiClientFromTransport>>, signal: AbortSignal) =>
                api.openNewSession({ prompt: 'Repair CI' }, { signal }),
        },
        {
            method: 'executeAction',
            invoke: (api: Awaited<ReturnType<typeof createPluginUiHostApiClientFromTransport>>, signal: AbortSignal) =>
                api.executeAction('slow-action', null, { signal }),
        },
        {
            method: 'applyComposer',
            invoke: (api: Awaited<ReturnType<typeof createPluginUiHostApiClientFromTransport>>, signal: AbortSignal) =>
                api.applyComposer(
                    { kind: 'session', sessionId: 'session-1' },
                    { expectedRevision: 3, operations: [{ kind: 'text.clear' }] },
                    { signal },
                ),
        },
        {
            method: 'confirm',
            invoke: (api: Awaited<ReturnType<typeof createPluginUiHostApiClientFromTransport>>, signal: AbortSignal) =>
                api.confirm('Delete the preview?', { signal }),
        },
        {
            method: 'readResource',
            invoke: (api: Awaited<ReturnType<typeof createPluginUiHostApiClientFromTransport>>, signal: AbortSignal) =>
                api.readResource('plugin.preview.resource', { signal }),
        },
        {
            method: 'openSurface',
            invoke: (api: Awaited<ReturnType<typeof createPluginUiHostApiClientFromTransport>>, signal: AbortSignal) =>
                api.openSurface('plugin.preview.details', undefined, { signal }),
        },
    ] as const)('cancels a parked $method at caller withdrawal and ignores the late host answer', async ({ method, invoke }) => {
        let receive: ((message: unknown) => void) | undefined;
        const sent: PluginUiHostApiWireEnvelopeV1[] = [];
        const controller = new AbortController();
        let requestSequence = 0;
        const api = await createPluginUiHostApiClientFromTransport({
            authorPlugin: { id: 'com.acme.fixture', version: '1.0.0' },
            identity,
            createRequestId: () => `withdrawal-${method}-${++requestSequence}`,
            transport: {
                subscribe(listener) { receive = listener; return { dispose: () => undefined }; },
                send(message) {
                    sent.push(message);
                    if (message.kind === 'negotiate') {
                        receive?.({
                            wireVersion: 1, kind: 'negotiated', identity, apiVersion: PLUGIN_UI_HOST_API_VERSION_V1,
                            methods: ['openNewSession', 'executeAction', 'applyComposer', 'confirm', 'readResource', 'openSurface'],
                        });
                    }
                },
            },
        });

        const operation = invoke(api, controller.signal);
        controller.abort();
        await expect(operation).rejects.toMatchObject({ code: 'aborted' });

        // Withdrawal is forwarded to the host beside the prompt local
        // settlement, and a host answer that arrives after it is inert.
        expect(sent.filter((message) => message.kind === 'cancel')).toHaveLength(1);
        const requestEnvelope = sent.find((message) => message.kind === 'request' && message.method === method);
        expect(requestEnvelope).toBeDefined();
        if (requestEnvelope?.kind !== 'request') throw new Error('request envelope missing');
        receive?.({
            wireVersion: 1, kind: 'result', identity,
            requestId: requestEnvelope.requestId,
            method,
            result: null,
        });
        await expect(operation).rejects.toMatchObject({ code: 'aborted' });
    });

    it('preserves shared PluginError details, remediation, and diagnostics from the wire', async () => {
        let receive: ((message: unknown) => void) | undefined;
        const api = await createPluginUiHostApiClientFromTransport({
            authorPlugin: { id: 'com.acme.fixture', version: '1.0.0' },
            identity,
            createRequestId: () => 'error-request',
            transport: {
                subscribe(listener) { receive = listener; return { dispose: () => undefined }; },
                send(message) {
                    if (message.kind === 'negotiate') receive?.({
                        wireVersion: 1, kind: 'negotiated', identity, apiVersion: PLUGIN_UI_HOST_API_VERSION_V1,
                        methods: ['executeAction'],
                    });
                },
            },
        });
        const operation = api.executeAction('restricted-action', null);
        receive?.({
            wireVersion: 1,
            kind: 'error',
            identity,
            requestId: 'error-request',
            method: 'executeAction',
            error: {
                name: 'PluginError',
                code: 'permission_denied',
                retryable: false,
                details: { permission: 'clipboard' },
                remediation: { kind: 'openSettings', path: 'plugins.permissions' },
                diagnostics: [{ code: 'permission_denied', severity: 'warning', message: 'Permission is required.' }],
            },
        });

        const failure = await operation.catch((error: unknown) => error);

        expect(isPluginError(failure)).toBe(true);
        expect(failure).toMatchObject({
            name: 'PluginError',
            code: 'permission_denied',
            retryable: false,
            details: { permission: 'clipboard' },
            remediation: { kind: 'openSettings', path: 'plugins.permissions' },
            diagnostics: [{ code: 'permission_denied', severity: 'warning' }],
            data: {
                name: 'PluginError',
                code: 'permission_denied',
                retryable: false,
                details: { permission: 'clipboard' },
                remediation: { kind: 'openSettings', path: 'plugins.permissions' },
                diagnostics: [{ code: 'permission_denied', severity: 'warning' }],
            },
        });
    });

    it('does not correlate an error response to a request for a different method', async () => {
        let receive: ((message: unknown) => void) | undefined;
        const api = await createPluginUiHostApiClientFromTransport({
            authorPlugin: { id: 'com.acme.fixture', version: '1.0.0' },
            identity,
            createRequestId: () => 'mismatched-error-request',
            transport: {
                subscribe(listener) { receive = listener; return { dispose: () => undefined }; },
                send(message) {
                    if (message.kind === 'negotiate') receive?.({
                        wireVersion: 1, kind: 'negotiated', identity, apiVersion: PLUGIN_UI_HOST_API_VERSION_V1,
                        methods: ['executeAction', 'readClipboard'],
                    });
                },
            },
        });
        const operation = api.executeAction('action', null);
        receive?.({
            wireVersion: 1,
            kind: 'error',
            identity,
            requestId: 'mismatched-error-request',
            method: 'readClipboard',
            error: { name: 'PluginError', code: 'clipboard_denied' },
        });

        await expect(operation).rejects.toMatchObject({ code: 'invalid_response_method' });
    });

    it('throws typed unavailability for subscriptions instead of returning a silent no-op', async () => {
        let receive: ((message: unknown) => void) | undefined;
        const api = await createPluginUiHostApiClientFromTransport({
            authorPlugin: { id: 'com.acme.fixture', version: '1.0.0' },
            identity,
            transport: {
                subscribe(listener) { receive = listener; return { dispose: () => undefined }; },
                send(message) {
                    if (message.kind === 'negotiate') receive?.({
                        wireVersion: 1, kind: 'negotiated', identity, apiVersion: PLUGIN_UI_HOST_API_VERSION_V1,
                        methods: ['context'],
                    });
                },
            },
        });
        await expect(api.watchContext(() => undefined)).rejects.toMatchObject({ code: 'unsupported_method' });
        receive?.({ wireVersion: 1, kind: 'disconnected', identity, reason: 'daemon_offline' });
        await expect(api.watchContext(() => undefined)).rejects.toMatchObject({ code: 'ui_host_unavailable' });
    });

    it('qualifies bare destinations to the caller and preserves explicit cross-plugin destinations for the host registry', async () => {
        const sent: PluginUiHostApiWireEnvelopeV1[] = [];
        let receive: ((message: unknown) => void) | undefined;
        const embeddedSurface = createSurfaceContextFixture({
            mount: { kind: 'embedded', role: 'detail', presentation: 'content' },
            targetedContributions: {
                target: {
                    pluginId: 'com.acme.target',
                    occurrenceId: 'target-occurrence',
                    sourceCustody: { kind: 'development', registeredRootId: 'target-root' },
                },
                points: [],
            },
        });
        const api = await createPluginUiHostApiClientFromTransport({
            authorPlugin: { id: 'com.acme.fixture', version: '1.0.0' },
            identity,
            transport: {
                subscribe(listener) { receive = listener; return { dispose: () => undefined }; },
                send(message) {
                    sent.push(message);
                    if (message.kind === 'negotiate') {
                        receive?.({
                            wireVersion: 1, kind: 'negotiated', identity, apiVersion: PLUGIN_UI_HOST_API_VERSION_V1,
                            methods: ['openSurface'],
                        });
                        return;
                    }
                    if (message.kind === 'request') {
                        receive?.({
                            wireVersion: 1, kind: 'result', identity,
                            requestId: message.requestId, method: message.method, result: null,
                        });
                    }
                },
            },
        });

        await api.openSurface('detail', { itemId: 'item-7' }, {
            subPath: 'nested/detail',
            instanceKey: 'detail-7',
            presentation: 'window',
        });
        expect(sent.at(-1)).toMatchObject({
            kind: 'request',
            method: 'openSurface',
            payload: {
                destination: { pluginId: 'com.acme.fixture', localId: 'detail' },
                input: { itemId: 'item-7' },
                subPath: 'nested/detail',
                instanceKey: 'detail-7',
                presentation: 'window',
            },
        });

        await api.openSurface({ pluginId: 'com.acme.other', localId: 'detail' });
        expect(sent.at(-1)).toMatchObject({
            kind: 'request',
            method: 'openSurface',
            payload: { destination: { pluginId: 'com.acme.other', localId: 'detail' } },
        });

        await api.openSurface({ pluginId: 'com.acme.fixture', localId: 'same-plugin-detail' });
        expect(sent.at(-1)).toMatchObject({
            kind: 'request',
            method: 'openSurface',
            payload: { destination: { pluginId: 'com.acme.fixture', localId: 'same-plugin-detail' } },
        });

        // Absent input must not be sent as an explicit key: the host distinguishes
        // "opened without input" from an author-supplied value, and a fabricated
        // `input: null` would erase that distinction (EU-5a).
        await api.openSurface('detail');
        const withoutInput = sent.at(-1) as Extract<PluginUiHostApiWireEnvelopeV1, { kind: 'request' }>;
        expect(withoutInput.payload).toEqual({
            destination: { pluginId: 'com.acme.fixture', localId: 'detail' },
        });
        expect(withoutInput.payload).not.toHaveProperty('input');
    });

    it('allows qualified destinations without inventing an installed author for local shorthand', async () => {
        const sent: PluginUiHostApiWireEnvelopeV1[] = [];
        let receive: ((message: unknown) => void) | undefined;
        const api = await createPluginUiHostApiClientFromTransport({
            identity,
            transport: {
                subscribe(listener) { receive = listener; return { dispose() {} }; },
                send(message) {
                    sent.push(message);
                    if (message.kind === 'negotiate') receive?.({
                        wireVersion: 1, kind: 'negotiated', identity, apiVersion: PLUGIN_UI_HOST_API_VERSION_V1, methods: ['openSurface'],
                    });
                    if (message.kind === 'request') receive?.({
                        wireVersion: 1, kind: 'result', identity, requestId: message.requestId, method: message.method, result: null,
                    });
                },
            },
        });
        await expect(api.openSurface('detail')).rejects.toMatchObject({ code: 'unavailable' });
        expect(sent.filter((message) => message.kind === 'request')).toHaveLength(0);
        await api.openSurface({ pluginId: 'com.acme.other', localId: 'detail' });
        expect(sent.at(-1)).toMatchObject({
            method: 'openSurface', payload: { destination: { pluginId: 'com.acme.other', localId: 'detail' } },
        });
    });

    it('opens Connected Accounts through semantic service identity without exposing a host route', async () => {
        const sent: PluginUiHostApiWireEnvelopeV1[] = [];
        let receive: ((message: unknown) => void) | undefined;
        let result: unknown = { kind: 'selected', account: {
            service: { pluginId: 'happier.scm.github', localId: 'github-account' }, accountId: 'github:work',
        } };
        const api = await createPluginUiHostApiClientFromTransport({
            authorPlugin: { id: 'com.acme.fixture', version: '1.0.0' },
            identity,
            transport: {
                subscribe(listener) { receive = listener; return { dispose: () => undefined }; },
                send(message) {
                    sent.push(message);
                    if (message.kind === 'negotiate') {
                        receive?.({
                            wireVersion: 1, kind: 'negotiated', identity, apiVersion: PLUGIN_UI_HOST_API_VERSION_V1,
                            methods: ['openConnectedAccounts'],
                        });
                        return;
                    }
                    if (message.kind === 'request') {
                        receive?.({
                            wireVersion: 1, kind: 'result', identity,
                            requestId: message.requestId, method: message.method, result,
                        });
                    }
                },
            },
        });

        await expect(api.openConnectedAccounts({
            service: { pluginId: 'happier.scm.github', localId: 'github-account' },
            accountId: 'github:work',
        })).resolves.toEqual(result);
        expect(sent.at(-1)).toMatchObject({
            kind: 'request',
            method: 'openConnectedAccounts',
            payload: {
                service: { pluginId: 'happier.scm.github', localId: 'github-account' },
                accountId: 'github:work',
            },
        });
        expect(sent.at(-1)).not.toHaveProperty('payload.route');

        await expect(api.openConnectedAccounts({ accountId: 'unqualified' } as never))
            .rejects.toMatchObject({ code: 'invalid_payload' });
        result = { kind: 'dismissed' };
        await expect(api.openConnectedAccounts()).resolves.toEqual(result);
        result = { kind: 'connected', account: { service: { pluginId: 'happier.scm.github', localId: 'github-account' }, accountId: 'github:new' } };
        await expect(api.openConnectedAccounts()).resolves.toEqual(result);
        result = { kind: 'selected', account: { service: { pluginId: 'happier.scm.github', localId: 'github-account' }, accountId: 'github:work', token: 'forbidden' } };
        await expect(api.openConnectedAccounts()).rejects.toMatchObject({ code: 'invalid_payload' });
        result = { kind: 'selected', account: { service: { pluginId: 'happier.scm.github', localId: 'github-account', token: 'forbidden' }, accountId: 'github:work' } };
        await expect(api.openConnectedAccounts()).rejects.toMatchObject({ code: 'invalid_payload' });
        result = { kind: 'dismissed', token: 'forbidden' };
        await expect(api.openConnectedAccounts()).rejects.toMatchObject({ code: 'invalid_payload' });
        result = null;
        await expect(api.openConnectedAccounts()).resolves.toBeUndefined();
        result = undefined;
        await expect(api.openConnectedAccounts()).resolves.toBeUndefined();
    });

    it('replaces the page location through the host and renders the location the host settled on', async () => {
        const sent: PluginUiHostApiWireEnvelopeV1[] = [];
        let receive: ((message: unknown) => void) | undefined;
        const api = await createPluginUiHostApiClientFromTransport({
            authorPlugin: { id: 'com.acme.fixture', version: '1.0.0' },
            identity,
            transport: {
                subscribe(listener) { receive = listener; return { dispose: () => undefined }; },
                send(message) {
                    sent.push(message);
                    if (message.kind === 'negotiate') {
                        receive?.({
                            wireVersion: 1, kind: 'negotiated', identity, apiVersion: PLUGIN_UI_HOST_API_VERSION_V1,
                            methods: ['replacePageLocation'],
                        });
                        return;
                    }
                    if (message.kind === 'request') {
                        receive?.({
                            wireVersion: 1, kind: 'result', identity,
                            requestId: message.requestId, method: message.method,
                            // The host settles on its own canonical location, which
                            // is deliberately NOT the string the caller sent.
                            result: { subPath: 'entries/7' },
                        });
                    }
                },
            },
        });

        await expect(api.replacePageLocation('/entries/7/', { backLocation: '/entries/' }))
            .resolves.toEqual({ subPath: 'entries/7' });
        expect(sent.at(-1)).toMatchObject({
            kind: 'request',
            method: 'replacePageLocation',
            payload: { subPath: 'entries/7', backLocation: 'entries' },
        });

        // No declared Back step must not be sent as an explicit key: the host
        // distinguishes "this location has no Back step" from a nominated one.
        await api.replacePageLocation('');
        const withoutBack = sent.at(-1) as Extract<PluginUiHostApiWireEnvelopeV1, { kind: 'request' }>;
        expect(withoutBack.payload).toEqual({ subPath: '' });
        expect(withoutBack.payload).not.toHaveProperty('backLocation');

        // A location the page could never navigate to is refused before it
        // reaches the host, so an escape attempt never becomes a route.
        await expect(api.replacePageLocation('../escape')).rejects.toMatchObject({ code: 'invalid_payload' });
        await expect(api.replacePageLocation('ok', { backLocation: '../escape' }))
            .rejects.toMatchObject({ code: 'invalid_payload' });
    });

    it('refuses a page-location settlement the host did not answer with a canonical location', async () => {
        let receive: ((message: unknown) => void) | undefined;
        const api = await createPluginUiHostApiClientFromTransport({
            authorPlugin: { id: 'com.acme.fixture', version: '1.0.0' },
            identity,
            transport: {
                subscribe(listener) { receive = listener; return { dispose: () => undefined }; },
                send(message) {
                    if (message.kind === 'negotiate') {
                        receive?.({
                            wireVersion: 1, kind: 'negotiated', identity, apiVersion: PLUGIN_UI_HOST_API_VERSION_V1,
                            methods: ['replacePageLocation'],
                        });
                        return;
                    }
                    if (message.kind === 'request') {
                        receive?.({
                            wireVersion: 1, kind: 'result', identity,
                            requestId: message.requestId, method: message.method, result: null,
                        });
                    }
                },
            },
        });

        await expect(api.replacePageLocation('a')).rejects.toMatchObject({ code: 'invalid_payload' });
    });

    it('does not expose an unadvertised context method after negotiation', async () => {
        let receive: ((message: unknown) => void) | undefined;
        const api = await createPluginUiHostApiClientFromTransport({
            authorPlugin: { id: 'com.acme.fixture', version: '1.0.0' },
            identity,
            transport: {
                subscribe(listener) { receive = listener; return { dispose: () => undefined }; },
                send(message) {
                    if (message.kind === 'negotiate') receive?.({
                        wireVersion: 1, kind: 'negotiated', identity, apiVersion: PLUGIN_UI_HOST_API_VERSION_V1, methods: [],
                    });
                },
            },
        });

        await expect(api.context()).rejects.toMatchObject({ code: 'unsupported_method' });
    });

    it('rejects a negotiated domain API major that the client cannot implement', async () => {
        await expect(createPluginUiHostApiClientFromTransport({
            authorPlugin: { id: 'com.acme.fixture', version: '1.0.0' },
            identity,
            transport: {
                subscribe(listener) {
                    queueMicrotask(() => listener({
                        wireVersion: 1, kind: 'negotiated', identity, apiVersion: '2.0.0',
                        methods: ['context'],
                    }));
                    return { dispose: () => undefined };
                },
                send: () => undefined,
            },
        })).rejects.toMatchObject({ code: 'incompatible_api_version' });
    });

    it('fails closed when a transport tries to renegotiate the same generation', async () => {
        await expect(createPluginUiHostApiClientFromTransport({
            authorPlugin: { id: 'com.acme.fixture', version: '1.0.0' },
            identity,
            transport: {
                subscribe(listener) {
                    queueMicrotask(() => {
                        listener({ wireVersion: 1, kind: 'negotiated', identity, apiVersion: PLUGIN_UI_HOST_API_VERSION_V1, methods: ['context'],  });
                        listener({ wireVersion: 1, kind: 'negotiated', identity, apiVersion: PLUGIN_UI_HOST_API_VERSION_V1, methods: ['context'],  });
                    });
                    return { dispose: () => undefined };
                },
                send: () => undefined,
            },
        })).rejects.toMatchObject({ code: 'invalid_negotiation' });
    });

    it('omits saving when a read-only mount or an older host does not advertise it', async () => {
        for (const apiVersion of ['1.11.0', PLUGIN_UI_HOST_API_VERSION_V1] as const) {
            let receive: ((message: unknown) => void) | undefined;
            const api = await createPluginUiHostApiClientFromTransport({
                apiRange: apiVersion,
                authorPlugin: { id: 'com.acme.fixture', version: '1.0.0' },
                identity,
                transport: {
                    subscribe(listener) { receive = listener; return { dispose: () => undefined }; },
                    send(message) {
                        if (message.kind === 'negotiate') receive?.({
                            wireVersion: 1, kind: 'negotiated', identity, apiVersion,
                            methods: ['statOpenableContent', 'readOpenableContent'],
                        });
                    },
                },
            });
            expect(api.saveOpenableContent).toBeUndefined();
        }
    });

    it('transports only an opaque openable-content ref for stat, read, and save', async () => {
        let receive: ((message: unknown) => void) | undefined;
        let requestNumber = 0;
        const sent: PluginUiHostApiWireEnvelopeV1[] = [];
        const ref = { kind: 'workspaceFile', handle: 'mount_ABC-123' } as const;
        const api = await createPluginUiHostApiClientFromTransport({
            authorPlugin: { id: 'com.acme.fixture', version: '1.0.0' },
            identity,
            createRequestId: () => `openable-${++requestNumber}`,
            transport: {
                subscribe(listener) { receive = listener; return { dispose: () => undefined }; },
                send(message) {
                    sent.push(message);
                    if (message.kind === 'negotiate') receive?.({
                        wireVersion: 1, kind: 'negotiated', identity, apiVersion: PLUGIN_UI_HOST_API_VERSION_V1,
                        methods: ['statOpenableContent', 'readOpenableContent', 'saveOpenableContent'],
                    });
                },
            },
        });

        const stat = api.statOpenableContent(ref);
        expect(sent.at(-1)).toMatchObject({
            kind: 'request',
            method: 'statOpenableContent',
            payload: { ref },
        });
        receive?.({
            wireVersion: 1, kind: 'result', identity, requestId: 'openable-1', method: 'statOpenableContent',
            result: {
                status: 'ready', contentClass: 'text', mimeType: 'text/markdown', extension: '.md',
                sizeBytes: 12, revision: 'revision-1',
            },
        });
        await expect(stat).resolves.toEqual({
            status: 'ready', contentClass: 'text', mimeType: 'text/markdown', extension: '.md',
            sizeBytes: 12, revision: 'revision-1',
        });

        const read = api.readOpenableContent({ ref, expectedRevision: 'revision-1' });
        expect(sent.at(-1)).toMatchObject({
            kind: 'request',
            method: 'readOpenableContent',
            payload: { ref, expectedRevision: 'revision-1' },
        });
        receive?.({
            wireVersion: 1, kind: 'result', identity, requestId: 'openable-2', method: 'readOpenableContent',
            result: {
                status: 'ready', revision: 'revision-1', content: { kind: 'utf8', text: 'hello world' },
            },
        });
        await expect(read).resolves.toEqual({
            status: 'ready', revision: 'revision-1', content: { kind: 'utf8', text: 'hello world' },
        });

        const malformed = api.readOpenableContent({ ref, expectedRevision: 'revision-1' });
        receive?.({
            wireVersion: 1, kind: 'result', identity, requestId: 'openable-3', method: 'readOpenableContent',
            result: {
                status: 'ready', revision: 'revision-1', content: { kind: 'utf8', text: 'hello world' },
                absolutePath: '/private/workspace/notes.md',
            },
        });
        await expect(malformed).rejects.toMatchObject({ code: 'invalid_payload' });

        const payload = { ref, expectedRevision: 'revision-1', base64: 'aGVsbG8=', as: 'copy', copyNameSuffix: ', with changes' } as const;
        const save = api.saveOpenableContent?.(payload);
        expect(sent.at(-1)).toMatchObject({ kind: 'request', method: 'saveOpenableContent', payload });
        const unconfirmed = { status: 'unconfirmed', current: 'original', canApplyAgain: true };
        receive?.({
            wireVersion: 1, kind: 'result', identity, requestId: 'openable-4', method: 'saveOpenableContent',
            result: unconfirmed,
        });
        await expect(save).resolves.toEqual(unconfirmed);

        const saveAgainstOlderHost = api.saveOpenableContent?.(payload);
        receive?.({
            wireVersion: 1, kind: 'result', identity, requestId: 'openable-5', method: 'saveOpenableContent',
            result: { status: 'changed' },
        });
        await expect(saveAgainstOlderHost).resolves.toEqual({ status: 'changed' });
    });

    it('rejects malformed resource bytes instead of silently decoding corrupted base64', async () => {
        let receive: ((message: unknown) => void) | undefined;
        const api = await createPluginUiHostApiClientFromTransport({
            authorPlugin: { id: 'com.acme.fixture', version: '1.0.0' },
            identity,
            createRequestId: () => 'resource-request',
            transport: {
                subscribe(listener) { receive = listener; return { dispose: () => undefined }; },
                send(message) {
                    if (message.kind === 'negotiate') receive?.({
                        wireVersion: 1, kind: 'negotiated', identity, apiVersion: PLUGIN_UI_HOST_API_VERSION_V1,
                        methods: ['readResource'],
                    });
                },
            },
        });
        const resource = api.readResource('logo');
        receive?.({
            wireVersion: 1, kind: 'result', identity, requestId: 'resource-request', method: 'readResource',
            result: { contentType: 'image/png', digest: `sha256:${'a'.repeat(64)}`, bytesBase64: '***' },
        });
        await expect(resource).rejects.toMatchObject({ code: 'invalid_payload' });
    });

    it('retains content and digest only from the exact resource-watch acknowledgement', async () => {
        let receive: ((message: unknown) => void) | undefined;
        let requestNumber = 0;
        let subscriptionNumber = 0;
        const sent: PluginUiHostApiWireEnvelopeV1[] = [];
        const api = await createPluginUiHostApiClientFromTransport({
            authorPlugin: { id: 'com.acme.fixture', version: '1.0.0' },
            identity,
            createRequestId: () => `resource-watch-request-${++requestNumber}`,
            createSubscriptionId: () => `resource-watch-subscription-${++subscriptionNumber}`,
            transport: {
                subscribe(listener) { receive = listener; return { dispose: () => undefined }; },
                send(message) {
                    sent.push(message);
                    if (message.kind === 'negotiate') receive?.({
                        wireVersion: 1,
                        kind: 'negotiated',
                        identity,
                        apiVersion: PLUGIN_UI_HOST_API_VERSION_V1,
                        methods: ['watchResource'],
                    });
                },
            },
        });

        const establish = async (resultFor: (subscriptionId: string) => unknown) => {
            const establishing = api.watchResource('live-status', () => undefined);
            const request = sent.filter((message) => (
                message.kind === 'subscribe' && message.method === 'watchResource'
            )).at(-1);
            if (!request || request.kind !== 'subscribe') {
                throw new Error('watchResource was not established');
            }
            receive?.({
                wireVersion: 1,
                kind: 'result',
                identity,
                requestId: request.requestId,
                method: request.method,
                result: resultFor(request.subscriptionId),
            });
            return await establishing;
        };

        const digest = `sha256:${'a'.repeat(64)}`;
        const admitted = await establish((subscriptionId) => ({ subscriptionId, digest }));
        expect(admitted).toMatchObject({ admittedDigest: digest, subscriptionId: 'resource-watch-subscription-1' });

        // A host result is only a baseline for the subscription it actually
        // admitted. Keeping either of these would let an unrelated/malformed
        // acknowledgement suppress the Resource store's required resync.
        const mismatched = await establish(() => ({ subscriptionId: 'another-watch', digest }));
        expect(mismatched).not.toHaveProperty('admittedDigest');
        const contentDigest = 'sha256:44136fa355b3678a1146ad16f7e8649e94fb4fc21fe77e8310c060f61caaff8a';
        const initialContent = { contentType: 'application/json', digest: contentDigest, bytesBase64: 'e30=' };
        const snapshot = await establish((subscriptionId) => ({ subscriptionId, digest: contentDigest, initialContent }));
        expect(snapshot).toMatchObject({
            admittedDigest: contentDigest,
            initialSnapshot: { contentType: 'application/json', digest: contentDigest, bytes: Uint8Array.of(123, 125) },
        });
        expect(admitted).not.toHaveProperty('initialSnapshot');
        const corrupt = await establish((subscriptionId) => ({
            subscriptionId, digest: contentDigest, initialContent: { ...initialContent, bytesBase64: 'ZXJyb3I=' },
        }));
        expect(corrupt).not.toHaveProperty('initialSnapshot');
        snapshot.dispose();
        corrupt.dispose();
        const malformed = await establish((subscriptionId) => ({ subscriptionId, digest: 'not-a-digest' }));
        expect(malformed).not.toHaveProperty('admittedDigest');

        admitted.dispose();
        mismatched.dispose();
        malformed.dispose();
    });

    it('rejects unknown resource result and event fields at the domain boundary', async () => {
        let receive: ((message: unknown) => void) | undefined;
        let nextId = 0;
        const sent: PluginUiHostApiWireEnvelopeV1[] = [];
        const api = await createPluginUiHostApiClientFromTransport({
            authorPlugin: { id: 'com.acme.fixture', version: '1.0.0' },
            identity,
            createRequestId: () => `strict-resource-${++nextId}`,
            createSubscriptionId: () => 'strict-resource-subscription',
            transport: {
                subscribe(listener) { receive = listener; return { dispose: () => undefined }; },
                send(message) {
                    sent.push(message);
                    // This mount installed `readResource` only, which is what
                    // makes the `unsupported_method` control below decisive.
                    if (message.kind === 'negotiate') receive?.({
                        wireVersion: 1, kind: 'negotiated', identity, apiVersion: PLUGIN_UI_HOST_API_VERSION_V1,
                        methods: ['readResource'],
                    });
                },
            },
        });
        const resource = api.readResource('logo');
        receive?.({
            wireVersion: 1, kind: 'result', identity, requestId: 'strict-resource-1', method: 'readResource',
            result: { contentType: 'image/png', digest: `sha256:${'a'.repeat(64)}`, bytesBase64: '', ambientCredential: 'secret' },
        });
        await expect(resource).rejects.toMatchObject({ code: 'invalid_payload' });

        // EU-4b: `watchResource` is a published member, but a mount that did
        // not install it does not advertise it, so establishing one is rejected
        // as `unsupported_method` and no subscribe envelope is ever sent. The
        // `invalidated` arm's strictness stays owned by the Protocol schema, and
        // malformed-event termination plus listener isolation are proven above
        // through `watchContext`, which shares the one delivery path.
        await expect(api.watchResource('logo', () => undefined))
            .rejects.toMatchObject({ code: 'unsupported_method' });
        expect(sent.filter((message) => message.kind === 'subscribe')).toHaveLength(0);
    });

    it('fails closed when an injected subscription-id generator repeats an active id', async () => {
        let receive: ((message: unknown) => void) | undefined;
        const sent: PluginUiHostApiWireEnvelopeV1[] = [];
        let requestNumber = 0;
        const api = await createPluginUiHostApiClientFromTransport({
            authorPlugin: { id: 'com.acme.fixture', version: '1.0.0' },
            identity,
            createRequestId: () => `subscription-request-${++requestNumber}`,
            createSubscriptionId: () => 'repeated-subscription',
            transport: {
                subscribe(listener) { receive = listener; return { dispose: () => undefined }; },
                send(message) {
                    sent.push(message);
                    if (message.kind === 'negotiate') receive?.({
                        wireVersion: 1, kind: 'negotiated', identity, apiVersion: PLUGIN_UI_HOST_API_VERSION_V1,
                        methods: ['watchContext'],
                    });
                },
            },
        });
        void api.watchContext(() => undefined).catch(() => undefined);
        await expect(api.watchContext(() => undefined)).rejects.toMatchObject({ code: 'duplicate_subscription_id' });
        expect(sent.filter((message) => message.kind === 'subscribe')).toHaveLength(1);
    });
});

describe('finite Resource pages delivery', () => {
    it('decodes ordered watch pages without rereading and keeps the subscription alive until disposal', async () => {
        let receive: ((message: unknown) => void) | undefined;
        const sent: PluginUiHostApiWireEnvelopeV1[] = [];
        const api = await createPluginUiHostApiClientFromTransport({ identity,
            createRequestId: () => `pages-request-${sent.length}`,
            createSubscriptionId: () => 'pages-subscription',
            transport: {
                subscribe(listener) { receive = listener; return { dispose() {} }; },
                send(message) {
                    sent.push(message);
                    if (message.kind === 'negotiate') receive?.({ wireVersion: 1, kind: 'negotiated', identity,
                        apiVersion: PLUGIN_UI_HOST_API_VERSION_V1, methods: ['watchResource'] });
                    if (message.kind === 'subscribe') receive?.({ wireVersion: 1, kind: 'result', identity,
                        requestId: message.requestId, method: message.method, result: { subscriptionId: message.subscriptionId } });
                },
            },
        });
        const events: unknown[] = [];
        const watch = await api.watchResource('runtime-output', event => events.push(event));
        const content = (bytesBase64: string, digit: string) => ({ contentType: 'text/plain', bytesBase64,
            digest: `sha256:${digit.repeat(64)}` });
        const deliver = (event: unknown) => receive?.({ wireVersion: 1, identity, kind: 'subscription',
            subscriptionId: 'pages-subscription', event });
        deliver({ version: 1, subscriptionId: 'pages-subscription', kind: 'pages',
            pages: [content('Zmlyc3Q=', 'a'), content('c2Vjb25k', 'b')] });
        deliver({ version: 1, subscriptionId: 'pages-subscription', kind: 'pages', pages: [content('dGhpcmQ=', 'c')] });
        expect(events).toEqual([
            { version: 1, subscriptionId: 'pages-subscription', kind: 'pages', pages: [
                { contentType: 'text/plain', digest: `sha256:${'a'.repeat(64)}`, bytes: new TextEncoder().encode('first') },
                { contentType: 'text/plain', digest: `sha256:${'b'.repeat(64)}`, bytes: new TextEncoder().encode('second') },
            ] },
            { version: 1, subscriptionId: 'pages-subscription', kind: 'pages', pages: [
                { contentType: 'text/plain', digest: `sha256:${'c'.repeat(64)}`, bytes: new TextEncoder().encode('third') },
            ] },
        ]);
        expect(sent.filter(message => message.kind === 'request')).toEqual([]);
        await watch.dispose();
        expect(sent.at(-1)).toMatchObject({ kind: 'disposeHostResource', subscriptionId: 'pages-subscription' });
    });
});


describe('selected Resource input', () => {
    it('carries the same selected operand through watch admission and snapshot read', async () => {
        let receive: ((message: unknown) => void) | undefined;
        const sent: PluginUiHostApiWireEnvelopeV1[] = [];
        const api = await createPluginUiHostApiClientFromTransport({ identity, transport: {
            subscribe(listener) { receive = listener; return { dispose() {} }; },
            send(message) {
                sent.push(message);
                if (message.kind === 'negotiate') receive?.({ wireVersion: 1, kind: 'negotiated', identity,
                    apiVersion: PLUGIN_UI_HOST_API_VERSION_V1, methods: ['watchResource', 'readResource'] });
                if (message.kind === 'subscribe') receive?.({ wireVersion: 1, kind: 'result', identity,
                    requestId: message.requestId, method: message.method, result: { subscriptionId: message.subscriptionId } });
                if (message.kind === 'request') receive?.({ wireVersion: 1, kind: 'result', identity,
                    requestId: message.requestId, method: message.method, result: { contentType: 'application/json',
                        digest: `sha256:${'a'.repeat(64)}`, bytesBase64: 'e30=' } });
            },
        } });
        const input = { operation: 'describe', target: { kind: 'manual', id: 'selected' } };
        const watch = await api.watchResource('connection', () => {}, { input });
        await api.readResource('connection', { input });
        expect(sent.filter(message => message.kind === 'subscribe' || message.kind === 'request')
            .map(message => message.payload)).toEqual([
                { resource: 'connection', input }, { resource: 'connection', input },
            ]);
        watch.dispose();
    });
});
