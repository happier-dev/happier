/** systemd's export framing is binary-safe, permits repeated fields and has no
 * field ordering guarantee. Retain only the requested decoded MESSAGE slice;
 * even a single native field may exceed the host's entire captured-output budget.
 * https://systemd.io/JOURNAL_EXPORT_FORMATS/ */
export function createJournalExportPage(maxBytes: number, resume?: Readonly<{ cursor: string; offset: number; after: boolean }>,
    newestFirst = false) {
    let mode: 'name' | 'text' | 'size' | 'binary' | 'separator' = 'name';
    let name = '';
    let field = '';
    let size = 0n;
    let sizeBytes = 0;
    let remaining = 0n;
    let decoderUsed = false;
    const decoder = new TextDecoder();
    let cursor = '';
    let value = '';
    let entryBytes = 0;
    let pageBytes = 0;
    let text = '';
    let later = '';
    let first = true;
    let next: Readonly<{ cursor: string; offset: number; after: boolean }> | null = resume ?? null;
    let full = false;
    let invalid = false;
    let retainedInEntry = 0;

    const message = (chunk: string) => {
        if (!chunk) return;
        const skip = first && resume && !resume.after ? resume.offset : 0;
        let sliceStart = -1;
        let sliceEnd = -1;
        for (let i = 0; i < chunk.length; ) {
            const cp = chunk.codePointAt(i)!;
            const step = cp > 0xffff ? 2 : 1;
            const bytes = cp <= 0x7f ? 1 : cp <= 0x7ff ? 2 : cp <= 0xffff ? 3 : 4;
            if (entryBytes < skip && entryBytes + bytes > skip) invalid = true;
            if (entryBytes >= skip && pageBytes + bytes <= maxBytes && !full) {
                if (sliceStart < 0) sliceStart = i;
                sliceEnd = i + step;
                pageBytes += bytes;
                retainedInEntry += bytes;
            } else if (entryBytes >= skip) {
                full = true;
                if (sliceStart >= 0) {
                    text += chunk.slice(sliceStart, sliceEnd);
                    sliceStart = -1;
                    sliceEnd = -1;
                }
                // Once full and past skip, remaining code points only advance entryBytes (> 0).
                entryBytes += bytes;
                i += step;
                if (i < chunk.length) {
                    // Add a lower bound >= remaining UTF-8 bytes without decoding further;
                    // finishEntry only checks skip > entryBytes (already false) and entryBytes > 0.
                    entryBytes += chunk.length - i;
                }
                return;
            }
            entryBytes += bytes;
            i += step;
        }
        if (sliceStart >= 0) text += chunk.slice(sliceStart, sliceEnd);
    };
    const data = (bytes: Uint8Array) => {
        if (field === 'MESSAGE') {
            const skip = first && resume && !resume.after ? resume.offset : 0;
            if (full && entryBytes >= skip) {
                entryBytes += bytes.byteLength;
                return;
            }
            decoderUsed = true;
            message(decoder.decode(bytes, { stream: true }));
        } else if (field === '__CURSOR') {
            decoderUsed = true;
            value += decoder.decode(bytes, { stream: true });
        }
    };
    const finishField = () => {
        if (field === 'MESSAGE') {
            const skip = first && resume && !resume.after ? resume.offset : 0;
            if (full && entryBytes >= skip) {
                if (decoderUsed) { decoder.decode(); decoderUsed = false; }
                entryBytes += 1;
            } else {
                if (decoderUsed) { message(decoder.decode()); decoderUsed = false; }
                message('\n');
            }
        } else if (field === '__CURSOR') {
            if (decoderUsed) { value += decoder.decode(); decoderUsed = false; }
            cursor = value;
        } else if (decoderUsed) {
            decoder.decode();
            decoderUsed = false;
        }
        field = ''; value = '';
    };
    const finishEntry = () => {
        if (!cursor || first && resume && !resume.after && cursor !== resume.cursor) invalid = true;
        const skip = first && resume && !resume.after ? resume.offset : 0;
        if (skip > entryBytes) invalid = true;
        const consumed = entryBytes - skip;
        // The prefix belongs to this entry even when its cursor followed MESSAGE.
        next = full ? { cursor, offset: skip + retainedInEntry, after: false } : { cursor, offset: 0, after: true };
        if (consumed > retainedInEntry) full = true;
        if (pageBytes === maxBytes) full = true;
        if (newestFirst) {
            // Read newest to oldest, shown oldest to newest. An older message cut by the budget is left out.
            later = full && consumed > retainedInEntry && later ? later : text + later;
            text = '';
        }
        entryBytes = 0; retainedInEntry = 0; cursor = ''; first = false;
    };
    return {
        push(bytes: Uint8Array) {
            let at = 0;
            while (at < bytes.length && !invalid && !(full && mode === 'name' && name === '' && !cursor && entryBytes === 0)) {
                if (mode === 'name') {
                    const byte = bytes[at++]!;
                    if (byte === 61) { field = name; name = ''; mode = 'text'; }
                    else if (byte === 10) {
                        if (!name) { finishEntry(); }
                        else { field = name; name = ''; size = 0n; sizeBytes = 0; mode = 'size'; }
                    } else if (name.length <= 8) name += String.fromCharCode(byte);
                } else if (mode === 'size') {
                    size |= BigInt(bytes[at++]!) << BigInt(sizeBytes++ * 8);
                    if (sizeBytes === 8) { remaining = size; mode = remaining ? 'binary' : 'separator'; }
                } else if (mode === 'separator') {
                    if (bytes[at++] !== 10) { invalid = true; break; }
                    finishField(); mode = 'name';
                } else {
                    let end: number;
                    if (mode === 'text') {
                        const newline = bytes.indexOf(10, at);
                        end = newline < 0 ? bytes.length : newline;
                    } else end = at + Number(remaining < BigInt(bytes.length - at) ? remaining : BigInt(bytes.length - at));
                    data(bytes.subarray(at, end));
                    const length = end - at;
                    at = end;
                    if (mode === 'binary') { remaining -= BigInt(length); if (!remaining) mode = 'separator'; }
                    else if (at < bytes.length) {
                        finishField();
                        at += 1; mode = 'name';
                    }
                }
            }
        },
        get done() { return full && !cursor && entryBytes === 0; },
        result() {
            if (invalid || mode !== 'name' || name || cursor || entryBytes) return null;
            return { text: text + later, next, truncated: full };
        },
    };
}
