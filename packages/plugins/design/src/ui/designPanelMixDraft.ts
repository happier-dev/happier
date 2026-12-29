import type { PluginUiDeviceStateResultV1, PluginUiHostApi } from '@happier-dev/plugin-sdk/ui';
import { z } from 'zod/v4';

import { DesignPinnedFrameSchema } from '../artifacts/designExplore.js';
import type { DesignMixPart } from './editor/designNavigation.js';
import { say } from './designText.js';

const draftSchema = z.object({
    selecting: z.boolean(),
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
    return {
        async read() {
            const result = await host.deviceState?.({ operation: 'read', ...scope }, options).catch(() => undefined);
            return result?.status === 'ready' ? draftSchema.safeParse(result.value === null ? emptyDraft : result.value).data : undefined;
        },
        async update({ selecting, parts }: DraftUpdate): Promise<PluginUiDeviceStateResultV1> {
            if (!host.deviceState) return { status: 'unavailable', reason: 'scope_unavailable' };
            return host.deviceState({
                operation: 'update', ...scope, initial: emptyDraft,
                set: { selecting, ...(parts ? { parts: parts.map(part => ({ ...part })) } : {}) },
            }, options).catch((): PluginUiDeviceStateResultV1 => ({ status: 'unavailable', reason: 'storage_unavailable' }));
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
