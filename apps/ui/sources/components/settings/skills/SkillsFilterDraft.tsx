import * as React from 'react';

import { useGlobalSearchParams, useRouter } from '@/components/appShell/workspace/destinationRoute';
import type { SettingsCollectionFilter } from '@/components/settings/shell/settingsCollectionAdapter';
import { serverAccountScopeKeySuffix, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';

type SkillsFilterDraft = Readonly<{
    filters: SettingsCollectionFilter;
    setFilters: React.Dispatch<React.SetStateAction<SettingsCollectionFilter>>;
    query: string;
    setQuery: (query: string) => void;
}>;

export const SkillsFilterDraftContext = React.createContext<SkillsFilterDraft | null>(null);

/** The Skills layout holds the draft while its phone list is replaced by a detail. */
export function SkillsFilterDraftScope(props: React.PropsWithChildren<{ scope: ServerAccountScope | null }>) {
    const { machine } = useGlobalSearchParams<{ machine?: string | string[] }>();
    const router = useRouter();
    const [filters, setFilters] = React.useState<SettingsCollectionFilter>({});
    const [query, setQuery] = React.useState('');
    const scopeKey = props.scope ? serverAccountScopeKeySuffix(props.scope) : null;
    const [retainedScopeKey, setRetainedScopeKey] = React.useState(scopeKey);
    if (scopeKey !== null && scopeKey !== retainedScopeKey) {
        setRetainedScopeKey(scopeKey);
        setFilters({});
        setQuery('');
    }

    React.useEffect(() => {
        if (scopeKey === null || machine === undefined) return;
        const machineId = (Array.isArray(machine) ? machine[0] : machine)?.trim();
        if (machineId) setFilters(current => ({ ...current, machine: { include: [machineId], exclude: [] } }));
        router.setParams({ machine: undefined });
    }, [machine, router, scopeKey]);

    const draft = React.useMemo(() => ({ filters, setFilters, query, setQuery }), [filters, query]);
    return <SkillsFilterDraftContext.Provider value={draft}>{props.children}</SkillsFilterDraftContext.Provider>;
}
