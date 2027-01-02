import * as React from 'react';
import { ScrollView, View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import {
    findWorkflowBlock,
    setWorkflowStepTimeout,
    updateWorkflowBlock,
} from '@happier-dev/protocol/workflows/workflowDefinitionEditV1';
import { extractCodeModeToolReferences } from '@happier-dev/protocol/workflows/extractCodeModeToolReferences';
import type { WorkflowCodeLeafV1 } from '@happier-dev/protocol/workflows/workflowV1';

import { CodeEditor } from '@/components/ui/code/editor/CodeEditor';
import type { CodeEditorHandle } from '@/components/ui/code/editor/codeEditorTypes';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import type { WorkflowEditorDraft } from '@/sync/domains/workflows/workflowEditorDraft';
import { t } from '@/text';

import {
    type WorkflowEditorDraftStore,
    useWorkflowEditorSelector,
} from '../workflowEditorDraftStore';
import { workflowEditorStyles } from '../workflowEditorStyles';
import { WorkflowNumberField } from '../WorkflowNumberField';
import { RepositoryWorkflowSaveBuffers } from '../RepositoryWorkflowSaveBuffers';
import { WorkflowFieldPair, WorkflowKindCardLabelTrack } from '../WorkflowStepDataEditor';

const readDraft = (draft: WorkflowEditorDraft) => draft;

export type CodeStepDetectedToolsV1 = Readonly<{
    happierActions: readonly string[];
    mcpTools: readonly string[];
    all: readonly string[];
    hasDynamicCalls: boolean;
}>;

export function extractUiCodeStepToolReferences(code: string): CodeStepDetectedToolsV1 {
    const { happierActions, mcpTools, hasDynamicCalls } = extractCodeModeToolReferences(code);
    const qualifiedMcpTools = mcpTools.map((tool) => tool.qualified);
    return { happierActions, mcpTools: qualifiedMcpTools, all: [...happierActions, ...qualifiedMcpTools], hasDynamicCalls };
}

/**
 * The Step I/O overlay's centre tab for a Code step (PLAN-D1 U3): the script in the shared code editor, then where
 * it runs, how long it may run and which Happier and MCP calls it makes, as the Step tab's label/value rows. The
 * placement is stated plainly: it never claims the run is free, and a detected call grants nothing.
 */
export function WorkflowStepIoCodeTab(
    props: Readonly<{
        draftStore: WorkflowEditorDraftStore;
        blockId: string;
        onChange: (
            next: WorkflowEditorDraft,
            label?: string,
            committed?: boolean,
        ) => void;
        editable: boolean;
        placement?: 'machine' | 'sandbox';
        machineLabel?: string | null;
        testIDPrefix: string;
    }>,
): React.ReactElement | null {
    const { draftStore, blockId, onChange, editable, testIDPrefix } = props;
    const draft = useWorkflowEditorSelector(draftStore, readDraft);
    const block = findWorkflowBlock(draft, blockId);
    if (block === null || block.kind !== 'code') return null;

    return (
        <CodeTabBody
            draftStore={draftStore}
            block={block}
            onChange={onChange}
            editable={editable}
            placement={props.placement ?? 'machine'}
            machineLabel={props.machineLabel}
            testIDPrefix={testIDPrefix}
        />
    );
}

function CodeTabBody(
    props: Readonly<{
        draftStore: WorkflowEditorDraftStore;
        block: WorkflowCodeLeafV1;
        onChange: (
            next: WorkflowEditorDraft,
            label?: string,
            committed?: boolean,
        ) => void;
        editable: boolean;
        placement: 'machine' | 'sandbox';
        machineLabel?: string | null;
        testIDPrefix: string;
    }>,
): React.ReactElement {
    const { draftStore, block, onChange, editable, placement, machineLabel, testIDPrefix } = props;
    const buffers = React.useContext(RepositoryWorkflowSaveBuffers);
    const editor = React.useRef<CodeEditorHandle>(null);
    const flushCode = React.useCallback(async () => {
        await editor.current?.flushPendingChange();
    }, []);
    React.useLayoutEffect(() => () => {
        if (buffers?.code.current === flushCode) buffers.code.current = null;
    }, [buffers, flushCode]);
    const registerCode = React.useCallback(() => {
        if (buffers !== null) buffers.code.current = flushCode;
    }, [buffers, flushCode]);
    const detected = React.useMemo(
        () => extractUiCodeStepToolReferences(block.code),
        [block.code],
    );
    const hasUses = detected.all.length > 0 || detected.hasDynamicCalls;
    const stacked = React.useContext(WorkflowKindCardLabelTrack)?.stacked === true;
    const rowStyle = [workflowEditorStyles.actionFieldRow, stacked ? workflowEditorStyles.actionFieldRowStacked : null];

    const writeCode = React.useCallback(
        (update: (current: WorkflowCodeLeafV1) => WorkflowCodeLeafV1, label: string) => {
            onChange(
                updateWorkflowBlock(draftStore.get(), block.id, (current) =>
                    current.kind === 'code' ? update(current) : current,
                ),
                label,
                true,
            );
        },
        [block.id, draftStore, onChange],
    );

    return (
        <ScrollView
            style={styles.scroll}
            contentContainerStyle={styles.root}
            keyboardShouldPersistTaps="handled"
            testID={`${testIDPrefix}-code-tab`}
        >
            <View style={styles.codeSection}>
                <Text style={styles.sectionLabel}>{t('workflows.page.blocks.codeTitle')}</Text>
                <View style={styles.editor}>
                    <CodeEditor
                        {...(buffers === null ? {} : { ref: editor, onReady: registerCode })}
                        resetKey={block.id}
                        value={block.code}
                        language="javascript"
                        readOnly={!editable}
                        // The draft saves on its own, so a keystroke reaches it at once rather than after a pause
                        // that closing the step could cut short.
                        changeDebounceMs={0}
                        onChange={(nextCode) => {
                            if (nextCode === block.code) return;
                            writeCode((current) => ({ ...current, code: nextCode }), t('workflows.page.blocks.codeTitle'));
                        }}
                        testID={`${testIDPrefix}-code-editor`}
                    />
                </View>
                <Text style={workflowEditorStyles.actionFieldNote}>{t('workflows.run.stepIo.codeReceives')}</Text>
            </View>
            <View style={styles.fields}>
                <View style={rowStyle}>
                    <WorkflowFieldPair
                        label={t('workflows.triggers.editor.runsOn')}
                        trackKey="code-runs-on"
                        {...(placement === 'sandbox' ? {
                            note: <Text style={workflowEditorStyles.actionFieldNote}>{t('workflows.run.stepIo.codeSandboxNote')}</Text>,
                        } : {})}
                    >
                        <Text style={styles.value} testID={`${testIDPrefix}-code-placement`}>
                            {placement === 'sandbox'
                                ? t('workflows.run.stepIo.codeSandbox')
                                : machineLabel?.trim() || t('workflows.run.stepIo.codeMachine')}
                        </Text>
                    </WorkflowFieldPair>
                </View>
                <View style={rowStyle}>
                    <WorkflowFieldPair label={t('workflows.editor.timeoutTitle')} trackKey="code-timeout" labelAlign="control">
                        <WorkflowNumberField
                            presentation="track"
                            format="duration"
                            label={t('workflows.editor.timeoutTitle')}
                            value={block.timeoutMs}
                            editable={editable}
                            onChange={(timeoutMs) => onChange(
                                setWorkflowStepTimeout(draftStore.get(), block.id, timeoutMs),
                                t('workflows.editor.timeoutTitle'),
                                true,
                            )}
                            placeholder={t('workflows.run.stepIo.codeDefaultLimit')}
                            accessibilityHint={t('workflows.run.stepIo.codeLimitExplain')}
                            testID={`${testIDPrefix}-code-timeout`}
                        />
                    </WorkflowFieldPair>
                </View>
                <View style={rowStyle}>
                    <WorkflowFieldPair
                        label={t('workflows.run.stepIo.codeUses')}
                        trackKey="code-uses"
                        {...(!hasUses ? {} : {
                            note: <Text style={workflowEditorStyles.actionFieldNote}>{t('workflows.run.stepIo.codeUsesNote')}</Text>,
                        })}
                    >
                        {!hasUses ? (
                            <Text testID={`${testIDPrefix}-code-tools-empty`} style={styles.quietValue}>
                                {t('workflows.run.stepIo.codeUsesNone')}
                            </Text>
                        ) : (
                            <View testID={`${testIDPrefix}-code-tools-list`} style={styles.tools}>
                                {detected.all.map((toolName) => (
                                    <Text key={toolName} style={styles.tool}>{toolName}</Text>
                                ))}
                                {detected.hasDynamicCalls && (
                                    <Text style={styles.tool}>{t('workflows.run.stepIo.codeUsesDynamic')}</Text>
                                )}
                            </View>
                        )}
                    </WorkflowFieldPair>
                </View>
            </View>
        </ScrollView>
    );
}

const styles = StyleSheet.create((theme) => ({
    scroll: { flex: 1, minHeight: 0 },
    root: { flexGrow: 1, paddingBottom: theme.space.s24 },
    // The script takes the room the facts below it leave.
    codeSection: {
        flexGrow: 1,
        paddingHorizontal: theme.space.s16,
        paddingTop: theme.space.s16,
        gap: theme.space.s8,
    },
    sectionLabel: {
        ...Typography.variant('body', 'medium'),
        color: theme.colors.text.secondary,
    },
    editor: { flexGrow: 1, minHeight: 240 },
    fields: {
        paddingHorizontal: theme.space.s16,
        paddingTop: theme.space.s16,
        gap: theme.space.s16,
    },
    value: { ...Typography.variant('body'), color: theme.colors.text.primary },
    quietValue: { ...Typography.variant('body'), color: theme.colors.text.secondary },
    tools: { gap: theme.space.s2 },
    tool: { ...Typography.variant('body'), ...Typography.mono(), color: theme.colors.text.primary },
}));
