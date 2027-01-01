import { ActionApprovalRequestCreatedResultAnswerSchema } from '@happier-dev/protocol/actions/actionApprovalRequestCreatedResultV1';
import { type ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import type { ActionExecutorContext, ActionExecutorDeps } from '@happier-dev/protocol/actions/executor/types';
import { readWidgetActionSurfaceAdmissionV1, readWidgetActionSurfacePortV1, findWidgetLayoutItemV1, getWidgetLayoutItemIdV1, WidgetMoveCaptureV1Schema, WidgetInstanceActionInputSchemasV1, WidgetInstanceActionOutputSchemasV1, WidgetTransferFailureDetailsV1Schema, type WidgetInputBindingsV1, type WidgetLayoutItemV1, type WidgetInstanceRefV1, type WidgetInstanceV1, type WidgetSurfaceRefV1 } from '@happier-dev/protocol/widgets';
import type { EntityDropAdmissionV1, EntityDropEffectV1, EntityDropOutcomeV1 } from '@happier-dev/protocol/plugins/ui';
import { publishPresentationNotice } from '@/components/sessions/presentation/presentationNotices';
import { t } from '@/text';
import { Modal } from '@/modal';
import { getActiveServerAccountScope } from '@/sync/domains/scope/activeServerAccountScope';
import { areServerAccountScopesEqual } from '@/sync/domains/scope/serverAccountScope';
import { WIDGET_MOVE_PENDING_CODE, widgetEntitySourceRef } from '@/components/ui/treeDragDrop/widgetLayoutEntityDrop';
import { WIDGET_MOVE_UNCHANGED_CODE } from '@/components/ui/treeDragDrop/entityDropNoChange';
export { widgetEntitySourceRef };

export type WidgetEntityMovementAdmission = Readonly<
    {
        status: 'ready'; ref: WidgetInstanceRefV1; instance: WidgetInstanceV1 | null; sourceItem: WidgetLayoutItemV1; destination: WidgetSurfaceRefV1;
        destinationInputs?: Readonly<{ root: string | null; groups: ReadonlyMap<string, string | null> }>;
    }
    | { status: 'refused'; code: string; ref?: WidgetInstanceRefV1; sourceItem?: WidgetLayoutItemV1 }
>;

/** Host-bound incumbent owner; a mounted injected area binds both preview and execution together. */
export type WidgetEntityMovementPort = Readonly<{
    readAdmission(ref: WidgetInstanceRefV1, destination: WidgetSurfaceRefV1, signal?: AbortSignal): Promise<WidgetEntityMovementAdmission>;
    execute(effect: EntityDropEffectV1, scope: Readonly<{ serverId: string; accountId: string }>): Promise<EntityDropOutcomeV1>;
}>;

/** Read-only preview uses the same native ports, capture and input admission as the movement Action. */
export async function readWidgetEntityMovementAdmission(deps: ActionExecutorDeps, ref: WidgetInstanceRefV1, surface: WidgetSurfaceRefV1, context: ActionExecutorContext): Promise<WidgetEntityMovementAdmission> {
    let observedRef: WidgetInstanceRefV1 | undefined;
    const refused = (code: string): Extract<WidgetEntityMovementAdmission, { status: 'refused' }> => ({ status: 'refused', code, ...(observedRef ? { ref: observedRef } : {}) });
    if (ref.surface.accountId !== surface.accountId) return refused('account_target_mismatch');
    const same = sameStrictJsonValue(ref.surface, surface);
    const sourceAdmission = await readWidgetActionSurfaceAdmissionV1(deps, ref.surface, context, { readPlacement: true });
    if (!sourceAdmission.ok) return refused(sourceAdmission.errorCode);
    const destinationAdmission = same ? sourceAdmission
        : await readWidgetActionSurfaceAdmissionV1(deps, surface, context, { readPlacement: true });
    if (!destinationAdmission.ok) return refused(destinationAdmission.errorCode);
    const inventory = sourceAdmission.read;
    const target = destinationAdmission.read;
    const source = readWidgetActionSurfacePortV1(deps, ref.surface);
    const destination = same ? source : readWidgetActionSurfacePortV1(deps, surface);
    if (!inventory || !target || !source || !destination) return refused('unsupported_widget_surface');
    const placement = inventory.instances.find(entry => entry.instance.id === ref.instanceId);
    const sourceItem = inventory.items ? findWidgetLayoutItemV1(inventory.items, ref.instanceId)
        : placement ? { kind: 'widget' as const, ...placement } : undefined;
    if (!sourceItem) return refused('widget_instance_not_found');
    observedRef = ref;
    if (!inventory.canEdit) return refused('widget_edit_denied');
    if (sourceItem.kind === 'group') return same
        ? { status: 'ready', ref, instance: null, sourceItem, destination: surface }
        : refused('unsupported_widget_transfer');
    const instance = sourceItem.instance;
    if (source.captureMove) {
        const captured = await source.captureMove(ref.surface, ref.instanceId, context, context.signal);
        if ('ok' in captured) return refused(captured.errorCode);
        const capture = WidgetMoveCaptureV1Schema.safeParse(captured);
        if (!capture.success) return refused('invalid_action_output');
        if (!sameStrictJsonValue(capture.data.expectedInstance, instance)) return refused('widget_instance_changed');
    } else if (!same) return refused('unsupported_widget_transfer');
    if (!same) {
        if (!destination.captureMove) return refused('unsupported_widget_transfer');
        if (!target.canEdit) return refused('widget_edit_denied');
        if (target.items ? findWidgetLayoutItemV1(target.items, ref.instanceId) : target.instances.some(entry => entry.instance.id === ref.instanceId)) return refused('widget_instance_already_exists');
        const inputs = deps.widgetInputs;
        if (!inputs) return refused('widget_inputs_unavailable');
        const resolveInputs = async (groupBindings?: WidgetInputBindingsV1) => {
            const resolved = await inputs.resolve({
                ref: { surface, instanceId: ref.instanceId }, instance, context, admission: 'configuration',
                admittedSurfaceRead: target, groupBindings, signal: context.signal,
            });
            return resolved.status === 'ready' ? null : resolved.fields[0]?.reasonCode ?? `widget_destination_${resolved.status}`;
        };
        // Geometry selects a placement after the carry reads this inventory. Resolve its contextual
        // groups from that snapshot so the pointer and chooser both consume the same input result.
        const [root, groups] = await Promise.all([
            resolveInputs(),
            Promise.all((target.items ?? []).flatMap(item =>
                item.kind === 'group' && item.context ? [resolveInputs(item.context).then(code => [item.id, code] as const)] : [],
            )),
        ]);
        if (groups.length) {
            return { status: 'ready', ref, instance, sourceItem, destination: surface, destinationInputs: { root, groups: new Map(groups) } };
        }
        // Group geometry still needs the validated source placement to present an input refusal.
        if (root !== null) return { ...refused(root), sourceItem };
    }
    return { status: 'ready', ref, instance, sourceItem, destination: surface };
}

/**
 * The refusal's words (lab widget-groups wgdnd): why, and the way forward. Owners refuse with codes;
 * a person never reads one. An unknown code gets one plain sentence.
 */
function describeWidgetMovementRefusal(code: string): string {
    switch (code) {
        case WIDGET_MOVE_PENDING_CODE: return t('entityDragDrop.surface.widgetChecking');
        case WIDGET_MOVE_UNCHANGED_CODE: return t('entityDragDrop.reasons.noChange');
        case 'widget_group_width_no_fit': return t('widgetFrame.groupRefusedWidth');
        case 'widget_group_nesting_forbidden': return t('widgetFrame.groupRefusedNesting');
        case 'widget_edit_denied': return t('entityDragDrop.surface.widgetReadOnly');
        case 'widget_instance_already_exists': return t('entityDragDrop.surface.widgetAlreadyHere');
        case 'unsupported_widget_surface':
        case 'unsupported_widget_transfer':
        case 'widget_placement_unsupported': return t('entityDragDrop.surface.widgetCantLiveHere');
        case 'scope-mismatch':
        case 'server_target_mismatch':
        case 'account_target_mismatch':
        case 'widget_area_scope_retired': return t('entityDragDrop.surface.scopeMismatch');
        case 'widget_instance_not_found':
        case 'widget_instance_changed':
        case 'widget_destination_changed':
        case 'widget_group_not_found':
        case 'anchor-gone':
        case 'invalid_action_output': return t('entityDragDrop.surface.widgetLayoutChanged');
        case 'widget_context_missing':
        case 'widget_context_ambiguous': return t('entityDragDrop.surface.widgetNeedsInputs');
        default:
            // Input admission refuses with the unresolved field's own reason code.
            return /^(widget_(inputs?|destination|viewer|target)_|input_)/.test(code)
                ? t('entityDragDrop.surface.widgetNeedsInputs') : t('entityDragDrop.surface.widgetMoveUnavailable');
    }
}

/**
 * The one presenter of a widget movement refusal: every layout, area, Home and Board target refuses through it.
 * A geometry owner's reason may already carry the named way forward (which group, beside which), and keeps it.
 */
export function widgetMovementRefused(
    reason: string | Readonly<{ code: string; message: string }>,
    preview?: EntityDropEffectV1['preview'],
): Extract<EntityDropAdmissionV1, { status: 'refused' }> {
    const code = typeof reason === 'string' ? reason : reason.code;
    // The geometry owner says "same position"; for a carried widget that is "nothing to say", not "Already here".
    const presented = code === 'same-position' ? WIDGET_MOVE_UNCHANGED_CODE : code;
    const named = typeof reason !== 'string' && reason.message !== reason.code ? reason.message : null;
    return { status: 'refused', reason: { code: presented, message: named ?? describeWidgetMovementRefusal(presented) }, ...(preview ? { preview } : {}) };
}

/** Preview cannot turn incomplete/denied input admission into an allowed outline. Release still revalidates at the Action. */
export function admitWidgetEntityMovement(effect: EntityDropEffectV1, admission: WidgetEntityMovementAdmission | null): EntityDropAdmissionV1 {
    if (effect.actionId !== 'widgets.item.move') return { status: 'allowed', effect };
    if (!admission) return widgetMovementRefused(WIDGET_MOVE_PENDING_CODE, effect.preview);
    if (admission.status === 'refused') return widgetMovementRefused(admission.code, effect.preview);
    const move = WidgetInstanceActionInputSchemasV1['widgets.item.move'].safeParse(effect.input);
    if (!move.success || !sameStrictJsonValue(move.data.ref, admission.ref)) return widgetMovementRefused('widget_instance_changed', effect.preview);
    const destination = 'to' in move.data ? move.data.to.surface : move.data.ref.surface;
    if (!sameStrictJsonValue(destination, admission.destination)) return widgetMovementRefused('widget_destination_changed', effect.preview);
    if (admission.destinationInputs) {
        const groupId = 'to' in move.data ? move.data.to.groupId : null;
        const group = groupId ? admission.destinationInputs.groups.get(groupId) : undefined;
        const code = group === undefined ? admission.destinationInputs.root : group;
        if (code !== null) return widgetMovementRefused(code, effect.preview);
    }
    return { status: 'allowed', effect };
}

/** The original typed Action outcome owns recovery; never retry, compensate or rewrite unknown as refusal here. */
export function projectWidgetEntityMovementResult(result: ActionExecuteResult, effect: EntityDropEffectV1): EntityDropOutcomeV1 {
    const move = WidgetInstanceActionInputSchemasV1['widgets.item.move'].safeParse(effect.input);
    const ack = result.ok ? WidgetInstanceActionOutputSchemasV1['widgets.item.move'].safeParse(result.result) : null;
    const expectedRef = move.success ? { surface: 'to' in move.data ? move.data.to.surface : move.data.ref.surface, instanceId: move.data.ref.instanceId } : null;
    const crossSurface = move.success && 'to' in move.data && !sameStrictJsonValue(move.data.ref.surface, move.data.to.surface);
    const acknowledgedId = ack?.success ? ack.data.item ? getWidgetLayoutItemIdV1(ack.data.item) : ack.data.instance?.id : null;
    if (ack?.success && expectedRef && sameStrictJsonValue(ack.data.ref, expectedRef) && acknowledgedId === expectedRef.instanceId
        && (!crossSurface || move.success && ack.data.status === 'moved' && sameStrictJsonValue(ack.data.fromRef, move.data.ref))) return { status: 'applied' };
    const details = !result.ok ? WidgetTransferFailureDetailsV1Schema.safeParse(result.details) : null;
    const correlatedDetails = details?.success && move.success && expectedRef
        && sameStrictJsonValue(details.data.fromRef, move.data.ref) && sameStrictJsonValue(details.data.toRef, expectedRef) ? details.data : null;
    const code = result.ok ? ActionApprovalRequestCreatedResultAnswerSchema.safeParse(result.result).success ? 'approval_pending' : 'widget_transfer_unknown' : result.errorCode;
    const unknown = result.ok || /unknown|unreachable|action_failed/.test(code);
    const message = unknown ? t('entityDragDrop.preview.unknownDetail') : t('entityDragDrop.preview.cantMoveHere');
    const diagnostic = correlatedDetails ? `${correlatedDetails.reasonCode} · ${correlatedDetails.phase} · ${correlatedDetails.source} / ${correlatedDetails.destination}` : code;
    publishPresentationNotice({ key: 'widgets.item.move', severity: unknown ? 'warning' : 'error',
        message: `${effect.preview.target}: ${message}`,
        undo: { label: t('common.details'), run: () => {
            if (!move.success || !areServerAccountScopesEqual(getActiveServerAccountScope(), move.data.ref.surface)) {
                Modal.alert(effect.preview.target, t('entityDragDrop.surface.scopeMismatch'));
                return;
            }
            // The owner alone supplies optional recovery content, after proving both copies absent.
            // Reveal it only in this Account; Details never retries, restores or removes a copy.
            Modal.alert(effect.preview.target, `${message}\n${correlatedDetails ? JSON.stringify(correlatedDetails, null, 2) : diagnostic}`);
        } },
    });
    return { status: unknown ? 'unknown' : 'refused', reason: { code, message: `${message} (${diagnostic})` } };
}

export async function executeWidgetEntityMovement(effect: EntityDropEffectV1, scope: Readonly<{ serverId: string; accountId: string }>, widgetAreaContext?: ActionExecutorContext['widgetAreaContext']): Promise<EntityDropOutcomeV1> {
    const parsed = WidgetInstanceActionInputSchemasV1['widgets.item.move'].safeParse(effect.input);
    if (effect.actionId !== 'widgets.item.move' || !parsed.success) return { status: 'refused', reason: { code: 'invalid_parameters', message: t('entityDragDrop.reasons.generic') } };
    try {
        const { createDefaultActionExecutor } = await import('./defaultActionExecutor');
        const result = await createDefaultActionExecutor().execute('widgets.item.move', parsed.data, {
            surface: 'ui', actionCaller: { kind: 'host' }, serverId: scope.serverId, expectedAccountId: scope.accountId,
            ...(widgetAreaContext ? { widgetAreaContext } : {}),
        });
        return projectWidgetEntityMovementResult(result, effect);
    } catch {
        return projectWidgetEntityMovementResult({ ok: false, errorCode: 'widget_transfer_unknown', error: 'widget_transfer_unknown' }, effect);
    }
}
