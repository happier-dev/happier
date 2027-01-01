import * as React from 'react';
import type { PluginCancellationOptions } from '@happier-dev/plugin-sdk';
import { usePluginHostApi, usePluginTranslation, type ComposerRefV1 } from '@happier-dev/plugin-ui';
import type {
    TriageEvidenceDisclosureOutcomeV1,
    TriageEvidenceDisclosureResolverV1,
    TriageEvidenceDisclosureV1,
} from '@happier-dev/triage-sources/ui';

import { isHostCancellation } from '../hostCancellation.js';
import {
    applyTriageRevisionCheckedMutation,
    describeTriageMutationRefusal,
    type TriageMutationRefusalV1,
} from './applyEntryMutation.js';
import { planTriageTierBEvidenceInsertion } from './mutationPlan.js';
import { useTriageBoundComposer } from './useBoundComposer.js';

export type { TriageEvidenceCandidateV1 } from './mutationPlan.js';

const CANCELLED: TriageEvidenceDisclosureOutcomeV1 = Object.freeze({ kind: 'cancelled' });
const INERT: TriageEvidenceDisclosureOutcomeV1 = Object.freeze({ kind: 'inert' });

/**
 * The single Triage consumer for source-owned Tier-B evidence candidates.
 *
 * The exact `originComposer` from the closed Triage launch input is bound by
 * `useTriageBoundComposer`; no active/focused lookup and no remembered handle
 * exists. One request supersedes its predecessor. Cleanup aborts the public
 * Composer calls and invalidates the synchronous currentness predicate, so a
 * candidate or read that settles after replacement/unmount cannot reach apply.
 *
 * The value this returns IS the shared source bridge's disclosure contract
 * (`@happier-dev/triage-sources/ui`), handed straight to the provider the detail
 * region mounts. There is no Triage-local adapter shape in between: one
 * declaration of what a disclosure is, one owner of what it does.
 */
export function useTriageTierBEvidenceInsertion(
    originComposer: ComposerRefV1 | null,
): TriageEvidenceDisclosureV1 {
    const text = usePluginTranslation();
    const host = usePluginHostApi();
    const handle = useTriageBoundComposer(originComposer);
    const generation = React.useRef(0);
    const active = React.useRef<AbortController | null>(null);

    React.useEffect(() => {
        generation.current += 1;
        return () => {
            generation.current += 1;
            active.current?.abort();
            active.current = null;
        };
    }, [handle]);

    const disclose = React.useCallback(async (
        resolver: TriageEvidenceDisclosureResolverV1,
        options?: PluginCancellationOptions,
    ): Promise<TriageEvidenceDisclosureOutcomeV1> => {
        if (options?.signal?.aborted) return INERT;
        const refuse = (refusal: TriageMutationRefusalV1): TriageEvidenceDisclosureOutcomeV1 => {
            const reason = describeTriageMutationRefusal(text, refusal);
            // The sources only mark the evidence as not added; say why where the person pressed.
            void host.notify(reason, { severity: 'warning' }).catch(() => undefined);
            return { kind: 'refused', reason };
        };
        if (handle === null) return refuse({ code: 'composerUnavailable' });

        active.current?.abort();
        const controller = new AbortController();
        const abort = () => controller.abort();
        options?.signal?.addEventListener('abort', abort, { once: true });
        active.current = controller;
        const requestGeneration = ++generation.current;
        const isCurrent = () => (
            !controller.signal.aborted
            && active.current === controller
            && generation.current === requestGeneration
        );

        try {
            const disclosed = await resolver(controller.signal);
            if (!isCurrent()) return INERT;
            if (disclosed === null) return CANCELLED;

            const outcome = await applyTriageRevisionCheckedMutation({
                handle,
                options: { signal: controller.signal },
                isCurrent,
                plan: (snapshot) => planTriageTierBEvidenceInsertion(snapshot, disclosed),
            });
            if (outcome.kind === 'conflict') return refuse({ code: 'conflict' });
            return outcome.kind === 'refused' ? refuse(outcome.refusal) : outcome;
        } catch (error) {
            if (!isCurrent() || isHostCancellation(error, controller.signal)) return INERT;
            return refuse({ code: 'evidenceNotPrepared' });
        } finally {
            options?.signal?.removeEventListener('abort', abort);
            if (active.current === controller) active.current = null;
        }
    }, [handle, host, text]);

    return React.useMemo(() => Object.freeze({
        available: handle !== null,
        disclose,
    }), [disclose, handle]);
}
