import { describe, expect, it } from 'vitest';

import { resolvePluginHostedWebFrameGrants } from './sandbox';

describe('hosted web frame grants', () => {
    const policy = {
        scripts: true,
        sameOrigin: false,
        popups: false,
        topNavigation: false,
        mixedContent: false,
    };

    it('lets trusted plugin-authored bundles download and go fullscreen', () => {
        expect(resolvePluginHostedWebFrameGrants(policy, true)).toEqual({ sandbox: 'allow-scripts allow-downloads', allow: 'fullscreen' });
    });

    it.each([undefined, false])('grants caller-authored HTML neither (pluginAuthored=%s)', (pluginAuthored) => {
        expect(resolvePluginHostedWebFrameGrants(policy, pluginAuthored)).toEqual({ sandbox: 'allow-scripts' });
    });
});
