import * as React from 'react';

import {
    limitMetricLabel,
    limitPeriodLabel,
    limitSubjectKindLabel,
    orderTeamCredentialLimits,
    presentCredentialReadFailure,
} from '@/components/settings/teams/credentials/teamCredentialPresentation';
import { useTeamReadFailureAction } from '@/components/settings/teams/useTeamReadFailureAction';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { useTeamCredentialUsageLimits } from '@/hooks/teams/useTeamCredentialResources';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';

export function CredentialAccountShareLimits({ scope, resourceId, resourceRevision, recipient }: Readonly<{
    scope: ServerAccountScope;
    resourceId: string;
    resourceRevision: number;
    recipient: Readonly<{ accountId: string; name: string }>;
}>) {
    const limits = useTeamCredentialUsageLimits({ scope, resourceId, resourceRevision, enabled: true });
    const readFailureAction = useTeamReadFailureAction();
    const rows = orderTeamCredentialLimits(limits.rows.filter(limit =>
        limit.subjectKind === 'resource' || limit.subjectKind === 'each_member'
        || (limit.subjectKind === 'team_member' && limit.subjectId === recipient.accountId),
    ));
    const failure = limits.error;
    const refusal = failure ? presentCredentialReadFailure(failure, () => readFailureAction(failure, {
        onPress: () => void (limits.failedContinuation ? limits.loadMore() : limits.reload()),
    })) : null;

    return (
        <ItemGroup title={t('teams.credentials.limits.title')}>
            {limits.status === 'loading' ? (
                <SurfaceStateCard kind="loading" size="line" title={t('common.loading')} />
            ) : null}
            {refusal ? (
                <SurfaceStateCard kind="error" size="line" title={refusal.message} action={refusal.action} />
            ) : null}
            {limits.status === 'ready' && rows.length === 0 && !limits.hasMore ? (
                <Item title={t('teams.credentials.limits.empty')} showChevron={false} />
            ) : null}
            {rows.map(limit => (
                <Item
                    key={limit.id}
                    testID={`credential-account-share-limit:${limit.id}`}
                    title={limit.subjectKind === 'team_member' ? recipient.name
                        : limit.subjectKind === 'each_member' ? t('homeGovernance.compute.eachPerson')
                            : limitSubjectKindLabel(limit.subjectKind)}
                    subtitle={`${limitMetricLabel(limit.metric)} · ${limitPeriodLabel(limit.period)} · ${limit.maximum}`}
                    detail={limit.enabled ? undefined : t('teams.credentials.limits.disabled')}
                    showChevron={false}
                />
            ))}
            {limits.hasMore && !limits.failedContinuation ? (
                <Item
                    title={limits.status === 'loading_more' ? t('common.loading') : t('homeGovernance.loadMore')}
                    disabled={limits.status === 'loading_more'}
                    onPress={() => void limits.loadMore()}
                    showChevron={false}
                />
            ) : null}
        </ItemGroup>
    );
}
