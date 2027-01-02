import * as React from 'react';
import { View } from 'react-native';

import { ExperimentMessageBox } from '@/components/experiments/ExperimentMessageField';
import { imagePreviewCache } from '@/components/ui/media/imagePreviewCache';
import { FieldErrorText } from '@/components/ui/forms/FieldTextInput';
import { capitalizeExperimentWords, describeExperimentAgent, describeExperimentMessagePlaceholder, describeExperimentTime } from '@/components/experiments/experimentCopy';
import type { ExperimentAnswer } from '@/components/experiments/useExperimentAnswer';
import { ExperimentMovedNote, type ExperimentRoundBefore } from '@/components/experiments/ExperimentMovedNote';
import { ExperimentPage, type ExperimentPageView } from '@/components/experiments/ExperimentPage';
import type { ExperimentReviewByTry } from '@/components/experiments/useExperimentReviews';
import { reviewViewRoute } from '@/components/artifacts/artifactViewRoute';
import { buildProjectRouteHref } from '@/components/projects/detail/projectRouteState';
import { describeWorkflowReviewUpdateRefusal } from '@/components/workflows/presentation/workflowReviewUpdateRefusal';
import { t } from '@/text';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import type { ExperimentAttempt, ExperimentRun } from '@/sync/domains/workflows/experimentRun';
import { listExperimentOpenTries, withNextExperimentTarget, type ExperimentCurrentTry, type ExperimentMeasure, type ExperimentTry, type ExperimentView } from '@/components/experiments/experimentView';

const seconds = (value: number) => `${value.toFixed(1)} s`;
const measure: ExperimentMeasure = {
    lowerIsBetter: true, isTime: true, target: 2, targetIncluded: false, aim: 0.3, format: seconds, formatBare: (value) => value.toFixed(1), formatSpelled: (value) => `${value.toFixed(1)} seconds`,
    formatChange: (from, to) => `${to < from ? '−' : '+'}${Math.abs(from - to).toFixed(1)} s`, formatTarget: (value) => `under ${value} s`,
};
const around = (value: number, label: 'before' | 'with' | 'again') => ({ label, value, values: [-0.1, 0, 0.1, 0, 0.1].map((offset) => Number((value + offset).toFixed(1))) });
const tried = (order: number, name: string, change: string, base: ExperimentTry | null, value: number | null, rest: Partial<ExperimentTry> & Pick<ExperimentTry, 'outcome'>): ExperimentTry => ({
    id: `try-${order}`, order, name, change, baseId: base?.id ?? null, value, cost: '€0.42', duration: '23 min',
    readings: value === null ? [] : [around(base?.value ?? 3.4, 'before'), around(value, 'with'), ...(rest.outcome === 'kept' ? [around(value, 'again')] : [])], mustStay: value === null ? [] : stays(), revision: `a1b2c3${order}`, ...(rest.outcome === 'kept' ? { improved: true } : {}), ...rest,
});
const stays = (broke?: string) => [
    { id: 'pay', name: 'Paying with a card works', state: broke ? 'broke' as const : 'held' as const, ...(broke ? { detail: broke } : {}) },
    { id: 'tests', name: 'All 214 tests pass', state: 'held' as const },
    { id: 'write', name: 'Customers can still write to you', state: 'held' as const },
];
const pictures = tried(1, 'Send smaller pictures', 'The photos were 2,400 pixels wide. A phone needs 800.', null, 3, { outcome: 'kept', lesson: 'Pictures were half of what the page loads. There’s less to win there now.' });
const reviews = tried(2, 'Load the reviews later', 'They’re far down. They can come a moment later.', pictures, 2.8, { outcome: 'kept', lesson: 'What nobody sees at first can wait.' });
const prices = tried(3, 'Show the page before the prices', 'The page didn’t wait for the prices any more.', reviews, 2, { outcome: 'broke', reason: 'Paying doesn’t work any more',
    mustStay: stays('Two of five test payments were refused. The amount was still empty when the customer pressed Pay.'), lesson: 'Waiting for the prices costs 0.8 seconds. That’s where the big step is, but not like this.' });
const cache = tried(4, 'Keep pictures longer', 'It helps only somebody who comes back.', reviews, 2.8, { outcome: 'tie', lesson: 'Most customers see a product once.' });
const memory = tried(5, 'Answer from the shop’s own memory', 'Reading it back took longer than asking again.', reviews, 3.1, { outcome: 'worse', lesson: 'Asking for the product is quick. Putting the page together is what takes long.' });
const ready = tried(6, 'Make every page in advance', 'The shop put each page together while the customer waited. Now it makes all 340 when something changes, prices included.', reviews, 2, { outcome: 'kept', begunDifferently: true, lesson: 'Making the page was most of the waiting.' });
// Its reason is the Run's own message, not a word of the App, so it stays English in every language.
const script = tried(7, 'Build the page with another script', 'The build stopped before the page was there.', ready, null, { outcome: 'unmeasured', reason: 'It didn’t build' });
const code = tried(8, 'Load only this page’s code', 'It loaded the whole shop, with checkout and account.', ready, 1.8, { outcome: 'kept', lesson: 'Two thirds of the code was for other pages.', builder: { kind: 'session', sessionId: 'specimen' } });
const reviewsHere = tried(1, reviews.name, reviews.change!, null, 2.2, { outcome: 'kept', lesson: reviews.lesson!, readings: [around(2.6, 'before'), around(2.2, 'with'), around(2.2, 'again')] });

/** A version of a round that is on its way, as it is known then: first only its idea. */
const open = (order: number, item: ExperimentTry, stage: ExperimentCurrentTry['stage'], values: readonly number[] = [], base: ExperimentTry | null = null): ExperimentCurrentTry => ({
    id: `try-${order}`, order, name: item.name, ...(stage === 'making' ? {} : { change: item.change }), baseId: base?.id ?? null, stage, readingsDone: values.length, readingsTotal: 5,
    readings: [around(base?.value ?? 3.4, 'before'), ...(values.length ? [{ label: 'with' as const, value: values[0]!, values }] : [])],
});
/** The first three, made side by side: one kept, one better and not the best, one that couldn’t be built. */
const sidePictures = { ...pictures, outcome: 'worse' as const, improved: true, readings: [around(3.4, 'before'), around(3, 'with')] };
const sideReady = { ...ready, id: 'try-2', order: 2, baseId: null, begunDifferently: false, readings: [around(3.4, 'before'), around(2, 'with'), around(2, 'again')] };
const sideScript = { ...script, id: 'try-3', order: 3, baseId: null };
const sideCode = { ...code, id: 'try-3', order: 3, baseId: null, outcome: 'worse' as const, improved: true, value: 2.4, readings: [around(3.4, 'before'), around(2.4, 'with')] };

/** The shop's page as a phone showed it after two seconds: with its picture, or still without, and further down as far as it was loaded. */
const shopPage = (loaded: boolean, height = 844) => `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="390" height="${height}" font-family="Georgia,serif"><rect width="390" height="${height}" fill="#fbf6ea"/>
<rect width="390" height="56" fill="#fff"/><text x="24" y="36" font-size="20" font-weight="700" fill="#2c2620">Little Kiln</text><circle cx="354" cy="28" r="9" fill="none" stroke="#2c2620" stroke-width="2.5"/>
<rect y="56" width="390" height="430" fill="${loaded ? '#e6b184' : '#ddd8ca'}"/>${loaded ? '<path d="M125 210h124v88a42 42 0 0 1-42 42h-40a42 42 0 0 1-42-42z" fill="#fffaf0"/><path d="M249 232h20a30 30 0 0 1 0 60h-20" fill="none" stroke="#fffaf0" stroke-width="15"/>' : ''}
<text x="24" y="540" font-size="30" font-weight="700" fill="#2c2620">Breakfast mug</text><g font-size="17" fill="#6a6156"><text x="24" y="576">Holds a big coffee. Made by hand,</text><text x="24" y="600">so no two are the same.</text></g>
${loaded ? '<text x="24" y="676" font-size="26" font-weight="700" fill="#2c2620">€28</text><rect x="206" y="642" width="160" height="52" rx="12" fill="#2c2620"/><text x="286" y="674" font-size="17" fill="#fff" text-anchor="middle">Add to basket</text>' : '<rect x="24" y="654" width="72" height="24" rx="6" fill="#e6e0d1"/><rect x="206" y="642" width="160" height="52" rx="12" fill="#e6e0d1"/>'}
${height > 844 ? '<text x="24" y="800" font-size="20" font-weight="700" fill="#2c2620">What people say</text><g font-size="17" fill="#6a6156"><text x="24" y="836">“My favourite cup in the morning.”</text><text x="24" y="866">“Keeps the tea warm for long.”</text></g>' : ''}</svg>`)}`;
const PICTURE_SCOPE = { serverId: 'home', accountId: 'specimen' };
const PICTURE_LIFETIME: ServerAccountScopeLifetime = { scope: PICTURE_SCOPE, isCurrent: () => true, onRetire: () => ({ dispose() {} }) };
const SHOWN: Readonly<Record<string, string>> = { waiting: shopPage(false), ready: shopPage(true), longer: shopPage(true, 1100) };
const picture = (artifactId: string, height = 844) => ({ address: { artifactId, bodyVersion: 1 }, width: 390, height });
const PAIR = { before: picture('waiting'), after: picture('ready') };
/** The App's own picture store holds the shop's pages; `gone` is not in it, so its read finds nothing. */
const holdPictures = () => Object.entries(SHOWN).forEach(([artifactId, uri]) => void imagePreviewCache.load(
    { sessionId: JSON.stringify(['experiment-picture', PICTURE_SCOPE, artifactId]), signature: 'version:1', filePath: 'picture' }, async () => ({ status: 'loaded', uri }), PICTURE_LIFETIME));

const base = { title: 'Product page under 2 seconds', measure, before: { value: 3.4, readings: [3.3, 3.4, 3.5, 3.4, 3.6] }, maxTries: 12, reached: false, paused: false, end: null, confirmed: null } as const;
const milliseconds = (value: number) => `${value} ms`;
const search = { ...base, title: 'Make the teapot search answer in under 60 ms', maxTries: 10, before: { value: 400, readings: [400] }, measure: { ...measure, target: 60, aim: null, format: milliseconds, formatBare: String, formatSpelled: (value: number) => `${value} milliseconds`,
    formatChange: (from: number, to: number) => `${to < from ? '−' : '+'}${milliseconds(Math.abs(from - to))}`, formatTarget: (value: number) => `under ${milliseconds(value)}` } };
const searchReading = (value: number, label: 'before' | 'with' | 'again') => ({ label, value, values: [value] });
const searchTry = (order: number, name: string, value: number | null, outcome: ExperimentTry['outcome'], rest: Partial<ExperimentTry> = {}): ExperimentTry => ({ id: `try-${order}`, order, name, baseId: order > 3 ? 'try-1' : null, value, outcome, readings: value === null ? [] : [searchReading(order > 3 ? 100 : 400, 'before'), searchReading(value, 'with')], ...rest });
const letter = searchTry(1, 'Look up the first letter first', 100, 'kept', { improved: true, readings: [searchReading(400, 'before'), searchReading(100, 'with'), searchReading(100, 'again')] });
const SEARCHED = [
    searchTry(2, 'Skip three shelves', 160, 'worse', { improved: true }), searchTry(3, 'All teapots are sorted by price before anything is compared', 400, 'tie'),
    searchTry(4, 'The search asks a second shop for its teapots and waits', 760, 'worse'), searchTry(5, 'Remember the last answer', 400, 'worse'), searchTry(6, 'Read every shelf twice', 760, 'worse'),
    searchTry(7, 'Skip three shelves again', 160, 'worse'), searchTry(8, 'Ask two shops at once', 160, 'unresolved', { reason: t('experiments.endedUnjudged') }), searchTry(9, 'Sort only the teapots that are left', null, 'unmeasured', { reason: t('experiments.endedUnmeasured') }),
];
const searched = (order: number, name: string, value: number): ExperimentCurrentTry => ({ id: `try-${order}`, order, name, baseId: order > 3 ? 'try-1' : null, stage: 'measured', readingsDone: 1, readingsTotal: 1, readings: [searchReading(order > 3 ? 100 : 400, 'before'), searchReading(value, 'with')] });
/** The ideas of the lab, in the order they are found. */
const IDEAS = [
    ['Send less', 'Smaller pictures', 'They are three times too wide'], ['Do it later', 'Reviews later', 'Nobody sees them at first'], ['Ask less often', 'Keep pictures longer', 'They load again on every visit'], ['Build it differently', 'Pages made in advance', 'Each is put together while they wait'],
    ['Send less', 'Only this page’s code', 'It loads the whole shop'], ['Do it later', 'Page before the prices', 'The prices can follow'], ['Ask less often', 'The shop’s own memory', 'The same answer, kept close by'], ['Build it differently', 'No chat button', 'It loads 300 KB for everybody'],
    ['Send less', 'Our own font', 'It comes from another company'], ['Do it later', 'Top of the page first', 'That’s what people look at first'], ['Ask less often', 'All prices at once', 'It asks twelve times'], ['Send less', 'No animation library', 'One small movement needs all of it'],
] as const;
const FIRST_IDEAS: readonly string[] = ['Smaller pictures', 'Reviews later', 'Page before the prices'];
const found = (count: number, unfinished = true): NonNullable<ExperimentView['ideas']> => ({ unfinished, untried: IDEAS.slice(0, count).map(([, name]) => name),
    found: IDEAS.slice(0, count).map(([group, name, reason]) => ({ group, name, reason, goesFirst: !unfinished && FIRST_IDEAS.includes(name) })) });
const left = { ...found(12, false), untried: ['Our own font', 'No animation library', 'Reviews later', 'Page before the prices', 'Top of the page first', 'The shop’s own memory', 'All prices at once', 'No chat button'] };
const SCENES: Readonly<Record<string, ExperimentView>> = {
    running: { ...base, tries: [pictures, reviews, prices, cache, memory], bestId: reviews.id, spending: '€2.04 of €6',
        current: { id: 'try-6', order: 6, name: ready.name, change: ready.change, baseId: null, begunDifferently: true, stage: 'measuring', readingsDone: 2, readingsTotal: 5, readings: [around(2.8, 'before'), { label: 'with', value: 2, values: [2, 2.1] }] } },
    ended: { ...base, tries: [pictures, reviews, prices, cache, memory, ready, script, code], bestId: code.id, current: null, reached: true, end: 'reached', confirmed: 'held', spending: '€3.61 of €6' },
    /** `pictures*`: tries that can be seen. Then while it goes on, with many tries, while none is best yet, with one picture that can't be read, and with a longer page after it. */
    get pictures() { return { ...this.ended!, tries: this.ended!.tries.map((item) => item.value === null ? item : { ...item, pictures: PAIR }) }; },
    get pictures_going() { return { ...this.running!, tries: this.running!.tries.map((item) => ({ ...item, pictures: PAIR })), current: { ...this.running!.current!, pictures: PAIR } }; },
    get pictures_many() { return { ...this.pictures!, tries: [...this.pictures!.tries, ...Array.from({ length: 9 }, (_, index) => ({ ...cache, pictures: PAIR, baseId: code.id, id: `more-${index}`, order: 20 + index, value: [1.5, 1.8, 2.3][index % 3]!, outcome: index % 3 === 0 ? 'broke' as const : 'tie' as const }))] }; },
    get pictures_running() { return { ...this.nothing!, end: null, tries: this.nothing!.tries.map((item) => ({ ...item, pictures: PAIR })), current: open(3, ready, 'making') }; },
    get pictures_gone() { return { ...this.ended!, tries: this.ended!.tries.map((item) => item.id === code.id ? { ...item, pictures: { ...PAIR, before: picture('gone') } } : item) }; },
    get pictures_longer() { return { ...this.ended!, tries: this.ended!.tries.map((item) => item.id === code.id ? { ...item, pictures: { ...PAIR, after: picture('longer', 1100) } } : item) }; },
    get pictures_compared() { return { ...this.compared!, tries: this.compared!.tries.map((item) => ({ ...item, pictures: PAIR })) }; },
    three_ideas: { ...base, tries: [], bestId: null, current: null, collectsIdeas: true, spending: '€0.05 of €6' },
    /** `ideas_*`: the board of ideas while they are looked for, final, stopped and failed, and the list with what nobody tried. */
    get ideas_one() { return { ...this.three_ideas!, ideas: found(1) }; },
    get ideas_some() { return { ...this.three_ideas!, ideas: found(6) }; },
    get ideas_all() { return { ...this.three_ideas!, ideas: found(12, false) }; },
    get ideas_stopped() { return { ...this.three_ideas!, ideas: found(6), end: 'stopped' as const }; },
    get ideas_failed() { return { ...this.three_ideas!, ideas: found(6), end: 'failed' as const }; },
    get ideas_left() { return { ...this.three_done!, ideas: left }; },
    get ideas_never() { return { ...this.three_ended!, ideas: left }; },
    three_making: { ...base, tries: [], bestId: null, spending: '€0.10 of €6', current: open(1, pictures, 'making'), beside: [open(2, ready, 'making'), open(3, code, 'making')] },
    /** Two are still being made while the first one is measured; of the last one nobody here can open the chat. */
    three_waits: { ...base, tries: [], bestId: null, spending: '€0.40 of €6', current: open(1, pictures, 'measuring', [3, 3.1]), beside: [open(2, ready, 'making'), open(3, code, 'making')],
        waitsFor: [{ ...open(2, ready, 'making'), builder: { kind: 'detached_run', runId: 'run-2' } }, open(3, code, 'making')] },
    get three_waits_one() { return { ...this.three_waits!, waitsFor: this.three_waits!.waitsFor!.slice(0, 1) }; },
    three_measuring: { ...base, tries: [], bestId: null, spending: '€0.90 of €6', current: open(1, pictures, 'measuring', [3, 3.1]), beside: [open(2, ready, 'waiting'), open(3, code, 'waiting')] },
    three_measured: { ...base, tries: [], bestId: null, spending: '€1.10 of €6', current: open(2, ready, 'measuring', [2, 2.1]), beside: [open(1, pictures, 'measured', [3, 3.1, 3, 2.9, 3]), open(3, code, 'waiting')] },
    three_failed: { ...base, tries: [sideScript], bestId: null, spending: '€0.90 of €6', current: open(1, pictures, 'measuring', [3, 3.1]), beside: [open(2, ready, 'waiting')] },
    three_done: { ...base, tries: [sidePictures, sideReady, sideScript], bestId: sideReady.id, spending: '€1.26 of €6', current: open(4, cache, 'making', [], sideReady) },
    three_ended: { ...base, tries: [sidePictures, sideReady, sideCode], bestId: sideReady.id, current: null, end: 'reached', reached: true, confirmed: 'held', maxTries: 3, spending: '€1.26 of €6' },
    three_more: { ...base, tries: [pictures, reviews, prices, cache, memory], bestId: reviews.id, spending: '€2.04 of €6',
        current: { ...open(6, ready, 'making', [], reviews), begunDifferently: true }, beside: [{ ...open(7, script, 'making', [], reviews), begunDifferently: true }, { ...open(8, code, 'making', [], reviews), begunDifferently: true }] },
    left_out: { ...base, tries: [pictures, { ...reviews, outcome: 'left_out' }], bestId: pictures.id, current: null },
    left_out_only: { ...base, tries: [{ ...pictures, outcome: 'left_out' }], bestId: null, current: null },
    asking_slower: { ...base, tries: [{ ...memory, id: 'try-1', order: 1, baseId: null, value: 4.6, readings: [around(3.4, 'before'), around(4.6, 'with')] }, { ...pictures, id: 'try-2', order: 2 }], bestId: 'try-2', asksAfterId: 'try-2', spending: '€0.84 of €6', current: null },
    asking: { ...base, tries: [pictures, reviews], bestId: reviews.id, asksAfterId: reviews.id, spending: '€0.84 of €6', current: null },
    unresolved: { ...base, tries: [pictures, reviews, { ...prices, outcome: 'unresolved', reason: t('experiments.rounds.unresolvedName', { name: 'Paying with a card works' }), mustStay: [{ id: 'pay', name: 'Paying with a card works', state: 'unknown' }, ...stays().slice(1)] }], bestId: reviews.id, asksAfterId: prices.id, spending: '€1.26 of €6', current: null },
    limit: { ...base, tries: [pictures, reviews, prices, cache, memory], bestId: reviews.id, current: null, end: 'tries', confirmed: 'held', maxTries: 5, spending: '€3.16 of €6' },
    fell: { ...base, tries: [pictures, reviews, prices, cache, memory, ready, script, { ...code, value: 2.4, outcome: 'not_confirmed', lesson: 'The copy it was measured on still had the pictures from the try before.',
        readings: [around(2, 'before'), around(1.8, 'with'), { label: 'again', value: 2.4, values: [2.3, 2.4, 2.4, 2.5, 2.7] }] }], bestId: ready.id, current: null, end: 'tries', confirmed: 'did_not_hold', spending: '€3.61 of €6' },
    /** Over before its last result, with a better one: the person stopped it, or it broke off. */
    stopped: { ...base, tries: [pictures, reviews, prices, cache, memory], bestId: reviews.id, current: null, end: 'stopped', spending: '€3.16 of €6' },
    get broke_off() { return { ...this.stopped!, end: 'failed' as const, endReason: 'This computer is offline.' }; },
    /** Nine tries with the numbers of a fast search, and its versions while they are measured. */
    nine: { ...search, tries: [letter, ...SEARCHED], bestId: letter.id, current: null, end: 'stopped' },
    get nine_fell() { return { ...this.nine!, tries: [letter, ...SEARCHED.slice(0, 2), { ...SEARCHED[2]!, value: 130, outcome: 'not_confirmed' as const, readings: [searchReading(400, 'before'), searchReading(80, 'with'), searchReading(130, 'again')] }], end: 'tries' as const, confirmed: 'did_not_hold' as const }; },
    searching: { ...search, tries: [], bestId: null, current: searched(1, 'Skip three shelves', 220), beside: [searched(2, 'All teapots are sorted by price before anything is compared', 760), searched(3, 'Look up the first letter first', 100)] },
    searching_more: { ...search, tries: [letter, ...SEARCHED.slice(0, 4)], bestId: letter.id, current: searched(6, 'Skip three shelves', 220), beside: [searched(7, 'All teapots are sorted by price before anything is compared', 760), searched(8, 'Keep the last answer', 400)] },
    get checking() { return { ...this.running!, current: { ...this.running!.current!, stage: 'checking' as const, readingsDone: 5 } }; },
    first: { ...base, tries: [], bestId: null, spending: '€0.10 of €6', current: { id: 'try-1', order: 1, name: pictures.name, change: pictures.change, baseId: null, stage: 'making', readingsDone: 0, readingsTotal: 5, readings: [] } },
    nothing: { ...base, tries: [{ ...cache, order: 1, value: 3.4, baseId: null, readings: [around(3.4, 'before'), around(3.4, 'with')] }, { ...memory, order: 2, value: 3.7, baseId: null, readings: [around(3.4, 'before'), around(3.7, 'with')] }], bestId: null, current: null, end: 'nothing_better', spending: '€0.84 of €6' },
    compared: { ...base, title: 'Which way to load the product page', compared: true, maxTries: null, current: null, reached: true, end: 'reached', confirmed: 'held', spending: '€1.26 of €6', bestId: 'try-2', tries: [
        { ...pictures, order: 1, id: 'try-1', baseId: null, outcome: 'worse',
            mustStay: [...stays().slice(0, 2), { id: 'look', name: 'The page looks the same', state: 'unknown', detail: 'Two photos look a little softer than before.' }] },
        { ...ready, order: 2, id: 'try-2', baseId: null, outcome: 'kept', value: 1.9, begunDifferently: false, readings: [around(3.4, 'before'), around(1.9, 'with'), around(1.9, 'again')] },
        { ...cache, order: 3, id: 'try-3', baseId: null, value: 3.6, outcome: 'worse' },
    ] },
    kept_fell: { ...base, title: 'Product page under 2 seconds', compared: true, maxTries: null, current: null, end: 'nothing_better', confirmed: 'did_not_hold', spending: '€0.84 of €6', bestId: 'try-1', tries: [
        { ...ready, order: 1, id: 'try-1', baseId: null, outcome: 'kept', improved: true, begunDifferently: false, readings: [around(3.4, 'before'), around(2, 'with')] },
        { ...code, order: 2, id: 'try-2', baseId: null, value: 2.4, outcome: 'not_confirmed', readings: [around(3.4, 'before'), around(1.8, 'with'), { label: 'again', value: 2.4, values: [2.3, 2.4, 2.4, 2.5, 2.7] }] },
    ] },
    kept_anyway: { ...base, title: 'Product page under 2 seconds', compared: true, chosen: true, maxTries: null, current: null, end: 'nothing_better', confirmed: 'did_not_hold', spending: '€0.84 of €6', bestId: 'try-2', tries: [
        { ...ready, order: 1, id: 'try-1', baseId: null, outcome: 'kept', improved: true, begunDifferently: false, readings: [around(3.4, 'before'), around(2, 'with')] },
        { ...code, order: 2, id: 'try-2', baseId: null, value: 2.4, outcome: 'not_confirmed', readings: [around(3.4, 'before'), around(1.8, 'with'), { label: 'again', value: 2.4, values: [2.3, 2.4, 2.4, 2.5, 2.7] }] },
    ] },
    chosen: { ...base, compared: true, chosen: true, maxTries: null, current: null, end: 'nothing_better', confirmed: 'held', spending: '€0.84 of €6', bestId: 'try-2', tries: [
        { ...ready, order: 1, id: 'try-1', baseId: null, outcome: 'worse', improved: true, begunDifferently: false, readings: [around(3.4, 'before'), around(2, 'with')] },
        { ...pictures, order: 2, id: 'try-2', baseId: null, outcome: 'kept', readings: [around(3.4, 'before'), around(3, 'with'), around(3, 'again')] },
    ] },
    again: { ...base, tries: [pictures, reviews, prices, cache, memory, ready, script, { ...code, readings: [around(2, 'before'), around(1.8, 'with'), { label: 'again', value: 1.8, values: [1.8, 1.9] }] }],
        bestId: code.id, current: null, reached: true, confirmed: 'not_known', spending: '€3.40 of €6' },
    unanswered: { ...base, tries: [pictures, reviews, prices, cache, memory, ready, script, { ...code, reason: t('experiments.endNotKnown'), readings: [around(2, 'before'), around(1.8, 'with')] }],
        bestId: code.id, current: null, reached: true, end: 'reached', confirmed: 'not_known', spending: '€3.61 of €6' },
    moved: { ...base, before: { value: 2.6, readings: [2.5, 2.6, 2.7, 2.6, 2.6] }, moved: { value: 2.6, sameAsToday: false }, tries: [reviewsHere], bestId: reviewsHere.id, spending: '€0.42 of €6',
        current: { id: 'try-2', order: 2, name: cache.name, change: cache.change, baseId: reviewsHere.id, stage: 'making', readingsDone: 0, readingsTotal: 5, readings: [] } },
    get moved_same() { return this.moved; },
    get moved_start() { return { ...this.moved!, moved: { value: 2.6, sameAsToday: true } }; },
    moved_unmeasured: { ...base, tries: [], bestId: null, current: null, end: 'failed', moved: { value: null, reason: t('workflows.problem.committedRevisionUnavailable'), sameAsToday: false } },
    start_unmeasured: { ...base, tries: [], bestId: null, current: null, end: 'failed', endReason: t('experiments.readingProblems.failed', { wrote: null }), moved: { value: null, sameAsToday: false } },
    compared_none: { ...base, title: 'Which way to load the product page', compared: true, maxTries: null, current: null, end: 'nothing_better', spending: '€0.84 of €6', bestId: null, tries: [
        { ...pictures, id: 'try-1', order: 1, baseId: null, outcome: 'worse', improved: true, reason: t('experiments.notGoodEnough', { target: 'under 2 s' }), readings: [around(3.4, 'before'), around(3, 'with')] },
        { ...ready, id: 'try-2', order: 2, baseId: null, value: 1.9, outcome: 'unresolved', improved: true, begunDifferently: false, reason: t('experiments.rounds.unresolvedName', { name: 'Paying with a card works' }), readings: [around(3.4, 'before'), around(1.9, 'with')], mustStay: [{ id: 'pay', name: 'Paying with a card works', state: 'unknown' }] },
    ] },
    get away() { return { ...this.running!, current: null, hold: t('workflows.run.machineUnavailable', { machine: 'Shop computer' }) }; },
    get stopping() { return { ...this.asking!, hold: t('workflows.run.stopWhenMachineReconnects', { machine: 'Shop computer' }) }; },
    get source() { return { ...this.compared!, tries: this.compared!.tries.map((item) => ({ ...item, id: `compare-trials:${item.order}` })), bestId: 'compare-trials:2' }; },
    get reviewing() { return this.ended; },
    get reviewed() { return this.ended; },
    get compared_reviews() { return this.compared; },
    get refused() { return this.running; },
    get onlooker() { return this.running; },
    get not_taken() { return this.running; },
    get alone() { return this.running; },
    get long_title() { return { ...this.running!, title: 'Product page under 2 seconds for somebody who opens it for the first time on a slow phone' }; },
    get last() { return { ...this.running!, maxTries: 6 }; },
    measuring: { ...base, before: { value: null, readings: [] }, tries: [], bestId: null, current: null },
};

export const EXPERIMENT_SCENES = SCENES;

/** What the round before kept, for the scenes on another computer. */
const ROUND_BEFORE: Readonly<Record<string, ExperimentRoundBefore>> = { moved: { kept: { value: 1.9 } }, moved_same: { kept: { value: 2.6 } }, moved_start: { kept: null }, moved_unmeasured: { kept: { value: 1.9 } } };

/** The Reviews of the scenes with one: a finished one, one that runs, and versions that nobody reviewed yet. */
const CHANGES = buildProjectRouteHref({ workspaceRefId: 'shop', serverId: 'home', selection: { kind: 'builtin', page: 'changes' }, activeRootPath: '/shop', defaultRootPath: '/shop' });
const reviewIn = (state: 'running' | 'completed') => ({ comparisonHref: CHANGES, review: { kind: 'available' as const, reviewId: 'review', roundOrdinal: 1, state, href: reviewViewRoute('review', { serverId: 'home', roundOrdinal: 1 }) } });
export const EXPERIMENT_REVIEWS: Readonly<Record<string, ExperimentReviewByTry>> = {
    reviewing: new Map([[code.id, reviewIn('running')]]),
    reviewed: new Map([[code.id, reviewIn('completed')]]),
    compared_reviews: new Map(SCENES.compared!.tries.map((item, index) => [item.id, index === 0 ? reviewIn('completed') : { comparisonHref: CHANGES, review: { kind: 'none' as const } }])),
};

/** `?scene=source`: what it compares was measured by a Run this Account can't open. Asking for it brings the Home's own refusal. */
const measured = (index: number) => ({ runId: 'cmexperimentsource0000000', invocationRecordId: `measured-${index}`, invocationAttempt: '0' });
const SOURCE_EXPERIMENT: ExperimentRun = {
    mode: 'compare', runId: 'this-experiment', machineId: 'this-computer', state: 'succeeded', baselineReadings: [], keptVersion: { status: 'none' },
    attempts: [1, 2, 3].map<ExperimentAttempt>((index) => ({
        scope: { blockId: 'compare-trials', index }, state: 'completed', usageCoverage: 'complete',
        readings: [{ source: { invocation: measured(index), revision: 'a'.repeat(40), environment: 'shop', runner: 'shop' },
            reading: { kind: 'value', measure: 'load', subject: 'product page', unit: 's', period: { from: 100, to: 200 }, value: 2, coverage: 'complete' } }],
        conditions: [{ id: 'pay', address: measured(index), result: { conditionId: 'pay', status: 'met', evidence: [{ kind: 'invocation', invocation: { ...measured(index), ...(index === 3 ? { runId: 'cmexperimentcheck00000000' } : {}) } }] } }],
    })),
};

/** Dev-only: the page of one experiment. `?scene=running|pictures|pictures_going|pictures_many|pictures_running|pictures_gone|pictures_longer|pictures_compared|three_ideas|three_making|three_waits|three_waits_one|three_measuring|three_measured|three_failed|three_done|three_ended|three_more|asking|asking_slower|left_out|left_out_only|unresolved|limit|ended|fell|first|nothing|measuring|compared|compared_reviews|reviewing|reviewed|source|moved|moved_same|moved_start|moved_unmeasured|start_unmeasured|compared_none|away|stopping|refused|onlooker` (a running one that takes nothing, and one that somebody else started), `not_taken|alone|last|long_title` (running: what was asked for with the answer wasn’t taken, one without a Session, one in its last try, and one with a long name), `?view=path|list`, `?open=try-3`, `?paused=1`. */
export function ExperimentPageSpecimen(props: Readonly<{ scene?: string; view?: string; open?: string; paused?: boolean; names?: readonly string[] }>) {
    const scene = SCENES[props.scene ?? 'running'] ?? SCENES.running!;
    const view = React.useMemo((): ExperimentView => {
        const name = <T extends { order: number; name: string }>(item: T): T => ({ ...item, name: props.names?.[item.order - 1] ?? item.name });
        return { ...scene, tries: scene.tries.map(name), current: scene.current && name(scene.current), ...(scene.beside ? { beside: scene.beside.map(name) } : {}), ...(scene.waitsFor ? { waitsFor: scene.waitsFor.map(name) } : {}), paused: props.paused === true };
    }, [props.names, props.paused, scene]);
    const ended = view.end !== null;
    const pictured = props.scene?.startsWith('pictures') === true;
    const [accountLifetime] = React.useState(() => {
        if (pictured) holdPictures();
        return props.scene === 'source' ? captureActiveServerAccountScopeLifetime() : pictured ? PICTURE_LIFETIME : null;
    });
    const [answer, setAnswer] = React.useState<ExperimentAnswer | null>(null);
    const [words, setWords] = React.useState('');
    // What a person changes of a running experiment stays in the specimen.
    const refusal = props.scene === 'refused' ? t('experiments.changes.meanwhile') : null;
    const onlooker = props.scene === 'onlooker';
    const [told, setTold] = React.useState<string | null>(null);
    const [problem, setProblem] = React.useState<string | null>(null);
    const [again, setAgain] = React.useState<readonly string[]>(onlooker ? [cache.id] : []);
    const [target, setTarget] = React.useState(scene.measure.target ?? measure.target!);
    const [openedMs] = React.useState(Date.now);
    const [limits, setLimits] = React.useState({ tries: scene.maxTries ?? 12, endsAtMs: openedMs + 4 * 3_600_000 });
    const asks = scene.asksAfterId != null;
    const agentName = describeExperimentAgent('claude');
    const takes = scene.current !== null && scene.moved === undefined && scene.tries.length > 0;
    const send = () => {
        if (takes && refusal !== null) return setProblem(refusal);
        setWords('');
        setTold(t(takes && !onlooker ? 'experiments.changes.reads' : 'experiments.changes.hasIt', { name: agentName }));
    };
    return (
        <ExperimentPage view={withNextExperimentTarget(limits.tries === scene.maxTries || scene.maxTries === null ? view : { ...view, maxTries: limits.tries }, target)} told={told} onToldClose={() => setTold(null)}
            notAgain={takes ? { agentName, has: (id) => again.includes(id), busyId: null, problem: problem === null ? null : { id: memory.id, message: problem },
                ...(onlooker ? {} : { onChange: (id: string, anew: boolean) => refusal !== null ? setProblem(refusal) : setAgain((before) => anew ? before.filter((item) => item !== id) : [...before, id]) }) } : undefined}
            target={(takes || asks) && !onlooker ? { enough: { comparator: 'lt', value: String(target) }, limits: { ...limits, done: scene.tries.length, begun: scene.tries.length + listExperimentOpenTries(scene).length }, running: scene.beside ? null : scene.current?.order ?? null, onChange: async (change) => {
                if (refusal !== null) return refusal;
                setLimits((before) => ({ tries: change.tries ?? before.tries, endsAtMs: change.endsAtMs ?? before.endsAtMs }));
                if (change.target === undefined) return null;
                setTarget(change.target);
                const next = (scene.current?.order ?? scene.tries.length) + 1;
                setTold([t('experiments.changes.targetFrom', { target: capitalizeExperimentWords(`${t('experiments.comparators.lt')} ${measure.formatSpelled(change.target)}`), count: next }), scene.current ? t('experiments.changes.endsAsBegun', { count: scene.current.order }) : null].filter(Boolean).join(' '));
                return null;
            } } : undefined}
            tryEvidence={accountLifetime ? { experiment: pictured ? null : SOURCE_EXPERIMENT, accountLifetime } : undefined} steps={(lead) => <View>{lead}</View>} onOpenExperiments={() => {}} onBack={() => {}} initialOpenId={props.open}
            messageField={<View style={{ gap: 8 }}>{props.scene === 'not_taken' ? <FieldErrorText>{describeWorkflowReviewUpdateRefusal({ code: 'stale_revision', reviewUpdateRefused: true })}</FieldErrorText> : null}{problem !== null && words !== '' ? <FieldErrorText>{problem}</FieldErrorText> : null}<ExperimentMessageBox value={words} onChangeText={setWords} placeholder={describeExperimentMessagePlaceholder(view, 'claude', onlooker)} agentId="claude" onSend={send} /></View>} onOpenSession={props.scene === 'alone' ? undefined : () => {}} openChat={() => () => {}}
            note={view.moved && view.endReason === undefined ? <ExperimentMovedNote view={view} before={ROUND_BEFORE[props.scene ?? ''] ?? null} /> : undefined}
            question={{ onAnswer: setAnswer, answering: answer, problem: null }} more={{ tries: scene.maxTries ?? 12, time: describeExperimentTime(8), onStart: () => {} }}
            reviewByTry={EXPERIMENT_REVIEWS[props.scene ?? '']} onOpenReviewHref={() => {}} onKeep={() => {}} onReview={() => {}} onKeepVersion={() => {}} onKeepAnyway={() => {}} onSeeChange={() => {}} onTryDifferently={() => {}} onDontTryAgain={() => {}}
            initialView={props.view === 'list' ? 'list' : 'path' satisfies ExperimentPageView}
            {...(ended ? {} : { onPause: () => {}, onResume: () => {}, onStop: () => {} })} />
    );
}
