import { formatWithCachedDateTimeFormatter } from '@/utils/datetime/cachedIntlFormatters';
const LOCALE_DATE_TIME_OPTIONS: Intl.DateTimeFormatOptions = Object.freeze({
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    second: '2-digit',
});
import * as React from 'react';
import type { ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { TeamCredentialQuotaWindowV4Schema, type TeamCredentialQuotaReadResult } from '@happier-dev/protocol/providers/brokerRouteGrantV1';
import * as z from 'zod/mini';

import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { homeDomainFailureFromActionFailure } from '@/sync/api/home/homeDomainActions';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';

import { credentialFailureMessage } from './teamCredentialPresentation';

const Windows = z.strictObject({ windows: z.array(TeamCredentialQuotaWindowV4Schema) });
const quotaUnavailable = { ok: false, errorCode: 'quota_unavailable', error: 'quota_unavailable' } satisfies ActionExecuteFailure;

function refusalLine(failure: ActionExecuteFailure): string {
    if (failure.errorCode === 'quota_hidden') return t('teams.credentials.remainingQuota.hidden');
    if (failure.errorCode === 'quota_unavailable') {
        const { details } = failure;
        const reason = details && typeof details === 'object' && 'reason' in details ? details.reason : undefined;
        if (reason === 'no_online_machine') return t('teams.credentials.remainingQuota.noOnlineMachine');
        if (reason === 'confidential_path_unavailable') return t('teams.credentials.remainingQuota.confidentialPathUnavailable');
        return t('teams.credentials.remainingQuota.unavailable');
    }
    return credentialFailureMessage(homeDomainFailureFromActionFailure(failure)) ?? t('teams.credentials.remainingQuota.unavailable');
}

type Props = Readonly<{ scope: ServerAccountScope; resourceId: string }>;

export function TeamCredentialRecipientQuotaRows(props: Props) {
    const { scope, resourceId } = props;
    return <ScopedQuotaRows key={JSON.stringify([scope.serverId, scope.accountId, resourceId])} {...props} />;
}

function ScopedQuotaRows({ scope, resourceId }: Props) {
    const [result, setResult] = React.useState<Extract<TeamCredentialQuotaReadResult, { ok: true }> | ActionExecuteFailure | null>(null);
    const [loading, setLoading] = React.useState(false);
    const operation = React.useRef<AbortController | null>(null);
    React.useEffect(() => () => {
        operation.current?.abort();
        operation.current = null;
    }, []);

    const read = async () => {
        if (operation.current) return;
        const controller = new AbortController();
        operation.current = controller;
        setResult(null);
        setLoading(true);
        try {
            const [{ captureLazyActionAccountContext }, { executeDefaultActionInCapturedAccount }] = await Promise.all([
                import('@/sync/ops/actions/actionAccountContext'),
                import('@/sync/ops/actions/defaultActionExecutor'),
            ]);
            const account = await captureLazyActionAccountContext(scope.serverId, controller.signal);
            if (account.accountId !== scope.accountId) return;
            const response = await executeDefaultActionInCapturedAccount(account, 'connectedServices.quota.get', { teamCredential: { resourceId } }, {
                surface: 'ui', signal: controller.signal,
            });
            if (controller.signal.aborted) return;
            if (!response.ok) {
                setResult(response);
                return;
            }
            const output = Windows.safeParse(response.result);
            setResult(output.success ? { ok: true, windows: output.data.windows } : quotaUnavailable);
        } catch {
            if (!controller.signal.aborted) setResult(quotaUnavailable);
        } finally {
            if (operation.current === controller) {
                operation.current = null;
                setLoading(false);
            }
        }
    };
    return (
        <ItemGroup>
            <Item testID="team-credential-remaining-quota" title={t('teams.credentials.remainingQuota.title')}
                subtitle={result?.ok === false ? refusalLine(result) : undefined}
                detail={result === null && !loading ? t('connectedServicesCollection.checkUsageResetOutcome') : undefined}
                loading={loading} disabled={loading} onPress={read} showChevron={false} />
            {result?.ok === true ? result.windows.map(window => (
                <Item key={window.meterId} title={window.label} detail={`${Math.round(window.remainingPct)}%`}
                    subtitle={window.resetsAt === null ? undefined : formatWithCachedDateTimeFormatter(window.resetsAt, undefined, LOCALE_DATE_TIME_OPTIONS)} showChevron={false} />
            )) : null}
        </ItemGroup>
    );
}
