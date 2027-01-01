import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    PLUGIN_UI_HOST_API_VERSION_V1,
    PLUGIN_UI_HOST_METHODS_V1,
    isPluginUiHostMethodSupportedInVersionV1,
    type PluginUiHostApiWireEnvelopeV1,
} from '@happier-dev/protocol/plugins/ui/client';

import { createPluginUiHostApiClientFromTransport } from './clientTransport.js';

const identity = { instanceId: 'mount-w27g', mountNonce: 'nonce-w27g' } as const;

afterEach(() => {
    vi.restoreAllMocks();
});

describe('W27-G Plugin SDK clientTransport performance contracts', () => {
    it('avoids O(M) Array.prototype.includes scans on advertised methods across repeated RPC calls', async () => {
        let receive: ((message: unknown) => void) | undefined;
        const api = await createPluginUiHostApiClientFromTransport({
            identity,
            transport: {
                subscribe(listener) {
                    receive = listener;
                    return { dispose() {} };
                },
                send(message: PluginUiHostApiWireEnvelopeV1) {
                    if (message.kind === 'negotiate') {
                        receive?.({
                            wireVersion: 1,
                            kind: 'negotiated',
                            identity,
                            apiVersion: PLUGIN_UI_HOST_API_VERSION_V1,
                            methods: PLUGIN_UI_HOST_METHODS_V1.filter(method => isPluginUiHostMethodSupportedInVersionV1(method, PLUGIN_UI_HOST_API_VERSION_V1)),
                        });
                        return;
                    }
                    if (message.kind === 'request' && message.method === 'notify') {
                        receive?.({
                            wireVersion: 1,
                            kind: 'result',
                            identity,
                            requestId: message.requestId,
                            method: 'notify',
                            result: null,
                        });
                    }
                },
            },
        });

        const advertisedMethods = api.version().methods;
        let linearMethodScans = 0;
        const originalIncludes = Array.prototype.includes;
        vi.spyOn(Array.prototype, 'includes').mockImplementation(function (this: unknown[], ...args: Parameters<typeof originalIncludes>) {
            if (this === advertisedMethods) linearMethodScans += 1;
            return originalIncludes.apply(this, args);
        });

        for (let i = 0; i < 60; i += 1) {
            await api.notify(`ping-${i}`);
        }

        expect(linearMethodScans).toBe(0);
    });

    it('avoids JSON.stringify/JSON.parse deep-clone roundtrips on submitted selectActionInput carriers', async () => {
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
        let receive: ((message: unknown) => void) | undefined;
        const api = await createPluginUiHostApiClientFromTransport({
            identity,
            transport: {
                subscribe(listener) {
                    receive = listener;
                    return { dispose() {} };
                },
                send(message: PluginUiHostApiWireEnvelopeV1) {
                    if (message.kind === 'negotiate') {
                        receive?.({
                            wireVersion: 1,
                            kind: 'negotiated',
                            identity,
                            apiVersion: PLUGIN_UI_HOST_API_VERSION_V1,
                            methods: ['selectActionInput', 'executeAction'],
                        });
                        return;
                    }
                    if (message.kind === 'request' && message.method === 'selectActionInput') {
                        receive?.({
                            wireVersion: 1,
                            kind: 'result',
                            identity,
                            requestId: message.requestId,
                            method: 'selectActionInput',
                            result: {
                                kind: 'submitted',
                                action: operation.action,
                                input: { repository: 'happier-dev/happier', options: { branch: 'main' } },
                                selection: {
                                    target: {
                                        pluginId: 'com.acme.fixture',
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
                        });
                    }
                },
            },
        });

        const stringifySpy = vi.spyOn(JSON, 'stringify');
        const parseSpy = vi.spyOn(JSON, 'parse');

        const result = await api.selectActionInput({ operation });

        expect(result.kind).toBe('submitted');
        const wholeObjectStringifies = stringifySpy.mock.calls.filter(
            ([arg]) => typeof arg === 'object' && arg !== null,
        );
        expect(wholeObjectStringifies).toHaveLength(0);
        expect(parseSpy).not.toHaveBeenCalled();
    });

    it('decodes base64 resource bytes without a redundant Uint8Array.from byte-by-byte copy', async () => {
        const rawBytes = new Uint8Array(4096);
        for (let i = 0; i < rawBytes.length; i += 1) rawBytes[i] = i & 0xff;
        const bytesBase64 = Buffer.from(rawBytes).toString('base64');

        let receive: ((message: unknown) => void) | undefined;
        const api = await createPluginUiHostApiClientFromTransport({
            identity,
            transport: {
                subscribe(listener) {
                    receive = listener;
                    return { dispose() {} };
                },
                send(message: PluginUiHostApiWireEnvelopeV1) {
                    if (message.kind === 'negotiate') {
                        receive?.({
                            wireVersion: 1,
                            kind: 'negotiated',
                            identity,
                            apiVersion: PLUGIN_UI_HOST_API_VERSION_V1,
                            methods: ['readResource'],
                        });
                        return;
                    }
                    if (message.kind === 'request' && message.method === 'readResource') {
                        receive?.({
                            wireVersion: 1,
                            kind: 'result',
                            identity,
                            requestId: message.requestId,
                            method: 'readResource',
                            result: {
                                contentType: 'application/octet-stream',
                                digest: 'sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
                                bytesBase64,
                            },
                        });
                    }
                },
            },
        });

        const uint8FromSpy = vi.spyOn(Uint8Array, 'from');
        const content = await api.readResource({ pluginId: 'acme.demo', localId: 'blob' });

        expect(content.bytes).toBeInstanceOf(Uint8Array);
        expect(content.bytes.byteLength).toBe(rawBytes.byteLength);
        expect(Buffer.compare(Buffer.from(content.bytes), Buffer.from(rawBytes))).toBe(0);
        expect(uint8FromSpy).not.toHaveBeenCalled();
    });
});
