import { computePluginUiArtifactSha256DigestV1 } from '@happier-dev/protocol/plugins/ui';
import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { createValidPluginBrandPngFixture, renderScreen } from '@/dev/testkit';

const mark = vi.hoisted(() => ({ bytes: null as Uint8Array | null, release: () => {}, held: Promise.resolve() }));

// The generated inventory is the build's packaged output; its bytes are the boundary.
vi.mock('@/sync/domains/plugins/availability/generatedBundledPluginUiArtifacts', () => ({
    BUNDLED_PLUGIN_UI_APP_ARTIFACTS: [],
    BUNDLED_PLUGIN_UI_APP_DECLARATIONS: [],
    BUNDLED_PLUGIN_PACKAGED_RESOURCES: [],
    BUNDLED_PLUGIN_BRAND_MARKS: [{
        pluginId: 'happier.channel.telegram', displayName: 'Telegram', resourceId: 'brand-icon', releaseVersion: '1.0.0',
        get digest() { return computePluginUiArtifactSha256DigestV1(mark.bytes!); },
        loadBytes: async () => { await mark.held; return mark.bytes!; },
    }],
}));

import { ChannelMark } from '@/components/sessions/channelAnswers/ChannelMark';
import { clearAdmittedBundledBrandsForTests } from './installedPluginBrandPresentation';

beforeEach(() => {
    mark.bytes = createValidPluginBrandPngFixture();
    mark.held = new Promise<void>(resolve => { mark.release = resolve; });
    clearAdmittedBundledBrandsForTests();
});
afterEach(clearAdmittedBundledBrandsForTests);

it("draws a Channel's own mark where its plugin isn't installed, and no letter while that mark loads", async () => {
    const screen = await renderScreen(<ChannelMark channel="telegram" />);
    expect(screen.getTextContent()).toBe('');
    await act(async () => { mark.release(); });
    await vi.waitFor(() => expect(screen.findAllByType('Image').length).toBeGreaterThan(0));
    expect(screen.getTextContent()).toBe('');
});

it('keeps the letter of a plugin the App carries no mark for', async () => {
    const screen = await renderScreen(<ChannelMark channel="pigeon" />);
    await vi.waitFor(() => expect(screen.getTextContent()).toBe('H'));
});
