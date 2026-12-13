import * as React from 'react';
import type { AutomationRunCause } from '@happier-dev/protocol/automations/automationApiV3';

import { matchesPluginEventAutomationEditSeed } from '@/sync/domains/automations/pluginEventAutomationEditSeed';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { sync } from '@/sync/sync';

type PluginEventSourceReference = Readonly<{
    automationId: string;
    cause: Extract<AutomationRunCause, { triggerKind: 'pluginEvent' }>;
}>;
type SourceLabel = Readonly<{ kind: 'ready'; label: string }> | Readonly<{ kind: 'loading' | 'unavailable' }>;
const LOADING: SourceLabel = Object.freeze({ kind: 'loading' });
const UNAVAILABLE: SourceLabel = Object.freeze({ kind: 'unavailable' });

/** Private source names are opened only for the selected Event or Run, never once per feed row. */
export function useWorkflowPluginEventSourceLabel(
    reference: PluginEventSourceReference | null,
    lifetime: ServerAccountScopeLifetime | null,
    active: boolean,
): SourceLabel {
    const automationId = reference?.automationId ?? null;
    // Occurrence identity comes from the admitted cause. Run/history revisions can reconstruct the
    // same cause object; they do not select a new source. Trigger revision remains its opening witness.
    const occurrenceKey = reference?.cause.occurrenceKey ?? null;
    const triggerRevision = reference?.cause.triggerRevision ?? null;
    const referenceRef = React.useRef(reference);
    referenceRef.current = reference;
    const [read, setRead] = React.useState<Readonly<{
        automationId: string;
        occurrenceKey: string;
        triggerRevision: number;
        lifetime: ServerAccountScopeLifetime;
        value: SourceLabel;
    }> | null>(null);
    React.useEffect(() => {
        const selected = referenceRef.current;
        if (!active || selected === null || automationId === null || occurrenceKey === null || triggerRevision === null || lifetime === null) return;
        const controller = new AbortController();
        const retirement = lifetime.onRetire(() => { controller.abort(); setRead(null); });
        const settle = (value: SourceLabel) => {
            if (controller.signal.aborted) return;
            setRead(previous => previous?.automationId === automationId && previous.occurrenceKey === occurrenceKey
                && previous.triggerRevision === triggerRevision && previous.lifetime === lifetime
                && previous.value.kind === value.kind
                && (previous.value.kind !== 'ready' || (value.kind === 'ready' && previous.value.label === value.label))
                ? previous : { automationId, occurrenceKey, triggerRevision, lifetime, value });
        };
        void sync.getAutomationPluginEventEditSeeds([{ automationId, triggerId: selected.cause.triggerId }], controller.signal,
            { accountLifetime: lifetime }).then(seeds => {
                const seed = seeds?.[0];
                const label = seed && matchesPluginEventAutomationEditSeed(seed, selected)
                    ? seed.source.displayLabel.trim() : '';
                settle(label ? { kind: 'ready', label } : UNAVAILABLE);
            // Typed refusals collapse to unavailable for this label; operation results retain their cause.
            }).catch(() => settle(UNAVAILABLE));
        return () => { controller.abort(); retirement.dispose(); };
    }, [active, automationId, occurrenceKey, triggerRevision, lifetime]);
    if (automationId === null || occurrenceKey === null || triggerRevision === null || lifetime === null || !lifetime.isCurrent()) return UNAVAILABLE;
    return read?.automationId === automationId && read.occurrenceKey === occurrenceKey
        && read.triggerRevision === triggerRevision && read.lifetime === lifetime ? read.value : LOADING;
}
