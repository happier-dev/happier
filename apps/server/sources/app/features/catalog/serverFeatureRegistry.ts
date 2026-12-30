import type { FeaturesPayloadDelta, FeaturesResponse } from '../types';
import { readServerConfig } from '@happier-dev/protocol/serverConfig/serverConfigCodec';
import { INTEGRATIONS_SERVER_CONFIG } from '@happier-dev/protocol/serverConfig/entries/integrationsEntries';
import { FEATURE_CONFIG } from './featureServerConfig';
import { resolveArtifactQueryHintsFeature } from '../artifactQueryHintsFeature';

import { resolveWorkflowsFeature } from '../workflowsFeature';
import { resolvePublicProfilesFeature } from '../publicProfilesFeature';
import { resolveBugReportsFeature } from '../bugReportsFeature';
import { resolveSharingFeature } from '../sharingFeature';
import { resolveVoiceFeature } from '../voiceFeature';
import { resolvePlansFeature } from '../plansFeature';
import { resolveFriendsFeature } from '../friendsFeature';
import { resolveOAuthFeature } from '../oauthFeature';
import { resolveAuthFeature } from '../authFeature';
import { resolveConnectedServicesFeature } from '../connectedServicesFeature';
import { resolveUpdatesFeature } from '../updatesFeature';
import { resolveAttachmentsUploadsFeature } from '../attachmentsUploadsFeature';
import { resolvePetsFeature } from '../petsFeature';
import { resolveMachineTransferFeature } from '../machineTransferFeature';
import { resolveMachineTunnelFeature } from '../machineTunnelFeature';
import { resolvePeerMediationFeature } from '../peerMediationFeature';
import { resolveMachineLiveStreamFeature } from '../machineLiveStreamFeature';
import { resolveMachineRpcFeature } from '../machineRpcFeature';
import { resolveMachinePoolsFeature } from '../machinePoolsFeature';
import { resolveLocalServicesFeature } from '../localServicesFeature';
import { resolveProvidersFeature } from '../providersFeature';
import { resolveSearchFeature } from '../searchFeature';
import { resolveTeamsFeature } from '../teamsFeature';
import { resolveBrowserFeature } from '../browserFeature';
import { resolvePluginsFeature } from '../pluginsFeature';
import { resolveDevicesFeature } from '../devicesFeature';
import { resolveSessionFoldersFeature } from '../sessionFoldersFeature';
import { resolveSessionDraftsFeature } from '../sessionDraftsFeature';
import { resolveSessionBoardFeature } from '../sessionBoardFeature';
import { resolveSessionFollowingFeature } from '../sessionFollowingFeature';
import { resolveSessionFilteredListingFeature } from '../sessionFilteredListingFeature';
import { resolveSessionEphemeralRunnerFeature } from '../sessionEphemeralRunnerFeature';
import { resolveSessionAgentSwitchingFeature } from '../sessionAgentSwitchingFeature';
import { resolveSessionCodeModeFeature } from '../sessionCodeModeFeature';
import { resolveSessionHandoffFeature } from '../sessionHandoffFeature';
import { resolveSessionUsageLimitRecoveryFeature } from '../sessionUsageLimitRecoveryFeature';
import { resolveTerminalFeature } from '../terminalFeature';
import { resolveEncryptionFeature } from '../encryptionFeature';
import { resolveE2eeFeature } from '../e2eeFeature';
import { resolveServerUrlCapabilitiesFeature } from '../serverUrlCapabilitiesFeature';
import { resolveServerRetentionCapabilitiesFeature } from '../serverRetentionCapabilitiesFeature';
import { resolveServerUsageAnalyticsCapabilitiesFeature } from '../serverUsageAnalyticsCapabilitiesFeature';
import { resolveLiveActivityRemoteUpdatesFeature } from '../liveActivityRemoteUpdatesFeature';
import { resolveSessionProtocolCapabilitiesFeature } from '../sessionProtocolCapabilitiesFeature';
import { resolveAccountStoredContentCompatibilityFeature } from '../accountStoredContentCompatibilityFeature';
import { resolveAccountDirectoryFeature } from '../accountDirectoryFeature';
import { resolveSessionConversationsFeature } from '../sessionConversationsFeature';
import { resolveSessionAutonomousExchangeFeature } from '../sessionAutonomousExchangeFeature';

export type ServerFeatureResolver = ((env: NodeJS.ProcessEnv) => FeaturesPayloadDelta) & Readonly<{
    /** Every feature root this producer writes; empty for a diagnostic-only producer. */
    featureRoots?: readonly (keyof FeaturesResponse['features'])[];
}>;

function register(
    featureRoots: readonly (keyof FeaturesResponse['features'])[],
    resolver: ServerFeatureResolver,
): ServerFeatureResolver {
    return Object.freeze(Object.assign(resolver, { featureRoots: Object.freeze(featureRoots) }));
}

export const serverFeatureRegistry = Object.freeze([
    register([], () => ({ capabilities: { changes: { cursorHeaderVersion: 1 } } })),
    register(['artifacts'], () => resolveArtifactQueryHintsFeature()),
    register(['account'], (env) => resolvePublicProfilesFeature(env)),
    register(['account'], () => ({ features: { account: { signInsChangeFeed: { enabled: true } } } })),
    register([], () => resolveAccountStoredContentCompatibilityFeature()),
    register([], (env) => resolveAccountDirectoryFeature(env)),
    register([], () => resolveSessionProtocolCapabilitiesFeature()),
    register([], (env) => resolveServerUrlCapabilitiesFeature(env)),
    register([], (env) => resolveServerRetentionCapabilitiesFeature(env)),
    register(['usage'], () => resolveServerUsageAnalyticsCapabilitiesFeature()),
    register([], (env) => resolveLiveActivityRemoteUpdatesFeature(env)),
    register(['bugReports'], (env) => resolveBugReportsFeature(env)),
    register(['workflows'], (env) => resolveWorkflowsFeature(env)),
    register(['deployments'], (env) => ({ features: { deployments: { enabled: readServerConfig(env, FEATURE_CONFIG.deploymentsEnabled) } } })),
    register(['bots'], (env) => ({ features: { bots: { enabled: readServerConfig(env, FEATURE_CONFIG.botsEnabled) } } })),
    register(['sharing'], (env) => resolveSharingFeature(env)),
    register(['plans', 'supporter'], resolvePlansFeature),
    register(['voice'], (env) => resolveVoiceFeature(env)),
    register(['connectedServices'], (env) => resolveConnectedServicesFeature(env)),
    register(['updates'], (env) => resolveUpdatesFeature(env)),
    register(['attachments'], (env) => resolveAttachmentsUploadsFeature(env)),
    register(['pets'], (env) => resolvePetsFeature(env)),
    register(['machines'], (env) => resolveMachineTransferFeature(env)),
    register(['machines'], (env) => resolveMachineTunnelFeature(env)),
    register(['machines'], (env) => resolvePeerMediationFeature(env)),
    register(['localServices'], (env) => resolveLocalServicesFeature(env)),
    register(['communityIndex'], (env) => ({
        features: { communityIndex: { enabled: readServerConfig(env, FEATURE_CONFIG.communityIndexEnabled) } },
    })),
    register(['happierCloud'], (env) => ({
        features: {
            happierCloud: {
                recommendSignIn: { enabled: readServerConfig(env, FEATURE_CONFIG.happierCloudRecommendSignInEnabled) },
                publishToCommunity: { enabled: readServerConfig(env, FEATURE_CONFIG.happierCloudPublishToCommunityEnabled) },
                hostLinks: { enabled: readServerConfig(env, FEATURE_CONFIG.happierCloudHostLinksEnabled) },
                suggest: { enabled: readServerConfig(env, FEATURE_CONFIG.happierCloudSuggestEnabled) },
                builtInContentServices: { enabled: readServerConfig(env, FEATURE_CONFIG.happierCloudBuiltInContentServicesEnabled) },
            },
        },
    })),
    register(['providers'], (env) => resolveProvidersFeature(env)),
    register(['search'], (env) => resolveSearchFeature(env)),
    register(['teams'], (env) => resolveTeamsFeature(env)),
    register(['browser'], (env) => resolveBrowserFeature(env)),
    register(['plugins'], (env) => resolvePluginsFeature(env)),
    register(['devices'], (env) => resolveDevicesFeature(env)),
    register(['machines'], (env) => resolveMachineLiveStreamFeature(env)),
    register(['machines'], (env) => resolveMachineRpcFeature(env)),
    register(['machines'], (env) => resolveMachinePoolsFeature(env)),
    register(['machines'], () => ({ features: { machines: { enabled: true, accessClassRead: { enabled: true }, sessionHelperAccountLoans: { enabled: true } } } })),
    register(['machines'], () => ({ features: { machines: { enabled: true, restrictedChoice: { enabled: true } } } })),
    register(['sessions'], (env) => resolveSessionFoldersFeature(env)),
    register(['sessions'], (env) => resolveSessionDraftsFeature(env)),
    register(['sessions'], (env) => resolveSessionBoardFeature(env)),
    register(['sessions'], (env) => resolveSessionFollowingFeature(env)),
    register(['sessions'], (env) => ({ features: { sessions: {
        enabled: true,
        reactions: { enabled: readServerConfig(env, FEATURE_CONFIG.sessionsReactionsEnabled) },
    } } })),
    register(['sessions'], (env) => resolveSessionConversationsFeature(env)),
    register(['sessions'], () => resolveSessionAutonomousExchangeFeature()),
    register(['sessions'], (env) => resolveSessionFilteredListingFeature(env)),
    register(['sessions'], (env) => resolveSessionEphemeralRunnerFeature(env)),
    register(['sessions'], (env) => resolveSessionAgentSwitchingFeature(env)),
    register(['sessions'], resolveSessionCodeModeFeature),
    register(['sessions'], (env) => resolveSessionHandoffFeature(env)),
    register(['sessions'], (env) => resolveSessionUsageLimitRecoveryFeature(env)),
    register(['terminal'], (env) => resolveTerminalFeature(env)),
    register(['social'], (env) => resolveFriendsFeature(env)),
    register([], (env) => resolveOAuthFeature(env)),
    register([], (env) => {
        const iconifyApiUrl = readServerConfig(env, INTEGRATIONS_SERVER_CONFIG.HAPPIER_ICONIFY_API_URL);
        return {
            capabilities: {
                mediaSources: {
                    klipyConfigured: !!readServerConfig(env, INTEGRATIONS_SERVER_CONFIG.HAPPIER_KLIPY_APP_KEY),
                    ...(iconifyApiUrl ? { iconifyApiUrl } : {}),
                    pexelsConfigured: !!readServerConfig(env, INTEGRATIONS_SERVER_CONFIG.HAPPIER_PEXELS_ACCESS_KEY),
                    pixabayConfigured: !!readServerConfig(env, INTEGRATIONS_SERVER_CONFIG.HAPPIER_PIXABAY_ACCESS_KEY),
                },
            },
        };
    }),
    register(['auth'], (env) => resolveAuthFeature(env)),
    register(['encryption'], (env) => resolveEncryptionFeature(env)),
    register(['e2ee'], (env) => resolveE2eeFeature(env)),
] satisfies readonly ServerFeatureResolver[]);
