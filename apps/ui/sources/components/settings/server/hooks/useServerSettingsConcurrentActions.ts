import * as React from 'react';

import { Modal } from '@/modal';
import { t } from '@/text';
import { toggleServerSelectionGroupServerIdEnsuringNonEmpty } from '@/sync/domains/server/selection/serverSelectionMutations';
import type { ServerSelectionGroup, ServerSelectionPresentation } from '@/sync/domains/server/selection/serverSelectionTypes';

export function useServerSettingsConcurrentActions(params: Readonly<{
    activeGroupId: string | null;
    /** Changes the groups saved at that moment, so a press never undoes one the page has not shown yet. */
    updateServerSelectionGroups: (
        update: (current: readonly ServerSelectionGroup[]) => readonly ServerSelectionGroup[],
    ) => Promise<void>;
}>) {
    const onToggleConcurrentServer = React.useCallback(async (serverId: string) => {
        if (!params.activeGroupId) return;
        let preventedEmpty = false;
        await params.updateServerSelectionGroups((current) => current.map((profile) => {
            if (profile.id !== params.activeGroupId) return profile;
            const toggle = toggleServerSelectionGroupServerIdEnsuringNonEmpty(profile.serverIds, serverId);
            preventedEmpty = toggle.preventedEmpty;
            return preventedEmpty ? profile : { ...profile, serverIds: toggle.nextServerIds };
        }));
        if (preventedEmpty) Modal.alert(t('common.error'), t('server.serverGroupMustHaveServer'));
    }, [params]);

    const onSelectPresentation = React.useCallback(async (presentation: ServerSelectionPresentation) => {
        if (!params.activeGroupId) return;
        await params.updateServerSelectionGroups((current) => current.map((profile) => (
            profile.id === params.activeGroupId ? { ...profile, presentation } : profile
        )));
    }, [params]);

    return { onToggleConcurrentServer, onSelectPresentation } as const;
}
