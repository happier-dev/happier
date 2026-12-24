import * as React from 'react';
import { Platform } from 'react-native';
import type { PluginUiHomeChannelApps } from '@happier-dev/plugin-ui/advanced';
import { DiscordHomeBotInstallationV1Schema } from '@happier-dev/protocol/plugins/webhooks/endpointV1';
import {
    DISCORD_HOME_BOT_INSTALL_PATH_V1,
    HOME_CHANNEL_APP_PLUGIN_IDS_V1,
    SLACK_HOME_APP_INSTALLATION_V1,
    SlackHomeAppInstallationCompletedV1Schema,
} from '@happier-dev/protocol/plugins/contributions/webhooks';

import { TokenStorage } from '@/auth/storage/tokenStorage';
import { usePathname } from '@/components/appShell/workspace/destinationRoute';
import { useControllableManagedMachine } from '@/components/settings/machines/managed/useControllableManagedMachine';
import { useServerFeaturesSnapshotForServerId } from '@/sync/domains/features/featureDecisionRuntime';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { getServerProfileById } from '@/sync/domains/server/serverProfiles';
import { captureActionAccountTransport } from '@/sync/ops/actions/actionAccountContext';
import { resolveActionExecutionFailureMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { runConnectedAccountAuthenticationAction } from '@/sync/ops/connectedAccounts/connectedAccountDaemon';
import { t } from '@/text';
import { openExternalUrl } from '@/utils/url/openExternalUrl';

import {
    readHomeChannelAppReturn,
    recordHomeChannelAppReturn,
    subscribeHomeChannelAppReturn,
} from './homeChannelAppReturn';

type Progress = PluginUiHomeChannelApps['progress'];

const { slack: SLACK, discord: DISCORD } = HOME_CHANNEL_APP_PLUGIN_IDS_V1;
const PLACE_PLUGIN_IDS: readonly string[] = Object.freeze([DISCORD]);
/** The channel plugins whose setup asks whether messages arrive by webhook. */
const WEBHOOK_CHOICE_PLUGIN_IDS: readonly string[] = Object.freeze(['happier.channel.telegram']);
/** What Discord's own "Copy link" gives for a channel, or for a message in it. */
const DISCORD_CHANNEL_LINK = /^https:\/\/(?:(?:canary|ptb)\.)?discord(?:app)?\.com\/channels\/([1-9]\d*)\/([1-9]\d*)(?:\/\d*)?$/u;
const IDLE: Progress = Object.freeze({ kind: 'idle' });
const NONE: readonly string[] = Object.freeze([]);

function refusal(code: unknown): Error & Readonly<{ code: string }> {
    const named = typeof code === 'string' && code ? code : 'request_failed';
    return Object.assign(new Error(named), { code: named });
}

function failed(pluginId: string, cause: unknown): Progress {
    const code = cause && typeof cause === 'object' && 'code' in cause && typeof cause.code === 'string' ? cause.code : 'request_failed';
    // The computer refused or couldn't be reached: the reason every Action shows.
    const reason = cause && typeof cause === 'object' && 'errorCode' in cause
        ? resolveActionExecutionFailureMessage(cause, t('common.requestFailed')) : null;
    return { kind: 'failed', pluginId, code, ...(reason ? { reason } : {}) };
}

async function postToHome(lifetime: ServerAccountScopeLifetime, path: string, body: object): Promise<unknown> {
    const account = await captureActionAccountTransport(lifetime.scope);
    try {
        const response = await account.request(path, {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
        }, { includeAuth: true });
        const answer = await response.json().catch(() => null) as Readonly<Record<string, unknown>> | null;
        if (!response.ok) throw refusal(answer?.error);
        return answer;
    } finally {
        account.dispose();
    }
}

/** The bot token becomes this person's own connected account; the app keeps no copy. */
async function finishSlackInstallation(lifetime: ServerAccountScopeLifetime, machineId: string, pending: string) {
    const { botToken, installationAuthorizationRef } = SlackHomeAppInstallationCompletedV1Schema.parse(
        await postToHome(lifetime, SLACK_HOME_APP_INSTALLATION_V1.completePath, { pending }));
    const { localId, modeId, tokenFieldId } = SLACK_HOME_APP_INSTALLATION_V1.account;
    const authenticate = (command: Parameters<typeof runConnectedAccountAuthenticationAction>[0]['command']) =>
        runConnectedAccountAuthenticationAction({
            serverId: lifetime.scope.serverId, expectedAccountId: lifetime.scope.accountId, machineId, command });
    const begun = await authenticate({ operation: 'beginConnect', service: { pluginId: SLACK, localId }, modeId });
    if (begun.status !== 'awaitingManual' && begun.status !== 'starting') throw refusal('code' in begun ? begun.code : null);
    const settled = await authenticate({ operation: 'submitManual', attemptId: begun.attemptId, fields: { [tokenFieldId]: botToken } });
    if (settled.status !== 'connected') throw refusal('code' in settled ? settled.code : null);
    return { setupInput: { credentialRef: settled.account, transport: 'durablePush' }, installationAuthorizationRef };
}

/** The Home keeps its own bot's token: the approval names the place, and no account is made. */
function finishDiscordInstallation(installation: string) {
    const { applicationId, scope, installationAuthorizationRef } = DiscordHomeBotInstallationV1Schema.parse(JSON.parse(installation));
    return { setupInput: { credentialRef: null, homeInstallation: { kind: 'discordSharedInstallationV1', applicationId, scope } },
        installationAuthorizationRef };
}

const readPlaceLink: PluginUiHomeChannelApps['readPlaceLink'] = (link) => {
    const [, guildId, channelId] = DISCORD_CHANNEL_LINK.exec(link.trim()) ?? [];
    return guildId && channelId ? { kind: 'guildChannel', guildId, channelId } : null;
};

/**
 * The channel apps this Home runs, for the page that connects channels. `add` opens the provider's approval, which
 * comes back to this page (in a new window on the web); whichever page then shows this finishes it on `machineId`.
 */
export function useHomeChannelApps(lifetime: ServerAccountScopeLifetime | null, machineId: string | null): PluginUiHomeChannelApps {
    const features = useServerFeaturesSnapshotForServerId(lifetime?.scope.serverId ?? null, { enabled: lifetime !== null });
    const capabilities = features.status === 'ready' ? features.features.capabilities.plugins : undefined;
    const offered = capabilities?.homeChannelApps;
    // A computer the Home runs can sleep, and only a webhook wakes it: polling is the computer asking for itself.
    const canSleep = useControllableManagedMachine(lifetime?.scope.serverId ?? null,
        capabilities?.publicWebhooks ? machineId : null).target !== null;
    const pathname = usePathname();
    const [progress, setProgress] = React.useState<Progress>(IDLE);
    const attempt = React.useRef(0);
    const returned = React.useSyncExternalStore(subscribeHomeChannelAppReturn, readHomeChannelAppReturn, readHomeChannelAppReturn);

    const run = React.useCallback((pluginId: string, steps: (show: (next: Progress) => void) => Promise<void>) => {
        const current = ++attempt.current;
        const show = (next: Progress) => { if (attempt.current === current) setProgress(next); };
        void steps(show).catch((cause: unknown) => show(failed(pluginId, cause)));
    }, []);
    React.useEffect(() => () => { attempt.current += 1; }, []);

    React.useEffect(() => {
        if (!returned || !lifetime?.isCurrent() || !machineId) return;
        recordHomeChannelAppReturn(null);
        const { pluginId } = returned;
        run(pluginId, async (show) => {
            if ('error' in returned) throw refusal(returned.error);
            show({ kind: 'finishing', pluginId });
            show({ kind: 'added', pluginId, ...pluginId === DISCORD ? finishDiscordInstallation(returned.installation)
                : await finishSlackInstallation(lifetime, machineId, returned.installation) });
        });
    }, [lifetime, machineId, returned, run]);

    const add = React.useCallback<PluginUiHomeChannelApps['add']>((pluginId, place) => {
        const provider = pluginId === SLACK ? 'slack' : pluginId === DISCORD && place ? 'discord' : null;
        if (!lifetime || !provider) return;
        run(pluginId, async (show) => {
            show({ kind: 'opening', pluginId });
            const answer = await postToHome(lifetime, provider === 'slack' ? SLACK_HOME_APP_INSTALLATION_V1.installPath
                : DISCORD_HOME_BOT_INSTALL_PATH_V1, place ?? {}) as { authorizeUrl?: unknown } | null;
            if (typeof answer?.authorizeUrl !== 'string') throw refusal(null);
            const { serverId } = lifetime.scope;
            // The approval opens a new document on the web, so where to come back to is kept where every connect keeps it.
            await TokenStorage.setPendingExternalConnect({
                provider, serverId, serverUrl: getServerProfileById(serverId)?.serverUrl,
                returnTo: Platform.OS === 'web' && typeof window !== 'undefined'
                    ? `${window.location.pathname}${window.location.search}` : pathname,
            });
            if (!await openExternalUrl(answer.authorizeUrl)) throw refusal(null);
            show({ kind: 'approving', pluginId });
        });
    }, [lifetime, pathname, run]);
    const reset = React.useCallback(() => { attempt.current += 1; setProgress(IDLE); }, []);

    return React.useMemo(() => ({
        // Without a computer or cloud computer there is nowhere to keep the account yet.
        pluginIds: machineId && offered ? offered.filter(id => id === SLACK || id === DISCORD) : NONE,
        placePluginIds: PLACE_PLUGIN_IDS, webhookFirstPluginIds: canSleep ? WEBHOOK_CHOICE_PLUGIN_IDS : NONE,
        progress, add, readPlaceLink, reset,
    }), [add, canSleep, machineId, offered, progress, reset]);
}
