export type DocumentHead = Readonly<{ revision: string; sha256: string }>;
export type DraftRecovery = Readonly<{ id: string }>;
type SaveRefusal = Readonly<{ ok: false; reason: string; recovery?: DraftRecovery }>;
export type SaveResult = Readonly<{ ok: true; head: DocumentHead }> | SaveRefusal;
export type DocumentLastSave = 'none' | 'saved' | 'refused';
export type EditorDocument = Readonly<{
    snapshot(): Readonly<{ bytes: Uint8Array; head: DocumentHead }>;
    settledEdition(): Promise<Readonly<{ head: DocumentHead; lastSave: DocumentLastSave; refusal?: SaveRefusal }>>;
    save(bytes: Uint8Array): Promise<SaveResult>;
}>;

export function bindAdmittedDocument(input: Readonly<{
    openedBytes: Uint8Array;
    openedHead: DocumentHead;
    signal: AbortSignal;
    isRequesterCurrent(signal: AbortSignal): boolean | Promise<boolean>;
    write(bytes: Uint8Array, expected: DocumentHead): Promise<SaveResult>;
}>): EditorDocument {
    const opened = { bytes: input.openedBytes, head: input.openedHead };
    let snapshot = opened;
    let latest: SaveResult | undefined;
    let pending = Promise.resolve();
    return {
        snapshot: () => snapshot,
        settledEdition: async () => {
            await pending;
            if (latest?.ok === false) return { head: snapshot.head, lastSave: 'refused', refusal: latest };
            return { head: snapshot.head, lastSave: latest?.ok ? 'saved' : 'none' };
        },
        save(bytes) {
            const save = pending.then(async (): Promise<SaveResult> => {
                if (input.signal.aborted) return { ok: false, reason: 'cancelled' };
                const current = await Promise.resolve().then(() => input.isRequesterCurrent(input.signal)).catch(() => undefined);
                if (input.signal.aborted) return { ok: false, reason: 'cancelled' };
                if (current === undefined) return { ok: false, reason: 'requester_account_context_unavailable' };
                if (!current) return { ok: false, reason: 'requester_not_current' };
                const { head } = snapshot;
                const result = await input.write(bytes, head);
                if (result.ok) {
                    snapshot = { bytes, head: result.head };
                }
                return result;
            });
            pending = save.then(
                result => {
                    if (!result.ok && result.reason === 'cancelled' && !result.recovery) return;
                    latest = result;
                },
                () => { latest = { ok: false, reason: 'office_editor_write_unconfirmed' }; },
            );
            return save;
        },
    };
}
