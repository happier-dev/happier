/** @vitest-environment jsdom */
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';

import { EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID } from '@happier-dev/protocol/actions/approvalProfiles';

import type { CustomModalInjectedProps } from '@/modal/types';
import type { AssignmentStartInput } from './assignmentStartActions';
import type { Ready } from './AssignmentStartWindow';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.mock('react-native', async () => {
    const { getVitestNodeBuiltin } = await import('@/dev/vitestNodeBuiltins');
    const { createRequire } = getVitestNodeBuiltin<Pick<typeof import('node:module'), 'createRequire'>>('node:module');
    return await vi.importActual(createRequire(import.meta.url).resolve('react-native-web'));
});
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/utils/web/radixCjs', async () => (await import('@/dev/testkit/mocks/radixCjs')).createRadixCjsRealModule());

const { ModalProvider } = await import('@/modal/ModalProvider');
const { Modal } = await import('@/modal');
const { t } = await import('@/text');
const { AssignmentStartReady, AssignmentStartView } = await import('./AssignmentStartWindow');

const SCOPE = { serverId: 'home', accountId: 'nora' };
const LINEAR_SENTENCE = 'Source setup is unavailable.';
const linearUnavailable: NonNullable<Ready['sources'][number]['unavailable']> = {
    failure: { kind: 'assignmentUnavailable' }, pluginId: 'happier.linear', sentence: LINEAR_SENTENCE, remediation: null, remediationLabel: null,
};
const FRESH: Ready = {
    status: 'ready', problem: null, on: false, atOnce: null, responderId: null, defaultResponderId: 'agent:happier.claude/claude',
    responders: [{ id: 'agent:happier.claude/claude', name: 'Claude', mark: 'claude' }, { id: 'agent:happier.codex/codex', name: 'Codex', mark: 'codex' }],
    computer: { machineId: 'studio', name: 'Studio Mac' }, computerStaysAwake: false,
    project: { machineId: 'studio', directory: '/shop' }, workflowRoute: null,
    sources: [
        { id: 'gh', pluginId: 'happier.scm.forge.github', sourceName: 'GitHub', place: 'octo-org/example-app', you: '@nora', computerLogin: undefined, checkout: undefined, on: false, unavailable: null },
        { id: 'li', pluginId: 'happier.linear', sourceName: 'Linear', place: 'Shop', you: null, computerLogin: undefined, checkout: undefined, on: false, unavailable: linearUnavailable },
    ],
    examples: [{ id: '1', sourceId: 'gh', label: '#26', title: 'Checkout loses the postcode' }, { id: '2', sourceId: 'gh', label: '#45', title: 'Open on Sunday' },
        { id: '3', sourceId: 'gh', label: '#51', title: 'Search finds no jugs' }, { id: '4', sourceId: 'li', label: 'SHOP-18', title: 'Old sale' }],
    apply: async () => { throw new Error('replaced by the test'); },
};

let close: (() => Promise<void>) | null = null;
afterEach(async () => { await close?.(); close = null; });

/** The window over an Account whose saved state follows each accepted press. */
async function openWindow(start: Ready, answer: (input: AssignmentStartInput) => Awaited<ReturnType<Ready['apply']>>) {
    const pressed: AssignmentStartInput[] = [];
    function Account(props: CustomModalInjectedProps) {
        const [saved, setSaved] = React.useState(start);
        return <AssignmentStartReady {...props} scope={SCOPE} data={{ ...saved, apply: async input => {
            pressed.push(input);
            const result = answer(input);
            if (result.kind === 'saved' || result.kind === 'partly') setSaved(current => ({ ...current, on: input.on, atOnce: input.atOnce, workflowRoute: '/workflows/fix',
                sources: current.sources.map(source => ({ ...source, on: input.sources[source.id] === true && source.unavailable === null })) }));
            return result;
        } }} />;
    }
    return { pressed, ...await show(Account) };
}

async function show(component: React.ComponentType<CustomModalInjectedProps>) {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    await act(async () => root.render(<ModalProvider />));
    close = async () => { await act(async () => root.unmount()); container.remove(); };
    await act(async () => { Modal.show({ component, webPlacement: 'top', chrome: { kind: 'card', header: 'question', scrollHost: 'bounded', bodyScroll: 'auto', dimensions: { size: 'md' } } }); });
    const find = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
    const until = (condition: () => unknown) => vi.waitFor(async () => { await act(async () => {}); expect(condition(), document.body.textContent ?? '').toBeTruthy(); }, { timeout: 15_000 });
    return { find, until, text: () => document.body.textContent ?? '',
        press: async (id: string) => { await until(() => find(id)); await act(async () => find(id)!.click()); } };
}

it('turns on what can start, shows what stays out, and turns off again with the same choices', async () => {
    const app = await openWindow(FRESH, () => ({ kind: 'saved', set: null }));
    await app.until(() => app.find('assignment-start.apply'));
    // Two of the reader's own issues are worked on; the third waits, and Linear's never shows as if it could start.
    expect(app.text()).toContain('Checkout loses the postcode');
    expect(app.text()).toContain(t('assignmentStart.waits', { issue: '#51' }));
    expect(app.text()).not.toContain('SHOP-18');
    await app.press('assignment-start.options');
    expect(app.text()).toContain(LINEAR_SENTENCE);
    expect(app.find('assignment-start.source.li.on')).toBeNull();

    await app.press('assignment-start.apply');
    // null leaves the choice of the Agent with Fix; the window only names it.
    expect(app.pressed).toEqual([{ on: true, atOnce: 2, responderId: null, sources: { gh: true, li: false } }]);
    await app.until(() => app.find('assignment-start.done'));
    expect(app.text()).toContain(t('assignmentStart.titleOn'));
    expect(app.find('assignment-start.at-once.trigger')).toBeNull();
    expect(app.find('assignment-start.options')).toBeNull();
    // Once it is on, no line claims an issue is waiting that nothing has started.
    expect(app.text()).not.toContain(t('assignmentStart.waits', { issue: '#51' }));

    await app.press('assignment-start.off');
    expect(app.pressed[1]).toEqual({ on: false, atOnce: 2, responderId: null, sources: { gh: true, li: false } });
    await app.until(() => !app.find('assignment-start.off'));
});

it('shows a retained trigger approval in Options and after turning it back on without another question', async () => {
    const source = { ...FRESH.sources[0]!, defaultApprovalProfileId: EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID };
    const app = await openWindow({ ...FRESH, sources: [source] }, () => ({ kind: 'saved', set: null }));
    const asking = t('workflows.triggers.guided.profile.stranger.asking');
    await app.press('assignment-start.options');
    expect(app.find('assignment-start.source.gh')?.textContent).toContain(asking);
    expect(app.find('assignment-start.source.gh.strangers:ask')).toBeNull();

    await app.press('assignment-start.apply');
    await app.until(() => app.find('assignment-start.done'));
    expect(app.text()).toContain(asking);
    expect(app.text()).not.toContain(t('assignmentStart.titleOn'));
    expect(app.pressed).toEqual([{ on: true, atOnce: 2, responderId: null, sources: { gh: true } }]);
});

it('names both sign-ins of a source the work reads with the computer’s own login', async () => {
    const app = await openWindow({ ...FRESH, sources: [{ ...FRESH.sources[0]!, computerLogin: true }] }, () => ({ kind: 'saved', set: null }));
    await app.press('assignment-start.options');
    const names = { source: 'GitHub', name: '@nora' };
    await app.until(() => app.text().includes(t('assignmentStart.youAndComputer', names)));
    expect(app.text()).not.toContain(t('assignmentStart.you', names));
});

it('says where the work happens, and leaves out a source whose Preset asks for the working copy', async () => {
    const asks: Ready['sources'][number] = { ...FRESH.sources[0]!, id: 'asks', checkout: 'ask',
        unavailable: { failure: { kind: 'checkoutChoiceRequired' }, pluginId: 'happier.scm.forge.github', sentence: 'unused', remediation: null, remediationLabel: null } };
    const app = await openWindow({ ...FRESH, computerStaysAwake: true, sources: [{ ...FRESH.sources[0]!, checkout: 'newWorktree' }, asks] }, () => ({ kind: 'saved', set: null }));
    await app.press('assignment-start.options');
    await app.until(() => app.text().includes(t('assignmentStart.ownWorktree')));
    expect(app.text()).toContain(t('assignmentStart.staysOn'));
    expect(app.text()).toContain(t('profiles.launchCheckout.askRefused'));
    expect(app.find('assignment-start.source.asks.on')).toBeNull();
});

it('asks how work from a public repository runs instead of refusing, and presses again with the answer', async () => {
    const outgoing = { kind: 'sometimes' as const, mode: 'default' as const, agentId: 'codex' };
    const app = await openWindow({ ...FRESH, outgoing, outgoingWhenAsked: { ...outgoing, kind: 'asks' } }, input =>
        input.approvals?.gh === undefined ? { kind: 'strangerChoiceRequired', sourceIds: ['gh'] } : { kind: 'saved', set: null });
    const question = 'assignment-start.source.gh.strangers';
    await app.press('assignment-start.apply');
    // The press led to the question: Options opened on it, nothing is chosen for the person, and nothing says it failed.
    await app.until(() => app.find(`${question}:ask`));
    expect(document.activeElement?.contains(app.find(`${question}:ask`))).toBe(true);
    expect(document.activeElement?.textContent).not.toContain('octo-org/example-app');
    expect(document.querySelector('[role="radio"][aria-checked="true"]')).toBeNull();
    expect(app.text()).not.toContain(t('errors.operationFailed'));
    expect(app.text()).not.toContain(t('assignmentStart.asksFirst'));

    // Unanswered, the button leads there again.
    await act(async () => (document.activeElement as HTMLElement).blur());
    await app.press('assignment-start.apply');
    await app.until(() => document.activeElement !== document.body && document.activeElement?.contains(app.find(`${question}:ask`)));

    await app.press(`${question}:ask`);
    expect(app.text()).toContain(t('assignmentStart.asksFirst'));
    await app.press(`${question}:run`);
    expect(app.text()).not.toContain(t('assignmentStart.asksFirst'));
    await app.press('assignment-start.apply');
    expect(app.pressed.map(input => input.approvals)).toEqual([undefined, {}, { gh: null }]);
    await app.until(() => app.find('assignment-start.done'));
});

it('keeps the window and says why when nothing was turned on', async () => {
    const app = await openWindow(FRESH, () => ({ kind: 'refused', failure: { kind: 'projectUnavailable' }, sentence: 'That didn’t work.' }));
    await app.press('assignment-start.apply');
    await app.until(() => app.text().includes('That didn’t work.'));
    expect(app.text()).toContain(t('assignmentStart.title'));
    expect(app.find('assignment-start.apply')).not.toBeNull();
});

it('keeps the choices and the answer while the first press creates the Workflow', async () => {
    let answer!: (result: Awaited<ReturnType<Ready['apply']>>) => void;
    let reading!: (value: boolean) => void;
    function Account(props: CustomModalInjectedProps) {
        const [loading, setLoading] = React.useState(false);
        reading = setLoading;
        // The hook answers with a new value on every render, as here.
        return <AssignmentStartView {...props} scope={SCOPE} data={loading ? { status: 'loading' } : { ...FRESH, apply: () => new Promise(resolve => { answer = resolve; }) }} />;
    }
    const app = await show(Account);
    await app.press('assignment-start.options');
    await app.press('assignment-start.apply');
    await act(async () => reading(true));
    expect(app.text()).toContain(LINEAR_SENTENCE);
    await act(async () => reading(false));
    await act(async () => answer({ kind: 'refused', failure: { kind: 'projectUnavailable' }, sentence: 'That didn’t work.' }));
    await app.until(() => app.text().includes('That didn’t work.'));
    expect(app.text()).toContain(LINEAR_SENTENCE);
});

it('says what keeps a switched-on start from working, with the way to repair it', async () => {
    const app = await openWindow({ ...FRESH, on: true, atOnce: 2, workflowRoute: '/workflows/fix',
        problem: { kind: 'machine_offline', sentence: 'Studio Mac is off.' },
        sources: [{ ...FRESH.sources[0]!, on: true, unavailable: null }] }, () => ({ kind: 'saved', set: null }));
    await app.until(() => app.find('assignment-start.problem.repair'));
    expect(app.text()).toContain('Studio Mac is off.');
    expect(app.find('assignment-start.off')).not.toBeNull();
});

it('waits for an Agent when none is settled, because a start by itself would be refused', async () => {
    const app = await openWindow({ ...FRESH, defaultResponderId: null }, () => ({ kind: 'saved', set: null }));
    await app.press('assignment-start.apply');
    expect(app.text()).toContain(t('assignmentStart.with'));
    expect(app.pressed).toEqual([]);
});

it('keeps an unticked source out when the person retries a paused start', async () => {
    const apply = vi.fn<Ready['apply']>()
        .mockResolvedValueOnce({ kind: 'partly', set: null, sources: [], failures: [{ id: 'li', ...linearUnavailable }] })
        .mockResolvedValueOnce({ kind: 'saved', set: null });
    const paused = { ...FRESH, apply, sources: FRESH.sources.map(source => ({ ...source, on: true, unavailable: null })) };
    const app = await show(props => <AssignmentStartReady {...props} scope={SCOPE} data={paused} />);
    await app.press('assignment-start.options');
    const switchId = 'assignment-start.source.gh.on';
    await app.until(() => app.find(switchId));
    await act(async () => {
        const toggle = app.find(switchId)!;
        (toggle.querySelector<HTMLInputElement>('input[type="checkbox"]') ?? toggle).click();
    });
    await app.press('assignment-start.apply');
    await app.until(() => app.text().includes(LINEAR_SENTENCE));
    await app.press('assignment-start.apply');
    expect(apply.mock.calls.map(([input]) => input.sources)).toEqual([
        { gh: false, li: true }, { gh: false, li: true },
    ]);
});

it('names the source left out when the rest start', async () => {
    const app = await openWindow(FRESH, () => ({ kind: 'partly', set: null, sources: [], failures: [{ id: 'li', ...linearUnavailable }] }));
    await app.press('assignment-start.apply');
    await app.until(() => app.find('assignment-start.done'));
    const source = app.find('assignment-start.source.li');
    expect(source?.textContent ?? '').toContain('Shop');
    expect(source?.textContent ?? '').toContain(LINEAR_SENTENCE);
    expect(app.find('assignment-start.source.li.on')).toBeNull();
});
