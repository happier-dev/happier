import { ConnectedAccountActionFormOwnOrTeamSelectionV1Schema, ConnectedAccountActionFormSelectionV1Schema, QualifiedConnectedAccountRefSchema, type ConnectedAccountActionFormSelectionV1, type ConnectedAccountRef } from '@happier-dev/plugin-sdk/connected-accounts';
import { GITHUB_EVENT_SETUP_ACTIONS_V1 } from '@happier-dev/plugin-sdk/events';
import { defineProtocolLiteral, defineProtocolNumber, defineProtocolObject, defineProtocolString, defineProtocolUnion, type ProtocolComposableSchema } from '@happier-dev/plugin-sdk/protocol';
import { GITHUB_CONNECTED_ACCOUNT_SERVICE } from '../connectedAccounts/service.js';
export { GITHUB_WEBHOOK_ACTION_ID, GITHUB_WEBHOOK_COMMENT_PERMISSION_ACTION_ID } from '@happier-dev/plugin-sdk/protocol';

export { GITHUB_CONNECTED_ACCOUNT_SERVICE } from '../connectedAccounts/service.js';
export const GITHUB_PLUGIN_ID = GITHUB_CONNECTED_ACCOUNT_SERVICE.pluginId;
export const GITHUB_CONNECTED_ACCOUNT_ID = GITHUB_CONNECTED_ACCOUNT_SERVICE.localId;
/** Declared host-access purpose for materializing the selected GitHub account. */
export const GITHUB_CONNECTED_ACCOUNT_PURPOSE = 'github-connected-account';
export const GITHUB_WEBHOOK_CONTRIBUTION_ID = 'github-events';
export const GITHUB_AUTOMATION_REPOSITORY_SETUP_ACTION_ID = GITHUB_EVENT_SETUP_ACTIONS_V1.repository;
export const GITHUB_DEPLOYMENT_REVIEW_SETUP_ACTION_ID = GITHUB_EVENT_SETUP_ACTIONS_V1.deploymentReview;
/** Host target-Action boundary for one repository-scoped checkpointed-pull attempt. */
export const GITHUB_AUTOMATION_REPOSITORY_SOURCE_ATTEMPT_ACTION_ID = 'automation/run-repository-event-source-attempt-v1';
/** Explicit user/host Action for replacing a pull history-gap marker with a current-head baseline. */
export const GITHUB_AUTOMATION_REPOSITORY_BASELINE_RESET_ACTION_ID = 'automation/reset-repository-event-baseline-v1';
/** The single long-lived checkpointed-pull observer for GitHub Automation Events. */
export const GITHUB_AUTOMATION_REPOSITORY_EVENT_BACKGROUND_SERVICE_ID = 'automation-repository-event-checkpointed-pull';
export const GITHUB_AUTOMATION_REPOSITORY_SOURCE_CONTRACT_VERSION = 1;
export const GITHUB_API_ORIGIN = 'https://api.github.com';
/** Takes only the pictures of a check comment. */
export const GITHUB_UPLOADS_ORIGIN = 'https://uploads.github.com';
export const GITHUB_UPLOADS_HOST_ACCESS = 'github-uploads';
export function githubRepositoryApiPath(repositoryId: string): string {
  return `/repositories/${encodeURIComponent(repositoryId)}`;
}

/** The fixed-ID request supplies repository identity; payload URLs only supply the number. */
export function readGithubIssueOrPullRequestNumberFromApiUrl(raw: string, kind: 'issues' | 'pulls'): number | null {
  const url = new URL(raw);
  if (url.origin !== GITHUB_API_ORIGIN) return null;
  const match = /^\/repos\/[^/]+\/[^/]+\/(issues|pulls)\/([1-9][0-9]*)$/u.exec(url.pathname);
  if (match?.[1] !== kind) return null;
  const number = Number(match[2]);
  return Number.isSafeInteger(number) ? number : null;
}

export const GITHUB_API_VERSION = '2026-03-10';
export const GithubRepositorySourceConfigV1Schema = defineProtocolObject({
  v: defineProtocolLiteral(1),
  repositoryId: defineProtocolString({ minLength: 1, maxLength: 512, pattern: '^[1-9][0-9]*$' }),
  owner: defineProtocolString({ minLength: 1, maxLength: 256 }),
  name: defineProtocolString({ minLength: 1, maxLength: 256 }),
  nameWithOwner: defineProtocolString({ minLength: 3, maxLength: 512 }),
}, { policy: 'closed' });
function defineGithubRepositorySourceConfig<T>(credentialRef: ProtocolComposableSchema<T>) {
  return defineProtocolObject({ v: defineProtocolLiteral(1), credentialRef, repository: GithubRepositorySourceConfigV1Schema }, { policy: 'closed' });
}

/** Preview publication has the same personal credential contract as its Triage binding. */
export const GithubPreviewPublicationSourceConfigV1Schema = defineGithubRepositorySourceConfig(QualifiedConnectedAccountRefSchema);
export const GithubAutomationRepositorySourceConfigV1Schema = defineGithubRepositorySourceConfig(ConnectedAccountActionFormOwnOrTeamSelectionV1Schema);
/** Known media locations for cooperative network disclosure, not a redirect allowlist. */
export const GITHUB_PRIVATE_MEDIA_HOST_SUFFIXES_V1 = Object.freeze([
  'actions.githubusercontent.com', 'blob.core.windows.net', 'release-assets.githubusercontent.com',
]);
export type GithubRepositorySourceConfigV1 = Readonly<{
  v: 1;
  repositoryId: string;
  owner: string;
  name: string;
  nameWithOwner: string;
}>;

/** Provider-private source facts retained by an Automation Event definition. */
export type GithubAutomationRepositoryEventSourceConfigV1 = Readonly<{
  v: 1;
  credentialRef: ConnectedAccountActionFormSelectionV1 | null;
  repository: GithubRepositorySourceConfigV1;
  checks?: Readonly<{ pullRequestNumber: number; headSha: string; selection: 'all' | 'required' }>;
  deploymentReview?: Readonly<{
    monitoringMachineId: string;
    /** Omission preserves existing enrollments and selects Automatic. */
    deliveryMode?: 'automatic' | 'webhook' | 'polling';
    pollingIntervalMs?: number;
  }>;
}>;

const monitoringMachineId = defineProtocolString({ minLength: 1, pattern: '^\\S(?:.*\\S)?$' });
const deploymentDeliveryFields = {
  deliveryMode: defineProtocolUnion([defineProtocolLiteral('automatic'), defineProtocolLiteral('webhook'), defineProtocolLiteral('polling')]).optional(),
  pollingIntervalMs: defineProtocolNumber({ integer: true, minimum: 1, maximum: Number.MAX_SAFE_INTEGER }).optional(),
};

/** Exact placement retained by the Automation definition, never a plugin setting. */
export const GithubDeploymentMonitoringSelectionV1Schema = defineProtocolObject({
  monitoringMachineId,
  ...deploymentDeliveryFields,
}, { policy: 'closed' });

/** Setup can collect delivery before the editor has supplied the monitoring Machine. */
export const GithubDeploymentMonitoringSetupSelectionV1Schema = defineProtocolObject({
  monitoringMachineId: monitoringMachineId.optional(),
  ...deploymentDeliveryFields,
}, { policy: 'closed' });
export function parseGithubDeploymentMonitoringSelection(value: unknown): NonNullable<GithubAutomationRepositoryEventSourceConfigV1['deploymentReview']> {
  const parsed = GithubDeploymentMonitoringSelectionV1Schema.safeParse(value);
  if (!parsed.success) throw new RangeError('GitHub deployment monitoring requires one exact Machine');
  return parsed.data;
}

/** One parser for the deployment source used by observation and app-page admission. */
export function parseGithubDeploymentMonitoringSourceConfig(value: unknown): GithubAutomationRepositoryEventSourceConfigV1 & Readonly<{ deploymentReview: NonNullable<GithubAutomationRepositoryEventSourceConfigV1['deploymentReview']> }> {
  if (!isRecord(value) || Object.keys(value).length !== 4 || value.v !== 1) {
    throw new RangeError('GitHub deployment source configuration is incompatible');
  }
  const credentialRef = value.credentialRef === null ? null : readGithubCredentialRef(value.credentialRef);
  if (credentialRef === undefined) throw new RangeError('GitHub deployment source configuration is incompatible');
  return { v: 1, credentialRef, repository: parseGithubRepositorySourceConfig(value.repository),
    deploymentReview: parseGithubDeploymentMonitoringSelection(value.deploymentReview) };
}

export type GithubChannelProviderConfigV1 = Readonly<{
  v: 1;
  repository: GithubRepositorySourceConfigV1;
  githubAppInstallationId?: string;
  integrationPrincipal: Readonly<{
    id: string;
    label: string;
  }>;
}>;

type JsonRecord = Readonly<Record<string, unknown>>;

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readNonEmptyString(value: unknown, label: string): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new RangeError(`GitHub ${label} must be a nonempty string`);
  }
  return value.trim();
}

/** Native numeric identifiers share this grammar across tolerant and strict readers. */
export function tryReadGithubPositiveDecimal(value: unknown): string | null {
  if (typeof value === 'number') {
    return Number.isSafeInteger(value) && value >= 1 ? String(value) : null;
  }
  if (typeof value !== 'string') return null;
  const candidate = value.trim();
  return /^[1-9][0-9]*$/u.test(candidate) ? candidate : null;
}

export function readGithubPositiveDecimal(value: unknown, label: string): string {
  const parsed = tryReadGithubPositiveDecimal(value);
  if (parsed !== null) return parsed;
  if (typeof value === 'number') {
    throw new RangeError(`GitHub ${label} must be a positive safe integer`);
  }
  readNonEmptyString(value, label);
  throw new RangeError(`GitHub ${label} must be a canonical positive decimal string`);
}

export function parseGithubRepositorySpecifier(value: unknown): Readonly<{
  owner: string;
  name: string;
}> {
  const source = readNonEmptyString(value, 'repository').replace(/^https:\/\/github\.com\//iu, '');
  const segments = source.replace(/\.git$/iu, '').split('/');
  if (segments.length !== 2 || segments.some((segment) => !segment.trim() || /[?#\s]/u.test(segment))) {
    throw new RangeError('GitHub repository must use the canonical owner/repository form');
  }
  return Object.freeze({ owner: segments[0]!.trim(), name: segments[1]!.trim() });
}

export function createGithubRepositorySourceConfig(value: unknown): GithubRepositorySourceConfigV1 {
  if (!isRecord(value)) throw new RangeError('GitHub repository response must be an object');
  const ownerRecord = isRecord(value.owner) ? value.owner : null;
  const owner = ownerRecord === null ? '' : readNonEmptyString(ownerRecord.login, 'repository owner login');
  const name = readNonEmptyString(value.name, 'repository name');
  const nameWithOwner = readNonEmptyString(value.full_name, 'repository full name');
  if (nameWithOwner.toLowerCase() !== `${owner}/${name}`.toLowerCase()) {
    throw new RangeError('GitHub repository response has an inconsistent immutable identity');
  }
  return Object.freeze({
    v: 1,
    repositoryId: readGithubPositiveDecimal(value.id, 'repository ID'),
    owner,
    name,
    nameWithOwner,
  });
}

export function parseGithubRepositorySourceConfig(value: unknown): GithubRepositorySourceConfigV1 {
  if (!isRecord(value)) throw new RangeError('GitHub repository configuration must be an object');
  if (value.v !== 1) throw new RangeError('GitHub repository configuration must use V1');
  const repositoryId = readGithubPositiveDecimal(value.repositoryId, 'repository ID');
  const owner = readNonEmptyString(value.owner, 'repository owner');
  const name = readNonEmptyString(value.name, 'repository name');
  const nameWithOwner = readNonEmptyString(value.nameWithOwner, 'repository full name');
  if (nameWithOwner.toLowerCase() !== `${owner}/${name}`.toLowerCase()) {
    throw new RangeError('GitHub repository configuration has an inconsistent identity');
  }
  return Object.freeze({ v: 1, repositoryId, owner, name, nameWithOwner });
}

export function parseGithubChannelProviderConfig(value: unknown): GithubChannelProviderConfigV1 {
  if (!isRecord(value) || value.v !== 1 || !isRecord(value.integrationPrincipal)) {
    throw new RangeError('GitHub Channel configuration must use V1');
  }
  return Object.freeze({
    v: 1,
    repository: parseGithubRepositorySourceConfig(value.repository),
    ...(value.githubAppInstallationId === undefined ? {} : {
      githubAppInstallationId: readGithubPositiveDecimal(value.githubAppInstallationId, 'App installation ID'),
    }),
    integrationPrincipal: Object.freeze({
      id: readGithubPositiveDecimal(value.integrationPrincipal.id, 'integration principal ID'),
      label: readNonEmptyString(value.integrationPrincipal.label, 'integration principal label'),
    }),
  });
}

export function isGithubConnectedAccountRef(
  value: unknown,
  pluginId: string = GITHUB_PLUGIN_ID,
): value is ConnectedAccountRef {
  if (!isRecord(value) || !isRecord(value.service)) return false;
  return value.service.pluginId === pluginId
    && value.service.localId === GITHUB_CONNECTED_ACCOUNT_ID
    && typeof value.accountId === 'string'
    && value.accountId.trim().length > 0;
}

/** Personal and disclosed Team members must be GitHub accounts. Brokered members stay opaque. */
export function readGithubCredentialRef(value: unknown, pluginId: string = GITHUB_PLUGIN_ID): ConnectedAccountActionFormSelectionV1 | undefined {
  const parsed = ConnectedAccountActionFormSelectionV1Schema.safeParse(value);
  if (!parsed.success) return undefined;
  const ref = parsed.data;
  if ('service' in ref) return isGithubConnectedAccountRef(ref, pluginId) ? ref : undefined;
  return ref.selection.deliveryMode === 'brokered' || isGithubConnectedAccountRef(ref.selection.disclosedMember, pluginId) ? ref : undefined;
}
