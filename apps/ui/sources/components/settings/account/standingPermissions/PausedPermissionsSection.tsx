import * as React from 'react';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { CONNECTED_ACCOUNTS_SETTINGS_ROUTE } from '@/sync/domains/connectedServices/connectedAccountSettingsRoute';
import { useActiveServerAccountScopeLifetime } from '@/sync/domains/state/storage';
import { t } from '@/text';

import { allowPausedAgain } from './PausedPermissionLine';
import {
    readPausedList, readPermissionTrigger, usePausedPermissions, useSavedSignIns, useWaitingKeyChange, type StandingPermission,
} from './pausedPermissions';
import { useStandingPermissionRows } from './useStandingPermissionRows';

/** What waits for the person since their key changed, all in one place. Nothing is said while everything works. */
export const PausedPermissionsSection = React.memo(function PausedPermissionsSection() {
    const router = useRouter();
    const lifetime = useActiveServerAccountScopeLifetime();
    const paused = usePausedPermissions();
    const waiting = useWaitingKeyChange(lifetime, paused.reading);
    const permissions = readPausedList(paused);
    const signIns = useSavedSignIns(lifetime, permissions);
    const rows = useStandingPermissionRows(permissions, { lifetime, signIns });
    const [allowing, setAllowing] = React.useState(false);
    const allow = async (chosen: readonly StandingPermission[]) => {
        setAllowing(true);
        try { await allowPausedAgain(paused, chosen); } finally { setAllowing(false); }
    };
    const setUp = (permission: StandingPermission) => {
        const trigger = readPermissionTrigger(permission);
        if (trigger) return router.push({ pathname: '/workflows', params: { trigger: trigger.automationId, triggerId: trigger.triggerId } });
        const signIn = permission.permission.entries.flatMap(entry => signIns.get(entry.entryDigest) ?? [])[0];
        router.push(signIn?.route ?? CONNECTED_ACCOUNTS_SETTINGS_ROUTE);
    };
    const confirmable = permissions.filter(permission => permission.confirmable);
    // A service that can't be reached is one fact: the waiting change already says it.
    const unavailable = !waiting && paused.reading?.kind === 'unavailable';
    return <>
        {waiting ? <ItemGroup title={t('standingPermissions.savedSignInsTitle')}>
            <SurfaceStateCard testID="settings-account-key-change-waiting" size="line" kind="warning"
                title={t('standingPermissions.waitingTitle')} reason={t('standingPermissions.waitingBody')} />
        </ItemGroup> : null}
        {rows.length || unavailable ? <ItemGroup testID="settings-account-paused-permissions" title={t('standingPermissions.pausedTitle')}
            action={confirmable.length > 1 ? <RoundButton testID="settings-account-paused-permissions-allow-all" size="small" display="secondary"
                title={t('standingPermissions.allowAll')} disabled={allowing} onPress={() => { void allow(confirmable); }} /> : undefined}>
            {unavailable ? <SurfaceStateCard testID="settings-account-paused-permissions-unavailable" size="line" kind="warning"
                title={t('standingPermissions.listUnavailable')} action={{ label: t('common.retry'), onPress: paused.retry }} />
                : rows.map(({ key, permission, title, subtitle }) => <Item key={key} testID={`settings-account-paused-permission:${key}`}
                    title={title} subtitle={subtitle} subtitleLines={0} mode="info" showChevron={false}
                    rightElement={permission.confirmable
                        ? <RoundButton testID={`settings-account-paused-permission:${key}:allow`} size="small" display="secondary"
                            title={t('standingPermissions.allowAgain')} accessibilityLabel={`${t('standingPermissions.allowAgain')}: ${title}`}
                            disabled={allowing} action={() => allow([permission])} />
                        : <RoundButton testID={`settings-account-paused-permission:${key}:set-up`} size="small" display="secondary"
                            title={t('standingPermissions.setUp')} accessibilityLabel={`${t('standingPermissions.setUp')}: ${title}`}
                            onPress={() => setUp(permission)} />} />)}
        </ItemGroup> : null}
    </>;
});
