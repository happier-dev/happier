import { expect, it } from 'vitest';
import type { PluginAccountActionContext } from '@happier-dev/plugin-sdk/actions';

import { DESIGN_ACTION_IDS } from './designActionIds.js';
import { designPanelResultActions } from './designPanelResultActions.js';

const candidate = (bodyVersion: number) => ({
    variant: { serverId: 'home', artifactId: 'layout', revision: { headerVersion: 1, bodyVersion } },
    frameIds: ['frame'],
});
const earlier = candidate(1);
const later = candidate(2);
const variants = [
    { index: 0, status: 'completed', results: { variant: earlier } },
    { index: 1, status: 'completed', results: { variant: later } },
    { index: 2, status: 'failed', reason: 'provider_unavailable' },
];
const context = { signal: new AbortController().signal } as PluginAccountActionContext;

it.each([0, 1, 2])('distinguishes %i reviewed revisions from the two the Judge received', async (reviewed) => {
    const judgeCandidates = [earlier, later];
    const summary = await designPanelResultActions[DESIGN_ACTION_IDS.panelSummary].run({ variants, judgeOutcomes: [{
        index: 0, status: 'completed', results: {
            prepareJudge: { judgeCandidates, reviewFrames: judgeCandidates.map(candidate => ({ candidate, frames: [] })) },
            renderJudge: [],
            critique: { consumedImageCount: 0, value: { reviews: judgeCandidates.slice(0, reviewed).map(({ variant }, index) => ({
                variant, notes: index === 0 ? [{ text: 'Keep the earlier hierarchy.' }] : [],
            })) } },
        },
    }] }, context);
    expect(summary).toEqual({ variants, critique: {
        status: reviewed === 2 ? 'completed' : 'failed',
        ...(reviewed < 2 ? { reason: 'invalid_output' } : {}),
        reviews: judgeCandidates.slice(0, reviewed).map(({ variant }, variantIndex) => ({
            variant, variantIndex, basis: 'structure',
            notes: variantIndex === 0 ? [{ variantIndex, note: expect.objectContaining({
                firstMessage: expect.objectContaining({ content: { v: 1, parts: [{ t: 'text', text: 'Keep the earlier hierarchy.\n\nNo renderer was available, so it read the markup, not the rendering.' }] } }),
            }) }] : [],
        })),
    } });
});
