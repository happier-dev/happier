import * as React from 'react';
import { ScrollView, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { ArtifactResultFactsLine } from '@/components/artifacts/ArtifactView';
import { ArtifactPictureFill } from '@/components/artifacts/useArtifactPicture';
import { ReturnedResults, type ReturnedResultsItem } from '@/components/results/ReturnedResults';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import type { RepeatResultCard } from '@/components/workflows/repeat/RepeatDeck';
import { RepeatResultEntry } from '@/components/workflows/repeat/RepeatResultButton';
import { describeRepeatResultFacts } from '@/components/workflows/repeat/RepeatResultOptions';
import { RepeatResultView, type RepeatResultStep, type RepeatResultTrial } from '@/components/workflows/repeat/RepeatResultView';
import { ResultMonthView } from '@/components/workflows/repeat/ResultMonthSheet';
import { describeRepeatEdition, readRepeatWord } from '@/components/workflows/repeat/repeatDates';
import type { RepeatResultForm } from '@/components/workflows/repeat/repeatResult';
import { RepeatCardMark } from '@/components/workflows/repeat/repeatResultCard';
import { Modal } from '@/modal';
import type { CustomModalInjectedProps } from '@/modal/types';
import type { ArtifactAudience } from '@/sync/domains/artifacts/artifactAudience';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import { useDeviceType } from '@/utils/platform/responsive';

const ZONE = 'Europe/Berlin';
const noop = () => {};
const page = (body: string, paper = '#fffdf9') => `<!doctype html><meta charset="utf-8"><style>body{margin:0;background:${paper};color:#3a2a1e;font:600 38px/48px system-ui}td,th{padding:9px 24px;border-bottom:2px solid #e4ddd1;font:500 28px/40px system-ui;text-align:left}th{background:#efe9df;font-weight:700}table{width:100%;border-collapse:collapse}i{display:block;height:40px;border-radius:8px;margin-top:22px}</style>${body}`;
const drawn = (html: string): RepeatResultCard['picture'] => ({ width }) => <ArtifactPictureFill picture={{ kind: 'page', html }} width={width} />;
const report = (title: string) => page(`<div style="padding:58px 70px">${title}<i style="background:#c67b5c"></i><i style="background:#7f9b7e;width:66%"></i><i style="background:#7f98b3;width:52%"></i></div>`);
const ORDERS = [['Day', 'What', 'Price'], ['2 Feb', 'Teapot', '€74.00'], ['2 Feb', 'Egg cup', '€14.00'], ['3 Feb', 'Breakfast mug', '€24.00'], ['3 Feb', 'Soup bowl', '€28.00'],
    ['4 Feb', 'Candle holder', '€22.00'], ['4 Feb', 'Planter', '€45.00'], ['5 Feb', 'Tall vase', '€62.00']] as const;

const KINDS: Readonly<Record<string, RepeatResultCard>> = {
    page: { title: 'Marketing in February', fact: 'Today', picture: drawn(report('Marketing<br>in February')) },
    sheet: { title: 'Orders in February', fact: 'Today', picture: drawn(page(`<table>${ORDERS.map((row, index) => `<tr>${row.map(cell => index ? `<td>${cell}</td>` : `<th>${cell}</th>`).join('')}</tr>`).join('')}</table>`)) },
    design: { title: 'Best of February', fact: 'Today', picture: drawn(page('<div style="padding:60px 48px;font-size:60px;line-height:68px">Best of<br>February<div style="position:absolute;left:430px;top:160px;width:300px;height:300px;border-radius:50%;background:#fbf6ee"></div></div>', '#e8cf8d')) },
    plain: { title: 'Bookings for February', fact: 'Today', picture: () => <RepeatCardMark icon="file-text" lines={['2 Feb 74.00 Teapot', '2 Feb 14.00 Egg cup', '3 Feb 24.00 Breakfast mug', '3 Feb 28.00 Soup bowl', '4 Feb 22.00 Candle holder']} /> },
};
const EXAMPLE: RepeatResultCard = { title: 'Marketing so far', fact: 'Today', picture: drawn(report('Marketing<br>1 to 5 March')) };
const FORM = {
    enabled: true,
    project: null,
    when: { kind: 'schedule', schedule: { repeat: 'monthlyWeekday', ordinal: 'first', day: 1, hour: 9, minute: 0 }, expression: '', timezone: ZONE },
    then: { kind: 'sendPrompt', prompt: 'Tell me how our marketing went last month: the newsletter, Instagram and Google Ads, with orders and cost for each.' },
} as unknown as RepeatResultForm;
const WEEKLY = { ...FORM, when: { ...FORM.when, schedule: { repeat: 'weekly', day: 1, hour: 9, minute: 0 } } } as unknown as RepeatResultForm;
const MONTHLY_DATES = ['2026-04-06', '2026-05-04', '2026-06-01'].map(day => Date.parse(`${day}T07:00:00Z`));
const WEEKLY_DATES = ['2026-03-09', '2026-03-16', '2026-03-23'].map(day => Date.parse(`${day}T08:00:00Z`));
const SOURCES = [{ name: 'Little Kiln shop', icon: 'storefront' }, { name: 'newsletter.csv', icon: 'file' }, { name: 'ads.csv', icon: 'file' }];
const PERIOD = { startDate: '2026-03-01', endDate: '2026-03-05' };
const MONTHS = ['2026-01', '2025-12', '2025-11', '2025-10', '2025-09', '2025-08'];

type Scene = Readonly<{ step?: RepeatResultStep; trial?: RepeatResultTrial; form?: RepeatResultForm; dates?: readonly number[]; status?: string; problem?: string; month?: 'known' | 'unknown' }>;
const SCENES: Readonly<Record<string, Scene>> = {
    ask: {},
    making: { trial: { kind: 'making', period: PERIOD, onStop: noop } },
    example: { trial: { kind: 'made', period: PERIOD, result: EXAMPLE, onOpen: noop } },
    nothing: { trial: { kind: 'made', period: PERIOD, result: null, onOpen: noop } },
    on: { step: 'on' },
    change: { step: 'change' },
    week: { form: WEEKLY, dates: WEEKLY_DATES },
    failed: { status: 'This computer is not connected. Turn it on and try again.' },
    invalid: { dates: [], problem: 'This time doesn’t work. Check the schedule.' },
    month: { month: 'known' },
    monthUnknown: { month: 'unknown' },
};

const MADE = (id: string, title: string): ReturnedResultsItem => ({ key: id, testID: `specimen-result:${id}`, onOpen: () => true,
    reference: { kind: 'artifact', artifactId: id, bodyVersion: 1, title, mime: 'text/html' } });
const EARLIER = [MADE('january', 'Marketing in January')], NEWEST = [MADE('february', 'Marketing in February')];
const OPENED = { id: 'february', title: 'Marketing in February', isDecrypted: true, header: { kind: 'html', mime: 'text/html', title: 'Marketing in February' }, headerVersion: 1, bodyVersion: 1, seq: 1,
    createdAt: Date.now(), updatedAt: Date.now() } satisfies DecryptedArtifact;
const ONLY_ME: ArtifactAudience = { shared: false, team: null, grants: [], publicLink: false };

/** The chat with two results, and the newer one opened: its page, and under it what it is and who can see it. */
function ChatScene() {
    const wide = useDeviceType() !== 'phone';
    const [width, setWidth] = React.useState(0);
    return <View style={wide ? styles.beside : styles.below}>
        <View style={styles.chat}>
            <ReturnedResults items={EARLIER} serverId={null} />
            <ReturnedResults items={NEWEST} serverId={null} footer={<RepeatResultEntry on={null} onPress={noop} />} />
        </View>
        <View style={styles.opened} onLayout={event => setWidth(event.nativeEvent.layout.width)}>
            <View style={[styles.picture, { height: width * 0.56 }]}>{width > 0 ? KINDS.page!.picture({ width, height: width * 0.56 }) : null}</View>
            <ArtifactResultFactsLine artifact={OPENED} collaboration={null} earlier={false} openThreadList={noop} audience={ONLY_ME} />
        </View>
    </View>;
}

function useFacts() {
    const { theme } = useUnistyles();
    return React.useMemo(() => describeRepeatResultFacts({ machineName: 'Nora’s laptop', machineWaits: true, agent: 'Claude', agentId: 'claude', color: theme.colors.text.secondary }), [theme]);
}

function SpecimenWindow({ scene, result, ...chrome }: Readonly<{ scene: Scene; result: RepeatResultCard }> & CustomModalInjectedProps) {
    const [step, setStep] = React.useState(scene.step ?? 'ask');
    const [form, setForm] = React.useState(scene.form ?? FORM);
    const [trial, setTrial] = React.useState<RepeatResultTrial | null>(scene.trial ?? null);
    const facts = useFacts();
    if (scene.month) return <ResultMonthView {...chrome} result={result} covered={scene.month === 'known' ? '2026-02' : null} sources={SOURCES} months={MONTHS} facts={facts} making={false} status={null} canMake onMake={chrome.onClose} />;
    return <RepeatResultView {...chrome} step={step} onStep={setStep} result={result} form={form} onChange={setForm}
        onChangeWhen={when => setForm(current => ({ ...current, when }))} dates={scene.dates ?? (readRepeatWord(form.when) === 'month' ? MONTHLY_DATES : WEEKLY_DATES)}
        datesProblem={scene.problem ?? null} trial={trial} onMakeNow={() => setTrial({ kind: 'making', period: PERIOD, onStop: () => setTrial(null) })}
        sources={SOURCES} sessionId="marketing" sessionTitle="Marketing report" chatProject={null} machineName="Nora’s laptop" machineWaits facts={facts} pending={null} problem={scene.status ?? null} status={null}
        canSave={!scene.problem} onSave={() => setStep('on')} onTurnOff={chrome.onClose} />;
}

/** Dev-only: "One like this every month?" and "Which month?" in each of their states, for each kind of result. */
export function RepeatResultSpecimen({ scene, kind }: Readonly<{ scene?: string; kind?: string }>) {
    const open = React.useCallback((next: Scene, result: RepeatResultCard) => Modal.show({ component: SpecimenWindow, webPlacement: 'top', props: { scene: next, result },
        chrome: { kind: 'card', header: 'question', phonePresentation: 'sheet', scrollHost: 'bounded', bodyScroll: 'auto', dimensions: { size: 'md' }, testID: 'repeat-result' } }), []);
    React.useEffect(() => { if (scene && SCENES[scene]) open(SCENES[scene], KINDS[kind ?? 'page'] ?? KINDS.page!); }, [kind, open, scene]);
    if (scene === 'chat') return <ScrollView contentContainerStyle={styles.page}><ChatScene /></ScrollView>;
    return <ScrollView contentContainerStyle={styles.page}>
        <View style={styles.row}>
            {Object.entries(SCENES).map(([id, entry]) => <RoundButton key={id} size="small" display="secondary" title={id} onPress={() => open(entry, KINDS[kind ?? 'page'] ?? KINDS.page!)} />)}
        </View>
        <View style={styles.chat}>
            <RepeatResultEntry on={null} onPress={() => open(SCENES.ask!, KINDS.page!)} />
            <RepeatResultEntry on={{ word: 'month', next: describeRepeatEdition(MONTHLY_DATES[0]!, ZONE, true) }} onPress={() => open(SCENES.change!, KINDS.page!)} />
        </View>
    </ScrollView>;
}

const styles = StyleSheet.create((theme) => ({
    page: { padding: theme.space.s24, gap: theme.space.s24 },
    row: { flexDirection: 'row', flexWrap: 'wrap', gap: theme.space.s8 },
    chat: { width: '100%', maxWidth: 580, gap: theme.space.s16 },
    beside: { flexDirection: 'row', gap: theme.space.s32 },
    below: { gap: theme.space.s32 },
    opened: { flex: 1, minWidth: 0, maxWidth: 520, gap: theme.space.s16 },
    picture: { overflow: 'hidden', borderRadius: theme.borderRadius.lg, borderWidth: 1, borderColor: theme.colors.border.default },
}));
