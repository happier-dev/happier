import { expect, it } from 'vitest';
import { ComposerTransactionV1Schema, type ComposerSnapshotV1, type PluginUiHostApi } from '@happier-dev/plugin-sdk/ui';

import { DESIGN_PLUGIN_ID } from '../actions/designActionIds.js';
import { DESIGN_MIX_ATTACHMENT_ID } from '../actions/designAttachmentIds.js';
import { DesignExploreAttachmentValueSchema, type DesignExplorePart } from '../artifacts/designExplore.js';
import { createDesignExploreComposer } from './designExploreComposer.js';

const previous = { runId: 'c0dd63be-eb6b-47b6-9c75-4f1439f529ab', round: 1 };

function part(nodeId: string): DesignExplorePart {
    return { ref: { serverId: 'home', artifactId: 'prior-design' }, revision: { headerVersion: 1, bodyVersion: 1 },
        frameId: 'plans', frameRevision: 1, nodeId, name: nodeId, designName: 'Earlier design' };
}

it('keeps one badge as more parts are added, retains the edited mode and preserves newer composer text', async () => {
    const ref = { kind: 'session' as const, sessionId: 'session-design' };
    let snapshot: ComposerSnapshotV1 = {
        revision: 1, text: '', ref, references: [], attachments: [], layout: 'wrap',
        capabilities: { text: true, references: true, attachments: true, submit: true },
        state: { focused: false, editable: true, submittable: true, submitting: false, running: false },
    };
    let conflict = false;
    const host: Pick<PluginUiHostApi, 'readComposer' | 'applyComposer' | 'focusComposer'> = {
        async readComposer(requested) {
            expect(requested).toEqual(ref);
            return { status: 'ready', snapshot };
        },
        async applyComposer(requested, input) {
            expect(requested).toEqual(ref);
            const transaction = ComposerTransactionV1Schema.parse(input);
            expect(transaction.expectedRevision).toBe(snapshot.revision);
            if (conflict) return { status: 'conflict', currentRevision: snapshot.revision + 1 };
            for (const operation of transaction.operations) {
                if (operation.kind === 'attachment.add') {
                    expect(snapshot.attachments).toHaveLength(0);
                    snapshot = { ...snapshot, attachments: [{
                        ...operation.value, v: 1, instanceId: 'draft-explore', availability: { status: 'ready' },
                        attachment: { pluginId: DESIGN_PLUGIN_ID, localId: operation.attachmentLocalId },
                        presentation: { ...operation.value.presentation, typeLabel: 'Design selection' },
                    }] };
                } else if (operation.kind === 'attachment.update') {
                    const [attachment] = snapshot.attachments;
                    expect(operation.instanceId).toBe(attachment?.instanceId);
                    snapshot = { ...snapshot, attachments: [{
                        ...attachment!, value: operation.update.value,
                        presentation: { ...attachment!.presentation, ...operation.update.presentation },
                    }] };
                } else if (operation.kind === 'text.set') {
                    snapshot = { ...snapshot, text: operation.text };
                }
            }
            snapshot = { ...snapshot, revision: snapshot.revision + 1 };
            return { status: 'applied', revision: snapshot.revision };
        },
        async focusComposer() { return { status: 'focused' }; },
    };
    const composer = createDesignExploreComposer(host, ref.sessionId, { signal: new AbortController().signal });
    const draft = { intent: 'explore' as const, previous, mode: 'approaches' as const, parts: [part('Header')] };
    await composer.write(draft);
    let attachment = snapshot.attachments[0]!;
    snapshot = { ...snapshot, revision: snapshot.revision + 1, text: 'Keep my newer draft',
        attachments: [{ ...attachment, value: { ...draft, mode: 'styles' } }] };
    conflict = true;
    await expect(composer.write({ ...draft, parts: [part('Plans')] })).rejects.toThrow();
    expect(DesignExploreAttachmentValueSchema.parse(snapshot.attachments[0]!.value).parts).toEqual([part('Header')]);
    conflict = false;
    await composer.write({ ...draft, previous: { ...previous, round: 2 }, parts: [part('Plans')] });
    expect(snapshot.attachments).toHaveLength(1);
    attachment = snapshot.attachments[0]!;
    expect(attachment.instanceId).toBe('draft-explore');
    expect(DesignExploreAttachmentValueSchema.parse(attachment.value)).toEqual({
        intent: 'explore', previous, mode: 'styles', parts: [part('Header'), part('Plans')],
    });
    const separateRecovery = {
        ...draft, parts: [part('Overview')],
        previous: { runId: '4aeea515-a536-45c1-b205-2f30ccaa0123', round: 1,
            recoveryRunId: '1c2a16fd-73a8-4597-8001-74056daa1122' },
    };
    const beforeRecovery = snapshot;
    await expect(composer.write(separateRecovery, { restore: true, note: 'Another request' }))
        .rejects.toMatchObject({ code: 'conflict' });
    expect(snapshot).toEqual(beforeRecovery);
    const recovery = { ...draft, previous: { ...previous, recoveryRunId: separateRecovery.previous.recoveryRunId } };
    const options = { restore: true, note: 'Original request' };
    await expect.soft(composer.write(recovery, options)).rejects.toMatchObject({ code: 'conflict' });
    expect.soft(snapshot).toEqual(beforeRecovery);

    snapshot = { ...snapshot, revision: snapshot.revision + 1, text: '', attachments: [] };
    await composer.write(recovery, options);
    expect(snapshot.text).toBe('Original request');
    await composer.write(recovery, options);
    await composer.write({ ...draft, parts: [part('Plans')] });
    attachment = snapshot.attachments[0]!;
    snapshot = { ...snapshot, text: 'Keep my newer draft', revision: snapshot.revision + 1,
        attachments: [{ ...attachment, value: { ...recovery, parts: [part('Plans')] } }] };
    const editedParts = snapshot;
    await expect.soft(composer.write(recovery, options)).rejects.toMatchObject({ code: 'conflict' });
    expect.soft(snapshot).toEqual(editedParts);

    snapshot = { ...editedParts, revision: editedParts.revision + 1,
        attachments: [{ ...attachment, value: { ...recovery, mode: 'styles' } }] };
    const editedMode = snapshot;
    await expect(composer.write(recovery, options)).rejects.toMatchObject({ code: 'conflict' });
    expect(snapshot).toEqual(editedMode);

    const editBrief = { ...recovery, parts: [], previous: { ...recovery.previous, editBrief: true } };
    snapshot = { ...snapshot, revision: snapshot.revision + 1, text: '', attachments: [] };
    await composer.write(editBrief, options);
    attachment = snapshot.attachments[0]!;
    snapshot = { ...snapshot, revision: snapshot.revision + 1, text: 'Shorter brief',
        attachments: [{ ...attachment, value: { ...editBrief, mode: 'styles' } }] };
    const editedBrief = snapshot;
    await expect(composer.write(editBrief, options)).rejects.toMatchObject({ code: 'conflict' });
    expect(snapshot).toEqual(editedBrief);
});
