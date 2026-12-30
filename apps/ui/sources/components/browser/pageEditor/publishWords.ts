import type { PageEditorPublishState } from '@/sync/domains/browser/pageEdits/types';
import { t } from '@/text';

/** Who sees the page now, and that what is changed meanwhile stays with the person. */
export function publishStateWords(state: PageEditorPublishState): string {
    if (state === 'never') return t('pageEditor.onlyYou');
    return t('pageEditor.seenWhile', { who: t(state.audience === 'onlyUs' ? 'pageEditor.onlyUsSee' : state.audience === 'everybody' ? 'pageEditor.everybodySees' : 'pageEditor.someSee') });
}
