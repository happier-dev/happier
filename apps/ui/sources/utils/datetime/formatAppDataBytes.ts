import { formatHappierDataBytes, formatHappierDataBytesParts } from '@happier-dev/plugin-ui/presentation';

import { getAppFormattingLocale } from './cachedIntlFormatters';

type ByteFormatOptions = Parameters<typeof formatHappierDataBytesParts>[1];

/** Bind the shared byte presentation to the App's effective locale. */
export function formatAppDataBytes(bytes: number, options: ByteFormatOptions): string {
    return formatHappierDataBytes(bytes, { ...options, locale: options.locale ?? getAppFormattingLocale() });
}

export function formatAppDataBytesParts(bytes: number, options: ByteFormatOptions): ReturnType<typeof formatHappierDataBytesParts> {
    return formatHappierDataBytesParts(bytes, { ...options, locale: options.locale ?? getAppFormattingLocale() });
}
