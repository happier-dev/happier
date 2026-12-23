import * as React from 'react';
import { buildQualifiedPluginContributionKey, type PluginContributionIdentityV1 } from '@happier-dev/protocol/plugins/contribution-identity';

import {
    useProjectedConnectedServicesRegistry,
    useProjectedPluginLocalizedTextResolver,
} from '@/components/appShell/plugins/AppShellPluginUiProjection';
import { Modal } from '@/modal';
import { readConnectedAccountStatusConsent, type ConnectedServiceRegistrySnapshot } from '@/sync/domains/connectedServices/connectedServiceRegistry';
import { t } from '@/text';
import { requestOpenExternalUrl } from '@/utils/url/requestOpenExternalUrl';

type ConsentNotice = Readonly<{ serviceKey: string; text: string; learnMoreUrl: string }>;

/**
 * The one ask before account-status reads turn on for a service whose declaration needs consent:
 * turning on an Agent's "Show quota and account status" or creating a pool, the two inputs the
 * daemon's consent check reads.
 * Each such service's notice is asked in its own words; the result is `true` only when every one
 * is continued, or when none needs consent. "Learn more" opens the service's page and asks again,
 * so reading the page never counts as an answer; dismissing means no.
 */
async function presentConnectedAccountStatusConsent(notices: readonly ConsentNotice[]): Promise<boolean> {
    for (const notice of notices) {
        for (;;) {
            let answer = 'cancel' as 'continue' | 'cancel' | 'learn_more';
            await Modal.alertAsync(t('connectedServices.accountStatusConsent.title'), notice.text, [
                { text: t('connectedServices.accountStatusConsent.learnMore'), onPress: () => { answer = 'learn_more'; } },
                { text: t('common.cancel'), style: 'cancel', onPress: () => { answer = 'cancel'; } },
                { text: t('common.continue'), onPress: () => { answer = 'continue'; } },
            ]);
            if (answer === 'continue') break;
            if (answer === 'cancel') return false;
            await requestOpenExternalUrl(notice.learnMoreUrl);
        }
    }
    return true;
}

/**
 * Resolves `(services) => Promise<boolean>` against the registry the surface follows (another
 * scope's snapshot), or the focused Account's.
 */
export function useConnectedAccountStatusConsentConfirm(
    followedRegistry?: Pick<ConnectedServiceRegistrySnapshot, 'entries'>,
): (services: readonly PluginContributionIdentityV1[]) => Promise<boolean> {
    const focusedRegistry = useProjectedConnectedServicesRegistry();
    const registry = followedRegistry ?? focusedRegistry;
    const localize = useProjectedPluginLocalizedTextResolver();
    return React.useCallback(async (services) => {
        const byKey = new Map<string, ConsentNotice>();
        for (const service of services) {
            const consent = readConnectedAccountStatusConsent(service, registry);
            if (!consent) continue;
            const serviceKey = buildQualifiedPluginContributionKey(service);
            if (!byKey.has(serviceKey)) {
                byKey.set(serviceKey, { serviceKey, text: localize(service.pluginId, consent.notice), learnMoreUrl: consent.learnMoreUrl });
            }
        }
        return await presentConnectedAccountStatusConsent([...byKey.values()]);
    }, [localize, registry]);
}
