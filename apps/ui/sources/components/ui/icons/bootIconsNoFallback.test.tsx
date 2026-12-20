/**
 * @vitest-environment jsdom
 */
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const fallbackLoaderState = vi.hoisted(() => ({
    loadCount: 0,
}));

vi.unmock('@/components/ui/icons/Icon');
vi.unmock('./iconRegistryHuge.generated');

// Observe real dynamic loads of the ~903 kB Phosphor fallback chunk without replacing its implementation.
vi.mock('./iconRegistry.generated', async (importOriginal) => {
    fallbackLoaderState.loadCount += 1;
    return await importOriginal<typeof import('./iconRegistry.generated')>();
});

// Substitute only the third-party native SVG / RN / theme boundaries so real Icon, ChromeGlyph,
// AppRailIcon, and generated registry logic execute end-to-end.
vi.mock('react-native-svg', async () => {
    const ReactModule = await import('react');
    const flattenStyle = (input: unknown): Record<string, unknown> | undefined => {
        if (!input) return undefined;
        if (Array.isArray(input)) {
            const merged: Record<string, unknown> = {};
            for (const item of input) {
                const flat = flattenStyle(item);
                if (flat) Object.assign(merged, flat);
            }
            return Object.keys(merged).length > 0 ? merged : undefined;
        }
        if (typeof input === 'object') {
            const out: Record<string, unknown> = {};
            for (const [k, v] of Object.entries(input as Record<string, unknown>)) {
                if (k === 'transform' && Array.isArray(v)) {
                    out[k] = v
                        .map((entry) => {
                            if (!entry || typeof entry !== 'object') return '';
                            const [[fn, arg]] = Object.entries(entry as Record<string, unknown>);
                            return `${fn}(${String(arg)})`;
                        })
                        .filter(Boolean)
                        .join(' ');
                } else if (v !== undefined) {
                    out[k] = v;
                }
            }
            return Object.keys(out).length > 0 ? out : undefined;
        }
        return undefined;
    };
    const Svg = (props: Record<string, unknown>) => {
        const { testID, children, style, ...svgProps } = props;
        return ReactModule.createElement('svg', {
            ...svgProps,
            style: flattenStyle(style),
            'data-testid': testID,
        }, children as React.ReactNode);
    };
    return {
        default: Svg,
        Svg,
        Path: 'path',
        G: 'g',
        Circle: 'circle',
        Rect: 'rect',
        Line: 'line',
    };
});

vi.mock('react-native', async () => {
    const ReactModule = await import('react');
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    const flattenViewStyle = (input: unknown): Record<string, unknown> | undefined => {
        if (!input) return undefined;
        if (Array.isArray(input)) {
            const merged: Record<string, unknown> = {};
            for (const item of input) {
                const flat = flattenViewStyle(item);
                if (flat) Object.assign(merged, flat);
            }
            return Object.keys(merged).length > 0 ? merged : undefined;
        }
        return typeof input === 'object' ? (input as Record<string, unknown>) : undefined;
    };
    const View = (props: Record<string, unknown>) => {
        const { children, style, ...viewProps } = props;
        return ReactModule.createElement('div', { ...viewProps, style: flattenViewStyle(style) }, children as React.ReactNode);
    };
    return createReactNativeWebMock({ View });
});

vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock({
        theme: {
            colors: {
                text: { primary: '#111', secondary: '#666' },
            },
        },
    });
});

import type { IconName } from './iconRegistry.generated';
import * as hugeRegistryModule from './iconRegistryHuge.generated';
import { Icon } from './Icon';
import { setIconFamily } from './iconFamily';
import { resolvePhosphorIconGlyph } from './resolvePhosphorIconGlyph';
import { AppRailIcon } from '@/components/navigation/shell/appRail/AppRailIcon';

const SOURCES_DIR = join(__dirname, '..', '..', '..');
const MAPPING_JSON_PATH = join(SOURCES_DIR, '..', 'scripts', 'icons', 'mapping.json');

/** Built-in AppRail icons that render with `active={true}` (`weight="fill"`), plus `AppShellThemeToggle`'s `circle-half`. */
const RAIL_FILLED_ICON_NAMES = [
    'chat-circle',
    'chats-circle',
    'check-square',
    'cube',
    'desktop',
    'files',
    'folder',
    'gear',
    'magnifying-glass',
    'pulse',
    'robot',
    'rocket-launch',
    'speedometer',
    'squares-four',
    'tray',
    'tree-structure',
    'users',
] as const satisfies readonly IconName[];

const BOOT_FILLED_REQUIRED_NAMES = [
    ...RAIL_FILLED_ICON_NAMES,
    'circle-half',
] as const satisfies readonly IconName[];

const REGISTRY_ICON_PATTERNS = [
    /<(?:Icon|ChromeGlyph|AppRailIcon)\b[^>]*?\bname\s*=\s*\{?\s*['"]([a-z][a-z0-9-]*)['"](?!\s+in\b)/g,
    /\b(?:iconName|icon)\s*[:=]\s*\{?\s*['"]([a-z][a-z0-9-]*)['"]/g,
];

function readValidMappingNames(): ReadonlySet<string> {
    const raw = JSON.parse(readFileSync(MAPPING_JSON_PATH, 'utf8')) as Record<string, string>;
    const names = new Set<string>();
    for (const [key, value] of Object.entries(raw)) {
        if (key.startsWith('#alias:')) names.add(key.slice('#alias:'.length));
        else names.add(value);
    }
    return names;
}

function collectSourceFiles(target: string, out: string[] = []): string[] {
    const stats = statSync(target);
    if (stats.isFile()) {
        if (/\.tsx?$/.test(target) && !/\.(test|spec|testFixture)\./.test(target)) out.push(target);
        return out;
    }
    for (const entry of readdirSync(target)) {
        collectSourceFiles(join(target, entry), out);
    }
    return out;
}

function scanSurfaceIcons(paths: readonly string[], validNames: ReadonlySet<string>): IconName[] {
    const found = new Set<IconName>();
    for (const target of paths) {
        for (const file of collectSourceFiles(target)) {
            const source = readFileSync(file, 'utf8');
            for (const pattern of REGISTRY_ICON_PATTERNS) {
                for (const match of source.matchAll(pattern)) {
                    const candidate = match[1];
                    if (validNames.has(candidate)) found.add(candidate as IconName);
                }
            }
        }
    }
    return [...found].sort() as IconName[];
}

function readBootFilledPathsMap(): Readonly<Record<string, readonly string[]>> {
    const table = (hugeRegistryModule as Record<string, unknown>).BOOT_FILLED_ICON_PATHS;
    return table && typeof table === 'object' ? (table as Readonly<Record<string, readonly string[]>>) : {};
}

function extractPhosphorFillPaths(component: unknown): string[] {
    const fn = component as (props: object) => React.ReactElement<{ weights?: ReadonlyMap<string, unknown> }>;
    const fillElement = fn({}).props.weights?.get('fill');
    const paths: string[] = [];
    const visit = (node: unknown) => {
        if (!React.isValidElement<{ d?: unknown; children?: React.ReactNode }>(node)) return;
        if (typeof node.props.d === 'string') paths.push(node.props.d);
        React.Children.forEach(node.props.children, visit);
    };
    visit(fillElement);
    return paths;
}

describe('FO-5c boot icons never load the Phosphor fallback chunk', () => {
    beforeEach(() => {
        setIconFamily('hugeicons');
    });

    afterEach(() => {
        document.body.replaceChildren();
    });

    it('renders Welcome, Home, Sidebar/AppRail (active & inactive) and AppShellThemeToggle synchronously with 0 fallback chunk loads', async () => {
        const validNames = readValidMappingNames();
        const welcomeIcons = scanSurfaceIcons([
            join(SOURCES_DIR, 'components', 'onboarding'),
            join(SOURCES_DIR, 'components', 'account', 'auth'),
        ], validNames);
        const homeIcons = scanSurfaceIcons([
            join(SOURCES_DIR, 'components', 'hub'),
        ], validNames);
        const sidebarIcons = scanSurfaceIcons([
            join(SOURCES_DIR, 'components', 'navigation', 'shell'),
            join(SOURCES_DIR, 'components', 'appShell', 'destinations', 'compactAppDestinationCatalog.ts'),
            join(SOURCES_DIR, 'components', 'updates', 'UpdatesPopoverButton.tsx'),
        ], validNames);

        expect(welcomeIcons.length).toBeGreaterThan(20);
        expect(homeIcons.length).toBeGreaterThan(20);
        expect(sidebarIcons.length).toBeGreaterThan(20);

        const uniqueBootRegularIcons = [...new Set([...welcomeIcons, ...homeIcons, ...sidebarIcons])].sort() as IconName[];

        const container = document.createElement('div');
        document.body.appendChild(container);
        const root = createRoot(container);
        try {
            await act(async () => {
                root.render(
                    <>
                        {uniqueBootRegularIcons.map((name) => (
                            <Icon key={`regular:${name}`} name={name} testID={`regular:${name}`} />
                        ))}
                        {RAIL_FILLED_ICON_NAMES.map((name) => (
                            <React.Fragment key={`rail:${name}`}>
                                <AppRailIcon name={name} active={false} />
                                <AppRailIcon name={name} active />
                            </React.Fragment>
                        ))}
                        <Icon name="circle-half" weight="fill" size={18} testID="theme-toggle-fill" />
                    </>,
                );
            });

            // Flush any microtasks to prove no lazy dynamic import was even scheduled.
            await act(async () => {
                await Promise.resolve();
            });

            expect(fallbackLoaderState.loadCount).toBe(0);
            expect(resolvePhosphorIconGlyph('chats-circle')).toBeUndefined();
            expect(resolvePhosphorIconGlyph('circle-half')).toBeUndefined();

            // Every regular boot icon, every inactive + active AppRailIcon, and circle-half must render a real SVG synchronously.
            const expectedSvgCount = uniqueBootRegularIcons.length + RAIL_FILLED_ICON_NAMES.length * 2 + 1;
            const svgs = [...container.querySelectorAll('svg')];
            expect(svgs).toHaveLength(expectedSvgCount);
            for (const svg of svgs) {
                expect(svg.querySelectorAll('path, circle, rect, line').length).toBeGreaterThan(0);
            }
            expect(container.querySelector('svg[data-testid="theme-toggle-fill"]')?.getAttribute('viewBox')).toBe('0 0 256 256');
        } finally {
            await act(async () => root.unmount());
        }
    });

    it('keeps every built-in AppRail filled icon and circle-half in BOOT_FILLED_ICON_PATHS', () => {
        const bootFilled = readBootFilledPathsMap();
        const missing = BOOT_FILLED_REQUIRED_NAMES.filter(
            (name) => !Array.isArray(bootFilled[name]) || bootFilled[name].length === 0,
        );
        expect(missing).toEqual([]);
        expect(fallbackLoaderState.loadCount).toBe(0);
    });

    it('preserves accessibility, mirrored transform, size, and chrome opacity style on boot-filled icons without loading fallback', async () => {
        const container = document.createElement('div');
        document.body.appendChild(container);
        const root = createRoot(container);
        try {
            await act(async () => {
                root.render(
                    <>
                        <Icon
                            name="circle-half"
                            weight="fill"
                            size={18}
                            color="#222"
                            style={{ opacity: 0.8 }}
                            accessibilityLabel="Appearance"
                            testID="boot-filled-labelled"
                        />
                        <Icon
                            name="chats-circle"
                            weight="fill"
                            size={20}
                            mirrored
                            testID="boot-filled-decorative"
                        />
                    </>,
                );
            });

            expect(fallbackLoaderState.loadCount).toBe(0);
            const labelled = container.querySelector('svg[data-testid="boot-filled-labelled"]') as SVGElement | null;
            expect(labelled?.getAttribute('viewBox')).toBe('0 0 256 256');
            expect(labelled?.getAttribute('width')).toBe('18');
            expect(labelled?.getAttribute('height')).toBe('18');
            expect(labelled?.getAttribute('aria-label')).toBe('Appearance');
            expect(labelled?.getAttribute('role')).toBe('img');
            expect(labelled?.style.opacity).toBe('0.8');

            const decorative = container.querySelector('svg[data-testid="boot-filled-decorative"]') as SVGElement | null;
            expect(decorative?.getAttribute('viewBox')).toBe('0 0 256 256');
            expect(decorative?.getAttribute('aria-hidden')).toBe('true');
            expect(decorative?.style.transform).toContain('scaleX(-1)');
        } finally {
            await act(async () => root.unmount());
        }
    });

    it('loads fallback icons without committing an update to an already rendered boot icon', async () => {
        expect(fallbackLoaderState.loadCount).toBe(0);

        const container = document.createElement('div');
        document.body.appendChild(container);
        const root = createRoot(container);
        const bootIconCommits: string[] = [];
        try {
            await act(async () => {
                root.render(
                    <>
                        <React.Profiler id="built-in-icon" onRender={(_, phase) => bootIconCommits.push(phase)}>
                            <Icon name="gear" weight="fill" testID="boot-fill-gear" />
                        </React.Profiler>
                        <Icon name="backspace" testID="phosphor-only-backspace" />
                        <Icon name="file" weight="fill" testID="non-boot-fill-file" />
                        <Icon name="star" weight="fill" testID="pinned-fill-star" />
                    </>,
                );
            });
            await act(async () => {
                await vi.waitFor(() => {
                    expect(fallbackLoaderState.loadCount).toBe(1);
                    expect(resolvePhosphorIconGlyph('backspace')).toBeDefined();
                }, { timeout: 30_000 });
            });

            expect(fallbackLoaderState.loadCount).toBe(1);
            expect(resolvePhosphorIconGlyph('backspace')).toBeDefined();
            expect(container.querySelector('svg[data-testid="boot-fill-gear"]')).not.toBeNull();

            await vi.waitFor(() => {
                for (const id of ['phosphor-only-backspace', 'non-boot-fill-file', 'pinned-fill-star']) {
                    const svg = container.querySelector(`svg[data-testid="${id}"]`);
                    expect(svg, id).not.toBeNull();
                    expect(svg?.getAttribute('viewBox'), id).toBe('0 0 256 256');
                    expect(svg?.querySelectorAll('path').length, id).toBeGreaterThan(0);
                }
            }, { timeout: 10_000 });
            expect(bootIconCommits).toEqual(['mount']);
        } finally {
            await act(async () => root.unmount());
        }
    });

    it('matches Phosphor fill SVG path data byte-for-byte for every BOOT_FILLED_ICON_PATHS entry', async () => {
        const bootFilled = readBootFilledPathsMap();
        const names = Object.keys(bootFilled).sort() as IconName[];
        expect(names).toEqual([...BOOT_FILLED_REQUIRED_NAMES].sort());

        const { ICON_REGISTRY } = await import('./iconRegistry.generated');
        for (const name of names) {
            const expectedPaths = extractPhosphorFillPaths(ICON_REGISTRY[name]);
            expect(expectedPaths.length, name).toBeGreaterThan(0);
            expect(bootFilled[name], name).toEqual(expectedPaths);
        }
    });
});
