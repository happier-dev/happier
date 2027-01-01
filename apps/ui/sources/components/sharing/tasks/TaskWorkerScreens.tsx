import * as React from 'react';
import { Platform, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import type { TaskWorkerScreensProps } from '@happier-dev/plugin-ui/components';
import { HappierPressable } from '@happier-dev/plugin-ui/presentation';

import { ActivitySpinner } from '@/components/ui/feedback/ActivitySpinner';
import { Icon } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';

import { TaskSessionContent } from './TaskFollowing';
import { useTaskWorker } from './useTaskWorker';

type Worker = TaskWorkerScreensProps['workers'][number];

const BAR = 18, SHAPE = 0.63, WIDEST = 257;
/** The Session is laid out at this width and drawn as small as its window. */
const SESSION_WIDTH = 440;
/** A picture has no scrollbar: the transcript's own one falls outside the window. */
const SCROLLBAR = 10;

/** Each agent at work on a Task of a small job: its Session in a small window over the Task's name. Pressed, the Task opens. */
export function TaskWorkerScreens({ workers, scope }: Readonly<{ workers: readonly Worker[]; scope: ServerAccountScope }>) {
    const [room, setRoom] = React.useState(0);
    const phone = room < 560, gap = phone ? 8 : 13, columns = phone ? 3 : Math.max(4, workers.length);
    const width = Math.min(WIDEST, Math.floor((room - gap * (columns - 1)) / columns));
    return <View testID="task-worker-screens" style={[styles.row, { columnGap: gap }]} onLayout={event => setRoom(event.nativeEvent.layout.width)}>
        {room === 0 ? null : workers.map(worker => <WorkerScreen key={worker.key} worker={worker} scope={scope} width={width} />)}
    </View>;
}

function WorkerScreen({ worker: { title, sessionId, onOpen }, scope, width }: Readonly<{ worker: Worker; scope: ServerAccountScope; width: number }>) {
    const { theme } = useUnistyles();
    const claim = React.useMemo(() => ({ sessionId }), [sessionId]);
    const worker = useTaskWorker({ scope, claim });
    const height = Math.round(width * SHAPE), scale = width / (SESSION_WIDTH - SCROLLBAR);
    return <HappierPressable testID={`task-worker-screen:${sessionId}`} accessibilityRole="link" onPress={onOpen} style={{ width }}
        accessibilityLabel={`${title}, ${t('sessionWork.cameBack.person.agentOnIt')}`}>
        {/* A picture: on the web "none" alone lets a message that takes presses itself, and the Tab key, still reach inside. */}
        <View style={[styles.window, { height }]} pointerEvents="none" aria-hidden {...(Platform.OS === 'web' ? { inert: true } : {})}>
            <View style={styles.bar}><View style={styles.dot} /><View style={styles.dot} /><View style={styles.dot} /></View>
            {worker.kind === 'open' ? <View style={[styles.session, { width: SESSION_WIDTH, height: (height - BAR) / scale, transform: [{ scale }] }]}>
                <TaskSessionContent session={worker.session} transcriptViewport="livePreview" />
            </View> : <View style={styles.middle}>
                {worker.kind === 'closed' || worker.kind === 'locked' ? <Icon name="lock" size={16} color={theme.colors.text.secondary} /> : null}
            </View>}
        </View>
        <View style={styles.name}>
            <ActivitySpinner size="small" />
            <Text variant="body" emphasis="medium" numberOfLines={1} style={styles.title}>{title}</Text>
        </View>
    </HappierPressable>;
}

const styles = StyleSheet.create(theme => ({
    row: { flexDirection: 'row', flexWrap: 'wrap', rowGap: 14 },
    window: { overflow: 'hidden', borderRadius: 9, borderWidth: 1, borderColor: theme.colors.border.default, backgroundColor: theme.colors.surface.base },
    bar: { height: BAR, flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 8, backgroundColor: theme.colors.surface.inset },
    dot: { width: 5, height: 5, borderRadius: 3, backgroundColor: theme.colors.border.default },
    session: { transformOrigin: 'top left' },
    middle: { flex: 1, alignItems: 'center', justifyContent: 'center' },
    name: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 8 },
    title: { flexShrink: 1, minWidth: 0 },
}));
