import * as React from 'react';
import { Pressable, useWindowDimensions, View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { useAttachmentDraftManager } from '@/components/sessions/attachments/useAttachmentDraftManager';
import { openPagePublish } from '@/components/browser/pageEditor/openPagePublish';
import { PageEditorNotReady, PageEditorPolicy } from '@/components/browser/pageEditor/PageEditorNotice';
import { PageEditorPanel } from '@/components/browser/pageEditor/PageEditorPanel';
import { PageEditorPhoneBar, PageEditorRow } from '@/components/browser/pageEditor/PageEditorRow';
import { usePageEditorScreen } from '@/components/browser/pageEditor/pageEditorScreen';
import { PageEditorFoot } from '@/components/browser/pageEditor/PageEditorFoot';
import { PageEditorStage } from '@/components/browser/pageEditor/PageEditorStage';
import { PageLookBar, PageLookFoot } from '@/components/browser/pageEditor/PageLook';
import { PageEventPanel } from '@/components/browser/pageEditor/PageEventPanel';
import { Text } from '@/components/ui/text/Text';
import type { PageEditor, PageEditorAuthor, PageEditorEntry, PageEditorPart, PageEditorPreviewResult, PageEditorRect, PageEditorSelection } from '@/sync/domains/browser/pageEdits/types';
import { createPageEditorVersions } from '@/sync/domains/browser/pageEdits/versions';
import { t } from '@/text';

export const PAGE_EDITOR_STATES = ['empty', 'part', 'part-text', 'changes', 'code', 'code-css', 'working', 'answer', 'needs-code', 'publish-unchecked', 'count-unchecked', 'publish-private', 'count-private', 'live', 'chrome', 'strange', 'opening', 'unclear', 'policy', 'scripts', 'styles', 'scripts-styles', 'round', 'round-styles', 'publish', 'publish-flag', 'publish-lost', 'publish-again', 'publish-named', 'count', 'count-new', 'count-tried', 'count-form', 'count-already', 'count-find', 'count-found', 'count-none', 'look', 'look-some'] as const;
export type PageEditorSpecimenState = (typeof PAGE_EDITOR_STATES)[number];

const PERSON: PageEditorAuthor = { kind: 'person', accountId: 'account-jule' };
const AGENT = { kind: 'agent', sessionId: 'session-1', agentId: 'claude', turnId: 'turn-1' } satisfies PageEditorAuthor;
const COLOURS = ['rgb(58, 42, 30)', 'rgb(181, 70, 46)', 'rgb(88, 128, 80)', 'rgb(70, 104, 136)', 'rgb(209, 122, 50)', 'rgb(255, 255, 250)', 'rgb(240, 225, 203)'];
const at = (selector: string) => ({ kind: 'selector', selector, matchCount: 1 }) as const;
const part = (kind: PageEditorPart['kind'], selector: string, words: string | null, styles: PageEditorPart['styles'], more: Partial<PageEditorPart> = {}): Omit<PageEditorPart, 'rect'> => ({
    kind, tag: kind, partName: null, target: at(selector), words, styles, fallback: null, matchCount: 1, parents: [], pageColors: COLOURS, linkAddress: null, imageAddress: null, sameParts: 1, previous: null, next: null, ...more,
});
const PARTS = {
    title: part('heading', 'main > h1', 'Teapot', { 'font-size': '34px', 'font-weight': '700', color: COLOURS[0]!, margin: '0px 0px 12px' }, { next: { kind: 'text', tag: 'p', partName: null, target: at('.lead') } }),
    lead: part('text', '.lead', 'White glaze, 0.9 litres. Enough for four cups.', { 'font-size': '15px', 'font-weight': '400', color: COLOURS[0]! }),
    button: part('button', '.buy', 'Add to basket', { 'font-size': '15px', 'border-radius': '10px', padding: '14px 24px', 'line-height': '18px', color: COLOURS[5]!, 'background-color': COLOURS[0]! },
        { previous: { kind: 'text', tag: 'p', partName: null, target: at('.lead') }, next: { kind: 'link', tag: 'a', partName: null, target: at('.ask') } }),
    link: part('link', '.ask', 'Ask about this piece', { 'font-size': '15px', color: COLOURS[0]! }, { linkAddress: '/ask?piece=teapot', sameParts: 4 }),
    form: part('form', '#newsletter', null, { 'font-size': '15px', 'background-color': COLOURS[6]! }, { target: { kind: 'id', id: 'newsletter', matchCount: 1 } }),
};
const PARTS_IN_B = {
    title: { ...PARTS.title, words: 'A pot for slow mornings' },
    link: { ...PARTS.link, words: 'Ask us about this pot', target: at('.ask-b') },
};
type PartName = keyof typeof PARTS;
const entry = (id: string, by: PageEditorAuthor, name: PartName | null, payload: PageEditorEntry['payload'], more: Partial<PageEditorEntry> = {}): PageEditorEntry => ({ id, by, hidden: false, device: 'both', partKind: name ? PARTS[name].kind : null, partName: null, payload, ...more });
const ENTRIES: readonly PageEditorEntry[] = [
    entry('words', AGENT, 'title', { kind: 'text', target: at('main > h1'), text: 'A teapot for slow mornings' }),
    entry('lead', AGENT, 'lead', { kind: 'text', target: at('.lead'), text: 'Holds four cups. Comes wrapped, with a card you can write on.' }),
    entry('fill', PERSON, 'button', { kind: 'style', target: at('.buy'), property: 'background-color', value: COLOURS[1]! }),
    entry('corners', PERSON, 'button', { kind: 'style', target: at('.buy'), property: 'border-radius', value: '24px' }, { device: 'phones' }),
    entry('button', AGENT, 'button', { kind: 'text', target: at('.buy'), text: 'Take it home' }),
    entry('css', PERSON, null, { kind: 'css', text: '.buy:hover {\n  transform: translateY(-1px);\n}' }),
    entry('gift', AGENT, null, { kind: 'script', start: "// From €60 on a mug is a present\nconst price = document.querySelector('.price');\nconst now = Number(price.textContent.slice(1));\nconst box = document.createElement('div');\nbox.className = 'gift';\nbox.textContent = now < 60\n  ? '€' + (60 - now) + ' more, and a mug is yours'\n  : 'A mug is your present';\ndocument.querySelector('.buy').before(box);", cleanup: "document.querySelector('.gift')?.remove();" }, { partName: 'Gift counter' }),
    entry('watchers', AGENT, null, { kind: 'script', start: 'await count();', cleanup: '' }, { partName: 'How many look at it' }),
];
const PREVIEW: Record<string, PageEditorPreviewResult> = { gift: { kind: 'applied' }, watchers: { kind: 'scriptError' } };

const drawn = (title: string, fill: string, corner: number) => `data:image/svg+xml;utf8,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="800" height="600"><rect width="800" height="600" fill="#f0e1cb"/><rect x="40" y="60" width="340" height="340" rx="12" fill="#d17a32" opacity=".4"/><text x="420" y="130" font-family="sans-serif" font-weight="700" font-size="26" fill="#3a2a1e">${title}</text><rect x="420" y="230" width="170" height="52" rx="${corner}" fill="${fill}"/></svg>`)}`;

function store<T extends PageEditorRect | PageEditorPart>() {
    let rect: T | null = null;
    const listeners = new Set<() => void>();
    return { getSnapshot: () => rect, subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; }, set: (next: T | null) => { rect = next; listeners.forEach((listener) => listener()); } };
}

/** The page editor over a drawn shop page: every state without a Browser, a Home or an agent (lab agents-at-work-1227, stories 14 and 15). */
export function PageEditorSpecimen({ state }: Readonly<{ state: PageEditorSpecimenState }>) {
    const phone = useWindowDimensions().width < 600;
    const counting = state.startsWith('count');
    // Another round goes on from B: the wish and B's picture wait in the field.
    const round = state.startsWith('round');
    const looking = state === 'look' ? { versionId: 'a', us: true, names: [], share: 0 } : state === 'look-some' ? { versionId: 'a', us: true, names: [], share: 10 } : null;
    const [source] = React.useState(() => createPageEditorVersions([{ id: 'a', entries: counting || ['empty', 'part', 'part-text'].includes(state) ? [] : ENTRIES }, ...(round ? [{ id: 'b' as const, entries: ENTRIES }] : [])]));
    const snapshot = React.useSyncExternalStore(source.subscribe, source.getSnapshot, source.getSnapshot);
    const [stores] = React.useState(() => ({ selected: store<PageEditorRect>(), hover: store<PageEditorPart>() }));
    const [selected, setSelected] = React.useState<PageEditorPart | null>(null);
    const [tries, setTries] = React.useState(0);
    const [putAway, setPutAway] = React.useState<string | null>(null);
    const [told, setTold] = React.useState(false);
    // What is counted belongs to the page as it is pressed, today's or the tested one, not to a version of this draft.
    const [shown, setShown] = React.useState<PageEditorSelection>('today');
    const parts = counting && shown === 'b' ? { ...PARTS, ...PARTS_IN_B } : PARTS;
    const region = React.useRef<View | null>(null);
    const nodes = React.useRef<Partial<Record<PartName, View>>>({});
    const measure = (name: PartName, use: (rect: PageEditorRect) => void) => { if (region.current) nodes.current[name]?.measureLayout(region.current as never, (x, y, width, height) => use({ x, y, width, height })); };
    const select = (name: PartName | null) => {
        if (name === null) { stores.selected.set(null); setSelected(null); return; }
        measure(name, (rect) => { stores.selected.set(rect); setSelected({ ...parts[name], rect }); });
    };
    const eventId = snapshot.draft.entries.find((candidate) => candidate.payload.kind === 'event')?.id;
    const editor: PageEditor = {
        availability: { kind: 'ready', environmentId: 'env-production' }, openManaged: async () => ({ kind: 'ok' }), pick: async (point) => { if (!('listed' in point)) return { kind: 'noElement' }; select('link'); return { kind: 'picked', part: { ...parts.link, rect: { x: 0, y: 0, width: 0, height: 0 } } }; }, writing: false, writeOnPage: async () => ({ kind: 'unavailable' }),
        selectedPart: selected, selectedRect: stores.selected, hoveredPart: stores.hover, clearSelection: () => select(null), deviceShown: phone ? 'phones' : 'computers',
        ...(counting ? { versions: [{ id: 'b', entries: [] }], activeVersionId: shown, selectVersion: (id: PageEditorSelection) => { select(null); setShown(id); } } : { versions: snapshot.versions, activeVersionId: snapshot.activeVersionId, selectVersion: source.selectVersion }), draft: snapshot.draft, addVersion: source.addVersion,
        change: (command) => source.change(command, PERSON), takeOutBlocked: () => {}, canUndo: snapshot.canUndo, canRedo: snapshot.canRedo, showToday: source.showToday,
        preview: { ...PREVIEW, ...(state === 'publish-lost' ? { button: { kind: 'partNotFound' as const, expected: 1, actual: 0 } } : {}), ...(eventId ? { [eventId]: { kind: 'eventCount' as const, count: tries } } : {}) }, blocked: null,
        where: 'thisPage', setWhere: () => {}, whereChoices: [{ where: 'thisPage', visitorsPerWeek: 1300 }, { where: { pattern: '/shop/*' }, visitorsPerWeek: 9240 }],
        publishState: state === 'live' || state === 'publish-again' || state === 'publish-named' ? { audience: state === 'live' ? 'everybody' : state === 'publish-again' ? 'share' : null, share: state === 'publish-again' ? 50 : null, named: state === 'publish-named' ? ['Jo Park', 'Testers'] : [], revision: 3, key: 'warm-teapot', changedSince: false } : 'never',
        save: async () => ({ kind: 'ok' }), reopen: async () => ({ kind: 'ok' }), publish: async () => ({ kind: 'ok' }), turnOff: async () => ({ kind: 'ok' }), tryEvent: async () => ({ kind: 'ok' }), say: async () => ({ sessionId: 'session-1' }),
        agentTurn: state === 'working' ? { ...AGENT, state: 'working', currentStep: null, answer: null } : state === 'answer' ? { ...AGENT, state: 'done', currentStep: null, answer: 'The page now speaks to people who give it as a present: the headline, a warmer button, and a mug from €60 on.' }
            : state === 'needs-code' && putAway === null ? { ...AGENT, turnId: 'turn-2', state: 'needsCode', currentStep: null, answer: 'A page with an address of its own is new for your shop. I build it, it goes online with a release, and first only you two see it. I haven’t begun.', wish: 'A page of its own for the summer teapots, under /shop/summer.', pageAddress: 'https://littlekiln.example/shop/teapot' } : null,
        putAwayTurn: setPutAway, picture: async () => null,
    };
    const screen = usePageEditorScreen(editor, { tab: state === 'changes' ? 'changes' : state.startsWith('code') ? 'code' : 'change', open: state === 'changes' || state.startsWith('code') || state.startsWith('part'), ...(round ? { wish: t('pageEditor.anotherRoundWish') } : {}) });
    const first: PartName | null = state === 'part' || state === 'count-already' || state === 'answer' ? 'button' : state === 'part-text' ? 'link' : state === 'count-new' || state === 'count-tried' || state === 'count-unchecked' || state === 'count-private' ? 'link' : state === 'count-form' ? 'form' : null;
    React.useEffect(() => { const timer = setTimeout(() => {
        if (looking) source.selectVersion('today');
        if (round) source.selectVersion('b');
        if (state === 'round') staged.addWebFiles([], { sources: [{ kind: 'memory', bytes: new Uint8Array(1), mimeType: 'image/png', name: 'Page.png', previewUri: drawn('A teapot for slow mornings', '#b5462e', 24) }] });
        if (first) select(first);
        if (state === 'count-tried') setTries(1);
        if (state.startsWith('publish')) publish();
    }, 300); return () => clearTimeout(timer); }, []);
    const pageAddress = state === 'publish-private' || state === 'count-private' ? 'http://localhost:3000/shop/teapot' : 'https://littlekiln.example/shop/teapot';
    const unchecked = { kind: 'refused' as const, reason: 'addressNotChecked' as const };
    const publish = () => void openPagePublish({ editor, pictures: Promise.resolve({ today: drawn('Teapot', '#3a2a1e', 10), next: drawn('A teapot for slow mornings', '#b5462e', 24) }), path: '/shop/teapot', address: pageAddress, onCheckAddress: () => {}, name: 'Warm teapot', flag: state === 'publish-flag', publish: state === 'publish-unchecked' || state === 'publish-private' ? async () => unchecked : editor.publish, onPublished: () => {}, onOpenApproval: () => {}, onStartTest: () => {} });
    const press = (name: PartName) => { if (counting && selected && parts[name].target === selected.target) { setTries(tries + 1); return; } select(name); screen.showTab('change'); };
    const words = (name: PartName) => { const change = snapshot.previewEntries.find((candidate) => !candidate.hidden && candidate.payload.kind === 'text' && JSON.stringify(candidate.payload.target) === JSON.stringify(PARTS[name].target)); return change?.payload.kind === 'text' ? change.payload.text : parts[name].words ?? ''; };
    const look = (name: PartName) => Object.fromEntries(snapshot.previewEntries.flatMap((candidate) => candidate.payload.kind === 'style' && !candidate.hidden && JSON.stringify(candidate.payload.target) === JSON.stringify(PARTS[name].target)
        ? [[candidate.payload.property.replace(/-(\w)/g, (_, letter: string) => letter.toUpperCase()), /^[\d.]+px$/.test(candidate.payload.value) ? Number.parseFloat(candidate.payload.value) : candidate.payload.value]] : []));
    const at2 = (name: PartName) => ({
        onPress: () => press(name), onHoverIn: () => measure(name, (rect) => stores.hover.set({ ...parts[name], rect })), onHoverOut: () => stores.hover.set(null),
        ref: (node: View | null) => { if (node) nodes.current[name] = node; },
    });
    const staged = useAttachmentDraftManager({ enabled: true, maxFileBytes: 20_000_000 });
    const files = { attachments: staged.agentInputAttachments, filePickerRef: staged.filePickerRef, addPicked: staged.addPickedAttachments, addWebFiles: staged.addWebFiles, pasteImage: staged.pasteClipboardImage };
    const say = counting ? null : { agentId: 'claude', agentName: 'Claude', files, send: async () => true, stop: () => {}, buildInCode: () => {} };
    const counted = (pressed: PageEditorPart) => pressed.kind === 'button' ? { name: 'basket_added', perWeek: 382 } : null;
    const panel = (
        counting ? <PageEventPanel screen={screen} path="/shop/teapot" address={pageAddress} onCheckAddress={() => {}} phone={phone} counted={counted}
                {...(state === 'count-find' || state === 'count-found' || state === 'count-none' ? { event: { name: 'When somebody asks about a piece' }, onFind: () => state === 'count-find' ? new Promise<never>(() => {}) : Promise.resolve(state === 'count-found' ? { kind: 'part' as const, listed: 0, seen: false, agent: 'Claude' } : { kind: 'notFound' as const }) } : {})} onCancel={() => select(null)} onPublish={async () => state === 'count-unchecked' || state === 'count-private' ? unchecked : { kind: 'ok' }} />
            : <PageEditorPanel screen={screen} phone={phone} serverId="home-little-kiln" />
    );
    const address = <View style={styles.address}><Text variant="body" numberOfLines={1}>littlekiln.example/shop/teapot</Text></View>;
    return (
        <View testID="page-editor-specimen" style={styles.root}>
            {looking ? <PageLookBar editor={editor} look={looking} phone={phone} address={address} onBack={() => {}} /> : phone ? <PageEditorPhoneBar editor={editor} mode={counting ? 'count' : 'change'} address={address} onPublish={publish} onClose={() => {}} />
                : <PageEditorRow editor={editor} mode={counting ? 'count' : 'change'} onPublish={publish} onClose={() => {}} />}
            <View style={styles.body}>
                <View style={styles.region} ref={region} collapsable={false}>
                    <View style={phone ? styles.pagePhone : styles.page}>
                        <View style={phone ? styles.photoPhone : styles.photo} />
                        <View style={styles.words}>
                            <Pressable {...at2('title')}><Text style={[styles.h1, look('title')]}>{words('title')}</Text></Pressable>
                            <Pressable {...at2('lead')}><Text style={[styles.p, look('lead')]}>{words('lead')}</Text></Pressable>
                            <Pressable {...at2('button')} style={[styles.buy, { backgroundColor: look('button').backgroundColor as string ?? COLOURS[0] }, look('button').borderRadius === undefined ? null : { borderRadius: look('button').borderRadius as number }]}><Text style={[styles.p, { color: COLOURS[5] }]}>{words('button')}</Text></Pressable>
                            <Pressable {...at2('link')} style={styles.start}><Text style={[styles.p, styles.link, look('link')]}>{words('link')}</Text></Pressable>
                            <Pressable {...at2('form')} style={styles.form}><Text style={styles.p}>you@example.com</Text></Pressable>
                        </View>
                    </View>
                    {looking ? null : <PageEditorStage screen={screen} say={phone ? null : say} counted={counting ? counted : undefined} />}
                    {state === 'chrome' || state === 'strange' || state === 'opening' || state === 'unclear' ? <PageEditorNotReady kind={state === 'chrome' ? 'connectedChrome' : state === 'strange' ? 'noEnvironment' : state === 'opening' ? 'opening' : 'unavailable'} openManaged={editor.openManaged} onClose={() => {}} /> : null}
                    {state === 'round-styles' && !told ? <PageEditorPolicy block={{ kind: 'exactDeliveryUnavailable', what: 'versionStyle' }} onClose={() => setTold(true)} /> : null}
                    {state === 'styles' || state === 'scripts-styles' ? <PageEditorPolicy block={{ kind: 'exactDeliveryUnavailable', what: state === 'styles' ? 'versionStyle' : 'versionCode' }} onAsk={screen.setWish} onTakeOut={() => {}} onClose={() => {}} />
                        : state === 'policy' || state === 'scripts' ? <PageEditorPolicy block={{ kind: 'sitePolicy', what: state === 'policy' ? 'loader' : 'versionScript', url: 'https://home.example.com/v1/page.js', directive: 'script-src', rule: "script-src 'self'" }} onAsk={screen.setWish} onTakeOut={() => {}} onClose={() => {}} /> : null}
                </View>
                {phone || looking ? null : panel}
            </View>
            {phone && looking ? <PageLookFoot editor={editor} look={looking} /> : phone ? <>{counting ? null : <PageEditorFoot screen={screen} say={say} />}{panel}</> : null}
        </View>
    );
}

const styles = StyleSheet.create((theme) => ({
    root: { flex: 1, backgroundColor: theme.colors.surface.base },
    body: { flex: 1, flexDirection: 'row' },
    region: { flex: 1, minWidth: 0, overflow: 'hidden', backgroundColor: COLOURS[6] },
    address: { height: 34, borderRadius: 17, justifyContent: 'center', paddingHorizontal: 14, backgroundColor: theme.colors.surface.inset },
    page: { flexDirection: 'row', gap: 44, padding: 40 },
    pagePhone: { gap: 20, padding: 16 },
    photo: { flex: 1, aspectRatio: 1, borderRadius: 12, backgroundColor: COLOURS[4], opacity: 0.4 },
    photoPhone: { height: 180, borderRadius: 12, backgroundColor: COLOURS[4], opacity: 0.4 },
    words: { flex: 1, gap: 16, alignItems: 'flex-start' },
    h1: { fontSize: 34, lineHeight: 40, fontWeight: '700', color: COLOURS[0] },
    p: { fontSize: 15, lineHeight: 22, color: COLOURS[0] },
    link: { textDecorationLine: 'underline' },
    buy: { paddingHorizontal: 24, paddingVertical: 13, borderRadius: 10 },
    start: { alignSelf: 'flex-start' },
    form: { alignSelf: 'stretch', height: 44, justifyContent: 'center', paddingHorizontal: 14, borderRadius: 8, borderWidth: 1, borderColor: COLOURS[0], backgroundColor: COLOURS[5] },
}));
