import * as React from 'react';
import { TeamCredentialQuotaWindowV4Schema, type TeamCredentialQuotaReadResult } from '@happier-dev/protocol/providers/brokerRouteGrantV1';
import * as z from 'zod/mini';

import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';

const Windows = z.strictObject({ windows: z.array(TeamCredentialQuotaWindowV4Schema) });

function refusalLine(result: Extract<TeamCredentialQuotaReadResult, { ok: false }>) {
    if (result.reasonCode === 'quota_hidden') return t('teams.credentials.remainingQuota.hidden');
    if (result.reasonCode === 'quota_unavailable' && result.reason === 'no_online_machine') {
        return t('teams.credentials.remainingQuota.noOnlineMachine');
    }
    if (result.reasonCode === 'quota_unavailable' && result.reason === 'confidential_path_unavailable') {
        return t('teams.credentials.remainingQuota.confidentialPathUnavailable');
    }
    return t('teams.credentials.remainingQuota.unavailable');
}

type Props = Readonly<{ scope: ServerAccountScope; resourceId: string }>;

export function TeamCredentialRecipientQuotaRows(props: Props) {
    const { scope, resourceId } = props;
    return <ScopedQuotaRows key={JSON.stringify([scope.serverId, scope.accountId, resourceId])} {...props} />;
}

function ScopedQuotaRows({ scope, resourceId }: Props) {
    const [result, setResult] = React.useState<TeamCredentialQuotaReadResult | null>(null);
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
            const output = response.ok ? Windows.safeParse(response.result) : null;
            if (output?.success) setResult({ ok: true, windows: output.data.windows });
            else if (!response.ok && response.errorCode === 'quota_hidden') setResult({ ok: false, reasonCode: 'quota_hidden' });
            else {
                const details: unknown = !response.ok ? response.details : undefined;
                const reason = details && typeof details === 'object' && 'reason' in details ? details.reason : undefined;
                setResult({ ok: false, reasonCode: 'quota_unavailable',
                    ...(reason === 'no_online_machine' || reason === 'confidential_path_unavailable' ? { reason } : {}) });
            }
        } catch {
            if (!controller.signal.aborted) setResult({ ok: false, reasonCode: 'quota_unavailable' });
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
                loading={loading} disabled={loading} onPress={read} showChevron={false} />
            {result?.ok === true ? result.windows.map(window => (
                <Item key={window.meterId} title={window.label} detail={`${Math.round(window.remainingPct)}%`}
                    subtitle={window.resetsAt === null ? undefined : new Date(window.resetsAt).toLocaleString()} showChevron={false} />
            )) : null}
        </ItemGroup>
    );
}
