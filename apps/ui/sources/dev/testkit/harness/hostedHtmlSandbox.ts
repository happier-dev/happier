import { act, type ReactTestInstance } from 'react-test-renderer';
import { expect, vi } from 'vitest';

import { flushHookEffects } from '../hooks/flushHookEffects';

type SandboxWindow = { postMessage: ReturnType<typeof vi.fn<(message: { params: HostedHtml }, targetOrigin: string) => void>> };
type HostedHtml = Readonly<{ mode: string; html: string; sandbox: string; title: string }>;

/**
 * The browser around a sandboxed HTML guest: the App's window and the opaque sandbox page inside the frame. The page
 * asks for its document once it is ready; the host answers only that page. Call `vi.unstubAllGlobals()` afterwards.
 */
export function installHostedHtmlSandbox(origin = 'https://app.example.test') {
    const listeners = new Set<(event: unknown) => void>();
    const windows: SandboxWindow[] = [];
    vi.stubGlobal('window', {
        location: { origin, href: `${origin}/files` },
        addEventListener: (type: string, listener: (event: unknown) => void) => { if (type === 'message') listeners.add(listener); },
        removeEventListener: (_type: string, listener: (event: unknown) => void) => { listeners.delete(listener); },
    });
    const announce = async (page: SandboxWindow, from: string, notice = 'proxy-ready') => act(async () => {
        for (const listener of [...listeners]) {
            listener({ source: page, origin: from, data: { method: `ui/notifications/sandbox-${notice}` } });
        }
    });
    return {
        /** Pass to `renderScreen`: gives each mounted frame its own page. */
        renderOptions: {
            createNodeMock: (node: Readonly<{ type: unknown }>) => {
                if (node.type !== 'iframe') return null;
                const page: SandboxWindow = { postMessage: vi.fn() };
                windows.push(page);
                // The page has an origin of its own, so the browser keeps its document from the App.
                return { contentWindow: Object.defineProperty(page, 'document', { get: () => { throw new DOMException('Blocked a frame', 'SecurityError'); } }) };
            },
        },
        /** Waits for the frame and lets its page ask for the document; answers with the frame, what it received and how the document arrives. */
        async open(root: ReactTestInstance, testID: string): Promise<Readonly<{ frame: ReactTestInstance; received: HostedHtml; load: () => Promise<void> }>> {
            const frame = await vi.waitFor(async () => {
                await flushHookEffects();
                return root.findByProps({ 'data-testid': testID });
            });
            const page = windows.at(-1)!;
            page.postMessage.mockClear();
            // A message that does not come from the opaque page gets no document.
            await announce(page, origin);
            expect(page.postMessage).not.toHaveBeenCalled();
            await announce(page, 'null');
            expect(page.postMessage).toHaveBeenCalledOnce();
            return { frame, received: page.postMessage.mock.calls[0]![0].params, load: () => announce(page, 'null', 'document-loaded') };
        },
    };
}
