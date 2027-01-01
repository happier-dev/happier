import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { ArtifactRevisionV1Schema, type ArtifactRevisionV1, type CanvasNodeRefV1 } from '@happier-dev/plugin-sdk/resources';
import type { PluginUiHostApi } from '@happier-dev/plugin-sdk/ui';
import { z } from 'zod';

const roundNumber = z.number().int().nonnegative();
const runSelectionSchema = z.object({ selectedRound: roundNumber.default(0) }).catchall(z.unknown());

const refinementShowing = z.enum(['drawn', 'refined']);
const refinementSchema = z.object({
    revision: ArtifactRevisionV1Schema,
    showing: refinementShowing.optional(),
    original: z.optional(ArtifactRevisionV1Schema),
});

export const DesignImprovementRoundIdentitySchema = z.object({
    runId: z.string().min(1),
    round: roundNumber,
});
export type DesignImprovementRoundIdentity = z.infer<typeof DesignImprovementRoundIdentitySchema>;
export type DesignRevisionReadOptions = Readonly<{ signal: AbortSignal; round?: DesignImprovementRoundIdentity; requireReadable?: boolean }>;

export type DisplayedDesignRevision = Readonly<{
    revision: ArtifactRevisionV1;
    original?: ArtifactRevisionV1;
    refinement?: Readonly<{ revision: ArtifactRevisionV1; showing: z.infer<typeof refinementShowing> }>;
}>;

function revisionKey(ref: CanvasNodeRefV1['ref']): string {
    return `displayedRevision:${JSON.stringify([ref.serverId, ref.artifactId])}`;
}

function runKey(ref: CanvasNodeRefV1['ref'], runId: string): string {
    return `displayedRevision:run:${JSON.stringify([ref.serverId, ref.artifactId, runId])}`;
}

function projectDisplayedRevision(value: unknown, original: ArtifactRevisionV1, isRound: boolean): DisplayedDesignRevision {
    const saved = refinementSchema.safeParse(value).data;
    if (!saved) return { revision: original };
    const { original: retained, revision, showing } = saved;
    if (!showing) return { revision };
    const refinement = { revision, showing };
    const drawn = retained ?? original;
    return {
        revision: refinement.showing === 'drawn' ? drawn : refinement.revision,
        ...(retained ? { original: retained } : {}),
        ...(!sameDesignRevision(drawn, refinement.revision) || !isRound ? { refinement } : {}),
    };
}

export function sameDesignRevision(left: ArtifactRevisionV1, right: ArtifactRevisionV1) {
    return left.headerVersion === right.headerVersion && left.bodyVersion === right.bodyVersion;
}

export type ReportDisplayedDesignChoiceFailure = (retry: () => Promise<void>) => void;

export async function writeDisplayedDesignChoice(
    write: () => Promise<boolean>,
    report: ReportDisplayedDesignChoiceFailure,
    onRetry?: () => void | Promise<void>,
) {
    async function attempt() {
        const saved = await write();
        if (!saved) report(async () => { if (await attempt()) await onRetry?.(); });
        return saved;
    }
    return attempt();
}

export function designDisplayedRevision(host: Pick<PluginUiHostApi, 'deviceState'>) {
    async function read(key: string, options: DesignRevisionReadOptions) {
        const result = await host.deviceState?.({ operation: 'read', scope: 'plugin', key }, options).catch(error => {
            if (options.requireReadable) throw error;
        });
        options.signal.throwIfAborted();
        if (result?.status === 'unavailable' && options.requireReadable) throw new PluginError({ code: result.reason });
        return result?.status === 'ready' ? result.value : undefined;
    }

    async function readRun(ref: CanvasNodeRefV1['ref'], runId: string, options: DesignRevisionReadOptions) {
        const state = runSelectionSchema.safeParse(await read(runKey(ref, runId), options)).data;
        return {
            selectedRound: state?.selectedRound ?? 0,
            displayed: (round: number, original: ArtifactRevisionV1) => projectDisplayedRevision(state?.[String(round)], original, true),
        };
    }

    return {
        readRun,
        async clear(ref: CanvasNodeRefV1['ref'], options: { signal: AbortSignal }) {
            const result = await host.deviceState?.({
                operation: 'write', scope: 'plugin', key: revisionKey(ref), value: null,
            }, options).catch(() => undefined);
            return result?.status === 'ready';
        },
        async writeRound(ref: CanvasNodeRefV1['ref'], runId: string, selectedRound: number, options: { signal: AbortSignal }) {
            await host.deviceState?.({
                operation: 'update', scope: 'plugin', key: runKey(ref, runId), initial: {}, set: { selectedRound },
            }, options).catch(() => undefined);
        },
        async read(ref: CanvasNodeRefV1['ref'], original: ArtifactRevisionV1, options: DesignRevisionReadOptions): Promise<DisplayedDesignRevision> {
            const { round } = options;
            return round
                ? (await readRun(ref, round.runId, options)).displayed(round.round, original)
                : projectDisplayedRevision(await read(revisionKey(ref), options), original, false);
        },
        async write(ref: CanvasNodeRefV1['ref'], revision: ArtifactRevisionV1, options: DesignRevisionReadOptions,
            showing: z.infer<typeof refinementShowing> | null = 'refined', original?: ArtifactRevisionV1) {
            if (!host.deviceState) return true;
            const { round } = options;
            const retained = round
                ? original ?? (await readRun(ref, round.runId, options)).displayed(round.round, revision).original
                : undefined;
            const key = revisionKey(ref);
            const previous = !round && showing === 'refined' && original === undefined
                ? refinementSchema.safeParse(await read(key, options)).data : undefined;
            // A recovered revision has no drawn alternative to restore on a later save.
            const chosen = previous && !previous.showing ? null : showing;
            const value = { revision, ...(chosen ? { showing: chosen } : {}), ...(retained ? { original: retained } : {}) };
            const result = await host.deviceState(round
                ? { operation: 'update', scope: 'plugin', key: runKey(ref, round.runId), initial: {}, set: { [String(round.round)]: value } }
                : { operation: 'write', scope: 'plugin', key, value }, options).catch(() => undefined);
            return result?.status === 'ready';
        },
    };
}
