import * as React from 'react';
import { View } from 'react-native';

import { PluginJsonValueV2Schema } from '@happier-dev/protocol/plugins/contributions/jsonSchema';
import type { WorkflowWaitLeafV1 } from '@happier-dev/protocol/workflows/workflowLeafV1';

import {
    ScopedAuthoringComposer,
    type ScopedAuthoringComposerHandle,
    type AuthoringComposerScope,
    type ScopedAuthoringDocument,
} from '@/components/sessions/authoring/ScopedAuthoringComposer';
import type { WorkflowAuthoringComposerCustody } from '@/components/sessions/authoring/authoringComposerCustody';
import { Text } from '@/components/ui/text/Text';
import { formatWorkflowWaitRule } from '@/sync/domains/workflows/workflowWaitDate';
import { t } from '@/text';
import { resolveWorkflowUnnamedHeading, workflowBlockReferenceLabel } from '@/sync/domains/workflows/workflowBlockLabel';

import type { WorkflowBlockAction } from './WorkflowBlockActionsMenu';
import { WorkflowBlockHeading, type WorkflowBlockNameEditor } from './WorkflowBlockHeading';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { workflowBlockGlyph } from '@/components/workflows/presentation/workflowBlockKindGlyph';
import { WorkflowStepOptionsMore } from './WorkflowStepOptionsChip';
import type { WorkflowDocumentStepSlots } from './workflowDocumentPresentation';
import { WorkflowStepIoPromptBox } from './stepIo/WorkflowStepIoPromptBox';
import { workflowEditorStyles } from './workflowEditorStyles';

/**
 * A Wait for you step (U4, 04 §4.3): what the person should do, in the same
 * authoring-only composer every step uses (no submit), and "This lane waits
 * until you continue." Its own node at run time is 05's; the result fields the
 * person supplies are the result editor's (U-13).
 */
type WorkflowWaitBlockEditorProps = Readonly<{
    block: WorkflowWaitLeafV1;
    ordinal: number;
    /** The block's visible number (`workflowBlockOrdinalV1`); `null` for a container. */
    visibleOrdinal?: string | null;
    /** Whether this step is the selected block: its ordinal fills. */
    selected?: boolean;
    nameEditor?: WorkflowBlockNameEditor;
    total: number;
    actions: readonly WorkflowBlockAction[];
    composerScope: AuthoringComposerScope;
    composerCustody: WorkflowAuthoringComposerCustody;
    onSelect: () => void;
    onChangeBlock: (next: WorkflowWaitLeafV1) => void;
    editable?: boolean;
    /** Whether this Wait sits in a lane; at the workflow's root it pauses the workflow (DESIGN-6 P3). */
    inLane?: boolean;
    /** Registers the block's prompt as its focus target (Add, opening its summary, the first issue). */
    focusRegistration?: (focus: (() => void) | null) => void;
    /** The first issue on this step, once the page reveals issues; named in its own words (P3). */
    issue?: string | null;
    slots?: WorkflowDocumentStepSlots | null;
    /** `false` on the Step page, whose head already names and numbers the block: only what it does is written here. */
    heading?: false;
    /** Opens this block's Step options, anchored beside its options control; absent when read-only. */
    onOpenOptions?: (anchorRef: React.RefObject<View | null>) => void;
    /**
     * Whether this prompt is the one being edited. `false` shows its static picture; activating it
     * asks the host through `onRequestEdit`.
     */
    editing?: boolean;
    onRequestEdit?: () => void;
    testIDPrefix: string;
}>;

export const WorkflowWaitBlockEditor = React.memo(function WorkflowWaitBlockEditor(props: WorkflowWaitBlockEditorProps): React.ReactElement {
    const { block, testIDPrefix } = props;
    const editable = props.editable !== false;
    const custody = props.composerCustody.entryFor(block.id);
    const latestRef = React.useRef(props);
    latestRef.current = props;
    const composerRef = React.useRef<ScopedAuthoringComposerHandle>(null);
    const { focusRegistration } = props;
    React.useEffect(() => {
        if (focusRegistration === undefined) return undefined;
        focusRegistration(() => composerRef.current?.focus());
        return () => focusRegistration(null);
    }, [focusRegistration]);
    const handleChangeDocument = React.useCallback((document: ScopedAuthoringDocument) => {
        const current = latestRef.current;
        current.onChangeBlock({
            ...current.block,
            document: {
                text: document.text,
                references: [...document.references],
                attachments: document.attachments.map((attachment) => ({
                    ...attachment,
                    value: PluginJsonValueV2Schema.parse(attachment.value),
                })),
            },
        });
    }, []);
    const handleFocus = React.useCallback(() => latestRef.current.onSelect(), []);
    const handleRequestEdit = React.useCallback(() => latestRef.current.onRequestEdit?.(), []);
    const displayName = workflowBlockReferenceLabel(block);
    const rowPrefix = `${testIDPrefix}-wait-${block.id}`;
    // Its options open from "…" at the end of its caption line, as every step's do (round 1116b).
    const hasOptions = editable && props.onOpenOptions !== undefined;
    const openOptions = React.useCallback((anchorRef: React.RefObject<View | null>) => latestRef.current.onOpenOptions?.(anchorRef), []);

    const composer = (
        <ScopedAuthoringComposer
            ref={composerRef}
            inputAccessibilityLabel={displayName}
            // The Step page's prompt box is the edge there, as it is for an Agent step.
            {...(props.heading === false ? { panelPresentation: 'embedded' as const } : {})}
            hostActionBarLayout="wrap"
            custody={custody}
            scope={props.composerScope}
            document={block.document}
            onChangeDocument={editable ? handleChangeDocument : undefined}
            attachmentsEnabled
            placeholder={t(block.dateOnly === true ? 'workflows.page.blocks.waitDatePlaceholder' : 'workflows.page.blocks.waitPlaceholder')}
            editable={editable}
            // A workflow step's prompt is written, not spoken to: dictation without the Voice
            // planet, as every step composer (07 S-o).
            voiceAffordance="dictation"
            onFocus={handleFocus}
            editing={props.editing !== false}
            {...(props.onRequestEdit === undefined ? {} : { onRequestEdit: handleRequestEdit })}
        />
    );

    return (
        <View testID={rowPrefix} style={workflowEditorStyles.blockBody}>
            {props.heading === false ? null : <WorkflowBlockHeading
                nameEditor={props.nameEditor}
                kindMark={<Icon name={workflowBlockGlyph(block)} size={ICON_SIZE.sm} />}
                ordinal={props.ordinal}
                selected={props.selected}
                unnamed={resolveWorkflowUnnamedHeading(block)}
                visibleOrdinal={props.visibleOrdinal ?? null}
                displayName={displayName}
                accessibilityLabel={t('workflows.a11y.stepContext', { block: displayName, position: props.ordinal, total: props.total })}
                issue={props.issue ?? null}
                actions={editable ? props.actions : []}
                accessory={props.slots?.state}
                onSelect={props.onSelect}
                testID={`${rowPrefix}-label`}
                actionsTestID={`${rowPrefix}-actions`}
            />}
            {props.slots?.occurrenceSelector ?? null}
            {props.heading === false ? <WorkflowStepIoPromptBox testID={`${rowPrefix}-prompt`}>{composer}</WorkflowStepIoPromptBox>
                : <View testID={`${rowPrefix}-prompt`} style={workflowEditorStyles.promptFrame}>{composer}</View>}
            {props.slots?.reviewedCard ?? null}
            <View style={workflowEditorStyles.metaRow}>
                {props.slots?.settled === true ? null
                    : <Text style={workflowEditorStyles.metaText}>{formatWorkflowWaitRule(block) ?? t(props.inLane === true ? 'workflows.page.blocks.waitSub' : 'workflows.page.blocks.waitSubRoot')}</Text>}
                {props.slots?.footer ?? null}
                {hasOptions ? <WorkflowStepOptionsMore onOpen={openOptions} blockLabel={displayName} testID={`${rowPrefix}-options`} /> : null}
            </View>
            {props.issue === undefined || props.issue === null ? null
                : <Text testID={`${rowPrefix}-issue`} style={workflowEditorStyles.issueText}>{props.issue}</Text>}
        </View>
    );
});
