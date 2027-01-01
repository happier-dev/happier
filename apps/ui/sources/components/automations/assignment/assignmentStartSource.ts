import { GITHUB_CONNECTED_ACCOUNT_SERVICE } from '@happier-dev/plugins-scm-github/connected-account-service';
import { sameQualifiedConnectedAccountRef } from '@happier-dev/protocol/connect/qualified-connected-account-persistence';
import { isTriageSourceConnectedAccountInstanceV1, type TriageConfiguredSourceInstanceV1 } from '@happier-dev/triage-protocol/v1';

import { arePluginContributionIdentitiesEqual } from '@/sync/domains/automations/pluginEventAutomationCurrentness';
import { prepareAssignmentAutomationSeed } from '../editor/assignmentAutomation';
import { resolveAssignmentSourceFailure } from '../editor/resolveAssignmentSourceFailure';
import type { AssignmentStartSource, AssignmentStartSourceFailure } from './assignmentStartActions';

type Setup = Extract<AssignmentStartSource, { kind: 'eligible' }>['setup'];
type Viewer = NonNullable<Setup['profile']>;
type SelectedScope =
    | Readonly<{ kind: 'repository'; repository: string; label: string }>
    | Readonly<{ kind: 'team'; teamId: string; allowedActorIds: readonly string[]; label: string }>;

/** The computer's own login reads such a connection; the watch still needs the person's linked account. */
export function usesComputerLogin({ binding }: TriageConfiguredSourceInstanceV1) {
    return 'source' in binding && binding.source === 'native';
}

/** A native GitHub connection can use a linked credential only when the Account has one choice. */
export function resolveAssignmentSourceAccount(instance: TriageConfiguredSourceInstanceV1, profiles: readonly Viewer[]) {
    if (isTriageSourceConnectedAccountInstanceV1(instance)) {
        const connectedAccount = instance.binding.account;
        const profile = profiles.find(row => sameQualifiedConnectedAccountRef(row.ref, connectedAccount)) ?? null;
        return { connectedAccount, profile };
    }
    const service = 'source' in instance.binding && instance.binding.source === 'native' ? instance.binding.service : undefined;
    if (service && arePluginContributionIdentitiesEqual(service, GITHUB_CONNECTED_ACCOUNT_SERVICE)) {
        const matches = profiles.filter(row => arePluginContributionIdentitiesEqual(row.ref.service, service));
        if (matches.length === 1) return { connectedAccount: matches[0].ref, profile: matches[0] };
    }
    return { connectedAccount: undefined, profile: null };
}

/** Pass the entry and the eligible Event declarations already loaded for its source. */
export function sourceDeclaresAssignment(
    entryKind: 'issue' | 'pull-request',
    source: TriageConfiguredSourceInstanceV1['instance']['source'],
    events: readonly Setup['eligibleEvent'][],
) {
    return entryKind === 'issue' && events.some(({ event }) =>
        event.automation.source.assignment !== undefined && arePluginContributionIdentitiesEqual(
            event.identity, { pluginId: source.pluginId, localId: event.identity.localId },
        ));
}

/** The provider supplies its selected scope. Triage's configuration token is opaque to the App. */
export function buildAssignmentStartSource({
    instance, sourceName, selectedScope, account, editor, requiredProject,
}: Readonly<{
    instance: TriageConfiguredSourceInstanceV1;
    sourceName: string;
    requiredProject?: Extract<AssignmentStartSource, { kind: 'eligible' }>['requiredProject'];
    selectedScope: SelectedScope;
    account: ReturnType<typeof resolveAssignmentSourceAccount>;
    editor: Omit<Setup, 'profile' | 'initialSetupSeed'>;
}>): AssignmentStartSource {
    const { event } = editor.eligibleEvent;
    const pluginId = event.identity.pluginId;
    const row = { id: instance.instance.sourceInstanceId, sourceName, place: selectedScope.label,
        computerLogin: usesComputerLogin(instance) };
    const assignment = event.automation.source.assignment;
    if (!assignment || !sourceDeclaresAssignment('issue', instance.instance.source, [editor.eligibleEvent])) {
        return { ...row, kind: 'unavailable', pluginId, failure: { kind: 'assignmentUnavailable' } };
    }
    const { connectedAccount, profile } = account;
    const setupInput: Setup['initialSetupSeed']['setupInput'] = selectedScope.kind === 'repository'
        ? { repository: selectedScope.repository }
        : { teamId: selectedScope.teamId, allowedActorIds: [...selectedScope.allowedActorIds] };
    const initialSetupSeed: Setup['initialSetupSeed'] = {
        eventRef: event.identity, connectedAccount, setupInput, sourceLabel: selectedScope.label,
    };
    const result = prepareAssignmentAutomationSeed(assignment, initialSetupSeed, profile);
    if (result.kind === 'viewerUnavailable' && 'source' in instance.binding && instance.binding.source === 'native') {
        const accountField = editor.eligibleEvent.setupAction.inputHints?.fields?.find(field =>
            field.path === assignment.connectedAccountInputPath && field.required === true && field.connectedAccountOptions === true,
        );
        if (accountField) {
            return { ...row, kind: 'unavailable', pluginId, failure: {
                kind: 'connectedAccountRequired', account: accountField.title,
                remediation: { kind: 'selectAccount', service: instance.binding.service },
            } };
        }
    }
    return result.kind === 'ready'
        ? { ...row, kind: 'eligible', requiredProject, setup: { ...editor, profile, initialSetupSeed,
            scopeInputPaths: selectedScope.kind === 'repository' ? ['repository'] : ['teamId', 'allowedActorIds'] } }
        : { ...row, kind: 'unavailable', pluginId, failure: result };
}

export function readAssignmentSourcePresentation(source: AssignmentStartSource, failure?: AssignmentStartSourceFailure) {
    if (source.kind === 'unavailable') {
        return { pluginId: source.pluginId, you: source.you ?? null, computerLogin: source.computerLogin, unavailable: resolveAssignmentSourceFailure(failure ?? source.failure, source.pluginId) };
    }
    const { eligibleEvent, profile } = source.setup;
    const pluginId = eligibleEvent.event.identity.pluginId;
    return {
        pluginId,
        you: profile?.displayName ?? profile?.providerIdentity?.accountId ?? null,
        computerLogin: source.computerLogin,
        unavailable: failure ? resolveAssignmentSourceFailure(failure, pluginId) : null,
    };
}
