import type {
  SessionMetadata,
  SessionStateCapabilitiesV1,
  SessionStateFieldClass,
  SessionStateFieldDeliveryClassV1,
  SessionStateFieldId,
  SessionStateFieldValue,
  SessionModelSelectionIntentV1,
  ExternalSessionsSource,
} from '@happier-dev/protocol';

import type { SessionStateConflictPolicy } from './policies/_types.js';
import type { TimestampedFieldStaleBehavior } from './policies/timestampedFieldUpdate.js';

export type SessionStateDirection = 'happierMetadata' | 'happierToProvider' | 'providerToHappier';
export type SessionStateApplyReason = 'user-mutation' | 'spawn' | 'reconciliation';
export type MetadataUpdateFailureReason =
  | 'unsupported'
  | 'conflict'
  | 'forbidden'
  | 'session_lookup_timeout'
  | 'unknown_error';

export type RuntimeFacetCtx = Readonly<{
  sessionId: string;
} & Record<string, unknown>>;

export type SessionStateDisposable =
  | (() => void | Promise<void>)
  | Readonly<{ dispose: () => void | Promise<void> }>
  | Readonly<{ unsubscribe: () => void }>;

export interface SessionStateFacet {
  readonly capabilities?: SessionStateCapabilitiesV1;

  applyHappierField<F extends SessionStateFieldId>(
    ctx: RuntimeFacetCtx,
    field: F,
    value: SessionStateFieldValue<F>,
    opts: Readonly<{ reason: SessionStateApplyReason }>,
  ): Promise<void>;

  readField<F extends SessionStateFieldId>(
    ctx: RuntimeFacetCtx,
    field: F,
  ): Promise<SessionStateFieldValue<F> | null>;

  observeField?<F extends SessionStateFieldId>(
    ctx: RuntimeFacetCtx,
    field: F,
    emit: (value: SessionStateFieldValue<F>) => void,
  ): SessionStateDisposable;
}

export interface MetadataUpdatePort {
  update(
    sessionId: string,
    updater: (prev: SessionMetadata, metadataRevision?: number) => SessionMetadata,
    opts: Readonly<{
      reason: string;
    }>,
  ): Promise<
    | Readonly<{ ok: true; version: number }>
    | Readonly<{ ok: false; reason: MetadataUpdateFailureReason; effectAttempted?: false }>
  >;
}

export type SessionStateStoredValue<F extends SessionStateFieldId> = Readonly<{
  value: SessionStateFieldValue<F> | null;
  updatedAt: number | null;
  fingerprint?: string;
}>;

import type { SessionBotSettingsWriteV1 } from '@happier-dev/protocol/sessions/identity/sessionBotV1';
import type { SessionApprovalInvolvementWrite } from '@happier-dev/protocol/actions/sessionStateFieldActions';

export type SessionStateFieldWriteValue<F extends SessionStateFieldId> =
  F extends 'identity.runtimeDescriptor' | 'intent.role'
    ? SessionStateFieldValue<F> | null
    : F extends 'runtime.workState' | 'runtime.turnProgress'
      ? SessionStateFieldValue<F> | null
    : F extends 'runtime.usageLimitRecovery'
      ? SessionStateFieldValue<F> | null
    : F extends 'runtime.externalAgent'
      ? SessionStateFieldValue<F> | null
    : F extends 'runtime.externalSessionOperation'
      ? SessionStateFieldValue<F> | null
    : F extends 'identity.providerSessionId'
      ? SessionStateFieldValue<F> | Readonly<{
        value: SessionStateFieldValue<F>;
        /**
         * The Agent's catalog-declared flat `<vendor>SessionId` slot, when it
         * has one. `null` — the normal case for a contributed Agent, which has
         * no generated slot — routes the id to `nativeResumeIdentityV1`
         * instead of discarding it.
         */
        metadataKey: string | null;
        /**
         * Where the Agent keeps its own session log for the id in `value`,
         * written to the target Agent's catalog-declared log-path key in the
         * same metadata update. MACHINE-LOCAL.
         *
         * It travels inside this envelope rather than as its own field so a
         * path can never be published independently of the id whose
         * conversation it names. Omitting it, or passing `null`, CLEARS any
         * existing path: an id write with no path must not inherit the previous
         * id's log.
         */
        nativeSessionLogPath?: string | null;
        nativeExternalTranscriptSource?: ExternalSessionsSource | null;
      }>
    : F extends 'intent.model'
      ? SessionModelSelectionIntentV1
    : F extends 'intent.permissionMode'
      ? SessionStateFieldValue<F> | Readonly<{
        v: 1;
        permissionMode: SessionStateFieldValue<F>['permissionMode'];
        updatedAt: number | null;
      }>
    : F extends 'intent.approvalProfileId'
      ? SessionStateFieldValue<F> | SessionApprovalInvolvementWrite
    : F extends 'display.bot'
      ? SessionStateFieldValue<F> | SessionBotSettingsWriteV1
    : F extends 'display.statusProgress'
      ? SessionStateFieldValue<F> | 'clear'
    : F extends 'display.title'
      ? SessionStateFieldValue<F> | Readonly<{
        title: SessionStateFieldValue<F>;
        updatedAt?: number;
        staleBehavior?: TimestampedFieldStaleBehavior;
        preserveExistingValue?: boolean;
        source?: 'background_task';
      }>
    : SessionStateFieldValue<F>;

export type SessionStateWrite<F extends SessionStateFieldId> = Readonly<{
  value: SessionStateFieldWriteValue<F>;
  updatedAt?: number;
  fingerprint?: string;
  staleBehavior?: TimestampedFieldStaleBehavior;
}>;

export interface SessionStateBinding<F extends SessionStateFieldId> {
  read(metadata: SessionMetadata): SessionStateStoredValue<F>;
  write(metadata: SessionMetadata, update: SessionStateWrite<F>): SessionMetadata;
  /** Person-facing edits reapply only while this field's first-read basis is unchanged. */
  readMutationBasis?(metadata: SessionMetadata): unknown;
}

export type SessionStateFieldDescriptor<F extends SessionStateFieldId = SessionStateFieldId> = Readonly<{
  id: F;
  class: SessionStateFieldClass;
  conflictPolicy: SessionStateConflictPolicy;
  deliveryClass: SessionStateFieldDeliveryClassV1;
}>;

export type SessionStateTelemetryEvent = Readonly<{
  sessionId: string;
  fieldId: SessionStateFieldId;
  direction: SessionStateDirection;
  reason: string;
  conflictPolicy: SessionStateConflictPolicy | 'none';
  capabilityState: 'supported' | 'unsupported';
  outcome: 'applied' | 'skipped' | 'failed';
  errorCode?: string;
}>;

export type SessionStateSyncEngineOptions = Readonly<{
  capabilities: SessionStateCapabilitiesV1;
  facet?: SessionStateFacet | null;
  metadataPort?: MetadataUpdatePort | null;
  telemetry?: (event: SessionStateTelemetryEvent) => void;
}>;
