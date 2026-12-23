import * as React from 'react';

import { readSessionRolesV1 } from '@happier-dev/protocol/prompts/roles/sessionRolesSnapshot';
import { settleSessionRoleWrite } from '@/components/roles/session/sessionRole';
import type { ItemAction } from '@/components/ui/lists/itemActions';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import { useSessionSelector } from '@/sync/domains/state/storage';
import { roleActions } from '@/sync/ops/roles/roleActions';
import { t } from '@/text';

import type { SessionCrewOffer } from './useSessionCrewOffer';

export function useSessionWorkMenuActions(input: Readonly<{
    sessionId: string;
    serverId?: string | null;
    hasReports: boolean;
    /** The same answer the line at the end of the Crew tree draws. */
    crewOffer?: SessionCrewOffer | null;
}>): readonly ItemAction[] {
    const { sessionId, serverId, hasReports, crewOffer } = input;
    const metadata = useSessionSelector(sessionId, serverId, session => session ? readSessionOwnerMetadataView(session) : null);
    const overrides = React.useMemo(() => Object.keys(readSessionRolesV1(metadata)?.overrides ?? {}), [metadata]);
    return React.useMemo(() => {
        const actions: ItemAction[] = [];
        if (crewOffer?.kind === 'update') actions.push({
            id: 'crew.update', title: t('crews.updateNamed', { name: crewOffer.crewName ?? '' }), subtitle: crewOffer.title,
            icon: 'users', inlineTestID: 'session-work-more.crew.update', disabled: !crewOffer.ready, onPress: crewOffer.run,
        });
        if (crewOffer && crewOffer.kind !== 'updated') actions.push({
            id: 'crew.saveAsNew', icon: 'plus',
            title: t(crewOffer.kind === 'save' ? 'crews.saveFromSession' : crewOffer.kind === 'copy' ? 'crews.saveCopy' : 'crews.saveAsNew'),
            inlineTestID: 'session-work-more.crew.saveAsNew', onPress: crewOffer.saveAsNew,
        });
        if (overrides.length > 0) actions.push({
            id: 'roles.useDefaults',
            title: t('roles.session.useDefaults'),
            icon: 'arrow-arc-left',
            inlineTestID: 'session-work-more.roles.useDefaults',
            onPress: async () => {
                for (const roleId of overrides) {
                    if (!await settleSessionRoleWrite(await roleActions.clearSessionOverride(sessionId, roleId, { serverId }))) return;
                }
            },
        });
        if (hasReports) actions.push({
            id: 'roles.applyToReports',
            title: t('roles.session.applyToReports'),
            icon: 'tree-structure',
            inlineTestID: 'session-work-more.roles.applyToReports',
            onPress: async () => { await settleSessionRoleWrite(await roleActions.applyToReports(sessionId, { serverId })); },
        });
        return actions;
    }, [crewOffer, hasReports, overrides, serverId, sessionId]);
}
