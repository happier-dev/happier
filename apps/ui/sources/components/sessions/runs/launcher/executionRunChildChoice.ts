import { ExecutionRunStartFailureDetailsV1Schema, readExecutionRunStartRunCreation,
    type ExecutionRunChildChoiceV1 } from '@happier-dev/protocol/execution/runs/responseSchemas';
import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { isNativeAutomaticModelSelectionInputV1 } from '@happier-dev/protocol/providers/selection/v1';
import { PersonalSessionModelRefSchema, type PersonalSessionModelRef } from '@happier-dev/protocol/providers/selection/v2';
import { AgentExecutionTargetV1Schema, type AgentExecutionTargetV1 } from '@happier-dev/protocol/agents/executionTargetV1';
import { backendTargetKeysMatch } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import type { QualifiedConnectedAccountPurposeBindingV1 } from '@happier-dev/protocol/connect/connectedAccountPurposeBindings';
import { projectAgentConnectedAccountPurposeDefaultsToSessionBindings } from '@happier-dev/protocol/account/settings/connected-services';
import { AcpConfigOptionOverridesV1Schema } from '@happier-dev/protocol/sessions/metadata/metadataOverridesV1';
import type { TeamCredentialProviderModelSelectionV1 } from '@happier-dev/protocol/teams/credentials/providerModelCatalogV1';

import { projectNativeJsonValueForTransport } from '@happier-dev/protocol/json/strictJsonValue';
import { writeInputPath } from '@happier-dev/protocol/inputs/inputFieldRuntime';
import { projectReviewRunnerOptionContextV1, readHiddenReviewRunnerOptionPathsV1, ReviewEngineInputSchema } from '@happier-dev/protocol/reviews/reviewStart';
import type { ExecutionRunProfileCapability } from '@/sync/domains/executionRuns/extractExecutionRunsBackendsFromMachineCapabilities';

import { reviewLauncherEngineConfiguration, reviewLauncherMachineLogin, updateReviewLauncherEngineConfiguration } from './reviewLauncherSelection';

/** The part of a refused start a chooser reads: an Action result, or one member of a fan-out. */
export type ExecutionRunStartRefusal = Readonly<{ ok: boolean; error?: string; errorCode?: string; details?: unknown }>;

/** A chooser is permission for a fresh attempt, not a retry of an unknown-effect start. */
export function readExecutionRunChildChoice(result: ExecutionRunStartRefusal): ExecutionRunChildChoiceV1 | null {
    const details = !result.ok ? ExecutionRunStartFailureDetailsV1Schema.safeParse(result.details) : null;
    if (!result.ok && result.errorCode === 'execution_run_child_choice_required' && details?.success
        && details.data.childChoice && readExecutionRunStartRunCreation(details.data) === 'noRunCreated') {
        return details.data.childChoice;
    }
    return null;
}

/** One target of a review/plan/delegate fan-out: the Run it started, or the choice its refusal asks for. */
export type ExecutionRunFanoutMember = Readonly<{ key: string; runId: string | null; choice: ExecutionRunChildChoiceV1 | null }>;

/** The members of a bounded launch's result. A member neither started nor refused is an unknown outcome. */
export function readExecutionRunFanoutMembers(result: ActionExecuteResult): readonly ExecutionRunFanoutMember[] {
    const output = result.ok && result.result && typeof result.result === 'object'
        ? (result.result as { results?: readonly (ExecutionRunStartRefusal & { key?: unknown; result?: { runId?: unknown } })[] }).results
        : undefined;
    return (output ?? []).map((member) => {
        const startedRunId = member.ok === true ? member.result?.runId : undefined;
        const runId = typeof startedRunId === 'string' && startedRunId.trim() ? startedRunId : null;
        return { key: typeof member.key === 'string' ? member.key : '', runId, choice: readExecutionRunChildChoice(member) };
    });
}

export type ExecutionRunChildSelection = 'agentDefault' | PersonalSessionModelRef
    | Readonly<{ teamCredentialModel: TeamCredentialProviderModelSelectionV1 }>;

/** A start input with no model, model options or route of its own: the session's (attached omission inherits at admission). */
function clearChildConfiguration(input: Record<string, unknown>): Record<string, unknown> {
    const { modelId: _modelId, modelSelection: _modelSelection, teamCredentialModel: _team, teamCredentialSessionBindingConsent: _consent,
        connectedServices: _connected, connectedServicesDefaultServiceIds: _defaults, connectedServicesByBackendTargetKey: _byTarget,
        teamCredentialBindings: _teamBindings,
        childSelection: _child, sessionConfigOptionOverrides: _options, ...rest } = input;
    return rest;
}

export function clearExecutionRunChildSelection<T extends Record<string, unknown>>(input: T): Record<string, unknown> {
    return Array.isArray(input.reviewers) ? updateReviewLauncherEngineConfiguration(input, clearChildConfiguration) : clearChildConfiguration(input);
}

/** The option values this start names (its thinking level), by option id. */
export function readExecutionRunOptionValues(input: Record<string, unknown>): Readonly<Record<string, string>> {
    const parsed = AcpConfigOptionOverridesV1Schema.safeParse(reviewLauncherEngineConfiguration(input).sessionConfigOptionOverrides);
    return Object.fromEntries(Object.entries(parsed.success ? parsed.data.overrides : {})
        .flatMap(([optionId, { value }]) => typeof value === 'string' ? [[optionId, value]] : []));
}

/** Names one option for this start; its model may still be the session's. */
export function setExecutionRunOptionValue(input: Record<string, unknown>, optionId: string, value: string): Record<string, unknown> {
    const apply = (configuration: Record<string, unknown>) => {
        const parsed = AcpConfigOptionOverridesV1Schema.safeParse(configuration.sessionConfigOptionOverrides);
        const updatedAt = Date.now();
        return { ...configuration, sessionConfigOptionOverrides: { v: 1, updatedAt,
            overrides: { ...(parsed.success ? parsed.data.overrides : {}), [optionId]: { updatedAt, value } } } };
    };
    return Array.isArray(input.reviewers) ? updateReviewLauncherEngineConfiguration(input, apply) : apply(input);
}

/** Switching runners drops the preceding Agent's model, account and native options. */
export function selectReviewLauncherRunner(input: Record<string, unknown>, runnerAgentTarget: AgentExecutionTargetV1 | null,
    optionsInputHints?: ExecutionRunProfileCapability['optionsInputHints']): Record<string, unknown> {
    const current = AgentExecutionTargetV1Schema.safeParse(input.runnerAgentTarget);
    if (runnerAgentTarget && current.success && backendTargetKeysMatch(current.data, runnerAgentTarget)) return input;
    const { runnerAgentTarget: _runner, ...rest } = clearChildConfiguration(input);
    const selection = runnerAgentTarget ? { runnerAgentTarget } : reviewLauncherMachineLogin;
    if (!optionsInputHints || rest.options === undefined) return { ...rest, ...selection };
    const options = ReviewEngineInputSchema.safeParse(projectNativeJsonValueForTransport(rest.options));
    if (!options.success) return { ...rest, ...selection };
    const hidden = readHiddenReviewRunnerOptionPathsV1(optionsInputHints, options.data,
        projectReviewRunnerOptionContextV1(runnerAgentTarget ? { runnerAgentTarget } : {}));
    return { ...rest, ...selection, ...(hidden.length ? {
        options: projectNativeJsonValueForTransport(hidden.reduce<Record<string, unknown>>(
            (current, path) => writeInputPath(current, path, undefined), options.data)),
    } : {}) };
}

/** The model picker's Automatic row only changes the model. */
export function applyExecutionRunModelPickerSelection(input: Record<string, unknown>, agentTargetKey: string,
    selection: PersonalSessionModelRef | null, connectedAccountBinding?: QualifiedConnectedAccountPurposeBindingV1): Record<string, unknown> {
    if (selection) return applyExecutionRunChildSelection(input, selection, connectedAccountBinding);
    const apply = (configuration: Record<string, unknown>) => {
        const { modelId: _modelId, modelSelection, teamCredentialModel: _team, connectedServices,
            teamCredentialSessionBindingConsent: _consent, childSelection: _child, sessionConfigOptionOverrides: _options, ...rest } = configuration;
        const previous = PersonalSessionModelRefSchema.safeParse(modelSelection);
        // An exact native model can supply null on its own. The account control records own sign-in as a native binding.
        const modelOnlyAccount = connectedServices === null && previous.success && !('source' in previous.data)
            && previous.data.providerConnectionId === null && !isNativeAutomaticModelSelectionInputV1(previous.data);
        return { ...rest, ...(connectedServices !== undefined && !modelOnlyAccount ? { connectedServices } : {}),
            modelSelection: { agentTargetKey, providerConnectionId: null, modelId: 'default' } };
    };
    return Array.isArray(input.reviewers) ? updateReviewLauncherEngineConfiguration(input, apply) : apply(input);
}

/** A start input carrying exactly one child choice: the Agent's Account default or an exact model. */
export function applyExecutionRunChildSelection<T extends Record<string, unknown>>(input: T, selection: ExecutionRunChildSelection,
    connectedAccountBinding?: QualifiedConnectedAccountPurposeBindingV1): Record<string, unknown> {
    const apply = (configuration: Record<string, unknown>) => {
        const rest = clearChildConfiguration(configuration);
        if (selection === 'agentDefault') return { ...rest, childSelection: 'agentDefault' };
        if ('teamCredentialModel' in selection) return { ...rest, teamCredentialModel: selection.teamCredentialModel };
        return { ...rest, modelSelection: selection, ...(connectedAccountBinding ? {
            connectedServices: projectAgentConnectedAccountPurposeDefaultsToSessionBindings([{
                ...connectedAccountBinding,
                service: connectedAccountBinding.target.kind === 'account'
                    ? connectedAccountBinding.target.account.service : connectedAccountBinding.target.service,
                // Personal model-source bindings exclude Team selections, whose picker owns its own callback.
                teamResource: null,
            }]),
        } : !('source' in selection) && selection.providerConnectionId === null
            ? { connectedServices: configuration.connectedServices ?? null } : {}) };
    };
    return Array.isArray(input.reviewers) ? updateReviewLauncherEngineConfiguration(input, apply) : apply(input);
}
