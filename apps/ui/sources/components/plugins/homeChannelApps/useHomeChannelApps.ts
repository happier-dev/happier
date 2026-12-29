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

import { usePathname } from '@/components/appShell/workspace/destinationRoute';
import { useControllableManagedMachine } from '@/components/settings/machines/managed/useControllableManagedMachine';
import { useServerFeaturesSnapshotForServerId } from '@/sync/domains/features/featureDecisionRuntime';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { resolveActionExecutionFailureMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { runConnectedAccountAuthenticationAction } from '@/sync/ops/connectedAccounts/connectedAccountDaemon';
import { isInstalledBrokerOAuthPin, loadAppConfig } from '@/sync/runtime/appConfig';
import { t } from '@/text';

import { connectBrokerHomeSlackApp } from './connectBrokerHomeSlackApp';
import { homeAppRefusal, openHomeAppApproval, postToHome, readHomeAppRefusalCode } from './homeAppApproval';
import {
    isHomeChannelAppReturnFor,
    type HomeChannelAppReturn,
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
type SlackInstallation = ReturnType<typeof SlackHomeAppInstallationCompletedV1Schema.parse>;
const IDLE: Progress = Object.freeze({ kind: 'idle' });
const NONE: readonly string[] = Object.freeze([]);

function failed(pluginId: string, cause: unknown): Extract<Progress, { kind: 'failed' }> {
    // The computer refused or couldn't be reached: the reason every Action shows.
    const reason = cause && typeof cause === 'object' && 'errorCode' in cause
        ? resolveActionExecutionFailureMessage(cause, t('common.requestFailed')) : null;
    return { kind: 'failed', pluginId, code: readHomeAppRefusalCode(cause), ...(reason ? { reason } : {}) };
}

/** The bot token becomes this person's own connected account. */
async function finishSlackInstallation(lifetime: ServerAccountScopeLifetime, machineId: string,
    { botToken, installationAuthorizationRef }: SlackInstallation) {
    const { localId, modeId, tokenFieldId } = SLACK_HOME_APP_INSTALLATION_V1.account;
    const authenticate = (command: Parameters<typeof runConnectedAccountAuthenticationAction>[0]['command']) =>
        runConnectedAccountAuthenticationAction({
            serverId: lifetime.scope.serverId, expectedAccountId: lifetime.scope.accountId, machineId, command });
    const begun = await authenticate({ operation: 'beginConnect', service: { pluginId: SLACK, localId }, modeId });
    if (begun.status !== 'awaitingManual' && begun.status !== 'starting') throw homeAppRefusal('code' in begun ? begun.code : null);
    const settled = await authenticate({ operation: 'submitManual', attemptId: begun.attemptId, fields: { [tokenFieldId]: botToken } });
    if (settled.status !== 'connected') throw homeAppRefusal('code' in settled ? settled.code : null);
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
 * comes back to this page and finishes it on `machineId`.
 */
export function useHomeChannelApps(lifetime: ServerAccountScopeLifetime | null, machineId: string | null): PluginUiHomeChannelApps {
    const features = useServerFeaturesSnapshotForServerId(lifetime?.scope.serverId ?? null, { enabled: lifetime !== null });
    const capabilities = features.status === 'ready' ? features.features.capabilities.plugins : undefined;
    const offered = capabilities?.homeChannelApps;
    const brokerSlack = offered?.includes(SLACK) === true
        && capabilities?.brokerOperatorChannelApps?.includes(SLACK) === true;
    const installedPin = React.useMemo(() => brokerSlack ? loadAppConfig().happierCloudBrokerPin : undefined, [brokerSlack]);
    // A computer the Home runs can sleep, and only a webhook wakes it: polling is the computer asking for itself.
    const canSleep = useControllableManagedMachine(lifetime?.scope.serverId ?? null,
        capabilities?.publicWebhooks ? machineId : null).target !== null;
    const pathname = usePathname();
    const [progress, setProgress] = React.useState<Progress>(IDLE);
    const attempt = React.useRef(0);
    const brokerAttempt = React.useRef<AbortController | null>(null);
    // A retry finishes on the computer selected when it is pressed.
    const selectedMachineId = React.useRef(machineId);
    React.useEffect(() => { selectedMachineId.current = machineId; }, [machineId]);
    const returned = React.useSyncExternalStore(subscribeHomeChannelAppReturn, readHomeChannelAppReturn, readHomeChannelAppReturn);

    const run = React.useCallback((pluginId: string, steps: (show: (next: Progress) => void) => Promise<void>, retry?: (code: string) => void) => {
        const current = ++attempt.current;
        const show = (next: Progress) => { if (attempt.current === current) setProgress(next); };
        void steps(show).catch((cause: unknown) => {
            const failure = failed(pluginId, cause);
            show({
                ...failure,
                ...(retry ? { retry: () => { if (attempt.current === current) retry(failure.code); } } : {}),
            });
        });
    }, []);
    // Choosing another computer can replace this page: the next one finishes the approval, or says that it was already used.
    const unfinished = React.useRef<HomeChannelAppReturn | null>(null);
    React.useEffect(() => () => {
        attempt.current += 1;
        brokerAttempt.current?.abort();
        const waiting = unfinished.current;
        unfinished.current = null;
        if (waiting && !readHomeChannelAppReturn()) recordHomeChannelAppReturn(waiting);
    }, []);

    const add = React.useCallback<PluginUiHomeChannelApps['add']>((pluginId, place) => {
        const provider = pluginId === SLACK ? 'slack' : pluginId === DISCORD && place ? 'discord' : null;
        if (!lifetime || !provider || !offered?.includes(pluginId)) return;
        unfinished.current = null;
        const start = () => {
            if (!lifetime.isCurrent()) return;
            brokerAttempt.current?.abort();
            run(pluginId, async (show) => {
                show({ kind: 'opening', pluginId });
                if (provider === 'slack' && brokerSlack) {
                    const controller = new AbortController();
                    brokerAttempt.current = controller;
                    const retired = lifetime.onRetire(() => controller.abort());
                    try {
                        const added = await connectBrokerHomeSlackApp(lifetime, isInstalledBrokerOAuthPin(installedPin)
                            ? installedPin : undefined, controller.signal, kind => show({ kind, pluginId }));
                        show({ kind: 'added', pluginId, ...added });
                    } finally {
                        retired.dispose();
                        if (brokerAttempt.current === controller) brokerAttempt.current = null;
                    }
                    return;
                }
                const answer = await postToHome(lifetime, provider === 'slack' ? SLACK_HOME_APP_INSTALLATION_V1.installPath
                    : DISCORD_HOME_BOT_INSTALL_PATH_V1, place ?? {}) as { authorizeUrl?: unknown } | null;
                if (typeof answer?.authorizeUrl !== 'string') throw homeAppRefusal(null);
                await openHomeAppApproval(lifetime, provider, answer.authorizeUrl, Platform.OS === 'web' && typeof window !== 'undefined'
                    ? `${window.location.pathname}${window.location.search}` : pathname);
                show({ kind: 'approving', pluginId });
            }, start);
        };
        start();
    }, [brokerSlack, installedPin, lifetime, offered, pathname, run]);

    React.useEffect(() => {
        const pluginId = returned?.pluginId;
        if (!returned || (pluginId !== SLACK && pluginId !== DISCORD) || !lifetime?.isCurrent() || !machineId
            || !isHomeChannelAppReturnFor(returned, lifetime.scope)) return;
        recordHomeChannelAppReturn(null);
        unfinished.current = pluginId === SLACK && !('error' in returned) ? returned : null;
        let installation: SlackInstallation | undefined;
        const finish = () => {
            const targetMachineId = selectedMachineId.current;
            if (!lifetime.isCurrent() || !targetMachineId) return;
            run(pluginId, async (show) => {
                if ('error' in returned) throw homeAppRefusal(returned.error);
                show({ kind: 'finishing', pluginId });
                if (pluginId === DISCORD) {
                    show({ kind: 'added', pluginId, ...finishDiscordInstallation(returned.installation) });
                    return;
                }
                // The Home issues this result once. A failed computer step resumes with these bytes.
                installation ??= SlackHomeAppInstallationCompletedV1Schema.parse(
                    await postToHome(lifetime, SLACK_HOME_APP_INSTALLATION_V1.completePath, { pending: returned.installation }));
                const added = await finishSlackInstallation(lifetime, targetMachineId, installation);
                if (unfinished.current === returned) unfinished.current = null;
                show({ kind: 'added', pluginId, ...added });
            }, pluginId === SLACK && !('error' in returned) ? code => {
                if (!installation && code === 'installation_conflict') add(SLACK);
                else finish();
            } : undefined);
        };
        finish();
    }, [add, lifetime, machineId, returned, run]);

    const reset = React.useCallback(() => {
        attempt.current += 1;
        brokerAttempt.current?.abort();
        unfinished.current = null;
        setProgress(IDLE);
    }, []);

    return React.useMemo(() => ({
        // Without a computer or cloud computer there is nowhere to keep the account yet.
        pluginIds: machineId ? (offered ?? NONE).filter(id => id === DISCORD || id === SLACK) : NONE,
        placePluginIds: PLACE_PLUGIN_IDS, webhookFirstPluginIds: canSleep ? WEBHOOK_CHOICE_PLUGIN_IDS : NONE,
        progress, add, readPlaceLink, reset,
    }), [add, canSleep, machineId, offered, progress, reset]);
}
