import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import type { WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowV1';

import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';

import { workflowBlockGlyph } from '../presentation/workflowBlockKindGlyph';
import { formatWorkflowSummaryStepName } from '../presentation/workflowSummaryLine';
import { WorkflowSentenceChip, WorkflowSentenceUnit, WorkflowSentenceWord } from '../sentence/WorkflowSentenceChip';
import { projectWorkflowSentenceEndLines, projectWorkflowSentenceLines, type WorkflowSentencePart } from '../sentence/workflowSentenceLines';
import { workflowSentenceStyles } from '../sentence/workflowSentenceStyles';

const TEST_ID = 'workflow-preview-sentence';

/** The native preview's Sentence: the editor's chips and lines over the same projection as the browser page, to read only. */
export function WorkflowReadOnlySentence(props: Readonly<{
    definition: WorkflowDefinitionV1;
    selectedBlockId: string | null;
    onSelectBlock: (blockId: string) => void;
}>): React.ReactElement {
    const { definition, selectedBlockId, onSelectBlock } = props;
    const { lines, endsAt } = React.useMemo(() => {
        const steps = projectWorkflowSentenceLines(definition.blocks, definition);
        const ends = projectWorkflowSentenceEndLines(definition, definition).flatMap(section => section.lines);
        return { lines: [...steps, ...ends], endsAt: steps.length };
    }, [definition]);
    const renderPart = (part: WorkflowSentencePart) => {
        if (part.kind === 'word') return <WorkflowSentenceWord key={part.key}>{part.text}</WorkflowSentenceWord>;
        const condition = part.kind === 'condition';
        return <WorkflowSentenceUnit key={part.key} {...(part.word === null ? {} : { word: part.word })}>
            <WorkflowSentenceChip
                kind="step"
                icon={workflowBlockGlyph(part.block)}
                label={condition ? part.sentence : formatWorkflowSummaryStepName(part.block)}
                {...(condition ? { title: t('workflows.editor.unnamedIf') } : {})}
                wraps={condition}
                selected={selectedBlockId === part.block.id}
                onPress={() => onSelectBlock(part.block.id)}
                testID={`${TEST_ID}-step:${part.block.id}`}
            />
        </WorkflowSentenceUnit>;
    };
    return <View testID={TEST_ID} accessibilityRole="none" accessibilityLabel={t('workflows.sentence.a11y')} style={workflowSentenceStyles.sentence}>
        {lines.map((line, index) => <View key={index} style={[
            workflowSentenceStyles.line,
            line.depth === 0 ? null : workflowSentenceStyles.nested(line.depth),
            index === endsAt && index > 0 ? workflowSentenceStyles.endLead : null,
        ]}>{line.parts.map(renderPart)}</View>)}
        <Text variant="meta" style={styles.note}>{t('workflowPreview.sentenceFoot')}</Text>
    </View>;
}

const styles = StyleSheet.create((theme) => ({
    note: { marginTop: theme.space.s8, color: theme.colors.text.secondary },
}));
