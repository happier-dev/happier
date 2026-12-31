import * as React from 'react';
import { ScrollView, View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { createMorningBriefFixture } from '@/components/dev/workflows/morningBriefFixture';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { ItemList } from '@/components/ui/lists/ItemList';
import { HOME_WIDGET_BODY_ROWS } from '@/components/widgets/frame/WidgetFrame';
import { showMorningBriefSendSheet } from '@/components/workflows/brief/MorningBriefSendSheet';
import { showMorningBriefSheet } from '@/components/workflows/brief/MorningBriefSheet';
import { MorningBriefView, WhileYouWereAway } from '@/components/workflows/brief/MorningBriefView';
import type { MorningDigestV1 } from '@happier-dev/protocol/workflows/builtins/morningDigestProjection';
import { useActiveServerAccountScopeLifetime } from '@/sync/store/hooks';

const SCENES: Readonly<Record<string, Partial<MorningDigestV1>>> = {
    brief: {},
    whole: { gaps: [] },
    quiet: { needsYou: [], changes: [], usefulResults: [], gaps: [] },
};

/** Dev-only: the Morning brief in its states, with invented leads; `setup` and `send` open its two sheets. */
export function MorningBriefSpecimen({ scene = 'brief' }: Readonly<{ scene?: string }>) {
    const lifetime = useActiveServerAccountScopeLifetime();
    const now = Date.now();
    const brief = React.useMemo(() => createMorningBriefFixture(new Date().setHours(9, 0, 0, 0), SCENES[scene]), [scene]);
    const serverId = lifetime?.scope.serverId ?? 'specimen-home';
    const send = React.useCallback(() => { if (lifetime) showMorningBriefSendSheet({ brief, lifetime }); }, [brief, lifetime]);
    const opens = scene === 'setup' ? showMorningBriefSheet : scene === 'send' && lifetime ? send : null;
    React.useEffect(() => { opens?.(); }, [opens]);
    if (opens || scene === 'setup' || scene === 'send') return <View style={styles.page}><RoundButton size="small" title={scene} onPress={() => opens?.()} /></View>;
    if (scene === 'home') return <ItemList><WhileYouWereAway testID="specimen.home" brief={brief} serverId={serverId} now={now} limit={HOME_WIDGET_BODY_ROWS} onOpen={() => {}} /></ItemList>;
    return <ScrollView contentContainerStyle={styles.page}><MorningBriefView testID="specimen" brief={brief} serverId={serverId} now={now} onSend={send} /></ScrollView>;
}

const styles = StyleSheet.create((theme) => ({ page: { padding: theme.space.s16, alignItems: 'center' } }));
