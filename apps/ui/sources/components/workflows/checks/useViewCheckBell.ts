import * as React from 'react';
import { canWatchAnalyticsViewBodyV1 } from '@happier-dev/database-protocol/v1';
import type { WidgetInstanceV1 } from '@happier-dev/protocol/widgets/widgetInstanceV1';

import { useArtifactBody } from '@/components/artifacts/useArtifactBody';
import { useArtifact } from '@/sync/store/hooks';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import type { WidgetFrameBell } from '@/components/widgets/frame/WidgetFrame';
import { readWidgetViewId } from '@/components/widgets/frame/widgetFrameTitle';
import { useWorkflowTriggerSets } from '@/components/workflows/triggers/useWorkflowTriggerSets';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { t } from '@/text';

import { buildNumberCheckHref } from './numberCheckRoute';
import { readViewChecks } from './viewCheck';

const ACCOUNT_INLINE = { scope: 'account_inline' } as const;

/** The bell of a widget whose number can be read again: "Tell me when…", and where its checks open once it has some. */
export function useViewCheckBell(instance: WidgetInstanceV1 | null, name: string, available: boolean): WidgetFrameBell | undefined {
    const artifactId = available && instance !== null ? readWidgetViewId(instance) : null;
    const { sets, readCurrentSets } = useWorkflowTriggerSets(ACCOUNT_INLINE, undefined, { demanded: artifactId !== null });
    const router = useRouter();
    const active = React.useMemo(() => artifactId !== null && readViewChecks(sets, artifactId).length > 0, [sets, artifactId]);
    const offeredId = active ? null : artifactId;
    const artifact = useArtifact(offeredId);
    const opened = useArtifactBody(offeredId ?? '', artifact, { readMissing: offeredId !== null });
    const view = opened.result?.artifact ?? artifact;
    const watchable = React.useMemo(() => view?.isDecrypted === true && canWatchAnalyticsViewBodyV1(view.body), [view]);
    return React.useMemo(() => artifactId === null || (!active && !watchable) ? undefined : {
        active,
        label: active ? t('viewChecks.openCheck', { name }) : t('viewChecks.open'),
        ...(active ? {} : { hint: t('viewChecks.openHint') }),
        onPress: async () => {
            const lifetime = captureActiveServerAccountScopeLifetime();
            if (active && lifetime) {
                const [{ readListedHostedDataViewDelivery }, monitoring] = await Promise.all([
                    import('@/sync/domains/workflows/hostedDataViewDeliveryBroker'), import('./monitoringMetricChecks'),
                ]);
                const records = readViewChecks(readCurrentSets(), artifactId, readListedHostedDataViewDelivery);
                const [check] = records;
                if (records.length === 1 && check?.triggerId && lifetime.isCurrent()) {
                    const { set, triggerId } = check;
                    let privateChecks: Awaited<ReturnType<typeof monitoring.readPrivateMonitoringChecks>> | undefined;
                    if (check.kind === 'sealed') {
                        const controller = new AbortController();
                        const retirement = lifetime.onRetire(() => controller.abort());
                        try {
                            privateChecks = await monitoring.readPrivateMonitoringChecks([set], lifetime, controller.signal).catch(() => undefined);
                        } finally { retirement.dispose(); }
                    }
                    const row = monitoring.findMonitoringMetricCheck(monitoring.projectMonitoringMetricChecks([set], privateChecks),
                        { automationId: set.automationId, triggerId });
                    if (row && lifetime.isCurrent()) {
                        router.push(buildNumberCheckHref(row));
                        return;
                    }
                }
            }
            const { showViewCheckSheet } = await import('./ViewCheckSheet');
            if (!lifetime || lifetime.isCurrent()) showViewCheckSheet({ artifactId, name });
        },
    }, [artifactId, active, name, readCurrentSets, router, watchable]);
}
