import { isSessionInputClearlyRefusedV1 as protocolIsSessionInputClearlyRefusedV1 } from '@happier-dev/protocol/sessions/creation/sessionInputRefusalV1';
import type { ActionExecutionOptions, PluginClientActionUi } from '../actions/index.js';
import type { PluginActionInputById, PluginActionResultById } from '../actions/actionTypeMap.generated.js';
import { ActionFailureCauseV1Schema, isPluginError, readUnexpectedActionErrorDiagnosticV1 } from '../errors.js';
import type { SessionId } from '../services/sessions.js';
import type { ComposerTransactionV1 } from '../ui/index.js';
import { defineProtocolJsonValue } from '../protocol/protocolFacade.js';
import { sendSessionInputHandoffV1 } from './inputHandoff.js';

export function isSessionInputClearlyRefusedV1(outcome: unknown): boolean {
    return protocolIsSessionInputClearlyRefusedV1(outcome);
}

const attachmentJsonValue = defineProtocolJsonValue();

type SendInput = Extract<PluginActionInputById['session.message.send'], Readonly<{ message: string }>>;
export type SessionInputDeliveryPlanV1 =
    | Readonly<{ kind: 'none' }>
    | Readonly<{ kind: 'input'; text: string; attachments: NonNullable<SendInput['attachments']>;
        forgeEvidence?: NonNullable<SendInput['forgeEvidence']> }>;

export type SessionInputDeliveryFailureV1 = Readonly<{
    step: 'buildInput' | 'admitAttachment' | 'dispatch' | 'awaitAck';
    errorClass: string | null;
    errorCode: string | null;
}>;

export type SessionInputDeliveryOutcomeV1 = 'none'
    | Extract<PluginActionResultById['session.message.send'], Readonly<{ status: string }>>['status'];
export type SessionInputCompositionPlanV1 = Readonly<{ kind: 'none' }>
    | Readonly<{ kind: 'compose'; text?: string; attachments: NonNullable<SendInput['attachments']> }>;

type SessionInputComposition = Readonly<{
    host: Partial<Pick<PluginClientActionUi, 'readComposer' | 'applyComposer'>>;
    sessionId: SessionId;
    buildInput(): SessionInputCompositionPlanV1;
    signal?: AbortSignal;
    presentSession?: true;
}>;

type PreparedSessionInputComposition =
    | Readonly<{ kind: 'none' | 'composerUnavailable' }>
    | Readonly<{ kind: 'ready'; apply(): Promise<'composed' | 'composerUnavailable'> }>;

/** Prepare a revision-bound draft transaction without changing the composer. */
export async function prepareSessionInputCompositionV1(input: SessionInputComposition): Promise<PreparedSessionInputComposition> {
    if (!input.host.readComposer || !input.host.applyComposer) return { kind: 'composerUnavailable' };
    const ref = { kind: 'session' as const, sessionId: input.sessionId };
    const options = input.signal === undefined ? {} : { signal: input.signal };
    const planned = input.presentSession ? input.buildInput() : undefined;
    if (planned?.kind === 'none') return { kind: 'none' };
    const read = await input.host.readComposer(ref, {
        ...options,
        ...(planned === undefined ? {} : { presentSession: { needsAttachmentComposition: planned.attachments.length > 0 } }),
    }).catch(() => null);
    if (read?.status !== 'ready' || !read.snapshot.state.editable || input.signal?.aborted) return { kind: 'composerUnavailable' };
    const plan = planned ?? input.buildInput();
    if (plan.kind === 'none') return { kind: 'none' };
    const operations: ComposerTransactionV1['operations'][number][] = [
        ...(plan.text === undefined ? [] : [{ kind: 'text.insert' as const,
            position: { offset: read.snapshot.text.length },
            text: `${read.snapshot.text.length === 0 ? '' : '\n\n'}${plan.text}` }]),
        ...plan.attachments.map(item => ({ kind: 'attachment.add' as const, ...item,
            value: { ...item.value, value: attachmentJsonValue.parse(item.value.value) } })),
    ];
    return { kind: 'ready', apply: async () => {
        try {
            const applied = await input.host.applyComposer?.(ref, { expectedRevision: read.snapshot.revision, operations }, options);
            return applied?.status === 'applied' ? 'composed' : 'composerUnavailable';
        } catch {
            return 'composerUnavailable';
        }
    } };
}

/** Insert an already built domain input into the Session composer. */
export async function composeSessionInputV1(input: SessionInputComposition): Promise<'composed' | 'composerUnavailable' | 'none'> {
    const prepared = await prepareSessionInputCompositionV1(input);
    return prepared.kind === 'ready' ? prepared.apply() : prepared.kind;
}

/** Shared Session delivery phase. The caller retains the identity of the person's
 * press; the Session input owner alone decides admission, idle queueing and recovery.
 * Domain adapters build attachments without owning another send implementation. */
export async function deliverSessionInputV1(input: Readonly<{
    execute: (action: 'session.message.send', value: PluginActionInputById['session.message.send'],
        options?: ActionExecutionOptions) => Promise<PluginActionResultById['session.message.send']>;
    sessionId: SessionId;
    serverId?: string;
    idempotencyKey: string;
    buildInput(): SessionInputDeliveryPlanV1;
    signal?: AbortSignal;
    onResult?: (result: PluginActionResultById['session.message.send']) => void;
    onFailure?: (detail: SessionInputDeliveryFailureV1) => void;
}>): Promise<SessionInputDeliveryOutcomeV1> {
    let step: SessionInputDeliveryFailureV1['step'] = 'buildInput';
    try {
        const plan = input.buildInput();
        if (plan.kind === 'none') return 'none';
        step = 'dispatch';
        const handed = await sendSessionInputHandoffV1({
            session: { sessionId: input.sessionId, ...(input.serverId === undefined ? {} : { serverId: input.serverId }) },
            input: { text: plan.text, attachments: plan.attachments,
                ...(plan.forgeEvidence === undefined ? {} : { forgeEvidence: plan.forgeEvidence }) },
            idempotencyKey: input.idempotencyKey,
        }, { send: async (value, signal) => ({ ok: true, result: await input.execute('session.message.send', {
            sessionId: value.session.sessionId, message: value.input.text, idempotencyKey: value.idempotencyKey,
            ...(value.input.attachments?.length ? { attachments: value.input.attachments } : {}),
            ...(value.input.forgeEvidence === undefined ? {} : { forgeEvidence: value.input.forgeEvidence }),
        }, { ...(signal === undefined ? {} : { signal }),
            ...(value.session.serverId === undefined ? {} : { sessionAddress: {
                serverId: value.session.serverId, sessionId: value.session.sessionId,
            } }),
        }) }) }, input.signal);
        if (handed.kind !== 'sendResult') return 'outcomeUnknown';
        step = 'awaitAck';
        const result = handed.result;
        input.onResult?.(result);
        if ('status' in result && result.status === 'outcomeUnknown') {
            input.onFailure?.({ step: 'awaitAck', errorClass: null, errorCode: result.code ?? null });
        }
        return 'status' in result ? result.status : 'outcomeUnknown';
    } catch (error) {
        const diagnostic = readUnexpectedActionErrorDiagnosticV1(error);
        const pluginError = isPluginError(error) ? error : null;
        const cause = ActionFailureCauseV1Schema.safeParse(pluginError?.data.failureCause ?? pluginError?.details);
        input.onFailure?.({ step, errorClass: cause.success ? cause.data.errorClass
            : pluginError ? 'PluginError' : diagnostic.errorClass,
            errorCode: cause.success ? cause.data.errorCode : pluginError?.code ?? diagnostic.errorCode });
        if (step === 'dispatch' && pluginError && isSessionInputClearlyRefusedV1(pluginError.data)) throw error;
        return 'outcomeUnknown';
    }
}
