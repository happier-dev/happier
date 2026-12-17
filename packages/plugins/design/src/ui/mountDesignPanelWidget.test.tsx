// @vitest-environment jsdom
import { act } from 'react';
import { afterEach, beforeAll, describe, expect, it, onTestFinished, vi } from 'vitest';

import { WORKFLOW_RUN_GET_ACTION_ID_V1 } from '@happier-dev/plugin-sdk/actions';
import { resolveConfiguredWidgetInputs } from '../../../../../apps/cli/src/plugins/testkit/pluginHostContracts.testkit.js';
import { WorkflowRunGetResultV1Schema } from '@happier-dev/plugin-sdk/actions';
import { formatWorkflowDefinitionRefV1 } from '@happier-dev/plugin-sdk/automations';
import { DESIGN_ACTION_IDS, DESIGN_PLUGIN_ID } from '../actions/designActionIds.js';
import { importDesignHtml } from '../artifacts/designMarkup.js';
import { createDesignPackageAssetV1, decodeDesignPackageV1, encodeDesignPackageV1 } from '../artifacts/designPackageV1.js';
import { createPricingHeroResult } from '../testkit/designResults.js';
import { mountDesignPageFixture } from '../testkit/mountDesignPageFixture.js';
import { DESIGN_PANEL_WORKFLOW, designPanelPublication } from '../workflows/designPanel.js';
import { DESIGN_DETAILS_ID, DESIGN_PANEL_CARD_ID, designPlacements } from './designPage.js';
import { mountDesignPanelWidget, type DesignPanelVariantRef } from './mountDesignPanelWidget.js';

const runId = 'c0dd63be-eb6b-47b6-9c75-4f1439f529ab';
const session = { serverId: 'home', sessionId: 'design-session' };
const panelPlacement = designPlacements.find(placement => placement.id === DESIGN_PANEL_CARD_ID);
if (panelPlacement?.container !== 'widget') throw new Error('Expected the Design Panel widget placement');
const { inputs, inputSchema } = panelPlacement;
const resolvedWidget = resolveConfiguredWidgetInputs({
    instance: designPanelPublication(runId, session).source.instance,
    descriptor: { inputs, inputSchema }, providedContext: {}, viewerValues: {},
});
if (resolvedWidget.status !== 'ready') throw new Error('Expected configured Design Panel launch input');
const launchInput = resolvedWidget.input;
const workflowRef = formatWorkflowDefinitionRefV1({
    kind: 'plugin', contribution: { pluginId: DESIGN_PLUGIN_ID, localId: DESIGN_PANEL_WORKFLOW.id },
});
const at = '2026-12-01T10:00:00Z';
const variantRef = (artifactId: string, revision: number): DesignPanelVariantRef => ({
    serverId: session.serverId, artifactId, revision: { headerVersion: revision, bodyVersion: revision },
});
const centered = variantRef('centered', 2);
const split = variantRef('split', 4);
const missing = variantRef('missing', 6);

function run(finished: boolean, sessionId = session.sessionId) {
    return {
        id: runId, sourceArtifactId: null, ownerAccountId: 'account-a', visibleTeamId: null,
        origin: { kind: 'direct', originSessionId: sessionId },
        state: finished ? 'succeeded' : 'running', revision: finished ? 2 : 1, machineId: 'machine-a',
        workflowCustodyState: finished ? 'settled' : 'pending', originDeliveryAckRevision: null,
        availability: { pause: false, resumeBoundary: false, restoreWorkspace: false, cancel: false,
            inspectExecution: false, disabledReasons: [] },
        attentionRequired: false, failureUnseen: false, invocationAttentionRequired: false, attentionSeenFailureAt: null,
        createdAt: at, updatedAt: at, finishedAt: finished ? at : null,
    };
}

function get({ finished = false, sessionId = session.sessionId, sourceRef = workflowRef, output, inputs = {} }: {
    finished?: boolean; sessionId?: string; sourceRef?: string; output?: unknown; inputs?: Record<string, unknown>;
} = {}) {
    return WorkflowRunGetResultV1Schema.parse({
        run: run(finished, sessionId), callerAccess: { canEdit: true },
        definition: DESIGN_PANEL_WORKFLOW.definition, authoredDefinition: DESIGN_PANEL_WORKFLOW.definition,
        acceptedContext: {
            startedBy: 'user', source: { kind: 'catalog', ref: sourceRef, version: '0.0.0' },
            inputs, machineId: 'machine-a', executionTarget: { kind: 'session' },
            materializedLeaves: [], frozenChildren: {},
            workspaceTarget: { project: { machineId: 'machine-a', directory: '/repo', checkoutRootPath: '/repo' } },
            origin: { kind: 'direct', originSessionId: sessionId },
        },
        checkpoint: null,
        ...(output === undefined ? {} : { result: output, finalOutputInvocationId: 'final-invocation' }),
    });
}

const candidate = (index: number, ref: DesignPanelVariantRef) => ({
    index, status: 'completed', results: { variant: { variant: ref, frameIds: ['f1'] } },
});
const summary = {
    variants: [candidate(0, centered), candidate(1, split), candidate(2, missing), { index: 3, status: 'failed', reason: 'The model stopped.' }],
    critique: { status: 'completed', ranking: [
        { variant: split, observations: ['Keeps the comparison near the headline.'] },
        { variant: centered, observations: ['The centered headline reads clearly.'] },
    ], missing: [missing] },
};

async function fixture(executeAction: Parameters<typeof mountDesignPanelWidget>[0]['executeAction'], input: unknown = launchInput,
    openCandidate?: Parameters<typeof mountDesignPanelWidget>[0]['readCandidate']) {
    const element = document.createElement('div');
    document.body.append(element);
    const lifetime = new AbortController();
    const { signal } = lifetime;
    const readCandidate = vi.fn(async (ref: DesignPanelVariantRef) => {
        if (ref.artifactId === missing.artifactId) throw new Error('Artifact revision is unavailable.');
        const work = createPricingHeroResult();
        return { artifactId: ref.artifactId, revision: ref.revision, title: ref.artifactId === split.artifactId ? 'Pricing comparison' : 'Centered headline',
            work: ref.artifactId === split.artifactId
                ? { ...work, frames: { ...work.frames, f1: { ...work.frames.f2!, frameId: 'f1' } } }
                : work };
    });
    const onOpenInDetails = vi.fn<Parameters<typeof mountDesignPanelWidget>[0]['onOpenInDetails']>();
    const onImplement = vi.fn();
    const onSelectToMix = vi.fn();
    let dispose: (() => void) | undefined;
    await act(async () => {
        dispose = mountDesignPanelWidget({ element, signal, session, launchInput: input, executeAction, readCandidate: openCandidate ?? readCandidate,
            onOpenInDetails, onImplement, onSelectToMix });
    });
    disposers.push(() => { dispose?.(); element.remove(); });
    const button = (text: string) => [...element.querySelectorAll('button')]
        .find(node => node.textContent?.trim() === text)!;
    const tab = (index: number) => [...element.querySelectorAll<HTMLButtonElement>('[role=tab]')]
        .find(node => node.textContent?.trim().endsWith(`#${index}`))!;
    return { element, button, tab, readCandidate, onOpenInDetails, onImplement, onSelectToMix, abort: () => lifetime.abort() };
}

const disposers: (() => void)[] = [];
beforeAll(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});
afterEach(() => act(async () => { for (const dispose of disposers.splice(0)) dispose(); }));

describe('mounted Design panel result', () => {
    it('renders retained raster images using a URL admitted by the hosted iframe CSP', async () => {
        const createObjectURL = vi.fn(() => 'blob:https://design.test/preview');
        vi.stubGlobal('URL', Object.assign(class extends URL {}, { createObjectURL, revokeObjectURL() {} }));
        onTestFinished(() => vi.unstubAllGlobals());
        const image = createDesignPackageAssetV1('image/png', Uint8Array.of(1));
        const work = createPricingHeroResult();
        work.assets = [image.assetId];
        const tree = importDesignHtml('<img alt="Retained preview">');
        const layer = tree.nodes[tree.roots[0]!];
        if (layer?.kind !== 'element') throw new Error('Expected the imported image layer');
        layer.assetId = image.assetId;
        work.frames.f1!.layerTree = tree;
        const media = decodeDesignPackageV1(encodeDesignPackageV1({ snapshot: JSON.stringify(work), assets: [image], fontFaces: [] }));
        const panel = await fixture(async () => get({ finished: true, output: { variants: [candidate(0, centered)] } }),
            launchInput, async ref => ({ artifactId: ref.artifactId, revision: ref.revision, title: 'Raster preview', work, media }));

        const preview = panel.element.querySelector('.dpc-live .dpc-host')?.shadowRoot;
        expect(preview?.querySelector('img[alt="Retained preview"]')?.getAttribute('src')).toBe('data:image/png;base64,AQ==');
        expect(createObjectURL).not.toHaveBeenCalled();
    });

    it('observes one terminal result and uses each candidate’s pinned Work in the card, Judge and handoffs', async () => {
        let finish!: (value: unknown) => void;
        const terminal = new Promise<unknown>(resolve => { finish = resolve; });
        const admitted = get();
        const execute = vi.fn(async (actionId: string) => actionId === WORKFLOW_RUN_GET_ACTION_ID_V1 ? admitted : terminal);
        const panel = await fixture(execute);
        expect(panel.element.querySelector('[role=status]')?.textContent).toContain('Drawing');
        expect(panel.readCandidate).not.toHaveBeenCalled();
        await act(async () => finish({ observation: 'terminal', matchedCondition: 'terminal', run: run(true), result: summary }));
        expect(execute.mock.calls.map(([id]) => id)).toEqual([WORKFLOW_RUN_GET_ACTION_ID_V1, 'workflow.run.wait']);
        expect(panel.readCandidate.mock.calls.map(([ref]) => ref)).toEqual([centered, split, missing]);
        expect(panel.element.querySelector('.dpc-live .dpc-host')?.shadowRoot?.textContent).toContain('Your agents keep working.');
        expect(panel.tab(1).textContent).toBe('Centered headline #1');
        expect(panel.tab(2).textContent).toBe('Pricing comparison #2');
        await act(async () => panel.tab(2).click());
        expect(panel.element.querySelector('.dpc-live .dpc-host')?.shadowRoot?.textContent).toContain('Pricing that grows with your team');
        expect(panel.element.querySelector('[aria-label="Judge"]')?.textContent).toContain('Keeps the comparison near the headline.');
        expect(panel.element.querySelector<HTMLElement>('.djb-col')?.textContent).toContain('#2 Pricing comparison');
        await act(async () => panel.button('Implement #2').click());
        expect(panel.onImplement).toHaveBeenCalledWith(expect.objectContaining({ ref: split, frameId: 'f1' }));
        await act(async () => panel.button('Select to Mix').click());
        expect(panel.onSelectToMix).toHaveBeenCalledWith(expect.objectContaining({ ref: split }),
            [expect.objectContaining({ ref: centered }), expect.objectContaining({ ref: split })], expect.any(Function));
        expect(panel.element.querySelector('.dpc-a')).toBeTruthy();
        expect(panel.button('In Details').getAttribute('aria-pressed')).toBe('true');
        expect(panel.readCandidate).toHaveBeenCalledTimes(3);
        expect(execute).toHaveBeenCalledTimes(2);
    });

    it('reuses one exact Work across outcome frames, Judge and card actions', async () => {
        const secondFrame = { ...candidate(1, centered), results: {
            variant: { variant: centered, frameIds: ['f2'] },
        } };
        const revised = { ...centered, revision: { ...centered.revision, headerVersion: 3 } };
        const panel = await fixture(async () => get({ finished: true, output: {
            variants: [candidate(0, centered), secondFrame, candidate(2, revised)],
            critique: { status: 'completed', ranking: [{ variant: centered, observations: ['First revision'] }], missing: [revised] },
        } }));

        await act(async () => panel.tab(2).click());
        expect(panel.element.querySelector('.dpc-live .dpc-host')?.shadowRoot?.textContent)
            .toContain('Pricing that grows with your team');
        await act(async () => panel.button('Open in Details').click());
        const [focused, choices] = panel.onOpenInDetails.mock.calls[0]!;
        expect(focused).toMatchObject({ ref: centered, frameId: 'f2' });
        expect(panel.readCandidate.mock.calls.map(([ref]) => ref)).toEqual([centered, revised]);
        expect(choices[0].opened).toBe(focused.opened);
        expect(choices[2]).toMatchObject({ ref: revised, frameId: 'f1' });
    });

    it('opens a settled panel directly and preserves failures without exposing a missing candidate action', async () => {
        const execute = vi.fn(async () => get({ finished: true, output: summary }));
        const panel = await fixture(execute);
        expect(execute).toHaveBeenCalledTimes(1);
        await act(async () => panel.tab(3).click());
        expect(panel.element.querySelector('[role=alert]')?.textContent).toContain('Artifact revision is unavailable.');
        expect(panel.button('Open in Details').disabled).toBe(true);
        expect(panel.button('Implement #3').disabled).toBe(true);
        await act(async () => panel.tab(4).click());
        expect(panel.element.querySelector('[role=alert]')?.textContent).toContain('The model stopped.');
        await act(async () => panel.tab(2).click());
        await act(async () => panel.button('Open in Details').click());
        expect(panel.onOpenInDetails).toHaveBeenCalledWith(
            expect.objectContaining({ ref: split, frameId: 'f1' }),
            [expect.objectContaining({ ref: centered }), expect.objectContaining({ ref: split })],
        );
        expect(panel.element.querySelector('.dpc-a')).toBeTruthy();
        expect(execute).toHaveBeenCalledTimes(1);
    });

    it('boots the installed Session placement and wires the retained candidate to Details, Mix and Implement', async () => {
        const element = document.createElement('main');
        element.innerHTML = '<p id="status"></p><button id="retry"></button><button id="more"></button><ul id="works"></ul><section id="work"></section>';
        document.body.append(element);
        const lifetime = new AbortController();
        disposers.push(() => { lifetime.abort(); element.remove(); });
        const seed = createPricingHeroResult();
        const retained = { ...seed, viewports: [], frames: Object.fromEntries(
            Object.entries(seed.frames).map(([id, { viewportId: _, ...frame }]) => [id, frame])),
        };
        const panelInput = {
            brief: 'Explore a quieter pricing layout.',
            target: { ref: { serverId: session.serverId, artifactId: 'original-work' }, revision: centered.revision,
                frames: [{ frameId: 'f1', frameRevision: 3 }] },
            engines: [{ agentTarget: { kind: 'agent', agentId: 'codex' } }],
        };
        const openSurface = vi.fn(async (_id: string, _input: unknown) => {});
        const executeAction = vi.fn(async (id: string, value: Record<string, unknown>) => {
            if (id === WORKFLOW_RUN_GET_ACTION_ID_V1) return get({ finished: true, inputs: { ...panelInput, system: null, evidence: [], judgeSelection: [] }, output: { variants: [candidate(0, centered), candidate(1, split)] } });
            if (id === 'artifact.get') return { artifact: {
                artifactId: value.artifactId, header: { kind: retained.kind, title: 'Pinned variant' }, ownerAccountId: 'account-a',
                access: 'owner', body: JSON.stringify(value.revision ? retained : { ...retained, nodes: {}, roots: [], frames: {} }),
                revision: { headerVersion: 5, bodyVersion: (value.revision as DesignPanelVariantRef['revision'] | undefined)?.bodyVersion ?? 5 },
                seq: 1, createdAt: 1, updatedAt: 2,
            } };
            if (id === DESIGN_ACTION_IDS.settings) return { preferences: { breakpoints: [1120, 520] } };
            if (id === 'discussion.list') return { v: 1, serverId: session.serverId, nextCursor: null, incomplete: false, discussions: [] };
            if (id === DESIGN_ACTION_IDS.mixHandoff) return { kind: 'sendResult' };
            if (id === DESIGN_ACTION_IDS.panelStart) return { run: { ...run(false), id: value.runId }, admission: 'created' };
            throw new Error(id);
        });
        const context = {
            surface: { mount: { kind: 'embedded', role: 'widget' }, target: { kind: 'session', sessionId: session.sessionId },
                accountScope: { serverId: session.serverId, accountId: 'account-a' } },
            launchInput, signal: lifetime.signal, hostApi: { executeAction, openSurface },
        };
        await act(async () => {
            await mountDesignPageFixture(context);
            await vi.waitFor(() => expect(executeAction).toHaveBeenCalledWith(DESIGN_ACTION_IDS.settings, {}, expect.anything()));
        });
        const button = (text: string) => [...element.querySelectorAll('button')].find(item => item.textContent?.trim() === text);
        expect(button('Open in Details'), element.querySelector('#status')?.textContent ?? '').toBeTruthy();
        expect(element.querySelector('.dpc-live .dpc-host')?.shadowRoot?.textContent).toContain('Your agents keep working.');
        expect(executeAction.mock.calls.filter(([id]) => id === 'artifact.get').map(([, args]) => args)).toEqual([
            { artifactId: centered.artifactId, revision: centered.revision },
            { artifactId: split.artifactId, revision: split.revision },
        ]);
        await act(async () => button('Select to Mix')!.click());
        expect(element.querySelector('[aria-label="Mix"]')).toBeTruthy();
        const mix = element.querySelector('#work > section');
        expect(mix?.hasAttribute('hidden')).toBe(false);
        const placements = [...mix!.querySelectorAll<HTMLElement>('[aria-label="Design canvas"] .dce-fr')];
        expect(placements.map(placement => placement.style.width)).toEqual(['1120px', '520px']);
        expect(executeAction.mock.calls.filter(([id]) => id === DESIGN_ACTION_IDS.settings)).toHaveLength(1);
        await act(async () => button('Close Mix')!.click());
        expect(button('Select to Mix')).toBeTruthy();
        await act(async () => button('Open in Details')!.click());
        expect(openSurface).toHaveBeenCalledWith(DESIGN_DETAILS_ID, expect.objectContaining({
            artifactId: centered.artifactId, revision: centered.revision, frameId: 'f1',
        }), expect.anything());
        await act(async () => button('Implement #1')!.click());
        expect(executeAction).toHaveBeenCalledWith(DESIGN_ACTION_IDS.mixHandoff, expect.objectContaining({
            sessionId: session.sessionId, variants: [],
            destination: { ref: { serverId: session.serverId, artifactId: centered.artifactId },
                revision: { ...centered.revision, headerVersion: 5 },
                frameId: 'f1', frameRevision: retained.frames.f1!.frameRevision },
        }), expect.anything());

        // The real Details placement receives the Widget’s launch input across the host bridge.
        await act(async () => mountDesignPageFixture({
            ...context, launchInput: openSurface.mock.calls[0]![1],
            surface: { ...context.surface, mount: { kind: 'embedded', role: 'detailsTab' } },
        }));
        await act(async () => button('Regenerate')!.click());
        await vi.waitFor(() => expect(element.querySelector('#status')?.textContent).toBe('Design panel started.'));
        expect(executeAction).toHaveBeenCalledWith(DESIGN_ACTION_IDS.panelStart, expect.objectContaining({
            ...panelInput, sessionId: session.sessionId, runId: expect.any(String),
        }), expect.anything());
        const started = executeAction.mock.calls.find(([id]) => id === DESIGN_ACTION_IDS.panelStart)![1];
        expect(started.runId).not.toBe(launchInput.panelRunId);
    });

    it('releases the exact Run wait when the host unmounts', async () => {
        let observedSignal: AbortSignal | undefined;
        const panel = await fixture(async (actionId, _input, options) => {
            if (actionId === WORKFLOW_RUN_GET_ACTION_ID_V1) return get();
            observedSignal = options.signal;
            return new Promise((_resolve, reject) => {
                options.signal.addEventListener('abort', () => reject(options.signal.reason), { once: true });
            });
        });
        expect(observedSignal?.aborted).toBe(false);
        await act(async () => panel.abort());
        expect(observedSignal?.aborted).toBe(true);
        expect(panel.element.childElementCount).toBe(0);
        expect(panel.readCandidate).not.toHaveBeenCalled();
    });

    it('rejects a different launch Home, Run origin or Workflow before opening Artifacts', async () => {
        const execute = vi.fn(async () => get({ finished: true, output: summary }));
        const wrongHome = await fixture(execute, { ...launchInput, session: { ...session, serverId: 'other-home' } });
        expect(wrongHome.element.querySelector('[role=alert]')).toBeTruthy();
        expect(execute).not.toHaveBeenCalled();
        const unrelatedRun = await fixture(async () => get({ finished: true, sessionId: 'different-session', output: summary }));
        expect(unrelatedRun.element.querySelector('[role=alert]')).toBeTruthy();
        expect(unrelatedRun.readCandidate).not.toHaveBeenCalled();
        const unrelatedWorkflow = await fixture(async () => get({ finished: true, sourceRef: 'builtin:another-flow', output: summary }));
        expect(unrelatedWorkflow.element.querySelector('[role=alert]')).toBeTruthy();
        expect(unrelatedWorkflow.readCandidate).not.toHaveBeenCalled();
    });
});
