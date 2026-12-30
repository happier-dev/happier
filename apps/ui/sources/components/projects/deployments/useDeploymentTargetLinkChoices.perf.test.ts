import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDeploymentTargetLinkHeaderV1 } from '@happier-dev/deployments/testing/v1';
import { act, renderScreen, standardCleanup } from '@/dev/testkit';
import * as readTransport from './deploymentReadTransport';
import { useDeploymentTargetLinkChoices } from './useDeploymentTargetLinkChoices';

afterEach(() => {
    vi.restoreAllMocks();
    standardCleanup();
});

describe('useDeploymentTargetLinkChoices performance (D5)', () => {
    it('does not re-fetch unchanged targetLinks when targets array identity rebuilds across detail refreshes', async () => {
        const readTargetLinks = vi.fn(async (_scope: unknown, links: readonly any[]) => {
            if (links.some(link => link.contentArtifactId === null)) {
                return { ok: false as const, failure: { code: 'deployment_content_unavailable' } };
            }
            return {
                ok: true as const,
                value: links.map(link => ({
                    targetLink: link,
                    title: `DB ${link.id}`,
                    content: { v: 1, provider: { kind: 'neon' } },
                })),
            };
        });
        vi.spyOn(readTransport, 'createDeploymentReadTransport').mockReturnValue({
            readTargetLinks,
        } as any);

        const lifetime = {
            scope: { serverId: 'srv-1', accountId: 'acc-1' },
            isCurrent: () => true,
            onRetire: () => ({ dispose() {} }),
        };
        const makeLink = (bodyVersion: number) => createDeploymentTargetLinkHeaderV1({
            id: 'tl-1',
            environmentId: 'env-1',
            contentArtifactId: 'art-tl-1',
            contentHeaderVersion: 1,
            contentBodyVersion: bodyVersion,
        });

        const lastResult: { current: ReturnType<typeof useDeploymentTargetLinkChoices> | null } = { current: null };
        function Harness(props: Readonly<{ bodyVersion: number; tick: number }>) {
            // Fresh targets array & fresh link object on every parent re-render (mimics detail refresh)
            const targets = [{ targetLink: makeLink(props.bodyVersion) }, { targetLink: createDeploymentTargetLinkHeaderV1({
                id: 'retired-db', environmentId: 'env-1', contentArtifactId: null, deletedAtMs: 1,
            }) }];
            lastResult.current = useDeploymentTargetLinkChoices({
                lifetime,
                environmentId: 'env-1',
                targets,
                presented: true,
            });
            return React.createElement('View', { testID: `tick-${props.tick}` });
        }

        const screen = await renderScreen(React.createElement(Harness, { bodyVersion: 1, tick: 0 }));
        try {
            await vi.waitFor(() => {
                expect(readTargetLinks).toHaveBeenCalledTimes(1);
                expect(lastResult.current?.choices.kind).toBe('ready');
            });

            expect(lastResult.current?.choices.rows.map(row => row.title)).toEqual(['DB tl-1']);

            // 3 unrelated parent re-renders with identical targetLink versions -> 0 extra E2EE fetches!
            for (const tick of [1, 2, 3]) {
                await act(async () => {
                    await screen.update(React.createElement(Harness, { bodyVersion: 1, tick }));
                    await Promise.resolve();
                });
            }
            expect(readTargetLinks).toHaveBeenCalledTimes(1);
            expect(lastResult.current?.choices.kind).toBe('ready');

            // Real-change control: bumped contentBodyVersion DOES trigger a fresh read!
            await act(async () => {
                await screen.update(React.createElement(Harness, { bodyVersion: 2, tick: 4 }));
            });
            await vi.waitFor(() => {
                expect(readTargetLinks).toHaveBeenCalledTimes(2);
            });
        } finally {
            await screen.unmount();
        }
    });
});
