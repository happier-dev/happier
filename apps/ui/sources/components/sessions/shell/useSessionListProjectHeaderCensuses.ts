import * as React from 'react';

import {
    areServerAccountScopesEqual,
    readServerAccountScopeOwnerLifetime,
    type ServerAccountScope,
    type ServerAccountScopeLifetime,
} from '@/sync/domains/scope/serverAccountScope';
import {
    normalizeCredentialScopeServerId,
    type ServerCredentialAccountScopeBindingState,
} from '@/sync/domains/scope/useServerCredentialAccountScopes';
import type { SessionListIndexItem } from '@/sync/domains/sessionList/sessionListIndex';
import { buildProjectGroupDisplayIndex, type ProjectGroupDisplay } from '@/sync/domains/workspaces/projectGroupDisplay';
import { useProjectAccountRows } from '@/sync/domains/workspaces/projectAccountRows';
import { useAddressedProjectCheckoutCensuses } from '@/sync/domains/workspaces/useAddressedProjectCheckoutCensus';
import { isProjectAccountRowsCensusComplete } from '@/sync/store/domains/projectAccountRows';

const NO_PROJECT_LIFETIMES: readonly ServerAccountScopeLifetime[] = [];
const NO_PROJECT_DISPLAYS: ReadonlyMap<string, ProjectGroupDisplay> = new Map();

/** Address the Accounts of visible Project groups, independently of the rows in the viewport. */
export function useSessionListProjectHeaderCensuses(
    listItems: readonly SessionListIndexItem[],
    credentials: ReadonlyMap<string, ServerCredentialAccountScopeBindingState> | undefined,
    activeScope: ServerAccountScope | null | undefined,
    activeHomeId: string | undefined,
): ReadonlyMap<string, ProjectGroupDisplay> {
    const lifetimes = React.useMemo(() => {
        if (!credentials) return NO_PROJECT_LIFETIMES;
        const homes = new Set<string>();
        for (const item of listItems) {
            if (item.type === 'header' && item.headerKind === 'project' && item.projectKey) {
                homes.add(normalizeCredentialScopeServerId(item.projectKey.serverId));
            }
        }
        return [...homes].flatMap(serverId => {
            const binding = credentials.get(serverId)?.binding;
            return binding ? [readServerAccountScopeOwnerLifetime(binding)] : [];
        });
    }, [credentials, listItems]);
    const focusedHome = activeScope?.serverId ?? activeHomeId;
    const foreign = React.useMemo(() => lifetimes.filter(lifetime => lifetime.scope.serverId !== focusedHome),
        [focusedHome, lifetimes]);
    const active = lifetimes.find(lifetime => areServerAccountScopesEqual(lifetime.scope, activeScope));
    const activeSnapshot = useProjectAccountRows(snapshot => isProjectAccountRowsCensusComplete(snapshot) ? snapshot : null, Boolean(active));
    const held = React.useMemo(() => active && activeSnapshot ? { lifetime: active, snapshot: activeSnapshot } : undefined,
        [active, activeSnapshot]);
    const censuses = useAddressedProjectCheckoutCensuses(foreign, held);

    return React.useMemo(() => {
        const supplemental = new Map<string, ProjectGroupDisplay>();
        for (const lifetime of lifetimes) {
            if (lifetime === held?.lifetime || !lifetime.isCurrent()) continue;
            const rows = censuses.get(lifetime);
            if (!rows || !isProjectAccountRowsCensusComplete(rows) || !areServerAccountScopesEqual(rows.scope, lifetime.scope)) continue;
            for (const [key, display] of buildProjectGroupDisplayIndex(rows.workspaceRefs, rows.organizations)) {
                if (normalizeCredentialScopeServerId(display.project.serverId) === lifetime.scope.serverId) {
                    supplemental.set(key, display);
                }
            }
        }
        return supplemental.size > 0 ? supplemental : NO_PROJECT_DISPLAYS;
    }, [censuses, held, lifetimes]);
}
