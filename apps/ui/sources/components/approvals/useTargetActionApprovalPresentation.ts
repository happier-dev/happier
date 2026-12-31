import * as React from 'react';
import {
    projectTargetActionApprovalInput,
    resolveTargetActionConfirmationPresentation,
} from '@happier-dev/protocol/actions/actionApprovalPresentation';
import { resolveEffectiveActionInputFields } from '@happier-dev/protocol/actions/actionInputHintsRuntime';
import type { ApprovalPresentationContext } from '@happier-dev/protocol/actions/actionSpecs';
import type { TargetActionApprovalRequestV1 } from '@happier-dev/protocol/approvals/targetActionApprovalRequestV1';
import { isRecord } from '@happier-dev/protocol/common/records';
import type { PluginActionConfirmationInputFieldV2 } from '@happier-dev/protocol/plugins/actions/v2';
import { resolvePluginLocalizedStringV2Text, type PluginLocalizedStringV2 } from '@happier-dev/protocol/plugins/contributions/public-types';
import { parseQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';

import { useAppShellPluginUiDeclarationSources } from '@/components/appShell/plugins/AppShellPluginUiProjection';
import { resolveApprovalLocalizedText } from './contributedApprovalCopy';
import { useBoardTaskItems } from '@/components/boards/model/useBoardTaskItems';
import { formatWorkItemTransitionOperand, readWorkItemTransitionSubject } from '@/components/boards/model/workItemTransitionNames';
import { formatActionInputFieldChoice } from '@/components/sessions/actions/ActionInputFields';
import { useInputFieldOptions } from '@/components/sessions/actions/useInputFieldOptions';
import {
    createPluginProjectedActionReviewResolver,
    presentPluginActionApprovalDescription,
    resolvePluginActionConfirmationDecision,
    resolvePluginProjectedActionPresentation,
} from '@/sync/domains/plugins/ui/actionPresentation';
import { usePluginLocalizedTextResolver } from '@/sync/domains/plugins/ui/i18n';
import { areServerAccountScopesEqual } from '@/sync/domains/scope/serverAccountScope';
import type { ServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { t } from '@/text';

import { presentDesignBuildReview } from './designBuildReview';
import { readSourceTaskTransitionOperandFormatter } from './sourceTaskTransitionOperandNames';

const NO_TASKS: Parameters<typeof useBoardTaskItems>[1] = Object.freeze([]);

/** A reviewed secret save names its purpose and who else may use it. Naming nobody leaves it to the person who saves it. */
function isSavedForRequesterOnly(audience: unknown, input: Readonly<Record<string, unknown>> | undefined): boolean {
    return typeof input?.purpose === 'string' && isRecord(audience)
        && Object.values(audience).every(grants => Array.isArray(grants) && grants.length === 0);
}

export function useTargetActionApprovalPresentation(
    request: TargetActionApprovalRequestV1 | null,
    accountLifetime: ServerCredentialAccountScopeBinding | null,
) {
    const declarations = useAppShellPluginUiDeclarationSources();
    const projection = !declarations.accountLifetime
        || areServerAccountScopesEqual(declarations.accountLifetime.scope, accountLifetime?.scope)
        ? declarations.projection : null;
    const localize = usePluginLocalizedTextResolver({ projection });
    const review = React.useMemo(() => {
        const identity = parseQualifiedPluginActionId(request?.qualifiedActionId);
        if (!request || !identity) return null;
        const action = createPluginProjectedActionReviewResolver(projection)(identity);
        if (!action) return null;
        const input = projectTargetActionApprovalInput(request.input, request.secretInputPaths);
        // The daemon asks no declared question for a safe Action.
        const confirmation = action.dangerLevel === 'safe' ? undefined
            : resolveTargetActionConfirmationPresentation(action.confirmation, input);
        const approvalText = (value: PluginLocalizedStringV2) =>
            resolveApprovalLocalizedText(value, text => localize(identity.pluginId, text));
        const decision = resolvePluginActionConfirmationDecision(action, confirmation, approvalText);
        const declaredFields = confirmation?.inputFields;
        const resolveText = (stored: PluginLocalizedStringV2, declared: PluginLocalizedStringV2 | undefined) =>
            typeof stored === 'object' && typeof declared === 'object' && stored.key === declared.key && stored.fallback === declared.fallback
                ? approvalText(stored) : stored;
        const localizeField = declaredFields?.length ? (field: PluginActionConfirmationInputFieldV2): PluginActionConfirmationInputFieldV2 => {
            const declared = declaredFields.find(candidate => candidate.path === field.path);
            if (!declared) return field;
            return {
                ...field,
                title: resolveText(field.title, declared.title),
                ...(field.valueLabels ? { valueLabels: Object.fromEntries(Object.entries(field.valueLabels).map(([value, label]) =>
                    [value, resolveText(label, Object.hasOwn(declared.valueLabels ?? {}, value) ? declared.valueLabels?.[value] : undefined)])) } : {}),
            };
        } : undefined;
        const storedQuestion = confirmation && resolvePluginLocalizedStringV2Text(confirmation.title).replace(/\s+/g, ' ').trim();
        const matchesQuestion = storedQuestion === request.summary;
        const body = confirmation?.body;
        const storedBody = body && resolvePluginLocalizedStringV2Text(body);
        const detail = request.detail;
        const declared = confirmation && matchesQuestion ? {
            title: approvalText(confirmation.title).replace(/\s+/g, ' ').trim(),
            detail: body && storedBody && detail && (detail === storedBody || detail.startsWith(`${storedBody}\n`))
                ? approvalText(body) + detail.slice(storedBody.length) : null,
        } : null;
        const { inputHints } = resolvePluginProjectedActionPresentation({ pluginId: identity.pluginId, presentation: action, projection, localize });
        const fields = inputHints?.fields.length && !request.inputFields?.length && input
            ? resolveEffectiveActionInputFields({ inputHints }, input.input).filter(field => field.widget !== 'secret')
            : null;
        const draft = input?.input;
        // Without a declared confirmation the request carries only a fixed sentence, so the Action's own name and
        // description say what is asked.
        const actionTitle = approvalText(action.title);
        const undeclared = confirmation || request.detail ? null : {
            title: actionTitle,
            detail: presentPluginActionApprovalDescription(action.description === undefined ? null : approvalText(action.description)),
        };
        return { wording: declared ?? undeclared, actionTitle, decision: decision.destructive ? decision : null, irreversible: action.irreversible === true, fields,
            draftInput: isRecord(draft) ? draft : undefined, localizeField };
    }, [localize, projection, request]);
    const requests = React.useMemo(() => (review?.fields ?? []).flatMap(field =>
        (field.widget === 'select' || field.widget === 'multiselect') && (field.inputType || field.optionsSourceId)
            ? [{ field, actionId: request?.qualifiedActionId, draftInput: review?.draftInput }]
            : []), [request?.qualifiedActionId, review]);
    // The existing field-options owner resolves names using the reviewing Home and its admitted credential.
    const { resolveOptions } = useInputFieldOptions({ requests, accountLifetime,
        serverId: accountLifetime?.scope.serverId, enabled: requests.length > 0 && accountLifetime !== null });
    // A question about moving a Task names it as its card does.
    const { taskMove, readSourceTaskMove } = React.useMemo(() => {
        const identity = parseQualifiedPluginActionId(request?.qualifiedActionId);
        if (!request || !identity) return { taskMove: null, readSourceTaskMove: undefined };
        const taskMove = readWorkItemTransitionSubject(projection, identity, request.input);
        return { taskMove, readSourceTaskMove: taskMove ? undefined : readSourceTaskTransitionOperandFormatter(identity.pluginId, request.input) };
    }, [projection, request]);
    const taskRefs = React.useMemo(() => taskMove ? [taskMove.ref] : NO_TASKS, [taskMove]);
    const tasks = useBoardTaskItems(taskMove?.ref.qualifiedId.serverId ?? null, taskRefs, undefined, taskMove !== null);
    const fieldPresentation = React.useMemo<ApprovalPresentationContext['targetActionFieldPresentation']>(() => {
        const readTaskMove = (path: string, value: unknown) => !taskMove ? readSourceTaskMove?.(path, value) ?? null
            : tasks.settled ? formatWorkItemTransitionOperand(tasks.items.get(taskMove.key), path, value)
            : path === 'itemId' || path === 'transitionId' ? t('common.loading') : null;
        const localizeField = review?.localizeField;
        if (!review?.fields) return localizeField || taskMove || readSourceTaskMove ? { fields: [], formatValue: readTaskMove, localizeField } : undefined;
        const byPath = new Map(review.fields.map(field => [field.path, field]));
        return {
            localizeField,
            fields: review.fields.map(field => ({ path: field.path, title: field.title ?? field.path })),
            formatValue: (path, value) => {
                const moved = readTaskMove(path, value);
                if (moved !== null) return moved;
                if (path === 'audience' && isSavedForRequesterOnly(value, review.draftInput)) return t('friends.peopleTeamOnlyYou');
                const field = byPath.get(path);
                return field && (field.options || field.inputType || field.optionsSourceId)
                    ? formatActionInputFieldChoice(field, value, resolveOptions) : null;
            },
        };
    }, [readSourceTaskMove, resolveOptions, review, taskMove, tasks]);
    const buildReview = request?.designBuildReview && presentDesignBuildReview(request.designBuildReview);
    return { fieldPresentation, actionTitle: review?.actionTitle ?? null, title: buildReview?.title ?? review?.wording?.title ?? null, detail: buildReview ? '' : review?.wording?.detail ?? null, decision: review?.decision, irreversible: review?.irreversible ?? false };
}
