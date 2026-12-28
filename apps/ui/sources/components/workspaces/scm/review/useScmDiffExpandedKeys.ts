import * as React from 'react';

function areStringSetsEqual(left: ReadonlySet<string>, right: ReadonlySet<string>) {
    if (left === right) return true;
    if (left.size !== right.size) return false;
    for (const value of left) {
        if (!right.has(value)) return false;
    }
    return true;
}

function normalizeWindowCount(value: number) {
    if (!Number.isFinite(value)) return 0;
    return Math.max(0, Math.floor(value));
}

function buildExpandedWindow(input: Readonly<{
    allKeys: readonly string[];
    viewableIndices: readonly number[];
    aheadCount: number;
    behindCount: number;
    revealedIndex: number | null;
}>): Set<string> | null {
    const validIndices = input.viewableIndices.filter((index) => (
        typeof index === 'number'
        && Number.isFinite(index)
        && index >= 0
        && index < input.allKeys.length
    ));
    if (validIndices.length === 0) return null;

    const aheadCount = normalizeWindowCount(input.aheadCount);
    const behindCount = normalizeWindowCount(input.behindCount);
    // A revealed file shown below other files is where the person reads. Growing the files above it would
    // push it away, so the window starts at it.
    const start = input.revealedIndex ?? Math.max(0, Math.min(...validIndices) - behindCount);
    const end = Math.min(input.allKeys.length - 1, Math.max(...validIndices) + aheadCount);
    return new Set(input.allKeys.slice(start, end + 1));
}

/** One reveal of a file; a new object is a new reveal. */
export type ScmDiffReveal = Readonly<{ key: string; index: number }>;

type RevealPhase = 'pending' | 'below' | 'done';

export type ScmDiffExpandedKeysState = Readonly<{
    collapsedKeys: ReadonlySet<string>;
    toggleCollapsed: (key: string) => void;
    expandedKeys: ReadonlySet<string>;
}>;

export function useScmDiffExpandedKeys(input: Readonly<{
    allKeys: readonly string[];
    viewableIndices: readonly number[];
    tooLarge: boolean;
    aheadCount: number;
    behindCount: number;
    resetKey: string;
    initialCollapsedKeys?: readonly string[] | null;
    onCollapsedKeysChange?: (keys: string[]) => void;
    viewableExpansionEnabled?: boolean;
    /** The file the person last revealed. It anchors the large-review window while other files show above it. */
    reveal?: ScmDiffReveal | null;
}>): ScmDiffExpandedKeysState {
    const initialCollapsedKeysSignature = React.useMemo(() => {
        const raw = Array.isArray(input.initialCollapsedKeys)
            ? input.initialCollapsedKeys.filter((key) => typeof key === 'string').map((key) => key.trim()).filter((key) => key.length > 0)
            : [];
        const uniqueSorted = Array.from(new Set(raw)).sort();
        return uniqueSorted.join('\n');
    }, [input.initialCollapsedKeys]);

    // A saved fold stays for a file whose row has not arrived yet: the list can load, or page, after the review shows.
    const initialCollapsedKeySet = React.useMemo(() => new Set(
        initialCollapsedKeysSignature.length > 0 ? initialCollapsedKeysSignature.split('\n') : [],
    ), [initialCollapsedKeysSignature]);

    const [collapsedKeys, setCollapsedKeys] = React.useState<Set<string>>(() => new Set(initialCollapsedKeySet));
    const [manualExpandedKeys, setManualExpandedKeys] = React.useState<Set<string>>(() => new Set());
    const [expandedKeysRef] = React.useState<{ current: ReadonlySet<string> }>(() => ({ current: new Set() }));
    const toggleCollapsed = React.useCallback((key: string) => {
        if (!input.tooLarge) {
            setCollapsedKeys((prev) => {
                const next = new Set(prev);
                if (next.has(key)) next.delete(key);
                else next.add(key);
                return next;
            });
            return;
        }

        const isExpanded = expandedKeysRef.current.has(key);
        setCollapsedKeys((prev) => {
            const next = new Set(prev);
            if (isExpanded) next.add(key);
            else next.delete(key);
            return areStringSetsEqual(prev, next) ? prev : next;
        });
        setManualExpandedKeys((prev) => {
            const next = new Set(prev);
            if (isExpanded) next.delete(key);
            else next.add(key);
            return areStringSetsEqual(prev, next) ? prev : next;
        });
    }, [input.tooLarge]);

    const onCollapsedKeysChangeRef = React.useRef(input.onCollapsedKeysChange);
    React.useEffect(() => {
        onCollapsedKeysChangeRef.current = input.onCollapsedKeysChange;
    }, [input.onCollapsedKeysChange]);

    const initialAutoExpandedKeySet = React.useMemo(() => {
        const initialCount = Math.max(
            1,
            normalizeWindowCount(input.aheadCount) + normalizeWindowCount(input.behindCount) + 1,
        );
        return new Set(input.allKeys.slice(0, initialCount));
    }, [input.aheadCount, input.allKeys, input.behindCount]);

    const [autoExpandedKeys, setAutoExpandedKeys] = React.useState<Set<string>>(() => new Set());

    // Inventory edits update the window, not the person's folds. Only a new review/mode or
    // externally supplied collapsed paths reset those choices; use the latest admitted seeds then.
    const resetSeedsRef = React.useRef({
        initialAutoExpandedKeySet, initialCollapsedKeySet, collapsedKeys,
        appliedResetKey: input.resetKey, appliedTooLarge: input.tooLarge,
    });
    const resetSeeds = resetSeedsRef.current;
    resetSeeds.initialAutoExpandedKeySet = initialAutoExpandedKeySet;
    resetSeeds.initialCollapsedKeySet = initialCollapsedKeySet;
    resetSeeds.collapsedKeys = collapsedKeys;
    React.useEffect(() => {
        const seeds = resetSeedsRef.current;
        const { initialAutoExpandedKeySet, initialCollapsedKeySet } = seeds;
        const sameScope = seeds.appliedResetKey === input.resetKey && seeds.appliedTooLarge === input.tooLarge;
        seeds.appliedResetKey = input.resetKey;
        seeds.appliedTooLarge = input.tooLarge;
        if (sameScope && areStringSetsEqual(seeds.collapsedKeys, initialCollapsedKeySet)) return;
        if (!input.tooLarge) {
            setAutoExpandedKeys((prev) => (prev.size === 0 ? prev : new Set()));
            setManualExpandedKeys((prev) => (prev.size === 0 ? prev : new Set()));
            setCollapsedKeys((prev) => (
                areStringSetsEqual(prev, initialCollapsedKeySet) ? prev : new Set(initialCollapsedKeySet)
            ));
            return;
        }
        setAutoExpandedKeys((prev) => (
            areStringSetsEqual(prev, initialAutoExpandedKeySet) ? prev : new Set(initialAutoExpandedKeySet)
        ));
        setManualExpandedKeys((prev) => (prev.size === 0 ? prev : new Set()));
        setCollapsedKeys((prev) => (
            areStringSetsEqual(prev, initialCollapsedKeySet) ? prev : new Set(initialCollapsedKeySet)
        ));
    }, [initialCollapsedKeysSignature, input.resetKey, input.tooLarge]);

    // A reveal anchors the window only while the list shows other files above it (the list could not bring
    // it to the top). It ends once it is the first file on screen or gone; then the ordinary window resumes.
    const revealPhaseRef = React.useRef<Readonly<{ reveal: ScmDiffReveal; phase: RevealPhase }> | null>(null);
    React.useEffect(() => {
        if (!input.tooLarge) return;
        if (input.viewableExpansionEnabled === false) return;
        const reveal = input.reveal ?? null;
        let revealedIndex: number | null = null;
        if (reveal) {
            const record = revealPhaseRef.current?.reveal === reveal ? revealPhaseRef.current : { reveal, phase: 'pending' as RevealPhase };
            let phase = record.phase;
            if (phase !== 'done') {
                const index = input.allKeys[reveal.index] === reveal.key ? reveal.index : input.allKeys.indexOf(reveal.key);
                const onScreen = index >= 0 && input.viewableIndices.includes(index);
                if (onScreen && input.viewableIndices.some((viewable) => viewable >= 0 && viewable < index)) {
                    phase = 'below';
                    revealedIndex = index;
                } else if (onScreen || phase === 'below' || index < 0) {
                    phase = 'done';
                }
            }
            revealPhaseRef.current = { reveal, phase };
        }
        const nextKeys = buildExpandedWindow({ ...input, revealedIndex }) ?? initialAutoExpandedKeySet;
        setAutoExpandedKeys((prev) => {
            return areStringSetsEqual(prev, nextKeys) ? prev : nextKeys;
        });
    }, [initialAutoExpandedKeySet, input.aheadCount, input.allKeys, input.behindCount, input.reveal, input.tooLarge, input.viewableExpansionEnabled, input.viewableIndices]);

    const expandedKeys = React.useMemo(() => {
        if (!input.tooLarge) {
            const out = new Set<string>();
            for (const key of input.allKeys) {
                if (collapsedKeys.has(key)) continue;
                out.add(key);
            }
            return out;
        }

        const autoKeys = autoExpandedKeys.size > 0 ? autoExpandedKeys : initialAutoExpandedKeySet;
        const allowedKeys = new Set(input.allKeys);
        const out = new Set<string>();
        for (const key of autoKeys) {
            if (!allowedKeys.has(key) || collapsedKeys.has(key)) continue;
            out.add(key);
        }
        for (const key of manualExpandedKeys) {
            if (!allowedKeys.has(key) || collapsedKeys.has(key)) continue;
            out.add(key);
        }
        return out;
    }, [autoExpandedKeys, collapsedKeys, initialAutoExpandedKeySet, input.allKeys, input.tooLarge, manualExpandedKeys]);

    expandedKeysRef.current = expandedKeys;

    React.useEffect(() => {
        const onCollapsedKeysChange = onCollapsedKeysChangeRef.current;
        // Nothing is listed yet, so nothing is known about the folds.
        if (!onCollapsedKeysChange || input.allKeys.length === 0) return;
        const listed = input.allKeys.filter((key) => collapsedKeys.has(key));
        const known = new Set(input.allKeys);
        onCollapsedKeysChange([...listed, ...[...collapsedKeys].filter((key) => !known.has(key))]);
    }, [collapsedKeys, input.allKeys]);

    return { collapsedKeys, toggleCollapsed, expandedKeys };
}
