import type * as React from 'react';
import type { WorkflowRunEditableStepFieldV1 } from '@happier-dev/protocol/workflows/actionsV1';
import type { WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowV1';
import type { WorkflowBlockListRef } from '@happier-dev/protocol/workflows/workflowDefinitionEditV1';
import type { EntityDragScopeV1 } from '@happier-dev/protocol/plugins/ui';
import type { WorkflowEditorDraft } from '@/sync/domains/workflows/workflowEditorDraft';
import type { WorkflowRunStepEngine } from '@/sync/domains/workflows/workflowRunStepEdits';
import type { ScopedAuthoringComposerProps } from '@/components/sessions/authoring/ScopedAuthoringComposer';

import type { WorkflowBlockAction } from './WorkflowBlockActionsMenu';
import type { WorkflowAddBlockOffers } from './WorkflowAddBlockMenu';

/**
 * The workflow document's presentation contract (04 §4.11): one document
 * component renders both editing and reading. A reader (05's Steps tab, a
 * built-in or View-access workflow) passes `editable: false` and, per step,
 * exactly these slots; each has a fixed place in the block anatomy, so a state
 * arriving never moves the blocks around it. The editor itself reads no run
 * state.
 */
export type WorkflowDocumentStepSlots = Readonly<{
    /** What a running Run still takes for this step while the document around it only reads. */
    openFields?: ReadonlySet<WorkflowRunEditableStepFieldV1>;
    /**
     * This person's own new step, which nobody else has yet, in a document that otherwise only reads. `whole`: it is
     * written here like any step; `openFields`: its name and what `openFields` names.
     */
    ownNew?: 'whole' | 'openFields';
    /** The only engines a second person may pick for it; absent opens the ordinary picker. */
    openEngines?: readonly WorkflowRunStepEngine[];
    /** What may still be done with the step as a whole while the document only reads: its own overflow menu holds these. */
    actions?: readonly WorkflowBlockAction[];
    /** The step is taken out: it keeps its place and number as one struck line, and `actions` stand beside it. */
    leftOut?: boolean;
    /** Accepted nested content for a Run; null means it is unavailable, never a live catalog read. */
    nestedDefinition?: WorkflowDefinitionV1 | null;
    /** The state word with its tone, in the block heading line. */
    state?: React.ReactNode;
    /** The step stands in another place than before, and `state` says so; the map shows it as the List does. */
    moved?: boolean;
    /** What a phone's step card says under the step instead of `state`, where a sentence would squeeze the step's name. */
    cardFoot?: React.ReactNode;
    /** The step's Run has settled: hints about what the step will do no longer apply. */
    settled?: boolean;
    /** A repeated body's occurrence selector, in the container heading line. */
    occurrenceSelector?: React.ReactNode;
    /** The effective role/engine chip, only where it differs from the authored one. */
    engineChip?: React.ReactNode;
    /** Frozen engine facts for a reading host; no authoring choices or mutable defaults. */
    enginePresentation?: Pick<NonNullable<ScopedAuthoringComposerProps['agentInputContext']>,
        'agentType' | 'agentLabel' | 'engineLabel' | 'modelMode' | 'permissionMode'>;
    /** The reviewed-state card after a decision, under the composer. */
    reviewedCard?: React.ReactNode;
    /** The step's own-work link, in the footer row. */
    footer?: React.ReactNode;
}>;

export type WorkflowDocumentPresentation = Readonly<{
    /** `false`: no Add row, inserters, block menus, moves or Step options writes. */
    editable: boolean;
    /** One line above the first block (the frozen-version or read-only sentence). */
    note?: React.ReactNode;
    /** What a step's Output says on a page that doesn't read what the step returned, instead of offering a test of it. */
    outputNote?: string;
    step?: (blockId: string) => WorkflowDocumentStepSlots | null;
    /** New steps that a document which otherwise only reads still takes: which kinds, and where (the place in the list). */
    add?: Readonly<{
        offers: WorkflowAddBlockOffers;
        takes: (list: WorkflowBlockListRef, index: number) => boolean;
    }>;
    /** Steps that a document which otherwise only reads still lets go to another place, through the editor's own moves. */
    move?: Readonly<{
        dragScope: EntityDragScopeV1;
        /** Whether the step may go anywhere at all. */
        offers: (blockId: string) => boolean;
        /** Whether it may stand where `after`, the document with it moved, has it. */
        takes: (after: WorkflowEditorDraft, blockId: string) => boolean;
    }>;
}>;
