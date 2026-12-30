import * as React from 'react';
import { readPortableCrewAccountPurposesV1 } from '@happier-dev/protocol/artifacts/portableCrewV1';
import { readBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { qualifiedPurposeKey } from '@happier-dev/protocol/connect/connected-account-purpose-bindings';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import type { SetupNeedsV1 } from '@happier-dev/protocol/sessions/creation/setupNeedsV1';

import { emptyNeedAuthoring, type BotTemplateNeedAuthoring } from '@/components/sessions/bots/templates/botTemplateEditorBuffer';
import { SetupNeedsEditor } from '@/components/sessions/bots/templates/SetupNeedsEditor';
import { useConnectedServicesAgents } from '@/components/settings/connectedServices/model/useConnectedServicesAgents';
import { createCrewEditorActions, type CrewActionFailure } from '@/components/settings/crews/crewEditorActions';
import { useCrewCatalogMachineId } from '@/components/settings/crews/useCrewBrowse';
import { Item } from '@/components/ui/lists/Item';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { areServerAccountScopesEqual, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { useProfile } from '@/sync/domains/state/storage';
import { presentActionExecutionFailure } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { scopedHomeActionExecutor } from '@/sync/ops/actions/scopedHomeActionExecutor';
import { getConnectedAccountCatalogValue, subscribeConnectedAccountCatalogSnapshots } from '@/sync/store/settings/connectedAccountCatalogSnapshot';
import { t } from '@/text';

import { freezeArtifactForStore } from './freezeArtifactForStore';
import type { StorePublication } from './storePublication';

const NO_NEEDS: SetupNeedsV1 = { software: [], connectedAccounts: [], mcpServers: [] };
type SoftwareNeed = SetupNeedsV1['software'][number];
const softwareRecipeKey = ({ recipe }: SoftwareNeed) => JSON.stringify([recipe.pluginId, recipe.recipeId, recipe.revision]);
const UNAVAILABLE: CrewActionFailure = { ok: false, errorCode: 'action_failed', error: 'action_failed' };

/**
 * What the Crew works best with, written where its author publishes it. Each finished change is saved on their own Crew
 * and the public copy is frozen again from that revision, so the next version starts from the same needs.
 */
export function StorePublishCrewNeeds({ scope, crew, onRevised, onSettled }: Readonly<{
    scope: ServerAccountScope;
    crew: NonNullable<StorePublication['crew']>;
    onRevised: (publication: StorePublication) => void;
    /** False while the needs on screen are not in the copy yet, so it cannot be published without them. */
    onSettled: (settled: boolean) => void;
}>) {
    const [needs, setNeeds] = React.useState(crew.authoredNeeds ?? NO_NEEDS);
    const latest = React.useRef(needs);
    const saved = React.useRef(needs);
    const saving = React.useRef<Promise<void> | null>(null);
    const [authoring, setAuthoring] = React.useState<BotTemplateNeedAuthoring>(emptyNeedAuthoring);
    const [failure, setFailure] = React.useState<CrewActionFailure | null>(null);
    const machineId = useCrewCatalogMachineId(scope.serverId) ?? null;
    // The setups name their Agent; the declarations this App already holds say which services it signs in to. A chosen
    // account always counts. An untouched one names a service only where the author has an account for it: their own, or
    // a Team's they use. Both lists are the ones already held; publishing asks for neither.
    const { scope: agentScope, agentEntries } = useConnectedServicesAgents({ agents: 'cached' });
    const ownAccounts = useProfile(profile => profile.connectedAccountsV4, ['connectedAccountsV4']);
    const readDefaults = () => getConnectedAccountCatalogValue(scope, 'purposes').value;
    const defaults = React.useSyncExternalStore(subscribeConnectedAccountCatalogSnapshots, readDefaults, readDefaults);
    const usedServices = React.useMemo(() => {
        if (!areServerAccountScopesEqual(agentScope, scope)) return [];
        const declared = agentEntries.flatMap(({ identity, backendTargetKey, connectedAccounts }) => identity
            ? connectedAccounts.map(({ purpose, service, exclusiveGroup }) => ({ backendTargetKey, service, exclusiveGroup,
                purpose: { consumer: identity, purpose } })) : []);
        const read = (declaredBy: Parameters<typeof readPortableCrewAccountPurposesV1>[1]) =>
            new Set(readPortableCrewAccountPurposesV1(crew.copy, declaredBy).map(qualifiedPurposeKey));
        const chosen = read(() => []);
        const used = read(agentTargetKey => {
            const key = readBackendTargetKeyV2(agentTargetKey);
            return declared.filter(entry => key !== null && entry.backendTargetKey === key);
        });
        const own = new Set(ownAccounts.map(({ ref }) => buildQualifiedPluginContributionKey(ref.service)));
        const team = new Set(defaults?.teamResourceSelections?.map(({ purpose }) => qualifiedPurposeKey(purpose)));
        return declared.filter(({ purpose, service }) => {
            const key = qualifiedPurposeKey(purpose);
            return chosen.has(key) || used.has(key) && (team.has(key) || own.has(buildQualifiedPluginContributionKey(service)));
        }).map(entry => entry.service);
    }, [agentEntries, agentScope, crew.copy, defaults, ownAccounts, scope]);
    const request = React.useRef(new AbortController());
    React.useEffect(() => {
        request.current = new AbortController();
        return () => request.current.abort();
    }, []);

    async function save(next: SetupNeedsV1): Promise<CrewActionFailure | null> {
        const { signal } = request.current;
        const api = createCrewEditorActions((id, input) => scopedHomeActionExecutor(scope)(id, input,
            { surface: 'ui', authority: 'present_user', signal }));
        const current = await api.get(crew.crewId);
        if (!current.ok) return current;
        const updated = await api.update(crew.crewId, current.value.revision, { ...current.value.crew, needs: next });
        if (!updated.ok) return updated;
        const frozen = await freezeArtifactForStore(scope, crew.crewId, signal);
        if (!frozen) return UNAVAILABLE;
        if (!signal.aborted) onRevised(frozen.publication);
        return null;
    }
    const edit = useEventCallback((change: (needs: SetupNeedsV1) => SetupNeedsV1) => {
        latest.current = change(latest.current);
        setNeeds(latest.current);
        onSettled(false);
    });
    const commit = useEventCallback(() => {
        if (saving.current) return;
        const { signal } = request.current;
        setFailure(null);
        saving.current = (async () => {
            // A change finished while the last one was saving goes in the next round.
            while (latest.current !== saved.current) {
                const next = latest.current;
                const refused = await save(next).catch(() => UNAVAILABLE);
                if (signal.aborted) return;
                if (refused) return setFailure(refused);
                saved.current = next;
            }
            onSettled(true);
        })().finally(() => { saving.current = null; });
    });

    const portableNeeds = crew.copy.crew.needs;
    const listedRecipes = new Set(needs.software.map(softwareRecipeKey));
    const software = new Map<string, SoftwareNeed>();
    for (const need of portableNeeds?.software ?? []) {
        const key = softwareRecipeKey(need);
        if (!listedRecipes.has(key) && !software.has(key)) software.set(key, need);
    }
    const listedToolNames = new Set(needs.mcpServers.map(need => need.name.trim()));
    const toolNames = new Set<string>();
    for (const { name } of portableNeeds?.mcpServers ?? []) {
        const title = name.trim();
        if (title && !listedToolNames.has(title)) toolNames.add(title);
    }

    return <>
        <SetupNeedsEditor title={t('crews.worksBestWith')} description={t('botTemplates.needsDescription')} needs={needs} scope={scope}
            machine={{ serverId: scope.serverId, machineId }} authoring={authoring}
            onAuthoring={change => setAuthoring(current => ({ ...current, ...change }))} onAuthoringReset={() => setAuthoring(emptyNeedAuthoring)}
            proposedAccounts={{ services: usedServices, reason: t('crews.worksBestProposed') }}
            onEdit={edit} onCommit={commit}
            additionalProposals={software.size || toolNames.size ? <>
                {[...software].map(([key, need]) => <CrewNeedProposal key={key} name={need.name} kind="software"
                    onAdd={() => {
                        edit(current => ({ ...current, software: [...current.software, need] }));
                        commit();
                    }} />)}
                {[...toolNames].map(name => <CrewNeedProposal key={name} name={name} kind="mcp"
                    onAdd={() => setAuthoring({ ...emptyNeedAuthoring, open: true, kind: 'mcpServers', name })} />)}
            </> : <SurfaceStateCard size="line" kind="empty" title={t('crews.noMoreSoftwareOrTools')} />} />
        {failure ? <SurfaceStateCard testID="store.publish.needs.failure" kind="error" size="line"
            title={presentActionExecutionFailure(failure, t('common.unavailable')).reason}
            action={{ label: t('common.retry'), onPress: commit }} /> : null}
    </>;
}

/** A proposed need uses the same Add affordance as explicit account suggestions. */
function CrewNeedProposal({ name, kind, onAdd }: Readonly<{ name: string; kind: 'software' | 'mcp'; onAdd: () => void }>) {
    return <Item title={name} subtitle={t('crews.needNamedInCrew')} showChevron={false}
        rightElement={<RoundButton size="small" display="secondary" title={t('common.add')}
            accessibilityLabel={`${t('common.add')}: ${name}`} testID={`bot-template-need-proposal:${kind}:${name}`}
            onPress={onAdd} />} />;
}
