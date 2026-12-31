import type { AccountNoticeArtifactHeaderV1 } from '@happier-dev/protocol/activity/usageNoticeArtifactV1';
import type { SharedChartCheckConsentNoticeSourceV1, SharedChartCheckNoticeSourceV1 } from '@happier-dev/protocol/automations/sharedChartCheckConsentV1';

import { sharePrincipalKey } from '@/components/sharing/sharePrincipalPresentation';
import { t } from '@/text';

/** What a check on a shared chart has to say: somebody asks or answered, or it noticed something. The Home stores no words. */
export type SharedCheckNotice = Readonly<{ sharedChartCheck?: SharedChartCheckNoticeSourceV1; sharedChartCheckConsent?: SharedChartCheckConsentNoticeSourceV1 }>;

export function sharedCheckAskerAccountId({ source }: AccountNoticeArtifactHeaderV1): string | undefined {
    return source.kind === 'host' && source.topic === 'shared_chart_check_consent' && source.event === 'asked' ? source.requesterAccountId : undefined;
}

export function sharedCheckNoticeText({ sharedChartCheck, sharedChartCheckConsent: consent }: SharedCheckNotice,
    people: ReadonlyMap<string, string> | null | undefined): Readonly<{ title: string; body: string | null }> | null {
    if (sharedChartCheck) return { title: t(sharedChartCheck.event === 'recovered' ? 'sharedChecks.recovered' : 'sharedChecks.noticed'), body: null };
    if (!consent) return null;
    switch (consent.event) {
        case 'asked': return { title: t('sharedChecks.question', { name: people?.get(sharePrincipalKey({ kind: 'account', accountId: consent.requesterAccountId })) ?? null }),
            body: t('sharedChecks.whatTheyGet') };
        case 'accepted': return { title: t('sharedChecks.accepted'), body: t('sharedChecks.acceptedLine') };
        case 'declined': return { title: t('sharedChecks.declined'), body: t('sharedChecks.declinedLine') };
    }
}
