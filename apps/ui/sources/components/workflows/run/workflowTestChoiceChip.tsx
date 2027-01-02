import type { WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowV1';
import * as React from 'react';
import { View } from 'react-native';

import type { AgentInputExtraActionChip } from '@/components/sessions/agentInput/agentInputContracts';
import { AGENT_INPUT_CHIP_ICON_SIZE_PX, AGENT_INPUT_CHIP_ICON_STYLE, AGENT_INPUT_MENU_ICON_SIZE_PX } from '@/components/sessions/agentInput/definitions/agentInputChipIconMetrics';
import { AgentInputRailChip } from '@/components/sessions/agentInput/definitions/agentInputChipRowReach';
import { SEARCHABLE_CANDIDATE_THRESHOLD } from '@/components/ui/forms/dropdown/MultiSelectField';
import { Icon } from '@/components/ui/icons/Icon';
import type { SelectionListOption, SelectionListStep } from '@/components/ui/selectionList';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';

import { getWorkflowStartTestsChipPlacement } from '../workflowComposerControlPlacements';
import {
    listWorkflowTestOptions,
    nameWorkflowTests,
    readFailedWorkflowTests,
    toggleWorkflowTest,
    workflowTestOptionId,
    type WorkflowSuiteLastRun,
    type WorkflowTestChoice,
} from './workflowTestChoice';

export const WORKFLOW_START_TESTS_CHIP_KEY = 'workflow-start-tests';
const ALL = 'all';
const FAILED = 'failed';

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
    const names = nameWorkflowTests(definition, params.calledNames);
    const total = names.size;
    const failedTests = readFailedWorkflowTests(definition, lastRun);
    const failed = [...new Set(failedTests.map(test => test.blockId))];
    const title = t('workflows.start.tests.title');
    const chosen = choice?.kind === 'exact' ? new Set(choice.tests.map(test => test.blockId)).size : failed.length;
    const testOptions = listWorkflowTestOptions(definition, lastRun);
    // One test is called by its name; what there is to choose are its sizes or rows.
    const only = total === 1 ? [...names.values()][0]! : undefined;
    const all = only ?? t('workflows.start.tests.all', { count: total });
    const rowName = ({ rowIndex, rowLabel }: typeof testOptions[number]) => rowLabel ?? t('workflowSuites.row', { number: rowIndex! + 1 });
    const chosenIds = new Set(choice?.kind === 'exact' ? choice.tests.map(workflowTestOptionId) : []);
    const failedIds = new Set(failedTests.map(workflowTestOptionId));
    const matchesFailed = failedIds.size > 0 && chosenIds.size === failedIds.size && [...failedIds].every(id => chosenIds.has(id));
    const choseFailed = (choice !== undefined && choice.kind !== 'exact') || matchesFailed;
    const label = choice === undefined ? all
        : choice.kind === 'exact' && chosen === 0 ? t('workflows.start.tests.choose')
            // What an earlier press asked for keeps its words when this device no longer knows the count.
            : choseFailed && (chosen === 0 || only !== undefined) ? t('workflows.start.tests.failed')
                : only !== undefined ? testOptions.filter(({ id, rowIndex }) => rowIndex !== undefined && chosenIds.has(id)).map(rowName).join(', ') || only
                : t('workflows.start.tests.chosen', { chosen, total });
    const option = (id: string, name: string, onSelect: () => void, more?: Partial<SelectionListOption>): SelectionListOption =>
        ({ id, testID: `${params.testID}:${id}`, label: name, disabled: params.locked, onSelect, ...more } as SelectionListOption);
    const rootStep: SelectionListStep = {
        id: 'workflow-tests',
        ...(total > SEARCHABLE_CANDIDATE_THRESHOLD ? { inputPlaceholder: t('workflows.start.tests.search') } : {}),
        sections: [{
            kind: 'static', id: 'how-many',
            options: [
                option(ALL, all, () => params.onChange(undefined)),
                ...(failedTests.length === 0 ? [] : [option(FAILED, t('workflows.start.tests.failed'),
                    () => params.onChange({ kind: 'exact', tests: failedTests }),
                    only !== undefined ? undefined : { subtitle: failed.map(blockId => names.get(blockId)!).join(', ') })]),
            ],
        }, {
            kind: 'static', id: 'tests', ...(only === undefined ? { title: t('workflowSuites.tests') } : {}),
            options: testOptions.filter(({ rowIndex }) => only === undefined || rowIndex !== undefined).map((testOption) => {
                const { id, test, rowIndex } = testOption;
                const name = names.get(test.blockId)!;
                const toggle = () => params.onChange(toggleWorkflowTest(choice, test));
                if (rowIndex === undefined) return option(id, name, toggle);
                const row = rowName(testOption);
                return option(id, row, toggle, { ...(only === undefined ? { treeDepth: 1 } : {}), searchText: name, accessibilityLabel: `${name}, ${row}` });
            }),
        }],
    };
    const selectedIds = new Set(choice === undefined ? [ALL] : [...chosenIds]);
    if (choseFailed) selectedIds.add(FAILED);
    return {
        key: WORKFLOW_START_TESTS_CHIP_KEY,
        controlId: 'workflowInputs',
        placement: { ...getWorkflowStartTestsChipPlacement(), pending: true },
        stabilityKey: JSON.stringify([label, [...names], testOptions.map(({ rowLabel }) => rowLabel), choice ?? null, lastRun, params.locked]),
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
