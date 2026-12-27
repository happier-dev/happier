import {
    buildComposerReferenceMentionPayloadV1,
    readComposerReferenceMentionV1} from '@happier-dev/protocol/runtime/input/composerReferenceProviderV1';
import {
    PluginProjectionV2Schema,
    type PluginProjectedComposerAttachmentEntryV1,
} from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import {
    readHappierStructuredInputV1FromMeta} from '@happier-dev/protocol/runtime/input/structuredInputV1';
import {
    type ComposerAttachmentDraftV1} from '@happier-dev/protocol/runtime/input/composerAttachmentV1';
import {
    type ComposerSnapshotV1} from '@happier-dev/protocol/plugins/ui/composer';
import {
    type ComposerStagedMediaContentV1} from '@happier-dev/protocol/runtime/input/composerContentV1';
import { describe, expect, it, vi } from 'vitest';
import * as jsonSchemaValidation from '@happier-dev/protocol/plugins/actions/json-schema-validation';

import { buildStructuredInputMetaOverrides } from '@/components/sessions/agentInput/structuredInputMentions';
import type { ComposerStructuredInputMention } from '@/sync/domains/input/draftValues/sessionDraftValueTypes';

import {
    composerAttachmentDraftToView,
    composerAttachmentViewToDraft,
    buildComposerSnapshotStructuredInputMetaOverrides,
    composerReferencesFromStructuredMentions,
    composerStructuredMentionsFromReferences,
    summarizeComposerAttachmentDraftAvailability,
} from './composerScopeAdapters';
import { normalizePluginUiProjection } from '@/sync/domains/plugins/ui/projection';

type ComposerMentionRef = ComposerSnapshotV1['references'][number];

const issueAttachmentCatalogEntry = {
    id: 'acme.issues/issue',
    pluginId: 'acme.issues',
    identity: { pluginId: 'acme.issues', localId: 'issue' },
    occurrenceId: 'issues-generation-1',
    definition: {
        id: 'issue',
        title: 'Issue',
        icon: 'file',
        cardinality: 'many',
        valueSchema: {
            type: 'object',
            required: ['issueId'],
            properties: {
                issueId: { type: 'integer' },
            },
            additionalProperties: false,
        },
    },
} satisfies PluginProjectedComposerAttachmentEntryV1;

function composerAttachmentProjection(
    entry: PluginProjectedComposerAttachmentEntryV1,
    generation: number,
) {
    return PluginProjectionV2Schema.parse({
        v: 2,
        generation,
        installedPackagesById: {},
        agentsById: {},
        actionsById: {},
        resourcesById: {},
        settingsById: {},
        familiesById: {
            composerAttachments: {
                family: 'composerAttachments',
                entriesById: { [entry.id]: entry },
            },
        },
        diagnostics: [],
    });
}

function composerAttachmentCatalog(
    entry: PluginProjectedComposerAttachmentEntryV1,
    generation = 1,
) {
    return {
        entriesById: normalizePluginUiProjection(
            composerAttachmentProjection(entry, generation),
        ).composerAttachmentsById,
    };
}

describe('composer scope adapters', () => {
    it('keeps attachment chip ranges in the document without transmitting them as mentions', () => {
        const tokenText = '[Image](happier-ref:attachment:upload-1)';
        const mention = { kind: 'happier.attachment', ref: 'attachment:upload-1', label: 'Image', tokenText,
            start: 0, end: tokenText.length };
        expect(composerReferencesFromStructuredMentions({ text: tokenText, mentions: [mention] }))
            .toEqual([expect.objectContaining({ ref: 'attachment:upload-1', token: tokenText, start: 0, end: tokenText.length })]);
        expect(buildStructuredInputMetaOverrides({ text: tokenText, mentions: [mention] })).toEqual({});
    });
    it('projects a detached Composer snapshot through the canonical structured-input writer', () => {
        const reference: ComposerMentionRef = {
            kind: 'acme.issue',
            ref: 'issue:42',
            token: '@issue-42',
            label: 'Issue #42',
            start: 8,
            end: 17,
        };

        const envelope = readHappierStructuredInputV1FromMeta(
            buildComposerSnapshotStructuredInputMetaOverrides({
                text: 'Inspect @issue-42',
                references: [reference],
                attachments: [],
            }),
        );

        expect(envelope?.mentions).toEqual([expect.objectContaining({
            kind: 'acme.issue',
            ref: 'issue:42',
        })]);
    });

    it('reduces persisted attachment values to safe current availability flags', () => {
        const readyDraft: ComposerAttachmentDraftV1 = {
            v: 1,
            instanceId: 'issue-42',
            attachment: { pluginId: 'acme.issues', localId: 'issue' },
            key: '42',
            value: { issueId: 42 },
            presentation: { label: 'Issue #42', typeLabel: 'Issue' },
        };

        expect(summarizeComposerAttachmentDraftAvailability({
            values: [readyDraft],
            catalog: composerAttachmentCatalog(issueAttachmentCatalogEntry),
            installedPluginIds: new Set(['acme.issues']),
        })).toEqual({ pluginUnavailable: false, attachmentNeedsAttention: false });
        expect(summarizeComposerAttachmentDraftAvailability({
            values: [readyDraft],
            catalog: { entriesById: {} },
            installedPluginIds: new Set(),
        })).toEqual({ pluginUnavailable: true, attachmentNeedsAttention: false });
        // The App-wide catalog a drafts list reads carries no attachment kinds: that says nothing about this one.
        expect(summarizeComposerAttachmentDraftAvailability({
            values: [readyDraft],
            catalog: { entriesById: {} },
            installedPluginIds: new Set(['acme.issues']),
        })).toEqual({ pluginUnavailable: false, attachmentNeedsAttention: false });
        expect(summarizeComposerAttachmentDraftAvailability({
            values: [{ privateRuntimeResource: '/private/daemon/socket' }],
            catalog: composerAttachmentCatalog(issueAttachmentCatalogEntry),
            installedPluginIds: new Set(['acme.issues']),
        })).toEqual({ pluginUnavailable: false, attachmentNeedsAttention: true });
    });

    it('compiles one current attachment schema once across repeated snapshot projections, then recompiles once for a replacement catalog', () => {
        const compile = vi.spyOn(jsonSchemaValidation, 'compilePluginJsonSchema');
        const projectAttachment = composerAttachmentDraftToView;
        const draft: ComposerAttachmentDraftV1 = {
            v: 1,
            instanceId: 'issue-42',
            attachment: { pluginId: 'acme.issues', localId: 'issue' },
            key: '42',
            value: { issueId: 42 },
            presentation: { label: 'Issue #42', typeLabel: 'Issue' },
        };

        try {
            const currentCatalog = {
                entriesById: normalizePluginUiProjection(
                    composerAttachmentProjection(issueAttachmentCatalogEntry, 1),
                ).composerAttachmentsById,
            };

            // Exact Composer observers reread snapshots after text-only revisions;
            // changing only a draft value must reuse the same admitted validator too.
            expect(projectAttachment(draft, currentCatalog).availability).toEqual({ status: 'ready' });
            expect(projectAttachment({ ...draft, value: { issueId: 43 } }, currentCatalog).availability)
                .toEqual({ status: 'ready' });
            expect(projectAttachment({ ...draft, value: { issueId: 'not-a-number' } }, currentCatalog).availability)
                .toEqual({ status: 'invalid' });
            expect(compile).toHaveBeenCalledTimes(1);

            const replacement = {
                ...issueAttachmentCatalogEntry,
                occurrenceId: 'issues-generation-2',
                definition: {
                    ...issueAttachmentCatalogEntry.definition,
                    valueSchema: {
                        type: 'object',
                        required: ['issueRef'],
                        properties: { issueRef: { type: 'string' } },
                        additionalProperties: false,
                    },
                },
            } satisfies PluginProjectedComposerAttachmentEntryV1;
            const replacementCatalog = {
                entriesById: normalizePluginUiProjection(
                    composerAttachmentProjection(replacement, 2),
                ).composerAttachmentsById,
            };

            expect(projectAttachment(draft, replacementCatalog).availability).toEqual({ status: 'invalid' });
            expect(projectAttachment(draft, { entriesById: {} }).availability).toEqual({ status: 'unavailable' });
            expect(compile).toHaveBeenCalledTimes(2);
        } finally {
            compile.mockRestore();
        }
    });

    it('projects a persisted contentless plugin attachment through the document view', () => {
        const draft: ComposerAttachmentDraftV1 = {
            v: 1,
            instanceId: 'issue-42',
            attachment: { pluginId: 'acme.issues', localId: 'issue' },
            key: '42',
            value: { issueId: 42 },
            presentation: { label: 'Issue #42', typeLabel: 'Issue' },
        };

        const view = composerAttachmentDraftToView(
            draft,
            composerAttachmentCatalog(issueAttachmentCatalogEntry),
        );

        expect(view).toMatchObject({
            ...draft,
            availability: { status: 'ready' },
        });
        expect(view).not.toHaveProperty('content');
        expect(composerAttachmentViewToDraft(view)).toEqual(draft);
    });

    it('round-trips an opaque staged-media handle through the canonical Composer draft adapter', () => {
        const content = {
            kind: 'stagedMedia',
            handle: {
                v: 1,
                id: 'stage-1',
                executionTarget: { serverId: 'server-1', machineId: 'machine-1' },
                owner: { pluginId: 'acme.issues', localId: 'issue' },
                mediaKind: 'image',
                mimeType: 'image/png',
                name: 'issue.png',
                sizeBytes: 42,
                sha256: 'a'.repeat(64),
            },
        } satisfies ComposerStagedMediaContentV1;
        const draft = {
            v: 1,
            instanceId: 'issue-42',
            attachment: { pluginId: 'acme.issues', localId: 'issue' },
            key: '42',
            value: { issueId: 42 },
            presentation: { label: 'Issue #42', typeLabel: 'Issue' },
            content,
        } satisfies ComposerAttachmentDraftV1;

        const view = composerAttachmentDraftToView(
            draft,
            composerAttachmentCatalog(issueAttachmentCatalogEntry),
        );

        expect(view).toMatchObject({
            content,
            availability: { status: 'ready' },
        });
        expect(composerAttachmentViewToDraft(view)).toEqual(draft);
    });

    it('derives persisted attachment availability from the exact current catalog generation without persisting that generation', () => {
        const draft: ComposerAttachmentDraftV1 = {
            v: 1,
            instanceId: 'issue-42',
            attachment: { pluginId: 'acme.issues', localId: 'issue' },
            key: '42',
            value: { issueId: 42 },
            presentation: { label: 'Issue #42', typeLabel: 'Issue' },
        };
        const catalog = (entry: PluginProjectedComposerAttachmentEntryV1) => composerAttachmentCatalog(entry);

        expect(composerAttachmentDraftToView(draft, catalog(issueAttachmentCatalogEntry))).toMatchObject({
            instanceId: draft.instanceId,
            availability: { status: 'ready' },
        });

        const uninstalled = composerAttachmentDraftToView(draft, { entriesById: {} });
        expect(uninstalled).toMatchObject({
            ...draft,
            availability: { status: 'unavailable' },
        });

        const updatedButCompatible = {
            ...issueAttachmentCatalogEntry,
            occurrenceId: 'issues-generation-2',
        } satisfies PluginProjectedComposerAttachmentEntryV1;
        expect(composerAttachmentDraftToView(draft, catalog(updatedButCompatible))).toMatchObject({
            instanceId: draft.instanceId,
            availability: { status: 'ready' },
        });

        const updatedWithIncompatibleValue = {
            ...updatedButCompatible,
            occurrenceId: 'issues-generation-3',
            definition: {
                ...updatedButCompatible.definition,
                valueSchema: {
                    type: 'object',
                    required: ['issueRef'],
                    properties: {
                        issueRef: { type: 'string' },
                    },
                    additionalProperties: false,
                },
            },
        } satisfies PluginProjectedComposerAttachmentEntryV1;
        expect(composerAttachmentDraftToView(draft, catalog(updatedWithIncompatibleValue))).toMatchObject({
            ...draft,
            availability: { status: 'invalid' },
        });

        const reinstalled = {
            ...issueAttachmentCatalogEntry,
            occurrenceId: 'issues-generation-4',
        } satisfies PluginProjectedComposerAttachmentEntryV1;
        const reinstalledView = composerAttachmentDraftToView(draft, catalog(reinstalled));
        expect(reinstalledView).toMatchObject({
            instanceId: draft.instanceId,
            availability: { status: 'ready' },
        });
        expect(composerAttachmentViewToDraft(reinstalledView)).toEqual(draft);
    });

    it('preserves the incumbent rich mention fields while applying a Composer reference label replacement', () => {
        const existing = [{
            kind: 'vendorPlugin',
            vendorPluginRef: 'plugin://gmail@openai-curated',
            label: 'Gmail',
            backendId: 'gmail',
            tokenText: '@gmail',
            start: 6,
            end: 12,
        }] satisfies readonly ComposerStructuredInputMention[];
        const originalReferences = composerReferencesFromStructuredMentions({
            text: 'Email @gmail now',
            mentions: existing,
        });
        expect(originalReferences).toEqual([{
            kind: 'happier.vendorPlugin',
            ref: 'vendorPlugin:plugin://gmail@openai-curated',
            token: '@gmail',
            label: 'Gmail',
            start: 6,
            end: 12,
        }]);

        const rebased: ComposerMentionRef = {
            ...originalReferences[0]!,
            label: 'Updated Gmail',
            start: 12,
            end: 18,
        };
        expect(composerStructuredMentionsFromReferences({
            references: [rebased],
            existing,
        })).toEqual([{
            ...existing[0],
            label: 'Updated Gmail',
            start: 12,
            end: 18,
        }]);
    });

    it('maps a Composer skill label replacement onto displayName without losing catalog identity', () => {
        const existing = [{
            kind: 'skill',
            tokenText: '$review',
            id: 'vendor:codex:codex-native:review',
            name: 'review',
            path: '/skills/review/SKILL.md',
            displayName: 'Review',
            origin: 'vendor',
            projectionRef: 'codex-native:review',
            backendId: 'codex',
            agentId: 'codex-agent',
            start: 0,
            end: 7,
        }] satisfies readonly ComposerStructuredInputMention[];
        const [reference] = composerReferencesFromStructuredMentions({
            text: '$review',
            mentions: existing,
        });
        if (!reference) throw new Error('expected referenceable skill mention');

        expect(composerStructuredMentionsFromReferences({
            references: [{ ...reference, label: 'Updated review' }],
            existing,
        })).toEqual([{
            ...existing[0],
            displayName: 'Updated review',
        }]);
    });

    it('keeps a newly inserted Protocol reference opaque instead of interpreting another plugin kind locally', () => {
        const references: readonly ComposerMentionRef[] = [{
            kind: 'acme.issue',
            ref: 'issue:42',
            token: '@issue-42',
            label: 'Issue #42',
            start: 0,
            end: 9,
        }];

        expect(composerStructuredMentionsFromReferences({ references, existing: [] })).toEqual([{
            kind: 'acme.issue',
            ref: 'issue:42',
            tokenText: '@issue-42',
            label: 'Issue #42',
            start: 0,
            end: 9,
        }]);
    });

    it('round-trips a newly materialized provider reference through the structured-input writer', () => {
        const reference = {
            ...buildComposerReferenceMentionPayloadV1({
                reference: { pluginId: 'acme.issues', localId: 'issues' },
                candidate: { id: 'incident-42', label: 'Incident 42' },
            }),
            token: '@incident-42',
            start: 12,
            end: 24,
        } satisfies ComposerMentionRef;
        const mentions = composerStructuredMentionsFromReferences({
            references: [reference],
            existing: [],
        });
        const envelope = readHappierStructuredInputV1FromMeta(buildStructuredInputMetaOverrides({
            mentions,
            text: 'Investigate @incident-42',
        }));
        const [writtenReference] = envelope?.mentions ?? [];

        expect(readComposerReferenceMentionV1(writtenReference)).toEqual({
            reference: { pluginId: 'acme.issues', localId: 'issues' },
            candidateId: 'incident-42',
            label: 'Incident 42',
        });
    });

    it('preserves two equal-token occurrences at their exact persisted ranges across remount projection', () => {
        const existing = [
            {
                kind: 'vendorPlugin',
                vendorPluginRef: 'plugin://gmail@openai-curated',
                tokenText: '@gmail',
                start: 0,
                end: 6,
            },
            {
                kind: 'vendorPlugin',
                vendorPluginRef: 'plugin://gmail@openai-curated',
                tokenText: '@gmail',
                start: 7,
                end: 13,
            },
        ] satisfies readonly ComposerStructuredInputMention[];

        const references = composerReferencesFromStructuredMentions({
            text: '@gmail @gmail',
            mentions: existing,
        });

        expect(references.map(({ start, end }) => ({ start, end }))).toEqual([
            { start: 0, end: 6 },
            { start: 7, end: 13 },
        ]);
        expect(composerStructuredMentionsFromReferences({ references, existing }))
            .toEqual(existing);
        expect(composerStructuredMentionsFromReferences({ references: references.slice(1), existing }))
            .toEqual([existing[1]]);
    });

    it('drops a stale exact-range reference instead of rebinding another equal token', () => {
        const mention = {
            kind: 'vendorPlugin',
            vendorPluginRef: 'plugin://gmail@openai-curated',
            tokenText: '@gmail',
            start: 7,
            end: 13,
        } satisfies ComposerStructuredInputMention;

        expect(composerReferencesFromStructuredMentions({
            text: '@gmail first',
            mentions: [mention],
        })).toEqual([]);
    });
});
