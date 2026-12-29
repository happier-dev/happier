import type { WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowV1';
import { listWorkflowSuiteTestsV1 } from '@happier-dev/protocol/workflows/workflowStartPreparationV1';
import * as React from 'react';
import { View } from 'react-native';

import type { AgentInputExtraActionChip } from '@/components/sessions/agentInput/agentInputContracts';
import { AGENT_INPUT_CHIP_ICON_SIZE_PX, AGENT_INPUT_CHIP_ICON_STYLE, AGENT_INPUT_MENU_ICON_SIZE_PX } from '@/components/sessions/agentInput/definitions/agentInputChipIconMetrics';
import { AgentInputRailChip } from '@/components/sessions/agentInput/definitions/agentInputChipRowReach';
import { SEARCHABLE_CANDIDATE_THRESHOLD } from '@/components/ui/forms/dropdown/MultiSelectField';
import { Icon } from '@/components/ui/icons/Icon';
import type { SelectionListOption, SelectionListStep } from '@/components/ui/selectionList';
import { Text } from '@/components/ui/text/Text';
import { workflowBlockReferenceLabel } from '@/sync/domains/workflows/workflowBlockLabel';
import { t } from '@/text';

import { getWorkflowStartTestsChipPlacement } from '../workflowComposerControlPlacements';
import {
    listWorkflowTestOptions,
    readFailedWorkflowTests,
    toggleWorkflowTest,
    workflowTestOptionId,
    type WorkflowSuiteLastRun,
    type WorkflowTestChoice,
} from './workflowTestChoice';

export const WORKFLOW_START_TESTS_CHIP_KEY = 'workflow-start-tests';
const ALL = 'all';
const FAILED = 'failed';

/** "Checkout", and "Checkout (2)" for the second of two tests with one name. */
function nameTests(definition: WorkflowDefinitionV1, calledNames: Readonly<Record<string, string>>): ReadonlyMap<string, string> {
    const seen = new Map<string, number>();
    return new Map(listWorkflowSuiteTestsV1(definition).map((block) => {
        const name = workflowBlockReferenceLabel(block, calledNames[block.id]);
        const count = (seen.get(name) ?? 0) + 1;
        seen.set(name, count);
        return [block.id, count === 1 ? name : `${name} (${count})`];
    }));
}

/**
 * Which of a suite's tests this start runs: every one until the person asks for less. Its chip says how many, its list
 * holds "all", what failed last time, and the tests by name.
 */
export function createWorkflowTestChoiceChip(params: Readonly<{
    definition: WorkflowDefinitionV1;
    /** Names of the workflows whose steps carry none of their own. */
    calledNames: Readonly<Record<string, string>>;
    lastRun: WorkflowSuiteLastRun | null;
    choice: WorkflowTestChoice;
    onChange: (choice: WorkflowTestChoice) => void;
    /** A start that was already sent shows what it asked for. */
    locked: boolean;
    testID: string;
}>): AgentInputExtraActionChip {
    const { definition, choice, lastRun } = params;
    const names = nameTests(definition, params.calledNames);
    const total = names.size;
    const failed = readFailedWorkflowTests(definition, lastRun);
    const title = t('workflows.start.tests.title');
    const chosen = choice?.kind === 'exact' ? new Set(choice.tests.map(test => test.blockId)).size : failed.length;
    const label = choice === undefined ? t('workflows.start.tests.all', { count: total })
        : choice.kind === 'exact' && chosen === 0 ? t('workflows.start.tests.choose')
            // What an earlier press asked for keeps its words when this device no longer knows the count.
            : choice.kind !== 'exact' && chosen === 0 ? t('workflows.start.tests.failed')
                : t('workflows.start.tests.chosen', { chosen, total });
    const option = (id: string, name: string, onSelect: () => void, more?: Partial<SelectionListOption>): SelectionListOption =>
        ({ id, testID: `${params.testID}:${id}`, label: name, disabled: params.locked, onSelect, ...more } as SelectionListOption);
    const rootStep: SelectionListStep = {
        id: 'workflow-tests',
        ...(total > SEARCHABLE_CANDIDATE_THRESHOLD ? { inputPlaceholder: t('workflows.start.tests.search') } : {}),
        sections: [{
            kind: 'static', id: 'how-many',
            options: [
                option(ALL, t('workflows.start.tests.all', { count: total }), () => params.onChange(undefined)),
                ...(lastRun === null || failed.length === 0 ? [] : [option(FAILED, t('workflows.start.tests.failed'),
                    () => params.onChange({ kind: 'failed_in_run', runId: lastRun.runId }),
                    { subtitle: failed.map(blockId => names.get(blockId)!).join(', ') })]),
            ],
        }, {
            kind: 'static', id: 'tests', title: t('workflowSuites.tests'),
            options: listWorkflowTestOptions(definition, lastRun).map(({ id, test, rowIndex }) => {
                const name = names.get(test.blockId)!;
                const toggle = () => params.onChange(toggleWorkflowTest(choice, test));
                if (rowIndex === undefined) return option(id, name, toggle);
                const row = t('workflowSuites.row', { number: rowIndex + 1 });
                return option(id, row, toggle, { treeDepth: 1, searchText: name, accessibilityLabel: `${name}, ${row}` });
            }),
        }],
    };
    const selectedIds = new Set(choice === undefined ? [ALL] : choice.kind === 'exact' ? choice.tests.map(workflowTestOptionId) : [FAILED]);
    return {
        key: WORKFLOW_START_TESTS_CHIP_KEY,
        controlId: 'workflowInputs',
        placement: { ...getWorkflowStartTestsChipPlacement(), pending: true },
        stabilityKey: JSON.stringify([label, [...names], choice ?? null, lastRun, params.locked]),
        collapsedOptionsPopover: {
            presentation: 'list',
            title,
            label,
            icon: (tint) => <Icon name="list-checks" size={AGENT_INPUT_MENU_ICON_SIZE_PX} color={tint} />,
            rootStep,
            selection: { kind: 'multiple', selectedIds },
            // Each row changes the choice through its own press.
            onSelect: () => {},
        },
        render: (ctx) => (
            <AgentInputRailChip
                ref={ctx.chipAnchorRef}
                testID={params.testID}
                accessibilityRole="button"
                accessibilityLabel={`${title}: ${label}`}
                onPress={() => ctx.toggleCollapsedPopover?.(WORKFLOW_START_TESTS_CHIP_KEY)}
                style={ctx.chipStyle}
            >
                <View style={CHIP_ROW}>
                    <Icon name="list-checks" size={AGENT_INPUT_CHIP_ICON_SIZE_PX} color={ctx.iconColor} style={AGENT_INPUT_CHIP_ICON_STYLE} />
                    {ctx.showLabel ? <Text numberOfLines={1} style={ctx.textStyle}>{label}</Text> : null}
                </View>
            </AgentInputRailChip>
        ),
    };
}

const CHIP_ROW = { flexDirection: 'row', alignItems: 'center', gap: 6 } as const;
