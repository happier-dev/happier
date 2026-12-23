import * as React from 'react';
import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { readCrewRecipientChoicesForIdV1, type CrewRecipientChoicesV1 } from '@happier-dev/protocol/account/settings/accountSettings';
import { projectBotTemplateSoftwareFactsV1 } from '@happier-dev/protocol/bots/templates/botTemplateOperations';
import type { SetupNeedsV1 } from '@happier-dev/protocol/sessions/creation/setupNeedsV1';

import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { useMcpServerCatalogForServer } from '@/components/settings/mcpServers/useMcpServersSettings';
import { useScopedConnectedAccounts } from '@/hooks/server/connectedServices/useScopedConnectedAccounts';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { resolvePortableServerIdentityForRoutingId } from '@/sync/domains/server/resolvePortableServerIdentityForRoutingId';
import { subscribeScopedAccountSettings } from '@/sync/ops/account/scopedAccountSettings';
import { useMachineField } from '@/sync/store/hooks';

import { useCrewSoftwareProgress } from './crewRecipientChoices';
import { applyCrewSoftwareNeeds, projectCrewNeedReadiness, setCrewMcpNeed,
    type CrewMcpNeedSelection, type CrewSoftwareSelections } from './crewRecipientSetup';

const CHOICE_KEYS = ['crewRecipientChoicesV1'] as const;

export function useCrewRecipientSetup({ crewId, needs, scope, machineId, machineOnline }: Readonly<{
    crewId: string | null;
    needs: SetupNeedsV1;
    scope: ServerAccountScope | null;
    machineId: string | null;
    machineOnline: boolean | null;
}>) {
    const execution = useMountedActionExecution(scope);
    const binding = execution.binding;
    const accounts = useScopedConnectedAccounts(scope, needs.connectedAccounts.length > 0);
    const catalog = useMcpServerCatalogForServer(scope?.serverId, Boolean(crewId && needs.mcpServers.length), scope);
    const observation = useMachineField(machineId ?? '', 'daemonState', 'setup', {
        serverId: scope?.serverId, enabled: Boolean(scope && machineId && machineOnline === true && needs.software.length),
    });
    const [saved, setSaved] = React.useState<Readonly<{
        binding: typeof binding; crewId: string; choices?: CrewRecipientChoicesV1;
    }> | null>(null);
    const wantsChoices = needs.mcpServers.length > 0;
    const softwareChoices = useCrewSoftwareProgress(execution.ready ? scope : null, crewId, machineId);
    React.useEffect(() => {
        if (!binding || !crewId || !wantsChoices || !execution.ready) return;
        return subscribeScopedAccountSettings(binding, CHOICE_KEYS, settings => {
            if (!settings || !binding.isCurrent()) {
                setSaved(null);
                return;
            }
            setSaved({ binding, crewId, choices: readCrewRecipientChoicesForIdV1(settings.crewRecipientChoicesV1, crewId) });
        });
    }, [binding, crewId, execution.ready, wantsChoices]);
    const choicesLoaded = saved !== null && saved.binding === binding && saved.crewId === crewId && execution.ready;
    const choices = choicesLoaded ? saved.choices : undefined;
    const homeId = scope && resolvePortableServerIdentityForRoutingId(scope.serverId);
    const currentCatalog = catalog.status === 'ready' && !catalog.stale && catalog.authority === 'active' ? catalog.value : null;
    const softwareFacts = React.useMemo(() =>
        projectBotTemplateSoftwareFactsV1(needs.software, machineOnline === true ? observation ?? null : null),
    [needs.software, machineOnline, observation]);
    const readiness = React.useMemo(() => projectCrewNeedReadiness({
        needs, softwareFacts, choices,
        accountStatus: accounts.status === 'ready' ? accounts.accounts : 'unknown',
        mcpServerIds: choicesLoaded ? currentCatalog?.servers.map(server => server.id) ?? null : null,
    }), [accounts.accounts, accounts.status, choices, choicesLoaded, currentCatalog, needs, softwareFacts]);
    const target = () => {
        if (!scope || !crewId || !execution.isCurrent()) {
            throw createActionExecuteFailureError({ ok: false, errorCode: 'action_account_scope_changed', error: 'action_account_scope_changed' });
        }
        return { scope, crewId };
    };
    const setMcpNeed = useEventCallback((needKey: string, selection: CrewMcpNeedSelection) => setCrewMcpNeed({
        target: target(), needs: needs.mcpServers, needKey, selection, catalog, execution,
    }));
    const applySoftware = useEventCallback((selections: CrewSoftwareSelections) => {
        if (!homeId || !machineId) {
            throw createActionExecuteFailureError({ ok: false, errorCode: 'machine_unavailable', error: 'machine_unavailable' });
        }
        return applyCrewSoftwareNeeds({ target: target(), machine: { homeId, machineId },
            needs: needs.software, choices: selections, execution });
    });
    return { readiness, choices, softwareChoices,
        catalog, setMcpNeed, applySoftware, retryAccounts: accounts.retry, execution };
}
