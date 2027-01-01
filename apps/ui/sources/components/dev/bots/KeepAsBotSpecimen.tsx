import * as React from 'react';
import { ScrollView, View } from 'react-native';
import type { SessionBotFaceV1 } from '@happier-dev/protocol/sessions/identity/sessionBotV1';
import { StyleSheet } from 'react-native-unistyles';

import { applyBotFacePickerGesture, surpriseBotFaceShape } from '@/components/sessions/bots/BotFacePicker';
import { KEEP_AS_BOT_CHROME } from '@/components/sessions/bots/keep/KeepAsBotDialog';
import { KeepAsBotView, type KeepAsBotViewProps } from '@/components/sessions/bots/keep/KeepAsBotView';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Modal } from '@/modal';
import type { CustomModalInjectedProps } from '@/modal/types';
import { t } from '@/text';

type Scene = Pick<KeepAsBotViewProps, 'chatName' | 'facts' | 'computerName' | 'computerWaits' | 'problem'>;

/** Built when it opens, so its words follow the chosen language. */
const SCENES: Readonly<Record<string, () => Scene>> = {
    laptop: () => ({ chatName: 'Marketing report', computerName: 'Nora’s laptop', computerWaits: true, problem: null,
        facts: [{ icon: 'folder', text: t('bots.keep.project', { name: 'Little Kiln' }) }] }),
    crew: () => ({ chatName: 'Release 3.0', computerName: 'devbox', computerWaits: false, problem: null,
        facts: [{ icon: 'file-text', text: t('bots.keep.instructions') }, { icon: 'folder', text: t('bots.keep.folder', { name: 'app' }) },
            { icon: 'users', text: t('bots.keep.crew', { name: 'Release 3.0' }) }, { icon: 'bell', text: t('bots.keep.follows') }] }),
    bare: () => ({ chatName: 'Which glaze holds in the dishwasher, and how do I test it at home?', computerName: null, computerWaits: false, problem: null, facts: [] }),
    refused: () => ({ ...SCENES.laptop!(), problem: t('bots.refused') }),
};

function SpecimenWindow({ scene, ...chrome }: Readonly<{ scene: string }> & CustomModalInjectedProps) {
    const [facts] = React.useState(() => (SCENES[scene] ?? SCENES.laptop!)());
    const [face, setFace] = React.useState<SessionBotFaceV1 | null>(null);
    return <KeepAsBotView {...chrome} {...facts} seed={scene} face={face} pending={false} onKeep={chrome.onClose}
        onAnotherFace={() => setFace(current => applyBotFacePickerGesture(current, scene, { kind: 'surprise', shape: surpriseBotFaceShape() }))} />;
}

const open = (scene: string) => Modal.show({ component: SpecimenWindow, webPlacement: 'top', chrome: KEEP_AS_BOT_CHROME, props: { scene } });

/** Dev-only: "Keep it as a Bot?" for the kinds of chat it is opened from. */
export function KeepAsBotSpecimen({ scene }: Readonly<{ scene?: string }>) {
    React.useEffect(() => { if (scene && SCENES[scene]) open(scene); }, [scene]);
    return <ScrollView contentContainerStyle={styles.page}><View style={styles.row}>
        {Object.keys(SCENES).map(id => <RoundButton key={id} size="small" display="secondary" title={id} onPress={() => open(id)} />)}
    </View></ScrollView>;
}

const styles = StyleSheet.create((theme) => ({
    page: { padding: theme.space.s24 },
    row: { flexDirection: 'row', flexWrap: 'wrap', gap: theme.space.s8 },
}));
