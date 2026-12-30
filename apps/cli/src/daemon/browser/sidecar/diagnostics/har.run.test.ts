import { describe, expect, it, vi } from 'vitest';

import type { BrowserSidecarCdpEventNotification, BrowserSidecarContextCaptureSurface } from '../controlAdapter';
import { createWorkflowBrowserHarRecording } from './har';

vi.mock('@/configuration', () => ({ configuration: { filesDownloadMaxFileBytes: 4096 } }));

const page = { targetId: 'target', sessionId: 'cdp' };
const view = { browserSessionId: 'browser', viewId: 'view' };
const origin = 'https://service.test';

async function browser(recording: ReturnType<typeof createWorkflowBrowserHarRecording>, path: string, lateKey?: string) {
    let events: ((event: BrowserSidecarCdpEventNotification) => void) | undefined;
    let beforeNavigation: Parameters<NonNullable<BrowserSidecarContextCaptureSurface['subscribeBeforeNavigation']>>[0] | undefined;
    const capture = {
        resolvePageHandle: () => null,
        transport: { dispatchPageCommand: async () => ({ body: 'answer', base64Encoded: false }) },
        subscribeViewLifecycle: () => () => {},
        subscribeBeforeNavigation: (listener: NonNullable<typeof beforeNavigation>) => {
            beforeNavigation = listener;
            return () => { beforeNavigation = undefined; };
        },
        subscribeCdpEvents: (listener: NonNullable<typeof events>) => {
            events = listener;
            return () => { events = undefined; };
        },
    } satisfies BrowserSidecarContextCaptureSurface;
    const close = await recording.attach({ capture, matches: url => new URL(url).origin === origin,
        resolveInputControl: () => undefined });
    await beforeNavigation?.(view, page, {});
    events?.({ sessionId: page.sessionId, method: 'Network.requestWillBeSent', params: {
        requestId: 'request', timestamp: 1, wallTime: 1, request: { url: origin + path, method: 'GET' },
    } });
    events?.({ sessionId: page.sessionId, method: 'Network.responseReceived', params: {
        requestId: 'request', response: { status: 200, headers: lateKey ? { 'x-api-key': lateKey } : {} },
    } });
    events?.({ sessionId: page.sessionId, method: 'Network.loadingFinished', params: { requestId: 'request', timestamp: 2 } });
    await close();
}

describe('root Run HAR', () => {
    it('masks a value learned in the second Browser across both first navigations', async () => {
        const recording = createWorkflowBrowserHarRecording('outside');
        const key = 'fixture-late-credential';
        await browser(recording, '/early/' + key);
        expect(recording.count()).toBe(1);
        await browser(recording, '/later', key);
        let saved = '';
        expect(await recording.publish(async bytes => { saved = bytes; return { recordingFile: 'answers.har', hash: 'fixture' }; }))
            .toEqual({ status: 'saved', file: 'answers.har', serviceId: 'outside', count: 2 });
        expect(saved.includes(key)).toBe(false);
        expect(JSON.parse(saved).log.entries.map((entry: { request: { url: string } }) =>
            new URL(entry.request.url).pathname)).toEqual(['/early/REDACTED', '/later']);
    });

    it('refuses to publish even the earlier entries when the Run reaches the Workspace byte ceiling', async () => {
        const recording = createWorkflowBrowserHarRecording('outside');
        await browser(recording, '/' + 'a'.repeat(2200));
        expect(recording.count()).toBe(1);
        await browser(recording, '/' + 'b'.repeat(2200));
        const write = vi.fn(async () => ({ recordingFile: 'answers.har', hash: 'fixture' }));
        expect(await recording.publish(write)).toMatchObject({
            status: 'unsaved', errorCode: 'browser_request_rules_recording_unavailable',
        });
        expect(write).not.toHaveBeenCalled();
    });

    it('discards the entire recording when the Run ends without publishing', async () => {
        const recording = createWorkflowBrowserHarRecording('outside');
        await browser(recording, '/early');
        recording.dispose();
        expect(await recording.publish(async () => { throw new Error('Unexpected write'); }))
            .toMatchObject({ status: 'unsaved', errorCode: 'browser_request_rules_recording_unavailable' });
    });
});
