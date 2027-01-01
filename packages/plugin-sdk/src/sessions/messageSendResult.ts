import { readSessionComposerMessageAdmission as canonicalReadAdmission, SessionMessageSendResultV1ProtocolSchema as canonicalResult } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import type { ProtocolComposableSchema, ProtocolSchemaInput, ProtocolSchemaOutput } from '../protocol/protocolFacade.js';
import type { PluginActionResultById } from '../actions/actionTypeMap.generated.js';
import { projectProtocolValue } from '../protocol/projectProtocolValue.js';


/** Admission, holds, uncertainty, terminal replies and fanout retain their original meaning; parsed output is strict transport JSON. */
export const SessionMessageSendResultV1ProtocolSchema: ProtocolComposableSchema<
    ProtocolSchemaInput<typeof canonicalResult>,
    ProtocolSchemaOutput<typeof canonicalResult>
> = canonicalResult;

export { SessionMessageSendResultV1Schema } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
export { readSpawnSessionRefusalCode } from '@happier-dev/protocol/spawnSession';

/** Named dependency of the canonical Session send result, for downstream declaration emit. */
export type { ActionFailureCauseV1 as SessionMessageSendFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';


type SessionSendReceipt = Extract<PluginActionResultById['session.message.send'], { status: string }>;
export type SessionComposerMessageAdmission =
    | Readonly<{ kind: 'accepted'; receipt: Exclude<SessionSendReceipt, { status: 'rejected' | 'outcomeUnknown' }> }>
    | Readonly<{ kind: 'unaccepted'; code: string; receipt: Extract<SessionSendReceipt, { status: 'rejected' | 'outcomeUnknown' }> | null }>;

/** Interpret the owner's receipt without giving callers another admission predicate. */
export const readSessionComposerMessageAdmission: (value: unknown) => SessionComposerMessageAdmission =
    /* @__PURE__ */ projectProtocolValue(canonicalReadAdmission);
