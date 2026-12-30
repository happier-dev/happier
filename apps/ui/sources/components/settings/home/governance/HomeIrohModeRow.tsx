import * as React from 'react';
import { SERVER_CONFIG } from '@happier-dev/protocol/serverConfig/registry';
import { isActionApprovalDeclinedErrorCode } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { HomeReachabilityV1 } from '@happier-dev/protocol/home/governance';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Switch } from '@/components/ui/forms/Switch';
import { Item } from '@/components/ui/lists/Item';
import { Modal } from '@/modal';
import { readServerAccountScopeOwnerLifetime } from '@/sync/domains/scope/serverAccountScope';
import { setHomeIrohMode } from '@/sync/ops/home/homeGovernanceOperations';
import { t } from '@/text';

import { HomeDeploymentFixedNote } from './HomeDeploymentFixedNote';
import type { HomeAdministrationContext } from './homeAdministrationContext';
import { homeGovernanceFailureNotice } from './homeGovernanceLabels';
import { homeAdmitsStrangers, reachCanRetireIroh } from './homeReachPresentation';

export function homeIrohStateCaption(reach: HomeReachabilityV1): string {
    if (reach.iroh.availability === 'not_available') return t('homeGovernance.reach.irohNotAvailable');
    if (reach.iroh.mode === 'disabled') return t(reach.iroh.state === 'failed'
        ? 'homeGovernance.reach.irohRetirementFailed'
        : 'homeGovernance.reach.irohOff');
    switch (reach.iroh.state) {
        case 'active':
            return t('homeGovernance.reach.irohActive');
        case 'starting':
        case 'not_composed':
            return t('homeGovernance.reach.irohStarting');
        case 'stopping':
        case 'retired':
            return t('homeGovernance.reach.irohOff');
        case 'unavailable':
        case 'failed':
            return t('homeGovernance.reach.irohFailed');
    }
}

/**
 * Direct connections (Iroh) for one Home: the one control that turns them on or off, through `home.reachability.iroh.set`
 * (`setHomeIrohMode`), adopting the reachability answer it returns. Reach and Certificate's Your gateway show this
 * same row; it applies at once, never with a page's Save. `blockedReason` keeps it still while the page around it has
 * changes of its own (Your gateway's "Save or cancel your certificate changes first").
 */
export const HomeIrohModeRow = React.memo(function HomeIrohModeRow(props: Readonly<{
    context: HomeAdministrationContext;
    reach: HomeReachabilityV1;
    adoptReach: (next: HomeReachabilityV1) => void;
    reload: () => void;
    title: string;
    blockedReason?: string | null;
    testID: string;
    showDivider?: boolean;
}>) {
    const { context, reach, adoptReach, reload } = props;
    const [busy, setBusy] = React.useState(false);
    const isOwner = context.projection.capabilities.manageHomeSettings;
    const available = reach.iroh.availability === 'available';
    const on = reach.iroh.mode === 'enabled';
    const locked = !isOwner || reach.iroh.modeFixed || !available;
    // Only a running Iroh can be retired; an unavailable one has nothing to turn off.
    const cannotRetire = available && on && !reachCanRetireIroh(reach);

    const setMode = React.useCallback(async (enabled: boolean) => {
        const credential = context.credentialLifetime && readServerAccountScopeOwnerLifetime(context.credentialLifetime);
        setBusy(true);
        try {
            const outcome = await setHomeIrohMode({ scope: context.scope, mode: enabled ? 'enabled' : 'disabled' });
            if (outcome.kind === 'succeeded') {
                if (credential?.isCurrent()) adoptReach(outcome.value);
                return;
            }
            if (outcome.kind === 'approval_pending') {
                context.requestApproval?.(outcome.artifactId);
                return;
            }
            if (isActionApprovalDeclinedErrorCode(outcome.failure.code)) return;
            const notice = homeGovernanceFailureNotice(outcome.failure);
            await Modal.alertAsync(notice.title, notice.body);
            reload();
        } finally {
            setBusy(false);
        }
    }, [adoptReach, context, reload]);

    // The Home keeps direct connections off while strangers could sign up through them.
    const refusedForExposure = on && reach.iroh.failureReason === 'exposure_proof_missing';
    const canRetry = available && (reach.iroh.state === 'failed' || refusedForExposure) && !locked && context.mutationsAvailable && !props.blockedReason;
    const stateCaption = homeIrohStateCaption(reach);
    const caption = refusedForExposure && homeAdmitsStrangers(context.projection)
        ? `${stateCaption} · ${t('homeGovernance.reach.exposureOpenSignup')}`
        : stateCaption;
    const subtitle = props.blockedReason
        ? `${caption} · ${props.blockedReason}`
        : !reach.iroh.modeFixed && cannotRetire && isOwner
            ? `${caption} · ${t('homeGovernance.reach.irohNeedsAddressHint')}`
            : caption;
    return (
        <Item
            testID={props.testID}
            title={props.title}
            subtitle={subtitle}
            subtitleLines={0}
            subtitleAccessory={reach.iroh.modeFixed
                ? <HomeDeploymentFixedNote keys={[SERVER_CONFIG.HAPPIER_HOME_IROH_MODE.key]} testID={props.testID} />
                : undefined}
            showChevron={false}
            showDivider={props.showDivider}
            mode={available ? undefined : 'info'}
            bottomElement={canRetry ? (
                <RoundButton
                    testID={`${props.testID}-retry`}
                    title={t('common.retry')}
                    size="small"
                    display="secondary"
                    disabled={busy}
                    onPress={() => { void setMode(on); }}
                />
            ) : undefined}
            bottomElementInset="text"
            rightElement={available ? (
                <Switch
                    testID={`${props.testID}-switch`}
                    value={on}
                    disabled={locked || busy || !context.mutationsAvailable || cannotRetire || Boolean(props.blockedReason)}
                    onValueChange={(next) => { void setMode(next); }}
                />
            ) : undefined}
        />
    );
});
