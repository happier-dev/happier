import type { SessionListBackgroundWorkAttentionMode } from '@/sync/domains/session/listing/sessionListBackgroundWorkAttention';

import type { SessionListRowPresentationSettings } from './sessionListRowModelTypes';

/**
 * The one place raw session-list preferences become row presentation settings.
 *
 * Every surface that renders session-list rows (the main Sessions list, the archived screen)
 * builds its settings here, so a row looks and behaves the same wherever it is shown.
 */

const EMPTY_SESSION_TAGS_BY_KEY: Readonly<Record<string, readonly string[]>> = Object.freeze({});

export type SessionListDensityFlags = Readonly<{ compact: boolean; compactMinimal: boolean }>;

export function resolveSessionListDensityFlags(density: unknown): SessionListDensityFlags {
    return {
        compact: density === 'cozy' || density === 'narrow',
        compactMinimal: density === 'narrow',
    };
}

export type SessionListServerBadgeFlags = Readonly<{ showServerBadge: boolean; showPinnedServerBadge: boolean }>;

export function resolveSessionListServerBadgeFlags(selection: Readonly<{
    enabled: boolean;
    presentation?: string | null;
    allowedServerIds?: readonly string[] | null;
}>): SessionListServerBadgeFlags {
    const selectedServerCount = selection.allowedServerIds?.length ?? 0;
    return {
        showServerBadge: selection.enabled && selection.presentation === 'flat-with-badge' && selectedServerCount > 1,
        showPinnedServerBadge: selection.enabled && selectedServerCount > 1,
    };
}

export function resolveSessionListRowDensity(compact?: boolean, compactMinimal?: boolean): SessionListRowPresentationSettings['density'] {
    if (compact && compactMinimal) return 'minimal';
    return compact ? 'compact' : 'default';
}

function normalizeActiveColorMode(value: unknown): SessionListRowPresentationSettings['activeColorMode'] {
    switch (value) {
        case 'attentionOnly':
        case 'allActive':
            return value;
        case 'activityAndAttention':
        default:
            return 'activityAndAttention';
    }
}

function normalizeWorkingIndicatorMode(value: unknown): SessionListRowPresentationSettings['workingIndicatorMode'] {
    return value === 'pulse' ? 'pulse' : 'spinner';
}

export type BuildSessionListRowPresentationSettingsInput = Readonly<{
    currentUserId: string | null;
    compactSessionView: boolean | null | undefined;
    compactSessionViewMinimal: boolean | null | undefined;
    identityDisplay: SessionListRowPresentationSettings['identityDisplay'];
    activeColorMode: unknown;
    workingIndicatorStyle: unknown;
    backgroundWorkAttentionMode: SessionListBackgroundWorkAttentionMode;
    statusColors: SessionListRowPresentationSettings['statusColors'];
    hideInactiveSessions: boolean;
    showServerBadge: boolean;
    showPinnedServerBadge: boolean;
    agentActivityCountEnabled: unknown;
    tagsEnabled: unknown;
    sessionTagsByKey: Readonly<Record<string, readonly string[]>> | null | undefined;
    allKnownTags: readonly string[];
    pinnedSessionKeys: readonly string[];
    attentionStandingEnabled: boolean;
    attentionStandingPolicy: SessionListRowPresentationSettings['attentionStandingPolicy'];
    hasMultipleMachines: boolean;
    reachableSessionDisplayByKey: SessionListRowPresentationSettings['reachableSessionDisplayByKey'];
    folderViewEnabled: boolean;
}>;

export function buildSessionListRowPresentationSettings(
    input: BuildSessionListRowPresentationSettingsInput,
): SessionListRowPresentationSettings {
    const compact = Boolean(input.compactSessionView);
    const compactMinimal = Boolean(input.compactSessionView && input.compactSessionViewMinimal);
    return {
        currentUserId: input.currentUserId,
        density: resolveSessionListRowDensity(compact, compactMinimal),
        compact,
        compactMinimal,
        identityDisplay: input.identityDisplay,
        activeColorMode: normalizeActiveColorMode(input.activeColorMode),
        workingIndicatorMode: normalizeWorkingIndicatorMode(input.workingIndicatorStyle),
        workingTextMode: 'static',
        backgroundWorkAttentionMode: input.backgroundWorkAttentionMode,
        statusColors: input.statusColors,
        hideInactiveSessions: input.hideInactiveSessions,
        showServerBadge: input.showServerBadge,
        showPinnedServerBadge: input.showPinnedServerBadge,
        agentActivityCountEnabled: input.agentActivityCountEnabled === true,
        tagsEnabled: input.tagsEnabled === true,
        sessionTagsByKey: input.sessionTagsByKey ?? EMPTY_SESSION_TAGS_BY_KEY,
        allKnownTags: input.allKnownTags,
        pinnedSessionKeys: input.pinnedSessionKeys,
        attentionStandingEnabled: input.attentionStandingEnabled,
        attentionStandingPolicy: input.attentionStandingPolicy,
        hasMultipleMachines: input.hasMultipleMachines,
        reachableSessionDisplayByKey: input.reachableSessionDisplayByKey,
        folderViewEnabled: input.folderViewEnabled,
        // Placeholders: SessionListRowModelBoundary overlays the live shared-clock values per row.
        // Keeping them out of the settings identity avoids re-creating the object on every tick.
        relativeNowMs: 0,
        runtimeNowMs: 0,
    };
}
