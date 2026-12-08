import { usePluginTranslation, type PluginTranslationValues } from '@happier-dev/plugin-ui';
import type { PreviewPartLabel } from '../preview.js';
import english from '../i18n/en.json' with { type: 'json' };

type ShortKey<Key> = Key extends `plugins.documentPreviews.${infer Tail}` ? Tail : never;
type CopyKey = ShortKey<keyof typeof english>;

export function useDocumentPreviewCopy() {
    const translate = usePluginTranslation();
    return (key: CopyKey, values?: PluginTranslationValues) => {
        const fullKey = `plugins.documentPreviews.${key}` as const;
        return translate(fullKey, english[fullKey], values);
    };
}

export function previewPartLabel(copy: ReturnType<typeof useDocumentPreviewCopy>, label: PreviewPartLabel): string {
    if (typeof label === 'string') return label;
    if (label.kind === 'document') return copy('document');
    return copy(label.kind, { number: label.number });
}
