import * as React from 'react';
import { Platform, View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { CUSTOMER_REFERRAL_CLAIM_ACTION_ID, CUSTOMER_REFERRAL_LINK_ACTION_ID } from '@happier-dev/protocol/actions/actionIds';
import {
    CustomerReferralClaimResultV1Schema, CustomerReferralCodeV1Schema, CustomerReferralLinkV1Schema,
} from '@happier-dev/protocol/plans/accountPlanV1';

import { useActionApprovalContinuation } from '@/components/approvals/useActionApprovalContinuation';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { redeemAppleReferralReward } from '@/sync/domains/purchases/purchaseFlow';
import { getActiveServerAccountScope } from '@/sync/domains/scope/activeServerAccountScope';
import { serverAccountScopeKeySuffix, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { isTeamActionApprovalPendingError, runTeamAction } from '@/sync/ops/teams/teamActionClient';
import { t } from '@/text';
import { isClipboardWriteCopied, writeClipboardStringSafeResult, writeResolvedClipboardTextFromUi } from '@/utils/ui/clipboard';

type ReferralProps = Readonly<{
    referralCode?: string;
}>;

export function PlanReferralsSection(props: ReferralProps) {
    const scope = getActiveServerAccountScope();
    if (!scope) return null;
    const scopeKey = serverAccountScopeKeySuffix(scope);
    return <ScopedPlanReferralsSection key={JSON.stringify([scopeKey, props.referralCode])} scope={scope} scopeKey={scopeKey} {...props} />;
}

function ScopedPlanReferralsSection({ scope, scopeKey, referralCode }: ReferralProps & Readonly<{
    scope: ServerAccountScope;
    scopeKey: string;
}>) {
    const [copyStatus, setCopyStatus] = React.useState<'copied' | 'failed' | null>(null);
    const [approvedLink, setApprovedLink] = React.useState<string>();
    const [claimStatus, setClaimStatus] = React.useState<'applied' | 'claimed' | 'unavailable' | 'failed' | null>(null);
    const [rewardStatus, setRewardStatus] = React.useState<'rewardUnavailable' | 'failed' | null>(null);
    const [busy, setBusy] = React.useState(false);
    const [codeDraft, setCodeDraft] = React.useState(referralCode ?? '');
    const code = CustomerReferralCodeV1Schema.safeParse(codeDraft.trim());
    const { approvalPending, openApproval, requestApproval } = useActionApprovalContinuation({
        scopeKey, serverId: scope.serverId, onExecuted: () => undefined,
    });

    const copyLink = async () => {
        setBusy(true);
        try {
            const outcome = await writeResolvedClipboardTextFromUi(async () => {
                if (approvedLink) return approvedLink;
                const result = await runTeamAction({
                    scope, actionId: CUSTOMER_REFERRAL_LINK_ACTION_ID, input: {},
                    outputSchema: CustomerReferralLinkV1Schema,
                    onApprovalSucceeded: ({ url }) => setApprovedLink(url),
                    onApprovalFailed: () => setCopyStatus('failed'),
                });
                return result.kind === 'succeeded' ? result.value.url : undefined;
            }, writeClipboardStringSafeResult);
            setCopyStatus(isClipboardWriteCopied(outcome) ? 'copied' : 'failed');
        } catch (error) {
            if (isTeamActionApprovalPendingError(error)) requestApproval(error.registration);
            else setCopyStatus('failed');
        } finally {
            setBusy(false);
        }
    };

    const applyReferral = async () => {
        if (!code.success) return;
        function applyFailure(code?: string) {
            setClaimStatus(code === 'referral_already_attributed' ? 'claimed'
                : code === 'referral_unavailable' ? 'unavailable' : 'failed');
        }
        setBusy(true);
        try {
            const result = await runTeamAction({
                scope, actionId: CUSTOMER_REFERRAL_CLAIM_ACTION_ID, input: { referralCode: code.data },
                outputSchema: CustomerReferralClaimResultV1Schema,
                approval: 'surface_confirmed',
                onApprovalSucceeded: () => setClaimStatus('applied'),
                onApprovalFailed: applyFailure,
            });
            if (result.kind === 'succeeded') setClaimStatus('applied');
            else applyFailure(result.failure.code ?? undefined);
        } catch (error) {
            if (isTeamActionApprovalPendingError(error)) requestApproval(error.registration);
            else applyFailure();
        } finally {
            setBusy(false);
        }
    };

    const redeemReward = async () => {
        setBusy(true);
        try {
            const result = await redeemAppleReferralReward(scope.accountId);
            setRewardStatus(result === 'opened' ? null : result === 'unavailable' ? 'rewardUnavailable' : 'failed');
        } finally {
            setBusy(false);
        }
    };

    const applyDisabled = !code.success || busy || approvalPending || claimStatus === 'applied';

    return (
        <ItemGroup title={t('planSurface.referrals.title')}>
            {approvalPending ? <Item title={t('approvals.status.open')} onPress={openApproval} /> : null}
            <Item
                title={t('planSurface.referrals.haveCode')}
                subtitle={claimStatus ? t(`planSurface.referrals.${claimStatus}`) : undefined}
                subtitleLines={0}
                accessoryLayout="adaptive"
                showChevron={false}
                rightElement={<View style={styles.codeControls}>
                    <FieldTextInput
                        testID="plan-referral-code"
                        accessibilityLabel={t('planSurface.referrals.haveCode')}
                        autoCapitalize="none"
                        value={codeDraft}
                        editable={!busy && !approvalPending && claimStatus !== 'applied'}
                        onChangeText={value => {
                            setCodeDraft(value);
                            setClaimStatus(null);
                        }}
                        onSubmitEditing={applyDisabled ? undefined : () => void applyReferral()}
                        style={styles.codeField}
                    />
                    <RoundButton
                        testID="plan-referral-apply"
                        size="small"
                        display="secondary"
                        title={t('planSurface.referrals.apply')}
                        disabled={applyDisabled}
                        onPress={() => void applyReferral()}
                    />
                </View>}
            />
            <Item
                testID="plan-referral-copy-link"
                title={t('planSurface.referrals.copy')}
                subtitle={copyStatus === 'copied' ? t('common.copied')
                    : copyStatus === 'failed' ? t('planSurface.referrals.failed')
                    : t('planSurface.referrals.shareDescription')}
                subtitleLines={0}
                showChevron={false}
                disabled={busy || approvalPending}
                onPress={() => void copyLink()}
            />
            {Platform.OS === 'ios' ? <Item
                title={t('planSurface.referrals.redeemReward')}
                subtitle={rewardStatus ? t(`planSurface.referrals.${rewardStatus}`) : undefined}
                subtitleLines={0}
                disabled={busy || approvalPending}
                onPress={() => void redeemReward()}
            /> : null}
        </ItemGroup>
    );
}

const styles = StyleSheet.create(() => ({
    codeControls: { flexDirection: 'row', alignItems: 'center', gap: 8, flexShrink: 1 },
    codeField: { flexGrow: 1, flexShrink: 1, minWidth: 160 },
}));
