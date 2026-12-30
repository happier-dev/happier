import type { PluginUiDeviceStateRequestV1, PluginUiDeviceStateResultV1, PluginUiHostApi } from '@happier-dev/plugin-sdk/ui';
import { z } from 'zod/v4';

import { DesignPinnedFrameSchema } from '../artifacts/designExplore.js';
import type { DesignMixPart } from './editor/designNavigation.js';
import { DesignPanelVisitorReachSchema, type DesignPanelVisitorReach } from '../workflows/designPanelVisitorTest.js';
import { say } from './designText.js';

const draftSchema = z.object({
    selecting: z.boolean(),
    visitorReach: DesignPanelVisitorReachSchema.optional(),
    visitorHandedOff: z.boolean().optional(),
    parts: z.array(z.object({
        variantIndex: z.number(), frameId: z.string(), layerId: z.string(), name: z.string(), label: z.string(),
        source: DesignPinnedFrameSchema, componentKey: z.string().optional(),
    })),
});

const emptyDraft = { selecting: false, parts: [] };

type DraftUpdate = Readonly<{ selecting: boolean; parts?: readonly DesignMixPart[] }>;

/** The parts selected for a Mix, one draft for a Panel's card and its Details, kept across hosted mounts. */
export function designPanelMixDraft(host: Pick<PluginUiHostApi, 'deviceState'>, sessionId: string, runId: string,
    options: { signal: AbortSignal }) {
    const scope = { scope: 'plugin', key: `panelMix:${JSON.stringify([sessionId, runId])}` } as const;
    function decode(result?: PluginUiDeviceStateResultV1) {
        return result?.status === 'ready' ? draftSchema.safeParse(result.value ?? emptyDraft).data : undefined;
    }
    const read = async () => decode(await host.deviceState?.({ operation: 'read', ...scope }, options).catch(() => undefined));
    async function update(set: Extract<PluginUiDeviceStateRequestV1, { operation: 'update' }>['set']): Promise<PluginUiDeviceStateResultV1> {
        if (!host.deviceState) return { status: 'unavailable', reason: 'scope_unavailable' };
        return host.deviceState({ operation: 'update', ...scope, initial: emptyDraft, set }, options)
            .catch((): PluginUiDeviceStateResultV1 => ({ status: 'unavailable', reason: 'storage_unavailable' }));
    }
    return {
        read,
        update({ selecting, parts }: DraftUpdate) {
            return update({ selecting, ...(parts ? { parts: parts.map(part => ({ ...part })) } : {}) });
        },
        async changeReach(reach: DesignPanelVisitorReach) {
            const current = await read();
            if (!current || current.visitorHandedOff) return undefined;
            const patch = { visitorReach: reach };
            return (await update(patch)).status === 'ready' ? { ...current, ...patch } : undefined;
        },
        async handoffVisitorTest(fallback: DesignPanelVisitorReach | undefined, send: (reach: DesignPanelVisitorReach | undefined) => Promise<boolean>) {
            const current = await read();
            // A device that can't read its draft goes with what the panel shows.
            const selected = current?.visitorReach ?? fallback;
            if (!await send(selected) || !current) return undefined;
            if (current.visitorHandedOff) return current;
            const handedOff = { visitorHandedOff: true, ...(selected ? { visitorReach: selected } : {}) };
            await update(handedOff);
            return { ...current, ...handedOff };
        },
        /** Card and Details can stand side by side; a change made in the other one is read when the person comes to this one. */
        onReturn(listener: () => void, signal: AbortSignal) {
            window.addEventListener('focus', listener, { signal });
            document.documentElement.addEventListener('pointerenter', listener, { signal });
        },
    };
}

export function designMixDraftSaveFailure() {
    return say('plugins.design.ui.thatChangeWasntSavedTry', 'That change wasn’t saved. Try again.');
}

export type DesignPanelMixDraft = ReturnType<typeof designPanelMixDraft>;
