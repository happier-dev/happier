import * as React from 'react';
import type { IconName } from '@/components/ui/icons/Icon';
import type { TabType } from '@/components/ui/navigation/tabTypes';
import { resolveTabBarTabs } from '@/components/ui/navigation/resolveTabBarTabs';
import { useSharedInboxSummary } from '@/hooks/inbox/useInboxSummary';
import { resolveAppRailInboxBadge } from '@/components/navigation/shell/appRail/AppRailBadge';
import { useInboxAvailable } from '@/hooks/inbox/useInboxAvailable';
import { useSessionsHaveAttention } from '@/hooks/session/useSessionsHaveAttention';
import { useWorkflowsDestinationAccess } from '@/components/workflows/gating/workflowsDestinationAccess';
import { useSetting } from '@/sync/domains/state/storage';
import { t, type TranslationKey } from '@/text';

const MAIN_TAB_FACTS = {
    inbox: { label: 'tabs.inbox', icon: 'tray', sfSymbol: 'tray' },
    sessions: { label: 'sessionsList.filtersMyWork', icon: 'chats-circle', sfSymbol: 'bubble.left.and.bubble.right' },
    projects: { label: 'tabs.projects', icon: 'folder', sfSymbol: 'folder' },
    workflows: { label: 'workflows.title', icon: 'tree-structure', sfSymbol: 'point.3.connected.trianglepath.dotted' },
} as const satisfies Record<TabType, { label: TranslationKey; icon: IconName; sfSymbol: string }>;

export type MainAppTabDefinition = Readonly<{
    key: TabType;
    label: string;
    accessibilityLabel: string;
    icon: IconName;
    sfSymbol: string;
    badge?: Readonly<{ kind: 'count'; value: number }> | Readonly<{ kind: 'dot' }> | Readonly<{ kind: 'attention' }>;
}>;

/** The bar's own tabs this Home offers, in their order (placement then decides which ride the bar). */
export function useMainAppTabKeys(): readonly TabType[] {
    const workflowsEnabled = useWorkflowsDestinationAccess().discoverable;
    const inboxEnabled = useInboxAvailable();
    return React.useMemo(() => resolveTabBarTabs({ inboxEnabled, workflowsEnabled }), [inboxEnabled, workflowsEnabled]);
}

/** A main tab's name and glyph, for rows that list it outside the bar (More). */
export function resolveMainAppTabFacts(key: TabType): Readonly<{ label: string; icon: IconName }> {
    return { label: t(MAIN_TAB_FACTS[key].label), icon: MAIN_TAB_FACTS[key].icon };
}

/** Shared presentation facts; the main-tab state provider remains navigation authority. */
const DOT_BADGE = Object.freeze({ kind: 'dot' as const });
const ATTENTION_BADGE = Object.freeze({ kind: 'attention' as const });

export function useMainAppTabDefinitions(): readonly MainAppTabDefinition[] {
    const keys = useMainAppTabKeys();
    // The rail's one Inbox rule: amber while something needs the person, else a quiet dot.
    const inboxSignal = resolveAppRailInboxBadge(useSharedInboxSummary());
    const sessionsHaveAttention = useSessionsHaveAttention();
    const inboxBadgeEnabled = useSetting('tabBarInboxBadgeEnabled');
    const sessionsBadgeEnabled = useSetting('tabBarSessionsBadgeEnabled');
    const showSessionsAttentionBadge = sessionsBadgeEnabled && sessionsHaveAttention;
    return React.useMemo(() => keys.map(key => ({
        key, label: t(MAIN_TAB_FACTS[key].label), icon: MAIN_TAB_FACTS[key].icon,
        sfSymbol: MAIN_TAB_FACTS[key].sfSymbol,
        accessibilityLabel: key === 'sessions' && showSessionsAttentionBadge
            ? t('tabs.sessionsNeedsAttention', { title: t(MAIN_TAB_FACTS.sessions.label) })
            : t(MAIN_TAB_FACTS[key].label),
        // Friend requests reach the person through the Inbox tab, which lists them.
        badge: key === 'sessions' && showSessionsAttentionBadge ? DOT_BADGE
            : key === 'inbox' && inboxBadgeEnabled && inboxSignal ? (inboxSignal.tone === 'attention' ? ATTENTION_BADGE : DOT_BADGE)
            : undefined,
    })), [inboxBadgeEnabled, inboxSignal, keys, showSessionsAttentionBadge]);
}
