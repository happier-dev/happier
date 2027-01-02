import { writeFile } from 'node:fs/promises';
import { expect, it } from 'vitest';
import { openWorkspaceEditor } from './openWorkspaceEditor';

it('replays the accepted edition without replacing it and retains the draft if a foreign write intervenes', async ({ onTestFinished }) => {
    const original = Buffer.from('original edition');
    const edited = Buffer.from('accepted edit');
    const foreign = Buffer.from('a newer workspace edit');
    const next = Buffer.from('a new edit after reopening');
    const disk = await openWorkspaceEditor(original, onTestFinished);

    const saved = await disk.document.save(edited);
    expect(saved).toMatchObject({ ok: true });
    const first = await disk.observe();
    expect(first).toMatchObject({ bytes: edited, replacements: 1 });
    expect(await disk.document.save(Buffer.from(edited))).toEqual(saved);
    expect(await disk.observe()).toEqual(first);

    await writeFile(disk.path, foreign);
    const beforeRefusal = await disk.observe();
    const refused = await disk.document.save(Buffer.from(edited));
    expect(refused).toMatchObject({ ok: false, reason: 'hash_mismatch', recovery: { id: expect.any(String) } });
    if (refused.ok || !refused.recovery) throw new Error('Replay conflict did not retain the draft');
    expect(await disk.observe()).toEqual(beforeRefusal);
    expect(await disk.recover(foreign, refused.recovery.id)).toMatchObject({
        kind: 'connected_recovery', recovery: { bytesBase64: edited.toString('base64') },
    });

    const reopened = await disk.open(foreign);
    await expect(reopened.save(next)).resolves.toMatchObject({ ok: true });
    expect(await disk.observe()).toMatchObject({ bytes: next, replacements: 2 });
});

it('keeps a refused draft through a save without changes and clears it after an acknowledged write', async ({ onTestFinished }) => {
    const original = Buffer.from('opened edition');
    const foreign = Buffer.from('foreign edit');
    const draft = Buffer.from('prepared edit');
    const disk = await openWorkspaceEditor(original, onTestFinished);

    await writeFile(disk.path, foreign);
    const refused = await disk.document.save(draft);
    if (refused.ok || !refused.recovery) throw new Error('Replay conflict did not retain the draft');
    expect(await disk.recover(foreign, refused.recovery.id)).toMatchObject({ kind: 'connected_recovery' });

    await writeFile(disk.path, original);
    const restored = await disk.observe();
    await expect(disk.document.save(original)).resolves.toMatchObject({ ok: true });
    expect(await disk.observe()).toEqual(restored);
    expect(await disk.recover(original, refused.recovery.id)).toMatchObject({
        kind: 'connected_recovery', recovery: { bytesBase64: draft.toString('base64') },
    });

    await expect(disk.document.save(draft)).resolves.toMatchObject({ ok: true });
    expect(await disk.observe()).toMatchObject({ bytes: draft, replacements: 1 });
    expect(await disk.recover(draft, refused.recovery.id)).toEqual({ kind: 'no_connected_recovery' });
});

it('retains the connected Project draft when the replacement commits but its answer is lost', async ({ onTestFinished }) => {
    const original = Buffer.from('opened edition');
    const edited = Buffer.from('committed edit');
    const disk = await openWorkspaceEditor(original, onTestFinished, () => { throw new Error('answer lost'); });

    expect(await disk.document.save(edited)).toMatchObject({
        ok: false, reason: 'office_editor_write_unconfirmed', recovery: { id: expect.any(String) },
    });
    const committed = await disk.observe();
    expect(committed).toMatchObject({ bytes: edited, replacements: 1 });
    const retry = await disk.document.save(edited);
    expect(retry).toMatchObject({ ok: false, reason: 'hash_mismatch', recovery: { id: expect.any(String) } });
    if (retry.ok || !retry.recovery) throw new Error('Expected the refused Project draft');
    expect(await disk.observe()).toEqual(committed);
    expect(await disk.recover(edited, retry.recovery.id)).toMatchObject({
        kind: 'connected_recovery', recovery: { bytesBase64: edited.toString('base64') },
    });
});
