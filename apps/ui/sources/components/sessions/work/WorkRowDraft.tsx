import * as React from 'react';
import { Pressable } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { Icon } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { getExistingSessionDraftProjection, subscribeSessionDraft } from '@/sync/ops/sessionDrafts/sessionDraftRepository';
import { t } from '@/text';

import { useSessionWorkSources } from './sessionWorkSources';
import type { WorkItem } from './workProjection';

const subscribeToNothing = () => () => undefined;

/** What the person began to write to this helper and hasn't sent; empty when nothing waits. */
export function useWorkRowDraft(item: WorkItem): string {
    const scope = useSessionWorkSources()?.operationBinding?.scope;
    const sessionId = item.open.kind === 'session' ? item.open.sessionId : null;
    const subscribe = React.useCallback((listener: () => void) => scope && sessionId
        ? subscribeSessionDraft(scope, { kind: 'session', sessionId }, listener) : subscribeToNothing(), [scope, sessionId]);
    const read = () => {
        const draft = scope && sessionId ? getExistingSessionDraftProjection(scope, sessionId) : null;
        return draft?.listed ? draft.preview : '';
    };
    return React.useSyncExternalStore(subscribe, read, read);
}

/** Leads back to where those words stand. */
export function WorkRowDraft({ itemKey, words, onOpen }: Readonly<{ itemKey: string; words: string; onOpen: () => void }>) {
    const { theme } = useUnistyles();
    return <Pressable testID={`session-work-draft:${itemKey}`} accessibilityRole="button" style={styles.line} onPress={onOpen}>
        <Icon name="pencil-simple" size={13} color={theme.colors.text.secondary} />
        <Text variant="meta" numberOfLines={1} style={styles.words}>
            <Text variant="meta" style={styles.label}>{t('stepIn.notSentYet')}</Text>{` ${words}`}
        </Text>
    </Pressable>;
}

const styles = StyleSheet.create(theme => ({
    line: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s6, alignSelf: 'flex-start', maxWidth: '100%' },
    words: { color: theme.colors.text.secondary, flexShrink: 1 },
    label: { color: theme.colors.text.primary },
}));
