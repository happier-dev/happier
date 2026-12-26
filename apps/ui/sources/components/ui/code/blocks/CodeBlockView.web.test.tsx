import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createThemeFixture, flushHookEffects, pressTestInstanceAsync, renderScreen } from '@/dev/testkit';
import { installCodeBlockCommonModuleMocks } from './codeBlockTestHelpers';


(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const themeOverrides = {
    dark: false,
    colors: {
        border: { default: '#ddd' },
        surface: { base: '#fff', inset: '#fff' },
        text: { primary: '#111', secondary: '#666' },
        syntax: {
            default: '#111',
            keyword: '#123456',
            string: '#0a3069',
            comment: '#666',
            number: '#0550ae',
            function: '#8250df',
        },
    },
};

installCodeBlockCommonModuleMocks({
    reactNative: async () => {
        const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
        return createReactNativeWebMock({
            View: ({ children, ...props }: any) => React.createElement('View', props, children),
            Text: ({ children, ...props }: any) => React.createElement('Text', props, children),
            Pressable: ({ children, ...props }: any) => React.createElement('Pressable', props, children),
            ScrollView: ({ children, ...props }: any) => React.createElement('ScrollView', props, children),
            Platform: {
                OS: 'web',
                select: (options: any) => options?.web ?? options?.default ?? options?.ios ?? options?.android,
            },
            AppState: {
                addEventListener: () => ({ remove: () => {} }),
            },
        });
    },
    modal: async () => {
        const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
        return createModalModuleMock().module;
    },
    text: async () => {
        const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
        return createTextModuleMock({ translate: (key: string) => key });
    },
    unistyles: async () => {
        const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
        return createUnistylesMock({
            theme: themeOverrides,
        });
    },
});

vi.mock('expo-clipboard', () => ({
    setStringAsync: vi.fn(async () => {}),
}));

// Storage's consumer graph reaches the native/theme boundary; install it before loading that graph.
const { storage } = await import('@/sync/domains/state/storage');
const initialSettings = storage.getState().settings;
beforeEach(() => storage.setState({ settings: { ...initialSettings, experiments: true,
    featureToggles: { ...initialSettings.featureToggles, 'files.diffSyntaxHighlighting': true,
        'files.syntaxHighlighting.advanced': true },
    filesDiffSyntaxHighlightingMode: 'advanced', filesDiffTokenizationMaxBytes: 1_000_000,
    filesDiffTokenizationMaxLines: 10_000, filesDiffTokenizationMaxLineLength: 10_000 } }));
afterEach(() => storage.setState({ settings: initialSettings }));

type MockWorkerHandle = {
    url: string;
    requests: any[];
    terminated: boolean;
    onmessage: ((event: { data: any }) => void) | null;
    onerror: ((event: { message?: string }) => void) | null;
    flushPending: () => void;
    fail: (message: string) => void;
};

let mockWorkerHandles: MockWorkerHandle[] = [];
let holdWorkerReplies = false;

class MockShikiBrowserWorker implements MockWorkerHandle {
    url: string;
    requests: any[] = [];
    terminated = false;
    onmessage: ((event: { data: any }) => void) | null = null;
    onerror: ((event: { message?: string }) => void) | null = null;
    private pendingReplies: Array<() => void> = [];

    constructor(url: string) {
        this.url = url;
        mockWorkerHandles.push(this);
    }

    postMessage(message: any) {
        if (this.terminated) return;
        this.requests.push(message);
        if (message.type !== 'tokenizeLines') return;
        const deliver = () => {
            if (this.terminated) return;
            const tokensByLine = String(message.code).split('\n').map((line) => (
                line.startsWith('const')
                    ? [{ text: 'const', color: '#f00' }, { text: line.slice(5), color: '#000' }]
                    : [{ text: line.slice(0, 12), color: '#666' }, { text: line.slice(12), color: '#666' }]
            ));
            this.onmessage?.({ data: { id: message.id, ok: true, type: 'tokenizeLines', fg: '#000', tokensByLine } });
        };
        if (holdWorkerReplies) {
            this.pendingReplies.push(deliver);
        } else {
            queueMicrotask(deliver);
        }
    }

    flushPending() {
        while (this.pendingReplies.length > 0) {
            this.pendingReplies.shift()?.();
        }
    }

    fail(message: string) {
        this.onerror?.({ message });
    }

    terminate() {
        this.terminated = true;
    }
}

beforeEach(() => {
    mockWorkerHandles = [];
    holdWorkerReplies = false;
    vi.stubGlobal('Worker', MockShikiBrowserWorker);
});
afterEach(() => {
    vi.unstubAllGlobals();
});

// The generated grammar inventory references packaged `.json.bundle` assets, which only a bundler can load;
// the mock Worker boundary above returns synthetic tokens directly.
vi.mock('@/components/ui/code/highlighting/shiki/loadShikiLanguages', () => ({ loadShikiLanguages: async () => ({}) }));
// Highlighting imports this on demand. Load it now: the flushes below run microtasks and cannot wait for a module load.
await import('@/components/ui/code/highlighting/shiki/loadShikiLanguages');

async function flushReactAsyncWork(): Promise<void> {
    await flushHookEffects({ cycles: 10, turns: 25 });
}

describe('CodeBlockView (web)', () => {
    it.each(['off', 'simple', 'advanced'] as const)('keeps Read and diff code marks through the web %s renderer', async (mode) => {
        storage.setState({ settings: { ...storage.getState().settings, filesDiffSyntaxHighlightingMode: mode } });
        // Shiki is the external syntax engine; retain every source line and split the matched
        // phrase across token boundaries, as its real output does.
        const code = Array.from({ length: 15 }, (_, index) => index === 14
            ? '// must not remount the modal' : `const line${index + 1} = ${index + 1};`).join('\r\n');
        const text = 'must not remount the modal';
        const start = code.indexOf(text);
        const { CodeBlockView } = await import('./CodeBlockView.web');
        const screen = await renderScreen(<CodeBlockView code={code} language="typescript"
            findRanges={[{ start, end: start + text.length, current: true }]} />);
        await flushReactAsyncWork();
        const marked = () => screen.findAllHostsByTestId('find-match-current').map(node => node.children.join('')).join('');
        expect(marked()).toBe(text);
        await screen.update(<CodeBlockView code={code} language="typescript"
            findRanges={[{ start, end: start + text.length, current: false }]} />);
        expect(marked()).toBe('');
        expect(screen.findAllHostsByTestId('find-match-all').map(node => node.children.join('')).join('')).toBe(text);
        await screen.update(<CodeBlockView code={code} language="typescript" />);
        expect(screen.findAllHostsByTestId('find-match-all')).toHaveLength(0);
        await screen.unmount();
    });
    it('applies an owner-scoped container surface', async () => {
        const { CodeBlockView } = await import('./CodeBlockView.web');

        const screen = await renderScreen(
            <CodeBlockView
                code="happier setup"
                containerStyle={{ backgroundColor: '#abcdef' }}
            />,
        );

        expect(JSON.stringify(screen.tree.toJSON())).toContain('#abcdef');
    });

    it('uses Shiki tokens when advanced highlighting is enabled', async () => {
        // Earlier mark cases populate the real cache, while Vitest clears SDK spy history.
        // Evict that theme through its existing owner before asserting engine initialization.
        const { clearShikiCacheForKey, resolveHappierShikiThemeId } = await import('../highlighting/shiki/shikiTokenize.web');
        clearShikiCacheForKey(resolveHappierShikiThemeId({
            isDark: false,
            colors: createThemeFixture(themeOverrides).colors,
        }));

        const { CodeBlockView } = await import('./CodeBlockView.web');

        const screen = await renderScreen(<CodeBlockView
                    code={'const x = 1;'}
                    language={'typescript'}
                    showCopyButton={false}
                    wrap={true}
                />);
        const tree = screen.tree;
        let hasRed = false;
        for (let i = 0; i < 10; i++) {
            // eslint-disable-next-line no-await-in-loop
            await flushReactAsyncWork();
            const redNodes = screen.findAllByType('Text').filter((n) => {
                if ((n as any).type !== 'Text') return false;
                const style = n.props?.style;
                const flattened = Array.isArray(style) ? style.flat() : [style];
                return flattened.some((s: any) => s?.color === '#f00');
            });
            if (redNodes.length > 0) {
                hasRed = true;
                break;
            }
        }

        const tokenizeReq = mockWorkerHandles.flatMap((w) => w.requests).find((r) => r.type === 'tokenizeLines');
        expect(tokenizeReq?.theme?.name ?? tokenizeReq?.themeId).toMatch(/^happier-light-/);
        expect(hasRed).toBe(true);
        expect(JSON.stringify(tree.toJSON())).toContain('const');
    });

    it('mounts a cached block with its tokens in one commit without a plain first pass, and avoids re-highlighting unchanged blocks on rerender', async () => {
        // A Session switch or a recycled transcript row mounts cached code blocks directly in O(1)
        // with their colors on mount, and subsequent rerenders issue 0 worker requests.
        const { CodeBlockView } = await import('./CodeBlockView.web');
        const warm = await renderScreen(<CodeBlockView code={'const warm = 1;'} language={'typescript'} showCopyButton={false} />);
        await flushReactAsyncWork();
        await warm.unmount();
        await Promise.resolve();
        await Promise.resolve();
        // Unmounting the last mounted CodeBlockView deterministically terminates the worker (zero TTL timers).
        expect(mockWorkerHandles.every((w) => w.terminated)).toBe(true);

        const requestsBefore = mockWorkerHandles.reduce((sum, w) => sum + w.requests.length, 0);
        const commits: string[] = [];
        const screen = await renderScreen(<React.Profiler id="block" onRender={(_id, phase) => { commits.push(phase); }}>
            <CodeBlockView code={'const warm = 1;'} language={'typescript'} showCopyButton={false} />
        </React.Profiler>);
        await flushReactAsyncWork();
        const red = screen.findAllByType('Text').filter((n) => {
            const style = n.props?.style;
            return (Array.isArray(style) ? style.flat() : [style]).some((s: any) => s?.color === '#f00');
        });
        expect(red.length).toBeGreaterThan(0);
        expect(commits).toEqual(['mount']);

        // Rerendering with unchanged code/language/theme issues 0 additional worker requests.
        await screen.update(<React.Profiler id="block" onRender={(_id, phase) => { commits.push(phase); }}>
            <CodeBlockView code={'const warm = 1;'} language={'typescript'} showCopyButton={true} />
        </React.Profiler>);
        await flushReactAsyncWork();
        expect(mockWorkerHandles.reduce((sum, w) => sum + w.requests.length, 0)).toBe(requestsBefore);
        await screen.unmount();
    });

    it('renders plain text with stable topology while the worker highlights off-thread, and degrades visibly to plain text when Worker is unavailable', async () => {
        const { clearShikiCacheForKey, readShikiWorkerDiagnostics, resetShikiWorkerDiagnosticsForTests, resolveHappierShikiThemeId } =
            await import('../highlighting/shiki/shikiTokenize.web');
        clearShikiCacheForKey(resolveHappierShikiThemeId({
            isDark: false,
            colors: createThemeFixture(themeOverrides).colors,
        }));
        resetShikiWorkerDiagnosticsForTests();

        // Hold worker replies to inspect the pending plain-text state before tokens arrive.
        holdWorkerReplies = true;
        const { CodeBlockView } = await import('./CodeBlockView.web');
        const screen = await renderScreen(<CodeBlockView code={'const pendingBlock = 7;'} language={'typescript'} showHeaderRow={false} />);
        await flushReactAsyncWork();
        expect(screen.getTextContent()).toContain('const pendingBlock = 7;');
        const worker = mockWorkerHandles.at(-1);
        expect(worker?.requests.some((r) => r.type === 'tokenizeLines')).toBe(true);

        // Deliver worker tokens; text stays intact and colors arrive.
        worker!.flushPending();
        await flushReactAsyncWork();
        const redTokens = screen.findAllByType('Text').filter((n) => {
            const style = n.props?.style;
            return (Array.isArray(style) ? style.flat() : [style]).some((s: any) => s?.color === '#f00');
        });
        expect(redTokens.length).toBeGreaterThan(0);
        await screen.unmount();
        await Promise.resolve();
        await Promise.resolve();
        expect(worker!.terminated).toBe(true);

        // When Worker is unavailable, plain text renders and the default-on diagnostic signal records the failure.
        vi.stubGlobal('Worker', undefined);
        const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
        try {
            const fallbackScreen = await renderScreen(<CodeBlockView code={'const noWorker = 9;'} language={'typescript'} showHeaderRow={false} />);
            await flushReactAsyncWork();
            expect(fallbackScreen.getTextContent()).toContain('const noWorker = 9;');
            expect(readShikiWorkerDiagnostics().countsByReason.worker_unavailable).toBeGreaterThanOrEqual(1);
            await fallbackScreen.unmount();
        } finally {
            logSpy.mockRestore();
        }
    });

    it('mounts each Shiki token as an inherited span, not another app text component', async () => {
        // The block's one app Text owns typography, scaling and selectability; a token only paints its color.
        const { CodeBlockView } = await import('./CodeBlockView.web');
        const code = Array.from({ length: 6 }, (_, index) => `const line${index} = ${index};`).join('\n');
        const screen = await renderScreen(<CodeBlockView code={code} language={'typescript'} showHeaderRow={false} />);
        await flushReactAsyncWork();
        const tokens = screen.findAllByType('Text').filter((n) => (Array.isArray(n.props?.style) ? n.props.style.flat() : [n.props?.style])
            .some((s: any) => s?.color === '#f00'));
        expect(tokens).toHaveLength(6);
        expect(tokens.every((token) => token.props.selectable === undefined)).toBe(true);
        expect(screen.tree.root.findAll((n) => (n.type as { render?: { name?: string } } | null)?.render?.name === 'AppText')).toHaveLength(1);
        await screen.unmount();
    });

    it('keeps a growing block as plain code and highlights it once when it stops growing', async () => {
        const { CodeBlockView } = await import('./CodeBlockView.web');
        const view = (code: string, growing: boolean) => <CodeBlockView code={code} language="typescript" wrap growing={growing} />;
        const requests = () => mockWorkerHandles.flatMap((worker) => worker.requests).filter((request) => request.type === 'tokenizeLines');
        const screen = await renderScreen(view('const growingA = 1;', true));
        await flushReactAsyncWork();
        for (const code of ['const growingA = 1;\nconst b', 'const growingA = 1;\nconst b = 2;']) {
            // eslint-disable-next-line no-await-in-loop
            await screen.update(view(code, true));
            // eslint-disable-next-line no-await-in-loop
            await flushReactAsyncWork();
        }
        expect(requests()).toHaveLength(0);

        await screen.update(view('const growingA = 1;\nconst b = 2;', false));
        await flushReactAsyncWork();
        expect(requests().map((request) => request.code)).toEqual(['const growingA = 1;\nconst b = 2;']);
        expect(JSON.stringify(screen.tree.toJSON())).toContain('#f00');
    });

    it('does not invoke Shiki when highlighting is off', async () => {
        storage.setState({ settings: { ...storage.getState().settings, filesDiffSyntaxHighlightingMode: 'off' } });
        mockWorkerHandles = [];

        const { CodeBlockView } = await import('./CodeBlockView.web');

        const screen = await renderScreen(<CodeBlockView
                    code={'const x = 1;'}
                    language={'typescript'}
                    showCopyButton={false}
                    wrap={true}
                />);
        await flushReactAsyncWork();

        expect(mockWorkerHandles).toHaveLength(0);
        expect(screen.getTextContent()).toContain('const x = 1;');
    });
    it.each([1, 5])('draws a %i MB value a part at a time, and always the match Find is on', async (megabytes) => {
        const { CodeBlockView } = await import('./CodeBlockView.web');
        const code = 'x'.repeat(megabytes * 1024 * 1024 - 5) + 'tail!';
        // What the browser lays out, in characters: the cost of drawing, on any machine.
        const drawn = () => screen.findAllByType('Text').flatMap(node => node.children)
            .reduce((sum, child) => sum + (typeof child === 'string' && /^x/.test(child) ? child.length : 0), 0);
        const screen = await renderScreen(<CodeBlockView code={code} showHeaderRow={false} />);
        expect(drawn()).toBe(200_000);
        expect(screen.getTextContent()).toContain('toolView.partShown');

        await pressTestInstanceAsync(screen.findByProps({ accessibilityLabel: 'toolView.showNextPart' }), 'show the next part');
        expect(drawn()).toBe(400_000);

        // The same block keeps what the person opened when its end arrives.
        await screen.update(<CodeBlockView code={code + '\nmore'} showHeaderRow={false} />);
        expect(drawn()).toBe(400_000);

        // Another value starts from its beginning.
        await screen.update(<CodeBlockView code={'xy' + code.slice(2)} showHeaderRow={false} />);
        expect(drawn()).toBe(200_000);

        const start = 700_000;
        await screen.update(<CodeBlockView code={code} showHeaderRow={false} findRanges={[{ start, end: start + 3, current: true }]} />);
        expect(screen.findAllHostsByTestId('find-match-current').map(node => node.children.join('')).join('')).toBe('xxx');

        await screen.update(<CodeBlockView code={'x'.repeat(200_000)} showHeaderRow={false} />);
        expect(screen.getTextContent()).not.toContain('toolView.partShown');
    });
    it('wraps a plain command only between its words, so a flag never splits across lines', async () => {
        storage.setState({ settings: { ...storage.getState().settings, filesDiffSyntaxHighlightingMode: 'off' } });
        const { CodeBlockView } = await import('./CodeBlockView.web');

        const screen = await renderScreen(<CodeBlockView code={'$ python3 -u --bind 127.0.0.1'} showHeaderRow={false} wrap />);
        await flushReactAsyncWork();

        const unit = screen.findAllByType('Text').find((node) => node.props.children === '--bind');
        expect(unit).toBeDefined();
        const style = ([] as any[]).concat(unit!.props.style).flat();
        expect(style.some((entry: any) => entry?.display === 'inline-block')).toBe(true);
        expect(JSON.stringify(screen.tree.toJSON())).toContain('127.0.0.1');
        // Each word is a span of the block's one app Text, not an app text component per word.
        expect(screen.tree.root.findAll((n) => (n.type as { render?: { name?: string } } | null)?.render?.name === 'AppText')).toHaveLength(1);
    });
});
