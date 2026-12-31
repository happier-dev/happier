import * as React from 'react';
import { ScrollView, View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { SessionBotFace } from '@/components/sessions/bots/face/SessionBotFace';
import { AgentMarkGlyph } from '@/components/sessions/runs/ExecutionRunAgentMark';
import type { WaysPlace } from '@/components/sessions/ways/WaysMap';
import { WaysToHelpView, type WaysToHelpStep } from '@/components/sessions/ways/WaysToHelpView';
import { createWaysWhen } from '@/components/sessions/ways/waysToHelpSchedule';
import { WaysToHelpRow } from '@/components/sessions/ways/WaysToHelpRow';
import { WayToHelpCard } from '@/components/sessions/ways/WayToHelpCard';
import type { WayToHelp } from '@/components/sessions/ways/wayToHelp';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { SurfaceCard } from '@/components/ui/cards/SurfaceCard';
import { Icon } from '@/components/ui/icons/Icon';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemList } from '@/components/ui/lists/ItemList';
import { SidePaneInspectorSections } from '@/components/ui/lists/SidePaneInspectorSections';
import { formatTriggerSummary } from '@/components/workflows/triggers/formatTriggerSummary';
import { joinList } from '@/utils/text/joinList';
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
const NEXT_THURSDAY = Date.UTC(2027, 0, 7, 7);
const REPEAT_TIME_ZONE = 'Europe/Amsterdam';
const WORK = [{ id: 'photos', title: WAY.itemTitle }, { id: 'prices', title: 'Write the prices for the tall vase' }];

type Scene = Readonly<{ kind: WaysToHelpStep['kind']; sentry?: boolean; read?: WaysPlace['read']; session?: true; way?: WayToHelp; why?: 'unchanged' | 'no_work'; work?: number; problem?: string; on?: true; account?: () => string;
    /** Two more Sessions and a second Sentry source; `refusedOne`: that source can't be read. */
    several?: true; refusedOne?: true }>;
const SCENES: Readonly<Record<string, Scene>> = {
    ask: { kind: 'ask' },
    session: { kind: 'ask', session: true, sentry: false },
    one: { kind: 'ask', work: 1 },
    empty: { kind: 'ask', work: 0 },
    refused: { kind: 'ask', problem: 'This computer is not connected. Turn it on and try again.' },
    looking: { kind: 'looking' },
    found: { kind: 'found' },
    unread: { kind: 'found', read: 'refused' },
    several: { kind: 'ask', several: true },
    'several-looking': { kind: 'looking', several: true },
    'several-found': { kind: 'found', several: true, refusedOne: true },
    'several-nothing': { kind: 'nothing', why: 'unchanged', several: true, refusedOne: true },
    'several-when': { kind: 'when', several: true },
    'several-when-refused': { kind: 'when', several: true, refusedOne: true },
    nothing: { kind: 'nothing', why: 'unchanged' },
    quiet: { kind: 'nothing', why: 'no_work', read: 'refused' },
    failed: { kind: 'failed' },
    when: { kind: 'when' },
    change: { kind: 'when', on: true },
    shared: { kind: 'when', account: () => t('waysToHelp.theirs', { account: 'Pottery shop', owner: 'Sam' }) },
};

function SpecimenWindow({ scene, ...chrome }: Readonly<{ scene: Scene }> & CustomModalInjectedProps) {
    const [sentry, setSentry] = React.useState(scene.sentry ?? true);
    const [others, setOthers] = React.useState<Readonly<Record<string, boolean>>>({ office: true, orders: true, reports: false });
    const [workId, setWorkId] = React.useState<string | null>(scene.work === 0 ? null : scene.why === 'no_work' ? 'prices' : 'photos');
    const [message, setMessage] = React.useState(() => formatWorkSuggestionCopy(WAY).prompt);
    const [kind, setKind] = React.useState(scene.kind);
    const [when, setWhen] = React.useState(() => createWaysWhen('Europe/Amsterdam'));
    const work = WORK.slice(0, scene.work ?? 2);
    const chosen = work.find(item => item.id === workId);
    const read = kind === 'ask' || kind === 'when' ? undefined : kind === 'looking' ? 'reading' as const : 'complete' as const;
    const asking = kind === 'ask' || kind === 'when';
    const pick = (id: string) => asking ? { onChange: (next: boolean) => setOthers(current => ({ ...current, [id]: next })) } : {};
    const other = (id: string, name: string, detail: string): WaysPlace => ({ id: `session.${id}`, icon: <AgentMarkGlyph agentId="codex" size={20} />, name, detail, chosen: others[id] === true,
        ...(others[id] ? { read } : {}), ...pick(id) });
    const officeRefused = scene.refusedOne === true && others.office === true && kind !== 'ask' && kind !== 'looking';
    const places: WaysPlace[] = [
        { id: 'session', icon: <AgentMarkGlyph agentId="claude" size={20} />, name: SESSION, chosen: chosen !== undefined, read,
            detail: chosen ? t(chosen.id === 'photos' ? 'waysToHelp.workBlocked' : 'waysToHelp.workOpen', { item: chosen.title }) : t('waysToHelp.workNone') },
        ...(scene.several ? [other('orders', 'Autumn orders', t('waysToHelp.workOpen', { item: 'Answer the wholesale question' })), other('reports', 'Monthly report', t('waysToHelp.workOpen', { item: 'Add the September numbers' }))] : []),
        { id: 'sentry', icon: <HappierBrandMark brand={{ displayName: 'Sentry' }} externallyLabelled size="small" pixelSize={20} />, name: 'Sentry',
            ...(scene.several ? { detail: 'Shop', said: 'Sentry · Shop' } : { detail: t('waysToHelp.sentryDetail') }), chosen: sentry,
            read: scene.read ?? read, ...(kind === 'ask' || kind === 'when' ? { onChange: setSentry } : {}),
            ...(kind === 'when' && sentry ? { account: scene.account?.() ?? t('waysToHelp.yours', { account: 'Pottery shop' }) } : {}) },
        ...(scene.several ? [{ id: 'office', icon: <HappierBrandMark brand={{ displayName: 'Sentry' }} externallyLabelled size="small" pixelSize={20} />, name: 'Sentry', said: 'Sentry · Office', detail: 'Office',
            chosen: others.office === true && !(kind === 'when' && officeRefused), ...(others.office ? { read } : {}), ...pick('office'),
            ...(officeRefused ? { read: 'refused' as const, reason: t('plugins.triage.surface.failure.authentication') }
                : kind === 'when' && others.office ? { account: t('waysToHelp.theirs', { account: 'Pottery office', owner: 'Sam' }) } : {}) }] : []),
    ];
    const step: WaysToHelpStep = kind === 'when' ? { kind, when, on: scene.on === true, next: NEXT_THURSDAY, pending: null, onChangeWhen: setWhen, onSave: noop, onTurnOff: noop, onBack: scene.on ? null : () => setKind('ask') }
        : kind === 'looking' ? { kind, onStop: () => setKind('ask') }
        : kind === 'found' ? { kind, card: { way: scene.way ?? WAY, message, onChangeMessage: setMessage, pending: null, onStart: noop, onLater: noop, onNotAgain: noop, onOpenWork: noop } }
            : kind === 'nothing' ? { kind, why: scene.why ?? 'unchanged', onAgain: () => setKind('looking') }
                : kind === 'failed' ? { kind, message: t('waysToHelp.failedBody'), retry: { title: t('common.retry'), onPress: () => setKind('looking') } } : { kind: 'ask' };
    return <WaysToHelpView {...chrome} step={step} name={scene.session ? 'Happier' : 'Shop helper'} places={places} onMoreSessions={noop}
        work={work.length > 1 && workId ? [{ sessionId: 'session', title: scene.several ? SESSION : t('waysToHelp.work'), items: work, selectedId: workId, onSelect: setWorkId }] : []}
        face={scene.session ? <Icon name="sparkle" size={44} /> : <SessionBotFace facts={{ seed: 'shop-helper', face: null }} size={72} />}
        onTry={chosen ? () => setKind('looking') : null} onSchedule={() => setKind('when')} problem={scene.problem ?? null} />;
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
    if (scene === 'rows') return <ScrollView contentContainerStyle={styles.page}><View style={styles.pane}><ItemList><SidePaneInspectorSections>
        <ItemGroup title={t('sessionWork.automationsPane.suggestions')}><WaysToHelpRow onChoose={noop} /></ItemGroup>
        <ItemGroup title={t('sessionWork.automationsPane.suggestions')}><WaysToHelpRow onChoose={noop} repeating={{ summary: formatTriggerSummary({ kind: 'schedule', schedule: { kind: 'cron', scheduleExpr: '0 8 * * 4', everyMs: null, timezone: REPEAT_TIME_ZONE } }),
            sources: joinList([SESSION, 'Sentry']), on: true, pending: false, timeZone: REPEAT_TIME_ZONE, nextAt: NEXT_THURSDAY, last: { at: NEXT_THURSDAY - 7 * 86_400_000, title: t('waysToHelp.nothing') }, onToggle: noop, onChange: noop }} /></ItemGroup>
    </SidePaneInspectorSections></ItemList></View></ScrollView>;
    return <ScrollView contentContainerStyle={styles.page}><View style={styles.row}>
        {Object.entries(SCENES).map(([id, entry]) => <RoundButton key={id} size="small" display="secondary" title={id} onPress={() => open(entry)} />)}
    </View></ScrollView>;
}

const styles = StyleSheet.create((theme) => ({
    page: { padding: theme.space.s24, gap: theme.space.s24 },
    row: { flexDirection: 'row', flexWrap: 'wrap', gap: theme.space.s8 },
    pane: { width: '100%', maxWidth: 380 },
    column: { width: '100%', maxWidth: 660, gap: theme.space.s16 },
}));
