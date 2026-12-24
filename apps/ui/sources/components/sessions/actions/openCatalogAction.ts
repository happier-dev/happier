import { getActionContextualDefaults, type ActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { isActionApprovalDeclinedErrorCode, type ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { bindContextualActionToolInput, type SessionBoundActionToolContext } from '@happier-dev/protocol/actions/actionToolContext';
import { normalizeActionExecutorThrownError } from '@happier-dev/protocol/actions/executor/resultProjection';
import type { InputTypePickerHostContext } from './InputTypePickerHostProvider';
import { buildActionDraftInput } from '@/sync/domains/actions/buildActionDraftInput';
import { resolveActionDescription, resolveActionTitle } from '@/text/actionTitles';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';

/** Already-bound selected effects share one outcome presenter, including preparation failures. */
export async function executeCatalogActionTargets(targets: readonly Readonly<{
    label: string;
    execute: () => Promise<ActionExecuteResult | null>;
}>[]): Promise<void> {
    const [{ presentActionExecutionFailure }, { presentActionExecutionResult }, { alertActionFailures, readSafeFailureDetails }] = await Promise.all([
        import('@/sync/ops/actions/resolveActionExecutionFailureMessage'), import('@/sync/ops/actions/alertActionExecutionFailure'),
        import('@/utils/errors/alertActionFailure'),
    ]);
    const failures: Parameters<typeof alertActionFailures>[0][number][] = [];
    for (const target of targets) {
        let result: ActionExecuteResult | null;
        try { result = await target.execute(); }
        catch (error) { result = { ok: false, ...normalizeActionExecutorThrownError(error, 'catalog.selectedSession') }; }
        if (result === null) continue;
        if (result.ok) presentActionExecutionResult(result);
        else if (!isActionApprovalDeclinedErrorCode(result.errorCode)) failures.push({
            title: target.label, reason: presentActionExecutionFailure(result).reason,
            code: result.errorCode, requestId: result.requestId, failureCause: result.failureCause,
            context: { ...readSafeFailureDetails(result.details),
                ...(result.effectAttempted === undefined ? {} : { effectAttempted: result.effectAttempted }) },
        });
    }
    alertActionFailures(failures);
}

/**
 * A form is not a CLI call or a Session turn: nothing routes a Machine-placed Action, so the Machine it names
 * must be chosen here. The Protocol keeps the field optional because those other surfaces route it themselves.
 */
function requireMachineChoice(spec: ActionSpec, hints: NonNullable<ActionSpec['inputHints']>): NonNullable<ActionSpec['inputHints']> {
    if (spec.executionPlacement !== 'machine') return hints;
    return { ...hints, fields: hints.fields.map(field => field.required !== true && field.inputType !== undefined
        && 'hostType' in field.inputType && field.inputType.hostType === 'machine' ? { ...field, required: true } : field) };
}

/** Catalog Actions share the ordinary draft, form and executor owners on every UI entry. */
export async function openCatalogAction(params: Readonly<{
    spec: ActionSpec;
    context: SessionBoundActionToolContext;
    pickerContext?: InputTypePickerHostContext;
    targetMode?: 'current' | 'ask';
    /** Values prepared by the domain owner; contextual fields still bind separately for each selected target. */
    initialInput?: Readonly<Record<string, unknown>>;
    execute: (input: unknown) => Promise<ActionExecuteResult | null>;
    /** A selected list uses one draft; the contextual-default owner binds each row at dispatch. */
    targets?: readonly Readonly<{
        context: SessionBoundActionToolContext;
        label: string;
        execute: (input: unknown) => Promise<ActionExecuteResult | null>;
    }>[];
}>): Promise<void> {
    const executeInput = async (candidate: Readonly<Record<string, unknown>>): Promise<ActionExecuteResult | null> => {
        if (!params.targets || params.targetMode === 'ask') return params.execute(candidate);
        const contextualFields = new Set(Object.keys(getActionContextualDefaults(params.spec.id, candidate) ?? {}));
        const commonInput = Object.fromEntries(Object.entries(candidate).filter(([field]) => !contextualFields.has(field)));
        await executeCatalogActionTargets(params.targets.map(target => ({ label: target.label, execute: () => target.execute(
            bindContextualActionToolInput({ actionId: params.spec.id, input: commonInput, context: target.context }),
        ) })));
        return null;
    };
    const input = { ...buildActionDraftInput({ actionId: params.spec.id, context: params.context }), ...params.initialInput };
    const parsed = params.spec.inputSchema.safeParse(input);
    if (parsed.success && params.targetMode !== 'ask') {
        const result = await executeInput(parsed.data as Record<string, unknown>);
        if (result === null) return;
        const { presentActionExecutionResult } = await import('@/sync/ops/actions/alertActionExecutionFailure');
        presentActionExecutionResult(result);
        return;
    }
    const accountLifetime = captureActiveServerAccountScopeLifetime();
    const [{ createActionInputForm, readActionInputSchemaIssue }, { presentActionInputForm }] = await Promise.all([
        import('@/components/plugins/actions/actionInputForm'),
        import('@/components/plugins/actions/presentActionInputForm'),
    ]);
    const contextualFields = params.targets && params.targetMode !== 'ask'
        ? new Set(Object.keys(getActionContextualDefaults(params.spec.id, input) ?? {})) : null;
    const title = resolveActionTitle(params.spec.id, params.spec);
    const description = resolveActionDescription(params.spec);
    const inputHints = requireMachineChoice(params.spec, params.spec.inputHints && contextualFields
        ? { ...params.spec.inputHints, fields: params.spec.inputHints.fields.filter(field => !contextualFields.has(field.path)) }
        : params.spec.inputHints ?? { fields: [] });
    const form = createActionInputForm({
        hostAction: true,
        presentation: { title, description,
            inputHints: { ...inputHints, description: description ?? undefined, submitLabel: inputHints.submitLabel ?? title } },
        initialInput: input,
        accountLifetime,
        submit: async candidate => {
            const result = await executeInput(candidate);
            if (result === null) return { ok: true };
            if (result.ok) {
                const { presentActionExecutionResult } = await import('@/sync/ops/actions/alertActionExecutionFailure');
                presentActionExecutionResult(result);
            }
            return result.ok ? { ok: true } : { ...result, code: result.errorCode, message: result.error };
        },
    });
    presentActionInputForm({ form, actionId: params.spec.id, pickerContext: params.pickerContext,
        heading: { title: form.presentation.title, ...(description === null ? {} : { description }) },
        validateInput: candidate => readActionInputSchemaIssue(params.spec.inputSchema, candidate),
    });
}
