import { decodeBase64, readCanonicalPaddedBase64DecodedLength } from './base64.js';

/**
 * Versioned Account ciphertext domains. The envelope reader owns this wire
 * allocation independently of the secretbox implementation so structural
 * admission can remain browser-safe.
 */
export type AccountScopedBlobKind =
  | 'account_settings'
  | 'account_pet_metadata'
  | 'account_pet_spritesheet'
  | 'account_session_follow_rule'
  | 'account_managed_one_off_setup'
  | 'discussion_participant_launch'
  | 'authoring_memory'
  | 'account_profile_record'
  | 'account_profile_transfer'
  | 'account_provider_connections'
  | 'account_connected_configuration'
  | 'account_connected_purposes'
  | 'account_prompt_catalog'
  | 'account_mcp_catalog'
  | 'account_acp_catalog'
  | 'account_remote_host_catalog'
  | 'account_notification_channels'
  | 'account_connected_presentation_catalog'
  | 'account_connected_acknowledgement_catalog'
  | 'project_setup_trust'
  | 'project_account_row'
  | 'workspace_execution_config'
  | 'account_session_draft_private_payload'
  | 'action_operation_snapshot'
  | 'external_action_transport'
  | 'automation_conversation_reply_context'
  | 'automation_run_result'
  | 'automation_run_failure_detail'
  | 'automation_session_start_request'
  | 'automation_trigger_definition'
  | 'automation_trigger_evidence'
  | 'automation_template_payload'
  | 'connected_service_credential'
  | 'connected_service_quota_snapshot'
  | 'provider_account_usage_snapshot'
  | 'provider_account_usage_page_projection'
  | 'provider_account_usage_day_summary'
  | 'qualified_connected_account_attempt_transaction'
  | 'qualified_connected_account_configuration'
  | 'plugin_declarative_settings'
  | 'plugin_collection_private_payload'
  | 'plugin_account_kv_private_payload'
  | 'review_comment_event_sensitive'
  | 'review_comment_sensitive'
  | 'runner_machine_content_key_verifier'
  | 'session_first_intent'
  | 'session_owner_metadata'
  | 'machine_owner_share_statement'
  | 'deployment_secret_recipients'
  | 'account_encryption_off'
  | 'session_owner_display'
  | 'session_organization_display'
  | 'session_respawn_environment'
  | 'workflow_accepted_snapshot'
  | 'workflow_invocation_progress'
  | 'workflow_checkpoint'
  | 'workflow_final_result';

export const ACCOUNT_SCOPED_BLOB_V2_PREFIX = 'pqc2:';
export const ACCOUNT_SCOPED_BLOB_V2_MAGIC = 0xa2;
export const ACCOUNT_SCOPED_RAW_KV_KIND_BYTE = 0;

export const ACCOUNT_SCOPED_BLOB_V1_MAGIC = 0xa1;
export const ACCOUNT_SCOPED_BLOB_V1_PREFIX_BYTES = 2;
export const ACCOUNT_SCOPED_SECRETBOX_NONCE_BYTES = 24;
export const ACCOUNT_SCOPED_SECRETBOX_OVERHEAD_BYTES = 16;

// Wire allocations shipped in server-v0.2.27.
const RELEASED_ACCOUNT_SCOPED_V1_KIND_BYTE = Object.freeze({
  account_settings: 1,
  automation_template_payload: 2,
  connected_service_credential: 3,
  connected_service_quota_snapshot: 4,
  session_respawn_environment: 5,
  provider_account_usage_snapshot: 6,
  session_organization_display: 7,
  session_first_intent: 8,
  action_operation_snapshot: 9,
  account_session_draft_private_payload: 10,
});

// Domain tags are shared by both envelope formats. Account currentness selects the write format.
export const ACCOUNT_SCOPED_KIND_BYTE = Object.freeze({
  ...RELEASED_ACCOUNT_SCOPED_V1_KIND_BYTE,
  qualified_connected_account_configuration: 9,
  review_comment_sensitive: 11,
  review_comment_event_sensitive: 12,
  plugin_declarative_settings: 13,
  automation_run_result: 14,
  automation_conversation_reply_context: 15,
  plugin_collection_private_payload: 17,
  plugin_account_kv_private_payload: 18,
  automation_trigger_evidence: 19,
  automation_trigger_definition: 20,
  automation_session_start_request: 21,
  automation_run_failure_detail: 22,
  action_operation_snapshot: 23,
  qualified_connected_account_attempt_transaction: 24,
  session_owner_metadata: 26,
  external_action_transport: 27,
  workflow_accepted_snapshot: 28,
  workflow_invocation_progress: 29,
  workflow_checkpoint: 30,
  workflow_final_result: 31,
  runner_machine_content_key_verifier: 32,
  authoring_memory: 33,
  project_setup_trust: 36,
  project_account_row: 34,
  workspace_execution_config: 35,
  account_profile_record: 37,
  account_prompt_catalog: 38,
  account_profile_transfer: 39,
  account_provider_connections: 40,
  account_connected_configuration: 41,
  account_connected_purposes: 42,
  account_mcp_catalog: 43,
  account_acp_catalog: 44,
  account_remote_host_catalog: 45,
  account_notification_channels: 46,
  account_connected_presentation_catalog: 47,
  account_connected_acknowledgement_catalog: 48,
  provider_account_usage_page_projection: 49,
  account_session_follow_rule: 50,
  session_owner_display: 51,
  provider_account_usage_day_summary: 52,
  account_pet_metadata: 53,
  account_pet_spritesheet: 54,
  machine_owner_share_statement: 55,
  deployment_secret_recipients: 56,
  account_encryption_off: 57,
  account_managed_one_off_setup: 59,
  discussion_participant_launch: 60, // The next free kind byte is 61.
} satisfies Record<AccountScopedBlobKind, number>);

/** Signs with a byte from the same table, outside it because it seals no blob. The byte 58 is reserved for signing. */
export const WORKFLOW_ACTION_APPROVAL_SIGNING_KIND_BYTE = 58;

/**
 * Returns the canonical padded-base64 size of one account-scoped v1 ciphertext
 * for a JSON plaintext with the given UTF-8 byte length.
 */
export function getAccountScopedBlobCiphertextBase64LengthV1(
  plaintextUtf8Bytes: number,
): number {
  if (!Number.isSafeInteger(plaintextUtf8Bytes) || plaintextUtf8Bytes < 0) {
    throw new Error('Account-scoped ciphertext plaintext length must be a non-negative safe integer');
  }
  const rawCiphertextBytes = (
    ACCOUNT_SCOPED_BLOB_V1_PREFIX_BYTES
    + ACCOUNT_SCOPED_SECRETBOX_NONCE_BYTES
    + ACCOUNT_SCOPED_SECRETBOX_OVERHEAD_BYTES
    + plaintextUtf8Bytes
  );
  if (!Number.isSafeInteger(rawCiphertextBytes)) {
    throw new Error('Account-scoped ciphertext length exceeds the safe integer range');
  }
  return 4 * Math.ceil(rawCiphertextBytes / 3);
}

export function getAccountScopedBlobKindByte(kind: AccountScopedBlobKind): number {
  return ACCOUNT_SCOPED_KIND_BYTE[kind];
}

/** The largest current representation includes the v2 string discriminator. */
export function getAccountScopedBlobCiphertextLengthV2(plaintextUtf8Bytes: number): number {
  return ACCOUNT_SCOPED_BLOB_V2_PREFIX.length + getAccountScopedBlobCiphertextBase64LengthV1(plaintextUtf8Bytes);
}

/** Byte 9 was released for Action snapshots in 0.2. Only an authenticated open may use that alias. */
export function matchesAccountScopedBlobV1KindByte(
  kind: AccountScopedBlobKind,
  byte: number,
  trustedStoredField: boolean,
): boolean {
  return byte === getAccountScopedBlobKindByte(kind)
    || (trustedStoredField
      && kind === 'action_operation_snapshot'
      && byte === RELEASED_ACCOUNT_SCOPED_V1_KIND_BYTE.action_operation_snapshot);
}

/** Canonical admission shares the length scan; retained callers default to lenient decoding. */
export function readAccountScopedCiphertextKindByte(
  ciphertext: string,
  base64: 'permissive' | 'canonical' = 'permissive',
): number | null {
  const minimumBytes = ACCOUNT_SCOPED_BLOB_V1_PREFIX_BYTES
    + ACCOUNT_SCOPED_SECRETBOX_NONCE_BYTES
    + ACCOUNT_SCOPED_SECRETBOX_OVERHEAD_BYTES;
  if (typeof ciphertext !== 'string') return null;
  const isV2 = ciphertext.startsWith(ACCOUNT_SCOPED_BLOB_V2_PREFIX);
  const offset = isV2 ? ACCOUNT_SCOPED_BLOB_V2_PREFIX.length : 0;
  const canonicalLength = readCanonicalPaddedBase64DecodedLength(isV2 ? ciphertext.slice(offset) : ciphertext);
  if (canonicalLength !== null) {
    if (canonicalLength < minimumBytes) return null;
    // Structural admission only needs the first two bytes. The complete string
    // has already passed canonical alphabet, length and padding-bit validation.
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
    const first = alphabet.indexOf(ciphertext[offset]);
    const second = alphabet.indexOf(ciphertext[offset + 1]);
    const third = alphabet.indexOf(ciphertext[offset + 2]);
    if (((first << 2) | (second >> 4)) !== (isV2 ? ACCOUNT_SCOPED_BLOB_V2_MAGIC : ACCOUNT_SCOPED_BLOB_V1_MAGIC)) return null;
    return ((second & 15) << 4) | (third >> 2);
  }
  if (isV2 || base64 === 'canonical') return null;
  // This reader historically accepts lenient Base64. Preserve that contract
  // for noncanonical spellings when canonical admission was not requested.
  let bytes: Uint8Array;
  try {
    bytes = decodeBase64(ciphertext, 'base64');
  } catch {
    return null;
  }
  if (
    bytes.length < minimumBytes
    || bytes[0] !== ACCOUNT_SCOPED_BLOB_V1_MAGIC
  ) {
    return null;
  }
  return bytes[1] ?? null;
}

export function isAccountScopedBlobCiphertextForKind(params: Readonly<{
  kind: AccountScopedBlobKind;
  ciphertext: string;
}>): boolean {
  return readAccountScopedCiphertextKindByte(params.ciphertext)
    === getAccountScopedBlobKindByte(params.kind);
}

/**
 * Structural admission for the Action snapshot ingress only. Released 0.2
 * producers used v1 byte 9; current writers use byte 23. The caller must prove
 * the released outer wire shape before enabling byte 9. That byte is
 * deliberately unavailable to the general kind predicate and to v2 frames;
 * the Account reader still authenticates the Action purpose before opening.
 */
export function isAccountScopedActionOperationSnapshotCiphertextForIngress(
  params: Readonly<{
    ciphertext: string;
    allowReleasedV1KindByte: boolean;
  }>,
): boolean {
  const kindByte = readAccountScopedCiphertextKindByte(params.ciphertext);
  return kindByte === ACCOUNT_SCOPED_KIND_BYTE.action_operation_snapshot
    || (params.allowReleasedV1KindByte
      && !params.ciphertext.startsWith(ACCOUNT_SCOPED_BLOB_V2_PREFIX)
      && kindByte === RELEASED_ACCOUNT_SCOPED_V1_KIND_BYTE.action_operation_snapshot);
}
