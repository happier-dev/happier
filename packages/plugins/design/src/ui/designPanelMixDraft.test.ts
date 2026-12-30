import type { PluginUiDeviceStateRequestV1, PluginUiHostApi } from '@happier-dev/plugin-sdk/ui';
import { expect, it } from 'vitest';

import { designPanelMixDraft } from './designPanelMixDraft.js';

it('keeps the visitor reach when a panel is reopened and refuses edits after handoff', async () => {
    let saved: Extract<PluginUiDeviceStateRequestV1, { operation: 'update' }>['initial'] | null = null;
    const host: Pick<PluginUiHostApi, 'deviceState'> = {
        async deviceState(request) {
            if (request.operation === 'update') saved = { ...(saved ?? request.initial), ...request.set };
            return { status: 'ready', value: saved };
        },
    };
    const open = () => designPanelMixDraft(host, 'session', 'panel', { signal: new AbortController().signal });
    const panel = open();
    expect((await panel.changeReach('page'))?.visitorReach).toBe('page');
    expect((await open().read())?.visitorReach).toBe('page');
    const sent: (string | undefined)[] = [];
    await open().handoffVisitorTest('release', async reach => { sent.push(reach); return true; });
    expect(sent).toEqual(['page']);
    expect((await open().read())?.visitorHandedOff).toBe(true);
    expect(await panel.changeReach('release')).toBeUndefined();
    expect((await open().read())?.visitorReach).toBe('page');
});

it('hands over what the panel shows when this device cannot read its draft', async () => {
    const panel = designPanelMixDraft({ deviceState: async () => ({ status: 'unavailable', reason: 'storage_unavailable' }) },
        'session', 'panel', { signal: new AbortController().signal });
    const sent: (string | undefined)[] = [];
    await panel.handoffVisitorTest('page', async reach => { sent.push(reach); return true; });
    expect(sent).toEqual(['page']);
});
