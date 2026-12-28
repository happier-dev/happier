// @vitest-environment jsdom

import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { View } from 'react-native';
import { expect, it, vi } from 'vitest';
import {
    HAPPIER_COLLECTION_ROW_METRICS as metrics,
    HappierCollectionRowContent,
    HappierStatusDot,
} from '@happier-dev/plugin-ui/presentation';

import { PinIcon } from '@/components/sessions/shell/sessionPinIcons';
import { TagIcon } from '@/components/sessions/shell/sessionTagIcons';
import { IconButton } from '@/components/ui/buttons/IconButton';
import { Icon } from '@/components/ui/icons/Icon';
import { installWebLayoutBridge, measureWebLayout } from '@/dev/testkit/render/measureWebLayout';
import { darkTheme, lightTheme } from '@/theme';
import { t } from '@/text';

import { CollectionRowTitle } from './CollectionRowContent';
import { CollectionRequestPeek } from './CollectionRequestPeek';

vi.mock('react-native', async () => vi.importActual('react-native-web'));
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.unmock('@/components/ui/icons/Icon');

installWebLayoutBridge();

const widths = [260, 320, 390] as const;
const request = { kind: 'permission', serverId: 'home-unknown', sessionId: 'session-a', requestId: 'request-a', turnId: 'turn-a' } as const;
const title = 'Fix settings modal remount when switching tabs between the editor and the preview';

it.each([['light', lightTheme], ['dark', darkTheme]] as const)(
    'leaves the request in place beside the row actions at all three widths in %s mode',
    async (themeName, theme) => {
        const host = document.createElement('div');
        document.body.appendChild(host);
        const root = createRoot(host);
        const screenshots = join(tmpdir(), 'collection-row-actions');
        const actionSize = metrics.actionPx;
        const actionEdge = metrics.actionGap / 2;
        const iconColor = theme.colors.text.secondary;
        const actions = [
            { id: 'tag', label: t('sessionTags.editTagsLabel'), icon: <TagIcon size={14} color={iconColor} /> },
            { id: 'pin', label: t('sessionInfo.pinSession'), icon: <PinIcon size={14} color={iconColor} /> },
            { id: 'more', label: t('common.moreActions'), icon: <Icon name="dots-three" size={14} color={iconColor} /> },
        ];
        const measure = async (state: 'rest' | 'hover-request' | 'hover-no-request') => {
            const hovered = state !== 'rest';
            const hasRequest = state !== 'hover-no-request';
            await act(async () => root.render(
                <div style={{ boxSizing: 'border-box', width: 430, height: 154, padding: 20, display: 'grid', rowGap: 10, background: theme.colors.surface.base }}>
                    {widths.map(width => (
                        <div key={width} data-testid={`row-${width}`} style={{ width }}>
                            <HappierCollectionRowContent
                                density="compact"
                                sidebar
                                fills={{ selected: theme.colors.surface.hover, hover: theme.colors.surface.hover }}
                                hovered={hovered}
                                identity={<Icon name="terminal" size={14} color={iconColor} />}
                                title={<CollectionRowTitle density="compact" style={{ color: theme.colors.text.primary }}>{title}</CollectionRowTitle>}
                                renderContainer={(content, style) => <View style={style}>{content}</View>}
                                trailingProps={{ testID: `trailing-${width}` }}
                                trailing={hasRequest ? (
                                    <CollectionRequestPeek request={request} testID={`request-${width}`}>
                                        <HappierStatusDot glyph="review" color={theme.colors.accent.orange} size={metrics.statusSlotPx} />
                                    </CollectionRequestPeek>
                                ) : <View style={{ width: metrics.statusSlotPx }} />}
                                engagedTrailing={hovered ? {
                                    actionCount: actions.length,
                                    keepRestingControl: hasRequest,
                                    node: actions.map(action => (
                                        <IconButton
                                            key={action.id}
                                            testID={`${action.id}-${width}`}
                                            accessibilityLabel={action.label}
                                            icon={action.icon}
                                            size={actionSize}
                                            variant="plain"
                                            interactiveTargetEdgesPx={{ leading: actionEdge, trailing: actionEdge, top: 0, bottom: 0 }}
                                            onPress={() => {}}
                                        />
                                    )),
                                } : undefined}
                            />
                        </div>
                    ))}
                </div>,
            ));
            return measureWebLayout(host, {
                viewport: { width: 430, height: 154 },
                settle: replay => act(replay),
                ...(existsSync(screenshots) ? { screenshotPath: join(screenshots, `${themeName}-${state}.png`) } : {}),
            });
        };
        try {
            const rest = await measure('rest');
            const hovered = await measure('hover-request');
            const withoutRequest = await measure('hover-no-request');

            for (const width of widths) {
                const requestAtRest = rest.rect(`request-${width}`);
                const requestOnHover = hovered.rect(`request-${width}`);
                expect(requestOnHover).toMatchObject({
                    left: requestAtRest.left,
                    top: requestAtRest.top,
                    width: requestAtRest.width,
                    height: requestAtRest.height,
                    receivesPointer: true,
                });
                for (const layout of [hovered, withoutRequest]) {
                    const row = layout.rect(`row-${width}`);
                    let previousRight: number | undefined;
                    for (const { id } of actions) {
                        const action = layout.rect(`${id}-${width}`);
                        expect(action).toMatchObject({ width: actionSize, height: actionSize, receivesPointer: true });
                        expect(action.left).toBeGreaterThanOrEqual(row.left);
                        expect(action.right).toBeLessThanOrEqual(row.right);
                        if (previousRight !== undefined) expect(action.left - previousRight).toBeCloseTo(metrics.actionGap, 1);
                        previousRight = action.right;
                    }
                    const more = layout.rect(`more-${width}`);
                    if (layout === hovered) {
                        expect(requestOnHover.left - more.right).toBeCloseTo(metrics.actionGap, 1);
                    } else {
                        expect(more.right).toBeCloseTo(layout.rect(`trailing-${width}`).right, 1);
                    }
                }
            }
        } finally {
            await act(async () => root.unmount());
            host.remove();
        }
    },
);
