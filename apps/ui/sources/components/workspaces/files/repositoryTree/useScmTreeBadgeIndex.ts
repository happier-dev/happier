import * as React from 'react';
import { Platform } from 'react-native';

import type { ScmWorkingSnapshot } from '@/sync/domains/state/storageTypes';
import { buildScmTreeBadgeSignature, createScmTreeBadgeIndex, type ScmTreeBadgeIndex } from './scmTreeBadges';

export function useScmTreeBadgeIndex(snapshot: ScmWorkingSnapshot | null | undefined): ScmTreeBadgeIndex | null {
    const [index, setIndex] = React.useState<ScmTreeBadgeIndex | null>(null);
    const hasSnapshot = snapshot != null;
    const badgeSignature = React.useMemo(() => buildScmTreeBadgeSignature(snapshot), [snapshot]);
    const snapshotRef = React.useRef(snapshot);
    snapshotRef.current = snapshot;

    const nativeIndex = React.useMemo(() => {
        if (Platform.OS === 'web' || !hasSnapshot) return null;
        return createScmTreeBadgeIndex(snapshotRef.current);
    }, [hasSnapshot, badgeSignature]);

    React.useEffect(() => {
        if (Platform.OS !== 'web') return;
        if (!hasSnapshot) {
            setIndex(null);
            return;
        }

        let cancelled = false;
        const compute = () => {
            if (cancelled) return;
            setIndex(createScmTreeBadgeIndex(snapshotRef.current));
        };

        const handle = setTimeout(compute, 0);
        return () => {
            cancelled = true;
            clearTimeout(handle);
        };
    }, [hasSnapshot, badgeSignature]);

    return Platform.OS === 'web' ? index : nativeIndex;
}
