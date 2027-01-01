import type { ApprovalActionFieldRow, ApprovalActionFieldsPresentation } from '@happier-dev/protocol/actions';
import { normalizeSessionTargetV1, type SessionTargetV1 } from '@happier-dev/protocol/actions/sessionTargetV1';
import { readRecord } from '@happier-dev/protocol/inputs/inputRecords';
import { resolveSessionInputHandoffDeliveryV1, resolveSessionInputHandoffSelectionV1 } from '@happier-dev/protocol/sessions/messages/runSessionInputHandoffV1';
import {
    SessionInputHandoffDeliveryChoiceV1Schema,
    SessionInputHandoffInputV1Schema,
    SessionInputHandoffSessionChoiceV1Schema,
    type SessionInputHandoffContentV1,
} from '@happier-dev/protocol/sessions/messages/sessionInputHandoffV1';

import { t } from '@/text';
import { joinList } from '@/utils/text/joinList';

/** The receiving Session is what the person decides, so it stays readable even when that Session asked. */
export const HANDOFF_SESSION_FIELD_PATH = 'handoff.session';
/** The operands these facts replace; their exact values wait in Technical details. */
const REPLACED_PATHS: ReadonlySet<string> = new Set(['sessionChoice', 'delivery', 'defaults', 'newSession', 'input']);

type HandoffReading = Readonly<{
    destination: Readonly<{ kind: 'existing'; session: SessionTargetV1 }> | Readonly<{ kind: 'new' }> | null;
    delivery: 'compose' | 'send' | null;
    input: SessionInputHandoffContentV1 | null;
}>;

function readHandoff(actionArgs: unknown): HandoffReading | null {
    const full = SessionInputHandoffInputV1Schema.safeParse(actionArgs);
    if (full.success) {
        const { destination, delivery, authoring } = resolveSessionInputHandoffSelectionV1(full.data);
        // A new Session that opens as a draft sends nothing, whatever delivery was asked for.
        return { destination: destination ?? null, input: full.data.input,
            delivery: destination?.kind === 'new' && authoring ? 'compose' : delivery ?? null };
    }
    // A settled request keeps where the input went, not the input.
    const args = readRecord(actionArgs);
    const choice = SessionInputHandoffSessionChoiceV1Schema.safeParse(args.sessionChoice);
    const requested = SessionInputHandoffDeliveryChoiceV1Schema.safeParse(args.delivery);
    if (!choice.success || !requested.success) return null;
    const defaults = readRecord(args.defaults);
    const chosen = choice.data.kind === 'configured'
        ? SessionInputHandoffSessionChoiceV1Schema.safeParse(defaults.destination).data : choice.data;
    const destination = chosen && chosen.kind !== 'configured' ? chosen : null;
    const configured = SessionInputHandoffDeliveryChoiceV1Schema.safeParse(defaults.delivery).data;
    const delivery = resolveSessionInputHandoffDeliveryV1(requested.data, configured === 'configured' ? undefined : configured) ?? null;
    return { destination, input: null,
        // Whether a configured new Session opened as a draft went with its withheld placement.
        delivery: destination?.kind !== 'new' ? delivery : choice.data.kind === 'new' || delivery === 'compose' ? 'compose' : null };
}

/** Null for a group ("workers", a filter): its request value stays readable instead. */
function describeSessionRows(session: SessionTargetV1): ApprovalActionFieldRow[] | null {
    let target: SessionTargetV1;
    // A shorthand filter may hold text that isn't one; the request value then says so itself.
    try { target = normalizeSessionTargetV1(session); } catch { return null; }
    const addresses: readonly Readonly<{ sessionId: string; serverId?: string }>[] | null = typeof target === 'string' ? [{ sessionId: target }]
        : target.selector === 'sessions' ? target.addresses
        : target.selector === 'self' && target.of ? [{ sessionId: target.of }] : null;
    return addresses?.map((address, index): ApprovalActionFieldRow => ({ kind: 'value', path: `${HANDOFF_SESSION_FIELD_PATH}.${index}`, title: t('settings.session'),
        value: address.sessionId, lead: true,
        reference: { kind: 'session', id: address.sessionId, ...(address.serverId ? { serverId: address.serverId } : {}) } })) ?? null;
}

function readAttachmentNames(input: SessionInputHandoffContentV1): readonly string[] {
    const { mediaSource } = input;
    return [
        ...(input.attachments ?? []).map(attachment => attachment.value.presentation.label),
        ...(input.forgeEvidence?.items ?? []).map(item => item.source.label),
        // Without a supplied picture the person picks one, or a window is captured, once this is approved.
        ...(mediaSource === undefined ? [] : [typeof mediaSource === 'object' ? mediaSource.name
            : t(mediaSource === 'window' ? 'screenCapture.selection.screenshot' : 'files.kind.image')]),
    ];
}

/** Who receives the input, whether it is sent or only written into the composer, and what it says, ahead of the raw operands. */
export function presentSessionInputHandoffFields(presentation: ApprovalActionFieldsPresentation, actionArgs: unknown): ApprovalActionFieldsPresentation {
    const handoff = readHandoff(actionArgs);
    if (!handoff) return presentation;
    const { destination, delivery, input } = handoff;
    const receiver = destination?.kind === 'existing' ? describeSessionRows(destination.session)
        : destination ? [{ kind: 'value' as const, path: HANDOFF_SESSION_FIELD_PATH, title: t('settings.session'),
            value: t('transcript.selection.sendTo.newSession'), lead: true }] : null;
    const names = input ? readAttachmentNames(input) : [];
    const kept: ReadonlySet<string> = new Set(receiver ? [] : ['sessionChoice', 'defaults']);
    return { ...presentation, rows: [
        ...receiver ?? [],
        ...(delivery ? [{ kind: 'value' as const, path: 'handoff.delivery', title: t('runs.delivery.title'), lead: true,
            value: t(delivery === 'send' ? 'transcript.selection.sendTo.send' : 'transcript.selection.sendTo.newSessionSubtitle') }] : []),
        ...(names.length ? [{ kind: 'value' as const, path: 'handoff.attachments', title: t('settings.attachments'),
            value: joinList(names), values: names, lead: true }] : []),
        // The message can run long, so it stays last and nothing waits unseen beneath it.
        ...(input?.text.trim() ? [{ kind: 'value' as const, path: 'input.text', title: t('common.message'), value: input.text, lead: true }] : []),
        // Without its entries a replaced row keeps its exact value as one Technical details line.
        ...presentation.rows.map((row): ApprovalActionFieldRow => {
            if (row.kind !== 'value' || !REPLACED_PATHS.has(row.path) || kept.has(row.path)) return row;
            const { entries: _entries, ...raw } = row;
            return { ...raw, technical: true };
        }),
    ] };
}
