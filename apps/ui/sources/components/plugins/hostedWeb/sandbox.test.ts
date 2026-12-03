import { describe, expect, it } from 'vitest';

import { resolvePluginHostedWebIframeSandbox } from './sandbox';

describe('hosted web iframe sandbox', () => {
    const policy = {
        scripts: true,
        sameOrigin: false,
        popups: false,
        topNavigation: false,
        mixedContent: false,
    };

    it('permits downloads for trusted plugin-authored bundles', () => {
        expect(resolvePluginHostedWebIframeSandbox(policy, true)).toBe('allow-scripts allow-downloads');
    });

    it.each([undefined, false])('omits downloads for caller-authored HTML (pluginAuthored=%s)', (pluginAuthored) => {
        expect(resolvePluginHostedWebIframeSandbox(policy, pluginAuthored)).toBe('allow-scripts');
    });
});
