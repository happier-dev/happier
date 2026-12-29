// @vitest-environment jsdom

import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { Text } from 'react-native';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { createSessionFilesViewFixture, prepareSessionFilesViewTestkit } from '@/components/sessions/files/views/sessionFilesViewTestkit';
import { Typography } from '@/constants/Typography';
import { formatWithCachedDateTimeFormatter } from '@/utils/datetime/cachedIntlFormatters';
import { formatAppDataBytes } from '@/utils/datetime/formatAppDataBytes';
import { toTestIdSafeValue } from '@/utils/ui/toTestIdSafeValue';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { chromium, type Browser } from 'playwright';

import { createThemeFixture } from '@/dev/testkit';
import { installWebLayoutBridge, measureWebLayout, resolveChromiumExecutable } from '@/dev/testkit/render/measureWebLayout';
import { WorkspaceRepositoryTreeList } from './WorkspaceRepositoryTreeList';

const { fileName, subject, modified } = vi.hoisted(() => ({
    fileName: 'Quarterly customer onboarding requirements and timeline.md',
    subject: 'Revise the prerequisites and delivery schedule for onboarding',
    modified: 1798545600000,
}));

vi.mock('react-native', async () => (await import('@/dev/testkit/render/measureWebLayout')).createReactNativeWebLayoutMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('react-native-reanimated', async () => (await import('@/dev/testkit/mocks/reanimated')).createReanimatedWebHostsMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
installWebLayoutBridge({ sizeChangesOnly: true });
await prepareSessionFilesViewTestkit();

const folderName = 'Unmodified folder';
const sizeLabel = formatAppDataBytes(954, { kind: 'storage' });
const dateLabel = formatWithCachedDateTimeFormatter(modified, undefined, {
    month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
});
const details = `${sizeLabel} · ${dateLabel}`;

let browser: Browser;
beforeAll(async () => {
    browser = await chromium.launch({ executablePath: resolveChromiumExecutable(), chromiumSandbox: true });
});
afterAll(async () => { await browser?.close(); });

it.each([390, 396, 900])('gives the filename usable space with Size and date at %i px', async (width) => {
    const container = document.createElement('main');
    container.style.cssText = `width:${width}px; height:400px; display:flex; flex-direction:column`;
    document.body.appendChild(container);
    const fixture = await createSessionFilesViewFixture({
        rootPath: '/b29-code-layout',
        rpc: ({ method }) => method === RPC_METHODS.LIST_DIRECTORY ? {
            success: true, truncated: false, gitIgnoreAvailable: true, entries: [
                { name: fileName, type: 'file', size: 954, modified },
                { name: folderName, type: 'directory' },
            ],
        } : undefined,
    });
    const root = createRoot(container);
    try {
        await act(async () => root.render(fixture.wrap(
            <WorkspaceRepositoryTreeList
                theme={createThemeFixture()}
                scope={fixture.scope}
                detailsMode
                presentation="inline"
                expandedPaths={[]}
                onExpandedPathsChange={() => {}}
                onOpenFile={() => {}}
                folderPage={{ onOpenFolder: () => {}, width }}
                renderRowMetadata={() => <Text numberOfLines={1}>2 days ago</Text>}
                renderRowSubtitle={node => width < 900 && node.name === fileName
                    ? <Text numberOfLines={1} style={Typography.variant('meta')}>{subject}</Text> : null}
            />,
        )));
        await vi.waitFor(() => expect(container.textContent).toContain(fileName));
        const layout = await measureWebLayout(container, {
            viewport: { width, height: 400 },
            browser,
            texts: [fileName, folderName, subject, sizeLabel, dateLabel, details],
            settle: act,
            ...(width < 900 && process.env.HAPPIER_CODE_LAYOUT_SCREENSHOTS
                ? { screenshotPath: `${process.env.HAPPIER_CODE_LAYOUT_SCREENSHOTS}/b29-code-${width}.png` }
                : {}),
        });
        const name = layout.textRects(fileName)[0]!;
        const folder = layout.textRects(folderName)[0]!;
        expect(name.width).toBeGreaterThan(width < 900 ? 190 : 260);
        const size = layout.textRects(sizeLabel)[0];
        if (width < 900) {
            const commit = layout.textRects(subject)[0]!;
            expect(commit.top).toBeGreaterThanOrEqual(name.bottom - 1);
            const first = name.top < folder.top ? name : folder;
            const second = name.top < folder.top ? folder : name;
            const detailsRect = layout.textRects(details)[0]!;
            expect(detailsRect.left).toBeCloseTo(name.left, 0);
            expect(detailsRect.right).toBeLessThanOrEqual(commit.left);
            expect(detailsRect.top).toBeCloseTo(commit.top, 0);
            const firstRow = layout.rects.get(`repository-tree-row-${toTestIdSafeValue(fileName)}`)?.[0];
            const secondRow = layout.rects.get(`repository-tree-row-${toTestIdSafeValue(folderName)}`)?.[0];
            expect(firstRow?.height).toBe(secondRow?.height);
            expect(second.top - first.top).toBeCloseTo(firstRow!.height, 0);
        } else {
            expect(size?.top).toBeLessThan(name.bottom);
            expect(size?.left).toBeGreaterThan(name.right);
            const date = layout.textRects(dateLabel)[0];
            expect(date?.top).toBeCloseTo(size!.top, 0);
            expect(date?.right).toBeLessThanOrEqual(width);
        }
    } finally {
        await act(async () => root.unmount());
        container.remove();
        await fixture.dispose();
    }
});
