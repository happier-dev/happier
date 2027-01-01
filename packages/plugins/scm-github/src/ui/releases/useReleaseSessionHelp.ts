import { useCallback, useMemo } from 'react';
import { readPluginErrorRequestIdV1 } from '@happier-dev/plugin-sdk';
import { presentActionFailure } from '@happier-dev/plugin-sdk/ui';
import type { RenderContext } from '@happier-dev/plugin-sdk/ui';
import { isPluginActionApprovalRequestCreated } from '@happier-dev/plugin-sdk/actions';
import { openSessionInputDestinationV1, readSessionComposerMessageAdmission } from '@happier-dev/plugin-sdk/sessions';
import { usePluginTranslation } from '@happier-dev/plugin-ui';
import { projectPluginActionRejectionV1 } from '@happier-dev/plugin-ui/hostApi';
import { readTriageSessionHandoffChoicesV1 } from '@happier-dev/triage-sources/runtime';
import { TriageSessionHandoffResultV1Schema, type TriageSessionHandoffSelectionV1 } from '@happier-dev/triage-protocol/v1';
import type { ForgeReleaseActionInputByOperationV1 } from '@happier-dev/triage-protocol/releases/v1';
import { useGithubTriageButtonChoiceV1, useGithubTriageHandoffHostV1 } from '../actions/useGithubTriageButtonChoice.js';
import { requestReleaseNotesAssistanceV1 } from './assistance.js';
import { isUsableReleaseSessionSelectorV1, readReleaseSessionChoicesV1, type ReleaseSessionHelpV1 } from './ReleaseStory.js';

function record(value: unknown): Readonly<Record<string, unknown>> | null {
    return value !== null && typeof value === 'object' && !Array.isArray(value)
        ? value as Readonly<Record<string, unknown>> : null;
}

/** Presentation only: the Action retains selection, delivery and refusal authority. */
function refusal(result: unknown): Readonly<{ code: string; requestId?: string; uncertain?: boolean }> | null {
    const outer = record(result);
    if (outer?.ok === false) return {
        code: typeof outer.errorCode === 'string' ? outer.errorCode : 'plugin_action_refused',
        requestId: typeof outer.requestId === 'string' ? outer.requestId : readPluginErrorRequestIdV1(outer),
    };
    const value = record(outer?.ok === true ? outer.result : result);
    if (isPluginActionApprovalRequestCreated(value)) return null;
    const handoff = record(value?.handoff) ?? value;
    if (handoff?.kind === 'sendResult') {
        const admission = readSessionComposerMessageAdmission(handoff.result);
        if (admission.kind === 'accepted') return null;
        const { code, receipt } = admission;
        if (receipt?.status === 'outcomeUnknown') return { code, uncertain: true };
        const cause = receipt?.failureCause;
        return { code, requestId: cause && 'requestId' in cause ? cause.requestId : undefined };
    }
    if (handoff?.kind === 'composed' || handoff?.kind === 'cancelled') return null;
    if (readReleaseSessionChoicesV1(result) !== null) return null; // The person is choosing; nothing was sent.
    if (handoff?.kind === 'uncertain') return { code: 'uncertain', uncertain: true };
    if (handoff?.kind === 'selectionRequired') return { code: 'selection_required' };
    if (handoff?.kind === 'unavailable') {
        const detail = record(handoff.detail);
        if (typeof detail?.cause === 'string') return { code: detail.cause };
        if (typeof handoff.reason === 'string') return { code: handoff.reason };
        const failure = record(handoff.failure);
        if (typeof failure?.code === 'string') return { code: failure.code,
            ...(typeof failure.requestId === 'string' ? { requestId: failure.requestId } : {}) };
    }
    return { code: 'release_session_help_outcome_unavailable' };
}

/** The configured handoff never navigates: a person's press opens the Session it started, or says why it couldn't. */
export async function presentGithubTriageHandoffV1(host: RenderContext['hostApi'], result: unknown, signal: AbortSignal) {
    let failure = refusal(result);
    if (signal.aborted) return;
    if (failure === null) {
        const outer = record(result);
        const handoff = TriageSessionHandoffResultV1Schema.safeParse(record(outer?.ok === true ? outer.result : result)?.handoff);
        if (!handoff.success || handoff.data.kind !== 'sendResult') return;
        const opened = await openSessionInputDestinationV1({ ...handoff.data.session, signal,
            execute: (id, input, options) => host.executeAction(id, input, options) });
        if (opened.status === 'opened' || signal.aborted) return;
        failure = { code: opened.failure?.codes[0] ?? 'action_outcome_unknown' };
    }
    try {
        const presentation = await presentActionFailure(host, { ok: false, errorCode: failure.code,
            ...(failure.requestId === undefined ? {} : { requestId: failure.requestId }) }, { signal });
        if (!signal.aborted) await host.notify([presentation.reason, presentation.nextStep].filter(Boolean).join('\n'),
            { severity: 'warning', signal });
    } catch { /* Feedback cannot replace the original outcome. */ }
}

/**
 * Only a deliberate help intent reads evidence. Triage retains selection and delivery. With no default (or
 * when the person asks to choose), the offered configured actions come back for the person to pick from; the first
 * row is never taken on their behalf.
 */
export function useReleaseSessionHelpV1(context: RenderContext, options?: { button: true }): ReleaseSessionHelpV1 {
    const { hostApi: host, signal } = context;
    const target = context.surface.target;
    const t = usePluginTranslation();
    const { choice: defaultChoice, onButtonMount } = useGithubTriageButtonChoiceV1(host, signal, options?.button === true && target.kind === 'project' && target.repository?.kind === 'github');
    const handoffHost = useGithubTriageHandoffHostV1(host, signal);
    const request = useCallback<ReleaseSessionHelpV1>(async (intent, evidence, explicitChoice) => {
        if (signal.aborted) return { kind: 'cancelled' };
        if (target.kind !== 'project' || target.repository?.kind !== 'github')
            return { kind: 'unavailable', reason: 'repositoryUnavailable' };
        const selector: ForgeReleaseActionInputByOperationV1['readNotesContext']['selector'] | undefined =
            intent.kind === 'notes' && intent.releaseId !== null
                ? { kind: 'existingDraft', releaseId: intent.releaseId } : evidence?.selector;
        if (!isUsableReleaseSessionSelectorV1(selector))
            return { kind: 'unavailable', reason: 'evidenceInvalid' };
        let choice: TriageSessionHandoffSelectionV1 | undefined = explicitChoice === 'choose' ? undefined : explicitChoice ?? defaultChoice?.selection;
        if (!choice) {
            const offered = await readTriageSessionHandoffChoicesV1(host, { signal });
            if (signal.aborted) return { kind: 'cancelled' };
            if (offered.kind === 'actionOutcome') return offered.outcome;
            if (offered.kind === 'unavailable') return offered;
            choice = explicitChoice === 'choose' ? undefined
                : offered.actions.find(action => action.selection.configuredActionId === offered.defaultActionId)?.selection;
            if (choice !== undefined && options?.button) choice = { ...choice, delivery: 'compose' };
            if (!choice) return offered.actions.length > 0 ? { kind: 'choose', actions: offered.actions }
                : { kind: 'unavailable', reason: 'configuredActionUnavailable' };
        }
        if (signal.aborted) return { kind: 'cancelled' };
        const selected = choice;
        const repository = target.repository;
        const press = (activeHost: Parameters<typeof requestReleaseNotesAssistanceV1>[0]) => requestReleaseNotesAssistanceV1(activeHost, {
            target: { repository }, selector,
            ...(evidence?.proposedNotes === undefined ? {} : { proposedNotes: evidence.proposedNotes }),
            ...(target.checkout ? { workspace: { serverId: target.checkout.serverId, workspaceId: target.checkout.id,
                machineId: target.checkout.machineId, rootPath: target.checkout.rootPath } } : {}),
            ...selected,
        }, { signal });
        return options?.button
            ? handoffHost(JSON.stringify([target.repository, target.checkout, selector, evidence?.proposedNotes, selected]), press)
            : press(host);
    }, [host, signal, target, defaultChoice, options?.button, handoffHost]);
    const help = useCallback<ReleaseSessionHelpV1>(async (...args) => {
        // Feedback uses the existing host notice owner, not a second composer,
        // navigation path or retry. Its failure cannot replace delivery custody.
        const notify = async (message: string, code: string, requestId?: string) => {
            if (signal.aborted) return;
            try {
                const presentation = await presentActionFailure(host, { ok: false, errorCode: code, message,
                    ...(requestId === undefined ? {} : { requestId }) }, { signal });
                if (!signal.aborted) await host.notify([presentation.reason, presentation.nextStep,
                    ...presentation.technicalDetails.map(detail => `${detail.label}: ${detail.value}`)]
                    .filter(Boolean).join('\n'), { severity: 'warning', signal });
            } catch { /* Feedback cannot replace the original delivery outcome. */ }
        };
        let result: unknown;
        try { result = await request(...args); }
        catch (error) {
            const settled = projectPluginActionRejectionV1(error, t);
            if (settled.status === 'error' || settled.status === 'outcomeUnknown') {
                await notify(t('plugins.github.releases.session.failed', 'Session help: {message} ({code})', {
                    message: settled.message, code: settled.code,
                }), settled.code, settled.requestId);
            }
            throw error;
        }
        const failure = refusal(result);
        if (failure !== null) {
            const { code, requestId, uncertain } = failure;
            await notify(uncertain
            ? t('plugins.github.releases.session.uncertain', 'Session help may still finish. Check its outcome before trying again. ({code})', { code })
            : code === 'selection_required'
                ? t('plugins.github.releases.session.selectionRequired', 'Session help needs a selection before it can continue. ({code})', { code })
                : t('plugins.github.releases.session.unavailable', 'Session help needs attention. ({code})', { code }), code, requestId);
        }
        return result;
    }, [request, host, signal, t]);
    return useMemo(() => Object.assign(help, { agentLabel: defaultChoice?.agentLabel, onButtonMount }), [help, defaultChoice, onButtonMount]);
}
