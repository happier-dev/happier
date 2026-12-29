import { HOME_BROKER_ENTRIES_PATH_V1 } from '@happier-dev/protocol/broker/brokerJobV1';
import { BrokerOAuthSealedCompletionAnswerV1Schema } from '@happier-dev/protocol/broker/brokerOAuthV1';
import { HOME_CHANNEL_APP_BROKER_OAUTH_MODE_V1, HOME_CHANNEL_APP_PLUGIN_IDS_V1, SLACK_HOME_APP_INSTALLATION_V1 } from '@happier-dev/protocol/plugins/contributions/webhooks';
import { z } from 'zod/mini';

import { randomUUID } from '@/platform/randomUUID';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { canonicalizeServerUrl } from '@/sync/domains/server/url/serverUrlCanonical';
import { captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { prepareInstalledBrokerOAuthEntry } from '@/sync/ops/actions/actionAccountAutomationArming';
import { createUiConnectedAccountCredentialPersistence } from '@/sync/ops/connectedAccounts/connectedAccountCredentialPersistence';
import { subscribeToConnectedAccountBrokerReturn } from '@/sync/ops/connectedAccounts/connectedAccountOAuthCallback';
import type { AppConfig } from '@/sync/runtime/appConfig';
import { openExternalUrl } from '@/utils/url/openExternalUrl';

import { homeAppRefusal } from './homeAppApproval';

type OAuthPin = Extract<AppConfig['happierCloudBrokerPin'], { callbackUrl: string }>;
const installationProof = z.object({ installationAuthorizationRef: z.string().check(z.minLength(1)) });

export async function connectBrokerHomeSlackApp(
    lifetime: ServerAccountScopeLifetime,
    pin: OAuthPin | undefined,
    signal: AbortSignal,
    show: (state: 'approving' | 'finishing') => void,
) {
    if (!pin) throw homeAppRefusal('broker_signer_unavailable');
    const account = await captureLazyActionAccountContext(lifetime.scope.serverId, signal, undefined, lifetime.scope);
    try {
        if (account.serverIdentityId !== pin.homeId || canonicalizeServerUrl(account.endpointUrl) !== canonicalizeServerUrl(pin.homeOrigin)
            || !lifetime.isCurrent()) throw homeAppRefusal('broker_signer_unavailable');
        const post = async (value: object): Promise<unknown> => {
            const response = await account.request(HOME_BROKER_ENTRIES_PATH_V1, {
                method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(value), signal,
            }, { includeAuth: true, retry: 'none' });
            const answer: unknown = await response.json().catch(() => undefined);
            if (!response.ok) {
                const error = answer && typeof answer === 'object' && 'error' in answer ? answer.error : undefined;
                throw homeAppRefusal(error);
            }
            return answer;
        };
        const ref = {
            service: { pluginId: HOME_CHANNEL_APP_PLUGIN_IDS_V1.slack, localId: SLACK_HOME_APP_INSTALLATION_V1.account.localId },
            accountId: randomUUID(),
        };
        const encryptionMode = await account.resolveAccountMode(signal);
        if (encryptionMode !== 'e2ee' && encryptionMode !== 'plain') throw homeAppRefusal('broker_signer_unavailable');
        const attempt = await prepareInstalledBrokerOAuthEntry({
            homeId: pin.homeId, accountId: account.accountId, credentials: account.credentials, encryptionMode, signal,
            isCurrent: () => lifetime.isCurrent() && account.accountLifetime.isCurrent(),
        }, {
            ...pin, authorizeOrigin: 'https://slack.com', configurationValues: {},
            entry: { entryId: randomUUID(), entryVersion: 1, ref, authenticationModeId: HOME_CHANNEL_APP_BROKER_OAUTH_MODE_V1,
                destination: null, settings: {} },
        });
        if (!attempt) throw homeAppRefusal('broker_signer_unavailable');
        try {
            const authorizeUrl = attempt.openUrl(await post(attempt.enrollment));
            if (!authorizeUrl) throw homeAppRefusal('broker_operation_unavailable');
            const returnUrl = await new Promise<string>((resolve, reject) => {
                const close = () => {
                    unsubscribe();
                    signal.removeEventListener('abort', abort);
                };
                const abort = () => { close(); reject(signal.reason); };
                const unsubscribe = subscribeToConnectedAccountBrokerReturn(pin.appCallbackUrl, attempt.entryDigest, url => {
                    close();
                    resolve(url);
                });
                signal.addEventListener('abort', abort, { once: true });
                if (signal.aborted) { abort(); return; }
                show('approving');
                void openExternalUrl(authorizeUrl).then(opened => {
                    if (opened) return;
                    close();
                    reject(homeAppRefusal(null));
                }, error => { close(); reject(error); });
            });
            show('finishing');
            const activation = attempt.prepareActivation(returnUrl);
            if (!activation) throw homeAppRefusal('broker_operation_unavailable');
            const response = BrokerOAuthSealedCompletionAnswerV1Schema.parse(await post(activation));
            const completion = attempt.readCompletion(response);
            const installation = installationProof.safeParse(response.installation);
            if (!completion || !installation.success) throw homeAppRefusal('installation_conflict');
            await createUiConnectedAccountCredentialPersistence(account, signal).writeBrokerCredential({
                ref, expectedCredentialRevision: null, expectedConfigurationRevision: null,
                kept: { v: 1, signedEntry: attempt.signedEntry, entryDigest: attempt.entryDigest, completion },
            });
            return { setupInput: { credentialRef: ref, transport: 'durablePush' as const }, ...installation.data };
        } finally {
            attempt.close();
        }
    } finally {
        account.dispose();
    }
}
