type UnknownRecord = Record<string, unknown>;

function asRecord(value: unknown): UnknownRecord | null {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    return value as UnknownRecord;
}

function firstNonEmptyString(value: unknown): string | null {
    return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

function asEditText(value: unknown): string | null {
    return typeof value === 'string' ? value : null;
}

function normalizeEditEntry(raw: unknown, fallbackFilePath: string | null): UnknownRecord | null {
    const record = asRecord(raw);
    if (!record) return null;

    const filePath =
        firstNonEmptyString(record.file_path) ??
        firstNonEmptyString(record.filePath) ??
        firstNonEmptyString(record.path) ??
        fallbackFilePath;
    const oldString =
        asEditText(record.old_string) ??
        asEditText(record.oldText) ??
        asEditText(record.oldString);
    const newString =
        asEditText(record.new_string) ??
        asEditText(record.newText) ??
        asEditText(record.newString);
    const replaceAll = record.replace_all ?? record.replaceAll;

    if (!filePath) return null;
    if (oldString === null && newString === null) return null;

    const out: UnknownRecord = {
        file_path: filePath,
    };
    if (oldString !== null) out.old_string = oldString;
    if (newString !== null) out.new_string = newString;
    if (typeof replaceAll === 'boolean') out.replace_all = replaceAll;
    return out;
}

export function normalizeMultiEditInput(rawInput: unknown): UnknownRecord {
    const record = asRecord(rawInput) ?? {};
    const filePath =
        firstNonEmptyString(record.file_path) ??
        firstNonEmptyString(record.filePath) ??
        firstNonEmptyString(record.path) ??
        null;
    const rawEdits: unknown[] = Array.isArray(record.edits) ? record.edits : [];
    const edits = rawEdits.map((edit) => normalizeEditEntry(edit, filePath)).filter((e): e is UnknownRecord => !!e);
    return { ...record, ...(filePath ? { file_path: filePath } : {}), edits };
}

