import { getActionContextualDefaults, type ActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { isActionApprovalDeclinedErrorCode, type ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { bindContextualActionToolInput, type SessionBoundActionToolContext } from '@happier-dev/protocol/actions/actionToolContext';
import { normalizeActionExecutorThrownError } from '@happier-dev/protocol/actions/executor/resultProjection';
import type { InputTypePickerHostContext } from './InputTypePickerHostProvider';
import { buildActionDraftInput } from '@/sync/domains/actions/buildActionDraftInput';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';

/** Already-bound selected effects share one per-row outcome presenter, including preparation failures. */
export async function executeCatalogActionTargets(targets: readonly Readonly<{
    label: string;
    execute: () => Promise<ActionExecuteResult | null>;
}>[]): Promise<void> {
    const [{ presentActionExecutionFailure, presentActionExecutionResult }, { alertActionFailure, readSafeFailureDetails }] = await Promise.all([
        import('@/sync/ops/actions/resolveActionExecutionFailureMessage'), import('@/utils/errors/alertActionFailure'),
    ]);
    for (const target of targets) {
        let result: ActionExecuteResult | null;
        try { result = await target.execute(); }
        catch (error) { result = { ok: false, ...normalizeActionExecutorThrownError(error, 'catalog.selectedSession') }; }
        if (result === null) continue;
        if (result.ok) presentActionExecutionResult(result);
        else if (!isActionApprovalDeclinedErrorCode(result.errorCode)) alertActionFailure({
            title: target.label, reason: presentActionExecutionFailure(result).reason,
            code: result.errorCode, requestId: result.requestId, failureCause: result.failureCause,
            context: { ...readSafeFailureDetails(result.details),
                ...(result.effectAttempted === undefined ? {} : { effectAttempted: result.effectAttempted }) },
        });
    }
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
        const { presentActionExecutionResult } = await import('@/sync/ops/actions/resolveActionExecutionFailureMessage');
        presentActionExecutionResult(result);
        return;
    }
    const accountLifetime = captureActiveServerAccountScopeLifetime();
    const [{ createActionInputForm }, { presentActionInputForm }] = await Promise.all([
        import('@/components/plugins/actions/actionInputForm'),
        import('@/components/plugins/actions/presentActionInputForm'),
    ]);
    const contextualFields = params.targets && params.targetMode !== 'ask'
        ? new Set(Object.keys(getActionContextualDefaults(params.spec.id, input) ?? {})) : null;
    const form = createActionInputForm({
        presentation: { title: params.spec.title, description: params.spec.description ?? null,
            inputHints: params.spec.inputHints && contextualFields
                ? { ...params.spec.inputHints, fields: params.spec.inputHints.fields.filter(field => !contextualFields.has(field.path)) }
                : params.spec.inputHints ?? { fields: [] } },
        initialInput: input,
        accountLifetime,
        submit: async candidate => {
            const result = await executeInput(candidate);
            if (result === null) return { ok: true };
            if (result.ok) {
                const { presentActionExecutionResult } = await import('@/sync/ops/actions/resolveActionExecutionFailureMessage');
                presentActionExecutionResult(result);
            }
            return result.ok ? { ok: true } : { ...result, code: result.errorCode, message: result.error };
        },
    });
    presentActionInputForm({ form, actionId: params.spec.id, pickerContext: params.pickerContext,
        validateInput: candidate => {
            const result = params.spec.inputSchema.safeParse(candidate);
            if (result.success) return undefined;
            const issue = result.error.issues[0];
            return { message: issue?.message, path: issue?.path.map(String).join('.') };
        },
    });
}
