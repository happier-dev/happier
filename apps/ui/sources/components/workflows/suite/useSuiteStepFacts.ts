import { parseWorkflowDefinitionRefV1 } from '@happier-dev/protocol/workflows/workflowDefinitionRefV1';
import type { WorkflowBlock } from '@happier-dev/protocol/workflows/workflowV1';
import * as React from 'react';

import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import type { WorkflowEditorDraft } from '@/sync/domains/workflows/workflowEditorDraft';
import { readSuiteStartingState, type SuiteStartingState } from '@/sync/domains/workflows/workflowSuiteStartingState';
import { t } from '@/text';

import { useWorkflowEditorSelector, type WorkflowEditorDraftStore } from '../editor/workflowEditorDraftStore';
import { useWorkflowDefinitionLibrary } from '../library/workflowLibraryReads';
import type { SuiteStartingStateSources } from './suiteStartingStateSources';
import { useSuiteRead } from './useSuiteRead';

const definitionIdOf = (block: WorkflowBlock): string | null => {
    const parsed = block.kind === 'workflow' ? parseWorkflowDefinitionRefV1(block.workflowRef) : null;
    return parsed?.kind === 'artifact' ? parsed.artifactId : null;
};
const readTestIds = (draft: WorkflowEditorDraft) => JSON.stringify(readSuiteStartingState(draft).moments.flatMap(({ block }) => definitionIdOf(block) ?? []));

/** How many steps the saved tests around the suite's own have, by the workflow; one that can't be read has no count. */
export function useSuiteTestStepCounts(draftStore: WorkflowEditorDraftStore, accountLifetime: ServerAccountScopeLifetime | null | undefined): ReadonlyMap<string, number> {
    const idsJson = useWorkflowEditorSelector(draftStore, readTestIds);
    const definitionIds = React.useMemo(() => JSON.parse(idsJson) as readonly string[], [idsJson]);
    const { definitions } = useWorkflowDefinitionLibrary({ enabled: definitionIds.length > 0, definitionIds, ...(accountLifetime === undefined ? {} : { accountLifetime }) });
    return React.useMemo(() => new Map(definitions.flatMap(definition => definition.stepCount == null ? [] : [[definition.definitionId, definition.stepCount] as const])), [definitions]);
}

const literalText = (block: WorkflowBlock, name: string): string | null => {
    const binding = block.kind === 'action' ? block.input[name] : undefined;
    return binding?.kind === 'literal' && typeof binding.value === 'string' ? binding.value : null;
};

/** What the steps are right now, by step: where a service that already runs answers, and how long a saved test is. `readyUrl`: the first such service's address. */
export function useSuiteStepFacts(state: SuiteStartingState, sources: SuiteStartingStateSources | null, testStepCounts: ReadonlyMap<string, number> | undefined): Readonly<{ facts: ReadonlyMap<string, string>; readyUrl: string | null }> {
    const machineId = sources?.machineId;
    const targetsJson = JSON.stringify([...new Set(state.moments.flatMap(({ block }) => block.kind === 'action' && block.actionId === 'localServices.launcher.start'
        && literalText(block, 'machineId') === machineId ? literalText(block, 'targetId') ?? [] : []))]);
    const readReadyUrl = sources?.readServiceReadyUrl;
    const read = React.useMemo(() => {
        const targetIds = JSON.parse(targetsJson) as readonly string[];
        return !readReadyUrl || targetIds.length === 0 ? null
            : async (signal: AbortSignal) => new Map(await Promise.all(targetIds.map(async id => [id, await readReadyUrl(id, signal)] as const)));
    }, [readReadyUrl, targetsJson]);
    const ready = useSuiteRead(read).value;
    const facts = React.useMemo(() => new Map(state.moments.flatMap(({ block }): (readonly [string, string])[] => {
        const steps = testStepCounts?.get(definitionIdOf(block) ?? '');
        if (steps) return [[block.id, t('workflows.examples.stepCount', { count: steps })]];
        const url = ready?.get(literalText(block, 'targetId') ?? '');
        return url && URL.canParse(url) ? [[block.id, t('workflowSuites.start.readyAt', { address: new URL(url).host })]] : [];
    })), [ready, state, testStepCounts]);
    const readyUrl = [...ready?.values() ?? []].find(url => url !== null && URL.canParse(url)) ?? null;
    return { facts, readyUrl };
}
