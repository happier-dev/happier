import type { SessionDirectoryIntentV1 } from '@happier-dev/protocol/sessions/creation/sessionDirectoryIntentV1';
import { selectsHomeCloudSession } from '@/components/sessions/authoring/draft/sessionAuthoringDraftAdapters';
import type { SessionAuthoringDraft } from '@/components/sessions/authoring/draft/sessionAuthoringDraft';
import { canCreateNewSession } from '@/components/sessions/new/modules/canCreateNewSession';
import {
    resolveEffectiveAutomationDraft,
    shouldShowAutomationActionChips,
} from '@/components/sessions/new/modules/automationFeatureGate';
import type { MachineSpawnReadiness } from '@/sync/domains/machines/identity/resolveMachineSpawnReadiness';
import type { NewSessionAutomationDraft } from '@/sync/domains/automations/automationDraft';
import type { Machine } from '@/sync/domains/state/storageTypes';
import type { MachineReachabilityScope } from '@/sync/domains/machines/reachability/machineReachability';
import type { ManagedMachineSelectionDraft } from '@/sync/domains/state/newSessionManagedMachineDraft';

import type { NewSessionAuthoringContext } from './sessionAuthoringContext';

export function buildNewSessionAuthoringContext(params: Readonly<{
    automationDraft: NewSessionAutomationDraft;
    automationFeatureEnabled: boolean;
    selectedMachineId: string | null;
    managedMachineSelection?: ManagedMachineSelectionDraft | null;
    selectedMachine: Machine | null;
    scope?: MachineReachabilityScope | null;
    hostBoundMachineId?: string | null;
    selectedMachineSpawnReadiness?: MachineSpawnReadiness | null;
    selectedPath: string;
    directoryKind?: SessionDirectoryIntentV1['kind'];
    buildDraft: (effectiveAutomationDraft: NewSessionAutomationDraft) => SessionAuthoringDraft;
}>): NewSessionAuthoringContext {
    const effectiveAutomationDraft = resolveEffectiveAutomationDraft({
        draft: params.automationDraft,
        automationsEnabled: params.automationFeatureEnabled,
    });

    const draft = params.buildDraft(effectiveAutomationDraft);

    return {
        kind: 'newSession',
        draft,
        effectiveAutomationDraft,
        showAutomationActionChips: shouldShowAutomationActionChips({
            automationsEnabled: params.automationFeatureEnabled,
        }),
        // Submit always launches: creating an Automation is the shared
        // wrapper's journey, and a hydrated pre-change Automation draft is
        // handed there.
        canSubmit: selectsHomeCloudSession({ ...params, draft }) || canCreateNewSession({
            managedMachineSelection: params.managedMachineSelection,
            selectedMachineId: params.selectedMachineId,
            selectedMachine: params.selectedMachine,
            scope: params.scope,
            hostBoundMachineId: params.hostBoundMachineId,
            selectedPath: params.selectedPath,
            directoryKind: params.directoryKind,
            spawnReadiness: params.selectedMachineSpawnReadiness,
            executionTarget: draft.executionTarget,
        }),
    };
}
