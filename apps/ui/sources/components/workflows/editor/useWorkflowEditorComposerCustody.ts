import * as React from 'react';
import { PluginJsonValueV2Schema } from '@happier-dev/protocol/plugins/contributions/jsonSchema';
import { MENTION_KIND_V1 } from '@happier-dev/protocol/runtime/input/mentionRefV1';
import { findWorkflowBlock, updateWorkflowBlock } from '@happier-dev/protocol/workflows/workflowDefinitionEditV1';
import type { WorkflowValueReference } from '@happier-dev/protocol/workflows/workflowReferenceV1';

import { readObservedDaemonMergedProjectionCacheEntry } from '@/agents/backendCatalog/loadDaemonMergedProjectionInputs';
import {
    useWorkflowAuthoringComposerCustody,
    type AuthoringComposerHostBinding,
    type AuthoringComposerSeed,
} from '@/components/sessions/authoring/authoringComposerCustody';
import type { AuthoringComposerScope } from '@/components/sessions/authoring/ScopedAuthoringComposer';
import { planComposerReferenceInsertion } from '@/components/sessions/composer/composerReferenceInsertion';
import { placePositionlessComposerReferences } from '@/components/sessions/composer/composerScopeAdapters';
import { useSessionMachineTarget } from '@/components/sessions/model/useSessionMachineTarget';
import { applyComposerPresentationTransaction, readComposerPresentationSnapshot } from '@/components/sessions/presentation/sessionComposerPresentationTargets';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { createPluginLocalizedTextResolver } from '@/sync/domains/plugins/ui/i18n';
import { usePreferredServerIdForSession } from '@/sync/runtime/orchestration/serverScopedRpc/usePreferredServerIdForSession';
import type { WorkflowEditorDraft } from '@/sync/domains/workflows/workflowEditorDraft';
import { t } from '@/text';

import type { WorkflowDocumentStepSlots } from './workflowDocumentPresentation';
import { bindWorkflowValueToken } from './workflowPromptSuggestions';

/** Draft and focus callbacks belong to the page, never to a row that may become a summary. */
export function useWorkflowEditorComposerCustody(input: Readonly<{
    /** The draft as it is now; custody reads it when a document is read or changed, not per render. */
    readDraft: () => WorkflowEditorDraft;
    draftId: string;
    blockIds: readonly string[];
    scope: AuthoringComposerScope;
    seeds?: readonly AuthoringComposerSeed[];
    editable: boolean;
    /** The fields of a step that still change while the document around it only reads. */
    openFields?: (blockId: string) => WorkflowDocumentStepSlots['openFields'];
    /** This person's own new step in such a document, which is theirs to write. */
    ownNew?: (blockId: string) => WorkflowDocumentStepSlots['ownNew'];
    onChange: (next: WorkflowEditorDraft, label?: string, committed?: boolean) => void;
    onSelect: (blockId: string) => void;
    focusPrompt: (blockId: string) => void;
}>) {
    const sessionId = input.scope.kind === 'session' ? input.scope.sessionId : null;
    const preferredServerId = usePreferredServerIdForSession(
        { serverId: input.scope.serverId, sessionId: sessionId ?? '' }, sessionId !== null,
    );
    const sessionMachine = useSessionMachineTarget(sessionId, preferredServerId);
    const machineId = input.scope.kind === 'machine' ? input.scope.machineId : sessionMachine?.machineId ?? null;
    const serverId = input.scope.kind === 'machine' ? input.scope.serverId : preferredServerId;
    const presented = useLayoutPresentationActive();
    const latest = React.useRef({ ...input, machineId, serverId, presented });
    latest.current = { ...input, machineId, serverId, presented };
    // The synchronous composer publication carries the typed input with its token in one draft edit.
    const inserting = React.useRef<{ blockId: string; input: WorkflowValueReference[] } | null>(null);
    const host = React.useMemo<AuthoringComposerHostBinding>(() => ({
        editable: blockId => latest.current.editable || latest.current.ownNew?.(blockId) !== undefined || latest.current.openFields?.(blockId)?.has('instructions') === true,
        presented: () => latest.current.presented,
        readDocument: blockId => {
            const block = findWorkflowBlock(latest.current.readDraft(), blockId);
            return block?.kind === 'step' || block?.kind === 'wait' ? block.document : null;
        },
        onDocumentChange: (blockId, document) => {
            const current = latest.current;
            const insertion = inserting.current?.blockId === blockId ? inserting.current : null;
            current.onChange(updateWorkflowBlock(current.readDraft(), blockId, block =>
                block.kind === 'step' || block.kind === 'wait' ? { ...block, document: {
                    text: document.text, references: [...document.references],
                    attachments: document.attachments.map(attachment => ({ ...attachment,
                        value: PluginJsonValueV2Schema.parse(attachment.value),
                    })),
                }, ...(block.kind === 'step' && insertion ? { input: insertion.input } : {}) } : block,
            ), t('workflows.editor.history.document'), insertion !== null);
        },
        focusDocument: blockId => {
            latest.current.onSelect(blockId);
            latest.current.focusPrompt(blockId);
        },
        readAttachmentComposition: accountLifetime => {
            const { machineId, serverId } = latest.current;
            const entry = readObservedDaemonMergedProjectionCacheEntry({ machineId, serverId, accountLifetime,
                sections: ['familiesById.composerAttachments'],
            });
            if (entry?.kind !== 'ready') return null;
            const projection = entry.inputs.pluginUiProjection;
            return { composerAttachmentsById: projection.composerAttachmentsById,
                localize: createPluginLocalizedTextResolver({ projection }),
            };
        },
    }), []);
    const custody = useWorkflowAuthoringComposerCustody({ draftId: input.draftId, blockIds: input.blockIds,
        ...(input.seeds === undefined ? {} : { seeds: input.seeds }), host,
    });
    const insertPromptValue = React.useCallback((blockId: string, value: WorkflowValueReference, label: string) => {
        const current = latest.current;
        const draft = current.readDraft();
        const step = findWorkflowBlock(draft, blockId);
        if (!(current.editable || current.ownNew?.(blockId) !== undefined) || step?.kind !== 'step') return;
        const entry = custody.entryFor(blockId);
        const snapshot = readComposerPresentationSnapshot(entry.ref);
        if (snapshot === null && entry.readDocument() !== null) return;
        const binding = bindWorkflowValueToken(step.input, value, label);
        const operations = planComposerReferenceInsertion({
            snapshot: snapshot ?? {
                text: step.document.text,
                references: placePositionlessComposerReferences(step.document),
            },
            at: { kind: 'caret' },
            reference: { kind: MENTION_KIND_V1.workflowInput, ref: binding.ref, label },
        });
        const references = binding.added ? [...step.input, value] : step.input;
        if (snapshot === null) {
            // An unopened prompt has no live ranges or staged bytes, so edit its portable form.
            const { start: _start, end: _end, ...mention } = operations[1].reference;
            current.onChange(updateWorkflowBlock(draft, blockId, block => block.kind === 'step' ? {
                ...block,
                input: references,
                document: { ...block.document, text: block.document.text + operations[0].text, references: [...block.document.references, mention] },
            } : block), t('workflows.editor.history.document'), true);
            return;
        }
        inserting.current = { blockId, input: references };
        try {
            const result = applyComposerPresentationTransaction({ ref: entry.ref, transaction: { expectedRevision: snapshot.revision, operations } });
            if (result.status === 'applied') {
                const edit = operations[0];
                const cursor = (edit.kind === 'text.insert' ? edit.position.offset : edit.range.start) + edit.text.length;
                entry.writeSelection({ start: cursor, end: cursor });
            }
        } finally {
            inserting.current = null;
        }
    }, [custody]);
    return React.useMemo(() => ({ ...custody, insertPromptValue }), [custody, insertPromptValue]);
}
