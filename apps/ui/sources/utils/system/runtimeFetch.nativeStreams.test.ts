import { EventEmitter } from 'node:events';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { installOptionalNativeModuleForTests } from '@/dev/expoModulesCoreStub';

// Expo's native event source is the OS boundary; its real JS stream stays intact.
class NativeResponsePort extends EventEmitter {
    completedData: Uint8Array<ArrayBuffer> | null = null;

    async startStreaming() { return this.completedData; }
    cancelStreaming(_reason: string) {}
}

describe('native fetch response stream termination', () => {
    let restoreNative: () => void;
    let FetchResponse: typeof import('expo/src/winter/fetch/FetchResponse').FetchResponse;

    beforeAll(async () => {
        restoreNative = installOptionalNativeModuleForTests('ExpoFetchModule', { NativeResponse: NativeResponsePort });
        ({ FetchResponse } = await import('expo/src/winter/fetch/FetchResponse'));
    });
    afterAll(() => { restoreNative?.(); });

    it.each(['completion', 'cancellation', 'buffered completion'] as const)(
        'accepts a late native completion after %s without closing the stream again',
        async terminal => {
            const response = new FetchResponse(() => {});
            // The installed native constructor supplies the event port beneath Expo's JS class.
            const native = response as unknown as NativeResponsePort;
            const bytes = new TextEncoder().encode('retained response');
            if (terminal === 'buffered completion') native.completedData = bytes;
            const reader = response.body!.getReader();
            try {
                if (terminal === 'cancellation') {
                    const pending = reader.read();
                    await reader.cancel('navigation');
                    expect(await pending).toEqual({ done: true, value: undefined });
                } else {
                    const pending = reader.read();
                    if (terminal === 'completion') native.emit('didReceiveResponseData', bytes);
                    expect(await pending).toEqual({ done: false, value: bytes });
                    if (terminal === 'completion') native.emit('didComplete');
                    expect(await reader.read()).toEqual({ done: true, value: undefined });
                }
                expect(() => native.emit('didComplete')).not.toThrow();
                expect(await reader.read()).toEqual({ done: true, value: undefined });
            } finally { reader.releaseLock(); }
        },
    );
});
