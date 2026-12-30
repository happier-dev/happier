import * as React from 'react';
import { ScrollView, View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { SessionBotFace } from '@/components/sessions/bots/face/SessionBotFace';
import { AgentMarkGlyph } from '@/components/sessions/runs/ExecutionRunAgentMark';
import type { WaysPlace } from '@/components/sessions/ways/WaysMap';
import { WaysToHelpView, type WaysToHelpStep } from '@/components/sessions/ways/WaysToHelpView';
import { WayToHelpCard } from '@/components/sessions/ways/WayToHelpCard';
import type { WayToHelp } from '@/components/sessions/ways/wayToHelp';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { SurfaceCard } from '@/components/ui/cards/SurfaceCard';
import { Icon } from '@/components/ui/icons/Icon';
import { HappierBrandMark } from '@/components/ui/media/HappierBrandMark';
import { Modal } from '@/modal';
import type { CustomModalInjectedProps } from '@/modal/types';
import { formatWorkSuggestionCopy } from '@/sync/ops/actions/workSuggestionCopy';
import { t } from '@/text';

const noop = () => {};
const SESSION = 'Spring catalogue';
const WAY: WayToHelp = { itemTitle: 'Upload the new product photos', sessionTitle: SESSION, reason: { kind: 'item_blocked', statusReason: null, sinceMs: Date.now() - 50 * 60_000 },
    observedAtMs: Date.now() - 50 * 60_000, read: null, state: 'open' };
const UNREAD: WayToHelp = { ...WAY, reason: { kind: 'item_blocked', statusReason: 'usageLimited', sinceMs: WAY.observedAtMs }, read: { pluginId: 'happier.sentry', coverage: 'refused' } };
const WORK = [{ id: 'photos', title: WAY.itemTitle }, { id: 'prices', title: 'Write the prices for the tall vase' }];

type Scene = Readonly<{ kind: WaysToHelpStep['kind']; sentry?: boolean; read?: WaysPlace['read']; session?: true; way?: WayToHelp; why?: 'unchanged' | 'no_work'; work?: number; problem?: string }>;
const SCENES: Readonly<Record<string, Scene>> = {
    ask: { kind: 'ask' },
    session: { kind: 'ask', session: true, sentry: false },
    one: { kind: 'ask', work: 1 },
    empty: { kind: 'ask', work: 0 },
    refused: { kind: 'ask', problem: 'This computer is not connected. Turn it on and try again.' },
    looking: { kind: 'looking' },
    found: { kind: 'found' },
    unread: { kind: 'found', way: UNREAD, read: 'refused' },
    nothing: { kind: 'nothing', why: 'unchanged' },
    quiet: { kind: 'nothing', why: 'no_work', read: 'refused' },
    failed: { kind: 'failed' },
};

function SpecimenWindow({ scene, ...chrome }: Readonly<{ scene: Scene }> & CustomModalInjectedProps) {
    const [sentry, setSentry] = React.useState(scene.sentry ?? true);
    const [workId, setWorkId] = React.useState<string | null>(scene.work === 0 ? null : scene.why === 'no_work' ? 'prices' : 'photos');
    const [message, setMessage] = React.useState(() => formatWorkSuggestionCopy(WAY).prompt);
    const [kind, setKind] = React.useState(scene.kind);
    const work = WORK.slice(0, scene.work ?? 2);
    const chosen = work.find(item => item.id === workId);
    const read = kind === 'ask' ? undefined : kind === 'looking' ? 'reading' as const : 'complete' as const;
    const places: WaysPlace[] = [
        { id: 'session', icon: <AgentMarkGlyph agentId="claude" size={20} />, name: SESSION, chosen: chosen !== undefined, read,
            detail: chosen ? t(chosen.id === 'photos' ? 'waysToHelp.workBlocked' : 'waysToHelp.workOpen', { item: chosen.title }) : t('waysToHelp.workNone') },
        { id: 'sentry', icon: <HappierBrandMark brand={{ displayName: 'Sentry' }} externallyLabelled size="small" pixelSize={20} />, name: 'Sentry', detail: t('waysToHelp.sentryDetail'), chosen: sentry,
            read: scene.read ?? read, ...(kind === 'ask' ? { onChange: setSentry } : {}) },
    ];
    const step: WaysToHelpStep = kind === 'looking' ? { kind, onStop: () => setKind('ask') }
        : kind === 'found' ? { kind, card: { way: scene.way ?? WAY, message, onChangeMessage: setMessage, pending: null, onStart: noop, onLater: noop, onNotAgain: noop, onOpenWork: noop } }
            : kind === 'nothing' ? { kind, why: scene.why ?? 'unchanged', onAgain: () => setKind('looking') }
                : kind === 'failed' ? { kind, message: t('waysToHelp.failedBody'), retry: { title: t('common.retry'), onPress: () => setKind('looking') } } : { kind: 'ask' };
    return <WaysToHelpView {...chrome} step={step} name={scene.session ? 'Happier' : 'Shop helper'} places={places} work={work} workId={workId} onChangeWork={setWorkId}
        face={scene.session ? <Icon name="sparkle" size={44} /> : <SessionBotFace facts={{ seed: 'shop-helper', face: null }} size={72} />}
        onTry={chosen ? () => setKind('looking') : null} onSchedule={noop} problem={scene.problem ?? null} />;
}

function CardSpecimen({ way }: Readonly<{ way: WayToHelp }>) {
    const [message, setMessage] = React.useState(() => formatWorkSuggestionCopy(way).prompt);
    return <SurfaceCard><WayToHelpCard testID={`specimen.${way.state}`} way={way} message={message} onChangeMessage={setMessage} pending={null}
        onStart={noop} onLater={noop} onNotAgain={noop} onOpenWork={noop} /></SurfaceCard>;
}

/** Dev-only: "Where may I look?" in each of its states, and the one card on its own. */
export function WaysToHelpSpecimen({ scene }: Readonly<{ scene?: string }>) {
    const open = React.useCallback((next: Scene) => Modal.show({ component: SpecimenWindow, webPlacement: 'top', props: { scene: next },
        chrome: { kind: 'card', header: 'question', phonePresentation: 'sheet', scrollHost: 'bounded', bodyScroll: 'auto', dimensions: { size: 'md' }, testID: 'ways-to-help' } }), []);
    React.useEffect(() => { if (scene && SCENES[scene]) open(SCENES[scene]); }, [open, scene]);
    if (scene === 'cards') return <ScrollView contentContainerStyle={styles.page}><View style={styles.column}>
        <CardSpecimen way={WAY} /><CardSpecimen way={UNREAD} /><CardSpecimen way={{ ...WAY, state: 'linked' }} /><CardSpecimen way={{ ...WAY, state: 'settled' }} />
    </View></ScrollView>;
    return <ScrollView contentContainerStyle={styles.page}><View style={styles.row}>
        {Object.entries(SCENES).map(([id, entry]) => <RoundButton key={id} size="small" display="secondary" title={id} onPress={() => open(entry)} />)}
    </View></ScrollView>;
}

const styles = StyleSheet.create((theme) => ({
    page: { padding: theme.space.s24, gap: theme.space.s24 },
    row: { flexDirection: 'row', flexWrap: 'wrap', gap: theme.space.s8 },
    column: { width: '100%', maxWidth: 660, gap: theme.space.s16 },
}));
