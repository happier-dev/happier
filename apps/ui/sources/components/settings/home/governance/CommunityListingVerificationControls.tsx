import * as React from 'react';
import { isActionApprovalDeclinedErrorCode } from '@happier-dev/protocol/actions/actionExecutionResult';
import { confirmForCapturedAccount } from '@/components/settings/apiTokens/confirmForCapturedAccount';
import { publishPresentationNotice } from '@/components/sessions/presentation/presentationNotices';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { SectionButtonRow } from '@/components/ui/lists/SectionButtonRow';
import { Modal } from '@/modal';
import { moderateCommunityIndex } from '@/sync/ops/home/communityIndexModerationOperations';
import { t } from '@/text';
import type { HomeAdministrationContext } from './homeAdministrationContext';
import { homeGovernanceFailureNotice } from './homeGovernanceLabels';

type ListingDecision = 'restore' | 'verificationGrant' | 'verificationRevoke';

/** Explicit slug-addressed operator Actions also reach listings with no reports. The Home owns permission. */
export function CommunityListingVerificationControls({ context, onRestored }: Readonly<{ context: HomeAdministrationContext; onRestored: () => void }>) {
    const [pending, setPending] = React.useState<ListingDecision | null>(null);
    const inFlight = React.useRef(false);
    const change = async (operation: ListingDecision) => {
        if (inFlight.current) return;
        inFlight.current = true;
        setPending(operation);
        try {
            const restoring = operation === 'restore';
            const label = restoring ? t('homeGovernance.communityReports.restoreAction') : t(operation === 'verificationGrant'
                ? 'homeGovernance.communityReports.verificationGrant' : 'homeGovernance.communityReports.verificationRevoke');
            // Capture before the prompts: changing Home or signing in as someone else cannot retarget this decision.
            let slug = '';
            let reason = '';
            const target = await confirmForCapturedAccount({ captureDestructiveTarget: () => context.captureDestructiveTarget?.() ?? null }, async () => {
                slug = (await Modal.prompt(t('homeGovernance.communityReports.verificationListingTitle'),
                    t('homeGovernance.communityReports.verificationListingBody')))?.trim() ?? '';
                if (!slug) return false;
                const title = restoring ? t('homeGovernance.communityReports.restoreTitle', { listing: slug }) : label;
                const body = restoring ? t('homeGovernance.communityReports.restoreBody') : t('homeGovernance.communityReports.verificationReason');
                reason = (await Modal.prompt(title, body,
                    { placeholder: t('homeGovernance.person.publicProfileReason'), confirmText: label }))?.trim() ?? '';
                return reason.length > 0;
            });
            if (!target) return;
            const outcome = await moderateCommunityIndex({ scope: target.scope, decision: { operation, slug, reason } });
            if (outcome.kind === 'succeeded') {
                const key = restoring ? 'community-restore' : 'community-verification';
                publishPresentationNotice({ key: `${key}:${slug}`, severity: 'info', message: `${label}: ${slug}` });
                if (restoring) onRestored();
                return;
            }
            if (outcome.kind === 'approval_pending') {
                context.requestApproval?.(outcome.artifactId);
                return;
            }
            if (isActionApprovalDeclinedErrorCode(outcome.failure.code)) return;
            const notice = homeGovernanceFailureNotice(outcome.failure, { effect: 'write' });
            await Modal.alertAsync(notice.title, notice.body);
        } finally {
            inFlight.current = false;
            setPending(null);
        }
    };
    const disabled = pending !== null || !context.mutationsAvailable || context.approvalPending;
    return <>
        <ItemGroup title={t('homeGovernance.communityReports.verificationTitle')}
        description={t('homeGovernance.communityReports.verificationDescription')} surface="none">
        <SectionButtonRow>
            <RoundButton size="small" display="secondary" title={t('homeGovernance.communityReports.verificationGrant')}
                disabled={disabled} loading={pending === 'verificationGrant'} onPress={() => change('verificationGrant')} testID="home-community-verification-grant" />
            <RoundButton size="small" display="secondary" title={t('homeGovernance.communityReports.verificationRevoke')}
                disabled={disabled} loading={pending === 'verificationRevoke'} onPress={() => change('verificationRevoke')} testID="home-community-verification-revoke" />
        </SectionButtonRow>
        </ItemGroup>
        <ItemGroup surface="none">
            <SectionButtonRow>
                <RoundButton size="small" display="secondary" title={t('homeGovernance.communityReports.restore')}
                    disabled={disabled} loading={pending === 'restore'} onPress={() => change('restore')} testID="home-community-listing-restore" />
            </SectionButtonRow>
        </ItemGroup>
    </>;
}
