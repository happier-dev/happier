// @vitest-environment jsdom
import { act } from 'react';
import { PLUGIN_UI_PRIVATE_HOSTED_WEB_ACCOUNT_DATA_TRANSPORT_KEY } from '../../../../plugin-sdk/src/ui/privateCarrierKeys.js';
import type { JsonValue } from '@happier-dev/plugin-sdk';
import type { PluginHostedWebArtifactBinaryOperationV1, SurfaceContext } from '@happier-dev/plugin-sdk/ui';
import { ArtifactActionOutputSchemasV1 } from '@happier-dev/plugin-sdk/resources';
import {
    DESIGN_PANEL_IMPROVE_LOOP_ID, DESIGN_PANEL_KEEP_BEST_ID, DESIGN_PANEL_PREPARE_DRAFT_ID, DesignPanelCandidateSchema,
    designPanelImproveEvaluationProjection,
} from '../workflows/designPanelResults.js';
import { runSessionInputHandoffV1, SessionInputHandoffInputV1Schema, SessionInputHandoffResultV1Schema, type SessionInputHandoffResultV1 } from '@happier-dev/plugin-sdk/sessions';
import { ComposerTransactionV1Schema, type ComposerSnapshotV1, type PluginUiDeviceStateRequestV1, type PluginUiDeviceStateResultV1 } from '@happier-dev/plugin-sdk/ui';
import { createDesignMixFixture, frameId, pinned, work } from '../../testkit/designMixFixture.js';
import { DesignExploreAttachmentValueSchema, designExploreDispatchContext } from '../artifacts/designExplore.js';
import { ArtifactActionInputSchemasV1 } from '@happier-dev/plugin-sdk/resources';
import { designActions } from '../actions/designActions.js';
import { DESIGN_BUILD_MESSAGE } from '../actions/designBuildInstruction.js';
import { DesignFrameV1Schema, DesignWorkV1Schema } from '../artifacts/designWorkV1.js';
import { designProposalActions, DESIGN_REFINEMENT_ATTACHMENT } from '../actions/designProposalActions.js';
import { DESIGN_MIX_ATTACHMENT_ID, DESIGN_REFINEMENT_ATTACHMENT_ID } from '../actions/designAttachmentIds.js';
import { designSelectionAttachment } from './designWorkIntents.js';
import { afterEach, beforeAll, describe, expect, it, onTestFinished, vi } from 'vitest';
import { PluginError } from '@happier-dev/plugin-sdk/errors';

import {
    CanvasEditDecisionInputV1Schema, DiscussionCreateInputV1Schema, DiscussionCreateResultV1Schema, DocEditDecisionResultV1Schema,
    PROJECT_SOURCE_READ_ACTION_ID_V1, SESSION_INPUT_HANDOFF_ACTION_ID_V1, WORKFLOW_RUN_GET_ACTION_ID_V1, WORKFLOW_RUN_START_ACTION_ID_V1,
    WorkflowInvocationListResultV1Schema, WorkflowRunGetResultV1Schema, prepareCanvasDiscussionMutationV1, type PluginAccountActionContext,
} from '@happier-dev/plugin-sdk/actions';
import { executeCanvasEditDecisionV1, resolveConfiguredWidgetInputs } from '../../../../../apps/cli/src/plugins/testkit/pluginHostContracts.testkit.js';
import { createPluginDeviceState } from '../../../../../apps/ui/sources/components/plugins/surfaces/pluginDeviceState';
import { SESSION_MESSAGE_SEND_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { WorkflowRunStartRequestV1Schema } from '@happier-dev/protocol/workflows/actionsV1';
import { resolveWorkflowContextInputsV1 } from '@happier-dev/protocol/workflows/workflowStartPreparationV1';
import { materializeWorkflowStepInput } from '../../../../../apps/cli/src/daemon/workflows/input.js';
import { formatWorkflowDefinitionRefV1 } from '@happier-dev/plugin-sdk/automations';
import { createSurfaceContextFixture } from '@happier-dev/plugin-sdk/testing';
import { designPanelRegenerationInput, designPanelStartAction } from '../actions/designPanelActions.js';
import { DesignProposalDiscussionReceiptSchema } from '../actions/designProposalContracts.js';
import { DESIGN_ACTION_IDS, DESIGN_PLUGIN_ID, designActionName } from '../actions/designActionIds.js';
import { importDesignHtml } from '../artifacts/designMarkup.js';
import { createDesignPackageAssetV1, decodeDesignPackageV1, encodeDesignPackageV1 } from '../artifacts/designPackageV1.js';
import { createPricingHeroResult } from '../testkit/designResults.js';
import { mountDesignPageFixture } from '../testkit/mountDesignPageFixture.js';
import { publishedDiscussions } from '../testkit/publishedDiscussions.js';
import { DESIGN_PANEL_IMPROVE_WORKFLOW, DESIGN_PANEL_WORKFLOW, designPanelPublication } from '../workflows/designPanel.js';
import { DESIGN_DETAILS_ID, DESIGN_PANEL_CARD_ID, designPlacements } from './designPage.js';
import { mountDesignPanelWidget, type DesignPanelVariantRef } from './mountDesignPanelWidget.js';
import { designDisplayedRevision } from './designDisplayedRevision.js';
import { designPanelMixDraft } from './designPanelMixDraft.js';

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
function pinnedDesignSystemResponse(input: unknown, system: { ref: { artifactId: string }; revision: DesignPanelVariantRef['revision'] }) {
    expect(input).toEqual({ artifactId: system.ref.artifactId, revision: system.revision });
    const kind = 'design_system.v1';
    return { artifact: { artifactId: system.ref.artifactId, revision: system.revision, header: { kind, title: 'Brand system' },
        body: JSON.stringify({ v: 1, kind, designMarkdown: 'Use the brand typography.', tokenModes: [], provenance: [], specimens: [], assets: [] }) } };
}
const centered = variantRef('centered', 2);
const split = variantRef('split', 4);
const missing = variantRef('missing', 6);

async function deliveredFrame(home: Awaited<ReturnType<typeof createDesignMixFixture>>) {
    const sent = home.sends.at(-1) as { session: unknown; input: ReturnType<typeof SessionInputHandoffInputV1Schema.parse>['input'] } | undefined;
    expect(sent?.session).toEqual(session);
    const attachment = sent?.input.attachments?.[0];
    if (!attachment) throw new Error('No Design frame reached the receiving Session');
    const resolved = (await home.resolveAttachment(attachment)).attachments[0];
    if (!resolved || resolved.status !== 'ready' || !resolved.context) throw new Error('The receiving Agent could not open the Design frame');
    return JSON.parse(resolved.context);
}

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
};

/** A named tab carries its number (`Name #2`); an unnamed one is `Variant 2`. */
function findVariantTab(element: HTMLElement, index: number) {
    const name = new RegExp(`^Variant ${index}(?!\\d)| #${index}(?!\\d)`);
    return [...element.querySelectorAll<HTMLButtonElement>('[role=tab]')]
        .find(tab => name.test(tab.getAttribute('aria-label') ?? ''));
}

async function fixture(executeAction: Parameters<typeof mountDesignPanelWidget>[0]['executeAction'], input: unknown = launchInput,
    openCandidate?: Parameters<typeof mountDesignPanelWidget>[0]['readCandidate'],
    observeInvocations?: NonNullable<Parameters<typeof mountDesignPanelWidget>[0]['observeInvocations']>,
    overrides: Partial<Parameters<typeof mountDesignPanelWidget>[0]> = {}) {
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
    const prepareMix = vi.fn(async () => {});
    let dispose: (() => void) | undefined;
    await act(async () => {
        dispose = mountDesignPanelWidget({ element, signal, session, launchInput: input, executeAction, readCandidate: openCandidate ?? readCandidate,
            onOpenInDetails, onImplement, prepareMix, ...(observeInvocations ? { observeInvocations } : {}), ...overrides });
    });
    disposers.push(() => { dispose?.(); element.remove(); });
    const button = (text: string) => [...element.querySelectorAll('button')]
        .find(node => node.getAttribute('aria-label') === text || node.textContent?.trim() === text)!;
    const tab = (index: number) => findVariantTab(element, index)!;
    return { element, button, tab, readCandidate, onOpenInDetails, onImplement, prepareMix, abort: () => lifetime.abort() };
}

const disposers: (() => void)[] = [];
beforeAll(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});
afterEach(() => act(async () => { for (const dispose of disposers.splice(0)) dispose(); }));


it.each([false, true])('builds the named or inherited visitor test after redrawing (explicit: %s)', async (explicit) => {
    let refuseDesign = true;
    const home = await createDesignMixFixture({ targetSession: session });
    onTestFinished(home.dispose);
    const priorTest = { key: 'checkout_delivery', environment: {
        serverId: session.serverId, projectSourceId: 'storefront', environmentId: 'checkout-production',
    }, reach: 'page' as const, pageAddress: 'https://storefront.example/checkout', comparisonVersionId: 'a' };
    const visitorTest = explicit ? { key: 'compare_plans', environment: {
        serverId: session.serverId, projectSourceId: 'subscriptions', environmentId: 'plans-production',
    }, reach: 'page' as const, pageAddress: 'https://plans.example/compare', comparisonVersionId: 'b' } : priorTest;
    const first = pinned('first');
    const second = pinned('second');
    const priorRunId = 'c0dd63be-eb6b-47b6-9c75-4f1439f529ac';
    const accepted = new Map<string, Record<string, unknown>>();
    const handoffs: Parameters<typeof home.invoke>[1][] = [];
    const results = { variants: [
        { index: 0, status: 'completed', results: { variant: { variant: { ...first.ref, revision: first.revision }, frameIds: [frameId] } } },
        { index: 1, status: 'failed', reason: 'The model stopped.' },
        { index: 2, status: 'completed', results: { variant: { variant: { ...second.ref, revision: second.revision }, frameIds: [frameId] } } },
    ] };
    const values = new Map<string, unknown>();
    const deviceState = async (request: PluginUiDeviceStateRequestV1) => {
        if (request.operation === 'write') values.set(request.key, request.value);
        return (values.has(request.key) ? { status: 'ready', value: values.get(request.key) }
            : { status: 'ready', value: null }) as PluginUiDeviceStateResultV1;
    };
    const executeAction = async (id: string, value: unknown) => {
        if (id === WORKFLOW_RUN_GET_ACTION_ID_V1) {
            const { runId: requested } = value as { runId: string };
            const observation = get({ finished: true, inputs: accepted.get(requested), output: results });
            return { ...observation, run: { ...observation.run, id: requested } };
        }
        if (id === WORKFLOW_RUN_START_ACTION_ID_V1) {
            const start = WorkflowRunStartRequestV1Schema.parse(value);
            if (!start.runId) throw new Error('Expected the authored Run ID');
            accepted.set(start.runId, await resolveWorkflowContextInputsV1({
                definition: DESIGN_PANEL_WORKFLOW.definition, inputs: start.inputs, originSessionId: session.sessionId,
            }));
            return { kind: 'started' };
        }
        if (id === 'session.board.get') return { layout: null };
        if (id === DESIGN_ACTION_IDS.settings) return { preferences: {} };
        if (id === DESIGN_ACTION_IDS.mixHandoff) {
            handoffs.push(value as Parameters<typeof home.invoke>[1]);
            // Access changes after the card’s displayed revisions have been refreshed.
            if (refuseDesign) home.inaccessible.add(second.ref.artifactId);
            try {
                return await home.invoke(id, value as Parameters<typeof home.invoke>[1]);
            } finally {
                home.inaccessible.delete(second.ref.artifactId);
            }
        }
        return home.executeNative(id, value);
    };
    const lifetime = new AbortController();
    const accountScope = { serverId: session.serverId, accountId: 'account-a' };
    const context = {
        plugin: { id: DESIGN_PLUGIN_ID, version: '0.0.0' }, signal: lifetime.signal, accountScope,
        sessionTargetsV1: { targets: [session] }, services: { actions: { execute: executeAction } },
    } as unknown as PluginAccountActionContext;
    const start = {
        runId: priorRunId, sessionId: session.sessionId, brief: 'Explain delivery', visitorTest: priorTest,
        target: { ref: first.ref, revision: first.revision, frames: [{ frameId, frameRevision: first.frameRevision }] },
        engines: ['codex', 'claude', 'opencode'].map(localId => ({
            agentTarget: { kind: 'agent', identity: { pluginId: `happier.agent.${localId}`, localId } },
        })),
    };
    const startPanel = (input: unknown) => Promise.resolve().then(() => designPanelStartAction.run(input, context));
    await expect(startPanel({ ...start, visitorTest: { ...visitorTest, environment: { ...visitorTest.environment, serverId: 'another-home' } } }))
        .rejects.toMatchObject({ code: 'session_target_unavailable' });
    await expect(startPanel({ ...start, sessionId: undefined })).rejects.toMatchObject({ code: 'session_target_unavailable' });
    await startPanel(start);
    expect(accepted.get(priorRunId)?.visitorTest).toEqual(priorTest);
    await startPanel({ runId, sessionId: session.sessionId, previous: { runId: priorRunId, round: 1 },
        ...(explicit ? { visitorTest } : {}) });

    const displayed = designDisplayedRevision({ deviceState });
    const refine = async (title: string) => {
        home.advance('first', work(title), { packagePrevious: true });
        const revision = home.revisions.get('first')!;
        await displayed.write(first.ref, revision, { signal: lifetime.signal });
        return { ...first, revision };
    };
    const refined = await refine('Refined delivery design');
    const element = document.createElement('main');
    let mounted: AbortController | undefined;
    document.body.append(element);
    disposers.push(() => { lifetime.abort(); mounted?.abort(); element.remove(); });
    const mount = () => act(async () => {
        mounted?.abort();
        mounted = new AbortController();
        element.innerHTML = '<p id="status"></p><button id="retry"></button><button id="more"></button><ul id="works"></ul><section id="work"></section>';
        await mountDesignPageFixture({
            surface: { mount: { kind: 'embedded', role: 'widget' }, target: { kind: 'session', sessionId: session.sessionId }, accountScope },
            launchInput, signal: mounted.signal, hostApi: { executeAction, deviceState },
        });
    });
    await mount();
    const build = () => [...element.querySelectorAll('button')].find(item => item.textContent?.trim() === 'Build these');
    expect(build()).toBeDefined();
    await act(async () => build()!.click());
    expect(element.querySelector('.dpc-below[role="alert"]')?.textContent).toContain('Artifact unavailable');
    expect(home.messageWrites).toHaveLength(0);
    refuseDesign = false;
    await act(async () => build()!.click());
    expect(home.messageWrites).toHaveLength(1);
    expect(handoffs[1]).toEqual({ ...handoffs[0], idempotencyKey: expect.any(String) });
    await mount();
    expect(build()).toBeDefined();
    await act(async () => build()!.click());
    expect(handoffs).toHaveLength(3);
    expect(handoffs[2]).toEqual({ ...handoffs[1], idempotencyKey: expect.any(String) });
    expect(home.messageWrites).toHaveLength(2);
    expect(new Set(home.messageWrites.map(write => write.idempotencyKey)).size).toBe(2);
    const [initial] = home.messageWrites;
    expect(initial?.idempotencyKey).toBeTruthy();
    expect(await deliveredFrame(home)).toEqual({ intent: 'visitor_test', ...visitorTest, versions: [
        { versionId: explicit ? 'a' : 'b', selection: refined },
        { versionId: 'c', selection: second },
    ] });
    expect(initial?.message).toContain('draft.pageEditor');
    expect(initial?.message).toContain(visitorTest.pageAddress);
    expect(initial?.message).toContain('deployment.version.save');
    expect(designPanelRegenerationInput(accepted.get(runId), session.sessionId)).toMatchObject({ visitorTest });
    const changed = await refine('Another shown delivery design');
    await act(async () => build()!.click());
    expect(home.messageWrites).toHaveLength(2);
    expect(handoffs).toHaveLength(3);
    expect(element.querySelector('.dpc-below[role="alert"]')?.textContent)
        .toContain('This design changed since you reviewed it');
    expect(element.textContent).toContain(`version ${changed.revision.bodyVersion}`);
    await act(async () => build()!.click());
    expect(home.messageWrites).toHaveLength(3);
    expect(home.messageWrites[2]?.idempotencyKey).not.toBe(initial?.idempotencyKey);
    expect(await deliveredFrame(home)).toMatchObject({ versions: [{ selection: changed }, { selection: second }] });

    const ordinary = await fixture(async () => get({ finished: true, output: results }));
    expect(ordinary.button('Build these')).toBeUndefined();
});

it.each([true, false])('builds every design with the next release when the page has too few places for them, with a saved draft: %s', async (savesDraft) => {
    const visitorTest = { key: 'checkout_delivery', comparisonVersionId: 'a', reach: 'page', reachReason: 'Only words change, so it goes onto your page.',
        pageAddress: 'https://storefront.example/checkout',
        environment: { serverId: session.serverId, projectSourceId: 'storefront', environmentId: 'checkout-production' } };
    const onBuildVersions = vi.fn(async () => true);
    const panel = await fixture(async () => get({ finished: true, inputs: { visitorTest },
        output: { variants: [0, 1, 2, 3].map(index => candidate(index, variantRef(`design-${index}`, 2))) } }), launchInput, undefined, undefined, {
        onBuildVersions, ...(savesDraft ? { mixDraft: designPanelMixDraft({ deviceState: async () => ({ status: 'ready', value: null }) }, session.sessionId, runId, { signal: new AbortController().signal }) } : {}),
    });
    expect(panel.element.textContent).toContain('Goes out with your next release.');
    expect(panel.element.textContent).not.toContain(visitorTest.reachReason);
    if (savesDraft) {
        await act(async () => panel.button('Change').click());
        const [page] = panel.element.querySelectorAll<HTMLButtonElement>('[role=menuitemradio]');
        expect(page!.disabled).toBe(true);
        expect(page!.textContent).toContain('up to 3');
    }
    await act(async () => panel.button('Build these').click());
    expect(onBuildVersions).toHaveBeenCalledExactlyOnceWith(runId, expect.objectContaining({ reach: 'release' }), [0, 1, 2, 3].map(index => expect.objectContaining({ index })));
});

it('starts a new round from the accepted preceding request and uses explicit counts and engines', async () => {
    const target = { ref: { serverId: session.serverId, artifactId: 'seed' },
        revision: { headerVersion: 1, bodyVersion: 2 }, frames: [{ frameId: 'f1', frameRevision: 1 }] };
    const system = { ref: { serverId: session.serverId, artifactId: 'brand' }, revision: target.revision };
    const engines = ['codex', 'claude', 'opencode'].map(localId => ({
        agentTarget: { kind: 'agent', identity: { pluginId: `happier.agent.${localId}`, localId } },
    }));
    const sessionEngine = { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.gemini', localId: 'gemini' } } };
    let accepted: Record<string, unknown> | undefined;
    const actions = vi.fn(async (id: string, value: { inputs?: Record<string, unknown> }) => {
        if (id === WORKFLOW_RUN_GET_ACTION_ID_V1) {
            return get({ finished: true, inputs: accepted, output: { variants: [candidate(0, centered)] } });
        }
        if (id === 'artifact.get') return pinnedDesignSystemResponse(value, system);
        if (id === 'session.status.get') return { ok: true, session: { id: session.sessionId }, ...sessionEngine };
        if (id === 'session.board.get') return { layout: null };
        expect(id).toBe(WORKFLOW_RUN_START_ACTION_ID_V1);
        accepted = value.inputs;
        return { kind: 'started' };
    });
    const context = {
        plugin: { id: DESIGN_PLUGIN_ID, version: '0.0.0' },
        signal: new AbortController().signal,
        sessionTargetsV1: { targets: [session] }, accountScope: { serverId: session.serverId, accountId: 'account-a' },
        services: { actions: { execute: actions } },
    } as unknown as PluginAccountActionContext;

    await designPanelStartAction.run({ runId, sessionId: session.sessionId, brief: 'Explain the plans', target, system, engines }, context);
    const original = accepted;
    const previous = { runId, round: 1 };
    const next = { runId: 'c0dd63be-eb6b-47b6-9c75-4f1439f529ac', sessionId: session.sessionId, previous };
    await expect(Promise.resolve().then(() => designPanelStartAction.run(next, context))).resolves.toEqual({ kind: 'started' });
    expect(accepted).toMatchObject({ request: { brief: 'Explain the plans' }, target, system, engines: original?.engines, previous, previousBoardItemId: runId });
    accepted = original;
    await designPanelStartAction.run({ ...next, brief: 'Make the comparison easier to scan' }, context);
    expect(accepted).toMatchObject({ request: { brief: 'Make the comparison easier to scan' }, target, system, engines: original?.engines });
    for (const designs of [1, 5]) {
        accepted = original;
        await designPanelStartAction.run({ ...next, designs }, context);
        expect(accepted?.engines).toEqual(Array.from({ length: designs }, (_, index) => engines[index % engines.length]));
    }
    accepted = original;
    await designPanelStartAction.run({ ...next, designs: 5, engines: [engines[0]!], judgeEngine: null }, context);
    expect(accepted).toMatchObject({ engines: [engines[0]], judgeSelection: [] });
});

it.each([
    { brief: 'Explain the plans', note: 'calmer', expectedBrief: 'Explain the plans' },
    { brief: undefined, note: '', expectedBrief: 'Improved' },
    { brief: undefined, note: 'calmer', expectedBrief: 'Improved' },
])('explores again from an improved design with brief=$brief and note=$note', async ({ brief, note, expectedBrief }) => {
    const work = createPricingHeroResult();
    const engine = { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } };
    const judge = { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } };
    const improve = { ref: { serverId: session.serverId, artifactId: centered.artifactId }, revision: centered.revision, frameId: 'f1' };
    const improved = { headerVersion: 3, bodyVersion: 5 };
    let accepted: Record<string, unknown> | undefined;
    const replacement = { ref: { serverId: session.serverId, artifactId: split.artifactId },
        revision: split.revision, frames: [{ frameId: 'f1', frameRevision: work.frames.f1!.frameRevision }] };
    const context = {
        plugin: { id: DESIGN_PLUGIN_ID, version: '0.0.0' }, signal: new AbortController().signal,
        sessionTargetsV1: { targets: [session] }, accountScope: { serverId: session.serverId, accountId: 'account-a' },
        services: { actions: { async execute(id: string, value: { runId?: string; inputs?: Record<string, unknown> }) {
            if (id === WORKFLOW_RUN_GET_ACTION_ID_V1) {
                const prior = get({ finished: true, inputs: accepted });
                return { ...prior, run: { ...prior.run, id: value.runId ?? runId } };
            }
            if (id === 'session.board.get') return { layout: null };
            if (id === 'artifact.get') return { artifact: { artifactId: centered.artifactId, revision: improved,
                header: { kind: work.kind, title: 'Improved' }, body: JSON.stringify(work) } };
            expect(id).toBe(WORKFLOW_RUN_START_ACTION_ID_V1);
            accepted = value.inputs;
            return { kind: 'started' };
        } } },
    } as unknown as PluginAccountActionContext;
    const start = (input: Record<string, unknown>) => designPanelStartAction.run({ runId: globalThis.crypto.randomUUID(), sessionId: session.sessionId, ...input }, context);
    const previous = { runId, round: 1 };
    const visitorTest = { key: 'compare_plans', environment: { serverId: session.serverId,
        projectSourceId: 'storefront', environmentId: 'staging' } };
    await start({ ...(brief === undefined ? {} : { brief }), improve, engines: [engine], judgeEngine: judge, visitorTest });
    const originalImprovement = accepted;
    const { request, ...legacyImprovement } = originalImprovement ?? {};
    for (const retained of [originalImprovement, { ...legacyImprovement, brief: request }]) {
        accepted = retained;
        await start({ previous, improve, engines: [engine], judgeEngine: judge, note: 'Retain the logo' });
        expect(accepted).toMatchObject({ request: [brief, 'Retain the logo'].filter(Boolean).join('\n\n'), visitorTest });
    }
    accepted = originalImprovement;
    const namedTest = { key: 'compare_checkout', environment: { ...visitorTest.environment, environmentId: 'production' },
        pageAddress: 'https://storefront.example/checkout', reach: 'page', comparisonVersionId: 'b' };
    await start({ previous, improve, engines: [engine], judgeEngine: judge, brief: 'New brief',
        system: { ref: improve.ref, revision: improve.revision }, visitorTest: namedTest });
    expect(accepted).toMatchObject({ request: 'New brief', visitorTest: namedTest });
    accepted = originalImprovement;
    const exploreRunId = globalThis.crypto.randomUUID();
    await start({ runId: exploreRunId, previous, mode: 'approaches', note, ...(note === '' ? { designs: 6 } : {}) });
    // The design as it is saved now, with the note separate from the goal.
    expect(accepted).toMatchObject({ request: { brief: expectedBrief, ...(note ? { note } : {}) }, previous, visitorTest,
        target: { ref: improve.ref, revision: improved, frames: [{ frameId: 'f1', frameRevision: work.frames.f1!.frameRevision }] },
        engines: Array.from({ length: note === '' ? 6 : 3 }, () => engine), judgeSelection: [judge] });
    if (note === '') {
        const { designPanelDirection } = await import('../workflows/designPanel.js');
        const directions = (accepted?.request as { directions?: string[] } | undefined)?.directions;
        expect(directions).toHaveLength(6);
        expect(new Set(directions).size).toBe(6);
        expect(directions).not.toContain(designPanelDirection('approaches', 0));
        expect(designPanelDirection('approaches', 5)).not.toBe(designPanelDirection('approaches', 0));
        expect(designPanelDirection('styles', 5)).not.toBe(designPanelDirection('styles', 0));
        expect(accepted?.request).not.toHaveProperty('note');
        const firstExplore = accepted;
        await start({ previous: { runId: exploreRunId, round: 2 }, note: '', designs: 6 });
        const nextDirections = (accepted?.request as { directions: string[] }).directions;
        expect(new Set(nextDirections).size).toBe(6);
        expect(nextDirections.filter(direction => directions!.includes(direction))).toEqual([]);
        const lastExplore = accepted;
        await designPanelStartAction.run(designPanelRegenerationInput(lastExplore, session.sessionId), context);
        expect(accepted?.request).toEqual(lastExplore?.request);
        expect(directions).not.toEqual(Array.from({ length: 6 }, (_, index) => designPanelDirection('approaches', index)));
        accepted = firstExplore;
    }
    // Keep improving a design of that round still follows its note.
    await start({ previous, improve, engines: [engine], judgeEngine: judge });
    expect(accepted).toMatchObject({ request: [expectedBrief, note].filter(Boolean).join('\n\n') });

    const withMissingFrame = { ...originalImprovement, improve: { ...improve, frameId: 'removed-frame' } };
    accepted = withMissingFrame;
    await start({ previous, brief: 'A new comparison', target: replacement });
    expect(accepted).toMatchObject({ request: { brief: 'A new comparison' }, target: replacement,
        engines: [engine, engine, engine], judgeSelection: [judge] });
    accepted = withMissingFrame;
    await expect(start({ previous, brief: 'A new comparison' })).rejects.toMatchObject({ code: 'design_frame_not_found' });
});

it('carries Styles into the admitted request and retains it when exploring again', async () => {
    const target = { ref: { serverId: session.serverId, artifactId: 'seed' },
        revision: { headerVersion: 1, bodyVersion: 2 }, frames: [{ frameId: 'f1', frameRevision: 1 }] };
    const engines = [{ agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } }];
    let accepted: Record<string, unknown> | undefined;
    const context = {
        plugin: { id: DESIGN_PLUGIN_ID, version: '0.0.0' },
        signal: new AbortController().signal,
        sessionTargetsV1: { targets: [session] },
        services: { actions: { async execute(id: string, value: { inputs?: Record<string, unknown> }) {
            if (id === WORKFLOW_RUN_GET_ACTION_ID_V1) return get({ finished: true, inputs: accepted });
            if (id === 'session.board.get') return { layout: null };
            expect(id).toBe(WORKFLOW_RUN_START_ACTION_ID_V1);
            accepted = value.inputs;
            return { kind: 'started' };
        } } },
    } as unknown as PluginAccountActionContext;
    await expect(Promise.resolve().then(() => designPanelStartAction.run({ runId, sessionId: session.sessionId,
        brief: 'Explain the plans', mode: 'styles', target, engines }, context))).resolves.toEqual({ kind: 'started' });
    expect(accepted).toMatchObject({ mode: 'styles' });
    await designPanelStartAction.run({ runId: 'c0dd63be-eb6b-47b6-9c75-4f1439f529ac', sessionId: session.sessionId,
        previous: { runId, round: 1 } }, context);
    expect(accepted).toMatchObject({ mode: 'styles' });
});

it.each([1, 6])('drops earlier parts for an empty new round while Try again carries them to one engine without a Judge (slot %s)', async failedIndex => {
    const seed = createPricingHeroResult();
    const frame = seed.frames.f1!;
    const { revision, ...ref } = centered;
    const keep = [{ ref, revision, frameId: 'f1', frameRevision: frame.frameRevision, nodeIds: [frame.layerTree.roots[0]!] }];
    const target = { ref, revision, frames: [{ frameId: 'f1', frameRevision: frame.frameRevision }] };
    const evidence = [{ ref: { serverId: session.serverId, artifactId: 'context' }, revision }];
    const agents = Array.from({ length: failedIndex === 6 ? 7 : 3 }, (_, index) => ['codex', 'claude', 'gemini'][index % 3]!).map(name => ({ agentTarget: { kind: 'agent', identity: { pluginId: `happier.agent.${name}`, localId: name } } }));
    const savedWithoutPreview = candidate(0, centered);
    const hypothesis = 'Compare both plans before signup';
    const outcome = { variants: [{ ...savedWithoutPreview, results: { variant: { ...savedWithoutPreview.results.variant, hypothesis } } },
        ...agents.slice(1).map((_, index) => index + 1 === failedIndex
            ? { index: failedIndex, status: 'failed', reason: 'provider_unavailable' }
            : candidate(index + 1, split))] };
    let original: Record<string, unknown> | undefined;
    let admitted: Record<string, unknown> | undefined;
    const reads: string[] = [];
    let priorReply: Promise<void> | undefined;
    const runs = new Map<string, Record<string, unknown>>();
    const context = {
        plugin: { id: DESIGN_PLUGIN_ID, version: '0.0.0' }, signal: new AbortController().signal,
        sessionTargetsV1: { targets: [session] },
        accountScope: { serverId: session.serverId, accountId: 'account-a' },
        services: { actions: { async execute(id: string, value: { runId?: string; inputs?: Record<string, unknown> }) {
            reads.push(id);
            if (id === WORKFLOW_RUN_GET_ACTION_ID_V1) {
                await priorReply;
                const observed = get({ finished: true, inputs: runs.get(value.runId!) ?? original, output: outcome });
                return { ...observed, run: { ...observed.run, id: value.runId ?? runId } };
            }
            if (id === 'artifact.get') {
                const { artifactId } = ArtifactActionInputSchemasV1['artifact.get'].parse(value);
                if (artifactId === evidence[0]!.ref.artifactId) {
                    expect(value).toEqual({ artifactId, revision });
                    return { artifact: { artifactId, revision, header: { kind: 'text', title: 'Evidence' }, body: 'Plans are reviewed on Mondays.' } };
                }
                return { artifact: { artifactId: ref.artifactId, revision,
                    header: { kind: seed.kind, title: 'Pinned variant' }, body: JSON.stringify(seed) } };
            }
            if (id === 'session.board.get') return { layout: null };
            expect(id).toBe(WORKFLOW_RUN_START_ACTION_ID_V1);
            admitted = value.inputs;
            runs.set(value.runId!, admitted!);
            return { kind: 'started' };
        } } },
    } as unknown as PluginAccountActionContext;
    await designPanelStartAction.run({ runId, sessionId: session.sessionId, brief: 'Explain the plans', mode: 'styles',
        target, evidence, keep, engines: agents, judgeEngine: agents[0] }, context);
    original = admitted;
    await designPanelStartAction.run({ runId: 'c0dd63be-eb6b-47b6-9c75-4f1439f529ac', sessionId: session.sessionId,
        previous: { runId, round: 1 } }, context);
    expect(admitted).toMatchObject({ request: { brief: 'Explain the plans', references: [], content: [], partLines: [] },
        mode: 'styles', judgeSelection: [agents[0]],
    });

    const panel = await fixture(async (id, value) => {
        if (id === WORKFLOW_RUN_GET_ACTION_ID_V1) return get({ finished: true, inputs: original, output: outcome });
        expect(id).toBe(DESIGN_ACTION_IDS.panelStart);
        return designPanelStartAction.run(value, context);
    }, launchInput, async ref => {
        if (ref.artifactId === centered.artifactId) throw new Error('The saved preview could not be opened.');
        return { artifactId: ref.artifactId, revision: ref.revision, title: 'Pricing comparison', work: seed };
    });
    await act(async () => panel.tab(failedIndex + 1).click());
    const prior = Promise.withResolvers<void>();
    priorReply = prior.promise;
    reads.length = 0;
    await act(async () => panel.button(`Try Variant ${failedIndex + 1} again`).click());
    const keptWhilePriorPending = reads.filter(id => id === 'artifact.get').length;
    await act(async () => prior.resolve());
    expect.soft(keptWhilePriorPending).toBe(1);
    expect(reads.filter(id => id === 'artifact.get')).toHaveLength(2);
    expect(reads).toContain('session.board.get');
    expect(reads).toContain(WORKFLOW_RUN_GET_ACTION_ID_V1);
    expect(reads).toContain(WORKFLOW_RUN_START_ACTION_ID_V1);
    expect(admitted).toMatchObject({ target, evidence, mode: 'styles', judgeSelection: [],
        request: { references: keep }, engines: [(original!.engines as unknown[])[failedIndex]],
    });
    const retryRun = [...runs.keys()].at(-1)!;
    const variants = DESIGN_PANEL_WORKFLOW.definition.blocks.find(block => block.id === 'variants');
    const draft = variants?.kind === 'loop' ? variants.body.find(block => block.id === 'draft') : undefined;
    if (draft?.kind !== 'step') throw new Error('Missing drawing step');
    const task = async (inputs: unknown, index = 0, count = 1) => materializeWorkflowStepInput({
        document: { text: draft.document.text, references: draft.document.references ?? [], attachments: draft.document.attachments ?? [] },
        references: draft.input,
        runtime: {
            inputs: inputs as Parameters<typeof materializeWorkflowStepInput>[0]['runtime']['inputs'],
            item: { index, position: index + 1, count, value: null },
            resolveResult: async () => ({ work: JSON.parse(JSON.stringify(seed)) }),
            resolveWorkspace: async () => { throw new Error('Drawing unexpectedly opened a workspace'); },
        },
    });
    const retry = await task(admitted);
    if (failedIndex === 6) {
        const originalCandidate = await task(original, failedIndex, agents.length);
        const initial = originalCandidate.values[0] as { directions: string[] };
        const assignment = initial.directions[failedIndex]!;
        expect(assignment).toBeTruthy();
        expect(assignment).not.toBe(initial.directions[0]);
        expect(retry.values[0]).toMatchObject({ directions: [assignment] });
        expect(retry.text).toContain(assignment);
    }
    expect(retry.text).toContain(hypothesis);
    expect(retry.text).toContain('Pricing comparison');
    expect(retry.text).toContain('Plans are reviewed on Mondays.');
    const regeneration = designPanelRegenerationInput(admitted, session.sessionId);
    expect(regeneration).toHaveProperty('evidence', evidence);
    await designPanelStartAction.run(regeneration, context);
    expect((await task(admitted)).text).toBe(retry.text);

    async function explore(before: string, mode: 'styles' | 'approaches', next: string) {
        const previousInputs = runs.get(before)!;
        const widget = await fixture(async id => {
            if (id !== WORKFLOW_RUN_GET_ACTION_ID_V1) throw new Error(id);
            const observed = get({ finished: true, inputs: previousInputs, output: { variants: [candidate(0, centered)] } });
            return { ...observed, run: { ...observed.run, id: before } };
        }, { ...launchInput, panelRunId: before }, undefined, undefined, { explore: {
            active: async () => false,
            open: async value => {
                const badge = designExploreDispatchContext({ ...value, mode });
                await designPanelStartAction.run({ runId: next, sessionId: session.sessionId,
                    previous: badge.previous, mode: badge.mode, note: '' }, context);
                return value;
            },
            restore: async () => undefined,
        } });
        await act(async () => widget.button('Explore other approaches').click());
        expect(admitted).toMatchObject({ mode, request: { brief: 'Explain the plans', references: [] },
            judgeSelection: [], engines: [(original!.engines as unknown[])[failedIndex]] });
        const directions = (admitted!.request as { directions: string[] }).directions;
        const materialized = await task(admitted);
        expect(materialized.text).not.toContain(hypothesis);
        expect(materialized.text).not.toContain('Pricing comparison');
        expect(materialized.text).toContain(directions[0]);
        return { direction: directions[0], text: materialized.text };
    }
    const followUp = globalThis.crypto.randomUUID();
    const styles = await explore(retryRun, 'styles', followUp);
    expect(styles.text).not.toBe(retry.text);
    const switched = globalThis.crypto.randomUUID();
    const approaches = await explore(followUp, 'approaches', switched);
    const next = await explore(switched, 'approaches', globalThis.crypto.randomUUID());
    expect(approaches.direction).not.toBe(styles.direction);
    expect(next.direction).not.toBe(approaches.direction);
});

describe('mounted Design panel result', () => {
    it('admits one card retry per pending variant and reopens it after settlement', async () => {
        const engines = ['codex', 'claude', 'gemini', 'opencode'].map(localId => ({
            agentTarget: { kind: 'agent', identity: { pluginId: `happier.agent.${localId}`, localId } },
        }));
        const inputs = { request: { brief: 'Explain the plans' }, judgeSelection: [], engines,
            target: { ref: { serverId: session.serverId, artifactId: centered.artifactId }, revision: centered.revision,
                frames: [{ frameId: 'f1', frameRevision: 1 }] } };
        const retained = get({ finished: true, inputs, output: { variants: [
            candidate(0, centered), candidate(1, split),
            { index: 2, status: 'failed', reason: 'Engine unavailable' },
            { index: 3, status: 'failed', reason: 'Engine unavailable' },
        ] } });
        const retryReply = Promise.withResolvers<never>();
        const starts: { runId: string; inputs: { engines: typeof engines } }[] = [];
        const started = { kind: 'started' } as const;
        let holdReplies = true;
        const context = {
            plugin: { id: DESIGN_PLUGIN_ID, version: '0.0.0' }, signal: new AbortController().signal,
            sessionTargetsV1: { targets: [session] },
            accountScope: { serverId: session.serverId, accountId: 'account-a' },
            services: { actions: { async execute(id: string, value: (typeof starts)[number]) {
                if (id === WORKFLOW_RUN_GET_ACTION_ID_V1) return retained;
                if (id === 'session.board.get') return { layout: null };
                expect(id).toBe(WORKFLOW_RUN_START_ACTION_ID_V1);
                starts.push(value);
                if (holdReplies && value.inputs.engines[0]?.agentTarget.identity.localId === 'gemini') return retryReply.promise;
                return started;
            } } },
        } as unknown as PluginAccountActionContext;
        const panel = await fixture(async (id, value) => {
            if (id === WORKFLOW_RUN_GET_ACTION_ID_V1) return retained;
            if (id === 'discussion.list') return { discussions: [], nextCursor: null };
            expect(id).toBe(DESIGN_ACTION_IDS.panelStart);
            return designPanelStartAction.run(value, context);
        });
        const retry = (variant: number) => act(async () => panel.button(`Try Variant ${variant} again`).click());
        await act(async () => panel.tab(3).click());
        await retry(3);
        await retry(3);
        await act(async () => panel.tab(4).click());
        await retry(4);
        const key = ({ inputs }: (typeof starts)[number]) => inputs.engines[0]?.agentTarget.identity.localId;
        const whilePending = starts.map(key);

        await act(async () => retryReply.reject(new Error('The receiving Home refused to start.')));
        holdReplies = false;
        await act(async () => panel.tab(3).click());
        await retry(3);

        expect(whilePending).toEqual(['gemini', 'opencode']);
        expect(starts.map(key)).toEqual([...whilePending, 'gemini']);
        expect(new Set(starts.map(({ runId }) => runId)).size).toBe(starts.length);
    });

    it('admits one card regeneration while its start is pending', async () => {
        const engine = { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } };
        const retained = get({ finished: true, inputs: {
            request: { brief: 'Explain the plans', references: [] }, engines: [engine], judgeSelection: [],
            target: { ref: { serverId: centered.serverId, artifactId: centered.artifactId }, revision: centered.revision,
                frames: [{ frameId: 'f1', frameRevision: 3 }] },
        }, output: { variants: [candidate(0, centered)] } });
        const release = Promise.withResolvers<{ kind: 'started' }>();
        const start = vi.fn(() => release.promise);
        const context = {
            plugin: { id: DESIGN_PLUGIN_ID, version: '0.0.0' }, signal: new AbortController().signal,
            sessionTargetsV1: { targets: [session] },
            accountScope: { serverId: session.serverId, accountId: 'account-a' },
            services: { actions: { async execute(id: string) {
                if (id === 'session.board.get') return { layout: null };
                expect(id).toBe(WORKFLOW_RUN_START_ACTION_ID_V1);
                return start();
            } } },
        } as unknown as PluginAccountActionContext;
        const panel = await fixture(async (id, value) => {
            if (id === WORKFLOW_RUN_GET_ACTION_ID_V1) return retained;
            if (id === 'discussion.list') return { discussions: [], nextCursor: null };
            expect(id).toBe(DESIGN_ACTION_IDS.panelStart);
            return designPanelStartAction.run(value, context);
        });
        async function regenerate() {
            if (!panel.button('Regenerate')) await act(async () => panel.button('More').click());
            await act(async () => panel.button('Regenerate').click());
        }
        await regenerate();
        await regenerate();
        expect.soft(start).toHaveBeenCalledTimes(1);
        await act(async () => release.resolve({ kind: 'started' }));
        await regenerate();
        expect(start).toHaveBeenCalledTimes(2);
    });

    it.each(['displayed read', 'Details opening', 'Details refusal', 'immediate open'] as const)(
        'keeps the newer pick after %s for another design', async completion => {
        const release = Promise.withResolvers<void>();
        let openingDetails = false;
        const panel = await fixture(async id => {
            if (id === 'discussion.list') return { discussions: [], nextCursor: null };
            expect(id).toBe(WORKFLOW_RUN_GET_ACTION_ID_V1);
            return get({ finished: true, output: { variants: [candidate(0, centered), candidate(1, split)] } });
        }, launchInput, undefined, undefined, {
            async readDisplayedRevision(ref) {
                if (openingDetails && ref.artifactId === centered.artifactId && completion === 'displayed read') await release.promise;
                return { revision: ref.revision };
            },
        });
        panel.onOpenInDetails.mockImplementation(async () => {
            if (completion !== 'immediate open' && completion !== 'displayed read') await release.promise;
            if (completion === 'Details refusal') throw new PluginError({ code: 'unavailable' });
        });
        openingDetails = true;
        await act(async () => panel.button('Open in Details').click());
        await act(async () => panel.tab(2).click());
        await act(async () => release.resolve());

        expect(panel.onOpenInDetails).toHaveBeenCalledWith(expect.objectContaining({ ref: centered }), expect.anything());
        expect(panel.tab(2).getAttribute('aria-selected')).toBe('true');
        await act(async () => panel.button('Open in Details').click());
        expect(panel.onOpenInDetails).toHaveBeenLastCalledWith(expect.objectContaining({ ref: split }), expect.anything());
    });

    it('keeps an action failure through passive focus and clears it on a successful retry', async () => {
        const panel = await fixture(async () => get({ finished: true, output: { variants: [candidate(0, centered)] } }));
        panel.onImplement.mockRejectedValueOnce(new Error('Could not send this revision.'));
        const implement = panel.button('Build this');
        await act(async () => implement.click());
        expect(panel.element.textContent).toContain('Could not send this revision.');
        await act(async () => implement.focus());
        expect(panel.element.textContent).toContain('Could not send this revision.');
        await act(async () => implement.click());
        expect(panel.element.textContent).not.toContain('Could not send this revision.');
    });
    it('reads an externally saved revision before acting, without reads on hover or focus', async () => {
        const revised = { headerVersion: 4, bodyVersion: 3 };
        let saved = false;
        const readDisplayedRevision = vi.fn(async () => saved
            ? { revision: revised, refinement: { revision: revised, showing: 'refined' as const } } : { revision: centered.revision });
        const panel = await fixture(async () => get({ finished: true, output: { variants: [candidate(0, centered)] } }),
            launchInput, async ref => ({ artifactId: ref.artifactId, revision: ref.revision,
                title: ref.revision.headerVersion === revised.headerVersion ? 'Revised pricing' : 'Original pricing', work: createPricingHeroResult() }),
            undefined, { readDisplayedRevision });
        panel.onImplement.mockRejectedValueOnce(new Error('The receiving Session is unavailable.'));
        await act(async () => panel.button('Build this').click());
        const outside = document.createElement('button');
        document.body.append(outside);
        onTestFinished(() => outside.remove());
        outside.focus();
        saved = true;
        readDisplayedRevision.mockClear();
        await act(async () => {
            panel.button('Build this').dispatchEvent(new MouseEvent('pointerover', { bubbles: true, relatedTarget: outside }));
            panel.button('Build this').focus();
        });
        expect.soft(readDisplayedRevision).toHaveBeenCalledTimes(0);
        expect(panel.element.textContent).toContain('The receiving Session is unavailable.');
        readDisplayedRevision.mockClear();
        await act(async () => panel.button('Build this').click());
        expect(readDisplayedRevision).toHaveBeenCalledTimes(1);
        expect(panel.onImplement).toHaveBeenCalledOnce();
        expect(panel.tab(1).getAttribute('aria-label')).toContain('Revised pricing');
        await act(async () => panel.button('Build this').click());
        expect(panel.onImplement).toHaveBeenLastCalledWith(expect.objectContaining({ ref: { ...centered, revision: revised } }));
    });

    it.each(['older preview first', 'newer preview first'] as const)(
        'reviews the stored choice before Build when the %s finishes', async order => {
        const original = centered.revision;
        const earlier = { headerVersion: original.headerVersion + 1, bodyVersion: original.bodyVersion + 1 };
        const latest = { headerVersion: earlier.headerVersion + 1, bodyVersion: earlier.bodyVersion + 1 };
        let chosen = original;
        let active!: () => void;
        const earlierPreview = Promise.withResolvers<void>();
        const latestPreview = Promise.withResolvers<void>();
        const read = vi.fn(async (ref: DesignPanelVariantRef) => {
            if (ref.revision.bodyVersion === earlier.bodyVersion) await earlierPreview.promise;
            if (ref.revision.bodyVersion === latest.bodyVersion) await latestPreview.promise;
            return { artifactId: ref.artifactId, revision: ref.revision, title: `Pricing ${ref.revision.bodyVersion}`, work: createPricingHeroResult() };
        });
        const panel = await fixture(async () => get({ finished: true, output: { variants: [candidate(0, centered)] } }),
            launchInput, read, undefined, {
                readDisplayedRevision: async () => ({ revision: chosen }),
                onActivity: callback => { active = callback; return () => {}; },
            });
        chosen = earlier;
        await act(async () => active());
        chosen = latest;
        await act(async () => panel.button('Build this').click());
        const releases = order === 'older preview first' ? [earlierPreview, latestPreview] : [latestPreview, earlierPreview];
        for (const release of releases) await act(async () => release.resolve());

        expect(panel.onImplement).not.toHaveBeenCalled();
        expect(panel.tab(1).getAttribute('aria-label')).toContain(`Pricing ${latest.bodyVersion}`);
        await act(async () => panel.button('Build this').click());
        expect(panel.onImplement).toHaveBeenLastCalledWith(expect.objectContaining({ ref: { ...centered, revision: latest } }));
        chosen = original;
        await act(async () => panel.button('Build this').click());
        expect(panel.onImplement).toHaveBeenCalledOnce();
        await act(async () => panel.button('Build this').click());
        expect(panel.onImplement).toHaveBeenLastCalledWith(expect.objectContaining({ ref: centered }));
    });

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

    it('says a drawn design waits for the person’s approval, also on a card opened after it was drawn', async () => {
        const execute = vi.fn(async (actionId: string) => actionId === WORKFLOW_RUN_GET_ACTION_ID_V1 ? get({ inputs: { engines: [{}, {}] } }) : new Promise<unknown>(() => {}));
        let deliver!: (result: unknown) => void;
        const step = (blockId: string, index: number, lifecycle: string, sequence: number) => ({
            index: { id: `${blockId}-${index}`, runId, sequence: String(sequence), parentRecordId: null, memberOrdinal: '0', attempt: '0',
                contentRevision: '1', lifecycle, createdAt: '2026-12-17T10:01:00Z', updatedAt: '2026-12-17T10:02:00Z' },
            parentRevision: 1,
            progress: { kind: 'happier.workflow-progress.v1', blockKind: 'step', attempt: '0', logicalInvocationRecordId: `${blockId}-${index}`,
                invocationPath: { blockId, scope: [{ kind: 'iteration', blockId: 'variants', index }] } },
        });
        const panel = await fixture(execute, launchInput, undefined, async (_run, receive) => { deliver = receive; return { dispose() {} }; });
        const show = (invocationDetails: readonly unknown[]) => act(async () => {
            deliver(WorkflowInvocationListResultV1Schema.parse({ invocations: [], parentRevision: 1, invocationDetails }));
        });
        const live = () => panel.element.querySelector('.dpc-live')?.textContent;
        await show([step('draft', 0, 'waiting_for_approval', 1)]);
        expect(live()).toContain('Approve');
        expect(live()).not.toContain('This design is drawn');
        await show([step('draft', 0, 'running', 1)]);
        expect(live()).toBe('Drawing…');
        await show([step('draft', 0, 'completed', 1), step('variant', 0, 'waiting_for_approval', 2), step('draft', 1, 'completed', 3)]);
        expect(live()).toMatch(/approve/i);
        await act(async () => panel.tab(2).click());
        expect(live()).toBe('Drawing…');
        // Once approved it is being saved, so the card stops asking.
        await act(async () => panel.tab(1).click());
        await show([step('draft', 0, 'completed', 1), step('variant', 0, 'running', 2)]);
        expect(live()).toBe('Drawing…');
    });

    it('says why a design stopped while its Run waits for the person, and follows it when it goes on', async () => {
        const execute = vi.fn(async (actionId: string) => actionId === WORKFLOW_RUN_GET_ACTION_ID_V1 ? get({ inputs: { engines: [{}], brief: 'A pricing page' } }) : new Promise<unknown>(() => {}));
        let deliver!: (result: unknown) => void;
        const presentFailure = vi.fn(async (error: unknown) => (error as { code?: string }).code === 'server_unreachable'
            ? 'Your Home did not answer. Check its connection, then try again.' : undefined);
        const panel = await fixture(execute, launchInput, undefined, async (_run, receive) => { deliver = receive; return { dispose() {} }; }, { presentFailure });
        const show = (lifecycle: string, reason?: object, blockId = 'draft') => act(async () => {
            deliver(WorkflowInvocationListResultV1Schema.parse({ invocations: [], parentRevision: 1, invocationDetails: [{
                index: { id: `${blockId}-0`, runId, sequence: '1', parentRecordId: null, memberOrdinal: '0', attempt: '0',
                    contentRevision: '1', lifecycle, createdAt: '2026-12-17T10:01:00Z', updatedAt: '2026-12-17T10:02:00Z' },
                parentRevision: 1,
                progress: { kind: 'happier.workflow-progress.v1', blockKind: 'step', attempt: '0', logicalInvocationRecordId: `${blockId}-0`,
                    invocationPath: { blockId, scope: [{ kind: 'iteration', blockId: 'variants', index: 0 }] }, ...(reason ? { reason } : {}) },
            }] }));
        });
        const live = () => panel.element.querySelector('.dpc-live')?.textContent;
        await show('needs_attention', { code: 'provider_session_error', message: 'Usage limit reached' });
        expect(live()).toContain('Usage limit reached');
        for (const [step, lifecycle] of [['draft', 'needs_attention'], ['variant', 'outcome_uncertain']] as const) {
            await show(lifecycle, { code: 'interrupted', message: 'Review the Run to continue' }, step);
            expect(live()).toContain('Review the Run to continue');
            const tryAgain = panel.button('Try Variant 1 again');
            if (tryAgain) await act(async () => tryAgain.click());
            expect(execute.mock.calls.map(([id]) => id)).not.toContain(DESIGN_ACTION_IDS.panelStart);
            expect(tryAgain).toBeUndefined();
        }
        await show('running');
        expect(live()).toBe('Drawing…');
        // A code is never shown: the host's words for it, else that the design couldn't be drawn.
        await show('needs_attention', { code: 'server_unreachable' });
        await vi.waitFor(() => expect(live()).toContain('Your Home did not answer. Check its connection, then try again.'));
        await show('running');
        await show('needs_attention', { code: 'interrupted' });
        expect(live()).toContain('The variant could not be drawn.');
        expect(live()).not.toContain('interrupted');
    });

    it('does not show an earlier stop reason when a later pause is being explained', async () => {
        let deliver!: (result: unknown) => void;
        const first = Promise.withResolvers<string>();
        const second = Promise.withResolvers<string>();
        const presentFailure = (error: PluginError) => error.code === 'server_unreachable'
            ? first.promise : second.promise;
        const panel = await fixture(async id => id === WORKFLOW_RUN_GET_ACTION_ID_V1
            ? get({ inputs: { engines: [{}] } }) : new Promise<unknown>(() => {}), launchInput, undefined,
        async (_run, receive) => { deliver = receive; return { dispose() {} }; }, { presentFailure });
        const show = (lifecycle: 'needs_attention' | 'running', contentRevision: string, code?: string) => act(async () => {
            deliver(WorkflowInvocationListResultV1Schema.parse({ invocations: [], parentRevision: 1, invocationDetails: [{
                index: { id: 'draft-0', runId, sequence: '1', parentRecordId: null, memberOrdinal: '0',
                    attempt: '0', contentRevision, lifecycle, createdAt: at, updatedAt: at },
                parentRevision: 1,
                progress: { kind: 'happier.workflow-progress.v1', blockKind: 'step', attempt: '0', logicalInvocationRecordId: 'draft-0',
                    invocationPath: { blockId: 'draft', scope: [{ kind: 'iteration', blockId: 'variants', index: 0 }] },
                    ...(code ? { reason: { code } } : {}) },
            }] }));
        });
        const shown = () => panel.element.querySelector('.dpc-live')?.textContent;
        await show('needs_attention', '1', 'server_unreachable');
        await show('running', '2');
        expect(shown()).toBe('Drawing…');
        await show('needs_attention', '3', 'interrupted');
        await act(async () => first.resolve('Your Home did not answer.'));
        expect.soft(shown()).not.toContain('Your Home did not answer.');
        await act(async () => second.resolve('Review this interrupted Run.'));
        expect(shown()).toContain('Review this interrupted Run.');
    });

    it('observes one terminal result and uses each candidate’s pinned Work in the card and handoffs', async () => {
        let finish!: (value: unknown) => void;
        const terminal = new Promise<unknown>(resolve => { finish = resolve; });
        const admitted = get();
        const execute = vi.fn(async (actionId: string) => actionId === WORKFLOW_RUN_GET_ACTION_ID_V1 ? admitted : terminal);
        const panel = await fixture(execute);
        expect(panel.element.querySelector('[role=status]')?.textContent).toContain('Drawing');
        expect(panel.readCandidate).not.toHaveBeenCalled();
        await act(async () => finish({ observation: 'terminal', matchedCondition: 'terminal', run: run(true), result: summary }));
        expect(execute.mock.calls.map(([id]) => id)).toEqual([WORKFLOW_RUN_GET_ACTION_ID_V1, 'workflow.run.wait', 'discussion.list']);
        expect(panel.readCandidate.mock.calls.map(([ref]) => ref)).toEqual([centered, split, missing]);
        expect(panel.element.querySelector('.dpc-live .dpc-host')?.shadowRoot?.textContent).toContain('Your agents keep working.');
        expect(panel.tab(1).getAttribute('aria-label')).toContain('Centered headline');
        expect(panel.tab(2).getAttribute('aria-label')).toContain('Pricing comparison');
        await act(async () => panel.tab(2).click());
        expect(panel.element.querySelector('.dpc-live .dpc-host')?.shadowRoot?.textContent).toContain('Pricing that grows with your team');
        await act(async () => panel.button('Build this').click());
        expect(panel.onImplement.mock.calls.map(([selection]) => selection)).toEqual([
            expect.objectContaining({ ref: split, frameId: 'f1' }),
        ]);
        await act(async () => panel.button('Select parts').click());
        expect(panel.button('Mix').disabled).toBe(true);
        expect(panel.prepareMix).not.toHaveBeenCalled();
        expect(panel.readCandidate).toHaveBeenCalledTimes(3);
        expect(execute.mock.calls.filter(([id]) => id !== 'discussion.list')).toHaveLength(2);
    });

    it('retains the comment reads across tab changes and refreshes the active design on return', async () => {
        const reads: string[] = [];
        const discussions = publishedDiscussions(session.serverId, 'reviewer');
        let activate!: () => void;
        const panel = await fixture(async (id, value) => {
            if (id === WORKFLOW_RUN_GET_ACTION_ID_V1) return get({ finished: true, output: {
                variants: [candidate(0, centered), candidate(1, split)],
            } });
            expect(id).toBe('discussion.list');
            const { anchorCanvasArtifactId } = value as { anchorCanvasArtifactId: string };
            reads.push(anchorCanvasArtifactId);
            return discussions.list(anchorCanvasArtifactId);
        }, launchInput, undefined, undefined, { onActivity(onActive) { activate = onActive; return () => {}; } });
        await act(async () => panel.tab(2).click());
        await act(async () => panel.tab(1).click());
        expect(reads).toEqual([centered.artifactId, split.artifactId]);

        const frame = createPricingHeroResult().frames.f1!;
        const { revision, ...ref } = centered;
        const written = prepareCanvasDiscussionMutationV1({
            target: { v: 1, ref, baseRevision: revision, frameId: frame.frameId,
                frameRevision: frame.frameRevision, nodeId: frame.layerTree.roots[0]! },
            localId: 'later-comment', content: { v: 1, parts: [{ t: 'text', text: 'A new comment' }] },
        }, session.serverId);
        discussions.create(DiscussionCreateInputV1Schema.parse(written.input), null);
        await act(async () => activate());
        expect(reads).toEqual([centered.artifactId, split.artifactId, centered.artifactId]);
        expect(panel.element.querySelector('[aria-label="Comments"]')?.textContent).toContain('A new comment');
    });

    it('joins a pending comment read when returning to the same design', async () => {
        const discussions = publishedDiscussions(session.serverId, 'reviewer');
        const pending = Promise.withResolvers<ReturnType<typeof discussions.list>>();
        const reads: string[] = [];
        const panel = await fixture(async (id, value) => {
            if (id === WORKFLOW_RUN_GET_ACTION_ID_V1) return get({ finished: true, output: {
                variants: [candidate(0, centered), candidate(1, split)],
            } });
            expect(id).toBe('discussion.list');
            const { anchorCanvasArtifactId } = value as { anchorCanvasArtifactId: string };
            reads.push(anchorCanvasArtifactId);
            return anchorCanvasArtifactId === centered.artifactId ? pending.promise : discussions.list(anchorCanvasArtifactId);
        });
        await act(async () => panel.tab(2).click());
        await act(async () => panel.tab(1).click());
        expect(reads).toEqual([centered.artifactId, split.artifactId]);
        await act(async () => pending.resolve(discussions.list(centered.artifactId)));
    });

    it('keeps new published feedback when an older passive read finishes after an activity refresh', async () => {
        const discussions = publishedDiscussions(session.serverId, 'reviewer');
        const pending = Promise.withResolvers<ReturnType<typeof discussions.list>>();
        const empty = discussions.list(centered.artifactId);
        let activate!: () => void;
        let reads = 0;
        const panel = await fixture(async (id, value) => {
            if (id === WORKFLOW_RUN_GET_ACTION_ID_V1) return get({ finished: true, output: { variants: [candidate(0, centered)] } });
            expect(id).toBe('discussion.list');
            const { anchorCanvasArtifactId } = value as { anchorCanvasArtifactId: string };
            return ++reads === 1 ? pending.promise : discussions.list(anchorCanvasArtifactId);
        }, launchInput, undefined, undefined, { onActivity(onActive) { activate = onActive; return () => {}; } });
        const frame = createPricingHeroResult().frames.f1!;
        const { revision, ...ref } = centered;
        const written = prepareCanvasDiscussionMutationV1({
            target: { v: 1, ref, baseRevision: revision, frameId: frame.frameId,
                frameRevision: frame.frameRevision, nodeId: frame.layerTree.roots[0]! },
            localId: 'published-after-passive-read', content: { v: 1, parts: [{ t: 'text', text: 'Feedback after refresh' }] },
        }, session.serverId);
        discussions.create(DiscussionCreateInputV1Schema.parse(written.input), null);
        const shown = () => panel.element.querySelector('[aria-label="Comments"]')?.textContent;
        await act(async () => activate());
        expect(shown()).toContain('Feedback after refresh');
        await act(async () => pending.resolve(empty));
        expect(shown()).toContain('Feedback after refresh');
        expect(reads).toBe(2);
    });

    it.each(['after', 'during'] as const)('refreshes reviews when activity arrives %s the active read', async timing => {
        let activate!: () => void;
        const reads: string[] = [];
        const held = Promise.withResolvers<unknown>();
        let snapshot: unknown;
        const discussions = publishedDiscussions(session.serverId, 'reviewer');
        const panel = await fixture(async (id, value) => {
            if (id === WORKFLOW_RUN_GET_ACTION_ID_V1) return get({ finished: true, output: {
                variants: [candidate(0, centered), candidate(1, split)],
                critique: { status: 'completed', reviews: [centered, split].map((variant, variantIndex) => ({
                    variant, variantIndex, basis: 'rendered', notes: [],
                })) },
            } });
            expect(id).toBe('discussion.list');
            const { anchorCanvasArtifactId, producerRunId } = value as { anchorCanvasArtifactId: string; producerRunId?: string };
            if (producerRunId === runId) {
                reads.push(anchorCanvasArtifactId);
                if (timing === 'during' && anchorCanvasArtifactId === split.artifactId && snapshot === undefined) {
                    snapshot = discussions.list(anchorCanvasArtifactId);
                    return held.promise;
                }
            }
            return discussions.list(anchorCanvasArtifactId);
        }, launchInput, undefined, undefined, { onActivity(onActive) { activate = onActive; return () => {}; } });
        const select = (tab: number) => act(async () => panel.tab(tab).click());
        for (const tab of [2, 1, 2, 1]) await select(tab);
        expect.soft(reads).toEqual([centered.artifactId, split.artifactId]);

        if (timing === 'during') await select(2);
        const { revision, ...ref } = split;
        const frame = createPricingHeroResult().frames.f1!;
        const input = prepareCanvasDiscussionMutationV1({
            target: { v: 1, ref, baseRevision: revision, frameId: frame.frameId,
                frameRevision: frame.frameRevision, nodeId: frame.layerTree.roots[0]! },
            localId: 'review-on-return', content: { v: 1, parts: [{ t: 'text', text: 'Updated layout review' }] },
        }, session.serverId);
        discussions.create(DiscussionCreateInputV1Schema.parse(input.input), {
            v: 1, kind: 'workflow', runId, invocationRecordId: 'judge', invocationAttempt: '0',
            execution: { kind: 'action', actionId: DESIGN_ACTION_IDS.panelSummary }, outcome: 'answer',
        });

        const sinceActivity = reads.length;
        await act(async () => activate());
        if (timing === 'during') await act(async () => held.resolve(snapshot));
        else expect.soft(reads.slice(sinceActivity)).toEqual([centered.artifactId]);
        for (const tab of [2, 1, 2]) await select(tab);
        expect(reads.slice(sinceActivity)).toEqual(timing === 'during'
            ? [split.artifactId, centered.artifactId] : [centered.artifactId, split.artifactId]);
        expect(panel.element.querySelector('[aria-label="Design review"]')?.textContent).toContain('Updated layout review');
    });

    it.each(['before', 'after'] as const)('scopes a review that arrives %s a revision change to the judged design', async timing => {
        const updated = { headerVersion: 3, bodyVersion: 3 };
        let refined = false;
        const discussions = publishedDiscussions(session.serverId, 'reviewer');
        const { revision, ...ref } = centered;
        const frame = createPricingHeroResult().frames.f1!;
        const input = prepareCanvasDiscussionMutationV1({
            target: { v: 1, ref, baseRevision: revision, frameId: frame.frameId,
                frameRevision: frame.frameRevision, nodeId: frame.layerTree.roots[0]! },
            localId: 'original-review', content: { v: 1, parts: [{ t: 'text', text: 'Tighten the original headline.' }] },
        }, session.serverId);
        discussions.create(DiscussionCreateInputV1Schema.parse(input.input), {
            v: 1, kind: 'workflow', runId, invocationRecordId: 'judge', invocationAttempt: '0',
            execution: { kind: 'action', actionId: DESIGN_ACTION_IDS.panelSummary }, outcome: 'answer',
        });
        const response = Promise.withResolvers<ReturnType<typeof discussions.list>>();
        if (timing === 'before') response.resolve(discussions.list(centered.artifactId));
        const judgeRead = vi.fn(() => response.promise);
        const panel = await fixture(async (id, value) => {
            if (id === WORKFLOW_RUN_GET_ACTION_ID_V1) return get({ finished: true, output: {
                variants: [candidate(0, centered)],
                critique: { status: 'completed', reviews: [{ variant: centered, basis: 'rendered', variantIndex: 0, notes: [] }] },
            } });
            expect(id).toBe('discussion.list');
            if ((value as { producerRunId?: string }).producerRunId === runId) return judgeRead();
            return { discussions: [], nextCursor: null };
        }, launchInput, async candidate => ({ artifactId: candidate.artifactId, revision: candidate.revision,
            title: candidate.revision.bodyVersion === revision.bodyVersion ? 'Original pricing' : 'Revised pricing',
            work: createPricingHeroResult() }), undefined, {
            readDisplayedRevision: async () => ({ revision: refined ? updated : revision }),
        });
        const review = () => panel.element.querySelector('[aria-label="Design review"]')?.textContent;
        expect(judgeRead).toHaveBeenCalledOnce();
        if (timing === 'before') expect(review()).toContain('Tighten the original headline.');
        refined = true;
        await act(async () => panel.button('Build this').click());
        expect(panel.onImplement).not.toHaveBeenCalled();
        await act(async () => response.resolve(discussions.list(centered.artifactId)));
        expect.soft(review()).toBeUndefined();

        refined = false;
        await act(async () => panel.button('Build this').click());
        expect(review()).toContain('Tighten the original headline.');
    });

    it('says why the design review did not run, in the host’s words for its typed cause', async () => {
        const presentFailure = vi.fn(async (error: PluginError) => error.code === 'browser_media_unavailable'
            ? 'No browser could draw these designs for the review.' : undefined);
        const panel = await fixture(async () => get({ finished: true, output: {
            variants: [candidate(0, centered)], critique: { status: 'failed', reason: 'browser_media_unavailable' },
        } }), launchInput, undefined, undefined, { presentFailure });

        await vi.waitFor(() => expect(panel.element.querySelector('[role=alert]')?.textContent)
            .toBe('No browser could draw these designs for the review.'));
    });

    it('says why the design review failed in its Workflow step, in the host’s words for that step', async () => {
        const presentFailure = vi.fn(async (error: PluginError) => error.data.failureCause?.phase === 'workflow.step'
            && error.data.failureCause.errorCode === 'invalid_output' ? 'The answer could not be read as a result.' : 'Request failed.');
        const panel = await fixture(async () => get({ finished: true, output: {
            variants: [candidate(0, centered)], critique: { status: 'failed', reason: 'invalid_output', reviews: [] },
        } }), launchInput, undefined, undefined, { presentFailure });

        await vi.waitFor(() => expect(panel.element.querySelector('[role=alert]')?.textContent)
            .toBe('The answer could not be read as a result.'));
    });

    it('names the saved design that the Judge could not open', async () => {
        const panel = await fixture(async () => get({ finished: true, output: {
            variants: [candidate(0, centered), candidate(1, split)],
            critique: { status: 'failed', reason: 'design_content_unavailable', reviews: [], unreviewed: [1] },
        } }), launchInput);
        await vi.waitFor(() => expect([...panel.element.querySelectorAll('[role=alert]')].map(node => node.textContent).join(' '))
            .toMatch(/Not reviewed: .*Pricing comparison/u));
    });

    it('says why a variant failed in the host’s words for its typed cause, never as a bare code', async () => {
        const presentFailure = vi.fn(async (error: PluginError) => error.code === 'invalid_parameters'
            ? 'This request did not match what the design engine accepts.' : undefined);
        const panel = await fixture(async () => get({ finished: true, output: {
            variants: [candidate(0, centered), { index: 1, status: 'failed', reason: 'invalid_parameters' }],
        } }), launchInput, undefined, undefined, { presentFailure });

        await act(async () => panel.tab(2).click());
        await vi.waitFor(() => expect(panel.element.querySelector('[role=alert]')?.textContent)
            .toContain('This request did not match what the design engine accepts.'));
        expect(panel.element.textContent).not.toContain('invalid_parameters');
    });

    it.each(['live', 'reopened'] as const)('opens each saved preview as soon as it is ready (%s)', async entry => {
        type Opened = Awaited<ReturnType<Parameters<typeof mountDesignPanelWidget>[0]['readCandidate']>>;
        const opened = [Promise.withResolvers<Opened>(), Promise.withResolvers<Opened>()];
        const read = vi.fn((ref: DesignPanelVariantRef) => opened[ref.artifactId === centered.artifactId ? 0 : 1]!.promise);
        const isLive = entry === 'live';
        const variants = [candidate(0, centered), candidate(1, split)];
        let deliver!: (result: unknown) => void;
        const active = run(false);
        const running = { ...active, availability: { ...active.availability, cancel: true } };
        const cancel = vi.fn(async (_value: unknown) => ({}));
        const panel = await fixture(async (id, value) => {
            if (id === WORKFLOW_RUN_GET_ACTION_ID_V1) {
                return isLive ? { ...get({ inputs: { engines: [{}, {}] } }), run: running }
                    : get({ finished: true, output: { variants } });
            }
            if (id === 'workflow.run.cancel') return cancel(value);
            return new Promise<unknown>(() => {});
        }, launchInput, read,
        async (_run, receive) => { deliver = receive; return { dispose() {} }; });
        if (isLive) await act(async () => {
            deliver(WorkflowInvocationListResultV1Schema.parse({ invocations: [], parentRevision: 1,
                invocationDetails: variants.map(({ index, results }, sequence) => ({
                    index: { id: `variant-${index}`, runId, sequence: String(sequence + 1), parentRecordId: null,
                        memberOrdinal: '0', attempt: '0', contentRevision: '1', lifecycle: 'completed', createdAt: at, updatedAt: at },
                    parentRevision: 1,
                    progress: { kind: 'happier.workflow-progress.v1', blockKind: 'step', attempt: '0', logicalInvocationRecordId: `variant-${index}`,
                        invocationPath: { blockId: 'variant', scope: [{ kind: 'iteration', blockId: 'variants', index }] }, result: results.variant },
                })),
            }));
        });
        expect(read.mock.calls.map(([ref]) => ref)).toEqual([centered, split]);
        const titles = () => [...panel.element.querySelectorAll('[role=tab]')]
            .map(tab => tab.getAttribute('aria-label'))
            .filter(title => title?.includes('finished preview'));
        await act(async () => opened[0]!.resolve({ artifactId: centered.artifactId, revision: centered.revision,
            title: 'First finished preview', work: createPricingHeroResult() }));
        expect(titles()).toEqual([expect.stringContaining('First finished preview')]);
        await act(async () => panel.button('Build this').click());
        expect(panel.onImplement).toHaveBeenCalledWith(expect.objectContaining({ ref: centered, frameId: 'f1' }));
        await act(async () => opened[1]!.resolve({ artifactId: split.artifactId, revision: split.revision,
            title: 'Second finished preview', work: createPricingHeroResult() }));
        expect(titles()).toHaveLength(2);
        expect(read).toHaveBeenCalledTimes(2);
        await act(async () => panel.button('More')?.click());
        if (isLive) {
            await act(async () => panel.button('Stop drawing')?.click());
            expect(cancel).toHaveBeenCalledWith({ runId, expectedRevision: running.revision });
        } else {
            expect(panel.button('Stop drawing')).toBeUndefined();
        }
    });

    it('lets Load again recover a refused invocation watch before the other variant finishes', async () => {
        const terminal = Promise.withResolvers<unknown>();
        const saved = candidate(0, centered);
        const waitingSignals: AbortSignal[] = [];
        const execute = vi.fn<Parameters<typeof mountDesignPanelWidget>[0]['executeAction']>(async (id, _value, options) => {
            if (id === WORKFLOW_RUN_GET_ACTION_ID_V1) return get({ inputs: { engines: [{}, {}] } });
            if (id === 'workflow.run.wait') {
                waitingSignals.push(options!.signal!);
                return terminal.promise;
            }
            return { discussions: [], nextCursor: null };
        });
        const watch = vi.fn<NonNullable<Parameters<typeof mountDesignPanelWidget>[0]['observeInvocations']>>()
            .mockRejectedValueOnce(new Error('Following this Design panel was interrupted.'))
            .mockImplementation(async (_run, receive) => {
                receive(WorkflowInvocationListResultV1Schema.parse({ invocations: [], parentRevision: 1,
                    invocationDetails: [{
                        index: { id: 'variant-0', runId, sequence: '1', parentRecordId: null,
                            memberOrdinal: '0', attempt: '0', contentRevision: '1', lifecycle: 'completed', createdAt: at, updatedAt: at },
                        parentRevision: 1,
                        progress: { kind: 'happier.workflow-progress.v1', blockKind: 'step', attempt: '0', logicalInvocationRecordId: 'variant-0',
                            invocationPath: { blockId: 'variant', scope: [{ kind: 'iteration', blockId: 'variants', index: 0 }] },
                            result: saved.results.variant },
                    }],
                }));
                return { dispose() {} };
            });
        const panel = await fixture(execute, launchInput, undefined, watch);
        expect(panel.element.querySelector('[role=alert]')?.textContent).toContain('The run may still be drawing.');
        await act(async () => panel.button('Load again').click());
        expect(panel.tab(1).getAttribute('aria-label')).toContain('Centered headline');
        expect(waitingSignals.filter(signal => !signal.aborted)).toHaveLength(1);
        expect(execute.mock.calls.some(([id]) => id === DESIGN_ACTION_IDS.panelStart)).toBe(false);
        await act(async () => terminal.resolve({ observation: 'terminal', matchedCondition: 'terminal', run: run(true),
            result: { variants: [saved, candidate(1, split)] } }));
        expect(panel.element.textContent).not.toContain('The run may still be drawing.');
        expect(panel.readCandidate.mock.calls.filter(([ref]) => ref.artifactId === centered.artifactId)).toHaveLength(1);
    });

    it('opens the same saved revision again after a failed open without starting an engine', async () => {
        const execute = vi.fn(async (_actionId: string) => get({ finished: true, output: { variants: [candidate(0, centered)] } }));
        const read = vi.fn<Parameters<typeof mountDesignPanelWidget>[0]['readCandidate']>()
            .mockRejectedValueOnce(new Error('Artifact revision is temporarily unavailable.'))
            .mockResolvedValueOnce({ artifactId: centered.artifactId, revision: centered.revision, title: 'Centered headline',
                work: createPricingHeroResult() });
        const panel = await fixture(execute, launchInput, read);
        expect(panel.button('Open Variant 1 again')).toBeTruthy();
        await act(async () => panel.button('Open Variant 1 again').click());
        expect(panel.element.querySelector('.dpc-live .dpc-host')?.shadowRoot?.textContent).toContain('Your agents keep working.');
        expect(read.mock.calls.map(([ref]) => ref)).toEqual([centered, centered]);
        expect(execute.mock.calls.filter(([id]) => id !== 'discussion.list')).toHaveLength(1);
    });

    it('shares an overlapping Open again so a late refusal cannot replace the saved preview', async () => {
        const execute = vi.fn(async (_id: string) => get({ finished: true, output: { variants: [candidate(0, centered)] } }));
        const first = Promise.withResolvers<Awaited<ReturnType<Parameters<typeof mountDesignPanelWidget>[0]['readCandidate']>>>();
        const saved = { artifactId: centered.artifactId, revision: centered.revision, title: 'Saved headline', work: createPricingHeroResult() };
        const read = vi.fn<Parameters<typeof mountDesignPanelWidget>[0]['readCandidate']>()
            .mockRejectedValueOnce(new Error('Artifact revision is temporarily unavailable.'))
            .mockImplementationOnce(() => first.promise)
            .mockResolvedValue(saved);
        const panel = await fixture(execute, launchInput, read);
        await act(async () => panel.button('Open Variant 1 again').click());
        await act(async () => panel.button('Open Variant 1 again').click());
        const overlapping = read.mock.calls.length;
        await act(async () => {
            if (overlapping > 2) first.reject(new Error('The first read failed late.'));
            else first.resolve(saved);
        });
        expect.soft(overlapping).toBe(2);
        expect(panel.element.querySelector('.dpc-live .dpc-host')?.shadowRoot?.textContent ?? '').toContain('Your agents keep working.');
        expect(execute.mock.calls.filter(([id]) => id !== 'discussion.list')).toHaveLength(1);
    });

    it('says why Open in Details was refused even while an earlier notice is on the card', async () => {
        const presentFailure = vi.fn(async (error: PluginError) => error.code === 'unavailable'
            ? 'Details can’t open from this view.' : undefined);
        const onOpenInDetails = vi.fn(async () => { throw new PluginError({ code: 'unavailable' }); });
        const panel = await fixture(async () => get({ finished: true, output: {
            variants: [candidate(0, centered)],
            critique: { status: 'completed', reviews: [{ variant: centered, basis: 'rendered', variantIndex: 0, notes: [] }] },
        } }), launchInput, undefined, undefined, { presentFailure, onOpenInDetails });
        await vi.waitFor(() => expect(panel.element.querySelector('[role=alert]')?.textContent)
            .toContain('The design review could not be read.'));

        await act(async () => panel.button('Open in Details').click());
        await vi.waitFor(() => expect(panel.element.querySelector('[role=alert]')?.textContent)
            .toBe('Details can’t open from this view.'));
    });

    it('loads interrupted final variant history again without redrawing a saved variant', async () => {
        const engines = ['codex', 'claude'].map(name => ({
            agentTarget: { kind: 'agent', identity: { pluginId: `happier.agent.${name}`, localId: name } },
        }));
        const execute = vi.fn<Parameters<typeof mountDesignPanelWidget>[0]['executeAction']>(async id =>
            id === WORKFLOW_RUN_GET_ACTION_ID_V1
                ? { ...get({ finished: true, inputs: { engines } }), run: { ...run(true), state: 'cancelled' } }
                : { discussions: [], nextCursor: null });
        const saved = candidate(0, centered);
        const history = WorkflowInvocationListResultV1Schema.parse({ invocations: [], parentRevision: 1,
            invocationDetails: [{
                index: { id: 'variant-0', runId, sequence: '1', parentRecordId: null,
                    memberOrdinal: '0', attempt: '0', contentRevision: '1', lifecycle: 'completed', createdAt: at, updatedAt: at },
                parentRevision: 1,
                progress: { kind: 'happier.workflow-progress.v1', blockKind: 'step', attempt: '0', logicalInvocationRecordId: 'variant-0',
                    invocationPath: { blockId: 'variant', scope: [{ kind: 'iteration', blockId: 'variants', index: 0 }] },
                    result: saved.results.variant },
            }],
        });
        const readInvocations = vi.fn<NonNullable<Parameters<typeof mountDesignPanelWidget>[0]['readInvocations']>>()
            .mockRejectedValueOnce(new Error('Cannot read final history'))
            .mockResolvedValue(history);
        const panel = await fixture(execute, launchInput, undefined, undefined, { readInvocations });
        expect(panel.element.querySelector('[role=alert]')?.textContent).toContain('Cannot read final history');
        expect.soft(panel.button('Try Variant 1 again')).toBeUndefined();
        expect.soft(panel.button('Try Variant 2 again')).toBeUndefined();
        expect(panel.button('Load again')).toBeDefined();
        await act(async () => panel.button('Load again').click());
        expect(panel.tab(1).getAttribute('aria-label')).toContain('Centered headline');
        await act(async () => panel.tab(2).click());
        expect.soft(panel.button('Try Variant 2 again')).toBeDefined();
        expect(panel.element.querySelector('[role=alert]')?.textContent ?? '').not.toContain('Cannot read final history');
        expect(readInvocations).toHaveBeenCalledTimes(2);
        expect(execute.mock.calls.filter(([id]) => id === WORKFLOW_RUN_GET_ACTION_ID_V1)).toHaveLength(1);
        expect(execute.mock.calls.some(([id]) => id === DESIGN_ACTION_IDS.panelStart)).toBe(false);
    });

    it('keeps the card setup open until the admitted Keep improving action settles', async () => {
        const started = Promise.withResolvers<unknown>();
        const execute = vi.fn(async (id: string) => {
            if (id === WORKFLOW_RUN_GET_ACTION_ID_V1) return get({ finished: true, output: summary });
            if (id === 'action.options.resolve') return { options: [{ value: 'agent:happier.agent.codex/codex', label: 'Codex' }] };
            if (id === DESIGN_ACTION_IDS.panelStart) return started.promise;
            throw new Error(id);
        });
        const panel = await fixture(execute);
        const open = async () => {
            await act(async () => panel.button('More').click());
            await act(async () => panel.element.querySelector<HTMLButtonElement>('[role=menuitem]')!.click());
        };
        await open();
        const dialog = () => panel.element.querySelector<HTMLElement>('.dce-improve');
        await act(async () => dialog()!.querySelector<HTMLButtonElement>('button[type=submit]')!.click());
        expect(execute).toHaveBeenCalledWith(DESIGN_ACTION_IDS.panelStart, expect.objectContaining({
            improve: expect.objectContaining({ ref: expect.objectContaining({ artifactId: centered.artifactId }) }),
        }), expect.anything());
        await act(async () => panel.button('Cancel').click());
        expect.soft(dialog()?.textContent ?? '').toContain('Centered headline');
        await act(async () => started.resolve({ kind: 'started' }));
        expect(dialog()).toBeNull();

        await act(async () => panel.tab(2).click());
        await open();
        expect(dialog()?.textContent).toContain('Pricing comparison');
    });

    async function openSlowImprovement(start: () => Promise<unknown> = async () => ({ kind: 'started' })) {
        const release = Promise.withResolvers<void>();
        const starts: unknown[] = [];
        const revised = variantRef(centered.artifactId, 3);
        const execute = async (id: string, value: unknown) => {
            if (id === WORKFLOW_RUN_GET_ACTION_ID_V1) {
                return get({ finished: true, output: { variants: [candidate(0, centered), candidate(1, split)] } });
            }
            if (id === 'discussion.list') return { discussions: [], nextCursor: null };
            if (id === 'action.options.resolve') return { options: [{ value: 'agent:happier.agent.codex/codex', label: 'Codex' }] };
            if (id === DESIGN_ACTION_IDS.panelStart) {
                starts.push(value);
                return start();
            }
            throw new Error(id);
        };
        let showRefinement = false;
        const read = vi.fn(async (ref: DesignPanelVariantRef) => {
            if (ref.artifactId === revised.artifactId && ref.revision.bodyVersion === revised.revision.bodyVersion) await release.promise;
            return { artifactId: ref.artifactId, revision: ref.revision, work: createPricingHeroResult(),
                title: ref.artifactId === split.artifactId ? 'Pricing comparison' : 'Centered headline' };
        });
        const panel = await fixture(execute, launchInput, read, undefined, {
            async readDisplayedRevision(ref) {
                return showRefinement && ref.artifactId === centered.artifactId
                    ? { original: ref.revision, revision: revised.revision, refinement: { revision: revised.revision, showing: 'refined' } }
                    : { revision: ref.revision };
            },
            presentFailure: async error => error.code === 'unavailable' ? 'The Home could not start this round.' : undefined,
        });
        const open = async () => {
            await act(async () => panel.button('More').click());
            await act(async () => panel.element.querySelector<HTMLButtonElement>('[role=menuitem]')!.click());
        };
        const dialog = () => panel.element.querySelector<HTMLElement>('.dce-improve');
        const submit = () => act(async () => dialog()!.querySelector<HTMLButtonElement>('button[type=submit]')!.click());
        showRefinement = true;
        await open();
        expect(read).toHaveBeenCalledWith(revised, expect.anything());
        expect(dialog()).toBeNull();
        return { panel, open, dialog, submit, starts, finishFirstOpen: () => act(async () => release.resolve()) };
    }

    it('starts Keep improving from the newer choice when the first revision read finishes last', async () => {
        const { panel, open, dialog, submit, starts, finishFirstOpen } = await openSlowImprovement();
        await act(async () => panel.tab(2).click());
        await open();
        expect(dialog()?.textContent).toContain('Pricing comparison');

        await finishFirstOpen();
        await submit();
        expect(starts).toMatchObject([{ improve: {
            ref: { serverId: split.serverId, artifactId: split.artifactId }, revision: split.revision,
        } }]);
    });

    it('keeps a cancelled improvement setup closed when an earlier design finishes loading', async () => {
        const { panel, open, dialog, starts, finishFirstOpen } = await openSlowImprovement();
        await act(async () => panel.tab(2).click());
        await open();
        expect(dialog()?.textContent).toContain('Pricing comparison');
        await act(async () => panel.button('Cancel').click());
        expect(dialog()).toBeNull();

        await finishFirstOpen();
        expect(dialog()).toBeNull();
        expect(starts).toEqual([]);
        await open();
        expect(dialog()?.textContent).toContain('Pricing comparison');
    });

    it('keeps a pending improvement and its refusal on the design whose Start was pressed', async () => {
        const reply = Promise.withResolvers<never>();
        const start = vi.fn().mockReturnValueOnce(reply.promise).mockResolvedValue({ kind: 'started' });
        const { panel, open, dialog, submit, starts, finishFirstOpen } = await openSlowImprovement(start);
        await act(async () => panel.tab(2).click());
        await open();
        await submit();

        await finishFirstOpen();
        await act(async () => reply.reject(new PluginError({ code: 'unavailable' })));
        expect(dialog()?.textContent).toContain('Pricing comparison');
        expect(dialog()?.querySelector('[role=alert]')?.textContent).toContain('The Home could not start this round.');
        await submit();
        expect(starts).toMatchObject([
            { improve: { ref: { artifactId: split.artifactId }, revision: split.revision } },
            { improve: { ref: { artifactId: split.artifactId }, revision: split.revision } },
        ]);
        expect(dialog()).toBeNull();
    });

    it('leaves the newer tab selected without opening setup for the old tab after a slow read', async () => {
        const { panel, open, dialog, finishFirstOpen } = await openSlowImprovement();
        await act(async () => panel.tab(1).dispatchEvent(new KeyboardEvent('keydown', {
            key: 'ArrowRight', bubbles: true, cancelable: true,
        })));
        expect(panel.tab(2).getAttribute('aria-selected')).toBe('true');

        await finishFirstOpen();
        expect(dialog()).toBeNull();
        expect(panel.tab(2).getAttribute('aria-selected')).toBe('true');
        await open();
        expect(dialog()?.textContent).toContain('Pricing comparison');
    });

    it('shows evicted Keep improving rounds without retrying and still lets a transient read retry', async () => {
        const { revision, ...ref } = centered;
        const draft = createPricingHeroResult();
        const latest = { headerVersion: 3, bodyVersion: 3 };
        const raw = 'The exact Artifact revision is unavailable.';
        const expired = new PluginError({ code: 'artifact_revision_unavailable', message: raw });
        const read = vi.fn<Parameters<typeof mountDesignPanelWidget>[0]['readCandidate']>()
            .mockImplementation(async pinned => {
                if (pinned.revision.bodyVersion === revision.bodyVersion) throw expired;
                if (read.mock.calls.filter(([request]) => request.revision.bodyVersion === latest.bodyVersion).length === 1) {
                    throw new PluginError({ code: 'content_unavailable', message: raw });
                }
                return { artifactId: ref.artifactId, revision: latest, work: draft, title: 'Saved pricing' };
            });
        const details = [
            { blockId: DESIGN_PANEL_PREPARE_DRAFT_ID, iteration: 0, result: { draft } },
            { blockId: DESIGN_PANEL_KEEP_BEST_ID, iteration: 0, result: {
                better: false, decision: 'continue', reason: 'Keep the earlier hierarchy.',
                notes: [{ text: 'Keep the smaller heading.' }], basis: 'structure', best: { revision },
            } },
            { blockId: DESIGN_PANEL_KEEP_BEST_ID, iteration: 1, result: {
                better: true, decision: 'done', reason: 'This round works.',
                notes: [], basis: 'rendered', best: { revision: latest },
            } },
        ];
        const history = WorkflowInvocationListResultV1Schema.parse({
            invocations: [], parentRevision: 1,
            invocationDetails: details.map(({ blockId, iteration, result }, index) => {
                const id = `finished-${index}`;
                return { index: { id, runId, sequence: String(index + 1), parentRecordId: null,
                    memberOrdinal: '0', attempt: '0', contentRevision: '1', lifecycle: 'completed', createdAt: at, updatedAt: at },
                    parentRevision: 1,
                    progress: { kind: 'happier.workflow-progress.v1', blockKind: 'step', attempt: '0', logicalInvocationRecordId: id,
                        invocationPath: { blockId, scope: [{ kind: 'iteration', blockId: DESIGN_PANEL_IMPROVE_LOOP_ID, index: iteration }] },
                        result },
                };
            }),
        });
        const panel = await fixture(async () => get({ finished: true, inputs: { improve: { ref, revision, frameId: 'f1', rounds: 2 } } }),
            launchInput, read, undefined, { readInvocations: async () => history, onRefine: vi.fn() });
        const tab = (index: number) => panel.element.querySelectorAll<HTMLButtonElement>('[role=tab]')[index]!;
        const text = () => panel.element.textContent ?? '';
        const recovery = 'This version is no longer in History. Keep improving from a newer round.';
        const checkExpired = () => {
            expect(text().split(recovery)).toHaveLength(2);
            expect(text()).not.toContain(raw);
            expect(text()).not.toContain('was saved but couldn’t be opened');
            expect([...panel.element.querySelectorAll('button')].some(button => /^Open .+ again$/u.test(button.textContent?.trim() ?? ''))).toBe(false);
            expect(panel.button('Build this').disabled).toBe(true);
            expect(panel.button('Refine').disabled).toBe(true);
        };
        checkExpired();
        await act(async () => tab(1).click());
        checkExpired();
        expect(panel.element.querySelector('.dpc-live .dpc-host')?.shadowRoot?.textContent).toContain('Your agents keep working.');
        expect(text()).toContain('Keep the earlier hierarchy.');
        expect(text()).toContain('Keep the smaller heading.');
        await act(async () => tab(2).click());
        expect(text()).toContain(raw);
        expect(text()).not.toContain(recovery);
        await act(async () => panel.button('Open Round 2 again').click());
        expect(panel.button('Build this').disabled).toBe(false);
    });

    it.each(['disabled', 'empty'])('refreshes a successful %s engine list from the card setup', async (first) => {
        const engine = { value: 'agent:happier.agent.codex/codex', label: 'Codex' };
        const catalog = vi.fn()
            .mockResolvedValueOnce({ options: first === 'disabled' ? [{ ...engine, disabled: true, description: 'Not installed' }] : [] })
            .mockResolvedValueOnce({ options: [engine] });
        const execute = vi.fn(async (id: string) => {
            if (id === WORKFLOW_RUN_GET_ACTION_ID_V1) return get({ finished: true, output: summary });
            if (id === 'action.options.resolve') return catalog();
            if (id === DESIGN_ACTION_IDS.panelStart) return { kind: 'started' };
            throw new Error(id);
        });
        const panel = await fixture(execute);
        const open = async () => {
            await act(async () => panel.button('More').click());
            await act(async () => panel.element.querySelector<HTMLButtonElement>('[role=menuitem]')!.click());
        };
        const sheet = () => panel.element.querySelector<HTMLElement>('.dce-improve')!;
        const start = () => sheet().querySelector<HTMLButtonElement>('button[type=submit]')!;
        await open();
        expect(start().disabled).toBe(true);
        await act(async () => panel.button('Cancel').click());
        await open();
        const retry = [...sheet().querySelectorAll('button')].find(item => item.textContent === 'Retry');
        expect(retry).toBeDefined();
        await act(async () => retry!.click());
        expect(start().disabled).toBe(false);
        await act(async () => start().click());
        expect(execute).toHaveBeenCalledWith(DESIGN_ACTION_IDS.panelStart, expect.objectContaining({
            engines: [engine.value], judgeEngine: engine.value,
        }), expect.anything());

        await open();
        expect(start().disabled).toBe(false);
        expect(catalog).toHaveBeenCalledTimes(2);
    });

    it('shows that Keep improving stopped when its final history needs another read', async () => {
        const readInvocations = vi.fn<NonNullable<Parameters<typeof mountDesignPanelWidget>[0]['readInvocations']>>()
            .mockRejectedValueOnce(new Error('Cannot read the finished rounds'))
            .mockResolvedValue(WorkflowInvocationListResultV1Schema.parse({ invocations: [], parentRevision: 1, invocationDetails: [] }));
        const { revision, ...ref } = centered;
        const panel = await fixture(async () => ({
            ...get({ finished: true, inputs: { improve: { ref, revision, frameId: 'f1', rounds: 2 } } }),
            run: { ...run(true), state: 'cancelled' },
        }), launchInput, undefined, undefined, { readInvocations });
        expect(panel.element.querySelector('[role=alert]')?.textContent).toContain('Cannot read the finished rounds');
        expect.soft(panel.element.textContent).toContain('Keep improving stopped');
        expect.soft(panel.element.textContent).not.toContain('during round');
        expect(panel.button('Load again')).toBeDefined();
        await act(async () => panel.button('Load again').click());
        expect(panel.element.textContent).toContain('Keep improving stopped');
        expect(panel.element.textContent).not.toContain('during round');
        expect(panel.button('Load again')).toBeUndefined();
        expect(readInvocations).toHaveBeenCalledTimes(2);
    });

    it('says once why a stopped run drew nothing: on each variant, not again under the card', async () => {
        const engines = ['codex', 'claude'].map(name => ({
            agentTarget: { kind: 'agent', identity: { pluginId: `happier.agent.${name}`, localId: name } },
        }));
        const panel = await fixture(async () => ({ ...get({ finished: true, inputs: { engines } }), run: { ...run(true), state: 'cancelled' } }));
        await vi.waitFor(() => expect(panel.element.textContent).toContain('Variant 1 couldn’t be drawn'));
        for (let turn = 0; turn < 3; turn++) await act(async () => {});
        expect(panel.element.textContent!.split('Drawing stopped.').length - 1).toBe(1);
    });

    it.each(['terminal error', 'variant errors'])(
        'offers one Change parts recovery for %s and retains a successful slot in a partial round', async (failure) => {
        const previous = { runId: 'c0dd63be-eb6b-47b6-9c75-4f1439f529ac', round: 1 };
        const { revision, ...ref } = centered;
        const frame = { ref, revision, frameId: 'f1', frameRevision: 3 };
        const name = { name: 'Header', designName: 'Centered headline' };
        const request = { brief: 'Generated instructions', references: [{ ...frame, nodeIds: ['headline'] }],
            partLines: [{ ...name, text: 'Keep Header' }], content: [] };
        const failed = (index: number) => ({ index, status: 'failed', reason: 'workflow_input_too_large' });
        const explore = { active: vi.fn(async () => false), open: vi.fn(), restore: vi.fn(async (value: ReturnType<typeof DesignExploreAttachmentValueSchema.parse>) => value) };
        const engines = ['codex', 'claude'].map(name => ({
            agentTarget: { kind: 'agent', identity: { pluginId: `happier.agent.${name}`, localId: name } },
        }));
        const note = failure === 'terminal error' ? '' : 'Keep the comparison';
        const inputs = { previous, mode: 'styles', request, engines, note };
        const refused = await fixture(async () => failure === 'terminal error'
            ? { ...get({ finished: true, inputs }), run: { ...run(true), state: 'failed', errorCode: 'workflow_input_too_large' } }
            : get({ finished: true, inputs, output: { variants: [failed(0), failed(1)] } }),
            launchInput, undefined, undefined, { explore });
        const changeParts = [...refused.element.querySelectorAll('button')].filter(button => button.textContent?.trim() === 'Change parts');
        expect(changeParts).toHaveLength(1);
        await act(async () => changeParts[0]!.click());
        expect(explore.restore).toHaveBeenCalledExactlyOnceWith({ intent: 'explore', previous: { ...previous, recoveryRunId: runId }, mode: 'styles',
            parts: [{ ...frame, nodeId: 'headline', ...name }] }, note);
        expect(refused.readCandidate).not.toHaveBeenCalled();
        const partial = await fixture(async () => get({ finished: true, inputs, output: { variants: [candidate(0, centered), failed(1)] } }),
            launchInput, undefined, undefined, { explore });
        expect(partial.button('Change parts')).toBeUndefined();
        await act(async () => partial.tab(1).click());
        await act(async () => partial.button('Build this').click());
        expect(partial.onImplement).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ ref: centered }));
    });

    it('offers part recovery alongside different failed variants', async () => {
        const { revision, ...ref } = centered;
        const frame = { ref, revision, frameId: 'f1', frameRevision: 3 };
        const name = { name: 'Header', designName: 'Centered headline' };
        const request = { brief: 'Describe the plans', references: [{ ...frame, nodeIds: ['headline'] }],
            partLines: [{ ...name, text: 'Keep Header' }] };
        const explore = { active: vi.fn(async () => false), open: vi.fn(),
            restore: vi.fn(async (value: ReturnType<typeof DesignExploreAttachmentValueSchema.parse>) => value) };
        const reasons = { workflow_input_too_large: 'The selected input is too large.', invalid_edit: 'The edit is invalid.' };
        const panel = await fixture(async () => get({ finished: true, inputs: { request }, output: {
            variants: [
                { index: 0, status: 'failed', reason: 'workflow_input_too_large' },
                { index: 1, status: 'failed', reason: 'invalid_edit' },
            ],
        } }), launchInput, undefined, undefined, { explore,
            presentFailure: async error => reasons[error.code as keyof typeof reasons],
        });
        expect(panel.element.textContent).toContain(reasons.workflow_input_too_large);
        await act(async () => panel.tab(2).click());
        expect(panel.element.textContent).toContain(reasons.invalid_edit);
        expect(panel.button('Change parts')).toBeDefined();
        await act(async () => panel.button('Change parts').click());
        expect(explore.restore).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
            parts: [{ ...frame, nodeId: 'headline', ...name }],
        }), '');
    });

    it('restores the generated body after a header-only change and implements the exact saved revision', async () => {
        const element = document.createElement('main');
        element.innerHTML = '<p id="status"></p><button id="retry"></button><button id="more"></button><ul id="works"></ul><section id="work"></section>';
        document.body.append(element);
        const lifetime = new AbortController();
        disposers.push(() => { lifetime.abort(); element.remove(); });
        const work = createPricingHeroResult();
        const head = { headerVersion: 7, bodyVersion: 4 };
        const restored = { headerVersion: 7, bodyVersion: 5 };
        let displayed = { revision: { headerVersion: 5, bodyVersion: 4 }, showing: 'refined' };
        const artifact = { artifactId: centered.artifactId, header: { kind: work.kind, title: 'Pinned variant' },
            ownerAccountId: 'account-a', access: 'owner', body: JSON.stringify(work), seq: 1, createdAt: 1, updatedAt: 2 };
        const executeAction = vi.fn(async (id: string, value: Record<string, unknown>) => {
            if (id === WORKFLOW_RUN_GET_ACTION_ID_V1) return get({ finished: true, output: { variants: [candidate(0, centered)] } });
            if (id === 'artifact.get') return { artifact: { ...artifact, revision: value.revision ?? head } };
            if (id === DESIGN_ACTION_IDS.settings) return { preferences: {} };
            if (id === DESIGN_ACTION_IDS.restore) return { revision: restored };
            if (id === DESIGN_ACTION_IDS.mixHandoff) return { kind: 'sendResult' };
            throw new Error(id);
        });
        const deviceState = vi.fn(async (request: { operation: 'read' | 'write'; value?: typeof displayed }) => {
            if (request.operation === 'write') {
                displayed = request.value!;
                return { status: 'ready' };
            }
            return { status: 'ready', value: displayed };
        });
        await act(async () => mountDesignPageFixture({
            surface: { mount: { kind: 'embedded', role: 'widget' }, target: { kind: 'session', sessionId: session.sessionId },
                accountScope: { serverId: session.serverId, accountId: 'account-a' } },
            launchInput, signal: lifetime.signal, hostApi: { executeAction, deviceState },
        }));
        const button = (text: string) => [...element.querySelectorAll('button')]
            .find(item => item.getAttribute('aria-label') === text || item.textContent?.trim() === text);
        await act(async () => button('More')!.click());
        await act(async () => button('Restore turn')!.click());
        expect(executeAction).toHaveBeenCalledWith(DESIGN_ACTION_IDS.restore, {
            ref: { serverId: session.serverId, artifactId: centered.artifactId }, expectedRevision: head, bodyVersion: centered.revision.bodyVersion,
        }, expect.anything());
        expect(deviceState).toHaveBeenCalledWith(expect.objectContaining({ operation: 'write', value: { revision: restored, showing: 'refined' } }), expect.anything());
        await act(async () => button('Build this')!.click());
        expect(executeAction).toHaveBeenCalledWith(DESIGN_ACTION_IDS.mixHandoff, expect.objectContaining({
            displayedSelection: 'refined',
            destination: expect.objectContaining({ revision: restored }),
        }), expect.anything());
        expect(executeAction.mock.calls.filter(([id, input]) => id === 'artifact.get' && !input.revision)).toHaveLength(1);
    });

    it('shows a second writer’s version before letting the card restore the turn', async () => {
        const element = document.createElement('main');
        element.innerHTML = '<p id="status"></p><button id="retry"></button><button id="more"></button><ul id="works"></ul><section id="work"></section>';
        document.body.append(element);
        const lifetime = new AbortController();
        disposers.push(() => { lifetime.abort(); element.remove(); });
        const home = await createDesignMixFixture({ targetSession: session });
        onTestFinished(home.dispose);
        const ref = { serverId: session.serverId, artifactId: centered.artifactId };
        const work = createPricingHeroResult();
        const original = { headerVersion: 1, bodyVersion: 1 };
        const tree = importDesignHtml('<div>As drawn</div>');
        work.frames.f1!.layerTree = tree;
        const textNodeId = Object.entries(tree.nodes).find(([, node]) => node.kind === 'text')![0];
        home.rows.set(ref.artifactId, work);
        home.revisions.set(ref.artifactId, original);
        const accountScope = { serverId: session.serverId, accountId: 'account-a' };
        const actionContext = (accountId: string) => ({
            accountScope: { ...accountScope, accountId }, signal: lifetime.signal,
            services: { actions: { execute: home.executeNative } },
        } as unknown as PluginAccountActionContext);
        const revision = () => home.revisions.get(ref.artifactId)!;
        const edit = async (accountId: string, text: string) => {
            await designActions[DESIGN_ACTION_IDS.edit].run({
                ref, expectedRevision: revision(), frameId: 'f1',
                expectedFrameRevision: home.rows.get(ref.artifactId)!.frames.f1!.frameRevision,
                mutationId: accountId, operations: [{ op: 'set_text', nodeId: textNodeId, text }],
            }, actionContext(accountId));
            return revision();
        };
        const values = new Map<string, unknown>();
        const deviceState = async (request: PluginUiDeviceStateRequestV1) => {
            if (!('scope' in request) || request.scope !== 'plugin') throw new Error('Expected plugin state');
            if (request.operation === 'write') values.set(request.key, request.value);
            return { status: 'ready' as const, value: values.get(request.key) ?? null };
        };
        const displayed = designDisplayedRevision({ deviceState });
        await displayed.write(ref, await edit(accountScope.accountId, 'My refinement'), { signal: lifetime.signal });
        const executeAction = async (id: string, value: unknown) => {
            if (id === WORKFLOW_RUN_GET_ACTION_ID_V1) {
                return get({ finished: true, output: { variants: [candidate(0, { ...ref, revision: original })] } });
            }
            if (id === 'artifact.get') return home.executeNative(id, value);
            if (id === DESIGN_ACTION_IDS.restore) return designActions[id].run(value, actionContext(accountScope.accountId));
            if (id === DESIGN_ACTION_IDS.settings) return { preferences: {} };
            if (id === 'discussion.list') return { v: 1, serverId: session.serverId, nextCursor: null, incomplete: false, discussions: [] };
            throw new Error(id);
        };
        await act(async () => mountDesignPageFixture({
            surface: { mount: { kind: 'embedded', role: 'widget' }, target: { kind: 'session', sessionId: session.sessionId }, accountScope },
            launchInput, signal: lifetime.signal, hostApi: { executeAction, deviceState },
        }));
        const shown = () => element.querySelector('.dpc-live .dpc-host')?.shadowRoot?.textContent;
        const button = (text: string) => [...element.querySelectorAll('button')]
            .find(item => item.getAttribute('aria-label') === text || item.textContent?.trim() === text)!;
        async function restoreTurn() {
            await act(async () => button('More').click());
            await act(async () => button('Restore turn').click());
        }
        expect(shown()).toContain('My refinement');
        const latest = await edit('another-account', 'Their revision');

        await restoreTurn();
        expect.soft(revision()).toEqual(latest);
        expect.soft(element.querySelector('#status')?.textContent).toContain('This design changed since you reviewed it');
        expect(shown()).toContain('Their revision');

        await restoreTurn();
        expect(revision().bodyVersion).toBe(latest.bodyVersion + 1);
        expect(shown()).toContain('As drawn');
    });

    it('reuses one exact Work across outcome frames and card actions', async () => {
        const secondFrame = { ...candidate(1, centered), results: {
            variant: { variant: centered, frameIds: ['f2'] },
        } };
        const revised = { ...centered, revision: { ...centered.revision, headerVersion: 3 } };
        const panel = await fixture(async () => get({ finished: true, output: {
            variants: [candidate(0, centered), secondFrame, candidate(2, revised)],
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
        const execute = vi.fn(async (_actionId: string) => get({ finished: true, output: summary }));
        const panel = await fixture(execute);
        expect(execute.mock.calls.map(([id]) => id)).toEqual([WORKFLOW_RUN_GET_ACTION_ID_V1, 'discussion.list']);
        await act(async () => panel.tab(3).click());
        expect(panel.element.querySelector('[role=alert]')?.textContent).toContain('Artifact revision is unavailable.');
        expect(panel.button('Open in Details').disabled).toBe(true);
        expect(panel.button('Build this').disabled).toBe(true);
        await act(async () => panel.tab(4).click());
        expect(panel.element.querySelector('[role=alert]')?.textContent).toContain('The model stopped.');
        await act(async () => panel.tab(2).click());
        await act(async () => panel.button('Open in Details').click());
        expect(panel.onOpenInDetails).toHaveBeenCalledWith(
            expect.objectContaining({ ref: split, frameId: 'f1' }),
            [expect.objectContaining({ ref: centered }), expect.objectContaining({ ref: split })],
        );
        expect(panel.button('Select parts')).toBeDefined();
        expect(execute.mock.calls.filter(([id]) => id !== 'discussion.list')).toHaveLength(1);
    });

    it.each(['preferences', 'Project Source'] as const)('opens the same saved result after a failed %s read', async failedRead => {
        const element = document.createElement('main');
        element.innerHTML = '<p id="status"></p><button id="retry"></button><button id="more"></button><ul id="works"></ul><section id="work"></section>';
        document.body.append(element);
        const lifetime = new AbortController();
        disposers.push(() => { lifetime.abort(); element.remove(); });
        const retained = createPricingHeroResult();
        const sourceId = 'pricing-project';
        const failedAction = failedRead === 'preferences' ? DESIGN_ACTION_IDS.settings : PROJECT_SOURCE_READ_ACTION_ID_V1;
        const executeAction = vi.fn(async (id: string, value: Record<string, unknown>) => {
            if (id === failedAction && executeAction.mock.calls.filter(([action]) => action === id).length === 1) {
                throw new Error('Breakpoint context is temporarily unavailable.');
            }
            if (id === WORKFLOW_RUN_GET_ACTION_ID_V1) return get({ finished: true, output: { variants: [candidate(0, centered)] } });
            if (id === 'artifact.get') return { artifact: {
                artifactId: value.artifactId, header: { kind: retained.kind, title: 'Pinned variant' }, provenance: { projectSourceId: sourceId },
                ownerAccountId: 'account-a', access: 'owner', body: JSON.stringify(retained),
                revision: centered.revision, seq: 1, createdAt: 1, updatedAt: 2,
            } };
            if (id === DESIGN_ACTION_IDS.settings) return { preferences: { breakpoints: [520] } };
            if (id === PROJECT_SOURCE_READ_ACTION_ID_V1) return { ok: true, source: {
                id: sourceId, revision: 1, name: 'Pricing', owner: { kind: 'account', accountId: 'account-a' },
                audience: [], createdByAccountId: 'account-a', designBreakpoints: [1120],
            } };
            if (id === 'discussion.list') return { v: 1, serverId: session.serverId, nextCursor: null, incomplete: false, discussions: [] };
            throw new Error(id);
        });
        const openSurface = vi.fn(async () => {});
        await act(async () => mountDesignPageFixture({
            surface: { mount: { kind: 'embedded', role: 'widget' }, target: { kind: 'session', sessionId: session.sessionId },
                accountScope: { serverId: session.serverId, accountId: 'account-a' } },
            launchInput, signal: lifetime.signal, hostApi: { executeAction, openSurface },
        }));
        const button = (text: string) => [...element.querySelectorAll('button')]
            .find(item => (item.getAttribute('aria-label') ?? item.textContent?.trim()) === text);
        expect(element.querySelector('[role=alert]')?.textContent).toContain('Breakpoint context is temporarily unavailable.');
        const openAgain = [...element.querySelectorAll('button')].find(item => /^Open .+ again$/u.test(item.textContent?.trim() ?? ''));
        expect(openAgain).toBeDefined();
        await act(async () => openAgain!.click());
        expect(button('Open in Details')?.disabled, element.querySelector('[role=alert]')?.textContent ?? undefined).toBe(false);
        await act(async () => button('Open in Details')!.click());
        expect(openSurface).toHaveBeenCalledWith(DESIGN_DETAILS_ID, expect.objectContaining({
            artifactId: centered.artifactId, revision: centered.revision, frameId: 'f1',
        }), expect.anything());
        expect(executeAction.mock.calls.filter(([id]) => id === 'artifact.get').map(([, request]) => request)).toEqual([
            { artifactId: centered.artifactId, revision: centered.revision },
            { artifactId: centered.artifactId, revision: centered.revision },
        ]);
        expect(executeAction.mock.calls.filter(([id]) => id === failedAction)).toHaveLength(2);
        const sharedAction = failedRead === 'preferences' ? PROJECT_SOURCE_READ_ACTION_ID_V1 : DESIGN_ACTION_IDS.settings;
        expect(executeAction.mock.calls.filter(([id]) => id === sharedAction)).toHaveLength(1);
        expect(executeAction.mock.calls.some(([id]) => id === DESIGN_ACTION_IDS.panelStart)).toBe(false);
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
        const brief = 'Explore a quieter pricing layout.';
        const panelInput = {
            target: { ref: { serverId: session.serverId, artifactId: 'original-work' }, revision: centered.revision,
                frames: [{ frameId: 'f1', frameRevision: 3 }] },
            engines: [{ agentTarget: { kind: 'agent', agentId: 'codex' } }],
        };
        const openSurface = vi.fn(async (_id: string, _input: unknown) => {});
        const executeAction = vi.fn(async (id: string, value: Record<string, unknown>) => {
            if (id === WORKFLOW_RUN_GET_ACTION_ID_V1) return get({ finished: true,
                inputs: { ...panelInput, request: { brief, references: [] }, system: null, evidence: [], judgeSelection: [] },
                output: { variants: [candidate(0, centered), candidate(1, split)] } });
            if (id === 'artifact.get') return { artifact: {
                artifactId: value.artifactId, header: { kind: retained.kind, title: 'Pinned variant' }, ownerAccountId: 'account-a',
                access: 'owner', body: JSON.stringify(value.revision ? retained : { ...retained, nodes: {}, roots: [], frames: {} }),
                revision: (value.revision as DesignPanelVariantRef['revision'] | undefined) ?? { headerVersion: 5, bodyVersion: 5 },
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
        const button = (text: string) => [...element.querySelectorAll('button')].find(item => item.getAttribute('aria-label') === text || item.textContent?.trim() === text);
        expect(button('Open in Details'), element.querySelector('#status')?.textContent ?? '').toBeTruthy();
        expect(element.querySelector('.dpc-live .dpc-host')?.shadowRoot?.textContent).toContain('Your agents keep working.');
        expect(executeAction.mock.calls.filter(([id]) => id === 'artifact.get').map(([, args]) => args)).toEqual([
            { artifactId: centered.artifactId, revision: centered.revision },
            { artifactId: split.artifactId, revision: split.revision },
        ]);
        expect([...element.querySelectorAll('[role=tab]')].map(tab => tab.textContent)).toEqual([
            'Pinned variant #1', 'Pinned variant #2',
        ]);
        await act(async () => button('Pinned variant #2')!.click());
        expect(button('Pinned variant #2')?.getAttribute('aria-selected')).toBe('true');
        await act(async () => button('Pinned variant #1')!.click());
        await act(async () => button('Select parts')!.click());
        expect(button('Explore again')).toBeTruthy();
        expect(button('Mix')?.disabled).toBe(true);
        expect(executeAction.mock.calls.filter(([id]) => id === DESIGN_ACTION_IDS.settings)).toHaveLength(1);
        await act(async () => button('Cancel')!.click());
        expect(button('Select parts')).toBeTruthy();
        await act(async () => button('Open in Details')!.click());
        expect(openSurface).toHaveBeenCalledWith(DESIGN_DETAILS_ID, expect.objectContaining({
            artifactId: centered.artifactId, revision: centered.revision, frameId: 'f1',
        }), expect.anything());
        expect(button('Select parts')).toBeDefined();
        expect(button('Refine')).toBeDefined();
        await act(async () => button('Build this')!.click());
        expect(executeAction).toHaveBeenCalledWith(DESIGN_ACTION_IDS.mixHandoff, expect.objectContaining({
            sessionId: session.sessionId, variants: [], displayedSelection: 'drawn',
            destination: { ref: { serverId: session.serverId, artifactId: centered.artifactId },
                revision: centered.revision,
                frameId: 'f1', frameRevision: retained.frames.f1!.frameRevision },
        }), expect.anything());

        // The real Details placement receives the Widget’s launch input across the host bridge.
        await act(async () => mountDesignPageFixture({
            ...context, launchInput: openSurface.mock.calls[0]![1],
            surface: { ...context.surface, mount: { kind: 'embedded', role: 'detailsTab' } },
        }));
        // As on the card, Regenerate waits in "…" beside Implement.
        await act(async () => element.querySelector<HTMLButtonElement>('.dce-dfoot [aria-label=More]')!.click());
        await act(async () => button('Regenerate')!.click());
        await vi.waitFor(() => expect(element.querySelector('#status')?.textContent).toBe('Design panel started.'));
        // It lies over the page, so the next press puts it away.
        document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }));
        expect(element.querySelector('#status')?.textContent).toBe('');
        expect(executeAction).toHaveBeenCalledWith(DESIGN_ACTION_IDS.panelStart, expect.objectContaining({
            ...panelInput, brief, sessionId: session.sessionId, runId: expect.any(String),
        }), expect.anything());
        const started = executeAction.mock.calls.find(([id]) => id === DESIGN_ACTION_IDS.panelStart)![1];
        expect(started.runId).not.toBe(launchInput.panelRunId);
    });

    it.each(['no B request', 'B first', 'A first', 'refused choice'])('keeps Refine latest with its candidate when %s', async (order) => {
        const element = document.createElement('main');
        element.innerHTML = '<p id="status"></p><button id="retry"></button><button id="more"></button><ul id="works"></ul><section id="work"></section>';
        document.body.append(element);
        const lifetime = new AbortController();
        disposers.push(() => { lifetime.abort(); element.remove(); });
        const refineOther = order === 'B first' || order === 'A first';
        let refuseChoice = order === 'refused choice';
        let storedChoice: Extract<PluginUiDeviceStateRequestV1, { operation: 'write' }>['value'] = null;
        const head = Promise.withResolvers<void>();
        const headB = Promise.withResolvers<void>();
        const variantA = createPricingHeroResult();
        const variantB = createPricingHeroResult();
        variantA.frames.f1!.layerTree = importDesignHtml('<div>Design A</div>');
        variantB.frames.f1!.layerTree = importDesignHtml('<div>Design B</div>');
        const executeAction = vi.fn(async (id: string, value: Record<string, unknown>) => {
            if (id === WORKFLOW_RUN_GET_ACTION_ID_V1) {
                return get({ finished: true, output: { variants: [candidate(0, centered), candidate(1, split)] } });
            }
            if (id === 'artifact.get') {
                const isA = value.artifactId === centered.artifactId;
                if (!value.revision) await (isA ? head : headB).promise;
                return { artifact: { artifactId: value.artifactId, header: { kind: variantA.kind, title: isA ? 'Design A' : 'Design B' },
                    ownerAccountId: 'account-a', access: 'owner', body: JSON.stringify(isA ? variantA : variantB),
                    revision: value.revision ?? { headerVersion: 5, bodyVersion: 5 }, seq: 1, createdAt: 1, updatedAt: 2 } };
            }
            if (id === DESIGN_ACTION_IDS.settings) return { preferences: {} };
            if (id === 'discussion.list') return { v: 1, serverId: session.serverId, nextCursor: null, incomplete: false, discussions: [] };
            if (id === 'ui.side_chat.list') return { status: 'ready', sessions: [], nextCursor: null };
            throw new Error(id);
        });
        await act(async () => mountDesignPageFixture({
            surface: { mount: { kind: 'embedded', role: 'widget' }, target: { kind: 'session', sessionId: session.sessionId },
                accountScope: { serverId: session.serverId, accountId: 'account-a' } },
            launchInput, signal: lifetime.signal, hostApi: { executeAction, openSideChat: async () => {},
                ...(order === 'refused choice' ? { async deviceState(request: PluginUiDeviceStateRequestV1) {
                    if (request.operation === 'write') {
                        if (refuseChoice) return { status: 'unavailable' as const, reason: 'storage_unavailable' as const };
                        storedChoice = request.value;
                    }
                    return { status: 'ready' as const, value: request.operation === 'read'
                        ? storedChoice : null };
                } } : {}),
            },
        }));
        const button = (label: string) => [...element.querySelectorAll('button')]
            .find(item => item.getAttribute('aria-label') === label || item.textContent?.trim() === label);
        await act(async () => button('Refine')!.click());
        expect(executeAction).toHaveBeenCalledWith('artifact.get', { artifactId: centered.artifactId }, expect.anything());
        await act(async () => findVariantTab(element, 2)!.click());
        if (refineOther) await act(async () => button('Refine')!.click());
        if (order === 'B first') {
            await act(async () => headB.resolve());
            expect(button('Refine latest')).toBeDefined();
        }
        await act(async () => head.resolve());
        expect(findVariantTab(element, 2)?.getAttribute('aria-selected')).toBe('true');
        if (order === 'A first') {
            expect(button('Refine latest')).toBeUndefined();
            await act(async () => headB.resolve());
        }
        if (!refineOther) {
            expect(button('Refine latest')).toBeUndefined();
            await act(async () => findVariantTab(element, 1)!.click());
        }
        expect(button('Refine latest')).toBeDefined();
        await act(async () => button('Refine latest')!.click());
        expect(element.querySelector('[data-dce-placement^="f1:"]')?.shadowRoot?.textContent)
            .toContain(refineOther ? 'Design B' : 'Design A');
        if (order === 'refused choice') {
            expect(button('Retry')?.hidden).toBe(false);
            expect(storedChoice).toBeNull();
            refuseChoice = false;
            await act(async () => button('Retry')!.click());
            expect(storedChoice).toMatchObject({ revision: { headerVersion: 5, bodyVersion: 5 } });
            expect(button('Retry')?.hidden).toBe(true);
            expect(element.querySelector('[data-dce-placement^="f1:"]')?.shadowRoot?.textContent).toContain('Design A');
        }
    });

    it.each([
        { decision: 'accept', improving: false },
        { decision: 'decline', improving: false },
        { decision: 'accept', improving: true },
        { decision: 'reply', improving: false },
        { decision: 'reply', improving: true },
    ] as const)('opens the title-changed head once and routes $decision through the mounted card (improving: $improving)', async ({ decision, improving }) => {
        const element = document.createElement('main');
        element.innerHTML = '<p id="status"></p><button id="retry"></button><button id="more"></button><ul id="works"></ul><section id="work"></section>';
        document.body.prepend(element);
        const lifetime = new AbortController();
        disposers.push(() => { lifetime.abort(); element.remove(); });
        const originSessionId = 'earlier-refinement';
        const proposalHome = await createDesignMixFixture({ targetSession: session, proposalSessionId: originSessionId });
        onTestFinished(proposalHome.dispose);
        const accountScope = { serverId: session.serverId, accountId: 'account-a' };
        const { ref, revision, frameId: seedFrameId, frameRevision } = pinned('destination');
        const generated = DesignPanelCandidateSchema.parse(await proposalHome.invoke(DESIGN_ACTION_IDS.panelSaveVariant, {
            title: 'Plans', html: '<div>As drawn</div>', hypothesis: 'Lead with the plans',
            target: { ref, revision, frames: [{ frameId: seedFrameId, frameRevision }] },
        }));
        const { variant } = generated;
        const frameId = generated.frameIds[0]!;
        const work = proposalHome.rows.get(variant.artifactId)!;
        const latest = { ...variant.revision, headerVersion: variant.revision.headerVersion + 1 };
        proposalHome.revisions.set(variant.artifactId, latest);
        const accepted = { headerVersion: latest.headerVersion + 1, bodyVersion: latest.bodyVersion + 1 };
        const written = new Map<string, import('@happier-dev/plugin-sdk').JsonValue>();
        const openSideChat = vi.fn<HostApi['openSideChat']>(async request => {
            if (refuseProducerOpen && request.kind === 'existing' && request.sessionId === originSessionId) {
                throw new Error('The producing Session is unavailable.');
            }
        });
        type HostApi = import('@happier-dev/plugin-sdk/ui').PluginUiHostApi;
        type MountedAction = Parameters<Parameters<NonNullable<HostApi['watchCurrentUiAction']>>[0]>[0];
        let notify: ((result: MountedAction) => void) | undefined;
        const publishCurrentUiContext = vi.fn<NonNullable<HostApi['publishCurrentUiContext']>>();
        const watchCurrentUiAction: NonNullable<HostApi['watchCurrentUiAction']> = async listener => {
            notify = listener;
            return { dispose() {} };
        };
        type RootReceipt = Extract<ReturnType<typeof DesignProposalDiscussionReceiptSchema.parse>, { firstMessage: unknown }>;
        let createdProposal: RootReceipt | undefined;
        let listedProposal: RootReceipt | undefined;
        const record = { kind: 'happier.design/design-work', id: variant.artifactId };
        const prior = { serverId: session.serverId, sessionId: originSessionId, createdAt: 1 };
        const newest = { serverId: session.serverId, sessionId: 'newer-ordinary-edit', createdAt: 2 };
        const text = 'Make the headline explain why.';
        let priorRecordChat = false;
        let refuseProducerComposer = false;
        let refuseProducerOpen = false;
        const mixSelection = designSelectionAttachment({ destination: pinned('destination'), variants: [] }).value;
        const compose: ComposerSnapshotV1 = {
            revision: 3, text: 'Keep my unfinished note',
            ref: { kind: 'session', sessionId: newest.sessionId }, references: [], layout: 'wrap',
            attachments: [{
                v: 1, instanceId: 'keep-mix-selection',
                attachment: { pluginId: DESIGN_PLUGIN_ID, localId: DESIGN_MIX_ATTACHMENT_ID },
                ...mixSelection, presentation: { ...mixSelection.presentation, typeLabel: 'Design selection' },
                availability: { status: 'ready' },
            }],
            capabilities: { text: true, references: true, attachments: true, submit: true },
            state: { focused: false, editable: true, submittable: true, submitting: false, running: false },
        };
        const applyComposer = vi.fn<HostApi['applyComposer']>(async () => ({ status: 'applied', revision: 4 }));
        const send = vi.fn<NonNullable<Parameters<typeof runSessionInputHandoffV1>[1]['send']>>(async () => ({
            ok: true, result: { status: 'accepted', localId: 'refinement-note' },
        }));
        let refusedList = false;
        let pendingDiscussion: Promise<void> | undefined;
        const executeAction = vi.fn(async (id: string, value: unknown) => {
            if (id === WORKFLOW_RUN_GET_ACTION_ID_V1) {
                if (improving) return get({ finished: true, inputs: {
                    brief: 'Explain the plans', improve: { ref: { serverId: variant.serverId, artifactId: variant.artifactId },
                        revision: variant.revision, frameId, rounds: 1 },
                } });
                const result = await proposalHome.invoke(DESIGN_ACTION_IDS.panelSummary, {
                    variants: [{ index: 0, status: 'completed', results: { variant: generated } }],
                    judgeOutcomes: [{ index: 0, status: 'failed', reason: 'Judge unavailable' }],
                });
                return get({ finished: true, output: result });
            }
            if (id === 'artifact.get') {
                const data = ArtifactActionOutputSchemasV1['artifact.get'].parse(await proposalHome.executeNative(id, value));
                if (!data.artifact) throw new Error('Work is unavailable');
                const { revision: requested } = ArtifactActionInputSchemasV1['artifact.get'].parse(value);
                const title = requested?.headerVersion === variant.revision.headerVersion ? 'Plans' : 'Renamed';
                return { artifact: { ...data.artifact, header: { ...data.artifact.header, title } } };
            }
            if (id === 'action.options.resolve') return { options: [{ value: 'agent:happier.agent.codex/codex', label: 'Codex' }] };
            if (id === DESIGN_ACTION_IDS.panelStart) return { runId: 'next-run' };
            if (id === DESIGN_ACTION_IDS.settings) return { preferences: {} };
            if (id === 'ui.side_chat.list') {
                expect(value).toEqual({ serverId: session.serverId, record });
                return { status: 'ready', sessions: priorRecordChat ? [newest, prior] : [], nextCursor: null };
            }
            if (id === SESSION_INPUT_HANDOFF_ACTION_ID_V1) {
                const request = SessionInputHandoffInputV1Schema.parse(value);
                if (request.sessionChoice.kind !== 'existing' || request.sessionChoice.session.selector !== 'sessions') {
                    throw new Error('Expected the producing Session');
                }
                expect(request).toMatchObject({
                    delivery: 'send', input: { text },
                    sessionChoice: { session: { addresses: [{ serverId: prior.serverId, sessionId: prior.sessionId }] } },
                });
                return runSessionInputHandoffV1(request, { send }, { resolvedSession: request.sessionChoice.session.addresses[0]! });
            }
            if (id === DESIGN_ACTION_IDS.mixHandoff) {
                return proposalHome.invoke(id, value as Parameters<typeof proposalHome.invoke>[1]);
            }
            if (id === DESIGN_ACTION_IDS.proposalsDecide) {
                return designProposalActions[id].run(CanvasEditDecisionInputV1Schema.parse(value), {
                    accountScope, signal: lifetime.signal, services: {
                        decideCanvasEditProposal: ((input, prepare) => executeCanvasEditDecisionV1(input, {
                            serverId: session.serverId, serverIdentityId: session.serverId, surface: 'ui', authority: 'present_user',
                        }, {
                            async readDiscussion() {
                                if (!createdProposal) throw new Error('No shared proposal was written');
                                return { v: 1, serverId: session.serverId, discussionId: createdProposal.discussion.id,
                                    messages: [createdProposal.firstMessage], hasMoreOlder: false, messageSeq: 1, incomplete: false };
                            },
                            async accept({ proposalRef, expectedRevision }, admitted) {
                                if (!admitted) throw new Error('The published proposal was not admitted');
                                const current = proposalHome.rows.get(variant.artifactId)!;
                                const revision = proposalHome.revisions.get(variant.artifactId)!;
                                expect(revision).toEqual(expectedRevision);
                                const body = prepare(admitted, { header: { kind: current.kind }, body: JSON.stringify(current), revision });
                                if (typeof body !== 'string') throw new Error('Expected an inline edit to the stored Work');
                                proposalHome.advance(variant.artifactId, DesignWorkV1Schema.parse(JSON.parse(body)));
                                return { proposalRef, docEditProposalDispositionV1: { state: 'accepted',
                                    acceptedRevision: proposalHome.revisions.get(variant.artifactId)!, decidedBy: { accountId: 'account-a', atMs: 42 } } };
                            },
                            async decline({ proposalRef }) {
                                return { proposalRef, docEditProposalDispositionV1: { state: 'declined', decidedBy: { accountId: 'account-a', atMs: 42 } } };
                            },
                        })) satisfies NonNullable<PluginAccountActionContext['services']['decideCanvasEditProposal']>,
                    },
                } as unknown as PluginAccountActionContext);
            }
            if (id === 'discussion.list') {
                await pendingDiscussion;
                if (decision === 'decline') { refusedList = true; throw new Error('Discussions are unavailable.'); }
                return { v: 1, serverId: session.serverId, nextCursor: null, incomplete: false,
                    discussions: listedProposal ? [{ ...listedProposal.discussion, firstMessage: listedProposal.firstMessage }] : [] };
            }
            throw new Error(id);
        });
        const deviceState = vi.fn(async (request: PluginUiDeviceStateRequestV1) => {
            if (request.operation === 'write') written.set(request.key, request.value);
            if (request.operation === 'remove') written.delete(request.key);
            if (request.operation === 'update') {
                const prior = written.get(request.key);
                const value = prior && typeof prior === 'object' && !Array.isArray(prior) ? prior : request.initial;
                written.set(request.key, { ...value, ...request.set });
            }
            return { status: 'ready' as const, value: written.get(request.key) ?? null };
        });
        const invocations = WorkflowInvocationListResultV1Schema.parse({ invocations: [], parentRevision: 1, invocationDetails: [] });
        const openCard = (signal: AbortSignal) => mountDesignPageFixture({
            surface: { mount: { kind: 'embedded', role: 'widget' }, target: { kind: 'session', sessionId: session.sessionId },
                accountScope },
            launchInput, signal, hostApi: { executeAction, openSideChat, deviceState, watchCurrentUiAction, publishCurrentUiContext,
                readComposer: async ref => refuseProducerComposer && ref.kind === 'session' && ref.sessionId === originSessionId
                    ? { status: 'unavailable', reason: 'notFound' }
                    : { status: 'ready', snapshot: { ...compose, ref } }, applyComposer,
                // The open editor follows its Discussions for as long as it is mounted.
                watchResource: async () => ({ dispose() {} }),
                ...(improving ? { readResource: async () => ({ bytes: new TextEncoder().encode(JSON.stringify(invocations)) }) } : {}),
            },
        });
        await act(async () => openCard(lifetime.signal));
        const button = (label: string) => [...element.querySelectorAll<HTMLButtonElement>('button:not([role="tab"])')]
            .find(item => item.getAttribute('aria-label') === label || item.textContent?.trim() === label);
        expect(button('Refine'), element.querySelector('#status')?.textContent ?? '').toBeDefined();
        await act(async () => button('Refine')!.click());
        expect(openSideChat).not.toHaveBeenCalled();
        expect(button('Refine latest')).toBeDefined();
        const discussion = Promise.withResolvers<void>();
        pendingDiscussion = discussion.promise;
        const from = executeAction.mock.calls.length;
        await act(async () => button('Refine latest')!.click());
        const initialReadCounts = () => ['discussion.list', 'ui.side_chat.list']
            .map(action => executeAction.mock.calls.slice(from).filter(([id]) => id === action).length);
        const whileDiscussionPending = initialReadCounts();
        await act(async () => discussion.resolve());
        expect.soft(whileDiscussionPending).toEqual([1, 0]);
        expect(initialReadCounts()).toEqual([1, 1]);
        if (decision === 'decline') expect(refusedList).toBe(true);
        expect(openSideChat).toHaveBeenCalledWith(expect.objectContaining({ kind: 'seed',
            record, seed: expect.objectContaining({
            currentUiContext: expect.objectContaining({ detail: expect.objectContaining({
                target: expect.objectContaining({ baseRevision: latest, frameId }),
            }) }),
        }) }), expect.anything());
        expect(executeAction.mock.calls.filter(([id]) => id === 'artifact.get').map(([, args]) => args)).toEqual([
            { artifactId: variant.artifactId, revision: variant.revision }, { artifactId: variant.artifactId },
        ]);
        if (improving) {
            const round = { runId: launchInput.panelRunId, round: 0 };
            expect.soft(openSideChat).toHaveBeenCalledWith(expect.objectContaining({ kind: 'seed', seed: expect.objectContaining({
                currentUiContext: expect.objectContaining({ detail: expect.objectContaining({ frameId, round }) }),
            }) }), expect.anything());
            expect.soft(publishCurrentUiContext.mock.lastCall?.[0]?.detail).toMatchObject({ frameId, round });
        }
        const displayed = expect.objectContaining({ revision: latest, showing: 'refined' });
        expect([...written.values()]).toEqual([improving ? expect.objectContaining({ 0: displayed }) : displayed]);
        if (decision === 'accept') {
            priorRecordChat = true;
            await act(async () => button('Close refinement')!.click());
            await act(async () => button('Refine')!.click());
            expect(openSideChat).toHaveBeenLastCalledWith({ kind: 'existing', serverId: newest.serverId,
                sessionId: newest.sessionId, record }, expect.anything());
            const seed = openSideChat.mock.calls.find(([request]) => (request as { kind?: string }).kind === 'seed')?.[0] as
                Extract<Parameters<HostApi['openSideChat']>[0], { kind: 'seed' }> | undefined;
            const seedSelection = seed?.seed.attachments?.[0];
            expect(seedSelection?.attachmentLocalId).toBe(DESIGN_REFINEMENT_ATTACHMENT_ID);
            expect(seed?.seed.currentUiContext?.detail).not.toHaveProperty('guidance');
            const transaction = ComposerTransactionV1Schema.parse(applyComposer.mock.lastCall?.[1]);
            expect(applyComposer.mock.lastCall?.[0]).toEqual(compose.ref);
            expect(transaction).toEqual({
                expectedRevision: compose.revision,
                operations: [{ kind: 'attachment.add', attachmentLocalId: DESIGN_REFINEMENT_ATTACHMENT_ID, value: {
                    ...seedSelection?.value, presentation: expect.anything(),
                } }],
            });
            const [added] = transaction.operations;
            if (added?.kind !== 'attachment.add') throw new Error('Refine did not add its context badge');
            DESIGN_REFINEMENT_ATTACHMENT.value.parse(added.value.value);
            expect(send).not.toHaveBeenCalled();
            expect(publishCurrentUiContext.mock.lastCall?.[0]).toMatchObject({
                recordRef: { id: record.id }, detail: { frameId },
            });
        }
        const descriptor = publishCurrentUiContext.mock.lastCall?.[0]?.commands?.find(entry =>
            entry.command.kind === 'executeAction' && entry.command.action === DESIGN_ACTION_IDS.proposalsCreate);
        if (!descriptor || descriptor.command.kind !== 'executeAction') throw new Error('The active Design did not publish its proposal command.');
        expect(publishCurrentUiContext.mock.lastCall?.[0]?.commands).toEqual([descriptor]);
        expect(descriptor.command.input).not.toHaveProperty('parentMessageRef');
        expect(openSideChat).toHaveBeenCalledWith(expect.objectContaining({ kind: 'seed', seed: expect.objectContaining({
            prompt: 'Help me refine this Design.', currentUiContext: expect.objectContaining({ detail: expect.objectContaining({
                target: expect.objectContaining({ baseRevision: latest }),
            }) }),
        }) }), expect.anything());
        const tree = work.frames[frameId]!.layerTree;
        const rootNode = tree.nodes[tree.roots[0]!]!;
        if (rootNode.kind !== 'element') throw new Error('Expected the fixture frame element');
        const nodeId = rootNode.children[0]!;
        await act(async () => {
            const input = {
                ...(descriptor.command.input as Record<string, import('@happier-dev/plugin-sdk').JsonValue>),
                operations: [{ op: 'set_text', nodeId, text: 'Refined' }], localId: 'refine-proposal', rationale: 'Make the main reason clearer.',
            };
            const result = proposalHome.invoke(DESIGN_ACTION_IDS.proposalsCreate, input);
            await expect(result).resolves.toMatchObject({
                designName: 'Renamed',
                changeCount: 1, firstMessage: { content: { proposal: { target: { baseRevision: latest } } } },
            });
            const proposal = DesignProposalDiscussionReceiptSchema.parse(await result);
            if (!('firstMessage' in proposal)) throw new Error('Expected the proposal to start a discussion');
            createdProposal = proposal;
            notify?.({ action: DESIGN_ACTION_IDS.proposalsCreate, input, result: await result as import('@happier-dev/plugin-sdk').JsonValue });
        });
        expect(element.querySelector('.dce-propchip')?.textContent).toContain('Review');
        await act(async () => element.querySelector<HTMLButtonElement>('.dce-propchip')!.click());
        const ask = button('Ask for another change');
        expect(ask).toBeDefined();
        await act(async () => ask!.click());
        const note = element.querySelector<HTMLTextAreaElement>('textarea[aria-label="Ask for another change"]');
        expect(note).not.toBeNull();
        expect(document.activeElement).toBe(note);
        expect(openSideChat).toHaveBeenCalledTimes(decision === 'accept' ? 2 : 1);
        await act(async () => {
            Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(note, text);
            note!.dispatchEvent(new Event('input', { bubbles: true }));
        });
        priorRecordChat = true;
        await act(async () => button('Send')!.click());
        expect(executeAction.mock.calls.filter(([id]) => id === SESSION_INPUT_HANDOFF_ACTION_ID_V1)).toHaveLength(1);
        expect(send.mock.calls.map(([delivery]) => delivery)).toEqual([
            expect.objectContaining({ session: { serverId: prior.serverId, sessionId: prior.sessionId }, input: expect.objectContaining({ text }) }),
        ]);
        const received = send.mock.lastCall?.[0].input.attachments?.[0];
        expect.soft(received).toBeDefined();
        if (received) {
            const [resolved] = (await proposalHome.resolveAttachment(received)).attachments;
            expect(resolved?.status).toBe('ready');
            const selected = (descriptor.command.input as { target: { nodeId: string } }).target.nodeId;
            const selection = DESIGN_REFINEMENT_ATTACHMENT.value.parse(received.value.value);
            expect(resolved?.instruction).toContain('Propose edits without applying them directly');
            expect(JSON.parse(resolved?.context ?? 'null')).toEqual(selection);
            expect(selection).toMatchObject({
                frameId, selection: [selected],
                target: { ref: { serverId: variant.serverId, artifactId: variant.artifactId }, frameId, baseRevision: latest },
                parentMessageRef: createdProposal!.firstMessage.messageRef,
                ...(improving ? { round: { runId: launchInput.panelRunId, round: 0 } } : {}),
            });
        }
        expect(openSideChat).toHaveBeenLastCalledWith(
            { kind: 'existing', serverId: prior.serverId, sessionId: prior.sessionId, record }, expect.anything());
        expect(executeAction.mock.calls.filter(([id]) => id === 'ui.side_chat.list')).toHaveLength(decision === 'accept' ? 2 : 1);
        // Each opening reads the discussions once in the card, for its comments, and once in the editor.
        expect(executeAction.mock.calls.filter(([id]) => id === 'discussion.list')).toHaveLength(decision === 'accept' ? 4 : 2);
        expect(executeAction.mock.calls.filter(([id]) => id === 'discussion.read')).toHaveLength(0);
        if (decision === 'accept' || decision === 'reply') {
            await act(async () => button('Close refinement')!.click());
            listedProposal = createdProposal;
            await act(async () => button('Refine')!.click());
            expect(openSideChat).toHaveBeenLastCalledWith({ kind: 'existing', serverId: prior.serverId,
                sessionId: prior.sessionId, record }, expect.anything());
            expect(applyComposer.mock.lastCall?.[0]).toEqual({ kind: 'session', sessionId: prior.sessionId });
            const operation = ComposerTransactionV1Schema.parse(applyComposer.mock.lastCall?.[1]).operations[0];
            if (operation?.kind !== 'attachment.add') throw new Error('Expected the refinement badge');
            expect(DESIGN_REFINEMENT_ATTACHMENT.value.parse(operation.value.value)).toMatchObject({
                target: { frameId, baseRevision: latest },
                parentMessageRef: createdProposal!.firstMessage.messageRef,
            });
            if (decision === 'reply') {
                const badge = DESIGN_REFINEMENT_ATTACHMENT.value.parse(operation.value.value);
                const replyCommand = publishCurrentUiContext.mock.lastCall?.[0]?.commands?.find(entry =>
                    entry.command.kind === 'executeAction' && entry.command.action === DESIGN_ACTION_IDS.proposalsCreate)?.command;
                if (replyCommand?.kind !== 'executeAction') throw new Error('Expected the reopened proposal command.');
                const reply = DesignProposalDiscussionReceiptSchema.parse(await proposalHome.invoke(DESIGN_ACTION_IDS.proposalsCreate, {
                    ...(replyCommand.input as Record<string, import('@happier-dev/plugin-sdk').JsonValue>),
                    operations: [{ op: 'set_text', nodeId, text: 'Shorter' }], localId: 'refine-follow-up', rationale: 'Make it shorter.',
                }));
                expect.soft(replyCommand.input).toMatchObject({ target: badge.target });
                expect(reply).toMatchObject({ message: { discussionId: createdProposal!.firstMessage.messageRef.discussion.discussionId } });
                return;
            }
            expect(send).toHaveBeenCalledTimes(1);
            expect(executeAction.mock.calls.filter(([id]) => id === 'ui.side_chat.list')).toHaveLength(2);
            await act(async () => button('Close refinement')!.click());
            refuseProducerComposer = true;
            await act(async () => button('Refine')!.click());
            expect.soft(openSideChat.mock.lastCall?.[0]).toEqual({ kind: 'existing', serverId: newest.serverId,
                sessionId: newest.sessionId, record });
            const fallback = ComposerTransactionV1Schema.parse(applyComposer.mock.lastCall?.[1]).operations[0];
            if (fallback?.kind !== 'attachment.add') throw new Error('Expected the fallback refinement badge');
            expect(DESIGN_REFINEMENT_ATTACHMENT.value.parse(fallback.value.value)).toMatchObject({
                parentMessageRef: createdProposal!.firstMessage.messageRef,
            });

            await act(async () => button('Close refinement')!.click());
            refuseProducerOpen = true;
            priorRecordChat = false;
            await act(async () => button('Refine')!.click());
            expect.soft(openSideChat.mock.lastCall?.[0]).toMatchObject({ kind: 'seed', seed: { currentUiContext: { detail: {
                parentMessageRef: createdProposal!.firstMessage.messageRef,
            } } } });

            await act(async () => button('Close refinement')!.click());
            refuseProducerComposer = false;
            refuseProducerOpen = false;
            applyComposer.mockResolvedValueOnce({ status: 'conflict', currentRevision: 12 });
            const chats = openSideChat.mock.calls.length;
            await act(async () => button('Refine')!.click());
            expect(openSideChat.mock.calls.slice(chats).map(([request]) => request)).toEqual([
                { kind: 'existing', serverId: prior.serverId, sessionId: prior.sessionId, record },
            ]);
            expect(send).toHaveBeenCalledTimes(1);
            await act(async () => element.querySelector<HTMLButtonElement>('.dce-propchip')!.click());
        }
        await act(async () => button(decision === 'accept' ? 'Accept' : 'Decline')!.click());
        expect(executeAction).toHaveBeenCalledWith(DESIGN_ACTION_IDS.proposalsDecide, expect.objectContaining({
            decision, proposalRef: expect.objectContaining({ messageId: 'root-proposal' }),
            ...(decision === 'accept' ? { expectedRevision: latest } : {}),
        }), expect.anything());
        expect(element.querySelector('.dce-propchip')).toBeNull();
        if (decision === 'accept') {
            // The editor behind Refine goes on from the same run as the card and Details, not from the design's title.
            await act(async () => element.querySelector<HTMLButtonElement>('.dce-dfoot [aria-label=More]')!.click());
            const improve = [...element.querySelectorAll<HTMLButtonElement>('[role=menuitem]')].find(item => item.textContent?.startsWith('Keep improving'));
            await act(async () => improve!.click());
            await act(async () => element.querySelector<HTMLButtonElement>('[role=dialog][aria-modal=true] button[type=submit]')!.click());
            const started = executeAction.mock.calls.find(([id]) => id === DESIGN_ACTION_IDS.panelStart)?.[1];
            expect(started).toMatchObject({ previous: { runId, round: 1 }, improve: { revision: accepted, frameId } });
            expect(started).not.toHaveProperty('brief');
            const build = [...element.querySelectorAll<HTMLButtonElement>('.dce-dfoot button')]
                .find(item => item.textContent?.trim() === 'Build this');
            await act(async () => build!.click());
            expect(executeAction).toHaveBeenCalledWith(DESIGN_ACTION_IDS.mixHandoff, expect.objectContaining({
                displayedSelection: 'refined', destination: expect.objectContaining({ revision: accepted }),
            }), expect.anything());
        }
        await act(async () => button('Close refinement')!.click());
        if (decision === 'accept') {
            expect(variant.revision.bodyVersion).toBe(3);
            expect(proposalHome.revisions.get(variant.artifactId)?.bodyVersion).toBe(4);
            const ref = { serverId: variant.serverId, artifactId: variant.artifactId };
            const acceptedFrame = proposalHome.rows.get(variant.artifactId)!.frames[frameId]!;
            await designActions[DESIGN_ACTION_IDS.edit].run({
                ref, expectedRevision: accepted, frameId, expectedFrameRevision: acceptedFrame.frameRevision,
                mutationId: 'second-account-edit', operations: [{ op: 'set_text', nodeId, text: 'Their later revision' }],
            }, { accountScope: { ...accountScope, accountId: 'account-b' }, signal: lifetime.signal,
                services: { actions: { execute: proposalHome.executeNative } } } as unknown as PluginAccountActionContext);
            expect(proposalHome.revisions.get(variant.artifactId)?.bodyVersion).toBe(5);
            await act(async () => lifetime.abort());
            element.querySelector('#work')!.replaceChildren();
            const reopened = new AbortController();
            disposers.push(() => reopened.abort());
            await act(async () => openCard(reopened.signal));
            const shown = () => element.querySelector('.dpc-live .dpc-host')?.shadowRoot?.textContent;
            expect(shown()).toContain('Refined');
            expect(shown()).not.toContain('Their later revision');
            await act(async () => button('As drawn')!.click());
            expect(shown()).toContain('As drawn');
            await act(async () => button('Your refinement')!.click());
        }
        await act(async () => button('Build this')!.click());
        const sent = await deliveredFrame(proposalHome);
        expect(sent).toMatchObject({
            destination: { ref: { serverId: session.serverId, artifactId: variant.artifactId },
                revision: decision === 'accept' ? accepted : latest, frameId },
            bundle: { destination: { frame: { layerTree: { nodes: {
                [nodeId]: { kind: 'text', text: decision === 'accept' ? 'Refined' : 'As drawn' },
            } } } } },
        });
    });

    it.each([true, false])('keeps a newer displayed revision when an older Refine latest is pending (already refreshed: %s)', async (activity) => {
        const element = document.createElement('main');
        element.innerHTML = '<p id="status"></p><button id="retry"></button><button id="more"></button><ul id="works"></ul><section id="work"></section>';
        document.body.append(element);
        const lifetime = new AbortController();
        disposers.push(() => { lifetime.abort(); element.remove(); });
        const captured = { headerVersion: 3, bodyVersion: 3 };
        const chosen = { headerVersion: 4, bodyVersion: 4 };
        const values = new Map<string, unknown>();
        const deviceState = vi.fn(async (request: PluginUiDeviceStateRequestV1) => {
            if (!('scope' in request) || request.scope !== 'plugin') throw new Error('Expected plugin scope');
            if (request.operation === 'write') values.set(request.key, request.value);
            return { status: 'ready' as const, value: values.get(request.key) ?? null };
        });
        const executeAction = vi.fn(async (id: string, value: Record<string, unknown>) => {
            if (id === WORKFLOW_RUN_GET_ACTION_ID_V1) return get({ finished: true, output: { variants: [candidate(0, centered)] } });
            if (id === 'artifact.get') {
                const revision = (value.revision ?? captured) as typeof captured;
                const work = createPricingHeroResult();
                work.frames.f1!.layerTree = importDesignHtml(`<div>Revision ${revision.bodyVersion}</div>`);
                return { artifact: { artifactId: centered.artifactId, header: { kind: work.kind, title: 'Plans' },
                    ownerAccountId: 'account-a', access: 'owner', body: JSON.stringify(work),
                    revision, seq: 1, createdAt: 1, updatedAt: 2 } };
            }
            if (id === DESIGN_ACTION_IDS.settings) return { preferences: {} };
            if (id === 'discussion.list') return { v: 1, serverId: session.serverId, nextCursor: null, incomplete: false, discussions: [] };
            if (id === DESIGN_ACTION_IDS.mixHandoff) return { status: 'sent' };
            throw new Error(id);
        });
        const context = {
            surface: { mount: { kind: 'embedded', role: 'widget' }, target: { kind: 'session', sessionId: session.sessionId },
                accountScope: { serverId: session.serverId, accountId: 'account-a' } },
            launchInput, signal: lifetime.signal, hostApi: { executeAction, deviceState, openSideChat: async () => {}, openSurface: async () => {} },
        } as const;
        await act(async () => mountDesignPageFixture(context));
        const button = (label: string) => [...element.querySelectorAll('button')]
            .find(item => item.getAttribute('aria-label') === label || item.textContent?.trim() === label);
        await act(async () => button('Refine')!.click());
        expect(button('Refine latest')).toBeDefined();

        const displayed = designDisplayedRevision({ deviceState });
        await displayed.write(centered, chosen, { signal: lifetime.signal });
        if (activity) {
            // An ordinary card action refreshes the displayed selection before acting.
            await act(async () => button('Open in Details')!.click());
            expect(element.querySelector('.dpc-live .dpc-host')?.shadowRoot?.textContent).toContain('Revision 4');
            expect.soft(button('Refine latest')).toBeUndefined();
        }
        await act(async () => button('Refine latest')?.click());
        expect.soft(button('Close refinement')).toBeUndefined();
        await expect(displayed.read(centered, centered.revision, { signal: lifetime.signal })).resolves.toMatchObject({ revision: chosen });
        await act(async () => button('Build this')!.click());
        expect(executeAction).toHaveBeenLastCalledWith(DESIGN_ACTION_IDS.mixHandoff, expect.objectContaining({
            destination: expect.objectContaining({ revision: chosen }),
        }), expect.anything());
    });

    it.each(['original retained', 'original pruned', 'As drawn pruned', 'offline', 'deleted'] as const)('opens a saved exploration again with %s', async state => {
        const original = { headerVersion: 1, bodyVersion: 1 };
        const selection = { headerVersion: 2, bodyVersion: 2 };
        const head = { headerVersion: 3, bodyVersion: 3 };
        const ref = { serverId: session.serverId, artifactId: centered.artifactId };
        const home = await createDesignMixFixture({ targetSession: session });
        onTestFinished(home.dispose);
        const drawing = (text: string) => {
            const saved = createPricingHeroResult();
            saved.frames.f1!.layerTree = importDesignHtml(`<div>${text}</div>`);
            return saved;
        };
        home.rows.set(ref.artifactId, drawing('As drawn'));
        home.revisions.set(ref.artifactId, original);
        home.advance(ref.artifactId, drawing('Previous refinement'));
        home.advance(ref.artifactId, drawing('Latest drawing'));
        let offline = state === 'offline';
        const requests: unknown[] = [];
        const executeAction = async (id: string, value: unknown) => {
            if (id === WORKFLOW_RUN_GET_ACTION_ID_V1) {
                return get({ finished: true, output: { variants: [candidate(0, { ...ref, revision: original })] } });
            }
            if (id === 'artifact.get') {
                const { revision } = value as { revision?: typeof original };
                requests.push(revision);
                if (offline) throw new PluginError({ code: 'network_error', message: 'Offline' });
                if (state === 'deleted') return { artifact: null };
                if (state !== 'offline' && (revision?.bodyVersion === selection.bodyVersion ||
                    ((state === 'original pruned' || state === 'As drawn pruned') && revision?.bodyVersion === original.bodyVersion))) {
                    throw new PluginError({ code: 'artifact_revision_unavailable', message: 'Revision pruned' });
                }
                const result = await home.executeNative(id, value) as { artifact: { revision: typeof head } };
                return revision ? { artifact: { ...result.artifact, revision } } : result;
            }
            if (id === DESIGN_ACTION_IDS.mixHandoff) return home.invoke(id, value as Parameters<typeof home.invoke>[1]);
            if (id === DESIGN_ACTION_IDS.settings) return { preferences: {} };
            return home.executeNative(id, value);
        };
        const element = document.createElement('main');
        element.innerHTML = '<p id="status"></p><button id="retry"></button><button id="more"></button><ul id="works"></ul><section id="work"></section>';
        document.body.append(element);
        const lifetime = new AbortController();
        disposers.push(() => { lifetime.abort(); element.remove(); });
        const shown = state === 'As drawn pruned' ? original : selection;
        let current: Extract<PluginUiDeviceStateResultV1, { status: 'ready' }>['value'] = {
            revision: selection, showing: state === 'As drawn pruned' ? 'drawn' : 'refined',
        };
        const deviceState = vi.fn(async (request: PluginUiDeviceStateRequestV1) => {
            if (request.operation === 'write') current = request.value;
            return { status: 'ready' as const, value: current };
        });
        await act(async () => mountDesignPageFixture({
            surface: { mount: { kind: 'embedded', role: 'widget' }, target: { kind: 'session', sessionId: session.sessionId },
                accountScope: { serverId: session.serverId, accountId: 'account-a' } },
            launchInput, signal: lifetime.signal, hostApi: { executeAction, deviceState },
        }));
        const button = (label: string) => [...element.querySelectorAll('button')].find(item => item.textContent?.trim() === label);
        const again = [...element.querySelectorAll('button')].find(item => /^Open .+ again$/.test(item.textContent?.trim() ?? ''));
        expect(again).toBeDefined();
        offline = false;
        await act(async () => again!.click());
        if (state === 'deleted') {
            expect(requests).toEqual([selection, selection]);
            return;
        }
        expect(requests).toEqual(state === 'original retained' ? [shown, shown, original] :
            state === 'original pruned' ? [shown, shown, original, undefined] :
                state === 'As drawn pruned' ? [shown, shown, undefined] : [shown, shown]);
        const wanted = state === 'original retained' ? original : state === 'offline' ? selection : head;
        expect(element.querySelector('.dpc-live .dpc-host')?.shadowRoot?.textContent).toContain(
            state === 'original retained' ? 'As drawn' : state === 'offline' ? 'Previous refinement' : 'Latest drawing');
        if (state === 'original pruned' || state === 'As drawn pruned') {
            expect.soft(element.textContent).not.toContain('You refined');
            expect.soft(button('As drawn')).toBeUndefined();
            expect(current).toEqual({ revision: head });
        }
        await act(async () => button('Build this')!.click());
        expect(await deliveredFrame(home)).toMatchObject({ destination: { ref, revision: wanted } });
        const description = home.sends.at(-1)?.input.attachments?.[0]?.value.presentation.description;
        if (state === 'original retained') expect(description).toContain('As drawn');
        if (state === 'offline') expect(description).toContain('Your refinement');
    });


    it.each(['original retained', 'original pruned'] as const)('keeps the card-refined Work through a head edit and remount with %s', async state => {
        const work = createPricingHeroResult();
        const ref = { serverId: session.serverId, artifactId: centered.artifactId };
        const frame = work.frames.f1!;
        frame.layerTree = importDesignHtml('<div>As drawn</div>');
        const original = { headerVersion: 1, bodyVersion: 1 };
        const home = await createDesignMixFixture({ targetSession: session });
        onTestFinished(home.dispose);
        home.rows.set(ref.artifactId, work);
        home.revisions.set(ref.artifactId, original);
        if (state === 'original pruned') home.advance(ref.artifactId, structuredClone(work));
        const revision = () => home.revisions.get(ref.artifactId)!;
        const startingVersion = revision().bodyVersion;
        const values = new Map<string, unknown>();
        let storageUnavailable = false;
        const openSurface = vi.fn(async (_id: string, _input: unknown) => {});
        const openSideChat = vi.fn(async () => {});
        const accountScope = { serverId: session.serverId, accountId: 'account-a' };
        const runEdit = (input: unknown, author = accountScope.accountId) => designActions[DESIGN_ACTION_IDS.edit].run(input, {
            accountScope: { ...accountScope, accountId: author }, signal: new AbortController().signal,
            services: { actions: { execute: home.executeNative } },
        } as unknown as PluginAccountActionContext);
        const receipt = Promise.withResolvers<void>();
        const executeAction = vi.fn(async (id: string, value: unknown) => {
            if (id === WORKFLOW_RUN_GET_ACTION_ID_V1) {
                return get({ finished: true, output: { variants: [candidate(0, { ...ref, revision: original })] } });
            }
            if (id === 'artifact.get') {
                if (state === 'original pruned' && (value as { revision?: typeof original }).revision?.bodyVersion === original.bodyVersion) {
                    throw new PluginError({ code: 'artifact_revision_unavailable', message: 'Revision pruned' });
                }
                return home.executeNative(id, value);
            }
            if (id === DESIGN_ACTION_IDS.edit) {
                const saved = await runEdit(value);
                await receipt.promise;
                return saved;
            }
            if (id === 'ui.side_chat.list') return { status: 'ready', sessions: [], nextCursor: null };
            if (id === DESIGN_ACTION_IDS.settings) return { preferences: {} };
            if (id === 'discussion.list') return { v: 1, serverId: session.serverId, nextCursor: null, incomplete: false, discussions: [] };
            if (id === DESIGN_ACTION_IDS.mixHandoff) return home.invoke(id, value as Parameters<typeof home.invoke>[1]);
            throw new Error(id);
        });
        const deviceState = vi.fn(async (request: PluginUiDeviceStateRequestV1) => {
            if (storageUnavailable) return { status: 'unavailable', reason: 'storage_unavailable' } as const;
            if (!('scope' in request) || request.scope !== 'plugin') throw new Error('Card and Details need the plugin scope');
            if (request.operation === 'write') values.set(request.key, request.value);
            return { status: 'ready' as const, value: values.get(request.key) ?? null };
        });
        async function mount(role: 'widget' | 'detailsTab', input: unknown) {
            const element = document.createElement('main');
            element.innerHTML = '<p id="status"></p><button id="retry"></button><button id="more"></button><ul id="works"></ul><section id="work"></section>';
            document.body.prepend(element);
            const lifetime = new AbortController();
            const close = () => { lifetime.abort(); element.remove(); };
            disposers.push(close);
            await act(async () => mountDesignPageFixture({
                surface: { mount: { kind: 'embedded', role }, target: { kind: 'session', sessionId: session.sessionId }, accountScope },
                launchInput: input, signal: lifetime.signal, hostApi: { executeAction, deviceState, openSurface, openSideChat },
            }));
            return { element, close };
        }
        const card = await mount('widget', launchInput);
        const button = (surface: typeof card, label: string) => [...surface.element.querySelectorAll('button')]
            .find(item => item.getAttribute('aria-label') === label || item.textContent?.trim() === label)!;
        if (state === 'original pruned') {
            const reopen = [...card.element.querySelectorAll('button')]
                .find(item => /^Open .+ again$/.test(item.textContent?.trim() ?? ''))!;
            await act(async () => reopen.click());
            expect(button(card, 'As drawn')).toBeUndefined();
        }
        await act(async () => button(card, 'Refine').click());
        const textNodeId = Object.entries(frame.layerTree.nodes).find(([, node]) => node.kind === 'text')![0];
        const layer = card.element.querySelector('[data-dce-placement^="f1:"]')!.shadowRoot!
            .querySelector<HTMLElement>(`[data-sc-layer="${frame.layerTree.roots[0]}"]`)!;
        await act(async () => {
            layer.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, composed: true }));
            expect(layer.getAttribute('contenteditable')).toBe('plaintext-only');
            layer.textContent = 'My revision';
            layer.dispatchEvent(new FocusEvent('blur'));
        });
        expect(revision().bodyVersion).toBe(startingVersion + 1);
        const saved = revision();
        await act(async () => button(card, 'Close refinement').click());
        const savedFrame = home.rows.get(ref.artifactId)!.frames.f1!;
        await act(async () => runEdit({ ref, expectedRevision: saved, frameId: 'f1', expectedFrameRevision: savedFrame.frameRevision,
            mutationId: 'another-person', operations: [{ op: 'set_text', nodeId: textNodeId, text: 'Their revision' }] }, 'another-account'));
        expect(revision().bodyVersion).toBe(startingVersion + 2);
        await act(async () => receipt.resolve());

        async function implement(surface: typeof card) {
            const button = [...surface.element.querySelectorAll('button')].find(item => item.textContent?.trim() === 'Build this');
            expect(button).toBeDefined();
            await act(async () => button!.click());
            expect(await deliveredFrame(home)).toMatchObject({
                destination: { ref, revision: saved, frameId: 'f1', frameRevision: savedFrame.frameRevision },
                bundle: { destination: { frame: { layerTree: savedFrame.layerTree } } },
            });
            expect(surface.element.querySelector('.dpc-live .dpc-host')?.shadowRoot?.textContent).toContain('My revision');
        }
        await implement(card);
        await act(async () => card.close());
        const remounted = await mount('widget', launchInput);
        await implement(remounted);
        if (state === 'original pruned') {
            expect(button(remounted, 'As drawn')).toBeUndefined();
            await act(async () => button(remounted, 'Open in Details').click());
            expect(openSurface.mock.lastCall?.[1]).toMatchObject({ artifactId: ref.artifactId, revision: saved });
            expect(openSurface.mock.lastCall?.[1]).not.toHaveProperty('originalRevision');
            return;
        }
        expect(executeAction.mock.calls.filter(([id]) => id === 'artifact.get').map(([, input]) => input)).toEqual([
            { artifactId: ref.artifactId, revision: original }, { artifactId: ref.artifactId },
            { artifactId: ref.artifactId, revision: saved }, { artifactId: ref.artifactId, revision: saved },
        ]);
        const asDrawn = button(remounted, 'As drawn');
        expect(asDrawn).toBeDefined();
        await act(async () => asDrawn.click());
        expect(remounted.element.querySelector('.dpc-live .dpc-host')?.shadowRoot?.textContent).toContain('As drawn');
        const restored = [...remounted.element.querySelectorAll('button')].find(item => item.textContent?.trim() === 'Build this')!;
        await act(async () => restored.click());
        expect(executeAction.mock.calls.filter(([id]) => id === DESIGN_ACTION_IDS.mixHandoff).at(-1)?.[1]).toMatchObject({
            destination: { ref, revision: original },
        });
        await act(async () => button(remounted, 'Open in Details').click());
        expect(openSurface).toHaveBeenCalledWith(DESIGN_DETAILS_ID, expect.objectContaining({
            artifactId: ref.artifactId, originalRevision: original, revision: original, frameId: 'f1',
        }), expect.anything());
        await act(async () => remounted.close());
        const drawnOnReopen = await mount('widget', launchInput);
        const refinement = [...drawnOnReopen.element.querySelectorAll('button')].find(item => item.textContent?.trim() === 'Your refinement');
        expect(refinement).toBeDefined();
        expect(drawnOnReopen.element.querySelector('.dpc-live .dpc-host')?.shadowRoot?.textContent).toContain('As drawn');
        await act(async () => refinement!.click());
        await implement(drawnOnReopen);
        const displayed = designDisplayedRevision({ deviceState });
        await expect(displayed.read(ref, original, { signal: new AbortController().signal })).resolves.toMatchObject({
            revision: saved, refinement: { showing: 'refined' },
        });

        const staleCard = await mount('widget', launchInput);
        await act(async () => button(drawnOnReopen, 'Open in Details').click());
        await act(async () => button(drawnOnReopen, 'As drawn').click());
        await act(async () => drawnOnReopen.close());
        const details = await mount('detailsTab', openSurface.mock.lastCall![1]);
        const rendered = details.element.querySelector('[data-dce-placement^="f1:"]')?.shadowRoot?.textContent;
        expect.soft(rendered).toContain('As drawn');
        const implementInDetails = [...details.element.querySelectorAll('button')]
            .find(item => /^Build this(?: #\d+)?$/.test(item.textContent?.trim() ?? ''));
        expect(implementInDetails).toBeDefined();
        const handoffsBeforeDetails = executeAction.mock.calls.filter(([id]) => id === DESIGN_ACTION_IDS.mixHandoff).length;
        await act(async () => implementInDetails!.click());
        const handoffs = executeAction.mock.calls.filter(([id]) => id === DESIGN_ACTION_IDS.mixHandoff);
        expect(handoffs).toHaveLength(handoffsBeforeDetails + 1);
        expect(handoffs.at(-1)?.[1]).toMatchObject({
            destination: { ref, revision: original, frameId: 'f1', frameRevision: frame.frameRevision },
        });
        // A separate card adopts the new head without changing these already-mounted Details bytes.
        const other = await mount('widget', launchInput);
        await act(async () => button(other, 'Refine').click());
        await act(async () => button(other, 'Refine latest').click());
        const newest = revision();
        const latestFrame = home.rows.get(ref.artifactId)!.frames.f1!;
        await act(async () => button(staleCard, 'As drawn').click());
        await act(async () => button(staleCard, 'Your refinement').click());
        expect(staleCard.element.querySelector('.dpc-live .dpc-host')?.shadowRoot?.textContent).toContain('Their revision');
        const handoffCount = () => executeAction.mock.calls.filter(([id]) => id === DESIGN_ACTION_IDS.mixHandoff).length;
        const beforeRefresh = handoffCount();
        await act(async () => implementInDetails!.click());
        expect(handoffCount()).toBe(beforeRefresh);
        expect(details.element.querySelector('[data-dce-placement^="f1:"]')?.shadowRoot?.textContent).toContain('Their revision');
        const updatedImplement = [...details.element.querySelectorAll('button')]
            .find(item => /^Build this(?: #\d+)?$/.test(item.textContent?.trim() ?? ''))!;
        await act(async () => updatedImplement.click());
        expect(handoffCount()).toBe(beforeRefresh + 1);
        expect(await deliveredFrame(home)).toMatchObject({
            destination: { ref, revision: newest, frameId: 'f1', frameRevision: latestFrame.frameRevision },
            bundle: { destination: { frame: { layerTree: latestFrame.layerTree } } },
        });

        // Enter editable Refine on both surfaces while they still show v3.
        await act(async () => button(details, 'Refine').click());
        const embedded = await mount('widget', launchInput);
        await act(async () => button(embedded, 'Refine').click());
        const editableImplement = (surface: typeof card) => [...surface.element.querySelectorAll<HTMLButtonElement>('[data-dce-root] button, .dce-dfoot button')]
            .find(item => /^Build this(?: #\d+)?$/.test(item.textContent?.trim() ?? ''));
        const drawing = (surface: typeof card) => surface.element.querySelector('[data-dce-placement^="f1:"]')?.shadowRoot?.textContent;
        const editText = async (author: string, text: string) => {
            await runEdit({ ref, expectedRevision: revision(), frameId: 'f1',
                expectedFrameRevision: home.rows.get(ref.artifactId)!.frames.f1!.frameRevision,
                mutationId: text, operations: [{ op: 'set_text', nodeId: textNodeId, text }] }, author);
        };
        expect(drawing(details)).toContain('Their revision');
        expect(drawing(embedded)).toContain('Their revision');
        await act(async () => editText(accountScope.accountId, 'Chosen revision'));
        const chosen = revision();
        const chosenFrame = home.rows.get(ref.artifactId)!.frames.f1!;
        const chooser = await mount('widget', launchInput);
        await act(async () => button(chooser, 'Refine').click());
        await act(async () => button(chooser, 'Refine latest').click());
        expect(drawing(chooser)).toContain('Chosen revision');
        await act(async () => editText('another-account', 'Unchosen peer revision'));

        for (const [name, surface] of [['Details Refine', details], ['embedded Refine', embedded]] as const) {
            const before = handoffCount();
            await act(async () => editableImplement(surface)!.click());
            expect.soft(handoffCount(), name).toBe(before);
            expect.soft(drawing(surface), name).toContain('Chosen revision');
            await act(async () => editableImplement(surface)!.click());
            expect.soft(await deliveredFrame(home), name).toMatchObject({
                destination: { ref, revision: chosen, frameId: 'f1', frameRevision: chosenFrame.frameRevision },
                bundle: { destination: { frame: { layerTree: chosenFrame.layerTree } } },
            });
        }

        const readOnly = await mount('detailsTab', openSurface.mock.lastCall![1]);
        expect(drawing(readOnly)).toContain('Chosen revision');
        storageUnavailable = true;
        const beforeFallback = handoffCount();
        await act(async () => editableImplement(readOnly)!.click());
        expect(handoffCount()).toBe(beforeFallback);
        expect(drawing(readOnly)).toContain('Chosen revision');
        storageUnavailable = false;
        await act(async () => editableImplement(readOnly)!.click());
        expect(await deliveredFrame(home)).toMatchObject({ destination: { ref, revision: chosen, frameId: 'f1' } });
    });

    it.each(['detailsTab', 'widget'] as const)('implements the saved Refine frame on the first press from %s when device storage is unavailable', async role => {
        const work = createPricingHeroResult();
        const ref = { serverId: session.serverId, artifactId: centered.artifactId };
        const frame = work.frames.f1!;
        frame.layerTree = importDesignHtml('<div>As drawn</div>');
        const original = { headerVersion: 3, bodyVersion: 3 };
        const home = await createDesignMixFixture({ targetSession: session });
        onTestFinished(home.dispose);
        home.rows.set(ref.artifactId, work);
        home.revisions.set(ref.artifactId, original);
        const accountScope = { serverId: session.serverId, accountId: 'account-a' };
        const executeAction = vi.fn(async (id: string, value: unknown) => {
            if (id === WORKFLOW_RUN_GET_ACTION_ID_V1) {
                return get({ finished: true, output: { variants: [candidate(0, { ...ref, revision: original })] } });
            }
            if (id === 'artifact.get') return home.executeNative(id, value);
            if (id === DESIGN_ACTION_IDS.edit) {
                return designActions[DESIGN_ACTION_IDS.edit].run(value, {
                    accountScope, signal: new AbortController().signal,
                    services: { actions: { execute: home.executeNative } },
                } as unknown as PluginAccountActionContext);
            }
            if (id === 'ui.side_chat.list') return { status: 'ready', sessions: [], nextCursor: null };
            if (id === DESIGN_ACTION_IDS.settings) return { preferences: {} };
            if (id === 'discussion.list') return { v: 1, serverId: session.serverId, nextCursor: null, incomplete: false, discussions: [] };
            if (id === DESIGN_ACTION_IDS.mixHandoff) return home.invoke(id, value as Parameters<typeof home.invoke>[1]);
            throw new Error(id);
        });
        const element = document.createElement('main');
        element.innerHTML = '<p id="status"></p><button id="retry"></button><button id="more"></button><ul id="works"></ul><section id="work"></section>';
        document.body.prepend(element);
        const lifetime = new AbortController();
        disposers.push(() => { lifetime.abort(); element.remove(); });
        await act(async () => mountDesignPageFixture({
            surface: { mount: { kind: 'embedded', role }, target: { kind: 'session', sessionId: session.sessionId }, accountScope },
            launchInput: role === 'widget' ? launchInput : { artifactId: ref.artifactId, revision: original, originalRevision: original, frameId: 'f1' },
            signal: lifetime.signal,
            hostApi: { executeAction, openSideChat: async () => {}, deviceState: async () => ({ status: 'unavailable', reason: 'storage_unavailable' }) },
        }));
        const refine = [...element.querySelectorAll('button')].find(item => item.textContent?.trim() === 'Refine');
        expect(refine).toBeDefined();
        await act(async () => refine!.click());
        const layer = element.querySelector('[data-dce-placement^="f1:"]')?.shadowRoot
            ?.querySelector<HTMLElement>(`[data-sc-layer="${frame.layerTree.roots[0]}"]`);
        expect(layer).toBeDefined();
        await act(async () => {
            layer!.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, composed: true }));
            expect(layer!.getAttribute('contenteditable')).toBe('plaintext-only');
            layer!.textContent = 'Saved with device storage unavailable';
            layer!.dispatchEvent(new FocusEvent('blur'));
        });
        const saved = home.revisions.get(ref.artifactId)!;
        expect(saved.bodyVersion).toBe(4);
        const savedFrame = home.rows.get(ref.artifactId)!.frames.f1!;
        const implement = [...element.querySelectorAll<HTMLButtonElement>('[data-dce-root] button, .dce-dfoot button')]
            .find(item => /^Build this(?: #\d+)?$/.test(item.textContent?.trim() ?? ''));
        expect(implement).toBeDefined();
        await act(async () => implement!.click());
        expect(home.sends).toHaveLength(1);
        expect(await deliveredFrame(home)).toMatchObject({
            destination: { ref, revision: saved, frameId: 'f1', frameRevision: savedFrame.frameRevision },
            bundle: { destination: { frame: { layerTree: savedFrame.layerTree } } },
        });
    });

    it.each(['Keep unchanged', 'Ask the agent about this', 'Comment'] as const)(
        'asks me to reselect a part after its displayed revision changed before %s', async label => {
        const panel = await createDesignMixFixture({ targetSession: session });
        onTestFinished(panel.dispose);
        const { ref, revision, frameId } = pinned('destination');
        const original = panel.rows.get(ref.artifactId)!;
        const layerId = original.frames[frameId]!.layerTree.roots[0]!;
        const element = document.createElement('main');
        element.innerHTML = '<p id="status"></p><button id="retry"></button><button id="more"></button><ul id="works"></ul><section id="work"></section>';
        document.body.prepend(element);
        const lifetime = new AbortController();
        disposers.push(() => { lifetime.abort(); element.remove(); });
        const values = new Map<string, import('@happier-dev/plugin-sdk').JsonValue>();
        const deviceState = async (request: PluginUiDeviceStateRequestV1) => {
            if (request.operation === 'write') values.set(request.key, request.value);
            return { status: 'ready' as const, value: values.get(request.key) ?? null };
        };
        await act(async () => mountDesignPageFixture({
            surface: { mount: { kind: 'embedded', role: 'widget' }, target: { kind: 'session', sessionId: session.sessionId },
                accountScope: { serverId: session.serverId, accountId: 'account-a' } },
            launchInput, signal: lifetime.signal, hostApi: {
                async executeAction(id, value) {
                    if (id === WORKFLOW_RUN_GET_ACTION_ID_V1) {
                        return get({ finished: true, output: { variants: [{ index: 0, status: 'completed', results: { variant: { variant: { ...ref, revision }, frameIds: [frameId] } } }] } });
                    }
                    if (id === 'artifact.get') return panel.executeNative(id, value) as ReturnType<typeof panel.invoke>;
                    if (id === DESIGN_ACTION_IDS.edit) return panel.invoke(id, value);
                    if (id === 'discussion.list') return { v: 1, serverId: session.serverId, discussions: [], incomplete: false, nextCursor: null };
                    if (id === DESIGN_ACTION_IDS.settings) return { preferences: {} };
                    throw new Error(id);
                },
                deviceState,
            },
        }));
        const displayed = designDisplayedRevision({ deviceState });
        const openPartMenu = async () => {
            const picker = element.querySelector<HTMLElement>('[aria-label*="Enter opens a part"]');
            expect(picker).not.toBeNull();
            for (const key of ['ArrowDown', 'Enter']) {
                await act(async () => picker!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true })));
            }
        };
        const pressPartAction = async () => {
            const action = [...element.querySelectorAll<HTMLButtonElement>('button')].find(button =>
                button.getAttribute('aria-label') === label || button.textContent?.trim() === label);
            expect(action, label).toBeDefined();
            await act(async () => action!.click());
        };
        panel.advance(ref.artifactId, work('The new header still has the same part ID'));
        const newer = panel.revisions.get(ref.artifactId)!;
        await displayed.write(ref, newer, { signal: lifetime.signal });
        const drawing = () => element.querySelector('.dpc-live .dpc-host')?.shadowRoot?.textContent;
        expect(drawing()).toContain('Existing design');
        await openPartMenu();
        await pressPartAction();
        expect.soft(panel.revisions.get(ref.artifactId)).toEqual(newer);
        expect.soft(element.querySelector('textarea')).toBeNull();
        expect(element.querySelector('[role="alert"]')?.textContent).toContain('Select the part in the current version');
        expect(drawing()).toContain('The new header still has the same part ID');

        await openPartMenu();
        await pressPartAction();
        if (label === 'Keep unchanged') {
            expect(panel.revisions.get(ref.artifactId)?.bodyVersion).toBe(newer.bodyVersion + 1);
            const node = panel.rows.get(ref.artifactId)!.frames[frameId]!.layerTree.nodes[layerId]!;
            expect(node).toMatchObject({ kind: 'element', attributes: expect.objectContaining({ 'data-design-lock': 'full' }) });
            await expect(displayed.read(ref, revision, { signal: lifetime.signal })).resolves.toMatchObject({
                revision: panel.revisions.get(ref.artifactId), refinement: { showing: 'refined' },
            });
        } else {
            expect(element.querySelector('textarea')?.getAttribute('aria-label')).toBe(
                label === 'Comment' ? 'Comment' : 'Feedback for the agent');
        }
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

describe('Design Panel journeys from the mounted card', () => {
    const targetSession = session;
    const scoped = { serverId: targetSession.serverId, accountId: 'account-a' };

    async function mountJourney(
        panelRunId: string,
        hostApi: Partial<import('@happier-dev/plugin-sdk/ui').PluginUiHostApi>,
        detailsInput?: import('@happier-dev/plugin-sdk').JsonValue,
        surfaceFacts?: Partial<import('@happier-dev/plugin-sdk/ui').SurfaceContext>,
        readBinary?: (address: Extract<PluginHostedWebArtifactBinaryOperationV1, { operation: 'artifact.blob.read' }>['arguments'][0]) => Uint8Array | undefined,
        activity?: { active: boolean },
        journeySession = targetSession,
    ) {
        const element = document.createElement('main');
        element.innerHTML = '<p id="status"></p><button id="retry"></button><button id="more"></button><ul id="works"></ul><section id="work"></section>';
        // Prepended, so a surface mounted beside another one finds its own elements.
        document.body.prepend(element);
        const lifetime = new AbortController();
        const close = () => { lifetime.abort(); element.remove(); };
        disposers.push(close);
        const binding = resolveConfiguredWidgetInputs({
            instance: designPanelPublication(panelRunId, journeySession).source.instance,
            descriptor: { inputs, inputSchema }, providedContext: {}, viewerValues: {},
        });
        if (binding.status !== 'ready') throw new Error('The board item could not open its Panel');
        await act(async () => mountDesignPageFixture({
            surface: { ...surfaceFacts, mount: { kind: 'embedded', role: detailsInput ? 'detailsTab' : 'widget' },
                target: { kind: 'session', sessionId: journeySession.sessionId }, accountScope: scoped },
            launchInput: detailsInput ?? binding.input, signal: lifetime.signal, hostApi, activity,
            ...(readBinary ? { [PLUGIN_UI_PRIVATE_HOSTED_WEB_ACCOUNT_DATA_TRANSPORT_KEY]: {
                kind: 'available',
                acquireTransport: async () => ({ async request(operation: PluginHostedWebArtifactBinaryOperationV1) {
                    if (operation.operation !== 'artifact.blob.read') throw new Error('Expected to read a packaged Work');
                    const bytes = readBinary(operation.arguments[0]);
                    if (!bytes) throw new Error('Expected the packaged Work bytes');
                    return { kind: 'data', value: Buffer.from(bytes).toString('base64') };
                } }),
            } } : {}),
        }));
        async function click(label: string, within: ParentNode = element) {
            const button = [...within.querySelectorAll('button')].find(item =>
                item.textContent?.trim() === label || item.getAttribute('aria-label') === label);
            expect(button, label).toBeDefined();
            expect(button?.disabled).toBe(false);
            await act(async () => button!.click());
        }
        async function pick(keys: string[]) {
            const parts = element.querySelector<HTMLElement>('[aria-label^="Parts of "]');
            if (!parts) throw new Error('The Design preview does not accept keyboard part selection');
            for (const key of keys) await act(async () => parts.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true })));
        }
        return { element, close, click, pick };
    }

    async function createVisitorBuildFixture() {
        const home = await createDesignMixFixture({ targetSession });
        onTestFinished(home.dispose);
        const first = pinned('first');
        const result = { variants: [{
            index: 0, status: 'completed', results: { variant: { variant: { ...first.ref, revision: first.revision }, frameIds: [frameId] } },
        }] };
        const visitorTest = { key: 'checkout_delivery', reach: 'page', pageAddress: 'https://storefront.example/checkout',
            environment: { serverId: targetSession.serverId, projectSourceId: 'storefront', environmentId: 'checkout-production' } };
        const values = new Map<string, string>();
        const handleDeviceState = createPluginDeviceState({
            getString: key => values.get(key),
            set: (key, value) => { values.set(key, value); },
            delete: key => { values.delete(key); },
        }, [scoped.serverId, scoped.accountId, DESIGN_PLUGIN_ID], DESIGN_PANEL_CARD_ID);
        return { home, result, visitorTest, handleDeviceState };
    }

    it('shows and sends Release when the Page save is still settling', async () => {
        const { home, result, visitorTest, handleDeviceState } = await createVisitorBuildFixture();
        const pageAcknowledgement = Promise.withResolvers<void>();
        let pageWritePending = false;
        const hostApi: Parameters<typeof mountJourney>[1] = {
            async deviceState(request) {
                const response = handleDeviceState(request);
                if (request.operation === 'update') {
                    if (request.set?.visitorReach === 'page') {
                        pageWritePending = true;
                        await pageAcknowledgement.promise;
                        pageWritePending = false;
                    } else if (request.set?.visitorReach === 'release' && pageWritePending) {
                        // Hold both replies behind Page so the host acknowledges them in request order.
                        await pageAcknowledgement.promise;
                    }
                }
                return response;
            },
            executeAction: (async (id: string, input: unknown) => {
                if (id === WORKFLOW_RUN_GET_ACTION_ID_V1) return get({ finished: true, inputs: { visitorTest }, output: result });
                if (id === DESIGN_ACTION_IDS.settings) return { preferences: {} };
                if (id === DESIGN_ACTION_IDS.mixHandoff) return home.invoke(id, input as Parameters<typeof home.invoke>[1]);
                return home.executeNative(id, input);
            }) as NonNullable<Parameters<typeof mountJourney>[1]['executeAction']>,
        };
        let panel = await mountJourney(runId, hostApi);
        const chooseReach = async (choice: 'page' | 'release') => {
            await panel.click('Change');
            const radios = panel.element.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]');
            await act(async () => radios[choice === 'page' ? 0 : 1]!.click());
        };
        await chooseReach('page');
        expect(pageWritePending).toBe(true);
        await chooseReach('release');
        expect(pageWritePending).toBe(true);
        await act(async () => pageAcknowledgement.resolve());
        await panel.click('Change');
        const [page, release] = panel.element.querySelectorAll('[role="menuitemradio"]');
        expect.soft(page?.getAttribute('aria-checked')).toBe('false');
        expect.soft(release?.getAttribute('aria-checked')).toBe('true');

        await panel.click('Build this');
        expect(home.messageWrites).toHaveLength(1);
        expect(await deliveredFrame(home)).toMatchObject({ reach: 'release' });
        expect.soft(panel.element.querySelector('button[aria-label="Change"]')).toBeNull();
        await act(async () => panel.close());
        panel = await mountJourney(runId, hostApi);
        expect(panel.element.querySelector('button[aria-label="Change"]')).toBeNull();
    });

    async function createApprovedBuildFixture({ visitor, secondResult }: { visitor: boolean; secondResult?: true }) {
        const { home, result, visitorTest, handleDeviceState } = await createVisitorBuildFixture();
        if (secondResult) {
            const second = pinned('second');
            result.variants.push({ index: 1, status: 'completed', results: { variant: { variant: { ...second.ref, revision: second.revision }, frameIds: [frameId] } } });
        }
        const approvals = ['approval-first', 'approval-retry'].map(artifactId => ({
            receipt: { kind: 'approval_request_created', artifactId, actionId: SESSION_MESSAGE_SEND_ACTION_ID_V1 },
            decision: Promise.withResolvers<boolean | 'gone'>(),
        }));
        const deliveries = new Map<number, Promise<unknown>>();
        const handoffs: Parameters<typeof home.invoke>[1][] = [];
        const hostApi: Parameters<typeof mountJourney>[1] = {
            async deviceState(request) { return handleDeviceState(request); },
            async openSideChat() {},
            async readResource(reference) {
                if (typeof reference !== 'object' || !('hostRead' in reference) || reference.hostRead !== 'approval.result') {
                    throw new Error('Unexpected Resource in this journey');
                }
                const attempt = approvals.findIndex(({ receipt }) => receipt.artifactId === reference.input.artifactId
                    && receipt.actionId === reference.input.actionId);
                const approval = approvals[attempt];
                if (!approval) throw new Error('Unexpected Approval in this journey');
                const approved = await approval.decision.promise;
                const approvalResource = (result: unknown) => ({
                    bytes: new TextEncoder().encode(JSON.stringify({ settled: true, result })),
                    contentType: 'application/json', digest: 'sha256:fixture',
                });
                if (approved === 'gone') return approvalResource({ ok: false, errorCode: 'approval_not_found', error: 'approval_not_found' });
                if (!approved) return approvalResource({ ok: false, errorCode: 'approval_rejected', error: 'approval_rejected' });
                let delivery = deliveries.get(attempt);
                if (!delivery) {
                    delivery = home.invoke(DESIGN_ACTION_IDS.mixHandoff, handoffs[attempt]!);
                    deliveries.set(attempt, delivery);
                }
                const sent = SessionInputHandoffResultV1Schema.parse(await delivery);
                if (sent.kind !== 'sendResult') throw new Error('The approved request must reach the Session');
                // The native child settles with the message result, while Mix returns the outer handoff.
                return approvalResource({ ok: true, result: sent.result });
            },
            executeAction: (async (id: string, input: unknown) => {
                if (id === WORKFLOW_RUN_GET_ACTION_ID_V1) return get({ finished: true, inputs: visitor ? { visitorTest } : {}, output: result });
                if (id === DESIGN_ACTION_IDS.settings) return { preferences: {} };
                if (id === 'ui.side_chat.list') return { status: 'ready', sessions: [], nextCursor: null };
                if (id === DESIGN_ACTION_IDS.mixHandoff) {
                    const handoff = input as Parameters<typeof home.invoke>[1];
                    const approval = approvals[handoffs.length];
                    handoffs.push(handoff);
                    if (approval) return { kind: 'approvalPending', phase: 'send', result: approval.receipt };
                    return home.invoke(id, handoff);
                }
                return home.executeNative(id, input);
            }) as NonNullable<Parameters<typeof mountJourney>[1]['executeAction']>,
        };
        return { home, approvals, handoffs, hostApi };
    }

    it('follows the approval of an ordinary build and offers it again only after the answer', async () => {
        const { home, approvals, handoffs, hostApi } = await createApprovedBuildFixture({ visitor: false });
        const panel = await mountJourney(runId, hostApi);
        const build = () => [...panel.element.querySelectorAll('button')].find(button => button.textContent?.trim() === 'Build this')!;

        await panel.click('Build this');
        await act(async () => build().click());
        expect.soft(handoffs).toHaveLength(1);
        expect.soft(build().disabled).toBe(true);
        await act(async () => approvals[0]!.decision.resolve(false));
        expect.soft(panel.element.textContent).toContain('Approval was declined.');
        expect.soft(build().disabled).toBe(false);

        await panel.click('Build this');
        expect(handoffs).toHaveLength(2);
        await act(async () => approvals[1]!.decision.resolve(true));
        expect(home.messageWrites).toHaveLength(1);
        expect(panel.element.textContent).toContain('Sent to your Session.');
        await act(async () => panel.close());
    });

    it.each([
        { entry: 'Explore', disposition: 'waiting' },
        { entry: 'Refine', disposition: 'waiting' },
        { entry: 'visitor', disposition: 'waiting' },
        { entry: 'Details', disposition: 'waiting' },
        { entry: 'Explore', disposition: 'settled' },
        { entry: 'Explore', disposition: 'gone' },
        { entry: 'Explore', disposition: 'storage unavailable' },
    ] as const)('recovers $entry Build with $disposition on this device', async ({ entry, disposition }) => {
        const { home, approvals, handoffs, hostApi } = await createApprovedBuildFixture({ visitor: entry === 'visitor' });
        const host: typeof hostApi = disposition === 'storage unavailable' ? {
            ...hostApi,
            async deviceState(request, options) {
                if (request.key.startsWith('panelMix:')) return { status: 'unavailable', reason: 'storage_unavailable' };
                return hostApi.deviceState!(request, options);
            },
        } : hostApi;
        const card = await mountJourney(runId, host);
        function build(element: HTMLElement) {
            const scope = entry === 'Refine' || entry === 'Details' && element !== card.element ? '.dce-dfoot button' : 'button';
            return [...element.querySelectorAll<HTMLButtonElement>(scope)]
                .find(button => /^Build this(?: #\d+)?$/.test(button.textContent?.trim() ?? ''))!;
        }
        if (entry === 'Refine') await card.click('Refine');
        await act(async () => build(card.element).click());
        expect(handoffs).toHaveLength(1);
        if (entry !== 'Details') await act(async () => card.close());
        if (disposition === 'settled' || disposition === 'gone') {
            await act(async () => approvals[0]!.decision.resolve(disposition === 'gone' ? 'gone' : false));
        }
        const first = pinned('first');
        const page = await mountJourney(runId, host,
            entry === 'Details' ? { artifactId: 'first', frameId, revision: first.revision, panelRunId: runId } : undefined);
        if (entry === 'Refine') await page.click('Refine');
        if (disposition === 'waiting') {
            expect.soft(page.element.textContent).toContain('Waiting for approval before it is sent.');
            await act(async () => build(page.element).click());
            expect.soft(handoffs).toHaveLength(1);
            await act(async () => approvals[0]!.decision.resolve(true));
            expect.soft(home.messageWrites).toHaveLength(1);
        }
        if (disposition === 'settled') expect.soft(page.element.textContent).toContain('Approval was declined.');
        if (disposition === 'gone') expect.soft(handoffs).toHaveLength(1);
        await act(async () => build(page.element).click());
        expect(handoffs).toHaveLength(2);
        await act(async () => approvals[1]!.decision.resolve(true));
        expect(home.messageWrites).toHaveLength(disposition === 'waiting' ? 2 : 1);
    });

    it('builds another result while the first result waits for approval', async () => {
        const { home, approvals, handoffs, hostApi } = await createApprovedBuildFixture({ visitor: false, secondResult: true });
        const panel = await mountJourney(runId, hostApi);
        await panel.click('Build this');
        await act(async () => findVariantTab(panel.element, 2)!.click());
        await panel.click('Build this');
        expect(handoffs).toMatchObject([{ destination: { ref: { artifactId: 'first' } } }, { destination: { ref: { artifactId: 'second' } } }]);
        await act(async () => approvals[1]!.decision.resolve(true));
        expect(home.messageWrites).toHaveLength(1);
        await act(async () => approvals[0]!.decision.resolve(true));
        expect(home.messageWrites).toHaveLength(2);
    });

    it('follows the approval of a Build from the refinement editor', async () => {
        const { home, approvals, handoffs, hostApi } = await createApprovedBuildFixture({ visitor: false });
        const panel = await mountJourney(runId, hostApi);
        await panel.click('Refine');
        const build = () => [...panel.element.querySelectorAll<HTMLButtonElement>('.dce-dfoot button')]
            .find(button => /^Build this(?: #\d+)?$/.test(button.textContent?.trim() ?? ''))!;

        await act(async () => build().click());
        expect.soft(build().disabled).toBe(true);
        await act(async () => build().click());
        expect.soft(handoffs).toHaveLength(1);
        expect(home.messageWrites).toHaveLength(0);
        await act(async () => approvals[0]!.decision.resolve(true));
        expect(home.messageWrites).toHaveLength(1);
        expect(panel.element.textContent).toContain('Sent to your Session.');
        expect(build().disabled).toBe(false);
        await act(async () => panel.close());
    });

    it('can retry a declined visitor build after deduping a press while approval is pending', async () => {
        const { home, approvals, handoffs, hostApi } = await createApprovedBuildFixture({ visitor: true });
        let panel = await mountJourney(runId, hostApi);
        const build = () => [...panel.element.querySelectorAll('button')].find(button => button.textContent?.trim() === 'Build this');
        const change = () => panel.element.querySelector('button[aria-label="Change"]');

        await panel.click('Build this');
        expect(handoffs).toHaveLength(1);
        expect(home.messageWrites).toHaveLength(0);
        await act(async () => build()?.click());
        expect.soft(handoffs).toHaveLength(1);
        await act(async () => approvals[0]!.decision.resolve(false));
        expect.soft(change()).toBeTruthy();

        await panel.click('Build this');
        expect.soft(home.messageWrites).toHaveLength(0);
        expect.soft(change()).toBeTruthy();
        await act(async () => approvals[1]!.decision.resolve(true));
        expect(home.messageWrites).toHaveLength(1);
        expect(await deliveredFrame(home)).toMatchObject({ reach: 'page' });
        expect.soft(change()).toBeNull();
        expect(handoffs[1]).toEqual({ ...handoffs[0], idempotencyKey: expect.any(String) });
        expect(handoffs[1]?.idempotencyKey).not.toBe(handoffs[0]?.idempotencyKey);
        await act(async () => panel.close());
        panel = await mountJourney(runId, hostApi);
        expect(change()).toBeNull();
    });

    it.each(['Explore', 'Mix'] as const)('delivers one approved %s Build after reopening', async entry => {
        const home = await createDesignMixFixture({ targetSession, requireHandoffApproval: 'child' });
        onTestFinished(home.dispose);
        const destination = pinned('destination');
        const variants = [destination, pinned('first')].map((source, index) => ({
            index, status: 'completed', results: { variant: {
                variant: { ...source.ref, revision: source.revision }, frameIds: [frameId],
            } },
        }));
        const values = new Map<string, string>();
        const handleDeviceState = createPluginDeviceState({
            getString: key => values.get(key),
            set: (key, value) => { values.set(key, value); },
            delete: key => { values.delete(key); },
        }, [scoped.serverId, scoped.accountId, DESIGN_PLUGIN_ID], DESIGN_PANEL_CARD_ID);
        const decided = Promise.withResolvers<void>();
        const receipts: Extract<SessionInputHandoffResultV1, { kind: 'approvalPending' }>['result'][] = [];
        let handoffAttempts = 0;
        async function open() {
            const observations: { actionId: string; artifactId: string }[] = [];
            const page = await mountJourney(runId, {
                async deviceState(request) { return handleDeviceState(request); },
                async readResource(reference) {
                    if (typeof reference !== 'object' || !('hostRead' in reference) || reference.hostRead !== 'approval.result') {
                        throw new Error('Expected only the Build approval result');
                    }
                    const { actionId, artifactId } = reference.input;
                    observations.push({ actionId, artifactId });
                    await decided.promise;
                    return { contentType: 'application/json', digest: 'receipt',
                        bytes: new TextEncoder().encode(JSON.stringify(home.readHandoffApproval(artifactId))) };
                },
                async watchResource() { return { dispose() {} }; },
                executeAction: (async (id: string, value: unknown) => {
                    if (id === WORKFLOW_RUN_GET_ACTION_ID_V1) return get({ finished: true, output: { variants } });
                    if (id === DESIGN_ACTION_IDS.settings) return { preferences: {} };
                    if (id === DESIGN_ACTION_IDS.mixHandoff) {
                        handoffAttempts += 1;
                        const result = await home.invoke(id, value as Parameters<typeof home.invoke>[1]);
                        const handoff = SessionInputHandoffResultV1Schema.parse(result);
                        if (handoff.kind === 'approvalPending') receipts.push(handoff.result);
                        return result;
                    }
                    return home.executeNative(id, value);
                }) as NonNullable<Parameters<typeof mountJourney>[1]['executeAction']>,
            });
            return { ...page, observations };
        }

        const original = await open();
        if (entry === 'Mix') {
            await original.click('Select parts');
            await original.pick(['ArrowDown', ' ']);
            await act(async () => findVariantTab(original.element, 2)!.click());
            await original.pick(['ArrowDown', ' ']);
            await original.click('Mix');
        }
        await original.click('Build this');
        expect(original.element.textContent).toContain('Waiting for approval before it is sent.');
        expect(receipts).toHaveLength(1);
        const { artifactId, actionId } = receipts[0]!;
        expect(actionId).toBe(SESSION_MESSAGE_SEND_ACTION_ID_V1);
        expect(home.readHandoffApproval(artifactId)).toMatchObject({ settled: false });
        expect(home.messageWrites).toHaveLength(0);
        await act(async () => original.close());

        const reopened = await open();
        if (entry === 'Mix') await reopened.click('Mix');
        expect.soft(reopened.element.textContent).toContain('Waiting for approval before it is sent.');
        expect.soft(reopened.observations).toContainEqual({ actionId, artifactId });
        const build = [...reopened.element.querySelectorAll('button')].find(button => button.textContent?.trim() === 'Build this');
        expect(build).toBeDefined();
        await act(async () => build!.click());
        expect(handoffAttempts).toBe(1);
        expect(receipts).toHaveLength(1);
        expect(home.messageWrites).toHaveLength(0);

        await act(async () => {
            expect(await home.decideHandoff('approve')).toMatchObject({ ok: true });
            expect(home.messageWrites).toHaveLength(1);
            decided.resolve();
        });
        expect(reopened.element.textContent).toContain('Sent to your Session.');
        expect(handoffAttempts).toBe(1);
        expect(home.sends).toEqual([expect.objectContaining({ session: targetSession,
            input: expect.objectContaining({ text: DESIGN_BUILD_MESSAGE }) })]);
        const sent = await deliveredFrame(home);
        expect(sent.destination).toMatchObject({ ref: destination.ref, revision: destination.revision, frameId });
        const tree = DesignFrameV1Schema.parse(sent.bundle.destination.frame).layerTree;
        const text = Object.values(tree.nodes).flatMap(layer => layer.kind === 'text' ? [layer.text] : []);
        expect(text).toContain(entry === 'Mix' ? 'First selected section' : 'Existing design');
    });

    it('retains the original Panel Mix selection across a Details launch and reopen', async () => {
        const native = await createDesignMixFixture({ targetSession });
        onTestFinished(native.dispose);
        const variants = ['destination', 'first'].map((artifactId, index) => {
            const source = pinned(artifactId);
            return { index, status: 'completed', results: { variant: {
                variant: { ...source.ref, revision: source.revision }, frameIds: [frameId],
            } } };
        });
        const values = new Map<string, import('@happier-dev/plugin-sdk').JsonValue>();
        const openSurface = vi.fn<import('@happier-dev/plugin-sdk/ui').PluginUiHostApi['openSurface']>();
        const hostApi: Partial<import('@happier-dev/plugin-sdk/ui').PluginUiHostApi> = {
            openSurface,
            async deviceState(request) {
                if (request.operation === 'update') {
                    const value = values.get(request.key);
                    const prior = value && typeof value === 'object' && !Array.isArray(value) ? value : request.initial;
                    values.set(request.key, { ...prior, ...request.set });
                }
                return { status: 'ready', value: values.get(request.key) ?? null };
            },
            executeAction: (async (id: string, input: unknown) => {
                if (id === WORKFLOW_RUN_GET_ACTION_ID_V1) return get({ finished: true, output: { variants } });
                if (id === DESIGN_ACTION_IDS.settings) return { preferences: {} };
                return native.executeNative(id, input);
            }) as NonNullable<import('@happier-dev/plugin-sdk/ui').PluginUiHostApi['executeAction']>,
        };
        const card = await mountJourney(runId, hostApi);
        await card.click('Select parts');
        await card.pick(['ArrowDown', ' ']);
        await card.click('Open in Details');
        const launched = openSurface.mock.lastCall?.[1];
        expect(launched).toBeDefined();
        // The Details placement is multiple-instance, so the host admits an open only with an instance key.
        expect(designPlacements.find(placement => placement.id === DESIGN_DETAILS_ID)?.instancePolicy).toBe('multiple');
        expect(openSurface.mock.lastCall?.[2]?.instanceKey).toEqual(expect.stringMatching(/\S/));
        await act(async () => card.close());
        const details = await mountJourney(runId, hostApi, launched);
        await act(async () => details.close());
        const returned = await mountJourney(runId, hostApi);
        expect(findVariantTab(returned.element, 1)?.getAttribute('aria-label')).toContain('1 selected');
        await act(async () => findVariantTab(returned.element, 2)?.click());
        await returned.pick(['ArrowDown', ' ']);
        await returned.click('Mix');
        expect([...returned.element.querySelectorAll('button')].map(button => button.textContent?.trim())).toContain('Back to parts');
        expect(native.sends).toHaveLength(0);
    });

    /** Two finished designs of one Panel, a device that keeps drafts, and the real Mix and Artifact Actions. */
    async function mixedDesigns(beforeApply?: () => Promise<void>) {
        const native = await createDesignMixFixture({ targetSession });
        onTestFinished(native.dispose);
        native.titles.set('destination', 'Pricing');
        native.titles.set('first', 'First');
        const variants = ['destination', 'first'].map((artifactId, index) => {
            const source = pinned(artifactId);
            return { index, status: 'completed', results: { variant: {
                variant: { ...source.ref, revision: source.revision }, frameIds: [frameId],
            } } };
        });
        const values = new Map<string, import('@happier-dev/plugin-sdk').JsonValue>();
        const applied: unknown[] = [];
        const reads: unknown[] = [];
        const run = { readable: true };
        const openSurface = vi.fn<import('@happier-dev/plugin-sdk/ui').PluginUiHostApi['openSurface']>();
        const hostApi: Partial<import('@happier-dev/plugin-sdk/ui').PluginUiHostApi> = {
            openSurface,
            async deviceState(request) {
                if (request.operation === 'update') {
                    const value = values.get(request.key);
                    const prior = value && typeof value === 'object' && !Array.isArray(value) ? value : request.initial;
                    values.set(request.key, { ...prior, ...request.set });
                }
                if (request.operation === 'write') values.set(request.key, request.value);
                return { status: 'ready', value: values.get(request.key) ?? null };
            },
            executeAction: (async (id: string, input: unknown) => {
                if (id === WORKFLOW_RUN_GET_ACTION_ID_V1) {
                    if (!run.readable) throw new PluginError({ code: 'workflow_run_not_found' });
                    return get({ finished: true, output: { variants } });
                }
                if (id === DESIGN_ACTION_IDS.settings) return { preferences: {} };
                if (id === 'discussion.list') return { v: 1, serverId: targetSession.serverId, nextCursor: null, incomplete: false, discussions: [] };
                if (id === DESIGN_ACTION_IDS.mixApply) {
                    await beforeApply?.();
                    applied.push(input);
                    return native.invoke(id, input as Parameters<typeof native.invoke>[1]);
                }
                if (id === DESIGN_ACTION_IDS.mixHandoff) return native.invoke(id, input as Parameters<typeof native.invoke>[1]);
                if (id === 'artifact.get') reads.push(input);
                return native.executeNative(id, input);
            }) as NonNullable<import('@happier-dev/plugin-sdk/ui').PluginUiHostApi['executeAction']>,
        };
        return { native, applied, reads, hostApi, openSurface, run };
    }
    type Journey = Awaited<ReturnType<typeof mountJourney>>;
    const selectedIn = (surface: Journey, index: number) => findVariantTab(surface.element, index)?.getAttribute('aria-label') ?? '';
    const picking = (surface: Journey) => surface.element.querySelector('[aria-label^="Parts of "]') !== null;
    const editorOf = (surface: Journey) => surface.element.querySelector<HTMLElement>('#work');
    /** The person goes to the other pane. */
    const comeBack = () => act(async () => { window.dispatchEvent(new Event('focus')); });

    it.each(['stored', 'empty', 'older', 'pruned original'] as const)('builds the saved Mix after a %s displayed choice write', async choice => {
        const { native, applied, hostApi } = await mixedDesigns();
        const original = pinned('destination');
        const options = { signal: new AbortController().signal };
        if (choice === 'older') {
            native.advance(original.ref.artifactId, work('Earlier refinement', original));
            await designDisplayedRevision(hostApi).write(original.ref, native.revisions.get(original.ref.artifactId)!, options);
        }
        if (choice === 'pruned original') {
            native.advance(original.ref.artifactId, work('Earlier refinement', original));
            await designDisplayedRevision(hostApi).write(original.ref, native.revisions.get(original.ref.artifactId)!, options);
            native.advance(original.ref.artifactId, work('Recovered Work', original));
        }
        let refuseChoice = choice === 'empty' || choice === 'older';
        const host = { ...hostApi, async executeAction(id, input, options) {
            if (choice === 'pruned original' && id === 'artifact.get') {
                const request = input as { artifactId: string; revision?: ArtifactRevisionV1 };
                if (request.artifactId === original.ref.artifactId && request.revision && request.revision.bodyVersion <= original.revision.bodyVersion + 1) {
                    throw new PluginError({ code: 'artifact_revision_unavailable' });
                }
            }
            return hostApi.executeAction!(id, input, options);
        }, async deviceState(request, options) {
            if (refuseChoice && request.operation === 'write' && request.key.startsWith('displayedRevision:')) {
                return { status: 'unavailable', reason: 'storage_unavailable' };
            }
            return hostApi.deviceState!(request, options);
        } } satisfies typeof hostApi;
        const card = await mountJourney(runId, host);
        if (choice === 'pruned original') await act(async () => findVariantTab(card.element, 1)!.click());
        if (choice === 'pruned original') {
            const reopen = [...card.element.querySelectorAll('button')]
                .find(button => /^Open .+ again$/.test(button.textContent?.trim() ?? ''))!;
            expect(reopen).toBeDefined();
            await act(async () => reopen.click());
            expect(card.element.querySelector('.dpc-live .dpc-host')?.shadowRoot?.textContent).toContain('Recovered Work');
        }
        await card.click('Select parts');
        await card.pick(['ArrowDown', ' ']);
        await act(async () => findVariantTab(card.element, 2)!.click());
        await card.pick(['ArrowDown', ' ']);
        await card.click('Mix');
        await card.click('Apply to Pricing');
        const saved = native.revisions.get('destination')!;
        expect(saved.bodyVersion).toBe(choice === 'pruned original' ? 4 : choice === 'older' ? 3 : 2);
        if (choice === 'pruned original') {
            await act(async () => card.close());
            const remounted = await mountJourney(runId, host);
            expect(remounted.element.textContent).not.toContain('As drawn');
            await remounted.click('Build this');
            expect(await deliveredFrame(native)).toMatchObject({ destination: { ref: original.ref, revision: saved } });
            return;
        }

        await act(async () => findVariantTab(card.element, 2)!.click());
        await act(async () => findVariantTab(card.element, 1)!.click());
        expect(card.element.textContent).toContain(`You refined Pricing · version ${saved.bodyVersion}`);
        if (choice !== 'stored') {
            await card.click('Build this');
            expect(native.messageWrites).toHaveLength(0);
            refuseChoice = false;
            await card.click('Retry');
        }
        expect(card.element.textContent).toContain(`You refined Pricing · version ${saved.bodyVersion}`);
        await card.click('Build this');
        expect(applied).toHaveLength(1);
        expect(native.messageWrites).toHaveLength(1);
        expect(await deliveredFrame(native)).toMatchObject({ destination: { ref: original.ref, revision: saved } });
    });

    it.each(['rejected', 'unavailable', 'empty', 'drawn'] as const)('builds the selected revision after a %s device read', async choice => {
        const { native, hostApi } = await mixedDesigns();
        const original = pinned('destination');
        native.advance(original.ref.artifactId, work('Refined pricing', original));
        const refined = native.revisions.get(original.ref.artifactId)!;
        const displayed = designDisplayedRevision(hostApi);
        const options = { signal: new AbortController().signal };
        await displayed.write(original.ref, refined, options, choice === 'drawn' ? 'drawn' : 'refined');
        let readingForBuild = false;
        const card = await mountJourney(runId, { ...hostApi, async deviceState(request) {
            if (readingForBuild && request.operation === 'read' && request.key.startsWith('displayedRevision:')) {
                if (choice === 'rejected') throw new Error('Device read failed.');
                if (choice === 'unavailable') return { status: 'unavailable', reason: 'storage_unavailable' };
                if (choice === 'empty') return { status: 'ready', value: null };
            }
            return hostApi.deviceState!(request, options);
        } });
        const preview = () => card.element.querySelector('.dpc-live .dpc-host')?.shadowRoot?.textContent;
        const blocked = choice === 'rejected' || choice === 'unavailable';
        if (blocked) expect(preview()).toContain('Refined pricing');
        readingForBuild = true;
        await card.click('Build this');
        if (blocked) {
            expect.soft(native.messageWrites).toHaveLength(0);
            expect.soft(preview()).toContain('Refined pricing');
            expect(card.element.querySelector('.dpc-below[role="alert"]')?.textContent).toBeTruthy();
            readingForBuild = false;
            await card.click('Build this');
        }
        if (choice === 'empty') {
            expect(native.messageWrites).toHaveLength(0);
            await card.click('Build this');
        }
        expect(native.messageWrites).toHaveLength(1);
        expect(await deliveredFrame(native)).toMatchObject({
            destination: { ref: original.ref, revision: blocked ? refined : original.revision },
        });
    });

    it.each(['Open in Details', 'Refine', 'Feedback'] as const)('keeps the preview when the choice read fails before %s', async label => {
        const { native, hostApi, openSurface } = await mixedDesigns();
        const original = pinned('destination');
        native.advance(original.ref.artifactId, work('Refined pricing', original));
        const refined = native.revisions.get(original.ref.artifactId)!;
        await designDisplayedRevision(hostApi).write(original.ref, refined, { signal: new AbortController().signal });
        let refuse = false;
        const card = await mountJourney(runId, { ...hostApi,
            async readResource() { throw new Error('No resource read in this journey'); },
            async watchResource() { return { dispose() {} }; },
            async deviceState(request, options) {
                if (refuse && request.operation === 'read' && request.key.startsWith('displayedRevision:')) {
                    return { status: 'unavailable', reason: 'storage_unavailable' };
                }
                return hostApi.deviceState!(request, options);
            },
        }, undefined, createSurfaceContextFixture({ reducedMotion: true }));
        const preview = () => card.element.querySelector('.dpc-live .dpc-host')?.shadowRoot?.textContent;
        expect(preview()).toContain('Refined pricing');
        refuse = true;
        if (label === 'Feedback') await card.click('More');
        await card.click(label);
        expect.soft(preview()).toContain('Refined pricing');
        expect.soft(openSurface).not.toHaveBeenCalled();
        expect.soft(card.element.querySelector('[aria-label="Feedback for the agent"]')).toBeNull();
        expect(card.element.querySelector('.dpc-below[role="alert"]')?.textContent).toBeTruthy();
    });

    it.each(['same choice', 'newer choice'] as const)('settles Build through an activity refresh with the %s', async choice => {
        const { native, hostApi } = await mixedDesigns();
        const original = pinned('destination');
        const displayed = designDisplayedRevision(hostApi);
        const options = { signal: new AbortController().signal };
        const releasePreview = Promise.withResolvers<void>();
        const previewRequested = vi.fn();
        const activity = { active: false };
        let reportActivity!: (surface: SurfaceContext) => void;
        native.advance(original.ref.artifactId, work('Refined pricing', original));
        const refined = native.revisions.get(original.ref.artifactId)!;
        const surface = createSurfaceContextFixture({ accountScope: scoped });
        const card = await mountJourney(runId, {
            ...hostApi,
            async watchContext(listener) {
                reportActivity = listener;
                return { dispose() {} };
            },
            async executeAction(id, value, opts) {
                if (id === 'artifact.get' && ArtifactActionInputSchemasV1['artifact.get'].safeParse(value).data?.revision?.bodyVersion === refined.bodyVersion) {
                    previewRequested();
                    await releasePreview.promise;
                }
                return hostApi.executeAction!(id, value, opts);
            },
        }, undefined, undefined, undefined, activity);
        await displayed.write(original.ref, refined, options);
        await card.click('Build this');
        expect(previewRequested).toHaveBeenCalledOnce();
        expect(native.messageWrites).toHaveLength(0);
        let chosen = refined;
        if (choice === 'newer choice') {
            native.advance(original.ref.artifactId, work('Newest pricing', original));
            chosen = native.revisions.get(original.ref.artifactId)!;
            await displayed.write(original.ref, chosen, options);
        }
        activity.active = true;
        await act(async () => reportActivity(surface));
        await act(async () => releasePreview.resolve());
        const preview = card.element.querySelector('.dpc-live .dpc-host')?.shadowRoot?.textContent;
        expect(preview).toContain(choice === 'same choice' ? 'Refined pricing' : 'Newest pricing');
        expect(native.messageWrites).toHaveLength(0);
        await card.click('Build this');
        expect(native.messageWrites).toHaveLength(1);
        expect(await deliveredFrame(native)).toMatchObject({ destination: { ref: original.ref, revision: chosen } });
    });

    it('keeps both parts of one design when the selection reads overlap', async () => {
        const { hostApi, native } = await mixedDesigns();
        native.rows.get('destination')!.frames[frameId]!.layerTree = importDesignHtml('<main><h1>Title</h1><p>Price</p></main>');
        const release = Promise.withResolvers<void>();
        const firstRead = vi.fn();
        let holdFirst = false;
        const card = await mountJourney(runId, { ...hostApi, async deviceState(request, options) {
            const response = await hostApi.deviceState!(request, options);
            if (holdFirst && request.operation === 'read' && request.key.startsWith('displayedRevision:')) {
                holdFirst = false;
                firstRead();
                await release.promise;
            }
            return response;
        } });
        await card.click('Select parts');
        holdFirst = true;
        await card.pick(['ArrowDown', ' ']);
        expect(firstRead).toHaveBeenCalledOnce();
        await card.pick(['ArrowDown', ' ']);
        await act(async () => release.resolve());
        expect(selectedIn(card, 1)).toContain('2 selected');
    });

    it('starts an open improvement setup from the choice saved after opening', async () => {
        const { native, hostApi } = await mixedDesigns();
        const address = pinned('destination');
        const starts: ReturnType<typeof WorkflowRunStartRequestV1Schema.parse>[] = [];
        const execute = async (id: string, value: JsonValue, options = { signal: new AbortController().signal }) => {
            if (id === 'action.options.resolve') return { options: [{ value: 'agent:happier.agent.codex/codex', label: 'Codex' }] };
            if (id === WORKFLOW_RUN_START_ACTION_ID_V1) {
                starts.push(WorkflowRunStartRequestV1Schema.parse(value));
                return { kind: 'started' };
            }
            if (id === DESIGN_ACTION_IDS.panelStart) return designPanelStartAction.run(value, {
                accountScope: scoped, plugin: { id: DESIGN_PLUGIN_ID, version: '0.0.0' }, signal: options.signal,
                sessionTargetsV1: { targets: [targetSession] }, services: { actions: { execute } },
            } as unknown as PluginAccountActionContext);
            if (id === WORKFLOW_RUN_GET_ACTION_ID_V1) {
                const loaded = await hostApi.executeAction!(id, value, options) as ReturnType<typeof get>;
                return { ...loaded, acceptedContext: { ...loaded.acceptedContext, inputs: {
                    brief: 'Explain pricing', engines: [{ agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } }],
                } } };
            }
            return hostApi.executeAction!(id, value, options);
        };
        const card = await mountJourney(runId, { ...hostApi, executeAction: execute as NonNullable<typeof hostApi.executeAction> });
        await card.click('More');
        const keepImproving = [...card.element.querySelectorAll<HTMLButtonElement>('[role=menuitem]')]
            .find(item => item.textContent?.startsWith('Keep improving'))!;
        await act(async () => keepImproving.click());
        const submit = card.element.querySelector<HTMLButtonElement>('.dce-improve button[type=submit]')!;
        expect(submit.disabled).toBe(false);
        native.advance(address.ref.artifactId, work('Refined pricing', address));
        const refined = native.revisions.get(address.ref.artifactId)!;
        await designDisplayedRevision(hostApi).write(address.ref, refined, { signal: new AbortController().signal });
        await act(async () => submit.click());
        expect(starts).toMatchObject([{ inputs: { improve: { ref: address.ref, revision: refined } } }]);
    });

    it('opens the first variant card in the same frame, dark mode and 390px viewport as Details', async () => {
        const { native, hostApi, openSurface } = await mixedDesigns();
        const saved = native.rows.get('destination')!;
        saved.viewports = [{ id: 'phone', name: 'Phone', width: 390, height: 844 }];
        saved.frames[frameId]!.viewportId = 'phone';
        saved.frames[frameId]!.modeId = 'dark';
        saved.themeModes = [
            { id: 'light', name: 'Light', kind: 'light', tokens: { '--sc-preview': '#fff' } },
            { id: 'dark', name: 'Dark', kind: 'dark', tokens: { '--sc-preview': '#123' } },
        ];
        const card = await mountJourney(runId, hostApi);
        const stage = card.element.querySelector<HTMLElement>('.dpc-live .dpc-stage');
        const preview = stage?.querySelector('.dpc-host')?.shadowRoot?.querySelector<HTMLElement>('[data-sc-frame]');
        await card.click('Open in Details');
        const details = await mountJourney(runId, hostApi, openSurface.mock.lastCall?.[1]);
        const opened = details.element.querySelector(`[data-dce-placement^="${frameId}:"]`)
            ?.shadowRoot?.querySelector<HTMLElement>('[data-sc-frame]');
        expect(opened?.style.getPropertyValue('--sc-preview')).toBe('#123');
        expect(stage?.style.width).toBe('390px');
        expect(preview?.textContent).toBe(opened?.textContent);
        expect(preview?.style.getPropertyValue('--sc-preview')).toBe('#123');
    });

    it.each(['first pick', 'second pick', 'second pick before the selection is read again'] as const)('sends the Mix to the first-picked design when the %s resolves first', async firstToResolve => {
        const { native, applied, hostApi } = await mixedDesigns();
        const release = Promise.withResolvers<void>();
        let holdFirst = false;
        let held = false;
        const card = await mountJourney(runId, { ...hostApi, async deviceState(request, options) {
            if (holdFirst && request.operation === 'read' && request.key.startsWith('displayedRevision:') && request.key.includes('destination')) {
                held = true;
                await release.promise;
            }
            return hostApi.deviceState!(request, options);
        } });
        await card.click('Select parts');
        holdFirst = firstToResolve !== 'first pick';
        await card.pick(['ArrowDown', ' ']);
        expect(held).toBe(holdFirst);
        await act(async () => findVariantTab(card.element, 2)!.click());
        await card.pick(['ArrowDown', ' ']);
        expect(selectedIn(card, 2)).toContain('1 selected');
        holdFirst = false;
        if (firstToResolve === 'second pick before the selection is read again') await comeBack();
        await act(async () => release.resolve());
        expect(selectedIn(card, 1)).toContain('1 selected');
        await card.click('Mix');
        expect.soft([...card.element.querySelectorAll('button')].map(button => button.textContent?.trim())).toContain('Apply to Pricing');
        if (!card.element.textContent?.includes('Apply to Pricing')) return;
        await card.click('Apply to Pricing');
        expect(applied).toHaveLength(1);
        expect(native.revisions.get('destination')?.bodyVersion).toBe(2);
        expect(native.revisions.get('first')?.bodyVersion).toBe(1);
    });

    it.each(['return read', 'first pick', 'remove and pick again'] as const)(
        'keeps the Mix pick order when the return overlaps selection: %s', async order => {
            const { native, applied, hostApi } = await mixedDesigns();
            const releasePick = Promise.withResolvers<void>();
            const releaseReturn = Promise.withResolvers<void>();
            onTestFinished(() => { releasePick.resolve(); releaseReturn.resolve(); });
            let holdPick = false;
            let holdReturn = false;
            const card = await mountJourney(runId, { ...hostApi, async deviceState(request, options) {
                if (holdPick && request.operation === 'read' && request.key.startsWith('displayedRevision:') && request.key.includes('destination')) {
                    holdPick = false;
                    await releasePick.promise;
                }
                const value = await hostApi.deviceState!(request, options);
                if (holdReturn && request.operation === 'read' && request.key.startsWith('panelMix:')) {
                    holdReturn = false;
                    await releaseReturn.promise;
                }
                return value;
            } });

            await card.click('Select parts');
            holdPick = true;
            await card.pick(['ArrowDown', ' ']);
            expect(holdPick).toBe(false);
            await act(async () => findVariantTab(card.element, 2)!.click());
            await card.pick(['ArrowDown', ' ']);
            expect(selectedIn(card, 2)).toContain('1 selected');

            holdReturn = true;
            await comeBack();
            expect(holdReturn).toBe(false);
            if (order === 'return read') await act(async () => releaseReturn.resolve());
            await act(async () => releasePick.resolve());
            await act(async () => releaseReturn.resolve());
            expect(selectedIn(card, 1)).toContain('1 selected');

            const preview = await mountJourney(runId, hostApi);
            await preview.click('Mix');
            expect([...preview.element.querySelectorAll('button')].map(button => button.textContent?.trim())).toContain('Apply to Pricing');

            if (order === 'remove and pick again') {
                await preview.click('Back to parts');
                await act(async () => findVariantTab(preview.element, 1)!.click());
                await preview.pick(['ArrowDown', ' ']);
                expect(selectedIn(preview, 1)).not.toContain('selected');
                await preview.pick([' ']);
                expect(selectedIn(preview, 1)).toContain('1 selected');
                await preview.click('Mix');
            }
            const destination = order === 'remove and pick again' ? 'first' : 'destination';
            const other = destination === 'first' ? 'destination' : 'first';
            const label = destination === 'first' ? 'First' : 'Pricing';
            const shown = preview.element.querySelector('.dpc-live .dpc-host')?.shadowRoot?.textContent;
            expect(shown).toBeTruthy();
            await preview.click(`Apply to ${label}`);
            expect(applied).toHaveLength(1);
            const saved = native.revisions.get(destination)!;
            expect(saved.bodyVersion).toBe(2);
            expect(native.revisions.get(other)?.bodyVersion).toBe(1);
            expect(preview.element.querySelector('.dpc-live .dpc-host')?.shadowRoot?.textContent).toBe(shown);

            await preview.click('Build this');
            expect(native.sends).toHaveLength(1);
            expect(await deliveredFrame(native)).toMatchObject({
                destination: { ref: pinned(destination).ref, revision: saved },
                bundle: { destination: { frame: { layerTree: native.rows.get(destination)!.frames[frameId]!.layerTree } } },
            });
        },
    );


    it('draws the Mix at the viewer width and sends it without saving that width', async () => {
        const { native, hostApi } = await mixedDesigns();
        const original = native.rows.get('destination')!;
        delete original.breakpoints;
        delete original.frames[frameId]!.viewportId;
        original.viewports = [];
        original.frames[frameId]!.modeId = 'dark';
        original.themeModes = [
            { id: 'light', name: 'Light', kind: 'light', tokens: { '--sc-mix': '#fff' } },
            { id: 'dark', name: 'Dark', kind: 'dark', tokens: { '--sc-mix': '#123' } },
        ];
        const page = await mountJourney(runId, {
            ...hostApi,
            executeAction: ((id, input, options) => id === DESIGN_ACTION_IDS.settings
                ? Promise.resolve({ preferences: { breakpoints: [511] } })
                : hostApi.executeAction!(id, input, options)) as typeof hostApi.executeAction,
        });
        await page.click('Select parts');
        await page.pick(['ArrowDown', ' ']);
        await act(async () => findVariantTab(page.element, 2)!.click());
        await page.pick(['ArrowDown', ' ']);
        await page.click('Mix');
        const preview = page.element.querySelector<HTMLElement>('.dpc-live .dpc-stage');
        expect(preview?.style.width).toBe('511px');
        const drawing = preview?.querySelector('.dpc-host')?.shadowRoot;
        expect(drawing?.querySelector<HTMLElement>('[data-sc-frame]')?.style.getPropertyValue('--sc-mix')).toBe('#123');
        await page.click('Build this');
        expect((await deliveredFrame(native)).bundle.destination.viewports).toEqual([
            { id: 'bp-511', width: 511, height: 844 },
        ]);
        await page.click('Apply to Pricing');
        expect(native.revisions.get('destination')?.bodyVersion).toBe(2);
        expect(native.rows.get('destination')?.breakpoints).toBeUndefined();
        expect(native.rows.get('destination')?.viewports).toEqual([]);
    });

    it('offers to follow the remaining design after a saved Mix and an interrupted watch', async () => {
        const { native, applied, hostApi } = await mixedDesigns();
        native.titles.set('second', 'Second');
        const variants = ['destination', 'first', 'second'].map((artifactId, index) => {
            const source = pinned(artifactId);
            return { index, status: 'completed', results: { variant: {
                variant: { ...source.ref, revision: source.revision }, frameIds: [frameId],
            } } };
        });
        const readInvocations = (count: number) => WorkflowInvocationListResultV1Schema.parse({ invocations: [], parentRevision: 1,
            invocationDetails: variants.slice(0, count).map(({ index, results }) => ({
                index: { id: `variant-${index}`, runId, sequence: String(index + 1), parentRecordId: null,
                    memberOrdinal: String(index), attempt: '0', contentRevision: '1', lifecycle: 'completed', createdAt: at, updatedAt: at },
                parentRevision: 1,
                progress: { kind: 'happier.workflow-progress.v1', blockKind: 'step', attempt: '0', logicalInvocationRecordId: `variant-${index}`,
                    invocationPath: { blockId: 'variant', scope: [{ kind: 'iteration', blockId: 'variants', index }] }, result: results.variant },
            })),
        });
        let availableVariants = 2;
        const terminal = Promise.withResolvers<unknown>();
        const waits: AbortSignal[] = [];
        let watch: Parameters<import('@happier-dev/plugin-sdk/ui').PluginUiHostApi['watchResource']>[1] | undefined;
        const card = await mountJourney(runId, {
            ...hostApi,
            async readResource() { return { bytes: new TextEncoder().encode(JSON.stringify(readInvocations(availableVariants))) }; },
            async watchResource(reference, listener) {
                if (typeof reference !== 'string' && 'hostRead' in reference && reference.hostRead === 'workflow.run.invocations.list') watch = listener;
                return { subscriptionId: 'panel-run', dispose() {} };
            },
            executeAction: (async (id: string, value: unknown, options?: { signal?: AbortSignal }) => {
                if (id === WORKFLOW_RUN_GET_ACTION_ID_V1) return get({ inputs: { engines: [{}, {}, {}] } });
                if (id === 'workflow.run.wait') {
                    waits.push(options!.signal!);
                    return terminal.promise;
                }
                return hostApi.executeAction!(id, value as import('@happier-dev/plugin-sdk').JsonValue, options);
            }) as NonNullable<import('@happier-dev/plugin-sdk/ui').PluginUiHostApi['executeAction']>,
        });
        expect(watch).toBeDefined();
        await card.click('Select parts');
        await card.pick(['ArrowDown', ' ']);
        await act(async () => findVariantTab(card.element, 2)?.click());
        await card.pick(['ArrowDown', ' ']);
        await card.click('Mix');
        await card.click('Apply to Pricing');
        expect(applied).toHaveLength(1);
        expect(native.revisions.get('destination')?.bodyVersion).toBe(2);

        await act(async () => watch!({ version: 1, subscriptionId: 'panel-run', kind: 'complete', diagnostics: [] }));
        expect(waits[0]?.aborted).toBe(true);
        availableVariants = 3;
        await card.click('Load again');
        expect(waits.filter(signal => !signal.aborted)).toHaveLength(1);
        expect(findVariantTab(card.element, 3)?.getAttribute('aria-label')).toBe('Second #3');
        await act(async () => findVariantTab(card.element, 1)?.click());
        expect(card.element.textContent).toContain('You refined Pricing · version 2');
        await act(async () => terminal.resolve({ observation: 'terminal', matchedCondition: 'terminal', run: run(true), result: { variants } }));
        expect(findVariantTab(card.element, 3)?.getAttribute('aria-label')).toBe('Second #3');
        expect(card.element.textContent).toContain('You refined Pricing · version 2');
        expect(native.revisions.get('destination')?.bodyVersion).toBe(2);
    });

    it.each(['first read', 'invalidation read'] as const)('can reload a held panel when the %s fails', async failure => {
        const { hostApi } = await mixedDesigns();
        const source = pinned('destination');
        const page = WorkflowInvocationListResultV1Schema.parse({ invocations: [], parentRevision: 1, invocationDetails: [{
            index: { id: 'variant-0', runId, sequence: '1', parentRecordId: null, memberOrdinal: '0',
                attempt: '0', contentRevision: '1', lifecycle: 'completed', createdAt: at, updatedAt: at },
            parentRevision: 1,
            progress: { kind: 'happier.workflow-progress.v1', blockKind: 'step', attempt: '0', logicalInvocationRecordId: 'variant-0',
                invocationPath: { blockId: 'variant', scope: [{ kind: 'iteration', blockId: 'variants', index: 0 }] },
                result: { variant: { ...source.ref, revision: source.revision }, frameIds: [frameId] } },
        }] });
        let refused = failure === 'first read';
        let watch: Parameters<import('@happier-dev/plugin-sdk/ui').PluginUiHostApi['watchResource']>[1] | undefined;
        const waits: { runId: unknown; signal: AbortSignal }[] = [];
        const starts: unknown[] = [];
        const card = await mountJourney(runId, {
            ...hostApi,
            async readResource() {
                if (refused) throw new Error('The active progress read was lost.');
                return { bytes: new TextEncoder().encode(JSON.stringify(page)) };
            },
            async watchResource(reference, listener) {
                if (typeof reference !== 'string' && 'hostRead' in reference && reference.hostRead === 'workflow.run.invocations.list') watch = listener;
                return { subscriptionId: 'panel-run', dispose() {} };
            },
            executeAction: (async (id: string, value: unknown, options?: { signal?: AbortSignal }) => {
                if (id === WORKFLOW_RUN_GET_ACTION_ID_V1) return get({ inputs: { engines: [{}, {}] } });
                if (id === 'workflow.run.wait') {
                    waits.push({ runId: (value as { runId: string }).runId, signal: options!.signal! });
                    return new Promise<unknown>(() => {});
                }
                if (id === DESIGN_ACTION_IDS.panelStart || id === WORKFLOW_RUN_START_ACTION_ID_V1) starts.push(value);
                return hostApi.executeAction!(id, value as import('@happier-dev/plugin-sdk').JsonValue, options);
            }) as NonNullable<import('@happier-dev/plugin-sdk/ui').PluginUiHostApi['executeAction']>,
        });
        expect(watch).toBeDefined();
        if (failure === 'invalidation read') {
            expect(findVariantTab(card.element, 1)?.getAttribute('aria-label')).toBe('Pricing #1');
            refused = true;
            await act(async () => watch!({ version: 1, subscriptionId: 'panel-run', kind: 'invalidated', digest: 'sha256:' + 'a'.repeat(64) }));
        }
        expect.soft(card.element.textContent).toContain('The active progress read was lost.');
        expect.soft(waits[0]?.signal.aborted).toBe(true);
        refused = false;
        await card.click('Load again');
        expect(waits.map(wait => wait.runId)).toEqual([runId, runId]);
        expect(waits[1]?.signal.aborted).toBe(false);
        expect(findVariantTab(card.element, 1)?.getAttribute('aria-label')).toBe('Pricing #1');
        expect(starts).toEqual([]);
    });

    it('selects parts for one Mix in the card and in its pinned Details, and applies both', async () => {
        const { native, applied, reads, hostApi, openSurface } = await mixedDesigns();
        const card = await mountJourney(runId, hostApi);
        await card.click('Select parts');
        await act(async () => findVariantTab(card.element, 2)?.click());
        await card.pick(['ArrowDown', ' ']);
        await card.click('Open in Details');
        const details = await mountJourney(runId, hostApi, openSurface.mock.lastCall![1]);
        // Details shows its own design, with the part already selected in the card.
        expect(picking(details)).toBe(true);
        expect(findVariantTab(details.element, 2)?.getAttribute('aria-selected')).toBe('true');
        expect(selectedIn(details, 2)).toContain('1 selected');

        await act(async () => findVariantTab(details.element, 1)?.click());
        await details.pick(['ArrowDown', ' ']);
        await comeBack();
        expect(selectedIn(card, 1)).toContain('1 selected');
        expect(selectedIn(card, 2)).toContain('1 selected');

        await details.click('Mix');
        await details.click('Apply to First');
        expect(applied).toHaveLength(1);
        expect(applied[0]).toMatchObject({
            destination: { ref: pinned('first').ref },
            variants: [{ ref: pinned('destination').ref, selections: [{ nodeId: 'card' }] }],
        });
        expect(native.revisions.get('first')?.bodyVersion).toBe(2);
        await comeBack();
        expect(picking(card)).toBe(false);
        expect(selectedIn(card, 1) + selectedIn(card, 2)).not.toContain('selected');
        // Leaving the applied Mix shows the design it was applied to, in its new version.
        await details.click('Back to parts');
        expect(details.element.querySelector('.dpc')).toBeNull();
        expect(editorOf(details)?.hasAttribute('inert')).toBe(false);
        expect(details.element.querySelector('[aria-label="Design canvas"]')).not.toBeNull();
        expect(reads.at(-1)).toEqual({ artifactId: 'first', revision: native.revisions.get('first') });
    });

    it.each(['add', 'replace', 'cancel', 'remove incompatible'] as const)(
        'retires an old Mix preview or refusal after the other pane changes its draft (%s)', async change => {
        const { native, applied, hostApi, openSurface } = await mixedDesigns();
        const original = native.rows.get('destination')!;
        original.frames[frameId]!.layerTree = importDesignHtml('<header>A plan</header><main>More of the plan</main>');
        if (change === 'remove incompatible') native.rows.get('first')!.frames[frameId]!.stylesheet = '.section { color: red; }';
        const card = await mountJourney(runId, hostApi);
        await card.click('Select parts');
        await card.pick(['ArrowDown', ' ']);
        await act(async () => findVariantTab(card.element, 2)?.click());
        await card.pick(['ArrowDown', ' ']);
        await card.click('Open in Details');
        const details = await mountJourney(runId, hostApi, openSurface.mock.lastCall![1]);
        await card.click('Mix');
        expect(card.element.textContent).toContain(change === 'remove incompatible' ? 'stylesheet' : 'Back to parts');

        if (change === 'remove incompatible') await details.pick(['ArrowDown', ' ']);
        else if (change === 'add') {
            await act(async () => findVariantTab(details.element, 1)?.click());
            await details.pick(['ArrowDown', 'ArrowRight', ' ']);
        } else {
            await details.click('Cancel');
            if (change === 'replace') {
                await details.click('Select parts');
                await details.pick(['ArrowDown', ' ']);
            }
        }
        await comeBack();
        expect(card.element.textContent).not.toContain('Back to parts');
        expect(card.element.querySelector('[role="alert"]')).toBeNull();
        expect(picking(card)).toBe(change !== 'cancel');
        expect(applied).toEqual([]);

        const reopened = await mountJourney(runId, hostApi);
        const expected = change === 'add' ? [2, 1] : change === 'replace' ? [0, 1] : change === 'remove incompatible' ? [1, 0] : [0, 0];
        for (const [index, count] of expected.entries()) {
            if (count) expect(selectedIn(reopened, index + 1)).toContain(`${count} selected`);
            else expect(selectedIn(reopened, index + 1)).not.toContain('selected');
        }
        if (change === 'add') {
            await card.click('Mix');
            await card.click('Apply to Pricing');
            expect(applied).toHaveLength(1);
            expect(native.revisions.get('destination')?.bodyVersion).toBe(2);
            expect(card.element.querySelector('.dpc-live .dpc-host')?.shadowRoot?.textContent).toContain('First selected section');
        }
    });

    it('only offers Keep improving for an openable result', async () => {
        const panel = await fixture(async () => get({ finished: true, output: summary }));
        const openMenu = async () => {
            await act(async () => panel.button('More')?.click());
            return [...panel.element.querySelectorAll<HTMLButtonElement>('[role=menuitem]')]
                .find(item => item.textContent?.startsWith('Keep improving'));
        };
        for (const index of [3, 4]) {
            await act(async () => panel.tab(index).click());
            expect.soft(await openMenu()).toBeUndefined();
            await act(async () => document.body.dispatchEvent(new Event('pointerdown', { bubbles: true })));
        }
        await act(async () => panel.tab(2).click());
        const improve = await openMenu();
        expect(improve).toBeDefined();
        await act(async () => improve!.click());
        expect(panel.element.querySelector('.dce-improve')?.textContent).toContain('Pricing comparison');
    });

    it('keeps the chosen variant visible when a dismissed Mix finishes applying', async () => {
        const finishApply = Promise.withResolvers<void>();
        const { native, applied, hostApi } = await mixedDesigns(() => finishApply.promise);
        const card = await mountJourney(runId, hostApi);
        await card.click('Select parts');
        await card.pick(['ArrowDown', ' ']);
        await act(async () => findVariantTab(card.element, 2)!.click());
        await card.pick(['ArrowDown', ' ']);
        await card.click('Mix');
        await card.click('Apply to Pricing');
        expect(applied).toEqual([]);

        const chosen = () => findVariantTab(card.element, 2)?.getAttribute('aria-selected');
        await act(async () => findVariantTab(card.element, 2)!.click());
        expect(chosen()).toBe('true');
        await act(async () => finishApply.resolve());

        expect(native.revisions.get('destination')?.bodyVersion).toBe(2);
        expect(chosen()).toBe('true');
        expect(card.element.textContent).not.toContain('Back to parts');
        await act(async () => findVariantTab(card.element, 1)!.click());
        expect(card.element.textContent).toContain('You refined Pricing · version 2');
    });

    it('keeps new picks made in Details while the card applies an earlier Mix', async () => {
        const finishApply = Promise.withResolvers<void>();
        const { native, applied, hostApi, openSurface } = await mixedDesigns(() => finishApply.promise);
        native.rows.get('destination')!.frames[frameId]!.layerTree = importDesignHtml('<header>A plan</header><main>More of the plan</main>');
        const card = await mountJourney(runId, hostApi);
        await card.click('Select parts');
        await card.pick(['ArrowDown', ' ']);
        await act(async () => findVariantTab(card.element, 2)?.click());
        await card.pick(['ArrowDown', ' ']);
        await card.click('Open in Details');
        const details = await mountJourney(runId, hostApi, openSurface.mock.lastCall![1]);
        await card.click('Mix');
        await card.click('Apply to Pricing');
        expect(applied).toEqual([]);

        await act(async () => findVariantTab(details.element, 1)?.click());
        await details.pick(['ArrowDown', 'ArrowRight', ' ']);
        expect(selectedIn(details, 1)).toContain('2 selected');
        await act(async () => finishApply.resolve());
        expect(applied).toHaveLength(1);
        expect(native.revisions.get('destination')?.bodyVersion).toBe(2);
        expect(card.element.textContent).toContain('Applied');
        expect(card.element.querySelector('.dpc-live .dpc-host')?.shadowRoot?.textContent).toContain('First selected section');
        await card.click('Back to parts');
        const reopened = await mountJourney(runId, hostApi);
        expect(picking(reopened)).toBe(true);
        expect(selectedIn(reopened, 1)).toContain('2 selected');
        expect(selectedIn(reopened, 2)).toContain('1 selected');
    });

    it.each(['pane', 'phone'] as const)('starts and cancels selecting parts from Details on a %s and keeps the design open', async place => {
        const { hostApi, openSurface } = await mixedDesigns();
        const width = window.innerWidth;
        onTestFinished(() => { window.innerWidth = width; });
        const card = await mountJourney(runId, hostApi);
        await card.click('Open in Details');
        if (place === 'phone') window.innerWidth = 390;
        const details = await mountJourney(runId, hostApi, openSurface.mock.lastCall![1]);
        const drawn = details.element.querySelector('[aria-label="Design canvas"]');
        expect(drawn).not.toBeNull();
        expect(details.element.querySelector('.dce-touch') !== null).toBe(place === 'phone');
        // With no Mix open, Details is the editor it always was.
        expect(picking(details)).toBe(false);
        if (place === 'phone') await details.click('More');
        await details.click('Select parts');
        expect(picking(details)).toBe(true);
        expect(editorOf(details)?.hasAttribute('inert')).toBe(true);
        await details.pick(['ArrowDown', ' ']);
        await comeBack();
        expect(picking(card)).toBe(true);
        expect(selectedIn(card, 1)).toContain('1 selected');

        // Closing Details clears nothing; opened again it goes on from there.
        await act(async () => details.close());
        await comeBack();
        expect(selectedIn(card, 1)).toContain('1 selected');
        const reopened = await mountJourney(runId, hostApi, openSurface.mock.lastCall![1]);
        expect(selectedIn(reopened, 1)).toContain('1 selected');
        await reopened.click('Cancel');
        expect(picking(reopened)).toBe(false);
        expect(reopened.element.querySelector('[aria-label="Design canvas"]')).not.toBeNull();
        await comeBack();
        expect(picking(card)).toBe(false);
        expect(selectedIn(card, 1)).not.toContain('selected');
    });

    it('keeps refused Mix selections available to retry on return', async () => {
        const { hostApi, openSurface } = await mixedDesigns();
        let storageUnavailable = false;
        const host = {
            ...hostApi,
            async deviceState(request, options) {
                if (storageUnavailable && request.operation !== 'read') {
                    return { status: 'unavailable', reason: 'storage_unavailable' } as const;
                }
                return hostApi.deviceState!(request, options);
            },
        } satisfies typeof hostApi;
        const picks = (surface: Journey) => surface.element.querySelectorAll('.dpc-pick:not(.at)');
        const card = await mountJourney(runId, host);
        await card.click('Select parts');

        storageUnavailable = true;
        await card.pick(['ArrowDown', ' ']);
        await comeBack();
        expect(picking(card)).toBe(true);
        expect(picks(card)).toHaveLength(1);
        const cardRetry = card.element.querySelector<HTMLButtonElement>('[role="alert"] button');
        expect(cardRetry?.disabled).toBe(false);

        storageUnavailable = false;
        await act(async () => cardRetry!.click());
        await card.click('Open in Details');
        const details = await mountJourney(runId, host, openSurface.mock.lastCall![1]);
        expect(picks(details)).toHaveLength(1);

        storageUnavailable = true;
        await details.click('Cancel');
        await comeBack();
        expect(picking(details)).toBe(true);
        expect(picks(details)).toHaveLength(1);
        const detailsRetry = details.element.querySelector<HTMLButtonElement>('[role="alert"] button');
        expect(detailsRetry?.disabled).toBe(false);

        storageUnavailable = false;
        await act(async () => detailsRetry!.click());
        expect(picking(details)).toBe(false);
        await comeBack();
        expect(picking(card)).toBe(false);
        expect(picks(card)).toHaveLength(0);
    });

    it.each(['add', 'remove', 'undo on card'] as const)('reconciles a refused part edit (%s) with a later Details choice', async edit => {
        const { native, hostApi, openSurface } = await mixedDesigns();
        native.rows.get('destination')!.frames[frameId]!.layerTree = importDesignHtml('<header>A plan</header><main>More of the plan</main>');
        let refuseNextPick = false;
        const host = {
            ...hostApi,
            async deviceState(request, options) {
                if (refuseNextPick && request.operation === 'update' && request.set.parts) {
                    refuseNextPick = false;
                    return { status: 'unavailable', reason: 'storage_unavailable' } as const;
                }
                return hostApi.deviceState!(request, options);
            },
        } satisfies typeof hostApi;
        const card = await mountJourney(runId, host);
        await card.click('Select parts');
        await card.pick(['ArrowDown', ' ']);
        await card.pick(['ArrowRight']);
        if (edit === 'remove') await card.pick([' ']);
        await card.click('Open in Details');
        const details = await mountJourney(runId, host, openSurface.mock.lastCall![1]);

        refuseNextPick = true;
        await card.pick([' ']);
        await act(async () => findVariantTab(details.element, 2)!.click());
        await details.pick(['ArrowDown', ' ']);
        expect(selectedIn(details, 2)).toContain('1 selected');
        await comeBack();
        const retry = card.element.querySelector<HTMLButtonElement>('[role="alert"] button');
        expect(retry?.textContent?.trim()).toBe('Retry');
        if (edit === 'undo on card') await card.pick([' ']);
        else await act(async () => retry!.click());

        const expected = edit === 'add' ? '2 selected' : '1 selected';
        expect(selectedIn(card, 1)).toContain(expected);
        expect(selectedIn(card, 2)).toContain('1 selected');
        await comeBack();
        const reopened = await mountJourney(runId, host, openSurface.mock.lastCall![1]);
        for (const surface of [details, reopened]) {
            expect(selectedIn(surface, 1)).toContain(expected);
            expect(selectedIn(surface, 2)).toContain('1 selected');
        }
    });

    it.each(['Apply', 'Explore'] as const)('clears the used choices after %s while the last selection write is pending', async use => {
        const { native, hostApi } = await mixedDesigns();
        const pending = Promise.withResolvers<void>();
        let delayNextPick = false;
        const snapshot: ComposerSnapshotV1 = {
            revision: 1, text: '', ref: { kind: 'session', sessionId: targetSession.sessionId },
            references: [], attachments: [], layout: 'wrap',
            capabilities: { text: true, references: true, attachments: true, submit: true },
            state: { focused: false, editable: true, submittable: true, submitting: false, running: false },
        };
        const applyComposer = vi.fn<NonNullable<typeof hostApi.applyComposer>>(async () => ({ status: 'applied', revision: 2 }));
        const host = {
            ...hostApi,
            async deviceState(request, options) {
                if (delayNextPick && request.operation === 'update' && request.set.parts) {
                    delayNextPick = false;
                    await pending.promise;
                }
                return hostApi.deviceState!(request, options);
            },
            applyComposer,
            readComposer: async () => ({ status: 'ready', snapshot }),
            focusComposer: async () => ({ status: 'focused' }),
        } satisfies typeof hostApi;
        const card = await mountJourney(runId, host);
        await card.click('Select parts');
        await card.pick(['ArrowDown', ' ']);
        await act(async () => findVariantTab(card.element, 2)!.click());
        delayNextPick = true;
        await card.pick(['ArrowDown', ' ']);
        if (use === 'Apply') {
            await card.click('Mix');
            await card.click('Apply to Pricing');
            expect(native.revisions.get('destination')?.bodyVersion).toBe(2);
        } else {
            await card.click('Explore again');
            const change = applyComposer.mock.lastCall?.[1].operations.find(operation => operation.kind === 'attachment.add');
            expect(change?.value).toMatchObject({ value: { parts: [{ ref: pinned('destination').ref }, { ref: pinned('first').ref }] } });
        }
        await act(async () => pending.resolve());
        const reopened = await mountJourney(runId, host);
        for (const surface of [card, reopened]) {
            expect(selectedIn(surface, 1) + selectedIn(surface, 2)).not.toContain('selected');
        }
        expect(picking(reopened)).toBe(false);
    });

    it.each([
        ['Explore', false], ['Explore', true], ['Apply', false], ['Apply', true],
    ] as const)('recovers a failed %s cleanup read (later Details picks: %s)', async (use, laterPicks) => {
        let refuseRead = false;
        const { hostApi, native, openSurface } = await mixedDesigns(async () => { refuseRead = true; });
        native.rows.get('destination')!.frames[frameId]!.layerTree = importDesignHtml('<header>A plan</header><main>More of the plan</main>');
        native.rows.get('first')!.frames[frameId]!.layerTree = importDesignHtml('<section>First alternate part</section><aside>Second alternate part</aside>');
        let refusePick = false;
        const snapshot: ComposerSnapshotV1 = {
            revision: 1, text: '', ref: { kind: 'session', sessionId: targetSession.sessionId },
            references: [], attachments: [], layout: 'wrap',
            capabilities: { text: true, references: true, attachments: true, submit: true },
            state: { focused: false, editable: true, submittable: true, submitting: false, running: false },
        };
        const host = {
            ...hostApi,
            async deviceState(request, options) {
                if (request.key.startsWith('panelMix:')) {
                    if (refuseRead && request.operation === 'read') {
                        refuseRead = false;
                        return { status: 'unavailable', reason: 'storage_unavailable' } as const;
                    }
                    if (refusePick && request.operation === 'update' && request.set.parts) {
                        refusePick = false;
                        return { status: 'unavailable', reason: 'storage_unavailable' } as const;
                    }
                }
                return hostApi.deviceState!(request, options);
            },
            async applyComposer() { refuseRead = true; return { status: 'applied', revision: 2 } as const; },
            readComposer: async () => ({ status: 'ready', snapshot } as const),
            focusComposer: async () => ({ status: 'focused' } as const),
        } satisfies typeof hostApi;
        const card = await mountJourney(runId, host);
        await card.click('Select parts');
        await card.pick(['ArrowDown', ' ']);
        await card.click('Open in Details');
        const details = await mountJourney(runId, host, openSurface.mock.lastCall![1]);
        await act(async () => findVariantTab(card.element, 2)!.click());
        refusePick = true;
        await card.pick(['ArrowDown', ' ']);
        if (use === 'Apply') {
            await card.click('Mix');
            await card.click('Apply to Pricing');
            expect(native.revisions.get('destination')?.bodyVersion).toBe(2);
        } else await card.click('Explore again');
        if (laterPicks) {
            await act(async () => findVariantTab(details.element, 2)!.click());
            await details.pick(['ArrowDown', 'ArrowRight', ' ']);
            expect(selectedIn(details, 2)).toContain('1 selected');
        }
        const retry = card.element.querySelector<HTMLButtonElement>('[role="alert"] button');
        expect(retry).not.toBeNull();
        await act(async () => retry!.click());
        const reopened = await mountJourney(runId, host);
        expect(picking(reopened)).toBe(laterPicks);
        if (laterPicks) {
            expect(selectedIn(reopened, 1)).toContain('1 selected');
            expect(selectedIn(reopened, 2)).toContain('1 selected');
        } else {
            expect(selectedIn(reopened, 1) + selectedIn(reopened, 2)).not.toContain('selected');
        }
    });

    it.each(['Cancel', 'Explore cleanup', 'return read', 'unavailable edit read'] as const)(
        'keeps new Details picks on an ordinary card edit after a failed %s', async refusal => {
            const { native, hostApi, openSurface } = await mixedDesigns();
            const destination = importDesignHtml('<header>A plan</header><main>More of the plan</main>');
            const alternate = importDesignHtml('<section>First alternate part</section><aside>Second alternate part</aside>');
            native.rows.get('destination')!.frames[frameId]!.layerTree = destination;
            native.rows.get('first')!.frames[frameId]!.layerTree = alternate;
            let refuseClear = false;
            let refuseRead = false;
            const snapshot: ComposerSnapshotV1 = {
                revision: 1, text: '', ref: { kind: 'session', sessionId: targetSession.sessionId },
                references: [], attachments: [], layout: 'wrap',
                capabilities: { text: true, references: true, attachments: true, submit: true },
                state: { focused: false, editable: true, submittable: true, submitting: false, running: false },
            };
            const applyComposer = vi.fn<NonNullable<typeof hostApi.applyComposer>>(async () => ({ status: 'applied', revision: 2 }));
            const host = {
                ...hostApi,
                async deviceState(request, options) {
                    if (request.key.startsWith('panelMix:') && (
                        (refuseRead && request.operation === 'read') ||
                        (refuseClear && request.operation === 'update' && request.set.selecting === false)
                    )) return { status: 'unavailable', reason: 'storage_unavailable' } as const;
                    return hostApi.deviceState!(request, options);
                },
                applyComposer,
                readComposer: async () => ({ status: 'ready', snapshot }),
                focusComposer: async () => ({ status: 'focused' }),
            } satisfies typeof hostApi;
            const card = await mountJourney(runId, host);
            await card.click('Select parts');
            await card.pick(['ArrowDown', ' ', 'ArrowRight', ' ']);
            expect(selectedIn(card, 1)).toContain('2 selected');
            await card.click('Open in Details');
            const details = await mountJourney(runId, host, openSurface.mock.lastCall![1]);

            if (refusal === 'Cancel' || refusal === 'Explore cleanup') {
                refuseClear = true;
                await card.click(refusal === 'Cancel' ? 'Cancel' : 'Explore again');
                expect(card.element.querySelector('[role="alert"] button')).not.toBeNull();
                refuseClear = false;
            }
            await act(async () => findVariantTab(details.element, 2)!.click());
            await details.pick(['ArrowDown', ' ']);
            expect(selectedIn(details, 2)).toContain('1 selected');
            await act(async () => details.close());

            refuseRead = refusal === 'return read' || refusal === 'unavailable edit read';
            await comeBack();
            refuseRead = refusal === 'unavailable edit read';
            await act(async () => findVariantTab(card.element, 2)!.click());
            await card.pick(['ArrowDown', 'ArrowRight', ' ']);
            if (refuseRead) {
                refuseRead = false;
                const saved = await mountJourney(runId, host);
                expect(selectedIn(saved, 2)).toContain('1 selected');
                const retry = card.element.querySelector<HTMLButtonElement>('[role="alert"] button');
                expect(retry?.disabled).toBe(false);
                await act(async () => retry!.click());
            }

            const reopened = await mountJourney(runId, host);
            await reopened.click('Explore again');
            const operation = applyComposer.mock.lastCall?.[1].operations[0];
            const value = DesignExploreAttachmentValueSchema.parse(operation?.kind === 'attachment.add' ? operation.value.value : undefined);
            expect(designExploreDispatchContext(value).keep).toEqual([
                { ...pinned('destination'), nodeIds: destination.roots },
                { ...pinned('first'), nodeIds: alternate.roots },
            ]);
        },
    );

    it('keeps new Details picks when retrying a refused cancellation on the card', async () => {
        const { native, hostApi, openSurface } = await mixedDesigns();
        native.rows.get('destination')!.frames[frameId]!.layerTree = importDesignHtml('<header>A plan</header><main>More of the plan</main>');
        let refuseCleanup = true;
        const host = {
            ...hostApi,
            async deviceState(request, options) {
                if (refuseCleanup && request.operation === 'update' && request.set.selecting === false) {
                    return { status: 'unavailable', reason: 'storage_unavailable' } as const;
                }
                return hostApi.deviceState!(request, options);
            },
        } satisfies typeof hostApi;
        const card = await mountJourney(runId, host);
        await card.click('Select parts');
        await card.pick(['ArrowDown', ' ']);
        await card.click('Open in Details');
        const details = await mountJourney(runId, host, openSurface.mock.lastCall![1]);
        await card.click('Cancel');
        const retryCleanup = card.element.querySelector<HTMLButtonElement>('[role="alert"] button');
        expect(retryCleanup).not.toBeNull();
        await details.pick(['ArrowDown', 'ArrowRight', ' ']);
        expect(selectedIn(details, 1)).toContain('2 selected');
        refuseCleanup = false;
        await act(async () => retryCleanup!.click());
        expect(selectedIn(card, 1)).toContain('2 selected');
        const reopened = await mountJourney(runId, host);
        expect(selectedIn(reopened, 1)).toContain('2 selected');
    });

    it('keeps new Details picks when Cancel follows refused cleanup after Apply', async () => {
        const { native, hostApi, openSurface } = await mixedDesigns();
        native.rows.get('destination')!.frames[frameId]!.layerTree = importDesignHtml('<header>A plan</header><main>More of the plan</main>');
        native.rows.get('first')!.frames[frameId]!.layerTree = importDesignHtml('<section>First alternate part</section><aside>Second alternate part</aside>');
        let refuseCleanup = true;
        const host = {
            ...hostApi,
            async deviceState(request, options) {
                if (refuseCleanup && request.operation === 'update' && request.set.selecting === false) {
                    return { status: 'unavailable', reason: 'storage_unavailable' } as const;
                }
                return hostApi.deviceState!(request, options);
            },
        } satisfies typeof hostApi;
        const card = await mountJourney(runId, host);
        await card.click('Select parts');
        await card.pick(['ArrowDown', ' ']);
        await act(async () => findVariantTab(card.element, 2)?.click());
        await card.pick(['ArrowDown', ' ']);
        await card.click('Open in Details');
        const details = await mountJourney(runId, host, openSurface.mock.lastCall![1]);

        await card.click('Mix');
        await card.click('Apply to Pricing');
        expect(native.revisions.get('destination')?.bodyVersion).toBe(2);
        expect(card.element.querySelector('[role="alert"] button')).not.toBeNull();
        await card.click('Back to parts');

        await act(async () => findVariantTab(details.element, 2)?.click());
        await details.pick(['ArrowDown', 'ArrowRight', ' ']);
        expect(selectedIn(details, 2)).toContain('2 selected');
        refuseCleanup = false;
        await card.click('Cancel');
        expect(selectedIn(card, 2)).toContain('2 selected');
        const reopened = await mountJourney(runId, host);
        expect(selectedIn(reopened, 1)).toContain('1 selected');
        expect(selectedIn(reopened, 2)).toContain('2 selected');
    });

    it.each(['pending', 'ready', 'unavailable'] as const)(
        'keeps the Details pick when removing a displayed part after a %s return read', async returned => {
            const { native, hostApi, openSurface } = await mixedDesigns();
            const destination = importDesignHtml('<header>A plan</header><main>More of the plan</main>');
            native.rows.get('destination')!.frames[frameId]!.layerTree = destination;
            const source = native.rows.get('first')!.frames[frameId]!.layerTree;
            const captured = Promise.withResolvers<void>();
            const release = Promise.withResolvers<void>();
            let returning = false;
            const snapshot: ComposerSnapshotV1 = {
                revision: 1, text: '', ref: { kind: 'session', sessionId: targetSession.sessionId },
                references: [], attachments: [], layout: 'wrap',
                capabilities: { text: true, references: true, attachments: true, submit: true },
                state: { focused: false, editable: true, submittable: true, submitting: false, running: false },
            };
            const applyComposer = vi.fn<NonNullable<typeof hostApi.applyComposer>>(async () => ({ status: 'applied', revision: 2 }));
            const host = {
                ...hostApi,
                async deviceState(request, options) {
                    const result = await hostApi.deviceState!(request, options);
                    if (returning && request.operation === 'read' && request.key.startsWith('panelMix:')) {
                        returning = false;
                        if (returned === 'unavailable') return { status: 'unavailable', reason: 'storage_unavailable' } as const;
                        if (returned === 'pending') {
                            captured.resolve();
                            await release.promise;
                        }
                    }
                    return result;
                },
                applyComposer,
                readComposer: async () => ({ status: 'ready', snapshot }),
                focusComposer: async () => ({ status: 'focused' }),
            } satisfies typeof hostApi;
            const card = await mountJourney(runId, host);
            await card.click('Select parts');
            await card.pick(['ArrowDown', ' ', 'ArrowRight', ' ']);
            expect(selectedIn(card, 1)).toContain('2 selected');
            await card.click('Open in Details');
            const details = await mountJourney(runId, host, openSurface.mock.lastCall![1]);
            await act(async () => findVariantTab(details.element, 2)!.click());
            await details.pick(['ArrowDown', ' ']);
            expect(selectedIn(details, 2)).toContain('1 selected');
            await act(async () => details.close());

            returning = true;
            await comeBack();
            if (returned === 'pending') await captured.promise;
            await card.pick(['ArrowLeft', 'ArrowRight', ' ']);
            expect(selectedIn(card, 1)).toContain('1 selected');
            await act(async () => release.resolve());

            const reopened = await mountJourney(runId, host);
            await reopened.click('Explore again');
            const operation = applyComposer.mock.lastCall?.[1].operations[0];
            const value = DesignExploreAttachmentValueSchema.parse(operation?.kind === 'attachment.add' ? operation.value.value : undefined);
            expect(designExploreDispatchContext(value).keep).toEqual([
                { ...pinned('destination'), nodeIds: [destination.roots[0]] },
                { ...pinned('first'), nodeIds: [source.roots[0]] },
            ]);
        },
    );

    it.each(['Cancel', 'Cancel and select again', 'keep selecting'] as const)(
        'reopens only the picks still intended when I %s during a part version read', async action => {
            const { hostApi } = await mixedDesigns();
            const captured = Promise.withResolvers<void>();
            const release = Promise.withResolvers<void>();
            let delayRead = false;
            const host = {
                ...hostApi,
                async deviceState(request, options) {
                    const result = await hostApi.deviceState!(request, options);
                    if (delayRead && request.operation === 'read' && request.key.startsWith('displayedRevision:')) {
                        delayRead = false;
                        captured.resolve();
                        await release.promise;
                    }
                    return result;
                },
            } satisfies typeof hostApi;
            const card = await mountJourney(runId, host);
            await card.click('Select parts');
            await card.pick(['ArrowDown']);
            delayRead = true;
            await card.pick([' ']);
            await captured.promise;
            if (action !== 'keep selecting') await card.click('Cancel');
            if (action !== 'Cancel') {
                await act(async () => findVariantTab(card.element, 2)!.click());
                if (action === 'Cancel and select again') await card.click('Select parts');
                await card.pick(['ArrowDown', ' ']);
                expect(selectedIn(card, 2)).toContain('1 selected');
            }
            await act(async () => release.resolve());
            await act(async () => card.close());

            const reopened = await mountJourney(runId, host);
            expect(picking(reopened)).toBe(action !== 'Cancel');
            expect(selectedIn(reopened, 1).includes('1 selected')).toBe(action === 'keep selecting');
            expect(selectedIn(reopened, 2).includes('1 selected')).toBe(action !== 'Cancel');
        },
    );

    it('does not reopen parts when an earlier return read finishes after Cancel', async () => {
        const { hostApi, openSurface } = await mixedDesigns();
        const release = Promise.withResolvers<void>();
        const captured = Promise.withResolvers<void>();
        let delayRead = false;
        const host = {
            ...hostApi,
            async deviceState(request, options) {
                const result = await hostApi.deviceState!(request, options);
                if (delayRead && request.operation === 'read' && request.key.startsWith('panelMix:')) {
                    delayRead = false;
                    captured.resolve();
                    await release.promise;
                }
                return result;
            },
        } satisfies typeof hostApi;
        const card = await mountJourney(runId, host);
        await card.click('Select parts');
        await card.pick(['ArrowDown', ' ']);
        await card.click('Open in Details');
        const details = await mountJourney(runId, host, openSurface.mock.lastCall![1]);
        delayRead = true;
        await comeBack();
        await captured.promise;
        await details.click('Cancel');
        await comeBack();
        expect(picking(card)).toBe(false);
        await act(async () => release.resolve());
        expect(picking(card)).toBe(false);
        expect(picking(await mountJourney(runId, host))).toBe(false);
    });

    it('follows a Mix the card opens and cancels while Details stands beside it', async () => {
        const { hostApi, openSurface } = await mixedDesigns();
        const card = await mountJourney(runId, hostApi);
        await card.click('Open in Details');
        const details = await mountJourney(runId, hostApi, openSurface.mock.lastCall![1]);
        await card.click('Select parts');
        await comeBack();
        expect(picking(details)).toBe(true);
        await card.click('Cancel');
        await comeBack();
        expect(picking(details)).toBe(false);
        expect(details.element.querySelector('[aria-label="Design canvas"]')).not.toBeNull();
    });

    it('starts picking on the improvement round pinned in Details even after choosing another on the card', async () => {
        const { native, hostApi, openSurface } = await mixedDesigns();
        const { ref, revision } = pinned('destination');
        native.advance(ref.artifactId, work('The later round'));
        const latest = native.revisions.get(ref.artifactId)!;
        const id = 'saved-improvement';
        const invocations = WorkflowInvocationListResultV1Schema.parse({
            invocations: [], parentRevision: 1, invocationDetails: [{
                index: { id, runId, sequence: '1', parentRecordId: null, memberOrdinal: '0', attempt: '0',
                    contentRevision: '1', lifecycle: 'completed', createdAt: at, updatedAt: at },
                parentRevision: 1,
                progress: { kind: 'happier.workflow-progress.v1', blockKind: 'step', attempt: '0', logicalInvocationRecordId: id,
                    invocationPath: { blockId: DESIGN_PANEL_KEEP_BEST_ID,
                        scope: [{ kind: 'iteration', blockId: DESIGN_PANEL_IMPROVE_LOOP_ID, index: 0 }] },
                    result: designPanelImproveEvaluationProjection.parse({
                        decision: 'done', better: true, reason: 'More precise', basis: 'rendered', notes: [], best: { revision: latest },
                    }),
                },
            }],
        });
        const host: typeof hostApi = {
            ...hostApi,
            async readResource() { return { bytes: new TextEncoder().encode(JSON.stringify(invocations)) }; },
            executeAction: (async (actionId: string, value: unknown) => actionId === WORKFLOW_RUN_GET_ACTION_ID_V1
                ? get({ finished: true, inputs: { improve: { ref, revision, frameId, rounds: 1 } } })
                : hostApi.executeAction!(actionId, value as import('@happier-dev/plugin-sdk').JsonValue)) as NonNullable<typeof hostApi.executeAction>,
        };
        const card = await mountJourney(runId, host);
        const tabs = (surface: Journey) => [...surface.element.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
        await card.click('Open in Details');
        expect(openSurface.mock.lastCall?.[1]).toMatchObject({ revision, round: { runId, round: 0 } });
        const details = await mountJourney(runId, host, openSurface.mock.lastCall![1]);
        await act(async () => tabs(card)[1]!.click());
        expect(tabs(card)[1]?.getAttribute('aria-selected')).toBe('true');
        await details.click('Select parts');
        expect(tabs(details)[0]?.getAttribute('aria-selected')).toBe('true');
        expect(details.element.querySelector('.dpc-live .dpc-host')?.shadowRoot?.textContent).toContain('Existing design');

        await details.pick(['ArrowDown', ' ']);
        await act(async () => tabs(details)[1]!.click());
        expect(tabs(details)[1]?.getAttribute('aria-selected')).toBe('true');
        expect(details.element.querySelector('.dpc-live .dpc-host')?.shadowRoot?.textContent).toContain('The later round');
        await details.pick(['ArrowDown', ' ']);
        const signal = new AbortController().signal;
        const draft = await designPanelMixDraft(host, targetSession.sessionId, runId, { signal }).read();
        expect(draft?.parts.map(part => part.source.revision)).toEqual([revision, latest]);
        await details.click('Cancel');
        expect(editorOf(details)?.hasAttribute('inert')).toBe(false);
        expect(details.element.querySelector('[aria-label="Design canvas"]')).not.toBeNull();
    });

    it('keeps the design in Details usable when the Panel run cannot be read for selecting parts', async () => {
        const { hostApi, openSurface, run } = await mixedDesigns();
        const card = await mountJourney(runId, hostApi);
        await card.click('Select parts');
        await card.click('Open in Details');
        await act(async () => card.close());
        run.readable = false;
        const details = await mountJourney(runId, hostApi, openSurface.mock.lastCall![1]);
        expect(details.element.querySelector('.dpc')).toBeNull();
        expect(editorOf(details)?.hasAttribute('inert')).toBe(false);
        expect(details.element.querySelector('#status')?.textContent).toBeTruthy();
        await comeBack();
        expect(details.element.querySelector('.dpc')).toBeNull();
        run.readable = true;
        await details.click('Select parts');
        expect(picking(details)).toBe(true);
    });

    it.each(['unavailable', 'conflict'] as const)('shows the %s composer refusal from Change parts and restores the accepted selection on retry', async cause => {
        const previous = { runId: 'c0dd63be-eb6b-47b6-9c75-4f1439f529ac', round: 1 };
        const address = pinned('destination');
        const { nodeId, name, designName } = { nodeId: 'headline', name: 'Header', designName: 'Earlier design' };
        const selection = { intent: 'explore', previous: { ...previous, recoveryRunId: runId }, mode: 'styles', parts: [{ ...address, nodeId, name, designName }] };
        const note = 'Keep the comparison';
        const inputs = { previous, mode: selection.mode, note, engines: [{}],
            request: { brief: 'Explore the header', references: [{ ...address, nodeIds: [nodeId] }],
                partLines: [{ name, designName, text: 'Keep Header' }], content: [] } };
        const snapshot: ComposerSnapshotV1 = {
            revision: 1, text: cause === 'conflict' ? 'My newer draft' : '',
            ref: { kind: 'session', sessionId: targetSession.sessionId }, references: [], attachments: [], layout: 'wrap',
            capabilities: { text: true, references: true, attachments: true, submit: true },
            state: { focused: false, editable: true, submittable: true, submitting: false, running: false },
        };
        let refusing: boolean = true;
        const openSideChat = vi.fn(async () => {});
        const applyComposer = vi.fn<import('@happier-dev/plugin-sdk/ui').PluginUiHostApi['applyComposer']>()
            .mockImplementation(async () => refusing ? { status: 'conflict', currentRevision: 2 } : { status: 'applied', revision: 2 });
        const executeAction = vi.fn<import('@happier-dev/plugin-sdk/ui').PluginUiHostApi['executeAction']>(async id => {
            if (id !== WORKFLOW_RUN_GET_ACTION_ID_V1) throw new Error(id);
            if (cause === 'unavailable') {
                const loaded = get({ finished: true, inputs });
                return { ...loaded, run: { ...loaded.run, state: 'failed', errorCode: 'workflow_input_too_large' } };
            }
            return get({ finished: true, inputs, output: { variants: [{ index: 0, status: 'failed', reason: 'workflow_input_too_large' }] } });
        });
        const card = await mountJourney(runId, {
            executeAction, openSideChat, applyComposer,
            readComposer: async () => refusing && cause === 'unavailable'
                ? { status: 'unavailable', reason: 'notFound' } : { status: 'ready', snapshot },
            focusComposer: async () => ({ status: 'focused' }),
        });
        await card.click('Change parts');
        const alerts = () => [...card.element.querySelectorAll('[role=alert]')].map(alert => alert.textContent);
        const reason = cause === 'unavailable' ? 'Open the Session composer to explore again.' : 'The composer changed. Try adding these parts again.';
        expect(alerts().some(text => text?.includes(reason))).toBe(true);
        if (cause === 'unavailable') {
            expect(applyComposer).not.toHaveBeenCalled();
            await card.click('Open Session');
            expect(openSideChat).toHaveBeenCalledExactlyOnceWith({ kind: 'existing', ...targetSession, record: null }, expect.anything());
        }
        refusing = false;
        await card.click('Change parts');
        const transaction = ComposerTransactionV1Schema.parse(applyComposer.mock.lastCall?.[1]);
        expect(transaction.expectedRevision).toBe(snapshot.revision);
        expect(transaction.operations).toEqual([
            expect.objectContaining({ kind: 'attachment.add', value: expect.objectContaining({ value: selection }) }),
            ...(snapshot.text ? [] : [{ kind: 'text.set', text: note }]),
        ]);
        expect(alerts().some(text => text?.includes(reason))).toBe(false);
        expect(executeAction.mock.calls.map(([id]) => id)).toEqual([WORKFLOW_RUN_GET_ACTION_ID_V1]);
    });

    it('draws the fresh Explore assignment after shortening a refused brief', async () => {
        const seed = createPricingHeroResult();
        const part = pinned('destination');
        const target = { ref: part.ref, revision: part.revision,
            frames: [{ frameId: part.frameId, frameRevision: part.frameRevision }] };
        const brief = 'Explain the plans';
        const oversizedNote = 'Rejected wording ' + '"'.repeat(70_000);
        const runs = new Map<string, Record<string, unknown>>();
        const first = globalThis.crypto.randomUUID();
        const rejected = globalThis.crypto.randomUUID();
        const oversized = globalThis.crypto.randomUUID();
        const retried = globalThis.crypto.randomUUID();
        function getRun(requested: string) {
            const loaded = get({ finished: true, inputs: runs.get(requested) });
            return requested === oversized
                ? { ...loaded, run: { ...loaded.run, id: requested, state: 'failed', errorCode: 'workflow_input_too_large' } }
                : { ...loaded, run: { ...loaded.run, id: requested } };
        }
        const context = {
            plugin: { id: DESIGN_PLUGIN_ID, version: '0.0.0' }, signal: new AbortController().signal,
            sessionTargetsV1: { targets: [targetSession] },
            services: { actions: { async execute(id: string, value: { runId: string; inputs: Record<string, unknown> }) {
                if (id === WORKFLOW_RUN_GET_ACTION_ID_V1) return getRun(value.runId);
                if (id === 'session.board.get') return { layout: null };
                expect(id).toBe(WORKFLOW_RUN_START_ACTION_ID_V1);
                runs.set(value.runId, value.inputs);
                return { kind: 'started' };
            } } },
        } as unknown as PluginAccountActionContext;
        const start = (input: Record<string, unknown>) => designPanelStartAction.run({ sessionId: targetSession.sessionId, ...input }, context);
        const variants = DESIGN_PANEL_WORKFLOW.definition.blocks.find(block => block.id === 'variants');
        const draft = variants?.kind === 'loop' ? variants.body.find(block => block.id === 'draft') : undefined;
        if (draft?.kind !== 'step') throw new Error('Missing drawing step');
        const task = (id: string) => materializeWorkflowStepInput({
            document: { text: draft.document.text, references: draft.document.references ?? [], attachments: draft.document.attachments ?? [] },
            references: draft.input,
            runtime: {
                inputs: runs.get(id) as Parameters<typeof materializeWorkflowStepInput>[0]['runtime']['inputs'],
                item: { index: 0, position: 1, count: 1, value: null },
                resolveResult: async () => ({ work: JSON.parse(JSON.stringify(seed)) }),
                resolveWorkspace: async () => { throw new Error('Drawing unexpectedly opened a workspace'); },
            },
        });
        await start({ runId: first, brief, mode: 'approaches', target, engines: ['agent:happier.agent.codex/codex'] });
        await start({ runId: rejected, previous: { runId: first, round: 1 }, note: '' });
        const rejectedTask = await task(rejected);
        const previous = { runId: rejected, round: 2 };
        await start({ runId: oversized, previous, note: oversizedNote });
        await expect(task(oversized)).rejects.toMatchObject({ code: 'workflow_input_too_large' });

        const snapshot: ComposerSnapshotV1 = {
            revision: 1, text: '', ref: { kind: 'session', sessionId: targetSession.sessionId },
            references: [], attachments: [], layout: 'wrap',
            capabilities: { text: true, references: true, attachments: true, submit: true },
            state: { focused: false, editable: true, submittable: true, submitting: false, running: false },
        };
        let operations: ReturnType<typeof ComposerTransactionV1Schema.parse>['operations'] = [];
        const mounted = await mountJourney(oversized, {
            executeAction: async id => {
                expect(id).toBe(WORKFLOW_RUN_GET_ACTION_ID_V1);
                return getRun(oversized);
            },
            readComposer: async () => ({ status: 'ready', snapshot }),
            applyComposer: async (_ref, transaction) => {
                operations = ComposerTransactionV1Schema.parse(transaction).operations;
                return { status: 'applied', revision: 2 };
            },
            focusComposer: async () => ({ status: 'focused' }),
        });
        await mounted.click('Edit Brief');
        const add = operations.find(op => op.kind === 'attachment.add');
        const badge = designExploreDispatchContext(DesignExploreAttachmentValueSchema.parse(add?.value.value));
        expect(operations).toContainEqual({ kind: 'text.set', text: `${brief}\n\n${oversizedNote}` });
        await start({ runId: retried, previous: badge.previous, mode: badge.mode, note: brief });
        const recoveredTask = await task(retried);
        expect(recoveredTask.text).not.toContain('Rejected wording');
        expect(runs.get(retried)).toMatchObject({ previous, previousBoardItemId: rejected, request: { brief } });
        expect(recoveredTask.text).not.toBe(rejectedTask.text);
        expect(runs.get(oversized)?.request).toHaveProperty('directions', expect.any(Array));
        expect(runs.get(retried)?.request).toHaveProperty('directions', (runs.get(oversized)?.request as { directions: string[] }).directions);
    });

    it('resends a Change parts recovery with the failed round’s accepted overrides', async () => {
        const previous = { runId: globalThis.crypto.randomUUID(), round: 1 };
        const pinnedPart = pinned('destination');
        const engine = (name: string) => ({ agentTarget: { kind: 'agent', identity: { pluginId: `happier.agent.${name}`, localId: name } } });
        const engines = [engine('claude'), engine('claude')];
        const target = { ref: pinnedPart.ref, revision: pinnedPart.revision,
            frames: [{ frameId: pinnedPart.frameId, frameRevision: pinnedPart.frameRevision }] };
        const system = { ref: { serverId: targetSession.serverId, artifactId: 'paper-84' }, revision: pinnedPart.revision };
        const failed = { previous, previousBoardItemId: previous.runId, target, system, mode: 'styles', note: '', engines, judgeSelection: [],
            request: { brief: 'Explain the changed prices', references: [{ ...pinnedPart, nodeIds: ['headline'] }],
                partLines: [{ name: 'Header', designName: 'Earlier design', text: 'Keep Header' }], content: [] } };
        const original = { target, system: { ...system, ref: { ...system.ref, artifactId: 'paper-42' } }, mode: 'approaches',
            engines: Array.from({ length: 3 }, () => engine('codex')), judgeSelection: [],
            request: { brief: 'Explain the plans' }, publication: { runId: previous.runId } };
        const snapshot: ComposerSnapshotV1 = {
            revision: 1, text: '', ref: { kind: 'session', sessionId: targetSession.sessionId },
            references: [], attachments: [], layout: 'wrap',
            capabilities: { text: true, references: true, attachments: true, submit: true },
            state: { focused: false, editable: true, submittable: true, submitting: false, running: false },
        };
        let badge: unknown;
        const mounted = await mountJourney(runId, {
            executeAction: async id => {
                if (id !== WORKFLOW_RUN_GET_ACTION_ID_V1) throw new Error(id);
                const loaded = get({ finished: true, sessionId: targetSession.sessionId, inputs: failed });
                return { ...loaded, run: { ...loaded.run, state: 'failed', errorCode: 'workflow_input_too_large' } };
            },
            readComposer: async () => ({ status: 'ready', snapshot }),
            applyComposer: async (_ref, input) => {
                const add = ComposerTransactionV1Schema.parse(input).operations.find(op => op.kind === 'attachment.add');
                badge = add?.value.value;
                return { status: 'applied', revision: 2 };
            },
            focusComposer: async () => ({ status: 'focused' }),
        });
        await mounted.click('Change parts');
        const restored = DesignExploreAttachmentValueSchema.parse(badge);
        expect(restored.parts).toHaveLength(1);
        const edited = { ...restored, parts: [] };
        let accepted: unknown;
        const context = {
            plugin: { id: DESIGN_PLUGIN_ID, version: '0.0.0' }, signal: new AbortController().signal,
            sessionTargetsV1: { targets: [targetSession] }, accountScope: scoped,
            services: { actions: { async execute(id: string, value: { runId?: string; inputs?: unknown }) {
                if (id === 'artifact.get') return pinnedDesignSystemResponse(value, system);
                if (id === WORKFLOW_RUN_GET_ACTION_ID_V1) {
                    const loaded = get({ finished: true, sessionId: targetSession.sessionId, inputs: value.runId === runId ? failed : original });
                    return { ...loaded, run: { ...loaded.run, id: value.runId } };
                }
                if (id === 'session.board.get') return { layout: null };
                expect(id).toBe(WORKFLOW_RUN_START_ACTION_ID_V1);
                accepted = value.inputs;
                return { kind: 'started' };
            } } },
        } as unknown as PluginAccountActionContext;
        await designPanelStartAction.run({ sessionId: targetSession.sessionId, previous: edited.previous, mode: edited.mode, note: '' }, context);
        expect(accepted).toMatchObject({ previous, previousBoardItemId: previous.runId, system, engines,
            mode: 'styles', request: { brief: 'Explain the changed prices', references: [] } });
    });

    it('opens the brief in the composer when an oversized draw has no parts to change', async () => {
        const part = pinned('destination');
        const target = { ref: part.ref, revision: part.revision,
            frames: [{ frameId: part.frameId, frameRevision: part.frameRevision }] };
        const failed = { target, mode: 'styles', judgeSelection: [],
            engines: ['agent:happier.agent.codex/codex'], request: { brief: '"'.repeat(65_000), references: [], partLines: [] } };
        let snapshot: ComposerSnapshotV1 = {
            revision: 1, text: 'Keep it short', ref: { kind: 'session', sessionId: targetSession.sessionId },
            references: [], attachments: [], layout: 'wrap',
            capabilities: { text: true, references: true, attachments: true, submit: true },
            state: { focused: false, editable: true, submittable: true, submitting: false, running: false },
        };
        let operations: ReturnType<typeof ComposerTransactionV1Schema.parse>['operations'] = [];
        const loaded = get({ finished: true, inputs: failed });
        const mounted = await mountJourney(runId, {
            executeAction: async id => {
                if (id !== WORKFLOW_RUN_GET_ACTION_ID_V1) throw new Error(id);
                return { ...loaded, run: { ...loaded.run, state: 'failed', errorCode: 'workflow_input_too_large' } };
            },
            readComposer: async () => ({ status: 'ready', snapshot }),
            applyComposer: async (_ref, transaction) => {
                operations = ComposerTransactionV1Schema.parse(transaction).operations;
                return { status: 'applied', revision: 2 };
            },
            focusComposer: async () => ({ status: 'focused' }),
        });
        expect(mounted.element.textContent).not.toContain('Change parts');
        await mounted.click('Edit Brief');
        expect.soft(operations).toEqual([]);
        expect.soft(mounted.element.textContent).toContain('Your message already has text.');
        snapshot = { ...snapshot, revision: 2, text: '' };
        await mounted.click('Edit Brief');
        const add = operations.find(op => op.kind === 'attachment.add');
        const resolved = DesignExploreAttachmentValueSchema.parse(add?.value.value);
        expect(operations).toContainEqual({ kind: 'text.set', text: failed.request.brief });
        let accepted: unknown;
        const context = {
            plugin: { id: DESIGN_PLUGIN_ID, version: '0.0.0' }, signal: new AbortController().signal,
            sessionTargetsV1: { targets: [targetSession] },
            services: { actions: { async execute(id: string, value: { inputs?: unknown }) {
                if (id === WORKFLOW_RUN_GET_ACTION_ID_V1) return loaded;
                if (id === 'session.board.get') return { layout: null };
                expect(id).toBe(WORKFLOW_RUN_START_ACTION_ID_V1);
                accepted = value.inputs;
                return { kind: 'started' };
            } } },
        } as unknown as PluginAccountActionContext;
        await designPanelStartAction.run({ sessionId: targetSession.sessionId, previous: resolved.previous, mode: resolved.mode,
            note: 'Explain the plans' }, context);
        expect(accepted).toMatchObject({ target, mode: 'styles', request: { brief: 'Explain the plans', references: [] } });
        expect(accepted).not.toHaveProperty('request.note');
    });

    it.each(['the prior round', 'the same recovery'] as const)(
        'sends the newer Explore picks from %s after reopening an Edit Brief conflict', async origin => {
            const { native, hostApi } = await mixedDesigns();
            const previous = { runId: 'c0dd63be-eb6b-47b6-9c75-4f1439f529ac', round: 1 };
            const addresses = [pinned('destination'), pinned('first')];
            const acceptedInputs = (address: typeof addresses[number], brief: string, mode: 'styles' | 'approaches') => ({
                target: { ref: address.ref, revision: address.revision, frames: [{ frameId, frameRevision: 1 }] },
                mode, engines: ['agent:happier.agent.codex/codex'], judgeSelection: [],
                request: { brief, references: [], partLines: [] },
            });
            const parent = acceptedInputs(addresses[0]!, 'Compare the plans', 'styles');
            const child = { ...acceptedInputs(addresses[1]!, 'Compare the prices', 'approaches'), previous,
                previousBoardItemId: previous.runId };
            const variants = addresses.map(({ ref, revision }, index) => ({ index, status: 'completed',
                results: { variant: { variant: { ...ref, revision }, frameIds: [frameId] } } }));
            const parentRun = get({ finished: true, inputs: parent, output: { variants } });
            const childRun = get({ finished: true, inputs: child });
            let accepted: unknown;
            async function execute(id: string, value: unknown) {
                if (id === WORKFLOW_RUN_GET_ACTION_ID_V1) {
                    const requested = (value as { runId: string }).runId;
                    if (requested === runId) return { ...childRun, run: { ...childRun.run, state: 'failed', errorCode: 'workflow_input_too_large' } };
                    expect(requested).toBe(previous.runId);
                    return { ...parentRun, run: { ...parentRun.run, id: previous.runId } };
                }
                if (id === 'session.board.get') return { layout: null };
                if (id === WORKFLOW_RUN_START_ACTION_ID_V1) {
                    accepted = (value as { inputs: unknown }).inputs;
                    return { kind: 'started' };
                }
                return hostApi.executeAction!(id, value as import('@happier-dev/plugin-sdk').JsonValue);
            }
            let snapshot: ComposerSnapshotV1 = {
                revision: 1, text: '', ref: { kind: 'session', sessionId: targetSession.sessionId },
                references: [], attachments: [], layout: 'wrap',
                capabilities: { text: true, references: true, attachments: true, submit: true },
                state: { focused: false, editable: true, submittable: true, submitting: false, running: false },
            };
            const host: typeof hostApi = {
                ...hostApi, executeAction: execute as NonNullable<typeof hostApi.executeAction>,
                readComposer: async () => ({ status: 'ready', snapshot }),
                async applyComposer(ref, input) {
                    expect(ref).toEqual(snapshot.ref);
                    const transaction = ComposerTransactionV1Schema.parse(input);
                    expect(transaction.expectedRevision).toBe(snapshot.revision);
                    for (const op of transaction.operations) {
                        if (op.kind === 'attachment.add') {
                            expect(snapshot.attachments).toHaveLength(0);
                            snapshot = { ...snapshot, attachments: [{ ...op.value, v: 1, instanceId: 'explore', availability: { status: 'ready' },
                                attachment: { pluginId: DESIGN_PLUGIN_ID, localId: op.attachmentLocalId },
                                presentation: { ...op.value.presentation, typeLabel: 'Design selection' } }] };
                        } else if (op.kind === 'attachment.update') {
                            const [badge] = snapshot.attachments;
                            expect(op.instanceId).toBe(badge?.instanceId);
                            snapshot = { ...snapshot, attachments: [{ ...badge!, value: op.update.value,
                                presentation: { ...badge!.presentation, ...op.update.presentation } }] };
                        } else if (op.kind === 'text.set') {
                            snapshot = { ...snapshot, text: op.text };
                        }
                    }
                    snapshot = { ...snapshot, revision: snapshot.revision + 1 };
                    return { status: 'applied', revision: snapshot.revision };
                },
                focusComposer: async () => ({ status: 'focused' }),
            };
            const reediting = origin === 'the same recovery';
            const recovery = await mountJourney(runId, host);
            if (reediting) await recovery.click('Edit Brief');
            const panel = await mountJourney(previous.runId, host);
            await panel.click('Select parts');
            await panel.pick(['ArrowDown', ' ']);
            await act(async () => findVariantTab(panel.element, 2)!.click());
            await panel.pick(['ArrowDown', ' ']);
            await panel.click('Explore again');
            expect(selectedIn(panel, 1) + selectedIn(panel, 2)).not.toContain('selected');
            const keep = addresses.map(address => ({ ...address, nodeIds: ['card'] }));
            expect(designExploreDispatchContext(DesignExploreAttachmentValueSchema.parse(snapshot.attachments[0]?.value)).keep).toEqual(keep);
            const note = 'Show a clearer comparison';
            if (reediting) snapshot = { ...snapshot, revision: snapshot.revision + 1, text: note };
            await recovery.click('Edit Brief');
            await act(async () => { panel.close(); recovery.close(); });
            const reopened = await mountJourney(previous.runId, host);
            expect(selectedIn(reopened, 1) + selectedIn(reopened, 2)).not.toContain('selected');

            const [badge] = snapshot.attachments;
            const sent = SessionInputHandoffInputV1Schema.parse({
                v: 1, sessionChoice: { kind: 'existing', session: { selector: 'sessions', addresses: [targetSession] } },
                delivery: 'send', idempotencyKey: 'send-reopened-explore', input: { text: snapshot.text, attachments: [{
                    attachmentLocalId: badge!.attachment.localId,
                    value: { key: badge!.key, value: badge!.value, presentation: { label: badge!.presentation.label } },
                }] },
            });
            await runSessionInputHandoffV1(sent, { async send({ input }) {
                const [resolved] = (await native.resolveAttachment(input.attachments![0]!)).attachments;
                if (resolved?.status !== 'ready' || !resolved.context) throw new Error('The receiving Agent did not get the Explore badge');
                const { request: _request, keep, ...badge } = JSON.parse(resolved.context);
                const { mode, previous } = DesignExploreAttachmentValueSchema.parse(badge);
                await designPanelStartAction.run({ sessionId: targetSession.sessionId, mode, previous, keep, note: input.text }, {
                    accountScope: scoped, plugin: { id: DESIGN_PLUGIN_ID, version: '0.0.0' }, signal: new AbortController().signal,
                    sessionTargetsV1: { targets: [targetSession] }, services: { actions: { execute } },
                } as unknown as PluginAccountActionContext);
                return { ok: true, result: { status: 'accepted', localId: 'send-reopened-explore' } };
            } }, { resolvedSession: targetSession });
            const source = reediting ? child : parent;
            expect(accepted).toMatchObject({ previous, target: source.target, mode: source.mode, request: {
                brief: reediting ? note : source.request.brief, references: keep,
            } });
            expect(accepted).not.toHaveProperty('request.note');
            expect(snapshot.text).toBe(reediting ? note : '');
        },
    );

    it('opens the exact Session when Explore cannot reach its composer and keeps the selected parts', async () => {
        const native = await createDesignMixFixture({ targetSession });
        onTestFinished(native.dispose);
        const first = pinned('destination');
        const openSideChat = vi.fn(async (_request: unknown) => {});
        const applyComposer = vi.fn<import('@happier-dev/plugin-sdk/ui').PluginUiHostApi['applyComposer']>();
        const card = await mountJourney(runId, {
            openSideChat, applyComposer,
            readComposer: async () => ({ status: 'unavailable', reason: 'notFound' }),
            executeAction: (async (id: string, value: unknown) => {
                if (id === WORKFLOW_RUN_GET_ACTION_ID_V1) return get({ finished: true, output: { variants: [{
                    index: 0, status: 'completed', results: { variant: {
                        variant: { ...first.ref, revision: first.revision }, frameIds: [frameId],
                    } },
                }] } });
                if (id === DESIGN_ACTION_IDS.settings) return { preferences: {} };
                return native.executeNative(id, value);
            }) as NonNullable<import('@happier-dev/plugin-sdk/ui').PluginUiHostApi['executeAction']>,
        });
        await card.click('Select parts');
        await card.pick(['ArrowDown', ' ']);
        await card.click('Explore again');
        expect(openSideChat).not.toHaveBeenCalled();
        await card.click('Open Session');
        expect(openSideChat).toHaveBeenCalledWith({ kind: 'existing', ...targetSession, record: null }, expect.anything());
        expect(findVariantTab(card.element, 1)?.getAttribute('aria-label')).toContain('1 selected');
        expect(applyComposer).not.toHaveBeenCalled();
        expect(native.sends).toHaveLength(0);
    });

    it('marks only parts from the displayed Work version and lets me replace an older pick', async () => {
        const native = await createDesignMixFixture({ targetSession });
        onTestFinished(native.dispose);
        const destination = pinned('destination');
        const variants = [destination, pinned('first')].map((source, index) => ({
            index, status: 'completed', results: { variant: {
                variant: { ...source.ref, revision: source.revision }, frameIds: [frameId],
            } },
        }));
        const values = new Map<string, import('@happier-dev/plugin-sdk').JsonValue>();
        const hostApi: Partial<import('@happier-dev/plugin-sdk/ui').PluginUiHostApi> = {
            async deviceState(request) {
                if (request.operation === 'update') {
                    const value = values.get(request.key);
                    const prior = value && typeof value === 'object' && !Array.isArray(value) ? value : request.initial;
                    values.set(request.key, { ...prior, ...request.set });
                }
                if (request.operation === 'write') values.set(request.key, request.value);
                return { status: 'ready', value: values.get(request.key) ?? null };
            },
            executeAction: (async (id: string, input: unknown) => {
                if (id === WORKFLOW_RUN_GET_ACTION_ID_V1) return get({ finished: true, output: { variants } });
                if (id === DESIGN_ACTION_IDS.settings) return { preferences: {} };
                if (id === DESIGN_ACTION_IDS.mixHandoff) return native.invoke(id, input as Parameters<typeof native.invoke>[1]);
                return native.executeNative(id, input);
            }) as NonNullable<import('@happier-dev/plugin-sdk/ui').PluginUiHostApi['executeAction']>,
        };
        const before = await mountJourney(runId, hostApi);
        const announcedPart = (element: HTMLElement) => element.querySelector('.dpc-preview [aria-live="polite"]')?.textContent;
        await before.click('Select parts');
        await before.pick(['ArrowDown', ' ']);
        expect(announcedPart(before.element)).toBe('Existing design, selected');
        await act(async () => before.close());

        const revised = { headerVersion: 2, bodyVersion: 2 };
        native.advance(destination.ref.artifactId, work('The revised headline'));
        await designDisplayedRevision(hostApi).write(destination.ref, revised, { signal: new AbortController().signal });
        const after = await mountJourney(runId, hostApi);
        await after.pick(['ArrowDown']);
        expect(announcedPart(after.element)).not.toContain(', selected');
        await after.click('Remove Existing design · version 1');
        await after.pick([' ']);
        expect(announcedPart(after.element)).toContain(', selected');
        await act(async () => findVariantTab(after.element, 2)?.click());
        await after.pick(['ArrowDown', ' ']);
        await after.click('Mix');
        await after.click('Build this');
        expect(await deliveredFrame(native)).toMatchObject({
            destination: { ref: destination.ref, revision: revised },
            bundle: { destination: { frame: { layerTree: { nodes: { copy: { text: 'The revised headline' } } } } } },
        });
    });

    it.each([
        { label: 'Select this part' },
        { label: 'Ask the agent about this' },
        { label: 'Ask the agent about this', decision: 'approve' },
        { label: 'Ask the agent about this', decision: 'reject' },
        { label: 'Comment' },
    ] as const)('uses the pressed part from the mounted card menu for $label ($decision)', async ({ label, ...approval }) => {
        const decision = 'decision' in approval ? approval.decision : undefined;
        const decided = Promise.withResolvers<void>();
        onTestFinished(() => decided.resolve());
        const native = await createDesignMixFixture({ targetSession, requireHandoffApproval: Boolean(decision) });
        onTestFinished(native.dispose);
        const source = pinned('destination');
        const variants = [{ index: 0, status: 'completed', results: { variant: {
            variant: { ...source.ref, revision: source.revision }, frameIds: [frameId],
        } } }];
        const deviceValues = new Map<string, import('@happier-dev/plugin-sdk').JsonValue>();
        const page = await mountJourney(runId, {
            async watchResource() { return { dispose() {} }; },
            async readResource(reference) {
                if (typeof reference !== 'object' || !('hostRead' in reference) || reference.hostRead !== 'approval.result') {
                    throw new Error('Unexpected Resource in this journey');
                }
                await decided.promise;
                return { bytes: new TextEncoder().encode(JSON.stringify(native.readHandoffApproval(reference.input.artifactId))),
                    contentType: 'application/json', digest: 'sha256:fixture' };
            },
            async deviceState(request) {
                if (request.operation === 'update') {
                    const prior = deviceValues.get(request.key);
                    const object = prior && typeof prior === 'object' && !Array.isArray(prior) ? prior : request.initial;
                    deviceValues.set(request.key, { ...object, ...request.set });
                }
                return { status: 'ready', value: deviceValues.get(request.key) ?? null };
            },
            executeAction: (async (id: string, input: unknown) => {
                if (id === WORKFLOW_RUN_GET_ACTION_ID_V1) return get({ finished: true, output: { variants } });
                if (id === DESIGN_ACTION_IDS.settings) return { preferences: {} };
                if (id === 'discussion.list') return { v: 1, serverId: targetSession.serverId, nextCursor: null, incomplete: false, discussions: [] };
                return native.executeNative(id, input);
            }) as NonNullable<import('@happier-dev/plugin-sdk/ui').PluginUiHostApi['executeAction']>,
        });
        async function openPartMenu() {
            const preview = page.element.querySelector<HTMLElement>('[role=application]');
            expect(preview).toBeTruthy();
            for (const key of ['ArrowDown', 'Enter']) {
                await act(async () => preview?.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true })));
            }
        }
        await openPartMenu();
        // jsdom does not lay out the canvas or its shadow-DOM layers.
        const measure = HTMLElement.prototype.getBoundingClientRect;
        const geometry = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
            if (this.getAttribute('aria-label') === 'Design canvas') return new DOMRect(40, 60, 900, 720);
            if (this.getAttribute('data-sc-layer') === 'card') return new DOMRect(240, 220, 80, 65);
            return measure.call(this);
        });
        onTestFinished(() => { geometry.mockRestore(); });
        await page.click(label);
        if (label === 'Select this part') {
            expect(findVariantTab(page.element, 1)?.getAttribute('aria-label')).toContain('1 selected');
        } else {
            const field = page.element.querySelector('textarea');
            expect(field?.getAttribute('aria-label')).toBe(label === 'Comment' ? 'Comment' : 'Feedback for the agent');
            const composer = field?.closest<HTMLElement>('[role="dialog"]');
            expect(composer?.style.left).toContain('292px');
            expect(composer?.style.top).toContain('160px');
            const note = 'Keep this draft for the selected part';
            await act(async () => {
                Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, note);
                field!.dispatchEvent(new Event('input', { bubbles: true }));
            });
            // One way out of the editor, drawn by the editor itself.
            const exits = [...page.element.querySelectorAll('button')]
                .filter(item => /^(?:Back|Close feedback)$/.test(item.getAttribute('aria-label') ?? item.textContent ?? ''));
            expect(exits.map(item => item.closest('.dce') !== null)).toEqual([true]);
            await page.click('Close feedback');
            await openPartMenu();
            await page.click(label);
            expect(page.element.querySelector('textarea')).toHaveProperty('value', note);
            const send = page.element.querySelector<HTMLButtonElement>('[role="dialog"] button[aria-label="Send"]');
            expect(send?.disabled).toBe(false);
            await act(async () => send?.click());
            if (decision) {
                const waiting = 'Waiting for approval before it is sent.';
                expect(page.element.textContent).toContain(waiting);
                expect(native.sends).toHaveLength(0);
                await act(async () => {
                    const result = await native.decideHandoff(decision);
                    expect(result).toMatchObject({ ok: true, result: { status: decision === 'approve' ? 'executed' : 'rejected' } });
                    decided.resolve();
                });
                expect.soft(page.element.textContent).not.toContain(waiting);
                if (decision === 'reject') {
                    expect.soft(page.element.textContent).toContain('Approval was declined.');
                    expect(page.element.querySelector('textarea')).toHaveProperty('value', note);
                }
            }
            expect(native.sends).toHaveLength(label === 'Comment' || decision === 'reject' ? 0 : 1);
            expect(native.proposals).toHaveLength(label === 'Comment' ? 1 : 0);
        }
    });

    it.each([
        { width: 1440, scenario: 'unsent' }, { width: 390, scenario: 'unsent' },
        { width: 1440, scenario: 'approval from Details' }, { width: 390, scenario: 'approval from Details' },
        { width: 1440, scenario: 'approval from the card' }, { width: 390, scenario: 'approval from the card' },
        { width: 1440, scenario: 'card-only approval accepted' }, { width: 390, scenario: 'card-only approval declined' },
        { width: 1440, scenario: 'Details already open' }, { width: 390, scenario: 'card already open' },
        { width: 1440, scenario: 'cleared before the receipt' }, { width: 390, scenario: 'replaced before the receipt' },
        { width: 1440, scenario: 'cleared while waiting' }, { width: 390, scenario: 'approval read failed' },
        { width: 1440, scenario: 'card denies A before Details' }, { width: 390, scenario: 'Details denies A before card' },
        { width: 1440, scenario: 'late card approval' }, { width: 390, scenario: 'late card refusal' },
        { width: 1440, scenario: 'late card composition' }, { width: 390, scenario: 'late Details refusal' },
        { width: 1440, scenario: 'Details settles first with approval' }, { width: 390, scenario: 'Details settles first with denial' },
        { width: 1440, scenario: 'replaced while waiting' }, { width: 390, scenario: 'local drawing without storage' },
        { width: 390, scenario: 'drawing read rejects on reopen' }, { width: 1440, scenario: 'drawing read unavailable on reopen with approval' },
        { width: 390, scenario: 'drawing read rejects before send' }, { width: 1440, scenario: 'drawing read unavailable before send' },
        { width: 1440, scenario: 'clear succeeds' },
        { width: 1440, scenario: 'clear unavailable' }, { width: 390, scenario: 'clear rejects' },
        { width: 1440, scenario: 'receipt could not be saved' },
        { width: 1440, scenario: 'adopts receipt after redraw' }, { width: 390, scenario: 'matches receipt after redraw' },
        { width: 1440, scenario: 'redraw before direct send' }, { width: 390, scenario: 'redraw before direct refusal' },
    ])('carries a drawing through card feedback at $width px ($scenario)', async ({ width, scenario }) => {
        const originalWidth = window.innerWidth;
        window.innerWidth = width;
        onTestFinished(() => { window.innerWidth = originalWidth; });
        const native = await createDesignMixFixture({ targetSession });
        onTestFinished(native.dispose);
        const source = pinned('destination');
        const variants = [{ index: 0, status: 'completed', results: { variant: {
            variant: { ...source.ref, revision: source.revision }, frameIds: [frameId],
        } } }];
        type Json = import('@happier-dev/plugin-sdk').JsonValue;
        const values = new Map<string, Json>();
        const openSurface = vi.fn<import('@happier-dev/plugin-sdk/ui').PluginUiHostApi['openSurface']>();
        const adoptsRedrawnReceipt = scenario === 'adopts receipt after redraw';
        const matchesRedrawnReceipt = scenario === 'matches receipt after redraw';
        const directAfterRedraw = scenario === 'redraw before direct send' || scenario === 'redraw before direct refusal';
        const redrawBeforeCardSend = adoptsRedrawnReceipt || matchesRedrawnReceipt || directAfterRedraw;
        const delaysReceipt = scenario === 'cleared before the receipt' || scenario === 'replaced before the receipt';
        const replacesDrawing = redrawBeforeCardSend || scenario === 'replaced while waiting' || scenario === 'replaced before the receipt';
        const overlapsInitialHandoffs = scenario.startsWith('late ');
        const firstHandoffFromDetails = scenario === 'late Details refusal';
        const initialReceipt = Promise.withResolvers<void>();
        const pngBase64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==';
        const replacementPngBase64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNg+M/wHwAEAQH/cetH5QAAAABJRU5ErkJggg==';
        const image = HTMLImageElement.prototype as { decode?: () => Promise<void> };
        const previousDecode = image.decode;
        image.decode = async () => undefined;
        const drawn: HTMLImageElement[] = [];
        const canvas = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
            fillRect() {}, drawImage(image: HTMLImageElement) { drawn.push(image); },
        } as unknown as CanvasRenderingContext2D);
        const encode = vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(done => {
            const encoded = replacesDrawing && drawn.length > 1 ? replacementPngBase64 : pngBase64;
            const png = Uint8Array.from(atob(encoded), character => character.charCodeAt(0));
            done(Object.assign(new Blob([png], { type: 'image/png' }), { arrayBuffer: async () => png.buffer }));
        });
        onTestFinished(() => { image.decode = previousDecode; canvas.mockRestore(); encode.mockRestore(); });
        const staged: unknown[] = [];
        let refused = true;
        const approvalResult = Promise.withResolvers<{ bytes: Uint8Array }>();
        const detailsApprovalResult = Promise.withResolvers<{ bytes: Uint8Array }>();
        const detailsSettlesFirst = scenario === 'Details settles first with approval' || scenario === 'Details settles first with denial';
        const overlappingDenials = scenario === 'card denies A before Details' || scenario === 'Details denies A before card';
        const secondApproval = Promise.withResolvers<{ bytes: Uint8Array }>();
        const secondApprovalId = 'drawing-approval-b';
        const reopenWithReadFailure = scenario.includes('on reopen');
        const preSendReadFailure = scenario.startsWith('drawing read') && scenario.endsWith('before send');
        const clearsDrawing = scenario.startsWith('clear ');
        const clearFails = clearsDrawing && scenario !== 'clear succeeds';
        let failClear = clearFails;
        let unreadableDrawingKey: string | undefined;
        function failDrawingRead() {
            unreadableDrawingKey = [...values.keys()].find(key => key.startsWith('designMarkup:'));
            expect(unreadableDrawingKey).toBeDefined();
        }
        let submittedText: string | undefined;
        const approvalId = 'drawing-approval';
        let approvalResultRequested = false;
        const resolveApproval = (ok: boolean, resolve = approvalResult.resolve) => resolve({ bytes: new TextEncoder().encode(JSON.stringify({
            settled: true,
            result: ok ? { ok: true, result: { kind: 'composed', destination: { kind: 'existing', session: targetSession } } }
                : { ok: false, errorCode: 'approval_rejected', error: 'Approval was declined.' },
        })) });
        let pendingRequests = 0;
        const hostApi: Partial<import('@happier-dev/plugin-sdk/ui').PluginUiHostApi> = {
            openSurface,
            async deviceState(request) {
                if (request.operation === 'read' && request.key === unreadableDrawingKey) {
                    unreadableDrawingKey = undefined;
                    if (scenario.includes('rejects')) throw new Error('Drawing storage could not be read');
                    return { status: 'unavailable', reason: 'storage_unavailable' };
                }
                if (failClear && request.operation === 'update' && request.key.startsWith('designMarkup:')
                    && Array.isArray(request.set?.strokes) && request.set.strokes.length === 0) {
                    failClear = false;
                    if (scenario === 'clear rejects') throw new Error('Drawing could not be cleared');
                    return { status: 'unavailable', reason: 'storage_unavailable' };
                }
                if (scenario === 'receipt could not be saved' && request.operation === 'update' && request.set?.approvalPending) {
                    throw new Error('Approval receipt could not be saved');
                }
                if (request.operation === 'write') values.set(request.key, structuredClone(request.value));
                if (request.operation === 'update') {
                    const value = values.get(request.key) as Record<string, Json> | undefined;
                    const next = { ...(value ?? request.initial), ...request.set };
                    if (request.append) {
                        const { field, items } = request.append;
                        const prior = next[field];
                        next[field] = [...(Array.isArray(prior) ? prior : []), ...items];
                    }
                    values.set(request.key, structuredClone(next));
                }
                return { status: 'ready', value: values.get(request.key) ?? null };
            },
            async readResource(resource) {
                if (typeof resource === 'object' && 'hostRead' in resource && resource.hostRead === 'approval.result'
                    && resource.input.artifactId === secondApprovalId) return secondApproval.promise;
                if (typeof resource === 'object' && 'hostRead' in resource && resource.hostRead === 'approval.result'
                    && resource.input.artifactId === approvalId && resource.input.actionId === SESSION_INPUT_HANDOFF_ACTION_ID_V1) {
                    const firstObserver = !approvalResultRequested;
                    approvalResultRequested = true;
                    if (overlappingDenials && !firstObserver) return detailsApprovalResult.promise;
                    if ((detailsSettlesFirst || adoptsRedrawnReceipt) && firstObserver) return detailsApprovalResult.promise;
                    if (scenario === 'approval read failed') throw new Error('Approval resource unavailable');
                    return approvalResult.promise;
                }
                throw new Error('Unexpected Resource in this journey');
            },
            async watchResource() { return { dispose() {} }; },
            executeAction: (async (id: string, input: unknown) => {
                if (id === WORKFLOW_RUN_GET_ACTION_ID_V1) return get({ finished: true, output: { variants } });
                if (id === DESIGN_ACTION_IDS.settings) return { preferences: {} };
                if (id === 'discussion.list') return { v: 1, serverId: targetSession.serverId, nextCursor: null, incomplete: false, discussions: [] };
                if (id === SESSION_INPUT_HANDOFF_ACTION_ID_V1) {
                    const request = SessionInputHandoffInputV1Schema.parse(input);
                    if (request.input.mediaSource) {
                        if (overlapsInitialHandoffs) {
                            pendingRequests += 1;
                            if (pendingRequests === 2) {
                                return { kind: 'approval_request_created', artifactId: secondApprovalId, actionId: id };
                            }
                            if (pendingRequests !== 1) throw new Error('Unexpected third drawing submission');
                            await initialReceipt.promise;
                            if (scenario === 'late card approval') {
                                return { kind: 'approval_request_created', artifactId: approvalId, actionId: id };
                            }
                            if (scenario === 'late card composition') {
                                return { kind: 'composed', destination: { kind: 'existing', session: targetSession } };
                            }
                            return { kind: 'failed', phase: 'compose',
                                failure: { ok: false, errorCode: 'permission_denied', error: 'The first composition was refused.' } };
                        }
                        submittedText = request.input.text;
                        if (scenario !== 'unsent' && scenario !== 'local drawing without storage'
                            && !clearsDrawing && !directAfterRedraw && !(replacesDrawing && pendingRequests === 1)) {
                            pendingRequests += 1;
                            if (delaysReceipt) await initialReceipt.promise;
                            return { kind: 'approval_request_created',
                                artifactId: overlappingDenials && pendingRequests > 1 ? secondApprovalId : approvalId, actionId: id };
                        }
                        return runSessionInputHandoffV1(request, {
                            send: async () => { throw new Error('Draw stages media in a composer.'); },
                            prepareMedia: async media => refused
                                ? { ok: false, errorCode: 'permission_denied', error: 'Choose a writable Session.' }
                                : { receipt: media },
                            compose: async (session, content, _signal, media) => {
                                staged.push({ session, content, media });
                                return { ok: true, result: 'composed' };
                            },
                        }, { resolvedSession: targetSession });
                    }
                }
                return native.executeNative(id, input);
            }) as NonNullable<import('@happier-dev/plugin-sdk/ui').PluginUiHostApi['executeAction']>,
        };
        const surface = createSurfaceContextFixture({ reducedMotion: true });
        const card = await mountJourney(runId, hostApi, undefined, surface);
        await card.click('Open in Details');
        const launch = openSurface.mock.lastCall?.[1];
        const detailsHost = scenario === 'local drawing without storage' ? { ...hostApi, deviceState: undefined } : hostApi;
        let details = await mountJourney(runId, detailsHost, launch, surface);
        await details.click('Draw');
        const drawing = () => details.element.querySelector<SVGSVGElement>('svg[aria-label="Markup"]')!;
        const drawingControls = () => details.element.querySelector<HTMLElement>('[role="region"][aria-label="Markup"]')!;
        const noteInput = () => drawingControls()?.querySelector('input');
        async function draw(xStart: number, yStart: number, text: string) {
            const markup = drawing();
            Object.defineProperty(markup, 'setPointerCapture', { configurable: true, value: () => {} });
            const camera = /translate\(([-\d.]+) ([-\d.]+)\) scale\(([-\d.]+)\)/u.exec(markup.querySelector('g')!.getAttribute('transform')!)!;
            const [, tx, ty, zoom] = camera.map(Number);
            await act(async () => {
                for (const [type, x, y] of [
                    ['pointerdown', xStart, yStart], ['pointermove', xStart + 70, yStart + 40], ['pointerup', xStart + 70, yStart + 40],
                ] as const) {
                    const event = new MouseEvent(type, { bubbles: true, button: 0, clientX: tx! + x * zoom!, clientY: ty! + y * zoom! });
                    Object.defineProperty(event, 'pointerId', { value: 1 });
                    markup.dispatchEvent(event);
                }
            });
            await act(async () => {
                const note = noteInput();
                if (!note || note.disabled) return;
                Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(note, text);
                note.dispatchEvent(new Event('input', { bubbles: true }));
            });
        }
        await draw(10, 20, 'Give this more room');
        if (clearsDrawing) {
            const countMarks = () => drawing().querySelectorAll('path.mark').length;
            expect(countMarks()).toBe(1);
            await details.click('Clear');
            expect(failClear).toBe(false);
            expect.soft(countMarks()).toBe(clearFails ? 1 : 0);
            if (clearFails) expect(details.element.querySelector('#status')?.textContent).toContain('Could not save this drawing');

            await draw(120, 110, 'Move the second label');
            const shown = countMarks();
            expect.soft(shown).toBe(clearFails ? 2 : 1);
            await act(async () => details.close());
            await card.click('More');
            await card.click('Feedback');
            refused = false;
            await card.click('Send');
            expect(staged).toEqual([expect.objectContaining({ session: targetSession, content: expect.objectContaining({
                text: expect.stringContaining('Move the second label'), mediaSource: expect.objectContaining({ pngBase64 }),
            }) })]);
            const regions = submittedText?.split('\n').find(line => line.startsWith('Marked areas'));
            const sentRegions = regions?.match(/\d+,\d+ \d+×\d+/gu);
            expect.soft(sentRegions).toEqual(clearFails ? ['10,20 70×40', '120,110 70×40'] : ['120,110 70×40']);
            expect(sentRegions).toHaveLength(shown);

            details = await mountJourney(runId, hostApi, launch, surface);
            expect(countMarks()).toBe(shown);
            if (clearFails) {
                await details.click('Clear');
                expect(countMarks()).toBe(0);
            }
            return;
        }
        if (scenario === 'local drawing without storage') {
            refused = false;
            await details.click('Tell the agent');
            expect(staged).toEqual([expect.objectContaining({ session: targetSession, content: expect.objectContaining({
                text: expect.stringContaining('Give this more room'), mediaSource: expect.objectContaining({ pngBase64 }),
            }) })]);
            expect(native.sends).toHaveLength(0);
            return;
        }
        if (reopenWithReadFailure) {
            const alreadyPending = scenario.endsWith('with approval');
            if (alreadyPending) await details.click('Tell the agent');
            const savedDrawing = () => [...values.entries()].find(([key]) => key.startsWith('designMarkup:'))?.[1];
            const original = savedDrawing();
            expect(original).toMatchObject({ note: 'Give this more room', strokes: [expect.any(Object)],
                approvalPending: alreadyPending ? expect.objectContaining({ artifactId: approvalId }) : null });
            await act(async () => details.close());
            failDrawingRead();
            details = await mountJourney(runId, hostApi, launch, surface);
            await details.click('Draw');
            await draw(30, 40, 'Replace the hidden note');
            const prematureSend = [...details.element.querySelectorAll<HTMLButtonElement>('.dce-markbar button')]
                .find(button => button.textContent?.trim() === 'Tell the agent');
            expect.soft(prematureSend?.disabled ?? true).toBe(true);
            expect.soft(savedDrawing()).toEqual(original);
            expect.soft(details.element.querySelector('.dce-markbar [role="alert"]')).toBeTruthy();
            expect.soft(details.element.querySelector('.dce-markbar [role="alert"]')?.textContent).not.toMatch(/sent/i);

            await details.click('Retry', drawingControls());
            expect(noteInput()?.value).toBe('Give this more room');
            expect(drawing().querySelectorAll('path.mark')).toHaveLength(1);
            if (alreadyPending) {
                expect(noteInput()?.disabled).toBe(true);
                expect(details.element.querySelector('.dce-markbar [role="status"]')).toBeTruthy();
                expect(pendingRequests).toBe(1);
                await details.click('Clear');
                expect(savedDrawing()).toMatchObject({ note: '', strokes: [], approvalPending: null });
                return;
            }
            await draw(30, 40, 'Keep both marks');
            expect(drawing().querySelectorAll('path.mark')).toHaveLength(2);
            await details.click('Tell the agent');
            expect(submittedText).toContain('Keep both marks');
            expect(pendingRequests).toBe(1);
            await act(async () => details.close());
            details = await mountJourney(runId, hostApi, launch, surface);
            expect(noteInput()?.value).toBe('Keep both marks');
            expect(drawing().querySelectorAll('path.mark')).toHaveLength(2);
            expect(details.element.querySelector('.dce-markbar [role="status"]')).toBeTruthy();
            return;
        }
        if (scenario === 'approval from Details') {
            await details.click('Tell the agent');
            expect(details.element.querySelector('.dce-markbar [role="status"]')?.textContent)
                .toBe('Waiting for approval before it is sent.');
        }
        if (!detailsSettlesFirst && !overlappingDenials && !redrawBeforeCardSend && scenario !== 'Details already open' && scenario !== 'card already open'
            && scenario !== 'cleared while waiting' && scenario !== 'replaced while waiting' && !delaysReceipt && !overlapsInitialHandoffs && !preSendReadFailure) {
            await act(async () => details.close());
        }
        expect(staged).toEqual([]);

        const feedback = async () => { await card.click('More'); await card.click('Feedback'); };
        const preview = () => card.element.querySelector('img[alt="Drawing"]');
        await feedback();
        expect(preview()?.getAttribute('src')).toBe('data:image/png;base64,' + pngBase64);
        expect(decodeURIComponent(drawn[0]!.src)).toContain('stroke-linecap="round"');
        expect(card.element.textContent).toContain('Give this more room');

        const sendButton = () => card.element.querySelector<HTMLButtonElement>('button[aria-label="Send"]');
        const expectCardWaiting = () => {
            expect(sendButton()?.disabled).toBe(true);
            expect(card.element.querySelector('.dce-thread [role="status"]')?.textContent)
                .toBe('Waiting for approval before it is sent.');
            expect(preview()).toBeTruthy();
        };
        if (preSendReadFailure) {
            await card.click('Send');
            expectCardWaiting();
            expect(pendingRequests).toBe(1);
            failDrawingRead();
            await details.click('Tell the agent');
            expect.soft(pendingRequests).toBe(1);
            expect(noteInput()?.value).toBe('Give this more room');
            expect.soft(details.element.querySelector('.dce-markbar [role="alert"]')).toBeTruthy();
            await details.click('Retry', drawingControls());
            expect(noteInput()?.value).toBe('Give this more room');
            expect(noteInput()?.disabled).toBe(true);
            expect(details.element.querySelector('.dce-markbar [role="status"]')).toBeTruthy();
            expect(pendingRequests).toBe(1);
            return;
        }
        if (overlapsInitialHandoffs) {
            const closeFeedback = async () => {
                const close = card.element.querySelector<HTMLElement>('[aria-label="Close"]');
                expect(close).toBeTruthy();
                await act(async () => close!.click());
                expect(preview()).toBeNull();
            };
            if (firstHandoffFromDetails) await details.click('Tell the agent');
            else {
                await card.click('Send');
                await closeFeedback();
                await feedback();
            }
            expect(pendingRequests).toBe(1);
            await card.click('Send');
            expectCardWaiting();
            const expectLatestApprovalStored = () => expect([...values.values()]).toContainEqual(expect.objectContaining({
                note: 'Give this more room', approvalPending: expect.objectContaining({ artifactId: secondApprovalId }), failure: null,
            }));
            expectLatestApprovalStored();

            await act(async () => initialReceipt.resolve());
            expectLatestApprovalStored();
            if (firstHandoffFromDetails) {
                expect(details.element.querySelector('.dce-markbar [role="status"]')).toBeTruthy();
            }

            await closeFeedback();
            await feedback();
            expectCardWaiting();
            await act(async () => sendButton()?.click());
            expect(pendingRequests).toBe(2);

            await act(async () => resolveApproval(false, secondApproval.resolve));
            expect(sendButton()?.disabled).toBe(false);
            expect(card.element.querySelector('.dce-thread [role="alert"]')?.textContent).toContain('Approval was declined.');
            expect(preview()).toBeTruthy();
            return;
        }
        if (scenario === 'approval from Details') {
            expectCardWaiting();
            expect(pendingRequests).toBe(1);
            return;
        }
        if (scenario === 'card-only approval accepted' || scenario === 'card-only approval declined') {
            await card.click('Send');
            expectCardWaiting();
            const approved = scenario === 'card-only approval accepted';
            await act(async () => resolveApproval(approved));
            expect(sendButton()?.disabled).toBe(false);
            expect(card.element.textContent).toContain(approved ? 'Ready in the composer' : 'Approval was declined.');
            expect(preview()).toBeTruthy();
            expect(pendingRequests).toBe(1);
            return;
        }
        if (scenario === 'Details already open') {
            await card.click('Send');
            expectCardWaiting();
            await details.click('Tell the agent');
            expect(pendingRequests).toBe(1);
            expect(details.element.querySelector('.dce-markbar [role="status"]')?.textContent)
                .toBe('Waiting for approval before it is sent.');
            return;
        }
        if (scenario === 'card already open') {
            await details.click('Tell the agent');
            await card.click('Send');
            expect(pendingRequests).toBe(1);
            expectCardWaiting();
            return;
        }
        if (detailsSettlesFirst) {
            await details.click('Tell the agent');
            await card.click('Send');
            expectCardWaiting();
            const approved = scenario === 'Details settles first with approval';
            await act(async () => resolveApproval(approved, detailsApprovalResult.resolve));
            expect(details.element.querySelector('.dce-markbar [role="status"]')).toBeNull();
            expectCardWaiting();
            await act(async () => resolveApproval(approved));
            expect(card.element.textContent).toContain(approved ? 'Ready in the composer' : 'Approval was declined.');
            expect(pendingRequests).toBe(1);
            return;
        }
        if (overlappingDenials) {
            await card.click('Send');
            await details.click('Tell the agent');
            const detailsFirst = scenario === 'Details denies A before card';
            await act(async () => resolveApproval(false, detailsFirst ? detailsApprovalResult.resolve : approvalResult.resolve));
            if (detailsFirst) {
                const retryingCard = await mountJourney(runId, hostApi, undefined, surface);
                await retryingCard.click('More');
                await retryingCard.click('Feedback');
                await retryingCard.click('Send');
            } else await card.click('Send');
            expect(pendingRequests).toBe(2);

            const statusBeforeLateResult = details.element.querySelector('#status')?.textContent;
            await act(async () => resolveApproval(false, detailsFirst ? approvalResult.resolve : detailsApprovalResult.resolve));
            expect.soft(details.element.querySelector('#status')?.textContent).toBe(statusBeforeLateResult);
            expectCardWaiting();
            const reopened = await mountJourney(runId, hostApi, launch, surface);
            await reopened.click('Draw');
            const waiting = () => reopened.element.querySelector('.dce-markbar [role="status"]');
            expect(waiting()?.textContent).toBe('Waiting for approval before it is sent.');
            const retry = () => [...reopened.element.querySelectorAll<HTMLButtonElement>('.dce-markbar button')]
                .some(button => !button.disabled && button.textContent?.trim() === 'Retry');
            expect(retry()).toBe(false);
            await act(async () => resolveApproval(false, secondApproval.resolve));
            expect(waiting()).toBeNull();
            expect(retry()).toBe(true);
            expect(pendingRequests).toBe(2);
            return;
        }
        if (scenario === 'receipt could not be saved') {
            await card.click('Send');
            expectCardWaiting();
            await act(async () => resolveApproval(true));
            expect(card.element.textContent).toContain('Ready in the composer');
            expect(pendingRequests).toBe(1);
            return;
        }
        if (delaysReceipt) {
            await card.click('Send');
            expect(pendingRequests).toBe(1);
            await details.click('Clear');
            if (replacesDrawing) await draw(120, 110, 'Move the second label');
            await act(async () => initialReceipt.resolve());
            const reopened = await mountJourney(runId, hostApi, launch, surface);
            expect(reopened.element.querySelector('.dce-markbar [role="status"]')).toBeNull();
            expect([...values.values()]).toContainEqual(expect.objectContaining({
                note: replacesDrawing ? 'Move the second label' : '',
                approvalPending: null, failure: null,
            }));
            await act(async () => resolveApproval(false));
            expect(preview()?.getAttribute('src') ?? null).toBe(replacesDrawing ? 'data:image/png;base64,' + replacementPngBase64 : null);
            expect(card.element.textContent).not.toContain('Approval was declined.');
            expect([...values.values()]).toContainEqual(expect.objectContaining({ approvalPending: null, failure: null }));
            return;
        }
        if (replacesDrawing) {
            const redraw = async () => {
                await details.click('Clear');
                await draw(120, 110, 'Move the second label');
            };
            if (redrawBeforeCardSend) await redraw();
            if (directAfterRedraw) {
                refused = scenario === 'redraw before direct refusal';
                await card.click('Send');
                expect(staged).toEqual(refused ? [] : [expect.objectContaining({ session: targetSession,
                    content: expect.objectContaining({ text: expect.stringContaining('Give this more room') }),
                })]);
                const role = refused ? 'alert' : 'status';
                expect(card.element.querySelector(`.dce-thread [role="${role}"]`)?.textContent ?? '')
                    .toContain(refused ? 'Choose a writable Session.' : 'Ready in the composer');
                expect(preview()?.getAttribute('src')).toBe('data:image/png;base64,' + pngBase64);
                const reopened = await mountJourney(runId, hostApi, launch, surface);
                expect(reopened.element.querySelector('.dce-markbar input')).toHaveProperty('value', 'Move the second label');
                expect(reopened.element.querySelector('.dce-markbar [role="alert"], .dce-markbar [role="status"]')).toBeNull();
                return;
            }
            if (adoptsRedrawnReceipt) await details.click('Tell the agent');
            await card.click('Send');
            expectCardWaiting();
            if (adoptsRedrawnReceipt) await act(async () => resolveApproval(false, detailsApprovalResult.resolve));
            if (!redrawBeforeCardSend) await redraw();
            await act(async () => resolveApproval(false));
            expect(preview()?.getAttribute('src')).toBe('data:image/png;base64,' + replacementPngBase64);
            expect(drawn[1]!.src).not.toBe(drawn[0]!.src);
            expect(card.element.textContent).toContain('Move the second label');
            expect(card.element.textContent).not.toContain('Approval was declined.');
            refused = false;
            await card.click('Send');
            expect(staged).toEqual([expect.objectContaining({ session: targetSession, content: expect.objectContaining({
                text: expect.stringContaining('Move the second label'), mediaSource: expect.objectContaining({ pngBase64: replacementPngBase64 }),
            }) })]);
            expect(pendingRequests).toBe(1);
            return;
        }
        if (scenario === 'cleared while waiting') {
            await card.click('Send');
            expectCardWaiting();
            expect(approvalResultRequested).toBe(true);
            await details.click('Clear');
            await act(async () => resolveApproval(false));
            expect(preview()).toBeNull();
            expect(card.element.textContent).not.toContain('Approval was declined.');
            expect([...values.values()]).toContainEqual(expect.objectContaining({ strokes: [], failure: null }));
            return;
        }
        if (scenario === 'approval read failed') {
            await card.click('Send');
            expect(sendButton()?.disabled).toBe(true);
            expect(card.element.querySelector('[role="alert"]')?.textContent).toContain('Check Inbox');
            expect(preview()).toBeTruthy();
            expect(pendingRequests).toBe(1);
            return;
        }
        if (scenario === 'approval from the card') {
            await card.click('Send');
            const reopened = await mountJourney(runId, hostApi, launch, surface);
            expect(reopened.element.querySelector('.dce-markbar [role="status"]')?.textContent)
                .toBe('Waiting for approval before it is sent.');
            expect(reopened.element.querySelector('.dce-markbar input')).toHaveProperty('value', 'Give this more room');
            expectCardWaiting();
            await card.click('Cancel');

            await act(async () => approvalResult.resolve({ bytes: new TextEncoder().encode(JSON.stringify({
                settled: true, result: { ok: false, errorCode: 'approval_rejected', error: 'Approval was declined.' },
            })) }));
            expect(reopened.element.querySelector('.dce-markbar [role="alert"]')?.textContent).toBe('Approval was declined.');
            expect(reopened.element.querySelector('.dce-markbar input')).toHaveProperty('value', 'Give this more room');
            expect(reopened.element.querySelector('.dce-markbar [role="status"]')).toBeNull();

            await feedback();
            expect(preview()).toBeTruthy();
            expect(sendButton()?.disabled).toBe(false);
            expect(pendingRequests).toBe(1);
            return;
        }

        const failureSource = await mountJourney(runId, hostApi, launch, surface);
        await failureSource.click('Tell the agent');
        expect(failureSource.element.querySelector('.dce-markbar [role="alert"]')?.textContent).toContain('Choose a writable Session.');
        await act(async () => failureSource.close());
        await card.click('Comment on design');
        expect(preview()).toBeNull();
        await card.click('Tell the agent');
        expect(preview()).toBeTruthy();
        await card.click('Send');
        expect(card.element.querySelector('[role="alert"]')?.textContent).toContain('Choose a writable Session.');
        expect(preview()).toBeTruthy();
        expect(card.element.textContent).toContain('Give this more room');
        const failedDetails = await mountJourney(runId, hostApi, launch, surface);
        expect(failedDetails.element.querySelector('.dce-markbar [role="alert"]')?.textContent).toContain('Choose a writable Session.');
        refused = false;
        await card.click('Send');
        expect(staged).toEqual([expect.objectContaining({ session: targetSession,
            content: expect.objectContaining({ text: expect.stringContaining('Give this more room'),
                mediaSource: expect.objectContaining({ pngBase64 }) }),
        })]);
        expect(native.sends).toHaveLength(0);
        expect(card.element.textContent).toContain('Ready in the composer');
        await card.click('Remove Drawing');
        expect(preview()).toBeNull();
        expect(card.element.querySelector<HTMLButtonElement>('button[aria-label="Send"]')?.disabled).toBe(true);
        await card.click('Cancel');
        await feedback();
        expect(preview()).toBeTruthy();

        await card.click('Cancel');
        const reopened = await mountJourney(runId, hostApi, launch, surface);
        expect(reopened.element.querySelector('.dce-markbar input')).toHaveProperty('value', 'Give this more room');
        expect(reopened.element.querySelector('.dce-markbar [role="alert"]')).toBeNull();

        native.advance(source.ref.artifactId, work('New revision'));
        const revision = native.revisions.get(source.ref.artifactId)!;
        await designDisplayedRevision(hostApi).write(source.ref, revision, { signal: new AbortController().signal });
        await feedback();
        expect(preview()).toBeNull();
        expect(card.element.textContent).not.toContain('Give this more room');

        await reopened.click('Clear');
        expect(reopened.element.querySelector('.dce-markbar')).toBeNull();
    });

    it('tells the agent about the whole design from the card menu without starting a round', async () => {
        const native = await createDesignMixFixture({ targetSession });
        onTestFinished(native.dispose);
        const source = pinned('destination');
        const variants = [{ index: 0, status: 'completed', results: { variant: {
            variant: { ...source.ref, revision: source.revision }, frameIds: [frameId],
        } } }];
        const started: string[] = [];
        const drafts = new Map<string, import('@happier-dev/plugin-sdk').JsonValue>();
        let receipt: SessionInputHandoffResultV1 | undefined;
        const page = await mountJourney(runId, {
            async deviceState(request) {
                if (request.operation === 'update') {
                    const previous = drafts.get(request.key) as Record<string, import('@happier-dev/plugin-sdk').JsonValue> | undefined;
                    drafts.set(request.key, { ...(previous ?? request.initial), ...request.set });
                }
                return { status: 'ready', value: drafts.get(request.key) ?? null };
            },
            // The sheet's provider binds the host's resource reads; this journey reads none.
            async readResource() { throw new Error('No resource read in this journey'); },
            async watchResource() { return { dispose() {} }; },
            executeAction: (async (id: string, input: unknown) => {
                if (id === WORKFLOW_RUN_GET_ACTION_ID_V1) return get({ finished: true, output: { variants } });
                if (id === DESIGN_ACTION_IDS.settings) return { preferences: {} };
                if (id === 'discussion.list') return { v: 1, serverId: targetSession.serverId, nextCursor: null, incomplete: false, discussions: [] };
                if (id === SESSION_INPUT_HANDOFF_ACTION_ID_V1) return receipt ?? native.executeNative(id, input);
                if (id === DESIGN_ACTION_IDS.panelStart || id === WORKFLOW_RUN_START_ACTION_ID_V1) started.push(id);
                return native.executeNative(id, input);
            }) as NonNullable<import('@happier-dev/plugin-sdk/ui').PluginUiHostApi['executeAction']>,
        }, undefined, createSurfaceContextFixture({ reducedMotion: true }));
        await page.click('More');
        await page.click('Feedback');
        const field = page.element.querySelector('textarea');
        expect(field?.getAttribute('aria-label')).toBe('Feedback for the agent');
        const note = 'The plan picker sits too low on a phone';
        await act(async () => {
            Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, note);
            field!.dispatchEvent(new Event('input', { bubbles: true }));
        });
        await page.click('Cancel');
        expect(native.sends).toHaveLength(0);
        await page.click('More');
        await page.click('Feedback');
        expect(page.element.querySelector('textarea')).toHaveProperty('value', note);
        await page.click('Send');
        expect(native.sends).toHaveLength(1);
        const sent = native.sends[0] as { session: unknown; input: { text?: string } };
        expect(sent.session).toEqual(targetSession);
        expect(sent.input.text).toContain(note);
        expect(sent.input.text).not.toContain(source.ref.artifactId);
        expect(sent.input).toMatchObject({ attachments: [{ value: { value: { ref: source.ref, expectedRevision: source.revision } } }] });
        expect(page.element.textContent).toContain('Delivered to this session');

        const remaining = [
            { result: { kind: 'composed', destination: { kind: 'existing', session: targetSession } }, status: '.tell.waiting[role=status]' },
            { result: { kind: 'sendResult', session: targetSession,
                result: { status: 'held', localId: 'held-feedback', code: 'autonomous_check_in' } }, status: '.tell.waiting[role=status]' },
            { result: { kind: 'failed', phase: 'send',
                failure: { ok: false, errorCode: 'permission_denied', error: 'Choose a writable Session.' } }, status: '.tell.failed[role=alert]' },
        ] satisfies Array<{ result: SessionInputHandoffResultV1; status: string }>;
        for (const { result, status } of remaining) {
            receipt = result;
            await page.click('Send');
            expect(page.element.querySelector(status)).toBeTruthy();
            expect(page.element.querySelector('textarea')).toHaveProperty('value', note);
        }
        expect(native.sends).toHaveLength(1);
        expect(started).toEqual([]);
    });

    it.each([
        { decision: 'approve', next: 'Tell' },
        { decision: 'reject', next: 'Tell' },
        { decision: 'approve', next: 'Comment' },
        { decision: 'reject', next: 'Comment' },
        { decision: 'approve', next: 'Comment with the same words' },
        { decision: 'approve', next: 'unchanged' },
        { decision: 'reject', next: 'unchanged' },
    ] as const)('settles a native Tell approval after reopening for $next: $decision', async ({ decision, next }) => {
        const home = await createDesignMixFixture({ targetSession, requireHandoffApproval: 'child' });
        onTestFinished(home.dispose);
        const source = pinned('destination');
        const variants = [{ index: 0, status: 'completed', results: { variant: {
            variant: { ...source.ref, revision: source.revision }, frameIds: [frameId],
        } } }];
        const values = new Map<string, string>();
        const handleDeviceState = createPluginDeviceState({
            getString: key => values.get(key),
            set: (key, value) => { values.set(key, value); },
            delete: key => { values.delete(key); },
        }, [scoped.serverId, scoped.accountId, DESIGN_PLUGIN_ID], DESIGN_PANEL_CARD_ID);
        const decided = Promise.withResolvers<void>();
        const observations: string[] = [];
        const handoffs: unknown[] = [];
        const firstNote = 'Make the plan picker easier to reach.';
        const nextNote = 'Leave more space below the header.';
        async function open(sessionAddress: typeof targetSession) {
            const host = {
                deviceState: async request => handleDeviceState(request),
                async readResource(reference) {
                    if (typeof reference !== 'object' || !('hostRead' in reference) || reference.hostRead !== 'approval.result') {
                        throw new Error('Expected only the handoff approval result');
                    }
                    const { actionId, artifactId } = reference.input;
                    observations.push(actionId);
                    await decided.promise;
                    return { contentType: 'application/json', digest: 'receipt',
                        bytes: new TextEncoder().encode(JSON.stringify(home.readHandoffApproval(artifactId))) };
                },
                async watchResource() { return { dispose() {} }; },
                executeAction: (async (id: string, value: unknown) => {
                    if (id === WORKFLOW_RUN_GET_ACTION_ID_V1) {
                        return get({ finished: true, sessionId: sessionAddress.sessionId, output: { variants } });
                    }
                    if (id === DESIGN_ACTION_IDS.settings) return { preferences: {} };
                    if (id === 'discussion.list') return { v: 1, serverId: targetSession.serverId, nextCursor: null, incomplete: false, discussions: [] };
                    if (id === SESSION_INPUT_HANDOFF_ACTION_ID_V1) handoffs.push(value);
                    return home.executeNative(id, value);
                }) as NonNullable<import('@happier-dev/plugin-sdk/ui').PluginUiHostApi['executeAction']>,
            } satisfies Parameters<typeof mountJourney>[1];
            const page = await mountJourney(runId, host, undefined, createSurfaceContextFixture({ reducedMotion: true }),
                undefined, undefined, sessionAddress);
            await page.click('More');
            await page.click('Feedback');
            const field = () => page.element.querySelector('textarea');
            return { ...page, field, write: async (note: string) => {
                await act(async () => {
                    const element = field()!;
                    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(element, note);
                    element.dispatchEvent(new Event('input', { bubbles: true }));
                });
            } };
        }
        const first = await open(targetSession);
        await first.write(firstNote);
        await first.click('Send');
        expect(first.element.textContent).toContain('Waiting for approval before it is sent.');
        expect(home.sends).toHaveLength(0);
        const commenting = next.startsWith('Comment');
        if (commenting) {
            await first.click('Comment on design');
            if (next === 'Comment') await first.write(nextNote);
        }
        await act(async () => first.close());

        const reopened = await open({ ...targetSession, sessionId: 'different-feedback-session' });
        expect(reopened.field()).toHaveProperty('value', next === 'Comment' ? nextNote : firstNote);
        if (next === 'Tell') await reopened.write(nextNote);
        const label = commenting ? 'Post comment' : 'Send';
        const action = (page = reopened) => Array.from(page.element.querySelectorAll('button')).find(button =>
            button.textContent?.trim() === label || button.getAttribute('aria-label') === label,
        );
        expect.soft(action()).toHaveProperty('disabled', !commenting);
        if (!commenting) await act(async () => { action()?.click(); });
        expect(handoffs).toHaveLength(1);
        await act(async () => {
            await home.decideHandoff(decision);
            decided.resolve();
        });
        expect(observations).toContain('session.message.send');
        const expectedNote = next === 'unchanged' && decision === 'approve' ? ''
            : next === 'Comment' || next === 'Tell' ? nextNote : firstNote;
        expect(reopened.field()).toHaveProperty('value', expectedNote);
        expect(action()).toHaveProperty('disabled', !expectedNote);
        if (decision === 'approve') {
            expect(home.sends).toEqual([expect.objectContaining({ session: targetSession,
                input: expect.objectContaining({ text: expect.stringContaining(firstNote) }) })]);
            if (!commenting) {
                expect(reopened.element.textContent).toContain('Sent to your Session.');
                expect(reopened.element.textContent).toContain(firstNote);
                expect(reopened.element.textContent).not.toContain('Delivered to this session');
            }
        } else {
            expect(home.sends).toHaveLength(0);
            if (!commenting) expect(reopened.element.textContent).toContain('Approval was declined.');
        }
        expect(home.messageWrites).toHaveLength(decision === 'approve' ? 1 : 0);
        await act(async () => reopened.close());
        const again = await open(targetSession);
        expect(again.field()).toHaveProperty('value', expectedNote);
        expect(action(again)).toBeTruthy();
    });

    it.each(['replays the sticker', 'removes the refused sticker'] as const)('shows a posted comment on its card and %s', async stickerRecovery => {
        const native = await createDesignMixFixture({ targetSession });
        onTestFinished(native.dispose);
        const source = pinned('destination');
        const variants = [{ index: 0, status: 'completed', results: { variant: {
            variant: { ...source.ref, revision: source.revision }, frameIds: [frameId],
        } } }];
        const discussions = publishedDiscussions(targetSession.serverId, 'account-1');
        let commentAttempt = 0;
        let loseStickerAnswer = false;
        const stickerAttempts: Array<ReturnType<typeof DiscussionCreateInputV1Schema.parse>> = [];
        const savedStickerPosts = new Map<string, ReturnType<typeof discussions.create>>();
        let allowClear = false;
        let allowDraft = true;
        const drafts = new Map<string, import('@happier-dev/plugin-sdk').JsonValue>();
        const sticker = { kind: 'pack_asset', packId: 'published-icons', assetId: 'shipit', version: '2', label: 'shipit' } as const;
        const open = () => mountJourney(runId, {
            version: () => ({ apiVersion: '1.10.0', wireVersion: 1, methods: ['openExpressionPicker', 'suggestExpressions'] }),
            async deviceState(request) {
                if (request.operation === 'update') {
                    if (!allowDraft || (request.set.text === '' && !allowClear)) return { status: 'unavailable', reason: 'scope_unavailable' };
                    const before = drafts.get(request.key) as Record<string, import('@happier-dev/plugin-sdk').JsonValue> | undefined;
                    drafts.set(request.key, { ...(before ?? request.initial), ...request.set });
                }
                return { status: 'ready', value: drafts.get(request.key) ?? null };
            },
            openExpressionPicker: async () => ({ kind: 'compose', delivery: 'send', choice: sticker }),
            suggestExpressions: async ({ text }) => ({
                rows: text === ':wave' ? [{ key: 'wave', label: ':wave:', choice: { kind: 'unicode', emoji: '👋' },
                    replacement: { start: 0, end: text.length, text: '👋' } }] : [],
            }),
            async readResource() { throw new Error('No resource read in this journey'); },
            async watchResource() { return { dispose() {} }; },
            executeAction: (async (id: string, input: unknown) => {
                if (id === WORKFLOW_RUN_GET_ACTION_ID_V1) return get({ finished: true, output: { variants } });
                if (id === DESIGN_ACTION_IDS.settings) return { preferences: {} };
                if (id === 'discussion.list') return discussions.list((input as { anchorCanvasArtifactId: string }).anchorCanvasArtifactId);
                if (id === 'artifact.get') {
                    const value = ArtifactActionOutputSchemasV1['artifact.get'].parse(await native.executeNative(id, input));
                    return value.artifact ? { artifact: { ...value.artifact, storageMode: 'plain' } } : value;
                }
                if (id === 'discussion.create') {
                    const written = DiscussionCreateInputV1Schema.parse(input);
                    expect(written.expectedItemEncryptionMode).toBe('plain');
                    if (commentAttempt++ === 0) throw new PluginError({ code: 'discussion_encryption_mode_mismatch', failureCause: {
                        phase: 'discussion.create', errorClass: 'Error', errorCode: 'discussion_encryption_mode_mismatch', httpStatus: 400,
                    } });
                    if (loseStickerAnswer) {
                        stickerAttempts.push(written);
                        if (stickerRecovery === 'removes the refused sticker') {
                            if (stickerAttempts.length === 1) throw new PluginError({ code: 'action_outcome_unknown' });
                            throw new PluginError({ code: 'discussion_encryption_mode_mismatch', failureCause: {
                                phase: 'discussion.create', errorClass: 'Error', errorCode: 'discussion_encryption_mode_mismatch', httpStatus: 400,
                            } });
                        }
                        const postId = written.creationLocalId!;
                        const existing = savedStickerPosts.get(postId);
                        if (existing) return existing;
                        const saved = discussions.create(written, null);
                        savedStickerPosts.set(postId, saved);
                        if (stickerAttempts.length === 1) throw new PluginError({ code: 'action_outcome_unknown' });
                        return saved;
                    }
                    return discussions.create(written, null);
                }
                return native.executeNative(id, input);
            }) as NonNullable<import('@happier-dev/plugin-sdk/ui').PluginUiHostApi['executeAction']>,
        }, undefined, createSurfaceContextFixture({ reducedMotion: true }));
        const comments = (element: HTMLElement) => element.querySelector('[role="group"][aria-label="Comments"]')?.textContent;
        const page = await open();
        expect(comments(page.element)).toBeUndefined();
        for (const text of ['The plan picker sits too low', 'The price needs more room']) {
            // The second post succeeds even though typing had never saved its draft.
            allowDraft = text === 'The plan picker sits too low';
            await page.click('More');
            await page.click('Feedback');
            await page.click('Comment on design');
            const field = page.element.querySelector('textarea');
            await act(async () => {
                Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, text);
                field!.dispatchEvent(new Event('input', { bubbles: true }));
            });
            await page.click('Post comment');
            if (commentAttempt === 1) {
                expect(page.element.querySelector('[role="alert"]')?.textContent)
                    .toBe('This item’s encryption changed. Reopen it and start a new comment; your text is kept.');
                expect(page.element.querySelector('textarea')?.value).toBe(text);
                await page.click('Post comment');
            }
            await vi.waitFor(() => expect(comments(page.element)).toContain(text));
            if (!allowClear) {
                expect(page.element.querySelector('textarea')?.value).toBe('');
                expect(page.element.querySelector('[role="alert"]')?.textContent).toContain('Not saved');
                const attempts = commentAttempt;
                allowClear = true;
                const retry = page.element.querySelector<HTMLButtonElement>('.dce-thread [role="alert"] button');
                expect(retry?.textContent).toBe('Retry');
                await act(async () => retry!.click());
                await vi.waitFor(() => expect(page.element.querySelector('textarea')).toBeNull());
                expect(commentAttempt).toBe(attempts);
            } else {
                expect(page.element.querySelector('textarea')).toBeNull();
            }
        }
        expect(comments(page.element)).toContain('2');
        page.close();
        allowDraft = true;
        const reopened = await open();
        await vi.waitFor(() => expect(comments(reopened.element)).toContain('The price needs more room'));

        await reopened.click('More');
        await reopened.click('Feedback');
        expect(reopened.element.querySelector('[aria-label="Add expression"]')).toBeNull();
        await reopened.click('Comment on design');
        const field = reopened.element.querySelector('textarea')!;
        expect(field.value).toBe('');
        await act(async () => {
            field.focus();
            Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, ':wave');
            field.setSelectionRange(5, 5);
            field.dispatchEvent(new Event('input', { bubbles: true }));
        });
        const option = await vi.waitFor(() => {
            const row = reopened.element.querySelector<HTMLButtonElement>('[role="option"]');
            expect(row?.textContent).toContain(':wave:');
            return row!;
        });
        await act(async () => option.click());
        await reopened.click('Post comment');
        await vi.waitFor(() => expect(comments(reopened.element)).toContain('👋'));

        await reopened.click('More');
        await reopened.click('Feedback');
        await reopened.click('Comment on design');
        const companion = 'Keep this text for later';
        await act(async () => {
            const field = reopened.element.querySelector('textarea')!;
            Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, companion);
            field.dispatchEvent(new Event('input', { bubbles: true }));
        });
        loseStickerAnswer = true;
        await reopened.click('Add expression');
        expect(stickerAttempts).toHaveLength(1);
        expect(reopened.element.querySelector('[role="alert"]')?.textContent).toContain('Posting wasn’t confirmed');
        await reopened.click('Cancel');
        await reopened.click('More');
        await reopened.click('Feedback');
        await reopened.click('Comment on design');
        expect(reopened.element.querySelector('textarea')?.value).toBe(companion);
        const stickerChip = () => reopened.element.querySelector<HTMLButtonElement>('[aria-label="Attached expressions"] button');
        const reopenedStickerLabel = stickerChip()?.textContent ?? '';
        await reopened.click('Post comment');
        expect(stickerAttempts).toEqual([stickerAttempts[0], stickerAttempts[0]]);
        if (stickerRecovery === 'removes the refused sticker') {
            expect(reopened.element.querySelector('[role="alert"]')?.textContent).toContain('encryption changed');
            expect(reopenedStickerLabel).toContain(sticker.label);
            expect(stickerChip()?.textContent).toContain(sticker.label);
            await act(async () => stickerChip()!.click());
            expect(stickerChip()).toBeNull();
            await reopened.click('Cancel');
            await reopened.click('More');
            await reopened.click('Feedback');
            await reopened.click('Comment on design');
            expect(stickerChip()).toBeNull();
            expect(reopened.element.querySelector('textarea')?.value).toBe(companion);
            loseStickerAnswer = false;
            await reopened.click('Post comment');
            expect(discussions.list(source.ref.artifactId).discussions[0]?.firstMessage?.content).toMatchObject({
                kind: 'canvas_node_comment', content: { v: 1, parts: [{ t: 'text', text: companion }] },
            });
            return;
        }
        expect(savedStickerPosts.size).toBe(1);
        await reopened.click('More');
        await reopened.click('Feedback');
        await reopened.click('Comment on design');
        expect(reopened.element.querySelector('textarea')?.value).toBe(companion);
        expect(discussions.list(source.ref.artifactId).discussions[0]?.firstMessage?.content).toMatchObject({
            kind: 'canvas_node_comment',
            content: { v: 1, parts: [{ t: 'expression', attachment: { value: sticker } }] },
        });
    });

    it.each([
        { entry: 'Explore again', takeParts: true, text: 'Keep this part and show a clearer comparison' },
        { entry: 'Explore other approaches', takeParts: false, text: '' },
        { entry: 'Explore other approaches', takeParts: false, text: '', improving: true },
    ])('starts a new linked round only after sending $entry (improving: $improving)', async ({ entry, takeParts, text, improving }) => {
        const native = await createDesignMixFixture({ targetSession });
        onTestFinished(native.dispose);
        const secondRun = 'c0dd63be-eb6b-47b6-9c75-4f1439f529ac';
        const originalRun = '1833d86b-52f5-4db4-b68e-a43779904022';
        const destination = pinned('destination');
        const system = { ref: { serverId: targetSession.serverId, artifactId: 'selected-design-system' }, revision: { headerVersion: 4, bodyVersion: 7 } };
        const engine = { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } };
        const improveRef = formatWorkflowDefinitionRefV1({
            kind: 'plugin', contribution: { pluginId: DESIGN_PLUGIN_ID, localId: DESIGN_PANEL_IMPROVE_WORKFLOW.id },
        });
        const other = pinned('first');
        const roundTwo = pinned('second');
        const otherWork = native.rows.get(other.ref.artifactId)!;
        const otherTree = otherWork.frames[frameId]!.layerTree;
        otherTree.nodes.copy = { kind: 'element', namespace: 'html', tag: 'strong',
            children: ['copy-text'], attributes: {}, styles: {} };
        otherTree.nodes['copy-text'] = { kind: 'text', text: 'First selected text' };
        const panelResult = (candidates: readonly ReturnType<typeof pinned>[]) => ({ variants: candidates.map((item, index) => ({
            index, status: 'completed', results: { variant: { variant: { ...item.ref, revision: item.revision }, frameIds: [frameId] } },
        })) });
        const admitted = new Map<string, Record<string, unknown>>();
        const obs = (id: string) => {
            const inputs = admitted.get(id);
            if (!inputs) throw new Error('No Panel was admitted for this board item');
            const loaded = get({ finished: true, inputs, ...(inputs.improve ? { sourceRef: improveRef }
                : { output: panelResult(id === secondRun ? [roundTwo] : [destination, other]) }) });
            return { ...loaded, run: { ...loaded.run, id } };
        };
        const executeNative = async (id: string, value: unknown) => {
            if (id === WORKFLOW_RUN_GET_ACTION_ID_V1) {
                const { runId: requested } = value as { runId: string };
                return obs(requested);
            }
            if (id === WORKFLOW_RUN_START_ACTION_ID_V1) {
                const start = value as { runId: string; inputs: Record<string, unknown> };
                admitted.set(start.runId, start.inputs);
                return { kind: 'started' };
            }
            if (id === DESIGN_ACTION_IDS.settings) return { preferences: {} };
            if (id === 'artifact.get' && ArtifactActionInputSchemasV1['artifact.get'].parse(value).artifactId === system.ref.artifactId) {
                return pinnedDesignSystemResponse(value, system);
            }
            return native.executeNative(id, value);
        };
        const start = (input: unknown) => designPanelStartAction.run(input, {
            accountScope: scoped, plugin: { id: DESIGN_PLUGIN_ID, version: '0.0.0' }, signal: new AbortController().signal,
            sessionTargetsV1: { targets: [targetSession] }, services: { actions: { execute: executeNative } },
        } as unknown as PluginAccountActionContext);
        await start({ runId: improving ? originalRun : runId, sessionId: targetSession.sessionId, brief: 'Explain the plans',
            target: { ref: destination.ref, revision: destination.revision, frames: [{ frameId, frameRevision: 1 }] },
            ...(improving ? { system } : {}), engines: [engine] });
        if (improving) {
            await start({ runId, sessionId: targetSession.sessionId, previous: { runId: originalRun, round: 1 },
                improve: { ref: destination.ref, revision: destination.revision, frameId, rounds: 1 },
                engines: [engine], judgeEngine: engine });
        }
        const beforeSend = improving ? [originalRun, runId] : [runId];
        const draft: ComposerSnapshotV1 = {
            revision: 1, text,
            ref: { kind: 'session', sessionId: targetSession.sessionId }, references: [], attachments: [], layout: 'wrap',
            capabilities: { text: true, references: true, attachments: true, submit: true },
            state: { focused: false, editable: true, submittable: true, submitting: false, running: false },
        };
        let attachment: NonNullable<ReturnType<typeof SessionInputHandoffInputV1Schema.parse>['input']['attachments']>[number] | undefined;
        const refusal = { status: 'invalidOperation', operationIndex: 0, reason: 'attachment_authority_mismatch' } as const;
        let refuseBadge = false;
        const presentFailure = vi.fn<NonNullable<import('@happier-dev/plugin-sdk/ui').PluginUiHostApi['presentActionFailure']>>(async () => ({
            reason: 'The current Session cannot verify this Design badge.',
            nextStep: null,
            technicalDetails: [],
        }));
        const first = await mountJourney(runId, {
            version: () => ({ apiVersion: '1.9.0', wireVersion: 1, methods: ['presentActionFailure'] }),
            presentActionFailure: presentFailure,
            executeAction: executeNative as NonNullable<import('@happier-dev/plugin-sdk/ui').PluginUiHostApi['executeAction']>,
            readComposer: async () => ({ status: 'ready', snapshot: draft }),
            async applyComposer(ref, input) {
                expect(ref).toEqual(draft.ref);
                const transaction = ComposerTransactionV1Schema.parse(input);
                expect(transaction.expectedRevision).toBe(draft.revision);
                const add = transaction.operations.find(operation => operation.kind === 'attachment.add');
                if (!add) throw new Error('Part selection did not add an Explore badge');
                if (refuseBadge) return refusal;
                attachment = { attachmentLocalId: add.attachmentLocalId, value: { key: add.value.key, value: add.value.value,
                    presentation: add.value.presentation } };
                return { status: 'applied', revision: draft.revision + 1 };
            },
            focusComposer: async () => ({ status: 'focused' }),
            ...(improving ? { readResource: async () => ({ bytes: new TextEncoder().encode(JSON.stringify(
                WorkflowInvocationListResultV1Schema.parse({ invocations: [], parentRevision: 1, invocationDetails: [] }),
            )) }) } : {}),
        });
        if (!takeParts) {
            refuseBadge = true;
            await first.click(entry);
            expect(presentFailure).toHaveBeenCalledWith(
                expect.objectContaining({ errorCode: refusal.reason, details: refusal }), expect.anything(),
            );
            expect(first.element.querySelector('[role=alert]')?.textContent).toContain('The current Session cannot verify this Design badge.');
            expect(attachment).toBeUndefined();
            expect([...admitted.keys()]).toEqual(beforeSend);
            refuseBadge = false;
        }
        if (takeParts) {
            await first.click('Select parts');
            await first.pick(['ArrowDown', ' ']);
            await act(async () => first.element.querySelectorAll<HTMLButtonElement>('[role=tab]')[1]!.click());
            await first.pick(['ArrowDown', 'ArrowDown', ' ']);
        }
        await first.click(entry);
        expect([...admitted.keys()]).toEqual(beforeSend);
        expect(attachment).toBeDefined();
        if (!attachment) return;
        const sent = SessionInputHandoffInputV1Schema.parse({
            v: 1,
            sessionChoice: { kind: 'existing', session: { selector: 'sessions', addresses: [targetSession] } },
            delivery: 'send', idempotencyKey: 'explore-send', input: { text: draft.text, attachments: [attachment] },
        });
        await runSessionInputHandoffV1(sent, { async send({ input }) {
            const resolved = (await native.resolveAttachment(input.attachments![0]!)).attachments[0];
            if (!resolved || resolved.status !== 'ready' || !resolved.context) throw new Error('The receiving Agent did not get the Explore badge');
            const { keep, ...badge } = JSON.parse(resolved.context);
            // Without explicit guidance an Agent took the badge for a note and edited the project's files.
            expect(resolved.instruction).toContain(designActionName(DESIGN_ACTION_IDS.panelStart));
            const exploration = DesignExploreAttachmentValueSchema.parse(badge);
            expect(exploration.parts).toMatchObject(takeParts ? [{ ...destination, nodeId: 'card' }, { ...other, nodeId: 'copy' }] : []);
            // The dispatch receipt provides the Action input so the Agent doesn't have to reconstruct its pins.
            if (takeParts) expect(keep).toEqual([{ ...destination, nodeIds: ['card'] }, { ...other, nodeIds: ['copy'] }]);
            await start({ runId: secondRun, sessionId: targetSession.sessionId,
                ...(takeParts ? { brief: 'Generate a clearer plan comparison' } : {}), note: input.text,
                previous: exploration.previous, mode: exploration.mode, keep,
            });
            return { ok: true, result: { status: 'accepted', localId: 'explore-send' } };
        } }, { resolvedSession: targetSession });
        expect(admitted.get(secondRun)).toMatchObject({ previous: { runId, round: 1 }, previousBoardItemId: runId,
            note: draft.text, ...(improving ? { system } : {}), request: {
                brief: takeParts ? 'Generate a clearer plan comparison' : 'Explain the plans',
                references: takeParts ? [{ ...destination, nodeIds: ['card'] }, { ...other, nodeIds: ['copy'] }] : [],
            } });
        await act(async () => first.close());
        const executeAction = executeNative as NonNullable<import('@happier-dev/plugin-sdk/ui').PluginUiHostApi['executeAction']>;
        const openResource = vi.fn(async (_resource: unknown) => {});
        const second = await mountJourney(secondRun, { executeAction, openResource });
        expect(second.element.querySelector('.dpc-live .dpc-host')?.shadowRoot?.textContent).toContain('Second selected text');
        // Round 2 leads back to the round it grew from, on the same Board.
        await second.click('Previous exploration');
        expect(openResource).toHaveBeenCalledWith({ kind: 'session_board_item', itemId: runId }, expect.anything());
        openResource.mockRejectedValueOnce(new Error('unavailable'));
        await second.click('Previous exploration');
        expect(second.element.querySelector('[role=alert]')?.textContent).toContain('The previous exploration could not be shown');
        await act(async () => second.close());
        if (improving) return;
        const reopened = await mountJourney(runId, { executeAction });
        expect(reopened.element.querySelector('.dpc-live .dpc-host')?.shadowRoot?.textContent).toContain('Existing design');
        expect(reopened.element.querySelector('[aria-label="Previous exploration"]')).toBeNull();
    });

    it.each([
        { usage: 'already used', access: 'edit', attempt: null },
        { usage: 'never used', access: 'edit', attempt: 'Build this' },
        { usage: 'never used', access: 'edit', attempt: 'Propose' },
        { usage: 'never used', access: 'comment', attempt: 'Propose' },
        { usage: 'never used', access: 'edit', attempt: 'Propose', leave: 'cancel' },
        { usage: 'never used', access: 'edit', attempt: 'Propose', leave: 'change parts' },
    ] as const)('recovers from $attempt with a picked image $usage by a destination with $access access ($leave)', async (scenario) => {
        const { usage, access, attempt } = scenario;
        const bytes = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10);
        const pictures = ['local-cover', 'source-cover'].map(assetId => ({ assetId, mime: 'image/png', bytes }));
        const native = await createDesignMixFixture({ targetSession, pictures, team: attempt === 'Propose', teamAccess: access });
        onTestFinished(native.dispose);
        native.titles.set('destination', 'Pricing');
        const variants = ['destination', 'first'].map((artifactId, index) => {
            const source = pinned(artifactId);
            const work = native.rows.get(artifactId)!;
            const assetId = pictures[index]!.assetId;
            work.assets = index === 1 || usage === 'already used' ? [assetId] : [];
            if (index === 1) {
                const { layerTree } = work.frames[frameId]!;
                layerTree.nodes.cover = { kind: 'element', namespace: 'html', tag: 'img', children: [],
                    attributes: { alt: 'Selected cover' }, styles: {}, assetId };
                const card = layerTree.nodes.card;
                if (card?.kind !== 'element') throw new Error('Missing fixture card');
                card.children.push('cover');
            }
            return { index, status: 'completed', results: { variant: {
                variant: { ...source.ref, revision: source.revision }, frameIds: [frameId],
            } } };
        });
        const page = await mountJourney(runId, {
            executeAction: (async (id: string, input: unknown) => {
                if (id === WORKFLOW_RUN_GET_ACTION_ID_V1) return get({ finished: true, output: { variants } });
                if (id === DESIGN_ACTION_IDS.settings) return { preferences: {} };
                if (id === DESIGN_ACTION_IDS.mixApply || id === DESIGN_ACTION_IDS.mixHandoff) return native.invoke(id, input as Parameters<typeof native.invoke>[1]);
                return native.executeNative(id, input);
            }) as NonNullable<import('@happier-dev/plugin-sdk/ui').PluginUiHostApi['executeAction']>,
        }, undefined, undefined, ({ artifactId, revision }) => native.storedBodyAt(artifactId, revision).bytes);
        await page.click('Select parts');
        await page.pick(['ArrowDown', ' ']);
        await act(async () => findVariantTab(page.element, 2)!.click());
        await page.pick(['ArrowDown', ' ']);
        await page.click('Mix');
        expect(page.element.querySelector('[role=alert]')?.textContent).toBeUndefined();
        const drawing = page.element.querySelector('.dpc-live .dpc-host')?.shadowRoot;
        expect(drawing?.querySelector('img[alt="Selected cover"]')?.getAttribute('src'))
            .toBe('data:image/png;base64,iVBORw0KGgo=');
        if (attempt) {
            await page.click(attempt);
            expect(native.proposals).toHaveLength(0);
            expect(native.sends).toHaveLength(0);
            expect(native.revisions.get('destination')?.bodyVersion).toBe(1);
            const refusal = page.element.querySelector('[role=alert]');
            if (access === 'comment') {
                expect(refusal?.textContent).toContain('can’t be copied.');
                expect(page.element.querySelector('button[aria-label="Explore again"], button.again')?.textContent).toContain('Explore again');
                const remove = refusal?.nextElementSibling as HTMLButtonElement | undefined;
                expect(remove?.textContent).toMatch(/^Remove /);
                await act(async () => remove?.click());
                expect(page.element.querySelector('[role=alert]')).toBeNull();
                return;
            }
            if (attempt === 'Build this') expect(refusal?.textContent).toContain('Apply this Mix before sending it to the agent.');
            if (attempt === 'Propose') {
                expect(refusal?.querySelector('button')?.textContent).toBe('Apply to Pricing');
                if ('leave' in scenario) {
                    await page.click('Back to parts');
                    if (scenario.leave === 'cancel') await page.click('Cancel');
                    else await page.pick(['ArrowDown', ' ']);
                    const staleApply = [...page.element.querySelectorAll<HTMLButtonElement>('[role=alert] button')]
                        .find(button => button.textContent?.trim() === 'Apply to Pricing');
                    await act(async () => staleApply?.click());
                    expect(native.revisions.get('destination')?.bodyVersion).toBe(1);
                    expect(staleApply).toBeUndefined();
                    expect(page.element.textContent).toContain(scenario.leave === 'cancel' ? 'Select parts' : 'Cancel');
                    return;
                }
                await page.click('Apply to Pricing', refusal!);
            } else await page.click('Apply to Pricing');
        } else await page.click('Apply to Pricing');
        expect(native.revisions.get('destination')?.bodyVersion).toBe(2);
        const saved = native.rows.get('destination')!;
        const assetId = usage === 'already used' ? 'local-cover' : createDesignPackageAssetV1('image/png', bytes).assetId;
        expect(saved.assets).toEqual([assetId]);
        expect(Object.values(saved.frames[frameId]!.layerTree.nodes))
            .toContainEqual(expect.objectContaining({ tag: 'img', assetId }));
        const reopened = decodeDesignPackageV1(native.storedBodyAt('destination', native.revisions.get('destination')!).bytes!);
        expect(reopened.assets.get(assetId)?.bytes).toEqual(bytes);
        if (attempt === 'Build this') {
            await page.click('Build this');
            expect(native.sends).toHaveLength(1);
        }
    });

    it('can remove an uncopiable part and still mix the retained selection', async () => {
        const native = await createDesignMixFixture({ targetSession });
        onTestFinished(native.dispose);
        native.rows.get('first')!.frames[frameId]!.stylesheet = '.section { color: red; }';
        const variants = ['destination', 'first', 'second'].map((artifactId, index) => {
            const source = pinned(artifactId);
            return { index, status: 'completed', results: { variant: {
                variant: { ...source.ref, revision: source.revision }, frameIds: [frameId],
            } } };
        });
        const page = await mountJourney(runId, {
            executeAction: (async (id: string, input: unknown) => {
                if (id === WORKFLOW_RUN_GET_ACTION_ID_V1) return get({ finished: true, output: { variants } });
                if (id === DESIGN_ACTION_IDS.settings) return { preferences: {} };
                return native.executeNative(id, input);
            }) as NonNullable<import('@happier-dev/plugin-sdk/ui').PluginUiHostApi['executeAction']>,
        });
        async function openVariant(index: number) {
            const tab = findVariantTab(page.element, index);
            if (!tab) throw new Error('The candidate was not published');
            await act(async () => tab.click());
        }
        await page.click('Select parts');
        await page.pick(['ArrowDown', ' ']);
        await openVariant(2);
        await page.pick(['ArrowDown', ' ']);
        await page.click('Mix');
        const refusal = page.element.querySelector('[role="alert"]');
        expect(refusal?.textContent).toContain('stylesheet');
        expect([...page.element.querySelectorAll('button')]
            .find(button => button.textContent === 'Explore again')?.disabled).toBe(false);
        const remove = [...page.element.querySelectorAll<HTMLButtonElement>('button')]
            .find(button => button.textContent?.startsWith('Remove '));
        expect(remove).toBeDefined();
        await act(async () => remove?.click());
        expect(page.element.querySelector('[role="alert"]')).toBeNull();
        expect(findVariantTab(page.element, 1)?.getAttribute('aria-label')).toContain('1 selected');
        expect(findVariantTab(page.element, 2)?.getAttribute('aria-label')).not.toContain('selected');
        await openVariant(3);
        await page.pick(['ArrowDown', ' ']);
        await page.click('Mix');
        const preview = page.element.querySelector('.dpc-live .dpc-host')?.shadowRoot?.textContent;
        expect(preview).toContain('Second selected text');
        expect(preview).not.toContain('First selected section');
        expect(native.sends).toHaveLength(0);
    });

    it.each([
        { order: [2, 3], scenario: 'inner first' },
        { order: [3, 2], scenario: 'outer first' },
        { order: [2, 3], scenario: 'independent' },
        { order: [2, 3], scenario: 'missing inner first' },
        { order: [3, 2], scenario: 'missing outer first' },
    ])('previews and applies the exact picked parts with $scenario', async ({ order, scenario }) => {
        const native = await createDesignMixFixture({ targetSession });
        onTestFinished(native.dispose);
        const missing = scenario.startsWith('missing');
        const independent = scenario === 'independent';
        const title = '<header data-component="title">Replacement headline</header>';
        const hero = '<main data-component="hero"><p>Replacement hero</p>'
            + (missing || independent ? '' : '<header data-component="title">Draft headline</header>') + '</main>';
        const original = work('Default');
        original.frames[frameId]!.layerTree = importDesignHtml('<footer>Anchor</footer>'
            + (independent ? '<header data-component="title">Original headline</header>' : '')
            + '<main data-component="hero">'
            + (independent ? '' : '<header data-component="title">Original headline</header>') + '</main>');
        native.rows.set('destination', original);
        native.titles.set('destination', 'Pricing');
        for (const [id, markup] of [['first', title], ['second', hero]] as const) {
            const source = work('Default');
            source.frames[frameId]!.layerTree = importDesignHtml(markup);
            native.rows.set(id, source);
        }
        const variants = ['destination', 'first', 'second'].map((artifactId, index) => {
            const source = pinned(artifactId);
            return { index, status: 'completed', results: { variant: {
                variant: { ...source.ref, revision: source.revision }, frameIds: [frameId],
            } } };
        });
        let receipt: unknown;
        const page = await mountJourney(runId, {
            executeAction: (async (id: string, input: unknown) => {
                if (id === WORKFLOW_RUN_GET_ACTION_ID_V1) return get({ finished: true, output: { variants } });
                if (id === DESIGN_ACTION_IDS.settings) return { preferences: {} };
                if (id === DESIGN_ACTION_IDS.mixApply) {
                    receipt = await native.invoke(id, input as Parameters<typeof native.invoke>[1]);
                    return receipt;
                }
                return native.executeNative(id, input);
            }) as NonNullable<import('@happier-dev/plugin-sdk/ui').PluginUiHostApi['executeAction']>,
        });
        await page.click('Select parts');
        await page.pick(['ArrowDown', ' ']);
        for (const index of order) {
            await act(async () => findVariantTab(page.element, index)!.click());
            await page.pick(['ArrowDown', ' ']);
        }
        await page.click('Mix');
        expect(native.rows.get('destination')).toEqual(original);
        if (missing) {
            expect(page.element.querySelector('[role="alert"]')?.textContent).toContain('The selected layer is missing.');
            for (const index of [1, 2, 3]) {
                expect(findVariantTab(page.element, index)?.getAttribute('aria-label')).toContain('1 selected');
            }
            await page.click('Remove title');
            await page.click('Mix');
        }
        const drawing = page.element.querySelector('.dpc-live .dpc-host')?.shadowRoot;
        expect(drawing?.querySelector('main > p')?.textContent).toBe('Replacement hero');
        expect(drawing?.querySelector(independent ? 'header' : 'main header')?.textContent)
            .toBe(missing ? undefined : 'Replacement headline');
        await page.click('Apply to Pricing');
        expect(native.revisions.get('destination')?.bodyVersion).toBe(2);
        const saved = native.rows.get('destination')!.frames[frameId]!.layerTree;
        const mappings = (receipt as { mappings: { insertedNodeId: string }[] }).mappings;
        expect(mappings).toHaveLength(missing ? 1 : 2);
        expect(mappings.map(({ insertedNodeId }) => saved.nodes[insertedNodeId])
            .map(node => node?.kind === 'element' ? node.tag : undefined).sort())
            .toEqual(missing ? ['main'] : ['header', 'main']);
        const text = Object.values(saved.nodes).flatMap(node => node.kind === 'text' ? [node.text] : []);
        expect(text.sort()).toEqual(missing ? ['Anchor', 'Replacement hero'] : ['Anchor', 'Replacement headline', 'Replacement hero']);
    });

    it.each([
        ['data-component', 1], ['data-component', 2], ['data-name', 1], ['data-name', 2],
    ] as const)('keeps two selected titles matched by %s with variant %s picked first', async (attribute, first) => {
        const { native, hostApi, applied } = await mixedDesigns();
        for (const [artifact, text] of [['destination', 'Yearly title'], ['first', 'Monthly title']] as const) {
            native.rows.get(artifact)!.frames[frameId]!.layerTree = importDesignHtml(`<header ${attribute}="title">${text}</header>`);
        }
        const card = await mountJourney(runId, hostApi);
        for (const index of [first, 3 - first]) {
            await act(async () => findVariantTab(card.element, index)!.click());
            if (index === first) await card.click('Select parts');
            await card.pick(['ArrowDown', ' ']);
        }
        await card.click('Mix');
        const drawing = card.element.querySelector('.dpc-live .dpc-host')?.shadowRoot;
        const expected = first === 1 ? ['Yearly title', 'Monthly title'] : ['Monthly title', 'Yearly title'];
        expect([...drawing?.querySelectorAll('header') ?? []].map(node => node.textContent)).toEqual(expected);
        await card.click('Build this');
        const sent = DesignFrameV1Schema.parse((await deliveredFrame(native)).bundle.destination.frame);
        const destination = first === 1 ? 'destination' : 'first';
        const chosen = native.rows.get(destination)!.frames[frameId]!.layerTree.roots[0]!;
        expect(sent.layerTree.roots[0]).toBe(chosen);
        await card.click(first === 1 ? 'Apply to Pricing' : 'Apply to First');
        expect(applied).toEqual([expect.objectContaining({ variants: [expect.objectContaining({
            selections: [expect.objectContaining({ target: { kind: 'insert', parentId: null, index: 1 } })],
        })] })]);
        expect(native.rows.get(destination)!.frames[frameId]!.layerTree).toEqual(sent.layerTree);
    });

    it('uses the Mix destination modes for the keyboard control and preview', async () => {
        const { native, hostApi } = await mixedDesigns();
        for (const artifactId of ['destination', 'first'] as const) {
            const drawing = native.rows.get(artifactId)!;
            drawing.frames[frameId]!.modeId = artifactId === 'destination' ? 'dark' : 'light';
            const prefix = artifactId === 'destination' ? '' : 'Source ';
            drawing.themeModes = [
                { id: 'light', name: `${prefix}Day`, kind: 'light', tokens: { '--sc-mix': '#fff' } },
                { id: 'dark', name: `${prefix}Night`, kind: 'dark', tokens: { '--sc-mix': '#123' } },
            ];
            DesignWorkV1Schema.parse(drawing);
        }
        const card = await mountJourney(runId, hostApi);
        await card.click('Select parts');
        await card.pick(['ArrowDown', ' ']);
        await act(async () => findVariantTab(card.element, 2)!.click());
        await card.pick(['ArrowDown', ' ']);
        await card.click('Mix');
        expect(card.element.textContent).toContain('Apply to Pricing');
        const radios = () => [...card.element.querySelectorAll<HTMLButtonElement>('[role=radio]')];
        const checked = () => radios().find(radio => radio.getAttribute('aria-checked') === 'true');
        expect.soft(radios().map(radio => radio.getAttribute('aria-label'))).toEqual(['Day', 'Night']);
        expect.soft(checked()?.getAttribute('aria-label')).toBe('Night');
        await act(async () => checked()?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true })));
        expect(checked()?.getAttribute('aria-label')).toBe('Day');
        const drawing = card.element.querySelector('.dpc-live .dpc-stage .dpc-host')?.shadowRoot;
        expect(drawing?.querySelector<HTMLElement>('[data-sc-frame]')?.style.getPropertyValue('--sc-mix')).toBe('#fff');
    });

    it.each([
        { applyFirst: false, otherPicks: [2, 3], keepChild: false },
        { applyFirst: true, otherPicks: [3, 2], keepChild: false },
        { applyFirst: false, otherPicks: [2, 3], keepChild: true },
        { applyFirst: true, otherPicks: [3, 2], keepChild: true },
    ])('implements the displayed Mix (applied: $applyFirst, keep child: $keepChild)', async ({ applyFirst, otherPicks, keepChild }) => {
        const refusal = { ok: false as const, errorCode: 'session_access_denied', error: 'session_access_denied',
            requestId: 'refused-implement-send' };
        let refuseSend = false;
        const native = await createDesignMixFixture({ targetSession, sessionSendRefusal: () => refuseSend ? refusal : undefined });
        const presentActionFailure = vi.fn(async ({ errorCode }: { errorCode: string }) => errorCode === 'approval_rejected'
            ? { reason: 'Approval was declined.', technicalDetails: [] }
            : { reason: 'The receiving Session denied this send.',
                nextStep: 'Restore Session access, then try again.', technicalDetails: [] });
        onTestFinished(native.dispose);
        function frameWith(markup: string) {
            const design = work('Default');
            design.frames[frameId]!.layerTree = importDesignHtml(markup);
            return design;
        }
        const original = frameWith('<header data-component="title">Old headline</header><main>'
            + (keepChild ? '<aside>Exact block</aside>' : 'Exact block') + '</main>');
        if (keepChild) {
            const main = Object.values(original.frames[frameId]!.layerTree.nodes)
                .find(node => node.kind === 'element' && node.tag === 'main');
            if (main?.kind !== 'element') throw new Error('Expected the destination container');
            main.attributes['data-component'] = 'tier';
        }
        native.rows.set('destination', original);
        native.titles.set('destination', 'Pricing');
        native.rows.set('first', frameWith(keepChild
            ? '<section data-component="tier">Inserted tier</section>' : '<section>Inserted tier</section>'));
        native.rows.set('second', frameWith('<header data-component="title">Replacement headline</header>'));
        const variants = ['destination', 'first', 'second'].map((artifactId, index) => {
            const current = pinned(artifactId);
            return { index, status: 'completed', results: { variant: {
                variant: { ...current.ref, revision: current.revision }, frameIds: [frameId],
            } } };
        });
        let handoffAttempts = 0;
        const decision = Promise.withResolvers<void>();
        const approval = { kind: 'approval_request_created', artifactId: 'send-approval', actionId: SESSION_MESSAGE_SEND_ACTION_ID_V1 };
        const displayed = new Map<string, import('@happier-dev/plugin-sdk').JsonValue>();
        const hostApi: Parameters<typeof mountJourney>[1] = {
            async deviceState(request) {
                if (request.operation === 'update') {
                    const value = displayed.get(request.key);
                    const prior = value && typeof value === 'object' && !Array.isArray(value) ? value : request.initial;
                    const next = { ...prior, ...request.set };
                    for (const field of request.unset ?? []) delete next[field];
                    displayed.set(request.key, next);
                }
                if (request.operation === 'write') displayed.set(request.key, request.value);
                return { status: 'ready', value: displayed.get(request.key) ?? null };
            },
            version: () => ({ apiVersion: '1.9.0', wireVersion: 1, methods: ['presentActionFailure'] }),
            presentActionFailure,
            async readResource(reference) {
                if (typeof reference !== 'object' || !('hostRead' in reference) || reference.hostRead !== 'approval.result'
                    || reference.input.actionId !== approval.actionId || reference.input.artifactId !== approval.artifactId) {
                    throw new Error('Unexpected Resource in this journey');
                }
                await decision.promise;
                return { bytes: new TextEncoder().encode(JSON.stringify({
                    settled: true, result: { ok: false, errorCode: 'approval_rejected', error: 'approval_rejected' },
                })), contentType: 'application/json', digest: 'sha256:fixture' };
            },
            executeAction: (async (id: string, input: unknown) => {
                if (id === WORKFLOW_RUN_GET_ACTION_ID_V1) return get({ finished: true, output: { variants } });
                if (id === DESIGN_ACTION_IDS.settings) return { preferences: {} };
                if (id === DESIGN_ACTION_IDS.mixHandoff) {
                    handoffAttempts += 1;
                    if (handoffAttempts === 1) return { kind: 'approvalPending', phase: 'send', result: approval };
                    if (handoffAttempts === 2) return { kind: 'cancelled' };
                }
                if (id === DESIGN_ACTION_IDS.mixHandoff || id === DESIGN_ACTION_IDS.mixApply) return native.invoke(id, input as Parameters<typeof native.invoke>[1]);
                return native.executeNative(id, input);
            }) as NonNullable<import('@happier-dev/plugin-sdk/ui').PluginUiHostApi['executeAction']>,
        };
        const page = await mountJourney(runId, hostApi);
        const open = async (number: number) => {
            const tab = findVariantTab(page.element, number);
            if (!tab) throw new Error('The candidate was not published');
            await act(async () => tab.click());
        };
        await page.click('Select parts');
        if (keepChild) await page.pick(['ArrowDown', 'ArrowRight', 'ArrowDown', ' ']);
        else await page.pick(['ArrowDown', 'ArrowRight', ' ']);
        for (const index of otherPicks) {
            await open(index);
            await page.pick(['ArrowDown', ' ']);
        }
        await page.click('Mix');
        const host = page.element.querySelector<HTMLElement>('.dpc-live .dpc-host');
        const drawing = host?.shadowRoot;
        if (!drawing) throw new Error('The Mix preview did not draw a frame');
        const shown = [...drawing.querySelectorAll('header, main, section')].map(node => [node.localName, node.textContent]);
        expect(shown).toEqual([['header', 'Replacement headline'], ['main', 'Exact block'], ['section', 'Inserted tier']]);

        expect(native.sends).toEqual([]);
        expect(native.rows.get('destination')).toEqual(original);
        if (applyFirst) {
            await page.click('Apply to Pricing');
            expect([...page.element.querySelectorAll('button')].map(button => button.textContent?.trim())).not.toContain('Apply to Pricing');
            expect(native.revisions.get('destination')?.bodyVersion).toBe(2);
            expect(native.sends).toEqual([]);
        }
        await page.click('Build this');
        const statusText = [...page.element.querySelectorAll('[role="status"]')].map(status => status.textContent?.trim());
        expect(statusText).toContain('Waiting for approval before it is sent.');
        expect(page.element.querySelector('.dpc-live .dpc-host')?.shadowRoot?.textContent).toContain('Replacement headline');
        expect(native.sends).toHaveLength(0);
        const mixButton = (label: string) => [...page.element.querySelectorAll<HTMLButtonElement>('.dpc-acts.mix button')]
            .find(button => button.textContent?.trim() === label)!;
        const pendingBuild = mixButton('Build this');
        expect.soft(pendingBuild.disabled).toBe(true);
        expect.soft(mixButton('Back to parts').disabled).toBe(false);
        if (!applyFirst) expect.soft(mixButton('Apply to Pricing').disabled).toBe(false);
        await act(async () => pendingBuild.click());
        expect.soft(handoffAttempts).toBe(1);
        const reopened = await mountJourney(runId, hostApi);
        if (applyFirst) await act(async () => findVariantTab(reopened.element, 1)!.click());
        else await reopened.click('Mix');
        expect.soft(reopened.element.textContent).toContain('Waiting for approval before it is sent.');
        const reopenedBuild = [...reopened.element.querySelectorAll('button')]
            .find(button => button.textContent?.trim() === 'Build this')!;
        await act(async () => reopenedBuild.click());
        await act(async () => reopened.close());
        expect.soft(handoffAttempts).toBe(1);
        await act(async () => decision.resolve());
        expect(page.element.textContent).toContain('Approval was declined.');
        await page.click('Build this');
        expect(page.element.textContent).toContain('Not sent.');
        expect(drawing.textContent).toContain('Replacement headline');
        expect(native.sends).toHaveLength(0);
        refuseSend = true;
        await page.click('Build this');
        expect(presentActionFailure).toHaveBeenCalledWith(expect.objectContaining({
            errorCode: refusal.errorCode, requestId: refusal.requestId,
        }), expect.anything());
        expect(page.element.textContent).toContain('The receiving Session denied this send. Restore Session access, then try again.');
        expect(drawing.textContent).toContain('Replacement headline');
        expect(native.sends).toHaveLength(0);
        refuseSend = false;
        await page.click('Build this');
        expect(handoffAttempts).toBe(4);
        expect(native.sends).toHaveLength(1);
        const delivery = native.sends[0] as { session: unknown; input: ReturnType<typeof SessionInputHandoffInputV1Schema.parse>['input'] };
        expect(delivery.session).toEqual(targetSession);
        const opened = await native.resolveAttachment(delivery.input.attachments![0]!);
        const result = opened.attachments[0];
        if (!result || result.status !== 'ready' || !result.context) throw new Error('The receiving Agent could not open the preview');
        const envelope = JSON.parse(result.context);
        const tree = DesignFrameV1Schema.parse(envelope.bundle.destination.frame).layerTree;
        function layerText(id: string): string {
            const layer = tree.nodes[id];
            if (!layer) throw new Error('Expected the previewed layer');
            return layer.kind === 'text' ? layer.text : layer.children.map(layerText).join('');
        }
        const received = tree.roots.map(id => {
            const layer = tree.nodes[id];
            if (layer?.kind !== 'element') throw new Error('Expected the previewed structural element');
            return [layer.tag, layerText(id)];
        });
        expect(received).toEqual(shown);
        if (applyFirst) {
            expect(envelope.destination.revision).toEqual(native.revisions.get('destination'));
            expect(native.rows.get('destination')?.frames[frameId]?.layerTree).toEqual(tree);
            expect(delivery.input.text).toBe(DESIGN_BUILD_MESSAGE);
            expect(envelope.displayedSelection).toBe('refined');
            // The confirmation floats over the card, so it gives way to the person's next press.
            const confirmation = page.element.querySelector('#status');
            expect(confirmation?.textContent).toBe('Sent to your Session.');
            page.element.dispatchEvent(new Event('pointerdown', { bubbles: true }));
            expect(confirmation?.textContent).toBe('');
            await page.click('Back to parts');
            expect(findVariantTab(page.element, 2)?.getAttribute('aria-label')).not.toContain('selected');
            expect(findVariantTab(page.element, 3)?.getAttribute('aria-label')).not.toContain('selected');
            await open(1);
            await page.click('Build this');
            const fromCard = native.sends[1] as typeof delivery;
            expect(fromCard.input.text).toBe(delivery.input.text);
            expect((await deliveredFrame(native)).destination).toEqual(envelope.destination);
        } else {
            expect(native.rows.get('destination')).toEqual(original);
        }
    });
    it.each([
        ['accept', 'in view'], ['decline', 'in view'], ['decline', 'left before it was sent'], ['accept', 'left after it was sent'], ['accept', 'left before it was sent'], ['accept', 'changed before it was sent'],
    ] as const)('waits for a teammate to %s a shared Mix (%s) before offering its saved revision', async (decision, preview) => {
        const publish = Promise.withResolvers<void>();
        const held = preview === 'left before it was sent' || preview === 'changed before it was sent';
        if (!held) publish.resolve();
        const native = await createDesignMixFixture({ team: true, targetSession });
        onTestFinished(native.dispose);
        native.titles.set('destination', 'Pricing');
        for (const [artifact, text] of [['destination', 'Chosen yearly'], ['first', 'Chosen monthly'], ['second', 'Chosen weekly']] as const) {
            native.rows.get(artifact)!.frames[frameId]!.layerTree = importDesignHtml(`<header data-component="title">${text}</header>`);
        }
        const original = native.rows.get('destination');
        const outcome = { variants: ['destination', 'first', 'second'].map((artifactId, index) => {
            const source = pinned(artifactId);
            return { index, status: 'completed', results: { variant: { variant: { ...source.ref, revision: source.revision }, frameIds: [frameId] } } };
        }) };
        let receipt: ReturnType<typeof DiscussionCreateResultV1Schema.parse> | undefined;
        let decided: ReturnType<typeof DocEditDecisionResultV1Schema.parse> | undefined;
        let watch: Parameters<import('@happier-dev/plugin-sdk/ui').PluginUiHostApi['watchResource']>[1] | undefined;
        const readDiscussion = () => {
            if (!receipt) throw new Error('Review has no published proposal to open');
            return { v: 1 as const, serverId: targetSession.serverId, discussionId: receipt.discussion.id,
                messages: [decided ? { ...receipt.firstMessage, docEditProposalDispositionV1: decided.docEditProposalDispositionV1 } : receipt.firstMessage],
                hasMoreOlder: false, messageSeq: 1, incomplete: false };
        };
        const deviceValues = new Map<string, import('@happier-dev/plugin-sdk').JsonValue>();
        let displayed: unknown;
        const page = await mountJourney(runId, {
            async watchResource(reference, listener) {
                if (typeof reference !== 'string' && 'hostRead' in reference && reference.hostRead === 'discussion.get') watch = listener;
                return { subscriptionId: 'mix-review', dispose() {} };
            },
            deviceState: async request => {
                const key = request.operation === 'remove' ? `contribution:${request.key}` : `${request.scope ?? 'contribution'}:${request.key}`;
                if (request.operation === 'read') return { status: 'ready', value: deviceValues.get(key) ?? null };
                if (request.operation === 'write') {
                    displayed = request.value;
                    deviceValues.set(key, request.value);
                }
                if (request.operation === 'update') {
                    const value = deviceValues.get(key);
                    const prior = value && typeof value === 'object' && !Array.isArray(value) ? value : request.initial;
                    deviceValues.set(key, { ...prior, ...request.set });
                }
                if (request.operation === 'remove') deviceValues.delete(key);
                return { status: 'ready', value: null };
            },
            executeAction: (async (id: string, input: unknown) => {
                if (id === WORKFLOW_RUN_GET_ACTION_ID_V1) return get({ finished: true, output: outcome });
                if (id === DESIGN_ACTION_IDS.settings) return { preferences: {} };
                if (id === 'discussion.list') return { v: 1, serverId: targetSession.serverId, nextCursor: null, incomplete: false, discussions: [] };
                if (id === 'discussion.read') return readDiscussion();
                if (id === DESIGN_ACTION_IDS.mixApply) {
                    await publish.promise;
                    const result = await native.invoke(id, input as Parameters<typeof native.invoke>[1]);
                    if (!result || typeof result !== 'object' || !('result' in result)) throw new Error('Shared Mix did not publish a proposal');
                    receipt = DiscussionCreateResultV1Schema.parse(result.result);
                    return result;
                }
                if (id === DESIGN_ACTION_IDS.mixHandoff) return native.invoke(id, input as Parameters<typeof native.invoke>[1]);
                return native.executeNative(id, input);
            }) as NonNullable<import('@happier-dev/plugin-sdk/ui').PluginUiHostApi['executeAction']>,
        });
        await page.click('Select parts');
        await page.pick(['ArrowDown', ' ']);
        const second = [...page.element.querySelectorAll<HTMLButtonElement>('[role=tab]')][1];
        expect(second).toBeDefined();
        await act(async () => second?.click());
        await page.pick(['ArrowDown', ' ']);
        await page.click('Mix');
        await page.click('Propose');
        if (preview === 'left after it was sent') {
            await page.click('Back to parts');
            expect(page.element.textContent).toContain('1 change proposed for Pricing');
        } else if (held) {
            await act(async () => findVariantTab(page.element, 2)!.click());
            expect(page.element.textContent).not.toContain('Back to parts');
            if (preview === 'changed before it was sent') {
                await act(async () => findVariantTab(page.element, 3)!.click());
                await page.pick(['ArrowDown', ' ']);
            }
            await page.click('Mix');
            await act(async () => publish.resolve());
            expect(page.element.textContent).toContain('1 change proposed for Pricing');
        }
        expect(native.sends).toEqual([]);
        expect(native.rows.get('destination')).toEqual(original);
        expect(receipt).toBeDefined();
        if (!receipt) return;
        if (preview === 'in view') expect([...page.element.querySelectorAll('button')].map(button => button.textContent?.trim())).not.toContain('Apply to Pricing');
        await page.click('Review');
        expect(watch).toBeUndefined();
        const received = await designProposalActions[DESIGN_ACTION_IDS.proposalsDecide].run({
            proposalRef: receipt.firstMessage.messageRef,
            ...(decision === 'accept' ? { decision, expectedRevision: pinned('destination').revision } : { decision }),
        }, { accountScope: { serverId: targetSession.serverId, accountId: 'teammate' }, signal: new AbortController().signal,
            services: { decideCanvasEditProposal: ((input, prepare) => executeCanvasEditDecisionV1(input, {
                serverId: targetSession.serverId, serverIdentityId: targetSession.serverId, surface: 'ui', authority: 'present_user',
            }, {
                async readDiscussion() { return readDiscussion(); },
                async accept({ proposalRef, expectedRevision }, admitted) {
                    if (!admitted) throw new Error('The saved Mix proposal did not reach decision admission');
                    const current = native.rows.get('destination')!;
                    const revision = native.revisions.get('destination')!;
                    expect(revision).toEqual(expectedRevision);
                    const next = prepare(admitted, { header: { kind: current.kind }, body: JSON.stringify(current), revision });
                    if (typeof next !== 'string') throw new Error('Expected the composed inline Work');
                    native.advance('destination', DesignWorkV1Schema.parse(JSON.parse(next)));
                    return { proposalRef, docEditProposalDispositionV1: { state: 'accepted', acceptedRevision: native.revisions.get('destination')!,
                        decidedBy: { accountId: 'teammate', atMs: 42 } } };
                },
                async decline({ proposalRef }) {
                    return { proposalRef, docEditProposalDispositionV1: { state: 'declined', decidedBy: { accountId: 'teammate', atMs: 42 } } };
                },
            })) satisfies NonNullable<PluginAccountActionContext['services']['decideCanvasEditProposal']> },
        } as unknown as PluginAccountActionContext);
        decided = DocEditDecisionResultV1Schema.parse(received);
        await act(async () => window.dispatchEvent(new Event('focus')));
        expect(native.sends).toEqual([]);
        if (decision === 'decline') {
            expect(native.rows.get('destination')).toEqual(original);
            // Declining a Mix that was left keeps the one opened since.
            if (preview === 'in view') await page.click('Mix');
            else expect(page.element.textContent).toContain('Back to parts');
            expect(native.proposals).toHaveLength(1);
        } else {
            const saved = native.rows.get('destination')!.frames[frameId]!.layerTree;
            expect(saved.roots[0]).toBe(original!.frames[frameId]!.layerTree.roots[0]);
            expect(Object.values(saved.nodes).flatMap(node => node.kind === 'text' ? [node.text] : []).sort())
                .toEqual(['Chosen monthly', 'Chosen yearly']);
            expect(displayed).toMatchObject({ revision: native.revisions.get('destination') });
            if (preview === 'left after it was sent') await act(async () => findVariantTab(page.element, 1)!.click());
            if (preview === 'changed before it was sent') {
                expect([...page.element.querySelectorAll('button')].map(button => button.textContent?.trim())).toContain('Propose');
                return;
            }
            await page.click('Build this');
            expect(native.sends).toHaveLength(1);
            const sent = native.sends[0] as { input: ReturnType<typeof SessionInputHandoffInputV1Schema.parse>['input'] };
            expect(sent.input.text).toBe(DESIGN_BUILD_MESSAGE);
            const resolved = (await native.resolveAttachment(sent.input.attachments![0]!)).attachments[0];
            expect(resolved?.status).toBe('ready');
            if (resolved?.status !== 'ready' || !resolved.context) return;
            expect(JSON.parse(resolved.context)).toMatchObject({
                destination: { revision: native.revisions.get('destination') },
                displayedSelection: 'refined', variants: [],
            });
            expect(JSON.parse(resolved.context)).not.toHaveProperty('unsaved');
        }
    });

});
