import { decodeBase64, encodeBase64 } from '@/encryption/base64';
import { t } from '@/text';

const sharedUtf8Encoder = new TextEncoder();
const sharedUtf8Decoder = new TextDecoder();
import type { SkillFileInputV1 } from '@happier-dev/protocol/prompts/library/skills/skillActionSchemasV1';

/** A text file as a `skills.*` file input (the bundle's base64 carrier). */
export function skillTextFile(path: string, text: string, unixMode?: number | null): SkillFileInputV1 {
    return { path, contentKind: 'utf8', contentBase64: encodeBase64(sharedUtf8Encoder.encode(text)),
        ...(unixMode != null ? { unixMode } : {}) };
}

export function readSkillText(contentBase64: string): string {
    return sharedUtf8Decoder.decode(decodeBase64(contentBase64));
}

/** A file whose mode carries an exec bit runs as a script (IR-7, the bundle's one carrier). */
export function isSkillScript(unixMode: number | undefined | null): boolean {
    return unixMode != null && (unixMode & 0o111) !== 0;
}

export function formatSkillFileMode(unixMode: number | undefined | null): string | undefined {
    if (unixMode == null) return undefined;
    const mode = `0o${unixMode.toString(8)}`;
    return isSkillScript(unixMode) ? `${mode} · ${t('botTemplateRecipient.executable')}` : mode;
}
