import { resolvePluginLocalizedStringV2Text } from '@happier-dev/protocol/plugins/contributions/public-types';
import { ASSIGNMENT_FIX_STARTER_KEY_V1, WORKFLOW_STARTER_EXAMPLES_V1 } from '@happier-dev/protocol/workflows/builtins/examples';
import { useEffect, useReducer, useState } from 'react';

import { loadDaemonMergedProjectionInputs } from '@/agents/backendCatalog/loadDaemonMergedProjectionInputs';
import { resolveAgentMarkAgentId } from '@/agents/backendCatalog/resolveAgentMarkAgentId';
import { useDaemonMergedProjectionInputs } from '@/agents/backendCatalog/useDaemonMergedProjectionInputs';
import { BUNDLED_FIRST_PARTY_PLUGIN_PRESENTATION } from '@/agents/registry/generatedBundledPluginEntries';
import { readCurrentAppShellPluginUiExecutionOriginCandidates } from '@/components/appShell/plugins/committedPluginUiProjection';
import { useScopedConnectedAccounts } from '@/hooks/server/connectedServices/useScopedConnectedAccounts';
import { resolveFreshPluginMachineExecutionOrigin } from '@/sync/domains/machines/administration/usePluginExecutionOriginSelection';
import { resolveAssignmentStartOutgoing } from '@/sync/domains/permissions/permissionModeOptions';
import { useMachineStaysAwake } from '@/sync/domains/machines/guard/useMachineGuardView';
import { useActivePluginAccountAvailabilityReleaseClassifier, usePluginAccountAvailabilityReader } from '@/sync/domains/plugins/availability/projection';
import { PLUGIN_EVENT_AUTOMATION_SECTIONS } from '@/sync/domains/plugins/ui/projectionSections';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { areServerProfileIdentifiersEquivalent, getServerProfileById } from '@/sync/domains/server/serverProfiles';
import { useServerScopedMachineLabel } from '@/sync/store/hooks';
import { tLoose } from '@/text';

import { supportsPluginEventAutomationObservationTransport } from '../editor/pluginEventAutomationDraft';
import type { AssignmentStartSource } from './assignmentStartActions';
import { buildAssignmentStartSource, resolveAssignmentSourceAccount } from './assignmentStartSource';
import { collectAssignmentExamples, isGithubAssignmentSource, readAssignmentWindowSources } from './assignmentWindowSources';
import { useAssignmentStartDecision } from './useAssignmentStartDecision';
import { useAssignmentStart } from './useAssignmentStart';

type Snapshot = Awaited<ReturnType<typeof readAssignmentWindowSources>>;
type Read = Readonly<{
    lifetime: ServerAccountScopeLifetime;
    outcome: { kind: 'ready'; snapshot: Snapshot } | { kind: 'failed'; failure: unknown };
}>;

const starter = WORKFLOW_STARTER_EXAMPLES_V1.find(example => example.key === ASSIGNMENT_FIX_STARTER_KEY_V1);

function useAssignmentWindowRead(accountLifetime: ServerAccountScopeLifetime, machineId: string | undefined) {
    const [read, setRead] = useState<Read>();
    const [attempt, retry] = useReducer(value => value + 1, 0);
    useEffect(() => {
        if (!accountLifetime.isCurrent()) return;
        const controller = new AbortController();
        const retirement = accountLifetime.onRetire(() => controller.abort());
        setRead(undefined);
        const publish = (outcome: Read['outcome']) => {
            if (!controller.signal.aborted && accountLifetime.isCurrent()) setRead({ lifetime: accountLifetime, outcome });
        };
        void readAssignmentWindowSources(accountLifetime, controller.signal, machineId).then(
            snapshot => publish({ kind: 'ready', snapshot }),
            failure => publish({ kind: 'failed', failure }),
        );
        return () => {
            retirement.dispose();
            controller.abort();
        };
    }, [accountLifetime, machineId, attempt]);
    return { outcome: read?.lifetime === accountLifetime && accountLifetime.isCurrent() ? read.outcome : undefined, retry };
}

/** Mount only in the open window. Apply uses the ordinary Automation editor owners. */
export function useAssignmentStartWindow(accountLifetime: ServerAccountScopeLifetime, agentTargetKey?: string, readMachineId?: string) {
    const { outcome, retry } = useAssignmentWindowRead(accountLifetime, readMachineId);
    const snapshot = outcome?.kind === 'ready' ? outcome.snapshot : undefined;
    const { serverId } = accountLifetime.scope;
    const accounts = useScopedConnectedAccounts(accountLifetime.scope, Boolean(snapshot?.sources.length));
    const sources = snapshot?.sources.map(item => {
        const { instance } = item;
        const account = resolveAssignmentSourceAccount(instance, accounts.accounts);
        const needsAccount = isGithubAssignmentSource(instance.instance.source.pluginId) && !account.connectedAccount
            && 'source' in instance.binding && instance.binding.source === 'native' ? instance.binding.service : null;
        return { ...item, account, needsAccount };
    });
    const unlinkedSourceIds = new Set(sources?.flatMap(source => source.needsAccount ? [source.id] : []));
    const placementsBySource = new Map(snapshot?.choices?.placements.map(placement => [placement.sourceId, placement]));
    const placements = snapshot?.choices?.placements.filter(row =>
        !unlinkedSourceIds.has(row.sourceId) && !row.checkoutUnavailable && row.checkout !== 'ask') ?? [];
    const first = placements[0];
    const project = first && areServerProfileIdentifiersEquivalent(serverId, first.serverId) && placements.every(row =>
        areServerProfileIdentifiersEquivalent(row.serverId, first.serverId)
        && row.machineId === first.machineId && row.directory === first.directory)
        ? { machineId: first.machineId, directory: first.directory } : null;
    const projection = useDaemonMergedProjectionInputs({
        accountLifetime, serverId, machineId: project?.machineId, enabled: project !== null,
        sections: PLUGIN_EVENT_AUTOMATION_SECTIONS,
    });
    const reader = usePluginAccountAvailabilityReader(accountLifetime.scope);
    const classifyRelease = useActivePluginAccountAvailabilityReleaseClassifier();
    const pending = accounts.status === 'loading' && Boolean(snapshot?.sources.length)
        || Boolean(project && projection.phase === 'loading');
    const sourceRows = !pending && sources ? sources.flatMap<AssignmentStartSource>(item => {
        const { instance, id, summary, units, repositoryName, account, needsAccount } = item;
        const { pluginId } = instance.instance.source;
        // Linear waits until it is decided who may assign.
        if (!isGithubAssignmentSource(pluginId)) return [];
        const presentation = BUNDLED_FIRST_PARTY_PLUGIN_PRESENTATION[pluginId];
        const events = projection.phase === 'ready' ? projection.inputs?.automationEligibleEvents : undefined;
        const matching = events?.filter(({ event }) =>
            event.identity.pluginId === pluginId && event.automation.source.assignment !== undefined) ?? [];
        if (!presentation?.assignmentEvents && matching.length === 0) return [];
        const displayName = presentation?.displayName;
        const sourceName = displayName ? resolvePluginLocalizedStringV2Text(displayName,
            typeof displayName === 'string' ? undefined : tLoose(displayName.key)) : pluginId;
        const place = units.map(unit => unit.label).join(', ') || summary?.displayLabel || sourceName;
        const { profile } = account;
        const sourcePlacement = placementsBySource.get(id);
        const row = { id, pluginId, sourceName, place, checkout: sourcePlacement?.checkout,
            you: profile?.displayName ?? profile?.providerIdentity?.accountId ?? null };
        if (needsAccount) {
            return [{ ...row, kind: 'unavailable', failure: {
                kind: 'connectedAccountRequired', account: tLoose('plugins.scmGithub.text.githubAccount'),
                remediation: { kind: 'selectAccount', service: needsAccount },
            } }];
        }
        if (sourcePlacement?.checkout === 'ask' || sourcePlacement?.checkoutUnavailable) {
            return [{ ...row, kind: 'unavailable', failure: {
                kind: sourcePlacement.checkout === 'ask' ? 'checkoutChoiceRequired' : 'checkoutChoiceUnavailable',
            } }];
        }
        if (snapshot?.choices && repositoryName && (!project || !sourcePlacement)) {
            return [{ ...row, kind: 'unavailable', failure: { kind: 'placeUnclear' } }];
        }
        const eligibleEvent = matching.length === 1 ? matching[0] : undefined;
        if (!repositoryName || !project || !eligibleEvent
            || !supportsPluginEventAutomationObservationTransport(eligibleEvent, 'checkpointedPull')) {
            return [{ ...row, kind: 'unavailable', failure: { kind: 'assignmentUnavailable' } }];
        }
        return [{ ...buildAssignmentStartSource({
            instance, sourceName, requiredProject: project, selectedScope: { kind: 'repository', repository: repositoryName, label: place },
            account,
            editor: {
                eligibleEvent, observationTransport: 'checkpointedPull', maximumObservationAgeMs: null,
                resolveExecutionOrigin: () => {
                    const serverIdentityId = getServerProfileById(serverId)?.serverIdentityId;
                    if (!serverIdentityId) return null;
                    const facts = readCurrentAppShellPluginUiExecutionOriginCandidates(pluginId,
                        { scope: accountLifetime.scope, declarationsOnly: true });
                    return resolveFreshPluginMachineExecutionOrigin({
                        pluginId, origin: null, accountLifetime, reader, classifyRelease,
                        contextualTarget: { serverIdentityId, machineId: project.machineId },
                        sourceCandidates: facts.sourceCandidates, machineRejections: facts.machineRejections,
                        declaredDefaultOrigins: facts.declaredDefaultOrigins, autoPick: facts.autoPick,
                    });
                },
                loadCurrentProjection: target => loadDaemonMergedProjectionInputs({
                    ...target, accountLifetime, staleMs: 0, sections: PLUGIN_EVENT_AUTOMATION_SECTIONS,
                }),
            },
        }), checkout: sourcePlacement?.checkout }];
    }) : null;
    const responders = snapshot?.choices?.responders.map(({ id, name, agentId }) => {
        const mark = agentId ? resolveAgentMarkAgentId({ agentId }) : null;
        return { id, name, ...(mark ? { mark } : {}) };
    }) ?? [];
    const { state, ...value } = useAssignmentStart({
        accountLifetime, workflowTitle: tLoose(starter?.titleKey ?? 'workflows.examples.fixAssignedIssue.title'),
        sources: sourceRows, computer: null, project, responders, defaultAtOnce: null,
    });
    const selectedTargetKey = agentTargetKey ?? value.responderId ?? snapshot?.choices?.defaultResponderId;
    const selectedResponder = snapshot?.choices?.responders.find(responder => responder.id === selectedTargetKey);
    const startDecision = useAssignmentStartDecision(accountLifetime, snapshot, project, selectedTargetKey, selectedResponder?.agentId);
    const outgoingOf = (decision: typeof startDecision) => {
        const resolved = decision && resolveAssignmentStartOutgoing(decision);
        return resolved && selectedResponder?.agentId ? { ...resolved, agentId: selectedResponder.agentId } : undefined;
    };
    const outgoing = outgoingOf(startDecision);
    // Where strangers can write and the person wants to be asked, no outgoing Action runs unasked.
    const outgoingWhenAsked = outgoingOf(startDecision && { ...startDecision, outgoingAllowed: false });
    const machineId = value.project && 'machineId' in value.project ? value.project.machineId : null;
    const name = useServerScopedMachineLabel(serverId, machineId);
    const computerStaysAwake = useMachineStaysAwake({
        serverId, machineId: machineId ?? '', expectedAccountId: accountLifetime.scope.accountId,
        enabled: Boolean(machineId) && state.status === 'ready' && outcome?.kind === 'ready',
    });
    if (outcome?.kind === 'failed') return { status: 'failed' as const, failure: outcome.failure, retry };
    if (state.status !== 'ready') return state;
    return {
        status: 'ready' as const, ...value, computer: machineId && name ? { machineId, name } : null, computerStaysAwake,
        defaultResponderId: snapshot?.choices?.defaultResponderId ?? null,
        ...(outgoing ? { outgoing } : {}), ...(outgoingWhenAsked ? { outgoingWhenAsked } : {}),
        examples: collectAssignmentExamples(snapshot?.rows ?? [], new Set(value.sources.map(row => row.id))),
    };
}
