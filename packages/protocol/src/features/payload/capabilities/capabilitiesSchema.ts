import { answerReader, createAnswerReadSchema } from '../../../json/storedReadSchema.js';
import { lazyZodSchema } from '../../../lazyZodSchema.js';
import { z } from '../../../zodRuntimePolicy.js';
import { AccountStoredContentCompatibilityServerRequirementsV1Schema } from '../../../clientCompatibility/accountStoredContentCompatibilityV1.js';
import { MachineOperationProtocolCapabilityV1Schema, MachineSessionSpawnProtocolCapabilityV1Schema } from '../../../machines/operationProtocolCapabilityPrimitivesV1.js';

import { OAuthProviderStatusSchema } from '../oauthProviderStatus.js';
import {
  BugReportsCapabilitiesSchema,
  DEFAULT_BUG_REPORTS_CAPABILITIES,
} from './bugReportsCapabilities.js';
import { DEFAULT_VOICE_CAPABILITIES, VoiceCapabilitiesSchema } from './voiceCapabilities.js';
import {
  DEFAULT_SOCIAL_FRIENDS_CAPABILITIES,
  SocialFriendsCapabilitiesSchema,
} from './socialFriendsCapabilities.js';
import {
  AuthCapabilitiesSchema,
  DEFAULT_AUTH_CAPABILITIES,
} from './authCapabilities.js';
import {
  DEFAULT_ENCRYPTION_CAPABILITIES,
  EncryptionCapabilitiesSchema,
} from './encryptionCapabilities.js';
import {
  DEFAULT_MACHINE_TRANSFER_CAPABILITIES,
  MachineTransferCapabilitiesSchema,
} from './machineTransferCapabilities.js';
import {
  DEFAULT_MACHINE_TUNNEL_CAPABILITIES,
  MachineTunnelCapabilitiesSchema,
} from './machineTunnelCapabilities.js';
import {
  DEFAULT_MACHINE_LIVE_STREAM_CAPABILITIES,
  MachineLiveStreamCapabilitiesSchema,
} from './machineLiveStreamCapabilities.js';
import {
  BrowserCapabilitiesSchema,
  DEFAULT_BROWSER_CAPABILITIES,
} from './browserCapabilities.js';
import {
  DEFAULT_DEVICE_CAPABILITIES,
  DeviceCapabilitiesSchema,
} from './deviceCapabilities.js';
import {
  DEFAULT_LOCAL_SERVICE_CAPABILITIES,
  LocalServiceCapabilitiesSchema,
} from './localServiceCapabilities.js';
import {
  DEFAULT_PEER_MEDIATION_CAPABILITIES,
  PeerMediationCapabilitiesSchema,
} from './peerMediationCapabilities.js';
import {
  DEFAULT_SERVER_CAPABILITIES,
  FileStorageCapabilitySchema,
  ServerCapabilitiesSchema,
} from './serverCapabilities.js';
import {
  DEFAULT_SERVER_IDENTITY_CAPABILITIES,
  ServerIdentityCapabilitiesSchema,
} from './serverIdentityCapabilities.js';
import { ServerRetentionCapabilitiesSchema } from './serverRetentionCapabilities.js';
import { ServerUsageAnalyticsCapabilitiesSchema } from './serverUsageAnalyticsCapabilities.js';
import { ServerReleaseCapabilitiesSchema } from './serverReleaseCapabilities.js';
import { GuestCliIdentityV1AnswerSchema } from './guestCliIdentityV1.js';
import {
  DEFAULT_PETS_CAPABILITIES,
  PetsCapabilitiesSchema,
} from './petsCapabilities.js';
import {
  DEFAULT_SESSION_CAPABILITIES,
  SessionCapabilitiesSchema,
} from './sessionCapabilities.js';
import {
  DEFAULT_SHARING_CAPABILITIES,
  SharingCapabilitiesSchema,
} from './sharingCapabilities.js';
import {
  DEFAULT_LIVE_ACTIVITY_REMOTE_UPDATE_CAPABILITY_DIAGNOSTICS,
  LiveActivityRemoteUpdateCapabilityDiagnosticsSchema,
} from '../../../activity/live/remoteUpdateCapabilities.js';
import {
  ConnectedServicesCapabilitiesSchema,
  DEFAULT_CONNECTED_SERVICES_CAPABILITIES,
} from './connectedServicesCapabilities.js';
import {
  DEFAULT_PLUGINS_CAPABILITIES,
  PluginsCapabilitiesSchema,
} from './pluginsCapabilities.js';
import { PluginDataCollectionsCapabilitiesReadSchema } from './pluginDataCollectionsCapabilities.js';
import { AccountDirectoryCapabilitiesSchema } from './accountDirectoryCapabilities.js';
import { HomeSearchCapabilitiesSchema } from './homeSearchCapabilities.js';
import { TeamCredentialCapabilitiesSchema } from './teamCredentialCapabilities.js';

function optionalMachineCapabilityAnswer<T extends z.ZodMiniType>(schema: T) {
  const reader = answerReader(schema);
  return z.optional(z.transform((value: unknown) => {
    const read = reader.safeParse(value);
    return read.success ? read.data : undefined;
  }));
}

const machineOperationCapabilityAnswer = optionalMachineCapabilityAnswer(MachineOperationProtocolCapabilityV1Schema);
const machineSessionSpawnCapabilityAnswer = optionalMachineCapabilityAnswer(MachineSessionSpawnProtocolCapabilityV1Schema);

export const CapabilitiesSchema = lazyZodSchema(() => z.object({
  // Representation negotiation only: the change feed remains available with query cursors.
  changes: z.catch(z.optional(z.object({
    cursorHeaderVersion: z.catch(z.optional(z.literal(1)), undefined),
  })), undefined),
  /** Operation epoch, separate from package version and product enablement. */
  providerBroker: z.optional(z.object({
    protocolVersions: z.tuple([z.literal(1), z.literal(2)]),
    actionProtocolVersions: z.optional(z.tuple([z.literal(3)])),
    quotaProtocolVersions: z.optional(z.tuple([z.literal(4)])),
  })),
  homeSearch: z.catch(z.optional(HomeSearchCapabilitiesSchema), undefined),
  // Credential residency is a discovery fact. Feature policy still owns admission.
  mediaSources: z.catch(z.optional(z.object({
    klipyConfigured: z.optional(z.boolean()),
    iconifyApiUrl: z.optional(z.string()),
    pexelsConfigured: z.optional(z.boolean()),
    pixabayConfigured: z.optional(z.boolean()),
  })), undefined),
  accountDirectory: z.optional(createAnswerReadSchema(AccountDirectoryCapabilitiesSchema)),
  accountStoredContentCompatibility:
    z.optional(createAnswerReadSchema(AccountStoredContentCompatibilityServerRequirementsV1Schema)),
  bugReports: z._default(z.optional(BugReportsCapabilitiesSchema), DEFAULT_BUG_REPORTS_CAPABILITIES),
  voice: z._default(z.optional(VoiceCapabilitiesSchema), DEFAULT_VOICE_CAPABILITIES),
  pets: z._default(z.optional(PetsCapabilitiesSchema), DEFAULT_PETS_CAPABILITIES),
  encryption: z._default(z.optional(EncryptionCapabilitiesSchema), DEFAULT_ENCRYPTION_CAPABILITIES),
  server: z._default(z.optional(ServerCapabilitiesSchema), DEFAULT_SERVER_CAPABILITIES),
  retention: z.optional(ServerRetentionCapabilitiesSchema),
  usageAnalytics: z.catch(z.optional(ServerUsageAnalyticsCapabilitiesSchema), undefined),
  fileStorage: z.catch(z.optional(FileStorageCapabilitySchema), undefined),
  serverIdentity: z._default(z.optional(ServerIdentityCapabilitiesSchema), DEFAULT_SERVER_IDENTITY_CAPABILITIES),
  serverRelease: z.optional(ServerReleaseCapabilitiesSchema),
  guestCli: z.catch(z.optional(GuestCliIdentityV1AnswerSchema), undefined),
  machines: z._default(z.optional(z
    .object({
      // Accepted operation representation, not a product/native-readiness gate.
      requesterExecutionIsolation: machineOperationCapabilityAnswer,
      ownerShareAdmission: machineOperationCapabilityAnswer,
      connectedAccountAuthentication: machineOperationCapabilityAnswer,
      scmComparisonIndexPaging: machineOperationCapabilityAnswer,
      scmStatusSnapshotPaging: machineOperationCapabilityAnswer,
      filesystemDirectoryPaging: machineOperationCapabilityAnswer,
      guardActivityViewerDay: machineOperationCapabilityAnswer,
      poolSelectionBatch: machineOperationCapabilityAnswer,
      sessionSpawn: machineSessionSpawnCapabilityAnswer,
      transfer: z._default(z.optional(MachineTransferCapabilitiesSchema), DEFAULT_MACHINE_TRANSFER_CAPABILITIES),
      tunnel: z._default(z.optional(MachineTunnelCapabilitiesSchema), DEFAULT_MACHINE_TUNNEL_CAPABILITIES),
      liveStream: z._default(z.optional(MachineLiveStreamCapabilitiesSchema), DEFAULT_MACHINE_LIVE_STREAM_CAPABILITIES),
      peerMediation: z._default(z.optional(PeerMediationCapabilitiesSchema), DEFAULT_PEER_MEDIATION_CAPABILITIES),
    })), {
      transfer: DEFAULT_MACHINE_TRANSFER_CAPABILITIES,
      tunnel: DEFAULT_MACHINE_TUNNEL_CAPABILITIES,
      liveStream: DEFAULT_MACHINE_LIVE_STREAM_CAPABILITIES,
      peerMediation: DEFAULT_PEER_MEDIATION_CAPABILITIES,
    }),
  localServices: z._default(z.optional(LocalServiceCapabilitiesSchema), DEFAULT_LOCAL_SERVICE_CAPABILITIES),
  browser: z._default(z.optional(BrowserCapabilitiesSchema), DEFAULT_BROWSER_CAPABILITIES),
  devices: z._default(z.optional(DeviceCapabilitiesSchema), DEFAULT_DEVICE_CAPABILITIES),
  plugins: z._default(z.optional(PluginsCapabilitiesSchema), DEFAULT_PLUGINS_CAPABILITIES),
  // Keep the published root-level family; capability response reads are additive.
  pluginDataCollections: z.optional(PluginDataCollectionsCapabilitiesReadSchema),
  social: z._default(z.optional(z
    .object({
      friends: z._default(z.optional(SocialFriendsCapabilitiesSchema), DEFAULT_SOCIAL_FRIENDS_CAPABILITIES),
    })), { friends: DEFAULT_SOCIAL_FRIENDS_CAPABILITIES }),
  oauth: z._default(z.optional(z
    .object({
      providers: z.record(z.string(), OAuthProviderStatusSchema),
    })), { providers: {} }),
  auth: z._default(z.optional(AuthCapabilitiesSchema), DEFAULT_AUTH_CAPABILITIES),
  session: z._default(z.optional(SessionCapabilitiesSchema), DEFAULT_SESSION_CAPABILITIES),
  sharing: z._default(z.optional(SharingCapabilitiesSchema), DEFAULT_SHARING_CAPABILITIES),
  connectedServices: z._default(z.optional(ConnectedServicesCapabilitiesSchema), DEFAULT_CONNECTED_SERVICES_CAPABILITIES),
  teams: z.optional(TeamCredentialCapabilitiesSchema),
  liveActivities: z._default(z.optional(z
    .object({
      remoteUpdates: z.catch(
        z._default(z.optional(LiveActivityRemoteUpdateCapabilityDiagnosticsSchema), DEFAULT_LIVE_ACTIVITY_REMOTE_UPDATE_CAPABILITY_DIAGNOSTICS),
        DEFAULT_LIVE_ACTIVITY_REMOTE_UPDATE_CAPABILITY_DIAGNOSTICS,
      ),
    })), { remoteUpdates: DEFAULT_LIVE_ACTIVITY_REMOTE_UPDATE_CAPABILITY_DIAGNOSTICS }),
}));

export type Capabilities = z.infer<typeof CapabilitiesSchema>;
