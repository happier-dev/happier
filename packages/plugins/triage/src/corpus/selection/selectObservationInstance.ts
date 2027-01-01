import type { CorpusDisplayedAttentionV1 } from '../attention/deriveAttention.js';
import type { CorpusEntryObservationsV1 } from '../fold/projectedObservation.js';

/**
 * Which connection the selected entry's detail and Actions run under.
 *
 * This is the read-side twin of the attention derivation: a pure derivation
 * over the selected entry's authoritative observations, never over an
 * entry-local account or permission map. Exactly one instance is selected, and
 * the reason is visible.
 */
export type CorpusSelectedInstanceV1 =
    | Readonly<{
        kind: 'selected';
        sourceInstanceId: string;
        reason: 'override' | 'attention' | 'onlyPresent' | 'deterministicTieBreak';
    }>
    | Readonly<{ kind: 'none'; reason: 'noPresentObservation' | 'allInstancesRetired' }>;

/** Explicit-open admission is mount-local, not an additional list-wire selection state. */
export type CorpusExplicitOpenSelectionV1 =
    | (Extract<CorpusSelectedInstanceV1, { kind: 'selected' }> & Readonly<{ unobservedAlternatives?: readonly string[] }>)
    | Extract<CorpusSelectedInstanceV1, { kind: 'none' }>
    | Readonly<{ kind: 'none'; reason: 'noActiveInstance' }>;

type CorpusSelectionOptionsV1 = Readonly<{
    overrideSourceInstanceId?: string;
    /** Explicit pin-open admission only; scans still require a present observation. */
    allowUnobserved?: boolean;
}>;

export function selectObservationInstance(
    observations: CorpusEntryObservationsV1,
    activeSourceInstanceIds: Iterable<string>,
    attention: CorpusDisplayedAttentionV1 | null,
    options: CorpusSelectionOptionsV1 & Readonly<{ allowUnobserved: true }>,
): CorpusExplicitOpenSelectionV1;
export function selectObservationInstance(
    observations: CorpusEntryObservationsV1,
    activeSourceInstanceIds: Iterable<string>,
    attention: CorpusDisplayedAttentionV1 | null,
    options?: CorpusSelectionOptionsV1 & Readonly<{ allowUnobserved?: false }>,
): CorpusSelectedInstanceV1;

export function selectObservationInstance(
    observations: CorpusEntryObservationsV1,
    activeSourceInstanceIds: Iterable<string>,
    attention: CorpusDisplayedAttentionV1 | null,
    options: CorpusSelectionOptionsV1 = {},
): CorpusExplicitOpenSelectionV1 {
    const active = new Set(activeSourceInstanceIds);
    const anyPresent: string[] = [];
    const eligible: string[] = [];
    for (const observation of observations) {
        // Only a present observation carries something to open, and a retired
        // instance has no credential to run anything under.
        if (observation.outcome.kind !== 'present') continue;
        anyPresent.push(observation.sourceInstanceId);
        if (active.has(observation.sourceInstanceId)) eligible.push(observation.sourceInstanceId);
    }
    const unobserved = eligible.length === 0 && options.allowUnobserved === true;
    if (unobserved) eligible.push(...active);
    if (eligible.length === 0) {
        return {
            kind: 'none',
            reason: unobserved ? 'noActiveInstance' : anyPresent.length > 0 ? 'allInstancesRetired' : 'noPresentObservation',
        };
    }

    if (options.overrideSourceInstanceId !== undefined && eligible.includes(options.overrideSourceInstanceId)) {
        return { kind: 'selected', sourceInstanceId: options.overrideSourceInstanceId, reason: 'override' };
    }

    // The connection the row's own reason names, so the detail opens under the
    // account that was actually asked. A null attention result deliberately
    // falls through to the deterministic rule below.
    if (attention && eligible.includes(attention.fromSourceInstanceId)) {
        return { kind: 'selected', sourceInstanceId: attention.fromSourceInstanceId, reason: 'attention' };
    }

    // Never pass order, never insertion order, and never "the freshest": two
    // instances' observation times come from two machines' clocks and are not
    // comparable.
    eligible.sort();
    return {
        kind: 'selected',
        sourceInstanceId: eligible[0]!,
        reason: eligible.length === 1 && !unobserved ? 'onlyPresent' : 'deterministicTieBreak',
        ...(unobserved && eligible.length > 1 ? { unobservedAlternatives: eligible.slice(1) } : {}),
    };
}
