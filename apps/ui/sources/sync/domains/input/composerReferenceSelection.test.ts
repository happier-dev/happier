import { assert, describe, expect, it } from 'vitest';

import { buildComposerFileReferenceSelection, buildComposerSessionReferenceSelection } from './composerReferenceSelection';
import { MENTION_BOUNDS } from '@happier-dev/protocol/runtime/input/mentionRefV1';
import { buildComposerRecentReferenceSuggestions } from '@/components/sessions/composer/composerRecentReferences';
import { buildFileReferenceOperation } from '@/components/sessions/composer/composerEntityDrop';
import { buildComposerSnapshotStructuredInputMetaOverrides } from '@/components/sessions/composer/composerScopeAdapters';
import { createEphemeralComposerDocumentOwner } from '@/components/sessions/composer/composerDocumentOwner';
import { projectComposerDocumentSnapshot } from '@/components/sessions/composer/composerSnapshotProjection';
import { buildStructuredInputMetaOverrides, createStructuredInputMentionFromSuggestion } from '@/components/sessions/agentInput/structuredInputMentions';

describe('composer reference selections', () => {
    it.each([0, 1])('sends a recent or dropped file whose encoded path exceeds the bound by %i', extra => {
        const path = '界'.repeat(56) + '/.x' + 'a'.repeat(extra);
        const [row] = buildComposerRecentReferenceSuggestions({
            inserted: [], files: [path], sessions: [], kinds: ['file'], group: 'Recent',
        });
        expect(row).toBeDefined();
        const mention = createStructuredInputMentionFromSuggestion({ suggestion: row!, start: 0 });
        const recent = buildStructuredInputMetaOverrides({ text: row!.text, mentions: mention ? [mention] : [] });

        const owner = createEphemeralComposerDocumentOwner({
            ref: { kind: 'participantMessage', sessionId: 'session', instanceId: 'participant' },
            capabilities: { text: true, references: true, attachments: false, submit: true },
            initialDocument: { text: '', structuredInputMentions: [], composerAttachments: [] },
        });
        const snapshot = projectComposerDocumentSnapshot({
            owner, attachmentCatalog: { entriesById: {} },
            presentation: { layout: 'wrap', focused: true, editable: true, submittable: true, submitting: false, running: false },
        });
        const operations = buildFileReferenceOperation(path, snapshot);
        const text = operations.flatMap(operation => operation.kind === 'text.insert' ? [operation.text] : []).join('').trimEnd();
        const references = operations.flatMap(operation => operation.kind === 'reference.insert' ? [operation.reference] : []);
        const dropped = buildComposerSnapshotStructuredInputMetaOverrides({ text, references, attachments: [] });
        if (extra === 0) {
            expect(mention && 'ref' in mention ? mention.ref : '').toHaveLength(MENTION_BOUNDS.maxRefChars);
            expect(dropped).toEqual(recent);
            expect(recent).toMatchObject({ happierStructuredInputV1: { mentions: [expect.objectContaining({ token: row!.text })] } });
        } else {
            expect({ recent: row!.text, dropped: text }).toEqual({ recent: path, dropped: path });
            expect(mention).toBeNull();
            expect(references).toEqual([]);
            expect(dropped).toEqual(recent);
            expect(recent).toEqual({});
        }
    });

    it('writes identity-bearing inline tokens with the selected labels', () => {
        expect(buildComposerFileReferenceSelection('src/a.ts', 'a.ts')).toMatchObject({
            label: 'a.ts', ref: 'file:src/a.ts', token: '[a.ts](happier-ref:file:src/a.ts)',
        });
        expect(buildComposerSessionReferenceSelection({ id: 'session-1', title: 'Auth fix' })).toMatchObject({
            label: 'Auth fix', ref: 'session:session-1', token: '[Auth fix](happier-ref:session:session-1)',
        });
        const selection = buildComposerFileReferenceSelection('docs/read me%.md', 'read me%.md');
        assert(selection.payload, 'Expected a structured reference for the selected file');
        const meta = buildStructuredInputMetaOverrides({ text: selection.token, mentions: [{ ...selection.payload,
            tokenText: selection.token, start: 0, end: selection.token.length }] });
        expect(meta).toMatchObject({ happierStructuredInputV1: { mentions: [expect.objectContaining({
            token: '[read me%.md](happier-ref:file:docs/read%20me%25.md)', ref: 'file:docs/read%20me%25.md',
        })] } });
    });
});
