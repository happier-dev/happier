import type { SessionMetadataMutationFailureCodeV1, SessionMetadataOwnerPatchV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import type { UsageSessionTimingV1 } from '@happier-dev/protocol/usage/usageWorkEvidence';
import type { SessionMetadataTuplePatchV1, SessionMetadataOwnerMigrationPatchV1, SessionOwnerMetadataEnvelopeV1, SessionOwnerMetadataV1, SessionSentSecretsV1, SessionSharedMetadataV1, SessionDisplayProjectionV1, SessionSharedDisplayV1, SessionOwnerDisplayV1, SessionSharedDisplayEnvelopeV1, SessionOwnerDisplayEnvelopeV1 } from '@happier-dev/protocol';

type SessionMetadataSchemasModule = typeof import('@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1');
type SessionDisplayProjectionModule = typeof import('@happier-dev/protocol/sessions/metadata/sessionDisplayProjectionV1');
type SessionDisplaySchemasModule = typeof import('@happier-dev/protocol/sessions/metadata/sessionDisplaySchemasV1');
type UsageWorkEvidenceModule = typeof import('@happier-dev/protocol/usage/usageWorkEvidence');

let sessionMetadataSchemasPromise: Promise<SessionMetadataSchemasModule> | undefined;
function loadSessionMetadataSchemas(): Promise<SessionMetadataSchemasModule> {
  return (sessionMetadataSchemasPromise ??= import('@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1').catch((error) => {
    sessionMetadataSchemasPromise = undefined;
    throw error;
  }));
}

let sessionDisplayModulesPromise: Promise<Readonly<{
  projection: SessionDisplayProjectionModule;
  schemas: SessionDisplaySchemasModule;
}>> | undefined;
function loadSessionDisplayModules(): Promise<Readonly<{
  projection: SessionDisplayProjectionModule;
  schemas: SessionDisplaySchemasModule;
}>> {
  return (sessionDisplayModulesPromise ??= Promise.all([
    import('@happier-dev/protocol/sessions/metadata/sessionDisplayProjectionV1'),
    import('@happier-dev/protocol/sessions/metadata/sessionDisplaySchemasV1'),
  ]).then(([projection, schemas]) => ({ projection, schemas })).catch((error) => {
    sessionDisplayModulesPromise = undefined;
    throw error;
  }));
}

let usageWorkEvidencePromise: Promise<UsageWorkEvidenceModule> | undefined;
function loadUsageWorkEvidence(): Promise<UsageWorkEvidenceModule> {
  return (usageWorkEvidencePromise ??= import('@happier-dev/protocol/usage/usageWorkEvidence').catch((error) => {
    usageWorkEvidencePromise = undefined;
    throw error;
  }));
}

export type SessionMetadataOwnerTupleMutationValueV1<M, A> = Readonly<{
  metadata: M;
  sharedMetadata: SessionSharedMetadataV1;
  ownerMetadata: SessionOwnerMetadataV1 | null;
  agentState: A | null;
}>;

export type SessionMetadataLegacyOwnerTupleMutationValueV1<M, A> =
  Readonly<{
    metadata: M;
    agentState: A | null;
  }>;

export type SessionMetadataLegacyOwnerTupleMutationSnapshotV1<M, A> =
  Readonly<{
    mode: 'legacy_owner';
    metadataLayoutVersion: 0;
    metadataVersion: number;
    metadataCiphertext: string;
    ownerMetadata: null;
    encryptedSource?: Readonly<{ sessionId: string; sessionDataKey: Uint8Array | null }>;
    agentStateVersion: number;
    agentStateCiphertext: string | null;
    value: SessionMetadataLegacyOwnerTupleMutationValueV1<M, A>;
  }>;

export type SessionMetadataSharedEditorTupleMutationValueV1<M> =
  Readonly<{
    metadata: M;
    sharedMetadata: SessionSharedMetadataV1;
    ownerMetadata: null;
    agentState: null;
  }>;

export type SessionMetadataOwnerTupleMutationSnapshotV1<M, A> = Readonly<{
  mode: 'owner';
  metadataLayoutVersion: 1;
  metadataVersion: number;
  sharedMetadataCiphertext: string;
  ownerMetadataEnvelope: SessionOwnerMetadataEnvelopeV1;
  rawSharedMetadata?: unknown;
  rawOwnerMetadata?: unknown;
  /** The owner envelope opened only with the Account's previous recovery key. */
  ownerMetadataEnvelopeRetired?: true;
  agentStateVersion: number;
  agentStateCiphertext: string | null;
  displayProjectionV1?: SessionDisplayProjectionV1 | null;
  /** Actual leaf-open results from this captured full read; never wire authority. */
  displayProjectionV1Availability?: Readonly<{ shared: boolean; owner: boolean }>;
  value: SessionMetadataOwnerTupleMutationValueV1<M, A>;
}>;

export type SessionMetadataSharedEditorTupleMutationSnapshotV1<M> =
  Readonly<{
    mode: 'shared_editor';
    metadataLayoutVersion: 1;
    metadataVersion: number;
    sharedMetadataCiphertext: string;
    displayProjectionV1?: SessionDisplayProjectionV1 | null;
    rawSharedMetadata?: unknown;
    value: SessionMetadataSharedEditorTupleMutationValueV1<M>;
  }>;

export type SessionMetadataTupleMutationSnapshotV1<M, A> =
  | SessionMetadataLegacyOwnerTupleMutationSnapshotV1<M, A>
  | SessionMetadataOwnerTupleMutationSnapshotV1<M, A>
  | SessionMetadataSharedEditorTupleMutationSnapshotV1<M>;

export type SessionMetadataTupleMutationV1<M, A> =
  | Readonly<{
      kind: 'metadata';
      expectedMetadataRevision?: number;
      update: (metadata: M, metadataRevision?: number) => M | Promise<M>;
    }>
  | Readonly<{
      kind: 'agentState';
      update: (agentState: A) => A | Promise<A>;
    }>
  /**
   * The owner's explicit request to split a layout-0 tuple into the canonical
   * layout-1 owner/shared tuple without changing any value (PA-L2). It commits
   * through the value-preserving `owner_migration` CAS. Ordinary edits follow
   * that split through their own layout-1 tuple CAS.
   * A tuple that is already layout 1 is complete and commits nothing; a
   * layout-0 tuple without owner currentness is refused typed, never written
   * through the legacy writer.
   */
  | Readonly<{
      kind: 'ownerMigration';
    }>
  /** Repair retained display through the same owner tuple CAS, without a value edit. */
  | Readonly<{
      kind: 'ensureDisplayProjection';
    }>
  /** Seal a retired owner envelope and its display again with the current key, without a value edit. */
  | Readonly<{
      kind: 'ownerReseal';
      sessionId: string;
    }>;

export type SessionMetadataTupleMutationCryptoV1 = Readonly<{
  sharedMetadataIsPlain?: () => boolean;
  encryptPayload: (payload: unknown) => Promise<string>;
  encodeOwnerMetadata: (
    ownerMetadata: SessionOwnerMetadataV1,
    retainedOwnerMetadata?: SessionOwnerMetadataV1,
  ) => SessionOwnerMetadataEnvelopeV1
    | Promise<SessionOwnerMetadataEnvelopeV1>;
  /** Seal only the canonical projected value with the captured Session key/mode. */
  encodeSharedDisplay?: (display: SessionSharedDisplayV1) => SessionSharedDisplayEnvelopeV1 | Promise<SessionSharedDisplayEnvelopeV1>;
  /** Owner authority only. Shared editors never call this Account-domain encoder. */
  encodeOwnerDisplay?: (display: SessionOwnerDisplayV1) => SessionOwnerDisplayEnvelopeV1 | Promise<SessionOwnerDisplayEnvelopeV1>;
}>;

export type SessionMetadataOwnerMigrationCurrentnessV1 =
  | Readonly<{
      expectedAccountEncryptionMode: 'plain';
      expectedAccountContentPublicKeyFingerprint: null;
    }>
  | Readonly<{
      expectedAccountEncryptionMode: 'e2ee';
      expectedAccountContentPublicKeyFingerprint: string;
    }>;

export type SessionMetadataLegacyOwnerMutationRequestV1<M, A> =
  | Readonly<{
      kind: 'metadata';
      usageTimingV1: UsageSessionTimingV1;
      current:
        SessionMetadataLegacyOwnerTupleMutationSnapshotV1<M, A>;
      updatedMetadata: M;
      mutation: Extract<
        SessionMetadataTupleMutationV1<M, A>,
        Readonly<{ kind: 'metadata' }>
      >;
    }>
  | Readonly<{
      kind: 'agentState';
      usageTimingV1: UsageSessionTimingV1;
      current:
        SessionMetadataLegacyOwnerTupleMutationSnapshotV1<M, A>;
      updatedAgentState: A;
      mutation: Extract<
        SessionMetadataTupleMutationV1<M, A>,
        Readonly<{ kind: 'agentState' }>
      >;
    }>;

export type SessionMetadataTupleMutationCommitResultV1<M, A> =
  | Readonly<{
      result: 'success';
      metadataVersion: number;
      agentStateVersion?: number;
    }>
  | Readonly<{
      result: 'conflict';
      currentSnapshot?: SessionMetadataTupleMutationSnapshotV1<M, A>;
    }>;

export type SessionMetadataRetainedPlainWriteV1 = Readonly<{
  knownOwnerEnvelopes?: Pick<SessionMetadataOwnerPatchV1, 'expectedOwnerMetadata' | 'ownerMetadata'>;
}>;

function isInvalidParametersRefusal(error: unknown): boolean {
  const response = error instanceof Error ? readMetadataRecord(error.cause) : null;
  const body = readMetadataRecord(response?.body);
  return response?.status === 400 && body !== null
    && Object.keys(body).length === 1 && body.error === 'Invalid parameters';
}

type TupleMutationError = Error & {
  code: SessionMetadataMutationFailureCodeV1;
  retryable: false;
  unsupportedFields?: readonly string[];
};

function createTupleMutationError(
  message: string,
  code: TupleMutationError['code'],
  unsupportedFields?: readonly string[],
): TupleMutationError {
  return Object.assign(new Error(message), {
    code,
    retryable: false as const,
    ...(unsupportedFields ? { unsupportedFields } : {}),
  });
}

/**
 * Browser-safe structural equality for the JSON-shaped tuple domain.
 *
 * Object key insertion order is intentionally irrelevant. This is the single
 * semantic no-op and owner-projection comparison used by every client.
 */
function tupleValuesEqual(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (
    left === null
    || right === null
    || typeof left !== 'object'
    || typeof right !== 'object'
  ) {
    return false;
  }
  if (Array.isArray(left) || Array.isArray(right)) {
    if (!Array.isArray(left) || !Array.isArray(right)) return false;
    if (left.length !== right.length) return false;
    return left.every((value, index) =>
      tupleValuesEqual(value, right[index]));
  }
  const leftRecord = left as Readonly<Record<string, unknown>>;
  const rightRecord = right as Readonly<Record<string, unknown>>;
  // JSON object serialization omits undefined-valued properties. Treat those
  // properties as absent so a compatibility view containing optional
  // `undefined` keys remains semantically equal to its strict wire projection.
  const leftKeys = Object.keys(leftRecord)
    .filter((key) => leftRecord[key] !== undefined);
  const rightKeys = Object.keys(rightRecord)
    .filter((key) => rightRecord[key] !== undefined);
  if (leftKeys.length !== rightKeys.length) return false;
  return leftKeys.every((key) =>
    Object.prototype.hasOwnProperty.call(rightRecord, key)
    && tupleValuesEqual(leftRecord[key], rightRecord[key]));
}

function readMetadataRecord(value: unknown): Readonly<Record<string, unknown>> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Readonly<Record<string, unknown>>
    : null;
}

/** Carry only extensions of the admitted source, keeping known removals and replacements. */
function retainStoredMetadataFields<T>(raw: unknown, previous: unknown, next: T): T {
  const rawRecord = readMetadataRecord(raw);
  const previousRecord = readMetadataRecord(previous);
  const nextRecord = readMetadataRecord(next);
  if (!rawRecord || !previousRecord || !nextRecord) {
    // An edited array has no stable correspondence with the source elements.
    return Array.isArray(raw) && Array.isArray(next) && tupleValuesEqual(previous, next) ? raw as T : next;
  }
  const fields: [string, unknown][] = [];
  for (const [key, value] of Object.entries(rawRecord)) {
    if (!Object.hasOwn(previousRecord, key) && !Object.hasOwn(nextRecord, key)) {
      fields.push([key, value]);
    } else if (Object.hasOwn(previousRecord, key) && Object.hasOwn(nextRecord, key)) {
      const retained = retainStoredMetadataFields(value, previousRecord[key], nextRecord[key]);
      if (retained !== nextRecord[key]) fields.push([key, retained]);
    }
  }
  return fields.length === 0 ? next : { ...next, ...Object.fromEntries(fields) };
}

/** Produce display from this exact tuple transition, never from an adapter-owned summary. */
async function prepareDisplayProjection<M, A>(params: Readonly<{
  current?: SessionMetadataOwnerTupleMutationSnapshotV1<M, A> | SessionMetadataSharedEditorTupleMutationSnapshotV1<M>;
  sharedMetadata: SessionSharedMetadataV1;
  ownerMetadata?: SessionOwnerMetadataV1;
  sourceMetadataVersion: number;
  crypto: SessionMetadataTupleMutationCryptoV1;
  requireAvailableProof?: true;
}>): Promise<SessionDisplayProjectionV1 | null> {
  try {
    const {
      projection: { projectSessionDisplayV1 },
      schemas: {
        SessionDisplayProjectionV1Schema,
        SessionSharedDisplayEnvelopeV1Schema,
        SessionOwnerDisplayEnvelopeV1Schema,
      },
    } = await loadSessionDisplayModules();
    const next = projectSessionDisplayV1(params);
    const parsed = SessionDisplayProjectionV1Schema.safeParse(params.current?.displayProjectionV1);
    const current = parsed.success && params.current
      && parsed.data.sourceMetadataVersion === params.current.metadataVersion
      && parsed.data.metadataLayoutVersion === params.current.metadataLayoutVersion ? parsed.data : null;
    // Derive both semantic values before any crypto callback. The tuple's existing
    // CAS proves the unchanged full source; the sidecar has no independent writer.
    const previous = current && params.current ? projectSessionDisplayV1({
      sharedMetadata: params.current.value.sharedMetadata,
      ...(params.current.mode === 'owner' && params.current.value.ownerMetadata
        ? { ownerMetadata: params.current.value.ownerMetadata } : {}),
    }) : null;
    const availability = params.current?.mode === 'owner' ? params.current.displayProjectionV1Availability : undefined;
    const shared = current && previous && (!params.requireAvailableProof || availability?.shared === true)
      && tupleValuesEqual(previous.shared, next.shared)
      ? current.shared
      : params.crypto.encodeSharedDisplay
        ? SessionSharedDisplayEnvelopeV1Schema.parse(await params.crypto.encodeSharedDisplay(next.shared)) : null;
    if (!shared) return null;
    const owner = params.current?.mode === 'owner' && params.current.value.ownerMetadata === null
      ? current?.owner
      : next.owner
      ? current?.owner && previous?.owner && (!params.requireAvailableProof || availability?.owner === true)
        && tupleValuesEqual(previous.owner, next.owner)
        ? current.owner
        : params.crypto.encodeOwnerDisplay
          ? SessionOwnerDisplayEnvelopeV1Schema.parse(await params.crypto.encodeOwnerDisplay(next.owner)) : undefined
      : undefined;
    return SessionDisplayProjectionV1Schema.parse({ v: 1, metadataLayoutVersion: 1,
      sourceMetadataVersion: params.sourceMetadataVersion, shared, ...(owner ? { owner } : {}) });
  } catch (error) {
    if (params.requireAvailableProof || params.current?.mode === 'owner' && params.current.value.ownerMetadata === null) throw error;
    // Display is a derived leaf; a failed projection or seal withdraws it from
    // this CAS without preventing the authoritative full tuple mutation.
    console.warn('[SessionDisplay] Projection unavailable; withdrawing display from metadata tuple write');
    return null;
  }
}

function applyMetadataUpdate<M>(metadata: M, update: (metadata: M, metadataRevision?: number) => M | Promise<M>, metadataRevision?: number): M | Promise<M> {
  const readContext = (value: unknown): unknown => value !== null && typeof value === 'object'
    ? Reflect.get(value, 'attestedContext') : undefined;
  const initial = readContext(metadata);
  // Capture primitive birth facts before invoking even an in-place updater.
  const before = initial !== null && typeof initial === 'object' ? { ...initial } : initial;
  // A refused in-place update must not change the live snapshot either.
  const updateInput = metadata !== null && typeof metadata === 'object' && !Array.isArray(metadata)
    ? { ...metadata, ...(initial === undefined ? {} : { attestedContext:
      initial !== null && typeof initial === 'object' ? { ...initial } : initial }) } as M
    : metadata;
  const verify = (updated: M): M => {
    if (!tupleValuesEqual(before, readContext(updated))) {
      throw createTupleMutationError('Session attestation is immutable after birth', 'session_attested_context_read_only');
    }
    return updated;
  };
  const updated = update(updateInput, metadataRevision);
  // The legacy socket writer requires synchronous callbacks to stay synchronous.
  return updated && typeof (updated as Promise<M>).then === 'function'
    ? Promise.resolve(updated).then(verify) : verify(updated as M);
}

function tupleSourceIsExact<M, A>(
  left: SessionMetadataTupleMutationSnapshotV1<M, A>,
  right: SessionMetadataTupleMutationSnapshotV1<M, A>,
): boolean {
  if (left.mode !== right.mode) return false;
  if (left.mode === 'legacy_owner' && right.mode === 'legacy_owner') {
    return left.metadataVersion === right.metadataVersion
      && left.metadataCiphertext === right.metadataCiphertext
      && left.ownerMetadata === null
      && right.ownerMetadata === null
      && left.agentStateVersion === right.agentStateVersion
      && left.agentStateCiphertext === right.agentStateCiphertext;
  }
  if (left.mode === 'owner' && right.mode === 'owner') {
    return left.metadataVersion === right.metadataVersion
      && left.sharedMetadataCiphertext
        === right.sharedMetadataCiphertext
      && tupleValuesEqual(
        left.ownerMetadataEnvelope,
        right.ownerMetadataEnvelope,
      )
      && left.agentStateVersion === right.agentStateVersion
      && left.agentStateCiphertext === right.agentStateCiphertext
      && tupleValuesEqual(left.displayProjectionV1 ?? null, right.displayProjectionV1 ?? null);
  }
  return left.mode === 'shared_editor'
    && right.mode === 'shared_editor'
    && left.metadataVersion === right.metadataVersion
    && left.sharedMetadataCiphertext
      === right.sharedMetadataCiphertext
    && tupleValuesEqual(left.displayProjectionV1 ?? null, right.displayProjectionV1 ?? null);
}

function tupleIsExactPreparedResult<M, A>(params: Readonly<{
  source: SessionMetadataTupleMutationSnapshotV1<M, A>;
  prepared:
    | PreparedOwnerMutation<M, A>
    | PreparedSharedEditorMutation<M>;
  refreshed: SessionMetadataTupleMutationSnapshotV1<M, A>;
}>): boolean {
  const { source, prepared, refreshed } = params;
  if (
    source.mode === 'legacy_owner'
    && prepared.mode === 'owner'
    && refreshed.mode === 'owner'
  ) {
    return refreshed.metadataVersion === source.metadataVersion + 1
      && refreshed.sharedMetadataCiphertext
        === prepared.sharedMetadataCiphertext
      && tupleValuesEqual(
        refreshed.ownerMetadataEnvelope,
        prepared.ownerMetadataEnvelope,
      )
      && refreshed.agentStateVersion === source.agentStateVersion + 1
      && refreshed.agentStateCiphertext
        === prepared.agentStateCiphertext
      && tupleValuesEqual(refreshed.displayProjectionV1 ?? null, prepared.displayProjectionV1);
  }
  if (
    source.mode === 'owner'
    && prepared.mode === 'owner'
    && refreshed.mode === 'owner'
  ) {
    const expectedOwner = prepared.ownerMetadataEnvelope;
    const observedOwner = refreshed.ownerMetadataEnvelope;
    // The read projects plaintext owner metadata. When the write carried
    // retained fields, compare those too using the mutation snapshot.
    const retainedPlain = expectedOwner.t === 'plain' && observedOwner.t === 'plain'
      && !tupleValuesEqual(expectedOwner.v, prepared.value.ownerMetadata);
    const observedOwnerEnvelope = retainedPlain
      ? { t: 'plain', v: refreshed.rawOwnerMetadata ?? observedOwner.v }
      : observedOwner;
    return refreshed.metadataVersion === source.metadataVersion + 1
      && refreshed.sharedMetadataCiphertext
        === prepared.sharedMetadataCiphertext
      && tupleValuesEqual(observedOwnerEnvelope, expectedOwner)
      && refreshed.agentStateVersion === source.agentStateVersion
        + (prepared.agentStateCiphertext === source.agentStateCiphertext ? 0 : 1)
      && refreshed.agentStateCiphertext
        === prepared.agentStateCiphertext
      && tupleValuesEqual(refreshed.displayProjectionV1 ?? null, prepared.displayProjectionV1);
  }
  return source.mode === 'shared_editor'
    && prepared.mode === 'shared_editor'
    && refreshed.mode === 'shared_editor'
    && refreshed.metadataVersion === source.metadataVersion + 1
    && refreshed.sharedMetadataCiphertext
      === prepared.sharedMetadataCiphertext
    && tupleValuesEqual(refreshed.displayProjectionV1 ?? null, prepared.displayProjectionV1);
}

type PreparedOwnerMutation<M, A> = Readonly<{
  mode: 'owner';
  value: SessionMetadataOwnerTupleMutationValueV1<M, A>;
  rawSharedMetadata?: unknown;
  rawOwnerMetadata?: unknown;
  sharedMetadataCiphertext: string;
  ownerMetadataEnvelope: SessionOwnerMetadataEnvelopeV1;
  agentStateCiphertext: string | null;
  displayProjectionV1: SessionDisplayProjectionV1 | null;
  displayProjectionV1Availability?: Readonly<{ shared: boolean; owner: boolean }>;
}>;

type PreparedSharedEditorMutation<M> = Readonly<{
  mode: 'shared_editor';
  value: SessionMetadataSharedEditorTupleMutationValueV1<M>;
  rawSharedMetadata?: unknown;
  sharedMetadataCiphertext: string;
  displayProjectionV1: SessionDisplayProjectionV1 | null;
}>;

function assertReviewedMetadataRevision<M, A>(current: SessionMetadataTupleMutationSnapshotV1<M, A>, mutation: SessionMetadataTupleMutationV1<M, A>): void {
  if (mutation.kind !== 'metadata' || mutation.expectedMetadataRevision === undefined) return;
  if (!Number.isSafeInteger(mutation.expectedMetadataRevision) || mutation.expectedMetadataRevision < 0
    || current.metadataVersion !== mutation.expectedMetadataRevision) {
    throw createTupleMutationError('Reviewed Session metadata revision changed', 'metadata_tuple_conflict');
  }
}

async function prepareLegacyOwnerMigration<M, A>(params: Readonly<{
  current: SessionMetadataLegacyOwnerTupleMutationSnapshotV1<M, A>;
  mutation: SessionMetadataTupleMutationV1<M, A>;
  crypto: SessionMetadataTupleMutationCryptoV1;
  readCurrentness: () => Promise<SessionMetadataOwnerMigrationCurrentnessV1>;
}>): Promise<Readonly<{
  prepared: PreparedOwnerMutation<M, A>;
  currentness: SessionMetadataOwnerMigrationCurrentnessV1;
}> | null> {
  const { current, mutation, crypto } = params;
  assertReviewedMetadataRevision(current, mutation);
  const metadata = current.value.metadata;
  const agentState = current.value.agentState;
  if (mutation.kind === 'metadata') {
    const updatedMetadata = await applyMetadataUpdate(metadata, mutation.update, current.metadataVersion);
    if (tupleValuesEqual(updatedMetadata, metadata)) {
      return null;
    }
  } else if (mutation.kind === 'agentState') {
    const baseAgentState = agentState ?? ({} as A);
    const updatedAgentState = await mutation.update(baseAgentState);
    if (tupleValuesEqual(updatedAgentState, baseAgentState)) {
      return null;
    }
  }
  // Migration preserves every source value 0.3 still keeps; released facts it dropped
  // must not hold the Session back. The server validates this privacy split with the
  // same stored read, independently of the subsequent ordinary edit.
  const {
    createSessionOwnerMetadataV1,
    projectSessionOwnerCompatibilityViewV1,
    projectSessionSharedMetadataV1,
  } = await loadSessionMetadataSchemas();
  const createdOwnerMetadata = createSessionOwnerMetadataV1({
    metadata,
  }, 'stored');
  if (!createdOwnerMetadata.ok) {
    throw createTupleMutationError(
      `Unsupported owner Session metadata: ${
        createdOwnerMetadata.unsupportedFields.join(', ')
      }`,
      'metadata_privacy_upgrade_required',
      createdOwnerMetadata.unsupportedFields,
    );
  }
  const currentness = await params.readCurrentness();
  const source = currentness.expectedAccountEncryptionMode === 'e2ee' ? current.encryptedSource : undefined;
  let ownerMetadata = createdOwnerMetadata.ownerMetadata;
  if (source) {
    // Others may know a Session's own key, so such a Session isn't named: a name would read as made by the Account.
    const { computeSessionKeyDigestV1 } = await import('@happier-dev/protocol/sessions/metadata/sessionMetadataEnvelopesV1');
    ownerMetadata = { ...ownerMetadata, ...(source.sessionDataKey ? {} : { sessionId: source.sessionId }),
      sessionKeyDigest: computeSessionKeyDigestV1(source.sessionId, source.sessionDataKey) };
  }
  const sharedMetadata = projectSessionSharedMetadataV1({
    metadata,
    agentState,
    sourceMetadataLayoutVersion: 0,
  });
  const displayProjectionV1 = await prepareDisplayProjection({
    sharedMetadata, ownerMetadata,
    sourceMetadataVersion: current.metadataVersion + 1, crypto,
    ...(mutation.kind === 'ensureDisplayProjection' ? { requireAvailableProof: true } : {}),
  });
  if (mutation.kind === 'ensureDisplayProjection' && !displayProjectionV1?.owner) {
    throw createTupleMutationError('Session display production requires shared and owner encoders', 'metadata_privacy_upgrade_required');
  }
  const prepared: PreparedOwnerMutation<M, A> = {
    mode: 'owner',
    value: {
      metadata: projectSessionOwnerCompatibilityViewV1({
        sharedMetadata,
        ownerMetadata,
      }) as unknown as M,
      sharedMetadata,
      ownerMetadata,
      agentState,
    },
    displayProjectionV1,
    ...(mutation.kind === 'ensureDisplayProjection'
      ? { displayProjectionV1Availability: { shared: true, owner: true } } : {}),
    sharedMetadataCiphertext: await crypto.encryptPayload(sharedMetadata),
    ownerMetadataEnvelope:
      await crypto.encodeOwnerMetadata(ownerMetadata),
    // The split doesn't touch the Agent state. Its stored bytes also hold facts this
    // client doesn't know, which its own reading would leave out.
    agentStateCiphertext: current.agentStateCiphertext,
  };
  return { currentness, prepared };
}

async function buildOwnerMigrationPatchV1<M, A>(params: Readonly<{
  current: SessionMetadataLegacyOwnerTupleMutationSnapshotV1<M, A>;
  prepared: PreparedOwnerMutation<M, A>;
  currentness: SessionMetadataOwnerMigrationCurrentnessV1;
}>): Promise<SessionMetadataOwnerMigrationPatchV1> {
  const { projectUsageSessionTimingV1 } = await loadUsageWorkEvidence();
  return {
    mode: 'owner_migration',
    usageTimingV1: projectUsageSessionTimingV1(params.prepared.value),
    ...params.currentness,
    source: {
      metadataLayoutVersion: 0,
      metadata: {
        version: params.current.metadataVersion,
        ciphertext: params.current.metadataCiphertext,
      },
      ownerMetadata: null,
      agentState: {
        version: params.current.agentStateVersion,
        ciphertext: params.current.agentStateCiphertext,
      },
    },
    target: {
      metadataLayoutVersion: 1,
      displayProjectionV1: params.prepared.displayProjectionV1,
      sharedMetadata: {
        ciphertext: params.prepared.sharedMetadataCiphertext,
      },
      ownerMetadata: params.prepared.ownerMetadataEnvelope,
      agentState: {
        ciphertext: params.prepared.agentStateCiphertext,
      },
    },
  };
}

function buildCommittedOwnerSnapshot<M, A>(params: Readonly<{
  prepared: PreparedOwnerMutation<M, A>;
  metadataVersion: number;
  agentStateVersion: number;
}>): SessionMetadataOwnerTupleMutationSnapshotV1<M, A> {
  return {
    mode: 'owner',
    metadataLayoutVersion: 1,
    metadataVersion: params.metadataVersion,
    displayProjectionV1: params.prepared.displayProjectionV1 === null ? null
      : { ...params.prepared.displayProjectionV1, sourceMetadataVersion: params.metadataVersion },
    ...(params.prepared.displayProjectionV1Availability
      ? { displayProjectionV1Availability: params.prepared.displayProjectionV1Availability } : {}),
    sharedMetadataCiphertext: params.prepared.sharedMetadataCiphertext,
    rawSharedMetadata: params.prepared.rawSharedMetadata,
    rawOwnerMetadata: params.prepared.rawOwnerMetadata,
    ownerMetadataEnvelope: params.prepared.ownerMetadataEnvelope,
    agentStateVersion: params.agentStateVersion,
    agentStateCiphertext: params.prepared.agentStateCiphertext,
    value: params.prepared.value,
  };
}

export type SessionSentSecretsUpdateV1 = SessionSentSecretsV1 | null
  | ((current: SessionSentSecretsV1 | undefined) => SessionSentSecretsV1 | null | undefined);

async function prepareTupleMutation<M, A>(params: Readonly<{
  current: SessionMetadataTupleMutationSnapshotV1<M, A>;
  mutation: SessionMetadataTupleMutationV1<M, A>;
  crypto: SessionMetadataTupleMutationCryptoV1;
  projectKey?: string | null;
  workspaceId?: string | null;
  botPausedAt?: number | null;
  sentSecrets?: SessionSentSecretsUpdateV1;
  clearAgentState?: true;
}>): Promise<
  | PreparedOwnerMutation<M, A>
  | PreparedSharedEditorMutation<M>
  | null
> {
  const { current, mutation, crypto } = params;

  assertReviewedMetadataRevision(current, mutation);
  if ((params.projectKey !== undefined || params.workspaceId !== undefined || params.botPausedAt !== undefined) && current.mode !== 'owner') {
    throw createTupleMutationError('Session routing metadata requires a layout-one owner tuple', 'metadata_privacy_upgrade_required');
  }
  if (current.mode === 'legacy_owner') {
    throw createTupleMutationError(
      'Legacy Session metadata mutation delegate is unavailable',
      'metadata_privacy_upgrade_required',
    );
  }

  if (params.clearAgentState && (current.mode !== 'owner' || !current.value.ownerMetadata || mutation.kind !== 'metadata')) {
    throw createTupleMutationError('Clearing Agent state requires a full owner metadata update', 'metadata_privacy_upgrade_required');
  }

  // A layout-1 tuple has already been migrated; the explicit request is complete.
  if (mutation.kind === 'ownerMigration') return null;

  if (mutation.kind === 'ensureDisplayProjection') {
    if (current.mode !== 'owner' || !current.value.ownerMetadata) {
      throw createTupleMutationError('Display backfill requires the full owner tuple', 'metadata_privacy_upgrade_required');
    }
    const { schemas: { SessionDisplayProjectionV1Schema } } = await loadSessionDisplayModules();
    const parsed = SessionDisplayProjectionV1Schema.safeParse(current.displayProjectionV1);
    if (parsed.success && parsed.data.sourceMetadataVersion === current.metadataVersion
      && parsed.data.metadataLayoutVersion === current.metadataLayoutVersion && parsed.data.owner
      && current.displayProjectionV1Availability?.shared === true && current.displayProjectionV1Availability.owner === true) return null;
    const displayProjectionV1 = await prepareDisplayProjection({ current,
      sharedMetadata: current.value.sharedMetadata, ownerMetadata: current.value.ownerMetadata,
      sourceMetadataVersion: current.metadataVersion + 1, crypto, requireAvailableProof: true,
    });
    if (!displayProjectionV1?.owner) {
      throw createTupleMutationError('Session display production requires shared and owner encoders', 'metadata_privacy_upgrade_required');
    }
    return { mode: 'owner', value: current.value, displayProjectionV1,
      rawSharedMetadata: current.rawSharedMetadata, rawOwnerMetadata: current.rawOwnerMetadata,
      displayProjectionV1Availability: { shared: true, owner: true },
      sharedMetadataCiphertext: current.sharedMetadataCiphertext,
      ownerMetadataEnvelope: current.ownerMetadataEnvelope, agentStateCiphertext: current.agentStateCiphertext };
  }

  if (mutation.kind === 'ownerReseal') {
    if (current.mode !== 'owner' || !current.value.ownerMetadata) {
      throw createTupleMutationError('Owner metadata reseal requires the full owner tuple', 'metadata_privacy_upgrade_required');
    }
    if (!current.ownerMetadataEnvelopeRetired) return null;
    const { sharedMetadata, ownerMetadata } = current.value;
    // Details that name another Session are never sealed again for this one.
    if (ownerMetadata.sessionId !== undefined && ownerMetadata.sessionId !== mutation.sessionId) return null;
    const { projectSessionMetadataRetentionSourceV1 } = await loadSessionMetadataSchemas();
    const rawOwnerMetadata = retainStoredMetadataFields(
      projectSessionMetadataRetentionSourceV1('owner', current.rawOwnerMetadata), ownerMetadata, ownerMetadata,
    );
    return { mode: 'owner', value: current.value,
      rawSharedMetadata: current.rawSharedMetadata, rawOwnerMetadata,
      displayProjectionV1: await prepareDisplayProjection({ current: { ...current, displayProjectionV1: null },
        sharedMetadata, ownerMetadata, sourceMetadataVersion: current.metadataVersion + 1, crypto }),
      sharedMetadataCiphertext: current.sharedMetadataCiphertext,
      ownerMetadataEnvelope: await crypto.encodeOwnerMetadata(ownerMetadata, rawOwnerMetadata === ownerMetadata ? undefined : rawOwnerMetadata),
      agentStateCiphertext: current.agentStateCiphertext };
  }

  if (current.mode === 'shared_editor') {
    if (mutation.kind !== 'metadata') {
      throw createTupleMutationError(
        'Shared editors cannot mutate owner Agent state',
        'metadata_privacy_upgrade_required',
      );
    }
    const updatedMetadata = await applyMetadataUpdate(current.value.metadata, mutation.update, current.metadataVersion);
    if (tupleValuesEqual(updatedMetadata, current.value.metadata)) {
      return null;
    }
    const { SessionSharedMetadataV1Schema, projectSessionMetadataRetentionSourceV1 } = await loadSessionMetadataSchemas();
    const strictShared = SessionSharedMetadataV1Schema.safeParse(
      updatedMetadata,
    );
    if (!strictShared.success) {
      throw createTupleMutationError(
        'Shared Session metadata contains owner-only or unsupported fields',
        'metadata_privacy_upgrade_required',
      );
    }
    const rawSharedMetadata = retainStoredMetadataFields(
      projectSessionMetadataRetentionSourceV1('shared', current.rawSharedMetadata), current.value.sharedMetadata, strictShared.data,
    );
    return {
      mode: 'shared_editor',
      rawSharedMetadata,
      value: {
        metadata: strictShared.data as unknown as M,
        sharedMetadata: strictShared.data,
        ownerMetadata: null,
        agentState: null,
      },
      displayProjectionV1: await prepareDisplayProjection({ current, sharedMetadata: strictShared.data,
        sourceMetadataVersion: current.metadataVersion + 1, crypto }),
      sharedMetadataCiphertext:
        await crypto.encryptPayload(rawSharedMetadata),
    };
  }

  const clearsAgentState = params.clearAgentState === true && current.agentStateCiphertext !== null;
  let updatedMetadata = current.value.metadata;
  let updatedAgentState = clearsAgentState ? null : current.value.agentState;
  if (mutation.kind === 'metadata') {
    updatedMetadata = await applyMetadataUpdate(current.value.metadata, mutation.update, current.metadataVersion);
    if (!clearsAgentState && params.projectKey === undefined && params.workspaceId === undefined && params.botPausedAt === undefined
      && params.sentSecrets === undefined && tupleValuesEqual(updatedMetadata, current.value.metadata)) {
      return null;
    }
  } else {
    const baseAgentState = current.value.agentState ?? ({} as A);
    updatedAgentState = await mutation.update(baseAgentState);
    if (tupleValuesEqual(updatedAgentState, baseAgentState)) {
      return null;
    }
  }

  const {
    createSessionOwnerMetadataV1,
    projectSessionOwnerCompatibilityViewV1,
    projectSessionSharedMetadataV1,
    projectSessionMetadataRetentionSourceV1,
    SessionSharedMetadataV1Schema,
  } = await loadSessionMetadataSchemas();
  const sharedRetentionSource = projectSessionMetadataRetentionSourceV1('shared', current.rawSharedMetadata);
  let ownerMetadata = current.value.ownerMetadata;
  if (!ownerMetadata) {
    const { publicAgentState: previousPublicState, ...currentShared } = current.value.sharedMetadata;
    const nextShared = SessionSharedMetadataV1Schema.safeParse(updatedMetadata);
    if (!nextShared.success || !tupleValuesEqual(nextShared.data.publicAgentState, previousPublicState)) {
      // Name the owner fields (never their values) so the writer that needs the daemon is visible.
      const fields = nextShared.success ? ['publicAgentState'] : [...new Set(nextShared.error.issues.flatMap(issue =>
        issue.code === 'unrecognized_keys' ? issue.keys : issue.path.slice(0, 1).map(String)))];
      throw createTupleMutationError(`Session-key writer cannot change owner metadata: ${fields.join(', ')}`,
        'metadata_privacy_upgrade_required', fields);
    }
    const { publicAgentState } = projectSessionSharedMetadataV1({ metadata: {}, agentState: updatedAgentState });
    const sharedMetadata = mutation.kind === 'metadata' ? nextShared.data
      : { ...currentShared, ...(publicAgentState ? { publicAgentState } : {}) };
    const sharedChanged = !tupleValuesEqual(sharedMetadata, current.value.sharedMetadata);
    if (mutation.kind === 'metadata' && !sharedChanged) return null;
    const rawSharedMetadata = sharedChanged
      ? retainStoredMetadataFields(sharedRetentionSource, current.value.sharedMetadata, sharedMetadata)
      : current.rawSharedMetadata;
    return {
      mode: 'owner',
      rawSharedMetadata,
      value: { metadata: sharedMetadata as unknown as M, sharedMetadata, ownerMetadata: null, agentState: updatedAgentState },
      displayProjectionV1: await prepareDisplayProjection({ current, sharedMetadata,
        sourceMetadataVersion: current.metadataVersion + 1, crypto }),
      sharedMetadataCiphertext: sharedChanged ? await crypto.encryptPayload(rawSharedMetadata) : current.sharedMetadataCiphertext,
      ownerMetadataEnvelope: current.ownerMetadataEnvelope,
      agentStateCiphertext: mutation.kind === 'metadata' ? current.agentStateCiphertext : await crypto.encryptPayload(updatedAgentState),
    };
  }
  let ownerMetadataChanged = false;
  if (mutation.kind === 'metadata') {
    const createdOwnerMetadata = createSessionOwnerMetadataV1({ metadata: updatedMetadata });
    if (!createdOwnerMetadata.ok) {
      throw createTupleMutationError(
        `Unsupported owner Session metadata: ${createdOwnerMetadata.unsupportedFields.join(', ')}`,
        'metadata_privacy_upgrade_required',
        createdOwnerMetadata.unsupportedFields,
      );
    }
    const previousProjectedOwnerMetadata = createSessionOwnerMetadataV1({ metadata: current.value.metadata });
    if (!previousProjectedOwnerMetadata.ok) {
      throw createTupleMutationError(
        'Current owner Session metadata cannot be projected safely',
        'metadata_privacy_upgrade_required',
        previousProjectedOwnerMetadata.unsupportedFields,
      );
    }
    ownerMetadataChanged = !tupleValuesEqual(
      createdOwnerMetadata.ownerMetadata,
      previousProjectedOwnerMetadata.ownerMetadata,
    );
    if (ownerMetadataChanged) {
      // These facts are independent of the metadata an edit sees.
      const { sessionId, sessionKeyDigest, sentSecrets, scopedInstallation } = ownerMetadata;
      const next = createdOwnerMetadata.ownerMetadata;
      ownerMetadata = { ...next, ...(sessionId ? { sessionId } : {}),
        ...(sessionKeyDigest ? { sessionKeyDigest } : {}), ...(sentSecrets ? { sentSecrets } : {}),
        ...(scopedInstallation && scopedInstallation.machineId === next.workspace?.machineId ? { scopedInstallation } : {}) };
    }
    const sentSecrets = typeof params.sentSecrets === 'function' ? params.sentSecrets(ownerMetadata.sentSecrets) : params.sentSecrets;
    if (sentSecrets === null && ownerMetadata.sentSecrets !== undefined) {
      const { sentSecrets: _cleared, ...retained } = ownerMetadata;
      ownerMetadata = retained;
      ownerMetadataChanged = true;
    } else if (sentSecrets && !tupleValuesEqual(sentSecrets, ownerMetadata.sentSecrets)) {
      ownerMetadata = { ...ownerMetadata, sentSecrets };
      ownerMetadataChanged = true;
    }
  }
  const sharedMetadata = projectSessionSharedMetadataV1({
    metadata: updatedMetadata,
    agentState: updatedAgentState,
  });
  // The view compared above carries view-only compatibility aliases that a field
  // producer never writes. A write is a change only when a persisted leaf changes.
  if (
    mutation.kind === 'metadata' && !clearsAgentState
    && params.projectKey === undefined && params.workspaceId === undefined && params.botPausedAt === undefined
    && !ownerMetadataChanged
    && tupleValuesEqual(sharedMetadata, current.value.sharedMetadata)
  ) {
    return null;
  }
  const canonicalMetadata = projectSessionOwnerCompatibilityViewV1({
    sharedMetadata,
    ownerMetadata,
  }) as unknown as M;
  const displayProjectionV1 = await prepareDisplayProjection({ current, sharedMetadata, ownerMetadata,
    sourceMetadataVersion: current.metadataVersion + 1, crypto });
  const rawSharedMetadata = retainStoredMetadataFields(sharedRetentionSource, current.value.sharedMetadata, sharedMetadata);
  const nextOwnerMetadata = ownerMetadataChanged
    ? retainStoredMetadataFields(
      projectSessionMetadataRetentionSourceV1('owner', current.rawOwnerMetadata), current.value.ownerMetadata, ownerMetadata,
    )
    : ownerMetadata;
  const ownerMetadataEnvelope = ownerMetadataChanged
    ? await crypto.encodeOwnerMetadata(ownerMetadata, nextOwnerMetadata === ownerMetadata ? undefined : nextOwnerMetadata)
    : current.ownerMetadataEnvelope;
  return {
    mode: 'owner',
    rawSharedMetadata,
    rawOwnerMetadata: ownerMetadataChanged ? nextOwnerMetadata : current.rawOwnerMetadata,
    displayProjectionV1,
    value: {
      metadata: canonicalMetadata,
      sharedMetadata,
      ownerMetadata,
      agentState: updatedAgentState,
    },
    sharedMetadataCiphertext: await crypto.encryptPayload(rawSharedMetadata),
    ownerMetadataEnvelope,
    // Preserve the exact request bytes during metadata edits unless the caller
    // is clearing Agent state as part of the same transaction.
    agentStateCiphertext: mutation.kind === 'metadata' && !clearsAgentState
      ? current.agentStateCiphertext
      : updatedAgentState === null ? null : await crypto.encryptPayload(updatedAgentState),
  };
}

/**
 * Prepares one strict layout-1 Session metadata tuple patch without committing it.
 *
 * Callers that must compose metadata replacement into a larger canonical
 * transaction use this owner instead of rebuilding tuple projection/CAS rules.
 */
async function buildPreparedSessionMetadataTuplePatchV1<M, A>(
  current: Exclude<
    SessionMetadataTupleMutationSnapshotV1<M, A>,
    SessionMetadataLegacyOwnerTupleMutationSnapshotV1<M, A>
  >,
  prepared:
    | PreparedOwnerMutation<M, A>
    | PreparedSharedEditorMutation<M>,
): Promise<Exclude<SessionMetadataTuplePatchV1, SessionMetadataOwnerMigrationPatchV1>> {
  const { projectUsageSessionTimingV1 } = await loadUsageWorkEvidence();
  if (current.mode === 'owner' && prepared.mode === 'owner') {
    const usageTiming = projectUsageSessionTimingV1(prepared.value);
    const retainMetadataTiming = prepared.value.ownerMetadata === null && tupleValuesEqual(
      current.value.sharedMetadata.actionConfirmationsV1, prepared.value.sharedMetadata.actionConfirmationsV1,
    );
    return {
      mode: 'owner',
      usageTimingV1: retainMetadataTiming ? { v: 1, agentState: usageTiming.agentState }
        : prepared.value.ownerMetadata === null ? { ...usageTiming, metadata: null } : usageTiming,
      metadataLayoutVersion: 1,
      displayProjectionV1: prepared.displayProjectionV1,
      expectedOwnerMetadata: current.ownerMetadataEnvelope,
      sharedMetadata: {
        ciphertext: prepared.sharedMetadataCiphertext,
        expectedVersion: current.metadataVersion,
      },
      ownerMetadata: prepared.ownerMetadataEnvelope,
      agentState: {
        ciphertext: prepared.agentStateCiphertext,
        expectedVersion: current.agentStateVersion,
      },
    };
  }
  if (
    current.mode === 'shared_editor'
    && prepared.mode === 'shared_editor'
  ) {
    return {
      mode: 'shared_editor',
      usageTimingV1: projectUsageSessionTimingV1({}),
      metadataLayoutVersion: 1,
      displayProjectionV1: prepared.displayProjectionV1,
      sharedMetadata: {
        ciphertext: prepared.sharedMetadataCiphertext,
        expectedVersion: current.metadataVersion,
      },
    };
  }
  throw createTupleMutationError(
    'Metadata tuple mutation mode changed during preparation',
    'metadata_privacy_upgrade_required',
  );
}

export async function prepareSessionMetadataTuplePatchV1<M, A>(
  params: Readonly<{
    current: Exclude<
      SessionMetadataTupleMutationSnapshotV1<M, A>,
      SessionMetadataLegacyOwnerTupleMutationSnapshotV1<M, A>
    >;
    mutation: Exclude<SessionMetadataTupleMutationV1<M, A>, Readonly<{ kind: 'ensureDisplayProjection' }>>;
    crypto: SessionMetadataTupleMutationCryptoV1;
    clearAgentState?: true;
  }>,
): Promise<SessionMetadataTuplePatchV1 | null> {
  const prepared = await prepareTupleMutation<M, A>(params);
  return prepared === null
    ? null
    : await buildPreparedSessionMetadataTuplePatchV1<M, A>(params.current, prepared);
}

/**
 * The transport-agnostic Session metadata tuple mutation/currentness owner.
 *
 * This owner applies the requested semantic mutation, splits owner/shared
 * projections, preserves an unchanged exact owner envelope, encrypts the
 * rebuilt tuple and its recipient-scoped display through typed client callbacks,
 * serializes each CAS PATCH, and
 * reapplies the same semantic mutation after an explicit conflict refresh.
 * Transport adapters only open/seal/encrypt, commit, refetch, and update state.
 *
 * Ordinary layout 0 delegates to the compatible legacy owner unless owner
 * migration currentness is available, in which case the mutation commits the
 * value-preserving layout-0 → layout-1 split, then the ordinary edit at the next
 * revision. An explicit `ownerMigration` request completes after the split.
 * `ensureDisplayProjection` additionally repairs an
 * unavailable display from an authorized full-owner snapshot, requiring actual
 * Account-material currentness even for layout 1. Its leaf availability is
 * read-local proof, not a new authority or a wire field. Ordinary owner and
 * shared-editor conflicts retain their bounded retry behavior.
 */
export async function updateSessionMetadataTupleWithRetry<M, A>(
  params: Readonly<{
    initialSnapshot: SessionMetadataTupleMutationSnapshotV1<M, A>;
    mutation: SessionMetadataTupleMutationV1<M, A>;
    /** An already accepted owner-only row relationship; the caller supplies it only on a real change. */
    projectKey?: string | null;
    workspaceId?: string | null;
    botPausedAt?: number | null;
    /** The owner roster update. Undefined retains it and null clears it. Resolve functions against each CAS attempt. */
    sentSecrets?: SessionSentSecretsUpdateV1;
    crypto: SessionMetadataTupleMutationCryptoV1;
    commit: (
      patch: SessionMetadataTuplePatchV1,
      retainedPlain?: SessionMetadataRetainedPlainWriteV1,
    ) => Promise<SessionMetadataTupleMutationCommitResultV1<M, A>>;
    refreshAfterConflict?: (
      current: SessionMetadataTupleMutationSnapshotV1<M, A>,
    ) => Promise<SessionMetadataTupleMutationSnapshotV1<M, A>>;
    isAmbiguousCommitError?: (error: unknown) => boolean;
    mutateLegacy?: (
      request: SessionMetadataLegacyOwnerMutationRequestV1<M, A>,
    ) => Promise<SessionMetadataLegacyOwnerTupleMutationSnapshotV1<M, A> | Readonly<{
      result: 'conflict';
      currentSnapshot: SessionMetadataLegacyOwnerTupleMutationSnapshotV1<M, A>;
    }>>;
    ownerMigrationCurrentness?:
      SessionMetadataOwnerMigrationCurrentnessV1;
    resolveOwnerMigrationCurrentness?: () =>
      | SessionMetadataOwnerMigrationCurrentnessV1
      | Promise<SessionMetadataOwnerMigrationCurrentnessV1>;
    /**
     * Checks whether the mutation remains owned before the retry coordinator
     * performs another local preparation, refresh, or commit.
     */
    assertCurrent?: () => void;
  }>,
): Promise<SessionMetadataTupleMutationSnapshotV1<M, A>> {
  let current = params.initialSnapshot;
  let completedOwnerMigration = false;
  // A lost answer earns one replay. A Home that still answers reads but refuses
  // the write again leaves the source unchanged forever, so that is the result.
  let replayedAmbiguousCommit = false;
  assertReviewedMetadataRevision(current, params.mutation);
  if ((params.projectKey !== undefined || params.workspaceId !== undefined) && current.mode !== 'owner') {
    throw createTupleMutationError('Session routing metadata requires a layout-one owner tuple', 'metadata_privacy_upgrade_required');
  }

  params.assertCurrent?.();

  if (
    current.mode === 'legacy_owner'
    && (
      params.ownerMigrationCurrentness
      || params.resolveOwnerMigrationCurrentness
    )
  ) {
    while (current.mode === 'legacy_owner') {
      params.assertCurrent?.();
      const source:
        SessionMetadataLegacyOwnerTupleMutationSnapshotV1<M, A> =
          current;
      // Ensure cannot inherit an ordinary layout-one writer's mode-only input.
      // Its adapter proves actual Account material against captured currentness.
      const ensureCurrentness = params.mutation.kind === 'ensureDisplayProjection'
        ? await params.resolveOwnerMigrationCurrentness?.() ?? params.ownerMigrationCurrentness : undefined;
      if (params.mutation.kind === 'ensureDisplayProjection' && !ensureCurrentness) {
        throw createTupleMutationError('Session display owner currentness is unavailable', 'metadata_privacy_upgrade_required');
      }
      const migration = await prepareLegacyOwnerMigration({
        current: source,
        // A pause commit carries the Bot marker and pause time together. An
        // earlier layout-only migration cannot publish either half of that edit.
        mutation: params.botPausedAt !== undefined ? { kind: 'ownerMigration' } : params.mutation,
        crypto: params.crypto,
        readCurrentness: async () => {
          params.assertCurrent?.();
          const currentness = ensureCurrentness ?? await params.resolveOwnerMigrationCurrentness?.()
            ?? params.ownerMigrationCurrentness;
          if (!currentness) {
            throw createTupleMutationError(
              'Session metadata owner migration currentness is unavailable',
              'metadata_privacy_upgrade_required',
            );
          }
          return currentness;
        },
      });
      if (!migration) return source;
      const { prepared, currentness } = migration;
      params.assertCurrent?.();
      const patch = await buildOwnerMigrationPatchV1({ current: source, prepared, currentness });
      let result: SessionMetadataTupleMutationCommitResultV1<M, A>;
      try {
        result = await params.commit(patch);
      } catch (error) {
        if (!params.isAmbiguousCommitError?.(error)) throw error;
        let refreshed:
          | SessionMetadataTupleMutationSnapshotV1<M, A>
          | undefined;
        try {
          params.assertCurrent?.();
          refreshed = await params.refreshAfterConflict?.(source);
          params.assertCurrent?.();
        } catch {
          params.assertCurrent?.();
          refreshed = undefined;
        }
        if (
          refreshed
          && params.mutation.kind !== 'ensureDisplayProjection'
          && tupleIsExactPreparedResult({
            source,
            prepared,
            refreshed,
          })
        ) {
          current = refreshed;
          completedOwnerMigration = true;
          break;
        }
        if (
          !replayedAmbiguousCommit
          && refreshed?.mode === 'legacy_owner'
          && tupleSourceIsExact(source, refreshed)
        ) {
          replayedAmbiguousCommit = true;
          current = refreshed;
          params.assertCurrent?.();
          continue;
        }
        throw createTupleMutationError(
          'Session metadata owner migration result is ambiguous',
          'metadata_tuple_ambiguous',
        );
      }
      if (result.result === 'success') {
        if (typeof result.agentStateVersion !== 'number') {
          throw createTupleMutationError(
            'Session AgentState tuple version is unavailable',
            'metadata_privacy_upgrade_required',
          );
        }
        current = buildCommittedOwnerSnapshot({
          prepared,
          metadataVersion: result.metadataVersion,
          agentStateVersion: result.agentStateVersion,
        });
        completedOwnerMigration = true;
        break;
      }
      params.assertCurrent?.();
      const refreshed = result.currentSnapshot
        ?? await (async () => {
          params.assertCurrent?.();
          const next = await params.refreshAfterConflict?.(source);
          params.assertCurrent?.();
          return next;
        })();
      if (
        refreshed
        && params.mutation.kind !== 'ensureDisplayProjection'
        && tupleIsExactPreparedResult({
          source,
          prepared,
          refreshed,
        })
      ) {
        current = refreshed;
        completedOwnerMigration = true;
        break;
      }
      if (!refreshed) {
        throw createTupleMutationError(
          'Metadata tuple conflict snapshot is unavailable',
          'metadata_privacy_upgrade_required',
        );
      }
      if (refreshed.mode !== 'legacy_owner') {
        current = refreshed;
        break;
      }
      current = refreshed;
      params.assertCurrent?.();
    }
  }

  if (completedOwnerMigration && (params.mutation.kind === 'ownerMigration' || params.mutation.kind === 'ensureDisplayProjection')) {
    return current;
  }
  // An acknowledged or exact recovered value-preserving split advances a
  // reviewed edit's revision. A changed competing tuple still conflicts.
  const mutation = completedOwnerMigration && params.mutation.kind === 'metadata'
    && params.mutation.expectedMetadataRevision !== undefined
    ? { ...params.mutation, expectedMetadataRevision: current.metadataVersion }
    : params.mutation;

  while (true) {
    params.assertCurrent?.();
    if (current.mode === 'legacy_owner') {
      assertReviewedMetadataRevision(current, mutation);
      if (params.botPausedAt !== undefined || params.mutation.kind === 'ownerMigration' || params.mutation.kind === 'ensureDisplayProjection'
        || params.mutation.kind === 'ownerReseal') {
        throw createTupleMutationError(
          'Session metadata owner migration currentness is unavailable',
          'metadata_privacy_upgrade_required',
        );
      }
      if (!params.mutateLegacy) {
        throw createTupleMutationError(
          'Legacy Session metadata mutation delegate is unavailable',
          'metadata_privacy_upgrade_required',
        );
      }
      params.assertCurrent?.();
      if (params.mutation.kind === 'metadata') {
        const mutation = params.mutation;
        const updatedMetadata = await applyMetadataUpdate(current.value.metadata, mutation.update, current.metadataVersion);
        if (tupleValuesEqual(updatedMetadata, current.value.metadata)) {
          return current;
        }
        params.assertCurrent?.();
        const { projectUsageSessionTimingV1 } = await loadUsageWorkEvidence();
        const result = await params.mutateLegacy({
          kind: 'metadata',
          usageTimingV1: projectUsageSessionTimingV1({ metadata: updatedMetadata, agentState: current.value.agentState }),
          current,
          updatedMetadata,
          mutation: { ...mutation, update: (metadata, metadataRevision) => applyMetadataUpdate(metadata, mutation.update, metadataRevision) },
        });
        params.assertCurrent?.();
        if ('result' in result) {
          current = result.currentSnapshot;
          continue;
        }
        return result;
      }
      const baseAgentState = current.value.agentState ?? ({} as A);
      const updatedAgentState = await params.mutation.update(baseAgentState);
      if (tupleValuesEqual(updatedAgentState, baseAgentState)) {
        return current;
      }
      params.assertCurrent?.();
      const { projectUsageSessionTimingV1 } = await loadUsageWorkEvidence();
      const result = await params.mutateLegacy({
        kind: 'agentState',
        usageTimingV1: projectUsageSessionTimingV1({ metadata: current.value.metadata, agentState: updatedAgentState }),
        current,
        updatedAgentState,
        mutation: params.mutation,
      });
      params.assertCurrent?.();
      if ('result' in result) {
        current = result.currentSnapshot;
        continue;
      }
      return result;
    }

    let prepared:
      | PreparedOwnerMutation<M, A>
      | PreparedSharedEditorMutation<M>
      | null = await prepareTupleMutation({
      current,
      mutation,
      crypto: params.crypto,
      ...(params.projectKey !== undefined ? { projectKey: params.projectKey } : {}),
      ...(params.workspaceId !== undefined ? { workspaceId: params.workspaceId } : {}),
      botPausedAt: params.botPausedAt,
      sentSecrets: params.sentSecrets,
    });
    if (prepared === null) {
      return current;
    }
    if (prepared.mode !== current.mode) {
      throw createTupleMutationError(
        'Metadata tuple mutation mode changed during preparation',
        'metadata_privacy_upgrade_required',
      );
    }

    params.assertCurrent?.();
    const tuplePatch = await buildPreparedSessionMetadataTuplePatchV1(current, prepared);
    let patch = tuplePatch.mode === 'owner' ? {
      ...tuplePatch,
      ...(params.projectKey !== undefined ? { projectKey: params.projectKey } : {}),
      ...(params.workspaceId !== undefined ? { workspaceId: params.workspaceId } : {}),
      ...(params.botPausedAt !== undefined ? { botPausedAt: params.botPausedAt } : {}),
    } : tuplePatch;

    const knownSharedMetadata = prepared.value.sharedMetadata;
    const retainedShared = params.crypto.sharedMetadataIsPlain?.() === true
      && prepared.rawSharedMetadata !== undefined
      && !tupleValuesEqual(prepared.rawSharedMetadata, knownSharedMetadata);
    let knownOwnerEnvelopes: SessionMetadataRetainedPlainWriteV1['knownOwnerEnvelopes'];
    if (patch.mode === 'owner' && current.mode === 'owner' && prepared.mode === 'owner'
      && patch.expectedOwnerMetadata.t === 'plain' && patch.ownerMetadata.t === 'plain'
      && prepared.value.ownerMetadata && current.rawOwnerMetadata !== undefined) {
      const { projectSessionMetadataRetentionSourceV1 } = await loadSessionMetadataSchemas();
      const knownSource = patch.expectedOwnerMetadata;
      const source = retainStoredMetadataFields(
        projectSessionMetadataRetentionSourceV1('owner', current.rawOwnerMetadata), knownSource.v, knownSource.v,
      );
      const ownerUnchanged = patch.ownerMetadata === knownSource;
      const knownTarget = ownerUnchanged ? knownSource : { t: 'plain' as const, v: prepared.value.ownerMetadata };
      if (!tupleValuesEqual(source, knownSource.v) || !tupleValuesEqual(patch.ownerMetadata.v, knownTarget.v)) {
        const expectedOwnerMetadata = { t: 'plain' as const, v: source };
        const ownerMetadata = ownerUnchanged ? expectedOwnerMetadata : patch.ownerMetadata;
        knownOwnerEnvelopes = { expectedOwnerMetadata: knownSource, ownerMetadata: knownTarget };
        patch = { ...patch, expectedOwnerMetadata, ownerMetadata };
        prepared = { ...prepared, ownerMetadataEnvelope: ownerMetadata };
      }
    }
    const retainedPlain = retainedShared || knownOwnerEnvelopes ? { knownOwnerEnvelopes } : undefined;

    let result: SessionMetadataTupleMutationCommitResultV1<M, A>;
    try {
      try {
        result = retainedPlain ? await params.commit(patch, retainedPlain) : await params.commit(patch);
      } catch (error) {
        if (!retainedPlain || !isInvalidParametersRefusal(error)) throw error;
        // A closed Home refused before writing. Reuse the attempt and its
        // preconditions, with just the known fields in the refused plaintext.
        params.assertCurrent?.();
        const sharedMetadata = retainedShared
          ? { ...patch.sharedMetadata, ciphertext: await params.crypto.encryptPayload(knownSharedMetadata) }
          : patch.sharedMetadata;
        const ownerMetadataEnvelope = knownOwnerEnvelopes?.ownerMetadata;
        prepared = {
          ...prepared,
          ...(retainedShared ? { rawSharedMetadata: knownSharedMetadata } : {}),
          sharedMetadataCiphertext: sharedMetadata.ciphertext,
          ...(prepared.mode === 'owner' && ownerMetadataEnvelope ? {
            ownerMetadataEnvelope,
            // Home keeps the original column when the owner projection is unchanged.
            ...(ownerMetadataEnvelope !== knownOwnerEnvelopes?.expectedOwnerMetadata
              ? { rawOwnerMetadata: prepared.value.ownerMetadata } : {}),
          } : {}),
        };
        params.assertCurrent?.();
        result = await params.commit(patch.mode === 'owner' && knownOwnerEnvelopes
          ? { ...patch, sharedMetadata, ...knownOwnerEnvelopes } : { ...patch, sharedMetadata });
      }
    } catch (error) {
      if (!params.isAmbiguousCommitError?.(error)) {
        throw error;
      }
      let refreshed:
        | SessionMetadataTupleMutationSnapshotV1<M, A>
        | undefined;
      try {
        params.assertCurrent?.();
        refreshed = await params.refreshAfterConflict?.(current);
        params.assertCurrent?.();
      } catch {
        params.assertCurrent?.();
        refreshed = undefined;
      }
      if (
        refreshed
        && params.mutation.kind !== 'ensureDisplayProjection'
        && tupleIsExactPreparedResult({
          source: current,
          prepared,
          refreshed,
        })
      ) {
        return refreshed;
      }
      if (
        !replayedAmbiguousCommit
        && refreshed
        && tupleSourceIsExact(current, refreshed)
      ) {
        replayedAmbiguousCommit = true;
        current = refreshed;
        params.assertCurrent?.();
        continue;
      }
      throw createTupleMutationError(
        'Session metadata tuple result is ambiguous',
        'metadata_tuple_ambiguous',
      );
    }
    if (result.result === 'success') {
      if (prepared.mode === 'owner') {
        if (typeof result.agentStateVersion !== 'number') {
          throw createTupleMutationError(
            'Session AgentState tuple version is unavailable',
            'metadata_privacy_upgrade_required',
          );
        }
        return buildCommittedOwnerSnapshot({ prepared,
          metadataVersion: result.metadataVersion, agentStateVersion: result.agentStateVersion });
      }
      if (prepared.mode !== 'shared_editor') {
        throw createTupleMutationError(
          'Metadata tuple mutation mode changed before commit completed',
          'metadata_privacy_upgrade_required',
        );
      }
      return {
        mode: 'shared_editor',
        metadataLayoutVersion: 1,
        metadataVersion: result.metadataVersion,
        displayProjectionV1: prepared.displayProjectionV1 === null ? null
          : { ...prepared.displayProjectionV1, sourceMetadataVersion: result.metadataVersion },
        sharedMetadataCiphertext:
          prepared.sharedMetadataCiphertext,
        rawSharedMetadata: prepared.rawSharedMetadata,
        value: prepared.value,
      };
    }

    params.assertCurrent?.();
    // Reacquire after the failed commit, immediately before preparing again.
    // The containing operation owns cancellation; metadata adds no cutoff.
    const next: SessionMetadataTupleMutationSnapshotV1<M, A> | undefined =
      result.currentSnapshot
      ?? await (async (): Promise<
        SessionMetadataTupleMutationSnapshotV1<M, A> | undefined
      > => {
        params.assertCurrent?.();
        const refreshed: SessionMetadataTupleMutationSnapshotV1<M, A>
          | undefined = await params.refreshAfterConflict?.(current);
        params.assertCurrent?.();
        return refreshed;
      })();
    const validConflictTransition = next
      && next.mode === current.mode;
    if (!validConflictTransition) {
      throw createTupleMutationError(
        'Metadata tuple conflict snapshot is unavailable',
        'metadata_privacy_upgrade_required',
      );
    }
    current = next;
    params.assertCurrent?.();
  }

}
