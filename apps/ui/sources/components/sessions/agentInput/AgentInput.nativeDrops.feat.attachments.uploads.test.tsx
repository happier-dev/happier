import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import type { ComposerStructuredInputMention } from './structuredInputMentions';
import { commitPreferredLanguage } from '@/text/preferredLanguage';
import type { AttachmentDraft } from '@/components/sessions/attachments/attachmentDraftModel';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeNativeMock({ platformOS: 'ios' }, { findNodeHandle: () => 42 }));
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('react-native-reanimated', async () => (await import('@/dev/testkit/mocks/reanimated')).createReanimatedModuleMock());

const home = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(home);
await loadSyncSingletonForTests();
const { AgentInput } = await import('./AgentInput');
const { projectAgentInputAttachmentRowItems } = await import('./agentInputContracts');
const { useAttachmentDraftManager } = await import('@/components/sessions/attachments/useAttachmentDraftManager');
beforeEach(() => {
    const deviceLocale = vi.spyOn(navigator, 'languages', 'get').mockReturnValue(['es-MX']);
    return () => deviceLocale.mockRestore();
});

afterEach(async () => { await standardCleanup(); await home.reset(); commitPreferredLanguage(null); });

it.each([true, false])('converts only admitted large paste at the native selection (intake enabled: %s)', async (intakeEnabled) => {
    commitPreferredLanguage('es');
    let drafts: readonly AttachmentDraft[] = [];
    function Composer() {
        const [value, setValue] = React.useState('Beforeeditafter');
        const [mentions, setMentions] = React.useState<readonly ComposerStructuredInputMention[]>([]);
        const manager = useAttachmentDraftManager({ enabled: intakeEnabled, maxFileBytes: 64 * 1024 });
        drafts = manager.drafts;
        return <AgentInput value={value} onChangeText={setValue} onSend={() => {}} placeholder="Message"
            autocompleteKinds={[]} autocompleteSuggestions={async () => []}
            structuredInputMentions={mentions} onStructuredInputMentionsChange={setMentions}
            onAttachmentsAdded={manager.addWebFiles}
            attachmentRowItems={projectAgentInputAttachmentRowItems({ transferAttachments: manager.agentInputAttachments })} />;
    }
    const screen = await renderScreen(<Composer />);
    const input = () => screen.tree.findByType('HappierComposerInput');
    const text = '😀'.repeat(8192);
    await act(async () => input().props.onComposerPaste({ nativeEvent: {
        text: `\u200b${text}\ufeff`, range: { start: 6, end: 10 },
    } }));
    if (!intakeEnabled) {
        expect(drafts).toEqual([]);
        expect(input().props.value).toBe(`Before${text}after`);
        expect(input().props.references).toEqual([]);
        return;
    }
    expect(drafts).toHaveLength(1);
    expect(drafts[0]?.source).toMatchObject({
        kind: 'memory', name: 'Pasted text #1.txt', mimeType: 'text/plain', bytes: new TextEncoder().encode(text),
    });
    expect(input().props.value).toBe(`Before[Pasted text #1](happier-ref:attachment:${drafts[0]!.id})after`);
    expect(input().props.references).toEqual([expect.objectContaining({ start: 6, label: 'Pasted text #1', state: 'ready' })]);

    const firstId = drafts[0]!.id;
    let eventCount = 0;
    async function replay(id: number, direction: 'undo' | 'redo', value: string,
        references: ReadonlyArray<Readonly<{ ref: string; token: string; start: number; end: number }>>) {
        await act(async () => input().props.onComposerChange({ nativeEvent: {
            text: value, selection: { start: 6, end: 6 }, eventCount: ++eventCount, references, history: { id, direction },
        } }));
        expect(input().props.value).toBe(value);
        expect(input().props.references).toHaveLength(references.length);
        for (const [index, reference] of references.entries()) {
            const { ref, token, start, end } = reference;
            expect(input().props.references[index]).toMatchObject({ ref, token, start, end });
        }
    }
    const pastedValue = input().props.value;
    const pastedReferences = input().props.references;
    await replay(1, 'undo', 'Beforeeditafter', []);
    expect(drafts).toEqual([]);
    await replay(1, 'redo', pastedValue, pastedReferences);
    expect(drafts.map(draft => draft.id)).toEqual([firstId]);

    await act(async () => input().props.onComposerReferencePress({ nativeEvent: { ref: `attachment:${firstId}` } }));
    await vi.waitFor(() => expect(screen.findByTestId('pasted-text-attachment-content')?.props.value).toBe(text));
    expect(screen.getTextContent()).toContain('32.8\u00A0KB');
    await act(async () => screen.pressByTestId('pasted-text-attachment-save'));
    expect(drafts.map(draft => draft.id)).toEqual([firstId]);

    await act(async () => input().props.onComposerReferencePress({ nativeEvent: { ref: `attachment:${firstId}` } }));
    await vi.waitFor(() => expect(screen.findByTestId('pasted-text-attachment-content')?.props.value).toBe(text));
    const refusedText = 'a'.repeat(64 * 1024 + 1);
    await act(async () => screen.changeTextByTestId('pasted-text-attachment-content', refusedText));
    await act(async () => screen.pressByTestId('pasted-text-attachment-save'));
    expect(drafts.map(draft => draft.id)).toEqual([firstId]);
    expect(screen.findByTestId('pasted-text-attachment-content')?.props.value).toBe(refusedText);

    const edited = 'Edited 👩\u200d💻';
    await act(async () => screen.changeTextByTestId('pasted-text-attachment-content', edited));
    await act(async () => screen.pressByTestId('pasted-text-attachment-save'));
    expect(drafts).toHaveLength(1);
    expect(drafts[0]?.id).not.toBe(firstId);
    expect(drafts[0]?.source).toMatchObject({
        kind: 'memory', name: 'Pasted text #1.txt', bytes: new TextEncoder().encode(edited),
    });
    const editedId = drafts[0]!.id;
    const editedReference = input().props.references[0];
    const editedValue = input().props.value;
    expect(editedValue).toBe(`Before[Pasted text #1](happier-ref:attachment:${editedId})after`);
    const originalValue = `Before[Pasted text #1](happier-ref:attachment:${firstId})after`;
    const originalReference = { ...editedReference, ref: `attachment:${firstId}`, token: originalValue.slice(6, -5) };
    await replay(2, 'undo', originalValue, [originalReference]);
    expect(drafts.map(draft => draft.id)).toEqual([firstId]);
    expect(drafts[0]?.source).toMatchObject({ bytes: new TextEncoder().encode(text) });
    await replay(2, 'redo', editedValue, [editedReference]);
    expect(drafts.map(draft => draft.id)).toEqual([editedId]);
    expect(drafts[0]?.source).toMatchObject({ bytes: new TextEncoder().encode(edited) });

    for (const [id, action, next] of [[3, 'inline', `Before${edited}after`], [4, 'remove', 'Beforeafter']] as const) {
        await act(async () => input().props.onComposerReferencePress({ nativeEvent: { ref: `attachment:${editedId}` } }));
        await vi.waitFor(() => expect(screen.findByTestId('pasted-text-attachment-content')?.props.value).toBe(edited));
        await act(async () => screen.pressByTestId(`pasted-text-attachment-${action}`));
        expect(input().props.value).toBe(next);
        expect(drafts).toEqual([]);
        await replay(id, 'undo', editedValue, [editedReference]);
        expect(drafts.map(draft => draft.id)).toEqual([editedId]);
        expect(drafts[0]?.source).toMatchObject({ bytes: new TextEncoder().encode(edited) });
        await replay(id, 'redo', next, []);
        expect(drafts).toEqual([]);
        if (action === 'inline') await replay(id, 'undo', editedValue, [editedReference]);
    }
});

it('routes a native folder through the shared intake and mentions it at the release offset with the same failure lifecycle', async () => {
    let drafts: readonly AttachmentDraft[] = [];
    let updateStatus: ((status: 'uploaded' | 'error') => void) | undefined;
    function Composer() {
        const [value, setValue] = React.useState('Before after');
        const [mentions, setMentions] = React.useState<readonly ComposerStructuredInputMention[]>([]);
        const manager = useAttachmentDraftManager({ enabled: true, maxFileBytes: 1024 });
        drafts = manager.drafts;
        updateStatus = status => manager.applyDraftPatch(manager.drafts[0]!.id, { status, uploadedPath: '/uploads/Design', error: status === 'error' ? 'denied' : undefined });
        return <AgentInput value={value} onChangeText={setValue} onSend={() => {}} placeholder="Message"
            autocompleteKinds={[]} autocompleteSuggestions={async () => []}
            structuredInputMentions={mentions} onStructuredInputMentionsChange={setMentions}
            onAttachmentsAdded={manager.addWebFiles}
            attachmentRowItems={projectAgentInputAttachmentRowItems({ transferAttachments: manager.agentInputAttachments })} />;
    }
    const screen = await renderScreen(<Composer />);
    const input = () => screen.tree.findByType('HappierComposerInput');
    const folder = { kind: 'folder', name: 'Design', mimeType: 'inode/directory', directories: ['empty'], entries: [
        { relativePath: 'icons/a.svg', source: { kind: 'native', uri: 'file:///cache/a.svg', name: 'a.svg', mimeType: 'image/svg+xml', sizeBytes: 3 } },
    ] } as const;
    await act(async () => input().props.onComposerAttachmentDrop({ nativeEvent: { sources: [folder], offset: 7, scope: input().props.attachmentDropScope } }));
    expect(drafts).toHaveLength(1);
    expect(drafts[0]?.source).toEqual(folder);
    expect(input().props.value).toBe(`Before [Design](happier-ref:attachment:${drafts[0]!.id}) after`);
    expect(input().props.references).toEqual([expect.objectContaining({ start: 7, state: 'pending' })]);
    await act(async () => input().props.onComposerAttachmentDrop({ nativeEvent: { sources: [folder], offset: 7, scope: 'old-composer' } }));
    expect(drafts).toHaveLength(1);
    await act(async () => updateStatus?.('uploaded'));
    expect(input().props.references[0].state).toBe('ready');
    await act(async () => updateStatus?.('error'));
    // The attachment is still there and says why it wasn't uploaded.
    expect(input().props.references[0].state).toBe('unavailable');
    const { prepareComposerSubmissionSnapshot } = await import('@/components/sessions/composer/composerSubmissionCoordinator');
    expect(prepareComposerSubmissionSnapshot({ text: input().props.value, references: input().props.references.map((reference: { ref: string; start: number; end: number }) => ({
        ...reference, kind: 'happier.attachment', token: input().props.value.slice(reference.start, reference.end),
    })), attachments: [] }, [])).toMatchObject({ text: 'Before  after', references: [] });
});
