import { readTelegramPairingLink } from '../pairingLink.js';
import { buildConversationConnectionWebhookEndpointEnsureInput } from '../connectionWebhookEndpoint.js';
import * as React from 'react';
import { NotificationDestinationPicker } from './notificationDestinationPicker.js';
import { BindingSelectionActions } from './bindingSelectionActions.js';
import { useWebhookPairingOffer, type WebhookPairing } from './webhookPairingOffer.js';
import { readConnectionWebhook, releaseConnectionWebhook } from './releaseConnectionWebhook.js';
import { ConnectIntakeNotice, ConnectionWaitingBanner, useConnectionWaiting, usePageMachineIntakeOff, useUntakenWebhookMessages, type UntakenWebhookMessages } from './connectionWaiting.js';
import { HomeChannelAppPlaceSheet, HomeChannelAppProgress } from './homeChannelApp.js';
import { useExplicitFreshRereadAfterUnknownOutcome } from './useExplicitFreshRereadAfterUnknownOutcome.js';
import {
  readConversationProviderText,
  useConversationProviderAnswersOnly,
  useConversationProviderDescriptionResolver,
  useConversationProviderDisplayName,
  useConversationProviderDisplayNameResolver,
} from './providerDisplayName.js';
import { useDiscussionCandidatePages, useSessionCandidatePages, type SessionCandidate as BindingCreateSessionCandidate } from './useSessionCandidatePages.js';
import { BindingTargetCandidateList, BindingTargetLoadControls,
  useBindingAutomationTargetPages, type BindingCreateAutomationExecution } from './bindingTargetCandidates.js';
import {
  hostRefusalDescription,
  hostRefusalDetails,
  providerSelectionRefusal,
  ProviderSelectionRefusalState,
  type ProviderSelectionRefusal,
} from './hostRefusal.js';
import { pluginUiTargetedContributionOperationKey, readSessionRecipeModelId } from '@happier-dev/plugin-sdk/ui';
import { type AgentPermissionIntentV1 } from '@happier-dev/plugin-sdk/sessions';
import type {
  PluginActionInputById,
  PluginActionResultById,
} from '@happier-dev/plugin-sdk/actions';
import { readActionInputOptionValue } from '@happier-dev/plugin-sdk/actions';
import type {
  SurfaceContext,
  RenderContext,
  ResourceContent,
  SelectActionInputRequest,
  SelectActionInputResult,
} from '@happier-dev/plugin-sdk/ui';
import {
  Action,
  Banner,
  Badge,
  BrandMark,
  Button,
  EmptyState,
  ErrorState,
  FlowSheet,
  Form,
  FreshnessLine,
  HAPPIER_COLLECTION_LIST_METRICS,
  HappierDisclosureCaret,
  HappierRadioChoiceList,
  HappierRadioMark,
  Heading,
  Icon,
  IconButton,
  CountedDisclosureItem,
  Item,
  ItemGroup,
  CodeBlock,
  ContentInset,
  Link,
  List,
  LoadingState,
  Menu,
  Metadata,
  ModalCardFooterActions,
  PageLoadingRows,
  PaneHeaderContent,
  PageHeader,
  QRCode,
  Row,
  Screen,
  ScrollArea,
  Stack,
  Status,
  SurfaceState,
  type ListProps,
  type ListSectionData,
  Text,
  Tabs,
  defineUiSurface,
  type PluginActionExecution,
  type PluginUiFocusTarget,
  isPluginActionConfirmationDeclined,
  projectPluginActionRejectionV1,
  useExecutePluginAction,
  useListMultiSelectionController,
  useLivePluginResource,
  usePluginBrandDisplayNameResolver,
  usePluginHostApi,
  usePluginHostReadiness,
  usePluginSurfaceActivity,
  resolveHappierViewportClass,
  usePluginTheme,
  usePluginTranslation,
  usePluginUiFocusTarget,
  useSessionReadTitle,
  useSessionState,
  useSessionStates,
  useSurfaceContext,
  useWidgetPresentation,
  type PluginUiResourceSnapshot,
  type SessionStateReadV1,
  SetupSteps,
} from '@happier-dev/plugin-ui';
import { PluginUiSurfaceNoticeContext, useChannelWakeRenderer, useHomeChannelApps, usePluginSettingsLink, useWaitingMachine, type PluginUiHomeChannelApps, type PluginUiWaitingMachine } from '@happier-dev/plugin-ui/advanced';
import {
  usePluginUiDataClient,
  type PluginUiAccountCollectionForDefinition,
} from '@happier-dev/plugin-ui';
import {
  areConversationEndpointIdentitiesEqual,
  CHANNELS_SESSION_CONVERSATIONS_INSPECTOR_INPUT,
  CONVERSATION_MANAGEMENT_ACTION_IDS_V1,
  CONVERSATION_PROVIDERS_CONTRIBUTION_POINT_ID_V1,
  CONVERSATION_PROVIDERS_CONTRIBUTION_PROTOCOL_ID_V1,
  CONVERSATION_PROVIDERS_CONTRIBUTION_PROTOCOL_VERSION_V1,
  ConversationBindingCreateInputV1Schema,
  ConversationBindingCreateResultV1Schema,
  ConversationBindingMutationResultV1Schema,
  ConversationBindingReadResultV1Schema,
  ConversationBindingResolveInputV1Schema,
  ConversationBindingResolveResultV1Schema,
  ConversationBindingTargetV1Schema,
  ConversationBindingUpdateInputV1Schema,
  ConversationConnectionCreateResultV1Schema,
  isConversationConnectionSelectableTransportV1,
  ConversationConnectionPrepareResultV1Schema,
  ConversationConnectionRetestResultV1Schema,
  ConversationProviderSetupRemediationResultV1Schema,
  ConversationConnectionTransferInputV1Schema,
  ConversationConnectionDeleteResultV1Schema,
  ConversationConnectionTransferResultV1Schema,
  ConversationPairingCancelInputV1Schema,
  ConversationPairingCancelResultV1Schema,
  ConversationPairingCreateInputV1Schema,
  ConversationPairingCreateResultV1Schema,
  ConversationPairingFinalizeInputV1Schema,
  ConversationPairingFinalizeResultV1Schema,
  ConversationPairingResourceV1Schema,
  conversationConnectionWebhookSourceInstanceIdV1,
  conversationBindingInputModesForEndpointV1,
  conversationBindingPolicyForOmittedFieldsV1,
  CONVERSATION_SESSION_PERMISSION_CEILING_FOR_OMITTED_FIELD_V1,
  conversationSessionBindingDeliveryModeForOmittedFieldV1,
  CONVERSATION_CORE_PLUGIN_ID_V1,
  type ConversationAutomationTargetNotVerifiedResultV1,
  type ConversationBindingTargetV1,
  type ConversationBindingV1,
  type ConversationProviderFailureV1,
  type ConversationThreadRouterBindingTargetV1,
  type ConversationBindingReadResultV1,
  type ConversationConnectionCreateInputV1,
  type ConversationConnectionPrepareResultV1,
  type ConversationConnectionEndpointRequiredResultV1,
  type ConversationConnectionWebhookEndpointSetupRequiredResultV1,
  type ConversationPairingResourceV1,
  type ConversationResolvedEndpointV1,
  ConversationSessionLastDeliveryV1Schema,
  type ConversationSessionLastDeliveryV1,
  type ConversationSessionLastDeliveryOutcomeV1,
  ConversationDeliveryReadResultV1Schema,
  ConversationStartResultV1Schema,
} from '@happier-dev/channels-protocol/v1';

import { CONVERSATION_BINDING_BATCH_READ_ACTION_ID } from '../actionIds.js';
import { CONVERSATION_BINDING_BATCH_READ_INPUT_JSON_SCHEMA } from '../bindingBatchReadContract.js';
import {
  CHANNEL_DELIVERIES_COLLECTION,
  CHANNEL_STATE_COLLECTION,
} from '../collections.js';
import {
  projectConversationBindingManagementRow,
  readConversationBindingManagementRows,
  readConversationBindingPolicyFromAccountCollection,
  readConversationConnectionManagementRows,
  readConversationIngressAttentionPage,
  setConversationBindingEnabledInAccountCollection,
  updateConversationBindingPolicyInAccountCollection,
  updateConversationConnectionInAccountCollection,
  type ConversationBindingEnablementResult,
  type ConversationBindingPolicyMutationResult,
  type ConversationBindingManagementRow,
  type ConversationBindingPolicyReadResult,
  type ConversationConnectionManagementRow,
  type ConversationConnectionLifecycleMutationResult,
  type ConversationIngressAttentionRow,
} from '../accountLocalBindingPolicy.js';
import {
  readConversationConnectionPollFailureAttention,
  type ConversationConnectionPollFailureAttentionV1,
} from '../connectionPollFailure.js';
import {
  readConversationOutwardDeliveryConnectionAttention,
  readConversationOutwardDeliveryResolutionPage,
  resolveConversationOutwardDeliveryCustodyInAccountCollection,
  type ConversationDeliveryResolutionDecision,
  type ConversationOutwardDeliveryResolutionRow,
} from '../outwardDelivery.js';
import {
  CHANNELS_PAGE_VIEW_ID,
  CHANNELS_SESSION_CONVERSATIONS_RESOURCE_ID,
  CHANNELS_SESSION_CONVERSATIONS_VIEW_ID,
  CHANNELS_SETTINGS_PAGE_ID,
} from '../sessionSurfaceIds.js';
import {
  classifySessionConversation,
  isConversationSessionBindingAttentionReason,
  type ConversationSessionBindingAttentionReasonV1,
  type ConversationSessionBindingAttentionV1,
} from '../sessionBindingAttention.js';
import {
  type BindingDeliveryMode,
  type BindingEndpointAudience,
  type BindingInputMode,
  type BindingSessionDeliveryMode,
  type BindingTargetKind,
  CHANNELS_BINDINGS_RESOURCE,
  CHANNELS_CONNECTIONS_RESOURCE,
  MountedConversationSessionsProvider,
  useMountedConversationSessionState,
  type ChannelDeliveriesCollection,
  type ChannelStateCollection,
  type BindingsSectionState,
  type ChannelsBinding,
  type ChannelsConnection,
  type ConnectionProviderReadiness,
  type ConnectionTransport,
  type ChannelsCollectionRefusal,
  type ParsedBindings,
  type ParsedConnections,
  type ResourcePresentation,
  type Translate,
  bindingEndpointLabel,
  bindingRowLabel,
  connectionLabel,
  connectionTwinIdentities,
  channelsStatusNeedsYou,
  channelsSettingsBotSubPath,
  connectionStatus,
  defaultLinkConnectionId,
  readChannelsSettingsBot,
  isBindingInputMode,
  isHostMethodCurrentlyUnavailable,
  isNonEmptyString,
  isNonNegativeSafeInteger,
  isRecord,
  parseBindingsResource,
  parseBindingsValue,
  parseConnectionsResource,
  parseConnectionsValue,
  projectAccountCollectionReadError,
  readChannelsCollectionRefusal,
  providerReadinessLabel,
  shortRowIdentity,
  useAccountLocalBindingRows,
  useAccountLocalConnectionRows,
  useReplacedAccountCollectionScope,
  buildChannelsConversationIndex,
  channelsConversationActivity,
  formatConversationTime,
  readChannelsPageLocation,
  channelsJustLinkedSubPath,
  channelsLinkSubPath,
  resolveChannelsConversationReadState,
  type ChannelsConversationActivity,
  type ChannelsConversationIndexRow,
} from './conversationRows.js';
import { selectChannelsConversationSessionState, selectChannelsRouterThreadSessionState, selectChannelsSessionTitle, type ChannelsRouterThreadSessionState } from './conversationSessionState.js';
import { SettingsConversationsSection } from './settingsConversationsSection.js';
import {
  bindingPermissionIntentLabel,
  bindingPermissionIntentOptions,
  parseBindingPermissionIntent,
} from './permissionIntentOptions.js';


const CHANNELS_PAIRING_RESOURCE = {
  pluginId: CONVERSATION_CORE_PLUGIN_ID_V1,
  localId: 'pairing-v1',
} as const;

const CHANNELS_SESSION_CONVERSATIONS_RESOURCE = {
  pluginId: CONVERSATION_CORE_PLUGIN_ID_V1,
  localId: CHANNELS_SESSION_CONVERSATIONS_RESOURCE_ID,
} as const;

const MILLISECONDS_PER_SECOND = 1_000;
const MILLISECONDS_PER_MINUTE = 60 * MILLISECONDS_PER_SECOND;
const MILLISECONDS_PER_HOUR = 60 * MILLISECONDS_PER_MINUTE;
const MILLISECONDS_PER_DAY = 24 * MILLISECONDS_PER_HOUR;
const INBOUND_GROUPING_PRESETS_MS = Object.freeze([0, 250, 500, 750, 1_000, 2_000, 5_000]);


/** One decoded Session-conversation Resource, consumed by both visible rows and attention. */
type ParsedSessionConversations = Readonly<{
  bindings: ParsedBindings;
  /** Session-scoped bot metadata projected by the producer (optional; absent from older daemons). */
  connections: readonly ChannelsConnection[] | null;
  attention: readonly ConversationSessionBindingAttentionV1[];
  /** The newest outward delivery custody row per binding (optional sibling; absent from older daemons). */
  lastDeliveries: ReadonlyMap<string, ConversationSessionLastDeliveryV1>;
}>;

const NO_LAST_DELIVERIES: ReadonlyMap<string, ConversationSessionLastDeliveryV1> = new Map();

/** Each entry is validated on its own and a malformed one is omitted, as attention entries are. */
function parseSessionLastDeliveries(decoded: unknown): ReadonlyMap<string, ConversationSessionLastDeliveryV1> {
  if (!isRecord(decoded) || !Array.isArray(decoded.lastDeliveries)) return NO_LAST_DELIVERIES;
  const entries = new Map<string, ConversationSessionLastDeliveryV1>();
  for (const candidate of decoded.lastDeliveries) {
    const parsed = ConversationSessionLastDeliveryV1Schema.safeParse(candidate);
    if (parsed.success) entries.set(parsed.data.bindingId, parsed.data);
  }
  return entries;
}

type ParsedPairing =
  | Readonly<{ kind: 'ready'; pairing: ConversationPairingResourceV1 }>
  | Readonly<{ kind: 'invalid'; reason: 'contentType' | 'invalidJson' | 'shape' }>;


type ProviderTargetedOperation = Extract<SelectActionInputRequest, Readonly<{ operation: unknown }>>['operation'];
type ProviderSetupOperation = ProviderTargetedOperation;
type ProviderSetupRemediationOperation = ProviderTargetedOperation;
type SubmittedActionSelection = Extract<SelectActionInputResult, Readonly<{ kind: 'submitted' }>>;
type SubmittedProviderSetupSelection = SubmittedActionSelection & Readonly<{
  connectedAccount: Readonly<{ kind: 'none' }> | Readonly<{
    kind: 'selected';
    fieldPath: string;
    ref: NonNullable<ConversationConnectionCreateInputV1['credentialRef']>;
  }>;
}>;

function isSubmittedProviderSetupSelection(selection: SelectActionInputResult): selection is SubmittedProviderSetupSelection {
  return selection.kind === 'submitted'
    && (selection.connectedAccount.kind === 'none' || 'accountId' in selection.connectedAccount.ref);
}

type SubmittedProviderSetupRemediationSelection = SubmittedProviderSetupSelection;
type SelectedProviderSetupActionInput = Readonly<{
  operation: ProviderSetupOperation;
  result: SubmittedProviderSetupSelection;
}>;
type SelectedProviderSetupRemediationActionInput = Readonly<{
  operation: ProviderSetupRemediationOperation;
  result: SubmittedProviderSetupRemediationSelection;
}>;
type ConnectionCreateTransport = ConversationConnectionCreateInputV1['selectedTransport'];
type PreparedConnectionSetup = Readonly<{
  operationKey: string;
  providerSelection: SubmittedProviderSetupSelection['selection'];
  providerSetupInput: SubmittedProviderSetupSelection['input'];
  credentialRef: Extract<
    SubmittedProviderSetupSelection['connectedAccount'],
    Readonly<{ kind: 'selected' }>
  >['ref'] | null;
  supportedTransports: readonly ConnectionCreateTransport[];
  selectedTransport: ConnectionCreateTransport;
  presentation: PreparedConnectionPresentation;
  setupGuidance?: PreparedConnectionReady['setupGuidance'];
}>;
type PreparedConnectionReady = Extract<ConversationConnectionPrepareResultV1, Readonly<{ kind: 'ready' }>>;
type PreparedConnectionPresentation = Readonly<{
  providerDisplayName: string;
  connectedAccountLabel: string | null;
  machineDisplayName: string | null;
  destinationLabel?: string;
  overlapSafety: PreparedConnectionReady['overlapSafety'];
  replayContinuity: PreparedConnectionReady['replayContinuity'];
  outboundTextLimit: PreparedConnectionReady['outboundTextLimit'];
}>;
type ProviderSetupFormDraft = Readonly<{
  operationKey: string;
  input: SubmittedProviderSetupSelection['input'];
}>;
/**
 * The durable-push continuation the mounted surface relays between the two
 * `connection/create-v1` calls. Every field is core-minted; the surface only
 * passes the generic ensure facts to the existing host Action and echoes the
 * returned endpoint ID and attempt identity back to the core, which re-proves
 * correspondence itself.
 */
type ConnectionEndpointContinuation = Readonly<{
  connectionId: string;
  webhookEndpointId?: string;
  registrationSecret?: string;
  endpointEnsureInput: PluginActionInputById['plugin.webhook.endpoint.ensure'];
}>;
type EndpointSetupPresentation = ConversationConnectionWebhookEndpointSetupRequiredResultV1;
type AddedHomeChannelApp = Extract<PluginUiHomeChannelApps['progress'], Readonly<{ kind: 'added' }>>;
type ProviderSetupFeedback =
  | 'ready'
  | 'requiresRemediation'
  | 'remediationFailed'
  | 'remediationOutcomeUnknown'
  | 'selectionUnavailable'
  | 'preparationUnavailable'
  | 'preparationOutcomeUnknown'
  | 'creationUnavailable'
  | 'creationFailed'
  | 'creationOutcomeUnknown'
  | 'endpointEnsureOutcomeUnknown'
  | 'endpointEnsureFailed'
  | 'endpointSetupRequired'
  | Readonly<{ kind: 'selectionRefused'; refusal: ProviderSelectionRefusal; operation: ProviderSetupOperation; phase: 'setup' | 'remediation'; homeApp?: AddedHomeChannelApp }>;

/**
 * The mounted host snapshot is the only provider-discovery owner. In
 * particular, provider-local Action ids are deliberately opaque here: the
 * exact admitted operation is passed straight back to the host input selector.
 */
function isSameProviderContributionOperation(
  left: ProviderTargetedOperation,
  right: ProviderTargetedOperation,
): boolean {
  return left.point.pointId === right.point.pointId
    && left.point.protocol.id === right.point.protocol.id
    && left.point.protocol.version === right.point.protocol.version
    && left.contributor.pluginId === right.contributor.pluginId
    && left.contributor.contributionId === right.contributor.contributionId
    && left.contributor.occurrenceId === right.contributor.occurrenceId;
}

function currentProviderOperationsForRole(
  targetedContributions: SurfaceContext['targetedContributions'],
  targetPluginId: string,
  role: 'setup' | 'setupRemediation' | 'webhookRegistration' | 'notificationDestinationSetup',
  providerPluginId?: string,
  selectedContribution?: ProviderTargetedOperation,
): readonly ProviderTargetedOperation[] {
  if (targetedContributions === undefined || targetedContributions.target.pluginId !== targetPluginId) return [];
  const point = targetedContributions.points.find(
    (candidate) => candidate.pointId === CONVERSATION_PROVIDERS_CONTRIBUTION_POINT_ID_V1,
  );
  const protocol = point?.protocols.find((candidate) => (
    candidate.protocol.id === CONVERSATION_PROVIDERS_CONTRIBUTION_PROTOCOL_ID_V1
    && candidate.protocol.version === CONVERSATION_PROVIDERS_CONTRIBUTION_PROTOCOL_VERSION_V1
  ));
  if (protocol === undefined) return [];
  return protocol.contributions.flatMap((contribution) => {
    if (providerPluginId !== undefined && contribution.contributor.pluginId !== providerPluginId) return [];
    return contribution.operations.filter((operation) => (
      operation.contributor.pluginId === contribution.contributor.pluginId
      && operation.contributor.contributionId === contribution.contributor.contributionId
      && operation.contributor.occurrenceId === contribution.contributor.occurrenceId
      && operation.role === role
      && operation.point.pointId === CONVERSATION_PROVIDERS_CONTRIBUTION_POINT_ID_V1
      && operation.point.protocol.id === CONVERSATION_PROVIDERS_CONTRIBUTION_PROTOCOL_ID_V1
      && operation.point.protocol.version === CONVERSATION_PROVIDERS_CONTRIBUTION_PROTOCOL_VERSION_V1
      && (selectedContribution === undefined
        || isSameProviderContributionOperation(operation, selectedContribution))
    ));
  });
}

function currentProviderSetupOperations(
  targetedContributions: SurfaceContext['targetedContributions'],
  targetPluginId: string,
  providerPluginId?: string,
): readonly ProviderSetupOperation[] {
  return currentProviderOperationsForRole(
    targetedContributions,
    targetPluginId,
    'setup',
    providerPluginId,
  );
}

function currentProviderSetupRemediationOperations(
  targetedContributions: SurfaceContext['targetedContributions'],
  targetPluginId: string,
  selectedSetupOperation: ProviderSetupOperation,
): readonly ProviderSetupRemediationOperation[] {
  return currentProviderOperationsForRole(
    targetedContributions,
    targetPluginId,
    'setupRemediation',
    undefined,
    selectedSetupOperation,
  );
}

type BindingEnablementInput = Readonly<{
  bindingId: string;
  expectedRevision: number;
  enabled: boolean;
}>;
type BindingEnablementOperation = Readonly<{
  execution: PluginActionExecution;
  execute(input: BindingEnablementInput): Promise<PluginActionExecution>;
  reset(): void;
}>;
type BindingPolicyInput = Readonly<{
  bindingId: string;
  expectedRevision: number;
  /** Session only: the one target arm an unreachable machine can still decide. */
  target?: ConversationBindingTargetV1;
  /** Senders withdrawn from the retained audience; admitting one stays online-only. */
  revokedPrincipalIds?: readonly string[];
  defaultApprovalProfileId?: string | null;
  allowBotSenders?: boolean;
  inputMode?: BindingInputMode;
  inboundDebounceMs: number;
  linkPreviewPolicy: 'suppress' | 'providerDefault';
  senderFeedback: 'off' | 'eligibleRefusals';
  enabled: boolean;
}>;
type BindingPolicyOperation = Readonly<{
  execution: PluginActionExecution;
  execute(input: BindingPolicyInput): Promise<PluginActionExecution>;
  reset(): void;
}>;
type BindingEnablementFailure = Readonly<{
  bindingId: string;
  code: string;
}>;
type BindingDeleteInput = Readonly<{
  bindingId: string;
  expectedRevision: number;
}>;
type BindingDeleteOperation = Readonly<{
  execution: PluginActionExecution;
  execute(input: BindingDeleteInput): Promise<PluginActionExecution>;
  reset(): void;
}>;
type ConnectionPolicyInput = Readonly<{
  connectionId: string;
  expectedRevision: number;
  enabled: boolean;
}>;
type ConnectionPolicyOperation = Readonly<{
  execution: PluginActionExecution;
  execute(input: ConnectionPolicyInput): Promise<PluginActionExecution>;
  reset(): void;
}>;
type DeliveryResolveInput = Readonly<{
  custodyId: string;
  expectedRevision: number;
  resolution: ConversationDeliveryResolutionDecision;
}>;
type DeliveryResolveOperation = Readonly<{
  execution: PluginActionExecution;
  execute(input: DeliveryResolveInput): Promise<PluginActionExecution>;
  reset(): void;
}>;
type DeliveryResolutionReadState = Readonly<{
  rows?: readonly ConversationOutwardDeliveryResolutionRow[];
  nextCursor?: string;
  resource: ResourcePresentation;
}>;
type IngressAttentionReadState = Readonly<{
  rows?: readonly ConversationIngressAttentionRow[];
  nextCursor?: string;
  resource: ResourcePresentation;
}>;

function ingressAttentionRowId(row: ConversationIngressAttentionRow): string {
  return row.obligationId;
}

function ingressTerminalAttentionLabel(
  row: Extract<ConversationIngressAttentionRow, { kind: 'terminal' }>,
  t: Translate,
): string {
  switch (row.reason) {
    case 'actorUnattributable':
      return t('plugins.channels.surface.ingressDropUnverifiedSender', 'Not passed on: Happier couldn’t tell who wrote it.');
    case 'actorNotAllowed':
      return t('plugins.channels.surface.ingressDropSenderNotAllowed', 'Not passed on: this person isn’t let in.');
    case 'botSenderDisabled':
      return t('plugins.channels.surface.ingressDropAutomatedSender', 'Not passed on: a bot or an automatic reply wrote it.');
    default:
      return t(
        row.category === 'recoverable'
          ? 'plugins.channels.surface.ingressAttentionTerminalRecoverable'
          : 'plugins.channels.surface.ingressAttentionTerminal',
        row.category === 'recoverable'
          ? 'An incoming message is waiting for its connection or target to be reachable again.'
          : 'An incoming message was not accepted.',
      );
  }
}

const DELIVERY_RESOLUTION_INITIAL_STATE: DeliveryResolutionReadState = Object.freeze({
  resource: Object.freeze({
    pending: 'initial',
    freshness: 'unknown',
    subscription: 'unsupported',
  }),
});

const INGRESS_ATTENTION_INITIAL_STATE: IngressAttentionReadState = Object.freeze({
  resource: Object.freeze({
    pending: 'initial',
    freshness: 'unknown',
    subscription: 'unsupported',
  }),
});


function parseSessionConversationAttention(
  decoded: unknown,
): readonly ConversationSessionBindingAttentionV1[] {
  if (!isRecord(decoded) || !Array.isArray(decoded.attention)) return [];
  const entries: ConversationSessionBindingAttentionV1[] = [];
  for (const candidate of decoded.attention) {
    if (!isRecord(candidate)) continue;
    const bindingId = candidate.bindingId;
    const reason = candidate.reason;
    if (!isNonEmptyString(bindingId) || !isConversationSessionBindingAttentionReason(reason)) continue;
    if (reason === 'transcriptHistoryGap') {
      if (!Number.isSafeInteger(candidate.bindingRevision)
        || typeof candidate.bindingRevision !== 'number'
        || candidate.bindingRevision < 1
        || !Number.isSafeInteger(candidate.frontierRevision)
        || typeof candidate.frontierRevision !== 'number'
        || candidate.frontierRevision < 1) continue;
      entries.push({
        bindingId,
        reason,
        bindingRevision: candidate.bindingRevision,
        frontierRevision: candidate.frontierRevision,
      });
      continue;
    }
    entries.push({ bindingId, reason });
  }
  return entries;
}

/**
 * The one Session-conversation boundary parse.
 *
 * Rows and attention are two consumers of the same Resource snapshot, so they
 * must share its one UTF-8 decode and JSON parse. Their validation remains
 * independently fail-closed: malformed attention is omitted exactly as before,
 * while malformed bindings still refuse the whole visible list.
 */
function parseSessionConversationsResource(resource: ResourceContent): ParsedSessionConversations {
  if (resource.contentType !== 'application/json') {
    return { bindings: { kind: 'invalid', reason: 'contentType' }, connections: null, attention: [], lastDeliveries: NO_LAST_DELIVERIES };
  }
  let decoded: unknown;
  try {
    decoded = JSON.parse(new TextDecoder().decode(resource.bytes));
  } catch {
    return { bindings: { kind: 'invalid', reason: 'invalidJson' }, connections: null, attention: [], lastDeliveries: NO_LAST_DELIVERIES };
  }
  const parsedConnections = isRecord(decoded) && Array.isArray(decoded.connections)
    ? parseConnectionsValue(decoded)
    : null;
  return {
    bindings: parseBindingsValue(decoded),
    connections: parsedConnections?.kind === 'ready' ? parsedConnections.connections : null,
    attention: parseSessionConversationAttention(decoded),
    lastDeliveries: parseSessionLastDeliveries(decoded),
  };
}

/** The strict protocol schema is the sole parser for the pairing owner projection. */
function parsePairingResource(resource: ResourceContent): ParsedPairing {
  if (resource.contentType !== 'application/json') {
    return { kind: 'invalid', reason: 'contentType' };
  }
  let decoded: unknown;
  try {
    decoded = JSON.parse(new TextDecoder().decode(resource.bytes));
  } catch {
    return { kind: 'invalid', reason: 'invalidJson' };
  }
  const parsed = ConversationPairingResourceV1Schema.safeParse(decoded);
  return parsed.success
    ? { kind: 'ready', pairing: parsed.data }
    : { kind: 'invalid', reason: 'shape' };
}

type DeliveryResolutionPageRequest = Readonly<{
  cursor?: string;
  append: boolean;
  sequence: number;
}>;
type IngressAttentionPageRequest = Readonly<{
  cursor?: string;
  append: boolean;
  sequence: number;
}>;

/**
 * Mounted UI keeps only the current presentation of the canonical direct
 * Account page reader. It does not own a delivery cache, summary, or writer.
 */
function useDeliveryResolutionRows(input: Readonly<{
  collection: ChannelDeliveriesCollection;
  connectionId: string;
  signal: AbortSignal;
}>): Readonly<DeliveryResolutionReadState & {
  refresh: () => void;
  loadMore: () => void;
}> {
  const [request, setRequest] = React.useState<DeliveryResolutionPageRequest>({
    append: false,
    sequence: 0,
  });
  const [state, setState] = React.useState<DeliveryResolutionReadState>(
    DELIVERY_RESOLUTION_INITIAL_STATE,
  );
  if (useReplacedAccountCollectionScope([input.collection])) {
    // The retained cursor addresses the replaced Collection, so the successor
    // is read from its first page rather than continued mid-scan.
    setRequest({ append: false, sequence: 0 });
    setState(DELIVERY_RESOLUTION_INITIAL_STATE);
  }

  React.useEffect(() => {
    let retired = false;
    setState((previous) => {
      const hasLastKnownGood = previous.rows !== undefined;
      return {
        ...(hasLastKnownGood ? { rows: previous.rows } : {}),
        ...(hasLastKnownGood && previous.nextCursor !== undefined
          ? { nextCursor: previous.nextCursor }
          : {}),
        resource: {
          pending: hasLastKnownGood ? 'refresh' : 'initial',
          freshness: hasLastKnownGood ? 'stale' : 'unknown',
          subscription: 'unsupported',
        },
      };
    });

    void readConversationOutwardDeliveryResolutionPage({
      deliveriesCollection: input.collection,
      connectionId: input.connectionId,
      ...(request.cursor === undefined ? {} : { cursor: request.cursor }),
      limit: 50,
      signal: input.signal,
    }).then(
      (page) => {
        if (retired || input.signal.aborted) return;
        setState((previous) => {
          const existing = request.append ? previous.rows ?? [] : [];
          const existingCustodyIds = new Set(existing.map((row) => row.custodyId));
          const rows = request.append
            ? [...existing, ...page.rows.filter((row) => !existingCustodyIds.has(row.custodyId))]
            : page.rows;
          return {
            rows,
            ...(page.nextCursor === undefined ? {} : { nextCursor: page.nextCursor }),
            resource: {
              pending: 'idle',
              freshness: 'fresh',
              subscription: 'unsupported',
            },
          };
        });
      },
      () => {
        if (retired || input.signal.aborted) return;
        setState((previous) => {
          const hasLastKnownGood = previous.rows !== undefined;
          return {
            ...(hasLastKnownGood ? { rows: previous.rows } : {}),
            ...(hasLastKnownGood && previous.nextCursor !== undefined
              ? { nextCursor: previous.nextCursor }
              : {}),
            resource: {
              pending: 'idle',
              freshness: hasLastKnownGood ? 'stale' : 'unknown',
              subscription: 'unsupported',
              // Data can contain transport diagnostics. This UI owns only a
              // stable recovery state, not those diagnostic details.
              error: { message: 'Delivery resolution details could not be read.' },
            },
          };
        });
      },
    );

    return () => {
      retired = true;
    };
  }, [input.collection, input.connectionId, input.signal, request]);

  const refresh = React.useCallback(() => {
    setRequest((current) => ({
      append: false,
      sequence: current.sequence + 1,
    }));
  }, []);
  const loadMore = React.useCallback(() => {
    if (state.resource.pending !== 'idle' || state.nextCursor === undefined) return;
    setRequest((current) => ({
      append: true,
      cursor: state.nextCursor,
      sequence: current.sequence + 1,
    }));
  }, [state.nextCursor, state.resource.pending]);
  return React.useMemo(() => ({ ...state, refresh, loadMore }), [loadMore, refresh, state]);
}

/**
 * This presentation state is deliberately only a view of the canonical
 * `channelState.byAttention` page. It neither scans per connection nor becomes
 * an ingress lifecycle owner, cache, or writer.
 */
function useIngressAttentionRows(signal: AbortSignal, enabled = true): Readonly<IngressAttentionReadState & {
  refresh: () => void;
  loadMore: () => void;
  collectionRefusal: ChannelsCollectionRefusal | undefined;
}> {
  const dataClient = usePluginUiDataClient();
  const collection = React.useMemo(() => dataClient.collection(CHANNEL_STATE_COLLECTION), [dataClient]);
  const [request, setRequest] = React.useState<IngressAttentionPageRequest>({
    append: false,
    sequence: 0,
  });
  const [state, setState] = React.useState<IngressAttentionReadState>(
    INGRESS_ATTENTION_INITIAL_STATE,
  );
  if (useReplacedAccountCollectionScope([collection])) {
    // The retained cursor addresses the replaced Collection, so the successor
    // is read from its first page rather than continued mid-scan.
    setRequest({ append: false, sequence: 0 });
    setState(INGRESS_ATTENTION_INITIAL_STATE);
  }

  React.useEffect(() => {
    if (!enabled) {
      setState({
        rows: [],
        resource: {
          pending: 'idle',
          freshness: 'fresh',
          subscription: 'unsupported',
        },
      });
      return;
    }
    let retired = false;
    setState((previous) => {
      const hasLastKnownGood = previous.rows !== undefined;
      return {
        ...(hasLastKnownGood ? { rows: previous.rows } : {}),
        ...(hasLastKnownGood && previous.nextCursor !== undefined
          ? { nextCursor: previous.nextCursor }
          : {}),
        resource: {
          pending: hasLastKnownGood ? 'refresh' : 'initial',
          freshness: hasLastKnownGood ? 'stale' : 'unknown',
          subscription: 'unsupported',
        },
      };
    });

    void readConversationIngressAttentionPage({
      collection,
      ...(request.cursor === undefined ? {} : { cursor: request.cursor }),
      limit: 50,
      signal,
    }).then(
      (page) => {
        if (retired || signal.aborted) return;
        setState((previous) => {
          const existing = request.append ? previous.rows ?? [] : [];
          const existingRowIds = new Set(existing.map(ingressAttentionRowId));
          const rows = request.append
            ? [...existing, ...page.obligations.filter((row) => !existingRowIds.has(ingressAttentionRowId(row)))]
            : page.obligations;
          return {
            rows,
            ...(page.nextCursor === undefined ? {} : { nextCursor: page.nextCursor }),
            resource: {
              pending: 'idle',
              freshness: 'fresh',
              subscription: 'unsupported',
            },
          };
        });
      },
      (error) => {
        if (retired || signal.aborted) return;
        setState((previous) => {
          const hasLastKnownGood = previous.rows !== undefined;
          return {
            ...(hasLastKnownGood ? { rows: previous.rows } : {}),
            ...(hasLastKnownGood && previous.nextCursor !== undefined
              ? { nextCursor: previous.nextCursor }
              : {}),
            resource: {
              pending: 'idle',
              freshness: hasLastKnownGood ? 'stale' : 'unknown',
              subscription: 'unsupported',
              error: projectAccountCollectionReadError(error, 'Ingress attention details could not be read.'),
            },
          };
        });
      },
    );

    return () => {
      retired = true;
    };
  }, [collection, enabled, signal, request]);

  const refresh = React.useCallback(() => {
    setRequest((current) => ({
      append: false,
      sequence: current.sequence + 1,
    }));
  }, []);
  const loadMore = React.useCallback(() => {
    if (state.resource.pending !== 'idle' || state.nextCursor === undefined) return;
    setRequest((current) => ({
      append: true,
      cursor: state.nextCursor,
      sequence: current.sequence + 1,
    }));
  }, [state.nextCursor, state.resource.pending]);
  return React.useMemo(() => ({
    ...state,
    refresh,
    loadMore,
    collectionRefusal: readChannelsCollectionRefusal(state.resource.error?.code),
  }), [loadMore, refresh, state]);
}

function directBindingWriteFailure(error: unknown): PluginActionExecution {
  const candidate = error !== null && typeof error === 'object'
    ? error as Readonly<{ code?: unknown; retryable?: unknown }>
    : undefined;
  const code = typeof candidate?.code === 'string'
    ? candidate.code
    : 'plugin_collection_mutation_failed';
  // A direct Data request can be cancelled after it has crossed the mutation
  // boundary. Treat that ambiguity exactly like the host Action helper: the
  // user must reread before another binding write is admitted.
  if (code === 'timeout'
    || code === 'aborted'
    || code === 'plugin_collection_cancelled'
    || code === 'channels_binding_set_enabled_cancelled') {
    return {
      status: 'outcomeUnknown',
      code,
      message: 'The binding change may have reached the Account.',
    };
  }
  return {
    status: 'error',
    code,
    message: 'The binding change did not complete.',
    retryable: candidate?.retryable === true,
  };
}

type AccountLocalMutationOperation<TInput> = Readonly<{
  execution: PluginActionExecution;
  execute(write: TInput): Promise<PluginActionExecution>;
  reset(): void;
}>;

/**
 * The one direct-Data mutation lifecycle in this surface. It is the offline
 * counterpart of the canonical Action lifecycle, not a second Channel writer:
 * every caller supplies a shared transition/parser/CAS owner as `commit`.
 */
function useAccountLocalMutation<TInput, TResult extends Readonly<{ kind: string }>>(
  input: Readonly<{
    signal: AbortSignal;
    onCommitted: (result: TResult) => void;
    commit: (write: TInput, signal: AbortSignal) => Promise<TResult | null>;
    describeFailure: (error: unknown) => PluginActionExecution;
  }>,
): AccountLocalMutationOperation<TInput> {
  const [execution, setExecution] = React.useState<PluginActionExecution>({ status: 'idle' });
  const pendingRef = React.useRef(false);
  const mountedRef = React.useRef(true);

  React.useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const execute = React.useCallback(async (write: TInput): Promise<PluginActionExecution> => {
    if (pendingRef.current) return { status: 'pending' };
    pendingRef.current = true;
    setExecution({ status: 'pending' });
    let settled: PluginActionExecution;
    try {
      const result = await input.commit(write, input.signal);
      settled = result === null ? { status: 'idle' } : { status: 'success', result };
      if (result !== null && result.kind !== 'unchanged' && !input.signal.aborted) input.onCommitted(result);
    } catch (error) {
      settled = input.describeFailure(error);
    }
    pendingRef.current = false;
    if (mountedRef.current && !input.signal.aborted) setExecution(settled);
    return settled;
  }, [input.commit, input.describeFailure, input.onCommitted, input.signal]);

  const reset = React.useCallback(() => {
    if (!pendingRef.current) setExecution({ status: 'idle' });
  }, []);

  return React.useMemo(() => ({ execution, execute, reset }), [execute, execution, reset]);
}

function useAccountLocalBindingEnablement(input: Readonly<{
  collection: ChannelStateCollection;
  signal: AbortSignal;
  onCommitted: () => void;
}>): BindingEnablementOperation {
  const { collection } = input;
  const host = usePluginHostApi();
  const commit = React.useCallback(async (
    write: BindingEnablementInput,
    signal: AbortSignal,
  ): Promise<ConversationBindingEnablementResult | null> => {
    if (!await host.admitAction(CONVERSATION_MANAGEMENT_ACTION_IDS_V1.bindingSetEnabled, write, { signal })) return null;
    return await setConversationBindingEnabledInAccountCollection({ collection, ...write, signal });
  }, [collection, host]);
  return useAccountLocalMutation({
    signal: input.signal,
    onCommitted: input.onCommitted,
    commit,
    describeFailure: directBindingWriteFailure,
  });
}

/**
 * The Account-decidable binding-policy counterpart of the online update Action.
 * It deliberately carries no endpoint, principal, or target field: those need
 * current provider or Automation authority and stay unavailable offline.
 */
function useAccountLocalBindingPolicy(input: Readonly<{
  collection: ChannelStateCollection;
  signal: AbortSignal;
  onCommitted: (result: ConversationBindingPolicyMutationResult) => void;
}>): BindingPolicyOperation {
  const { collection } = input;
  const host = usePluginHostApi();
  const commit = React.useCallback(async (
    write: BindingPolicyInput,
    signal: AbortSignal,
  ): Promise<ConversationBindingPolicyMutationResult | null> => {
    if (!await host.admitAction(CONVERSATION_MANAGEMENT_ACTION_IDS_V1.bindingUpdate, write, { signal })) return null;
    return await updateConversationBindingPolicyInAccountCollection({ collection, ...write, signal });
  }, [collection, host]);
  return useAccountLocalMutation({
    signal: input.signal,
    onCommitted: input.onCommitted,
    commit,
    describeFailure: directBindingWriteFailure,
  });
}

/** The direct-Data counterpart of the complete online connection policy Action. */
function useAccountLocalConnectionPolicy(input: Readonly<{
  collection: ChannelStateCollection;
  signal: AbortSignal;
  onCommitted: () => void;
}>): ConnectionPolicyOperation {
  const { collection } = input;
  const host = usePluginHostApi();
  const t = usePluginTranslation();
  const describeFailure = React.useCallback((error: unknown): PluginActionExecution => {
    const execution = projectPluginActionRejectionV1(error, t);
    if (execution.status === 'error'
      && (execution.code === 'plugin_collection_cancelled' || execution.code === 'channels_connection_update_cancelled')) {
      return { status: 'outcomeUnknown', code: execution.code, message: execution.message };
    }
    return execution;
  }, [t]);
  const commit = React.useCallback(async (
    write: ConnectionPolicyInput,
    signal: AbortSignal,
  ): Promise<ConversationConnectionLifecycleMutationResult | null> => {
    if (!await host.admitAction(CONVERSATION_MANAGEMENT_ACTION_IDS_V1.connectionUpdate, write, { signal })) return null;
    return await updateConversationConnectionInAccountCollection({ collection, ...write, signal });
  }, [collection, host]);
  return useAccountLocalMutation({
    signal: input.signal,
    onCommitted: input.onCommitted,
    commit,
    describeFailure,
  });
}

function directDeliveryResolveFailure(error: unknown): PluginActionExecution {
  const candidate = error !== null && typeof error === 'object'
    ? error as Readonly<{ code?: unknown; retryable?: unknown }>
    : undefined;
  const code = typeof candidate?.code === 'string'
    ? candidate.code
    : 'plugin_collection_mutation_failed';
  if (code === 'timeout'
    || code === 'aborted'
    || code === 'plugin_collection_cancelled') {
    return {
      status: 'outcomeUnknown',
      code,
      message: 'The delivery decision may have reached the Account.',
    };
  }
  return {
    status: 'error',
    code,
    message: 'The delivery decision did not complete.',
    retryable: candidate?.retryable === true,
  };
}

/**
 * The direct-Data counterpart of the delivery-resolution Action. Resolution is
 * explicitly provider-independent - the mounted Action itself performs no
 * provider call - so a cold offline Account can settle its own never-expiring
 * ambiguity through the same custody CAS owner.
 */
function useAccountLocalDeliveryResolution(input: Readonly<{
  stateCollection: ChannelStateCollection;
  deliveriesCollection: ChannelDeliveriesCollection;
  signal: AbortSignal;
  onCommitted: () => void;
}>): DeliveryResolveOperation {
  const { deliveriesCollection, stateCollection } = input;
  const host = usePluginHostApi();
  const commit = React.useCallback(async (
    write: DeliveryResolveInput,
    signal: AbortSignal,
  ) => {
    if (!await host.admitAction(CONVERSATION_MANAGEMENT_ACTION_IDS_V1.deliveryResolve, write, { signal })) return null;
    return await resolveConversationOutwardDeliveryCustodyInAccountCollection({
      stateCollection,
      deliveriesCollection,
      ...write,
      signal,
    });
  }, [deliveriesCollection, host, stateCollection]);
  return useAccountLocalMutation({
    signal: input.signal,
    onCommitted: input.onCommitted,
    commit,
    describeFailure: directDeliveryResolveFailure,
  });
}

function transportLabel(transport: ConnectionTransport, t: Translate): string {
  if (transport === 'checkpointedPull') {
    return t('plugins.channels.surface.transportCheckpointedPull', 'Happier checks for new ones');
  }
  if (transport === 'socket') {
    return t('plugins.channels.surface.transportSocket', 'Live connection');
  }
  return t('plugins.channels.surface.transportDurablePush', 'The app sends them to Happier');
}

function transportOutcomeLabel(transport: ConnectionTransport, t: Translate): string {
  if (transport === 'checkpointedPull') {
    return t('plugins.channels.surface.transportCheckpointedPullOutcome', 'Keeps up after reconnecting');
  }
  if (transport === 'socket') {
    return t('plugins.channels.surface.transportSocketOutcome', 'Receives messages while this machine is online');
  }
  return t('plugins.channels.surface.transportDurablePushOutcome', 'Receives messages even while this machine is offline');
}

function connectionPolicyOutcome(
  presentation: PreparedConnectionPresentation,
  transport: ConnectionCreateTransport | undefined,
  t: Translate,
): string {
  const overlap = presentation.overlapSafety === 'safe'
    ? t('plugins.channels.surface.connectionReviewOverlapSafe', 'You can change how messages arrive later without getting them twice.')
    : presentation.overlapSafety === 'providerExclusive'
      ? t('plugins.channels.surface.connectionReviewOverlapExclusive', 'The app allows only one way at a time to receive messages. If you change it later, messages may stop for a moment.')
      : t('plugins.channels.surface.connectionReviewOverlapDestructive', 'If you change how messages arrive later, the app’s setup is replaced and messages can be interrupted.');
  // The Home keeps what reaches it. It can't get back what was sent while it was offline itself.
  const replay = transport === 'durablePush'
    ? t('plugins.channels.surface.connectionReviewReplayWebhook', 'Happier keeps messages for up to 7 days while this machine is off. Messages sent while your Home is offline may be lost.')
    : presentation.replayContinuity === 'checkpointed'
      ? t('plugins.channels.surface.connectionReviewReplayCheckpointed', 'Happier continues where it stopped.')
      : presentation.replayContinuity === 'sessionBound'
        ? t('plugins.channels.surface.connectionReviewReplaySession', 'Happier continues where it stopped, as long as the selected machine keeps running.')
        : t('plugins.channels.surface.connectionReviewReplayNone', 'Messages sent during an interruption may be lost.');
  return `${overlap} ${replay}`;
}

/** Who can read a connected conversation, said the same way for the bot and for the chat it is linked to. */
function ConversationPrivacyNote(props: Readonly<{
  accountEncryptionMode: 'plain' | 'e2ee';
  /** Only messages sent to the Home's webhook address pass through the Home. */
  transport: ConnectionCreateTransport | undefined;
  testID?: string;
  t: Translate;
}>): React.ReactElement {
  return (
    <Banner
      testID={props.testID}
      tone="secondary"
      title={props.accountEncryptionMode === 'plain'
        ? props.t('plugins.channels.surface.bindingCreatePrivacyPlain', 'Your Home stores these settings and messages so that it can read them.')
        : props.t('plugins.channels.surface.bindingCreatePrivacyE2ee', 'Your messages and settings are stored encrypted. Your Home can read only what it needs to deliver them.')}
      description={props.transport === 'durablePush'
        ? props.t(
          'plugins.channels.surface.bindingCreatePrivacyTransit',
          'The app you connect always sees this conversation. Messages that arrive at your Home’s webhook address also pass through your Home, which reads them to check that they are genuine.',
        )
        : props.t('plugins.channels.surface.bindingCreatePrivacyApp', 'The app you connect always sees this conversation.')}
    />
  );
}

function ConnectionPreparationReview(props: Readonly<{
  presentation: PreparedConnectionPresentation;
  accountEncryptionMode: 'plain' | 'e2ee';
  selectedTransport: ConnectionCreateTransport;
  /** How messages arrive, as a row of the same sheet: chosen here, or stated when the app has one way. */
  transport?: React.ReactElement<{ showDivider?: boolean }>;
  /** Inside an opened row, whose step already has its heading: the facts stand on that row's own edge. */
  inOpenRow?: boolean;
  testID: string;
  t: Translate;
}>): React.ReactElement {
  const unavailable = props.t('plugins.channels.surface.summaryUnavailable', 'Unavailable');
  // One key/value group: each fact a row with its value in the meta column. An app that names no account is known by
  // the bot or mailbox it signed in as.
  const facts = [
    { key: 'provider', label: props.t('plugins.channels.surface.provider', 'App'), value: props.presentation.providerDisplayName },
    { key: 'account', label: props.t('plugins.channels.surface.connectionAccount', 'Connected Account'), value: props.presentation.connectedAccountLabel ?? props.presentation.destinationLabel ?? unavailable },
    { key: 'machine', label: props.t('plugins.channels.surface.selectedMachineSummary', 'Runs on your selected machine'), value: props.presentation.machineDisplayName ?? unavailable },
  ];
  const title = props.t('plugins.channels.surface.connectionReviewTitle', 'Review connection');
  // A section draws its own lines; rows on an open row's edge say theirs.
  const divider = props.inOpenRow ? { showDivider: true } : {};
  const privacy = <ConversationPrivacyNote accountEncryptionMode={props.accountEncryptionMode} transport={props.selectedTransport} t={props.t} />;
  return (
    <Stack gap="small" testID={props.testID}>
      <ItemGroup {...(props.inOpenRow ? { accessibilityLabel: title } : { title })}>
        {facts.map((fact) => (
          <Item key={fact.key} testID={`${props.testID}-${fact.key}`} title={fact.label} detail={fact.value} {...divider} />
        ))}
        {props.transport === undefined ? null : React.cloneElement(props.transport, divider)}
        <Item
          testID={`${props.testID}-continuity`}
          title={props.t('plugins.channels.surface.connectionReviewContinuity', 'If something interrupts it')}
          subtitle={connectionPolicyOutcome(props.presentation, props.selectedTransport, props.t)}
        />
      </ItemGroup>
      {props.inOpenRow ? privacy : <ContentInset>{privacy}</ContentInset>}
    </Stack>
  );
}

/** How messages arrive, in the review: chosen when the app offers several ways, stated when it has one. */
function ConnectionTransportRow(props: Readonly<{
  testID: string;
  transports: readonly ConnectionCreateTransport[];
  selected: ConnectionCreateTransport;
  onSelect: (transport: string) => void;
  disabled: boolean;
  focusTarget?: ReturnType<typeof usePluginUiFocusTarget>;
  /** The sheet's hairline below this row (the group decides it). */
  showDivider?: boolean;
  t: Translate;
}>): React.ReactElement {
  const title = props.t('plugins.channels.surface.transport', 'How messages arrive');
  if (props.transports.length <= 1) {
    return <Item testID={props.testID} title={title} showDivider={props.showDivider} detail={transportOutcomeLabel(props.selected, props.t)} />;
  }
  return (
    <Item
      title={title}
      showDivider={props.showDivider}
      subtitle={props.t(
        'plugins.channels.surface.providerSetupTransportDescription',
        'Choose how Happier will receive conversation updates from this provider.',
      )}
      fieldAccessory
      accessoryOutsidePressable
      accessory={(
        <Form.Select
          testID={props.testID}
          presentation="field"
          label={title}
          options={props.transports.map((transport) => ({
            value: transport,
            label: transportOutcomeLabel(transport, props.t),
            testID: `${props.testID}-${transport}`,
          }))}
          value={props.selected}
          onChange={(next) => {
            if (typeof next === 'string') props.onSelect(next);
          }}
          disabled={props.disabled}
          {...(props.focusTarget === undefined ? {} : { focusTarget: props.focusTarget })}
        />
      )}
    />
  );
}

function formatDuration(value: number, t: Translate, locale: string): string {
  const units = [
    [MILLISECONDS_PER_DAY, 'plugins.channels.surface.day', 'plugins.channels.surface.days', 'day', 'days'],
    [MILLISECONDS_PER_HOUR, 'plugins.channels.surface.hour', 'plugins.channels.surface.hours', 'hour', 'hours'],
    [MILLISECONDS_PER_MINUTE, 'plugins.channels.surface.minute', 'plugins.channels.surface.minutes', 'minute', 'minutes'],
  ] as const;
  for (const [milliseconds, singularKey, pluralKey, singularFallback, pluralFallback] of units) {
    if (value % milliseconds !== 0) continue;
    const quantity = value / milliseconds;
    return `${quantity.toLocaleString(locale)} ${quantity === 1
      ? t(singularKey, singularFallback)
      : t(pluralKey, pluralFallback)}`;
  }
  const seconds = value / MILLISECONDS_PER_SECOND;
  const secondsText = seconds.toLocaleString(locale, { maximumFractionDigits: 3 });
  return `${secondsText} ${seconds === 1
    ? t('plugins.channels.surface.second', 'second')
    : t('plugins.channels.surface.seconds', 'seconds')}`;
}

function durationPresetOptions(
  presets: readonly number[],
  currentValue: string,
  t: Translate,
  locale: string,
): readonly Readonly<{ value: string; label: string }>[] {
  const current = Number(currentValue);
  const values = Number.isInteger(current) && current >= 0
    ? [...new Set([...presets, current])].sort((left, right) => left - right)
    : presets;
  return values.map((value) => ({ value: String(value), label: bindingInboundDelayLabel(value, t, locale) }));
}

function parseResourceErrorMessage(
  reason: Extract<ParsedConnections | ParsedBindings, { kind: 'invalid' }>['reason'],
  t: Translate,
  subject: 'binding' | 'connection' = 'connection',
): string {
  if (reason === 'plugin_collection_contract_conflict') {
    return t('plugins.channels.surface.contractConflict', 'Your Channels data is still saved, but another Happier version saved it in a format this version can’t read. This needs a fixed Happier release; updating this machine alone may not help.');
  }
  if (reason === 'collection_update_required') {
    return t('plugins.channels.surface.updateRequired', 'Update Happier on this machine to manage its connections.');
  }
  if (subject === 'binding') {
    if (reason === 'contentType') {
      return t('plugins.channels.surface.bindingsResourceContentTypeInvalid', 'Happier couldn’t read your linked conversations.');
    }
    if (reason === 'invalidJson') {
      return t('plugins.channels.surface.bindingsResourceInvalidJson', 'Happier couldn’t read your linked conversations.');
    }
    if (reason === 'shape') {
      return t('plugins.channels.surface.bindingsResourceShapeInvalid', 'Happier couldn’t read your linked conversations.');
    }
    return t('plugins.channels.surface.bindingsResourceBindingInvalid', 'Happier couldn’t read your linked conversations.');
  }
  if (reason === 'contentType') {
    return t('plugins.channels.surface.resourceContentTypeInvalid', 'Happier couldn’t read your connections.');
  }
  if (reason === 'invalidJson') {
    return t('plugins.channels.surface.resourceInvalidJson', 'Happier couldn’t read your connections.');
  }
  if (reason === 'shape') {
    return t('plugins.channels.surface.resourceShapeInvalid', 'Happier couldn’t read your connections.');
  }
  return t('plugins.channels.surface.resourceConnectionInvalid', 'Happier couldn’t read your connections.');
}



function ChannelsCollectionRefusalState(props: Readonly<{
  code: ChannelsCollectionRefusal;
  source: 'account' | 'machine';
  onRefresh: () => void;
  t: Translate;
}>): React.ReactElement {
  const notice = React.useContext(PluginUiSurfaceNoticeContext);
  const title = props.t('plugins.channels.surface.updateRequiredTitle', 'Update required');
  // The direct reader's refusal does not establish which side is older. A missing computer isn't its cause, so
  // the state says one thing and its one action reads again.
  const description = props.source === 'machine' || props.code === 'plugin_collection_contract_conflict'
    ? parseResourceErrorMessage(props.code, props.t)
    : props.t('plugins.channels.surface.updateRequiredVersions', 'Happier can’t read your Channels data because your app, Home and computers run different versions. Update the older ones, then try again.');
  const retryLabel = props.t('plugins.channels.surface.tryAgain', 'Try again');
  return notice ? (
    <SurfaceState
      testID="channels-collection-read-refusal"
      kind="error"
      namesHostCause
      title={title}
      description={description}
      note={notice.sentence}
      action={{ label: retryLabel, onPress: props.onRefresh }}
    />
  ) : (
    <ErrorState
      testID="channels-collection-read-refusal"
      title={title}
      description={description}
      retryLabel={retryLabel}
      onRetry={props.onRefresh}
    />
  );
}

/**
 * The saved enablement policy, stated on its own.
 *
 * It cannot share the row's single status accessory with runtime health: any
 * observed attention takes that accessory, and a person reading "Polling needs
 * attention" would have no way to see that they themselves paused this
 * connection.
 */
function connectionPolicyLabel(connection: ChannelsConnection, t: Translate): string {
  return connection.enabled
    ? t('plugins.channels.surface.enabled', 'Enabled')
    : t('plugins.channels.surface.connectionPaused', 'Paused');
}

/**
 * Collapsed summaries must separate policy from runtime placement: the
 * selected machine is a saved policy fact, while these Resource-observed
 * attention states already prove the runtime placement is not currently
 * healthy. Nothing here invents or persists health.
 */
function connectionMachinePlacementLabel(connection: ChannelsConnection, t: Translate): string {
  if (connection.attention.pollFailure?.phase === 'blocked') {
    return t('plugins.channels.surface.machinePlacementPollBlocked', 'Selected machine is not receiving messages');
  }
  // Placement is where the connection is assigned. Only an enabled connection
  // is actually running there, so a paused one is never described as running.
  return connection.enabled
    ? t('plugins.channels.surface.selectedMachineSummary', 'Runs on your selected machine')
    : t('plugins.channels.surface.machinePlacementPausedAssigned', 'Assigned to your selected machine');
}


/**
 * The Resource retains canonical storage order. The settings index uses the
 * existing status presentation to keep connections needing attention visible
 * before the alphabetized, user-facing labels.
 */
function connectionAttentionRank(connection: ChannelsConnection, t: Translate): number {
  const tone = connectionStatus(connection, t).tone;
  if (tone === 'danger') return 0;
  if (channelsStatusNeedsYou(tone)) return 1;
  return 2;
}

function sortConnectionsForDisplay(
  connections: readonly ChannelsConnection[],
  t: Translate,
): readonly ChannelsConnection[] {
  return [...connections].sort((left, right) => {
    const attentionDifference = connectionAttentionRank(left, t) - connectionAttentionRank(right, t);
    if (attentionDifference !== 0) return attentionDifference;
    const labelDifference = (left.integrationPrincipalLabel ?? '').localeCompare(right.integrationPrincipalLabel ?? '');
    return labelDifference !== 0
      ? labelDifference
      : left.connectionId.localeCompare(right.connectionId);
  });
}

type BindingPresentation = Readonly<{
  binding: ChannelsBinding;
  connection?: ChannelsConnection;
}>;

/**
 * The connection (integration account) a binding delivers through, as its own
 * labeled fact. A provider can serve several accounts, so the row states which
 * one it targets alongside the provider brand.
 */
function bindingConnectionAccountSummary(
  connection: ChannelsConnection | undefined,
  t: Translate,
): string | undefined {
  const principalLabel = connection?.integrationPrincipalLabel?.trim();
  if (principalLabel === undefined || principalLabel === '') return undefined;
  return `${t('plugins.channels.surface.connectionAccount', 'Account')}: ${principalLabel}`;
}

function bindingAudienceLabel(audience: BindingEndpointAudience, t: Translate): string {
  return audience === 'direct'
    ? t('plugins.channels.surface.bindingAudienceDirect', 'Direct conversation')
    : t('plugins.channels.surface.bindingAudienceShared', 'Shared conversation');
}

function bindingTargetKindLabel(kind: BindingTargetKind, t: Translate): string {
  if (kind === 'threadRouter') return t('plugins.channels.surface.bindingTargetThreadRouter', 'New sessions per thread');
  if (kind === 'discussion') return t('plugins.channels.surface.bindingTargetDiscussion', 'Discussion');
  return kind === 'session'
    ? t('plugins.channels.surface.bindingTargetSession', 'Session')
    : t('plugins.channels.surface.bindingTargetAutomation', 'Workflow');
}

function bindingInputModeLabel(mode: BindingInputMode, t: Translate): string {
  const label = BINDING_INPUT_MODE_LABEL_KEY[mode];
  return t(label.key, label.fallback);
}

function bindingDeliveryModeLabel(mode: BindingDeliveryMode, t: Translate): string {
  if (mode === 'repliesOnly') {
    return t('plugins.channels.surface.bindingCreateRepliesOnly', 'Answers only');
  }
  if (mode === 'mirrorSession') {
    return t('plugins.channels.surface.bindingCreateMirrorSession', 'The whole session');
  }
  if (mode === 'finalResult') {
    return t('plugins.channels.surface.bindingDeliveryFinalResult', 'Final result');
  }
  return t('plugins.channels.surface.bindingDeliveryNone', 'No external result');
}

function bindingCreateLinkPreviewPolicyLabel(value: string, t: Translate): string {
  return value === 'providerDefault'
    ? t('plugins.channels.surface.bindingCreateLinkPreviewProviderDefault', 'As the app does it')
    : t('plugins.channels.surface.bindingCreateLinkPreviewSuppress', 'Don’t show them');
}

function bindingCreateSenderFeedbackLabel(value: string, t: Translate): string {
  return value === 'eligibleRefusals'
    ? t('plugins.channels.surface.bindingCreateSenderFeedbackRefusals', 'Tell the sender why')
    : t('plugins.channels.surface.bindingCreateSenderFeedbackOff', 'Say nothing');
}

function bindingEnabledLabel(enabled: boolean, t: Translate): string {
  return enabled
    ? t('plugins.channels.surface.enabled', 'Enabled')
    : t('plugins.channels.surface.disabled', 'Disabled');
}

function bindingApprovalDescription(binding: ChannelsBinding, t: Translate): string | undefined {
  if (binding.approval.kind !== 'enabled') return undefined;
  return binding.approval.maximumScope === 'request'
    ? t(
      'plugins.channels.surface.bindingApprovalEnabledRequest',
      'Approvers in this conversation can answer one permission request at a time with /allow or /deny.',
    )
    : t(
      'plugins.channels.surface.bindingApprovalEnabledSession',
      'Approvers in this conversation can answer permission requests with /allow or /deny, up to Session scope.',
    );
}

function bindingStatus(presentation: BindingPresentation, t: Translate) {
  if (presentation.binding.deletionState === 'finalizingDelete') {
    return {
      tone: 'warning' as const,
      label: t('plugins.channels.surface.deleteFinalizing', 'Being deleted'),
    };
  }
  if (presentation.connection === undefined) {
    return {
      tone: 'warning' as const,
      label: t('plugins.channels.surface.bindingConnectionUnavailable', 'Connection details are unavailable'),
    };
  }
  const connection = connectionStatus(presentation.connection, t);
  if (connection.tone !== 'secondary') return connection;
  return presentation.binding.enabled
    ? { tone: 'secondary' as const, label: t('plugins.channels.surface.enabled', 'Enabled') }
    : { tone: 'neutral' as const, label: t('plugins.channels.surface.disabled', 'Disabled') };
}

function bindingMachineSummary(connection: ChannelsConnection | undefined, t: Translate): string {
  return connection === undefined
    ? t('plugins.channels.surface.bindingConnectionUnavailable', 'Connection details are unavailable')
    : connectionMachinePlacementLabel(connection, t);
}

function bindingTargetSummary(binding: ChannelsBinding, t: Translate): string {
  // A router's summary is its kind marker, never a name the reader should see.
  if (binding.target.kind === 'threadRouter') return bindingTargetKindLabel(binding.target.kind, t);
  return `${bindingTargetKindLabel(binding.target.kind, t)}: ${binding.target.summary}`;
}

function bindingDetail(presentation: BindingPresentation, t: Translate): string {
  const { binding } = presentation;
  const approvalDescription = bindingApprovalDescription(binding, t);
  return [
    bindingTargetSummary(binding, t),
    bindingAudienceLabel(binding.endpoint.audience, t),
    bindingInputModeLabel(binding.inputMode, t),
    bindingDeliveryModeLabel(binding.deliveryMode, t),
    ...(approvalDescription === undefined ? [] : [approvalDescription]),
    bindingMachineSummary(presentation.connection, t),
    bindingEnabledLabel(binding.enabled, t),
    bindingStatus(presentation, t).label,
  ].join(' · ');
}

function bindingAttentionRank(presentation: BindingPresentation, t: Translate): number {
  const tone = bindingStatus(presentation, t).tone;
  if (tone === 'danger') return 0;
  if (channelsStatusNeedsYou(tone)) return 1;
  return 2;
}

function sortBindingsForDisplay(
  bindings: readonly BindingPresentation[],
  t: Translate,
): readonly BindingPresentation[] {
  return [...bindings].sort((left, right) => {
    const attentionDifference = bindingAttentionRank(left, t) - bindingAttentionRank(right, t);
    if (attentionDifference !== 0) return attentionDifference;
    const labelDifference = bindingEndpointLabel(left.binding, t).localeCompare(bindingEndpointLabel(right.binding, t));
    return labelDifference !== 0
      ? labelDifference
      : left.binding.bindingId.localeCompare(right.binding.bindingId);
  });
}

function buildBindingPresentations(
  bindings: readonly ChannelsBinding[],
  connections: readonly ChannelsConnection[],
  t: Translate,
): readonly BindingPresentation[] {
  const connectionById = new Map(connections.map((connection) => [connection.connectionId, connection]));
  return sortBindingsForDisplay(bindings.map((binding) => ({
    binding,
    ...(connectionById.get(binding.connectionId) === undefined
      ? {}
      : { connection: connectionById.get(binding.connectionId) }),
  })), t);
}

/** A moment a person reads back (a reported gap, when a delivery was queued): date and time. */
function formatEventTime(atMs: number, t: Translate): string {
  const date = new Date(atMs);
  if (!Number.isFinite(date.getTime())) {
    return t('plugins.channels.surface.historyGapUnknownReportedAt', 'at an unknown time');
  }
  try {
    return new Intl.DateTimeFormat(undefined, {
      dateStyle: 'medium',
      timeStyle: 'short',
    }).format(date);
  } catch {
    return t('plugins.channels.surface.historyGapUnknownReportedAt', 'at an unknown time');
  }
}

function historyGapDescription(t: Translate): string {
  // UID and sequence cursors do not establish an oldest imported timestamp.
  // The retained reportedAt is observation time, never a provider cutoff.
  return t('plugins.channels.surface.historyGapProviderHistoryUnavailableDescription',
    'Older messages may not have been imported');
}

function providerReadinessDescription(
  providerReadiness: NonNullable<ConnectionProviderReadiness>,
  t: Translate,
): string {
  // A lost sign-in has one repair, whatever the app answered.
  if (providerReadiness.code === 'providerCredentialInvalid') {
    return t(
      'plugins.channels.surface.providerCredentialInvalidDescription',
      'Sign in again and messages arrive here as before.',
    );
  }
  if (providerReadiness.diagnostic !== undefined) return providerReadiness.diagnostic;
  if (providerReadiness.code === 'providerPermissionMissing') {
    return t(
      'plugins.channels.surface.providerPermissionMissingDescription',
      'The provider reports that a required remote permission is unavailable for this connection.',
    );
  }
  return t(
    'plugins.channels.surface.providerConfigurationInvalidDescription',
    'The provider reports that its remote configuration is not valid for this connection.',
  );
}

function deliveryRetryDueDescription(t: Translate): string {
  return t(
    'plugins.channels.surface.deliveryRetryDueDescription',
    'Happier has not sent one message yet and will retry it when the saved connection policy remains current.',
  );
}

function deliveryNotDeliveredDescription(t: Translate): string {
  return t(
    'plugins.channels.surface.deliveryNotDeliveredDescription',
    'Happier confirmed that one message was not delivered.',
  );
}

function deliveryPartialDescription(t: Translate): string {
  return t(
    'plugins.channels.surface.deliveryPartialDescription',
    'Happier could not complete one message delivery, so its final effect needs attention.',
  );
}

function deliveryOutcomeUnknownDescription(t: Translate): string {
  return t(
    'plugins.channels.surface.deliveryOutcomeUnknownDescription',
    'Happier cannot confirm whether one message delivery completed. It will not resend it automatically.',
  );
}

function pollRetryDueDescription(t: Translate): string {
  return t(
    'plugins.channels.surface.pollRetryDueDescription',
    'Happier will retry this connection automatically.',
  );
}

function pollBlockedDescription(connection: ChannelsConnection, t: Translate): string {
  const evidence = connection.attention.pollFailure?.evidence;
  if (evidence?.kind === 'action' && evidence.message) return evidence.message;
  if (evidence?.kind === 'action' && evidence.code === 'plugin_action_caller_unavailable') {
    return t(
      'plugins.channels.surface.pollCallerUnavailableDescription',
      'Reload the integration on the selected machine, then retry.',
    );
  }
  return t(
    'plugins.channels.surface.pollBlockedDescription',
    'Happier stopped retrying this connection. Review its saved policy, then retry.',
  );
}

function connectionContinuityDescriptions(connection: ChannelsConnection, t: Translate): readonly string[] {
  const descriptions: string[] = [];
  if (connection.attention.historyGap !== null) {
    descriptions.push(historyGapDescription(t));
  }
  if (connection.attention.providerReadiness !== null) {
    descriptions.push(providerReadinessDescription(connection.attention.providerReadiness, t));
  }
  if (connection.attention.pollFailure?.phase === 'retryDue') {
    descriptions.push(pollRetryDueDescription(t));
  }
  if (connection.attention.pollFailure?.phase === 'blocked') {
    descriptions.push(pollBlockedDescription(connection, t));
  }
  if (connection.attention.outwardDelivery.retryDue) {
    descriptions.push(deliveryRetryDueDescription(t));
  }
  if (connection.attention.outwardDelivery.notDelivered) {
    descriptions.push(deliveryNotDeliveredDescription(t));
  }
  if (connection.attention.outwardDelivery.partial) {
    descriptions.push(deliveryPartialDescription(t));
  }
  if (connection.attention.outwardDelivery.outcomeUnknown) {
    descriptions.push(deliveryOutcomeUnknownDescription(t));
  }
  return descriptions;
}

/**
 * The one route from a rejected credential to the owner that can replace it.
 *
 * Connected Services owns every Connected Account credential, so this surface
 * hands over rather than growing a second place to re-enter one. A connection's
 * repair names the account its saved recommendation carries, so the host's sheet
 * opens on it; Channels never touches the credential.
 * Hosts that do not serve the method simply do not advertise it, and the
 * disclosure stays a plain explanation.
 */
function ConnectedAccountsHandoffAction(props: Readonly<{
  /** The connection to sign in again for; without it the sheet opens on every service. */
  connection?: ChannelsConnection;
  variant?: 'secondary' | 'plain';
  testID?: string;
  t: Translate;
}>): React.ReactElement | null {
  const hostApi = usePluginHostApi();
  const [unavailable, setUnavailable] = React.useState(false);
  const open = React.useCallback(() => {
    setUnavailable(false);
    void hostApi.openConnectedAccounts(connectionAccountToSignIn(props.connection)).catch(() => { setUnavailable(true); });
  }, [hostApi, props.connection]);
  if (!hostApi.version().methods.includes('openConnectedAccounts')) return null;
  return (
    <Stack gap="small">
      <Button
        testID={props.testID ?? 'channels-provider-credential-invalid-open-connected-accounts'}
        {...(props.variant === undefined ? {} : { variant: props.variant })}
        title={props.connection === undefined
          ? props.t('plugins.channels.surface.providerCredentialInvalidOpenConnectedAccounts', 'Open Connected Services')
          : props.t('plugins.channels.surface.reconnectAccount', 'Sign in again')}
        onPress={open}
      />
      {unavailable ? (
        <Status
          testID="channels-provider-credential-invalid-open-connected-accounts-unavailable"
          tone="warning"
          label={props.t(
            'plugins.channels.surface.providerCredentialInvalidOpenConnectedAccountsUnavailable',
            'Connected Services could not be opened here. Open Settings to review this Connected Account.',
          )}
        />
      ) : null}
    </Stack>
  );
}

function ConnectionContinuityDisclosures(props: Readonly<{
  connection: ChannelsConnection;
  t: Translate;
}>): React.ReactElement | null {
  const providerReadiness = props.connection.attention.providerReadiness;
  const pollFailure = props.connection.attention.pollFailure;
  const outwardDelivery = props.connection.attention.outwardDelivery;
  if (providerReadiness === null
    && pollFailure === null
    && !outwardDelivery.retryDue
    && !outwardDelivery.notDelivered
    && !outwardDelivery.partial
    && !outwardDelivery.outcomeUnknown) return null;

  return (
    <Stack gap="small">
      {providerReadiness !== null ? (
        <Banner
          testID="channels-provider-readiness-disclosure"
          tone="warning"
          title={providerReadiness.code === 'providerCredentialInvalid'
            ? props.t('plugins.channels.surface.providerCredentialInvalidTitle', 'Happier can’t sign in to this account any more')
            : providerReadinessLabel(providerReadiness, props.t)}
          description={providerReadinessDescription(providerReadiness, props.t)}
          action={providerReadiness.code === 'providerCredentialInvalid'
            ? <ConnectedAccountsHandoffAction connection={props.connection} t={props.t} />
            : undefined}
        />
      ) : null}
      {pollFailure?.phase === 'retryDue' ? (
        <Banner
          testID="channels-poll-retry-due-disclosure"
          tone="warning"
          title={props.t('plugins.channels.surface.pollRetryDueTitle', 'Connection will retry')}
          description={pollRetryDueDescription(props.t)}
        />
      ) : null}
      {pollFailure?.phase === 'blocked' ? (
        <Banner
          testID="channels-poll-blocked-disclosure"
          tone="warning"
          title={props.t('plugins.channels.surface.pollBlockedTitle', 'Connection needs attention')}
          description={pollBlockedDescription(props.connection, props.t)}
        />
      ) : null}
      {outwardDelivery.retryDue ? (
        <Banner
          testID="channels-delivery-retry-due-disclosure"
          tone="warning"
          title={props.t('plugins.channels.surface.deliveryRetryDueTitle', 'A message delivery is waiting to retry')}
          description={deliveryRetryDueDescription(props.t)}
        />
      ) : null}
      {outwardDelivery.notDelivered ? (
        <Banner
          testID="channels-delivery-not-delivered-disclosure"
          tone="warning"
          title={props.t('plugins.channels.surface.deliveryNotDeliveredTitle', 'A message delivery was not sent')}
          description={deliveryNotDeliveredDescription(props.t)}
        />
      ) : null}
      {outwardDelivery.partial ? (
        <Banner
          testID="channels-delivery-partial-disclosure"
          tone="danger"
          title={props.t('plugins.channels.surface.deliveryPartialTitle', 'A message delivery was only partly sent')}
          description={deliveryPartialDescription(props.t)}
        />
      ) : null}
      {outwardDelivery.outcomeUnknown ? (
        <Banner
          testID="channels-delivery-outcome-unknown-disclosure"
          tone="danger"
          title={props.t('plugins.channels.surface.deliveryOutcomeUnknownTitle', 'A message delivery needs confirmation')}
          description={deliveryOutcomeUnknownDescription(props.t)}
        />
      ) : null}
    </Stack>
  );
}

/**
 * The one predicate behind `ResourceFreshnessNotice`. A caller that has to
 * reserve layout for the notice asks here instead of restating the rule, so
 * there is never a second opinion about whether the Resource has something to
 * disclose.
 */
function resourceFreshnessNoticeApplies(resource: ResourcePresentation): boolean {
  // Unknown freshness has no retained read to describe. Its ordinary error
  // state already explains the failure and offers recovery.
  if (resource.freshness === 'unknown') return false;
  // A requested reread marks retained values stale while pending; that alone
  // is ordinary refresh work, not a degraded-content notice.
  return (resource.freshness === 'stale' && resource.pending !== 'refresh')
    || resource.error !== undefined
    || resource.subscription === 'ended';
}

function ResourceFreshnessNotice(props: Readonly<{
  resource: ResourcePresentation;
  onRefresh: () => void;
  t: Translate;
  subject?: 'binding' | 'connection';
  testIDPrefix?: string;
}>): React.ReactElement | null {
  if (!resourceFreshnessNoticeApplies(props.resource)) return null;
  const subject = props.subject ?? 'connection';
  const testIDPrefix = props.testIDPrefix ?? 'channels-resource';
  const bindingSubject = subject === 'binding';
  const stale = props.resource.freshness === 'stale' || props.resource.error !== undefined;
  const refreshing = props.resource.pending === 'refresh';
  const reason = refreshing
    ? bindingSubject
      ? props.t('plugins.channels.surface.bindingsRefreshing', 'Reloading conversations')
      : props.t('plugins.channels.surface.refreshing', 'Refreshing connection details')
    : stale
      ? bindingSubject
        ? props.t('plugins.channels.surface.bindingsStaleTitle', 'Showing the conversations as last known')
        : props.t('plugins.channels.surface.staleTitle', 'Showing last known connection details')
      : bindingSubject
        ? props.t('plugins.channels.surface.bindingsLiveUpdatesEndedTitle', 'The conversations don’t update by themselves right now')
        : props.t('plugins.channels.surface.liveUpdatesEndedTitle', 'Live updates are unavailable');
  return <FreshnessLine
    testID={`${testIDPrefix}-${refreshing ? 'refreshing' : stale ? 'stale' : 'live-updates-ended'}`}
    reason={reason}
    busy={refreshing}
    tone="warning"
    action={refreshing ? undefined : { label: props.t('plugins.channels.surface.tryAgain', 'Try again'), onPress: props.onRefresh }}
  />;
}

/**
 * One presentation for "what you are editing changed underneath you".
 *
 * The binding editor and the connection policy editor state the same fact and
 * offer the same explicit Reload, so they share this owner instead of growing
 * two similar-but-different banners with drifting copy and affordances.
 */
function SourceChangedWhileEditingNotice(props: Readonly<{
  title: string;
  description: string;
  onReload: () => void;
  t: Translate;
  testID?: string;
  reloadTestID?: string;
}>): React.ReactElement {
  return (
    <Banner
      {...(props.testID === undefined ? {} : { testID: props.testID })}
      tone="warning"
      title={props.title}
      description={props.description}
      action={(
        <Action.Refresh
          {...(props.reloadTestID === undefined ? {} : { testID: props.reloadTestID })}
          title={props.t('plugins.channels.surface.reload', 'Reload')}
          onRefresh={props.onReload}
        />
      )}
    />
  );
}

function BindingEnablementFailureNotice(props: Readonly<{
  failure: BindingEnablementFailure;
  t: Translate;
  testID?: string;
}>): React.ReactElement {
  const quotaIncompatible = props.failure.code === 'collection_quota_incompatible';
  return (
    <Banner
      {...(props.testID === undefined ? {} : { testID: props.testID })}
      tone="danger"
      title={props.t(
        'plugins.channels.surface.bindingEnableFailedTitle',
        'Couldn’t turn this conversation on or off',
      )}
      description={quotaIncompatible
        ? props.t(
          'plugins.channels.surface.bindingEnableQuotaIncompatibleDescription',
          'This Home’s storage limit for your Account is too small for this. Ask its administrator to raise it, then try again.',
        )
        : props.t(
          'plugins.channels.surface.bindingEnableFailedDescription',
          'Reload the conversations, then try again.',
        )}
    />
  );
}

/**
 * The Channels page's navigation: every move goes through the host's
 * destination owner. Opening a conversation pushes, so Back returns to where
 * the reader was (the list on a phone, the previous conversation beside the
 * column); a page-internal step replaces the location instead.
 */
function useChannelsPageNavigation(): Readonly<{
  openConversation: (bindingId: string) => void;
  openRoot: () => void;
  openLink: () => void;
  showConversation: (bindingId: string) => void;
  /** Opens the bots' Settings page, on one bot's row when a bot is named. */
  openSettings: (connectionId?: string) => void;
  openSession?: (sessionId: string) => Promise<boolean>;
  pluginSettingsLink?: ReturnType<typeof usePluginSettingsLink>;
}> {
  const hostApi = usePluginHostApi();
  const methods = hostApi.version().methods;
  const canReplace = methods.includes('replacePageLocation');
  const canExecute = methods.includes('executeAction');
  const pluginSettingsLink = usePluginSettingsLink();
  return React.useMemo(() => ({
    pluginSettingsLink,
    openConversation: (bindingId: string) => {
      void hostApi.openSurface(CHANNELS_PAGE_VIEW_ID, undefined, { subPath: bindingId }).catch(() => undefined);
    },
    openRoot: () => {
      void hostApi.openSurface(CHANNELS_PAGE_VIEW_ID, undefined, { subPath: '' }).catch(() => undefined);
    },
    openLink: () => {
      void hostApi.openSurface(CHANNELS_PAGE_VIEW_ID, undefined, { subPath: 'link' }).catch(() => undefined);
    },
    // A conversation the page itself just produced (a finished link or pairing)
    // replaces the page-internal step, so Back does not return to a finished flow.
    showConversation: (bindingId: string) => {
      if (canReplace) {
        void hostApi.replacePageLocation(bindingId).catch(() => undefined);
        return;
      }
      void hostApi.openSurface(CHANNELS_PAGE_VIEW_ID, undefined, { subPath: bindingId }).catch(() => undefined);
    },
    openSettings: (connectionId?: string) => {
      void hostApi.openSurface(CHANNELS_SETTINGS_PAGE_ID, undefined, connectionId === undefined
        ? undefined
        : { subPath: channelsSettingsBotSubPath(connectionId) }).catch(() => undefined);
    },
    // Channels adds no Session-open API: it asks the incumbent `session.open`
    // Action for the exact Session id the binding targets.
    ...(canExecute ? {
      openSession: async (sessionId: string) => {
        try {
          await hostApi.executeAction('session.open', { sessionId });
          return true;
        } catch {
          return false;
        }
      },
    } : {}),
  }), [canExecute, canReplace, hostApi, pluginSettingsLink]);
}

function bindingApprovalSummary(binding: ChannelsBinding, t: Translate): string | undefined {
  if (binding.approval.kind === 'notApplicable') return undefined;
  if (binding.approval.kind === 'off') return t('plugins.channels.page.approvalsOff', 'Off');
  return binding.approval.maximumScope === 'request'
    ? t('plugins.channels.page.approvalsRequest', 'One request at a time')
    : t('plugins.channels.page.approvalsSession', 'Up to the whole session');
}

/** Where and how to write the first message, from what the conversation listens to. */
function firstMessageInstruction(binding: ChannelsBinding, connection: ChannelsConnection | undefined, t: Translate): string {
  const bot = connection === undefined
    ? t('plugins.channels.page.firstMessageBotFallback', 'the bot')
    : connectionLabel(connection);
  const conversation = bindingEndpointLabel(binding, t);
  if (binding.endpoint.audience === 'direct') {
    return t('plugins.channels.page.firstMessageDirect', 'Send {bot} a message to check that it arrives.', { bot });
  }
  if (binding.inputMode === 'directMentionsOnly') {
    return t('plugins.channels.page.firstMessageMention', 'Mention {bot} in {conversation} to check that it arrives.', { bot, conversation });
  }
  if (binding.inputMode === 'addressedMessages') {
    return t('plugins.channels.page.firstMessageAddressed', 'Mention or reply to {bot} in {conversation} to check that it arrives.', { bot, conversation });
  }
  return t('plugins.channels.page.firstMessageAll', 'Write in {conversation} to check that it arrives.', { conversation });
}

/** Where this conversation's messages go and what comes back, in one line. */
function conversationNote(binding: ChannelsBinding, t: Translate): string {
  if (binding.target.kind === 'discussion') {
    return t('plugins.channels.page.noteDiscussionReplies', 'Messages from this conversation appear in the Discussion; replies to them go back here.');
  }
  if (binding.target.kind === 'automation') {
    return binding.deliveryMode === 'finalResult'
      ? t('plugins.channels.page.noteAutomationResult', 'Messages from this conversation start a run of the workflow; its final result comes back here.')
      : t('plugins.channels.page.noteAutomation', 'Messages from this conversation start a run of the workflow; nothing is sent back.');
  }
  if (binding.deliveryMode === 'mirrorSession') {
    return t('plugins.channels.page.noteMirror', 'Messages from this conversation appear in the session’s transcript, and the session’s messages are mirrored back here.');
  }
  if (binding.deliveryMode === 'none') {
    return t('plugins.channels.page.noteNone', 'Messages from this conversation appear in the session’s transcript; nothing is sent back.');
  }
  return t('plugins.channels.page.noteReplies', 'Messages from this conversation appear in the session’s transcript; the agent’s replies go back here.');
}

/**
 * What the conversation talks to (lab C1 "Talks to"). A Session is named from
 * the canonical Session read as every Session card names it, never by its id.
 */
function ConversationTargetSection(props: Readonly<{
  binding: ChannelsBinding;
  mutationLocked: boolean;
  onLinkAnother?: () => void;
  openSession?: (sessionId: string) => Promise<boolean>;
  t: Translate;
}>): React.ReactElement {
  const { binding, t } = props;
  const isSession = binding.target.kind === 'session';
  // The summary is a bounded display projection; the Session is read and opened by its exact id.
  const sessionId = isSession ? binding.target.sessionId : undefined;
  const session = useSessionState(sessionId ?? null, { select: selectChannelsSessionTitle, includeActivity: false });
  const nameSession = useSessionReadTitle();
  const [openFailed, setOpenFailed] = React.useState(false);
  const [opening, setOpening] = React.useState(false);
  const title = isSession
    ? nameSession(sessionId === undefined ? { status: 'unavailable' } : session, session.state)
    : binding.target.summary;
  const openSession = props.openSession;
  return (
    <ItemGroup
      testID="channels-page-target"
      title={isSession || binding.target.kind === 'discussion'
        ? t('plugins.channels.page.talksTo', 'Talks to')
        : t('plugins.channels.page.startsRunOf', 'Starts a run of')}
    >
      <Item
        title={title}
        titleNumberOfLines={1}
        subtitle={openFailed
          ? t('plugins.channels.page.sessionOpenFailed', 'This session could not be opened.')
          : bindingTargetKindLabel(binding.target.kind, t)}
        {...(openFailed ? { detailTone: 'warning' as const } : {})}
        accessoryOutsidePressable
        accessoryWraps
        accessory={(
          <Row gap="small">
            {isSession && props.onLinkAnother !== undefined ? (
              <Button
                testID="channels-page-link-another"
                variant="plain"
                title={t('plugins.channels.page.linkAnotherSession', 'Link another session')}
                disabled={props.mutationLocked}
                onPress={props.onLinkAnother}
              />
            ) : null}
            {sessionId !== undefined && openSession !== undefined ? (
              <Button
                testID="channels-page-open-session"
                variant="secondary"
                title={t('plugins.channels.page.openSession', 'Open session')}
                busy={opening}
                disabled={opening}
                onPress={() => {
                  setOpening(true);
                  setOpenFailed(false);
                  void openSession(sessionId).then((opened) => {
                    setOpening(false);
                    setOpenFailed(!opened);
                  });
                }}
              />
            ) : null}
          </Row>
        )}
      />
    </ItemGroup>
  );
}

type BindingDetailState =
  | Readonly<{ kind: 'loading' }>
  /** This host cannot run the read at all, so only a reachable machine can answer it. */
  | Readonly<{ kind: 'unavailable' }>
  /** The read ran and failed (or found nothing); `message` is the host's sentence when it wrote one. */
  | Readonly<{ kind: 'error'; message?: string; retry: () => void }>
  | Readonly<{ kind: 'ready'; binding: ConversationBindingReadReady['binding'] }>;

type ConversationBindingReadReady = Extract<ConversationBindingReadResultV1, { kind: 'ready' }>;

/**
 * A binding's exact private detail (routes, allowed senders), read once per
 * revision through the incumbent read Action. `bindingId: null` reads nothing.
 * Each settlement keeps its own meaning: in flight is loading, a refusal or a
 * missing binding is an error the reader can retry, and only a host that cannot
 * run the read is unavailable.
 */
function useBindingDetail(bindingId: string | null, revision: number): BindingDetailState {
  const hostApi = usePluginHostApi();
  const readAction = useExecutePluginAction(CONVERSATION_MANAGEMENT_ACTION_IDS_V1.bindingRead);
  const canRead = hostApi.version().methods.includes('executeAction');
  const [attempt, setAttempt] = React.useState(0);
  const retry = React.useCallback(() => setAttempt((current) => current + 1), []);
  const [state, setState] = React.useState<BindingDetailState>(canRead ? { kind: 'loading' } : { kind: 'unavailable' });
  const execute = readAction.execute;
  React.useEffect(() => {
    if (!canRead || bindingId === null) return;
    const controller = new AbortController();
    setState((current) => current.kind === 'error' ? { kind: 'loading' } : current);
    void execute({ bindingId }, { signal: controller.signal }).then((settled) => {
      if (controller.signal.aborted) return;
      // A withdrawn mount or an overlapping read is still in flight.
      if (settled.status === 'pending' || settled.status === 'idle') return;
      if (settled.status !== 'success') {
        setState({ kind: 'error', message: settled.message, retry });
        return;
      }
      const detail = ConversationBindingReadResultV1Schema.safeParse(settled.result);
      setState(detail.success && detail.data.kind === 'ready'
        ? { kind: 'ready', binding: detail.data.binding }
        : { kind: 'error', retry });
    }).catch(() => {
      if (!controller.signal.aborted) setState({ kind: 'error', retry });
    });
    return () => controller.abort();
    // The summary revision is the reread trigger after an edit elsewhere.
  }, [attempt, bindingId, canRead, execute, retry, revision]);
  return state;
}

type RouterDetailState =
  | Readonly<{ kind: 'loading' }>
  | Readonly<{ kind: 'unavailable' }>
  | Extract<BindingDetailState, { kind: 'error' }>
  | Readonly<{ kind: 'ready'; target: ConversationThreadRouterBindingTargetV1 }>;

/** The router's exact private detail, projected from the page's one binding read. */
function routerDetailOf(detail: BindingDetailState): RouterDetailState {
  if (detail.kind !== 'ready') return detail;
  return detail.binding.target.kind === 'threadRouter'
    ? { kind: 'ready', target: detail.binding.target }
    : { kind: 'unavailable' };
}

const LOADING_BINDING_DETAIL: BindingDetailState = { kind: 'loading' };

const ROUTER_THREAD_BATCH_READ_LIMIT = CONVERSATION_BINDING_BATCH_READ_INPUT_JSON_SCHEMA.properties.bindingIds.maxItems;

/**
 * Reads child thread bindings in batches within the Action's input limit and
 * retains details whose revision has not changed. Falls back to individual
 * `bindingRead` only when the host/fixture does not expose the batch Action.
 */
function useRouterThreadDetails(
  threadChildren: readonly BindingPresentation[],
): ReadonlyMap<string, BindingDetailState> {
  const hostApi = usePluginHostApi();
  const batchReadAction = useExecutePluginAction(CONVERSATION_BINDING_BATCH_READ_ACTION_ID);
  const singleReadAction = useExecutePluginAction(CONVERSATION_MANAGEMENT_ACTION_IDS_V1.bindingRead);
  const canRead = hostApi.version().methods.includes('executeAction');
  const [detailsById, setDetailsById] = React.useState<ReadonlyMap<string, BindingDetailState>>(() => new Map());
  const loadedByIdRef = React.useRef<Map<string, Readonly<{ revision: number; detail: BindingDetailState }>>>(new Map());
  const requestKey = React.useMemo(
    () => threadChildren.map((child) => `${child.binding.bindingId}:${child.binding.revision}`).join('\n'),
    [threadChildren],
  );
  const executeBatchRef = React.useRef(batchReadAction.execute);
  executeBatchRef.current = batchReadAction.execute;
  const executeSingleRef = React.useRef(singleReadAction.execute);
  executeSingleRef.current = singleReadAction.execute;
  React.useEffect(() => {
    if (!canRead || threadChildren.length === 0) {
      loadedByIdRef.current.clear();
      setDetailsById((current) => (current.size === 0 ? current : new Map()));
      return;
    }
    let cancelled = false;
    const revisionById = new Map(threadChildren.map((child) => [child.binding.bindingId, child.binding.revision]));
    for (const bindingId of [...loadedByIdRef.current.keys()]) {
      if (!revisionById.has(bindingId)) loadedByIdRef.current.delete(bindingId);
    }
    const missingIds = threadChildren
      .filter((child) => {
        const loaded = loadedByIdRef.current.get(child.binding.bindingId);
        return loaded === undefined || loaded.revision !== child.binding.revision || loaded.detail.kind !== 'ready';
      })
      .map((child) => child.binding.bindingId);
    const publishLoaded = () => {
      const next = new Map<string, BindingDetailState>();
      for (const child of threadChildren) {
        const loaded = loadedByIdRef.current.get(child.binding.bindingId);
        if (loaded !== undefined) next.set(child.binding.bindingId, loaded.detail);
      }
      setDetailsById(next);
    };
    if (missingIds.length === 0) {
      publishLoaded();
      return;
    }
    const applyChunkResult = (chunkIds: readonly string[], raw: unknown): boolean => {
      if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return false;
      const candidate = raw as Readonly<{ kind?: unknown; bindings?: unknown }>;
      if (candidate.kind !== 'ready' || candidate.bindings === null
        || typeof candidate.bindings !== 'object' || Array.isArray(candidate.bindings)) {
        return false;
      }
      for (const bindingId of chunkIds) {
        const entry = (candidate.bindings as Readonly<Record<string, unknown>>)[bindingId];
        const parsed = ConversationBindingReadResultV1Schema.safeParse(entry);
        const detail: BindingDetailState = parsed.success && parsed.data.kind === 'ready'
          ? { kind: 'ready', binding: parsed.data.binding }
          : { kind: 'error', retry: () => {} };
        loadedByIdRef.current.set(bindingId, { revision: revisionById.get(bindingId) ?? 0, detail });
      }
      return true;
    };
    const fallbackSingleReads = async (chunkIds: readonly string[]) => {
      for (const bindingId of chunkIds) {
        if (cancelled) return;
        let detail: BindingDetailState;
        try {
          const result = await executeSingleRef.current({ bindingId });
          if (cancelled) return;
          if (result.status !== 'success') {
            detail = { kind: 'error', retry: () => {} };
          } else {
            const parsed = ConversationBindingReadResultV1Schema.safeParse(result.result);
            detail = parsed.success && parsed.data.kind === 'ready'
              ? { kind: 'ready', binding: parsed.data.binding }
              : { kind: 'error', retry: () => {} };
          }
        } catch {
          detail = { kind: 'error', retry: () => {} };
        }
        loadedByIdRef.current.set(bindingId, { revision: revisionById.get(bindingId) ?? 0, detail });
      }
    };
    const chunks: string[][] = [];
    for (let offset = 0; offset < missingIds.length; offset += ROUTER_THREAD_BATCH_READ_LIMIT) {
      chunks.push(missingIds.slice(offset, offset + ROUTER_THREAD_BATCH_READ_LIMIT));
    }
    void (async () => {
      for (const chunkIds of chunks) {
        if (cancelled) return;
        try {
          const settled = await executeBatchRef.current({ bindingIds: chunkIds });
          if (cancelled) return;
          if (settled.status === 'pending' || settled.status === 'idle') continue;
          if (settled.status === 'success' && applyChunkResult(chunkIds, settled.result)) continue;
          await fallbackSingleReads(chunkIds);
        } catch {
          if (!cancelled) await fallbackSingleReads(chunkIds);
        }
      }
      if (!cancelled) publishLoaded();
    })();
    return () => { cancelled = true; };
    // requestKey captures the exact ordered bindingId:revision list.
  }, [canRead, requestKey]);
  return detailsById;
}

/**
 * A router conversation (plan §3.1–3.2): how new threads are routed, the
 * threads it has started, and starting a new conversation with a sender group.
 */
function RouterThreadsSection(props: Readonly<{
  binding: ChannelsBinding;
  detail: RouterDetailState;
  threadChildren: readonly BindingPresentation[];
  mutationLocked: boolean;
  onOpenThread: (bindingId: string) => void;
  t: Translate;
}>): React.ReactElement {
  const { binding, detail, t } = props;
  const summarizeRecipe = useRouterRecipeSummary(t);
  const [starting, setStarting] = React.useState(false);
  // The bounded viewport keeps a long mailbox cheap; "Show all" lets the page
  // carry every thread once the reader asks for them.
  const [showingAll, setShowingAll] = React.useState(false);
  const [listClipped, setListClipped] = React.useState(false);
  const onOpenThread = props.onOpenThread;
  const groups = detail.kind === 'ready' ? detail.target.principalGroups : undefined;
  // Each thread is its own Session: one read follows them all, for the reply time, unread and Work facts
  // its row speaks. The router itself borrows none of it.
  const threadSessionIds = React.useMemo(() => props.threadChildren.flatMap((child) => (
    child.binding.target.kind === 'session' && child.binding.target.sessionId !== undefined ? [child.binding.target.sessionId] : []
  )), [props.threadChildren]);
  const threadSessions = useSessionStates(threadSessionIds, { select: selectChannelsRouterThreadSessionState }).sessions;
  const threadDetails = useRouterThreadDetails(props.threadChildren);
  const renderThread = React.useCallback((child: BindingPresentation) => (
    <RouterThreadRow
      binding={child.binding}
      detail={threadDetails.get(child.binding.bindingId) ?? LOADING_BINDING_DETAIL}
      groups={groups}
      session={child.binding.target.sessionId === undefined ? undefined : threadSessions.get(child.binding.target.sessionId)}
      onOpenThread={onOpenThread}
      t={t}
    />
  ), [groups, onOpenThread, t, threadDetails, threadSessions]);
  const threadCount = props.threadChildren.length;
  // A mailbox reads latest first: threads with a reply lead by its time; the rest keep the provider's
  // named threads ahead of older unnamed ones.
  const threads = React.useMemo(() => {
    const latestAt = (child: BindingPresentation): number | undefined => {
      const sessionId = child.binding.target.sessionId;
      const preview = sessionId === undefined ? undefined : channelsConversationActivity(threadSessions.get(sessionId))?.preview;
      return preview?.kind === 'ready' ? preview.createdAt : undefined;
    };
    const dated = props.threadChildren
      .flatMap((child) => {
        const at = latestAt(child);
        return at === undefined ? [] : [{ child, at }];
      })
      .sort((left, right) => right.at - left.at)
      .map(({ child }) => child);
    const undated = props.threadChildren.filter((child) => latestAt(child) === undefined);
    return [
      ...dated,
      ...undated.filter((child) => hasEndpointLabel(child.binding)),
      ...undated.filter((child) => !hasEndpointLabel(child.binding)),
    ];
  }, [props.threadChildren, threadSessions]);
  return (
    <Stack gap="large">
      <ItemGroup
        testID="channels-page-router-routes"
        title={t('plugins.channels.page.routerRoutes', 'How new threads start')}
        description={t('plugins.channels.page.routerRoutesDescription', 'The first route that matches a new thread decides which session starts. Mail that matches no route is dropped.')}
      >
        {detail.kind === 'ready' ? (
          detail.target.routes.length === 0 ? (
            <Item
              title={t('plugins.channels.page.routerNoRoutes', 'No routes yet')}
              subtitle={t('plugins.channels.page.routerNoRoutesDescription', 'Every new thread is dropped until you add a route. Edit this conversation to add one.')}
              detailTone="warning"
            />
          ) : detail.target.routes.map((route, index) => (
            <Item
              key={route.id}
              title={`${index + 1}. ${routerRouteConditionLabel(route.when, t)}`}
              subtitle={summarizeRecipe(route.recipe)}
            />
          ))
        ) : detail.kind === 'error' ? (
          <Item
            testID="channels-page-router-routes-error"
            title={t('plugins.channels.page.routerRoutesFailed', 'Couldn\u2019t read the routes')}
            subtitle={detail.message ?? t('plugins.channels.page.routerRoutesFailedDescription', 'Your threads below are unaffected. Try again in a moment.')}
            accessoryOutsidePressable
            accessory={(
              <Action.Refresh
                testID="channels-page-router-routes-retry"
                title={t('plugins.channels.surface.retry', 'Retry')}
                onRefresh={detail.retry}
              />
            )}
          />
        ) : (
          <Item
            title={detail.kind === 'loading'
              ? t('plugins.channels.page.routerRoutesLoading', 'Reading routes…')
              : t('plugins.channels.page.routerRoutesUnavailable', 'Routes are shown when your selected machine is reachable')}
          />
        )}
      </ItemGroup>

      {starting && detail.kind === 'ready' ? (
        <ConversationStartForm
          routerBindingId={binding.bindingId}
          groups={detail.target.principalGroups}
          threadCount={props.threadChildren.length}
          onClose={() => setStarting(false)}
          t={t}
        />
      ) : null}

      <ItemGroup
        testID="channels-page-router-threads"
        // A populated list leads with its count; the short action then stays
        // on the title line on a phone instead of floating above the rows.
        title={threadCount === 0
          ? t('plugins.channels.page.routerThreads', 'Threads')
          : threadCount === 1
            ? t('plugins.channels.page.routerThreadsCountOne', '1 thread')
            : t('plugins.channels.page.routerThreadsCount', '{count} threads', { count: threadCount })}
        {...(threadCount === 0 ? {
          description: t('plugins.channels.page.routerThreadsDescription', 'Each thread has its own session and only hears from the person who started it.'),
        } : {})}
        action={starting ? undefined : (
          <Button
            testID={`channels-router-start-${binding.bindingId}`}
            variant="plain"
            title={t('plugins.channels.page.routerStartShort', 'New thread')}
            accessibilityLabel={t('plugins.channels.page.routerStart', 'Start a conversation')}
            disabled={props.mutationLocked || detail.kind !== 'ready' || !binding.enabled}
            onPress={() => setStarting(true)}
          />
        )}
      >
        {props.threadChildren.length === 0 ? (
          <Item
            title={t('plugins.channels.page.routerNoThreads', 'No threads yet')}
            subtitle={t('plugins.channels.page.routerNoThreadsDescription', 'A thread appears here when an allowed sender writes in, or when you start one.')}
          />
        ) : (
          // Thread bindings are retained until someone deletes them, so a
          // long-lived mailbox can hold any number of them: the shared List
          // mounts only the rows in its viewport (REV-D-06).
          <Stack
            onLayout={(event) => {
              // Rows past the viewport exist only when the list fills its bound.
              const clipped = event.nativeEvent.layout.height >= EMBEDDED_LIST_VIEWPORT_PX - 1;
              setListClipped((current) => current || clipped);
            }}
          >
            <List<BindingPresentation>
              testID="channels-router-thread-list"
              accessibilityLabel={t('plugins.channels.page.routerThreads', 'Threads')}
              items={threads}
              keyForItem={routerThreadKey}
              renderItem={renderThread}
              {...(showingAll ? {} : { style: { maxHeight: EMBEDDED_LIST_VIEWPORT_PX } })}
              {...(listClipped ? {
                footer: (
                  <Row justify="center">
                    <Button
                      testID="channels-router-threads-show-all"
                      variant="plain"
                      title={showingAll
                        ? t('plugins.channels.page.routerThreadsShowFewer', 'Show fewer')
                        : t('plugins.channels.page.routerThreadsShowAll', 'Show all {count} threads', { count: threadCount })}
                      onPress={() => setShowingAll((current) => !current)}
                    />
                  </Row>
                ),
              } : {})}
            />
          </Stack>
        )}
      </ItemGroup>
    </Stack>
  );
}

/**
 * One thread a router started. A person tells threads apart by subject, so the
 * row leads with the provider's full thread label (an email subject) from the
 * thread's own read, and falls back to the Session's title for threads labelled
 * before providers sent one. The second line says who wrote in and by which
 * sender group; the trailing column says the one fact that changes: paused,
 * Work that needs the reader, else the latest reply's own time, in the accent
 * tone while it is unread. Reading the list never marks a thread read.
 * Only mounted rows read their sender, so a long thread list stays cheap.
 */
const RouterThreadRow = React.memo(function RouterThreadRow(props: Readonly<{
  binding: ChannelsBinding;
  detail: BindingDetailState;
  /** The router's sender groups, once its detail is read; a sender's group names the route it came in by. */
  groups: readonly ThreadRouterPrincipalGroup[] | undefined;
  session: SessionStateReadV1<ChannelsRouterThreadSessionState> | undefined;
  onOpenThread: (bindingId: string) => void;
  t: Translate;
}>): React.ReactElement {
  const { binding, detail, groups, onOpenThread, t } = props;
  const { locale } = useSurfaceContext();
  const senders = detail.kind === 'ready' ? detail.binding.allowedPrincipalIds : [];
  const senderGroups = groups === undefined
    ? []
    : groups.filter((group) => senders.some((sender) => group.principalIds.includes(sender))).map((group) => group.id);
  const byline = [
    senders.length === 0
      ? undefined
      : senders.length === 1
        ? senders[0]!
        : t('plugins.channels.page.threadSenders', '{sender} and {count} more', { sender: senders[0]!, count: senders.length - 1 }),
    senderGroups.length === 0 ? undefined : senderGroups.join(', '),
  ].filter((part): part is string => part !== undefined).join(' · ');
  // The index carries a bounded label; the thread's own read has the subject whole, and the row
  // truncates it at its real width.
  const fullLabel = detail.kind === 'ready'
    ? (detail.binding.endpoint.label ?? detail.binding.endpoint.parentLabel)?.trim()
    : undefined;
  const sessionTitle = props.session?.status === 'ready' ? props.session.state?.title : undefined;
  const title = fullLabel !== undefined && fullLabel !== ''
    ? fullLabel
    : hasEndpointLabel(binding)
      ? bindingEndpointLabel(binding, t)
      : sessionTitle ?? bindingEndpointLabel(binding, t);
  const activity = channelsConversationActivity(props.session);
  const trailing = conversationRowTrailing({
    paused: !binding.enabled,
    deleting: binding.deletionState !== 'none',
    activity,
    locale,
    t,
  });
  return (
    <List.Item
      testID={`channels-router-thread-${binding.bindingId}`}
      title={title}
      titleNumberOfLines={1}
      // Reserved while the sender is read, so the row keeps its height.
      subtitle={byline === '' ? '\u00a0' : byline}
      subtitleNumberOfLines={1}
      {...(trailing.detail === undefined ? {} : { detail: trailing.detail })}
      {...(trailing.detailTone === undefined ? {} : { detailTone: trailing.detailTone })}
      accessibilityLabel={[
        title,
        ...(byline === '' ? [] : [byline]),
        ...(activity?.unread === true ? [t('plugins.channels.page.activityUnread', 'Unread')] : []),
        ...(trailing.detail === undefined ? [] : [trailing.detail]),
      ].join(', ')}
      onPress={() => onOpenThread(binding.bindingId)}
    />
  );
});

/**
 * The viewport of a list that sits inside a page section (thread rows, target
 * candidates): rows scroll inside it, so only the visible ones mount.
 */
const EMBEDDED_LIST_VIEWPORT_PX = 320;

function hasEndpointLabel(binding: ChannelsBinding): boolean {
  return (binding.endpoint.label?.trim() ?? '') !== '';
}

function routerThreadKey(child: BindingPresentation): string {
  return child.binding.bindingId;
}

type ConversationStartStatus =
  | Readonly<{ kind: 'idle' }>
  | Readonly<{ kind: 'failed'; message?: string }>
  | Readonly<{ kind: 'unknown' }>
  | Readonly<{
    kind: 'accepted';
    custodyId: string;
    /** The custody owner's own delivery outcome; absent until the first read settles. */
    outcome?: ConversationSessionLastDeliveryOutcomeV1;
    readFailed: boolean;
  }>;

/**
 * Starting a conversation (plan §3.2) through the incumbent
 * `conversation/start-v1` Action: the audience is one of the router's groups,
 * and replies come back to the chosen session. A successful Action only means
 * the delivery custody accepted the message; what happened to it afterwards is
 * read from that custody through `delivery/read-v1`, never assumed.
 */
function ConversationStartForm(props: Readonly<{
  routerBindingId: string;
  groups: ConversationThreadRouterBindingTargetV1['principalGroups'];
  /** The router's thread count: a new thread is the cue to reread the delivery. */
  threadCount: number;
  onClose: () => void;
  t: Translate;
}>): React.ReactElement {
  const { t } = props;
  const startAction = useExecutePluginAction(CONVERSATION_MANAGEMENT_ACTION_IDS_V1.conversationStart);
  const deliveryRead = useExecutePluginAction(CONVERSATION_MANAGEMENT_ACTION_IDS_V1.deliveryRead);
  const sessionPages = useSessionCandidatePages();
  const [groupId, setGroupId] = React.useState(props.groups[0]?.id ?? '');
  const [subject, setSubject] = React.useState('');
  const [message, setMessage] = React.useState('');
  const [sessionId, setSessionId] = React.useState<string | undefined>();
  const [status, setStatus] = React.useState<ConversationStartStatus>({ kind: 'idle' });
  const loadSessions = sessionPages.load;
  React.useEffect(() => {
    void loadSessions();
  }, [loadSessions]);
  const sessions = sessionPages.candidates;
  React.useEffect(() => {
    setSessionId((current) => current ?? sessions[0]?.id);
  }, [sessions]);

  const executeRead = deliveryRead.execute;
  const custodyId = status.kind === 'accepted' ? status.custodyId : undefined;
  const readDelivery = React.useCallback(() => {
    if (custodyId === undefined) return;
    void executeRead({ custodyId }).then((settled) => {
      const parsed = settled.status === 'success'
        ? ConversationDeliveryReadResultV1Schema.safeParse(settled.result)
        : undefined;
      setStatus((current) => {
        if (current.kind !== 'accepted' || current.custodyId !== custodyId) return current;
        if (parsed?.success && parsed.data.kind === 'ready') {
          return { ...current, outcome: parsed.data.delivery.lastOutcome, readFailed: false };
        }
        return { ...current, readFailed: true };
      });
    }).catch(() => {
      setStatus((current) => (current.kind === 'accepted' && current.custodyId === custodyId
        ? { ...current, readFailed: true }
        : current));
    });
  }, [custodyId, executeRead]);
  // Read once on acceptance, then again whenever the router gains a thread:
  // the child binding is created only after the custody owner saw delivery.
  React.useEffect(() => {
    readDelivery();
  }, [readDelivery, props.threadCount]);

  const pending = startAction.execution.status === 'pending';
  const accepted = status.kind === 'accepted';
  const locked = pending || accepted;
  const ready = groupId !== '' && subject.trim() !== '' && message.trim() !== '' && sessionId !== undefined;
  const audience = props.groups.find((group) => group.id === groupId);
  const sessionOptions = sessions.map((session) => ({ value: session.id, label: session.label }));
  const reading = deliveryRead.execution.status === 'pending';
  return (
    <Stack gap="medium" testID="channels-router-start-form">
      <ItemGroup
        title={t('plugins.channels.page.routerStart', 'Start a conversation')}
        description={t('plugins.channels.page.routerStartDescription', 'Sends a new message to everyone in a group. Their replies come back to the session you choose.')}
      >
        <Item
          title={t('plugins.channels.page.routerStartAudience', 'To')}
          subtitle={audience === undefined || audience.principalIds.length === 0
            ? t('plugins.channels.page.routerStartAudienceEmpty', 'Nobody is in this group yet')
            : audience.principalIds.join(', ')}
          fieldAccessory
          accessoryOutsidePressable
          accessory={(
            <Form.Select
              testID="channels-router-start-audience"
              presentation="field"
              label={t('plugins.channels.page.routerStartAudience', 'To')}
              options={props.groups.map((group) => ({
                value: group.id,
                label: group.principalIds.length === 1
                  ? t('plugins.channels.page.routerStartAudienceOptionOne', '{group} (1 person)', { group: group.id })
                  : t('plugins.channels.page.routerStartAudienceOption', '{group} ({count} people)', {
                    group: group.id,
                    count: group.principalIds.length,
                  }),
              }))}
              value={groupId}
              disabled={locked}
              onChange={(value) => {
                const selected = readActionInputOptionValue(value);
                if (typeof selected === 'string') setGroupId(selected);
              }}
            />
          )}
        />
        <Item
          title={t('plugins.channels.page.routerStartSession', 'Replies go to')}
          subtitle={sessionPages.unavailable
            ? t('plugins.channels.page.routerStartSessionsFailed', 'Could not load your sessions')
            : !sessionPages.loaded
              ? t('plugins.channels.page.routerStartSessionsLoading', 'Loading your sessions…')
              : sessions.length === 0
                ? t('plugins.channels.page.routerStartNoSessions', 'Replies need a session to go to. Start one, then come back.')
                : t('plugins.channels.page.routerStartSessionDescription', 'This session answers when someone replies.')}
          fieldAccessory
          accessoryOutsidePressable
          accessory={sessionPages.unavailable ? (
            <Action.Refresh
              testID="channels-router-start-sessions-retry"
              title={t('plugins.channels.surface.retry', 'Retry')}
              onRefresh={() => { void sessionPages.retry(); }}
            />
          ) : (
            <Form.Select
              testID="channels-router-start-session"
              presentation="field"
              label={t('plugins.channels.page.routerStartSession', 'Replies go to')}
              options={sessionOptions}
              value={sessionId ?? ''}
              disabled={locked || sessions.length === 0}
              onChange={(value) => {
                const selected = readActionInputOptionValue(value);
                if (typeof selected === 'string') setSessionId(selected);
              }}
            />
          )}
        />
        {sessionPages.nextCursor === undefined || sessionPages.unavailable ? null : (
          <Item
            testID="channels-router-start-sessions-more"
            title={t('plugins.channels.surface.bindingCreateSessionLoadMore', 'Show more Sessions')}
            busy={sessionPages.loading}
            disabled={locked || sessionPages.loading}
            onPress={() => { void sessionPages.load(sessionPages.nextCursor); }}
          />
        )}
      </ItemGroup>
      {/* The message itself, as labelled rows on one sheet: the subject a
          person scans in their inbox, then the body beneath it. */}
      <ItemGroup testID="channels-router-start-message" surface="sheet">
        <Item
          title={t('plugins.channels.page.routerStartSubject', 'Subject')}
          accessoryBelow
          accessoryOutsidePressable
          accessory={(
            <Form.TextField
              testID="channels-router-start-subject"
              presentation="field"
              label={t('plugins.channels.page.routerStartSubject', 'Subject')}
              value={subject}
              disabled={locked}
              onChange={setSubject}
            />
          )}
        />
        <Item
          title={t('plugins.channels.page.routerStartMessage', 'Message')}
          accessoryBelow
          accessoryOutsidePressable
          accessory={(
            <Form.TextField
              testID="channels-router-start-message-body"
              presentation="field"
              label={t('plugins.channels.page.routerStartMessage', 'Message')}
              value={message}
              multiline
              disabled={locked}
              onChange={setMessage}
            />
          )}
        />
      </ItemGroup>
      <Stack gap="medium">
        <ConversationStartStatusLine status={status} reading={reading} onReread={readDelivery} t={t} />
        <Row gap="small">
          {accepted ? null : (
            <Button
              testID="channels-router-start-send"
              variant="primary"
              title={t('plugins.channels.page.routerStartSend', 'Send')}
              busy={pending}
              disabled={!ready || pending}
              onPress={() => {
                if (!ready || sessionId === undefined) return;
                setStatus({ kind: 'idle' });
                void startAction.execute({
                  routerBindingId: props.routerBindingId,
                  audienceGroupId: groupId,
                  subject: subject.trim(),
                  content: { text: message },
                  sessionId,
                }).then((settled) => {
                  if (settled.status === 'success') {
                    const result = ConversationStartResultV1Schema.safeParse(settled.result);
                    setStatus(result.success
                      ? { kind: 'accepted', custodyId: result.data.custodyId, readFailed: false }
                      : { kind: 'unknown' });
                    return;
                  }
                  setStatus(settled.status === 'outcomeUnknown' ? { kind: 'unknown' }
                    : { kind: 'failed', ...(settled.status === 'error' ? { message: settled.message } : {}) });
                }).catch(() => setStatus({ kind: 'failed' }));
              }}
            />
          )}
          <Button
            testID="channels-router-start-close"
            variant={accepted ? 'secondary' : 'plain'}
            title={accepted ? t('plugins.channels.page.done', 'Done') : t('plugins.channels.surface.cancel', 'Cancel')}
            disabled={pending}
            onPress={props.onClose}
          />
        </Row>
      </Stack>
    </Stack>
  );
}

/**
 * One line for where a started conversation stands. Acceptance is never
 * "sent": only the custody owner's `delivered` outcome is.
 */
function ConversationStartStatusLine(props: Readonly<{
  status: ConversationStartStatus;
  reading: boolean;
  onReread: () => void;
  t: Translate;
}>): React.ReactElement | null {
  const { status, t } = props;
  const reread = (
    <Action.Refresh
      testID="channels-router-start-status-refresh"
      title={t('plugins.channels.surface.refresh', 'Refresh')}
      onRefresh={props.onReread}
    />
  );
  if (status.kind === 'idle') return null;
  if (status.kind === 'failed') {
    return (
      <Banner
        testID="channels-router-start-status"
        tone="danger"
        title={t('plugins.channels.page.routerStartUnknown', 'It is not yet known whether the message was sent. Check the bot’s delivery attention before sending again.')}
        description={status.message}
      />
    );
  }
  if (status.kind === 'unknown') {
    return (
      <Banner
        testID="channels-router-start-status"
        tone="warning"
        title={t('plugins.channels.page.routerStartUnknown', 'It is not yet known whether the message was sent. Check the bot’s delivery attention before sending again.')}
      />
    );
  }
  if (status.outcome === 'delivered') {
    return (
      <Banner
        testID="channels-router-start-status"
        tone="neutral"
        title={t('plugins.channels.page.routerStartDelivered', 'Sent. Replies come back to the session you chose.')}
      />
    );
  }
  if (status.outcome === 'notDelivered') {
    return (
      <Banner
        testID="channels-router-start-status"
        tone="danger"
        title={t('plugins.channels.page.routerStartNotDelivered', 'The message could not be delivered')}
        description={t('plugins.channels.page.routerStartNotDeliveredDescription', 'Nothing reached the group. Check the bot, then start the conversation again.')}
      />
    );
  }
  if (status.outcome === 'unknown') {
    return (
      <Banner
        testID="channels-router-start-status"
        tone="warning"
        title={t('plugins.channels.page.routerStartOutcomeUnknown', 'It is not known whether the message arrived')}
        description={t('plugins.channels.page.routerStartOutcomeUnknownDescription', 'Happier will not send it again on its own. Decide what happened in the bot’s delivery attention.')}
      />
    );
  }
  return (
    <Banner
      testID="channels-router-start-status"
      tone="neutral"
      title={status.readFailed
        ? t('plugins.channels.page.routerStartQueuedUnread', 'Queued. Its delivery could not be checked just now.')
        : t('plugins.channels.page.routerStartQueued', 'Queued. It is sent as soon as the bot can reach the mailbox.')}
      action={props.reading ? undefined : reread}
    />
  );
}

/**
 * The identity a conversation's editor names itself with: the page's own mark and
 * address, so editing reads as a focused state of that page rather than a form below it.
 */
type ConversationEditIdentity = Readonly<{
  leading?: React.ReactElement;
  meta: NonNullable<React.ComponentProps<typeof PageHeader>['meta']>;
}>;

const ConversationEditIdentityContext = React.createContext<ConversationEditIdentity | null>(null);

/**
 * The editing state's page header: "Edit conversation" with the conversation's mark
 * and address, and the editor's one commit pair on the right, where page-level
 * actions go.
 */
function ConversationEditPageHeader(props: Readonly<{
  actions?: React.ReactElement;
  focusTarget?: PluginUiFocusTarget;
  t: Translate;
}>): React.ReactElement {
  const identity = React.useContext(ConversationEditIdentityContext);
  return (
    <PageHeader
      testID="channels-binding-edit-header"
      title={props.t('plugins.channels.page.editTitle', 'Edit conversation')}
      description={props.t(
        'plugins.channels.page.editDescription',
        'Who may write, where messages go and how they’re answered. Nothing changes until you review and save.',
      )}
      {...(identity?.leading === undefined ? {} : { leading: identity.leading })}
      {...(identity === null ? {} : { meta: identity.meta })}
      {...(props.focusTarget === undefined ? {} : { focusTarget: props.focusTarget })}
      {...(props.actions === undefined ? {} : { actions: props.actions })}
    />
  );
}

/**
 * One linked conversation (lab C1): identity, what it talks to, the one cause
 * that needs the reader, where its messages go, its settings as a summary with
 * Edit, its bot, and Pause / Unlink last. Every mutation here is the page's
 * own enablement and delete operation; editing is the incumbent draft → review
 * → save journey, never inline switches that would bypass review.
 */
function ConversationDetail(props: Readonly<{
  presentation: BindingPresentation;
  /** Thread bindings this router created; empty for every other target. */
  threadChildren?: readonly BindingPresentation[];
  execution: PluginActionExecution;
  deleteOperation?: BindingDeleteOperation;
  activeBindingId: string | undefined;
  activeDeletedBindingId: string | undefined;
  outcomeUnknownBindingId: string | undefined;
  outcomeUnknownDeletedBindingId: string | undefined;
  enablementFailure?: BindingEnablementFailure;
  onSetEnabled: (binding: ChannelsBinding, enabled: boolean) => Promise<void>;
  onDelete?: (binding: ChannelsBinding) => Promise<void>;
  onEdit?: (binding: ChannelsBinding, focusTarget: PluginUiFocusTarget, intent?: 'target') => void;
  editContent?: React.ReactElement;
  onUnknownOutcomeRefresh: () => void;
  onUnknownDeleteOutcomeRefresh: () => void;
  connectionTest?: Readonly<{ resource: ResourcePresentation; onRefresh: () => void }>;
  /** The link journey just made this conversation: once it is on, the page ends on its first message. */
  justLinked?: boolean;
  t: Translate;
}>): React.ReactElement {
  const { locale } = useSurfaceContext();
  const { binding, connection } = props.presentation;
  const t = props.t;
  const navigation = useChannelsPageNavigation();
  const providerPluginId = connection?.providerPluginId;
  const providerDisplayName = useConversationProviderDisplayName(providerPluginId)
    ?? t('plugins.channels.surface.providerFallback', 'Integration provider');
  const editFocusTarget = usePluginUiFocusTarget();
  const enablementFailure = props.enablementFailure?.bindingId === binding.bindingId
    ? props.enablementFailure
    : undefined;
  const enablementOutcomeUnknown = props.execution.status === 'outcomeUnknown';
  const deleteExecution = props.deleteOperation?.execution;
  const deleteOutcomeUnknown = deleteExecution?.status === 'outcomeUnknown';
  const enablementBusy = props.execution.status === 'pending' && props.activeBindingId === binding.bindingId;
  const deleteBusy = deleteExecution?.status === 'pending' && props.activeDeletedBindingId === binding.bindingId;
  const mutationLocked = props.execution.status === 'pending'
    || enablementOutcomeUnknown
    || deleteExecution?.status === 'pending'
    || deleteOutcomeUnknown;
  const deleting = binding.deletionState !== 'none';
  const enablementUnavailable = deleting || mutationLocked;
  const deleteUnavailable = deleting || mutationLocked;
  const needsUnknownEnablementRefresh = enablementOutcomeUnknown
    && props.outcomeUnknownBindingId === binding.bindingId;
  const needsUnknownDeleteRefresh = deleteOutcomeUnknown
    && props.outcomeUnknownDeletedBindingId === binding.bindingId;
  const botStatus = connection === undefined ? undefined : connectionStatus(connection, t);
  const botNeedsYou = botStatus !== undefined && channelsStatusNeedsYou(botStatus.tone);
  const approvalSummary = bindingApprovalSummary(binding, t);
  const unknownEnablementDescription = t(
    'plugins.channels.surface.bindingSaveUnknownDescription',
    'It may have worked. Reload and look before you try again.',
  );
  const unknownDeleteDescription = t(
    'plugins.channels.surface.bindingDeleteUnknownDescription',
    'It may have worked. Reload and look before you try again.',
  );
  const editing = props.editContent !== undefined;
  const isRouter = binding.target.kind === 'threadRouter';
  // One exact read serves a router (its routes and groups) and a thread a
  // router started (the people on it, whom its header names).
  const isThread = binding.parentBindingId !== undefined;
  const bindingDetail = useBindingDetail(isRouter || isThread ? binding.bindingId : null, binding.revision);
  const routerDetail = routerDetailOf(bindingDetail);
  const threadPeople = isThread && bindingDetail.kind === 'ready' ? bindingDetail.binding.allowedPrincipalIds : [];
  const routerGroupIds = routerDetail.kind === 'ready' ? routerDetail.target.principalGroups.map((group) => group.id) : [];
  const audienceMeta = isRouter
    ? routerGroupIds.length === 0
      ? undefined
      : t('plugins.channels.page.routerAudience', 'Senders in {groups}', { groups: formatNameList(routerGroupIds, { locale, type: 'conjunction' }) })
    : threadPeople.length === 1
    ? t('plugins.channels.page.threadFrom', 'From {sender}', { sender: threadPeople[0]! })
    : threadPeople.length > 1
      ? t('plugins.channels.page.threadWith', 'With {sender} and {count} more', { sender: threadPeople[0]!, count: threadPeople.length - 1 })
      : binding.endpoint.audience === 'direct'
        ? t('plugins.channels.page.onlyYou', 'Only you')
        : t('plugins.channels.page.sharedConversation', 'Shared conversation');
  // The one cause that needs the reader. A router's threads run long, so its
  // cause leads the page instead of waiting below every thread.
  const attentionBanner = deleting ? (
        <Banner
          testID={`channels-binding-deleting-${binding.bindingId}`}
          tone="warning"
          title={t('plugins.channels.surface.deleteFinalizing', 'Being deleted')}
          description={t('plugins.channels.page.deletingDescription', 'This conversation is being unlinked. The bot stays connected.')}
        />
      ) : botNeedsYou && botStatus !== undefined ? (
        <Banner
          testID={`channels-binding-bot-attention-${binding.bindingId}`}
          tone="warning"
          title={botStatus.label}
          description={t(
            'plugins.channels.page.botAttentionDescription',
            'This is about the bot, so it affects every conversation it serves. Fix it in the bot’s settings.',
          )}
          action={(
            <Button
              variant="secondary"
              title={t('plugins.channels.page.manageBot', 'Manage bot')}
              onPress={() => navigation.openSettings(binding.connectionId)}
            />
          )}
        />
      ) : !binding.enabled ? (
        <Banner
          testID={`channels-binding-paused-${binding.bindingId}`}
          tone="neutral"
          title={t('plugins.channels.column.paused', 'Paused')}
          description={t(
            'plugins.channels.page.pausedDescription',
            'Nothing comes in and nothing is sent back. A newly linked conversation starts paused: check who can talk to it and what it sends back, then turn it on.',
          )}
          action={(
            <Button
              testID={`channels-binding-turn-on-${binding.bindingId}`}
              variant="primary"
              title={t('plugins.channels.page.turnOn', 'Turn on')}
              busy={enablementBusy}
              disabled={enablementUnavailable}
              onPress={() => { void props.onSetEnabled(binding, true); }}
            />
          )}
        />
      ) : props.justLinked === true ? (
        // The journey's last step sits where "Turn on" stood: say where to
        // write and let the person finish. Where it arrives is the note below.
        <Banner
          testID={`channels-binding-first-message-${binding.bindingId}`}
          tone="neutral"
          title={t('plugins.channels.page.firstMessageTitle', 'Send a first message')}
          description={firstMessageInstruction(binding, connection, t)}
          action={(
            <Button
              testID={`channels-binding-first-message-done-${binding.bindingId}`}
              variant="secondary"
              title={t('plugins.channels.page.firstMessageDone', 'Done')}
              onPress={() => navigation.showConversation(binding.bindingId)}
            />
          )}
        />
      ) : null;

  const brandMark = providerPluginId === undefined ? undefined : (
    <BrandMark
      pluginId={providerPluginId}
      size="medium"
      externallyLabelled
      testID={`channels-provider-brand-binding-${binding.bindingId}`}
    />
  );
  const endpointLabel = bindingEndpointLabel(binding, t);
  const editIdentity: ConversationEditIdentity = {
    ...(brandMark === undefined ? {} : { leading: brandMark }),
    meta: [
      { key: 'conversation', text: endpointLabel },
      ...(providerPluginId === undefined ? [] : [{ key: 'provider', text: providerDisplayName }]),
    ],
  };

  // Editing is its own focused state of the page: the editor replaces the overview,
  // the bot and the stop operations, under its own header with one commit pair.
  if (editing) {
    return (
      <Stack gap="large" testID={`channels-binding-${binding.bindingId}`}>
        <ConversationEditIdentityContext.Provider value={editIdentity}>
          {props.editContent}
        </ConversationEditIdentityContext.Provider>
      </Stack>
    );
  }

  return (
    <Stack gap="large" testID={`channels-binding-${binding.bindingId}`}>
      <PageHeader
        title={endpointLabel}
        leading={brandMark}
        meta={[
          ...(providerPluginId === undefined ? [] : [{ key: 'provider', text: providerDisplayName }]),
          // A mailbox bot is named by the address the title already shows: say it once.
          ...(connection === undefined || connectionLabel(connection) === bindingEndpointLabel(binding, t)
            ? []
            : [{ key: 'bot', text: connectionLabel(connection) }]),
          ...(audienceMeta === undefined ? [] : [{ key: 'audience', text: audienceMeta }]),
        ]}
      />

      {connection?.attention.historyGap != null && props.connectionTest !== undefined ? (
        <ConnectionHistoryGapNotice connection={connection}
          resource={props.connectionTest.resource} onRefresh={props.connectionTest.onRefresh} t={t} />
      ) : null}

      {isRouter && attentionBanner !== null ? <ContentInset>{attentionBanner}</ContentInset> : null}

      {isRouter ? (
        <RouterThreadsSection
          binding={binding}
          detail={routerDetail}
          threadChildren={props.threadChildren ?? []}
          mutationLocked={mutationLocked || deleting}
          onOpenThread={navigation.openConversation}
          t={t}
        />
      ) : <ConversationTargetSection
        binding={binding}
        mutationLocked={mutationLocked || deleting}
        {...(props.onEdit === undefined || deleting ? {} : {
          onLinkAnother: () => props.onEdit?.(binding, editFocusTarget, 'target'),
        })}
        {...(navigation.openSession === undefined ? {} : { openSession: navigation.openSession })}
        t={t}
      />}

      {isRouter || attentionBanner === null ? null : <ContentInset>{attentionBanner}</ContentInset>}

      {/* A router's routes and threads already say where its mail goes. */}
      {isRouter ? null : (
        <ContentInset><Row gap="small" align="center">
          <Icon name="conversations" size="small" tone="muted" />
          <Text testID="channels-page-note" tone="secondary" value={conversationNote(binding, t)} />
        </Row></ContentInset>
      )}

      <ItemGroup
        testID="channels-page-conversation"
        title={t('plugins.channels.page.conversation', 'Conversation')}
        action={props.onEdit === undefined || deleting ? undefined : (
          <Button
            testID={`channels-binding-edit-${binding.bindingId}`}
            variant="plain"
            title={t('plugins.channels.page.edit', 'Edit')}
            accessibilityLabel={t('plugins.channels.surface.bindingEdit', 'Edit conversation')}
            focusTarget={editFocusTarget}
            disabled={mutationLocked}
            onPress={() => props.onEdit?.(binding, editFocusTarget)}
          />
        )}
      >
        <Item title={t('plugins.channels.page.listensTo', 'Listens to')} detail={bindingInputModeLabel(binding.inputMode, t)} />
        {/* Each thread a router starts replies through its own policy. */}
        {isRouter ? null : (
          <Item title={t('plugins.channels.page.sendsBack', 'Sends back')} detail={bindingDeliveryModeLabel(binding.deliveryMode, t)} />
        )}
        {approvalSummary === undefined ? null : (
          <Item title={t('plugins.channels.page.approvals', 'Approvals from this conversation')} detail={approvalSummary} />
        )}
      </ItemGroup>

      <ConversationBotSection
        {...(connection === undefined ? {} : { connection })}
        attentionShownAbove={!deleting && botNeedsYou}
        {...(props.connectionTest === undefined ? {} : { connectionTest: props.connectionTest })}
        onManage={() => navigation.openSettings(binding.connectionId)}
        t={t}
      />

      <ItemGroup
        testID="channels-page-stop"
        title={binding.enabled
          ? t('plugins.channels.page.pauseOrUnlink', 'Pause or unlink')
          : t('plugins.channels.page.unlinkSection', 'Unlink')}
      >
        {binding.enabled ? (
          <Item
            title={t('plugins.channels.page.pause', 'Pause')}
            subtitle={t('plugins.channels.page.pauseDescription', 'Stop taking messages in and sending replies. Nothing is deleted.')}
            accessoryOutsidePressable
            accessory={(
              <Button
                testID={`channels-binding-pause-${binding.bindingId}`}
                variant="secondary"
                title={enablementBusy ? t('plugins.channels.surface.saving', 'Saving…') : t('plugins.channels.page.pause', 'Pause')}
                busy={enablementBusy}
                disabled={enablementUnavailable}
                onPress={() => { void props.onSetEnabled(binding, false); }}
              />
            )}
          />
        ) : null}
        {props.onDelete === undefined ? null : (
          <Item
            title={t('plugins.channels.page.unlink', 'Unlink')}
            tone="danger"
            subtitle={binding.target.kind === 'threadRouter'
              ? t('plugins.channels.page.unlinkRouterDescription', 'New threads stop starting sessions. Sessions already started keep their own threads. The bot stays connected.')
              : binding.target.kind === 'automation'
                ? t('plugins.channels.page.unlinkAutomationDescription', 'The workflow stops hearing from this conversation. The bot stays connected.')
                : t('plugins.channels.page.unlinkSessionDescription', 'The session stops hearing from this conversation. The bot stays connected.')}
            accessoryOutsidePressable
            accessory={(
              <Button
                testID={`channels-binding-delete-${binding.bindingId}`}
                variant="secondary"
                title={deleteBusy
                  ? t('plugins.channels.page.unlinking', 'Unlinking…')
                  : t('plugins.channels.page.unlinkAction', 'Unlink…')}
                busy={deleteBusy}
                disabled={deleteUnavailable}
                onPress={() => { void props.onDelete?.(binding); }}
              />
            )}
          />
        )}
      </ItemGroup>

      {needsUnknownEnablementRefresh ? (
        <Banner
          testID={`channels-binding-outcome-unknown-${binding.bindingId}`}
          tone="warning"
          title={t('plugins.channels.surface.bindingSaveUnknownTitle', 'Happier couldn’t confirm the change')}
          description={unknownEnablementDescription}
          action={(
            <Action.Refresh
              testID={`channels-binding-outcome-unknown-reconcile-${binding.bindingId}`}
              title={t('plugins.channels.surface.refresh', 'Refresh')}
              onRefresh={props.onUnknownOutcomeRefresh}
            />
          )}
        />
      ) : null}
      {needsUnknownDeleteRefresh ? (
        <Banner
          testID={`channels-binding-delete-outcome-unknown-${binding.bindingId}`}
          tone="warning"
          title={t('plugins.channels.surface.bindingDeleteUnknownTitle', 'Happier couldn’t confirm the removal')}
          description={unknownDeleteDescription}
          action={(
            <Action.Refresh
              testID={`channels-binding-delete-outcome-unknown-reconcile-${binding.bindingId}`}
              title={t('plugins.channels.surface.refresh', 'Refresh')}
              onRefresh={props.onUnknownDeleteOutcomeRefresh}
            />
          )}
        />
      ) : null}
      {enablementFailure === undefined ? null : (
        <BindingEnablementFailureNotice
          failure={enablementFailure}
          t={t}
          testID={`channels-binding-enable-error-${binding.bindingId}`}
        />
      )}
      {props.activeDeletedBindingId === binding.bindingId && deleteExecution?.status === 'error'
        && !isPluginActionConfirmationDeclined(deleteExecution) ? (
        <Banner
          testID={`channels-binding-delete-error-${binding.bindingId}`}
          tone="danger"
          title={t('plugins.channels.page.unlinkFailedTitle', 'Could not unlink this conversation')}
          description={t(
            'plugins.channels.surface.bindingDeleteFailedDescription',
            'Reload the conversations, then try again.',
          )}
          action={(
            <Action.Refresh
              title={t('plugins.channels.surface.refresh', 'Refresh')}
              onRefresh={props.onUnknownDeleteOutcomeRefresh}
            />
          )}
        />
      ) : null}
    </Stack>
  );
}

/** The conversation's bot: its state in words, Test, and the way to its settings. */
function ConversationBotSection(props: Readonly<{
  connection?: ChannelsConnection;
  connectionTest?: Readonly<{ resource: ResourcePresentation; onRefresh: () => void }>;
  /** The page's banner already says what the bot needs; the row then states facts only. */
  attentionShownAbove: boolean;
  onManage: () => void;
  t: Translate;
}>): React.ReactElement {
  return props.connection !== undefined && props.connectionTest !== undefined ? (
    <TestableConversationBotSection
      connection={props.connection}
      connectionTest={props.connectionTest}
      attentionShownAbove={props.attentionShownAbove}
      onManage={props.onManage}
      t={props.t}
    />
  ) : (
    <ConversationBotGroup {...props} />
  );
}

function TestableConversationBotSection(props: Readonly<{
  connection: ChannelsConnection;
  connectionTest: Readonly<{ resource: ResourcePresentation; onRefresh: () => void }>;
  attentionShownAbove: boolean;
  onManage: () => void;
  t: Translate;
}>): React.ReactElement {
  const retest = useConnectionRetest({
    connection: props.connection,
    resource: props.connectionTest.resource,
    onRefresh: props.connectionTest.onRefresh,
    t: props.t,
  });
  return (
    <>
      <ConversationBotGroup
        connection={props.connection}
        attentionShownAbove={props.attentionShownAbove}
        onManage={props.onManage}
        t={props.t}
        {...(retest.retestable ? {
          test: (
            <Button
              testID="channels-page-bot-test"
              variant="secondary"
              title={retest.busy
                ? props.t('plugins.channels.surface.connectionRetesting', 'Testing connection…')
                : props.t('plugins.channels.page.test', 'Test')}
              accessibilityLabel={props.t('plugins.channels.surface.connectionRetest', 'Test connection')}
              busy={retest.busy}
              disabled={retest.busy || retest.outcomeUnknown}
              onPress={retest.retest}
            />
          ),
        } : {})}
      />
      {retest.retestable ? retest.feedback : null}
    </>
  );
}

function ConversationBotGroup(props: Readonly<{
  connection?: ChannelsConnection;
  attentionShownAbove: boolean;
  test?: React.ReactElement;
  onManage: () => void;
  t: Translate;
}>): React.ReactElement {
  const { connection, t } = props;
  const status = connection === undefined ? undefined : connectionStatus(connection, t);
  const needsYou = status !== undefined && channelsStatusNeedsYou(status.tone);
  // The page's banner is the one place a bot problem speaks, with its next action. While it shows,
  // this row states facts only: which bot, and where it is assigned.
  const factsOnly = needsYou && props.attentionShownAbove;
  return (
    <ItemGroup testID="channels-page-bot" title={t('plugins.channels.page.bot', 'Bot')}>
      <Item
        title={connection === undefined
          ? t('plugins.channels.surface.bindingConnectionUnavailable', 'Connection details are unavailable')
          : connectionLabel(connection)}
        {...(connection === undefined || status === undefined ? {} : {
          subtitle: factsOnly
            ? t('plugins.channels.surface.machinePlacementPausedAssigned', 'Assigned to your selected machine')
            : `${status.label} · ${connectionMachinePlacementLabel(connection, t)}`,
        })}
        {...(needsYou && !factsOnly && status !== undefined ? { tone: status.tone } : {})}
        {...(connection === undefined ? {} : {
          icon: <BrandMark pluginId={connection.providerPluginId} size="small" externallyLabelled />,
        })}
        {...(props.test === undefined ? {} : { accessory: props.test, accessoryOutsidePressable: true })}
      />
      <Item
        testID="channels-page-manage-bot"
        title={t('plugins.channels.page.manageBot', 'Manage bot')}
        subtitle={t('plugins.channels.page.manageBotDescription', 'Credential, machine, transfer and delete, in Settings.')}
        showChevron
        onPress={props.onManage}
      />
    </ItemGroup>
  );
}

/**
 * The page with nothing linked yet: no bot at all (lab E1), or a bot and no
 * conversation (lab E2). Each says what Channels is for and offers the one
 * next step.
 */
/** "sales, questions and brief" or "Telegram, Discord or Email" in the surface's locale, not the host process's. */
function formatNameList(names: readonly string[], options: Readonly<{ locale: string; type: 'conjunction' | 'disjunction' }>): string {
  try {
    return new Intl.ListFormat(options.locale, { type: options.type, style: 'long' }).format(names);
  } catch {
    return names.join(', ');
  }
}

/**
 * The names of the conversation providers installed for this surface, so
 * invitations never name a fixed list and a new provider (email) is never left out.
 */
function useInstalledProviderNames(): readonly string[] {
  const surface = useSurfaceContext();
  const resolveProviderName = useConversationProviderDisplayNameResolver();
  return React.useMemo(() => {
    const contributions = surface.targetedContributions;
    const operations = contributions === undefined
      ? []
      : currentProviderSetupOperations(contributions, contributions.target.pluginId);
    const names = [...new Set(operations.map((operation) => operation.contributor.pluginId))]
      .map((pluginId) => resolveProviderName(pluginId))
      .filter((name): name is string => typeof name === 'string' && name.trim() !== '');
    return [...new Set(names)];
  }, [resolveProviderName, surface.targetedContributions]);
}

function describeChannelsLinking(t: Translate): string {
  return t(
    'plugins.channels.page.noBotsLinkDescription',
    'Link a chat, a mailbox, a channel or an issue to a session. People there can ask the agent for help and get its replies, without installing Happier. The computer you choose for Channels has to be on.',
  );
}

function ConversationsEmptyState(props: Readonly<{
  connections: readonly ChannelsConnection[];
  /** The settled refusal (no Machine yet): the state offers the mount's recovery in its primary's place. */
  resourceError?: PluginUiResourceSnapshot['error'];
  onConnectBot: () => void;
  onLink: () => void;
  t: Translate;
}>): React.ReactElement {
  const { locale, page } = useSurfaceContext();
  const columnVisible = page?.columnVisible === true;
  const { t } = props;
  const providerNames = useInstalledProviderNames();
  const bots = props.connections.filter((connection) => connection.deletionState === 'none');
  if (bots.length === 0) {
    return (
      <EmptyState
        testID="channels-page-no-bots"
        layout="page"
        scene="connectAccount"
        title={providerNames.length === 0
          ? t('plugins.channels.page.noBotsTitleGeneric', 'Talk to your sessions from the apps your team already uses')
          : t('plugins.channels.page.noBotsTitleProviders', 'Talk to your sessions from {providers}', {
            providers: formatNameList(providerNames, { locale, type: 'disjunction' }),
          })}
        description={describeChannelsLinking(t)}
        resourceError={props.resourceError}
        action={(
          <Button
            testID="channels-page-connect-bot"
            variant="primary"
            title={t('plugins.channels.surface.providerSetupTitle', 'Connect an app')}
            onPress={props.onConnectBot}
          />
        )}
      />
    );
  }
  return (
    <EmptyState
      testID="channels-page-no-conversations"
      layout="page"
      scene="connectAccount"
      title={t('plugins.channels.page.noConversationsTitle', 'Link a conversation to a session')}
      description={bots.length === 1
        ? t('plugins.channels.page.noConversationsOneBot', '{bot} is connected. Choose a chat and the session it should talk to.', {
          bot: connectionLabel(bots[0]!),
        })
        : t('plugins.channels.page.noConversationsDescription', 'Your bots are connected. Choose a chat and the session it should talk to.')}
      resourceError={props.resourceError}
      action={(
        <Button
          testID="channels-page-link"
          variant="primary"
          title={t('plugins.channels.column.link', 'Link a conversation')}
          onPress={props.onLink}
        />
      )}
      {...(columnVisible ? {
        secondaryAction: (
          <Button
            testID="channels-page-bots"
            variant="plain"
            title={t('plugins.channels.column.botsAndConnections', 'Bots & connections')}
            onPress={props.onConnectBot}
          />
        ),
      } : {})}
    />
  );
}

/**
 * The empty page. Without the column (phones), its "Bots & connections" footer stands under the state, in every
 * state: a missing computer never hides the way back to the bots.
 */
function ConversationsEmptyPage(props: React.ComponentProps<typeof ConversationsEmptyState>): React.ReactElement {
  const columnVisible = useSurfaceContext().page?.columnVisible === true;
  return columnVisible ? <ConversationsEmptyState {...props} /> : (
    <Stack gap="large">
      <ConversationsEmptyState {...props} />
      <BotsAndConnectionsRow onPress={props.onConnectBot} t={props.t} />
    </Stack>
  );
}

function BotsAndConnectionsRow(props: Readonly<{ onPress: () => void; t: Translate }>): React.ReactElement {
  return (
    <ItemGroup>
      <Item
        testID="channels-page-bots"
        title={props.t('plugins.channels.column.botsAndConnections', 'Bots & connections')}
        icon={<Icon name="settings" />}
        onPress={props.onPress}
      />
    </ItemGroup>
  );
}

/**
 * The page's own list of conversations — what a phone shows at the page root,
 * where no column stands beside the page. It reads the same index the column
 * reads.
 */
const conversationIndexPageLayout = {
  sectionSheets: { gap: 'large' },
} as const;

function conversationIndexRowKey(row: ChannelsConversationIndexRow): string {
  return row.binding.bindingId;
}

function ConversationsIndexPage(props: Readonly<{
  presentations: readonly BindingPresentation[];
  connections: readonly ChannelsConnection[];
  onOpen: (bindingId: string) => void;
  onOpenSettings: () => void;
  operation: BindingEnablementOperation;
  deleteOperation?: BindingDeleteOperation;
  resource: ResourcePresentation;
  onRefresh: () => void;
  t: Translate;
}>): React.ReactElement {
  const { onOpen, t } = props;
  const selection = useListMultiSelectionController({ scopeKey: 'channels-conversations', rows: 'collection' });
  const resolveProviderName = useConversationProviderDisplayNameResolver();
  const providerName = React.useCallback(
    (providerPluginId: string) => resolveProviderName(providerPluginId)
      ?? t('plugins.channels.surface.providerFallback', 'Integration provider'),
    [resolveProviderName, t],
  );
  const bindings = React.useMemo(
    () => props.presentations.map((presentation) => presentation.binding),
    [props.presentations],
  );
  const { locale } = useSurfaceContext();
  const sections = React.useMemo(() => buildChannelsConversationIndex({
    bindings,
    connections: props.connections,
    providerName,
    t,
  }).map((group): ListSectionData<ChannelsConversationIndexRow> => ({
    key: group.key,
    title: group.connection !== undefined
      ? connectionLabel(group.connection)
      : group.providerPluginId !== undefined
        ? providerName(group.providerPluginId)
        : t('plugins.channels.column.otherGroup', 'Other conversations'),
    ...(group.botAttention === undefined ? {} : { description: group.botAttention.label }),
    data: group.rows,
  })), [bindings, props.connections, providerName, t]);
  const renderRow = React.useCallback((row: ChannelsConversationIndexRow) => (
    <ConversationIndexPageRow row={row} locale={locale} t={t} onOpen={onOpen} />
  ), [locale, onOpen, t]);
  return (
    <Stack gap="large" testID="channels-page-index">
      <MountedConversationSessionsProvider>
        <List sections={sections} keyForItem={conversationIndexRowKey} pageLayout={conversationIndexPageLayout} renderItem={renderRow}
          accessibilityLabel={t('plugins.channels.session.title', 'External conversations')} accessibilityPattern="grid"
          selection={{ multiple: { store: selection, isItemSelectable: row => row.binding.deletionState === 'none' } }}
          footer={<BindingSelectionActions bindings={bindings} setEnabled={props.operation.execute}
            {...(props.deleteOperation === undefined ? {} : { unlink: props.deleteOperation.execute })}
            resource={props.resource} onRefresh={props.onRefresh}
            onReconciled={() => { props.operation.reset(); props.deleteOperation?.reset(); }} />}
        />
      </MountedConversationSessionsProvider>
      {/* Without the column (phones), its "Bots & connections" footer lives at the end of the list. */}
      <BotsAndConnectionsRow onPress={props.onOpenSettings} t={t} />
    </Stack>
  );
}

function ConversationIndexPageRow({ row, locale, t, onOpen, showDivider }: Readonly<{
  row: ChannelsConversationIndexRow;
  locale: string;
  t: Translate;
  onOpen: (bindingId: string) => void;
  showDivider?: boolean;
}>): React.ReactElement {
  const { binding } = row;
  const sessionId = binding.target.kind === 'session' ? binding.target.sessionId : undefined;
  const session = useMountedConversationSessionState(sessionId);
  const line = conversationIndexRowLine({ ...row, session }, locale, t);
  return (
    <Item
      testID={`channels-page-row-${binding.bindingId}`}
      title={row.title}
      titleNumberOfLines={1}
      subtitle={line.subtitle}
      subtitleNumberOfLines={1}
      {...(line.detail === undefined ? {} : { detail: line.detail })}
      {...(line.detailTone === undefined ? {} : { detailTone: line.detailTone })}
      accessibilityLabel={line.accessibilityLabel}
      {...(row.connection === undefined ? {} : {
        icon: <BrandMark pluginId={row.connection.providerPluginId} size="small" externallyLabelled />,
      })}
      showDivider={showDivider}
      onPress={() => onOpen(binding.bindingId)}
    />
  );
}

/**
 * A conversation row's second line and trailing column. The second line is the
 * Session's latest shareable reply when the host read one (or its explicit empty
 * and hidden answers), otherwise what the conversation talks to. The trailing
 * column speaks one fact: a paused or deleting binding, else Work that needs the
 * reader, else the reply's own time, in the accent tone while it is unread.
 * Opening the page never marks anything read.
 */
function conversationIndexRowLine(
  row: ChannelsConversationIndexRow,
  locale: string,
  t: Translate,
): Readonly<{ subtitle: string; detail?: string; detailTone?: 'attention' | 'danger' | 'accent'; accessibilityLabel: string }> {
  const activity = channelsConversationActivity(row.session);
  const preview = activity?.preview;
  const subtitle = preview?.kind === 'ready'
    ? preview.text
    : preview?.kind === 'empty'
      ? t('plugins.channels.page.activityEmpty', 'No replies yet')
      : preview?.kind === 'hidden'
        ? t('plugins.channels.page.activityHidden', 'Preview hidden')
        : bindingTargetKindLabel(row.binding.target.kind, t);
  const status = conversationRowTrailing({
    paused: row.status?.kind === 'paused',
    deleting: row.status?.kind === 'deleting',
    activity,
    locale,
    t,
  });
  const accessibilityLabel = [
    row.title,
    subtitle,
    ...(activity?.unread === true ? [t('plugins.channels.page.activityUnread', 'Unread')] : []),
    ...(status.detail === undefined ? [] : [status.detail]),
  ].join(', ');
  return { subtitle, ...status, accessibilityLabel };
}

/**
 * The one fact a conversation row's trailing column speaks, for the page index and a router's thread
 * rows alike: a paused or deleting binding, else Work that needs the reader, else the latest reply's
 * own time, in the accent tone while it is unread.
 */
function conversationRowTrailing(input: Readonly<{
  paused: boolean;
  deleting: boolean;
  activity: ChannelsConversationActivity | undefined;
  locale: string;
  t: Translate;
}>): Readonly<{ detail?: string; detailTone?: 'attention' | 'danger' | 'accent' }> {
  const { activity, t } = input;
  if (input.deleting) return { detail: t('plugins.channels.surface.deleteFinalizing', 'Being deleted') };
  if (input.paused) return { detail: t('plugins.channels.column.paused', 'Paused') };
  if (activity?.work !== undefined) {
    return { detail: activity.work.word, ...(activity.work.tone === 'neutral' ? {} : { detailTone: activity.work.tone }) };
  }
  const preview = activity?.preview;
  if (preview?.kind !== 'ready') return {};
  return {
    detail: formatConversationTime(preview.createdAt, input.locale),
    ...(activity?.unread === true ? { detailTone: 'accent' as const } : {}),
  };
}

function bindingPresentationKey(presentation: BindingPresentation): string {
  return presentation.binding.bindingId;
}

type BindingCreateResolveResult = ReturnType<typeof ConversationBindingResolveResultV1Schema.parse>;
type BindingCreateEndpointCandidate = Extract<
  BindingCreateResolveResult,
  Readonly<{ kind: 'endpointCandidates' }>
>['candidates'][number];
type BindingCreatePrincipalCandidate = Extract<
  BindingCreateResolveResult,
  Readonly<{ kind: 'principalCandidates' }>
>['candidates'][number];
type BindingCreateEndpointSelection = Extract<
  ReturnType<typeof ConversationBindingResolveInputV1Schema.parse>,
  Readonly<{ kind: 'principal' }>
>['endpointSelection'];
type BindingCreatePrincipalSelection = ReturnType<
  typeof ConversationBindingCreateInputV1Schema.parse
>['principalSelection'];
/**
 * Nonsecret Automation execution consequences projected by the canonical
 * `automation.conversation.targets.list` owner. Parsed at this boundary like
 * every other Action result the surface consumes; the Automation owner remains
 * the only authority over these facts.
 */
type BindingCreateStage = 'closed' | 'endpoint' | 'principal' | 'target' | 'policies' | 'review';
type BindingCreateTarget =
  | Readonly<{ kind: 'session'; sessionId: string; label: string }>
  | Readonly<{ kind: 'discussion'; discussionId: string; label: string }>
  | Readonly<{ kind: 'threadRouter'; label: string }>
  | Readonly<{
    kind: 'automation';
    automationId: string;
    label: string;
    execution: BindingCreateAutomationExecution;
  }>;
type BindingCreatePairingContext = Readonly<{
  generationId: string;
  challengeId: string;
  expiresAt: number;
  webhookPairing?: WebhookPairing;
}>;
type BindingCreateProofThread = Readonly<{
  selection: BindingCreateEndpointSelection;
  candidate: BindingCreateEndpointCandidate;
}>;
type BindingCreatePairingRequest = Readonly<{
  connectionId: string;
  expectedConnectionRevision: number;
  pairingRequestId: string;
}>;
type BindingCreateFeedback =
  | 'resolverUnavailable'
  | 'resolverStale'
  | 'resolverNotReady'
  | 'resolverRefused'
  | ResolverNothingFound
  | 'sessionUnavailable'
  | 'automationUnavailable'
  | 'newSessionUnavailable'
  | BindingTargetVerificationFeedback
  | 'createUnavailable'
  | 'pairingUnavailable'
  | 'pairingRouterBootstrapInvalid'
  | 'pairingProofMismatch'
  | 'pairingProofUnavailable'
  | 'created';

/** What a provider's not-ready resolver answer means for the person searching. */
type ResolverRefusal = Readonly<{ reason: ConversationProviderFailureV1['reason']; diagnostic?: string }>;

/**
 * Only an unreachable or rate-limited provider is worth waiting for. Every other not-ready reason is the
 * provider refusing this search (an address it can't look up, a setup it rejects), so the page says why,
 * in the provider's own words when it gave them, instead of asking the person to wait.
 */
function resolverRefusalOf(failure: ConversationProviderFailureV1): ResolverRefusal | undefined {
  if (failure.reason === 'network' || failure.reason === 'rateLimited') return undefined;
  return failure.diagnostic === undefined
    ? { reason: failure.reason }
    : { reason: failure.reason, diagnostic: failure.diagnostic };
}

type ResolverNothingFound = 'endpointNotFound' | 'principalNotFound';

/** What a search can find, said under its field from the start: not every app looks up names. */
function resolverQueryHint(kind: 'endpoint' | 'principal', t: Translate): string {
  return kind === 'endpoint'
    ? t('plugins.channels.surface.bindingCreateEndpointHint',
      'Some apps find a conversation only by its ID, and the bot must already be in it.')
    : t('plugins.channels.surface.bindingCreatePrincipalHint',
      'Some apps find a person only by their ID, which you copy from their profile there.');
}

/** Narrower than this, the search button takes its own line: an ID of 19 digits stays readable while it is typed. */
const RESOLVER_QUERY_FIELD_MIN_WIDTH_PX = 240;

/** The search for a conversation or a person, the same in the link steps and in the editor. */
function ResolverQueryField(props: Readonly<{
  kind: 'endpoint' | 'principal';
  testID?: string;
  query: string;
  onChange: (query: string) => void;
  onSearch: () => unknown;
  description?: string;
  busy: boolean;
  disabled: boolean;
  t: Translate;
}>): React.ReactElement {
  const empty = props.query.trim() === '';
  const field = (
    <Stack gap="small">
      <Row gap="small" align="flex-end" wrap>
        <Stack grow style={{ minWidth: RESOLVER_QUERY_FIELD_MIN_WIDTH_PX }}>
          <Form.TextField
            {...(props.testID === undefined ? {} : { testID: props.testID })}
            label={props.kind === 'endpoint'
              ? props.t('plugins.channels.surface.bindingCreateEndpointQuery', 'Name, address or ID')
              : props.t('plugins.channels.surface.bindingCreatePrincipalQuery', 'Person’s name or ID')}
            value={props.query}
            onChange={props.onChange}
            onSubmitEditing={() => { if (!empty) void props.onSearch(); }}
            disabled={props.disabled}
          />
        </Stack>
        <Button
          title={props.kind === 'endpoint'
            ? props.t('plugins.channels.surface.bindingCreateEndpointSearch', 'Search conversations')
            : props.t('plugins.channels.surface.bindingCreatePrincipalSearch', 'Search people')}
          variant="secondary"
          busy={props.busy}
          disabled={props.disabled || empty}
          onPress={props.onSearch}
        />
      </Row>
      <Text tone="secondary" value={resolverQueryHint(props.kind, props.t)} />
    </Stack>
  );
  return props.description === undefined ? field : (
    <ItemGroup description={props.description} surface="none">{field}</ItemGroup>
  );
}

/** The conversations a search found. Choosing one is the way to the next step. */
function ResolverEndpointChoices<Candidate extends BindingCreateEndpointCandidate>(props: Readonly<{
  candidates: readonly Candidate[];
  disabled: boolean;
  onChoose: (candidate: Candidate) => void;
  t: Translate;
}>): React.ReactElement | null {
  if (props.candidates.length === 0) return null;
  return (
    <ItemGroup title={props.t('plugins.channels.surface.bindingCreateEndpointCandidates', 'Conversations found')}>
      {props.candidates.map((candidate) => (
        <Item
          key={`${candidate.kind}:${candidate.id}`}
          title={candidate.label ?? candidate.id}
          subtitle={candidate.parentLabel}
          showChevron
          disabled={props.disabled}
          onPress={() => props.onChoose(candidate)}
        />
      ))}
    </ItemGroup>
  );
}

type ReviewFact = Readonly<{ label: string; value: string }>;

/** The facts of a review, one row each, as the connection review shows its own. */
function ReviewFacts(props: Readonly<{ title: string; facts: readonly ReviewFact[] }>): React.ReactElement {
  return (
    <ItemGroup title={props.title}>
      {props.facts.map((fact, index) => <Item key={`${index}:${fact.label}`} title={fact.label} detail={fact.value} />)}
    </ItemGroup>
  );
}

function resolverNothingFoundCopy(t: Translate): Readonly<Record<ResolverNothingFound, readonly [string, string]>> {
  return {
    endpointNotFound: [
      t('plugins.channels.surface.resolverEndpointNotFoundTitle', 'No conversation found'),
      t('plugins.channels.surface.resolverEndpointNotFoundDescription',
        'Check what you typed.'),
    ],
    principalNotFound: [
      t('plugins.channels.surface.resolverPrincipalNotFoundTitle', 'Nobody found'),
      t('plugins.channels.surface.resolverPrincipalNotFoundDescription',
        'Check what you typed.'),
    ],
  };
}

function resolverRefusalCopy(refusal: ResolverRefusal, t: Translate): readonly [string, string] {
  if (refusal.reason === 'unsupported') {
    return [
      t('plugins.channels.surface.resolverUnsupportedTitle', 'Search for it another way'),
      refusal.diagnostic ?? t(
        'plugins.channels.surface.resolverUnsupportedDescription',
        'The provider can’t look up this kind of address. Enter it the way the provider names it.',
      ),
    ];
  }
  return [
    t('plugins.channels.surface.resolverRefusedTitle', 'The provider refused this search'),
    providerFailureText(refusal, t),
  ];
}

/** The pairing writer's typed refusals each name their own repair. */
function pairingCreateRefusalFeedback(code: string | undefined): BindingCreateFeedback {
  switch (code) {
    case 'channels_pairing_router_bootstrap_invalid':
      return 'pairingRouterBootstrapInvalid';
    case 'channels_pairing_proof_endpoint_mismatch':
      return 'pairingProofMismatch';
    case 'channels_pairing_proof_endpoint_unavailable':
      return 'pairingProofUnavailable';
    default:
      return 'createUnavailable';
  }
}

type BindingTargetVerificationFeedback =
  | 'targetNotVerified'
  | 'targetResultDeliveryUnavailable'
  | 'encryptedKeptStartUnsupported';

function bindingTargetVerificationFeedback(
  reason: ConversationAutomationTargetNotVerifiedResultV1['reason'],
): BindingTargetVerificationFeedback {
  switch (reason) {
    case 'encryptedKeptStartUnsupported':
      return reason;
    case 'resultDeliveryUnsupported':
      return 'targetResultDeliveryUnavailable';
    case 'notFound':
    case 'scopedTriggerIdentityMismatch':
      return 'targetNotVerified';
  }
}

function encryptedKeptStartUnsupportedCopy(t: Translate): readonly [string, string] {
  return [
    t('plugins.channels.surface.bindingEncryptedKeptStartUnsupportedTitle', 'Replies are unavailable'),
    t(
      'plugins.channels.surface.bindingEncryptedKeptStartUnsupportedDescription',
      'Enable the Workflow and save it again for this Restricted computer before linking a conversation.',
    ),
  ];
}

type BindingEditorDetail = Extract<
  ReturnType<typeof ConversationBindingReadResultV1Schema.parse>,
  Readonly<{ kind: 'ready' }>
>;
type BindingEditorStage = 'policies' | 'endpoint' | 'principal' | 'target' | 'review';
type BindingEditorAudienceResolution = 'none' | 'endpoint' | 'principal';
type BindingSaveLayoutRefusal = 'quotaIncompatible' | 'layoutUpdateTimedOut';

function bindingSaveLayoutRefusal(code: string | undefined): BindingSaveLayoutRefusal | undefined {
  if (code === 'collection_quota_incompatible') return 'quotaIncompatible';
  if (code === 'database_transaction_timeout') return 'layoutUpdateTimedOut';
}

function bindingSaveLayoutRefusalDescription(refusal: BindingSaveLayoutRefusal, t: Translate): string {
  return refusal === 'quotaIncompatible'
    ? t(
      'plugins.channels.surface.bindingEditQuotaIncompatibleDescription',
      'This Home’s storage limit for your Account is too small for this. Ask its administrator to raise it, then try again.',
    )
    : t(
      'plugins.channels.surface.bindingEditLayoutTimeoutDescription',
      'The collection update timed out. Your draft is still here. Try saving again.',
    );
}

type BindingEditorFeedback =
  | 'readUnavailable'
  | 'notFound'
  | 'resolverUnavailable'
  | 'resolverStale'
  | 'resolverNotReady'
  | 'resolverRefused'
  | ResolverNothingFound
  | 'sessionUnavailable'
  | 'automationUnavailable'
  | 'newSessionUnavailable'
  | BindingTargetVerificationFeedback
  | 'updateUnavailable'
  | BindingSaveLayoutRefusal
  | 'updated';
type BindingEditorAudienceSelection = Readonly<{
  expectedConnectionRevision: number;
  endpointSelection: BindingCreateEndpointSelection;
  principalSelection: BindingCreatePrincipalSelection;
}>;
type BindingEditorPrincipalCandidate = Readonly<{
  id: string;
  label?: string;
  kind: 'human' | 'bot';
}>;
type BindingEditorSessionTarget = Readonly<{
  kind: 'session';
  sessionId: string;
  policy: Readonly<{
    deliveryMode: 'repliesOnly' | 'mirrorSession';
    // The public Agent permission-intent vocabulary owns both editor drafts.
    permissionCeiling: AgentPermissionIntentV1;
    approvals: Readonly<
      | { kind: 'off' }
      | { kind: 'enabled'; maximumScope: 'request' | 'session'; principalIds?: readonly string[] }
    >;
    newSession: Readonly<
      | { kind: 'off' }
      | { kind: 'enabled'; principalIds?: readonly string[]; recipe: unknown }
    >;
  }>;
}>;
type BindingEditorAutomationTarget = Readonly<{
  kind: 'automation';
  automationId: string;
  policy: Readonly<{ resultDelivery: 'finalResult' | 'none' }>;
}>;
/** The router arm is edited whole: its groups and ordered routes are one precedence contract. */
type BindingEditorThreadRouterTarget = ConversationThreadRouterBindingTargetV1;
type BindingEditorDiscussionTarget = Extract<ConversationBindingTargetV1, Readonly<{ kind: 'discussion' }>>;
type BindingEditorTarget = BindingEditorSessionTarget | BindingEditorAutomationTarget | BindingEditorThreadRouterTarget | BindingEditorDiscussionTarget;
type BindingEditorDraft = Readonly<{
  target: BindingEditorTarget;
  targetChanged: boolean;
  /**
   * Turning approvals off is a temporary editor choice, not an instruction to
   * replace a named approval audience with every admitted principal when the
   * owner enables it again.
   */
  retainedApprovalPrincipalIds?: readonly string[];
  audienceSelection?: BindingEditorAudienceSelection;
  endpointLabel: string;
  allowedPrincipalIds: readonly string[];
  defaultApprovalProfileId?: string | null;
  /** The name of a profile picked here; a saved link only holds the id. */
  approvalProfileLabel?: string;
  allowBotSenders: boolean;
  inputMode: BindingInputMode;
  inboundDebounceMs: string;
  linkPreviewPolicy: 'suppress' | 'providerDefault';
  senderFeedback: 'off' | 'eligibleRefusals';
  enabled: boolean;
}>;

function bindingEditorTargetFromBinding(binding: ConversationBindingV1): BindingEditorTarget | undefined {
  if (binding.target.kind === 'session') {
    return {
      kind: 'session',
      sessionId: binding.target.sessionId,
      policy: binding.target.policy,
    };
  }
  if (binding.target.kind === 'threadRouter' || binding.target.kind === 'discussion') return binding.target;
  return {
    kind: 'automation',
    automationId: binding.target.automationId,
    policy: binding.target.policy,
  };
}

/** A person as both reviews name them: the known name with the id, or the id alone. */
function bindingPersonLabel(id: string, label: string | undefined): string {
  return label !== undefined && label !== id ? `${label} (${id})` : id;
}

/** What a linked Session is allowed, as the review reads it before linking and before saving. */
function bindingSessionTargetPolicyFacts(target: BindingEditorSessionTarget, t: Translate): readonly ReviewFact[] {
  return [
    {
      label: t('plugins.channels.surface.bindingCreateDeliveryMode', 'What goes back'),
      value: bindingDeliveryModeLabel(target.policy.deliveryMode, t),
    },
    {
      label: t('plugins.channels.surface.bindingCreatePermissionCeiling', 'The most the agent may do'),
      value: bindingPermissionIntentLabel(target.policy.permissionCeiling, t),
    },
    {
      label: t('plugins.channels.surface.bindingCreateApprovals', 'Approve from the chat'),
      value: bindingApprovalAudienceLabel(target, t),
    },
    {
      label: t('plugins.channels.surface.bindingCreateNewSessionCommand', 'Allow /new'),
      value: target.policy.newSession.kind === 'off'
        ? t('plugins.channels.surface.bindingCreateNewSessionDisabled', 'Off')
        : t('plugins.channels.surface.bindingCreateAllowBotsAllowed', 'Allowed'),
    },
  ];
}

/** The message rules every linked chat has, as both reviews read them. */
function bindingPolicyFacts(
  fields: Pick<BindingPolicyFields, 'allowBotSenders' | 'defaultApprovalProfileId' | 'approvalProfileLabel' | 'linkPreviewPolicy' | 'senderFeedback'>,
  targetKind: BindingEditorTarget['kind'],
  t: Translate,
): readonly ReviewFact[] {
  return [
    {
      label: t('plugins.channels.surface.bindingCreateAllowBots', 'Let other bots write'),
      value: fields.allowBotSenders
        ? t('plugins.channels.surface.bindingCreateAllowBotsAllowed', 'Allowed')
        : t('plugins.channels.surface.bindingCreateAllowBotsBlocked', 'Blocked'),
    },
    ...(bindingTargetUsesApprovalProfile(targetKind) ? [{
      label: t('plugins.channels.surface.bindingApprovalProfile', 'Approval profile'),
      value: bindingApprovalProfileLabel(fields, t),
    }] : []),
    {
      label: t('plugins.channels.surface.bindingCreateLinkPreview', 'Link previews'),
      value: bindingCreateLinkPreviewPolicyLabel(fields.linkPreviewPolicy, t),
    },
    {
      label: t('plugins.channels.surface.bindingCreateSenderFeedback', 'When a message isn’t passed on'),
      value: bindingCreateSenderFeedbackLabel(fields.senderFeedback, t),
    },
  ];
}

/**
 * Both binding editors show the destination, admitted principals, permission
 * scope and consequence. Action policy owns approval.
 */
function BindingEditConfirmationSummary(props: Readonly<{
  draft: BindingEditorDraft;
  /** People picked in this edit, whose names are known; a saved link only holds their ids. */
  pickedPeople?: readonly Readonly<{ id: string; label?: string }>[];
  t: Translate;
}>): React.ReactElement {
  const { draft, t } = props;
  const { locale } = useSurfaceContext();
  const nameOf = (id: string) => bindingPersonLabel(id, props.pickedPeople?.find((person) => person.id === id)?.label);
  const summarizeRecipe = useRouterRecipeSummary(t);
  const targetLabel = useBindingEditorTargetLabel(draft.target, t);
  return (
    <Stack gap="medium">
      <ReviewFacts
        title={t('plugins.channels.surface.bindingCreateSummary', 'Summary')}
        facts={[
          { label: t('plugins.channels.surface.bindingCreateConversation', 'Conversation'), value: draft.endpointLabel },
          { label: t('plugins.channels.surface.bindingCreateAllowedSender', 'Who may write'), value: draft.allowedPrincipalIds.map(nameOf).join(', ') },
          { label: bindingTargetKindLabel(draft.target.kind, t), value: targetLabel },
          ...(draft.target.kind === 'session' ? bindingSessionTargetPolicyFacts(draft.target, t) : draft.target.kind === 'discussion' ? [
            {
              label: t('plugins.channels.surface.bindingDiscussionDelivery', 'Discussion delivery'),
              value: bindingDeliveryModeLabel(draft.target.policy.deliveryMode, t),
            },
          ] : draft.target.kind === 'automation' ? [
            {
              label: t('plugins.channels.surface.bindingCreateDeliveryMode', 'What goes back'),
              value: bindingDeliveryModeLabel(draft.target.policy.resultDelivery, t),
            },
          ] : [
            ...draft.target.principalGroups.map((group) => ({
              label: t('plugins.channels.surface.routerGroupSummaryLabel', 'Group {group}', { group: group.id }),
              value: group.principalIds.join(', '),
            })),
            ...draft.target.routes.map((route, index) => ({
              label: t('plugins.channels.surface.routerRouteSummaryLabel', 'Route {position}', { position: index + 1 }),
              value: routerRouteSummary(route, t, summarizeRecipe),
            })),
          ]),
          {
            label: t('plugins.channels.surface.bindingCreateInputMode', 'Incoming messages'),
            value: bindingInputModeLabel(draft.inputMode, t),
          },
          { label: t('plugins.channels.surface.bindingEditDebounce', 'Message grouping delay'), value: bindingInboundDelayLabel(Number(draft.inboundDebounceMs), t, locale) },
          ...bindingPolicyFacts(draft, draft.target.kind, t),
          {
            label: t('plugins.channels.surface.bindingReviewState', 'This conversation'),
            value: draft.enabled
              ? t('plugins.channels.surface.bindingReviewStateOn', 'On')
              : t('plugins.channels.surface.bindingReviewStateOff', 'Off'),
          },
        ]}
      />
    </Stack>
  );
}

/**
 * The one owner of the host round trip that turns "configure a new Session"
 * into a concrete spawn recipe. Every binding surface that offers the policy —
 * create, the daemon-backed editor, and the cold-offline editor — consumes this
 * instead of repeating the availability probe, in-flight fence, and failure
 * classification. It reaches only the host projection, never a provider.
 */
function useBindingNewSessionRecipeSelection(input: Readonly<{
  signal: AbortSignal;
  draft?: () => Extract<SelectActionInputRequest, { hostAction: {
    action: 'session.spawn_new'; projection: 'serverStartDraft';
  } }>['draft'];
  /**
   * Read at press time, not at declaration time, so the one owner can sit above
   * the caller's own `actionLocked` computation while still refusing to start
   * while any other in-flight action holds the surface.
   */
  isLocked: () => boolean;
  onSelected: (draft: Extract<SelectActionInputResult, Readonly<{ kind: 'serverStartDraft' }>>['draft']) => void;
  onUnavailable: () => void;
  onStarted?: () => void;
}>): Readonly<{ available: boolean; pending: boolean; select: () => void }> {
  const hostApi = usePluginHostApi();
  const [pending, setPending] = React.useState(false);
  const inFlightRef = React.useRef(false);
  const mountedRef = React.useRef(true);
  React.useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);
  const callbacksRef = React.useRef(input);
  callbacksRef.current = input;

  const select = React.useCallback(() => {
    const current = callbacksRef.current;
    if (current.isLocked() || current.signal.aborted || inFlightRef.current) return;
    if (!hostApi.version().methods.includes('selectActionInput')) {
      current.onUnavailable();
      return;
    }
    inFlightRef.current = true;
    setPending(true);
    current.onStarted?.();
    void (async () => {
      try {
        const draft = current.draft?.();
        const selected = await hostApi.selectActionInput({
          hostAction: { action: 'session.spawn_new', projection: 'serverStartDraft' },
          ...(draft === undefined ? {} : { draft }),
        }, { signal: current.signal });
        if (!mountedRef.current || current.signal.aborted || selected.kind === 'cancelled') return;
        if (selected.kind !== 'serverStartDraft') {
          callbacksRef.current.onUnavailable();
          return;
        }
        callbacksRef.current.onSelected(selected.draft);
      } catch {
        if (mountedRef.current && !current.signal.aborted) callbacksRef.current.onUnavailable();
      } finally {
        inFlightRef.current = false;
        if (mountedRef.current && !current.signal.aborted) setPending(false);
      }
    })();
  }, [hostApi]);

  // The host installs `selectActionInput` only while its daemon-owned selection
  // path is actually available, so the FACTUAL installed set is the truthful
  // pre-press signal. Reading it here keeps one owner for both the offer and
  // the press; the surface does not build a local Session form or catalog.
  const available = hostApi.version().methods.includes('selectActionInput');

  return { available, pending, select };
}

/**
 * The Session-target policy an Account can decide on its own. It is one
 * component because the daemon-backed editor and the cold-offline editor offer
 * exactly the same set: `management.ts` returns a Session target from its
 * persistence resolver unchanged, so nothing here needs a reachable machine.
 * It returns plain rows: a section rules only between rows it can see.
 */
function bindingSessionTargetPolicyRows(props: Readonly<{
  target: BindingEditorSessionTarget;
  admittedPrincipalIds: readonly string[];
  retainedApprovalPrincipalIds?: readonly string[];
  disabled: boolean;
  /** Whether the host can currently run its own new-Session selection. */
  configureNewSessionAvailable: boolean;
  onChange: (transform: (target: BindingEditorSessionTarget) => BindingEditorSessionTarget) => void;
  onRetainApprovalPrincipalIds: (principalIds: readonly string[] | undefined) => void;
  onConfigureNewSession: () => void;
  /** `whenEnabled` shows the /new row only while a retained grant can be turned off. */
  newSessionRow?: 'always' | 'whenEnabled';
  /** The provider can only answer what somebody wrote: there is no delivery to choose. */
  answersOnly?: boolean;
  t: Translate;
}>): React.ReactElement {
  const approvalPrincipalIds = props.target.policy.approvals.kind === 'enabled'
    ? props.target.policy.approvals.principalIds
    : undefined;
  const deliveryLabel = props.t('plugins.channels.surface.bindingCreateDeliveryMode', 'What goes back');
  const ceilingLabel = props.t('plugins.channels.surface.bindingCreatePermissionCeiling', 'The most the agent may do');
  const approvalsLabel = props.t('plugins.channels.surface.bindingCreateApprovals', 'Approve from the chat');
  const scopeLabel = props.t('plugins.channels.surface.bindingCreateApprovalsScope', 'How long an approval lasts');
  const audienceLabel = props.t('plugins.channels.surface.bindingCreateApprovalsAudience', 'Who may approve');
  const newSessionLabel = props.t('plugins.channels.surface.bindingCreateNewSessionCommand', 'Allow /new');
  // One decision per row: a switch or a short segmented choice beside its
  // name, the five-way ceiling as a field. The rows join their owner's sheet
  // (the binding's own section, or the route that starts the Session).
  return (
    <>
      {props.answersOnly ? null : (
      <Item title={deliveryLabel} accessoryWraps accessoryOutsidePressable accessory={(
      <Form.Select
        testID="channels-binding-target-delivery-mode"
        presentation="segmented"
        label={deliveryLabel}
        options={[
          { value: 'repliesOnly', label: props.t('plugins.channels.surface.bindingCreateRepliesOnly', 'Answers only') },
          { value: 'mirrorSession', label: props.t('plugins.channels.surface.bindingCreateMirrorSession', 'The whole session') },
        ]}
        value={props.target.policy.deliveryMode}
        disabled={props.disabled}
        onChange={(deliveryMode) => {
          if (deliveryMode !== 'repliesOnly' && deliveryMode !== 'mirrorSession') return;
          props.onChange((target) => ({
            ...target,
            policy: { ...target.policy, deliveryMode },
          }));
        }}
      />
      )} />
      )}
      <Item title={ceilingLabel} fieldAccessory accessoryOutsidePressable accessory={(
      <Form.Select
        testID="channels-binding-target-permission-ceiling"
        presentation="field"
        label={ceilingLabel}
        options={bindingPermissionIntentOptions(props.t)}
        value={props.target.policy.permissionCeiling}
        disabled={props.disabled}
        onChange={(value) => {
          const permissionCeiling = parseBindingPermissionIntent(value);
          if (permissionCeiling === null) return;
          props.onChange((target) => ({
            ...target,
            policy: { ...target.policy, permissionCeiling },
          }));
        }}
      />
      )} />
      <Item title={approvalsLabel} accessoryOutsidePressable accessory={(
      <Form.Toggle
        testID="channels-binding-target-approvals"
        label={approvalsLabel}
        value={props.target.policy.approvals.kind === 'enabled'}
        // Creating through the pairing fallback has no resolver-authenticated
        // admitted principal yet. Do not manufacture an "all" approval
        // audience from that absence.
        disabled={props.disabled || props.admittedPrincipalIds.length === 0}
        onChange={(enabled) => {
          const retainedPrincipalIds = props.target.policy.approvals.kind === 'enabled'
            ? props.target.policy.approvals.principalIds
            : props.retainedApprovalPrincipalIds;
          if (!enabled) props.onRetainApprovalPrincipalIds(retainedPrincipalIds);
          props.onChange((target) => ({
            ...target,
            policy: {
              ...target.policy,
              // Turning approvals on defaults to the narrower request scope;
              // Session scope stays an explicit second choice below. A named
              // audience remains named until its owner explicitly chooses all.
              approvals: enabled
                ? {
                  kind: 'enabled',
                  maximumScope: 'request',
                  ...(retainedPrincipalIds === undefined ? {} : { principalIds: retainedPrincipalIds }),
                }
                : { kind: 'off' },
            },
          }));
        }}
      />
      )} />
      {props.target.policy.approvals.kind === 'enabled'
        ? (
          <>
            <Item title={scopeLabel} accessoryWraps accessoryOutsidePressable accessory={(
            <Form.Select
              testID="channels-binding-target-approvals-scope"
              presentation="segmented"
              label={scopeLabel}
              options={[
                {
                  value: 'request',
                  label: props.t('plugins.channels.surface.bindingCreateApprovalsScopeRequest', 'This request'),
                },
                {
                  value: 'session',
                  label: props.t('plugins.channels.surface.bindingCreateApprovalsScopeSession', 'This Session'),
                },
              ]}
              value={props.target.policy.approvals.maximumScope}
              disabled={props.disabled}
              onChange={(maximumScope) => {
                if (maximumScope !== 'request' && maximumScope !== 'session') return;
                props.onChange((target) => ({
                  ...target,
                  policy: {
                    ...target.policy,
                    approvals: { ...target.policy.approvals, kind: 'enabled', maximumScope },
                  },
                }));
              }}
            />
            )} />
            <Item title={audienceLabel} accessoryWraps accessoryOutsidePressable accessory={(
            <Form.Select
              testID="channels-binding-target-approvals-audience"
              presentation="segmented"
              label={audienceLabel}
              options={[
                {
                  value: 'all',
                  label: props.t('plugins.channels.surface.bindingCreateApprovalsAudienceAll', 'Everyone who can write here'),
                },
                {
                  value: 'selected',
                  label: props.t('plugins.channels.surface.bindingCreateApprovalsAudienceSelected', 'Selected people'),
                },
              ]}
              value={props.target.policy.approvals.principalIds === undefined ? 'all' : 'selected'}
              disabled={props.disabled || props.admittedPrincipalIds.length === 0}
              onChange={(audience) => {
                if (audience === 'all') {
                  props.onRetainApprovalPrincipalIds(undefined);
                  props.onChange((target) => ({
                    ...target,
                    policy: {
                      ...target.policy,
                      approvals: {
                        kind: 'enabled',
                        maximumScope: target.policy.approvals.kind === 'enabled'
                          ? target.policy.approvals.maximumScope
                          : 'request',
                      },
                    },
                  }));
                  return;
                }
                if (audience !== 'selected') return;
                props.onChange((target) => ({
                  ...target,
                  policy: {
                    ...target.policy,
                    approvals: {
                      kind: 'enabled',
                      maximumScope: target.policy.approvals.kind === 'enabled'
                        ? target.policy.approvals.maximumScope
                        : 'request',
                      // The only available candidates are already admitted
                      // by this binding's authoritative audience.
                      principalIds: target.policy.approvals.kind === 'enabled'
                        && target.policy.approvals.principalIds !== undefined
                        ? target.policy.approvals.principalIds
                        : props.admittedPrincipalIds,
                    },
                  },
                }));
              }}
            />
            )} />
            {approvalPrincipalIds === undefined ? null : (
              <>
                {props.admittedPrincipalIds.map((principalId) => {
                  const selected = approvalPrincipalIds.includes(principalId);
                  const selectedCount = approvalPrincipalIds.length;
                  return (
                    <Item key={principalId} title={principalId} accessoryOutsidePressable accessory={(
                    <Form.Toggle
                      testID={`channels-binding-target-approvals-principal:${principalId}`}
                      label={principalId}
                      value={selected}
                      disabled={props.disabled || (selected && selectedCount <= 1)}
                      onChange={(nextSelected) => {
                        props.onChange((target) => {
                          if (target.policy.approvals.kind !== 'enabled'
                            || target.policy.approvals.principalIds === undefined) return target;
                          const principalIds = nextSelected
                            ? target.policy.approvals.principalIds.includes(principalId)
                              ? target.policy.approvals.principalIds
                              : [...target.policy.approvals.principalIds, principalId]
                            : target.policy.approvals.principalIds.filter((id) => id !== principalId);
                          return {
                            ...target,
                            policy: {
                              ...target.policy,
                              approvals: { ...target.policy.approvals, principalIds },
                            },
                          };
                        });
                      }}
                    />
                    )} />
                  );
                })}
              </>
            )}
          </>
        )
        : null}
      {/* A route's Session is configured by the route's own recipe, so a
          route offers only turning a retained /new grant off. */}
      {props.newSessionRow === 'whenEnabled' && props.target.policy.newSession.kind !== 'enabled' ? null : (
      <Item
        title={newSessionLabel}
        subtitle={props.t(
          'plugins.channels.surface.bindingCreateNewSessionCommandDescription',
          'Senders can start a fresh session by sending /new. You choose its Agent, model and folder.',
        )}
        accessoryOutsidePressable
        accessory={(
      <Form.Toggle
        testID="channels-binding-target-configure-new-session"
        label={newSessionLabel}
        value={props.target.policy.newSession.kind === 'enabled'}
        // Turning an already-enabled recipe OFF is an Account-local policy edit
        // that needs nothing from the host, so only the ENABLE direction waits
        // on the host's own new-Session selection being available. Offering it
        // otherwise presents a control whose press can only report failure.
        disabled={props.disabled
          || (!props.configureNewSessionAvailable && props.target.policy.newSession.kind !== 'enabled')}
        onChange={(enabled) => {
          if (!enabled) {
            props.onChange((target) => ({
              ...target,
              policy: { ...target.policy, newSession: { kind: 'off' } },
            }));
            return;
          }
          props.onConfigureNewSession();
        }}
      />
      )} />
      )}
    </>
  );
}

function BindingSessionTargetPolicyControls(
  props: Parameters<typeof bindingSessionTargetPolicyRows>[0],
): React.ReactElement {
  return (
    <ItemGroup
      testID="channels-binding-target-policy"
      title={props.t('plugins.channels.surface.bindingEditTargetPolicy', 'In the session')}
    >
      {bindingSessionTargetPolicyRows(props)}
    </ItemGroup>
  );
}

type ThreadRouterRoute = BindingEditorThreadRouterTarget['routes'][number];
type ThreadRouterPrincipalGroup = ConversationThreadRouterBindingTargetV1['principalGroups'][number];

type RecipeAgentNameResolver = (pluginId: string) => string | undefined;

function readRecipeRecord(value: unknown): Readonly<Record<string, unknown>> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Readonly<Record<string, unknown>>
    : undefined;
}

/**
 * A route's recipe as the reader names it: its Agent, model, folder and tool
 * confinement. It reads the Session spawn recipe (`agentTarget`,
 * `modelSelection`, `directory`) the Session owner validates, never ids.
 */
function routerRecipeSummary(recipe: unknown, t: Translate, resolveAgentName: RecipeAgentNameResolver): string {
  const record = readRecipeRecord(recipe);
  if (record === undefined) {
    return t('plugins.channels.surface.routerRecipeCustom', 'Custom session recipe');
  }
  const agentPluginId = readRecipeRecord(readRecipeRecord(record.agentTarget)?.identity)?.pluginId;
  const agent = typeof agentPluginId === 'string' ? resolveAgentName(agentPluginId) : undefined;
  const modelId = readSessionRecipeModelId(record);
  const directory = readRecipeRecord(record.directory);
  const folder = directory?.kind === 'path' && typeof directory.path === 'string'
    ? directory.path.split(/[\\/]/).filter((part) => part !== '').pop()
    : undefined;
  const allowedTools = Array.isArray(record.allowedTools)
    ? record.allowedTools.filter((tool): tool is string => typeof tool === 'string')
    : [];
  const tools = record.unlistedTools !== 'deny'
    ? undefined
    : allowedTools.length === 0
      ? t('plugins.channels.surface.routerRecipeNoTools', 'No tools')
      : allowedTools.length === 1
        ? t('plugins.channels.surface.routerRecipeOneTool', 'Only 1 tool')
        : t('plugins.channels.surface.routerRecipeListedTools', 'Only {count} tools', { count: allowedTools.length });
  const parts = [
    agent,
    typeof modelId === 'string' && modelId.trim() !== '' ? modelId.trim() : undefined,
    folder,
    tools,
  ].filter((part): part is string => part !== undefined);
  return parts.length === 0
    ? t('plugins.channels.surface.routerRecipeCustom', 'Custom session recipe')
    : parts.join(' · ');
}

/** The recipe summary bound to the mounted brand catalog, for Agent names. */
function useRouterRecipeSummary(t: Translate): (recipe: unknown) => string {
  const resolveAgentName = usePluginBrandDisplayNameResolver();
  return React.useCallback(
    (recipe: unknown) => routerRecipeSummary(recipe, t, resolveAgentName),
    [resolveAgentName, t],
  );
}

function routerRouteConditionLabel(when: ThreadRouterRoute['when'], t: Translate): string {
  const from = when.group === 'any'
    ? t('plugins.channels.surface.routerFromAnyone', 'Anyone allowed')
    : t('plugins.channels.surface.routerFromGroup', 'People in {group}', { group: when.group });
  if (when.forwarded === 'any') return from;
  return when.forwarded
    ? t('plugins.channels.surface.routerForwardedOnly', '{from}, forwarded mail', { from })
    : t('plugins.channels.surface.routerNotForwarded', '{from}, not forwarded', { from });
}

function routerRouteSummary(route: ThreadRouterRoute, t: Translate, summarizeRecipe: (recipe: unknown) => string): string {
  return `${routerRouteConditionLabel(route.when, t)} → ${summarizeRecipe(route.recipe)}`;
}

function nextRouterRouteId(routes: readonly ThreadRouterRoute[]): string {
  const taken = new Set(routes.map((route) => route.id));
  let index = routes.length + 1;
  while (taken.has(`route-${index}`)) index += 1;
  return `route-${index}`;
}

const ROUTER_ROUTE_DEFAULT_POLICY: ThreadRouterRoute['policy'] = Object.freeze({
  deliveryMode: 'repliesOnly',
  permissionCeiling: CONVERSATION_SESSION_PERMISSION_CEILING_FOR_OMITTED_FIELD_V1,
  approvals: Object.freeze({ kind: 'off' as const }),
  newSession: Object.freeze({ kind: 'off' as const }),
});

/**
 * The router editor (plan §3.1): sender groups are the router's only sender
 * authority, and routes are an ordered precedence list whose first match
 * decides the recipe and Session policy of a new thread. Membership can only
 * be chosen from senders this binding already admits (re-resolving the
 * audience adds people), so a save never names an unresolved principal.
 */
function ThreadRouterControls(props: Readonly<{
  target: BindingEditorThreadRouterTarget;
  admittedPrincipalIds: readonly string[];
  /**
   * `pairing`: the router is set up through a pairing challenge. Its one group
   * stays empty until the person who pairs fills it at finalize, so the group
   * can be named but not given members or siblings here.
   */
  membership?: 'resolved' | 'pairing';
  disabled: boolean;
  signal: AbortSignal;
  onChange: (transform: (target: BindingEditorThreadRouterTarget) => BindingEditorThreadRouterTarget) => void;
  onRecipeUnavailable: () => void;
  t: Translate;
}>): React.ReactElement {
  const { locale } = useSurfaceContext();
  const { target, t } = props;
  const summarizeRecipe = useRouterRecipeSummary(t);
  const [newGroupName, setNewGroupName] = React.useState('');
  const recipeRequestRef = React.useRef<number | 'new' | undefined>(undefined);
  const recipeSelection = useBindingNewSessionRecipeSelection({
    signal: props.signal,
    draft: () => {
      const request = recipeRequestRef.current;
      const recipe = typeof request === 'number' ? target.routes[request]?.recipe : undefined;
      return recipe === undefined ? undefined : { existingDraft: recipe };
    },
    isLocked: () => props.disabled,
    onUnavailable: props.onRecipeUnavailable,
    onSelected: (recipe) => {
      const request = recipeRequestRef.current;
      recipeRequestRef.current = undefined;
      props.onChange((current) => {
        if (request === 'new') {
          const firstGroup = current.principalGroups[0]?.id ?? 'any';
          return {
            ...current,
            routes: [...current.routes, {
              id: nextRouterRouteId(current.routes),
              when: { group: firstGroup, forwarded: 'any' },
              recipe: recipe as ThreadRouterRoute['recipe'],
              policy: ROUTER_ROUTE_DEFAULT_POLICY,
            }],
          };
        }
        if (request === undefined || current.routes[request] === undefined) return current;
        return {
          ...current,
          routes: current.routes.map((route, index) => index === request
            ? { ...route, recipe: recipe as ThreadRouterRoute['recipe'] }
            : route),
        };
      });
    },
  });
  const memberCandidates = [...new Set([
    ...props.admittedPrincipalIds,
    ...target.principalGroups.flatMap((group) => group.principalIds),
  ])];
  const updateRoute = (index: number, transform: (route: ThreadRouterRoute) => ThreadRouterRoute) => {
    props.onChange((current) => ({
      ...current,
      routes: current.routes.map((route, routeIndex) => routeIndex === index ? transform(route) : route),
    }));
  };
  const moveRoute = (index: number, offset: -1 | 1) => {
    props.onChange((current) => {
      const destination = index + offset;
      if (destination < 0 || destination >= current.routes.length) return current;
      const routes = [...current.routes];
      const [moved] = routes.splice(index, 1);
      if (moved === undefined) return current;
      routes.splice(destination, 0, moved);
      return { ...current, routes };
    });
  };
  const groupOptions = [
    { value: 'any', label: t('plugins.channels.surface.routerFromAnyone', 'Anyone allowed') },
    ...target.principalGroups.map((group) => ({ value: group.id, label: group.id })),
  ];
  const trimmedGroupName = newGroupName.trim();
  const groupNameTaken = target.principalGroups.some((group) => group.id === trimmedGroupName);
  const pairing = props.membership === 'pairing';
  const pairingGroup = pairing ? target.principalGroups[0] : undefined;
  const [pairingGroupName, setPairingGroupName] = React.useState(pairingGroup?.id ?? '');
  const renamePairingGroup = (next: string) => {
    setPairingGroupName(next);
    const name = next.trim();
    // `any` is the route wildcard, never a group name.
    if (name === '' || name === 'any') return;
    props.onChange((current) => {
      const previous = current.principalGroups[0]?.id;
      if (previous === undefined || previous === name) return current;
      return {
        ...current,
        principalGroups: current.principalGroups.map((group, index) => index === 0 ? { ...group, id: name } : group),
        routes: current.routes.map((route) => route.when.group === previous
          ? { ...route, when: { ...route.when, group: name } }
          : route),
      };
    });
  };

  return (
    <Stack gap="large">
      {pairingGroup === undefined ? null : (
        <ItemGroup
          testID="channels-router-groups"
          title={t('plugins.channels.surface.routerGroupTitle', 'Sender group')}
          description={t(
            'plugins.channels.surface.routerPairingGroupDescription',
            'Only people in this group can start a thread. The person who sends the code joins it, and you see who that is before the router is turned on.',
          )}
        >
          <Item
            title={t('plugins.channels.surface.routerGroupNameLabel', 'Group name')}
            fieldAccessory
            accessoryOutsidePressable
            accessory={(
              <Form.TextField
                testID="channels-router-pairing-group-name"
                label={t('plugins.channels.surface.routerGroupNameLabel', 'Group name')}
                presentation="field"
                value={pairingGroupName}
                autoCapitalize="none"
                disabled={props.disabled}
                onChange={renamePairingGroup}
              />
            )}
          />
          <Item
            testID="channels-router-pairing-group-members"
            title={t('plugins.channels.surface.routerPairingGroupMembers', 'People')}
            subtitle={t('plugins.channels.surface.routerPairingGroupMembersValue', 'Whoever sends the code')}
          />
        </ItemGroup>
      )}
      {pairing ? null : (
      <ItemGroup
        testID="channels-router-groups"
        surface="none"
        title={t('plugins.channels.surface.routerGroupsTitle', 'Sender groups')}
        description={t(
          'plugins.channels.surface.routerGroupsDescription',
          'Only people in a group can start a thread. Routes and new conversations address a group by name.',
        )}
      >
        <Stack gap="small">
        {target.principalGroups.map((group) => {
          const usedByRoutes = target.routes.flatMap((route, index) => route.when.group === group.id ? [index + 1] : []);
          const usedByRoute = usedByRoutes.length > 0;
          const lastGroup = target.principalGroups.length === 1;
          return (
            // One sheet per group: each allowed sender is a labelled switch row.
            <ItemGroup
              key={group.id}
              testID={`channels-router-group-${group.id}`}
              title={group.id}
              // Say why the group cannot go before the reader tries.
              {...(usedByRoute ? {
                description: usedByRoutes.length === 1
                  ? t('plugins.channels.surface.routerGroupUsedByRoute', 'Route {position} starts sessions for this group. Change that route to remove it.', { position: usedByRoutes[0]! })
                  : t('plugins.channels.surface.routerGroupUsedByRoutes', 'Routes {positions} start sessions for this group. Change them to remove it.', { positions: formatNameList(usedByRoutes.map(String), { locale, type: 'conjunction' }) }),
              } : lastGroup ? {
                description: t('plugins.channels.surface.routerGroupLast', 'A router needs at least one sender group.'),
              } : {})}
              action={(
                <Button
                  testID={`channels-router-group-remove-${group.id}`}
                  variant="plain"
                  title={t('plugins.channels.surface.routerGroupRemove', 'Remove group')}
                  accessibilityLabel={t('plugins.channels.surface.routerGroupRemoveNamed', 'Remove group {group}', { group: group.id })}
                  disabled={props.disabled || usedByRoute || lastGroup}
                  onPress={() => props.onChange((current) => ({
                    ...current,
                    principalGroups: current.principalGroups.filter((candidate) => candidate.id !== group.id),
                  }))}
                />
              )}
            >
              {memberCandidates.map((principalId) => (
                <Item
                  key={principalId}
                  title={principalId}
                  accessoryOutsidePressable
                  accessory={(
                <Form.Toggle
                  label={principalId}
                  value={group.principalIds.includes(principalId)}
                  disabled={props.disabled}
                  onChange={(member) => props.onChange((current) => ({
                    ...current,
                    principalGroups: current.principalGroups.map((candidate) => candidate.id !== group.id
                      ? candidate
                      : {
                        ...candidate,
                        principalIds: member
                          ? [...candidate.principalIds.filter((id) => id !== principalId), principalId]
                          : candidate.principalIds.filter((id) => id !== principalId),
                      }),
                  }))}
                />
                  )}
                />
              ))}
            </ItemGroup>
          );
        })}
        <ItemGroup surface="sheet">
        <Item
          title={t('plugins.channels.surface.routerGroupName', 'New group name')}
          accessoryWraps
          accessoryOutsidePressable
          accessory={(
        <Row gap="small" align="center" wrap>
          <Form.TextField
            label={t('plugins.channels.surface.routerGroupName', 'New group name')}
            presentation="field"
            value={newGroupName}
            autoCapitalize="none"
            disabled={props.disabled}
            onChange={setNewGroupName}
          />
          <Button
            testID="channels-router-group-add"
            variant="secondary"
            title={t('plugins.channels.surface.routerGroupAdd', 'Add group')}
            disabled={props.disabled || trimmedGroupName === '' || trimmedGroupName === 'any' || groupNameTaken}
            onPress={() => {
              props.onChange((current) => ({
                ...current,
                principalGroups: [...current.principalGroups, { id: trimmedGroupName, principalIds: [] }],
              }));
              setNewGroupName('');
            }}
          />
        </Row>
          )}
        />
        </ItemGroup>
        </Stack>
      </ItemGroup>
      )}

      <ItemGroup
        testID="channels-router-routes"
        surface="none"
        title={t('plugins.channels.surface.routerRoutesTitle', 'Routes')}
        description={t(
          'plugins.channels.surface.routerRoutesDescription',
          'A new thread starts a session from the first route that matches it. A thread that matches no route is ignored.',
        )}
      >
        <Stack gap="small">
        {target.routes.map((route, index) => (
          <Stack key={route.id} gap="small" testID={`channels-router-route-${route.id}`}>
            <ItemGroup
              title={t('plugins.channels.surface.routerRouteSummaryLabel', 'Route {position}', { position: index + 1 })}
              action={(
            <Row gap="small" align="center">
              <Button
                variant="plain"
                title={t('plugins.channels.surface.routerRouteMoveUp', 'Move up')}
                accessibilityLabel={t('plugins.channels.surface.routerRouteMoveUpNamed', 'Move route {position} up', { position: index + 1 })}
                disabled={props.disabled || index === 0}
                onPress={() => moveRoute(index, -1)}
              />
              <Button
                variant="plain"
                title={t('plugins.channels.surface.routerRouteMoveDown', 'Move down')}
                accessibilityLabel={t('plugins.channels.surface.routerRouteMoveDownNamed', 'Move route {position} down', { position: index + 1 })}
                disabled={props.disabled || index === target.routes.length - 1}
                onPress={() => moveRoute(index, 1)}
              />
              <Button
                variant="plain"
                title={t('plugins.channels.surface.routerRouteRemove', 'Remove')}
                accessibilityLabel={t('plugins.channels.surface.routerRouteRemoveNamed', 'Remove route {position}', { position: index + 1 })}
                disabled={props.disabled}
                onPress={() => props.onChange((current) => ({
                  ...current,
                  routes: current.routes.filter((candidate) => candidate.id !== route.id),
                }))}
              />
            </Row>
              )}
            >
            <Item
              title={t('plugins.channels.surface.routerRouteFrom', 'From')}
              fieldAccessory
              accessoryOutsidePressable
              accessory={(
            <Form.Select
              presentation="field"
              label={t('plugins.channels.surface.routerRouteFrom', 'From')}
              options={groupOptions}
              value={route.when.group}
              disabled={props.disabled}
              onChange={(value) => {
                const group = readActionInputOptionValue(value);
                if (typeof group !== 'string') return;
                updateRoute(index, (current) => ({ ...current, when: { ...current.when, group } }));
              }}
            />
              )}
            />
            <Item
              title={t('plugins.channels.surface.routerRouteForwarded', 'Forwarded messages')}
              accessoryWraps
              accessoryOutsidePressable
              accessory={(
            <Form.Select
              presentation="segmented"
              label={t('plugins.channels.surface.routerRouteForwarded', 'Forwarded messages')}
              options={[
                { value: 'any', label: t('plugins.channels.surface.routerForwardedAny', 'Either') },
                { value: 'true', label: t('plugins.channels.surface.routerForwardedTrue', 'Only forwarded') },
                { value: 'false', label: t('plugins.channels.surface.routerForwardedFalse', 'Not forwarded') },
              ]}
              value={route.when.forwarded === 'any' ? 'any' : String(route.when.forwarded)}
              disabled={props.disabled}
              onChange={(value) => {
                const forwarded = value === 'true' ? true : value === 'false' ? false : 'any';
                updateRoute(index, (current) => ({ ...current, when: { ...current.when, forwarded } }));
              }}
            />
              )}
            />
            <Item
              title={t('plugins.channels.surface.routerRouteRecipe', 'Starts')}
              subtitle={summarizeRecipe(route.recipe)}
              accessoryOutsidePressable
              accessory={(
                <Button
                  variant="secondary"
                  title={t('plugins.channels.surface.routerRouteRecipeChoose', 'Choose recipe')}
                  busy={recipeSelection.pending && recipeRequestRef.current === index}
                  disabled={props.disabled || !recipeSelection.available || recipeSelection.pending}
                  onPress={() => {
                    recipeRequestRef.current = index;
                    recipeSelection.select();
                  }}
                />
              )}
            />
            {bindingSessionTargetPolicyRows({
              newSessionRow: 'whenEnabled',
              target: { kind: 'session', sessionId: route.id, policy: route.policy },
              admittedPrincipalIds: route.when.group === 'any'
                ? memberCandidates
                : target.principalGroups.find((group) => group.id === route.when.group)?.principalIds ?? [],
              retainedApprovalPrincipalIds: undefined,
              disabled: props.disabled,
              configureNewSessionAvailable: false,
              onChange: (transform) => updateRoute(index, (current) => {
                const next = transform({ kind: 'session', sessionId: current.id, policy: current.policy });
                return next.kind === 'session' ? { ...current, policy: next.policy as ThreadRouterRoute['policy'] } : current;
              }),
              onRetainApprovalPrincipalIds: () => undefined,
              onConfigureNewSession: () => undefined,
              t,
            })}
            </ItemGroup>
          </Stack>
        ))}
        <Button
          testID="channels-router-route-add"
          variant="secondary"
          title={t('plugins.channels.surface.routerRouteAdd', 'Add route')}
          busy={recipeSelection.pending && recipeRequestRef.current === 'new'}
          disabled={props.disabled || !recipeSelection.available || recipeSelection.pending}
          onPress={() => {
            recipeRequestRef.current = 'new';
            recipeSelection.select();
          }}
        />
        </Stack>
      </ItemGroup>
    </Stack>
  );
}

/** The one draft projection of an exact retained binding, online or offline. */
function bindingEditorDraftFromBinding(binding: ConversationBindingV1): BindingEditorDraft | undefined {
  const target = bindingEditorTargetFromBinding(binding);
  if (target === undefined) return undefined;
  const retainedApprovalPrincipalIds = binding.target.kind === 'session'
    && binding.target.policy.approvals.kind === 'enabled'
    ? binding.target.policy.approvals.principalIds
    : undefined;
  return {
    target,
    targetChanged: false,
    ...(retainedApprovalPrincipalIds === undefined ? {} : { retainedApprovalPrincipalIds }),
    endpointLabel: binding.endpoint.label ?? binding.endpoint.id,
    allowedPrincipalIds: binding.allowedPrincipalIds,
    ...(binding.defaultApprovalProfileId === undefined ? {} : { defaultApprovalProfileId: binding.defaultApprovalProfileId }),
    allowBotSenders: binding.allowBotSenders,
    inputMode: binding.inputMode,
    inboundDebounceMs: String(binding.inboundDebounceMs),
    linkPreviewPolicy: binding.linkPreviewPolicy,
    senderFeedback: binding.senderFeedback,
    enabled: binding.enabled,
  };
}

function removedBindingPrincipalIds(saved: ConversationBindingV1, draft: BindingEditorDraft) {
  return saved.allowedPrincipalIds.filter((principalId) => !draft.allowedPrincipalIds.includes(principalId));
}

/** The confirmation reads the input, so unchanged settings are omitted. */
function changedBindingSpeakers(draft: BindingEditorDraft, saved: ConversationBindingV1, resolvingAudience = false) {
  return {
    // A newly chosen bot needs `allowBotSenders` beside it, changed or not.
    ...(!resolvingAudience && draft.allowBotSenders === saved.allowBotSenders
      ? {} : { allowBotSenders: draft.allowBotSenders }),
    ...(draft.inputMode === saved.inputMode ? {} : { inputMode: draft.inputMode }),
  };
}

/** What the conversation is linked to, by name; its kind is the row's label. A Session is never named by its id. */
function useBindingEditorTargetLabel(target: BindingEditorTarget | undefined, t: Translate): string {
  const session = useSessionState(target?.kind === 'session' ? target.sessionId : null, { select: selectChannelsSessionTitle, includeActivity: false });
  const nameSession = useSessionReadTitle();
  if (target === undefined) return '';
  if (target.kind === 'threadRouter') {
    return t('plugins.channels.surface.routerTargetSummary', '{routes} routes, {groups} sender groups', {
      routes: target.routes.length,
      groups: target.principalGroups.length,
    });
  }
  if (target.kind === 'session') return nameSession(session, session.state);
  return target.kind === 'discussion' ? target.discussionId : target.automationId;
}

function bindingApprovalAudienceLabel(target: BindingEditorTarget, t: Translate): string {
  if (target.kind !== 'session' || target.policy.approvals.kind === 'off') {
    return t('plugins.channels.surface.bindingCreateApprovalsOff', 'Off');
  }
  if (target.policy.approvals.principalIds === undefined) {
    return t('plugins.channels.surface.bindingCreateApprovalsAudienceAll', 'Everyone who can write here');
  }
  return t(
    'plugins.channels.surface.bindingCreateApprovalsAudienceSelectedSummary',
    'Selected people: {principals}',
    { principals: target.policy.approvals.principalIds.join(', ') },
  );
}

function bindingInboundDelayLabel(value: number, t: Translate, locale: string): string {
  return value === 0 ? t('plugins.channels.surface.bindingEditDebounceNone', 'No delay') : formatDuration(value, t, locale);
}

function bindingEditorDebounceMs(value: string): number | undefined {
  if (!/^\d+$/.test(value)) return undefined;
  const parsed = Number(value);
  return isNonNegativeSafeInteger(parsed)
    ? parsed
    : undefined;
}

function isBindingEditorPrincipalCandidate(
  candidate: BindingCreatePrincipalCandidate,
): candidate is BindingEditorPrincipalCandidate {
  return candidate.kind === 'human' || candidate.kind === 'bot';
}

/**
 * A provider names some places only through their parent (a Telegram forum
 * topic carries its group's title). The label stays presentation; the
 * immutable id is the fallback when nothing better exists.
 */
function pairingPlaceLabel(endpoint: ConversationResolvedEndpointV1, t: Translate): string {
  if (endpoint.kind === 'thread' && endpoint.parentLabel !== undefined) {
    if (endpoint.label !== undefined) {
      return t('plugins.channels.surface.pairingNamedThreadInParent', '{topic} in {parent}', {
        topic: endpoint.label,
        parent: endpoint.parentLabel,
      });
    }
    return t('plugins.channels.surface.pairingThreadInParent', 'A topic in {parent}', { parent: endpoint.parentLabel });
  }
  return endpoint.label ?? endpoint.id;
}

function bindingCreateEndpointSelection(
  query: string,
  candidate: BindingCreateEndpointCandidate,
  kinds?: readonly ['thread'],
): BindingCreateEndpointSelection {
  // The resolver's display labels remain presentation-only. The guarded writer
  // receives the provider-authenticated identity and the exact query evidence,
  // including the kind filter the candidate was found under.
  if (kinds !== undefined) {
    return { ...bindingCreateEndpointSelection(query, candidate), kinds: [...kinds] };
  }
  const { kind, audience, id, parentId } = candidate;
  if (kind === 'direct') {
    return { query, selected: parentId === undefined ? { kind, audience, id } : { kind, audience, id, parentId } };
  }
  if (kind === 'shared') {
    return { query, selected: parentId === undefined ? { kind, audience, id } : { kind, audience, id, parentId } };
  }
  if (kind === 'thread') {
    return { query, selected: parentId === undefined ? { kind, audience, id } : { kind, audience, id, parentId } };
  }
  if (kind === 'githubIssue') {
    return { query, selected: parentId === undefined ? { kind, audience, id } : { kind, audience, id, parentId } };
  }
  return { query, selected: parentId === undefined ? { kind, audience, id } : { kind, audience, id, parentId } };
}

type BindingPrincipalChoice = Readonly<{ id: string; kind: string; label?: string }>;

/**
 * The allowed-sender choice for both the link journey and the conversation
 * editor: one multiple Select whose options are the senders already chosen
 * (kept from earlier searches, so each stays visible and can be unchecked)
 * followed by this search's other results.
 */
function BindingPrincipalChoices<Choice extends BindingPrincipalChoice>(props: Readonly<{
  testID: string;
  label: string;
  candidates: readonly Choice[];
  selected: readonly BindingPrincipalChoice[];
  disabled: boolean;
  onToggle: (choice: Choice) => void;
}>): React.ReactElement | null {
  const keyOf = (choice: BindingPrincipalChoice) => `${choice.kind}:${choice.id}`;
  const selectedKeys = new Set(props.selected.map(keyOf));
  const choices: readonly BindingPrincipalChoice[] = [
    ...props.selected,
    ...props.candidates.filter((candidate) => !selectedKeys.has(keyOf(candidate))),
  ];
  if (choices.length === 0) return null;
  return (
    <Form.Select
      testID={props.testID}
      label={props.label}
      multiple
      presentation="inline"
      disabled={props.disabled}
      options={choices.map((choice) => ({
        value: keyOf(choice),
        label: choice.label ?? choice.id,
        // A person's name leads; the address they write from is the fact that tells two apart.
        ...(choice.label !== undefined && choice.label !== choice.id ? { description: choice.id } : {}),
      }))}
      value={[...selectedKeys]}
      onChange={(next) => {
        const nextKeys = new Set(Array.isArray(next) ? next.map(String) : [String(next)]);
        const changed = choices.find((choice) => nextKeys.has(keyOf(choice)) !== selectedKeys.has(keyOf(choice)));
        if (changed === undefined) return;
        // A retained sender may not be in this search's results; it toggles off by its own identity.
        props.onToggle(props.candidates.find((entry) => keyOf(entry) === keyOf(changed)) ?? (changed as Choice));
      }}
    />
  );
}

function bindingCreatePrincipalSelection(
  query: string,
  candidate: BindingCreatePrincipalCandidate,
  previous?: BindingCreatePrincipalSelection,
): BindingCreatePrincipalSelection | undefined {
  if (candidate.kind !== 'human' && candidate.kind !== 'bot') return undefined;
  const selected = previous !== undefined && previous.selected.some((principal) => principal.id === candidate.id)
    ? previous.selected.filter((principal) => principal.id !== candidate.id)
    : [...(previous?.selected ?? []), {
      id: candidate.id,
      kind: candidate.kind,
      ...(previous === undefined || previous.query === query ? {} : { query }),
    }];
  if (selected.length === 0) return undefined;
  return {
    query: previous?.query ?? query,
    selected,
  };
}

function bindingCreateAutomationEffectLabel(
  execution: BindingCreateAutomationExecution,
  t: Translate,
): string {
  if (execution.targetType === null) {
    return t(
      'plugins.channels.surface.bindingCreateAutomationEffectWorkflow',
      'A message from the allowed sender starts this Workflow, which runs its configured workflow.',
    );
  }
  if (execution.targetType === 'new_session') {
    return t(
      'plugins.channels.surface.bindingCreateAutomationEffectNewSession',
      'A message from the allowed sender starts this Workflow, which creates a new Session on its assigned machine.',
    );
  }
  if (execution.targetType === 'existing_session') {
    return t(
      'plugins.channels.surface.bindingCreateAutomationEffectExistingSession',
      'A message from the allowed sender starts this Workflow, which sends work into the existing Session it targets.',
    );
  }
  return t(
    'plugins.channels.surface.bindingCreateAutomationEffectExecutionRun',
    'A message from the allowed sender starts this Workflow, which runs its configured execution run on its assigned machine.',
  );
}


/**
 * A step's one action row: Back leads, Cancel and the step's primary close it. A step whose
 * choice advances it (picking a conversation) has no primary.
 */
function BindingCreateStepActions(props: Readonly<{
  onBack?: () => void;
  onCancel: () => void;
  /** Names the way out when there is nothing left to cancel. */
  cancelTitle?: string;
  cancelBusy?: boolean;
  disabled: boolean;
  backDisabled?: boolean;
  primary?: React.ReactNode;
  t: Translate;
}>): React.ReactElement {
  return (
    <Row gap="small" align="center" justify="space-between" wrap testID="channels-binding-create-step-actions">
      {props.onBack === undefined ? <Stack /> : (
        <Button
          title={props.t('plugins.channels.surface.bindingCreateBack', 'Back')}
          variant="plain"
          disabled={props.disabled || props.backDisabled === true}
          onPress={props.onBack}
        />
      )}
      {/* On a phone this pair can take its own line; it keeps to the closing side there. */}
      <Row gap="small" align="center" justify="flex-end" style={{ flexGrow: 1 }}>
        <Button
          title={props.cancelTitle ?? props.t('plugins.channels.surface.bindingCreateCancel', 'Cancel')}
          variant="plain"
          busy={props.cancelBusy === true}
          disabled={props.disabled}
          onPress={props.onCancel}
        />
        {props.primary}
      </Row>
    </Row>
  );
}

/**
 * The remaining minutes and zero-padded seconds are facts; `m` and `s` are
 * English words. One bounded pattern key hands the abbreviations, their order
 * and their spacing to the locale, so a non-English reader is not shown
 * English units inside an otherwise translated pairing step.
 */
function formatPairingCountdown(remainingMs: number, t: Translate): string {
  const totalSeconds = Math.max(0, Math.ceil(remainingMs / MILLISECONDS_PER_SECOND));
  return t('plugins.channels.surface.bindingCreatePairingCountdown', '{minutes}m {seconds}s', {
    minutes: Math.floor(totalSeconds / 60),
    seconds: String(totalSeconds % 60).padStart(2, '0'),
  });
}

/**
 * Resource time is authoritative at read; this local timer only projects its
 * bounded remaining duration and the moment it reaches zero. The rendered
 * countdown never becomes a live-region announcement; the expiry transition it
 * reports is presented through the existing pairing Banner, which is the one
 * announcement owner for this surface.
 *
 * The daemon still owns real expiry. Reaching zero only stops offering a token,
 * link, and deep link the provider will no longer honour, so the person is not
 * left holding a challenge that silently cannot complete.
 */
function usePairingExpiryCountdown(input: Readonly<{
  expiresAt?: number;
  observedAt?: number;
  active: boolean;
  t: Translate;
}>): Readonly<{ countdown?: string; expired: boolean }> {
  const { active: presented } = usePluginSurfaceActivity();
  const [remainingMs, setRemainingMs] = React.useState<number | undefined>();
  const deadline = React.useRef<{ expiresAt: number; observedAt: number; localExpiry: number } | undefined>(undefined);

  React.useEffect(() => {
    if (!input.active || input.expiresAt === undefined || input.observedAt === undefined) {
      deadline.current = undefined;
      setRemainingMs(undefined);
      return;
    }
    if (deadline.current?.expiresAt !== input.expiresAt || deadline.current.observedAt !== input.observedAt) {
      deadline.current = { expiresAt: input.expiresAt, observedAt: input.observedAt,
        localExpiry: Date.now() + Math.max(0, input.expiresAt - input.observedAt) };
    }
    if (!presented) return;
    const { localExpiry } = deadline.current;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    const update = () => {
      const remaining = Math.max(0, localExpiry - Date.now());
      setRemainingMs(remaining);
      if (remaining > 0) timeout = setTimeout(update, Math.min(1_000, remaining));
    };
    update();
    return () => {
      if (timeout !== undefined) clearTimeout(timeout);
    };
  }, [input.active, input.expiresAt, input.observedAt, presented]);

  if (remainingMs === undefined) return { expired: false };
  if (remainingMs <= 0) return { expired: true };
  return { countdown: formatPairingCountdown(remainingMs, input.t), expired: false };
}

/**
 * One client-generated opaque create-request key per pairing attempt. The
 * daemon rejoins the exact challenge this key created after a response loss,
 * and unknown-outcome recovery matches it exactly, so a second device's
 * superseding challenge can never be adopted by this device. The 128-bit
 * random identity uses the same platform capability as the daemon-side
 * pairing helpers; when it is unavailable the create is refused instead of
 * degrading to a guessable or colliding key.
 */
const PAIRING_REQUEST_ID_RANDOM_BYTES = 16;
function createPairingRequestId(): string | null {
  const cryptoRef = globalThis.crypto;
  if (cryptoRef?.getRandomValues === undefined) return null;
  try {
    const bytes = new Uint8Array(PAIRING_REQUEST_ID_RANDOM_BYTES);
    cryptoRef.getRandomValues(bytes);
    let identity = '';
    for (const byte of bytes) identity += byte.toString(16).padStart(2, '0');
    return `pairing-request-${identity}`;
  } catch {
    // A present-but-unavailable runtime entropy source is the same typed
    // unavailability as an absent one; never fall back to time/counters.
    return null;
  }
}

/**
 * An ambiguous create is resolved only through a fresh manager projection.
 * Recovery matches the exact client-generated request key this create sent —
 * never merely a connection and revision — so the challenge this request
 * created is restored without adopting a challenge another device's create
 * superseded it with, and without making a binding decision or accepting a
 * proposal automatically.
 */
function BindingCreatePairingRecovery(props: Readonly<{
  connectionId: string;
  pairingRequestId: string;
  onRecovered: (pairing: BindingCreatePairingContext, deepLinkUrl: string | null) => void;
  onNotFound: () => void;
  t: Translate;
}>): React.ReactElement {
  const { resource, refresh } = useLivePluginResource(CHANNELS_PAIRING_RESOURCE);
  const parsedResource = React.useMemo(
    () => (resource.value === undefined ? undefined : parsePairingResource(resource.value)),
    [resource.value],
  );
  const pairing = parsedResource?.kind === 'ready' ? parsedResource.pairing : undefined;
  const matchingChallenge = pairing?.challenges.find((challenge) => (
    challenge.connectionId === props.connectionId
    && challenge.pairingRequestId === props.pairingRequestId
  ));
  const recoveryStartedRef = React.useRef(false);
  const onReconciled = React.useCallback(() => {
    if (pairing !== undefined && matchingChallenge !== undefined) {
      props.onRecovered({
        generationId: pairing.generationId,
        challengeId: matchingChallenge.challengeId,
        expiresAt: matchingChallenge.expiresAt,
        ...(matchingChallenge.webhookPairing === undefined ? {} : { webhookPairing: matchingChallenge.webhookPairing }),
      }, matchingChallenge.deepLinkUrl);
      return;
    }
    props.onNotFound();
  }, [matchingChallenge, pairing, props]);
  const requestReread = useExplicitFreshRereadAfterUnknownOutcome({
    outcomeUnknown: true,
    resource,
    onRefresh: refresh,
    onReconciled,
  });

  React.useEffect(() => {
    if (recoveryStartedRef.current) return;
    recoveryStartedRef.current = true;
    requestReread();
  }, [requestReread]);

  if (resource.value === undefined && resource.pending === 'initial') {
    return (
      <LoadingState
        title={props.t('plugins.channels.surface.bindingCreatePairingLoadingTitle', 'Getting the code')}
        description={props.t(
          'plugins.channels.surface.bindingCreatePairingLoadingDescription',
          'Your machine is answering.',
        )}
      />
    );
  }
  if (parsedResource?.kind === 'invalid') {
    return (
      <ErrorState
        title={props.t('plugins.channels.surface.bindingCreatePairingUnavailableTitle', 'Couldn’t check the code')}
        description={props.t(
          'plugins.channels.surface.bindingCreatePairingInvalidDescription',
          'Your machine sent something Happier can’t read. Check again.',
        )}
        action={(
          <Action.Refresh
            title={props.t('plugins.channels.surface.bindingCreatePairingRefresh', 'Check again')}
            onRefresh={requestReread}
          />
        )}
      />
    );
  }
  return (
    <Banner
      tone="warning"
      title={props.t('plugins.channels.surface.bindingCreatePairingUnknownTitle', 'Couldn’t confirm the last step')}
      description={props.t(
        'plugins.channels.surface.bindingCreatePairingUnknownDescription',
        'It may have worked. Check again before you go on.',
      )}
      action={(
        <Action.Refresh
          title={props.t('plugins.channels.surface.bindingCreatePairingRefresh', 'Check again')}
          onRefresh={requestReread}
        />
      )}
    />
  );
}

/** The link for another device to scan. On a phone the person opens it right there, so no code stands in the way. */
function PairingScan(props: Readonly<{ url: string; label?: string; t: Translate }>): React.ReactElement {
  const { platform } = useSurfaceContext();
  const [width, setWidth] = React.useState<number>();
  // The measured width decides; before the first measurement a phone platform stands in.
  const onPhone = width === undefined
    ? platform === 'ios' || platform === 'android'
    : resolveHappierViewportClass({ width, height: width }) === 'compact';
  return (
    <Stack onLayout={(event) => setWidth(event.nativeEvent.layout.width)}>
      {onPhone ? null : (
        <Stack gap="medium" align="flex-start">
          <QRCode testID="channels-binding-create-pairing-qr" data={props.url} size={180} />
          <Text tone="secondary" value={props.label ?? props.t('plugins.channels.surface.bindingCreatePairingScan', 'Scan with your phone')} />
        </Stack>
      )}
    </Stack>
  );
}

/** The three places one Telegram bot can serve, each with the one thing the person does to send its code from there. */
function TelegramPairingPlaces(props: Readonly<{
  privateUrl: string;
  group: NonNullable<ReturnType<typeof readTelegramPairingLink>>;
  /** The kind of place the bot already belongs to; the others can't use the code. */
  only: 'private' | 'group' | undefined;
  onCopy: (value: string) => void;
  onOpen: (url: string) => void;
  t: Translate;
}>): React.ReactElement {
  const copyLink = props.t('plugins.channels.surface.bindingCreatePairingCopyLink', 'Copy link');
  const linkRow = (title: string, hint: string, openTitle: string, url: string, testID: string) => (
    <Item
      testID={testID}
      title={title}
      subtitle={hint}
      accessoryWraps
      accessoryOutsidePressable
      accessory={(
        <Row gap="small" wrap>
          <Button size="small" variant="plain" title={copyLink} accessibilityLabel={`${copyLink}: ${title}`} onPress={() => props.onCopy(url)} />
          <Button size="small" variant="secondary" title={openTitle} onPress={() => props.onOpen(url)} />
        </Row>
      )}
    />
  );
  return (
    <Stack gap="large">
      {props.only === 'group' ? null : (
        <ItemGroup surface="sheet">
          {linkRow(
            props.t('plugins.channels.surface.bindingCreatePrivateChat', 'Private chat'),
            props.t('plugins.channels.surface.bindingCreateTelegramPrivateHint', 'Open your bot and press Start.'),
            props.t('plugins.channels.surface.bindingCreateTelegramOpen', 'Open Telegram'),
            props.privateUrl,
            'channels-binding-create-telegram-private',
          )}
        </ItemGroup>
      )}
      {props.only === 'private' ? null : (
        <ItemGroup
          title={props.t('plugins.channels.surface.bindingCreateTelegramGroups', 'Group or topic')}
          description={props.t(
            'plugins.channels.surface.bindingCreateTelegramLimits',
            'In groups, the bot only gets commands and replies to it, unless you turn off its privacy mode in @BotFather before you add it. If Telegram turns the group into a supergroup, link it again.',
          )}
        >
          {linkRow(
            props.t('plugins.channels.surface.bindingCreateGroup', 'The whole group'),
            props.t('plugins.channels.surface.bindingCreateTelegramGroupHint', 'Choose a group. The bot joins it and gets the code there.'),
            props.t('plugins.channels.surface.bindingCreateTelegramAddToGroup', 'Add to a group'),
            props.group.groupLinkUrl,
            'channels-binding-create-telegram-group',
          )}
          <Item
            testID="channels-binding-create-telegram-topic"
            title={props.t('plugins.channels.surface.bindingCreateTelegramTopic', 'One topic')}
            subtitle={props.t(
              'plugins.channels.surface.bindingCreateTelegramTopicHint',
              'In Telegram, add the bot to the group yourself. Then send this command inside the topic.',
            )}
            accessoryWraps
            accessoryOutsidePressable
            accessory={(
              <Row gap="small" wrap>
                <Button
                  size="small"
                  variant="secondary"
                  title={props.t('plugins.channels.surface.bindingCreatePairingCopyCommand', 'Copy command')}
                  onPress={() => props.onCopy(props.group.groupCommand)}
                />
              </Row>
            )}
          >
            <Stack style={{ paddingTop: 6 }}>
              <Text variant="code" selectable value={props.group.groupCommand} />
            </Stack>
          </Item>
        </ItemGroup>
      )}
      {props.only === 'group' ? null : (
        <PairingScan
          url={props.privateUrl}
          label={props.t('plugins.channels.surface.bindingCreateTelegramScan', 'Scan to open the private chat on your phone')}
          t={props.t}
        />
      )}
    </Stack>
  );
}

/**
 * A pairing handoff retains only the Action-issued identifiers and expiry.
 * The authenticated pairing Resource remains the current source for token,
 * deep link, proposal, endpoint presentation, and frozen finalize inputs.
 */
function BindingCreatePairingHandoff(props: Readonly<{
  pairing: BindingCreatePairingContext;
  /** What the Home does with the code, for a connection that receives through it. */
  webhookOffer: ReturnType<typeof useWebhookPairingOffer>;
  /** What the conversation will be linked to. */
  target: ReviewFact;
  /** Starts over with a new code; `true` also lets go of a wrong person who already sent one. */
  onNewCode: (replacePairedSender?: true) => void;
  signal: AbortSignal;
  onBindingsRefresh: () => void;
  /** Invoked with the finalize-returned binding id when review can continue. */
  onCompleted?: (bindingId: string) => void;
  onClose: () => void;
  t: Translate;
}>): React.ReactElement {
  const hostApi = usePluginHostApi();
  const { resource, refresh } = useLivePluginResource(CHANNELS_PAIRING_RESOURCE);
  const finalizeAction = useExecutePluginAction(CONVERSATION_MANAGEMENT_ACTION_IDS_V1.connectionPairingFinalize);
  const cancelAction = useExecutePluginAction(CONVERSATION_MANAGEMENT_ACTION_IDS_V1.connectionPairingCancel);
  const [feedback, setFeedback] = React.useState<
    | 'completed'
    | BindingTargetVerificationFeedback
    | 'expired'
    | 'restarted'
    | 'unavailable'
    | 'confirmFailed'
    | undefined
  >();
  const [confirming, setConfirming] = React.useState(false);
  /**
   * The finalizer owns enablement; retain its result for completion copy and
   * review of exactly the created binding.
   */
  const [completedBinding, setCompletedBinding] = React.useState<Pick<ConversationBindingV1, 'id' | 'enabled'> | undefined>();
  const mountedRef = React.useRef(true);
  const parsedResource = React.useMemo(
    () => (resource.value === undefined ? undefined : parsePairingResource(resource.value)),
    [resource.value],
  );
  const pairing = parsedResource?.kind === 'ready' ? parsedResource.pairing : undefined;
  const generationMatches = pairing?.generationId === props.pairing.generationId;
  const challenge = generationMatches
    ? pairing.challenges.find((candidate) => candidate.challengeId === props.pairing.challengeId)
    : undefined;
  const proposal = generationMatches
    ? pairing.proposals.find((candidate) => candidate.challengeId === props.pairing.challengeId)
    : undefined;
  const outcomeUnknown = finalizeAction.execution.status === 'outcomeUnknown'
    || cancelAction.execution.status === 'outcomeUnknown';
  const actionLocked = outcomeUnknown
    || confirming
    || finalizeAction.execution.status === 'pending'
    || cancelAction.execution.status === 'pending';
  const challengeExpiry = usePairingExpiryCountdown({
    expiresAt: challenge?.expiresAt,
    observedAt: pairing?.observedAt,
    active: challenge !== undefined && feedback !== 'completed',
    t: props.t,
  });

  React.useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const onOutcomeReconciled = React.useCallback(() => {
    finalizeAction.reset();
    cancelAction.reset();
  }, [cancelAction.reset, finalizeAction.reset]);
  const requestPairingReread = useExplicitFreshRereadAfterUnknownOutcome({
    outcomeUnknown,
    resource,
    onRefresh: refresh,
    onReconciled: onOutcomeReconciled,
  });

  const finalizePairing = React.useCallback(async () => {
    if (pairing === undefined
      || proposal === undefined
      || proposal.state !== 'proposed'
      || actionLocked
      || props.signal.aborted) {
      return;
    }
    const parsedInput = ConversationPairingFinalizeInputV1Schema.safeParse({
      generationId: pairing.generationId,
      proposalId: proposal.proposalId,
      connectionId: proposal.connectionId,

      // The daemon owns this opaque proposal identifier. Reusing it is the
      // stable idempotency key; the UI never invents a second pairing key.
      finalizeIdempotencyKey: proposal.proposalId,
    });
    if (!parsedInput.success) {
      setFeedback('unavailable');
      return;
    }
    setFeedback(undefined);
    // The Home stops waiting for another sender before the link can exist.
    setConfirming(true);
    const confirmed = await props.webhookOffer.confirm(props.pairing.webhookPairing, proposal.proofEndpoint, proposal.principalId);
    if (!mountedRef.current || props.signal.aborted) return;
    setConfirming(false);
    if (!confirmed) {
      setFeedback('confirmFailed');
      return;
    }
    const settled = await finalizeAction.execute(parsedInput.data);
    if (!mountedRef.current || props.signal.aborted) return;
    if (settled.status !== 'success') {
      if (settled.status === 'error') setFeedback('unavailable');
      return;
    }
    const result = ConversationPairingFinalizeResultV1Schema.safeParse(settled.result);
    if (!result.success) {
      setFeedback('unavailable');
      return;
    }
    if (result.data.kind === 'created' || result.data.kind === 'rejoined') {
      setCompletedBinding({ id: result.data.binding.id, enabled: result.data.binding.enabled });
      setFeedback('completed');
      props.onBindingsRefresh();
      refresh();
      return;
    }
    if (result.data.kind === 'notVerified') {
      setFeedback(bindingTargetVerificationFeedback(result.data.reason));
      return;
    }
    setFeedback(result.data.kind === 'expired'
      ? 'expired'
      : result.data.kind === 'restarted'
        ? 'restarted'
        : 'unavailable');
    refresh();
  }, [actionLocked, finalizeAction, pairing, proposal, props, refresh]);

  const cancelPairing = React.useCallback(async (onCancelled: () => void) => {
    if (pairing === undefined || actionLocked || props.signal.aborted) return;
    const input = challenge === undefined
      ? proposal === undefined || proposal.state !== 'proposed'
        ? undefined
        : { generationId: pairing.generationId, proposalId: proposal.proposalId }
      : { generationId: pairing.generationId, challengeId: challenge.challengeId };
    if (input === undefined) return;
    const parsedInput = ConversationPairingCancelInputV1Schema.safeParse(input);
    if (!parsedInput.success) {
      setFeedback('unavailable');
      return;
    }
    setFeedback(undefined);
    const settled = await cancelAction.execute(parsedInput.data);
    if (!mountedRef.current || props.signal.aborted) return;
    if (settled.status !== 'success') {
      if (settled.status === 'error') setFeedback('unavailable');
      return;
    }
    const result = ConversationPairingCancelResultV1Schema.safeParse(settled.result);
    if (!result.success) {
      setFeedback('unavailable');
      return;
    }
    if (result.data.kind === 'cancelled') {
      onCancelled();
      return;
    }
    if (result.data.reason === 'bindingCreated') {
      setFeedback('completed');
      props.onBindingsRefresh();
      refresh();
      return;
    }
    setFeedback(result.data.reason === 'restarted' ? 'restarted' : 'unavailable');
    refresh();
  }, [actionLocked, cancelAction, challenge, pairing, proposal, props, refresh]);

  const retryAction = (
    <Action.Refresh
      title={props.t('plugins.channels.surface.bindingCreatePairingRefresh', 'Check again')}
      onRefresh={requestPairingReread}
    />
  );

  // The machine announces a sent code, a finished link and a code that ran out by itself. Only where that
  // announcement is missing does the person have to ask.
  const checkAgain = resource.subscription === 'unsupported' || resourceFreshnessNoticeApplies(resource) ? retryAction : null;
  const createNewCode = (
    <Button
      testID="channels-binding-create-pairing-create-new"
      title={props.t('plugins.channels.surface.bindingCreatePairingCreateNew', 'Create new code')}
      onPress={() => props.onNewCode()}
    />
  );
  const cancelActions = (primary?: React.ReactNode) => (
    <BindingCreateStepActions
      disabled={actionLocked}
      cancelBusy={cancelAction.execution.status === 'pending'}
      onCancel={() => { void cancelPairing(props.onClose); }}
      primary={primary}
      t={props.t}
    />
  );
  const closeActions = (primary?: React.ReactNode) => (
    <BindingCreateStepActions
      disabled={false}
      cancelTitle={props.t('plugins.channels.surface.bindingCreatePairingClose', 'Close')}
      onCancel={props.onClose}
      primary={primary}
      t={props.t}
    />
  );
  const wrongPersonTitle = props.t('plugins.channels.surface.bindingCreatePairingNewCode', 'Not this person, new code');

  if (resource.value === undefined) {
    return resource.pending === 'initial' ? (
      <LoadingState
        title={props.t('plugins.channels.surface.bindingCreatePairingLoadingTitle', 'Getting the code')}
        description={props.t(
          'plugins.channels.surface.bindingCreatePairingLoadingDescription',
          'Your machine is answering.',
        )}
      />
    ) : (
      <Stack gap="small">
        <ErrorState
          title={props.t('plugins.channels.surface.bindingCreatePairingUnavailableTitle', 'Couldn’t check the code')}
          description={props.t(
            'plugins.channels.surface.bindingCreatePairingUnavailableDescription',
            'Create a new code to go on.',
          )}
          action={retryAction}
        />
        {closeActions(createNewCode)}
      </Stack>
    );
  }
  if (parsedResource?.kind === 'invalid') {
    return (
      <ErrorState
        title={props.t('plugins.channels.surface.bindingCreatePairingUnavailableTitle', 'Couldn’t check the code')}
        description={props.t(
          'plugins.channels.surface.bindingCreatePairingInvalidDescription',
          'Your machine sent something Happier can’t read. Check again.',
        )}
        action={retryAction}
      />
    );
  }
  if (!generationMatches) {
    return (
      <Stack gap="small">
        <Banner
          tone="warning"
          title={props.t('plugins.channels.surface.bindingCreatePairingRestartedTitle', 'This code no longer works')}
          description={props.t(
            'plugins.channels.surface.bindingCreatePairingRestartedDescription',
            'Your machine restarted before anyone sent it. Create a new code.',
          )}
        />
        {closeActions(createNewCode)}
      </Stack>
    );
  }

  const encryptedKeptStartRefusal = feedback === 'encryptedKeptStartUnsupported'
    ? encryptedKeptStartUnsupportedCopy(props.t)
    : null;
  const feedbackContent = feedback === undefined ? null : encryptedKeptStartRefusal ? (
    <Banner
      tone="warning"
      title={encryptedKeptStartRefusal[0]}
      description={encryptedKeptStartRefusal[1]}
    />
  ) : feedback === 'completed' ? (
    <Status
      tone="secondary"
      label={completedBinding?.enabled === true
        ? props.t('plugins.channels.surface.bindingCreatePairingCompletedEnabled', 'This conversation is linked and turned on.')
        : props.t(
          'plugins.channels.surface.bindingCreatePairingCompletedPaused',
          'This conversation is linked but paused. Review it, then turn it on.',
        )}
    />
  ) : (
    <Banner
      tone="warning"
      title={feedback === 'targetResultDeliveryUnavailable'
        ? props.t(
          'plugins.channels.surface.bindingCreateResultDeliveryUnavailableTitle',
          'This Workflow cannot return a final result',
        )
        : feedback === 'targetNotVerified'
        ? props.t('plugins.channels.surface.bindingCreateTargetNotVerifiedTitle', 'The selected target is no longer available')
        : feedback === 'expired'
          ? props.t('plugins.channels.surface.bindingCreatePairingExpiredTitle', 'The code has run out')
          : feedback === 'restarted'
            ? props.t('plugins.channels.surface.bindingCreatePairingRestartedTitle', 'This code no longer works')
            : feedback === 'confirmFailed'
              ? props.t('plugins.channels.surface.bindingCreatePairingConfirmFailedTitle', 'Couldn’t confirm this person')
              : props.t('plugins.channels.surface.bindingCreatePairingUnavailableTitle', 'Couldn’t check the code')}
      description={feedback === 'targetResultDeliveryUnavailable'
        ? props.t(
          'plugins.channels.surface.bindingCreateResultDeliveryUnavailableDescription',
          'Choose “Do not reply” to save. The Workflow still runs, but it can’t answer in the conversation.',
        )
        : feedback === 'targetNotVerified'
        ? props.t('plugins.channels.surface.bindingCreateTargetNotVerifiedDescription', 'Choose a current target before trying again.')
        : feedback === 'confirmFailed'
        ? props.t('plugins.channels.surface.bindingCreatePairingConfirmFailedDescription', 'Nothing was linked. Try again.')
        : props.t(
          'plugins.channels.surface.bindingCreatePairingUnavailableDescription',
          'Create a new code to go on.',
        )}
      {...(feedback === 'confirmFailed' ? {} : { action: retryAction })}
    />
  );
  const unknownOutcome = outcomeUnknown ? (
    <Banner
      tone="warning"
      title={props.t('plugins.channels.surface.bindingCreatePairingUnknownTitle', 'Couldn’t confirm the last step')}
      description={props.t(
        'plugins.channels.surface.bindingCreatePairingUnknownDescription',
        'It may have worked. Check again before you go on.',
      )}
      action={retryAction}
    />
  ) : null;

  if (feedback === 'completed' || proposal?.state === 'finalized') {
    return (
      <Stack gap="small">
        {feedbackContent}
        {closeActions(
          <Button
            testID="channels-binding-create-pairing-review-enable"
            title={completedBinding?.enabled === true
              ? props.t('plugins.channels.surface.bindingCreatePairingReview', 'Review conversation')
              : props.t('plugins.channels.surface.bindingCreatePairingReviewEnable', 'Review and enable')}
            onPress={() => {
              if (completedBinding !== undefined && props.onCompleted !== undefined) {
                props.onCompleted(completedBinding.id);
                return;
              }
              props.onClose();
            }}
          />,
        )}
      </Stack>
    );
  }
  if (proposal?.state === 'finalizing') {
    return (
      <Stack gap="small">
        {unknownOutcome}
        <Status tone="neutral" label={props.t('plugins.channels.surface.bindingCreatePairingFinalizing', 'Linking this conversation')} />
        {checkAgain}
      </Stack>
    );
  }
  if (proposal?.state === 'proposed') {
    return (
      <Stack gap="small">
        {unknownOutcome}
        {feedbackContent}
        <Heading level={2} value={props.t('plugins.channels.surface.bindingCreatePairingProposal', 'Someone sent the code')} />
        {/*
          The proof names who sent the code and where, nothing more. In a shared
          place that is whoever posted it first, so the owner checks the person
          before finalizing. A private chat's title is that person's name.
        */}
        <Text
          tone="secondary"
          value={proposal.proofEndpoint.audience === 'shared'
            ? props.t(
              'plugins.channels.surface.bindingCreatePairingProposalShared',
              'This is whoever sent the code in {place}. Link it only if it is the person you expect; otherwise cancel and start again.',
              { place: pairingPlaceLabel(proposal.proofEndpoint, props.t) },
            )
            : props.t(
              'plugins.channels.surface.bindingCreatePairingProposalPrivate',
              'This is who sent the code in a private message. Link it only if it is the person you expect.',
            )}
        />
        <ItemGroup title={props.t('plugins.channels.surface.bindingCreateSummary', 'Summary')}>
          <Item
            title={props.t('plugins.channels.surface.bindingCreatePairingSender', 'Sent by')}
            subtitle={proposal.principalLabel !== undefined
              ? `${proposal.principalLabel} · ${proposal.principalId}`
              : proposal.proofEndpoint.audience === 'direct' && proposal.endpointLabel !== null
                ? `${proposal.endpointLabel} (${proposal.principalId})`
                : proposal.principalId}
            {...(proposal.proofEndpoint.audience === 'shared' && props.pairing.webhookPairing === undefined ? {} : {
              accessoryWraps: true,
              accessoryOutsidePressable: true,
              accessory: (
                <Button
                  size="small"
                  title={wrongPersonTitle}
                  variant="secondary"
                  disabled={actionLocked}
                  onPress={() => cancelPairing(() => props.onNewCode(true))}
                />
              ),
            })}
          />
          <Item
            title={props.t('plugins.channels.surface.bindingCreatePairingSentIn', 'Sent in')}
            subtitle={proposal.proofEndpoint.audience === 'direct'
              ? props.t('plugins.channels.surface.bindingCreatePairingSentInPrivate', 'A private message')
              : pairingPlaceLabel(proposal.proofEndpoint, props.t)}
          />
          <Item title={props.target.label} subtitle={props.target.value} />
        </ItemGroup>
        {proposal.proofEndpoint.audience !== 'shared' || props.pairing.webhookPairing === undefined ? null : (
          <Text
            tone="secondary"
            value={props.t(
              'plugins.channels.surface.bindingCreatePairingOthersLater',
              'At first, only this person can write here. You can add others later under “Allowed senders” in the “Plugin webhooks” settings.',
            )}
          />
        )}
        {checkAgain}
        {cancelActions(
          <Button
            title={props.t('plugins.channels.surface.bindingCreatePairingFinalize', 'Link conversation')}
            busy={confirming || finalizeAction.execution.status === 'pending'}
            disabled={actionLocked}
            onPress={finalizePairing}
          />,
        )}
      </Stack>
    );
  }
  const offer = props.webhookOffer.state;
  const remaining = (
    <Text
      testID="channels-binding-create-pairing-countdown"
      tone="secondary"
      value={`${props.t('plugins.channels.surface.bindingCreatePairingExpiresIn', 'Expires in')} ${challengeExpiry.countdown ?? ''}`}
    />
  );
  const waiting = (
    <Status
      tone="neutral"
      label={props.t('plugins.channels.surface.bindingCreatePairingWaiting', 'Waiting for the code')}
    />
  );
  // The bot takes the code only behind this command, so the person copies both together.
  const command = challenge === undefined ? '' : `/pair ${challenge.manualToken}`;
  const telegramGroup = props.pairing.webhookPairing === undefined
    ? null : readTelegramPairingLink(challenge?.deepLinkUrl ?? null);
  // Once a person confirmed a place, only that kind of place can still use a code. Telegram group ids are negative.
  const telegramPlace = offer.kind !== 'chat' || !offer.confirmed ? undefined
    : offer.chatId.startsWith('-') ? 'group' as const : 'private' as const;
  const copyRow = (label: string, value: string, copyTitle: string, testID?: string) => (
    <Item
      title={label}
      accessoryOutsidePressable
      accessory={<Button size="small" variant="secondary" title={copyTitle} onPress={() => hostApi.writeClipboard(value)} />}
    >
      <Text {...(testID === undefined ? {} : { testID })} variant="code" selectable value={value} />
    </Item>
  );
  if (challenge !== undefined && !challengeExpiry.expired && offer.kind === 'offering') {
    return <LoadingState title={props.t('plugins.channels.surface.bindingCreatePairingOffering', 'Getting your code ready')} />;
  }
  if (challenge !== undefined && !challengeExpiry.expired && offer.kind === 'failed') {
    return (
      <Stack gap="small">
        <Banner
          testID="channels-binding-create-pairing-offer-failed"
          tone="warning"
          title={props.t('plugins.channels.surface.bindingCreatePairingOfferFailedTitle', 'The code isn’t ready yet')}
          description={props.t(
            'plugins.channels.surface.bindingCreatePairingOfferFailedDescription',
            'Your Home doesn’t know this code, so it ignores messages to this bot. Try again.',
          )}
          action={(
            <Button
              variant="secondary"
              title={props.t('plugins.channels.surface.tryAgain', 'Try again')}
              onPress={() => { void props.webhookOffer.offer({
                pairing: props.pairing.webhookPairing, deepLinkUrl: challenge.deepLinkUrl, expiresAt: challenge.expiresAt,
              }); }}
            />
          )}
        />
        {cancelActions()}
      </Stack>
    );
  }
  // A challenge whose bounded lifetime has run out is expired here, without
  // waiting for a Resource reread: keeping the token, link, and deep link on
  // screen would keep offering a completion the provider will refuse.
  if (challenge !== undefined && !challengeExpiry.expired && challenge.proofEndpoint !== undefined) {
    // Shared proof: the code is posted where the destination's people can see
    // it. There is no private link or QR, because either would move the proof
    // somewhere the challenge does not accept.
    const place = pairingPlaceLabel(challenge.proofEndpoint, props.t);
    return (
      <Stack gap="small" testID="channels-binding-create-pairing-shared">
        {unknownOutcome}
        {feedbackContent}
        <Heading
          level={2}
          value={props.t('plugins.channels.surface.bindingCreatePairingSharedTitle', 'Send the code in {place}', { place })}
        />
        <Text
          tone="secondary"
          value={props.t(
            'plugins.channels.surface.bindingCreatePairingSharedDescription',
            'Post this as a new message, not as a reply. A code sent anywhere else is ignored.',
          )}
        />
        {remaining}
        <ItemGroup title={props.t('plugins.channels.surface.bindingCreatePairingToken', 'Code')}>
          {copyRow(
            props.t('plugins.channels.surface.bindingCreatePairingToken', 'Code'),
            command,
            props.t('plugins.channels.surface.bindingCreatePairingCopyCommand', 'Copy command'),
            'channels-binding-create-pairing-command',
          )}
          <Item title={props.target.label} subtitle={props.target.value} />
        </ItemGroup>
        <Banner
          tone="secondary"
          title={props.t('plugins.channels.surface.bindingCreatePairingSharedRaceTitle', 'Anyone in {place} can see this code', { place })}
          description={props.t(
            'plugins.channels.surface.bindingCreatePairingSharedRaceDescription',
            'Whoever sends it first is proposed. You see who it was, and nothing is turned on until you approve them.',
          )}
        />
        {waiting}
        {checkAgain}
        {cancelActions()}
      </Stack>
    );
  }
  if (challenge !== undefined && !challengeExpiry.expired) {
    return (
      <Stack gap="small">
        {unknownOutcome}
        {feedbackContent}
        <Heading level={2} value={telegramGroup !== null
          ? props.t('plugins.channels.surface.bindingCreateTelegramTitle', 'Where should people write to your bot?')
          : props.t('plugins.channels.surface.bindingCreatePairingChallengeTitle', 'Send the code to your bot')} />
        <Text
          tone="secondary"
          value={telegramGroup !== null ? props.t(
            'plugins.channels.surface.bindingCreateTelegramDescription',
            'Choose one; this bot serves only that place. When the code arrives, you see who sent it and where. Nothing is linked until you confirm.',
          ) : challenge.deepLinkUrl === null
            ? props.t('plugins.channels.surface.bindingCreatePairingCodeInstruction', 'Send this code to your bot in a private message.')
            : props.t(
              'plugins.channels.surface.bindingCreatePairingLinkInstruction',
              'Open the link and start the chat there. Or send the code to your bot yourself, in a private message.',
            )}
        />
        {offer.kind !== 'chat' ? null : (
          <Banner
            testID="channels-binding-create-pairing-chat-known"
            tone="secondary"
            title={props.t('plugins.channels.surface.bindingCreatePairingChatKnownTitle', 'Only chat {chat} can use this code', { chat: offer.chatId })}
            description={offer.confirmed
              ? telegramGroup !== null && offer.chatId.startsWith('-') ? undefined : props.t(
                'plugins.channels.surface.bindingCreatePairingChatConfirmedDescription',
                'This bot already belongs to that private chat. For another chat, delete the bot here and connect it again.',
              )
              : props.t(
                'plugins.channels.surface.bindingCreatePairingChatKnownDescription',
                'Someone there sent an earlier code, and nobody confirmed them yet.',
              )}
            {...(offer.confirmed ? {} : {
              action: (
                <Button
                  variant="secondary"
                  title={wrongPersonTitle}
                  disabled={actionLocked}
                  onPress={() => cancelPairing(() => props.onNewCode(true))}
                />
              ),
            })}
          />
        )}
        {/*
          The QR encodes the exact Action-issued deep link. It is never the only
          representation: the code and link below stay copyable, so a host
          without the QR renderer loses no way to send the code.
        */}
        <Stack gap="medium">
          {remaining}
          {telegramGroup === null || challenge.deepLinkUrl === null ? null : (
            <TelegramPairingPlaces
              privateUrl={challenge.deepLinkUrl}
              group={telegramGroup}
              only={telegramPlace}
              onCopy={(value) => { void hostApi.writeClipboard(value); }}
              onOpen={(url) => { void hostApi.openExternalLink(url); }}
              t={props.t}
            />
          )}
          {telegramGroup !== null || challenge.deepLinkUrl === null ? null : <PairingScan url={challenge.deepLinkUrl} t={props.t} />}
        </Stack>
        <ItemGroup {...(telegramGroup === null
          ? { title: props.t('plugins.channels.surface.bindingCreatePairingCodeAndLink', 'Code and link') }
          : { surface: 'sheet' as const })}>
          {telegramGroup !== null ? null : copyRow(
            props.t('plugins.channels.surface.bindingCreatePairingToken', 'Code'),
            command,
            props.t('plugins.channels.surface.bindingCreatePairingCopyToken', 'Copy code'),
          )}
          {telegramGroup !== null || challenge.deepLinkUrl === null ? null : copyRow(
            props.t('plugins.channels.surface.bindingCreatePairingLink', 'Link'),
            challenge.deepLinkUrl,
            props.t('plugins.channels.surface.bindingCreatePairingCopyLink', 'Copy link'),
          )}
          <Item title={props.target.label} subtitle={props.target.value} />
        </ItemGroup>
        {waiting}
        {checkAgain}
        {cancelActions(telegramGroup !== null || challenge.deepLinkUrl === null ? undefined : (
          <Action.OpenExternal
            variant="primary"
            title={props.t('plugins.channels.surface.bindingCreatePairingOpenLink', 'Open link')}
            url={challenge.deepLinkUrl}
          />
        ))}
      </Stack>
    );
  }

  // The local transition and the observed Resource fact are the same expiry.
  // One Banner presents it, so the surface's existing announcement owner
  // announces the transition exactly once rather than on every countdown tick.
  const expired = challengeExpiry.expired
    || (pairing !== undefined && pairing.observedAt >= props.pairing.expiresAt);
  return (
    <Stack gap="small">
      {unknownOutcome}
      <Banner
        testID="channels-binding-create-pairing-expired"
        tone="warning"
        title={expired
          ? props.t('plugins.channels.surface.bindingCreatePairingExpiredTitle', 'The code has run out')
          : props.t('plugins.channels.surface.bindingCreatePairingUnavailableTitle', 'Couldn’t check the code')}
        description={expired
          ? props.t(
            'plugins.channels.surface.bindingCreatePairingExpiredDescription',
            'Nobody sent it in time, so nothing was linked.',
          )
          : props.t(
            'plugins.channels.surface.bindingCreatePairingUnavailableDescription',
            'Create a new code to go on.',
          )}
        {...(expired ? {} : { action: retryAction })}
      />
      {closeActions(createNewCode)}
    </Stack>
  );
}

function BindingCreateJourney(props: Readonly<{
  connections: readonly ChannelsConnection[];
  resource: ResourcePresentation;
  signal: AbortSignal;
  onRefresh: () => void;
  /** Invoked when a completed pairing returns its binding id for review. */
  onPairingCompleted?: (bindingId: string) => void;
  /** One request to open this journey with a just-created connection selected. */
  openRequest?: Readonly<{ connectionId: string; requestId: number }>;
  onOpenConsumed?: () => void;
  /** The page already offers this step for a connection made just now. */
  openerShownAbove?: boolean;
  /** Invoked with the new binding id when a link completes without pairing. */
  onCreated?: (bindingId: string) => void;
  /** Offers the new conversation's page beside the "created" confirmation. */
  onOpenCreated?: (bindingId: string) => void;
  /**
   * The Session the journey was started for (a session tab's "+"). It is the
   * target the person already chose, so the target step is not asked again;
   * Back still offers every other target.
   */
  preferredSessionId?: string;
  /** Shown instead of the no-connection line: connection setup composed into this journey. */
  connectionSetup?: React.ReactElement;
  /** Opens a bot's own repair (its settings row), where the mounting page keeps it. */
  onManageConnection?: (connectionId: string) => void;
  /** Tells the page whether a link step is open, so it doesn't say beside it that nothing is linked. */
  onOpenChange?: (open: boolean) => void;
  t: Translate;
}>): React.ReactElement {
  const hostApi = usePluginHostApi();
  const surface = useSurfaceContext();
  const summarizeRecipe = useRouterRecipeSummary(props.t);
  const preferredSessionTitle = useSessionState(props.preferredSessionId ?? null, {
    select: selectChannelsSessionTitle, includeActivity: false,
  }).state;
  const [createdBindingId, setCreatedBindingId] = React.useState<string | undefined>();
  const resolveAction = useExecutePluginAction(CONVERSATION_MANAGEMENT_ACTION_IDS_V1.bindingResolve);
  const createAction = useExecutePluginAction(CONVERSATION_MANAGEMENT_ACTION_IDS_V1.bindingCreate);
  const pairingAction = useExecutePluginAction(CONVERSATION_MANAGEMENT_ACTION_IDS_V1.connectionPairingCreate);
  const discussionPages = useDiscussionCandidatePages({ signal: props.signal, isLocked: () => actionLocked });
  const resetDiscussionPages = discussionPages.reset;
  const sessionsAction = useSessionCandidatePages({
    signal: props.signal,
    isLocked: () => actionLocked,
    onStarted: () => setFeedback(undefined),
    onUnavailable: () => setFeedback('sessionUnavailable'),
  });
  const automationPages = useBindingAutomationTargetPages({
    signal: props.signal,
    isLocked: () => actionLocked,
    onStarted: () => setFeedback(undefined),
    onUnavailable: () => setFeedback('automationUnavailable'),
  });
  const [stage, setStage] = React.useState<BindingCreateStage>('closed');
  const stageFocusTarget = usePluginUiFocusTarget();
  const openerFocusTarget = usePluginUiFocusTarget();
  const [connectionId, setConnectionId] = React.useState<string | undefined>();
  const [endpointQuery, setEndpointQuery] = React.useState('');
  const [endpointCandidates, setEndpointCandidates] = React.useState<readonly BindingCreateEndpointCandidate[]>([]);
  const [endpointSelection, setEndpointSelection] = React.useState<BindingCreateEndpointSelection | undefined>();
  const [endpointLabel, setEndpointLabel] = React.useState<string | undefined>();
  // The private chat the code will come from, instead of a conversation that was searched for.
  const [privateChatPairing, setPrivateChatPairing] = React.useState(false);
  const webhookOffer = useWebhookPairingOffer(props.signal);
  const offerWebhookPairing = webhookOffer.offer;
  const [principalQuery, setPrincipalQuery] = React.useState('');
  const [principalCandidates, setPrincipalCandidates] = React.useState<readonly BindingCreatePrincipalCandidate[]>([]);
  const [principalSelection, setPrincipalSelection] = React.useState<BindingCreatePrincipalSelection | undefined>();
  // Names of the chosen senders, kept across searches so each stays visible and removable.
  const [principalLabels, setPrincipalLabels] = React.useState<Readonly<Record<string, string>>>({});
  const [pairingRequired, setPairingRequired] = React.useState(false);
  const [pairingContext, setPairingContext] = React.useState<BindingCreatePairingContext | undefined>();
  const [pairingCreateRequest, setPairingCreateRequest] = React.useState<BindingCreatePairingRequest | undefined>();
  // An optional thread of a shared router parent where the pairing code is
  // accepted instead of the parent itself. Unset means the parent.
  const [proofThread, setProofThread] = React.useState<BindingCreateProofThread | undefined>();
  const [proofLocationKind, setProofLocationKind] = React.useState<'destination' | 'thread' | 'private'>('destination');
  const [proofThreadQuery, setProofThreadQuery] = React.useState('');
  const [proofThreadCandidates, setProofThreadCandidates] = React.useState<
    readonly BindingCreateEndpointCandidate[] | undefined
  >();
  const {
    candidates: sessionCandidates,
    load: loadSessions,
    reset: resetSessionPages,
  } = sessionsAction;
  const { candidates: automationCandidates, reset: resetAutomationPages } = automationPages;
  const [target, setTarget] = React.useState<BindingCreateTarget | undefined>();
  // A router's groups and routes, edited by the same owner the router editor uses.
  const [routerDraft, setRouterDraft] = React.useState<ConversationThreadRouterBindingTargetV1 | undefined>();
  const [newSessionDraft, setNewSessionDraft] = React.useState<unknown>();
  const [allowBotSenders, setAllowBotSenders] = React.useState(false);
  const [inputModeOverride, setInputModeOverride] = React.useState<BindingInputMode | undefined>();
  const [deliveryModeOverride, setDeliveryModeOverride] = React.useState<BindingSessionDeliveryMode | undefined>();
  const [defaultApprovalProfileId, setDefaultApprovalProfileId] = React.useState<string | null>();
  const [approvalProfileLabel, setApprovalProfileLabel] = React.useState<string>();
  const [automationResultDelivery, setAutomationResultDelivery] = React.useState<'finalResult' | 'none'>('none');
  const [permissionCeiling, setPermissionCeiling] = React.useState<AgentPermissionIntentV1>(CONVERSATION_SESSION_PERMISSION_CEILING_FOR_OMITTED_FIELD_V1);
  const [approvals, setApprovals] = React.useState<BindingEditorSessionTarget['policy']['approvals']>({ kind: 'off' });
  const [retainedApprovalPrincipalIds, setRetainedApprovalPrincipalIds] = React.useState<readonly string[] | undefined>();
  const [linkPreviewPolicy, setLinkPreviewPolicy] = React.useState<BindingPolicyFields['linkPreviewPolicy']>('suppress');
  const [senderFeedbackOverride, setSenderFeedbackOverride] = React.useState<BindingPolicyFields['senderFeedback'] | undefined>();
  const [feedback, setFeedback] = React.useState<BindingCreateFeedback | undefined>();
  const [resolverRefusal, setResolverRefusal] = React.useState<ResolverRefusal | undefined>();
  const showResolverNotReady = React.useCallback((failure: ConversationProviderFailureV1) => {
    const refusal = resolverRefusalOf(failure);
    setResolverRefusal(refusal);
    setFeedback(refusal === undefined ? 'resolverNotReady' : 'resolverRefused');
  }, []);
  const mountedRef = React.useRef(true);
  const restoreOpenerFocusRef = React.useRef(false);
  const availableConnections = React.useMemo(
    () => props.connections.filter((connection) => connection.deletionState === 'none'),
    [props.connections],
  );
  const currentConnection = availableConnections.find((connection) => connection.connectionId === connectionId);
  // A provider the computer asks keeps its messages; a live connection only delivers while it is open.
  const localTransportHelp = currentConnection?.selectedTransport === 'checkpointedPull'
    ? props.t('plugins.channels.surface.bindingCreateMessagesWait', 'Messages wait until the computer for Channels is on.')
    : currentConnection?.selectedTransport === 'socket'
      ? props.t('plugins.channels.surface.bindingCreateMessagesMissed', 'The bot only gets messages while the computer for Channels is on.')
      : undefined;
  // The chosen bot's health is the settings list's own status fact; a bot that needs the reader says so
  // before anything is searched through it, and leads to its own repair.
  const currentConnectionStatus = currentConnection === undefined ? undefined : connectionStatus(currentConnection, props.t);
  const currentConnectionNeedsYou = currentConnectionStatus !== undefined && channelsStatusNeedsYou(currentConnectionStatus.tone);
  // A search answers in the step that asked, beside its field; any other outcome closes the flow.
  const feedbackInSearchStep = stage === 'endpoint' || stage === 'principal';
  const botFailureMerged = feedback === 'resolverUnavailable' && currentConnectionNeedsYou;
  // The bots' placement fact, said once for the list: every bot runs on the one selected machine.
  const machineNotReceivingCount = availableConnections.filter((connection) => (
    connection.attention.pollFailure?.phase === 'blocked'
  )).length;
  const onManageConnection = props.onManageConnection;
  const manageCurrentConnection = onManageConnection === undefined || currentConnection === undefined
    ? undefined
    : () => onManageConnection(currentConnection.connectionId);
  const providerDisplayName = useConversationProviderDisplayName(currentConnection?.providerPluginId)
    ?? props.t('plugins.channels.surface.providerFallback', 'Integration provider');
  // The surface previews the binding the create writer will persist, so the
  // omitted-field policy comes from that one contract owner rather than a
  // second copy of the same rule.
  const endpointAudience: BindingEndpointAudience = endpointSelection?.selected.audience ?? (privateChatPairing ? 'direct' : 'shared');
  const omittedPolicy = conversationBindingPolicyForOmittedFieldsV1(endpointAudience);
  const defaultInputMode: BindingInputMode = omittedPolicy.inputMode;
  const senderFeedback = senderFeedbackOverride ?? omittedPolicy.senderFeedback;
  // Session delivery has the same shape: the create contract requires a value,
  // so the audience-derived answer comes from the one protocol owner instead of
  // a literal that would silently mirror a whole Session into a group room.
  const answersOnly = useConversationProviderAnswersOnly(currentConnection?.providerPluginId);
  const defaultDeliveryMode = answersOnly ? 'repliesOnly' : conversationSessionBindingDeliveryModeForOmittedFieldV1(endpointAudience);
  const deliveryMode = deliveryModeOverride ?? defaultDeliveryMode;
  // The create writer rejects an incoming message policy the connection's
  // integration cannot deliver, so the same protocol owner decides what this
  // step is allowed to offer.
  const deliverableInputModes = deliverableBindingInputModes({
    audience: endpointAudience,
    ...(currentConnection === undefined ? {} : { connection: currentConnection }),
  });
  const requestedInputMode = inputModeOverride ?? defaultInputMode;
  const inputMode = deliverableInputModes.includes(requestedInputMode)
    ? requestedInputMode
    : deliverableInputModes[0]!;
  const selectedPrincipalSummary = principalSelection === undefined
    ? props.t('plugins.channels.surface.bindingCreatePrincipalFallback', 'Person')
    : principalSelection.selected.map((principal) => bindingPersonLabel(principal.id, principalLabels[principal.id])).join(', ');
  const admittedPrincipalIds = principalSelection?.selected.map((principal) => principal.id) ?? [];
  // A thread router needs a parent new threads can start under; a thread or an
  // issue is itself a leaf.
  const routerParentSelected = endpointSelection?.selected.kind === 'direct'
    || endpointSelection?.selected.kind === 'shared';
  // A shared destination is proved, by the owner's choice, either by a message
  // posted where its people can see it (the destination itself or, for a
  // router, one of its own threads) or by the private message to the bot. A
  // direct destination keeps the private proof path and its link, no choice.
  const sharedDestinationPairing = pairingRequired && endpointSelection?.selected.audience === 'shared';
  const sharedProof = sharedDestinationPairing && proofLocationKind !== 'private';
  const proofThreadsAvailable = sharedDestinationPairing && target?.kind === 'threadRouter' && routerParentSelected;
  const selectedProofThread = proofThreadsAvailable && proofLocationKind === 'thread' ? proofThread : undefined;
  // Choosing "one of its topics" is an optional step: until one is chosen the
  // challenge cannot be created, and switching back restores the default.
  const proofLocationIncomplete = proofThreadsAvailable && proofLocationKind === 'thread' && proofThread === undefined;
  const proofEndpointSelection = sharedProof ? selectedProofThread?.selection ?? endpointSelection : undefined;
  // Each place is named by its title; what happens there is its description.
  const proofDestinationHint = props.t(
    'plugins.channels.surface.bindingCreateProofDestinationHint',
    'Post it in {place} as a new message, not a reply',
    { place: endpointLabel ?? props.t('plugins.channels.surface.bindingCreateEndpointFallback', 'Conversation') },
  );
  const proofThreadHint = proofLocationKind === 'thread' && proofThread !== undefined
    ? pairingPlaceLabel(proofThread.candidate, props.t)
    : props.t('plugins.channels.surface.bindingCreateProofThreadNone', 'Find the topic or thread below');
  const proofPrivateHint = props.t(
    'plugins.channels.surface.bindingCreateProofPrivateHint',
    'Open a private chat from a link or QR code. Only you see the code.',
  );
  const bindingCreateOutcomeUnknown = createAction.execution.status === 'outcomeUnknown';
  const pairingCreateOutcomeUnknown = pairingAction.execution.status === 'outcomeUnknown';
  const newSessionRecipeSelection = useBindingNewSessionRecipeSelection({
    signal: props.signal,
    isLocked: () => actionLocked,
    onStarted: () => setFeedback(undefined),
    onUnavailable: () => setFeedback('newSessionUnavailable'),
    onSelected: (recipe) => setNewSessionDraft(recipe),
  });
  const actionLocked = bindingCreateOutcomeUnknown
    || pairingCreateOutcomeUnknown
    || resolveAction.execution.status === 'pending'
    || createAction.execution.status === 'pending'
    || pairingAction.execution.status === 'pending'
    || sessionsAction.execution.status === 'pending'
    || discussionPages.loading
    || automationPages.loading
    || newSessionRecipeSelection.pending;

  React.useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  React.useEffect(() => {
    if (connectionId !== undefined && availableConnections.some((connection) => connection.connectionId === connectionId)) {
      return;
    }
    setConnectionId(defaultLinkConnectionId(availableConnections, props.t));
  }, [availableConnections, connectionId, props.t]);

  // The logical target is public and platform-neutral; the mounted host alone
  // decides whether this retained surface is current and can move physical
  // focus. A closed journey deliberately has no active stage target.
  React.useEffect(() => {
    if (stage !== 'closed') stageFocusTarget.focus();
  }, [stage, stageFocusTarget]);

  React.useEffect(() => {
    if (stage !== 'closed' || !restoreOpenerFocusRef.current) return;
    restoreOpenerFocusRef.current = false;
    openerFocusTarget.focus();
  }, [openerFocusTarget, stage]);

  const { onOpenChange } = props;
  React.useEffect(() => {
    onOpenChange?.(stage !== 'closed');
  }, [onOpenChange, stage]);

  const resetJourney = React.useCallback(() => {
    setStage('closed');
    setEndpointQuery('');
    setEndpointCandidates([]);
    setEndpointSelection(undefined);
    setEndpointLabel(undefined);
    setPrivateChatPairing(false);
    setPrincipalQuery('');
    setPrincipalCandidates([]);
    setPrincipalSelection(undefined);
    setPrincipalLabels({});
    setPairingRequired(false);
    setPairingContext(undefined);
    setPairingCreateRequest(undefined);
    setProofThread(undefined);
    setProofLocationKind('destination');
    setProofThreadQuery('');
    setProofThreadCandidates(undefined);
    resetSessionPages();
    resetDiscussionPages();
    resetAutomationPages();
    setTarget(undefined);
    setRouterDraft(undefined);
    setNewSessionDraft(undefined);
    setAllowBotSenders(false);
    setInputModeOverride(undefined);
    setDeliveryModeOverride(undefined);
    setPermissionCeiling(CONVERSATION_SESSION_PERMISSION_CEILING_FOR_OMITTED_FIELD_V1);
    setApprovals({ kind: 'off' });
    setRetainedApprovalPrincipalIds(undefined);
    setLinkPreviewPolicy('suppress');
    setSenderFeedbackOverride(undefined);
    setFeedback(undefined);
  }, [resetAutomationPages, resetDiscussionPages, resetSessionPages]);

  const cancelJourney = React.useCallback(() => {
    restoreOpenerFocusRef.current = true;
    resetJourney();
  }, [resetJourney]);

  // Compose, do not merge: the just-created connection already exists through
  // its own connection Action, and this only opens the incumbent journey with
  // it preselected. No second mutation, receipt, or transaction is created.
  const consumedOpenRequestRef = React.useRef<Readonly<{ connectionId: string; requestId: number }> | undefined>(undefined);
  React.useEffect(() => {
    const request = props.openRequest;
    if (request === undefined || consumedOpenRequestRef.current === request) return;
    if (!availableConnections.some((connection) => connection.connectionId === request.connectionId)) {
      // The refreshed connection snapshot has not reached this journey yet.
      // Stay pending; this effect reruns when the rows arrive.
      return;
    }
    consumedOpenRequestRef.current = request;
    resetJourney();
    setConnectionId(request.connectionId);
    setStage('endpoint');
    props.onOpenConsumed?.();
  }, [availableConnections, props.onOpenConsumed, props.openRequest, resetJourney]);

  const onBindingCreateOutcomeReconciled = React.useCallback(() => {
    createAction.reset();
    resetJourney();
  }, [createAction.reset, resetJourney]);
  const requestCreateOutcomeReread = useExplicitFreshRereadAfterUnknownOutcome({
    outcomeUnknown: bindingCreateOutcomeUnknown,
    resource: props.resource,
    onRefresh: props.onRefresh,
    onReconciled: onBindingCreateOutcomeReconciled,
  });
  const onPairingCreateRecovered = React.useCallback((pairing: BindingCreatePairingContext, deepLinkUrl: string | null) => {
    pairingAction.reset();
    setPairingCreateRequest(undefined);
    setPairingContext(pairing);
    void offerWebhookPairing({ pairing: pairing.webhookPairing, deepLinkUrl, expiresAt: pairing.expiresAt });
    setFeedback(undefined);
  }, [offerWebhookPairing, pairingAction.reset]);
  const onPairingCreateNotFound = React.useCallback(() => {
    pairingAction.reset();
    setPairingCreateRequest(undefined);
    setFeedback('pairingUnavailable');
  }, [pairingAction.reset]);

  const openJourney = React.useCallback(() => {
    if (actionLocked || pairingContext !== undefined || availableConnections.length === 0) return;
    resetJourney();
    setConnectionId((current) => (
      availableConnections.some((connection) => connection.connectionId === current)
        ? current
        : defaultLinkConnectionId(availableConnections, props.t)
    ));
    setStage('endpoint');
  }, [actionLocked, availableConnections, pairingContext, props.t, resetJourney]);

  const backToEndpoint = React.useCallback(() => {
    if (actionLocked) return;
    setFeedback(undefined);
    setStage('endpoint');
  }, [actionLocked]);

  const backToPrincipal = React.useCallback(() => {
    if (actionLocked) return;
    // Pairing is a resolver outcome for the current principal search, not a
    // durable target choice. Returning to that search leaves its query intact
    // while requiring the next resolution to establish pairing again. A router
    // draft seeded for either path no longer matches the next resolution.
    setPairingRequired(false);
    setPairingContext(undefined);
    setRouterDraft(undefined);
    setProofThread(undefined);
    setProofLocationKind('destination');
    setProofThreadQuery('');
    setProofThreadCandidates(undefined);
    setFeedback(undefined);
    setPrivateChatPairing(false);
    setStage(privateChatPairing ? 'endpoint' : 'principal');
  }, [actionLocked, privateChatPairing]);

  const backToTarget = React.useCallback(() => {
    if (actionLocked) return;
    setFeedback(undefined);
    setStage('target');
  }, [actionLocked]);

  const backToPolicies = React.useCallback(() => {
    if (actionLocked) return;
    setFeedback(undefined);
    setStage('policies');
  }, [actionLocked]);

  const onConnectionChange = React.useCallback((next: string) => {
    if (pairingContext !== undefined || !availableConnections.some((connection) => connection.connectionId === next)) return;
    setConnectionId(next);
    setEndpointCandidates([]);
    setEndpointSelection(undefined);
    setEndpointLabel(undefined);
    setPrivateChatPairing(false);
    setPrincipalCandidates([]);
    setPrincipalSelection(undefined);
    setPrincipalLabels({});
    setPairingRequired(false);
    setProofThread(undefined);
    setProofLocationKind('destination');
    setProofThreadQuery('');
    setProofThreadCandidates(undefined);
    resetAutomationPages();
    setTarget(undefined);
    setRouterDraft(undefined);
    setNewSessionDraft(undefined);
    setInputModeOverride(undefined);
    setFeedback(undefined);
    setStage('endpoint');
  }, [availableConnections, pairingContext, resetAutomationPages]);

  // The target step, unless the journey was started for a Session: that Session
  // is the target already chosen, so the journey continues to its policies.
  // A target picked on an earlier pass (after Back) is kept.
  const preferredSessionId = props.preferredSessionId;
  const preferredSessionFallbackLabel = props.t('plugins.channels.surface.bindingCreateSessionFallback', 'Session');
  const enterTargetStage = React.useCallback(() => {
    void loadSessions();
    if (preferredSessionId === undefined) {
      setStage('target');
      return;
    }
    setTarget((current) => current ?? {
      kind: 'session',
      sessionId: preferredSessionId,
      label: preferredSessionTitle ?? preferredSessionFallbackLabel,
    });
    setStage('policies');
  }, [loadSessions, preferredSessionFallbackLabel, preferredSessionId, preferredSessionTitle]);

  const searchEndpoints = React.useCallback(async () => {
    if (currentConnection === undefined || actionLocked || props.signal.aborted) return;
    const parsedInput = ConversationBindingResolveInputV1Schema.safeParse({
      kind: 'endpoint',
      connectionId: currentConnection.connectionId,
      expectedConnectionRevision: currentConnection.revision,
      query: endpointQuery,
    });
    if (!parsedInput.success) {
      setFeedback('resolverUnavailable');
      return;
    }
    setFeedback(undefined);
    setEndpointCandidates([]);
    const settled = await resolveAction.execute(parsedInput.data);
    if (!mountedRef.current || props.signal.aborted) return;
    if (settled.status !== 'success') {
      if (settled.status === 'error') setFeedback('resolverUnavailable');
      return;
    }
    const result = ConversationBindingResolveResultV1Schema.safeParse(settled.result);
    if (!result.success) {
      setFeedback('resolverUnavailable');
    } else if (result.data.kind === 'endpointCandidates') {
      setEndpointCandidates(result.data.candidates);
      if (result.data.candidates.length === 0) setFeedback('endpointNotFound');
    } else if (result.data.kind === 'stale') {
      setFeedback('resolverStale');
    } else if (result.data.kind === 'notReady') {
      showResolverNotReady(result.data);
    } else {
      setFeedback('resolverUnavailable');
    }
  }, [actionLocked, currentConnection, endpointQuery, props.signal, resolveAction, showResolverNotReady]);

  const searchPrincipals = React.useCallback(async () => {
    if (currentConnection === undefined
      || endpointSelection === undefined
      || actionLocked
      || props.signal.aborted) {
      return;
    }
    const parsedInput = ConversationBindingResolveInputV1Schema.safeParse({
      kind: 'principal',
      connectionId: currentConnection.connectionId,
      expectedConnectionRevision: currentConnection.revision,
      endpointSelection,
      query: principalQuery,
    });
    if (!parsedInput.success) {
      setFeedback('resolverUnavailable');
      return;
    }
    setFeedback(undefined);
    setPrincipalCandidates([]);
    const settled = await resolveAction.execute(parsedInput.data);
    if (!mountedRef.current || props.signal.aborted) return;
    if (settled.status !== 'success') {
      if (settled.status === 'error') setFeedback('resolverUnavailable');
      return;
    }
    const result = ConversationBindingResolveResultV1Schema.safeParse(settled.result);
    if (!result.success) {
      setFeedback('resolverUnavailable');
    } else if (result.data.kind === 'principalCandidates') {
      setPrincipalCandidates(result.data.candidates);
      if (result.data.candidates.length === 0) setFeedback('principalNotFound');
    } else if (result.data.kind === 'unavailable'
      && result.data.reason === 'principalResolveUnsupported') {
      // Pairing is a narrowly authorized fallback only for the missing
      // principal-resolution role. All other resolver states stay factual.
      setPairingRequired(true);
      enterTargetStage();
    } else if (result.data.kind === 'stale') {
      setFeedback('resolverStale');
    } else if (result.data.kind === 'notReady') {
      showResolverNotReady(result.data);
    } else {
      setFeedback('resolverUnavailable');
    }
  }, [actionLocked, currentConnection, endpointSelection, enterTargetStage, principalQuery, props.signal, resolveAction, showResolverNotReady]);

  /**
   * A shared router parent may accept the pairing code in one of its own
   * threads. The same endpoint resolver finds it; only authenticated threads
   * of the selected parent are offered, which is exactly what the pairing
   * writer accepts.
   */
  const searchProofThreads = React.useCallback(async () => {
    if (currentConnection === undefined
      || endpointSelection === undefined
      || actionLocked
      || props.signal.aborted) {
      return;
    }
    const parsedInput = ConversationBindingResolveInputV1Schema.safeParse({
      kind: 'endpoint',
      connectionId: currentConnection.connectionId,
      expectedConnectionRevision: currentConnection.revision,
      query: proofThreadQuery,
      kinds: ['thread'],
    });
    if (!parsedInput.success) {
      setFeedback('resolverUnavailable');
      return;
    }
    setFeedback(undefined);
    setProofThreadCandidates(undefined);
    const settled = await resolveAction.execute(parsedInput.data);
    if (!mountedRef.current || props.signal.aborted) return;
    if (settled.status !== 'success') {
      if (settled.status === 'error') setFeedback('resolverUnavailable');
      return;
    }
    const result = ConversationBindingResolveResultV1Schema.safeParse(settled.result);
    if (!result.success) {
      setFeedback('resolverUnavailable');
    } else if (result.data.kind === 'endpointCandidates') {
      const parentId = endpointSelection.selected.id;
      setProofThreadCandidates(result.data.candidates.filter((candidate) => (
        candidate.kind === 'thread' && candidate.parentId === parentId
      )));
    } else if (result.data.kind === 'stale') {
      setFeedback('resolverStale');
    } else if (result.data.kind === 'notReady') {
      showResolverNotReady(result.data);
    } else {
      setFeedback('resolverUnavailable');
    }
  }, [actionLocked, currentConnection, endpointSelection, proofThreadQuery, props.signal, resolveAction, showResolverNotReady]);


  const continueFromPrincipal = React.useCallback(() => {
    if (principalSelection === undefined || actionLocked) return;
    enterTargetStage();
  }, [actionLocked, enterTargetStage, principalSelection]);

  React.useEffect(() => {
    if (stage === 'target' && pairingRequired && sessionCandidates.length === 0) {
      void loadSessions();
    }
  }, [loadSessions, pairingRequired, sessionCandidates.length, stage]);

  const selectNewSessionRecipe = newSessionRecipeSelection.select;

  const createSessionTarget = React.useMemo<BindingEditorSessionTarget | undefined>(() => {
    if (target?.kind !== 'session') return undefined;
    return {
      kind: 'session',
      sessionId: target.sessionId,
      policy: {
        deliveryMode,
        permissionCeiling,
        approvals,
        newSession: newSessionDraft === undefined
          ? { kind: 'off' }
          : { kind: 'enabled', recipe: newSessionDraft },
      },
    };
  }, [approvals, deliveryMode, newSessionDraft, permissionCeiling, target]);
  const createApprovalAudienceValid = createSessionTarget?.policy.approvals.kind !== 'enabled'
    || createSessionTarget.policy.approvals.principalIds === undefined
    || createSessionTarget.policy.approvals.principalIds.every((principalId) => admittedPrincipalIds.includes(principalId));
  const updateCreateSessionTarget = React.useCallback((
    transform: (target: BindingEditorSessionTarget) => BindingEditorSessionTarget,
  ) => {
    if (createSessionTarget === undefined) return;
    const next = transform(createSessionTarget);
    setDeliveryModeOverride(next.policy.deliveryMode === defaultDeliveryMode ? undefined : next.policy.deliveryMode);
    setPermissionCeiling(next.policy.permissionCeiling);
    setApprovals(next.policy.approvals);
    setNewSessionDraft(next.policy.newSession.kind === 'enabled' ? next.policy.newSession.recipe : undefined);
  }, [createSessionTarget, defaultDeliveryMode]);
  const createTarget = React.useMemo(() => {
    if (target === undefined) return undefined;
    if (target.kind === 'discussion') return {
      kind: 'discussion' as const, discussionId: target.discussionId, policy: { deliveryMode: 'repliesOnly' as const },
    };
    if (target.kind === 'automation') {
      return {
        kind: 'automation',
        automationId: target.automationId,
        policy: { resultDelivery: automationResultDelivery },
      };
    }
    if (target.kind === 'threadRouter') return routerDraft;
    return createSessionTarget;
  }, [automationResultDelivery, createSessionTarget, routerDraft, target]);

  const createBinding = React.useCallback(async () => {
    if (currentConnection === undefined
      || endpointSelection === undefined
      || principalSelection === undefined
      || createTarget === undefined
      || !createApprovalAudienceValid
      || actionLocked
      || props.signal.aborted) {
      return;
    }
    const parsedInput = ConversationBindingCreateInputV1Schema.safeParse({
      connectionId: currentConnection.connectionId,
      expectedConnectionRevision: currentConnection.revision,
      endpointSelection,
      principalSelection,
      target: createTarget,
      ...(defaultApprovalProfileId === undefined ? {} : { defaultApprovalProfileId }),
      allowBotSenders,
      ...(inputModeOverride === undefined ? {} : { inputMode: inputModeOverride }),
      linkPreviewPolicy,
      senderFeedback,
      enabled: true,
    });
    if (!parsedInput.success) {
      setFeedback('createUnavailable');
      return;
    }
    setFeedback(undefined);
    const settled = await createAction.execute(parsedInput.data);
    if (!mountedRef.current || props.signal.aborted) return;
    if (settled.status !== 'success') {
      if (settled.status === 'error') setFeedback('createUnavailable');
      return;
    }
    const result = ConversationBindingCreateResultV1Schema.safeParse(settled.result);
    if (!result.success || result.data.kind === 'unavailable' || result.data.kind === 'notReady') {
      setFeedback('createUnavailable');
    } else if (result.data.kind === 'stale') {
      setFeedback('resolverStale');
    } else if (result.data.kind === 'notVerified') {
      setFeedback(bindingTargetVerificationFeedback(result.data.reason));
    } else {
      // The Resource remains the only bindings-list projection owner.
      setFeedback('created');
      setCreatedBindingId(result.data.binding.id);
      props.onRefresh();
      props.onCreated?.(result.data.binding.id);
    }
  }, [
    actionLocked,
    allowBotSenders,
    createApprovalAudienceValid,
    createAction,
    createTarget,
    currentConnection,
    defaultApprovalProfileId,
    endpointSelection,
    inputModeOverride,
    linkPreviewPolicy,
    principalSelection,
    props.onRefresh,
    props.signal,
    senderFeedback,
  ]);

  const createPairing = React.useCallback(async (replacePairedSender?: true) => {
    if (currentConnection === undefined
      || (endpointSelection === undefined && !privateChatPairing)
      || createTarget === undefined
      || actionLocked
      || props.signal.aborted) {
      return;
    }
    const pairingRequestId = createPairingRequestId();
    if (pairingRequestId === null) {
      setFeedback('createUnavailable');
      return;
    }
    const parsedInput = ConversationPairingCreateInputV1Schema.safeParse({
      connectionId: currentConnection.connectionId,
      expectedConnectionRevision: currentConnection.revision,
      // The daemon rejoins this exact key after a response loss, and recovery
      // matches it instead of connection+revision, so a second device's
      // superseding challenge can never be adopted here.
      pairingRequestId,
      // Pairing binds the conversation chosen here. A direct one is proved in
      // a private message; a shared one where its people can see the code.
      // Without a choice, it is the private chat the code comes from.
      ...(endpointSelection === undefined ? {} : { endpointSelection }),
      ...(proofEndpointSelection === undefined ? {} : { proofEndpointSelection }),
      target: createTarget,
    });
    if (!parsedInput.success) {
      setFeedback('createUnavailable');
      return;
    }
    setPairingCreateRequest({
      connectionId: parsedInput.data.connectionId,
      expectedConnectionRevision: parsedInput.data.expectedConnectionRevision,
      pairingRequestId: parsedInput.data.pairingRequestId,
    });
    setFeedback(undefined);
    const settled = await pairingAction.execute(parsedInput.data);
    if (!mountedRef.current || props.signal.aborted) return;
    if (settled.status !== 'success') {
      if (settled.status === 'error') {
        setPairingCreateRequest(undefined);
        setFeedback(pairingCreateRefusalFeedback(settled.code));
      }
      return;
    }
    const result = ConversationPairingCreateResultV1Schema.safeParse(settled.result);
    if (!result.success) {
      setPairingCreateRequest(undefined);
      setFeedback('targetNotVerified');
      return;
    }
    if (result.data.kind === 'notVerified') {
      setPairingCreateRequest(undefined);
      setFeedback(bindingTargetVerificationFeedback(result.data.reason));
      return;
    }
    if (result.data.kind !== 'created') {
      setPairingCreateRequest(undefined);
      setFeedback('targetNotVerified');
      return;
    }
    setPairingCreateRequest(undefined);
    setPairingContext({
      generationId: result.data.generationId,
      challengeId: result.data.challengeId,
      expiresAt: result.data.expiresAt,
      ...(result.data.webhookPairing === undefined ? {} : { webhookPairing: result.data.webhookPairing }),
    });
    void offerWebhookPairing({
      pairing: result.data.webhookPairing,
      deepLinkUrl: result.data.deepLinkUrl,
      expiresAt: result.data.expiresAt,
      ...(replacePairedSender === undefined ? {} : { replacePairedSender }),
    });
  }, [actionLocked, createTarget, currentConnection, endpointSelection, offerWebhookPairing, pairingAction, privateChatPairing, proofEndpointSelection, props.signal]);

  const feedbackContent = (() => {
    if (bindingCreateOutcomeUnknown) {
      return (
        <Banner
          testID="channels-binding-create-outcome-unknown"
          tone="warning"
          title={props.t('plugins.channels.surface.bindingCreateUnknownTitle', 'Happier couldn’t confirm that the conversation is linked')}
          description={props.t(
            'plugins.channels.surface.bindingCreateUnknownDescription',
            'It may have worked. Reload and look before you try again.',
          )}
          action={(
            <Action.Refresh
              testID="channels-binding-create-outcome-unknown-refresh"
              title={props.t('plugins.channels.surface.refresh', 'Refresh')}
              onRefresh={requestCreateOutcomeReread}
            />
          )}
        />
      );
    }
    if (feedback === 'created') {
      const openCreated = props.onOpenCreated;
      return (
        <Stack gap="small">
          <Status tone="secondary" label={props.t('plugins.channels.surface.bindingCreateCreated', 'Conversation linked.')} />
          {openCreated === undefined || createdBindingId === undefined ? null : (
            <Button
              testID="channels-binding-create-open-in-channels"
              variant="secondary"
              title={props.t('plugins.channels.surface.openInChannels', 'Open in Channels')}
              onPress={() => openCreated(createdBindingId)}
            />
          )}
        </Stack>
      );
    }
    if (feedback === undefined) return null;
    if (feedback === 'resolverRefused') {
      if (resolverRefusal === undefined) return null;
      const [refusedTitle, refusedDescription] = resolverRefusalCopy(resolverRefusal, props.t);
      return <Banner tone="warning" title={refusedTitle} description={refusedDescription} />;
    }
    const copy: Readonly<Record<Exclude<BindingCreateFeedback, 'created' | 'resolverRefused'>, readonly [string, string]>> = {
      ...resolverNothingFoundCopy(props.t),
      resolverUnavailable: [
        props.t('plugins.channels.surface.bindingCreateUnavailableTitle', 'The bot couldn’t look this up'),
        props.t('plugins.channels.surface.bindingCreateUnavailableDescription', 'Check the bot in its settings, then try again.'),
      ],
      resolverStale: [
        props.t('plugins.channels.surface.bindingCreateStaleTitle', 'Something changed in the meantime'),
        props.t('plugins.channels.surface.bindingCreateStaleDescription', 'Refresh, then choose again.'),
      ],
      resolverNotReady: [
        props.t('plugins.channels.surface.bindingCreateNotReadyTitle', 'The provider isn’t ready yet'),
        props.t('plugins.channels.surface.bindingCreateNotReadyDescription', 'Wait for the provider to become ready, then search again.'),
      ],
      sessionUnavailable: [
        props.t('plugins.channels.surface.bindingCreateSessionUnavailableTitle', 'This session isn’t available'),
        props.t('plugins.channels.surface.bindingCreateSessionUnavailableDescription', 'Refresh and try choosing a Session again.'),
      ],
      automationUnavailable: [
        props.t('plugins.channels.surface.bindingCreateAutomationUnavailableTitle', 'This workflow isn’t available'),
        props.t('plugins.channels.surface.bindingCreateAutomationUnavailableDescription', 'Refresh and try choosing a Workflow again.'),
      ],
      newSessionUnavailable: [
        props.t('plugins.channels.surface.bindingCreateNewSessionUnavailable', 'A new session can’t be created here.'),
        props.t('plugins.channels.surface.bindingCreateNewSessionUnavailableDescription', 'The conversation keeps using the Session you chose.'),
      ],
      targetNotVerified: [
        props.t('plugins.channels.surface.bindingCreateTargetNotVerifiedTitle', 'The selected target is no longer available'),
        props.t('plugins.channels.surface.bindingCreateTargetNotVerifiedDescription', 'Choose a current target before trying again.'),
      ],
      targetResultDeliveryUnavailable: [
        props.t(
          'plugins.channels.surface.bindingCreateResultDeliveryUnavailableTitle',
          'This Workflow cannot return a final result',
        ),
        props.t(
          'plugins.channels.surface.bindingCreateResultDeliveryUnavailableDescription',
          'Choose “Do not reply” to save. The Workflow still runs, but it can’t answer in the conversation.',
        ),
      ],
      encryptedKeptStartUnsupported: encryptedKeptStartUnsupportedCopy(props.t),
      createUnavailable: [
        props.t('plugins.channels.surface.bindingCreateFailedTitle', 'Couldn’t link this conversation'),
        props.t('plugins.channels.surface.bindingCreateFailedDescription', 'Nothing was linked. Try again, or go back and change your choices.'),
      ],
      pairingUnavailable: [
        props.t('plugins.channels.surface.bindingCreatePairingUnavailableTitle', 'Couldn’t check the code'),
        props.t(
          'plugins.channels.surface.bindingCreatePairingUnavailableDescription',
          'Create a new code to go on.',
        ),
      ],
      pairingRouterBootstrapInvalid: [
        props.t('plugins.channels.surface.bindingCreatePairingRouterGroupTitle', 'The code needs one empty sender group'),
        props.t(
          'plugins.channels.surface.bindingCreatePairingRouterGroupDescription',
          'Go back and keep a single sender group. The person who sends the code joins it; you can add groups after the router is set up.',
        ),
      ],
      pairingProofMismatch: [
        props.t('plugins.channels.surface.bindingCreatePairingProofMismatchTitle', 'The code can’t be accepted there'),
        props.t(
          'plugins.channels.surface.bindingCreatePairingProofMismatchDescription',
          'Choose the conversation you are connecting, or one of its own topics, then create the code again.',
        ),
      ],
      pairingProofUnavailable: [
        props.t('plugins.channels.surface.bindingCreatePairingProofUnavailableTitle', 'Couldn’t check where to send the code'),
        props.t(
          'plugins.channels.surface.bindingCreatePairingProofUnavailableDescription',
          'The connection or its provider isn’t reachable right now. Nothing was created; try again in a moment.',
        ),
      ],
    };
    const [title, genericDescription] = copy[feedback];
    // A lookup the bot could not answer leads to the bot's own settings. When the bot already needs you,
    // that is the reason, so this one message names it instead of stacking the bot's banner above it.
    const description = botFailureMerged && currentConnectionStatus !== undefined
      ? props.t(
        'plugins.channels.surface.bindingCreateUnavailableBotDescription',
        '{status}. Fix it in the bot’s settings, then try again.',
        { status: currentConnectionStatus.label },
      )
      : genericDescription;
    const manageConnection = feedback === 'resolverUnavailable' ? manageCurrentConnection : undefined;
    return (
      <Banner
        testID="channels-binding-create-feedback"
        tone="warning"
        title={title}
        description={description}
        {...(manageConnection === undefined ? {} : {
          action: (
            <Button
              variant="secondary"
              title={props.t('plugins.channels.page.manageBot', 'Manage bot')}
              onPress={manageConnection}
            />
          ),
        })}
      />
    );
  })();

  // The bots as the settings list shows them: mark, name, provider, and their health when it needs
  // the reader. Two bots that would read alike say which one each is.
  const connectionTwins = React.useMemo(() => connectionTwinIdentities(availableConnections), [availableConnections]);

  return (
    <Stack gap="medium" testID="channels-binding-create">
      {/* A link needs a connection first: say so rather than offer a button that cannot succeed. */}
      {availableConnections.length === 0 || stage !== 'closed' || props.openerShownAbove ? null : (
        <ContentInset>
          <Row>
            <Button
              testID="channels-binding-create-open"
              title={props.t('plugins.channels.surface.bindingCreateAction', 'Add binding')}
              variant="secondary"
              focusTarget={openerFocusTarget}
              disabled={actionLocked || pairingContext !== undefined}
              onPress={openJourney}
            />
          </Row>
        </ContentInset>
      )}
      {availableConnections.length > 0 ? null : props.connectionSetup ?? (
        <Text
          tone="secondary"
          value={props.t(
            'plugins.channels.surface.bindingCreateNoConnection',
            'Connect an app first, then link a conversation.',
          )}
        />
      )}
      <ContentInset>{stage === 'closed' ? feedbackContent : (
        <Stack gap="medium" testID="channels-binding-create-flow">
          {/* Each step's heading takes focus when the step opens, which names the step once. */}
          {availableConnections.length > 1 ? (
            <ItemGroup
              testID="channels-binding-create-connection"
              title={props.t('plugins.channels.surface.bindingCreateConnection', 'Connection')}
              {...(machineNotReceivingCount === 0 ? {} : {
                description: machineNotReceivingCount === 1
                  ? props.t(
                    'plugins.channels.surface.bindingCreateMachineNotReceivingOne',
                    'Your selected machine isn’t receiving messages for one of these bots.',
                  )
                  : props.t(
                    'plugins.channels.surface.bindingCreateMachineNotReceiving',
                    'Your selected machine isn’t receiving messages for {count} of these bots.',
                    { count: machineNotReceivingCount },
                  ),
              })}
              accessibilityRole="radiogroup"
            >
              {availableConnections.map((connection) => {
                const twinIdentity = connectionTwins.get(connection.connectionId);
                return (
                  <ConnectionListRow
                    key={connection.connectionId}
                    connection={connection}
                    {...(twinIdentity === undefined ? {} : { twinIdentity })}
                    accessibilityRole="radio"
                    selected={connection.connectionId === connectionId}
                    disabled={actionLocked || pairingContext !== undefined}
                    onPress={() => onConnectionChange(connection.connectionId)}
                    t={props.t}
                  />
                );
              })}
            </ItemGroup>
          ) : null}
          {!currentConnectionNeedsYou || botFailureMerged || currentConnectionStatus === undefined ? null : (
            <Banner
              testID="channels-binding-create-connection-attention"
              tone="warning"
              title={currentConnectionStatus.label}
              description={props.t(
                'plugins.channels.page.botAttentionDescription',
                'This is about the bot, so it affects every conversation it serves. Fix it in the bot’s settings.',
              )}
              {...(manageCurrentConnection === undefined ? {} : {
                action: (
                  <Button
                    variant="secondary"
                    title={props.t('plugins.channels.page.manageBot', 'Manage bot')}
                    onPress={manageCurrentConnection}
                  />
                ),
              })}
            />
          )}
          {stage === 'endpoint' ? (
            <Stack gap="small">
              <Heading
                level={2}
                value={props.t('plugins.channels.surface.bindingCreateEndpoint', 'Choose a conversation')}
                focusTarget={stageFocusTarget}
              />
              {currentConnection?.privateChatPairing === undefined ? null : (
                <ItemGroup
                  testID="channels-binding-create-private-chat-group"
                  description={localTransportHelp}
                >
                  <Item
                    testID="channels-binding-create-private-chat"
                    icon={<Icon name="conversations" />}
                    title={currentConnection.privateChatPairing === 'required'
                      ? props.t('plugins.channels.surface.bindingCreateAnyPlace', 'Private chat, group or topic')
                      : props.t('plugins.channels.surface.bindingCreatePrivateChat', 'Private chat')}
                    subtitle={props.t(
                      'plugins.channels.surface.bindingCreatePrivateChatSubtitle',
                      'You send the bot a code, then confirm that it was you',
                    )}
                    disabled={actionLocked}
                    onPress={() => {
                      setEndpointSelection(undefined);
                      setEndpointLabel(currentConnection.privateChatPairing === 'required'
                        ? props.t('plugins.channels.surface.bindingCreateConversation', 'Conversation')
                        : props.t('plugins.channels.surface.bindingCreatePrivateChat', 'Private chat'));
                      setPrincipalSelection(undefined);
                      setInputModeOverride(undefined);
                      setPrivateChatPairing(true);
                      setPairingRequired(true);
                      setFeedback(undefined);
                      enterTargetStage();
                    }}
                  />
                </ItemGroup>
              )}
              {currentConnection?.privateChatPairing === 'required' ? null : (
                <ResolverQueryField
                  kind="endpoint"
                  testID="channels-binding-create-endpoint-query"
                  {...(currentConnection?.privateChatPairing === undefined && localTransportHelp !== undefined
                    ? { description: localTransportHelp } : {})}
                  query={endpointQuery}
                  onChange={setEndpointQuery}
                  onSearch={searchEndpoints}
                  busy={resolveAction.execution.status === 'pending'}
                  disabled={actionLocked}
                  t={props.t}
                />
              )}
              {feedbackContent}
              <ResolverEndpointChoices
                candidates={endpointCandidates}
                disabled={actionLocked}
                onChoose={(candidate) => {
                  setEndpointSelection(bindingCreateEndpointSelection(endpointQuery, candidate));
                  setEndpointLabel(candidate.label ?? props.t('plugins.channels.surface.bindingCreateEndpointFallback', 'Conversation'));
                  setPrincipalQuery('');
                  setPrincipalCandidates([]);
                  setPrincipalSelection(undefined);
                  setPrincipalLabels({});
                  setPairingRequired(false);
                  setProofThread(undefined);
                  setProofLocationKind('destination');
                  setProofThreadQuery('');
                  setProofThreadCandidates(undefined);
                  resetAutomationPages();
                  setInputModeOverride(undefined);
                  setFeedback(undefined);
                  setStage('principal');
                }}
                t={props.t}
              />
              <BindingCreateStepActions
                disabled={actionLocked}
                onCancel={cancelJourney}
                t={props.t}
              />
            </Stack>
          ) : null}
          {stage === 'principal' ? (
            <Stack gap="small">
              <Heading
                level={2}
                value={props.t('plugins.channels.surface.bindingCreatePrincipal', 'Choose who may write')}
                focusTarget={stageFocusTarget}
              />
              <ResolverQueryField
                kind="principal"
                testID="channels-binding-create-principal-query"
                query={principalQuery}
                onChange={setPrincipalQuery}
                onSearch={searchPrincipals}
                busy={resolveAction.execution.status === 'pending'}
                disabled={actionLocked}
                t={props.t}
              />
              {feedbackContent}
              <BindingPrincipalChoices
                testID="channels-binding-create-principal-candidates"
                label={props.t('plugins.channels.surface.bindingCreatePrincipalCandidates', 'People found')}
                candidates={principalCandidates.flatMap((candidate) => (
                  bindingCreatePrincipalSelection(principalQuery, candidate) === undefined ? [] : [candidate]
                ))}
                selected={(principalSelection?.selected ?? []).map((principal) => ({
                  id: principal.id,
                  kind: principal.kind,
                  ...(principalLabels[principal.id] === undefined ? {} : { label: principalLabels[principal.id] }),
                }))}
                disabled={actionLocked}
                onToggle={(candidate) => {
                  const next = bindingCreatePrincipalSelection(principalQuery, candidate, principalSelection);
                  setPrincipalSelection(next);
                  const label = candidate.label;
                  if (label !== undefined) setPrincipalLabels((current) => ({ ...current, [candidate.id]: label }));
                  setAllowBotSenders(next?.selected.some((principal) => principal.kind === 'bot') === true);
                  setFeedback(undefined);
                }}
              />
              <BindingCreateStepActions
                disabled={actionLocked}
                onBack={backToEndpoint}
                onCancel={cancelJourney}
                primary={(
                  <Button
                    title={props.t('plugins.channels.surface.bindingCreateContinue', 'Continue')}
                    disabled={actionLocked || principalSelection === undefined}
                    onPress={continueFromPrincipal}
                  />
                )}
                t={props.t}
              />
            </Stack>
          ) : null}
          {stage === 'target' ? (
            <Stack gap="small">
              <Heading
                level={2}
                value={props.t('plugins.channels.surface.bindingCreateTarget', 'Choose where messages go')}
                focusTarget={stageFocusTarget}
              />
              {pairingRequired && !privateChatPairing ? (
                <Banner
                  tone="secondary"
                  title={props.t('plugins.channels.surface.bindingCreatePairingTitle', 'This app needs a code')}
                  description={props.t(
                    'plugins.channels.surface.bindingCreatePairingDescription',
                    'People can’t be searched here. The person who should write sends your bot a code instead.',
                  )}
                />
              ) : null}
              {/*
                Any conversation new threads can start under may route them: a
                mailbox, a forum group or a channel, whether its people were
                resolved by the provider or will be proved by pairing.
              */}
              {!routerParentSelected ? null : (
                <ItemGroup
                  testID="channels-binding-create-router-option"
                  title={props.t('plugins.channels.surface.bindingCreateRouterTitle', 'A session for each thread')}
                  description={props.t(
                    'plugins.channels.surface.bindingCreateRouterDescription',
                    'Every new thread starts its own session, chosen by routes you set next.',
                  )}
                >
                  <Item
                    testID="channels-binding-target-router"
                    icon={<Icon name="conversations" />}
                    title={props.t('plugins.channels.surface.bindingCreateRouter', 'Route new threads')}
                    showChevron
                    disabled={actionLocked}
                    onPress={() => {
                      setTarget({
                        kind: 'threadRouter',
                        label: props.t('plugins.channels.surface.bindingCreateRouter', 'Route new threads'),
                      });
                      // A paired router starts with one named, empty group: the
                      // person who proves themselves fills it at finalize. No
                      // member is typed or guessed here.
                      setRouterDraft((current) => current ?? {
                        kind: 'threadRouter',
                        principalGroups: [{ id: 'senders', principalIds: pairingRequired ? [] : admittedPrincipalIds }],
                        routes: [],
                      });
                      setNewSessionDraft(undefined);
                      setStage('policies');
                    }}
                  />
                </ItemGroup>
              )}
              <BindingTargetCandidateList
                sessionCandidates={sessionCandidates}
                discussionCandidates={discussionPages.candidates}
                automationCandidates={automationCandidates}
                disabled={actionLocked}
                onSession={(candidate) => {
                  setTarget({ kind: 'session', sessionId: candidate.id, label: candidate.label });
                  setNewSessionDraft(undefined);
                  setStage('policies');
                }}
                onDiscussion={(candidate) => {
                  setTarget({ kind: 'discussion', discussionId: candidate.id, label: candidate.label });
                  setNewSessionDraft(undefined);
                  setStage('policies');
                }}
                onAutomation={(candidate) => {
                  setTarget({
                    kind: 'automation',
                    automationId: candidate.automationId,
                    label: candidate.label,
                    execution: candidate.execution,
                  });
                  setNewSessionDraft(undefined);
                  setStage('policies');
                }}
                t={props.t}
              />
              <BindingTargetLoadControls sessions={sessionsAction} discussions={discussionPages} automations={automationPages} disabled={actionLocked} t={props.t} />
              <BindingCreateStepActions
                disabled={actionLocked}
                onBack={backToPrincipal}
                onCancel={cancelJourney}
                t={props.t}
              />
            </Stack>
          ) : null}
          {stage === 'policies' && target !== undefined ? (
            <Stack gap="small">
              <Heading
                level={2}
                value={props.t('plugins.channels.surface.bindingCreatePolicies', 'How this conversation works')}
                focusTarget={stageFocusTarget}
              />
              <BindingPolicyControls
                fields={{
                  allowBotSenders,
                  inputMode,
                  linkPreviewPolicy,
                  senderFeedback,
                  ...(defaultApprovalProfileId === undefined ? {} : { defaultApprovalProfileId }),
                  ...(approvalProfileLabel === undefined ? {} : { approvalProfileLabel }),
                }}
                signal={props.signal}
                showApprovalProfile={bindingTargetUsesApprovalProfile(target.kind)}
                disabled={actionLocked}
                botSendersLocked={false}
                deliverableInputModes={deliverableInputModes}
                onChange={(patch) => {
                  if (patch.allowBotSenders !== undefined) setAllowBotSenders(patch.allowBotSenders);
                  if (patch.inputMode !== undefined) setInputModeOverride(patch.inputMode === defaultInputMode ? undefined : patch.inputMode);
                  if (patch.linkPreviewPolicy !== undefined) setLinkPreviewPolicy(patch.linkPreviewPolicy);
                  if (patch.senderFeedback !== undefined) setSenderFeedbackOverride(patch.senderFeedback);
                  if (patch.defaultApprovalProfileId !== undefined) setDefaultApprovalProfileId(patch.defaultApprovalProfileId);
                  if (patch.approvalProfileLabel !== undefined) setApprovalProfileLabel(patch.approvalProfileLabel);
                }}
                t={props.t}
              />
              {target.kind === 'session' ? (
                createSessionTarget === undefined ? null : (
                  <BindingSessionTargetPolicyControls
                    target={createSessionTarget}
                    answersOnly={answersOnly}
                    admittedPrincipalIds={admittedPrincipalIds}
                    retainedApprovalPrincipalIds={retainedApprovalPrincipalIds}
                    disabled={actionLocked}
                    configureNewSessionAvailable={newSessionRecipeSelection.available}
                    onChange={updateCreateSessionTarget}
                    onRetainApprovalPrincipalIds={setRetainedApprovalPrincipalIds}
                    onConfigureNewSession={selectNewSessionRecipe}
                    t={props.t}
                  />
                )
              ) : null}
              {target.kind === 'threadRouter' && routerDraft !== undefined ? (
                <ThreadRouterControls
                  target={routerDraft}
                  admittedPrincipalIds={admittedPrincipalIds}
                  membership={pairingRequired ? 'pairing' : 'resolved'}
                  disabled={actionLocked}
                  signal={props.signal}
                  onChange={(transform) => setRouterDraft((current) => (current === undefined ? current : transform(current)))}
                  onRecipeUnavailable={() => setFeedback('newSessionUnavailable')}
                  t={props.t}
                />
              ) : null}
              {target.kind === 'automation' ? (
                <BindingAutomationTargetPolicyControls
                  resultDelivery={automationResultDelivery}
                  disabled={actionLocked}
                  onChange={setAutomationResultDelivery}
                  t={props.t}
                />
              ) : null}
              <BindingCreateStepActions
                disabled={actionLocked}
                onBack={backToTarget}
                onCancel={cancelJourney}
                primary={(
                  <Button
                    title={props.t('plugins.channels.surface.bindingCreateReview', 'Review conversation')}
                    disabled={actionLocked || !createApprovalAudienceValid}
                    onPress={() => setStage('review')}
                  />
                )}
                t={props.t}
              />
            </Stack>
          ) : null}
          {stage === 'review'
            && target !== undefined
            && pairingCreateOutcomeUnknown
            && pairingCreateRequest !== undefined ? (
              <BindingCreatePairingRecovery
                connectionId={pairingCreateRequest.connectionId}
                pairingRequestId={pairingCreateRequest.pairingRequestId}
                onRecovered={onPairingCreateRecovered}
                onNotFound={onPairingCreateNotFound}
                t={props.t}
              />
            ) : null}
          {stage === 'review'
            && target !== undefined
            && !pairingCreateOutcomeUnknown
            && pairingContext !== undefined ? (
            <BindingCreatePairingHandoff
              key={pairingContext.challengeId}
              pairing={pairingContext}
              webhookOffer={webhookOffer}
              target={{ label: bindingTargetKindLabel(target.kind, props.t), value: target.label }}
              onNewCode={(replacePairedSender) => {
                setPairingContext(undefined);
                void createPairing(replacePairedSender);
              }}
              signal={props.signal}
              onBindingsRefresh={props.onRefresh}
              onCompleted={(bindingId) => {
                // The pairing view is finished: the returned binding continues
                // through the existing binding editor, which is the one owner
                // of reviewing and enabling a saved binding.
                resetJourney();
                props.onPairingCompleted?.(bindingId);
              }}
              onClose={cancelJourney}
              t={props.t}
            />
          ) : null}
          {stage === 'review'
            && target !== undefined
            && !pairingCreateOutcomeUnknown
            && pairingContext === undefined ? (
            <Stack gap="small">
              <Heading
                level={2}
                value={props.t('plugins.channels.surface.bindingCreateReview', 'Review conversation')}
                focusTarget={stageFocusTarget}
              />
              {/*
                Shared proof: the conversation being connected and the place the
                code is posted are two facts, shown as two rows. The code is
                visible to everyone there, which the description says before
                the challenge exists.
              */}
              {!sharedDestinationPairing ? null : (
                <ItemGroup
                  testID="channels-binding-create-proof-location"
                  title={props.t('plugins.channels.surface.bindingCreateProofTitle', 'Where to send the code')}
                  description={props.t(
                    'plugins.channels.surface.bindingCreateProofChoiceDescription',
                    'Connecting {destination}. The code proves who you are; you check who sent it before anything is turned on.',
                    { destination: endpointLabel ?? props.t('plugins.channels.surface.bindingCreateEndpointFallback', 'Conversation') },
                  )}
                  accessibilityRole="radiogroup"
                >
                  <Item
                    testID="channels-binding-create-proof-kind:destination"
                    accessibilityRole="radio"
                    selected={proofLocationKind === 'destination'}
                    disabled={actionLocked}
                    title={props.t('plugins.channels.surface.bindingCreateProofDestination', 'This conversation')}
                    accessibilityLabel={props.t('plugins.channels.surface.bindingCreateProofDestination', 'This conversation')}
                    subtitle={proofDestinationHint}
                    accessibilityHint={proofDestinationHint}
                    onPress={() => setProofLocationKind('destination')}
                  />
                  {!proofThreadsAvailable ? null : (
                    <Item
                      testID="channels-binding-create-proof-kind:thread"
                      accessibilityRole="radio"
                      selected={proofLocationKind === 'thread'}
                      disabled={actionLocked}
                      title={props.t('plugins.channels.surface.bindingCreateProofThread', 'One of its topics')}
                      accessibilityLabel={props.t('plugins.channels.surface.bindingCreateProofThread', 'One of its topics')}
                      subtitle={proofThreadHint}
                      accessibilityHint={proofThreadHint}
                      onPress={() => setProofLocationKind('thread')}
                    />
                  )}
                  <Item
                    testID="channels-binding-create-proof-kind:private"
                    accessibilityRole="radio"
                    selected={proofLocationKind === 'private'}
                    disabled={actionLocked}
                    title={props.t('plugins.channels.surface.bindingCreateProofPrivate', 'A private message to the bot')}
                    accessibilityLabel={props.t('plugins.channels.surface.bindingCreateProofPrivate', 'A private message to the bot')}
                    subtitle={proofPrivateHint}
                    accessibilityHint={proofPrivateHint}
                    onPress={() => setProofLocationKind('private')}
                  />
                </ItemGroup>
              )}
              {!proofThreadsAvailable || proofLocationKind !== 'thread' ? null : (
                <ItemGroup
                  testID="channels-binding-create-proof-thread"
                  title={props.t('plugins.channels.surface.bindingCreateProofThreadQuery', 'Topic or thread')}
                  description={props.t(
                    'plugins.channels.surface.bindingCreateProofThreadDescription',
                    'Search the topics and threads of {parent} by name or ID.',
                    { parent: endpointLabel ?? props.t('plugins.channels.surface.bindingCreateEndpointFallback', 'Conversation') },
                  )}
                >
                  <Item
                    title={props.t('plugins.channels.surface.bindingCreateProofThreadQuery', 'Topic or thread')}
                    accessoryWraps
                    accessoryOutsidePressable
                    accessory={(
                      <Row gap="small" align="center" wrap>
                        <Form.TextField
                          testID="channels-binding-create-proof-thread-query"
                          label={props.t('plugins.channels.surface.bindingCreateProofThreadQuery', 'Topic or thread')}
                          presentation="field"
                          value={proofThreadQuery}
                          autoCapitalize="none"
                          disabled={actionLocked}
                          onChange={setProofThreadQuery}
                        />
                        <Button
                          testID="channels-binding-create-proof-thread-search"
                          variant="secondary"
                          title={props.t('plugins.channels.surface.bindingCreateProofThreadSearch', 'Find')}
                          busy={resolveAction.execution.status === 'pending'}
                          disabled={actionLocked || proofThreadQuery.trim() === ''}
                          onPress={searchProofThreads}
                        />
                      </Row>
                    )}
                  />
                  {proofThreadCandidates === undefined
                    ? null
                    : proofThreadCandidates.length === 0 ? (
                      <Item
                        testID="channels-binding-create-proof-thread-empty"
                        subtitle={props.t(
                          'plugins.channels.surface.bindingCreateProofThreadEmpty',
                          'No topic or thread of {parent} matches. Search by its name or ID.',
                          { parent: endpointLabel ?? props.t('plugins.channels.surface.bindingCreateEndpointFallback', 'Conversation') },
                        )}
                      />
                    ) : proofThreadCandidates.map((candidate) => (
                      <Item
                        key={candidate.id}
                        testID={`channels-binding-create-proof-thread:${candidate.id}`}
                        title={pairingPlaceLabel(candidate, props.t)}
                        subtitle={candidate.id}
                        selected={proofThread?.candidate.id === candidate.id}
                        disabled={actionLocked}
                        onPress={() => {
                          setProofThread({
                            candidate,
                            selection: bindingCreateEndpointSelection(proofThreadQuery, candidate, ['thread']),
                          });
                          setFeedback(undefined);
                        }}
                      />
                    ))}
                </ItemGroup>
              )}
              {!sharedProof || proofLocationIncomplete ? null : (
                <Banner
                  testID="channels-binding-create-proof-race"
                  tone="secondary"
                  title={props.t(
                    'plugins.channels.surface.bindingCreatePairingSharedRaceTitle',
                    'Anyone in {place} can see this code',
                    { place: selectedProofThread === undefined
                      ? endpointLabel ?? props.t('plugins.channels.surface.bindingCreateEndpointFallback', 'Conversation')
                      : pairingPlaceLabel(selectedProofThread.candidate, props.t) },
                  )}
                  description={props.t(
                    'plugins.channels.surface.bindingCreatePairingSharedRaceDescription',
                    'Whoever sends it first is proposed. You see who it was, and nothing is turned on until you approve them.',
                  )}
                />
              )}
              <ConversationPrivacyNote
                testID="channels-binding-create-privacy-disclosure"
                accountEncryptionMode={surface.accountEncryptionMode}
                transport={currentConnection?.selectedTransport}
                t={props.t}
              />
              <Stack gap="medium" testID="channels-binding-create-summary">
                <ReviewFacts
                  title={props.t('plugins.channels.surface.bindingCreateSummary', 'Summary')}
                  facts={[
                    {
                      label: props.t('plugins.channels.surface.provider', 'App'),
                      value: providerDisplayName,
                    },
                    ...(currentConnection === undefined ? [] : [{
                      label: props.t('plugins.channels.surface.transport', 'How messages arrive'),
                      value: transportLabel(currentConnection.selectedTransport, props.t),
                    }]),
                    {
                      label: props.t('plugins.channels.surface.bindingCreateConversation', 'Conversation'),
                      value: endpointLabel ?? props.t('plugins.channels.surface.bindingCreateEndpointFallback', 'Conversation'),
                    },
                    {
                      label: props.t('plugins.channels.surface.bindingCreateAllowedSender', 'Who may write'),
                      value: pairingRequired
                        ? props.t('plugins.channels.surface.bindingCreatePairingRequiredSummary', 'The person who sends the code')
                        : selectedPrincipalSummary,
                    },
                    {
                      label: bindingTargetKindLabel(target.kind, props.t),
                      value: target.label,
                    },
                  ]}
                />
                <ReviewFacts
                  title={props.t('plugins.channels.surface.bindingCreatePolicySummary', 'How this conversation works')}
                  facts={[
                    {
                      label: props.t('plugins.channels.surface.bindingCreateInputMode', 'Incoming messages'),
                      value: bindingInputModeLabel(inputMode, props.t),
                    },
                    ...(target.kind === 'session' ? (
                      createSessionTarget === undefined ? [] : bindingSessionTargetPolicyFacts(createSessionTarget, props.t)
                    ) : target.kind === 'discussion' ? [
                      { label: props.t('plugins.channels.surface.bindingDiscussionDelivery', 'Discussion delivery'),
                        value: bindingDeliveryModeLabel('repliesOnly', props.t) },
                    ] : target.kind === 'threadRouter' ? [
                      {
                        label: props.t('plugins.channels.surface.routerGroupsTitle', 'Sender groups'),
                        value: (routerDraft?.principalGroups ?? [])
                          .map((group) => `${group.id} (${group.principalIds.length})`).join(', '),
                      },
                      {
                        label: props.t('plugins.channels.surface.routerRoutesTitle', 'Routes'),
                        value: routerDraft === undefined || routerDraft.routes.length === 0
                          ? props.t('plugins.channels.page.routerNoRoutes', 'No routes yet')
                          : routerDraft.routes.map((route) => routerRouteSummary(route, props.t, summarizeRecipe)).join('; '),
                      },
                    ] : [
                      {
                        label: props.t('plugins.channels.surface.bindingCreateDeliveryMode', 'What goes back'),
                        value: bindingDeliveryModeLabel(
                          automationResultDelivery,
                          props.t,
                        ),
                      },
                      // Binding an Automation delegates unattended execution to
                      // an external sender. Name that consequence and the
                      // Automation's own effect before the binding is created.
                      {
                        label: props.t('plugins.channels.surface.bindingCreateAutomationEffect', 'What an allowed sender starts'),
                        value: bindingCreateAutomationEffectLabel(target.execution, props.t),
                      },
                      {
                        label: props.t('plugins.channels.surface.bindingCreateAutomationState', 'Workflow state'),
                        value: target.execution.enabled
                          ? props.t('plugins.channels.surface.bindingCreateAutomationEnabled', 'Enabled')
                          : props.t(
                            'plugins.channels.surface.bindingCreateAutomationDisabled',
                            'Disabled — messages will not run it until it is enabled',
                          ),
                      },
                      {
                        label: props.t('plugins.channels.surface.bindingCreateAutomationAuthority', 'What the Workflow may do'),
                        value: props.t(
                          'plugins.channels.surface.bindingCreateAutomationAuthorityValue',
                          'It runs by itself with everything its own settings allow. Linking this conversation doesn’t limit it.',
                        ),
                      },
                    ]),
                    ...bindingPolicyFacts(
                      { allowBotSenders, defaultApprovalProfileId, approvalProfileLabel, linkPreviewPolicy, senderFeedback },
                      target.kind,
                      props.t,
                    ),
                    ...(currentConnection?.selectedTransport === 'durablePush' ? [{
                      label: props.t('plugins.channels.surface.bindingCreateWebhookBoundary', 'How messages are checked'),
                      value: props.t(
                        'plugins.channels.surface.bindingCreateWebhookBoundaryDurablePush',
                        'The app sends them to your Home, which checks that they are genuine before it stores them.',
                      ),
                    }] : []),
                  ]}
                />
              </Stack>
              <BindingCreateStepActions
                disabled={actionLocked}
                backDisabled={feedback === 'created'}
                onBack={backToPolicies}
                onCancel={cancelJourney}
                primary={(
                  <Button
                    testID="channels-binding-create-submit"
                    title={pairingRequired
                      ? props.t('plugins.channels.surface.bindingCreatePairingConfirm', 'Create code')
                      : props.t('plugins.channels.surface.bindingCreateConfirm', 'Link conversation')}
                    busy={createAction.execution.status === 'pending' || pairingAction.execution.status === 'pending'}
                    disabled={actionLocked || feedback === 'created' || (pairingRequired && proofLocationIncomplete)}
                    onPress={pairingRequired ? () => createPairing() : createBinding}
                  />
                )}
                t={props.t}
              />
            </Stack>
          ) : null}
          {feedbackInSearchStep ? null : feedbackContent}
        </Stack>
      )}</ContentInset>
    </Stack>
  );
}

/**
 * The binding list is intentionally summary-only. This journey reads the
 * exact private row only after its owner selects Edit, then keeps the draft
 * inside the mounted editor until it is cancelled or confirmed.
 */
/**
 * The binding-policy facts that are decided entirely from the retained binding
 * row: no provider resolution, target verification, or transport call. This is
 * exactly the set the Account-local transition and CAS owner accepts, so the
 * daemon-backed editor and the cold-offline editor present one control set.
 */
type BindingPolicyFields = Readonly<{
  defaultApprovalProfileId?: string | null;
  /** The name of a profile picked here; a saved link only holds the id. */
  approvalProfileLabel?: string;
  allowBotSenders: boolean;
  inputMode: BindingInputMode;
  inboundDebounceMs: string;
  linkPreviewPolicy: 'suppress' | 'providerDefault';
  senderFeedback: 'off' | 'eligibleRefusals';
  enabled: boolean;
}>;

const BINDING_INPUT_MODE_LABEL_KEY: Readonly<Record<BindingInputMode, Readonly<{ key: string; fallback: string }>>> = {
  directMentionsOnly: { key: 'plugins.channels.surface.bindingCreateInputDirect', fallback: 'Only when the bot is mentioned' },
  addressedMessages: { key: 'plugins.channels.surface.bindingCreateInputAddressed', fallback: 'Mentions and replies to the bot' },
  allAllowedMessages: { key: 'plugins.channels.surface.bindingCreateInputAll', fallback: 'Every message from people you let in' },
};

/** One option list for every incoming-message chooser on this surface. */
function bindingInputModeOptions(
  modes: readonly BindingInputMode[],
  t: Translate,
): readonly Readonly<{ value: string; label: string }>[] {
  return modes.map((mode) => ({
    value: mode,
    label: t(BINDING_INPUT_MODE_LABEL_KEY[mode].key, BINDING_INPUT_MODE_LABEL_KEY[mode].fallback),
  }));
}

/**
 * What this connection's integration can actually deliver here, decided by the
 * one protocol owner the create/update writer also uses.
 */
function deliverableBindingInputModes(input: Readonly<{
  audience: BindingEndpointAudience;
  connection?: ChannelsConnection;
}>): readonly BindingInputMode[] {
  return conversationBindingInputModesForEndpointV1({
    audience: input.audience,
    ...(input.connection?.sharedEndpointInputModes === undefined
      ? {}
      : { sharedEndpointInputModes: input.connection.sharedEndpointInputModes }),
  });
}

/** Only what starts or steers a Session asks for approvals. */
function bindingTargetUsesApprovalProfile(kind: BindingEditorTarget['kind']): boolean {
  return kind === 'session' || kind === 'threadRouter';
}

function bindingApprovalProfileLabel(
  fields: Pick<BindingPolicyFields, 'defaultApprovalProfileId' | 'approvalProfileLabel'>,
  t: Translate,
): string {
  return fields.approvalProfileLabel ?? (fields.defaultApprovalProfileId == null
    ? t('plugins.channels.surface.bindingApprovalProfileAccount', 'Your approval settings')
    : t('plugins.channels.surface.bindingApprovalProfileSaved', 'Saved profile'));
}

function BindingApprovalProfileField(props: Readonly<{
  fields: Pick<BindingPolicyFields, 'defaultApprovalProfileId' | 'approvalProfileLabel'>;
  onChange: (patch: Partial<BindingPolicyFields>) => void;
  disabled: boolean;
  signal: AbortSignal;
  /** Set by the section the row stands in. */
  showDivider?: boolean;
  t: Translate;
}>): React.ReactElement {
  const host = usePluginHostApi();
  const [pending, setPending] = React.useState(false);
  const [refusal, setRefusal] = React.useState<ProviderSelectionRefusal>();
  const selecting = React.useRef(false);
  const choose = async () => {
    if (selecting.current || props.signal.aborted) return;
    selecting.current = true;
    setPending(true);
    setRefusal(undefined);
    try {
      const result = await host.selectActionInput({
        hostAction: { action: 'session.approval_profile.set', projection: 'approvalProfile' },
        approvalProfileId: props.fields.defaultApprovalProfileId ?? null,
      }, { signal: props.signal });
      if (props.signal.aborted || result.kind !== 'approvalProfile') return;
      props.onChange({ defaultApprovalProfileId: result.profileId, approvalProfileLabel: result.label });
    } catch (error) {
      if (!props.signal.aborted) setRefusal(providerSelectionRefusal(error));
    } finally {
      selecting.current = false;
      if (!props.signal.aborted) setPending(false);
    }
  };
  const title = props.t('plugins.channels.surface.bindingApprovalProfile', 'Approval profile');
  return (
    <Item
      title={title}
      subtitle={bindingApprovalProfileLabel(props.fields, props.t)}
      showDivider={props.showDivider}
      {...(refusal === undefined ? {} : {
        detail: hostRefusalDescription(refusal.error, props.t(
          'plugins.channels.surface.bindingApprovalProfileUnavailable', 'Approval profiles are unavailable.',
        )),
        detailTone: 'danger' as const,
      })}
      accessoryOutsidePressable
      accessory={(
        <Button
          title={props.t('plugins.channels.surface.bindingApprovalProfileChoose', 'Choose approval profile')}
          variant="secondary"
          busy={pending}
          disabled={props.disabled || !host.version().methods.includes('selectActionInput')}
          onPress={choose}
        />
      )}
    />
  );
}

/**
 * How a conversation takes messages in, as one page section: one row per
 * decision, the control beside its name (a switch, a two-way segmented choice)
 * or beneath it (the described incoming-message choices, the grouping delay).
 */
function BindingPolicyControls(props: Readonly<{
  /** A conversation being linked has no on switch and no grouping delay yet. */
  fields: Omit<BindingPolicyFields, 'enabled' | 'inboundDebounceMs'> & Partial<Pick<BindingPolicyFields, 'enabled' | 'inboundDebounceMs'>>;
  signal: AbortSignal;
  showApprovalProfile: boolean;
  disabled: boolean;
  botSendersLocked: boolean;
  debounceValid?: boolean;
  deliverableInputModes: readonly BindingInputMode[];
  onChange: (patch: Partial<BindingPolicyFields>) => void;
  t: Translate;
}>): React.ReactElement {
  const { fields, onChange } = props;
  const { locale } = useSurfaceContext();
  const enabledLabel = props.t('plugins.channels.surface.bindingEditEnabled', 'Turn this conversation on');
  const allowBotsLabel = props.t('plugins.channels.surface.bindingCreateAllowBots', 'Let other bots write');
  const linkPreviewLabel = props.t('plugins.channels.surface.bindingCreateLinkPreview', 'Link previews');
  const senderFeedbackLabel = props.t('plugins.channels.surface.bindingCreateSenderFeedback', 'When a message isn’t passed on');
  const inputModeLabel = props.t('plugins.channels.surface.bindingCreateInputMode', 'Incoming messages');
  const debounceLabel = props.t('plugins.channels.surface.bindingEditDebounce', 'Message grouping delay');
  return (
    <ItemGroup
      testID="channels-binding-policy"
      title={props.t('plugins.channels.surface.bindingPolicySection', 'Messages')}
      description={props.t('plugins.channels.surface.bindingPolicySectionDescription', 'What this conversation takes in, and how it answers.')}
    >
      {fields.enabled === undefined ? null : (
      <Item
        title={enabledLabel}
        accessoryOutsidePressable
        accessory={(
          <Form.Toggle
            label={enabledLabel}
            value={fields.enabled}
            disabled={props.disabled}
            onChange={(enabled) => onChange({ enabled })}
          />
        )}
      />
      )}
      <Item
        title={allowBotsLabel}
        accessoryOutsidePressable
        accessory={(
          <Form.Toggle
            label={allowBotsLabel}
            value={fields.allowBotSenders}
            disabled={props.disabled || props.botSendersLocked}
            onChange={(allowBotSenders) => onChange({ allowBotSenders })}
          />
        )}
      />
      {/* Three long choices: a field that opens the shared menu (segments overflow a phone). */}
      <Item
        title={inputModeLabel}
        {...(props.deliverableInputModes.length >= 3 ? {} : {
          subtitle: props.t(
            'plugins.channels.surface.bindingInputModeCapability',
            'This integration only delivers messages that address it in a shared conversation, so broader incoming message policies are unavailable.',
          ),
        })}
        fieldAccessory
        accessoryOutsidePressable
        accessory={(
          <Form.Select
            testID="channels-binding-input-mode"
            presentation="field"
            label={inputModeLabel}
            options={bindingInputModeOptions(props.deliverableInputModes, props.t)}
            value={fields.inputMode}
            disabled={props.disabled}
            onChange={(inputMode) => {
              if (!isBindingInputMode(inputMode)) return;
              onChange({ inputMode });
            }}
          />
        )}
      />
      {props.showApprovalProfile ? (
        <BindingApprovalProfileField
          fields={fields}
          onChange={onChange}
          signal={props.signal}
          disabled={props.disabled}
          t={props.t}
        />
      ) : null}
      {/* Seven durations: a field that opens the shared menu. */}
      {fields.inboundDebounceMs === undefined ? null : (
      <Item
        title={debounceLabel}
        {...(props.debounceValid !== false ? {} : {
          detail: props.t('plugins.channels.surface.bindingEditDebounceInvalid', 'Enter a whole number of milliseconds.'),
          detailTone: 'danger' as const,
        })}
        fieldAccessory
        accessoryOutsidePressable
        accessory={(
          <Form.Select
            testID="channels-binding-inbound-debounce"
            presentation="field"
            label={debounceLabel}
            options={durationPresetOptions(INBOUND_GROUPING_PRESETS_MS, fields.inboundDebounceMs, props.t, locale)}
            value={fields.inboundDebounceMs}
            disabled={props.disabled}
            onChange={(inboundDebounceMs) => {
              const selected = readActionInputOptionValue(inboundDebounceMs);
              if (typeof selected !== 'string') return;
              onChange({ inboundDebounceMs: selected });
            }}
          />
        )}
      />
      )}
      <Item
        title={linkPreviewLabel}
        accessoryWraps
        accessoryOutsidePressable
        accessory={(
          <Form.Select
            presentation="segmented"
            label={linkPreviewLabel}
            options={[
              { value: 'suppress', label: props.t('plugins.channels.surface.bindingCreateLinkPreviewSuppress', 'Don’t show them') },
              { value: 'providerDefault', label: props.t('plugins.channels.surface.bindingCreateLinkPreviewProviderDefault', 'As the app does it') },
            ]}
            value={fields.linkPreviewPolicy}
            disabled={props.disabled}
            onChange={(linkPreviewPolicy) => {
              if (linkPreviewPolicy !== 'suppress' && linkPreviewPolicy !== 'providerDefault') return;
              onChange({ linkPreviewPolicy });
            }}
          />
        )}
      />
      <Item
        title={senderFeedbackLabel}
        accessoryWraps
        accessoryOutsidePressable
        accessory={(
          <Form.Select
            presentation="segmented"
            label={senderFeedbackLabel}
            options={[
              { value: 'off', label: props.t('plugins.channels.surface.bindingCreateSenderFeedbackOff', 'Say nothing') },
              { value: 'eligibleRefusals', label: props.t('plugins.channels.surface.bindingCreateSenderFeedbackRefusals', 'Tell the sender why') },
            ]}
            value={fields.senderFeedback}
            disabled={props.disabled}
            onChange={(senderFeedback) => {
              if (senderFeedback !== 'off' && senderFeedback !== 'eligibleRefusals') return;
              onChange({ senderFeedback });
            }}
          />
        )}
      />
    </ItemGroup>
  );
}

/** What a Workflow sends back to the conversation. */
function BindingAutomationTargetPolicyControls(props: Readonly<{
  resultDelivery: 'none' | 'finalResult';
  disabled: boolean;
  onChange: (resultDelivery: 'none' | 'finalResult') => void;
  t: Translate;
}>): React.ReactElement {
  const label = props.t('plugins.channels.surface.bindingCreateDeliveryMode', 'What goes back');
  return (
    <ItemGroup title={props.t('plugins.channels.surface.bindingEditAutomationPolicyTitle', 'In the Workflow')}>
      <Item
        title={label}
        accessoryWraps
        accessoryOutsidePressable
        accessory={(
          <Form.Select
            testID="channels-binding-automation-result-delivery"
            presentation="segmented"
            label={label}
            options={[
              { value: 'none', label: bindingDeliveryModeLabel('none', props.t) },
              { value: 'finalResult', label: bindingDeliveryModeLabel('finalResult', props.t) },
            ]}
            value={props.resultDelivery}
            disabled={props.disabled}
            onChange={(resultDelivery) => {
              if (resultDelivery === 'none' || resultDelivery === 'finalResult') props.onChange(resultDelivery);
            }}
          />
        )}
      />
    </ItemGroup>
  );
}

function BindingEditJourney(props: Readonly<{
  bindingId: string;
  presentation?: BindingPresentation;
  connections: readonly ChannelsConnection[];
  resource: ResourcePresentation;
  signal: AbortSignal;
  onRefresh: () => void;
  onBindingCommitted: (binding: ChannelsBinding) => void;
  onRefreshConnection: () => void;
  onClose: (restoreOriginFocus: boolean) => void;
  /** Open on the target step instead of the policy summary. */
  initialStage?: 'target';
  t: Translate;
}>): React.ReactElement {
  const { locale } = useSurfaceContext();
  const hostApi = usePluginHostApi();
  const readAction = useExecutePluginAction(CONVERSATION_MANAGEMENT_ACTION_IDS_V1.bindingRead);
  const updateAction = useExecutePluginAction(CONVERSATION_MANAGEMENT_ACTION_IDS_V1.bindingUpdate);
  const discussionPages = useDiscussionCandidatePages({ signal: props.signal, isLocked: () => actionLocked });
  const resolveAction = useExecutePluginAction(CONVERSATION_MANAGEMENT_ACTION_IDS_V1.bindingResolve);
  const sessionsAction = useSessionCandidatePages({
    signal: props.signal,
    isLocked: () => actionLocked,
    onStarted: () => setFeedback(undefined),
    onUnavailable: () => setFeedback('sessionUnavailable'),
  });
  const automationPages = useBindingAutomationTargetPages({
    signal: props.signal,
    isLocked: () => actionLocked,
    onStarted: () => setFeedback(undefined),
    onUnavailable: () => setFeedback('automationUnavailable'),
  });
  const stageFocusTarget = usePluginUiFocusTarget();
  const feedbackFocusTarget = usePluginUiFocusTarget();
  const [detail, setDetail] = React.useState<BindingEditorDetail | undefined>();
  const [draft, setDraft] = React.useState<BindingEditorDraft | undefined>();
  const [stage, setStage] = React.useState<BindingEditorStage>('policies');
  const [detailPending, setDetailPending] = React.useState(true);
  const [feedback, setFeedback] = React.useState<BindingEditorFeedback | undefined>();
  const [resolverRefusal, setResolverRefusal] = React.useState<ResolverRefusal | undefined>();
  const showResolverNotReady = React.useCallback((failure: ConversationProviderFailureV1) => {
    const refusal = resolverRefusalOf(failure);
    setResolverRefusal(refusal);
    setFeedback(refusal === undefined ? 'resolverNotReady' : 'resolverRefused');
  }, []);
  const [outcomeUnknown, setOutcomeUnknown] = React.useState(false);
  const [requiresReresolution, setRequiresReresolution] = React.useState(false);
  const [readConnectionRevision, setReadConnectionRevision] = React.useState<number | undefined>();
  const [endpointQuery, setEndpointQuery] = React.useState('');
  const [endpointCandidates, setEndpointCandidates] = React.useState<readonly BindingCreateEndpointCandidate[]>([]);
  const [endpointSelection, setEndpointSelection] = React.useState<BindingCreateEndpointSelection | undefined>();
  const [endpointLabel, setEndpointLabel] = React.useState<string | undefined>();
  const [principalQuery, setPrincipalQuery] = React.useState('');
  const [principalCandidates, setPrincipalCandidates] = React.useState<readonly BindingCreatePrincipalCandidate[]>([]);
  const [selectedPrincipals, setSelectedPrincipals] = React.useState<readonly (BindingEditorPrincipalCandidate & Readonly<{ query: string }>)[]>([]);
  const [audienceResolution, setAudienceResolution] = React.useState<BindingEditorAudienceResolution>('none');
  const {
    candidates: sessionCandidates,
    load: loadSessions,
  } = sessionsAction;
  const { candidates: automationCandidates } = automationPages;
  const mountedRef = React.useRef(true);
  const initialReadStartedRef = React.useRef(false);
  const submittingRef = React.useRef(false);

  const currentConnectionId = detail?.binding.connectionId ?? props.presentation?.binding.connectionId;
  const currentConnection = props.connections.find((connection) => connection.connectionId === currentConnectionId);
  const summaryChanged = detail !== undefined && (
    props.presentation === undefined || props.presentation.binding.revision !== detail.revision
  );
  const connectionChanged = detail !== undefined && readConnectionRevision !== undefined && (
    currentConnection === undefined || currentConnection.revision !== readConnectionRevision
  );
  const finalizingDelete = detail?.binding.deletionState === 'finalizingDelete'
    || props.presentation?.binding.deletionState === 'finalizingDelete';
  const providerControlsAvailable = currentConnection !== undefined
    && currentConnection.deletionState === 'none';
  const debounceMs = draft === undefined ? undefined : bindingEditorDebounceMs(draft.inboundDebounceMs);
  const targetLabel = useBindingEditorTargetLabel(draft?.target, props.t);
  const selectedAudienceIncludesBot = draft?.audienceSelection?.principalSelection.selected.some((principal) => (
    principal.kind === 'bot'
  )) === true;
  // The edited binding's current destination decides every audience-derived
  // default this editor offers, including the delivery mode a retarget to a
  // Session has to name before the owner has expressed one.
  const editorEndpointAudience: BindingEndpointAudience = draft?.audienceSelection?.endpointSelection.selected.audience
    ?? detail?.binding.endpoint.audience
    ?? props.presentation?.binding.endpoint.audience
    ?? 'shared';
  const answersOnly = useConversationProviderAnswersOnly(currentConnection?.providerPluginId);
  const newSessionRecipeSelection = useBindingNewSessionRecipeSelection({
    signal: props.signal,
    isLocked: () => actionLocked || draft?.target.kind !== 'session',
    onStarted: () => setFeedback(undefined),
    onUnavailable: () => setFeedback('newSessionUnavailable'),
    onSelected: (recipe) => setDraft((current) => (current?.target.kind !== 'session' ? current : {
      ...current,
      targetChanged: true,
      target: {
        ...current.target,
        policy: {
          ...current.target.policy,
          newSession: { kind: 'enabled', recipe },
        },
      },
    })),
  });
  const actionLocked = detailPending
    || outcomeUnknown
    || updateAction.execution.status === 'pending'
    || updateAction.execution.status === 'outcomeUnknown'
    || resolveAction.execution.status === 'pending'
    || sessionsAction.execution.status === 'pending'
    || discussionPages.loading
    || automationPages.loading
    || newSessionRecipeSelection.pending;
  const saveLocked = actionLocked
    || detail === undefined
    || draft === undefined
    || debounceMs === undefined
    || finalizingDelete
    || summaryChanged
    || connectionChanged
    || !providerControlsAvailable
    || requiresReresolution;

  React.useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const readDetail = React.useCallback(async (input: Readonly<{
    preserveDraft: boolean;
  }>): Promise<BindingEditorDetail | undefined> => {
    if (props.signal.aborted) return undefined;
    setDetailPending(true);
    try {
      const settled = await readAction.execute({ bindingId: props.bindingId });
      if (!mountedRef.current || props.signal.aborted) return undefined;
      if (settled.status !== 'success') {
        setDetailPending(false);
        setFeedback('readUnavailable');
        return undefined;
      }
      const parsed = ConversationBindingReadResultV1Schema.safeParse(settled.result);
      if (!parsed.success || parsed.data.kind === 'automationAssociation') {
        setDetailPending(false);
        setFeedback('readUnavailable');
        return undefined;
      }
      if (parsed.data.kind === 'notFound') {
        setDetailPending(false);
        setDetail(undefined);
        setFeedback('notFound');
        return undefined;
      }
      const nextDraft = bindingEditorDraftFromBinding(parsed.data.binding);
      if (nextDraft === undefined) {
        setDetailPending(false);
        setDetail(undefined);
        setDraft(undefined);
        setFeedback('readUnavailable');
        return undefined;
      }
      setDetailPending(false);
      setDetail(parsed.data);
      setReadConnectionRevision(currentConnection?.revision);
      setDraft((current) => input.preserveDraft && current !== undefined
        ? current
        : nextDraft);
      setFeedback(undefined);
      return parsed.data;
    } catch {
      if (mountedRef.current && !props.signal.aborted) {
        setDetailPending(false);
        setFeedback('readUnavailable');
      }
      return undefined;
    }
  }, [currentConnection?.revision, props.bindingId, props.signal, readAction]);

  React.useEffect(() => {
    if (initialReadStartedRef.current) return;
    initialReadStartedRef.current = true;
    void readDetail({ preserveDraft: false });
  }, [readDetail]);

  React.useEffect(() => {
    if (detail === undefined) return;
    stageFocusTarget.focus();
  }, [detail, stage, stageFocusTarget]);

  React.useEffect(() => {
    if (feedback === undefined && !outcomeUnknown && !summaryChanged && !connectionChanged) return;
    feedbackFocusTarget.focus();
  }, [connectionChanged, feedback, feedbackFocusTarget, outcomeUnknown, summaryChanged]);

  React.useEffect(() => {
    if (!connectionChanged) return;
    setRequiresReresolution(true);
    setAudienceResolution('none');
    setEndpointSelection(undefined);
    setEndpointLabel(undefined);
    setEndpointCandidates([]);
    setPrincipalCandidates([]);
    setSelectedPrincipals([]);
  }, [connectionChanged]);

  const onReloadReconciled = React.useCallback(() => {
    void readDetail({ preserveDraft: true }).then((nextDetail) => {
      if (nextDetail === undefined || !mountedRef.current) return;
      setOutcomeUnknown(false);
      updateAction.reset();
    });
  }, [readDetail, updateAction.reset]);
  const requestSummaryReread = useExplicitFreshRereadAfterUnknownOutcome({
    outcomeUnknown: true,
    resource: props.resource,
    onRefresh: props.onRefresh,
    onReconciled: onReloadReconciled,
  });

  const requestReload = React.useCallback(() => {
    if (detailPending
      || updateAction.execution.status === 'pending'
      || resolveAction.execution.status === 'pending'
      || sessionsAction.execution.status === 'pending'
      || discussionPages.loading
      || automationPages.loading
      || newSessionRecipeSelection.pending
      || props.signal.aborted) {
      return;
    }
    props.onRefreshConnection();
    requestSummaryReread();
  }, [
    automationPages.loading,
    detailPending,
    newSessionRecipeSelection.pending,
    props.onRefreshConnection,
    requestSummaryReread,
    props.signal,
    resolveAction.execution.status,
    sessionsAction.execution.status,
    discussionPages.loading,
    updateAction.execution.status,
  ]);

  const openEndpointReselection = React.useCallback(() => {
    if (actionLocked || !providerControlsAvailable) return;
    setEndpointQuery('');
    setEndpointCandidates([]);
    setEndpointSelection(undefined);
    setEndpointLabel(undefined);
    setPrincipalQuery('');
    setPrincipalCandidates([]);
    setSelectedPrincipals([]);
    setAudienceResolution('none');
    setDraft((current) => current === undefined ? current : {
      ...current,
      audienceSelection: undefined,
    });
    setRequiresReresolution(true);
    setFeedback(undefined);
    setStage('endpoint');
  }, [actionLocked, providerControlsAvailable]);

  const searchEndpoints = React.useCallback(async () => {
    if (currentConnection === undefined || actionLocked || endpointQuery.trim() === '' || props.signal.aborted) return;
    const input = ConversationBindingResolveInputV1Schema.safeParse({
      kind: 'endpoint',
      connectionId: currentConnection.connectionId,
      expectedConnectionRevision: currentConnection.revision,
      query: endpointQuery,
    });
    if (!input.success) {
      setFeedback('resolverUnavailable');
      return;
    }
    setFeedback(undefined);
    setEndpointCandidates([]);
    setAudienceResolution('none');
    const settled = await resolveAction.execute(input.data);
    if (!mountedRef.current || props.signal.aborted) return;
    if (settled.status !== 'success') {
      if (settled.status === 'error') setFeedback('resolverUnavailable');
      return;
    }
    const result = ConversationBindingResolveResultV1Schema.safeParse(settled.result);
    if (!result.success || result.data.kind === 'unavailable') {
      setFeedback('resolverUnavailable');
      return;
    }
    if (result.data.kind === 'stale') {
      setRequiresReresolution(true);
      setAudienceResolution('none');
      setFeedback('resolverStale');
      return;
    }
    if (result.data.kind === 'notReady') {
      showResolverNotReady(result.data);
      return;
    }
    if (result.data.kind !== 'endpointCandidates') {
      setFeedback('resolverUnavailable');
      return;
    }
    setEndpointCandidates(result.data.candidates);
    if (result.data.candidates.length === 0) setFeedback('endpointNotFound');
    setAudienceResolution('endpoint');
  }, [actionLocked, currentConnection, endpointQuery, props.signal, resolveAction, showResolverNotReady]);

  const searchPrincipals = React.useCallback(async () => {
    if (currentConnection === undefined
      || endpointSelection === undefined
      || audienceResolution === 'none'
      || actionLocked
      || principalQuery.trim() === ''
      || props.signal.aborted) {
      return;
    }
    const input = ConversationBindingResolveInputV1Schema.safeParse({
      kind: 'principal',
      connectionId: currentConnection.connectionId,
      expectedConnectionRevision: currentConnection.revision,
      endpointSelection,
      query: principalQuery,
    });
    if (!input.success) {
      setFeedback('resolverUnavailable');
      return;
    }
    setFeedback(undefined);
    setPrincipalCandidates([]);
    const settled = await resolveAction.execute(input.data);
    if (!mountedRef.current || props.signal.aborted) return;
    if (settled.status !== 'success') {
      if (settled.status === 'error') setFeedback('resolverUnavailable');
      return;
    }
    const result = ConversationBindingResolveResultV1Schema.safeParse(settled.result);
    if (!result.success || result.data.kind === 'unavailable') {
      setFeedback('resolverUnavailable');
      return;
    }
    if (result.data.kind === 'stale') {
      setRequiresReresolution(true);
      setAudienceResolution('none');
      setFeedback('resolverStale');
      return;
    }
    if (result.data.kind === 'notReady') {
      showResolverNotReady(result.data);
      return;
    }
    if (result.data.kind !== 'principalCandidates') {
      setFeedback('resolverUnavailable');
      return;
    }
    setPrincipalCandidates(result.data.candidates);
    if (result.data.candidates.length === 0) setFeedback('principalNotFound');
    setAudienceResolution('principal');
  }, [actionLocked, audienceResolution, currentConnection, endpointSelection, principalQuery, props.signal, resolveAction, showResolverNotReady]);

  const applyAudienceSelection = React.useCallback(() => {
    const query = selectedPrincipals[0]?.query;
    if (currentConnection === undefined
      || endpointSelection === undefined
      || endpointLabel === undefined
      || query === undefined
      || audienceResolution !== 'principal'
      || actionLocked) {
      return;
    }
    const principalSelection = {
      query,
      selected: selectedPrincipals.map((principal) => ({
        id: principal.id, kind: principal.kind,
        ...(principal.query === query ? {} : { query: principal.query }),
      })),
    } as const;
    setDraft((current) => current === undefined ? current : {
      ...current,
      audienceSelection: {
        expectedConnectionRevision: currentConnection.revision,
        endpointSelection,
        principalSelection,
      },
      endpointLabel,
      allowedPrincipalIds: principalSelection.selected.map((principal) => principal.id),
      allowBotSenders: current.allowBotSenders || principalSelection.selected.some((principal) => principal.kind === 'bot'),
    });
    setRequiresReresolution(false);
    setFeedback(undefined);
    setStage('policies');
  }, [actionLocked, audienceResolution, currentConnection, endpointLabel, endpointSelection, selectedPrincipals]);

  // "Link another session" opens the editor on its target step, once its
  // detail has been read and while a target change is possible at all.
  const initialStageAppliedRef = React.useRef(false);
  React.useEffect(() => {
    if (props.initialStage !== 'target' || initialStageAppliedRef.current || detail === undefined) return;
    initialStageAppliedRef.current = true;
    if (!providerControlsAvailable || finalizingDelete) return;
    setStage('target');
    void loadSessions();
  }, [detail, finalizingDelete, loadSessions, props.initialStage, providerControlsAvailable]);


  const selectNewSessionRecipe = newSessionRecipeSelection.select;

  const submit = React.useCallback(async () => {
    if (detail === undefined || draft === undefined || debounceMs === undefined || saveLocked || submittingRef.current) return;
    const selection = draft.audienceSelection;
    const removalOnly = selection !== undefined
      && areConversationEndpointIdentitiesEqual(selection.endpointSelection.selected, detail.binding.endpoint)
      && draft.allowedPrincipalIds.length < detail.binding.allowedPrincipalIds.length
      && draft.allowedPrincipalIds.every((principalId) => detail.binding.allowedPrincipalIds.includes(principalId));
    const input = ConversationBindingUpdateInputV1Schema.safeParse({
      bindingId: detail.binding.id,
      expectedRevision: detail.revision,
      ...(draft.targetChanged ? { target: draft.target } : {}),
      ...(selection === undefined ? {} : removalOnly
        ? { revokedPrincipalIds: removedBindingPrincipalIds(detail.binding, draft) }
        : { audienceSelection: selection }),
      ...(draft.defaultApprovalProfileId === detail.binding.defaultApprovalProfileId
        ? {} : { defaultApprovalProfileId: draft.defaultApprovalProfileId }),
      ...changedBindingSpeakers(draft, detail.binding, selection !== undefined && !removalOnly),
      inboundDebounceMs: debounceMs,
      linkPreviewPolicy: draft.linkPreviewPolicy,
      senderFeedback: draft.senderFeedback,
      enabled: draft.enabled,
    });
    if (!input.success) {
      setFeedback('updateUnavailable');
      return;
    }
    submittingRef.current = true;
    setFeedback(undefined);
    try {
      const settled = await updateAction.execute(input.data);
      if (!mountedRef.current || props.signal.aborted) return;
      if (settled.status === 'outcomeUnknown') {
        setOutcomeUnknown(true);
        return;
      }
      if (isPluginActionConfirmationDeclined(settled)) return;
      if (settled.status !== 'success') {
        setFeedback(settled.status === 'error'
          ? bindingSaveLayoutRefusal(settled.code) ?? 'updateUnavailable' : 'updateUnavailable');
        return;
      }
      const result = ConversationBindingMutationResultV1Schema.safeParse(settled.result);
      if (!result.success) {
        setFeedback('updateUnavailable');
        return;
      }
      if (result.data.kind === 'stale') {
        setRequiresReresolution(true);
        setFeedback('resolverStale');
        return;
      }
      if (result.data.kind === 'notVerified') {
        setFeedback(bindingTargetVerificationFeedback(result.data.reason));
        return;
      }
      if (result.data.kind === 'unavailable') {
        setFeedback('resolverUnavailable');
        return;
      }
      if (result.data.kind !== 'updated' && result.data.kind !== 'unchanged') {
        setFeedback('updateUnavailable');
        return;
      }
      if (result.data.kind === 'updated') {
        const { binding, revision } = result.data;
        if (binding === undefined) {
          // A predecessor Action returns only the revision and epoch.
          if (await readDetail({ preserveDraft: true }) === undefined) {
            setOutcomeUnknown(true);
            return;
          }
          props.onRefresh();
        } else {
          setDetail({ kind: 'ready', binding, revision });
          setDraft(bindingEditorDraftFromBinding(binding));
          props.onBindingCommitted(projectConversationBindingManagementRow(revision, binding));
        }
      }
      setOutcomeUnknown(false);
      setFeedback('updated');
    } catch {
      if (mountedRef.current && !props.signal.aborted) setFeedback('updateUnavailable');
    } finally {
      submittingRef.current = false;
    }
  }, [debounceMs, detail, draft, props.onBindingCommitted, props.onRefresh, props.signal, readDetail, saveLocked, updateAction]);

  const feedbackContent = (() => {
    if (outcomeUnknown) {
      return (
        <Banner
          tone="warning"
          title={props.t('plugins.channels.surface.bindingEditUnknownTitle', 'Happier couldn’t confirm the change')}
          description={props.t(
            'plugins.channels.surface.bindingEditUnknownDescription',
            'It may have worked. Reload and look before you try again.',
          )}
          action={<Action.Refresh title={props.t('plugins.channels.surface.reload', 'Reload')} onRefresh={requestReload} />}
        />
      );
    }
    if (feedback === undefined) return null;
    if (feedback === 'updated') {
      return <Status tone="secondary" label={props.t('plugins.channels.surface.bindingUpdated', 'Conversation saved')} focusTarget={feedbackFocusTarget} />;
    }
    if (feedback === 'quotaIncompatible' || feedback === 'layoutUpdateTimedOut') {
      return (
        <Banner
          tone="danger"
          title={props.t('plugins.channels.surface.bindingEditQuotaIncompatibleTitle', 'Couldn’t save this conversation')}
          description={bindingSaveLayoutRefusalDescription(feedback, props.t)}
          action={feedback === 'quotaIncompatible'
            ? <Action.Refresh title={props.t('plugins.channels.surface.reload', 'Reload')} onRefresh={requestReload} />
            : undefined}
        />
      );
    }
    if (feedback === 'resolverStale') {
      return (
        <Banner
          tone="warning"
          title={props.t('plugins.channels.surface.bindingEditResolverStaleTitle', 'The provider connection changed')}
          description={props.t(
            'plugins.channels.surface.bindingEditResolverStaleDescription',
            'Your changes are kept. Reload the connection, then choose the conversation and people again.',
          )}
          action={<Action.Refresh title={props.t('plugins.channels.surface.reload', 'Reload')} onRefresh={requestReload} />}
        />
      );
    }
    if (feedback === 'resolverRefused') {
      if (resolverRefusal === undefined) return null;
      const [refusedTitle, refusedDescription] = resolverRefusalCopy(resolverRefusal, props.t);
      return <Banner tone="warning" title={refusedTitle} description={refusedDescription} />;
    }
    const copy: Readonly<Record<Exclude<BindingEditorFeedback, BindingSaveLayoutRefusal | 'updated' | 'resolverStale' | 'resolverRefused'>, readonly [string, string]>> = {
      readUnavailable: [
        props.t('plugins.channels.surface.bindingEditReadUnavailableTitle', 'Couldn’t load this conversation'),
        props.t('plugins.channels.surface.bindingEditReadUnavailableDescription', 'Reload it before you change something.'),
      ],
      notFound: [
        props.t('plugins.channels.surface.bindingEditNotFoundTitle', 'This conversation is no longer linked'),
        props.t('plugins.channels.surface.bindingEditNotFoundDescription', 'Reload the list to see what is linked now.'),
      ],
      ...resolverNothingFoundCopy(props.t),
      resolverUnavailable: [
        props.t('plugins.channels.surface.bindingEditResolverUnavailableTitle', 'Provider resolution is unavailable'),
        props.t('plugins.channels.surface.bindingEditResolverUnavailableDescription', 'Keep this draft, then reload the current connection before re-resolving the conversation and senders.'),
      ],
      resolverNotReady: [
        props.t('plugins.channels.surface.bindingEditResolverNotReadyTitle', 'Provider resolution is not ready'),
        props.t('plugins.channels.surface.bindingEditResolverNotReadyDescription', 'Wait until the provider is ready, then choose the conversation and people again.'),
      ],
      sessionUnavailable: [
        props.t('plugins.channels.surface.bindingEditSessionUnavailableTitle', 'Sessions are unavailable'),
        props.t('plugins.channels.surface.bindingEditSessionUnavailableDescription', 'Keep this draft and reload Sessions before choosing a target.'),
      ],
      automationUnavailable: [
        props.t('plugins.channels.surface.bindingEditAutomationUnavailableTitle', 'Workflows are unavailable'),
        props.t('plugins.channels.surface.bindingEditAutomationUnavailableDescription', 'Keep this draft and reload Workflows before choosing a target.'),
      ],
      newSessionUnavailable: [
        props.t('plugins.channels.surface.bindingEditNewSessionUnavailableTitle', 'A new Session could not be configured'),
        props.t('plugins.channels.surface.bindingEditNewSessionUnavailableDescription', 'The current target policy remains unchanged.'),
      ],
      targetNotVerified: [
        props.t('plugins.channels.surface.bindingEditTargetNotVerifiedTitle', 'The selected target is no longer available'),
        props.t('plugins.channels.surface.bindingEditTargetNotVerifiedDescription', 'Keep this draft and select a current target before saving.'),
      ],
      targetResultDeliveryUnavailable: [
        props.t(
          'plugins.channels.surface.bindingEditResultDeliveryUnavailableTitle',
          'This Workflow cannot return a final result',
        ),
        props.t(
          'plugins.channels.surface.bindingEditResultDeliveryUnavailableDescription',
          'Keep this draft and choose "Do not reply" before saving. The Workflow still runs; only the reply back to the conversation is unavailable.',
        ),
      ],
      encryptedKeptStartUnsupported: encryptedKeptStartUnsupportedCopy(props.t),
      updateUnavailable: [
        props.t('plugins.channels.surface.bindingEditUnavailableTitle', 'Couldn’t save this conversation'),
        props.t('plugins.channels.surface.bindingEditUnavailableDescription', 'Your draft is still here. Reload current details before trying again.'),
      ],
    };
    const [title, description] = copy[feedback];
    return <Status tone="warning" label={`${title}. ${description}`} focusTarget={feedbackFocusTarget} />;
  })();

  // Loose content stands on the page's text edge, where the header and the sections stand.
  const feedbackNotice = feedbackContent === null ? null : <ContentInset>{feedbackContent}</ContentInset>;
  const currentSummaryNotice = summaryChanged ? (
    <ContentInset><SourceChangedWhileEditingNotice
      title={props.t('plugins.channels.surface.bindingEditSummaryChangedTitle', 'This conversation changed while you were editing')}
      description={props.t(
        'plugins.channels.surface.bindingEditSummaryChangedDescription',
        'Your changes are kept. Reload the conversation before you save.',
      )}
      onReload={requestReload}
      t={props.t}
    /></ContentInset>
  ) : null;
  const connectionNotice = connectionChanged || !providerControlsAvailable ? (
    <ContentInset><SourceChangedWhileEditingNotice
      title={props.t('plugins.channels.surface.bindingEditConnectionChangedTitle', 'Current provider connection details are unavailable')}
      description={props.t(
        'plugins.channels.surface.bindingEditConnectionChangedDescription',
        'Your changes are kept. Reload the connection, then choose the conversation and people again.',
      )}
      onReload={requestReload}
      t={props.t}
    /></ContentInset>
  ) : null;

  if (detail === undefined) {
    return (
      <Stack gap="medium">
        <ConversationEditPageHeader focusTarget={stageFocusTarget} t={props.t} />
        {detailPending ? (
          <LoadingState
            title={props.t('plugins.channels.surface.bindingEditLoadingTitle', 'Loading conversation')}
            description={props.t('plugins.channels.surface.bindingEditLoadingDescription', 'Getting its current settings.')}
          />
        ) : feedbackNotice}
        <ContentInset><Stack gap="small">
          <Button
            title={props.t('plugins.channels.surface.reload', 'Reload')}
            variant="secondary"
            disabled={actionLocked}
            onPress={requestReload}
          />
          <Button
            title={props.t('plugins.channels.surface.cancel', 'Cancel')}
            variant="plain"
            onPress={() => props.onClose(true)}
          />
        </Stack></ContentInset>
      </Stack>
    );
  }

  const updateSessionTarget = (transform: (target: BindingEditorSessionTarget) => BindingEditorTarget) => {
    setDraft((current) => current?.target.kind !== 'session' ? current : {
      ...current,
      targetChanged: true,
      target: transform(current.target),
    });
  };
  const updateAutomationTarget = (transform: (target: BindingEditorAutomationTarget) => BindingEditorTarget) => {
    setDraft((current) => current?.target.kind !== 'automation' ? current : {
      ...current,
      targetChanged: true,
      target: transform(current.target),
    });
  };

  // One commit pair per state, in the page header: Review changes from the policies,
  // Save from the review. Sub-steps keep their own Back and Cancel beside their work.
  const headerActions = stage === 'policies' && draft !== undefined ? (
    <Row gap="small" align="center">
      <Button
        title={props.t('plugins.channels.surface.cancel', 'Cancel')}
        variant="plain"
        disabled={actionLocked && !outcomeUnknown}
        onPress={() => props.onClose(true)}
      />
      <Button
        testID="channels-binding-edit-review"
        title={props.t('plugins.channels.surface.bindingEditReview', 'Review changes')}
        variant="primary"
        disabled={actionLocked || finalizingDelete || debounceMs === undefined}
        onPress={() => setStage('review')}
      />
    </Row>
  ) : stage === 'review' && draft !== undefined ? (
    <Row gap="small" align="center">
      <Button
        title={props.t('plugins.channels.surface.bindingCreateBack', 'Back')}
        variant="plain"
        disabled={actionLocked && !outcomeUnknown}
        onPress={() => setStage('policies')}
      />
      <Button
        testID="channels-binding-edit-save"
        title={props.t('plugins.channels.surface.bindingEditSave', 'Save conversation')}
        variant="primary"
        busy={updateAction.execution.status === 'pending' || detailPending}
        disabled={saveLocked || feedback === 'updated'}
        onPress={() => { void submit(); }}
      />
    </Row>
  ) : undefined;

  return (
    <Stack gap="medium">
      <ConversationEditPageHeader
        {...(stage === 'policies' ? { focusTarget: stageFocusTarget } : {})}
        {...(headerActions === undefined ? {} : { actions: headerActions })}
        t={props.t}
      />
      {/* The policies stage announces itself through the focused page title, and each
          sub-step through its focused heading. */}
      {finalizingDelete ? (
        <ContentInset><Banner
          tone="warning"
          title={props.t('plugins.channels.surface.deleteFinalizing', 'Being deleted')}
          description={props.t(
            'plugins.channels.surface.bindingEditFinalizingDescription',
            'This conversation is being removed, so you can’t change it.',
          )}
        /></ContentInset>
      ) : null}
      {currentSummaryNotice}
      {connectionNotice}
      {stage === 'policies' && draft !== undefined ? (
        <Stack gap="small">
          {/* Who this conversation is with, as one section: the same rows the
              page reads, with the re-resolve operation on its title line. */}
          <ItemGroup
            testID="channels-binding-edit-audience"
            title={props.t('plugins.channels.surface.bindingEditCurrentAudience', 'Current conversation and senders')}
            action={(
              <Button
                variant="plain"
                title={props.t('plugins.channels.surface.bindingEditAudienceChange', 'Change')}
                accessibilityLabel={props.t('plugins.channels.surface.bindingEditAudience', 'Choose the conversation and people again')}
                disabled={actionLocked || !providerControlsAvailable || finalizingDelete}
                onPress={openEndpointReselection}
              />
            )}
          >
            <Item
              title={props.t('plugins.channels.surface.bindingCreateConversation', 'Conversation')}
              detail={draft.endpointLabel}
            />
            <Item
              title={props.t('plugins.channels.surface.bindingEditAllowedSenders', 'Who may write')}
              subtitle={formatNameList(draft.allowedPrincipalIds, { locale, type: 'conjunction' })}
            />
            {draft.target.kind === 'threadRouter' ? null : (
              <Item
                title={bindingTargetKindLabel(draft.target.kind, props.t)}
                subtitle={targetLabel}
                accessoryOutsidePressable
                accessory={(
                  <Button
                    variant="plain"
                    title={props.t('plugins.channels.surface.bindingEditAudienceChange', 'Change')}
                    accessibilityLabel={props.t('plugins.channels.surface.bindingEditTarget', 'Change where messages go')}
                    disabled={actionLocked || !providerControlsAvailable || finalizingDelete}
                    onPress={() => {
                      setFeedback(undefined);
                      setStage('target');
                      void loadSessions();
                    }}
                  />
                )}
              />
            )}
          </ItemGroup>
          <BindingPolicyControls
            fields={draft}
            signal={props.signal}
            showApprovalProfile={bindingTargetUsesApprovalProfile(draft.target.kind)}
            disabled={actionLocked || finalizingDelete}
            botSendersLocked={selectedAudienceIncludesBot}
            debounceValid={debounceMs !== undefined}
            deliverableInputModes={deliverableBindingInputModes({
              audience: editorEndpointAudience,
              ...(currentConnection === undefined ? {} : { connection: currentConnection }),
            })}
            onChange={(patch) => setDraft((current) => (current === undefined ? current : { ...current, ...patch }))}
            t={props.t}
          />
          {draft.target.kind === 'session' ? (
            <BindingSessionTargetPolicyControls
              target={draft.target}
              answersOnly={answersOnly}
              admittedPrincipalIds={draft.allowedPrincipalIds}
              retainedApprovalPrincipalIds={draft.retainedApprovalPrincipalIds}
              disabled={actionLocked || finalizingDelete}
              configureNewSessionAvailable={newSessionRecipeSelection.available}
              onChange={updateSessionTarget}
              onRetainApprovalPrincipalIds={(principalIds) => {
                setDraft((current) => current === undefined
                  ? current
                  : { ...current, retainedApprovalPrincipalIds: principalIds });
              }}
              onConfigureNewSession={selectNewSessionRecipe}
              t={props.t}
            />
          ) : draft.target.kind === 'threadRouter' ? (
            <ThreadRouterControls
              target={draft.target}
              admittedPrincipalIds={draft.allowedPrincipalIds}
              disabled={actionLocked || finalizingDelete}
              signal={props.signal}
              onChange={(transform) => setDraft((current) => current?.target.kind !== 'threadRouter' ? current : {
                ...current,
                targetChanged: true,
                target: transform(current.target),
              })}
              onRecipeUnavailable={() => setFeedback('newSessionUnavailable')}
              t={props.t}
            />
          ) : draft.target.kind === 'discussion' ? null : (
            <BindingAutomationTargetPolicyControls
              resultDelivery={draft.target.policy.resultDelivery}
              disabled={actionLocked || finalizingDelete}
              onChange={(resultDelivery) => updateAutomationTarget((target) => ({
                ...target,
                policy: { ...target.policy, resultDelivery },
              }))}
              t={props.t}
            />
          )}
        </Stack>
      ) : null}
      {stage === 'endpoint' ? (
        <ContentInset><Stack gap="small">
          <Heading level={2} value={props.t('plugins.channels.surface.bindingCreateEndpoint', 'Choose a conversation')} focusTarget={stageFocusTarget} />
          <ResolverQueryField
            kind="endpoint"
            query={endpointQuery}
            onChange={setEndpointQuery}
            onSearch={searchEndpoints}
            busy={resolveAction.execution.status === 'pending'}
            disabled={actionLocked || !providerControlsAvailable || finalizingDelete}
            t={props.t}
          />
          <ResolverEndpointChoices
            candidates={endpointCandidates}
            disabled={actionLocked || !providerControlsAvailable || finalizingDelete}
            onChoose={(candidate) => {
              setEndpointSelection(bindingCreateEndpointSelection(endpointQuery, candidate));
              setEndpointLabel(candidate.label ?? candidate.id);
              setPrincipalQuery('');
              setPrincipalCandidates([]);
              setSelectedPrincipals([]);
              setAudienceResolution('endpoint');
              setFeedback(undefined);
              setStage('principal');
            }}
            t={props.t}
          />
          <BindingCreateStepActions
            disabled={actionLocked && !outcomeUnknown}
            backDisabled={actionLocked}
            onBack={() => setStage('policies')}
            onCancel={() => props.onClose(true)}
            t={props.t}
          />
        </Stack></ContentInset>
      ) : null}
      {stage === 'principal' ? (
        <ContentInset><Stack gap="small">
          <Heading level={2} value={props.t('plugins.channels.surface.bindingCreatePrincipal', 'Choose who may write')} focusTarget={stageFocusTarget} />
          <ResolverQueryField
            kind="principal"
            query={principalQuery}
            onChange={setPrincipalQuery}
            onSearch={searchPrincipals}
            busy={resolveAction.execution.status === 'pending'}
            disabled={actionLocked || !providerControlsAvailable || finalizingDelete}
            t={props.t}
          />
          <BindingPrincipalChoices
            testID="channels-binding-edit-principal-candidates"
            label={props.t('plugins.channels.surface.bindingCreatePrincipalCandidates', 'People found')}
            candidates={principalCandidates.filter(isBindingEditorPrincipalCandidate)}
            selected={selectedPrincipals}
            disabled={actionLocked || !providerControlsAvailable || finalizingDelete}
            onToggle={(candidate) => {
              setSelectedPrincipals((current) => current.some((principal) => principal.id === candidate.id && principal.kind === candidate.kind)
                ? current.filter((principal) => !(principal.id === candidate.id && principal.kind === candidate.kind))
                : [...current, { ...candidate, query: principalQuery }]);
            }}
          />
          <BindingCreateStepActions
            disabled={actionLocked && !outcomeUnknown}
            backDisabled={actionLocked}
            onBack={() => setStage('endpoint')}
            onCancel={() => props.onClose(true)}
            primary={(
              <Button
                title={props.t('plugins.channels.surface.bindingCreateContinue', 'Continue')}
                disabled={actionLocked || finalizingDelete || selectedPrincipals.length === 0}
                onPress={applyAudienceSelection}
              />
            )}
            t={props.t}
          />
        </Stack></ContentInset>
      ) : null}
      {stage === 'target' && draft !== undefined ? (
        <ContentInset><Stack gap="small">
          <Heading level={2} value={props.t('plugins.channels.surface.bindingCreateTarget', 'Choose where messages go')} focusTarget={stageFocusTarget} />
          <Text tone="secondary" value={targetLabel} />
          <BindingTargetCandidateList
            sessionCandidates={sessionCandidates}
            discussionCandidates={discussionPages.candidates}
            automationCandidates={automationCandidates}
            disabled={actionLocked || !providerControlsAvailable || finalizingDelete}
            onSession={(candidate) => {
              setDraft((current) => {
                if (current === undefined) return current;
                const policy: BindingEditorSessionTarget['policy'] = current.target.kind === 'session'
                  ? current.target.policy
                  : {
                    deliveryMode: answersOnly ? 'repliesOnly' : conversationSessionBindingDeliveryModeForOmittedFieldV1(
                      editorEndpointAudience,
                    ),
                    permissionCeiling: CONVERSATION_SESSION_PERMISSION_CEILING_FOR_OMITTED_FIELD_V1,
                    approvals: { kind: 'off' as const },
                    newSession: { kind: 'off' as const },
                  };
                return {
                  ...current,
                  targetChanged: true,
                  target: { kind: 'session', sessionId: candidate.id, policy },
                };
              });
              setFeedback(undefined);
              setStage('policies');
            }}
            onDiscussion={(candidate) => {
              setDraft((current) => current === undefined ? current : {
                ...current, targetChanged: true,
                target: { kind: 'discussion', discussionId: candidate.id, policy: { deliveryMode: 'repliesOnly' } },
              });
              setFeedback(undefined);
              setStage('policies');
            }}
            onAutomation={(candidate) => {
              setDraft((current) => current === undefined ? current : {
                ...current,
                targetChanged: true,
                target: {
                  kind: 'automation',
                  automationId: candidate.automationId,
                  policy: current.target.kind === 'automation'
                    ? current.target.policy
                    : { resultDelivery: 'none' },
                },
              });
              setFeedback(undefined);
              setStage('policies');
            }}
            t={props.t}
          />
          <BindingTargetLoadControls sessions={sessionsAction} discussions={discussionPages} automations={automationPages} disabled={actionLocked || !providerControlsAvailable || finalizingDelete} t={props.t} />
          <BindingCreateStepActions
            disabled={actionLocked && !outcomeUnknown}
            backDisabled={actionLocked}
            onBack={() => setStage('policies')}
            onCancel={() => props.onClose(true)}
            t={props.t}
          />
        </Stack></ContentInset>
      ) : null}
      {stage === 'review' && draft !== undefined ? (
        <ContentInset><Stack gap="small">
          <Heading level={2} value={props.t('plugins.channels.surface.bindingEditReview', 'Review changes')} focusTarget={stageFocusTarget} />
          <BindingEditConfirmationSummary draft={draft} pickedPeople={selectedPrincipals} t={props.t} />
        </Stack></ContentInset>
      ) : null}
      {feedbackNotice}
    </Stack>
  );
}

/**
 * Bindings and connections are separate daemon Resources and therefore separate
 * sections with independent availability. This is the binding section's own
 * state; a failure here must never take the connection section down with it.
 */
const BINDINGS_SECTION_READY: BindingsSectionState = Object.freeze({ kind: 'ready' });

type BindingsContentProps = Readonly<{
  presentations: readonly BindingPresentation[];
  resource: ResourcePresentation;
  onRefresh: () => void;
  operation: BindingEnablementOperation;
  deleteOperation?: BindingDeleteOperation;
  /** Where the page is: its root, the link flow, or one conversation. */
  location: ReturnType<typeof readChannelsPageLocation>;
  /** The Account's bots, for the conversation's Bot section and the empty states. */
  connections: readonly ChannelsConnection[];
  connectionsState: 'loading' | 'error' | 'ready';
  /** The Account-local branch's settled refusal, which the empty page presents in its primary's place. */
  resourceError?: PluginUiResourceSnapshot['error'];
  /** Present when this mount can run the connection test (the daemon serves it). */
  connectionTest?: Readonly<{ resource: ResourcePresentation; onRefresh: () => void }>;
  bindingCreateContent?: React.ReactElement;
  /** The editor for the binding the page is editing, rendered in place of its summary. */
  bindingEditContent?: Readonly<{ bindingId: string; content: React.ReactElement }>;
  onEdit?: (binding: ChannelsBinding, focusTarget: PluginUiFocusTarget, intent?: 'target') => void;
  savedPendingMachineReconciliation?: boolean;
  sectionState?: BindingsSectionState;
  collectionReadSource: 'account' | 'machine';
  bindingsRefusal?: ChannelsCollectionRefusal;
  connectionsRefusal?: ChannelsCollectionRefusal;
  t: Translate;
}>;

function BindingsContent(props: BindingsContentProps): React.ReactElement {
  const theme = usePluginTheme();
  const surface = useSurfaceContext();
  // A link journey started for a Session names it in the page's purpose.
  const linkSessionTitle = useSessionState(
    props.location.step === 'link' ? props.location.sessionId ?? null : null,
    { select: selectChannelsSessionTitle, includeActivity: false },
  ).state ?? undefined;
  const { execution, execute, reset } = props.operation;
  const [activeBindingId, setActiveBindingId] = React.useState<string | undefined>();
  const [enablementFailure, setEnablementFailure] = React.useState<BindingEnablementFailure | undefined>();
  const [activeDeletedBindingId, setActiveDeletedBindingId] = React.useState<string | undefined>();
  const [outcomeUnknownBindingId, setOutcomeUnknownBindingId] = React.useState<string | undefined>();
  const [outcomeUnknownDeletedBindingId, setOutcomeUnknownDeletedBindingId] = React.useState<string | undefined>();
  const bindingsState = props.sectionState ?? BINDINGS_SECTION_READY;
  const readState = resolveChannelsConversationReadState(bindingsState.kind, props.connectionsState);
  const sectionState: BindingsSectionState = bindingsState.kind === 'error' ? bindingsState
    : readState === 'error' ? { kind: 'error', description: props.t(
      'plugins.channels.surface.errorDescription',
      'Nothing has changed. Try again in a moment.',
    ) } : readState === 'loading' ? { kind: 'loading' } : BINDINGS_SECTION_READY;
  const sectionAvailable = sectionState.kind === 'ready';
  const collectionRefusal = props.bindingsRefusal ?? props.connectionsRefusal;
  // A notice about one conversation speaks on that conversation's page; the
  // page-level copy is for a conversation the reader is not looking at.
  const shownBindingId = props.location.step === undefined ? props.location.bindingId : undefined;
  const isShown = (bindingId: string | undefined) => bindingId !== undefined
    && bindingId === shownBindingId
    && props.presentations.some((presentation) => presentation.binding.bindingId === bindingId);
  const outcomeUnknownBindingIsVisible = isShown(outcomeUnknownBindingId);
  const enablementFailureIsVisible = isShown(enablementFailure?.bindingId);

  const onSetEnabled = React.useCallback(async (binding: ChannelsBinding, enabled: boolean) => {
    if (binding.deletionState !== 'none'
      || execution.status === 'pending'
      || execution.status === 'outcomeUnknown'
      || props.deleteOperation?.execution.status === 'pending'
      || props.deleteOperation?.execution.status === 'outcomeUnknown') return;
    setEnablementFailure(undefined);
    setActiveBindingId(binding.bindingId);
    const settled = await execute({
      bindingId: binding.bindingId,
      expectedRevision: binding.revision,
      enabled,
    });
    setActiveBindingId(undefined);
    if (settled.status === 'outcomeUnknown') {
      setOutcomeUnknownBindingId(binding.bindingId);
      return;
    }
    if (settled.status === 'error') {
      setEnablementFailure({
        bindingId: binding.bindingId,
        code: settled.code,
      });
    }
    if (settled.status !== 'pending') {
      props.onRefresh();
    }
  }, [execute, execution.status, props.deleteOperation, props.onRefresh]);

  const onDelete = React.useCallback(async (binding: ChannelsBinding) => {
    const deleteOperation = props.deleteOperation;
    if (deleteOperation === undefined
      || binding.deletionState !== 'none'
      || execution.status === 'pending'
      || execution.status === 'outcomeUnknown'
      || deleteOperation.execution.status === 'pending'
      || deleteOperation.execution.status === 'outcomeUnknown') {
      return;
    }
    setActiveDeletedBindingId(binding.bindingId);
    const settled = await deleteOperation.execute({
      bindingId: binding.bindingId,
      expectedRevision: binding.revision,
    });
    if (settled.status === 'outcomeUnknown') {
      setOutcomeUnknownDeletedBindingId(binding.bindingId);
      return;
    }
    if (settled.status !== 'pending') props.onRefresh();
    if (settled.status !== 'error') setActiveDeletedBindingId(undefined);
  }, [execution.status, props.deleteOperation, props.onRefresh]);

  const onEnablementOutcomeReconciled = React.useCallback(() => {
    setOutcomeUnknownBindingId(undefined);
    reset();
  }, [reset]);
  const requestOutcomeUnknownRefresh = useExplicitFreshRereadAfterUnknownOutcome({
    outcomeUnknown: execution.status === 'outcomeUnknown',
    resource: props.resource,
    onRefresh: props.onRefresh,
    onReconciled: onEnablementOutcomeReconciled,
  });

  const onDeleteOutcomeReconciled = React.useCallback(() => {
    setActiveDeletedBindingId(undefined);
    setOutcomeUnknownDeletedBindingId(undefined);
    props.deleteOperation?.reset();
  }, [props.deleteOperation]);
  const requestUnknownDeleteOutcomeRefresh = useExplicitFreshRereadAfterUnknownOutcome({
    outcomeUnknown: props.deleteOperation?.execution.status === 'outcomeUnknown',
    resource: props.resource,
    onRefresh: props.onRefresh,
    onReconciled: onDeleteOutcomeReconciled,
  });

  const navigation = useChannelsPageNavigation();
  const selectedPresentation = props.location.bindingId === undefined
    ? undefined
    : props.presentations.find((presentation) => presentation.binding.bindingId === props.location.bindingId);
  const selectedBindingId = selectedPresentation?.binding.bindingId;
  const threadChildren = React.useMemo(() => (
    selectedBindingId === undefined
      ? []
      : props.presentations.filter((presentation) => (
        presentation.binding.parentBindingId === selectedBindingId
      ))
  ), [props.presentations, selectedBindingId]);
  const liveBots = props.connections.some((connection) => connection.deletionState === 'none');

  const sectionUnavailableContent = (() => {
    if (sectionState.kind === 'loading') {
      return (
        <LoadingState
          testID="channels-bindings-loading"
          title={props.t('plugins.channels.page.loadingTitle', 'Loading conversations')}
        />
      );
    }
    if (sectionState.kind === 'error') {
      if (collectionRefusal !== undefined) return null;
      return (
        <ErrorState
          testID="channels-bindings-error"
          title={props.t('plugins.channels.page.errorTitle', 'Conversations are unavailable')}
          description={sectionState.description}
          action={(
            <Action.Refresh
              testID="channels-bindings-retry"
              title={props.t('plugins.channels.surface.tryAgain', 'Try again')}
              onRefresh={props.onRefresh}
            />
          )}
        />
      );
    }
    return null;
  })();

  const body = (() => {
    if (props.location.step === 'link') {
      return (
        <Stack gap="large" testID="channels-page-link-flow">
          <PageHeader
            title={props.t('plugins.channels.column.link', 'Link a conversation')}
            description={linkSessionTitle === undefined
              ? props.t('plugins.channels.page.linkDescription', 'Choose a chat and the session it should talk to.')
              : props.t('plugins.channels.page.linkDescriptionForSession', 'Choose the chat that should talk to {session}.', {
                session: linkSessionTitle,
              })}
          />
          {sectionAvailable ? props.bindingCreateContent : sectionUnavailableContent}
        </Stack>
      );
    }
    if (!sectionAvailable) return sectionUnavailableContent;
    if (props.location.bindingId !== undefined) {
      if (selectedPresentation === undefined) {
        return (
          <EmptyState
            testID="channels-page-not-found"
            layout="page"
            title={props.t('plugins.channels.page.notFoundTitle', 'This conversation is no longer linked')}
            description={props.t('plugins.channels.page.notFoundDescription', 'It was unlinked, or it belongs to another account.')}
            action={(
              <Button
                variant="secondary"
                title={props.t('plugins.channels.page.showAll', 'Show all conversations')}
                onPress={navigation.openRoot}
              />
            )}
          />
        );
      }
      const editContent = props.bindingEditContent?.bindingId === selectedPresentation.binding.bindingId
        ? props.bindingEditContent.content
        : undefined;
      return (
        <ConversationDetail
          key={selectedPresentation.binding.bindingId}
          presentation={selectedPresentation}
          threadChildren={threadChildren}
          execution={execution}
          {...(props.deleteOperation === undefined ? {} : { deleteOperation: props.deleteOperation, onDelete })}
          activeBindingId={activeBindingId}
          activeDeletedBindingId={activeDeletedBindingId}
          outcomeUnknownBindingId={outcomeUnknownBindingId}
          outcomeUnknownDeletedBindingId={outcomeUnknownDeletedBindingId}
          {...(enablementFailure === undefined ? {} : { enablementFailure })}
          onSetEnabled={onSetEnabled}
          {...(props.onEdit === undefined ? {} : { onEdit: props.onEdit })}
          {...(editContent === undefined ? {} : { editContent })}
          onUnknownOutcomeRefresh={requestOutcomeUnknownRefresh}
          onUnknownDeleteOutcomeRefresh={requestUnknownDeleteOutcomeRefresh}
          {...(props.connectionTest === undefined ? {} : { connectionTest: props.connectionTest })}
          justLinked={props.location.justLinked === true}
          t={props.t}
        />
      );
    }
    if (props.presentations.length === 0) {
      return (
        <ConversationsEmptyPage
          connections={props.connections}
          resourceError={props.resourceError}
          onConnectBot={() => navigation.openSettings()}
          onLink={navigation.openLink}
          t={props.t}
        />
      );
    }
    if (surface.page?.columnVisible === true) {
      return (
        <EmptyState
          testID="channels-page-no-selection"
          layout="page"
          title={props.t('plugins.channels.surface.bindingCreateEndpoint', 'Choose a conversation')}
        />
      );
    }
    return (
      <ConversationsIndexPage
        presentations={props.presentations}
        operation={props.operation}
        {...(props.deleteOperation === undefined ? {} : { deleteOperation: props.deleteOperation })}
        resource={props.resource}
        onRefresh={props.onRefresh}
        connections={props.connections}
        onOpen={navigation.openConversation}
        onOpenSettings={() => navigation.openSettings()}
        t={props.t}
      />
    );
  })();

  // The page's own top level names itself in every state, so nothing moves when conversations arrive. A conversation
  // and the link journey open with their own header; the first run says the purpose itself (as Design's does).
  const topLevel = props.location.step !== 'link' && props.location.bindingId === undefined;
  const listed = sectionState.kind === 'ready' && props.presentations.length > 0;
  const linkInHeader = listed && surface.page?.columnVisible !== true && liveBots && props.bindingCreateContent !== undefined;

  return (
    <Screen testID="channels-surface" safeArea>
      {/* The page column owns the side and top edge; a plugin-drawn gutter would sit a second edge beside the host's. */}
      <ScrollArea contentContainerStyle={{ paddingBottom: theme.spacing.large * 2 }}>
        <Stack gap={listed ? 'large' : 'medium'} testID="channels-bindings-content">
          {topLevel ? (
            <PageHeader
              testID="channels-page-header"
              title={props.t('plugins.channels.page.title', 'Channels')}
              {...(listed ? {
                description: props.t('plugins.channels.page.description', 'Chats, mailboxes and issues that talk to your sessions.'),
              } : {})}
              {...(linkInHeader ? {
                actions: (
                  <Button
                    testID="channels-page-link"
                    variant="secondary"
                    title={props.t('plugins.channels.column.link', 'Link a conversation')}
                    onPress={navigation.openLink}
                  />
                ),
              } : {})}
            />
          ) : null}
          {collectionRefusal !== undefined ? (
            <ChannelsCollectionRefusalState
              code={collectionRefusal}
              source={props.collectionReadSource}
              onRefresh={props.onRefresh}
              t={props.t}
            />
          ) : null}
          {props.bindingsRefusal === undefined && resourceFreshnessNoticeApplies(props.resource) ? (
            <ResourceFreshnessNotice
              resource={props.resource}
              onRefresh={props.onRefresh}
              subject="binding"
              testIDPrefix="channels-bindings-resource"
              t={props.t}
            />
          ) : null}
          {props.savedPendingMachineReconciliation ? (
            <Status
              testID="channels-binding-saved-pending-machine-reconciliation"
              tone="secondary"
              label={props.t(
                'plugins.channels.surface.savedPendingMachineReconciliation',
                'Saved. The connection’s computer follows when it’s on.',
              )}
            />
          ) : null}
          {enablementFailure === undefined || enablementFailureIsVisible ? null : (
            <BindingEnablementFailureNotice
              failure={enablementFailure}
              t={props.t}
              testID="channels-binding-enable-error"
            />
          )}
          {execution.status === 'outcomeUnknown' && outcomeUnknownBindingId !== undefined && !outcomeUnknownBindingIsVisible ? (
            <Banner
              testID="channels-binding-outcome-unknown"
              tone="warning"
              title={props.t(
                'plugins.channels.surface.bindingSaveUnknownTitle',
                'Happier couldn’t confirm the change',
              )}
              description={props.t(
                'plugins.channels.surface.bindingSaveUnknownDescription',
                'It may have worked. Reload and look before you try again.',
              )}
              action={(
                <Action.Refresh
                  testID="channels-binding-outcome-unknown-reconcile"
                  title={props.t('plugins.channels.surface.refresh', 'Refresh')}
                  onRefresh={requestOutcomeUnknownRefresh}
                />
              )}
            />
          ) : null}
          {body}
        </Stack>
      </ScrollArea>
    </Screen>
  );
}

/** The daemon-backed branch keeps Resources and Actions optional-but-real. */
type OnlineBindingsContentProps = Omit<
  BindingsContentProps,
  'operation' | 'bindingCreateContent' | 'bindingEditContent' | 'onEdit' | 'connectionTest'
> & Readonly<{
  signal: AbortSignal;
  connectionsResource: ResourcePresentation;
  onRefreshConnections: () => void;
  /** The Channels plugin whose providers set up a bot; present where this mount can create one. */
  targetPluginId?: string;
}>;

/**
 * Which binding the page is editing, and how the editor was asked for. The
 * editor itself stays the incumbent draft → review → save journey.
 */
type BindingEditRequest = Readonly<{
  bindingId: string;
  originFocusTarget: PluginUiFocusTarget;
  /** Open the editor on its target step ("Link another session"). */
  intent?: 'target';
}>;

/**
 * The editing state of the Channels page, shared by its online and offline
 * branches: one request at a time, opened from the conversation or from the
 * page location (`<bindingId>/edit`, how a finished pairing in Settings hands
 * its new binding over for review), with focus returned to its opener.
 */
function usePageBindingEditor(location: BindingsContentProps['location']): Readonly<{
  editing: BindingEditRequest | undefined;
  openEditor: (binding: ChannelsBinding, originFocusTarget: PluginUiFocusTarget, intent?: 'target') => void;
  openEditorFor: (bindingId: string) => void;
  closeEditor: (restoreOriginFocus: boolean) => void;
}> {
  const [editing, setEditing] = React.useState<BindingEditRequest | undefined>();
  const restoreEditFocusRef = React.useRef<PluginUiFocusTarget | undefined>(undefined);
  // A finished pairing hands its binding over for review. The editor moves
  // focus itself once its detail read settles, so this origin target is a
  // placeholder whose restoration is a deliberate no-op.
  const handoffFocusTarget = usePluginUiFocusTarget();
  const consumedLocationRef = React.useRef<string | undefined>(undefined);
  React.useEffect(() => {
    if (location.step !== 'edit' || location.bindingId === undefined) return;
    const key = `${location.bindingId}/edit`;
    if (consumedLocationRef.current === key) return;
    consumedLocationRef.current = key;
    setEditing({ bindingId: location.bindingId, originFocusTarget: handoffFocusTarget });
  }, [handoffFocusTarget, location.bindingId, location.step]);
  // Moving to another conversation abandons an editor aimed at the previous one.
  if (editing !== undefined && location.bindingId !== undefined && location.bindingId !== editing.bindingId) {
    setEditing(undefined);
  }
  const openEditor = React.useCallback((
    binding: ChannelsBinding,
    originFocusTarget: PluginUiFocusTarget,
    intent?: 'target',
  ) => {
    if (binding.deletionState !== 'none') return;
    setEditing({ bindingId: binding.bindingId, originFocusTarget, ...(intent === undefined ? {} : { intent }) });
  }, []);
  const openEditorFor = React.useCallback((bindingId: string) => {
    setEditing({ bindingId, originFocusTarget: handoffFocusTarget });
  }, [handoffFocusTarget]);
  const closeEditor = React.useCallback((restoreOriginFocus: boolean) => {
    setEditing((current) => {
      if (restoreOriginFocus) restoreEditFocusRef.current = current?.originFocusTarget;
      return undefined;
    });
  }, []);
  React.useEffect(() => {
    if (editing !== undefined || restoreEditFocusRef.current === undefined) return;
    const target = restoreEditFocusRef.current;
    restoreEditFocusRef.current = undefined;
    target.focus();
  }, [editing]);
  return { editing, openEditor, openEditorFor, closeEditor };
}

function OnlineBindingsContent({
  signal,
  connectionsResource,
  onRefreshConnections,
  targetPluginId,
  ...bindingsProps
}: OnlineBindingsContentProps): React.ReactElement {
  const action = useExecutePluginAction(
    CONVERSATION_MANAGEMENT_ACTION_IDS_V1.bindingSetEnabled,
  );
  const deleteAction = useExecutePluginAction(
    CONVERSATION_MANAGEMENT_ACTION_IDS_V1.bindingDelete,
  );
  const navigation = useChannelsPageNavigation();
  const editor = usePageBindingEditor(bindingsProps.location);
  const operation = React.useMemo<BindingEnablementOperation>(() => ({
    execution: action.execution,
    execute: async (input) => await action.execute({
      bindingId: input.bindingId,
      expectedRevision: input.expectedRevision,
      enabled: input.enabled,
    }),
    reset: action.reset,
  }), [action.execute, action.execution, action.reset]);
  const deleteOperation = React.useMemo<BindingDeleteOperation>(() => ({
    execution: deleteAction.execution,
    execute: async (input) => await deleteAction.execute({
      bindingId: input.bindingId,
      expectedRevision: input.expectedRevision,
    }),
    reset: deleteAction.reset,
  }), [deleteAction.execute, deleteAction.execution, deleteAction.reset]);
  const { openEditorFor } = editor;
  const showConversation = navigation.showConversation;
  // The link flow ends on the conversation it made: a pairing continues into
  // review (the editor is the one owner of reviewing and turning on a saved
  // binding), a direct link simply shows its page.
  // Both end on the conversation's first message (`<bindingId>/new`).
  const onPairingCompleted = React.useCallback((bindingId: string) => {
    openEditorFor(bindingId);
    showConversation(channelsJustLinkedSubPath(bindingId, false));
  }, [openEditorFor, showConversation]);
  const onCreated = React.useCallback((bindingId: string) => {
    showConversation(channelsJustLinkedSubPath(bindingId, false));
  }, [showConversation]);
  // The link step opens the journey at once: on the bot the location names, else on the
  // first healthy bot that can link (`defaultLinkConnectionId`), or on the bot just connected inside this step.
  const linkableConnections = bindingsProps.connections.filter((connection) => connection.deletionState === 'none');
  const linkConnectionId = linkableConnections.find((connection) => (
    connection.connectionId === bindingsProps.location.connectionId
  ))?.connectionId ?? defaultLinkConnectionId(linkableConnections, bindingsProps.t);
  const [connectedLinkRequest, setConnectedLinkRequest] = React.useState<
    Readonly<{ connectionId: string; requestId: number }> | undefined
  >();
  const linkRequest = React.useMemo(
    () => (bindingsProps.location.step !== 'link'
      ? undefined
      : connectedLinkRequest ?? (linkConnectionId === undefined ? undefined : { connectionId: linkConnectionId, requestId: 1 })),
    [bindingsProps.location.step, connectedLinkRequest, linkConnectionId],
  );
  // No bot yet: the link step composes the one connection setup owner, then
  // continues into this journey with the new bot (and any kept Session).
  const onConnectionCreated = React.useCallback((connectionId: string) => {
    setConnectedLinkRequest((current) => ({ connectionId, requestId: (current?.requestId ?? 1) + 1 }));
    onRefreshConnections();
  }, [onRefreshConnections]);
  const connectionSetup = bindingsProps.location.step === 'link' && targetPluginId !== undefined ? (
    <Stack gap="medium" testID="channels-page-link-connect-bot">
      <ContentInset>
        <Text
          tone="secondary"
          value={bindingsProps.t(
            'plugins.channels.page.linkConnectBotDescription',
            'First connect the app this conversation is in.',
          )}
        />
      </ContentInset>
      <ProviderSetupPicker
        signal={signal}
        targetPluginId={targetPluginId}
        resource={connectionsResource}
        onRefresh={onRefreshConnections}
        onConnectionCreated={onConnectionCreated}
        t={bindingsProps.t}
      />
      <ConnectedAccountsHandoffAction
        variant="plain"
        testID="channels-page-link-open-connected-accounts"
        t={bindingsProps.t}
      />
    </Stack>
  ) : undefined;
  const preferredSessionId = bindingsProps.location.step === 'link' ? bindingsProps.location.sessionId : undefined;
  const [publishedBindings, setPublishedBindings] = React.useState<ReadonlyMap<string, ChannelsBinding>>(new Map());
  if (useReplacedAccountCollectionScope([signal])) setPublishedBindings(new Map());
  const onBindingCommitted = React.useCallback((binding: ChannelsBinding) => {
    if (signal.aborted) return;
    setPublishedBindings((current) => new Map(current).set(binding.bindingId, binding));
  }, [signal]);
  const presentations = React.useMemo(() => {
    if (publishedBindings.size === 0) return bindingsProps.presentations;
    return sortBindingsForDisplay(bindingsProps.presentations.map((presentation) => {
      const replacement = publishedBindings.get(presentation.binding.bindingId);
      return replacement !== undefined && replacement.revision > presentation.binding.revision
        ? { ...presentation, binding: replacement }
        : presentation;
    }), bindingsProps.t);
  }, [bindingsProps.presentations, bindingsProps.t, publishedBindings]);
  const editingPresentation = editor.editing === undefined
    ? undefined
    : presentations.find((presentation) => (
      presentation.binding.bindingId === editor.editing?.bindingId
    ));
  const connectionTest = React.useMemo(
    () => ({ resource: connectionsResource, onRefresh: onRefreshConnections }),
    [connectionsResource, onRefreshConnections],
  );
  return (
    <BindingsContent
      {...bindingsProps}
      presentations={presentations}
      operation={operation}
      deleteOperation={deleteOperation}
      connectionTest={connectionTest}
      bindingCreateContent={(
        <BindingCreateJourney
          connections={bindingsProps.connections}
          resource={bindingsProps.resource}
          signal={signal}
          onRefresh={bindingsProps.onRefresh}
          onPairingCompleted={onPairingCompleted}
          onCreated={onCreated}
          {...(linkRequest === undefined ? {} : { openRequest: linkRequest })}
          {...(preferredSessionId === undefined ? {} : { preferredSessionId })}
          {...(connectionSetup === undefined ? {} : { connectionSetup })}
          onManageConnection={navigation.openSettings}
          t={bindingsProps.t}
        />
      )}
      {...(editor.editing === undefined ? {} : {
        bindingEditContent: {
          bindingId: editor.editing.bindingId,
          content: (
            <BindingEditJourney
              // The editor reads its detail exactly once per opened binding. A
              // different binding is a different read, so it must be a different
              // editor rather than a retained draft aimed at the new row.
              key={`${editor.editing.bindingId}:${editor.editing.intent ?? 'policies'}`}
              bindingId={editor.editing.bindingId}
              presentation={editingPresentation}
              connections={bindingsProps.connections}
              resource={bindingsProps.resource}
              signal={signal}
              onRefresh={bindingsProps.onRefresh}
              onBindingCommitted={onBindingCommitted}
              onRefreshConnection={onRefreshConnections}
              onClose={editor.closeEditor}
              {...(editor.editing.intent === undefined ? {} : { initialStage: editor.editing.intent })}
              t={bindingsProps.t}
            />
          ),
        },
      })}
      onEdit={editor.openEditor}
    />
  );
}

type AccountLocalBindingEditorFeedback =
  | 'readUnavailable'
  | 'notFound'
  | 'newSessionUnavailable'
  | 'saveUnavailable'
  | BindingSaveLayoutRefusal
  | 'updated';

/**
 * The cold-offline binding editor. It offers exactly the binding policy the
 * shared transition and CAS owner decides from the retained Account row —
 * including a Session target, which `management.ts` also persists without
 * reaching anyone — and deliberately offers no endpoint or principal
 * re-resolution, Automation target change, transport effect, custody
 * resolution, or delete: each of those needs current provider or Automation
 * authority that an unreachable machine cannot supply.
 */
function AccountLocalBindingPolicyEditor(props: Readonly<{
  collection: ChannelStateCollection;
  bindingId: string;
  presentation?: BindingPresentation;
  signal: AbortSignal;
  onCommitted: (binding: ChannelsBinding) => void;
  onRefresh: () => void;
  onClose: (restoreOriginFocus: boolean) => void;
  t: Translate;
}>): React.ReactElement {
  const stageFocusTarget = usePluginUiFocusTarget();
  const feedbackFocusTarget = usePluginUiFocusTarget();
  const [detail, setDetail] = React.useState<Readonly<{
    revision: number;
    binding: ConversationBindingV1;
  }> | undefined>();
  const [draft, setDraft] = React.useState<BindingEditorDraft | undefined>();
  const [detailPending, setDetailPending] = React.useState(true);
  const [feedback, setFeedback] = React.useState<AccountLocalBindingEditorFeedback | undefined>();
  const mountedRef = React.useRef(true);
  const initialReadStartedRef = React.useRef(false);
  const onCommitted = React.useCallback((receipt: ConversationBindingPolicyMutationResult) => {
    if (!mountedRef.current || props.signal.aborted) return;
    const { binding, revision } = receipt;
    setDetail({ binding, revision });
    setDraft(bindingEditorDraftFromBinding(binding));
    props.onCommitted(projectConversationBindingManagementRow(revision, binding));
  }, [props.onCommitted, props.signal]);
  const operation = useAccountLocalBindingPolicy({
    collection: props.collection,
    signal: props.signal,
    onCommitted,
  });

  React.useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const readDetail = React.useCallback(async (input: Readonly<{
    preserveDraft: boolean;
  }>): Promise<'ready' | 'notFound' | 'unavailable' | 'retired'> => {
    if (props.signal.aborted) return 'retired';
    setDetailPending(true);
    let result: ConversationBindingPolicyReadResult;
    try {
      result = await readConversationBindingPolicyFromAccountCollection({
        collection: props.collection,
        bindingId: props.bindingId,
        signal: props.signal,
      });
    } catch {
      if (!mountedRef.current || props.signal.aborted) return 'retired';
      setDetailPending(false);
      setFeedback('readUnavailable');
      return 'unavailable';
    }
    if (!mountedRef.current || props.signal.aborted) return 'retired';
    setDetailPending(false);
    if (result.kind === 'notFound') {
      setDetail(undefined);
      setFeedback('notFound');
      return 'notFound';
    }
    const nextDraft = bindingEditorDraftFromBinding(result.binding);
    if (nextDraft === undefined) {
      setDetail(undefined);
      setDraft(undefined);
      setFeedback('readUnavailable');
      return 'unavailable';
    }
    setDetail({ revision: result.revision, binding: result.binding });
    setDraft((current) => (input.preserveDraft && current !== undefined
      ? current
      : nextDraft));
    setFeedback(undefined);
    return 'ready';
  }, [props.bindingId, props.collection, props.signal]);

  React.useEffect(() => {
    if (initialReadStartedRef.current) return;
    initialReadStartedRef.current = true;
    void readDetail({ preserveDraft: false });
  }, [readDetail]);

  React.useEffect(() => {
    if (detail === undefined) return;
    stageFocusTarget.focus();
  }, [detail, stageFocusTarget]);

  const outcomeUnknown = operation.execution.status === 'outcomeUnknown';
  const saving = operation.execution.status === 'pending';
  const debounceMs = draft === undefined ? undefined : bindingEditorDebounceMs(draft.inboundDebounceMs);
  const targetLabel = useBindingEditorTargetLabel(draft?.target, props.t);
  const finalizingDelete = detail !== undefined && detail.binding.deletionState !== 'none';
  const summaryChanged = detail !== undefined
    && props.presentation !== undefined
    && props.presentation.binding.revision !== detail.revision;
  const newSessionRecipeSelection = useBindingNewSessionRecipeSelection({
    signal: props.signal,
    isLocked: () => actionLocked || draft?.target.kind !== 'session',
    onStarted: () => setFeedback(undefined),
    onUnavailable: () => setFeedback('newSessionUnavailable'),
    onSelected: (recipe) => setDraft((current) => (current?.target.kind !== 'session' ? current : {
      ...current,
      targetChanged: true,
      target: {
        ...current.target,
        policy: {
          ...current.target.policy,
          newSession: { kind: 'enabled', recipe },
        },
      },
    })),
  });
  const updateSessionTarget = (transform: (target: BindingEditorSessionTarget) => BindingEditorTarget) => {
    setDraft((current) => (current?.target.kind !== 'session' ? current : {
      ...current,
      targetChanged: true,
      target: transform(current.target),
    }));
  };
  const actionLocked = detailPending
    || saving
    || outcomeUnknown
    || newSessionRecipeSelection.pending;
  const saveLocked = actionLocked
    || detail === undefined
    || draft === undefined
    || debounceMs === undefined
    || finalizingDelete
    || summaryChanged;

  // Reload is the exit from an ambiguous outcome, so it must stay available
  // while that state is latched; only an in-flight read or write blocks it.
  const reloadLocked = detailPending || saving;
  const reload = React.useCallback(() => {
    if (reloadLocked) return;
    props.onRefresh();
    // Reload is the exit from an ambiguous outcome only when the exact reread
    // reaches the owner. An unavailable reread proves nothing about the
    // ambiguous write, so the outcome-unknown latch stays on and Save stays
    // locked against the retained bytes. An authoritative `notFound` cleared
    // the detail, so no second write is reachable there and the operation
    // state may retire with the surface.
    void readDetail({ preserveDraft: true }).then((outcome) => {
      if (!mountedRef.current) return;
      if (outcome !== 'ready' && outcome !== 'notFound') return;
      operation.reset();
    });
  }, [operation, props.onRefresh, readDetail, reloadLocked]);

  const submit = React.useCallback(async () => {
    if (saveLocked || detail === undefined || draft === undefined || debounceMs === undefined) return;
    // The protocol parser is the authority for the drafted target, exactly as
    // it is for the daemon-backed editor. A draft this surface cannot admit is
    // reported rather than silently dropped from the write.
    let target: ConversationBindingTargetV1 | undefined;
    if (draft.targetChanged && draft.target.kind === 'session') {
      const parsed = ConversationBindingTargetV1Schema.safeParse(draft.target);
      if (!parsed.success) {
        setFeedback('saveUnavailable');
        return;
      }
      target = parsed.data;
    }
    const revokedPrincipalIds = removedBindingPrincipalIds(detail.binding, draft);
    const settled = await operation.execute({
      bindingId: props.bindingId,
      expectedRevision: detail.revision,
      ...(target === undefined ? {} : { target }),
      ...(revokedPrincipalIds.length === 0 ? {} : { revokedPrincipalIds }),
      ...(draft.defaultApprovalProfileId === detail.binding.defaultApprovalProfileId
        ? {} : { defaultApprovalProfileId: draft.defaultApprovalProfileId }),
      ...changedBindingSpeakers(draft, detail.binding),
      inboundDebounceMs: debounceMs,
      linkPreviewPolicy: draft.linkPreviewPolicy,
      senderFeedback: draft.senderFeedback,
      enabled: draft.enabled,
    });
    if (!mountedRef.current) return;
    if (settled.status === 'success') {
      setFeedback('updated');
      return;
    }
    if (settled.status === 'error' && !isPluginActionConfirmationDeclined(settled)) {
      setFeedback(bindingSaveLayoutRefusal(settled.code) ?? 'saveUnavailable');
    }
  }, [debounceMs, detail, draft, operation, props.bindingId, saveLocked]);

  const feedbackContent = (() => {
    if (outcomeUnknown) {
      return (
        <Banner
          testID="channels-account-local-binding-outcome-unknown"
          tone="warning"
          title={props.t('plugins.channels.surface.bindingEditUnknownTitle', 'Happier couldn’t confirm the change')}
          description={props.t(
            'plugins.channels.surface.bindingSaveUnknownDescription',
            'It may have worked. Reload and look before you try again.',
          )}
          action={<Action.Refresh title={props.t('plugins.channels.surface.reload', 'Reload')} onRefresh={reload} />}
        />
      );
    }
    if (feedback === undefined) return null;
    if (feedback === 'updated') {
      return (
        <Status
          testID="channels-account-local-binding-updated"
          tone="secondary"
          label={props.t('plugins.channels.surface.bindingUpdated', 'Conversation saved')}
          focusTarget={feedbackFocusTarget}
        />
      );
    }
    const copy: Readonly<Record<Exclude<AccountLocalBindingEditorFeedback, BindingSaveLayoutRefusal | 'updated'>, readonly [string, string]>> = {
      readUnavailable: [
        props.t('plugins.channels.surface.bindingEditReadUnavailableTitle', 'Couldn’t load this conversation'),
        props.t('plugins.channels.surface.bindingEditReadUnavailableDescription', 'Reload it before you change something.'),
      ],
      notFound: [
        props.t('plugins.channels.surface.bindingEditNotFoundTitle', 'This conversation is no longer linked'),
        props.t('plugins.channels.surface.bindingEditNotFoundDescription', 'Reload the list to see what is linked now.'),
      ],
      newSessionUnavailable: [
        props.t('plugins.channels.surface.bindingEditNewSessionUnavailableTitle', 'Could not choose a new Session'),
        props.t('plugins.channels.surface.bindingEditNewSessionUnavailableDescription', 'The new-Session recipe picker is unavailable here. The rest of this binding policy can still be saved.'),
      ],
      saveUnavailable: [
        props.t('plugins.channels.surface.bindingEditUnavailableTitle', 'Couldn’t save this conversation'),
        props.t('plugins.channels.surface.bindingEditUnavailableDescription', 'Your draft is still here. Reload current details before trying again.'),
      ],
    };
    const [title, description] = feedback === 'quotaIncompatible' || feedback === 'layoutUpdateTimedOut'
      ? [props.t('plugins.channels.surface.bindingEditUnavailableTitle', 'Couldn’t save this conversation'),
        bindingSaveLayoutRefusalDescription(feedback, props.t)]
      : copy[feedback];
    return (
      <Status
        testID="channels-account-local-binding-feedback"
        tone="warning"
        label={`${title}. ${description}`}
        focusTarget={feedbackFocusTarget}
      />
    );
  })();

  if (detail === undefined || draft === undefined) {
    return (
      <Stack testID="channels-account-local-binding-editor" gap="medium">
        <ConversationEditPageHeader focusTarget={stageFocusTarget} t={props.t} />
        {detailPending ? (
          <LoadingState
            title={props.t('plugins.channels.surface.bindingEditLoadingTitle', 'Loading conversation')}
            description={props.t('plugins.channels.surface.bindingEditLoadingDescription', 'Getting its current settings.')}
          />
        ) : feedbackContent}
        <Stack gap="small">
          <Button
            title={props.t('plugins.channels.surface.reload', 'Reload')}
            variant="secondary"
            disabled={reloadLocked}
            onPress={reload}
          />
          <Button
            title={props.t('plugins.channels.surface.cancel', 'Cancel')}
            variant="plain"
            disabled={saving}
            onPress={() => props.onClose(true)}
          />
        </Stack>
      </Stack>
    );
  }

  return (
    <Stack testID="channels-account-local-binding-editor" gap="medium">
      <ConversationEditPageHeader
        focusTarget={stageFocusTarget}
        actions={(
          <Row gap="small" align="center">
            <Button
              title={props.t('plugins.channels.surface.cancel', 'Cancel')}
              variant="plain"
              disabled={saving}
              onPress={() => props.onClose(true)}
            />
            <Button
              testID="channels-account-local-binding-save"
              title={props.t('plugins.channels.surface.bindingEditSave', 'Save conversation')}
              variant="primary"
              busy={saving}
              disabled={saveLocked}
              onPress={() => { void submit(); }}
            />
          </Row>
        )}
        t={props.t}
      />
      {finalizingDelete ? (
        <Banner
          tone="warning"
          title={props.t('plugins.channels.surface.deleteFinalizing', 'Being deleted')}
          description={props.t(
            'plugins.channels.surface.bindingEditFinalizingDescription',
            'This conversation is being removed, so you can’t change it.',
          )}
        />
      ) : null}
      {summaryChanged ? (
        <Banner
          tone="warning"
          title={props.t('plugins.channels.surface.bindingEditSummaryChangedTitle', 'This conversation changed while you were editing')}
          description={props.t(
            'plugins.channels.surface.bindingEditSummaryChangedDescription',
            'Your changes are kept. Reload the conversation before you save.',
          )}
          action={<Action.Refresh title={props.t('plugins.channels.surface.reload', 'Reload')} onRefresh={reload} />}
        />
      ) : null}
      <Banner
        testID="channels-account-local-binding-provider-actions-unavailable"
        tone="secondary"
        title={props.t(
          'plugins.channels.surface.providerActionsUnavailableTitle',
          'The connection’s computer can’t be reached',
        )}
        description={props.t(
          'plugins.channels.surface.providerActionsUnavailableDescription',
          'You can save these settings now. The other actions work again when the connection’s computer can be reached.',
        )}
      />
      <ReviewFacts
        title={props.t('plugins.channels.surface.bindingEditCurrentAudience', 'Current conversation and senders')}
        facts={[
          {
            label: props.t('plugins.channels.surface.bindingCreateConversation', 'Conversation'),
            value: draft.endpointLabel,
          },
          {
            label: props.t('plugins.channels.surface.bindingCreateAllowedSender', 'Who may write'),
            value: draft.allowedPrincipalIds.join(', '),
          },
          {
            label: bindingTargetKindLabel(draft.target.kind, props.t),
            value: targetLabel,
          },
        ]}
      />
      {/*
        Withdrawing a sender is decidable from the retained binding alone, so
        it stays available while the machine is unreachable. Admitting one is
        not: only the provider resolver can prove a sender exists on the
        endpoint. The last remaining sender is never revocable — a binding with
        no audience cannot persist.
      */}
      <Stack testID="channels-account-local-binding-revocation" gap="small">
        {draft.allowedPrincipalIds.map((principalId) => (
          <Button
            key={principalId}
            testID={`channels-account-local-binding-revoke-${principalId}`}
            title={props.t(
              'plugins.channels.surface.bindingEditRevokeSender',
              'Revoke {principal}',
              { principal: principalId },
            )}
            variant="secondary"
            disabled={actionLocked || finalizingDelete || draft.allowedPrincipalIds.length <= 1}
            onPress={() => setDraft((current) => (current === undefined ? current : {
              ...current,
              allowedPrincipalIds: current.allowedPrincipalIds.filter((id) => id !== principalId),
            }))}
          />
        ))}
      </Stack>
      <BindingPolicyControls
        fields={draft}
        signal={props.signal}
        showApprovalProfile={bindingTargetUsesApprovalProfile(draft.target.kind)}
        disabled={actionLocked || finalizingDelete}
        botSendersLocked={false}
        debounceValid={debounceMs !== undefined}
        deliverableInputModes={deliverableBindingInputModes({
          audience: detail?.binding.endpoint.audience
            ?? props.presentation?.binding.endpoint.audience
            ?? 'shared',
          ...(props.presentation?.connection === undefined
            ? {}
            : { connection: props.presentation.connection }),
        })}
        onChange={(patch) => setDraft((current) => (current === undefined ? current : { ...current, ...patch }))}
        t={props.t}
      />
      {/*
        A Session target is decided entirely from the Account, so the offline
        editor offers the same control set the daemon-backed editor does. An
        Automation target is intentionally absent here: only its Automation
        owner can verify current target eligibility before a rotation.
      */}
      {draft.target.kind === 'session' ? (
        <BindingSessionTargetPolicyControls
          target={draft.target}
          admittedPrincipalIds={draft.allowedPrincipalIds}
          retainedApprovalPrincipalIds={draft.retainedApprovalPrincipalIds}
          disabled={actionLocked || finalizingDelete}
          configureNewSessionAvailable={newSessionRecipeSelection.available}
          onChange={updateSessionTarget}
          onRetainApprovalPrincipalIds={(principalIds) => {
            setDraft((current) => current === undefined
              ? current
              : { ...current, retainedApprovalPrincipalIds: principalIds });
          }}
          onConfigureNewSession={newSessionRecipeSelection.select}
          t={props.t}
        />
      ) : draft.target.kind === 'threadRouter' ? (
        <Banner
          testID="channels-account-local-binding-router-target-unavailable"
          tone="secondary"
          title={props.t(
            'plugins.channels.surface.bindingEditRouterTargetOfflineTitle',
            'Route changes need your selected machine',
          )}
          description={props.t(
            'plugins.channels.surface.bindingEditRouterTargetOfflineDescription',
            'Sender groups must be checked with the integration before they are saved, so routes stay read-only until the selected machine is reachable.',
          )}
        />
      ) : draft.target.kind === 'discussion' ? null : (
        <Banner
          testID="channels-account-local-binding-automation-target-unavailable"
          tone="secondary"
          title={props.t(
            'plugins.channels.surface.bindingEditAutomationTargetOfflineTitle',
            'Workflow target changes need your selected machine',
          )}
          description={props.t(
            'plugins.channels.surface.bindingEditAutomationTargetOfflineDescription',
            'You can choose another Workflow when the computer it runs on can be reached again.',
          )}
        />
      )}
      <BindingEditConfirmationSummary
        draft={draft}
        t={props.t}
      />
      {feedbackContent}
    </Stack>
  );
}

/**
 * Cold offline policy mode deliberately has no Resource or Action fallback.
 * It consumes only the mounted Account Data client and the shared Channels
 * parser/transition/CAS owner, so provider runtime availability cannot become
 * accidental authority over a saved Account policy.
 */
/**
 * The direct Account reading both Channels destinations use while the daemon
 * cannot serve them: the canonical Collection readers, with presentation-local
 * last-known-good rows only.
 */
function useAccountLocalChannels(signal: AbortSignal, t: Translate) {
  const dataClient = usePluginUiDataClient();
  const collection = React.useMemo(
    () => dataClient.collection(CHANNEL_STATE_COLLECTION),
    [dataClient],
  );
  const deliveriesCollection = React.useMemo(
    () => dataClient.collection(CHANNEL_DELIVERIES_COLLECTION),
    [dataClient],
  );
  const bindingsRead = useAccountLocalBindingRows(collection, signal);
  const connectionsRead = useAccountLocalConnectionRows({
    stateCollection: collection,
    deliveriesCollection,
    signal,
  });
  const sortedConnections = React.useMemo(
    () => sortConnectionsForDisplay(connectionsRead.connections ?? [], t),
    [connectionsRead.connections, t],
  );
  const presentations = React.useMemo(
    () => buildBindingPresentations(bindingsRead.bindings ?? [], sortedConnections, t),
    [bindingsRead.bindings, sortedConnections, t],
  );
  const connectionState: 'loading' | 'error' | 'ready' = connectionsRead.connections === undefined
    ? connectionsRead.resource.pending === 'initial' ? 'loading' : 'error'
    : 'ready';
  const bindingsSectionState: BindingsSectionState = bindingsRead.bindings !== undefined
    ? BINDINGS_SECTION_READY
    : bindingsRead.resource.pending === 'initial'
      ? { kind: 'loading' }
      : {
        kind: 'error',
        description: t(
          'plugins.channels.surface.bindingsErrorDescription',
          'Happier couldn’t read your linked conversations.',
        ),
      };
  return {
    collection,
    deliveriesCollection,
    bindingsRead,
    connectionsRead,
    sortedConnections,
    presentations,
    connectionState,
    bindingsSectionState,
    bindingsRefusal: readChannelsCollectionRefusal(bindingsRead.resource.error?.code),
    connectionsRefusal: readChannelsCollectionRefusal(connectionsRead.resource.error?.code),
  };
}

/** The Channels page while the daemon is unreachable: Account-local policy only. */
function AccountLocalChannelsPageSurface(props: Readonly<{
  signal: AbortSignal;
  subPath: string | undefined;
  resourceError?: PluginUiResourceSnapshot['error'];
}>): React.ReactElement {
  const t = usePluginTranslation();
  const navigation = useChannelsPageNavigation();
  const channels = useAccountLocalChannels(props.signal, t);
  const { collection, deliveriesCollection } = channels;
  const { resource, refresh, publishBinding } = channels.bindingsRead;
  const refreshConnections = channels.connectionsRead.refresh;
  const refreshPage = React.useCallback(() => {
    refresh();
    refreshConnections();
  }, [refresh, refreshConnections]);
  const location = React.useMemo(() => readChannelsPageLocation(props.subPath), [props.subPath]);
  const editor = usePageBindingEditor(location);
  const [savedPendingMachineReconciliation, setSavedPendingMachineReconciliation] = React.useState(false);
  if (useReplacedAccountCollectionScope([collection, deliveriesCollection])) {
    // An open editor and a pending-reconciliation notice both name rows in the
    // replaced Collection. Equal row IDs in the successor would otherwise aim
    // a retained draft at a different Account's policy.
    editor.closeEditor(false);
    setSavedPendingMachineReconciliation(false);
  }
  const onCommitted = React.useCallback(() => {
    setSavedPendingMachineReconciliation(true);
  }, []);
  const onBindingCommitted = React.useCallback((binding: ChannelsBinding) => {
    publishBinding(binding);
    onCommitted();
  }, [onCommitted, publishBinding]);
  const operation = useAccountLocalBindingEnablement({
    collection,
    signal: props.signal,
    onCommitted,
  });
  const editingPresentation = editor.editing === undefined
    ? undefined
    : channels.presentations.find((presentation) => (
      presentation.binding.bindingId === editor.editing?.bindingId
    ));

  return (
    <BindingsContent
      presentations={channels.presentations}
      resource={resource}
      onRefresh={refreshPage}
      operation={operation}
      location={location}
      resourceError={props.resourceError}
      connections={channels.sortedConnections}
      connectionsState={channels.connectionState}
      collectionReadSource="account"
      bindingsRefusal={channels.bindingsRefusal}
      connectionsRefusal={channels.connectionsRefusal}
      bindingCreateContent={(
        <ErrorState
          testID="channels-link-unavailable"
          kind="unavailable"
          title={t('plugins.channels.column.link', 'Link a conversation')}
          resourceError={props.resourceError}
          action={<Button variant="secondary" title={t('plugins.channels.page.showAll', 'Show all conversations')} onPress={navigation.openRoot} />}
        />
      )}
      sectionState={channels.bindingsSectionState}
      savedPendingMachineReconciliation={savedPendingMachineReconciliation}
      onEdit={editor.openEditor}
      {...(editor.editing === undefined ? {} : {
        bindingEditContent: {
          bindingId: editor.editing.bindingId,
          content: (
            <AccountLocalBindingPolicyEditor
              // The editor reads its detail exactly once per opened binding. A
              // different binding is a different read, so it must be a different
              // editor rather than a retained draft aimed at the new row.
              key={editor.editing.bindingId}
              collection={collection}
              bindingId={editor.editing.bindingId}
              presentation={editingPresentation}
              signal={props.signal}
              onCommitted={onBindingCommitted}
              onRefresh={refresh}
              onClose={editor.closeEditor}
              t={t}
            />
          ),
        },
      })}
      t={t}
    />
  );
}

/**
 * Which bot row Settings shows open. A handoff that names a bot (`bots/<connectionId>`, "Manage bot")
 * opens that row through the same expand state a press uses; the person can then close or switch it.
 */
type SettingsExpandedConnection = readonly [
  string | undefined,
  React.Dispatch<React.SetStateAction<string | undefined>>,
];
function useSettingsExpandedConnection(subPath: string | undefined): SettingsExpandedConnection {
  const requested = readChannelsSettingsBot(subPath);
  const [expandedConnectionId, setExpandedConnectionId] = React.useState(requested);
  const [seenRequest, setSeenRequest] = React.useState(requested);
  if (requested !== seenRequest) {
    setSeenRequest(requested);
    if (requested !== undefined) setExpandedConnectionId(requested);
  }
  return [expandedConnectionId, setExpandedConnectionId];
}

/** Settings → Connections while the daemon is unreachable: the bots' Account-local policy. */
function AccountLocalBindingsSurface(props: Readonly<{
  signal: AbortSignal;
  expandedConnection: SettingsExpandedConnection;
  resourceError?: PluginUiResourceSnapshot['error'];
}>): React.ReactElement {
  const t = usePluginTranslation();
  const theme = usePluginTheme();
  const channels = useAccountLocalChannels(props.signal, t);
  const ingressAttention = useIngressAttentionRows(props.signal,
    channels.sortedConnections.length > 0 || channels.connectionState === 'error');
  const { collection, deliveriesCollection } = channels;
  const collectionRefusal = channels.bindingsRefusal ?? channels.connectionsRefusal ?? ingressAttention.collectionRefusal;
  const refreshIngress = ingressAttention.refresh;
  const refreshBindings = channels.bindingsRead.refresh;
  const refreshConnections = channels.connectionsRead.refresh;
  const { openConversation } = useChannelsPageNavigation();
  const [expandedConnectionId, setExpandedConnectionId] = props.expandedConnection;
  const [savedPendingMachineReconciliation, setSavedPendingMachineReconciliation] = React.useState(false);
  if (useReplacedAccountCollectionScope([collection, deliveriesCollection])) {
    setExpandedConnectionId(undefined);
    setSavedPendingMachineReconciliation(false);
  }
  const onCommitted = React.useCallback(() => {
    setSavedPendingMachineReconciliation(true);
  }, []);
  const refreshConnectionPolicy = React.useCallback(() => {
    refreshConnections();
    refreshBindings();
  }, [refreshBindings, refreshConnections]);
  const refreshPage = React.useCallback(() => {
    refreshConnectionPolicy();
    refreshIngress();
  }, [refreshConnectionPolicy, refreshIngress]);

  // The same page as the daemon's Settings → Connections (its header, the host column's edges), so the page keeps
  // its identity and place when the Machine comes and goes.
  return (
    <Screen testID="channels-surface" safeArea>
      <ScrollArea contentContainerStyle={{ paddingBottom: theme.spacing.large * 2 }}>
        <Stack gap="large">
          <PageHeader
            testID="channels-settings-header"
            title={t('plugins.channels.page.title', 'Channels')}
            description={t(
              'plugins.channels.settings.description',
              'Talk to your sessions from Telegram, Slack, Discord, email and GitHub. People there never need Happier.',
            )}
            leading={<BrandMark size="medium" externallyLabelled />}
            actionsLayout="hang"
          />
          {collectionRefusal !== undefined ? (
            <ChannelsCollectionRefusalState
              code={collectionRefusal}
              source="account"
              onRefresh={refreshPage}
              t={t}
            />
          ) : null}
          {savedPendingMachineReconciliation ? (
            <Status
              testID="channels-binding-saved-pending-machine-reconciliation"
              tone="secondary"
              label={t(
                'plugins.channels.surface.savedPendingMachineReconciliation',
                'Saved. The connection’s computer follows when it’s on.',
              )}
            />
          ) : null}
          <IngressAttentionControls
            attentionRows={ingressAttention}
            recoveryActionsAvailable={false}
            bindings={channels.bindingsRead.bindings}
            connections={channels.sortedConnections}
            t={t}
          />
          {/* Nothing connected and no Machine to connect one: one state says why an app can't be added here ("Connect a
              bot" lands here). With connections listed, each row says what it waits for; an unavailable state below them
              would speak for the whole page and claim nothing is cached. */}
          {collectionRefusal === undefined && channels.connectionState === 'ready' && channels.sortedConnections.length === 0 ? (
            <EmptyState
              testID="channels-provider-setup-unavailable"
              layout="page"
              scene="connectAccount"
              title={t('plugins.channels.surface.providerSetupTitle', 'Connect an app')}
              description={describeChannelsLinking(t)}
              actionUnavailableReason={t('plugins.channels.page.connectBotUnavailable', 'This isn’t available right now.')}
              resourceError={props.resourceError}
            />
          ) : (
            <ConnectionsContent
              ingressAttention={ingressAttention}
              connections={channels.sortedConnections}
              bindingPresentations={channels.presentations}
              connectionState={channels.connectionState}
              collectionRefusal={channels.connectionsRefusal !== undefined}
              signal={props.signal}
              resource={channels.connectionsRead.resource}
              accountLocalPolicy={{ collection, deliveriesCollection, onCommitted }}
              expandedConnectionId={expandedConnectionId}
              onExpand={(connectionId) => {
                setExpandedConnectionId((current) => current === connectionId ? undefined : connectionId);
              }}
              onConnectionCreated={() => {}}
              // Reading linked chats needs no Machine; only linking another one does.
              beforeConnectApp={(
                <SettingsConversationsSection
                  presentations={channels.presentations}
                  connections={channels.sortedConnections}
                  sectionState={channels.bindingsSectionState}
                  collectionRefusal={channels.bindingsRefusal !== undefined}
                  onOpen={openConversation}
                  t={t}
                />
              )}
              onRefresh={refreshConnectionPolicy}
              t={t}
            />
          )}
          {channels.connectionState === 'ready' && channels.sortedConnections.length > 0
            ? <ConnectAppWaiting connections={channels.sortedConnections} t={t} /> : null}
        </Stack>
      </ScrollArea>
    </Screen>
  );
}

/**
 * One connection as a row: name, provider, where it runs, and its state when it needs the reader. The
 * settings list expands it in place; the link step chooses one bot from these same rows.
 */
function ConnectionListRow(props: Readonly<{
  connection: ChannelsConnection;
  showGithubPermissionRefusal?: boolean | undefined;
  /** Tells this row apart from a sibling with the same name and provider (`connectionTwinIdentities`). */
  twinIdentity?: string;
  showDivider?: boolean;
  t: Translate;
} & (
  | Readonly<{
    expanded: boolean;
    onExpand: () => void;
    /** Whether the opened row draws its recommended repair (`ConnectionRow`'s recovery controls decide). */
    repairable: boolean;
    /** The machine this connection waits for while it is off. */
    waiting: PluginUiWaitingMachine | null;
    /** What opens under the row's name. */
    detail: React.ReactNode;
    accessibilityRole?: undefined;
  }>
  | Readonly<{
    accessibilityRole: 'radio';
    selected: boolean;
    disabled: boolean;
    onPress: () => void;
    itemGroupRadioIndex?: number;
  }>
)>): React.ReactElement {
  const theme = usePluginTheme();
  const status = connectionStatus(props.connection, props.t);
  const provider = useConversationProviderDisplayName(props.connection.providerPluginId)
    ?? props.t('plugins.channels.surface.providerFallback', 'Integration provider');
  const label = connectionLabel(props.connection);
  const continuityDescriptions = connectionContinuityDescriptions(props.connection, props.t);
  const githubPermissionRefusal = props.showGithubPermissionRefusal ? props.t(
    'plugins.channels.surface.githubWorkflowPermissionRefusal',
    'GitHub write access could not be verified. Check that the watching GitHub account has write access to this repository.',
  ) : undefined;
  const subtitle = props.twinIdentity === undefined ? provider : `${provider} · ${props.twinIdentity}`;
  const testIDBase = props.accessibilityRole === undefined ? 'channels-connection' : 'channels-binding-create-connection';
  const statusSpeaks = status.tone !== 'secondary' && status.tone !== 'neutral';
  // The settings row says one cause on line 2, after the app: a refused GitHub permission, the Machine that stopped
  // receiving, or the connection's own status. The page's chip already says where connections run (lab r4 ch-list).
  const pollBlockedCause = props.connection.attention.pollFailure?.phase === 'blocked'
    && props.connection.attention.providerReadiness === null && props.connection.deletionState === 'none';
  // A machine that is off explains why nothing was received or answered better than what that caused.
  const waiting = props.accessibilityRole === undefined && (!statusSpeaks || pollBlockedCause) ? props.waiting : null;
  const cause = githubPermissionRefusal !== undefined
    ? { tone: 'warning' as const, label: githubPermissionRefusal }
    : waiting !== null
      ? { tone: waiting.tone === 'warning' ? 'warning' as const : 'secondary' as const, label: waiting.title }
    : statusSpeaks
      ? (pollBlockedCause ? { tone: status.tone, label: connectionMachinePlacementLabel(props.connection, props.t) } : status)
      : undefined;
  const facts = [subtitle, ...(props.connection.enabled ? [] : [connectionPolicyLabel(props.connection, props.t)])].join(' · ');
  const statusLine = statusSpeaks ? (
    <Status
      testID={`${testIDBase}-status-${props.connection.connectionId}`}
      tone={status.tone}
      label={status.label}
    />
  ) : undefined;
  // A healthy row is quiet: its app, and a paused policy when there is one. Choosing a bot keeps the bot's health
  // on its own line under the name; the link step says the placement once for the list.
  const detail = props.accessibilityRole === undefined || props.connection.enabled ? '' : connectionPolicyLabel(props.connection, props.t);
  const fix = props.accessibilityRole !== undefined || props.expanded ? null
    : waiting !== null && githubPermissionRefusal === undefined ? (waiting.action === undefined ? null : (
      <Button
        testID={`${testIDBase}-waiting-action-${props.connection.connectionId}`}
        variant="secondary"
        size="small"
        title={waiting.action.label}
        accessibilityLabel={`${waiting.action.label}: ${waiting.title}`}
        onPress={waiting.action.onPress}
      />
    )) : cause === undefined || !props.repairable ? null : (
      <Button
        testID={`${testIDBase}-fix-${props.connection.connectionId}`}
        variant="secondary"
        size="small"
        title={props.t('plugins.channels.surface.connectionFix', 'Fix')}
        accessibilityLabel={`${props.t('plugins.channels.surface.connectionFix', 'Fix')}: ${label}`}
        onPress={props.onExpand}
      />
    );
  return (
      <List.Item
      testID={`${testIDBase}-${props.connection.connectionId}`}
      {...(props.accessibilityRole === undefined ? { rowRole: 'catalogRow' as const } : {})}
      {...(props.showDivider === undefined ? {} : { showDivider: props.showDivider })}
      title={label}
      {...(props.accessibilityRole !== undefined || cause === undefined ? { subtitle: props.accessibilityRole === undefined ? facts : subtitle } : {})}
      {...(detail === '' ? {} : { detail })}
      icon={(
        <BrandMark
          pluginId={props.connection.providerPluginId}
          {...(props.accessibilityRole === undefined
            ? { pixelSize: HAPPIER_COLLECTION_LIST_METRICS.catalogRow.identityMarkPx }
            : { size: 'small' as const })}
          externallyLabelled
          testID={props.accessibilityRole === undefined
            ? `channels-provider-brand-${props.connection.connectionId}`
            : `${testIDBase}-brand-${props.connection.connectionId}`}
        />
      )}
      {...(props.accessibilityRole === undefined
        ? {
          // Line 2 is the app, then the one cause; the row's end holds only its fix, which opens the connection's
          // repair in place, and only while that repair is closed and exists. A phone keeps the name's column
          // (DESIGN "Phones recompose").
          ...(cause === undefined ? {} : {
            children: (
              <Text tone="secondary" testID={`${testIDBase}-line-${props.connection.connectionId}`}>
                {`${facts} · `}
                <Text tone={cause.tone} value={cause.label} testID={`${testIDBase}-status-${props.connection.connectionId}`} />
              </Text>
            ),
          }),
          accessory: (
            <Row gap="small" align="center">
              {fix}
              <HappierDisclosureCaret expanded={props.expanded} />
            </Row>
          ),
          accessoryOutsidePressable: fix !== null,
          expanded: props.expanded,
          expandedContent: props.detail,
          onPress: props.onExpand,
        }
        : {
          // A choice among bots: the shared single-choice mark says which one is chosen, at the row's
          // end where it never moves; the bot's health takes its own line under its name at every width.
          accessory: (
            <HappierRadioMark
              selected={props.selected}
              disabled={props.disabled}
              theme={theme}
              testID={`${testIDBase}-mark-${props.connection.connectionId}`}
            />
          ),
          ...(statusLine === undefined ? {} : { children: statusLine }),
          accessibilityRole: props.accessibilityRole,
          itemGroupRadioIndex: props.itemGroupRadioIndex,
          selected: props.selected,
          disabled: props.disabled,
          onPress: props.onPress,
        })}
      accessibilityLabel={[
        `${label}.`,
        ...(props.twinIdentity === undefined ? [] : [`${props.twinIdentity}.`]),
        `${props.t('plugins.channels.surface.provider', 'App')}: ${provider}.`,
        // Policy and runtime placement reach a screen reader as the two
        // separate facts the sighted detail line states.
        `${connectionPolicyLabel(props.connection, props.t)}.`,
        `${connectionMachinePlacementLabel(props.connection, props.t)}.`,
        `${transportLabel(props.connection.selectedTransport, props.t)}.`,
        `${status.label}.`,
        ...(waiting === null ? [] : [`${waiting.title}.`]),
        ...continuityDescriptions,
        ...(githubPermissionRefusal === undefined ? [] : [githubPermissionRefusal]),
      ].join(' ')}
    />
  );
}

/** A refusal said what could not run at that moment; once the Machine runs things again it is no longer true. */
function useClearRefusalWhenReachable(execution: Pick<PluginActionExecution, 'status'>, reset: () => void): void {
  const { revision } = usePluginHostReadiness();
  const cleared = React.useRef(revision);
  React.useEffect(() => {
    if (cleared.current === revision) return;
    cleared.current = revision;
    if (execution.status === 'error') reset();
  }, [execution.status, reset, revision]);
}

function ConnectionRow(props: Readonly<{
  connection: ChannelsConnection;
  showGithubPermissionRefusal?: boolean | undefined;
  twinIdentity?: string;
  expanded: boolean;
  onExpand: () => void;
  /** The list's sheet hairline below this row (the shared List decides it). */
  showDivider?: boolean;
  /** The page's binding reads, which name the conversation each undecided delivery belongs to. */
  bindings: readonly ChannelsBinding[];
  untakenMessages: UntakenWebhookMessages;
  signal: AbortSignal;
  resource: ResourcePresentation;
  targetPluginId?: string;
  policyOperation?: ConnectionPolicyOperation;
  resolveOperation?: DeliveryResolveOperation;
  providerDependentOperationsAvailable?: boolean;
  onLifecycleSettled?: (connectionId: string, webhook: DeletedConnectionWebhook) => void;
  onRefresh: () => void;
  t: Translate;
}>): React.ReactElement {
  const updateAction = useExecutePluginAction(
    CONVERSATION_MANAGEMENT_ACTION_IDS_V1.connectionUpdate,
  );
  const policyExecution = props.policyOperation?.execution ?? updateAction.execution;
  const executePolicy = props.policyOperation?.execute ?? updateAction.execute;
  const resetPolicy = props.policyOperation?.reset ?? updateAction.reset;
  useClearRefusalWhenReachable(policyExecution, resetPolicy);
  const providerDependentOperationsAvailable = props.providerDependentOperationsAvailable !== false;
  const updateUnavailable = props.connection.deletionState !== 'none';
  const { waiting, machine } = useConnectionWaiting(props.connection, props.untakenMessages, props.t);
  const renderChannelWake = useChannelWakeRenderer();
  const emailSave = React.useRef<((saved: NonNullable<ChannelsConnection['cloudEmail']>) => Promise<void>) | null>(null);
  const registerEmailSave = React.useCallback((renew: NonNullable<typeof emailSave.current>) => {
    emailSave.current = renew;
    return () => { if (emailSave.current === renew) emailSave.current = null; };
  }, []);
  const onEmailSaved = React.useCallback(async (saved: ChannelsConnection['cloudEmail']) => {
    if (saved) await emailSave.current?.(saved);
  }, []);
  const waitingBanner = waiting === null ? null : <ConnectionWaitingBanner waiting={waiting} connection={props.connection} t={props.t} />;
  const requestRefresh = useExplicitFreshRereadAfterUnknownOutcome({
    // A refused change also needs a fresh read before the next one.
    outcomeUnknown: policyExecution.status === 'outcomeUnknown' || policyExecution.status === 'error',
    resource: props.resource,
    onRefresh: props.onRefresh,
    onReconciled: resetPolicy,
  });

  const recommendedControl = connectionRecoveryControlOf(props.connection.recommendedRecovery);
  const retest = useConnectionRetest({
    connection: props.connection, resource: props.resource, onRefresh: requestRefresh, t: props.t,
  });
  // While the bot is being moved, the transfer is the row's one task: its other actions wait for Cancel.
  const [transferOpen, setTransferOpen] = React.useState(false);
  const controlElements: ReadonlyArray<readonly [ConnectionRecoveryControl, React.ReactNode]> = [
    ['transfer', providerDependentOperationsAvailable
      && props.targetPluginId !== undefined
      && isConversationConnectionSelectableTransportV1(props.connection.selectedTransport) ? (
        <ConnectionTransferControls
          key="transfer"
          connection={props.connection}
          signal={props.signal}
          targetPluginId={props.targetPluginId}
          resource={props.resource}
          open={transferOpen}
          onOpenChange={setTransferOpen}
          onEmailSaved={onEmailSaved}
          onRefresh={requestRefresh}
          t={props.t}
        />
      ) : null],
    ['pollRetry', providerDependentOperationsAvailable ? (
      <ConnectionPollRetryControls
        key="pollRetry"
        connection={props.connection}
        resource={props.resource}
        onRefresh={requestRefresh}
        primary={recommendedControl === 'pollRetry'}
        t={props.t}
      />
    ) : null],
    // Re-probing needs the selected machine's provider, so it lives inside the
    // same provider-dependent gate every other provider effect uses.
    ['retest', providerDependentOperationsAvailable ? (
      <ConnectionRetestControls
        key="retest"
        retest={retest}
        primary={recommendedControl === 'retest'}
        t={props.t}
      />
    ) : null],
    // Delivery resolution is deliberately outside the provider-dependent gate:
    // the resolution owner performs no provider call, so a cold offline Account
    // must still be able to clear ambiguity that would otherwise never expire.
    ['delivery', connectionDeliveryAmbiguous(props.connection) ? (
        <ConnectionDeliveryResolutionControls
          key="delivery"
          connection={props.connection}
          bindings={props.bindings}
          signal={props.signal}
          resolveOperation={props.resolveOperation}
          onRefresh={requestRefresh}
          t={props.t}
        />
      ) : null],
    // Removing the connection is the one destructive control; it always comes last.
    ['lifecycle', providerDependentOperationsAvailable ? (
      <ConnectionLifecycleControls
        key="lifecycle"
        connection={props.connection}
        resource={props.resource}
        onSettled={props.onLifecycleSettled}
        onRefresh={requestRefresh}
        t={props.t}
      />
    ) : null],
  ];
  const others = controlElements.filter(([control]) => control !== recommendedControl);
  const recoveryControls = {
    recommended: controlElements.find(([control]) => control === recommendedControl)?.[1] ?? null,
    // Delivery decisions are blocks of their own; the connection's operations share one
    // wrapping action row (each control's flow opens on a line of its own), destructive last.
    blocks: others.filter(([control]) => !CONNECTION_ACTION_ROW_CONTROLS.has(control)).map(([, element]) => element),
    actions: others.filter(([control]) => CONNECTION_ACTION_ROW_CONTROLS.has(control)
      && (!transferOpen || control === 'transfer')).map(([, element]) => element),
  };

  return (
    <ConnectionListRow
      connection={props.connection}
      showGithubPermissionRefusal={props.showGithubPermissionRefusal}
      {...(props.twinIdentity === undefined ? {} : { twinIdentity: props.twinIdentity })}
      expanded={props.expanded}
      repairable={connectionAccountToSignIn(props.connection) !== undefined
        || (recoveryControls.recommended !== null && recommendedControl !== undefined
          && connectionRecoveryControlDraws(recommendedControl, props.connection))}
      waiting={waiting}
      {...(props.showDivider === undefined ? {} : { showDivider: props.showDivider })}
      onExpand={props.onExpand}
      detail={updateUnavailable ? (
        <Banner
          testID="channels-connection-update-unavailable"
          tone="secondary"
          title={props.t('plugins.channels.surface.updateUnavailableTitle', 'This connection is being deleted')}
          description={props.t('plugins.channels.surface.updateUnavailableDescription', 'One of your computers finishes this as soon as it’s on. You don’t have to do anything else.')}
        />
      ) : (
        // What needs the reader comes first, then its one recommended repair; a healthy bot opens on its settings.
        <Stack testID={`channels-connection-expanded-${props.connection.connectionId}`} gap="medium">
          {props.expanded && props.connection.enabled && props.connection.selectedTransport === 'durablePush' && renderChannelWake
            ? renderChannelWake({
                sourceInstanceId: conversationConnectionWebhookSourceInstanceIdV1(props.connection.connectionId),
                channelTitle: connectionLabel(props.connection),
                waiting,
                waitingBanner,
                email: props.connection.cloudEmail,
                registerEmailSave,
                wakeFailureBanner: machine && machine !== waiting
                  ? <ConnectionWaitingBanner waiting={machine} connection={props.connection} t={props.t} /> : waitingBanner,
              })
            : waitingBanner}
          <ConnectionContinuityDisclosures connection={props.connection} t={props.t} />
          <ConnectionHistoryGapNotice
            connection={props.connection}
            resource={props.resource}
            dismissible={providerDependentOperationsAvailable}
            onRefresh={requestRefresh}
            t={props.t}
          />
          {recoveryControls.recommended}
          {recommendedControl === 'retest' ? retest.feedback : null}
          {providerDependentOperationsAvailable || waiting !== null ? null : (
            <Banner
              testID="channels-connection-provider-actions-unavailable"
              tone="secondary"
              title={props.t(
                'plugins.channels.surface.providerActionsUnavailableTitle',
                'The connection’s computer can’t be reached',
              )}
              description={props.t(
                'plugins.channels.surface.providerActionsUnavailableDescription',
                'You can still turn it on or off. The other actions work again when the connection’s computer can be reached.',
              )}
            />
          )}
          <ConnectionPolicy
            connection={props.connection}
            execution={policyExecution}
            execute={executePolicy}
            transferring={transferOpen}
            waiting={waiting !== null}
            onRefresh={requestRefresh}
            t={props.t}
          />
          {recoveryControls.blocks}
          {recoveryControls.actions.some(Boolean) ? (
            <Row testID="channels-connection-actions" gap="small" wrap>
              {recoveryControls.actions}
            </Row>
          ) : null}
          {recommendedControl === 'retest' || transferOpen ? null : retest.feedback}
        </Stack>
      )}
      t={props.t}
    />
  );
}

/** Whether the bot is on, saved the moment the switch moves, and how messages reach it. */
function ConnectionPolicy(props: Readonly<{
  connection: ChannelsConnection;
  execution: ConnectionPolicyOperation['execution'];
  execute: ConnectionPolicyOperation['execute'];
  /** The open transfer says how messages arrive itself. */
  transferring: boolean;
  /** Its machine takes in nothing right now; the notice above says so. */
  waiting: boolean;
  onRefresh: () => void;
  t: Translate;
}>): React.ReactElement {
  const { connection, execution, t } = props;
  // A connection the app refuses, or whose machine is off, takes in nothing, whatever the switch says; its notice above says why.
  const takesInNothing = props.waiting || connection.attention.providerReadiness !== null || connection.attention.pollFailure?.phase === 'blocked';
  const [asked, setAsked] = React.useState<Readonly<{ revision: number; enabled: boolean }> | undefined>();
  const enabledLabel = t('plugins.channels.surface.enabledPolicy', 'Enabled');
  const setEnabled = async (enabled: boolean) => {
    setAsked({ revision: connection.revision, enabled });
    const settled = await props.execute({
      connectionId: connection.connectionId,
      expectedRevision: connection.revision,
      enabled,
    });
    if (settled.status === 'success') props.onRefresh();
    else setAsked(undefined);
  };
  return (
    <Stack gap="small">
      <ItemGroup testID="channels-connection-policy">
        <Item
          showDivider={!props.transferring}
          title={enabledLabel}
          {...(takesInNothing ? {} : { subtitle: t(
            'plugins.channels.surface.enabledPolicyDescription',
            'Happier takes in messages here and answers them.',
          ) })}
          accessoryOutsidePressable
          accessory={(
            <Form.Toggle
              testID="channels-connection-enabled"
              label={enabledLabel}
              // The switch keeps what the person asked for until the saved connection says it.
              value={asked?.revision === connection.revision ? asked.enabled : connection.enabled}
              onChange={(enabled) => { void setEnabled(enabled); }}
              disabled={execution.status === 'pending' || execution.status === 'outcomeUnknown'}
            />
          )}
        />
        {props.transferring ? null : <Item
          title={t('plugins.channels.surface.transport', 'How messages arrive')}
          detail={transportOutcomeLabel(connection.selectedTransport, t)}
        />}
      </ItemGroup>
      {execution.status === 'error' && !isPluginActionConfirmationDeclined(execution) ? (
        <Stack testID="channels-save-error">
          <Action.Failure
            title={t('plugins.channels.surface.connectionEnableFailedTitle', 'Couldn’t turn this connection on or off')}
            execution={execution}
            onRetry={props.onRefresh} retryLabel={t('plugins.channels.surface.refresh', 'Refresh')}
          />
        </Stack>
      ) : null}
      {execution.status === 'outcomeUnknown' ? (
        <Banner
          testID="channels-save-outcome-unknown"
          tone="warning"
          title={t('plugins.channels.surface.saveUnknownTitle', 'Could not confirm the save')}
          description={t(
            'plugins.channels.surface.saveUnknownDescription',
            'It may have worked. Reload and look before you try again.',
          )}
          action={(
            <Action.Refresh
              testID="channels-save-outcome-unknown-reconcile"
              title={t('plugins.channels.surface.refresh', 'Refresh')}
              onRefresh={props.onRefresh}
            />
          )}
        />
      ) : null}
    </Stack>
  );
}

type ConnectionRecoveryControl = 'transfer' | 'lifecycle' | 'pollRetry' | 'retest' | 'delivery';

/*
 * When each recovery control draws something. The control reads its own rule, and `ConnectionRow` reads the same one
 * to decide whether the list row offers Fix, so Fix never opens a row whose repair is empty.
 */
function connectionPollRetryAvailable(connection: ChannelsConnection): boolean {
  return connection.attention.pollFailure?.phase === 'blocked';
}
function connectionRetestable(connection: ChannelsConnection): boolean {
  return connection.enabled && connection.deletionState === 'none';
}
/** A retained predecessor pending row is recovered only by explicit Delete; final cleanup is already running. */
function connectionMayDelete(connection: ChannelsConnection): boolean {
  return connection.deletionState !== 'finalizingDelete';
}
function connectionDeliveryAmbiguous(connection: ChannelsConnection): boolean {
  const delivery = connection.attention.outwardDelivery;
  return delivery.partial || delivery.outcomeUnknown || delivery.archiveRecovery;
}
function connectionRecoveryControlDraws(control: ConnectionRecoveryControl, connection: ChannelsConnection): boolean {
  switch (control) {
    case 'pollRetry': return connectionPollRetryAvailable(connection);
    case 'retest': return connectionRetestable(connection);
    case 'lifecycle': return connectionMayDelete(connection);
    case 'delivery': return connectionDeliveryAmbiguous(connection);
    case 'transfer': return true;
  }
}

/** The connection operations drawn as buttons in one action row; their flows open beneath, full width. */
const CONNECTION_ACTION_ROW_CONTROLS: ReadonlySet<ConnectionRecoveryControl> = new Set(['transfer', 'pollRetry', 'retest', 'lifecycle']);
/** An action-row item keeps its own width until its flow or notice needs the whole row. */
const CONNECTION_ACTION_ROW_ITEM_STYLE = { maxWidth: '100%' } as const;
/** An open transfer takes the whole row. */
const CONNECTION_TRANSFER_FORM_STYLE = { width: '100%' } as const;
/** Deleting stands apart, at the row's end. */
const CONNECTION_ACTION_ROW_LAST_ITEM_STYLE = { ...CONNECTION_ACTION_ROW_ITEM_STYLE, marginLeft: 'auto' } as const;

/**
 * Which existing control carries a recommended recovery. The recommendation only
 * names an Action; the control that already owns that Action runs it, with its
 * own confirmation, outcome and reread. A recommendation without a control here
 * (resume, baseline, scheduled retry) is carried by the connection's own rows.
 */
function connectionRecoveryControlOf(
  recommendation: ChannelsConnection['recommendedRecovery'],
): ConnectionRecoveryControl | undefined {
  if (recommendation === undefined || recommendation === null) return undefined;
  // A lost sign-in is repaired from its own notice.
  if (typeof recommendation.action === 'string') return undefined;
  switch (recommendation.action.localId) {
    case CONVERSATION_MANAGEMENT_ACTION_IDS_V1.connectionTransfer: return 'transfer';
    case CONVERSATION_MANAGEMENT_ACTION_IDS_V1.connectionDelete: return 'lifecycle';
    case CONVERSATION_MANAGEMENT_ACTION_IDS_V1.connectionPollRetry: return 'pollRetry';
    case CONVERSATION_MANAGEMENT_ACTION_IDS_V1.connectionRetest: return 'retest';
    case CONVERSATION_MANAGEMENT_ACTION_IDS_V1.deliveryAttention: return 'delivery';
    default: return undefined;
  }
}

/** The account a lost sign-in concerns, from the connection's saved recommendation. */
function connectionAccountToSignIn(connection: ChannelsConnection | undefined) {
  const input = connection?.recommendedRecovery?.action === 'connectedServices.authentication.beginReconnect'
    ? connection.recommendedRecovery.input as PluginActionInputById['connectedServices.authentication.beginReconnect']
    : undefined;
  return input?.account;
}

/**
 * Cold offline policy keeps the same switch, but its complete desired-state
 * write goes straight to the admitted Account
 * Collection. Provider-dependent recovery and delivery controls remain
 * unavailable rather than becoming an Action fallback.
 */
function AccountLocalConnectionRow(props: Readonly<{
  showDivider?: boolean;
  collection: ChannelStateCollection;
  deliveriesCollection: ChannelDeliveriesCollection;
  connection: ChannelsConnection;
  showGithubPermissionRefusal?: boolean | undefined;
  twinIdentity?: string;
  bindings: readonly ChannelsBinding[];
  untakenMessages: UntakenWebhookMessages;
  expanded: boolean;
  onExpand: () => void;
  signal: AbortSignal;
  resource: ResourcePresentation;
  onCommitted: () => void;
  onRefresh: () => void;
  t: Translate;
}>): React.ReactElement {
  const policyOperation = useAccountLocalConnectionPolicy({
    collection: props.collection,
    signal: props.signal,
    onCommitted: props.onCommitted,
  });
  const resolveOperation = useAccountLocalDeliveryResolution({
    stateCollection: props.collection,
    deliveriesCollection: props.deliveriesCollection,
    signal: props.signal,
    onCommitted: props.onCommitted,
  });
  return (
    <ConnectionRow
      connection={props.connection}
      showGithubPermissionRefusal={props.showGithubPermissionRefusal}
      {...(props.twinIdentity === undefined ? {} : { twinIdentity: props.twinIdentity })}
      expanded={props.expanded}
      onExpand={props.onExpand}
      {...(props.showDivider === undefined ? {} : { showDivider: props.showDivider })}
      bindings={props.bindings}
      untakenMessages={props.untakenMessages}
      signal={props.signal}
      resource={props.resource}
      policyOperation={policyOperation}
      resolveOperation={resolveOperation}
      providerDependentOperationsAvailable={false}
      onRefresh={props.onRefresh}
      t={props.t}
    />
  );
}

/**
 * The registered Action dismisses the notice without changing the provider
 * cursor or retained input. Polling owns automatic cursor recovery.
 */
function ConnectionHistoryGapNotice(props: Readonly<{
  connection: ChannelsConnection;
  resource: ResourcePresentation;
  /** Dismissing is an Action of the connection's computer; while that is unreachable the notice only informs. */
  dismissible?: boolean;
  onRefresh: () => void;
  t: Translate;
}>): React.ReactElement | null {
  const noticeAction = useExecutePluginAction(
    CONVERSATION_MANAGEMENT_ACTION_IDS_V1.streamNoticeDismiss,
  );
  const historyGap = props.connection.attention.historyGap;
  const outcomeUnknown = noticeAction.execution.status === 'outcomeUnknown';
  const resourceCurrent = props.resource.pending === 'idle'
    && props.resource.freshness === 'fresh'
    && props.resource.error === undefined;
  const requestRefresh = useExplicitFreshRereadAfterUnknownOutcome({
    outcomeUnknown,
    resource: props.resource,
    onRefresh: props.onRefresh,
    onReconciled: noticeAction.reset,
  });

  const dismissNotice = React.useCallback(async () => {
    if (historyGap === null
      || !resourceCurrent
      || noticeAction.execution.status === 'pending'
      || noticeAction.execution.status === 'outcomeUnknown') {
      return;
    }
    const settled = await noticeAction.execute({
      connectionId: props.connection.connectionId,
      expectedRevision: props.connection.revision,
    });
    if (settled.status === 'success') props.onRefresh();
  }, [
    noticeAction,
    historyGap,
    props.connection.connectionId,
    props.connection.revision,
    props.onRefresh,
    resourceCurrent,
  ]);

  if (historyGap === null) return null;

  const busy = noticeAction.execution.status === 'pending';
  const unavailable = !resourceCurrent || busy || outcomeUnknown;
  return (
    <Stack testID="channels-history-gap-notice-controls" gap="small">
      <Banner
        testID="channels-history-gap-disclosure"
        tone="neutral"
        title={historyGapDescription(props.t)}
        action={props.dismissible === false ? undefined : (
          <Button
            testID="channels-history-gap-notice-dismiss"
            variant="secondary"
            size="small"
            title={busy
              ? props.t('plugins.channels.surface.historyGapBaselineAccepting', 'Dismissing notice…')
              : props.t('plugins.channels.surface.historyGapBaselineAccept', 'Dismiss notice')}
            accessibilityLabel={props.t(
              'plugins.channels.surface.historyGapBaselineAccept',
              'Dismiss notice',
            )}
            busy={busy}
            disabled={unavailable}
            onPress={() => { void dismissNotice(); }}
          />
        )}
      />
      {noticeAction.execution.status === 'error' ? (
        <Banner
          testID="channels-history-gap-notice-error"
          tone="danger"
          title={props.t(
            'plugins.channels.surface.historyGapBaselineFailedTitle',
            'Could not dismiss the notice',
          )}
          description={props.t(
            'plugins.channels.surface.historyGapBaselineFailedDescription',
            'The history notice remains. Refresh the connection before trying again.',
          )}
          action={(
            <Action.Refresh
              title={props.t('plugins.channels.surface.refresh', 'Refresh')}
              onRefresh={props.onRefresh}
            />
          )}
        />
      ) : null}
      {outcomeUnknown ? (
        <Banner
          testID="channels-history-gap-notice-outcome-unknown"
          tone="warning"
          title={props.t(
            'plugins.channels.surface.historyGapBaselineUnknownTitle',
            'Could not confirm notice dismissal',
          )}
          description={props.t(
            'plugins.channels.surface.historyGapBaselineUnknownDescription',
            'The request may already have been applied. Refresh the current connection before trying again.',
          )}
          action={(
            <Action.Refresh
              testID="channels-history-gap-notice-outcome-unknown-reconcile"
              title={props.t('plugins.channels.surface.refresh', 'Refresh')}
              onRefresh={requestRefresh}
            />
          )}
        />
      ) : null}
    </Stack>
  );
}

/** Where a deleted connection's webhook address is still set: at the Home, at the app, or nowhere. */
type DeletedConnectionWebhook = Readonly<{ leftOn: boolean; mayRemainAtProvider: boolean; addedByPerson: boolean }>;

/**
 * Destructive connection lifecycle decisions stay at the registered mounted
 * Actions. This surface supplies only the current row precondition and always
 * rereads the canonical Resource after a definite settlement.
 */
function ConnectionLifecycleControls(props: Readonly<{
  connection: ChannelsConnection;
  resource: ResourcePresentation;
  onSettled?: (connectionId: string, webhook: DeletedConnectionWebhook) => void;
  onRefresh: () => void;
  t: Translate;
}>): React.ReactElement | null {
  const deleteAction = useExecutePluginAction(
    CONVERSATION_MANAGEMENT_ACTION_IDS_V1.connectionDelete,
  );
  useClearRefusalWhenReachable(deleteAction.execution, deleteAction.reset);
  const hostApi = usePluginHostApi();
  const { targetedContributions } = useSurfaceContext();
  const mayDelete = connectionMayDelete(props.connection);
  const outcomeUnknown = deleteAction.execution.status === 'outcomeUnknown';
  const requestRefresh = useExplicitFreshRereadAfterUnknownOutcome({
    outcomeUnknown,
    resource: props.resource,
    onRefresh: props.onRefresh,
    onReconciled: deleteAction.reset,
  });

  const execute = React.useCallback(async () => {
    if (!mayDelete
      || deleteAction.execution.status === 'pending'
      || deleteAction.execution.status === 'outcomeUnknown') {
      return;
    }
    const webhook = await readConnectionWebhook(hostApi, props.connection.webhookEndpointId);
    const settled = await deleteAction.execute({
      connectionId: props.connection.connectionId,
      expectedRevision: props.connection.revision,
      ...(typeof webhook === 'string' ? {} : { webhookPublicUrl: webhook.publicUrl }),
    });
    if (settled.status === 'success') {
      const deleted = ConversationConnectionDeleteResultV1Schema.safeParse(settled.result);
      const released = await releaseConnectionWebhook(hostApi, webhook);
      const targetPluginId = targetedContributions?.target.pluginId ?? '';
      const [setup] = currentProviderSetupOperations(targetedContributions, targetPluginId, props.connection.providerPluginId);
      props.onSettled?.(props.connection.connectionId, {
        leftOn: released === 'leftOn',
        mayRemainAtProvider: deleted.success && deleted.data.webhookAtProvider === 'mayRemain',
        // An address of this Account that no app enters by itself was put there by hand, and only a hand can remove it.
        addedByPerson: typeof webhook !== 'string' && webhook.routing === 'accountEndpoint' && released !== 'inUse'
          && setup !== undefined && !providerRegistersOwnWebhook(targetedContributions, targetPluginId, setup),
      });
    }
    if (settled.status !== 'pending' && settled.status !== 'outcomeUnknown') {
      props.onRefresh();
    }
  }, [deleteAction, hostApi, mayDelete, props.connection, props.onRefresh, props.onSettled, targetedContributions]);

  if (!mayDelete) return null;

  const busy = deleteAction.execution.status === 'pending';
  const title = props.t('plugins.channels.surface.delete', 'Delete connection');
  return (
    <Stack testID="channels-connection-lifecycle-controls" gap="small" style={CONNECTION_ACTION_ROW_LAST_ITEM_STYLE}>
      <Button
        testID="channels-connection-delete"
        size="small"
        variant="destructive"
        title={busy
          ? props.t('plugins.channels.surface.deleting', 'Deleting…')
          : props.t('plugins.channels.surface.deleteShort', 'Delete')}
        accessibilityLabel={title}
        busy={busy}
        disabled={busy || outcomeUnknown}
        onPress={() => { void execute(); }}
      />
      {deleteAction.execution.status === 'error' && !isPluginActionConfirmationDeclined(deleteAction.execution) ? (
        <Banner
          testID="channels-connection-lifecycle-error"
          tone="danger"
          title={props.t(
            'plugins.channels.surface.deleteFailedTitle',
            'Could not start connection deletion',
          )}
          description={props.t(
            'plugins.channels.surface.deleteFailedDescription',
            'Happier reread the current connection details. Review its status before trying again.',
          )}
          action={(
            <Action.Refresh
              title={props.t('plugins.channels.surface.refresh', 'Refresh')}
              onRefresh={props.onRefresh}
            />
          )}
        />
      ) : null}
      {outcomeUnknown ? (
        <Banner
          testID="channels-connection-lifecycle-outcome-unknown"
          tone="warning"
          title={props.t(
            'plugins.channels.surface.deleteUnknownTitle',
            'Could not confirm the deletion request',
          )}
          description={props.t(
            'plugins.channels.surface.deleteUnknownDescription',
            'The request may already be saved. Refresh connection details before making another change.',
          )}
          action={(
            <Action.Refresh
              testID="channels-connection-lifecycle-outcome-unknown-reconcile"
              title={props.t('plugins.channels.surface.refresh', 'Refresh')}
              onRefresh={requestRefresh}
            />
          )}
        />
      ) : null}
    </Stack>
  );
}

function ConnectionTransferProviderButton(props: Readonly<{
  operation: ProviderSetupOperation;
  busy: boolean;
  disabled: boolean;
  onPress: (operation: ProviderSetupOperation) => Promise<void>;
  t: Translate;
}>): React.ReactElement {
  const providerDisplayName = useConversationProviderDisplayName(props.operation.contributor.pluginId)
    ?? props.t('plugins.channels.surface.providerFallback', 'Integration provider');
  const operationKey = pluginUiTargetedContributionOperationKey(props.operation);
  return (
    <Button
      testID={`channels-connection-transfer-provider-${operationKey}`}
      title={props.t('plugins.channels.surface.connectionTransferWith', 'Transfer with {provider}', { provider: providerDisplayName })}
      busy={props.busy}
      disabled={props.disabled}
      onPress={() => { void props.onPress(props.operation); }}
    />
  );
}

/**
 * Origin and transport replacement stays at the registered transfer Action.
 * The mounted surface supplies only the current connection CAS precondition
 * and a host-issued provider setup selection; it never constructs an origin,
 * policy, identifier, or idempotency key of its own.
 */
function WebhookEndpointSetupInstructions(props: Readonly<{
  setup: EndpointSetupPresentation;
  testIDPrefix: string;
  description: string;
  t: Translate;
}>): React.ReactElement {
  return (
    <Stack gap="small" testID={`${props.testIDPrefix}-webhook-required`}>
      <Heading
        level={4}
        value={props.t('plugins.channels.surface.webhookEndpointSetupRequiredTitle', 'Finish webhook setup')}
      />
      <Text value={props.description} />
      <Metadata
        entries={[
          {
            label: props.t('plugins.channels.surface.webhookEndpointUrl', 'Webhook URL'),
            value: props.setup.publicUrl,
          },
          ...(props.setup.oneTimeGeneratedSecret === undefined
            ? [{
                label: props.t('plugins.channels.surface.webhookEndpointSecret', 'Webhook secret'),
                value: props.t(
                  'plugins.channels.surface.webhookEndpointSecretLost',
                  'This secret was already shown once. Rotate the endpoint credential to receive a new one.',
                ),
              }]
            : [{
                label: props.t(
                  'plugins.channels.surface.webhookEndpointSecretShownOnce',
                  'Webhook secret (shown once)',
                ),
                value: props.setup.oneTimeGeneratedSecret,
              }]),
        ]}
      />
      <Action.Copy
        testID={`${props.testIDPrefix}-webhook-url-copy`}
        title={props.t('plugins.channels.surface.webhookEndpointUrlCopy', 'Copy webhook URL')}
        value={props.setup.publicUrl}
      />
      {props.setup.oneTimeGeneratedSecret === undefined ? null : (
        <Action.Copy
          testID={`${props.testIDPrefix}-webhook-secret-copy`}
          title={props.t('plugins.channels.surface.webhookEndpointSecretCopy', 'Copy webhook secret')}
          value={props.setup.oneTimeGeneratedSecret}
        />
      )}
      <Text
        testID={`${props.testIDPrefix}-webhook-readiness`}
        tone="secondary"
        value={props.setup.readiness === 'credentialDisclosureLost'
          ? props.t(
            'plugins.channels.surface.webhookEndpointCredentialDisclosureLost',
            'The endpoint exists, but its one-time secret is no longer available here. Rotate its credential if needed.',
          )
          : props.t(
            'plugins.channels.surface.webhookEndpointAwaitingConfirmation',
            'Save this webhook with your provider, then continue so Happier can confirm delivery.',
          )}
      />
    </Stack>
  );
}

function ConnectionTransferControls(props: Readonly<{
  connection: ChannelsConnection;
  signal: AbortSignal;
  targetPluginId: string;
  resource: ResourcePresentation;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onEmailSaved: (saved: ChannelsConnection['cloudEmail']) => Promise<void>;
  onRefresh: () => void;
  t: Translate;
}>): React.ReactElement | null {
  const { open, onOpenChange: setOpen } = props;
  const hostApi = usePluginHostApi();
  const surface = useSurfaceContext();
  const resolveProviderDisplayName = useConversationProviderDisplayNameResolver();
  const prepareAction = useExecutePluginAction(
    CONVERSATION_MANAGEMENT_ACTION_IDS_V1.connectionPrepare,
  );
  const transferAction = useExecutePluginAction(
    CONVERSATION_MANAGEMENT_ACTION_IDS_V1.connectionTransfer,
  );
  const ensureEndpointAction = useExecutePluginAction('plugin.webhook.endpoint.ensure');
  const [selectionPending, setSelectionPending] = React.useState(false);
  const [selectedOperationKey, setSelectedOperationKey] = React.useState<string | undefined>();
  const [selectedTransport, setSelectedTransport] = React.useState<ConnectionCreateTransport>(
    isConversationConnectionSelectableTransportV1(props.connection.selectedTransport)
      ? props.connection.selectedTransport
      : 'checkpointedPull',
  );
  const [selectionUnavailable, setSelectionUnavailable] = React.useState<boolean | 'arrivalDiffers' | Readonly<{
    refusal: ProviderSelectionRefusal;
    operation: ProviderSetupOperation;
  }>>(false);
  const [supportedTransports, setSupportedTransports] = React.useState<readonly ConnectionCreateTransport[]>([]);
  const [preparedPresentation, setPreparedPresentation] = React.useState<PreparedConnectionPresentation | undefined>();
  const [transferFailed, setTransferFailed] = React.useState(false);
  const [endpointSetupRequired, setEndpointSetupRequired] = React.useState<EndpointSetupPresentation | undefined>();
  // The transfer form's two phases announce themselves through the same mounted
  // focus owner the binding wizards use: opening the form moves logical focus
  // to its heading, and choosing a provider moves it to the transport phase's
  // first control.
  const formHeadingFocusTarget = usePluginUiFocusTarget();
  const transportPhaseFocusTarget = usePluginUiFocusTarget();
  React.useEffect(() => {
    if (!open) return;
    if (selectedOperationKey !== undefined && supportedTransports.length > 1) transportPhaseFocusTarget.focus();
    else formHeadingFocusTarget.focus();
  }, [formHeadingFocusTarget, open, selectedOperationKey, supportedTransports.length, transportPhaseFocusTarget]);
  const selectionPendingRef = React.useRef(false);
  const selectedProviderSetupActionInputRef = React.useRef<SelectedProviderSetupActionInput | undefined>(undefined);
  const selectedProviderSetupLifetimeRef = React.useRef<AbortController | undefined>(undefined);
  /**
   * The exact endpoint-ensure input the core minted for this attempt, retained
   * only while an ensure outcome is unknown. A deliberate second Confirm
   * replays these bytes — the same core-minted idempotency key — instead of
   * running the no-continuation transfer again and minting a second endpoint
   * attempt. The key is never derived here; its producer is the transfer result.
   */
  const retainedEndpointEnsureRef = React.useRef<ConnectionEndpointContinuation | undefined>(undefined);
  const retireSelectedProviderSetup = React.useCallback(() => {
    selectedProviderSetupLifetimeRef.current?.abort();
    selectedProviderSetupLifetimeRef.current = undefined;
    selectedProviderSetupActionInputRef.current = undefined;
    // A definite lifecycle ending or a form identity reset retires the retained
    // attempt together with the selection it belonged to.
    retainedEndpointEnsureRef.current = undefined;
  }, []);
  const mountedRef = React.useRef(true);
  const operations = React.useMemo(
    () => currentProviderSetupOperations(
      surface.targetedContributions,
      props.targetPluginId,
      props.connection.providerPluginId,
    ),
    [props.connection.providerPluginId, props.targetPluginId, surface.targetedContributions],
  );
  const supportsActionInputSelection = hostApi.version().methods.includes('selectActionInput');
  const transferBlocked = props.connection.deletionState !== 'none';
  const transferOutcomeUnknown = transferAction.execution.status === 'outcomeUnknown';
  // An ambiguous endpoint ensure admits only a deliberate second Confirm:
  // provider and transport identity stay frozen around the retained
  // core-minted idempotency key while that press rejoins the exact same ensure.
  const actionUnavailable = transferBlocked
    || selectionPending
    || prepareAction.execution.status === 'pending'
    || prepareAction.execution.status === 'outcomeUnknown'
    || transferAction.execution.status === 'pending'
    || transferOutcomeUnknown
    || ensureEndpointAction.execution.status === 'pending';
  const transferIdentityUnavailable = actionUnavailable
    || ensureEndpointAction.execution.status === 'outcomeUnknown';
  const defaultTransport = isConversationConnectionSelectableTransportV1(props.connection.selectedTransport)
    ? props.connection.selectedTransport
    : 'checkpointedPull';

  const openTransfer = React.useCallback(() => {
    if (actionUnavailable) return;
    retireSelectedProviderSetup();
    setSelectedOperationKey(undefined);
    setSelectedTransport(defaultTransport);
    setSelectionUnavailable(false);
    setPreparedPresentation(undefined);
    setTransferFailed(false);
    setEndpointSetupRequired(undefined);
    transferAction.reset();
    ensureEndpointAction.reset();
    setOpen(true);
  }, [actionUnavailable, defaultTransport, ensureEndpointAction.reset, retireSelectedProviderSetup, transferAction.reset]);

  const cancelTransfer = React.useCallback(() => {
    if (selectionPending
      || transferAction.execution.status === 'pending'
      || transferAction.execution.status === 'outcomeUnknown') {
      return;
    }
    retireSelectedProviderSetup();
    setSelectedOperationKey(undefined);
    setSelectedTransport(defaultTransport);
    setSelectionUnavailable(false);
    setPreparedPresentation(undefined);
    setTransferFailed(false);
    setEndpointSetupRequired(undefined);
    transferAction.reset();
    ensureEndpointAction.reset();
    setOpen(false);
  }, [
    defaultTransport,
    selectionPending,
    ensureEndpointAction.reset,
    retireSelectedProviderSetup,
    transferAction.execution.status,
    transferAction.reset,
  ]);

  const onTransferOutcomeReconciled = React.useCallback(() => {
    retireSelectedProviderSetup();
    setSelectedOperationKey(undefined);
    setSelectionUnavailable(false);
    setPreparedPresentation(undefined);
    setTransferFailed(false);
    setEndpointSetupRequired(undefined);
    transferAction.reset();
    ensureEndpointAction.reset();
  }, [ensureEndpointAction.reset, retireSelectedProviderSetup, transferAction.reset]);
  const requestRefresh = useExplicitFreshRereadAfterUnknownOutcome({
    outcomeUnknown: transferOutcomeUnknown,
    resource: props.resource,
    onRefresh: props.onRefresh,
    onReconciled: onTransferOutcomeReconciled,
  });

  React.useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      retireSelectedProviderSetup();
    };
  }, [retireSelectedProviderSetup]);

  React.useEffect(() => {
    const clearSelection = () => retireSelectedProviderSetup();
    if (props.signal.aborted) clearSelection();
    else props.signal.addEventListener('abort', clearSelection, { once: true });
    return () => props.signal.removeEventListener('abort', clearSelection);
  }, [props.signal, retireSelectedProviderSetup]);

  React.useEffect(() => {
    const selected = selectedProviderSetupActionInputRef.current;
    if (selected === undefined) return;
    const operationKey = pluginUiTargetedContributionOperationKey(selected.operation);
    if (operations.some((operation) => pluginUiTargetedContributionOperationKey(operation) === operationKey)) return;
    // A host context/currentness revision withdrew the operation that supplied
    // this transient settlement, so it cannot reach the terminal Action.
    retireSelectedProviderSetup();
    setSelectedOperationKey(undefined);
    setPreparedPresentation(undefined);
    setSelectionUnavailable(true);
  }, [operations, retireSelectedProviderSetup]);

  const selectProvider = React.useCallback(async (operation: ProviderSetupOperation) => {
    if (props.signal.aborted
      || transferBlocked
      || selectionPendingRef.current
      || transferAction.execution.status === 'pending'
      || transferAction.execution.status === 'outcomeUnknown'
      || ensureEndpointAction.execution.status === 'pending'
      || ensureEndpointAction.execution.status === 'outcomeUnknown') {
      return;
    }
    selectionPendingRef.current = true;
    retireSelectedProviderSetup();
    if (mountedRef.current) {
      setSelectionPending(true);
      setSelectedOperationKey(undefined);
      setSelectionUnavailable(false);
      setTransferFailed(false);
      transferAction.reset();
    }
    try {
      let selection: SelectActionInputResult;
      try {
        const selectionLifetime = new AbortController();
        selectedProviderSetupLifetimeRef.current = selectionLifetime;
        selection = await hostApi.selectActionInput({ operation }, { signal: selectionLifetime.signal });
      } catch (error) {
        retireSelectedProviderSetup();
        if (mountedRef.current && !props.signal.aborted) {
          setSelectionUnavailable({ refusal: providerSelectionRefusal(error), operation });
        }
        return;
      }
      if (!isSubmittedProviderSetupSelection(selection) || props.signal.aborted || !mountedRef.current) {
        retireSelectedProviderSetup();
        return;
      }
      selectedProviderSetupActionInputRef.current = { operation, result: selection };
      const selectedActionInput = { operation, result: selection };
      const preparedSettlement = await prepareAction.execute({
        providerSelection: selection.selection,
        providerSetupInput: selection.input,
        credentialRef: selection.connectedAccount.kind === 'selected'
          ? selection.connectedAccount.ref
          : null,
      }, { signal: props.signal, selectedActionInput });
      if (!mountedRef.current || props.signal.aborted) return;
      if (preparedSettlement.status !== 'success') {
        retireSelectedProviderSetup();
        setSelectionUnavailable(true);
        return;
      }
      const prepared = ConversationConnectionPrepareResultV1Schema.safeParse(preparedSettlement.result);
      const recommendedTransport = prepared.success && prepared.data.kind === 'ready' ? prepared.data.recommendedTransport : undefined;
      if (!prepared.success || prepared.data.kind !== 'ready' || recommendedTransport === undefined) {
        retireSelectedProviderSetup();
        // The app is still set up for the way its messages arrive today, not for the one just picked.
        setSelectionUnavailable(prepared.success && prepared.data.kind === 'requiresRemediation' ? 'arrivalDiffers' : true);
        return;
      }
      const offered = prepared.data.supportedTransports;
      setSupportedTransports(offered);
      setSelectedTransport((current) => offered.includes(current) ? current : recommendedTransport);
      setPreparedPresentation({
        providerDisplayName: resolveProviderDisplayName(operation.contributor.pluginId)
          ?? props.t('plugins.channels.surface.providerFallback', 'Integration provider'),
        connectedAccountLabel: selection.presentation.connectedAccountLabel,
        machineDisplayName: selection.presentation.machineDisplayName,
        ...(prepared.data.destinationLabel === undefined ? {} : { destinationLabel: prepared.data.destinationLabel }),
        overlapSafety: prepared.data.overlapSafety,
        replayContinuity: prepared.data.replayContinuity,
        outboundTextLimit: prepared.data.outboundTextLimit,
      });
      setSelectedOperationKey(pluginUiTargetedContributionOperationKey(operation));
    } finally {
      selectionPendingRef.current = false;
      if (mountedRef.current && !props.signal.aborted) setSelectionPending(false);
    }
  }, [ensureEndpointAction.execution.status, hostApi, prepareAction, props.signal, props.t, resolveProviderDisplayName, retireSelectedProviderSetup, transferAction, transferBlocked]);

  const intakeOff = usePageMachineIntakeOff();
  const transfer = React.useCallback(async () => {
    // An ambiguous endpoint ensure stays admitted here: the next deliberate
    // press re-enters the existing reset-and-rejoin block below with the same
    // retained ensure input. A definite transfer ambiguity still requires the
    // refresh/reread reconciliation before another press.
    if (props.signal.aborted
      || transferBlocked
      || selectionPendingRef.current
      || transferAction.execution.status === 'pending'
      || transferAction.execution.status === 'outcomeUnknown'
      || ensureEndpointAction.execution.status === 'pending') {
      return;
    }
    const selectedActionInput = selectedProviderSetupActionInputRef.current;
    if (selectedActionInput === undefined
      || selectedOperationKey === undefined
      || pluginUiTargetedContributionOperationKey(selectedActionInput.operation) !== selectedOperationKey
      || !operations.some((operation) => (
        pluginUiTargetedContributionOperationKey(operation) === selectedOperationKey
      ))) {
      setSelectionUnavailable(true);
      return;
    }
    const selection = selectedActionInput.result;
    const parsedInput = ConversationConnectionTransferInputV1Schema.safeParse({
      connectionId: props.connection.connectionId,
      expectedRevision: props.connection.revision,
      providerSelection: selection.selection,
      providerSetupInput: selection.input,
      credentialRef: selection.connectedAccount.kind === 'selected'
        ? selection.connectedAccount.ref
        : null,
      selectedTransport,
    });
    if (!parsedInput.success) {
      setSelectionUnavailable(true);
      return;
    }
    setSelectionUnavailable(false);
    setTransferFailed(false);
    setEndpointSetupRequired(undefined);
    // A retained attempt already created the connection and already carries the
    // core-minted endpoint key, so the no-continuation transfer is skipped
    // entirely: re-running it would mint a second endpoint attempt for the same
    // visible press.
    let retained = retainedEndpointEnsureRef.current;
    if (retained === undefined) {
      // One selected Connected Account remains purpose-bound to this mounted
      // transfer through provider setup, endpoint ensure, continuation, and a
      // response-loss rejoin. It is retired only after a definite terminal
      // outcome or explicit abandonment; no credential material enters plugin
      // state or the public transfer input.
      const settled = await transferAction.execute(parsedInput.data, {
        signal: props.signal,
        selectedActionInput,
      });
      if (!mountedRef.current || props.signal.aborted) return;
      if (settled.status !== 'success') {
        if (settled.status === 'error') setTransferFailed(true);
        return;
      }
      const result = ConversationConnectionTransferResultV1Schema.safeParse(settled.result);
      if (!result.success) {
        setTransferFailed(true);
        return;
      }
      if (result.data.kind === 'transferred'
        || result.data.kind === 'rejoined'
        || result.data.kind === 'transferPendingOldStop') {
        await props.onEmailSaved(result.data.cloudEmail);
        if (!mountedRef.current || props.signal.aborted) return;
        retireSelectedProviderSetup();
        setSelectedOperationKey(undefined);
        setTransferFailed(false);
        setOpen(false);
        props.onRefresh();
        return;
      }
      if (result.data.kind !== 'endpointRequired') {
        setTransferFailed(true);
        return;
      }
      retained = {
        connectionId: result.data.connectionId,
        endpointEnsureInput: buildConversationConnectionWebhookEndpointEnsureInput(result.data),
      };
      retainedEndpointEnsureRef.current = retained;
    }

    if (ensureEndpointAction.execution.status === 'outcomeUnknown') {
      ensureEndpointAction.reset();
    }
    const ensured = await ensureEndpointAction.execute(
      retained.endpointEnsureInput,
      { signal: props.signal },
    );
    if (!mountedRef.current || props.signal.aborted) return;
    if (ensured.status === 'outcomeUnknown') {
      // The endpoint may already exist. Keep the controller truthfully in its
      // unknown-outcome state and keep the retained input, so the next
      // deliberate press replays these exact bytes; no second endpoint attempt
      // is minted and no definite-failure presentation replaces the ambiguity.
      return;
    }
    if (ensured.status !== 'success') {
      // A definite ensure failure ends this attempt: the retained rejoin has
      // nothing left to reconcile and the next press starts a fresh transfer.
      retainedEndpointEnsureRef.current = undefined;
      setTransferFailed(true);
      return;
    }
    const registrationSecret = ensured.result.oneTimeGeneratedSecret ?? retained.registrationSecret;
    const personFinishesSetup = (ensured.result.readiness === 'providerConfirmationRequired'
      || ensured.result.readiness === 'credentialDisclosureLost')
      && !(registrationSecret !== undefined && providerRegistersOwnWebhook(
        surface.targetedContributions, props.targetPluginId, selectedActionInput.operation,
      ));
    if (personFinishesSetup) {
      const setupRequired = ConversationConnectionCreateResultV1Schema.safeParse({
        kind: 'webhookEndpointSetupRequired',
        webhookEndpointId: ensured.result.webhookEndpointId,
        publicUrl: ensured.result.publicUrl,
        readiness: ensured.result.readiness,
        ...(ensured.result.oneTimeGeneratedSecret === undefined
          ? {}
          : { oneTimeGeneratedSecret: ensured.result.oneTimeGeneratedSecret }),
      });
      if (!setupRequired.success || setupRequired.data.kind !== 'webhookEndpointSetupRequired') {
        setTransferFailed(true);
        return;
      }
      setEndpointSetupRequired(setupRequired.data);
    }
    retainedEndpointEnsureRef.current = { ...retained, registrationSecret };
    // The one selected Connected Account stays purpose-bound through the
    // continuation too. Dropping the carrier here would make the continuation
    // an unselected invocation of the same mounted transfer attempt.
    const continuationSettled = await transferAction.execute({
      ...parsedInput.data,
      endpointContinuation: {
        connectionId: retained.connectionId,
        webhookEndpointId: ensured.result.webhookEndpointId,
        ...(registrationSecret === undefined ? {} : { registrationSecret }),
      },
    }, { signal: props.signal, selectedActionInput });
    if (!mountedRef.current || props.signal.aborted) return;
    if (continuationSettled.status !== 'success') {
      if (continuationSettled.status === 'error') setTransferFailed(true);
      return;
    }
    const continuation = ConversationConnectionTransferResultV1Schema.safeParse(continuationSettled.result);
    if (!continuation.success
      || (continuation.data.kind !== 'transferred'
        && continuation.data.kind !== 'rejoined'
        && continuation.data.kind !== 'transferPendingOldStop')) {
      setTransferFailed(true);
      return;
    }
    await props.onEmailSaved(continuation.data.cloudEmail);
    if (!mountedRef.current || props.signal.aborted) return;
    retireSelectedProviderSetup();
    setSelectedOperationKey(undefined);
    setTransferFailed(false);
    if (!personFinishesSetup) setOpen(false);
    props.onRefresh();
  }, [
    ensureEndpointAction,
    operations,
    props.connection.connectionId,
    props.connection.revision,
    props.onEmailSaved,
    props.onRefresh,
    props.signal,
    props.targetPluginId,
    retireSelectedProviderSetup,
    selectedOperationKey,
    selectedTransport,
    setOpen,
    surface.targetedContributions,
    transferAction,
    transferBlocked,
  ]);

  const available = supportsActionInputSelection && operations.length > 0 && !transferBlocked;
  React.useEffect(() => {
    // A form that can't be shown any more must not keep the row's other actions away.
    if (!available) setOpen(false);
    return () => setOpen(false);
  }, [available, setOpen]);
  if (!available) return null;

  return (
    <Stack testID="channels-connection-transfer-controls" gap="small" style={open ? CONNECTION_TRANSFER_FORM_STYLE : CONNECTION_ACTION_ROW_ITEM_STYLE}>
      {open ? null : (
        <Button
          testID="channels-connection-transfer-open"
          size="small"
          title={props.t('plugins.channels.surface.connectionTransferShort', 'Transfer')}
          accessibilityLabel={props.t('plugins.channels.surface.connectionTransfer', 'Transfer connection')}
          variant="secondary"
          disabled={actionUnavailable}
          onPress={openTransfer}
        />
      )}
      {open ? (
        <Stack testID="channels-connection-transfer-form" gap="medium">
          <Heading
            level={3}
            value={props.t('plugins.channels.surface.connectionTransferTitle', 'Transfer connection')}
            focusTarget={formHeadingFocusTarget}
          />
          <Text
            value={preparedPresentation === undefined
              ? props.t(
                'plugins.channels.surface.connectionTransferDescription',
                'Choose the setup that replaces this connection. Its conversations stay linked.',
              )
              : props.t('plugins.channels.surface.connectionTransferChosen', 'Its conversations stay linked.')}
          />
          {selectedOperationKey === undefined ? null : (
            <>
              {preparedPresentation === undefined ? null : (
                <ConnectionPreparationReview
                  presentation={preparedPresentation}
                  accountEncryptionMode={surface.accountEncryptionMode}
                  selectedTransport={selectedTransport}
                  transport={(
                    <ConnectionTransportRow
                      testID="channels-connection-transfer-transport"
                      transports={supportedTransports}
                      selected={selectedTransport}
                      onSelect={(next) => {
                        if (isConversationConnectionSelectableTransportV1(next)) setSelectedTransport(next);
                      }}
                      disabled={transferIdentityUnavailable}
                      focusTarget={transportPhaseFocusTarget}
                      t={props.t}
                    />
                  )}
                  inOpenRow
                  testID="channels-connection-transfer-review"
                  t={props.t}
                />
              )}
              {intakeOff === null ? null : <ConnectIntakeNotice intakeOff={intakeOff} t={props.t} />}
            </>
          )}
          {endpointSetupRequired === undefined ? null : (
            <WebhookEndpointSetupInstructions
              setup={endpointSetupRequired}
              testIDPrefix="channels-connection-transfer"
              description={props.t(
                'plugins.channels.surface.webhookEndpointTransferSetupRequiredDescription',
                'Add this endpoint to your provider. The transferred connection keeps this setup visible while provider delivery is confirmed.',
              )}
              t={props.t}
            />
          )}
          {typeof selectionUnavailable === 'object' ? (
            <ProviderSelectionRefusalState
              testIDPrefix="channels-connection-transfer-selection"
              refusal={selectionUnavailable.refusal}
              title={props.t('plugins.channels.surface.connectionTransferUnavailableTitle', 'Connection transfer is unavailable')}
              staleDescription={props.t(
                'plugins.channels.surface.connectionTransferUnavailableDescription',
                'Refresh connection details and make a new provider selection before trying again.',
              )}
              onRetry={() => selectProvider(selectionUnavailable.operation)}
              onRefresh={props.onRefresh}
              t={props.t}
            />
          ) : selectionUnavailable === 'arrivalDiffers' ? (
            <Banner
              testID="channels-connection-transfer-arrival-differs"
              tone="warning"
              title={props.t('plugins.channels.surface.connectionTransferArrivalDiffersTitle', 'Choose the way messages arrive today')}
              description={props.t(
                'plugins.channels.surface.connectionTransferArrivalDiffersDescription',
                'This app still sends its messages to a web address. Transfer again and pick that way. To change it, delete the connection and connect the app again.',
              )}
            />
          ) : selectionUnavailable ? (
            <Banner
              testID="channels-connection-transfer-selection-unavailable"
              tone="warning"
              title={props.t('plugins.channels.surface.connectionTransferUnavailableTitle', 'Connection transfer is unavailable')}
              description={props.t(
                'plugins.channels.surface.connectionTransferUnavailableDescription',
                'Refresh connection details and make a new provider selection before trying again.',
              )}
            />
          ) : null}
          {transferFailed ? (
            <Banner
              testID="channels-connection-transfer-result-failed"
              tone="warning"
              title={props.t('plugins.channels.surface.connectionTransferFailedTitle', 'Could not transfer the connection')}
              description={settledConnectionRefusal(transferAction.execution, props.t) ?? props.t(
                'plugins.channels.surface.connectionTransferResultFailedDescription',
                'The provider did not accept this replacement. Refresh connection details and make a new provider selection before trying again.',
              )}
            />
          ) : null}
          {transferAction.execution.status === 'error' ? (
            <Banner
              testID="channels-connection-transfer-error"
              tone="danger"
              title={props.t('plugins.channels.surface.connectionTransferFailedTitle', 'Could not transfer the connection')}
              description={props.t(
                'plugins.channels.surface.connectionTransferFailedDescription',
                'The connection was not changed. Refresh its current details before trying again.',
              )}
              action={(
                <Action.Refresh
                  title={props.t('plugins.channels.surface.refresh', 'Refresh')}
                  onRefresh={props.onRefresh}
                />
              )}
            />
          ) : null}
          {transferOutcomeUnknown ? (
            <Banner
              testID="channels-connection-transfer-outcome-unknown"
              tone="warning"
              title={props.t('plugins.channels.surface.connectionTransferUnknownTitle', 'Could not confirm connection transfer')}
              description={props.t(
                'plugins.channels.surface.connectionTransferUnknownDescription',
                'The connection may already be transferred. Refresh its authoritative details before deciding what to do next.',
              )}
              action={(
                <Action.Refresh
                  testID="channels-connection-transfer-outcome-unknown-reconcile"
                  title={props.t('plugins.channels.surface.refresh', 'Refresh')}
                  onRefresh={requestRefresh}
                />
              )}
            />
          ) : null}
          {ensureEndpointAction.execution.status === 'outcomeUnknown' ? (
            <Banner
              testID="channels-connection-transfer-endpoint-ensure-outcome-unknown"
              tone="warning"
              title={props.t(
                'plugins.channels.surface.connectionTransferEndpointEnsureUnknownTitle',
                'Could not confirm the endpoint change',
              )}
              description={props.t(
                'plugins.channels.surface.connectionTransferEndpointEnsureUnknownDescription',
                'The endpoint may already be configured. Press Confirm transfer again to rejoin the same endpoint attempt; nothing is created twice.',
              )}
            />
          ) : null}
          <BindingCreateStepActions
            disabled={selectionPending || transferAction.execution.status === 'pending' || transferOutcomeUnknown}
            onCancel={cancelTransfer}
            {...(selectedOperationKey === undefined ? {
              primary: operations.map((operation) => (
                <ConnectionTransferProviderButton
                  key={pluginUiTargetedContributionOperationKey(operation)}
                  operation={operation}
                  busy={selectionPending}
                  disabled={transferIdentityUnavailable}
                  onPress={selectProvider}
                  t={props.t}
                />
              )),
            } : {
              primary: (
                <Button
                  testID="channels-connection-transfer-submit"
                  title={transferAction.execution.status === 'pending'
                    ? props.t('plugins.channels.surface.connectionTransferring', 'Transferring…')
                    : props.t('plugins.channels.surface.connectionTransferConfirm', 'Confirm transfer')}
                  busy={transferAction.execution.status === 'pending'}
                  disabled={actionUnavailable}
                  onPress={transfer}
                />
              ),
            })}
            t={props.t}
          />
        </Stack>
      ) : null}
    </Stack>
  );
}

/**
 * A blocked receive attempt uses the existing connection-level recovery to
 * clear its failure locally. The Action operates on the saved connection and never
 * invokes a provider from this management surface.
 */
function ConnectionPollRetryControls(props: Readonly<{
  connection: ChannelsConnection;
  resource: ResourcePresentation;
  onRefresh: () => void;
  /** The connection's one recommended recovery: drawn as the row's primary action. */
  primary?: boolean;
  t: Translate;
}>): React.ReactElement | null {
  const retryAction = useExecutePluginAction(
    CONVERSATION_MANAGEMENT_ACTION_IDS_V1.connectionPollRetry,
  );
  const outcomeUnknown = retryAction.execution.status === 'outcomeUnknown';
  const requestRefresh = useExplicitFreshRereadAfterUnknownOutcome({
    outcomeUnknown,
    resource: props.resource,
    onRefresh: props.onRefresh,
    onReconciled: retryAction.reset,
  });
  const retry = React.useCallback(async () => {
    if (props.connection.attention.pollFailure?.phase !== 'blocked'
      || retryAction.execution.status === 'pending'
      || retryAction.execution.status === 'outcomeUnknown') {
      return;
    }
    const settled = await retryAction.execute({
      connectionId: props.connection.connectionId,
    });
    if (settled.status !== 'pending' && settled.status !== 'outcomeUnknown') {
      props.onRefresh();
    }
  }, [props.connection, props.onRefresh, retryAction]);

  if (!connectionPollRetryAvailable(props.connection)) return null;

  const busy = retryAction.execution.status === 'pending';
  return (
    <Stack testID="channels-poll-retry-controls" gap="small" style={CONNECTION_ACTION_ROW_ITEM_STYLE}>
      <Button
        testID="channels-connection-poll-retry"
        variant={props.primary === true ? 'primary' : 'secondary'}
        title={busy
          ? props.t('plugins.channels.surface.pollRetrying', 'Retrying…')
          : props.t('plugins.channels.surface.pollRetry', 'Retry connection')}
        accessibilityLabel={props.t('plugins.channels.surface.pollRetry', 'Retry connection')}
        busy={busy}
        disabled={busy || outcomeUnknown}
        onPress={retry}
      />
      {retryAction.execution.status === 'error' ? (
        <Action.Failure
          testID="channels-poll-retry-error"
          title={props.t('plugins.channels.surface.pollRetryFailedTitle', 'Could not retry this connection')}
          execution={retryAction.execution}
          onRetry={props.onRefresh}
          retryLabel={props.t('plugins.channels.surface.refresh', 'Refresh')}
        />
      ) : null}
      {outcomeUnknown ? (
        <Banner
          testID="channels-poll-retry-outcome-unknown"
          tone="warning"
          title={props.t('plugins.channels.surface.pollRetryUnknownTitle', 'Could not confirm the retry')}
          description={props.t(
            'plugins.channels.surface.pollRetryUnknownDescription',
            'The retry may already be scheduled. Refresh connection details before trying again.',
          )}
          action={(
            <Action.Refresh
              testID="channels-poll-retry-outcome-unknown-reconcile"
              title={props.t('plugins.channels.surface.refresh', 'Refresh')}
              onRefresh={requestRefresh}
            />
          )}
        />
      ) : null}
    </Stack>
  );
}

/**
 * The one recovery for a saved connection whose provider side went wrong after
 * creation. It re-runs the provider's own connection test through the
 * management Action and shows what came back, so the exit from a failed
 * connection is no longer delete-and-recreate. Eligibility, the probe, and the
 * readiness settlement all belong to that Action; this surface adds no second
 * health state of its own.
 */
type ConnectionRetestProps = Readonly<{
  connection: ChannelsConnection;
  resource: ResourcePresentation;
  onRefresh: () => void;
  t: Translate;
}>;

/**
 * The one connection test: its Action, its verdict and its reconciliation. The
 * Settings connection row and the Channels page's Bot section place its
 * control differently; both run exactly this.
 */
function useConnectionRetest(props: ConnectionRetestProps): Readonly<{
  retestable: boolean;
  busy: boolean;
  outcomeUnknown: boolean;
  retest: () => Promise<void>;
  feedback: React.ReactElement;
}> {
  const retestAction = useExecutePluginAction(
    CONVERSATION_MANAGEMENT_ACTION_IDS_V1.connectionRetest,
  );
  const outcomeUnknown = retestAction.execution.status === 'outcomeUnknown';
  const requestRefresh = useExplicitFreshRereadAfterUnknownOutcome({
    outcomeUnknown,
    resource: props.resource,
    onRefresh: props.onRefresh,
    onReconciled: retestAction.reset,
  });
  useClearRefusalWhenReachable(retestAction.execution, retestAction.reset);
  const [verdict, setVerdict] = React.useState<
    | Readonly<{ kind: 'ready' }>
    | Readonly<{ kind: 'notReady'; reason: string; diagnostic?: string }>
    | undefined
  >();
  const retestable = connectionRetestable(props.connection);
  const retest = React.useCallback(async () => {
    if (!retestable
      || retestAction.execution.status === 'pending'
      || retestAction.execution.status === 'outcomeUnknown') {
      return;
    }
    setVerdict(undefined);
    const settled = await retestAction.execute({
      connectionId: props.connection.connectionId,
    });
    if (settled.status === 'success') {
      const parsed = ConversationConnectionRetestResultV1Schema.safeParse(settled.result);
      setVerdict(parsed.success
        ? (parsed.data.kind === 'ready'
          ? { kind: 'ready' }
          : {
            kind: 'notReady',
            reason: parsed.data.reason,
            ...(parsed.data.diagnostic === undefined ? {} : { diagnostic: parsed.data.diagnostic }),
          })
        : undefined);
    }
    if (settled.status !== 'pending' && settled.status !== 'outcomeUnknown') {
      props.onRefresh();
    }
  }, [
    props.connection.connectionId,
    props.onRefresh,
    retestable,
    retestAction,
  ]);

  const busy = retestAction.execution.status === 'pending';
  return {
    retestable,
    busy,
    outcomeUnknown,
    retest,
    feedback: (
      <>
        {verdict?.kind === 'ready' ? (
          <Banner
            testID="channels-connection-retest-ready"
            tone="secondary"
            title={props.t('plugins.channels.surface.connectionRetestReadyTitle', 'The connection is working')}
            description={props.t(
              'plugins.channels.surface.connectionRetestReadyDescription',
              'Happier can reach the app with this account.',
            )}
          />
        ) : null}
        {verdict?.kind === 'notReady' ? (
          <Banner
            testID="channels-connection-retest-not-ready"
            tone="warning"
            title={props.t('plugins.channels.surface.connectionRetestNotReadyTitle', 'The connection is still not working')}
            description={providerFailureText(verdict, props.t)}
          />
        ) : null}
        {retestAction.execution.status === 'error' ? (
          <Action.Failure
            testID="channels-connection-retest-error"
            title={props.t('plugins.channels.surface.connectionRetestFailedTitle', 'Could not test the connection')}
            execution={retestAction.execution}
            onRetry={props.onRefresh}
            retryLabel={props.t('plugins.channels.surface.refresh', 'Refresh')}
          />
        ) : null}
        {outcomeUnknown ? (
          <Banner
            testID="channels-connection-retest-outcome-unknown"
            tone="warning"
            title={props.t('plugins.channels.surface.connectionRetestUnknownTitle', 'Could not confirm the connection test')}
            description={props.t(
              'plugins.channels.surface.connectionRetestUnknownDescription',
              'The test may already have run. Refresh connection details before trying again.',
            )}
            action={(
              <Action.Refresh
                testID="channels-connection-retest-outcome-unknown-reconcile"
                title={props.t('plugins.channels.surface.refresh', 'Refresh')}
                onRefresh={requestRefresh}
              />
            )}
          />
        ) : null}
      </>
    ),
  };
}

/** Its answer is drawn by the row, on a line of its own, so the buttons beside it stay where they are. */
function ConnectionRetestControls(props: Readonly<{
  retest: ReturnType<typeof useConnectionRetest>;
  /** The connection's one recommended recovery: drawn as the row's primary action. */
  primary: boolean;
  t: Translate;
}>): React.ReactElement | null {
  const { retestable, busy, outcomeUnknown, retest } = props.retest;
  if (!retestable) return null;
  return (
    <Stack testID="channels-connection-retest-controls" gap="small" style={CONNECTION_ACTION_ROW_ITEM_STYLE}>
      <Button
        testID="channels-connection-retest"
        size="small"
        variant={props.primary ? 'primary' : 'secondary'}
        title={props.t('plugins.channels.page.test', 'Test')}
        accessibilityLabel={props.t('plugins.channels.surface.connectionRetest', 'Test connection')}
        busy={busy}
        disabled={busy || outcomeUnknown}
        onPress={retest}
      />
    </Stack>
  );
}

/** Why the app refused to be connected or transferred: the settled Action says it. */
function settledConnectionRefusal(execution: PluginActionExecution, t: Translate): string | undefined {
  if (execution.status !== 'success') return undefined;
  const settled = ConversationConnectionTransferResultV1Schema.safeParse(execution.result);
  return settled.success && settled.data.kind === 'notReady' ? providerFailureText(settled.data, t) : undefined;
}

/**
 * The provider-neutral reason vocabulary the connection test already shares
 * with every other provider failure. It is projected here, never re-derived
 * into a Channels-local health verdict.
 */
function providerFailureText(failure: Readonly<{ reason: string; diagnostic?: string }>, t: Translate): string {
  if (failure.diagnostic !== undefined) return failure.diagnostic;
  switch (failure.reason) {
    case 'credentialInvalid':
      return t(
        'plugins.channels.surface.providerFailureCredentialInvalid',
        'Happier can’t sign in to its account. Sign in again first.',
      );
    case 'permissionMissing':
      return t(
        'plugins.channels.surface.providerFailurePermissionMissing',
        'The provider reports that a required remote permission is unavailable.',
      );
    case 'rateLimited':
      return t(
        'plugins.channels.surface.providerFailureRateLimited',
        'The provider is rate limiting this connection right now.',
      );
    case 'providerConflict':
      return t(
        'plugins.channels.surface.providerFailureProviderConflict',
        'Another integration is already using this conversation on the provider.',
      );
    case 'unsupported':
      return t(
        'plugins.channels.surface.providerFailureUnsupported',
        'The provider no longer supports the way this connection receives messages.',
      );
    case 'invalidConfiguration':
      return t(
        'plugins.channels.surface.providerFailureInvalidConfiguration',
        'The provider reports that its remote configuration is not valid for this connection.',
      );
    default:
      return t(
        'plugins.channels.surface.providerFailureNetwork',
        'The provider could not be reached for this connection.',
      );
  }
}

/**
 * The direct Account page exposes only the retained blocked lifecycle fact and
 * its exact revision. Retrying remains the ingress Action's responsibility:
 * this UI never reconstructs, replays, or dispatches the saved input itself.
 */
/** Whether the read recommends retrying this saved input, with every operand it needs. */
function ingressRetryRecommended(recommendation: ConversationIngressAttentionRow['recommendedRecovery']): boolean {
  return recommendation !== undefined
    && recommendation !== null
    && typeof recommendation.action !== 'string'
    && recommendation.action.localId === CONVERSATION_MANAGEMENT_ACTION_IDS_V1.ingressRetry
    && recommendation.unavailableReason === undefined;
}

/** The conversation a saved input belongs to, named from the page's reads; never an id. */
function ingressAttentionConversationName(
  row: ConversationIngressAttentionRow,
  bindings: readonly ChannelsBinding[] | undefined,
  connections: readonly ChannelsConnection[],
  t: Translate,
): string {
  const bindingId = row.bindingId;
  // Until the binding read settles, a linked conversation is not yet known to be missing.
  if (bindingId !== undefined && bindings === undefined) {
    return t('plugins.channels.surface.bindingEndpointFallback', 'External conversation');
  }
  if (bindingId !== undefined && bindings !== undefined) {
    const binding = bindings.find((candidate) => candidate.bindingId === bindingId);
    return binding === undefined
      ? t('plugins.channels.surface.deliveryResolutionGroupUnlisted', 'A conversation not listed here')
      : bindingEndpointLabel(binding, t);
  }
  const connection = connections.find((candidate) => candidate.connectionId === row.connectionId);
  return connection === undefined
    ? t('plugins.channels.surface.deliveryResolutionGroupConnection', 'Outside linked conversations')
    : connectionLabel(connection);
}

function IngressAttentionControls(props: Readonly<{
  attentionRows: ReturnType<typeof useIngressAttentionRows>;
  recoveryActionsAvailable: boolean;
  /** The page's binding and connection reads, which name the conversation each saved input belongs to; `undefined` while the binding read is pending. */
  bindings: readonly ChannelsBinding[] | undefined;
  connections: readonly ChannelsConnection[];
  t: Translate;
}>): React.ReactElement | null {
  const { attentionRows } = props;
  const retryAction = useExecutePluginAction(
    CONVERSATION_MANAGEMENT_ACTION_IDS_V1.ingressRetry,
  );
  const [activeObligationId, setActiveObligationId] = React.useState<string | undefined>();
  const actionOutcomeUnknown = retryAction.execution.status === 'outcomeUnknown';
  const actionUnavailable = retryAction.execution.status === 'pending' || actionOutcomeUnknown;

  const retry = React.useCallback(async (row: Extract<ConversationIngressAttentionRow, { kind: 'blocked' }>) => {
    if (!props.recoveryActionsAvailable || actionUnavailable) return;
    setActiveObligationId(row.obligationId);
    let outcomeUnknown = false;
    try {
      const settled = await retryAction.execute({
        obligationId: row.obligationId,
        expectedRevision: row.revision,
      });
      outcomeUnknown = settled.status === 'outcomeUnknown';
      if (outcomeUnknown) return;
      if (settled.status !== 'pending') attentionRows.refresh();
    } finally {
      if (!outcomeUnknown) setActiveObligationId(undefined);
    }
  }, [actionUnavailable, attentionRows, props.recoveryActionsAvailable, retryAction.execute]);

  // Same canonical unknown-outcome owner as the delivery-resolution controls:
  // the reread must settle idle, fresh, and error-free before the ambiguity
  // lock clears; failed reads keep the typed recovery surface.
  const requestAttentionReread = useExplicitFreshRereadAfterUnknownOutcome({
    outcomeUnknown: actionOutcomeUnknown,
    resource: attentionRows.resource,
    onRefresh: attentionRows.refresh,
    onReconciled: React.useCallback(() => {
      setActiveObligationId(undefined);
      retryAction.reset();
    }, [retryAction.reset]),
  });

  const rows = attentionRows.rows ?? [];
  const loading = attentionRows.resource.pending !== 'idle';
  const initialLoading = attentionRows.rows === undefined && loading;
  const canLoadMore = attentionRows.nextCursor !== undefined;
  // Healthy is quiet: the section appears only when an incoming message needs the reader.
  const showReadError = attentionRows.resource.error !== undefined && attentionRows.collectionRefusal === undefined;
  if (!initialLoading && rows.length === 0 && !canLoadMore && !showReadError) {
    return null;
  }

  // One section like the rest of the page: each saved outcome is a row whose
  // tone says how bad it is, with Retry on the row that can still be retried.
  return (
    <Stack testID="channels-ingress-attention-controls" gap="small">
      <ItemGroup
        testID="channels-ingress-attention-section"
        title={props.t('plugins.channels.surface.ingressAttentionTitle', 'Incoming messages need attention')}
        description={props.t(
          'plugins.channels.surface.ingressAttentionDescription',
          'These messages arrived but weren’t passed on. You can try again with those that stopped on the way.',
        )}
      >
        {initialLoading ? (
          <Item
            testID="channels-ingress-attention-loading"
            title={props.t('plugins.channels.surface.ingressAttentionLoading', 'Loading blocked inputs')}
            busy
          />
        ) : null}
        {!props.recoveryActionsAvailable && rows.some((row) => row.kind === 'blocked') ? (
          <Item
            testID="channels-ingress-attention-actions-unavailable"
            title={props.t(
              'plugins.channels.surface.ingressAttentionActionsUnavailable',
              'Connect the selected machine to retry these saved inputs.',
            )}
          />
        ) : null}
        {rows.map((row) => {
          const rowId = ingressAttentionRowId(row);
          const busy = row.kind === 'blocked'
            && retryAction.execution.status === 'pending'
            && activeObligationId === row.obligationId;
          const happened = row.kind === 'terminal'
              ? ingressTerminalAttentionLabel(row, props.t)
              : `${props.t(
                'plugins.channels.surface.ingressAttentionAttemptCountPrefix',
                'Retry stopped after',
              )} ${row.attemptCount} ${props.t(
                row.attemptCount === 1
                  ? 'plugins.channels.surface.ingressAttentionAttemptCountSingular'
                  : 'plugins.channels.surface.ingressAttentionAttemptCountPlural',
                row.attemptCount === 1 ? 'attempt' : 'attempts',
              )}`;
          // The same anatomy as the delivery decisions: the row names the conversation, says what
          // happened beneath it, and the time sits in the meta column. Retry appears only where the
          // read recommends it.
          const conversation = ingressAttentionConversationName(row, props.bindings, props.connections, props.t);
          const retryRecommended = row.kind === 'blocked'
            && props.recoveryActionsAvailable
            && ingressRetryRecommended(row.recommendedRecovery);
          return (
            <Item
              key={rowId}
              testID={`channels-ingress-attention-${rowId}`}
              title={conversation}
              subtitle={happened}
              detail={formatEventTime(row.updatedAt, props.t)}
              {...(row.kind === 'blocked' && retryRecommended ? {
                accessoryOutsidePressable: true,
                accessory: (
                  <Button
                    testID={`channels-ingress-attention-retry-${row.obligationId}`}
                    variant="secondary"
                    title={busy
                      ? props.t('plugins.channels.surface.ingressAttentionRetrying', 'Retrying saved input…')
                      : props.t('plugins.channels.surface.ingressAttentionRetry', 'Retry saved input')}
                    accessibilityLabel={`${props.t('plugins.channels.surface.ingressAttentionRetry', 'Retry saved input')} (${conversation})`}
                    busy={busy}
                    disabled={actionUnavailable}
                    onPress={() => retry(row)}
                  />
                ),
              } : {})}
            />
          );
        })}
        {canLoadMore ? (
          <Item
            testID="channels-ingress-attention-load-more"
            title={props.t('plugins.channels.surface.ingressAttentionLoadMore', 'Show more blocked inputs')}
            busy={loading}
            disabled={loading || actionUnavailable}
            onPress={attentionRows.loadMore}
          />
        ) : null}
      </ItemGroup>

      {showReadError ? (
        <Banner
          testID="channels-ingress-attention-read-error"
          tone="warning"
          title={props.t('plugins.channels.surface.ingressAttentionReadFailedTitle', 'Couldn’t read these messages')}
          description={props.t(
            'plugins.channels.surface.ingressAttentionReadFailedDescription',
            'Refresh to try again.',
          )}
          action={(
            <Action.Refresh
              testID="channels-ingress-attention-read-retry"
              title={props.t('plugins.channels.surface.refresh', 'Refresh')}
              onRefresh={requestAttentionReread}
            />
          )}
        />
      ) : null}

      {retryAction.execution.status === 'error' ? (
        <Banner
          testID="channels-ingress-attention-error"
          tone="warning"
          title={props.t('plugins.channels.surface.ingressAttentionRetryFailedTitle', 'Could not retry the saved input')}
          description={props.t(
            'plugins.channels.surface.ingressAttentionRetryFailedDescription',
            'The blocked input may have changed. Refresh before trying again.',
          )}
          action={(
            <Action.Refresh
              testID="channels-ingress-attention-error-refresh"
              title={props.t('plugins.channels.surface.refresh', 'Refresh')}
              onRefresh={requestAttentionReread}
            />
          )}
        />
      ) : null}

      {actionOutcomeUnknown ? (
        <Banner
          testID="channels-ingress-attention-outcome-unknown"
          tone="warning"
          title={props.t(
            'plugins.channels.surface.ingressAttentionRetryUnknownTitle',
            'Could not confirm the saved input retry',
          )}
          description={props.t(
            'plugins.channels.surface.ingressAttentionRetryUnknownDescription',
            'The retry may already be scheduled. Refresh blocked input details before trying again.',
          )}
          action={(
            <Action.Refresh
              testID="channels-ingress-attention-outcome-unknown-reconcile"
              title={props.t('plugins.channels.surface.refresh', 'Refresh')}
              onRefresh={requestAttentionReread}
            />
          )}
        />
      ) : null}
    </Stack>
  );
}

type DeliveryDecisionState = ConversationOutwardDeliveryResolutionRow['state'];

const DELIVERY_DECISION_ORDER: readonly DeliveryDecisionState[] = ['outcomeUnknown', 'partial', 'archiveRecoverable'];

type DeliveryDecisionGroup = Readonly<{
  /** The conversation's binding, or `undefined` for deliveries the connection sent outside any linked conversation. */
  bindingId: string | undefined;
  title: string;
  rows: readonly ConversationOutwardDeliveryResolutionRow[];
}>;

/**
 * A connection's undecided deliveries, one group per conversation they belong to, named from the
 * binding reads the page already holds. Deliveries the connection sent outside any linked
 * conversation form one connection-level group last. Inside a group the reader takes unknown
 * outcomes, partial sends, then archived destinations, keeping the owner's read order per decision.
 */
function deliveryDecisionGroups(
  rows: readonly ConversationOutwardDeliveryResolutionRow[],
  bindings: readonly ChannelsBinding[],
  t: Translate,
): readonly DeliveryDecisionGroup[] {
  const bindingById = new Map(bindings.map((binding) => [binding.bindingId, binding]));
  const rowsByBinding = new Map<string | undefined, ConversationOutwardDeliveryResolutionRow[]>();
  for (const row of rows) {
    const bucket = rowsByBinding.get(row.bindingId);
    if (bucket === undefined) rowsByBinding.set(row.bindingId, [row]);
    else bucket.push(row);
  }
  const groupTitle = (bindingId: string | undefined): string => {
    if (bindingId === undefined) {
      return t('plugins.channels.surface.deliveryResolutionGroupConnection', 'Outside linked conversations');
    }
    const binding = bindingById.get(bindingId);
    return binding === undefined
      ? t('plugins.channels.surface.deliveryResolutionGroupUnlisted', 'A conversation not listed here')
      : bindingEndpointLabel(binding, t);
  };
  const groups = [...rowsByBinding.entries()].map(([bindingId, groupRows]) => ({
    bindingId,
    title: groupTitle(bindingId),
    rows: DELIVERY_DECISION_ORDER.flatMap((state) => groupRows.filter((row) => row.state === state)),
  }));
  return groups.sort((left, right) => {
    if (left.bindingId === undefined || right.bindingId === undefined) {
      return left.bindingId === right.bindingId ? 0 : left.bindingId === undefined ? 1 : -1;
    }
    return left.title.localeCompare(right.title) || left.bindingId.localeCompare(right.bindingId);
  });
}

/** What a conversation's deliveries need, counted per decision: "2 deliveries with an unknown outcome · 1 delivery partly sent". */
function deliveryDecisionGroupSummary(rows: readonly ConversationOutwardDeliveryResolutionRow[], t: Translate): string {
  return DELIVERY_DECISION_ORDER.flatMap((state) => {
    const count = rows.filter((row) => row.state === state).length;
    return count === 0 ? [] : [deliveryDecisionCountLabel(state, count, t)];
  }).join(' · ');
}

function deliveryDecisionCountLabel(state: DeliveryDecisionState, count: number, t: Translate): string {
  if (state === 'archiveRecoverable') {
    return count === 1
      ? t('plugins.channels.surface.deliveryResolutionGroupArchivedOne', '1 delivery to an archived destination')
      : t('plugins.channels.surface.deliveryResolutionGroupArchived', '{count} deliveries to archived destinations', { count });
  }
  if (state === 'partial') {
    return count === 1
      ? t('plugins.channels.surface.deliveryResolutionGroupPartialOne', '1 delivery partly sent')
      : t('plugins.channels.surface.deliveryResolutionGroupPartial', '{count} deliveries partly sent', { count });
  }
  return count === 1
    ? t('plugins.channels.surface.deliveryResolutionGroupUnknownOne', '1 delivery with an unknown outcome')
    : t('plugins.channels.surface.deliveryResolutionGroupUnknown', '{count} deliveries with an unknown outcome', { count });
}

/** The decision's cause and what each choice does, said where the choice is made. */
function deliveryDecisionExplanation(state: DeliveryDecisionState, t: Translate): string {
  if (state === 'archiveRecoverable') {
    return t(
      'plugins.channels.surface.deliveryResolutionArchivedExplanation',
      'The destination is archived, so this delivery was not sent. Unarchive it or choose another destination for future replies.',
    );
  }
  return state === 'partial'
    ? t(
      'plugins.channels.surface.deliveryResolutionPartialExplanation',
      'Some parts reached the conversation before one failed. Accept keeps what arrived; discard records that the rest won’t be sent. Nothing is sent again either way.',
    )
    : t(
      'plugins.channels.surface.deliveryResolutionUnknownExplanation',
      'Happier lost the answer while sending, so this may have arrived. Accept it if it did, discard it if it didn’t. Nothing is sent again either way.',
    );
}

function deliveryDecisionStateLabel(state: DeliveryDecisionState, t: Translate): string {
  if (state === 'archiveRecoverable') {
    return t('plugins.channels.surface.deliveryResolutionArchived', 'Not sent: the destination is archived');
  }
  return state === 'partial'
    ? t('plugins.channels.surface.deliveryResolutionPartial', 'Partly sent')
    : t('plugins.channels.surface.deliveryResolutionOutcomeUnknown', 'Outcome unknown');
}

/**
 * This present-user surface intentionally offers only the two terminal
 * decisions the custody owner supports. It never reopens or resends the
 * retained delivery from the management client.
 */
function ConnectionDeliveryResolutionControls(props: Readonly<{
  connection: ChannelsConnection;
  /** The page's binding reads, which name each delivery's conversation. */
  bindings: readonly ChannelsBinding[];
  signal: AbortSignal;
  resolveOperation?: DeliveryResolveOperation;
  onRefresh: () => void;
  t: Translate;
}>): React.ReactElement | null {
  const dataClient = usePluginUiDataClient();
  const collection = React.useMemo(
    () => dataClient.collection(CHANNEL_DELIVERIES_COLLECTION),
    [dataClient],
  );
  const deliveryRows = useDeliveryResolutionRows({
    collection,
    connectionId: props.connection.connectionId,
    signal: props.signal,
  });
  const resolveAction = useExecutePluginAction(
    CONVERSATION_MANAGEMENT_ACTION_IDS_V1.deliveryResolve,
  );
  const action = props.resolveOperation ?? resolveAction;
  const [activeCustodyId, setActiveCustodyId] = React.useState<string | undefined>();
  // A started conversation whose send result was lost has no thread identity
  // yet: accepting it needs the thread the person confirmed was created.
  const [createdThreadIds, setCreatedThreadIds] = React.useState<Readonly<Record<string, string>>>({});
  const hasAmbiguousDelivery = connectionDeliveryAmbiguous(props.connection);
  const actionOutcomeUnknown = action.execution.status === 'outcomeUnknown';
  const actionUnavailable = action.execution.status === 'pending' || actionOutcomeUnknown;

  const resolve = React.useCallback(async (
    row: ConversationOutwardDeliveryResolutionRow,
    resolution: ConversationDeliveryResolutionDecision,
  ) => {
    if (actionUnavailable) return;
    setActiveCustodyId(row.custodyId);
    let outcomeUnknown = false;
    try {
      const createdThreadId = createdThreadIds[row.custodyId]?.trim() ?? '';
      const settled = await action.execute({
        custodyId: row.custodyId,
        expectedRevision: row.revision,
        resolution,
        ...(resolution === 'accepted' && row.createdThreadEndpointRequired !== undefined && createdThreadId !== ''
          ? {
            endpoint: {
              kind: 'thread' as const,
              audience: 'direct' as const,
              id: createdThreadId,
              parentId: row.createdThreadEndpointRequired.parentId,
            },
          }
          : {}),
      });
      outcomeUnknown = settled.status === 'outcomeUnknown';
      if (outcomeUnknown) {
        return;
      }
      if (settled.status !== 'pending') {
        deliveryRows.refresh();
        props.onRefresh();
      }
    } finally {
      if (!outcomeUnknown) setActiveCustodyId(undefined);
    }
  }, [action.execute, actionUnavailable, createdThreadIds, deliveryRows, props.onRefresh]);

  const reconcileDeliveryRows = React.useCallback(() => {
    deliveryRows.refresh();
    props.onRefresh();
  }, [deliveryRows, props.onRefresh]);
  // The canonical unknown-outcome owner owns the reread discipline: the
  // ambiguous decision stays locked until an explicit fresh delivery reread
  // settles idle, fresh, and error-free. A failed or offline reread never
  // reconciles - the uncertainty banner and its typed retry remain.
  const requestDeliveryReread = useExplicitFreshRereadAfterUnknownOutcome({
    outcomeUnknown: actionOutcomeUnknown,
    resource: deliveryRows.resource,
    onRefresh: reconcileDeliveryRows,
    onReconciled: React.useCallback(() => {
      setActiveCustodyId(undefined);
      action.reset();
    }, [action.reset]),
  });

  if (!hasAmbiguousDelivery) return null;

  const rows = deliveryRows.rows ?? [];
  const singleDecisionKind = rows.length > 0 && new Set(rows.map((row) => row.state)).size === 1;
  const loading = deliveryRows.resource.pending !== 'idle';
  const initialLoading = deliveryRows.rows === undefined && loading;
  const canLoadMore = deliveryRows.nextCursor !== undefined;
  const unknownOutcomeDescription = props.t(
    'plugins.channels.surface.deliveryResolutionUnknownDescription',
    'The decision may already be saved. Refresh delivery details before making another choice.',
  );
  // The privacy-safe projection carries no content: a delivery's decision is named by when it was
  // queued, which is also what tells two rows' identical buttons apart.
  const deliveryRowName = (row: ConversationOutwardDeliveryResolutionRow): string =>
    props.t('plugins.channels.surface.deliveryResolutionRowName', 'Delivery sent {time}', {
      time: formatEventTime(row.createdAt, props.t),
    });
  return (
    <Stack testID="channels-delivery-resolution-controls" gap="small">
      <Heading
        level={3}
        value={props.t('plugins.channels.surface.deliveryResolutionTitle', 'Resolve delivery outcome')}
      />
      {singleDecisionKind ? null : (
        <Text
          value={props.t(
            'plugins.channels.surface.deliveryResolutionDescription',
            'Review each delivery that may already have had an external effect. Happier will not send it again automatically.',
          )}
        />
      )}

      {initialLoading ? (
        <Status
          testID="channels-delivery-resolution-loading"
          tone="neutral"
          label={props.t('plugins.channels.surface.deliveryResolutionLoading', 'Loading delivery details')}
          pulsing
        />
      ) : null}

      {deliveryRows.resource.error !== undefined ? (
        <Banner
          testID="channels-delivery-resolution-read-error"
          tone="warning"
          title={props.t('plugins.channels.surface.deliveryResolutionReadFailedTitle', 'Could not read delivery details')}
          description={props.t(
            'plugins.channels.surface.deliveryResolutionReadFailedDescription',
            'Refresh to see the current delivery decisions.',
          )}
          action={(
            <Action.Refresh
              testID="channels-delivery-resolution-read-retry"
              title={props.t('plugins.channels.surface.refresh', 'Refresh')}
              onRefresh={requestDeliveryReread}
            />
          )}
        />
      ) : null}

      {/* When every delivery needs the same decision, its count and what each choice does are said
          once here; the rows below then only name where and when each delivery went. */}
      {singleDecisionKind ? (
        <Stack gap="xsmall">
          <Text value={deliveryDecisionGroupSummary(rows, props.t)} />
          <Text tone="secondary" value={deliveryDecisionExplanation(rows[0]!.state, props.t)} />
        </Stack>
      ) : null}
      {(() => {
        // One list: each row names its conversation and when the delivery was sent, conversations in
        // name order with the connection-level deliveries last.
        const groups = deliveryDecisionGroups(rows, props.bindings, props.t);
        const renderRow = (
          row: ConversationOutwardDeliveryResolutionRow,
          index: number,
          conversation: string,
          mixed: boolean,
        ): React.ReactElement => {
          const busy = action.execution.status === 'pending' && activeCustodyId === row.custodyId;
          // The canonical recommendation names the decision and the exact revision it applies to;
          // a delivery without one has no decision to offer.
          const recommendation = row.recommendedRecovery ?? undefined;
          const accepted = row.acceptedPartCount === 0
            ? props.t('plugins.channels.surface.deliveryResolutionAcceptedNone', 'None confirmed')
            : row.acceptedPartCount === 1
              ? props.t('plugins.channels.surface.deliveryResolutionAcceptedOne', '1 part')
              : props.t('plugins.channels.surface.deliveryResolutionAcceptedCount', '{count} parts', { count: row.acceptedPartCount });
          const acceptedFact = `${props.t('plugins.channels.surface.deliveryResolutionAccepted', 'Already accepted')}: ${accepted}`;
          const sentAt = props.t('plugins.channels.surface.deliveryResolutionSentAt', 'Sent {time}', {
            time: formatEventTime(row.createdAt, props.t),
          });
          const facts = [
            sentAt,
            ...(mixed ? [deliveryDecisionStateLabel(row.state, props.t)] : []),
            ...(row.state === 'archiveRecoverable' || row.acceptedPartCount === 0 ? [] : [acceptedFact]),
            ...(row.failedChunk === undefined ? [] : [
              `${props.t('plugins.channels.surface.deliveryResolutionFailedPart', 'Failed part')}: ${props.t(
                'plugins.channels.surface.deliveryResolutionPartNumber', 'Part {number}', { number: row.failedChunk + 1 },
              )}`,
            ]),
          ].join(' · ');
          return (
            <CountedDisclosureItem
              key={row.custodyId}
              testID={`channels-delivery-resolution-${row.custodyId}`}
              title={conversation}
              subtitle={facts}
              showDivider={index > 0}
            >
              <Stack gap="small">
                {singleDecisionKind ? null : (
                  <Text tone="secondary" value={deliveryDecisionExplanation(row.state, props.t)} />
                )}
                {row.state === 'archiveRecoverable' || row.acceptedPartCount > 0 ? null : (
                  <Text tone="secondary" value={acceptedFact} />
                )}
                {recommendation === undefined || row.state === 'archiveRecoverable' ? null : (
                  <Stack gap="small">
                    {row.createdThreadEndpointRequired === undefined ? null : (
                      <Text
                        tone="secondary"
                        value={props.t(
                          'plugins.channels.surface.deliveryResolutionThreadIdDescription',
                          'This started a new conversation. If it arrived, enter the ID of the thread it created so replies reach the session. Without it, only Discard is possible.',
                        )}
                      />
                    )}
                    {row.createdThreadEndpointRequired === undefined ? null : (
                      <Form.TextField
                        testID={`channels-delivery-resolution-thread-${row.custodyId}`}
                        label={props.t('plugins.channels.surface.deliveryResolutionThreadId', 'Started thread ID')}
                        placeholder={props.t('plugins.channels.surface.deliveryResolutionThreadIdPlaceholder', 'For email, the sent message’s Message-ID')}
                        value={createdThreadIds[row.custodyId] ?? ''}
                        autoCapitalize="none"
                        autoCorrect={false}
                        disabled={actionUnavailable}
                        onChange={(value) => setCreatedThreadIds((current) => ({ ...current, [row.custodyId]: value }))}
                      />
                    )}
                    <Row gap="small" wrap>
                      <Button
                        testID={`channels-delivery-resolution-accept-${row.custodyId}`}
                        title={busy
                          ? props.t('plugins.channels.surface.deliveryResolutionAccepting', 'Accepting…')
                          : props.t('plugins.channels.surface.deliveryResolutionAccept', 'Accept as sent')}
                        accessibilityLabel={`${props.t(
                          'plugins.channels.surface.deliveryResolutionAccept',
                          'Accept as sent',
                        )} (${deliveryRowName(row)})`}
                        busy={busy}
                        disabled={actionUnavailable
                          || (row.createdThreadEndpointRequired !== undefined
                            && (createdThreadIds[row.custodyId]?.trim() ?? '') === '')}
                        onPress={() => resolve(row, 'accepted')}
                      />
                      <Button
                        testID={`channels-delivery-resolution-discard-${row.custodyId}`}
                        title={busy
                          ? props.t('plugins.channels.surface.deliveryResolutionDiscarding', 'Discarding…')
                          : props.t('plugins.channels.surface.deliveryResolutionDiscard', 'Discard delivery')}
                        variant="secondary"
                        accessibilityLabel={`${props.t(
                          'plugins.channels.surface.deliveryResolutionDiscard',
                          'Discard delivery',
                        )} (${deliveryRowName(row)})`}
                        busy={busy}
                        disabled={actionUnavailable}
                        onPress={() => resolve(row, 'discarded')}
                      />
                    </Row>
                  </Stack>
                )}
              </Stack>
            </CountedDisclosureItem>
          );
        };
        // Every row sits in the one list, so resolving a sibling never moves an open row elsewhere.
        const ordered = groups.flatMap((group) => group.rows.map((row) => ({ row, title: group.title })));
        return ordered.length === 0 ? null : (
          <ItemGroup testID="channels-delivery-resolution-list">
            {ordered.map(({ row, title }, index) => renderRow(row, index, title, !singleDecisionKind))}
          </ItemGroup>
        );
      })()}

      {!initialLoading && rows.length === 0 && !canLoadMore && deliveryRows.resource.error === undefined ? (
        <Status
          testID="channels-delivery-resolution-empty"
          tone="secondary"
          label={props.t(
            'plugins.channels.surface.deliveryResolutionEmpty',
            'No unresolved delivery decisions are currently available.',
          )}
        />
      ) : null}

      {canLoadMore ? (
        <Button
          testID="channels-delivery-resolution-load-more"
          title={props.t(
            'plugins.channels.surface.deliveryResolutionLoadMore',
            'Show more delivery decisions',
          )}
          variant="secondary"
          busy={loading}
          disabled={loading || actionUnavailable}
          onPress={deliveryRows.loadMore}
        />
      ) : null}

      {action.execution.status === 'error' ? (
        <Banner
          testID="channels-delivery-resolution-error"
          tone="danger"
          title={props.t('plugins.channels.surface.deliveryResolutionFailedTitle', 'Could not record the delivery decision')}
          description={props.t(
            'plugins.channels.surface.deliveryResolutionFailedDescription',
            'Refresh delivery details before trying again.',
          )}
          action={(
            <Action.Refresh
              testID="channels-delivery-resolution-error-refresh"
              title={props.t('plugins.channels.surface.refresh', 'Refresh')}
              onRefresh={requestDeliveryReread}
            />
          )}
        />
      ) : null}

      {actionOutcomeUnknown ? (
        <Banner
          testID="channels-delivery-resolution-outcome-unknown"
          tone="warning"
          title={props.t(
            'plugins.channels.surface.deliveryResolutionUnknownTitle',
            'Could not confirm the delivery decision',
          )}
          description={unknownOutcomeDescription}
          action={(
            <Action.Refresh
              testID="channels-delivery-resolution-outcome-unknown-reconcile"
              title={props.t('plugins.channels.surface.refresh', 'Refresh')}
              onRefresh={requestDeliveryReread}
            />
          )}
        />
      ) : null}
    </Stack>
  );
}

/** One way to connect a provider: with this Home's own app where it runs one, or with an app the person made. */
type ProviderSetupChoice = Readonly<{
  operation: ProviderSetupOperation;
  app: 'home' | 'own' | 'only';
  /** The Home's app is approved for one place, which the person names first. */
  forPlace?: boolean;
}>;

function providerSetupChoices(
  operations: readonly ProviderSetupOperation[],
  homeApps: Pick<PluginUiHomeChannelApps, 'pluginIds' | 'placePluginIds'>,
): readonly ProviderSetupChoice[] {
  return operations.flatMap((operation): readonly ProviderSetupChoice[] => (
    homeApps.pluginIds.includes(operation.contributor.pluginId)
      ? [{ operation, app: 'home', forPlace: homeApps.placePluginIds.includes(operation.contributor.pluginId) }, { operation, app: 'own' }]
      : [{ operation, app: 'only' }]
  ));
}

function providerSetupChoiceKey(choice: ProviderSetupChoice): string {
  return `${pluginUiTargetedContributionOperationKey(choice.operation)}${choice.app === 'home' ? ':home' : ''}`;
}

function useProviderSetupChoicePresentation(t: Translate) {
  const resolveName = useConversationProviderDisplayNameResolver();
  const resolveDescription = useConversationProviderDescriptionResolver(t);
  return (choice: ProviderSetupChoice) => {
    const { pluginId, contributionId } = choice.operation.contributor;
    const provider = resolveName(pluginId) ?? t('plugins.channels.surface.providerFallback', 'Integration provider');
    return {
      title: choice.app === 'own' ? t('plugins.channels.surface.ownAppTitle', '{provider}, your own app', { provider }) : provider,
      description: choice.app === 'home'
        ? choice.forPlace
          ? t('plugins.channels.surface.homeAppPlaceDescription', 'Use this Home’s bot in one channel or in direct messages. It can wake a sleeping cloud computer; your own app can’t.')
          : t('plugins.channels.surface.homeAppDescription', 'Approve this Home’s app in your workspace. It can wake a sleeping cloud computer; your own app can’t.')
        : resolveDescription(pluginId),
      testIdSuffix: `${pluginId}-${contributionId}${choice.app === 'home' ? '-home' : ''}`,
    };
  };
}

function ProviderSetupButton(props: Readonly<{
  choice: ProviderSetupChoice;
  busy: boolean;
  disabled: boolean;
  /** The whole app waits, not only its button. */
  waiting?: boolean;
  onPress: (choice: ProviderSetupChoice) => Promise<void>;
  /** Handed down by the section, which rules every row but its last. */
  showDivider?: boolean;
  t: Translate;
}>): React.ReactElement {
  const { title: providerDisplayName, description, testIdSuffix } = useProviderSetupChoicePresentation(props.t)(props.choice);
  // An app not connected yet: its mark, name and what it needs first, with Connect at the row's end.
  return (
    <Item
      showDivider={props.showDivider}
      disabled={props.waiting === true}
      title={providerDisplayName}
      {...(description === undefined ? {} : { subtitle: description })}
      rowRole="catalogRow"
      icon={(
        <BrandMark
          pluginId={props.choice.operation.contributor.pluginId}
          pixelSize={HAPPIER_COLLECTION_LIST_METRICS.catalogRow.identityMarkPx}
          externallyLabelled
          testID={`channels-provider-setup-brand-${testIdSuffix}`}
        />
      )}
      accessoryOutsidePressable
      accessory={(
        <Button
          testID={`channels-provider-setup-${testIdSuffix}`}
          variant="secondary"
          size="small"
          title={props.t('plugins.channels.surface.providerConnect', 'Connect')}
          accessibilityLabel={`${props.t('plugins.channels.surface.providerConnect', 'Connect')} ${providerDisplayName}`}
          busy={props.busy}
          disabled={props.disabled}
          onPress={() => props.onPress(props.choice)}
        />
      )}
    />
  );
}

/**
 * "Connect an app" while its Machine can't be reached: the same section in the same place, saying what connecting
 * waits for, with the apps the Machine last offered.
 */
function ConnectAppWaiting(props: Readonly<{
  connections: readonly ChannelsConnection[];
  t: Translate;
}>): React.ReactElement {
  const { t } = props;
  const { targetedContributions } = useSurfaceContext();
  const homeApps = useHomeChannelApps();
  const machineName = useWaitingMachine('page')?.machineName;
  const connected = new Set(props.connections.map((connection) => connection.providerPluginId));
  const choices = providerSetupChoices(
    currentProviderSetupOperations(targetedContributions, targetedContributions?.target.pluginId ?? ''),
    homeApps,
  ).filter((choice) => !connected.has(choice.operation.contributor.pluginId));
  return (
    <ItemGroup
      testID="channels-provider-setup-waiting"
      surface="none"
      title={t('plugins.channels.surface.providerSetupTitle', 'Connect an app')}
      description={machineName === undefined
        ? t('plugins.channels.page.connectBotUnavailable', 'This isn’t available right now.')
        : t('plugins.channels.surface.providerSetupWaiting', 'Connecting waits until {machine} is back.', { machine: machineName })}
    >
      {choices.map((choice) => (
        <ProviderSetupButton key={providerSetupChoiceKey(choice)} choice={choice} busy={false} disabled waiting
          onPress={async () => {}} t={t} />
      ))}
    </ItemGroup>
  );
}

/**
 * The Connect sheet's app step: every installed provider as a choice row, the chosen one continuing into that
 * provider's own setup form (the host's Connect sheet). The header "+" and "Add…" open it.
 */
function ConnectAppSheet(props: Readonly<{
  open: boolean;
  choices: readonly ProviderSetupChoice[];
  onOpenChange: (open: boolean) => void;
  onContinue: (choice: ProviderSetupChoice) => Promise<void>;
  t: Translate;
}>): React.ReactElement {
  const theme = usePluginTheme();
  const present = useProviderSetupChoicePresentation(props.t);
  const [chosenKey, setChosenKey] = React.useState<string | null>(null);
  const keyOf = providerSetupChoiceKey;
  const chosen = props.choices.find((choice) => keyOf(choice) === chosenKey) ?? props.choices[0];
  const options = props.choices.map((choice) => {
    const { title, description, testIdSuffix } = present(choice);
    return {
      id: keyOf(choice),
      title,
      ...(description === undefined ? {} : { description }),
      leading: <BrandMark pluginId={choice.operation.contributor.pluginId} size="small" externallyLabelled />,
      testID: `channels-connect-app-${testIdSuffix}`,
    };
  });
  return (
    <FlowSheet
      testID="channels-connect-app-sheet"
      open={props.open}
      onOpenChange={props.onOpenChange}
      title={props.t('plugins.channels.surface.connectAppSheetTitle', 'Connect a channel')}
      subtitle={props.t('plugins.channels.surface.connectAppSheetSubtitle', 'Pick where people should reach your sessions.')}
      footer={(
        <ModalCardFooterActions
          cancel={{ onPress: () => props.onOpenChange(false), testID: 'channels-connect-app-cancel' }}
          cancelLabel={props.t('plugins.channels.surface.cancel', 'Cancel')}
        >
          <Button
            testID="channels-connect-app-continue"
            title={props.t('plugins.channels.surface.connectAppContinue', 'Continue')}
            disabled={chosen === undefined}
            onPress={async () => {
              if (chosen === undefined) return;
              props.onOpenChange(false);
              await props.onContinue(chosen);
            }}
          />
        </ModalCardFooterActions>
      )}
    >
      <HappierRadioChoiceList
        options={options}
        value={chosen === undefined ? null : keyOf(chosen)}
        onChange={setChosenKey}
        accessibilityLabel={props.t('plugins.channels.surface.connectAppSheetTitle', 'Connect a channel')}
        theme={theme}
        presentation="rows"
      />
    </FlowSheet>
  );
}

/** This provider enters the webhook address on its own side by itself; the person has nothing to copy. */
function providerRegistersOwnWebhook(
  targetedContributions: SurfaceContext['targetedContributions'],
  targetPluginId: string,
  setup: ProviderSetupOperation | undefined,
): boolean {
  return setup !== undefined && currentProviderOperationsForRole(
    targetedContributions, targetPluginId, 'webhookRegistration', undefined, setup,
  ).length > 0;
}

/**
 * The public Channels intent retains the exact host-issued provider selection
 * carrier, just like prepare. The core resolves the current remediation role
 * and the host reconstructs its selected Connected Account input.
 */
function ProviderSetupRemediationExecution(props: Readonly<{
  selection: SelectedProviderSetupRemediationActionInput;
  signal: AbortSignal;
  onSettled: (settled: PluginActionExecution) => Promise<void>;
}>): React.ReactElement | null {
  const action = useExecutePluginAction(CONVERSATION_MANAGEMENT_ACTION_IDS_V1.connectionSetupRemediate);
  const startedRef = React.useRef(false);

  React.useEffect(() => {
    if (startedRef.current || props.signal.aborted) return;
    startedRef.current = true;
    const { result } = props.selection;
    void action.execute({
      providerSelection: result.selection,
      providerRemediationInput: result.input,
      credentialRef: result.connectedAccount.kind === 'selected' ? result.connectedAccount.ref : null,
    }, { signal: props.signal, selectedActionInput: props.selection }).then((settled) => {
      void props.onSettled(settled);
    });
  }, [action.execute, props.onSettled, props.selection, props.signal]);

  return null;
}

function ProviderSetupPicker(props: Readonly<{
  signal: AbortSignal;
  targetPluginId: string;
  resource: ResourcePresentation;
  onRefresh: () => void;
  onConnectionCreated: (connectionId: string, outcome: 'created' | 'rejoined') => void;
  /** Providers that already have a connection: "Connect an app" offers them once, as another connection. */
  connectedProviderPluginIds?: ReadonlySet<string>;
  /** The Connect sheet's app step, opened by the Connections header "+" or "Add…". */
  connectSheet?: Readonly<{ open: boolean; onOpenChange: (open: boolean) => void }>;
  /** Said above the apps while one is being chosen; the review takes its place too. */
  introduction?: React.ReactNode;
  t: Translate;
}>): React.ReactElement | null {
  const hostApi = usePluginHostApi();
  const surface = useSurfaceContext();
  const { locale } = surface;
  const homeApps = useHomeChannelApps();
  const { pluginSettingsLink } = useChannelsPageNavigation();
  const { webhookFirstPluginIds } = homeApps;
  const resolveProviderDisplayName = useConversationProviderDisplayNameResolver();
  const prepareAction = useExecutePluginAction(CONVERSATION_MANAGEMENT_ACTION_IDS_V1.connectionPrepare);
  const createAction = useExecutePluginAction(CONVERSATION_MANAGEMENT_ACTION_IDS_V1.connectionCreate);
  // The incumbent generic present-user endpoint Action. The surface only
  // relays core-minted facts to it; the core re-proves correspondence itself
  // in the continuation, so no UI-asserted endpoint fact is ever authority.
  const ensureEndpointAction = useExecutePluginAction('plugin.webhook.endpoint.ensure');
  const [selectionPending, setSelectionPending] = React.useState(false);
  const [remediationSelectionPending, setRemediationSelectionPending] = React.useState(false);
  const [activeOperationKey, setActiveOperationKey] = React.useState<string | undefined>();
  const [feedback, setFeedback] = React.useState<ProviderSetupFeedback | undefined>();
  const [preparedConnection, setPreparedConnection] = React.useState<PreparedConnectionSetup | undefined>();
  const [providerSetupDraft, setProviderSetupDraft] = React.useState<ProviderSetupFormDraft | undefined>();
  const [endpointContinuation, setEndpointContinuation] = React.useState<
    ConnectionEndpointContinuation | undefined
  >();
  // Public endpoint facts are retained only for this mounted setup surface.
  // The one-time secret never enters a persisted connection, resource, or
  // history projection and disappears when this setup journey is discarded.
  const [endpointSetupRequired, setEndpointSetupRequired] = React.useState<
    EndpointSetupPresentation | undefined
  >();
  const [endpointEnsurePending, setEndpointEnsurePending] = React.useState(false);
  const [remediationSetupOperation, setRemediationSetupOperation] = React.useState<
    ProviderSetupOperation | undefined
  >();
  const [remediationSelection, setRemediationSelection] = React.useState<
    SelectedProviderSetupRemediationActionInput | undefined
  >();
  const selectionPendingRef = React.useRef(false);
  const remediationSelectionPendingRef = React.useRef(false);
  /**
   * The selected settlement is an in-memory host-issued fact. It is never
   * copied into the persisted prepare/create Action inputs or React state.
   */
  const selectedProviderSetupActionInputRef = React.useRef<SelectedProviderSetupActionInput | undefined>(undefined);
  const selectedProviderSetupLifetimeRef = React.useRef<AbortController | undefined>(undefined);
  /** The approval of this Home's app the selected setup continues, used once by the connection it creates. */
  const homeAppRef = React.useRef<AddedHomeChannelApp | undefined>(undefined);
  const retireSelectedProviderSetup = React.useCallback(() => {
    selectedProviderSetupLifetimeRef.current?.abort();
    selectedProviderSetupLifetimeRef.current = undefined;
    selectedProviderSetupActionInputRef.current = undefined;
  }, []);
  const mountedRef = React.useRef(true);
  const operations = React.useMemo(
    () => currentProviderSetupOperations(surface.targetedContributions, props.targetPluginId),
    [props.targetPluginId, surface.targetedContributions],
  );
  const remediationOperations = React.useMemo(
    () => remediationSetupOperation === undefined
      ? []
      : currentProviderSetupRemediationOperations(
          surface.targetedContributions,
          props.targetPluginId,
          remediationSetupOperation,
        ),
    [props.targetPluginId, remediationSetupOperation, surface.targetedContributions],
  );
  const remediationOperation = remediationOperations.length === 1 ? remediationOperations[0] : undefined;
  const registersOwnWebhook = (operationKey: string): boolean => providerRegistersOwnWebhook(
    surface.targetedContributions, props.targetPluginId,
    operations.find((candidate) => pluginUiTargetedContributionOperationKey(candidate) === operationKey),
  );
  const supportsActionInputSelection = hostApi.version().methods.includes('selectActionInput');
  const prepareOutcomeUnknown = prepareAction.execution.status === 'outcomeUnknown';
  const createOutcomeUnknown = createAction.execution.status === 'outcomeUnknown';
  const actionUnavailable = selectionPending
    || remediationSelectionPending
    || remediationSelection !== undefined
    || prepareAction.execution.status === 'pending'
    || prepareOutcomeUnknown
    || createAction.execution.status === 'pending'
    || (createOutcomeUnknown && endpointContinuation === undefined)
    || endpointEnsurePending
    || feedback === 'remediationOutcomeUnknown';

  const onPrepareOutcomeReconciled = React.useCallback(() => {
    prepareAction.reset();
    retireSelectedProviderSetup();
    setPreparedConnection(undefined);
    setRemediationSetupOperation(undefined);
    setRemediationSelection(undefined);
    setEndpointContinuation(undefined);
    setEndpointSetupRequired(undefined);
    setFeedback(undefined);
  }, [prepareAction.reset, retireSelectedProviderSetup]);
  const requestPrepareOutcomeReread = useExplicitFreshRereadAfterUnknownOutcome({
    outcomeUnknown: prepareOutcomeUnknown,
    resource: props.resource,
    onRefresh: props.onRefresh,
    onReconciled: onPrepareOutcomeReconciled,
  });
  const onCreateOutcomeReconciled = React.useCallback(() => {
    createAction.reset();
    retireSelectedProviderSetup();
    setPreparedConnection(undefined);
    setRemediationSetupOperation(undefined);
    setRemediationSelection(undefined);
    setEndpointContinuation(undefined);
    setEndpointSetupRequired(undefined);
    setFeedback(undefined);
  }, [createAction.reset, retireSelectedProviderSetup]);
  const requestCreateOutcomeReread = useExplicitFreshRereadAfterUnknownOutcome({
    outcomeUnknown: createOutcomeUnknown,
    resource: props.resource,
    onRefresh: props.onRefresh,
    onReconciled: onCreateOutcomeReconciled,
  });

  React.useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      retireSelectedProviderSetup();
    };
  }, [retireSelectedProviderSetup]);

  React.useEffect(() => {
    const clearSelection = () => retireSelectedProviderSetup();
    if (props.signal.aborted) clearSelection();
    else props.signal.addEventListener('abort', clearSelection, { once: true });
    return () => props.signal.removeEventListener('abort', clearSelection);
  }, [props.signal, retireSelectedProviderSetup]);

  React.useEffect(() => {
    const selected = selectedProviderSetupActionInputRef.current;
    if (selected !== undefined && !operations.some((operation) => (
      isSameProviderContributionOperation(operation, selected.operation)
    ))) {
      // A host context/currentness revision withdrew the operation that issued
      // this settlement. Its safe draft can remain, but it cannot be executed.
      retireSelectedProviderSetup();
      setPreparedConnection(undefined);
      setRemediationSetupOperation(undefined);
      setRemediationSelection(undefined);
      setEndpointContinuation(undefined);
      setEndpointSetupRequired(undefined);
      setFeedback('selectionUnavailable');
      return;
    }
    if (remediationSetupOperation !== undefined && !operations.some((operation) => (
      isSameProviderContributionOperation(operation, remediationSetupOperation)
    ))) {
      setRemediationSetupOperation(undefined);
      setRemediationSelection(undefined);
      setPreparedConnection(undefined);
      setEndpointContinuation(undefined);
      setEndpointSetupRequired(undefined);
      setFeedback('selectionUnavailable');
    }
  }, [operations, remediationSetupOperation, retireSelectedProviderSetup]);

  React.useEffect(() => {
    if (remediationSelection === undefined || remediationOperations.some((operation) => (
      isSameProviderContributionOperation(operation, remediationSelection.operation)
    ))) {
      return;
    }
    // The host will also reject a stale selection, but withdrawing it before
    // dispatch makes the UI's currentness contract explicit and avoids a
    // provider-side mutation attempt after a snapshot revision.
    setRemediationSelection(undefined);
    setFeedback('selectionUnavailable');
  }, [remediationOperations, remediationSelection]);

  const prepareSelectedProviderSetup = React.useCallback(async (
    selectedActionInput: SelectedProviderSetupActionInput,
  ) => {
    const { operation, result: selection } = selectedActionInput;
    const operationKey = pluginUiTargetedContributionOperationKey(operation);
    // The host selection is the sole Action authority. It deliberately
    // contributes only its sealed selection, opaque setup input, and selected
    // Connected Account reference to the canonical Channels prepare Action.
    const settled = await prepareAction.execute({
      providerSelection: selection.selection,
      providerSetupInput: selection.input,
      credentialRef: selection.connectedAccount.kind === 'selected'
        ? selection.connectedAccount.ref
        : null,
    }, { signal: props.signal, selectedActionInput });
    if (!mountedRef.current || props.signal.aborted) return;
    if (settled.status === 'success') {
      const prepared = ConversationConnectionPrepareResultV1Schema.safeParse(settled.result);
      if (!prepared.success) {
        setRemediationSetupOperation(undefined);
        setEndpointContinuation(undefined);
        setEndpointSetupRequired(undefined);
        setFeedback('preparationUnavailable');
      } else if (prepared.data.kind === 'requiresRemediation') {
        setPreparedConnection(undefined);
        setRemediationSelection(undefined);
        setRemediationSetupOperation(operation);
        setEndpointContinuation(undefined);
        setEndpointSetupRequired(undefined);
        setFeedback('requiresRemediation');
      } else {
        const {
          supportedTransports,
          recommendedTransport: selectedTransport,
          destinationLabel,
          overlapSafety,
          replayContinuity,
          outboundTextLimit,
          setupGuidance,
        } = prepared.data;
        setRemediationSetupOperation(undefined);
        if (selectedTransport === undefined) {
          setFeedback('creationUnavailable');
        } else {
          setPreparedConnection({
            operationKey,
            providerSelection: selection.selection,
            providerSetupInput: selection.input,
            credentialRef: selection.connectedAccount.kind === 'selected'
              ? selection.connectedAccount.ref
              : null,
            supportedTransports,
            selectedTransport,
            presentation: {
              providerDisplayName: resolveProviderDisplayName(operation.contributor.pluginId)
                ?? props.t('plugins.channels.surface.providerFallback', 'Integration provider'),
              connectedAccountLabel: selection.presentation.connectedAccountLabel,
              machineDisplayName: selection.presentation.machineDisplayName,
              ...(destinationLabel === undefined ? {} : { destinationLabel }),
              overlapSafety,
              replayContinuity,
              outboundTextLimit,
            },
            ...(setupGuidance === undefined ? {} : { setupGuidance }),
          });
          setFeedback('ready');
        }
      }
    } else if (settled.status === 'outcomeUnknown') {
      setRemediationSetupOperation(undefined);
      setFeedback('preparationOutcomeUnknown');
    } else if (settled.status === 'error') {
      setRemediationSetupOperation(undefined);
      setFeedback('preparationUnavailable');
    }
  }, [prepareAction, props.signal, props.t, resolveProviderDisplayName]);

  const selectProvider = React.useCallback(async (operation: ProviderSetupOperation, homeApp?: AddedHomeChannelApp) => {
    if (props.signal.aborted
      || selectionPendingRef.current
      || remediationSelectionPendingRef.current
      || remediationSelection !== undefined
      || prepareAction.execution.status === 'pending'
      || prepareOutcomeUnknown
      || createAction.execution.status === 'pending'
      || (createAction.execution.status === 'outcomeUnknown' && endpointContinuation === undefined)
      || feedback === 'remediationOutcomeUnknown') {
      return;
    }
    const operationKey = pluginUiTargetedContributionOperationKey(operation);
    const currentProviderSetupDraft = providerSetupDraft;
    // An added Home app brings the whole setup input, answered on the Home.
    const draft = homeApp !== undefined
      ? homeApp.setupInput
      : currentProviderSetupDraft !== undefined && currentProviderSetupDraft.operationKey === operationKey
        ? currentProviderSetupDraft.input
        : webhookFirstPluginIds.includes(operation.contributor.pluginId) ? { transport: 'durablePush' } : undefined;
    selectionPendingRef.current = true;
    homeAppRef.current = homeApp;
    if (mountedRef.current) {
      retireSelectedProviderSetup();
      setSelectionPending(true);
      setActiveOperationKey(operationKey);
      setFeedback(undefined);
      setPreparedConnection(undefined);
      setRemediationSetupOperation(undefined);
      setRemediationSelection(undefined);
      setEndpointContinuation(undefined);
      setEndpointSetupRequired(undefined);
      createAction.reset();
    }
    const selectionLifetime = new AbortController();
    selectedProviderSetupLifetimeRef.current = selectionLifetime;
    try {
      let selection;
      try {
        selection = await hostApi.selectActionInput(
          { operation, ...(draft === undefined ? {} : { draft }) },
          { signal: selectionLifetime.signal },
        );
      } catch (error) {
        if (mountedRef.current && !props.signal.aborted) {
          setFeedback({ kind: 'selectionRefused', refusal: providerSelectionRefusal(error), operation, phase: 'setup', ...(homeApp ? { homeApp } : {}) });
        }
        if (selectedProviderSetupLifetimeRef.current === selectionLifetime) {
          retireSelectedProviderSetup();
        }
        return;
      }
      if (!isSubmittedProviderSetupSelection(selection) || props.signal.aborted || !mountedRef.current) {
        if (selectedProviderSetupLifetimeRef.current === selectionLifetime) {
          retireSelectedProviderSetup();
        }
        return;
      }

      const selectedActionInput: SelectedProviderSetupActionInput = {
        operation,
        result: selection,
      };
      selectedProviderSetupActionInputRef.current = selectedActionInput;

      // The generic selector excludes secret fields and separates the selected
      // Connected Account from its returned input. Keep that safe draft only
      // for the exact admitted contributor generation that supplied it.
      if (homeApp === undefined) setProviderSetupDraft({ operationKey, input: selection.input });
      await prepareSelectedProviderSetup(selectedActionInput);
    } finally {
      selectionPendingRef.current = false;
      if (mountedRef.current && !props.signal.aborted) {
        setSelectionPending(false);
        setActiveOperationKey(undefined);
      }
    }
  }, [
    createAction,
    feedback,
    hostApi,
    prepareAction.execution.status,
    prepareOutcomeUnknown,
    prepareSelectedProviderSetup,
    props.signal,
    providerSetupDraft,
    remediationSelection,
    retireSelectedProviderSetup,
    webhookFirstPluginIds,
  ]);

  const selectProviderRemediation = React.useCallback(async () => {
    if (props.signal.aborted
      || remediationSelectionPendingRef.current
      || remediationSelection !== undefined
      || remediationOperation === undefined
      || actionUnavailable) {
      return;
    }
    remediationSelectionPendingRef.current = true;
    if (mountedRef.current) setRemediationSelectionPending(true);
    try {
      let selection;
      try {
        // This is deliberately a fresh selector invocation: a remediation
        // action owns its own input and Connected Account binding. Reusing the
        // setup Action's opaque input would turn one provider's input shape
        // into another Action's authority.
        selection = await hostApi.selectActionInput(
          { operation: remediationOperation },
          { signal: props.signal },
        );
      } catch (error) {
        if (mountedRef.current && !props.signal.aborted) {
          setFeedback({ kind: 'selectionRefused', refusal: providerSelectionRefusal(error), operation: remediationOperation, phase: 'remediation' });
        }
        return;
      }
      if (!isSubmittedProviderSetupSelection(selection) || props.signal.aborted || !mountedRef.current) return;
      setRemediationSelection({ operation: remediationOperation, result: selection });
    } finally {
      remediationSelectionPendingRef.current = false;
      if (mountedRef.current && !props.signal.aborted) {
        setRemediationSelectionPending(false);
      }
    }
  }, [actionUnavailable, hostApi, props.signal, remediationOperation, remediationSelection]);

  const onProviderRemediationSettled = React.useCallback(async (settled: PluginActionExecution) => {
    if (!mountedRef.current || props.signal.aborted) return;
    setRemediationSelection(undefined);
    if (settled.status === 'outcomeUnknown') {
      setFeedback('remediationOutcomeUnknown');
      return;
    }
    if (settled.status !== 'success') {
      setFeedback('remediationFailed');
      return;
    }
    const result = ConversationProviderSetupRemediationResultV1Schema.safeParse(settled.result);
    if (!result.success) {
      setFeedback('remediationFailed');
      return;
    }
    if (result.data.kind === 'outcomeUnknown') {
      setFeedback('remediationOutcomeUnknown');
      return;
    }
    if (result.data.kind !== 'remediated') {
      setFeedback('remediationFailed');
      return;
    }
    const selectedSetup = selectedProviderSetupActionInputRef.current;
    if (selectedSetup === undefined
      || remediationSetupOperation === undefined
      || !isSameProviderContributionOperation(selectedSetup.operation, remediationSetupOperation)
      || !operations.some((operation) => isSameProviderContributionOperation(operation, selectedSetup.operation))) {
      setFeedback('selectionUnavailable');
      return;
    }
    // A confirmed remediation re-enters the existing prepare owner with the
    // exact original selection carrier. It does not synthesize a connection
    // or repeat the remote mutation itself.
    setFeedback(undefined);
    await prepareSelectedProviderSetup(selectedSetup);
  }, [operations, prepareSelectedProviderSetup, props.signal, remediationSetupOperation]);

  const recheckProviderSetupAfterUnknownRemediation = React.useCallback(async () => {
    if (props.signal.aborted || prepareAction.execution.status === 'pending') return;
    const selectedSetup = selectedProviderSetupActionInputRef.current;
    if (selectedSetup === undefined
      || remediationSetupOperation === undefined
      || !isSameProviderContributionOperation(selectedSetup.operation, remediationSetupOperation)
      || !operations.some((operation) => isSameProviderContributionOperation(operation, selectedSetup.operation))) {
      setFeedback('selectionUnavailable');
      return;
    }
    // This is an explicit safe reread through the canonical prepare Action;
    // it never replays the uncertain provider mutation.
    setFeedback(undefined);
    await prepareSelectedProviderSetup(selectedSetup);
  }, [operations, prepareAction.execution.status, prepareSelectedProviderSetup, props.signal, remediationSetupOperation]);

  const selectTransport = React.useCallback((next: string) => {
    if (next !== 'durablePush') {
      // An endpoint continuation belongs exclusively to durable-push. Keep
      // the setup surface truthful if the person switches transport before
      // completing that provider configuration.
      setEndpointContinuation(undefined);
      setEndpointSetupRequired(undefined);
      setFeedback(undefined);
    }
    setPreparedConnection((current) => {
      if (current === undefined) return current;
      const selectedTransport = current.supportedTransports.find((transport) => transport === next);
      if (selectedTransport === undefined) return current;
      return { ...current, selectedTransport };
    });
  }, []);

  const intakeOff = usePageMachineIntakeOff();
  const createConnection = React.useCallback(async () => {
    if (preparedConnection === undefined
      || props.signal.aborted
      || selectionPendingRef.current
      || prepareAction.execution.status === 'pending'
      || prepareOutcomeUnknown
      || createAction.execution.status === 'pending'
      || (createAction.execution.status === 'outcomeUnknown' && endpointContinuation === undefined)
      || endpointEnsurePending) {
      return;
    }
    const readSettledCreateResult = (
      settled: Extract<PluginActionExecution, Readonly<{ status: 'success' }>>,
    ): Readonly<{ kind: 'created' | 'rejoined'; connectionId: string }>
      | Readonly<{ kind: 'endpointRequired'; result: ConversationConnectionEndpointRequiredResultV1 }>
      | undefined => {
      const created = ConversationConnectionCreateResultV1Schema.safeParse(settled.result);
      if (!created.success) return undefined;
      if (created.data.kind === 'created' || created.data.kind === 'rejoined') {
        return { kind: created.data.kind, connectionId: created.data.connectionId };
      }
      if (created.data.kind === 'endpointRequired') {
        return { kind: 'endpointRequired', result: created.data };
      }
      return undefined;
    };
    const selectedActionInput = selectedProviderSetupActionInputRef.current;
    if (selectedActionInput === undefined
      || pluginUiTargetedContributionOperationKey(selectedActionInput.operation) !== preparedConnection.operationKey) {
      setPreparedConnection(undefined);
      setFeedback('selectionUnavailable');
      return;
    }
    const completeConnectionCreation = (outcome: Readonly<{ kind: 'created' | 'rejoined'; connectionId: string }>) => {
      retireSelectedProviderSetup();
      setEndpointContinuation(undefined);
      setEndpointSetupRequired(undefined);
      setPreparedConnection(undefined);
      setProviderSetupDraft(undefined);
      setFeedback(undefined);
      props.onConnectionCreated(outcome.connectionId, outcome.kind);
    };

    // A newly ensured endpoint is not necessarily provider-ready yet. Keep
    // the generic owner’s URL/readiness/one-time credential in this mounted
    // setup surface so the person can configure the provider, then press
    // Create again to recheck the same endpoint and continue the exact
    // preallocated connection attempt. These facts never enter connection
    // persistence, resources, terminal output, or Run history.
    const retainEndpointSetupIfNeeded = (result: PluginActionResultById['plugin.webhook.endpoint.ensure']): boolean => {
      if (result.readiness === 'ready') {
        setEndpointSetupRequired(undefined);
        return false;
      }
      if (result.readiness !== 'providerConfirmationRequired'
        && result.readiness !== 'credentialDisclosureLost') {
        setFeedback('endpointEnsureFailed');
        return true;
      }
      // Without its one-time secret the provider can't be registered here either: then the steps are shown.
      if ((result.oneTimeGeneratedSecret ?? endpointContinuation?.registrationSecret) !== undefined
        && registersOwnWebhook(preparedConnection.operationKey)) {
        setEndpointSetupRequired(undefined);
        return false;
      }
      const setupRequired = ConversationConnectionCreateResultV1Schema.safeParse({
        kind: 'webhookEndpointSetupRequired',
        webhookEndpointId: result.webhookEndpointId,
        publicUrl: result.publicUrl,
        readiness: result.readiness,
        ...(result.oneTimeGeneratedSecret === undefined
          ? {}
          : { oneTimeGeneratedSecret: result.oneTimeGeneratedSecret }),
      });
      if (!setupRequired.success || setupRequired.data.kind !== 'webhookEndpointSetupRequired') {
        setFeedback('endpointEnsureFailed');
        return true;
      }
      setEndpointSetupRequired(setupRequired.data);
      setFeedback('endpointSetupRequired');
      // Provider confirmation and credential disclosure are setup attention,
      // not correspondence failure. The generic endpoint owner has already
      // established the durable endpoint identity; continue the bounded
      // connection create/rejoin with that exact endpoint. Delivery readiness
      // remains visible in the setup surface and is owned by the webhook
      // lifecycle, rather than gating Channels persistence.
      return false;
    };

    const createInput = {
      providerSelection: preparedConnection.providerSelection,
      providerSetupInput: preparedConnection.providerSetupInput,
      credentialRef: preparedConnection.credentialRef,
      selectedTransport: preparedConnection.selectedTransport,
      ...(homeAppRef.current === undefined ? {} : { installationAuthorizationRef: homeAppRef.current.installationAuthorizationRef }),
    } as const;

    // A durable-push attempt that already ensured its endpoint continues that
    // exact attempt: the same core-minted ensure key rejoins the same generic
    // endpoint, and the continuation rejoins or creates under the same
    // preallocated connection identity. No second endpoint is ever ensured
    // for one visible attempt.
    if (endpointContinuation !== undefined) {
      let continuedDraft = endpointContinuation;
      if (continuedDraft.webhookEndpointId === undefined || endpointSetupRequired !== undefined) {
        setEndpointEnsurePending(true);
        try {
          if (ensureEndpointAction.execution.status === 'outcomeUnknown') {
            // This retry is licensed by the exact retained idempotency key;
            // reset only the controller presentation, never the attempt.
            ensureEndpointAction.reset();
          }
          const ensured = await ensureEndpointAction.execute(continuedDraft.endpointEnsureInput, {
            signal: props.signal,
          });
          if (!mountedRef.current || props.signal.aborted) return;
          if (ensured.status === 'outcomeUnknown') {
            // Keep every byte of the exact core-minted ensure input. Retrying
            // uses the same generic idempotency key, so the endpoint owner can
            // rejoin the original effect instead of creating a second one.
            setEndpointContinuation(continuedDraft);
            setFeedback('endpointEnsureOutcomeUnknown');
            return;
          }
          if (ensured.status !== 'success') {
            setEndpointContinuation(continuedDraft);
            setFeedback('endpointEnsureFailed');
            return;
          }
          const ensuredDraft: ConnectionEndpointContinuation = {
            ...continuedDraft,
            webhookEndpointId: ensured.result.webhookEndpointId,
            registrationSecret: ensured.result.oneTimeGeneratedSecret ?? continuedDraft.registrationSecret,
          };
          if (retainEndpointSetupIfNeeded(ensured.result)) {
            setEndpointContinuation(ensuredDraft);
            return;
          }
          continuedDraft = ensuredDraft;
          setEndpointContinuation(continuedDraft);
        } finally {
          if (mountedRef.current && !props.signal.aborted) setEndpointEnsurePending(false);
        }
      }
      const webhookEndpointId = continuedDraft.webhookEndpointId;
      if (webhookEndpointId === undefined) return;
      if (createAction.execution.status === 'outcomeUnknown') {
        // The continuation is itself idempotent at the preallocated
        // connection/endpoint pair. Reset the controller outcome before
        // dispatching those exact same bytes again.
        createAction.reset();
      }
      const settled = await createAction.execute({
        ...createInput,
        endpointContinuation: {
          connectionId: continuedDraft.connectionId,
          webhookEndpointId,
          ...(continuedDraft.registrationSecret === undefined ? {} : { registrationSecret: continuedDraft.registrationSecret }),
        },
      }, { signal: props.signal, selectedActionInput });
      if (!mountedRef.current || props.signal.aborted) return;
      if (settled.status === 'success') {
        const outcome = readSettledCreateResult(settled);
        if (outcome !== undefined && outcome.kind !== 'endpointRequired') {
          completeConnectionCreation(outcome);
          return;
        }
        setFeedback('creationFailed');
        return;
      }
      if (settled.status === 'outcomeUnknown') {
        setFeedback('creationOutcomeUnknown');
        return;
      }
      // A definite continuation failure keeps the exact attempt: retrying
      // continues it instead of ensuring another endpoint.
      setFeedback('creationFailed');
      return;
    }

    const executionOptions = {
      signal: props.signal,
      selectedActionInput,
      // Durable push may require endpoint setup and an exact same-request
      // continuation. Its selected Connected Account stays purpose-bound to
      // this mounted journey until a definite create/rejoin retires the
      // selection lifetime. Single-call transports keep the incumbent
      // terminal host consumption.
      ...(preparedConnection.selectedTransport === 'durablePush'
        ? {}
        : { consumeSelectedActionInput: true as const }),
    };
    const settled = await createAction.execute(createInput, executionOptions);
    if (preparedConnection.selectedTransport !== 'durablePush') {
      retireSelectedProviderSetup();
    }
    if (!mountedRef.current || props.signal.aborted) return;
    if (settled.status === 'success') {
      const outcome = readSettledCreateResult(settled);
      if (outcome === undefined) {
        setFeedback('creationFailed');
        return;
      }
      if (outcome.kind !== 'endpointRequired') {
        completeConnectionCreation(outcome);
        return;
      }
      // Durable push: relay the exact core-minted ensure facts through the
      // incumbent generic present-user Action, then continue the same create
      // journey with the returned endpoint identity. The core — not this
      // surface — proves the endpoint correspondence.
      const draft: ConnectionEndpointContinuation = {
        connectionId: outcome.result.connectionId,
        endpointEnsureInput: buildConversationConnectionWebhookEndpointEnsureInput(outcome.result),
      };
      setEndpointContinuation(draft);
      setFeedback(undefined);
      setEndpointEnsurePending(true);
      try {
        const ensured = await ensureEndpointAction.execute(draft.endpointEnsureInput, {
          signal: props.signal,
        });
        if (!mountedRef.current || props.signal.aborted) return;
        if (ensured.status === 'outcomeUnknown') {
          // The endpoint may already exist. Preserve the exact stable ensure
          // input so the next press retries through the generic owner's one
          // idempotency system and rejoins instead of guessing or minting a
          // second endpoint attempt.
          setEndpointContinuation(draft);
          setFeedback('endpointEnsureOutcomeUnknown');
          return;
        }
        if (ensured.status !== 'success') {
          setEndpointContinuation(draft);
          setFeedback('endpointEnsureFailed');
          return;
        }
        const ensuredDraft: ConnectionEndpointContinuation = {
          ...draft,
          webhookEndpointId: ensured.result.webhookEndpointId,
          registrationSecret: ensured.result.oneTimeGeneratedSecret ?? draft.registrationSecret,
        };
        if (retainEndpointSetupIfNeeded(ensured.result)) {
          setEndpointContinuation(ensuredDraft);
          return;
        }
        const continuedDraft = ensuredDraft;
        const webhookEndpointId = continuedDraft.webhookEndpointId;
        if (webhookEndpointId === undefined) {
          setFeedback('endpointEnsureFailed');
          setEndpointContinuation(continuedDraft);
          return;
        }
        setEndpointContinuation(continuedDraft);
        const continuationSettled = await createAction.execute({
          ...createInput,
          endpointContinuation: {
            connectionId: continuedDraft.connectionId,
            webhookEndpointId,
            ...(continuedDraft.registrationSecret === undefined ? {} : { registrationSecret: continuedDraft.registrationSecret }),
          },
        }, { signal: props.signal, selectedActionInput });
        if (!mountedRef.current || props.signal.aborted) return;
        if (continuationSettled.status === 'success') {
          const continuationOutcome = readSettledCreateResult(continuationSettled);
          if (continuationOutcome !== undefined && continuationOutcome.kind !== 'endpointRequired') {
            completeConnectionCreation(continuationOutcome);
            return;
          }
          setFeedback('creationFailed');
          return;
        }
        if (continuationSettled.status === 'outcomeUnknown') {
          setFeedback('creationOutcomeUnknown');
          return;
        }
        setFeedback('creationFailed');
        return;
      } finally {
        if (mountedRef.current && !props.signal.aborted) setEndpointEnsurePending(false);
      }
    }
    if (settled.status === 'outcomeUnknown') {
      setFeedback('creationOutcomeUnknown');
      return;
    }
    if (settled.status === 'error') {
      setFeedback('creationFailed');
    }
  }, [
    createAction,
    endpointContinuation,
    endpointSetupRequired,
    endpointEnsurePending,
    ensureEndpointAction,
    prepareAction.execution.status,
    prepareOutcomeUnknown,
    preparedConnection,
    props,
    retireSelectedProviderSetup,
  ]);

  // Back from the provider's approval: continue into the same review as any other setup.
  React.useEffect(() => {
    const { progress } = homeApps;
    if (progress.kind !== 'added' || actionUnavailable) return;
    const operation = operations.find((candidate) => candidate.contributor.pluginId === progress.pluginId);
    if (operation === undefined) return;
    homeApps.reset();
    void selectProvider(operation, progress);
  }, [actionUnavailable, homeApps, operations, selectProvider]);

  /** Leaves the review for the list of apps; what was filled in stays for the next try. */
  const cancelReview = () => {
    createAction.reset();
    retireSelectedProviderSetup();
    setPreparedConnection(undefined);
    setEndpointContinuation(undefined);
    setEndpointSetupRequired(undefined);
    setFeedback(undefined);
  };

  const [placePluginId, setPlacePluginId] = React.useState<string | null>(null);
  const connectChoice = async (choice: ProviderSetupChoice) => {
    if (choice.app === 'home') {
      const { pluginId } = choice.operation.contributor;
      if (choice.forPlace) setPlacePluginId(pluginId);
      else homeApps.add(pluginId);
      return;
    }
    homeApps.reset();
    await selectProvider(choice.operation);
  };
  const homeAppPluginId = homeApps.progress.kind === 'idle' ? undefined : homeApps.progress.pluginId;
  const homeAppBusy = homeAppPluginId !== undefined
    && homeApps.progress.kind !== 'approving' && homeApps.progress.kind !== 'failed';

  const connectedProviders = props.connectedProviderPluginIds;
  const connectedOperations = connectedProviders === undefined
    ? []
    : operations.filter((operation) => connectedProviders.has(operation.contributor.pluginId));
  const unconnectedOperations = connectedOperations.length === 0
    ? operations
    : operations.filter((operation) => !connectedOperations.includes(operation));
  const connectedNames = connectedOperations.map((operation) => (
    resolveProviderDisplayName(operation.contributor.pluginId)
      ?? props.t('plugins.channels.surface.providerFallback', 'Integration provider')
  ));
  const connectedProviderNames = formatNameList(connectedNames, { locale, type: 'disjunction' });

  // Zero admitted providers is a reachable Account state, not an error: a fresh
  // Account, a machine with no integration plugin enabled, or a host that
  // cannot present provider setup input all land here. Returning nothing left
  // the person on an empty page with no next step, so the provider-neutral
  // setup owner discloses which of those it is and what to do about it.
  if (!supportsActionInputSelection) {
    return (
      <EmptyState
        testID="channels-provider-setup-host-unsupported"
        title={props.t(
          'plugins.channels.surface.providerSetupHostUnsupportedTitle',
          'Conversation providers cannot be set up here',
        )}
        description={props.t(
          'plugins.channels.surface.providerSetupHostUnsupportedDescription',
          'This app cannot collect provider setup details. Open Channels from an app version that supports guided setup to add a connection.',
        )}
      />
    );
  }
  if (operations.length === 0) {
    return (
      <EmptyState
        testID="channels-provider-setup-none-available"
        title={props.t(
          'plugins.channels.surface.providerSetupNoneTitle',
          'No conversation providers are available',
        )}
        description={props.t(
          'plugins.channels.surface.providerSetupNoneDescription',
          'Install and enable a conversation integration plugin on your selected machine, then refresh to begin setup.',
        )}
        action={(
          <Row gap="small" wrap>
            {pluginSettingsLink ? <Button testID="channels-provider-setup-open-plugins" variant="secondary"
              {...pluginSettingsLink} /> : null}
            <Action.Refresh
              testID="channels-provider-setup-none-refresh"
              title={props.t('plugins.channels.surface.refresh', 'Refresh')}
              onRefresh={props.onRefresh}
            />
          </Row>
        )}
      />
    );
  }

  return (
    <Stack gap="small" testID="channels-provider-setup-picker">
      {/* The review takes the list's place, so the next step is where the person is looking. */}
      {preparedConnection !== undefined ? null : props.introduction}
      {preparedConnection !== undefined ? null : <ItemGroup
        surface="none"
        title={props.t('plugins.channels.surface.providerSetupTitle', 'Connect an app')}
        description={connectedOperations.length === 0
          ? props.t(
            'plugins.channels.surface.providerSetupDescriptionFirst',
            'Pick where people should reach your sessions. Each says what you need first.',
          )
          : props.t('plugins.channels.surface.providerSetupDescription', 'Each says what you need first.')}
      >
        {providerSetupChoices(unconnectedOperations, homeApps).map((choice) => (
          <ProviderSetupButton
            key={providerSetupChoiceKey(choice)}
            choice={choice}
            busy={choice.app === 'home'
              ? homeAppBusy && homeAppPluginId === choice.operation.contributor.pluginId
              : selectionPending && activeOperationKey === pluginUiTargetedContributionOperationKey(choice.operation)}
            disabled={actionUnavailable || homeAppBusy}
            onPress={connectChoice}
            t={props.t}
          />
        ))}
        {connectedOperations.length === 0 || props.connectSheet === undefined ? null : (
          <Item
            title={props.t('plugins.channels.surface.anotherConnectionTitle', 'Another connection')}
            subtitle={props.t(
              'plugins.channels.surface.anotherConnectionDescription',
              'A second {apps} connection, such as another bot or workspace.',
              { apps: connectedProviderNames },
            )}
            rowRole="catalogRow"
            icon={<Icon name="add" />}
            accessoryOutsidePressable
            accessory={(
              <Button
                testID="channels-provider-setup-another"
                variant="secondary"
                size="small"
                title={props.t('plugins.channels.surface.anotherConnectionAction', 'Add…')}
                disabled={actionUnavailable}
                onPress={() => props.connectSheet?.onOpenChange(true)}
              />
            )}
          />
        )}
      </ItemGroup>}
      {props.connectSheet === undefined ? null : (
        <ConnectAppSheet
          open={props.connectSheet.open}
          choices={providerSetupChoices(operations, homeApps)}
          onOpenChange={props.connectSheet.onOpenChange}
          onContinue={connectChoice}
          t={props.t}
        />
      )}
      {placePluginId === null ? null : (
        <HomeChannelAppPlaceSheet
          open
          providerName={resolveProviderDisplayName(placePluginId)
            ?? props.t('plugins.channels.surface.providerFallback', 'Integration provider')}
          readPlaceLink={homeApps.readPlaceLink}
          onClose={() => setPlacePluginId(null)}
          onContinue={(place) => {
            setPlacePluginId(null);
            homeApps.add(placePluginId, place);
          }}
          t={props.t}
        />
      )}
      <HomeChannelAppProgress
        progress={homeApps.progress}
        forPlace={homeAppPluginId !== undefined && homeApps.placePluginIds.includes(homeAppPluginId)}
        providerName={resolveProviderDisplayName(homeAppPluginId)
          ?? props.t('plugins.channels.surface.providerFallback', 'Integration provider')}
        t={props.t}
      />
      {feedback === 'selectionUnavailable' || typeof feedback === 'object' ? (
        <ProviderSelectionRefusalState
          testIDPrefix="channels-provider-setup-selection"
          refusal={typeof feedback === 'object' ? feedback.refusal : { kind: 'stale' }}
          title={props.t('plugins.channels.surface.providerSetupUnavailableTitle', 'Provider setup is unavailable')}
          staleDescription={props.t(
            'plugins.channels.surface.providerSetupUnavailableDescription',
            'The available provider selection is no longer current. Refresh this page and try again.',
          )}
          onRetry={() => typeof feedback === 'object' && (feedback.phase === 'setup'
            ? selectProvider(feedback.operation, feedback.homeApp) : selectProviderRemediation())}
          onRefresh={props.onRefresh}
          t={props.t}
        />
      ) : null}
      {/* A refused Action reads through the host's failure presenter, which keeps its typed cause; the banners
          below are for results the Action returned but this surface cannot use. */}
      {feedback === 'preparationUnavailable' && prepareAction.execution.status === 'error' ? (
        <Stack testID="channels-provider-setup-preparation-unavailable">
          <Action.Failure execution={prepareAction.execution} />
        </Stack>
      ) : feedback === 'preparationUnavailable' ? (
        <Banner
          testID="channels-provider-setup-preparation-unavailable"
          tone="warning"
          title={props.t('plugins.channels.surface.providerPreparationUnavailableTitle', 'Could not prepare the provider')}
          description={props.t(
            'plugins.channels.surface.providerPreparationUnavailableDescription',
            'The provider did not return a usable setup result. Try again after refreshing this page.',
          )}
        />
      ) : null}
      {feedback === 'requiresRemediation' || feedback === 'remediationFailed' ? (
        <Stack gap="small">
          {/*
            The identity belongs to the element that carries the announcement,
            not to the layout wrapper around it. `Banner` is the one owner of
            this surface's alert semantics, so naming the wrapper instead left
            the remediation disclosure identifiable but not verifiably
            announced — and put this region out of step with every sibling
            banner below, which is named on the Banner itself.
          */}
          <Banner
            testID="channels-provider-setup-remediation"
            tone="warning"
            title={props.t('plugins.channels.surface.providerSetupRemediationTitle', 'Finish the setup')}
            description={props.t(
              'plugins.channels.surface.providerSetupRemediationDescription',
              'Something is left to do before you can create the connection.',
            )}
          />
          {feedback === 'remediationFailed' ? (
            <Banner
              testID="channels-provider-setup-remediation-failed"
              tone="warning"
              title={props.t(
                'plugins.channels.surface.providerSetupRemediationFailedTitle',
                'Could not finish provider setup',
              )}
              description={props.t(
                'plugins.channels.surface.providerSetupRemediationFailedDescription',
                'The provider did not confirm the setup change. You can try again after checking its configuration.',
              )}
            />
          ) : null}
          {remediationOperation === undefined ? (
            <Banner
              testID="channels-provider-setup-remediation-unavailable"
              tone="warning"
              title={props.t(
                'plugins.channels.surface.providerSetupRemediationUnavailableTitle',
                'Provider setup needs attention',
              )}
              description={props.t(
                'plugins.channels.surface.providerSetupRemediationUnavailableDescription',
                'This provider has no current setup action for the required change. Refresh and choose the provider again.',
              )}
            />
          ) : (
            <Button
              testID="channels-provider-setup-remediation-action"
              title={props.t('plugins.channels.surface.providerSetupRemediationAction', 'Resolve provider setup')}
              busy={remediationSelectionPending || remediationSelection !== undefined}
              disabled={actionUnavailable}
              onPress={selectProviderRemediation}
            />
          )}
        </Stack>
      ) : null}
      {feedback === 'remediationOutcomeUnknown' ? (
        <Banner
          testID="channels-provider-setup-remediation-outcome-unknown"
          tone="warning"
          title={props.t(
            'plugins.channels.surface.providerSetupRemediationUnknownTitle',
            'Could not confirm provider setup remediation',
          )}
          description={props.t(
            'plugins.channels.surface.providerSetupRemediationUnknownDescription',
            'The provider change may already have completed. Check provider setup again before trying another change.',
          )}
          action={(
            <Action.Refresh
              testID="channels-provider-setup-remediation-outcome-unknown-recheck"
              title={props.t('plugins.channels.surface.refresh', 'Refresh')}
              onRefresh={recheckProviderSetupAfterUnknownRemediation}
            />
          )}
        />
      ) : null}
      {remediationSelection !== undefined ? (
        <ProviderSetupRemediationExecution
          selection={remediationSelection}
          signal={props.signal}
          onSettled={onProviderRemediationSettled}
        />
      ) : null}
      {/* Once the setup is prepared, the review below says it is ready. */}
      {feedback === 'ready' && preparedConnection === undefined ? (
        <Status
          testID="channels-provider-setup-ready"
          tone="secondary"
          label={props.t(
            'plugins.channels.surface.providerSetupReady',
            'The setup is ready. Choose how messages arrive, then create the connection.',
          )}
        />
      ) : null}
      {preparedConnection !== undefined ? (
        <Stack gap="large" testID="channels-provider-setup-connection-form">
          <ConnectionPreparationReview
            presentation={preparedConnection.presentation}
            accountEncryptionMode={surface.accountEncryptionMode}
            selectedTransport={preparedConnection.selectedTransport}
            testID="channels-provider-setup-review"
            transport={(
              <ConnectionTransportRow
                testID="channels-provider-setup-transport"
                transports={preparedConnection.supportedTransports}
                selected={preparedConnection.selectedTransport}
                onSelect={selectTransport}
                disabled={actionUnavailable}
                t={props.t}
              />
            )}
            t={props.t}
          />
          {preparedConnection.setupGuidance === undefined ? null : (
            <ProviderSetupGuidanceSteps
              guidance={preparedConnection.setupGuidance}
              providerDisplayName={preparedConnection.presentation.providerDisplayName}
              disabled={actionUnavailable}
              t={props.t}
            />
          )}
          {intakeOff === null ? null : <ConnectIntakeNotice intakeOff={intakeOff} t={props.t} />}
          <ContentInset><BindingCreateStepActions
            disabled={createAction.execution.status === 'pending' || endpointEnsurePending}
            onCancel={cancelReview}
            primary={(
              <Button
                testID="channels-provider-setup-create"
                title={createAction.execution.status === 'pending'
                  ? props.t('plugins.channels.surface.providerCreating', 'Creating connection…')
                  : props.t('plugins.channels.surface.providerCreate', 'Create connection')}
                busy={createAction.execution.status === 'pending'}
                disabled={actionUnavailable}
                onPress={createConnection}
              />
            )}
            t={props.t}
          /></ContentInset>
        </Stack>
      ) : null}
      {endpointSetupRequired !== undefined ? (
        <WebhookEndpointSetupInstructions
          setup={endpointSetupRequired}
          testIDPrefix="channels-provider-setup"
          description={props.t(
            'plugins.channels.surface.webhookEndpointSetupRequiredDescription',
            'Add this endpoint to your provider, then press Create connection again to verify it.',
          )}
          t={props.t}
        />
      ) : null}
      {feedback === 'creationUnavailable' ? (
        <Banner
          testID="channels-provider-setup-creation-unavailable"
          tone="warning"
          title={props.t('plugins.channels.surface.providerCreationUnavailableTitle', 'This connection can’t be created here')}
          description={props.t(
            'plugins.channels.surface.providerCreationUnavailableDescription',
            'This provider setup cannot create a connection on this server. Refresh the page before trying again.',
          )}
        />
      ) : null}
      {feedback === 'creationFailed' && createAction.execution.status === 'error'
        && createAction.execution.code === 'channels_connection_being_removed' ? (
        <Banner
          testID="channels-provider-setup-being-removed"
          tone="warning"
          title={props.t('plugins.channels.surface.connectionBeingRemovedTitle', 'The previous connection is still being removed')}
          description={props.t(
            'plugins.channels.surface.connectionBeingRemovedDescription',
            'Try again in a moment. Nothing was created.',
          )}
        />
      ) : feedback === 'creationFailed' && createAction.execution.status === 'error' ? (
        <Stack testID="channels-provider-setup-creation-failed">
          <Action.Failure execution={createAction.execution} />
        </Stack>
      ) : feedback === 'creationFailed' ? (
        <Banner
          testID="channels-provider-setup-creation-failed"
          tone="warning"
          title={props.t('plugins.channels.surface.providerCreationFailedTitle', 'Could not create the connection')}
          description={settledConnectionRefusal(createAction.execution, props.t) ?? props.t(
            'plugins.channels.surface.providerCreationFailedDescription',
            'The connection was not saved. Review the setup and try again.',
          )}
        />
      ) : null}
      {feedback === 'endpointEnsureFailed' && ensureEndpointAction.execution.status === 'error' ? (
        <Stack testID="channels-provider-setup-endpoint-ensure-failed">
          <Action.Failure execution={ensureEndpointAction.execution} />
        </Stack>
      ) : feedback === 'endpointEnsureFailed' ? (
        <Banner
          testID="channels-provider-setup-endpoint-ensure-failed"
          tone="warning"
          title={props.t(
            'plugins.channels.surface.providerEndpointEnsureFailedTitle',
            'Could not prepare the webhook endpoint',
          )}
          description={props.t(
            'plugins.channels.surface.providerEndpointEnsureFailedDescription',
            'Durable push needs a webhook endpoint before the connection can be saved. Try creating the connection again.',
          )}
        />
      ) : null}
      {feedback === 'endpointEnsureOutcomeUnknown' ? (
        <Banner
          testID="channels-provider-setup-endpoint-ensure-outcome-unknown"
          tone="warning"
          title={props.t(
            'plugins.channels.surface.providerEndpointEnsureUnknownTitle',
            'Could not confirm the webhook endpoint',
          )}
          description={props.t(
            'plugins.channels.surface.providerEndpointEnsureUnknownDescription',
            'The endpoint may already exist. Retry Create connection to rejoin this exact setup attempt.',
          )}
        />
      ) : null}
      {feedback === 'creationOutcomeUnknown' ? (
        <Banner
          testID="channels-provider-setup-creation-outcome-unknown"
          tone="warning"
          title={props.t('plugins.channels.surface.providerCreationUnknownTitle', 'Could not confirm connection creation')}
          description={endpointContinuation === undefined
            ? props.t(
              'plugins.channels.surface.providerCreationUnknownDescription',
              'A connection may already be saved. Refresh connection details before trying again.',
            )
            : props.t(
              'plugins.channels.surface.providerCreationRetryUnknownDescription',
              'The connection may already be saved. Retry Create connection to rejoin this exact setup attempt.',
            )}
          action={endpointContinuation === undefined ? (
            <Action.Refresh
              testID="channels-provider-setup-creation-outcome-unknown-reconcile"
              title={props.t('plugins.channels.surface.refresh', 'Refresh')}
              onRefresh={requestCreateOutcomeReread}
            />
          ) : undefined}
        />
      ) : null}
      {feedback === 'preparationOutcomeUnknown' ? (
        <Banner
          testID="channels-provider-setup-outcome-unknown"
          tone="warning"
          title={props.t('plugins.channels.surface.providerSetupUnknownTitle', 'Could not confirm provider setup')}
          description={props.t(
            'plugins.channels.surface.providerSetupUnknownDescription',
            'Refresh this page before trying provider setup again.',
          )}
          action={(
            <Action.Refresh
              testID="channels-provider-setup-outcome-unknown-reconcile"
              title={props.t('plugins.channels.surface.refresh', 'Refresh')}
              onRefresh={requestPrepareOutcomeReread}
            />
          )}
        />
      ) : null}
    </Stack>
  );
}

/**
 * The provider's own setup, as numbered steps. A provider that authored `steps` is shown exactly those,
 * in its order: each with its official link and one copy control per value pasted on the provider's side.
 * A provider without steps keeps the summary: open its page and grant what it asks for. Both end with the
 * connection's existing Test control (`connection/test`).
 */
function ProviderSetupGuidanceSteps(props: Readonly<{
  guidance: NonNullable<PreparedConnectionSetup['setupGuidance']>;
  providerDisplayName: string;
  disabled: boolean;
  t: Translate;
}>): React.ReactElement {
  const { guidance, providerDisplayName, t } = props;
  const openTitle = t('plugins.channels.surface.setupGuidanceOpen', 'Open {provider}', { provider: providerDisplayName });
  const hostOf = (url: string): string | undefined => {
    try {
      return new URL(url).host;
    } catch {
      return undefined;
    }
  };
  const verifyStep = {
    key: 'verify',
    title: t('plugins.channels.surface.setupGuidanceVerify', 'Create and test the connection'),
    detail: t(
      'plugins.channels.surface.setupGuidanceVerifyDetail',
      'Create it below. Then “Test” checks that Happier can reach {provider} with it.',
      { provider: providerDisplayName },
    ),
  };
  const providerSteps = guidance.steps?.map((step, index) => {
    const host = step.externalUrl === undefined ? undefined : hostOf(step.externalUrl);
    const openStepTitle = host === undefined
      ? t('plugins.channels.surface.setupGuidanceOpenStep', 'Open page')
      : t('plugins.channels.surface.setupGuidanceOpenHost', 'Open {host}', { host });
    return {
      key: `provider-${index}`,
      title: readConversationProviderText(t, step.title) ?? '',
      ...(step.copyableValues === undefined ? {} : {
        body: (
          // The step lays its body out as a wrapping row: the values take the whole line instead of their own length.
          <Stack gap="medium" style={{ width: '100%' }}>
            {step.copyableValues.map((copyable) => (
              <CodeBlock
                key={copyable.value}
                code={copyable.value}
                wrap
                copyLabel={t('plugins.channels.surface.setupGuidanceCopyValue', 'Copy {label}', {
                  label: readConversationProviderText(t, copyable.label) ?? '',
                })}
              />
            ))}
          </Stack>
        ),
      }),
      ...(step.externalUrl === undefined ? {} : {
        action: (
          <Link
            testID={`channels-provider-setup-guidance-link-${index}`}
            title={openStepTitle}
            url={step.externalUrl}
            disabled={props.disabled}
          />
        ),
      }),
    };
  });
  const summaryHost = hostOf(guidance.externalUrl);
  const summarySteps = [
    {
      key: 'open',
      title: openTitle,
      ...(summaryHost === undefined ? {} : { detail: summaryHost }),
      body: (
        <Action.Copy
          title={t('plugins.channels.surface.setupGuidanceCopyLink', 'Copy link')}
          value={guidance.externalUrl}
        />
      ),
      action: (
        <Link
          testID="channels-provider-setup-guidance-link"
          title={openTitle}
          url={guidance.externalUrl}
          disabled={props.disabled}
        />
      ),
    },
    {
      key: 'grant',
      title: t('plugins.channels.surface.setupGuidanceGrant', 'Grant what it asks for'),
      detail: guidance.requiredPermissionsLabel,
      action: (
        <Action.Copy
          title={t('plugins.channels.surface.setupGuidanceCopyPermissions', 'Copy permissions')}
          value={guidance.requiredPermissionsLabel}
        />
      ),
    },
  ];
  return (
    <ContentInset>
      <Stack gap="small" testID="channels-provider-setup-guidance">
        <Heading
          level={4}
          value={t('plugins.channels.surface.providerSetupRemediationTitle', 'Finish the setup')}
        />
        <SetupSteps steps={[...(providerSteps ?? summarySteps), verifyStep]} />
      </Stack>
    </ContentInset>
  );
}

function ConnectionsContent(props: Readonly<{
  connections: readonly ChannelsConnection[];
  ingressAttention: ReturnType<typeof useIngressAttentionRows>;
  /** The page's linked conversations; delivery decisions are grouped and named by them. */
  bindingPresentations: readonly BindingPresentation[];
  connectionState: 'ready' | 'loading' | 'error';
  connectionErrorDescription?: string;
  collectionRefusal?: boolean;
  signal: AbortSignal;
  targetPluginId?: string;
  resource: ResourcePresentation;
  accountLocalPolicy?: Readonly<{
    collection: ChannelStateCollection;
    deliveriesCollection: ChannelDeliveriesCollection;
    onCommitted: () => void;
  }>;
  expandedConnectionId: string | undefined;
  onExpand: (connectionId: string) => void;
  onConnectionCreated: (connectionId: string, outcome: 'created' | 'rejoined') => void;
  /** The connection this surface just created or found already there, while its direct next step is pending. */
  createdConnectionId?: string;
  createdConnectionRejoined?: boolean;
  onContinueCreatedConnection?: (connectionId: string) => void;
  /** The page's sections between the connections and "Connect an app", which stays at the page's foot (lab r4). */
  beforeConnectApp?: React.ReactNode;
  onRefresh: () => void;
  t: Translate;
}>): React.ReactElement {
  const [pendingDeletedConnectionId, setPendingDeletedConnectionId] = React.useState<string | undefined>();
  const [announceDeletedConnection, setAnnounceDeletedConnection] = React.useState(false);
  const [connectSheetOpen, setConnectSheetOpen] = React.useState(false);
  const connectSheet = React.useMemo(() => ({ open: connectSheetOpen, onOpenChange: setConnectSheetOpen }), [connectSheetOpen]);
  const connectedProviderPluginIds = React.useMemo(
    () => new Set(props.connections.map((connection) => connection.providerPluginId)),
    [props.connections],
  );
  const bindings = React.useMemo(
    () => props.bindingPresentations.map((presentation) => presentation.binding),
    [props.bindingPresentations],
  );
  const [deletedWebhook, setDeletedWebhook] = React.useState<DeletedConnectionWebhook | undefined>();
  const onLifecycleSettled = React.useCallback((connectionId: string, webhook: DeletedConnectionWebhook) => {
    setPendingDeletedConnectionId(connectionId);
    setDeletedWebhook(webhook);
    setAnnounceDeletedConnection(false);
  }, []);
  const untakenMessages = useUntakenWebhookMessages(props.signal);
  const twinIdentities = React.useMemo(() => connectionTwinIdentities(props.connections), [props.connections]);
  const unverifiedGithubConnections = React.useMemo(() => new Set(props.ingressAttention.rows?.flatMap((row) =>
    row.kind === 'terminal' && row.reason === 'repositoryWriteAccessUnknown' ? [row.connectionId] : [],
  )), [props.ingressAttention.rows]);
  const refreshConnections = () => {
    props.onRefresh();
    props.ingressAttention.refresh();
  };
  const renderConnectionRow = (connection: ChannelsConnection) => {
    const twinIdentity = twinIdentities.get(connection.connectionId);
    const showGithubPermissionRefusal = unverifiedGithubConnections.has(connection.connectionId);
    return props.accountLocalPolicy === undefined ? (
      <ConnectionRow
        key={connection.connectionId}
        connection={connection}
        showGithubPermissionRefusal={showGithubPermissionRefusal}
        {...(twinIdentity === undefined ? {} : { twinIdentity })}
        bindings={bindings}
        untakenMessages={untakenMessages}
        expanded={connection.connectionId === props.expandedConnectionId}
        signal={props.signal}
        resource={props.resource}
        targetPluginId={props.targetPluginId}
        onLifecycleSettled={onLifecycleSettled}
        onExpand={() => props.onExpand(connection.connectionId)}
        onRefresh={props.onRefresh}
        t={props.t}
      />
    ) : (
      <AccountLocalConnectionRow
        key={connection.connectionId}
        collection={props.accountLocalPolicy.collection}
        deliveriesCollection={props.accountLocalPolicy.deliveriesCollection}
        connection={connection}
        showGithubPermissionRefusal={showGithubPermissionRefusal}
        {...(twinIdentity === undefined ? {} : { twinIdentity })}
        bindings={bindings}
        untakenMessages={untakenMessages}
        expanded={connection.connectionId === props.expandedConnectionId}
        signal={props.signal}
        resource={props.resource}
        onCommitted={props.accountLocalPolicy.onCommitted}
        onExpand={() => props.onExpand(connection.connectionId)}
        onRefresh={props.onRefresh}
        t={props.t}
      />
    );
  };

  React.useEffect(() => {
    if (pendingDeletedConnectionId === undefined
      || props.resource.pending !== 'idle'
      || props.resource.freshness !== 'fresh'
      || props.resource.error !== undefined
      || props.connections.some((connection) => connection.connectionId === pendingDeletedConnectionId)) {
      return;
    }
    setPendingDeletedConnectionId(undefined);
    setAnnounceDeletedConnection(true);
  }, [pendingDeletedConnectionId, props.connections, props.resource]);

  // The page's identity leads: the Account's connections, with "+" opening the Connect sheet; "Connect an app"
  // follows at the foot. With nothing connected yet the apps are the page, under one introduction (lab r4 ch-empty).
  const nothingConnected = props.connectionState === 'ready' && props.connections.length === 0;
  const canConnect = props.targetPluginId !== undefined;
  return (
    <Stack gap="large">
      {deletedWebhook?.leftOn === true ? (
        <Banner
          testID="channels-connection-webhook-left-on"
          tone="warning"
          title={props.t('plugins.channels.surface.webhookLeftOnTitle', 'Its webhook address is still on')}
          description={props.t(
            'plugins.channels.surface.webhookLeftOnDescription',
            'The connection is deleted and answers nobody. Turn the address off in Settings, under Plugins and “Plugin webhooks”.',
          )}
        />
      ) : null}
      {deletedWebhook?.mayRemainAtProvider === true ? (
        <Banner
          testID="channels-connection-webhook-at-provider"
          tone="warning"
          title={props.t('plugins.channels.surface.webhookAtProviderTitle', 'The app may still send messages to the old address')}
          description={props.t(
            'plugins.channels.surface.webhookAtProviderDescription',
            'The connection is deleted. To clear the address, connect the same bot again: Happier then offers to remove it.',
          )}
        />
      ) : null}
      {deletedWebhook?.addedByPerson === true ? (
        <Banner
          testID="channels-connection-webhook-added-by-person"
          tone="warning"
          title={props.t('plugins.channels.surface.webhookAddedByPersonTitle', 'Now remove the webhook you added')}
          description={props.t(
            'plugins.channels.surface.webhookAddedByPersonDescription',
            'The connection is deleted, but the app still sends messages to its old address. Delete the webhook there, where you added it.',
          )}
        />
      ) : null}
      {/*
        First setup must not dead-end after the connection exists. The two
        domain Actions stay separate; this composes their UI journeys with one
        direct next step, before everything else on the page, that opens the incumbent binding-create journey with
        the just-created connection selected.
      */}
      {props.createdConnectionId === undefined || props.onContinueCreatedConnection === undefined ? null : (
        <ContentInset><Stack gap="small" testID="channels-connection-created-continue">
          <Status
            testID="channels-connection-created-continue-status"
            tone="secondary"
            label={props.createdConnectionRejoined === true
              ? props.t(
                'plugins.channels.surface.connectionAlreadyConnected',
                'This app is already connected. Add the conversation it should deliver to.',
              )
              : props.t(
                'plugins.channels.surface.connectionCreatedAwaitingBinding',
                'Connection created. Add the conversation it should deliver to.',
              )}
          />
          <Button
            testID="channels-connection-created-continue-open"
            title={props.t('plugins.channels.surface.bindingCreateAction', 'Link a conversation')}
            onPress={() => {
              if (props.createdConnectionId !== undefined) {
                props.onContinueCreatedConnection?.(props.createdConnectionId);
              }
            }}
          />
        </Stack></ContentInset>
      )}

      {nothingConnected && canConnect ? (
        <>
          {announceDeletedConnection ? (
            <ContentInset><Status
              testID="channels-connection-deleted-announcement"
              tone="secondary"
              label={props.t('plugins.channels.surface.connectionDeleted', 'Connection deleted.')}
            /></ContentInset>
          ) : null}
          <ResourceFreshnessNotice resource={props.resource} onRefresh={props.onRefresh} t={props.t} />
        </>
      ) : (
      <ItemGroup
        testID="channels-connections-section"
        // A section that indexes connections is flat (DESIGN "Materials"; lab r4 ch-list), in every state.
        surface="none"
        title={props.t('plugins.channels.surface.connections', 'Connections')}
        description={props.t('plugins.channels.surface.connectionsDescription', 'Apps and accounts Happier can talk through')}
        // A lone "+" stays at the title line's end on a phone (shared section-action rule).
        actionLayout="trailing"
        action={!canConnect ? undefined : (
          <IconButton
            testID="channels-connections-add"
            accessibilityLabel={props.t('plugins.channels.surface.connectionsAdd', 'Add a connection')}
            icon={<Icon name="add" />}
            selected={connectSheetOpen}
            onPress={() => setConnectSheetOpen(true)}
          />
        )}
      >
        <Stack gap="medium">
          {announceDeletedConnection ? (
            <ContentInset><Status
              testID="channels-connection-deleted-announcement"
              tone="secondary"
              label={props.t('plugins.channels.surface.connectionDeleted', 'Connection deleted.')}
            /></ContentInset>
          ) : null}
          {props.collectionRefusal ? null : <ResourceFreshnessNotice resource={props.resource} onRefresh={props.onRefresh} t={props.t} />}
          {props.connectionState === 'loading' ? (
            <PageLoadingRows
              testID="channels-connections-loading"
              loadingLabel={props.t('plugins.channels.surface.loadingTitle', 'Loading conversation connections')}
            />
          ) : props.connectionState === 'error' ? props.collectionRefusal ? null : (
            <ErrorState
              testID="channels-connections-error"
              title={props.t('plugins.channels.surface.errorTitle', 'Happier couldn’t read your connections')}
              description={props.connectionErrorDescription ?? hostRefusalDescription(props.resource.error, props.t(
                'plugins.channels.surface.errorDescription',
                'Nothing has changed. Try again in a moment.',
              ))}
              details={hostRefusalDetails(props.resource.error)}
              action={(
                <Action.Refresh
                  testID="channels-connections-retry"
                  title={props.t('plugins.channels.surface.tryAgain', 'Try again')}
                  onRefresh={refreshConnections}
                />
              )}
            />
          ) : props.connections.length === 0 ? (
            <EmptyState
              testID="channels-connections-empty"
              layout="line"
              title={props.t('plugins.channels.surface.emptyTitle', 'No conversation connections yet')}
              description={props.t(
                'plugins.channels.surface.emptyDescription',
                'Connections created for this Account will appear here.',
              )}
            />
          ) : (
            <List
              accessibilityLabel={props.t('plugins.channels.surface.connections', 'Conversation connections')}
              testID="channels-connections-list"
            >
              {props.connections.map(renderConnectionRow)}
            </List>
          )}
        </Stack>
      </ItemGroup>
      )}

      {/* Nothing connected: the apps lead and Conversations follows them (lab r4 ch-empty); otherwise Conversations
          comes first and "Connect an app" sits at the foot (ch-list). */}
      {nothingConnected ? null : props.beforeConnectApp}

      {props.targetPluginId === undefined ? null : props.connectionState === 'loading' ? (
        // Which apps are left depends on the list, so the section keeps its place with rows still to come.
        <ItemGroup
          testID="channels-provider-setup-loading"
          surface="none"
          title={props.t('plugins.channels.surface.providerSetupTitle', 'Connect an app')}
        >
          <PageLoadingRows
            testID="channels-provider-setup-loading-rows"
            loadingLabel={props.t('plugins.channels.surface.loadingTitle', 'Loading conversation connections')}
          />
        </ItemGroup>
      ) : (
        <ProviderSetupPicker
          signal={props.signal}
          targetPluginId={props.targetPluginId}
          resource={props.resource}
          onRefresh={props.onRefresh}
          onConnectionCreated={props.onConnectionCreated}
          connectedProviderPluginIds={connectedProviderPluginIds}
          connectSheet={connectSheet}
          {...(nothingConnected ? { introduction: <ConnectionsIntroduction t={props.t} /> } : {})}
          t={props.t}
        />
      )}
      {nothingConnected ? props.beforeConnectApp : null}
    </Stack>
  );
}

/** Nothing connected yet: the apps people already use, and what linking one does. "Connect an app" follows. */
function ConnectionsIntroduction(props: Readonly<{ t: Translate }>): React.ReactElement {
  const surface = useSurfaceContext();
  const providerPluginIds = React.useMemo(() => currentProviderSetupOperations(
    surface.targetedContributions,
    surface.targetedContributions?.target.pluginId ?? '',
  ).map((operation) => operation.contributor.pluginId), [surface.targetedContributions]);
  return (
    <ItemGroup surface="none" testID="channels-connections-introduction">
      <Row gap="medium" justify="center">
        {providerPluginIds.map((pluginId) => (
          <BrandMark key={pluginId} pluginId={pluginId}
            pixelSize={HAPPIER_COLLECTION_LIST_METRICS.catalogRow.identityMarkPx} externallyLabelled />
        ))}
      </Row>
      <EmptyState
        size="details"
        title={props.t('plugins.channels.surface.inviteTitle', 'Talk to your sessions from the apps your team already uses')}
        description={props.t(
          'plugins.channels.surface.inviteDescription',
          'Link a chat, a mailbox, a channel or an issue to a session. People there ask the agent and get its replies.',
        )}
      />
    </ItemGroup>
  );
}

/**
 * The daemon-served reading both Channels destinations share: the two live
 * Account Resources, parsed once, with each section's own availability.
 */
const EMPTY_CHANNELS_BINDINGS: readonly ChannelsBinding[] = Object.freeze([]);

function useDaemonChannelsResources(t: Translate) {
  const { resource: bindingsResource, refresh: refreshBindings } = useLivePluginResource(CHANNELS_BINDINGS_RESOURCE);
  const { resource, refresh } = useLivePluginResource(CHANNELS_CONNECTIONS_RESOURCE);
  const parsedBindings = React.useMemo(
    () => (bindingsResource.value === undefined ? undefined : parseBindingsResource(bindingsResource.value)),
    [bindingsResource.value],
  );
  const parsedConnections = React.useMemo(
    () => (resource.value === undefined ? undefined : parseConnectionsResource(resource.value)),
    [resource.value],
  );
  const connections = React.useMemo(
    () => sortConnectionsForDisplay(parsedConnections?.kind === 'ready' ? parsedConnections.connections : [], t),
    [parsedConnections, t],
  );
  const bindings = parsedBindings?.kind === 'ready' ? parsedBindings.bindings : EMPTY_CHANNELS_BINDINGS;
  const presentations = React.useMemo(
    () => buildBindingPresentations(bindings, connections, t),
    [bindings, connections, t],
  );
  const connectionsResource = React.useMemo<ResourcePresentation>(() => ({
    pending: resource.pending,
    freshness: resource.freshness,
    subscription: resource.subscription,
    ...(resource.error === undefined ? {} : { error: resource.error }),
  }), [resource.error, resource.freshness, resource.pending, resource.subscription]);
  const bindingsResourcePresentation = React.useMemo<ResourcePresentation>(() => ({
    pending: bindingsResource.pending,
    freshness: bindingsResource.freshness,
    subscription: bindingsResource.subscription,
    ...(bindingsResource.error === undefined ? {} : { error: bindingsResource.error }),
  }), [bindingsResource.error, bindingsResource.freshness, bindingsResource.pending, bindingsResource.subscription]);
  const connectionState: 'loading' | 'error' | 'ready' = resource.value === undefined || parsedConnections?.kind === 'invalid'
    ? resource.pending === 'initial' ? 'loading' : 'error'
    : 'ready';
  // Each section owns its own availability. A binding Resource failure leaves
  // connection management, provider setup, and ingress recovery reachable.
  const bindingsSectionState: BindingsSectionState = parsedBindings?.kind === 'invalid'
    ? { kind: 'error', description: parseResourceErrorMessage(parsedBindings.reason, t, 'binding') }
    : bindingsResource.value !== undefined
      ? BINDINGS_SECTION_READY
      : bindingsResource.pending === 'initial'
        ? { kind: 'loading' }
        : {
          kind: 'error',
          description: t(
            'plugins.channels.surface.bindingsErrorDescription',
            'Happier couldn’t read your linked conversations.',
          ),
        };
  return {
    connections,
    bindings,
    presentations,
    connectionsResource,
    bindingsResource: bindingsResourcePresentation,
    connectionState,
    bindingsRefusal: readChannelsCollectionRefusal(
      parsedBindings?.kind === 'invalid' ? parsedBindings.reason : undefined,
    ) ?? readChannelsCollectionRefusal(bindingsResource.error?.code),
    connectionsRefusal: readChannelsCollectionRefusal(
      parsedConnections?.kind === 'invalid' ? parsedConnections.reason : undefined,
    ) ?? readChannelsCollectionRefusal(resource.error?.code),
    connectionErrorDescription: parsedConnections?.kind === 'invalid'
      ? parseResourceErrorMessage(parsedConnections.reason, t) : undefined,
    bindingsSectionState,
    refreshBindings,
    refreshConnections: refresh,
  };
}

/**
 * Settings → Channels → Connections: the Account's bots. It keeps
 * connecting and managing a bot, connection-level recovery, and linking a
 * conversation (with its pairing step). Each linked conversation is managed on
 * the Channels page, which a finished link opens.
 */
function DaemonChannelsSurface(props: Readonly<{
  signal: AbortSignal;
  targetPluginId: string;
  expandedConnection: SettingsExpandedConnection;
}>): React.ReactElement {
  const t = usePluginTranslation();
  const theme = usePluginTheme();
  const channels = useDaemonChannelsResources(t);
  const hasIngressAttentionDemand = channels.connections.length > 0
    || channels.connectionState === 'error'
    || channels.connectionsResource.error !== undefined;
  const ingressAttention = useIngressAttentionRows(props.signal, hasIngressAttentionDemand);
  const machineRefusal = channels.bindingsRefusal ?? channels.connectionsRefusal;
  const collectionRefusal = machineRefusal ?? ingressAttention.collectionRefusal;
  const refresh = channels.refreshConnections;
  const refreshBindings = channels.refreshBindings;
  const refreshIngress = ingressAttention.refresh;
  const refreshPage = React.useCallback(async () => {
    refreshIngress();
    await Promise.all([refreshBindings(), refresh()]);
  }, [refresh, refreshBindings, refreshIngress]);
  const [linking, setLinking] = React.useState(false);
  const [expandedConnectionId, setExpandedConnectionId] = props.expandedConnection;
  const [pendingBindingConnection, setPendingBindingConnection] = React.useState<
    Readonly<{ connectionId: string; rejoined: boolean }> | undefined
  >();
  const [bindingCreateRequest, setBindingCreateRequest] = React.useState<
    Readonly<{ connectionId: string; requestId: number }> | undefined
  >();
  const onConnectionCreated = React.useCallback((connectionId: string, outcome: 'created' | 'rejoined') => {
    setPendingBindingConnection({ connectionId, rejoined: outcome === 'rejoined' });
    refresh();
  }, [refresh]);
  // The connection and binding Actions stay separate domain mutations; this
  // only composes their existing UI journeys: one direct next step that opens
  // the incumbent binding-create journey with the new connection selected.
  const onContinueCreatedConnection = React.useCallback((connectionId: string) => {
    setBindingCreateRequest((current) => ({
      connectionId,
      requestId: (current?.requestId ?? 0) + 1,
    }));
  }, []);
  const onBindingCreateOpened = React.useCallback(() => {
    setBindingCreateRequest(undefined);
    setPendingBindingConnection(undefined);
  }, []);
  const { openConversation } = useChannelsPageNavigation();
  // A finished pairing continues into review on the conversation's page, the
  // one owner of reviewing and turning on a saved binding.
  const onPairingCompleted = React.useCallback((bindingId: string) => {
    openConversation(channelsJustLinkedSubPath(bindingId, true));
  }, [openConversation]);
  const openCreatedConversation = React.useCallback((bindingId: string) => {
    openConversation(channelsJustLinkedSubPath(bindingId, false));
  }, [openConversation]);

  return (
    <Screen testID="channels-surface" safeArea>
      {/* The host page column owns the side and top edges, so the header sits where the page's loading identity drew it. */}
      <ScrollArea contentContainerStyle={{ paddingBottom: theme.spacing.large * 2 }}>
        <Stack gap="large" testID="channels-settings-content">
          {/* The page names itself the way Settings and its loading identity do (the mark, the page title, Run on in
              its row), so nothing moves or renames when the surface arrives. */}
          <PageHeader
            testID="channels-settings-header"
            title={t('plugins.channels.page.title', 'Channels')}
            // With nothing connected the introduction below says it, once.
            {...(channels.connectionState === 'ready' && channels.connections.length === 0 ? {} : {
              description: t(
                'plugins.channels.settings.description',
                'Talk to your sessions from Telegram, Slack, Discord, email and GitHub. People there never need Happier.',
              ),
            })}
            leading={<BrandMark size="medium" externallyLabelled />}
            actionsLayout="hang"
          />
          {collectionRefusal !== undefined ? (
            <ChannelsCollectionRefusalState
              code={collectionRefusal}
              source={machineRefusal === undefined ? 'account' : 'machine'}
              onRefresh={refreshPage}
              t={t}
            />
          ) : null}
          <ConnectionsContent
            ingressAttention={ingressAttention}
            connections={channels.connections}
            bindingPresentations={channels.presentations}
            connectionState={channels.connectionState}
            connectionErrorDescription={channels.connectionErrorDescription}
            collectionRefusal={channels.connectionsRefusal !== undefined}
            signal={props.signal}
            targetPluginId={props.targetPluginId}
            resource={channels.connectionsResource}
            expandedConnectionId={expandedConnectionId}
            onExpand={(connectionId) => {
              setExpandedConnectionId((current) => current === connectionId ? undefined : connectionId);
            }}
            onConnectionCreated={onConnectionCreated}
            createdConnectionId={pendingBindingConnection?.connectionId}
            createdConnectionRejoined={pendingBindingConnection?.rejoined}
            onContinueCreatedConnection={onContinueCreatedConnection}
            beforeConnectApp={(
              <SettingsConversationsSection
                presentations={channels.presentations}
                connections={channels.connections}
                sectionState={channels.bindingsSectionState}
                collectionRefusal={channels.bindingsRefusal !== undefined}
                linking={linking}
                onOpen={openConversation}
                t={t}
              >
                {/* With nothing connected the section's own line says what comes first; no link can succeed yet. */}
                {channels.bindingsSectionState.kind === 'ready' && channels.connections.length > 0 ? (
                  <BindingCreateJourney
                    connections={channels.connections}
                    resource={channels.bindingsResource}
                    signal={props.signal}
                    onRefresh={channels.refreshBindings}
                    onPairingCompleted={onPairingCompleted}
                    onOpenCreated={openCreatedConversation}
                    openRequest={bindingCreateRequest}
                    onOpenConsumed={onBindingCreateOpened}
                    openerShownAbove={pendingBindingConnection !== undefined}
                    onManageConnection={setExpandedConnectionId}
                    onOpenChange={setLinking}
                    t={t}
                  />
                ) : null}
              </SettingsConversationsSection>
            )}
            onRefresh={refresh}
            t={t}
          />
          <IngressAttentionControls
            attentionRows={ingressAttention}
            recoveryActionsAvailable
            bindings={channels.bindingsSectionState.kind === 'ready' ? channels.bindings : undefined}
            connections={channels.connections}
            t={t}
          />
        </Stack>
      </ScrollArea>
    </Screen>
  );
}

/** The Channels page served by the daemon: every conversation, and its editing. */
function DaemonChannelsPageSurface(props: Readonly<{
  signal: AbortSignal;
  subPath: string | undefined;
  targetPluginId: string;
}>): React.ReactElement {
  const t = usePluginTranslation();
  const channels = useDaemonChannelsResources(t);
  const refreshBindings = channels.refreshBindings;
  const refreshConnections = channels.refreshConnections;
  const refreshPage = React.useCallback(async () => {
    await Promise.all([refreshBindings(), refreshConnections()]);
  }, [refreshBindings, refreshConnections]);
  const location = React.useMemo(() => readChannelsPageLocation(props.subPath), [props.subPath]);
  return (
    <OnlineBindingsContent
      presentations={channels.presentations}
      resource={channels.bindingsResource}
      sectionState={channels.bindingsSectionState}
      onRefresh={refreshPage}
      location={location}
      connections={channels.connections}
      connectionsState={channels.connectionState}
      collectionReadSource="machine"
      bindingsRefusal={channels.bindingsRefusal}
      connectionsRefusal={channels.connectionsRefusal}
      connectionsResource={channels.connectionsResource}
      onRefreshConnections={channels.refreshConnections}
      targetPluginId={props.targetPluginId}
      signal={props.signal}
      t={t}
    />
  );
}

function sessionBindingAttentionTitle(
  reason: ConversationSessionBindingAttentionReasonV1,
  t: Translate,
): string {
  switch (reason) {
    case 'connectionUnavailable':
      return t(
        'plugins.channels.session.attentionConnectionUnavailable',
        'This conversation has no current integration connection',
      );
    case 'providerCredentialInvalid':
      return t(
        'plugins.channels.surface.providerCredentialInvalid',
        'Sign-in needed',
      );
    case 'providerPermissionMissing':
      return t(
        'plugins.channels.surface.providerPermissionMissing',
        'Provider permission needs attention',
      );
    case 'providerConfigurationInvalid':
      return t(
        'plugins.channels.surface.providerConfigurationInvalid',
        'Provider configuration needs attention',
      );
    case 'pollBlocked':
      return t('plugins.channels.surface.pollBlocked', 'Connection needs attention');
    case 'connectionDeleting':
      return t(
        'plugins.channels.session.attentionConnectionDeleting',
        'This conversation’s connection is being deleted',
      );
    case 'connectionDisabled':
      return t(
        'plugins.channels.session.attentionConnectionDisabled',
        'This conversation’s connection is turned off',
      );
    case 'bindingDisabled':
      return t(
        'plugins.channels.session.attentionBindingDisabled',
        'This conversation is paused',
      );
    case 'deliveryFailed':
      return t('plugins.channels.session.attentionDeliveryFailed', 'A delivery needs attention');
    case 'transcriptHistoryGap':
      return t(
        'plugins.channels.surface.historyGapTitle',
        'Conversation history may be incomplete',
      );
  }
}

/**
 * The session tab's ways into the Channels page, the one owner of the link journey and of everything a
 * conversation can be set to: this conversation (`subPath: bindingId`), or the link journey, optionally on
 * one bot (`link/<connectionId>`).
 */
function useOpenChannelsPage(): Readonly<{
  open: (subPath: string) => Promise<boolean>;
}> {
  const hostApi = usePluginHostApi();
  return React.useMemo(() => ({
    open: async (subPath: string) => {
      try {
        await hostApi.openSurface({
          pluginId: CONVERSATION_CORE_PLUGIN_ID_V1,
          localId: CHANNELS_PAGE_VIEW_ID,
        }, undefined, { subPath });
        return true;
      } catch {
        return false;
      }
    },
  }), [hostApi]);
}

/**
 * The Session tab's exit to this conversation on the Channels page, where its policy is edited.
 * Pause, Resume and Unlink are the page's own actions and sit beside it in the open row.
 */
function OpenInChannelsAction(props: Readonly<{
  bindingId: string;
  variant?: 'secondary' | 'plain';
  testID?: string;
  t: Translate;
}>): React.ReactElement {
  const page = useOpenChannelsPage();
  const [unavailable, setUnavailable] = React.useState(false);
  const open = React.useCallback(() => {
    setUnavailable(false);
    void page.open(props.bindingId).then((opened) => { if (!opened) setUnavailable(true); });
  }, [page, props.bindingId]);
  return (
    <Stack gap="small">
      <Button
        testID={props.testID ?? `channels-session-conversation-open:${props.bindingId}`}
        variant={props.variant ?? 'plain'}
        title={props.t('plugins.channels.session.openInChannels', 'Open in Channels')}
        onPress={open}
      />
      {unavailable ? (
        <Status
          testID={`channels-session-conversation-open-unavailable:${props.bindingId}`}
          tone="warning"
          label={props.t(
            'plugins.channels.session.openInChannelsUnavailable',
            'Channels could not be opened here. Open Channels from the sidebar to review this conversation.',
          )}
        />
      ) : null}
    </Stack>
  );
}

function SessionProjectionNoticeDismissAction(props: Readonly<{
  attention: ConversationSessionBindingAttentionV1;
  onRefresh: () => void;
  t: Translate;
}>): React.ReactElement {
  const action = useExecutePluginAction(
    CONVERSATION_MANAGEMENT_ACTION_IDS_V1.sessionProjectionNoticeDismiss,
  );
  const busy = action.execution.status === 'pending';
  const accept = React.useCallback(async () => {
    if (props.attention.reason !== 'transcriptHistoryGap'
      || props.attention.bindingRevision === undefined
      || props.attention.frontierRevision === undefined
      || busy) return;
    const settled = await action.execute({
      bindingId: props.attention.bindingId,
      expectedBindingRevision: props.attention.bindingRevision,
      expectedFrontierRevision: props.attention.frontierRevision,
    });
    if (settled.status === 'success') props.onRefresh();
  }, [action, busy, props]);
  return (
    <Stack gap="small">
      <Button
        testID={`channels-session-transcript-notice-dismiss:${props.attention.bindingId}`}
        variant="secondary"
        title={busy
          ? props.t('plugins.channels.surface.historyGapBaselineAccepting', 'Dismissing notice…')
          : props.t('plugins.channels.surface.historyGapBaselineAccept', 'Dismiss notice')}
        accessibilityLabel={props.t(
          'plugins.channels.surface.historyGapBaselineAccept',
          'Dismiss notice',
        )}
        busy={busy}
        disabled={busy || action.execution.status === 'outcomeUnknown'}
        onPress={() => { void accept(); }}
      />
      {action.execution.status === 'error' || action.execution.status === 'outcomeUnknown' ? (
        <Status
          tone="warning"
          label={props.t(
            'plugins.channels.surface.historyGapBaselineUnknownTitle',
            'Could not confirm notice dismissal',
          )}
          action={<Action.Refresh title={props.t('plugins.channels.surface.refresh', 'Refresh')} onRefresh={props.onRefresh} />}
        />
      ) : null}
    </Stack>
  );
}

/*
 * The Session tab (plugin tabs round 2, lab `plugin-tabs` X1 / XP / XL / XE / ST).
 *
 * The conversations bound to THIS Session, grouped by what they are doing — Needs you, Live, Paused, the
 * Agents roster's grammar — so the state is said once per group and the rows carry identity only: the
 * provider's mark, the conversation, and "Provider · bot". Only a needs-you row speaks: its cause and its
 * one recovery. Pressing a row opens it in place with what it hears and gets, and the page's own actions
 * (Pause / Resume, Open in Channels, Unlink): the same writers the Channels page calls with the same
 * revision, so there is no second mutation path. The header "+" opens Channels' link journey on a bot.
 */

type SessionConversationGroup = ReturnType<typeof classifySessionConversation>;

type SessionConversationRowModel = Readonly<{
  presentation: BindingPresentation;
  attention?: ConversationSessionBindingAttentionV1;
  lastDelivery?: ConversationSessionLastDeliveryV1;
  group: SessionConversationGroup;
}>;

function buildSessionConversationSections(
  presentations: readonly BindingPresentation[],
  attentionByBindingId: ReadonlyMap<string, ConversationSessionBindingAttentionV1>,
  lastDeliveries: ReadonlyMap<string, ConversationSessionLastDeliveryV1>,
  t: Translate,
): readonly ListSectionData<SessionConversationRowModel>[] {
  const groups: Record<SessionConversationGroup, SessionConversationRowModel[]> = { need: [], live: [], paused: [] };
  for (const presentation of presentations) {
    const attention = attentionByBindingId.get(presentation.binding.bindingId);
    const lastDelivery = lastDeliveries.get(presentation.binding.bindingId);
    const group = classifySessionConversation(presentation.binding, attention);
    groups[group].push({
      presentation,
      group,
      ...(attention === undefined ? {} : { attention }),
      ...(lastDelivery === undefined ? {} : { lastDelivery }),
    });
  }
  const titles: Record<SessionConversationGroup, string> = {
    need: t('plugins.channels.session.groupNeedsYou', 'Needs you'),
    live: t('plugins.channels.session.groupLive', 'Live'),
    paused: t('plugins.channels.session.groupPaused', 'Paused'),
  };
  return (['need', 'live', 'paused'] as const)
    .filter((group) => groups[group].length > 0)
    .map((group) => ({ key: group, title: titles[group], count: groups[group].length, data: groups[group] }));
}

function sessionConversationRowKey(row: SessionConversationRowModel): string {
  return row.presentation.binding.bindingId;
}

/** Pause / Resume and Unlink: the Channels page's own writers, at the revision the tab already holds. */
function SessionConversationActions(props: Readonly<{
  row: SessionConversationRowModel;
  onRefresh: () => void;
  t: Translate;
}>): React.ReactElement {
  const { t } = props;
  const { binding } = props.row.presentation;
  const title = bindingEndpointLabel(binding, t);
  const remove = useExecutePluginAction(CONVERSATION_MANAGEMENT_ACTION_IDS_V1.bindingDelete);
  const unlink = React.useCallback(async () => {
    const settled = await remove.execute({ bindingId: binding.bindingId, expectedRevision: binding.revision });
    if (settled.status === 'success') props.onRefresh();
  }, [binding.bindingId, binding.revision, props, remove]);
  const failed = remove.execution.status === 'outcomeUnknown'
    || (remove.execution.status === 'error' && !isPluginActionConfirmationDeclined(remove.execution));

  return (
    <Stack gap="small">
      <Row gap="small" align="center">
        <SessionConversationEnabledAction row={props.row} onRefresh={props.onRefresh} t={t} />
        <OpenInChannelsAction
          bindingId={binding.bindingId}
          testID={`channels-session-conversation-peek-open:${binding.bindingId}`}
          t={t}
        />
        <Stack style={{ flex: 1 }} />
        <Button
          testID={`channels-session-conversation-unlink:${binding.bindingId}`}
          variant="plain"
          title={t('plugins.channels.session.unlink', 'Unlink')}
          accessibilityLabel={t('plugins.channels.session.unlinkNamed', 'Unlink {name}', { name: title })}
          busy={remove.execution.status === 'pending'}
          onPress={() => { void unlink(); }}
        />
      </Row>
      {failed ? (
        <Action.Failure execution={remove.execution}
          onRetry={props.onRefresh} retryLabel={t('plugins.channels.surface.refresh', 'Refresh')}
        />
      ) : null}
    </Stack>
  );
}

function SessionConversationEnabledAction(props: Readonly<{
  row: SessionConversationRowModel;
  onRefresh: () => void;
  t: Translate;
}>): React.ReactElement {
  const { t, row, onRefresh } = props;
  const { binding } = row.presentation;
  const paused = row.group === 'paused';
  const action = useExecutePluginAction(CONVERSATION_MANAGEMENT_ACTION_IDS_V1.bindingSetEnabled);
  const failed = action.execution.status === 'outcomeUnknown'
    || (action.execution.status === 'error' && !isPluginActionConfirmationDeclined(action.execution));
  return <Stack gap="xsmall">
    <Button
      testID={`channels-session-conversation-${paused ? 'resume' : 'pause'}:${binding.bindingId}`}
      variant="secondary"
      title={paused ? t('plugins.channels.session.resume', 'Resume') : t('plugins.channels.session.pause', 'Pause')}
      busy={action.execution.status === 'pending'}
      onPress={async () => {
        const settled = await action.execute({ bindingId: binding.bindingId, expectedRevision: binding.revision, enabled: paused });
        if (settled.status === 'success') onRefresh();
      }}
    />
    {failed ? <Action.Failure execution={action.execution}
      onRetry={onRefresh} retryLabel={t('plugins.channels.surface.refresh', 'Refresh')} /> : null}
  </Stack>;
}

/** What the conversation is to this session, in words: calm label/value pairs, then its actions. */
function SessionConversationPeek(props: Readonly<{
  row: SessionConversationRowModel;
  offline: boolean;
  onRefresh: () => void;
  t: Translate;
}>): React.ReactElement {
  const { t } = props;
  const { binding, connection } = props.row.presentation;
  const { locale } = useSurfaceContext();
  const approvals = bindingApprovalSummary(binding, t);
  const lastDelivery = props.row.lastDelivery;
  const entries = [
    { label: t('plugins.channels.session.hears', 'Hears'), value: bindingInputModeLabel(binding.inputMode, t) },
    { label: t('plugins.channels.session.gets', 'Gets'), value: bindingDeliveryModeLabel(binding.deliveryMode, t) },
    ...(approvals === undefined ? [] : [{ label: t('plugins.channels.session.approvals', 'Approvals'), value: approvals }]),
    ...(connection === undefined ? [] : [{
      label: t('plugins.channels.session.bot', 'Bot'),
      value: `${connectionLabel(connection)} · ${connectionStatus(connection, t).label}`,
      ...(channelsStatusNeedsYou(connectionStatus(connection, t).tone) ? { tone: connectionStatus(connection, t).tone } : {}),
    }]),
    ...(lastDelivery === undefined ? [] : [{
      label: t('plugins.channels.session.lastReply', 'Last reply'),
      value: lastDelivery.outcome === 'notDelivered'
        ? t('plugins.channels.session.lastReplyNotDelivered', 'Not delivered · {time}', { time: formatConversationTime(lastDelivery.atMs, locale) })
        : lastDelivery.outcome === 'pending'
          ? t('plugins.channels.session.lastReplySending', 'Sending · {time}', { time: formatConversationTime(lastDelivery.atMs, locale) })
          : formatConversationTime(lastDelivery.atMs, locale),
      ...(lastDelivery.outcome === 'notDelivered' ? { tone: 'warning' as const } : {}),
    }]),
  ];
  return (
    <Stack gap="medium" testID={`channels-session-conversation-peek:${binding.bindingId}`}>
      <Metadata entries={entries} />
      {props.offline ? (
        <OpenInChannelsAction bindingId={binding.bindingId} variant="secondary" testID={`channels-session-conversation-peek-open:${binding.bindingId}`} t={t} />
      ) : (
        <SessionConversationActions row={props.row} onRefresh={props.onRefresh} t={t} />
      )}
    </Stack>
  );
}

function SessionConversationRow(props: Readonly<{
  row: SessionConversationRowModel;
  expanded: boolean;
  offline: boolean;
  onToggle: (bindingId: string) => void;
  onRefresh: () => void;
  t: Translate;
}>): React.ReactElement {
  const { t, row } = props;
  const { binding, connection } = row.presentation;
  const resolveProviderDisplayName = useConversationProviderDisplayNameResolver();
  const title = bindingEndpointLabel(binding, t);
  const subtitle = connection === undefined
    ? bindingAudienceLabel(binding.endpoint.audience, t)
    : `${resolveProviderDisplayName(connection.providerPluginId) ?? t('plugins.channels.surface.providerFallback', 'Integration provider')} · ${connectionLabel(connection)}`;
  const attention = row.group === 'need' ? row.attention : undefined;
  const { locale } = useSurfaceContext();
  // The trailing time is the latest reply sent (lab XA); a paused conversation shows none.
  const lastReply = row.group === 'paused' || row.lastDelivery === undefined
    ? undefined
    : formatConversationTime(row.lastDelivery.atMs, locale);
  // Part of the row, so the reason and its way out stand under the name they belong to.
  const attentionNotice = attention === undefined ? undefined : (
    <Stack gap="small" testID={`channels-session-conversation-attention:${binding.bindingId}`}>
      <Row gap="xsmall" align="center">
        <Icon name="warning" size="small" tone="warning" />
        <Text variant="micro" tone="warning" value={sessionBindingAttentionTitle(attention.reason, t)} />
      </Row>
      {attention.reason === 'transcriptHistoryGap'
        ? <SessionProjectionNoticeDismissAction attention={attention} onRefresh={props.onRefresh} t={t} />
        : <OpenInChannelsAction bindingId={binding.bindingId} variant="secondary" t={t} />}
    </Stack>
  );
  return (
    <List.Item
      testID={`channels-session-conversation:${binding.bindingId}`}
      {...(lastReply === undefined ? {} : { detail: lastReply })}
      title={title}
      titleNumberOfLines={1}
      subtitle={subtitle}
      subtitleNumberOfLines={1}
      accessory={!props.offline && !props.expanded && row.group === 'paused'
        ? <SessionConversationEnabledAction row={row} onRefresh={props.onRefresh} t={t} />
        : attentionNotice}
      accessoryBelow={attentionNotice !== undefined}
      accessoryOutsidePressable
      accessibilityLabel={title}
      accessibilityHint={attention === undefined ? subtitle : `${subtitle}. ${sessionBindingAttentionTitle(attention.reason, t)}`}
      icon={connection === undefined
        ? <Icon name="conversations" size="small" tone="secondary" />
        : <BrandMark pluginId={connection.providerPluginId} size="small" externallyLabelled />}
      onPress={() => { props.onToggle(binding.bindingId); }}
      expanded={props.expanded}
      expandedContent={<SessionConversationPeek row={row} offline={props.offline} onRefresh={props.onRefresh} t={t} />}
    />
  );
}

function SessionConversationLinkControl(props: Readonly<{
  sessionId: string;
  t: Translate;
}>): React.ReactElement {
  const page = useOpenChannelsPage();
  return (
    <IconButton
      testID="channels-session-conversations-link"
      accessibilityLabel={props.t('plugins.channels.session.link', 'Link a conversation')}
      icon={<Icon name="add" size="medium" tone="neutral" />}
      onPress={() => { void page.open(channelsLinkSubPath({ sessionId: props.sessionId })); }}
    />
  );
}

/** Retained rows at full strength under one freshness line (pane-states), never a banner over them. */
function SessionConversationsFreshness(props: Readonly<{
  resource: ResourcePresentation;
  offline: boolean;
  onRefresh: () => void;
  t: Translate;
}>): React.ReactElement | null {
  const { t, resource } = props;
  const prefix = 'channels-session-conversations-resource';
  if (props.offline) {
    return (
      <FreshnessLine
        testID={`${prefix}-offline`}
        tone="warning"
        reason={t(
          'plugins.channels.session.offlineReason',
          'Channels isn’t reachable. Names and pauses are from your account; bots and actions come back with it.',
        )}
        action={{ label: t('plugins.channels.surface.tryAgain', 'Try again'), onPress: props.onRefresh }}
      />
    );
  }
  if (!resourceFreshnessNoticeApplies(resource)) return null;
  if (resource.pending === 'refresh') {
    return (
      <FreshnessLine
        testID={`${prefix}-refreshing`}
        busy
        reason={t('plugins.channels.session.refreshing', 'Refreshing…')}
      />
    );
  }
  const stale = resource.freshness === 'stale' || resource.error !== undefined;
  return (
    <FreshnessLine
      testID={stale ? `${prefix}-stale` : `${prefix}-live-updates-ended`}
      tone="warning"
      reason={stale
        ? t('plugins.channels.session.staleReason', 'Showing the last known conversations')
        : t('plugins.channels.session.liveUpdatesEndedReason', 'Live updates stopped')}
      action={{
        label: stale ? t('plugins.channels.surface.tryAgain', 'Try again') : t('plugins.channels.surface.refresh', 'Refresh'),
        onPress: props.onRefresh,
      }}
    />
  );
}

function SessionConversationsEmpty(props: Readonly<{
  sessionId: string;
  t: Translate;
}>): React.ReactElement {
  const { locale } = useSurfaceContext();
  const { t } = props;
  const page = useOpenChannelsPage();
  const providerNames = useInstalledProviderNames();
  return (
    <EmptyState
      testID="channels-session-conversations-empty"
      icon="send"
      title={providerNames.length === 0
        ? t('plugins.channels.session.emptyInviteTitle', 'Talk to this session from your chats')
        : t('plugins.channels.session.emptyInviteTitleProviders', 'Talk to this session from {providers}', {
          providers: formatNameList(providerNames, { locale, type: 'disjunction' }),
        })}
      description={t(
        'plugins.channels.session.emptyInviteLinkDescription',
        'Link a chat, a mailbox, a channel or an issue to this session. Messages arrive here, and replies go back.',
      )}
      action={(
        <Button
          testID="channels-session-conversations-empty-link"
          variant="primary"
          title={t('plugins.channels.session.link', 'Link a conversation')}
          onPress={() => { void page.open(channelsLinkSubPath({ sessionId: props.sessionId })); }}
        />
      )}
    />
  );
}

function SessionBindingSelectionActions(props: Readonly<{
  presentations: readonly BindingPresentation[];
  resource: ResourcePresentation;
  onRefresh: () => void;
}>): React.ReactElement {
  const enablement = useExecutePluginAction(CONVERSATION_MANAGEMENT_ACTION_IDS_V1.bindingSetEnabled);
  const deletion = useExecutePluginAction(CONVERSATION_MANAGEMENT_ACTION_IDS_V1.bindingDelete);
  const bindings = React.useMemo(() => props.presentations.map(({ binding }) => binding), [props.presentations]);
  return <BindingSelectionActions bindings={bindings} setEnabled={enablement.execute} unlink={deletion.execute}
    resource={props.resource} onRefresh={props.onRefresh}
    onReconciled={() => { enablement.reset(); deletion.reset(); }} />;
}

/** The tab itself: one composition for the daemon read and the Account-local read. */
function SessionConversationsTab(props: Readonly<{
  /** The Session this tab belongs to; linking from here keeps it. */
  sessionId: string;
  presentations: readonly BindingPresentation[];
  attentionByBindingId: ReadonlyMap<string, ConversationSessionBindingAttentionV1>;
  lastDeliveries: ReadonlyMap<string, ConversationSessionLastDeliveryV1>;
  resource: ResourcePresentation;
  offline: boolean;
  inInspector: boolean;
  onRefresh: () => void;
}>): React.ReactElement {
  const t = usePluginTranslation();
  const bodyHeight = useWidgetPresentation()?.geometry?.height;
  const { presentations, attentionByBindingId } = props;
  const selection = useListMultiSelectionController({ scopeKey: props.sessionId, rows: 'collection', enabled: !props.offline });
  const [expandedId, setExpandedId] = React.useState<string | null>(null);
  const onToggle = React.useCallback((bindingId: string) => {
    setExpandedId((current) => (current === bindingId ? null : bindingId));
  }, []);
  const sections = React.useMemo(
    () => buildSessionConversationSections(presentations, attentionByBindingId, props.lastDeliveries, t),
    [attentionByBindingId, presentations, props.lastDeliveries, t],
  );
  const needsYou = sections.find((section) => section.key === 'need')?.count ?? 0;
  const headerActions = React.useMemo(
    () => <SessionConversationLinkControl sessionId={props.sessionId} t={t} />,
    [props.sessionId, t],
  );
  const header = (
    <PaneHeaderContent
      line={[
        ...(needsYou > 0 ? [{ text: t('plugins.channels.session.needsYouCount', '{count} needs you', { count: needsYou }), attention: true as const }] : []),
        presentations.length === 1
          ? t('plugins.channels.session.oneConversation', '1 conversation')
          : t('plugins.channels.session.conversationsCount', '{count} conversations', { count: presentations.length }),
      ]}
      actions={headerActions}
    />
  );
  const renderRow = (row: SessionConversationRowModel) => (
    <SessionConversationRow
      row={row}
      expanded={expandedId === row.presentation.binding.bindingId}
      offline={props.offline}
      onToggle={onToggle}
      onRefresh={props.onRefresh}
      t={t}
    />
  );
  const empty = presentations.length === 0
    ? <SessionConversationsEmpty sessionId={props.sessionId} t={t} />
    : null;
  const freshness = <SessionConversationsFreshness resource={props.resource} offline={props.offline} onRefresh={props.onRefresh} t={t} />;
  const listLabel = t('plugins.channels.session.title', 'External conversations');
  const rowsProps = {
    sections, keyForItem: sessionConversationRowKey, renderItem: renderRow,
    accessibilityLabel: listLabel, testID: 'channels-session-conversations-list',
  };
  const listProps = (props.offline ? rowsProps : {
    ...rowsProps,
    selection: { multiple: { store: selection,
      isItemSelectable: (row: SessionConversationRowModel) => row.presentation.binding.deletionState === 'none' } },
    accessibilityPattern: 'grid' as const,
    footer: <SessionBindingSelectionActions
      presentations={presentations} resource={props.resource} onRefresh={props.onRefresh} />,
  }) satisfies ListProps<SessionConversationRowModel>;
  if (props.inInspector) {
    return (
      <Stack gap="none" testID="channels-session-conversations">
        {header}
        {empty ?? (
          <>
            {freshness}
            <List {...listProps} density="flush" pageLayout={conversationIndexPageLayout} />
          </>
        )}
      </Stack>
    );
  }
  if (empty !== null) {
    return (
      <Screen testID="channels-session-conversations" safeArea style={bodyHeight === undefined ? undefined : { height: bodyHeight }}>
        {header}
        {empty}
      </Screen>
    );
  }
  return (
    <Screen testID="channels-session-conversations" safeArea style={bodyHeight === undefined ? undefined : { height: bodyHeight }}>
      {header}
      <List {...listProps} style={{ flex: 1 }} header={freshness} />
    </Screen>
  );
}

const NO_ATTENTION: ReadonlyMap<string, ConversationSessionBindingAttentionV1> = new Map();

function SessionConversationsSurface(props: Readonly<{
  sessionId: string;
  inInspector: boolean;
}>): React.ReactElement {
  const t = usePluginTranslation();
  const { resource, refresh } = useLivePluginResource(CHANNELS_SESSION_CONVERSATIONS_RESOURCE);
  const sessionConversations = React.useMemo(
    () => (resource.value === undefined ? undefined : parseSessionConversationsResource(resource.value)),
    [resource.value],
  );
  const parsed = sessionConversations?.bindings;
  const connections = sessionConversations?.connections ?? null;
  const presentations = React.useMemo(() => buildBindingPresentations(
    parsed?.kind === 'ready' ? parsed.bindings : [],
    connections ?? [],
    t,
  ), [connections, parsed, t]);
  const attentionByBindingId = React.useMemo(() => new Map(
    (sessionConversations?.attention ?? []).map((entry) => [entry.bindingId, entry] as const),
  ), [sessionConversations]);

  if (parsed === undefined && resource.pending === 'initial') {
    return (
      <LoadingState
        testID="channels-session-conversations-loading"
        rows={3}
        title={t('plugins.channels.session.loadingTitle', 'Loading external conversations')}
      />
    );
  }
  if (parsed === undefined || parsed.kind === 'invalid') {
    return (
      <ErrorState
        testID="channels-session-conversations-error"
        kind="unavailable"
        title={t('plugins.channels.session.errorTitle', 'External conversations are unavailable')}
        description={parsed !== undefined
          ? parseResourceErrorMessage(parsed.reason, t, 'binding')
          // The computer's Account may not read this session, or its access check failed for now: one code says both.
          : [resource.error?.code, ...resource.error?.diagnostics ?? []].includes('plugin_resource_session_access_unavailable')
            ? t('plugins.channels.session.errorOtherComputerDescription', 'If the computer selected here belongs to someone else, choose one of your own.')
            : undefined}
        action={(
          <Action.Refresh
            title={t('plugins.channels.surface.tryAgain', 'Try again')}
            onRefresh={refresh}
          />
        )}
      />
    );
  }
  return (
    <SessionConversationsTab
      sessionId={props.sessionId}
      presentations={presentations}
      attentionByBindingId={attentionByBindingId}
      lastDeliveries={sessionConversations?.lastDeliveries ?? NO_LAST_DELIVERIES}
      resource={resource}
      offline={false}
      inInspector={props.inInspector}
      onRefresh={refresh}
    />
  );
}

/**
 * The same tab from the Account-local rows while the daemon Resource is unreachable: names, audience and
 * pause stay; bots, causes and actions wait for Channels (lab ST, machine offline).
 */
function AccountLocalSessionConversationsSurface(props: Readonly<{
  sessionId: string;
  signal: AbortSignal;
  inInspector: boolean;
}>): React.ReactElement {
  const t = usePluginTranslation();
  const dataClient = usePluginUiDataClient();
  const collection = React.useMemo(() => dataClient.collection(CHANNEL_STATE_COLLECTION), [dataClient]);
  const { bindings, resource, refresh } = useAccountLocalBindingRows(collection, props.signal, props.sessionId);
  const presentations = React.useMemo(
    () => buildBindingPresentations(bindings ?? [], [], t),
    [bindings, t],
  );

  if (bindings === undefined && resource.pending === 'initial') {
    return <LoadingState testID="channels-session-conversations-loading" rows={3} title={t('plugins.channels.session.loadingTitle', 'Loading external conversations')} />;
  }
  if (bindings === undefined) {
    return <ErrorState
      testID="channels-session-conversations-error"
      kind="unavailable"
      title={t('plugins.channels.session.errorTitle', 'External conversations are unavailable')}
      action={<Action.Refresh title={t('plugins.channels.surface.tryAgain', 'Try again')} onRefresh={refresh} />}
    />;
  }
  return (
    <SessionConversationsTab
      sessionId={props.sessionId}
      presentations={presentations}
      attentionByBindingId={NO_ATTENTION}
      lastDeliveries={NO_LAST_DELIVERIES}
      resource={resource}
      offline
      inInspector={props.inInspector}
      onRefresh={refresh}
    />
  );
}

function SessionConversationsAvailabilitySurface(props: Readonly<{
  sessionId: string;
  signal: AbortSignal;
  inInspector: boolean;
}>): React.ReactElement {
  const { resource } = useLivePluginResource(CHANNELS_SESSION_CONVERSATIONS_RESOURCE);
  return isHostMethodCurrentlyUnavailable(resource.error)
    ? <AccountLocalSessionConversationsSurface {...props} />
    : <SessionConversationsSurface sessionId={props.sessionId} inInspector={props.inInspector} />;
}


/**
 * Settings presentation for a mount that CAN serve daemon Resources.
 *
 * Structural capability answers “could this mount ever read a Resource”;
 * it cannot answer “can it right now”. This component consumes the second,
 * current fact from the canonical Resource owner — the same shared entry the
 * daemon surface below reads, so observing it costs no extra read — and hands
 * an actual outage the direct Account-Collection editor the offline vertical
 * exists for. Keeping the subscription HERE is what preserves recovery: the
 * store's own watch retry re-establishes and re-reads when the daemon returns,
 * which would stop if the only subscriber unmounted with the daemon surface.
 */
function ChannelsAccountSettingsSurface(props: Readonly<{
  signal: AbortSignal;
  targetPluginId: string;
  subPath: string | undefined;
}>): React.ReactElement {
  const { resource } = useLivePluginResource(CHANNELS_BINDINGS_RESOURCE);
  // Held above both, so the row a person opened stays open when the computer goes or comes back.
  const expandedConnection = useSettingsExpandedConnection(props.subPath);
  if (isHostMethodCurrentlyUnavailable(resource.error)) {
    return <AccountLocalBindingsSurface signal={props.signal} expandedConnection={expandedConnection} resourceError={resource.error} />;
  }
  return <DaemonChannelsSurface signal={props.signal} targetPluginId={props.targetPluginId} expandedConnection={expandedConnection} />;
}

/** Settings on a mount that never reads daemon Resources. */
function ChannelsAccountOnlySettingsSurface(props: Readonly<{ signal: AbortSignal; subPath: string | undefined }>): React.ReactElement {
  const expandedConnection = useSettingsExpandedConnection(props.subPath);
  return <AccountLocalBindingsSurface signal={props.signal} expandedConnection={expandedConnection} />;
}

/**
 * Resource availability has two distinct facts and this branch reads both.
 * `version().methods` is the mount's permanent structural contract, so a mount
 * that never installs `readResource` consumes the direct Account-local policy
 * vertical immediately. A mount that does install it may still be unable to
 * serve it right now; that current fact belongs to the call, and
 * `ChannelsAccountSettingsSurface` owns it.
 *
 * The mount is read BEFORE that capability branch: the Session destination and
 * the Settings page are two destinations of one artifact, and the Account-local
 * settings vertical is not a truthful fallback for a Session mount.
 */
/** The Channels page's own outage demotion, the same one Settings uses. */
function ChannelsPageAvailabilitySurface(props: Readonly<{
  signal: AbortSignal;
  subPath: string | undefined;
  targetPluginId: string;
}>): React.ReactElement {
  const { resource } = useLivePluginResource(CHANNELS_BINDINGS_RESOURCE);
  return isHostMethodCurrentlyUnavailable(resource.error)
    ? <AccountLocalChannelsPageSurface signal={props.signal} subPath={props.subPath} resourceError={resource.error} />
    : <DaemonChannelsPageSurface signal={props.signal} subPath={props.subPath} targetPluginId={props.targetPluginId} />;
}

export function ChannelsSurface(context: RenderContext): React.ReactElement {
  if (context.surface.mount.kind === 'embedded' && context.surface.mount.role === 'ephemeralInput') {
    return <NotificationDestinationPicker context={context} operations={currentProviderOperationsForRole(
      context.surface.targetedContributions, context.plugin.id, 'notificationDestinationSetup',
    )} />;
  }
  const target = context.surface.target;
  if (
    context.surface.mount.kind === 'destination'
    && context.surface.mount.destination.localId === CHANNELS_PAGE_VIEW_ID
  ) {
    return context.hostApi.version().methods.includes('readResource')
      ? <ChannelsPageAvailabilitySurface signal={context.signal} subPath={context.subPath} targetPluginId={context.plugin.id} />
      : <AccountLocalChannelsPageSurface signal={context.signal} subPath={context.subPath} />;
  }
  const isSessionConversationsMount = context.surface.mount.kind === 'destination'
    ? context.surface.mount.destination.localId === CHANNELS_SESSION_CONVERSATIONS_VIEW_ID
    : context.surface.mount.kind === 'embedded'
      && context.surface.mount.role === 'widget';
  if (
    isSessionConversationsMount
    && target.kind === 'session'
  ) {
    const inInspector = context.surface.mount.kind === 'destination'
      && context.launchInput === CHANNELS_SESSION_CONVERSATIONS_INSPECTOR_INPUT;
    const props = { sessionId: target.sessionId, signal: context.signal, inInspector };
    return context.hostApi.version().methods.includes('readResource')
      ? <SessionConversationsAvailabilitySurface {...props} />
      : <AccountLocalSessionConversationsSurface {...props} />;
  }
  if (!context.hostApi.version().methods.includes('readResource')) {
    return <ChannelsAccountOnlySettingsSurface signal={context.signal} subPath={context.subPath} />;
  }
  return (
    <ChannelsAccountSettingsSurface
      signal={context.signal}
      targetPluginId={context.plugin.id}
      subPath={context.subPath}
    />
  );
}

export const renderSurface: ReturnType<typeof defineUiSurface> = defineUiSurface(ChannelsSurface);
