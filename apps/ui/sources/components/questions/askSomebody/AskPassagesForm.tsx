import * as React from 'react';

import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { SelectionCheckGlyph } from '@/components/ui/selection/SelectionCheckGlyph';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { t } from '@/text';

import type { QuestionContextPassagesState } from './useQuestionContextPassages';

/** What was said in the asking chat, to send along piece by piece; the chat itself stays with the person. */
export function AskPassagesForm({ state, picked, onToggle }: Readonly<{
    state: QuestionContextPassagesState;
    picked: readonly string[];
    onToggle: (text: string) => void;
}>) {
    if (state.status === 'loading') return <SurfaceStateCard size="line" kind="loading" title={t('common.loading')} />;
    if (state.status === 'unavailable') return <SurfaceStateCard size="line" kind="unavailable" title={t('common.unavailable')} />;
    const { passages } = state;
    if (passages.length === 0) return <SurfaceStateCard size="line" kind="empty" title={t('askSomebody.passagesEmpty')} />;
    return <ItemGroup>
        {passages.map(({ id, text }) => {
            const checked = picked.includes(text);
            return <Item key={id} testID={`ask-somebody.passage.${id}`} title={text} titleLines={4}
                leftElement={<SelectionCheckGlyph state={checked ? 'checked' : 'unchecked'} />}
                accessibilityRole="checkbox" accessibilityChecked={checked} showChevron={false} onPress={() => onToggle(text)} />;
        })}
    </ItemGroup>;
}
