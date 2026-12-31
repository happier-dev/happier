import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import type { WorkflowAuthoredResultReference } from '@happier-dev/protocol/workflows/workflowReferenceV1';

import { SessionAuthoringFieldSelectTrigger } from '@/components/sessions/authoring/controls/SessionAuthoringFieldSelectTrigger';
import { Icon } from '@/components/ui/icons/Icon';
import { Item } from '@/components/ui/lists/Item';
import { ToolbarButton } from '@/components/ui/buttons/ToolbarButton';
import { FieldValueText } from '@/components/ui/forms/FieldValueText';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import { listWorkflowFinalOutputOptions } from '@/sync/domains/workflows/workflowAuthoring';
import type { WorkflowEditorDraft } from '@/sync/domains/workflows/workflowEditorDraft';
import { t } from '@/text';

import { formatWorkflowValueReference, workflowResultFieldText } from '../presentation/workflowValuePresentation';
import { WorkflowSentenceChip } from '../sentence/WorkflowSentenceChip';
import { WorkflowResultFieldPathInput, WorkflowValueReferenceToken } from './WorkflowStepDataEditor';

/**
 * What the workflow returns: the page-foot Result row's field select (round 1116), its menu listing the
 * producing steps, and a chosen step's field path beneath them.
 */
export function WorkflowFinalOutputEditor(props: Readonly<{
    draft: WorkflowEditorDraft;
    onChange: (value: WorkflowAuthoredResultReference | null) => void;
    /** Absent or true: chosen here; false: the choice is shown, not changed. */
    editable?: boolean;
    /**
     * `field` (default): the page-foot row's bordered field select. `chip`: the sentence's final clause
     * (round 1116c, "→ reports ⟨…⟩"); on a phone the menu is the "Reports" sheet.
     */
    presentation?: 'field' | 'chip' | 'settings';
    onOpenWorkflowSettings?: () => void;
    testIDPrefix: string;
}>): React.ReactElement {
    const [open, setOpen] = React.useState(false);
    const anchorRef = React.useRef<React.ComponentRef<typeof View> | null>(null);
    const options = React.useMemo(() => listWorkflowFinalOutputOptions(props.draft), [props.draft]);
    const selected = props.draft.finalOutput;
    const unavailable = selected !== undefined && !options.some(option => option.blockId === selected.producer.blockId);
    const selectedId = selected === undefined ? 'none' : `result:${selected.producer.blockId}`;
    if (props.editable === false && (props.presentation ?? 'field') === 'field') return (
        <View testID={`${props.testIDPrefix}-final-output-editor`}>
            {selected === undefined ? <FieldValueText>{t('workflows.finalOutput.none')}</FieldValueText>
                : <WorkflowValueReferenceToken draft={props.draft} reference={selected} numberOfLines={1} />}
        </View>
    );
    return (
        <View testID={`${props.testIDPrefix}-final-output-editor`}>
            <DropdownMenu
                testID={`${props.testIDPrefix}-final-output-select`}
                open={open}
                onOpenChange={setOpen}
                selectedId={selectedId}
                showCategoryTitles
                // The field select names the value, so the menu checks it among its rows: "Nothing ×", then the
                // step results as one group (lab round 1116c sent-v-result), in Steps and the Sentence clause alike.
                items={[
                    { id: 'none', title: t('workflows.finalOutput.none'), icon: <Icon name="x" />, checked: selectedId === 'none',
                        testID: `${props.testIDPrefix}-final-output-clear` },
                    ...options.map(option => ({ id: `result:${option.blockId}`, title: option.label, icon: <Icon name="check-circle" />,
                        category: t('workflows.input.stepResults'), checked: selectedId === `result:${option.blockId}`,
                        testID: `${props.testIDPrefix}-final-output-option-${option.blockId}` })),
                    ...(unavailable && selected ? [{ id: `result:${selected.producer.blockId}`, title: t('workflows.contentUnavailable'),
                        icon: <Icon name="check-circle" />, category: t('workflows.input.stepResults'), disabled: true }] : []),
                ]}
                // The menu is as wide as its rows (lab round 1116c sent-v-result), in Steps as in the Sentence clause,
                // never the page row's width (WF-ACCEPT-1118B item 4).
                matchTriggerWidth={false}
                {...(props.presentation === 'chip' ? {
                    popoverPhonePresentation: 'sheet' as const,
                    popoverAccessibilityLabel: t('workflows.sentence.reportsSheet'),
                } : {})}
                trigger={({ toggle }) => props.presentation === 'chip' ? (
                    <WorkflowSentenceChip
                        anchorRef={anchorRef}
                        kind={selected === undefined ? 'placeholder' : 'option'}
                        icon="check-circle"
                        title={t('workflows.finalOutput.reports')}
                        label={selected === undefined ? t('workflows.sentence.resultNone') : formatWorkflowValueReference(props.draft, selected)}
                        accessibilityHint={t('workflows.finalOutput.explain')}
                        hasPopup="menu"
                        open={open}
                        disabled={props.editable === false}
                        onPress={toggle}
                        testID={`${props.testIDPrefix}-final-output-trigger`}
                    />
                ) : props.presentation === 'settings' ? (
                    <View ref={anchorRef} collapsable={false}>
                        <Item
                            title={t('workflows.finalOutput.reportsAndDetails')}
                            detail={selected === undefined ? t('workflows.finalOutput.none') : formatWorkflowValueReference(props.draft, selected)}
                            accessibilityHint={t('workflows.finalOutput.explain')}
                            disabled={props.editable === false}
                            onPress={toggle}
                            testID={`${props.testIDPrefix}-final-output-trigger`}
                        />
                    </View>
                ) : (
                    <SessionAuthoringFieldSelectTrigger
                        anchorRef={anchorRef}
                        title={t('workflows.finalOutput.reports')}
                        label={selected === undefined ? t('workflows.finalOutput.none') : formatWorkflowValueReference(props.draft, selected)}
                        // The chosen result reads as the document's reference token, as the prompt and Message rows
                        // draw it (lab round 1116 page-proposed Result row; WF-ACCEPT-1119 item 9).
                        {...(selected === undefined ? {} : {
                            value: <WorkflowValueReferenceToken draft={props.draft} reference={selected} numberOfLines={1} />,
                        })}
                        accessibilityHint={t('workflows.finalOutput.explain')}
                        open={open}
                        disabled={props.editable === false}
                        onPress={toggle}
                        testID={`${props.testIDPrefix}-final-output-trigger`}
                    />
                )}
                onSelect={(id) => {
                    setOpen(false);
                    if (id === 'none') props.onChange(null);
                    else {
                        const option = options.find(option => `result:${option.blockId}` === id);
                        if (option === undefined) return;
                        props.onChange({
                            kind: 'result',
                            producer: { blockId: option.blockId, scope: option.scope },
                            path: selected?.producer.blockId === option.blockId ? selected.path : [],
                        });
                    }
                }}
                // The chosen result's field, on one line under the rows (lab round 1116c `svr-f`).
                footer={selected === undefined && props.onOpenWorkflowSettings === undefined ? null : (
                    <>
                        {selected === undefined ? null : (
                            <View style={styles.footer}>
                                <Text style={styles.footerLabel}>{workflowResultFieldText('field')}</Text>
                                <View style={styles.footerField}>
                                    <WorkflowResultFieldPathInput
                                        draft={props.draft}
                                        testID={`${props.testIDPrefix}-final-output-path`}
                                        reference={selected}
                                        onChange={props.onChange}
                                    />
                                </View>
                            </View>
                        )}
                        {props.onOpenWorkflowSettings === undefined ? null : (
                            <View style={styles.footer}>
                                <ToolbarButton
                                    label={t('workflows.run.stepIo.workflowSettings')}
                                    testID={`${props.testIDPrefix}-report-settings`}
                                    onPress={() => {
                                        setOpen(false);
                                        props.onOpenWorkflowSettings?.();
                                    }}
                                />
                            </View>
                        )}
                    </>
                )}
            />
        </View>
    );
}

const styles = StyleSheet.create((theme) => ({
    footer: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s8,
        paddingHorizontal: theme.space.s16,
        paddingTop: theme.space.s10,
        paddingBottom: theme.space.s8,
        borderTopWidth: StyleSheet.hairlineWidth,
        borderTopColor: theme.colors.border.default,
    },
    footerLabel: {
        ...Typography.variant('body'),
        color: theme.colors.text.secondary,
    },
    footerField: {
        flex: 1,
        minWidth: 0,
        flexDirection: 'row',
    },
}));
