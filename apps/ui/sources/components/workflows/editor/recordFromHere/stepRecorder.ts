import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { parseLocator } from '@happier-dev/protocol/browser/automation/locators';
import { BrowserAutomationActionResultV1Schema, readBrowserPrintablePressKey, voiceBrowserAutomationOperandsV1Schema, type BrowserAutomationActionResultV1 } from '@happier-dev/protocol/browser/automation/v1';
import { BrowserDiagnosticsElementPickerResultV1AnswerSchema } from '@happier-dev/protocol/browser/diagnostics/v1';

import { randomUUID } from '@/platform/randomUUID';

import type { RecordedAct, RecordedCheck, RecordedStep } from './recordFromHere';

/** What the recorder says of a step, in the person's language. */
export type StepRecorderWords = Readonly<{
    click: (name: string | null) => string;
    type: (text: string) => string;
    typeSecret: (field: string | null) => string;
    typeUnread: (field: string | null) => string;
    press: (key: string) => string;
    says: (text: string) => string;
    shows: (text: string) => string;
}>;
export type StepRecorderState = Readonly<{
    steps: readonly RecordedStep[];
    /** Checks that hold on the page now and didn't before the last step. */
    offers: readonly RecordedCheck[];
    /** The last press or key did nothing: the page moved on under it, or didn't take it. */
    missed: boolean;
    /** Something is typed that isn't a step yet. */
    typing: boolean;
}>;
type Point = Readonly<{ x: number; y: number }>;
type Key = Readonly<{ key: string; modifiers: readonly string[] }>;
type Field = Readonly<{ locator: string; name: string | null }>;

/** As many as stand on one line under the step (lab `record`). */
const OFFERS = 2;
const FOCUSED = ':focus';
const DELETES = new Set(['Backspace', 'Delete']);

/**
 * Turns what the person does on the page into steps. Everything runs one after another: a press is carried out through the
 * locator the test will use, so what is written down is what was done. Typed text goes straight to the page and is never held
 * here; an ordinary field is read back when the person moves on, and a protected one can't be.
 */
export function createStepRecorder(deps: Readonly<{
    page: Readonly<{ browserSessionId: string; viewId: string }>;
    /** The page the live picture shows. */
    readGeneration: () => number;
    execute: (actionId: string, input: Record<string, unknown>) => Promise<ActionExecuteResult | null>;
    words: StepRecorderWords;
    onChange: (state: StepRecorderState) => void;
}>) {
    let state: StepRecorderState = { steps: [], offers: [], missed: false, typing: false };
    let queue: Promise<unknown> = Promise.resolve();
    let closed = false;
    let sequence = 0;
    let seenGeneration = 0;
    /** The field that was pressed last. */
    let field: Field | null = null;
    /** The page's lines before the last step. */
    let before: ReadonlySet<string> | null = null;
    let lookPending = false;

    const publish = (next: Partial<StepRecorderState>) => {
        if (closed) return;
        state = { ...state, ...next };
        deps.onChange(state);
    };
    const enqueue = <T>(work: () => Promise<T>): Promise<T | undefined> => {
        const run = queue.then(async () => closed ? undefined : await work())
            // The connection went away under it: nothing was recorded, and the next press tries again.
            .catch(() => { publish({ missed: true }); return undefined; });
        queue = run;
        return run;
    };
    const automate = async (kind: 'tap' | 'press' | 'check' | 'waitFor', payload: Record<string, unknown>): Promise<BrowserAutomationActionResultV1 | null> => {
        const { timeoutMs } = voiceBrowserAutomationOperandsV1Schema(kind).parse({ payload });
        const result = await deps.execute(`browser.automation.${kind}`, {
            v: 1, ...deps.page, automationRequestId: randomUUID(), navigationGeneration: Math.max(seenGeneration, deps.readGeneration()),
            requestedBy: 'user', requesterRef: { kind: 'browserView', id: deps.page.viewId }, actionKind: kind, payload,
            ...(timeoutMs === undefined ? {} : { timeoutMs }),
        });
        const parsed = result?.ok ? BrowserAutomationActionResultV1Schema.safeParse(result.result).data ?? null : null;
        if (parsed) seenGeneration = Math.max(seenGeneration, parsed.navigationGenerationAfter);
        return parsed;
    };
    const check = async (locator: string, expect: RecordedCheck['expect']) => (await automate('check', { locator, expect }))?.check ?? null;

    /** The page's words, line by line: what a person reads as one thing. */
    const readLines = async (): Promise<ReadonlySet<string> | null> => {
        const result = await automate('waitFor', { locator: 'body', condition: { kind: 'text_changed' } });
        const text = result?.status === 'succeeded' ? result.resultSummary.text : undefined;
        return typeof text === 'string' ? new Set(text.split(/[\n\t]/u).map(line => line.trim()).filter(Boolean)) : null;
    };
    const startTyping = () => { if (!state.typing) publish({ typing: true, offers: [], missed: false }); };
    const append = (act: RecordedAct, title: string) => {
        const last = state.steps.at(-1);
        // Pressing a field only to type in it is one step.
        const replaces = (act.kind === 'setValue' || act.kind === 'secret') && last?.act.kind === 'tap' && last.checks.length === 0
            && field !== null && last.act.locator === field.locator;
        const step: RecordedStep = { id: replaces ? last.id : `recorded_${++sequence}`, title, does: title, act, checks: [] };
        publish({ steps: [...(replaces ? state.steps.slice(0, -1) : state.steps), step], offers: [], missed: false, typing: false });
    };

    /** What was typed becomes a step once the person moves on. */
    const settleTyping = async () => {
        if (!state.typing) return;
        const target = field ?? { locator: FOCUSED, name: null };
        const seen = await check(target.locator, { kind: 'value', value: '' });
        if (seen?.reason === 'protected element') { append({ kind: 'secret' }, deps.words.typeSecret(target.name)); return; }
        const value = seen?.met ? '' : seen?.reason === 'the value was different' ? seen.observed : null;
        // A value the page's owner holds back is no ordinary text, so it isn't written down either.
        if (value === null) { append({ kind: 'setValue', locator: null, value: '' }, deps.words.typeUnread(target.name)); return; }
        const read = await check(target.locator, { kind: 'value', value });
        if (!read?.met) { append({ kind: 'secret' }, deps.words.typeSecret(target.name)); return; }
        append({ kind: 'setValue', locator: target.locator, value }, deps.words.type(value));
        publish({ offers: value ? [{ locator: target.locator, expect: { kind: 'value', value }, title: deps.words.says(value) }] : [] });
    };

    const tap = async (point: Point) => {
        await settleTyping();
        before = await readLines();
        const picked = await deps.execute('browser.diagnostics.elementPicker.start', {
            ...deps.page, v: 1, pickerRequestId: randomUUID(), navigationGeneration: Math.max(seenGeneration, deps.readGeneration()),
            tier: 'cdp', action: 'start', point, diagnosticsInteractionEnabled: true,
        });
        const element = picked?.ok ? BrowserDiagnosticsElementPickerResultV1AnswerSchema.safeParse(picked.result).data : undefined;
        if (element?.status !== 'selected' || !element.selectorPath) { publish({ missed: true }); return; }
        const parsed = parseLocator(element.selectorPath);
        const locator = parsed.strategy === 'read-only' ? null : element.selectorPath;
        const name = element.accessibleName?.trim() || (parsed.strategy === 'role' ? parsed.name : undefined) || null;
        const done = await automate('tap', locator === null ? { x: point.x, y: point.y } : { locator });
        if (done?.status !== 'succeeded') { publish({ missed: true }); return; }
        field = locator === null ? null : { locator, name };
        append({ kind: 'tap', locator }, deps.words.click(name));
    };

    const press = async ({ key, modifiers }: Key) => {
        await settleTyping();
        before = await readLines();
        const done = await automate('press', { key, ...(modifiers.length ? { modifiers: [...modifiers] } : {}) });
        if (done?.status !== 'succeeded') { publish({ missed: true }); return; }
        field = null;
        append({ kind: 'press', locator: null, key, modifiers }, deps.words.press([...modifiers, key].join(' + ')));
    };

    /** Offers what is on the page now and wasn't before, where a test would find it again. */
    const look = async () => {
        lookPending = false;
        const last = state.steps.at(-1);
        if (!last || state.typing || before === null || last.act.kind === 'setValue' || last.act.kind === 'secret') return;
        const now = await readLines();
        if (now === null) return;
        const offers: RecordedCheck[] = [];
        for (const line of now) {
            if (offers.length === OFFERS) break;
            if (before.has(line) || last.checks.some(({ title }) => title === deps.words.shows(line))) continue;
            const locator = `text=${line}`;
            if ((await check(locator, { kind: 'visible' }))?.met) offers.push({ locator, expect: { kind: 'visible' }, title: deps.words.shows(line) });
        }
        if (state.steps.at(-1)?.id === last.id) publish({ offers });
    };

    return {
        tap: (point: Point) => enqueue(() => tap(point)),
        /** `send` puts it on the page: the recorder learns only that something was typed. */
        type: (send: () => void) => enqueue(async () => { send(); startTyping(); }),
        key: (key: Key, send: () => void) => enqueue(async () => {
            const editing = DELETES.has(key.key) || state.typing && (readBrowserPrintablePressKey(key) !== undefined || key.key.startsWith('Arrow')
                || key.key === 'Home' || key.key === 'End' || key.modifiers.some(modifier => modifier !== 'shift'));
            if (!editing) { await press(key); return; }
            send();
            startTyping();
        }),
        /** The picture changed, so there may be something new to check. One look at a time. */
        pageChanged: () => { if (!lookPending) { lookPending = true; void enqueue(look); } },
        addCheck: (offered: RecordedCheck) => {
            const last = state.steps.at(-1);
            if (!last || !state.offers.includes(offered)) return;
            publish({ steps: [...state.steps.slice(0, -1), { ...last, checks: [...last.checks, offered] }], offers: state.offers.filter(item => item !== offered) });
        },
        rename: (id: string, title: string) => publish({ steps: state.steps.map(step => step.id === id ? { ...step, title } : step) }),
        /** Everything the person did, what they typed last included; `null` while that can't be read. */
        finish: async () => { await enqueue(settleTyping); return state.typing ? null : state.steps; },
        dispose: () => { closed = true; },
    };
}
export type StepRecorder = ReturnType<typeof createStepRecorder>;
