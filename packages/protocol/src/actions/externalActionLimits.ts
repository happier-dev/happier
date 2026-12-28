import { ACCOUNT_SCOPED_SECRETBOX_NONCE_BYTES, ACCOUNT_SCOPED_SECRETBOX_OVERHEAD_BYTES, getAccountScopedBlobCiphertextLengthV2 } from '../crypto/accountScopedCipherEnvelope.js';
import { stringifySerializedJsonValue } from '../crypto/serializedJsonValue.js';
import { SESSION_DATA_KEY_NONCE_BYTES, SESSION_DATA_KEY_TAG_BYTES } from '../crypto/sessionDataKeyBundleV0.js';
import { measureSerializedValidatedStrictPluginJsonUtf8Bytes } from '../plugins/contributions/strictJsonValue.js';

/** Shared finite HTTP request ceiling for both public Action API origins. */
export const EXTERNAL_ACTION_HTTP_BODY_LIMIT_BYTES = 32 * 1024 * 1024;

/** Maximum serialized UTF-8 bytes for one complete public Action response envelope. */
export const EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES = 24_000_000;

/**
 * Minimum Socket.IO capacity for a server-to-daemon Action request. This
 * leaves a 1 MiB carrier reserve above the admitted HTTP request body.
 */
export const EXTERNAL_ACTION_RELAY_REQUEST_SOCKET_MIN_BUFFER_BYTES = 33 * 1024 * 1024;

/** Minimum Socket.IO capacity for a daemon-to-server Action response. */
export const EXTERNAL_ACTION_RELAY_RESPONSE_SOCKET_MIN_BUFFER_BYTES = 25_000_000;

/** Maximum code units in the opaque public Action path identity. */
export const EXTERNAL_ACTION_ACTION_ID_MAX_LENGTH = 256;

/** Maximum code units in one external Action request identity. */
export const EXTERNAL_ACTION_REQUEST_ID_MAX_LENGTH_V1 = 128;

// Six bytes per code unit covers JSON escaping, including control characters.
// These small values model only fields with an actual scalar bound. The target
// and input already share the complete V1 request-byte ceiling and must never
// be materialized independently to calculate a transport reserve.
const maximumBindingId = '\u0000'.repeat(256);
const maximumRequestId = '\u0000'.repeat(EXTERNAL_ACTION_REQUEST_ID_MAX_LENGTH_V1);
const maximumServerIdentityId = `srv_${'s'.repeat(60)}`;
const maximumCredentialId = '00000000-0000-4000-8000-000000000000';
const maximumRequestPayloadDigest = 'x'.repeat(43);
const jsonNullBytes = 4;

const EXTERNAL_ACTION_LIMITS_UTF8_ENCODER = new TextEncoder();

function measureJsonUtf8Bytes(value: unknown): number {
  const serialized = JSON.stringify(value);
  if (serialized === undefined) throw new TypeError('External Action framing must serialize to JSON');
  return EXTERNAL_ACTION_LIMITS_UTF8_ENCODER.encode(serialized).byteLength;
}

const maximumV1RequestSkeletonBytes = measureJsonUtf8Bytes({
  v: 1, requestId: maximumRequestId, target: null, input: null,
});
const maximumEncryptedRequestSkeletonBytes = measureJsonUtf8Bytes({
  v: 2, direction: 'request', serverIdentityId: maximumServerIdentityId,
  accountId: maximumBindingId, credentialId: maximumCredentialId,
  actionId: maximumBindingId, requestId: maximumRequestId,
  target: null, input: null,
});

/** Largest encrypted plaintext produced from one complete valid V1 request. */
export const EXTERNAL_ACTION_ENCRYPTED_REQUEST_PLAINTEXT_MAX_BYTES_V2 =
  EXTERNAL_ACTION_HTTP_BODY_LIMIT_BYTES
  + maximumEncryptedRequestSkeletonBytes
  - maximumV1RequestSkeletonBytes;

const maximumV1ResponseSkeletonBytes = measureJsonUtf8Bytes({
  v: 1, actionId: maximumBindingId, requestId: maximumRequestId, execution: null,
});
const maximumV1ResponseResultFixedBytes = measureJsonUtf8Bytes({
  v: 1, actionId: maximumBindingId, requestId: maximumRequestId,
  execution: { ok: true, result: null },
}) - jsonNullBytes;

/** Maximum serialized JSON bytes available to one successful Action result value. */
export const EXTERNAL_ACTION_RESULT_MAX_SERIALIZED_BYTES =
  EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES - maximumV1ResponseResultFixedBytes;

const maximumEncryptedResponseSkeletonBytes = measureJsonUtf8Bytes({
  v: 2, direction: 'response', serverIdentityId: maximumServerIdentityId,
  accountId: maximumBindingId, credentialId: maximumCredentialId,
  actionId: maximumBindingId, requestId: maximumRequestId,
  target: null, executedMachineId: maximumBindingId,
  requestPayloadDigest: maximumRequestPayloadDigest, execution: null,
});

/**
 * Largest encrypted response plaintext. Its execution retains the complete V1
 * response budget and its authenticated target is bounded by the complete V1
 * request envelope that produced the response.
 */
export const EXTERNAL_ACTION_ENCRYPTED_RESPONSE_PLAINTEXT_MAX_BYTES_V2 =
  EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES
  + maximumEncryptedResponseSkeletonBytes
  - maximumV1ResponseSkeletonBytes
  - jsonNullBytes
  + EXTERNAL_ACTION_HTTP_BODY_LIMIT_BYTES;

const maximumRequestOuterFixedBytes = measureJsonUtf8Bytes({
  v: 2, requestId: maximumRequestId, target: null,
  payload: { t: 'encrypted', c: '' },
}) - jsonNullBytes;
const maximumResponseOuterFixedBytes = measureJsonUtf8Bytes({
  v: 2, actionId: maximumBindingId, requestId: maximumRequestId,
  payload: { t: 'encrypted', c: '' },
});

export const EXTERNAL_ACTION_ENCRYPTED_REQUEST_WITHOUT_RESET_ADMISSION_MAX_BYTES_V2 =
  maximumRequestOuterFixedBytes
  + getAccountScopedBlobCiphertextLengthV2(
    EXTERNAL_ACTION_ENCRYPTED_REQUEST_PLAINTEXT_MAX_BYTES_V2,
  );
const maximumPendingResetStartAdmission = {
  sessionDigest: maximumRequestPayloadDigest, sourceDigest: maximumRequestPayloadDigest,
  recordDigest: maximumRequestPayloadDigest, witnessDigest: maximumRequestPayloadDigest,
  mutationDigest: maximumRequestPayloadDigest,
};
export const EXTERNAL_ACTION_PENDING_RESET_START_ADMISSION_MAX_UTF8_BYTES_V2 = measureJsonUtf8Bytes(maximumPendingResetStartAdmission);
// Fixed canonical digests preserve unbounded valid identities without copying
// decoded input into either the protected body framing or signed HTTP headers.
export const EXTERNAL_ACTION_HTTP_BODY_LIMIT_BYTES_V2 = EXTERNAL_ACTION_ENCRYPTED_REQUEST_WITHOUT_RESET_ADMISSION_MAX_BYTES_V2
  + measureJsonUtf8Bytes({ pendingResetStartAdmission: maximumPendingResetStartAdmission }) - 2;
export const EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES_V2 =
  maximumResponseOuterFixedBytes
  + getAccountScopedBlobCiphertextLengthV2(
    EXTERNAL_ACTION_ENCRYPTED_RESPONSE_PLAINTEXT_MAX_BYTES_V2,
  );
export const EXTERNAL_ACTION_RELAY_REQUEST_SOCKET_MIN_BUFFER_BYTES_V2 = EXTERNAL_ACTION_HTTP_BODY_LIMIT_BYTES_V2
  + (EXTERNAL_ACTION_RELAY_REQUEST_SOCKET_MIN_BUFFER_BYTES - EXTERNAL_ACTION_HTTP_BODY_LIMIT_BYTES);
export const EXTERNAL_ACTION_RELAY_RESPONSE_SOCKET_MIN_BUFFER_BYTES_V2 = EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES_V2
  + (EXTERNAL_ACTION_RELAY_RESPONSE_SOCKET_MIN_BUFFER_BYTES - EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES);

/** Socket.IO floor shared by server admission and encrypted machine RPC replies. */
export const EXTERNAL_ACTION_SOCKET_MIN_BUFFER_BYTES_V2 = Math.max(
  EXTERNAL_ACTION_RELAY_REQUEST_SOCKET_MIN_BUFFER_BYTES_V2,
  EXTERNAL_ACTION_RELAY_RESPONSE_SOCKET_MIN_BUFFER_BYTES_V2,
);

/** Engine.IO heartbeat of the relay: it pings every interval and drops a client whose pong is late. */
export const SOCKET_PING_INTERVAL_MS = 15_000;
export const SOCKET_PING_TIMEOUT_MS = 45_000;

/**
 * Slowest client → relay uplink a single packet must survive.
 *
 * The pong a client owes after a ping is queued behind any packet it is already uploading, so a
 * packet that takes longer than SOCKET_PING_TIMEOUT_MS to upload makes the relay close the whole
 * socket ("ping timeout") far below the buffer floor above. Field evidence (#902): a daemon
 * delivered 11.03 MB replies for a week and lost its socket on every 12–17 MB one. The floor is
 * the slowest uplink that still carries those 11.03 MB within the deadline (~1.96 Mbit/s).
 */
export const SOCKET_MIN_SUPPORTED_UPLINK_BYTES_PER_SECOND = Math.floor(11_030_000 / (SOCKET_PING_TIMEOUT_MS / 1_000));

/** Largest packet the supported uplink finishes uploading before the relay's pong deadline. */
export const SOCKET_HEARTBEAT_PACKET_MAX_BYTES = SOCKET_MIN_SUPPORTED_UPLINK_BYTES_PER_SECOND * (SOCKET_PING_TIMEOUT_MS / 1_000);

// Native root-namespace ACK: Engine.IO message (4), Socket.IO ACK (3), its
// incrementing numeric id, and the JSON argument array. Socket.IO's Number
// counter stops increasing at 2^53; the optional v1 RPC response carrier adds
// {v:1,result:...}. Base64 contains no JSON-escaped characters.
const machineReplySocketFramingBytes = `43${Number.MAX_SAFE_INTEGER + 1}${JSON.stringify([{ v: 1, result: '' }])}`.length;
// The cipher serializes this authenticated v2 response through the canonical
// serialized-value envelope; subtract only the placeholder response itself.
const machineReplyEncryptedFramingBytes = new TextEncoder().encode(stringifySerializedJsonValue({
  v: 2, k: 'res', c: '0'.repeat(32), r: null,
})).byteLength - 'null'.length;
const machineReplyCipherOverheadBytes = Math.max(
  ACCOUNT_SCOPED_SECRETBOX_NONCE_BYTES + ACCOUNT_SCOPED_SECRETBOX_OVERHEAD_BYTES,
  1 + SESSION_DATA_KEY_NONCE_BYTES + SESSION_DATA_KEY_TAG_BYTES,
);
/**
 * JSON UTF-8 budget for one reply packet after RPC, E2EE and base64 framing. The packet must fit
 * the relay's buffer floor and finish uploading before its heartbeat drops the daemon's socket.
 */
const machineReplySocketBudgetBytes = Math.floor(
  (Math.min(EXTERNAL_ACTION_SOCKET_MIN_BUFFER_BYTES_V2, SOCKET_HEARTBEAT_PACKET_MAX_BYTES) - machineReplySocketFramingBytes) / 4,
) * 3 - machineReplyCipherOverheadBytes - machineReplyEncryptedFramingBytes;
/** The successful Action result envelope is the tighter carrier for this response. */
export const MACHINE_RPC_MAX_RESPONSE_UTF8_BYTES = Math.min(
  machineReplySocketBudgetBytes,
  EXTERNAL_ACTION_RESULT_MAX_SERIALIZED_BYTES,
);

const MAXIMUM_UTF8_EXTERNAL_ACTION_ID_V1 = '😀'.repeat(EXTERNAL_ACTION_ACTION_ID_MAX_LENGTH / 2);
const MAXIMUM_UTF8_EXTERNAL_ACTION_REQUEST_ID_V1 = '😀'.repeat(
  EXTERNAL_ACTION_REQUEST_ID_MAX_LENGTH_V1 / 2,
);

/** Measures a result inside the largest valid public Action response framing. */
export function measureExternalActionResultResponseEnvelopeUtf8BytesV1(result: unknown): number {
  return measureSerializedValidatedStrictPluginJsonUtf8Bytes({
    v: 1,
    actionId: MAXIMUM_UTF8_EXTERNAL_ACTION_ID_V1,
    requestId: MAXIMUM_UTF8_EXTERNAL_ACTION_REQUEST_ID_V1,
    execution: { ok: true, result },
  }, 'externalActionResultResponse');
}

/** Whether a strict-JSON result fits the complete public Action response envelope. */
export function isExternalActionResultWithinResponseEnvelopeLimitV1(result: unknown): boolean {
  try {
    return measureExternalActionResultResponseEnvelopeUtf8BytesV1(result)
      <= EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES;
  } catch {
    return false;
  }
}
