import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import type { ArtifactReturnedV1 } from '@happier-dev/protocol/artifacts/artifactReturnedV1';

import { ArtifactPicturePreview } from '@/components/artifacts/ArtifactCardPreview';
import { presentReturnedResult, readReturnedArtifactReference } from '@/components/results/returnedResult';
import type { ReturnedResultRow } from '@/components/results/useReturnedResults';
import { Icon, type IconName } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { useArtifact } from '@/sync/domains/state/storage';
import { formatCalendarDayAge } from '@/sync/domains/session/listing/sessionListDateGroups';
import type { RepeatPictureSize, RepeatResultCard } from './RepeatDeck';

/** The conversation that made this result and would make the next ones. A person's own snapshot has none. */
export function readRepeatSessionId(returned: ArtifactReturnedV1): string | null {
    if (returned.by.kind === 'workflow_run' && returned.forSessionId) return returned.forSessionId;
    return returned.by.kind === 'session' ? returned.by.id : returned.by.kind === 'account' ? null : returned.by.sessionId ?? null;
}

/** A result as the card in front: the preview of exactly the version that came back. */
export function describeRepeatResultCard(row: Pick<ReturnedResultRow, 'artifact' | 'serverId' | 'returned' | 'returnedVersion'>, nowMs: number): RepeatResultCard {
    const { icon, title } = presentReturnedResult(readReturnedArtifactReference(row.artifact));
    const entry = { serverId: row.serverId, artifactId: row.artifact.id, bodyVersion: row.returnedVersion };
    return { title, fact: formatCalendarDayAge(row.returned.at, nowMs), picture: (size) => <CardPicture entry={entry} icon={icon} size={size} /> };
}

function CardPicture(props: Readonly<{ entry: React.ComponentProps<typeof ArtifactPicturePreview>['entry']; icon: IconName; size: RepeatPictureSize }>) {
    return <ArtifactPicturePreview entry={props.entry} held={useArtifact(props.entry.artifactId)} small={props.size} fallback={<RepeatCardMark icon={props.icon} />} />;
}

/** A result without a picture: the mark of its kind on the quiet band, and what its first lines say when they are known. */
export function RepeatCardMark(props: Readonly<{ icon: IconName; lines?: readonly string[] }>) {
    const { theme } = useUnistyles();
    return <View style={styles.mark}>
        <Icon name={props.icon} size={26} color={theme.colors.text.secondary} />
        {props.lines?.length ? <View style={styles.lines}>{props.lines.map((line, index) => <Text key={index} variant="micro" numberOfLines={1} style={styles.lineText}>{line}</Text>)}</View> : null}
    </View>;
}

const styles = StyleSheet.create((theme) => ({
    mark: { flex: 1, paddingTop: 18, paddingLeft: 16, backgroundColor: theme.colors.surface.inset },
    lines: { marginTop: 12 },
    lineText: { lineHeight: 17, color: theme.colors.text.secondary, fontVariant: ['tabular-nums'] },
}));
