import * as React from 'react';
import { describe, expect, it, vi } from 'vitest';
import type { ComposerAttachmentViewV1 } from '@happier-dev/protocol/runtime/input/composerAttachmentV1';

import { renderScreen } from '@/dev/testkit';
import { buildComposerSnapshotStructuredInputMetaOverrides } from '../../composer/composerScopeAdapters';
import { resolveMessageStructuredReferences } from '../references/messageStructuredReferences';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());

const { ComposerAttachmentCutouts, ComposerAttachmentFallbackRow } = await import('./ComposerAttachmentFallbackRow');
const { resolveMessageComposerAttachments } = await import('./messageComposerAttachments');

describe('persisted composer attachment replay', () => {
    it('replays a placed file attachment once and leaves its existing inline label available', async () => {
        const text = 'Check [Prices, B6](happier-ref:attachment:selection-b6)';
        const attachment: ComposerAttachmentViewV1 = {
            v: 1, instanceId: 'selection-b6', key: 'b6',
            attachment: { pluginId: 'happier.document-previews', localId: 'office-selection' },
            value: { cells: [{ ref: 'B6', text: '€24' }] },
            presentation: {
                label: 'Prices, B6', typeLabel: 'Office selection',
                openFile: { kind: 'workspace_file', machineId: 'machine-1', workspaceId: 'workspace-1', path: 'Prices.xlsx',
                    filePosition: { pluginId: 'happier.document-previews', position: { range: 'B6' } } },
            },
            availability: { status: 'ready' },
        };
        const meta = JSON.parse(JSON.stringify(buildComposerSnapshotStructuredInputMetaOverrides({ text, references: [], attachments: [attachment] })));
        const { inline } = resolveMessageStructuredReferences({ text, meta });
        expect(inline.get('attachment:selection-b6')?.label).toBe('Prices, B6');
        const open = vi.fn();
        const attachments = resolveMessageComposerAttachments(meta, inline, () => ({ content: <div>€24</div>, onPress: open }));
        const row = await renderScreen(<ComposerAttachmentFallbackRow messageId="sent" attachments={attachments} />);
        expect(row.findByTestId('transcript-composer-attachment:sent:selection-b6')).toBeNull();
        await row.unmount();
        const mounted = await renderScreen(<ComposerAttachmentCutouts messageId="sent" attachments={attachments} />);
        expect(mounted.getTextContent()).toContain('Prices, B6');
        expect(mounted.getTextContent()).toContain('€24');
        await mounted.pressByTestIdAsync('transcript-composer-attachment:sent:selection-b6');
        expect(open).toHaveBeenCalledOnce();
        await mounted.unmount();
        const fallback = resolveMessageComposerAttachments(meta, inline, () => ({ content: null, onPress: open }));
        expect(fallback[0]?.display?.onPress).toBe(open);
        const unavailable = await renderScreen(<ComposerAttachmentFallbackRow messageId="sent" attachments={fallback} />);
        expect(unavailable.findByTestId('transcript-composer-attachment:sent:selection-b6')).toBeNull();
        await unavailable.unmount();
    });

    it('offers the submitted instance to the admitted display and keeps its fallback label', async () => {
        const address = { place: { kind: 'cells', sheet: 'Prices', range: 'B6' } };
        const attachment: ComposerAttachmentViewV1 = {
            v: 1, instanceId: 'selection-b6', key: 'b6',
            attachment: { pluginId: 'happier.document-previews', localId: 'office-selection' },
            value: { address, cells: [{ ref: 'B6', name: 'Porcelain', text: '€24', value: 24 }] },
            presentation: { label: 'Prices, B6', typeLabel: 'Office selection' },
            availability: { status: 'ready' },
        };
        const metadata = JSON.parse(JSON.stringify(buildComposerSnapshotStructuredInputMetaOverrides({
            text: 'Adjust this price', references: [], attachments: [attachment],
        })));
        const open = vi.fn();
        const attachments = resolveMessageComposerAttachments(metadata, undefined, instance => {
            expect(instance.value).toEqual(attachment.value);
            return { content: <div>Porcelain €24</div>, onPress: () => open(instance.value) };
        });
        const mounted = await renderScreen(<ComposerAttachmentCutouts messageId="sent" attachments={attachments} />);
        expect(mounted.getTextContent()).toContain('Prices, B6');
        expect(mounted.getTextContent()).toContain('Porcelain €24');
        await mounted.pressByTestIdAsync('transcript-composer-attachment:sent:selection-b6');
        expect(open).toHaveBeenCalledWith(attachment.value);
        await mounted.unmount();
        const fallback = resolveMessageComposerAttachments(metadata);
        expect(JSON.stringify(fallback)).not.toContain('Porcelain');
    });

    it('replays submitted Triage presentation after a JSON reload and remount without live plugin services', async () => {
        const attachment: ComposerAttachmentViewV1 = {
            v: 1,
            instanceId: 'triage-entry-42',
            attachment: { pluginId: 'happier.triage', localId: 'entry' },
            key: 'issue-42',
            value: {
                v: 1,
                entryRef: {
                    source: { pluginId: 'happier.forge', localId: 'items' },
                    kindId: 'issue',
                    collisionScope: 'private-repository-scope',
                    entryId: '42',
                },
                sourceInstance: {
                    source: { pluginId: 'happier.forge', localId: 'items' },
                    sourceInstanceId: '2f1c9b4e-7a55-4a8c-9d2e-0b6f4c3a1d78',
                },
            },
            presentation: {
                typeLabel: 'Issue',
                label: 'Issue #42',
                description: 'Presentation captured at Send',
                icon: 'info',
                tone: 'warning',
            },
            availability: { status: 'ready' },
        };
        const metadata = buildComposerSnapshotStructuredInputMetaOverrides({
            text: 'Investigate this issue.',
            references: [],
            attachments: [attachment],
        });
        // The persistence boundary retains bytes, not the live draft or plugin.
        const persistedBytes = JSON.stringify(metadata);
        const mounted = await renderScreen(<ComposerAttachmentFallbackRow
            messageId="sent-message"
            attachments={resolveMessageComposerAttachments(JSON.parse(persistedBytes))}
        />);
        expect(mounted.getTextContent()).toContain('Issue #42');
        expect(mounted.getTextContent()).not.toContain('Issue: ');
        expect(mounted.getTextContent()).toContain('Presentation captured at Send');
        await mounted.unmount();

        attachment.presentation.label = 'Changed current draft';
        attachment.presentation.description = 'Changed after admission';
        const reloaded = resolveMessageComposerAttachments(JSON.parse(persistedBytes));
        const replay = await renderScreen(<ComposerAttachmentFallbackRow
            messageId="sent-message"
            attachments={reloaded}
        />);
        expect(replay.findByTestId('transcript-composer-attachment:sent-message:triage-entry-42')).not.toBeNull();
        expect(replay.getTextContent()).toContain('Issue #42');
        expect(replay.getTextContent()).toContain('Presentation captured at Send');
        expect(replay.getTextContent()).not.toContain('Changed current draft');
        expect(JSON.stringify(reloaded)).not.toContain('private-repository-scope');
        expect(JSON.stringify(reloaded)).not.toContain('happier.triage');
        await replay.unmount();
    });
});
