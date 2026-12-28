/** @vitest-environment jsdom */
import * as React from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { createDeferred } from '@/dev/testkit/hooks/createDeferred';

import { RetainedPanelSurface } from './RetainedPanelSurface';

const pause = (ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms); });
const environment = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
const previousActEnvironment = environment.IS_REACT_ACT_ENVIRONMENT;
let container: HTMLElement;
let root: Root;

beforeEach(() => {
    // The browser's own scheduling is the subject here; `act` would drain it differently.
    environment.IS_REACT_ACT_ENVIRONMENT = false;
    container = document.createElement('div');
    root = createRoot(container);
});
afterEach(() => {
    root.unmount();
    environment.IS_REACT_ACT_ENVIRONMENT = previousActEnvironment;
});

// Hiding several suspended surfaces moments apart used to leave React retrying them without end, at full processor use.
it('goes quiet after several suspended surfaces are hidden moments apart', async () => {
    let commits = 0;
    let hide: (id: number) => void = () => undefined;
    const ids = [0, 1, 2];
    function Panes() {
        const [hidden, setHidden] = React.useState<readonly number[]>([]);
        hide = (id) => setHidden((current) => [...current, id]);
        return ids.map((id) => (
            <RetainedPanelSurface key={id} isActive={!hidden.includes(id)} suspendWhenHidden>
                <span>{id}</span>
            </RetainedPanelSurface>
        ));
    }
    root.render(<React.Profiler id="panes" onRender={() => { commits += 1; }}><Panes /></React.Profiler>);
    await pause(50);
    for (const id of ids) { hide(id); await pause(2); }
    expect(commits).toBeGreaterThan(0);
    await vi.waitFor(async () => {
        const before = commits;
        await pause(400);
        expect(commits - before).toBe(0);
    }, { timeout: 4_000 });
});

// React holds a finished retry for a moment before committing it, so the second body can arrive before or during that commit.
it.each(['before', 'during'] as const)('shows both waiting bodies when one arrives %s the commit of the other one\'s retry', async (timing) => {
    const first = createDeferred<string>();
    const second = createDeferred<string>();
    let firstShownWhenSecondArrived: boolean | null = null;
    function Body({ value, onShown }: Readonly<{ value: Promise<string>; onShown?: () => void }>) {
        const text = React.use(value);
        React.useLayoutEffect(() => { onShown?.(); }, [onShown]);
        return <p>{text}</p>;
    }
    const arriveSecond = () => {
        firstShownWhenSecondArrived ??= container.textContent!.includes('first');
        second.resolve('second');
    };
    let reveal: (count: number) => void = () => undefined;
    function Page() {
        const [count, setCount] = React.useState(0);
        reveal = setCount;
        return <>
            {count > 0 ? <React.Suspense fallback={<i>waiting 1</i>}><Body value={first.promise} onShown={timing === 'during' ? arriveSecond : undefined} /></React.Suspense> : null}
            {count > 1 ? <React.Suspense fallback={<i>waiting 2</i>}><Body value={second.promise} /></React.Suspense> : null}
            <RetainedPanelSurface isActive={count < 2} suspendWhenHidden><span>parked</span></RetainedPanelSurface>
        </>;
    }
    root.render(<Page />);
    await pause(20);
    reveal(1);
    await pause(2);
    reveal(2);
    await vi.waitFor(() => { expect(container.textContent).toContain('waiting 1'); expect(container.textContent).toContain('waiting 2'); });
    first.resolve('first');
    if (timing === 'before') { await pause(20); arriveSecond(); }
    await vi.waitFor(() => {
        expect([...container.querySelectorAll('p')].map((node) => [node.textContent, node.style.display])).toEqual([['first', ''], ['second', '']]);
    }, { timeout: 2_000 });
    expect(firstShownWhenSecondArrived).toBe(timing === 'during');
    expect(container.textContent).not.toContain('waiting');
});
