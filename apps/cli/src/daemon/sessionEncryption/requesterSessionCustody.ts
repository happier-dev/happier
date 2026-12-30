import { dirname, join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod/mini';
import { createStoredReadSchema } from '@happier-dev/protocol/json/storedReadSchema';
import { RotatedAccountContentCredentialV1Schema } from '@happier-dev/protocol/account/encryptionMode';
import { readEncryptedDataKeyEnvelopeV1Base64Tag } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeFormatV1';
import { readXWingDraft11PublicKeyBase64 } from '@happier-dev/protocol/crypto/xWingDraft11';
import { RequesterWorkAttributionV1Schema, type RequesterWorkAttributionV1 } from '@happier-dev/protocol/machines/requesterWorkAttributionV1';
import { RequesterActionChoicesV1Schema, type RequesterActionChoicesV1, WorkflowRunBirthV1Schema, type WorkflowRunBirthV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { ManagedWorkspaceRefV2WriteSchema, type ManagedWorkspaceRefV2 } from '@happier-dev/protocol/workspaces/workspaceRefV1';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { WorkspaceSyncRequestRowsV1Schema, type WorkspaceSyncRequestRowsV1 } from '@happier-dev/protocol/workspaces/workspaceSyncRequestRowsV1';
import { WorkspaceSyncSourceRoutingV1Schema } from '@happier-dev/protocol/socketRpc';
import { configuration } from '@/configuration';
import { sessionProcessEnvironment } from '@/agent/runtime/lifecycle/hostedSessionScope';
import { bindRequesterSessionCredentialScope, decodeStoredCredentials, type StoredCredentials } from '@/persistence';
import { resolveServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { logger } from '@/utils/logger';
import { readPrivateOwnerFile, removePrivateBearerFile } from '../privateBearerFile';
import { readOrCreateDeviceLocalSecretStorage } from '../deviceLocalSecretStorage';

// File custody is also read by the runner's first metadata write. Keep this
// codec and opener independent of daemon admission and provider services.
export const REQUESTER_SESSION_CREDENTIAL_FILE_ENV = 'HAPPIER_SESSION_REQUESTER_CREDENTIAL_FILE';

export const REQUESTER_SESSION_ID_ENV = 'HAPPIER_SESSION_REQUESTER_SESSION_ID';

/** Launch also names the Home in its identity; this file already holds that in `homeServerIdentityId`. */
const IsolatedExecutionIdentitySchema = z.object({
  kind: z.literal('isolated'),
  requester: RequesterWorkAttributionV1Schema,
  separationRequired: z.boolean(),
  presentPerson: z.optional(z.literal(true)),
  accountAutomation: z.optional(z.literal(true)),
});

/**
 * The SOURCE's standing proof that Home admitted this relationship's creation:
 * the creation's Home-signed Action authorization (token and binding only) and
 * its signed SOURCE routing. It is bound to that request, SOURCE Machine,
 * requester Account and TARGET folder, and is weaker than the credentials kept
 * beside it. Later calls still pass the Home grant-current check at use.
 */
export const WorkspaceSyncSourceStandingAdmissionSchema = z.strictObject({
  authorization: ExternalActionExecutionAuthorizationV1Schema,
  routing: WorkspaceSyncSourceRoutingV1Schema,
});
export type WorkspaceSyncSourceStandingAdmission = z.infer<typeof WorkspaceSyncSourceStandingAdmissionSchema>;

/** Private disk records retain the preexisting credential layout independently of the new keyless wire. */
const PublicAccountKeySchema = z.string().check(z.refine(value => readXWingDraft11PublicKeyBase64(value) !== null));
const StoredRequesterCustodyCredentialsSchema = z.strictObject({
  token: z.string().check(z.minLength(1)),
  accountXWingPublicKey: z.optional(PublicAccountKeySchema),
  encryption: z.nullish(z.strictObject({
    publicKey: z.string().check(z.base64()),
    machineKey: z.string().check(z.base64()),
    accountXWingPublicKey: z.optional(PublicAccountKeySchema),
  })),
  rotatedContent: z.optional(RotatedAccountContentCredentialV1Schema),
}).check(z.refine(credentials => !credentials.rotatedContent || !credentials.encryption));

// A due schedule wraps the Run key for its owner. An interactive start carries the owner's self envelope.
const HeldWorkflowRunBirthSchema = z.strictObject({ ...WorkflowRunBirthV1Schema.shape,
  dataEncryptionKey: z.string().check(z.refine(value => (readEncryptedDataKeyEnvelopeV1Base64Tag(value) ?? 0) !== 0)),
});

export type RequesterSessionCustodyV1 = {
  v: 1;
  sessionId: string;
  scope?: 'workflow_trigger' | 'workspace_sync_relationship';
  endpointRole?: 'source';
  executionIdentity?: z.output<typeof IsolatedExecutionIdentitySchema>;
  automationId?: string;
  automationScopePending?: true;
  retireWhenIdle?: true;
  materializationKey?: string;
  attribution: RequesterWorkAttributionV1;
  homeServerIdentityId?: string;
  machineAdmission?: { custodianAccountId: string; role?: 'use' | 'manage'; encryptionMode?: 'plain' | 'e2ee' };
  sourceAdmission?: WorkspaceSyncSourceStandingAdmission;
  workspaceSyncRows?: WorkspaceSyncRequestRowsV1;
  actionChoices?: RequesterActionChoicesV1;
  workflowRunBirth?: WorkflowRunBirthV1;
  armedWorkflow?: string;
  credentials: z.output<typeof StoredRequesterCustodyCredentialsSchema>;
};

export const CustodySchema: z.ZodMiniType<RequesterSessionCustodyV1> = z.strictObject({
  v: z.literal(1),
  sessionId: z.string().check(z.minLength(1)),
  scope: z.optional(z.enum(['workflow_trigger', 'workspace_sync_relationship'])),
  endpointRole: z.optional(z.literal('source')),
  executionIdentity: z.optional(IsolatedExecutionIdentitySchema),
  automationId: z.optional(z.string().check(z.minLength(1))),
  automationScopePending: z.optional(z.literal(true)),
  retireWhenIdle: z.optional(z.literal(true)),
  /** The Session's connected-service materialization identity; its Agent home goes when the Session is deleted. */
  materializationKey: z.optional(z.string().check(z.minLength(1))),
  attribution: RequesterWorkAttributionV1Schema,
  homeServerIdentityId: z.optional(z.string().check(z.minLength(1))),
  /** The daemon's Machine admission for this requester; the actor is attribution.accountId. */
  machineAdmission: z.optional(z.strictObject({
    custodianAccountId: z.string().check(z.minLength(1)),
    role: z.optional(z.enum(['use', 'manage'])),
    encryptionMode: z.optional(z.enum(['plain', 'e2ee'])),
  })),
  sourceAdmission: z.optional(WorkspaceSyncSourceStandingAdmissionSchema),
  /** This Sync link's own rows as an encrypted guest's device sent them; this installation can't read that Account. */
  workspaceSyncRows: z.optional(WorkspaceSyncRequestRowsV1Schema),
  /** An encrypted guest's saved Off and Ask choices as their App sent them; this installation can't read their Settings. */
  actionChoices: z.optional(RequesterActionChoicesV1Schema),
  /** One Run's key as an encrypted guest's device sealed it for this installation, or as this installation made it for their due schedule. */
  workflowRunBirth: z.optional(HeldWorkflowRunBirthSchema),
  /** An encrypted guest's schedule: the Workflow as their device sealed it for this installation. Opened only when a Run is due. */
  armedWorkflow: z.optional(z.string().check(z.minLength(1))),
  credentials: StoredRequesterCustodyCredentialsSchema,
}).check(
  z.refine(value => !value.workflowRunBirth || value.scope === 'workflow_trigger' && !value.automationId
    && value.credentials.accountXWingPublicKey !== undefined && !value.credentials.encryption),
  z.refine(value => !value.armedWorkflow || value.scope === 'workflow_trigger' && value.automationId !== undefined),
  z.refine(value => !value.workspaceSyncRows || value.scope === 'workspace_sync_relationship'
    && value.workspaceSyncRows.relationship?.relationshipId === value.sessionId),
  z.refine(value => !value.credentials.rotatedContent || value.machineAdmission?.custodianAccountId === value.attribution.accountId),
  z.refine(value => (value.sourceAdmission === undefined || value.scope === 'workspace_sync_relationship') && (value.scope === 'workspace_sync_relationship'
    ? value.endpointRole === 'source' ? value.executionIdentity === undefined
      : value.executionIdentity !== undefined && isDeepStrictEqual(value.executionIdentity.requester, value.attribution)
    : value.executionIdentity === undefined && value.endpointRole === undefined)),
);

/** v1 readers must refuse this epoch rather than discard its native locator. */
export const WorkspaceSyncManagedTargetCustodySchema = z.strictObject({
  v: z.literal(2),
  sessionId: z.string().check(z.minLength(1)),
  scope: z.literal('workspace_sync_relationship'),
  endpointRole: z.literal('managed_target'),
  attribution: RequesterWorkAttributionV1Schema,
  workspace: ManagedWorkspaceRefV2WriteSchema,
  sourceExecutionIdentity: z.optional(IsolatedExecutionIdentitySchema),
  homeServerIdentityId: z.optional(z.string().check(z.minLength(1))),
  credentials: StoredRequesterCustodyCredentialsSchema,
}).check(
  z.refine(value => value.sourceExecutionIdentity === undefined
    || isDeepStrictEqual(value.sourceExecutionIdentity.requester, value.attribution)),
);

async function workflowRunBirthStorage(happyHomeDir: string) {
  return await readOrCreateDeviceLocalSecretStorage({ path: join(happyHomeDir, 'device-local-secret-key.json') });
}

/** Only the local Run custody record gets this disk encoding. */
export async function encodeRequesterCustodyForDisk(value: z.output<typeof CustodySchema>, happyHomeDir: string): Promise<string> {
  if (!value.workflowRunBirth) return JSON.stringify(value);
  const storage = await workflowRunBirthStorage(happyHomeDir);
  return JSON.stringify({ ...value, workflowRunBirth: storage.sealJson({ purpose: 'workflow_run_birth',
    value: { sessionId: value.sessionId, attribution: value.attribution, birth: value.workflowRunBirth } }) });
}

const SealedWorkflowRunCustodySchema = z.looseObject({ sessionId: z.string(), attribution: RequesterWorkAttributionV1Schema,
  workflowRunBirth: z.string() });
const OpenedWorkflowRunBirthSchema = z.strictObject({ sessionId: z.string(), attribution: RequesterWorkAttributionV1Schema,
  birth: HeldWorkflowRunBirthSchema });

const RequesterCredentialCustodyStoredReadSchema = createStoredReadSchema(z.union([
  CustodySchema, WorkspaceSyncManagedTargetCustodySchema,
]));

export type RequesterCredentialCustodyRecord =
  | z.output<typeof CustodySchema>
  | z.output<typeof WorkspaceSyncManagedTargetCustodySchema>;

const StoredCredentialRetirementFieldsSchema = z.looseObject({
  v: z.union([z.literal(1), z.literal(2)]),
  credentials: z.looseObject({ secret: z.optional(z.unknown()), encryption: z.optional(z.unknown()) }),
});

export type RequesterSessionCredentialBinding = Readonly<{
  happyHomeDir: string;
  sessionId: string;
  scope?: 'workflow_trigger' | 'workspace_sync_relationship';
  endpointRole?: 'source';
  attribution: RequesterWorkAttributionV1;
}>;

export type ManagedWorkspaceSyncCredentialCustodyBinding = Omit<RequesterSessionCredentialBinding, 'scope' | 'endpointRole'>
  & Readonly<{ scope: 'workspace_sync_relationship'; endpointRole: 'managed_target'; workspace: ManagedWorkspaceRefV2 }>;

export type RequesterCredentialCustodyBinding = RequesterSessionCredentialBinding | ManagedWorkspaceSyncCredentialCustodyBinding;

/** Local private state, not a Session lifecycle ledger or an authority witness. */
export function requesterSessionCredentialDirectory(binding: Pick<RequesterCredentialCustodyBinding, 'happyHomeDir' | 'endpointRole'>
  & Readonly<{ attribution: Pick<RequesterWorkAttributionV1, 'serverId'> }>): string {
  const root = join(binding.happyHomeDir, 'requester-session-credentials');
  // SOURCE Account custody and TARGET native identity are distinct records,
  // even when they belong to the same relationship on this Machine.
  return join(binding.endpointRole === 'source' ? join(root, 'source') : root,
    `home-${encodeURIComponent(binding.attribution.serverId)}`);
}

function requesterSessionCredentialFilePrefix(binding: Pick<RequesterSessionCredentialBinding, 'scope'>): string {
  return binding.scope === 'workspace_sync_relationship' ? 'relationship-'
    : binding.scope === 'workflow_trigger' ? 'workflow-trigger-' : 'session-';
}

const REQUESTER_SESSION_CREDENTIAL_FILE_SUFFIX = '.json';

export function isPublishedRequesterSessionCredentialFileName(
  name: string, binding: Pick<RequesterSessionCredentialBinding, 'scope'>,
): boolean {
  // Atomic writers publish the canonical name and use a .tmp suffix for scratch files.
  return name.startsWith(requesterSessionCredentialFilePrefix(binding))
    && name.endsWith(REQUESTER_SESSION_CREDENTIAL_FILE_SUFFIX);
}

/** Names an unreadable published file by its path only; its contents are never trusted. */
export function readRequesterSessionCredentialFileSessionId(
  name: string, binding: Pick<RequesterSessionCredentialBinding, 'scope'>,
): string {
  const encoded = name.slice(requesterSessionCredentialFilePrefix(binding).length, -REQUESTER_SESSION_CREDENTIAL_FILE_SUFFIX.length);
  try { return decodeURIComponent(encoded); } catch { return encoded; }
}

export function requesterSessionCredentialPath(binding: Pick<RequesterCredentialCustodyBinding, 'happyHomeDir' | 'sessionId' | 'scope' | 'endpointRole'>
  & Readonly<{ attribution: Pick<RequesterWorkAttributionV1, 'serverId'> }>): string {
  return join(requesterSessionCredentialDirectory(binding),
    `${requesterSessionCredentialFilePrefix(binding)}${encodeURIComponent(binding.sessionId)}${REQUESTER_SESSION_CREDENTIAL_FILE_SUFFIX}`);
}

/** Review keys lie here only while a Review request starts its Run; the directory goes with the Session's sign-in. */
export function requesterSessionReviewKeyDirectory(credentialPath: string, sessionId: string): string {
  return join(dirname(credentialPath), 'review-keys', encodeURIComponent(sessionId));
}

/** Retire the obsolete development record before the tolerant reader can discard its root. */
export async function readRequesterCredentialCustodyRecord(path: string, happyHomeDir: string,
  options?: Readonly<{ skipRetiredRecoverySecret?: boolean }>): Promise<RequesterCredentialCustodyRecord | null> {
  const contents = await readPrivateOwnerFile(path);
  const record: unknown = JSON.parse(contents);
  const credentialFields = StoredCredentialRetirementFieldsSchema.safeParse(record);
  if (options?.skipRetiredRecoverySecret && typeof credentialFields.data?.credentials.secret === 'string') return null;
  const encryption = credentialFields.data?.credentials.encryption;
  const sealed = record && typeof record === 'object' && 'workflowRunBirth' in record
    ? SealedWorkflowRunCustodySchema.parse(record) : undefined;
  const opened = sealed && OpenedWorkflowRunBirthSchema.safeParse((await workflowRunBirthStorage(happyHomeDir))
    .openJson({ purpose: 'workflow_run_birth', ciphertext: sealed.workflowRunBirth })).data;
  if (sealed && (!opened || opened.sessionId !== sealed.sessionId || !isDeepStrictEqual(opened.attribution, sealed.attribution))) {
    throw new Error('requester_session_custody_binding_mismatch');
  }
  const value = RequesterCredentialCustodyStoredReadSchema.parse(opened
    ? { ...sealed, workflowRunBirth: opened.birth } : record);
  if (encryption && typeof encryption === 'object' && 'contentRoot' in encryption) {
    if (path !== requesterSessionCredentialPath({ ...value, happyHomeDir })) {
      throw new Error('requester_session_custody_binding_mismatch');
    }
    if (await readPrivateOwnerFile(path) !== contents) throw new Error('requester_session_custody_record_changed');
    await removePrivateBearerFile(path);
    logger.warn('[REQUESTER CUSTODY] Retired a predecessor Account content root record');
    return null;
  }
  return value;
}

/** Only a private path travels to the child; failure never selects a global credential. */
export async function readRequesterSessionCredentialsForChild(path: string): Promise<StoredCredentials | null> {
  try {
    const environment = sessionProcessEnvironment();
    if (!path || !environment[REQUESTER_SESSION_ID_ENV]) return null;
    const value = await readRequesterCredentialCustodyRecord(path, configuration.happyHomeDir);
    if (!value || value.v !== 1 || value.scope || value.sessionId !== environment[REQUESTER_SESSION_ID_ENV]
      || value.attribution.serverId !== configuration.activeServerId) return null;
    const credentials = decodeStoredCredentials(value.credentials);
    return credentials ? bindRequesterSessionCredentialScope(credentials, { serverId: value.attribution.serverId,
      serverHttpBaseUrl: resolveServerHttpBaseUrl(),
      requesterSession: { sessionId: value.sessionId, attribution: value.attribution,
        ...(value.homeServerIdentityId ? { homeServerIdentityId: value.homeServerIdentityId } : {}),
        ...(value.machineAdmission ? { machineAdmission: value.machineAdmission } : {}) } }) : null;
  } catch { return null; }
}
