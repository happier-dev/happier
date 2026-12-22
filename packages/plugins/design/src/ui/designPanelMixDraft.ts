import type { PluginUiHostApi } from '@happier-dev/plugin-sdk/ui';
import { z } from 'zod/v4';

import { DesignPinnedFrameSchema } from '../artifacts/designExplore.js';
import type { DesignMixPart } from './editor/designNavigation.js';

const draftSchema = z.object({
    selecting: z.boolean(),
    parts: z.array(z.object({
        variantIndex: z.number(), frameId: z.string(), layerId: z.string(), name: z.string(), label: z.string(),
        source: DesignPinnedFrameSchema, componentKey: z.string().optional(),
    })),
});

type DraftUpdate = Readonly<{ selecting: boolean; parts?: readonly DesignMixPart[] }>;

/** The card's local draft follows the exact Board item across hosted mounts. */
export function designPanelMixDraft(host: Pick<PluginUiHostApi, 'deviceState'>, sessionId: string, runId: string,
    options: { signal: AbortSignal }) {
    const scope = { scope: 'plugin', key: `panelMix:${JSON.stringify([sessionId, runId])}` } as const;
    return {
        async read() {
            const result = await host.deviceState?.({ operation: 'read', ...scope }, options).catch(() => undefined);
            return result?.status === 'ready' ? draftSchema.safeParse(result.value).data : undefined;
        },
        async update({ selecting, parts }: DraftUpdate) {
            const result = await host.deviceState?.({
                operation: 'update', ...scope, initial: { selecting: false, parts: [] },
                set: { selecting, ...(parts ? { parts: parts.map(part => ({ ...part })) } : {}) },
            }, options).catch(() => undefined);
            return result?.status === 'ready';
        },
    };
}

export type DesignPanelMixDraft = ReturnType<typeof designPanelMixDraft>;
