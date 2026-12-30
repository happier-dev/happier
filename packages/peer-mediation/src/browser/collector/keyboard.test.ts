import { describe, expect, it } from 'vitest';
import { buildCooperativeNavigationRuntimeScript, buildDesktopBrowserKeyboardScript } from './build.js';
import { buildCooperativeKeyboardConfiguration } from './cooperative.js';

const config = {
    browserSessionId: 'browser', viewId: 'view', navigationGeneration: 1,
    collector: { collectorId: 'collector', nonce: 'nonce', version: '1.0.0' },
    webPostMessageTargetOrigin: 'https://host.test',
};

describe('guest browser keyboard', () => {
    it.each(['desktop', 'cooperative'] as const)('consumes an outside-editable binding only outside a field in the %s guest', (guest) => {
        const messages: unknown[] = [];
        const transport = { postMessage: (message: string) => messages.push(JSON.parse(message)) };
        const window = Object.assign(new EventTarget(), {
            ipc: transport, parent: transport, location: new URL('https://preview.test'), history: {},
        });
        const document = { readyState: 'complete' };
        const signatures = ['outsideEditable:j|shift=false|ctrl=false|meta=false|alt=false'];
        if (guest === 'desktop') {
            new Function('window', buildDesktopBrowserKeyboardScript(signatures))(window);
        } else {
            new Function('window', 'document', buildCooperativeNavigationRuntimeScript(JSON.stringify(config)))(window, document);
            window.dispatchEvent(Object.assign(new Event('message'), {
                source: transport, origin: config.webPostMessageTargetOrigin,
                data: buildCooperativeKeyboardConfiguration(config, signatures),
            }));
        }
        messages.length = 0;
        const press = (tagName: string) => {
            const event = Object.assign(new Event('keydown', { cancelable: true }), {
                key: 'j', code: 'KeyJ', repeat: false, shiftKey: false, ctrlKey: false, metaKey: false, altKey: false,
            });
            Object.defineProperty(event, 'target', { value: { tagName } });
            window.dispatchEvent(event);
            return event.defaultPrevented;
        };

        expect(press('INPUT')).toBe(false);
        expect(messages).toEqual([]);
        expect(press('BODY')).toBe(true);
        expect(messages).toEqual([expect.objectContaining({
            event: { key: 'j', code: 'KeyJ', repeat: false, isEditableTarget: false,
                modifiers: { shift: false, ctrl: false, meta: false, alt: false } },
        })]);
    });
});
