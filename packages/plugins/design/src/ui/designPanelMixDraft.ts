import type { PluginUiDeviceStateRequestV1, PluginUiDeviceStateResultV1, PluginUiHostApi } from '@happier-dev/plugin-sdk/ui';
import { isPluginActionApprovalRequestCreated } from '@happier-dev/plugin-sdk/actions';
import type { ArtifactRevisionV1 } from '@happier-dev/plugin-sdk/resources';
import { z } from 'zod';

import { DesignPinnedFrameSchema } from '../artifacts/designExplore.js';
import type { DesignMixPart } from './editor/designNavigation.js';
import { DesignPanelVisitorReachSchema, type DesignPanelVisitorReach } from '../workflows/designPanelVisitorTest.js';
import type { DesignHandoff } from './designMessages.js';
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

const buildSchema = z.object({
    receipt: z.custom<NonNullable<DesignHandoff['approvalPending']>>(isPluginActionApprovalRequestCreated),
    visitorReach: DesignPanelVisitorReachSchema.optional(),
});
type PendingBuild = z.infer<typeof buildSchema>;

export function designFrameBuildKey(artifactId: string, revision: ArtifactRevisionV1, frameId: string, retainedRound?: number) {
    return JSON.stringify(['frame', artifactId, revision.headerVersion, revision.bodyVersion, frameId, retainedRound]);
}

const emptyDraft = { selecting: false, parts: [] };

type DraftUpdate = Readonly<{ selecting: boolean; parts?: readonly DesignMixPart[] }>;

/** The parts selected for a Mix, one draft for a Panel's card and its Details, kept across hosted mounts. */
export function designPanelMixDraft(host: Pick<PluginUiHostApi, 'deviceState'>, sessionId: string, runId: string,
    options: { signal: AbortSignal }) {
    const scope = { scope: 'plugin', key: `panelMix:${JSON.stringify([sessionId, runId])}` } as const;
    function decode(result?: PluginUiDeviceStateResultV1) {
        return result?.status === 'ready' ? draftSchema.safeParse(result.value ?? emptyDraft).data : undefined;
    }
    const readState = () => host.deviceState?.({ operation: 'read', ...scope }, options).catch(() => undefined);
    const read = async () => decode(await readState());
    type Mutation = Pick<Extract<PluginUiDeviceStateRequestV1, { operation: 'update' }>, 'set' | 'unset'>;
    async function update(set: Mutation['set'], unset?: Mutation['unset']): Promise<PluginUiDeviceStateResultV1> {
        if (!host.deviceState) return { status: 'unavailable', reason: 'scope_unavailable' };
        return host.deviceState({ operation: 'update', ...scope, initial: emptyDraft, set, ...(unset ? { unset } : {}) }, options)
            .catch((): PluginUiDeviceStateResultV1 => ({ status: 'unavailable', reason: 'storage_unavailable' }));
    }
    const buildPrefix = (key: string) => `build:${key}:`;
    // Settle only this receipt, even if a newer one was admitted for the same result.
    const buildField = (key: string, receipt: PendingBuild['receipt']) => buildPrefix(key) + receipt.artifactId;
    async function readBuild(key: string) {
        const current = await readState();
        if (current?.status !== 'ready' || !current.value || typeof current.value !== 'object' || Array.isArray(current.value)) return;
        const matching = Object.entries(current.value).reverse().find(([field]) => field.startsWith(buildPrefix(key)));
        return buildSchema.safeParse(matching?.[1]).data;
    }
    async function recordVisitorHandoff(selected: DesignPanelVisitorReach | undefined) {
        const current = await read();
        if (!current || current.visitorHandedOff) return current;
        const handedOff = { visitorHandedOff: true, ...(selected ? { visitorReach: selected } : {}) };
        await update(handedOff);
        return { ...current, ...handedOff };
    }
    return {
        read,
        readBuild,
        async writeBuild(key: string, pending: PendingBuild, previous?: PendingBuild['receipt']) {
            await update({ [buildField(key, pending.receipt)]: pending }, previous ? [buildField(key, previous)] : undefined);
        },
        async settleBuild(key: string, pending: PendingBuild, delivered: boolean) {
            const reach = delivered ? pending.visitorReach : undefined;
            const current = reach ? await read() : undefined;
            const visitor: Mutation['set'] = reach && current && !current.visitorHandedOff
                ? { visitorHandedOff: true, visitorReach: reach }
                : {};
            await update(visitor, [buildField(key, pending.receipt)]);
        },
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
            if (await send(selected)) return recordVisitorHandoff(selected);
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
