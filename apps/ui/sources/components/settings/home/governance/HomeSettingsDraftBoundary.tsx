import * as React from 'react';

import { useNavigation } from '@/components/appShell/workspace/destinationRoute';
import { useUnsavedDraftNavigationGuard } from '@/utils/navigation/useUnsavedDraftNavigationGuard';

type DiscardDraft = () => void;
const RegisterDraftContext = React.createContext<((discard: DiscardDraft) => () => void) | null>(null);

/** One navigation decision for a Home settings page with independently saved editors. */
export function HomeSettingsDraftBoundary({ children, tag }: React.PropsWithChildren<{ tag: string }>) {
    const navigation = useNavigation();
    const [drafts, setDrafts] = React.useState<readonly DiscardDraft[]>([]);
    const register = React.useCallback((discard: DiscardDraft) => {
        setDrafts(current => [...current, discard]);
        return () => setDrafts(current => current.filter(candidate => candidate !== discard));
    }, []);
    const discardAll = React.useCallback(() => {
        for (const discard of drafts) discard();
    }, [drafts]);
    useUnsavedDraftNavigationGuard({ navigation, isDirty: drafts.length > 0, onDiscard: discardAll, tag });

    return <RegisterDraftContext.Provider value={register}>{children}</RegisterDraftContext.Provider>;
}

export function useHomeSettingsDraft(dirty: boolean, discard: DiscardDraft): void {
    const register = React.useContext(RegisterDraftContext);
    React.useLayoutEffect(() => {
        if (dirty) return register?.(discard);
    }, [discard, dirty, register]);
}
