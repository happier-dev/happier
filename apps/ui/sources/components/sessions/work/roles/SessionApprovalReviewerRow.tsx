import * as React from 'react';

import { settleSessionRoleWrite } from '@/components/roles/session/sessionRole';
import { SegmentedChoiceItem } from '@/components/ui/lists/SegmentedChoiceItem';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { useSessionSelector } from '@/sync/domains/state/storage';
import { useScopedAccountSetting } from '@/sync/store/settingsReadHooks';
import { roleActions } from '@/sync/ops/roles/roleActions';
import { t } from '@/text';

type ApprovalReviewerChoice = 'default' | 'on' | 'off';

export function SessionApprovalReviewerRow(props: Readonly<{ sessionId: string; serverId?: string | null; accountScope?: ServerAccountScope | null }>) {
    const sessionValue = useSessionSelector(props.sessionId, props.serverId, (session) => {
        const value = session ? readSessionOwnerMetadataView(session)?.approvalReviewerEnabled : undefined;
        return typeof value === 'boolean' ? value : null;
    });
    const accountDefault = t(useScopedAccountSetting(props.accountScope, 'approvalReviewerEnabled') === true ? 'common.on' : 'common.off');
    const value: ApprovalReviewerChoice = sessionValue === null ? 'default' : sessionValue ? 'on' : 'off';
    const [pending, setPending] = React.useState(false);
    const choose = async (next: ApprovalReviewerChoice) => {
        if (next === value || pending) return;
        setPending(true);
        try {
            const enabled = next === 'default' ? null : next === 'on';
            await settleSessionRoleWrite(await roleActions.setApprovalReviewer(props.sessionId, enabled, { serverId: props.serverId }));
        } finally {
            setPending(false);
        }
    };
    return (
        <SegmentedChoiceItem<ApprovalReviewerChoice>
            testID="session-approval-reviewer"
            testIDPrefix="session-approval-reviewer"
            title={t('roles.delegation.approvalReviewer')}
            subtitle={sessionValue === null
                ? t('roles.session.approvalReviewerFollowsDefault', { value: accountDefault })
                : t('roles.session.approvalReviewerOverride', { value: accountDefault })}
            subtitleTestID="session-approval-reviewer.state"
            accessibilityHint={t('roles.delegation.approvalReviewerDescription')}
            options={[
                { id: 'default', label: t('common.default') },
                { id: 'on', label: t('common.on') },
                { id: 'off', label: t('common.off') },
            ]}
            value={value}
            disabled={pending}
            onChange={(next) => { void choose(next); }}
        />
    );
}
