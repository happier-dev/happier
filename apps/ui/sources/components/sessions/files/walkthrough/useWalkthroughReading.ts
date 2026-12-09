import * as React from 'react';

import { buildWalkthroughComparisonEvidence, buildWalkthroughReading, buildWalkthroughReadingSummary,
    summarizeWalkthroughInventory, type WalkthroughReading, type WalkthroughReadingInput } from './walkthroughReading';
import { createWalkthroughReviewedSource } from './walkthroughReviewedProjection';

export function useWalkthroughReading(input: WalkthroughReadingInput, observation?: 'keyed'): WalkthroughReading;
export function useWalkthroughReading(input: WalkthroughReadingInput | null, observation?: 'keyed'): WalkthroughReading | null;
export function useWalkthroughReading(input: WalkthroughReadingInput | null, observation: 'keyed' | undefined, presented: boolean): WalkthroughReading | null;
export function useWalkthroughReading(input: WalkthroughReadingInput | null, observation?: 'keyed', presented = true): WalkthroughReading | null {
    const comparison = presented ? input?.comparison ?? null : null;
    const walkthrough = input?.walkthrough ?? null;
    const analysis = input?.analysis ?? null;
    const reviewed = input?.reviewed ?? null;
    const recordSource = input?.reviewedRecordSource;
    const provenance = input?.provenance;
    // Code/evidence has its own lifetime. A mark changes only the personal facts
    // projected below; it cannot invalidate hunk parsing, Find or code-card props.
    const [projection, setProjection] = React.useState(() => ({
        comparison,
        evidence: comparison ? buildWalkthroughComparisonEvidence(comparison) : null,
    }));
    let { evidence } = projection;
    if (projection.comparison !== comparison) {
        evidence = comparison ? buildWalkthroughComparisonEvidence(comparison, evidence?.evidenceByPath) : null;
        setProjection({ comparison, evidence });
    }
    const base = React.useMemo(() => comparison && evidence
        ? buildWalkthroughReading({ comparison, walkthrough, analysis, reviewed: null, provenance }, evidence) : null,
    [comparison, evidence, walkthrough, analysis, provenance]);
    // Only captured structure replaces the source. Initialize from the current record so restored
    // readings choose the same first unread stop; subsequent records arrive through the subscription.
    const source = React.useMemo(() => {
        if (!base || !comparison) return null;
        const next = createWalkthroughReviewedSource(base, comparison);
        next.apply(recordSource ? recordSource.getSnapshot() : reviewed);
        return next;
    }, [base, comparison]);
    React.useLayoutEffect(() => {
        if (!source) return;
        const apply = () => source.apply(recordSource ? recordSource.getSnapshot() : reviewed);
        const unsubscribe = recordSource?.subscribe(apply);
        apply();
        return unsubscribe;
    }, [source, recordSource, reviewed]);
    const read = observation === 'keyed' ? source?.getBase : source?.getSnapshot;
    return React.useSyncExternalStore(observation === 'keyed' ? noSubscribe : source?.subscribe ?? noSubscribe, read ?? empty, read ?? empty);
}

export function useWalkthroughReadingSummary(input: WalkthroughReadingInput | null) {
    const comparison = input?.comparison ?? null;
    const walkthrough = input?.walkthrough ?? null;
    const analysis = input?.analysis ?? null;
    const reviewed = input?.reviewed ?? null;
    const inventory = React.useMemo(() => comparison ? summarizeWalkthroughInventory(comparison) : null, [comparison]);
    return React.useMemo(() => comparison && inventory
        ? buildWalkthroughReadingSummary({ comparison, walkthrough, analysis, reviewed }, inventory) : null,
    [comparison, inventory, walkthrough, analysis, reviewed]);
}

const noSubscribe = () => () => {};
const empty = () => null;
