import type { WorkflowBlock } from '@happier-dev/protocol/workflows/workflowV1';
import * as React from 'react';
import { View } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';

import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { workflowBlockCardName } from '@/sync/domains/workflows/workflowBlockLabel';
import type { WorkflowEditorDraft } from '@/sync/domains/workflows/workflowEditorDraft';
import { t } from '@/text';

import { useWorkflowEditorSelector, type WorkflowEditorDraftStore } from '../editor/workflowEditorDraftStore';
import { WORKFLOW_BLOCK_KIND_GLYPH } from '../presentation/workflowBlockKindGlyph';
import { listSuiteStartingSteps, type SuiteStartingStep } from './workflowSuitePage';

const readWholeDraft = (draft: WorkflowEditorDraft) => draft;

const WHEN = {
    before: 'workflowSuites.setup',
    after: 'workflowSuites.start.moment.afterAll',
    failed: 'workflows.map.whenRunFails',
    end: 'workflows.map.alwaysAtEnd',
} as const satisfies Record<Exclude<SuiteStartingStep['when'], WorkflowBlock>, string>;

/** Everything the suite does around its tests, as the steps it is made of. A row opens that step. */
export function WorkflowSuiteStartingSteps(props: Readonly<{
    draftStore: WorkflowEditorDraftStore;
    issues: ReadonlyMap<string, string>;
    onOpenStep: (blockId: string, anchorRef: React.RefObject<View | null>) => void;
    testIDPrefix: string;
}>): React.ReactElement {
    const { theme } = useUnistyles();
    const draft = useWorkflowEditorSelector(props.draftStore, readWholeDraft);
    const steps = React.useMemo(() => listSuiteStartingSteps(draft), [draft]);
    const anchorRef = React.useRef<View | null>(null);
    return (
        <View ref={anchorRef} collapsable={false}>
            <ItemGroup constrainToContentWidth={false} title={t('workflowSuites.page.startingState')}>
                {steps.length > 0 ? null : (
                    <Item testID={`${props.testIDPrefix}-as-it-is`} mode="info" title={t('workflowSuites.page.asItIs')}
                        titleStyle={{ color: theme.colors.text.secondary }} showChevron={false} />
                )}
                {steps.map(({ block, when }) => {
                    const issue = props.issues.get(block.id);
                    return (
                        <Item key={block.id} testID={`${props.testIDPrefix}-step-${block.id}`} title={workflowBlockCardName(block)} titleLines={2}
                            icon={<Icon name={WORKFLOW_BLOCK_KIND_GLYPH[block.kind]} size={ICON_SIZE.sm} color={theme.colors.text.tertiary} />}
                            // A step that belongs to one test says which.
                            subtitle={issue ?? (typeof when === 'string' ? t(WHEN[when]) : workflowBlockCardName(when))} subtitleLines={0}
                            subtitleStyle={issue === undefined ? undefined : { color: theme.colors.state.danger.textForeground }}
                            onPress={() => props.onOpenStep(block.id, anchorRef)} />
                    );
                })}
            </ItemGroup>
        </View>
    );
}
