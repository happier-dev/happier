import * as React from 'react';

import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Modal } from '@/modal';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';

import { readPausedList, readPermissionTrigger, usePausedPermissions, type PausedPermissions, type StandingPermission } from './pausedPermissions';

/** Allows paused permissions again and says why when that didn't work. */
export async function allowPausedAgain(paused: PausedPermissions, permissions: readonly StandingPermission[]): Promise<void> {
    const result = await paused.allow(permissions.map(({ permissionDigest }) => permissionDigest));
    if (result !== 'allowed') await Modal.alertAsync(t('standingPermissions.pausedTitle'), t(`standingPermissions.${result}`));
}

/** A trigger that waits for the person since their key changed. One that can't be allowed as it is asks to be saved again. */
export function PausedPermissionLine({ testID, automationId, triggerId, accountLifetime }: Readonly<{
    testID: string;
    automationId: string;
    triggerId: string;
    accountLifetime?: ServerAccountScopeLifetime | null;
}>) {
    const paused = usePausedPermissions(accountLifetime);
    const own = readPausedList(paused).filter(permission => {
        const trigger = readPermissionTrigger(permission);
        return trigger?.automationId === automationId && trigger.triggerId === triggerId;
    });
    if (own.length === 0) return null;
    return own.every(({ confirmable }) => confirmable)
        ? <SurfaceStateCard testID={testID} size="line" kind="warning" title={t('standingPermissions.pausedTitle')}
            action={{ testID: `${testID}-allow`, label: t('standingPermissions.allowAgain'), onPress: () => allowPausedAgain(paused, own) }} />
        : <SurfaceStateCard testID={testID} size="line" kind="warning" title={t('standingPermissions.saveAgain')} />;
}
