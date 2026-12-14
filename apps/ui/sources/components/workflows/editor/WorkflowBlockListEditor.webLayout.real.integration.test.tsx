// @vitest-environment jsdom

import * as React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { View } from 'react-native';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { RPC_ERROR_CODES, RPC_METHODS } from '@happier-dev/protocol/rpc';
import { buildDeferredDaemonProjectionSections, DaemonContributionRegistryProjectionDescribeResponseSchema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';

import { installWebLayoutBridge, measureWebLayout } from '@/dev/testkit/render/measureWebLayout';
import { installSessionOpsNetworkBoundary } from '@/dev/testkit/harness/sessionOpsNetworkBoundary';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { installBrowserStorageLockBoundary } from '@/dev/testkit/harness/browserStorageLockBoundary';

/**
 * The document's geometry as a browser lays it out: real react-native-web output measured in
 * Chromium (`measureWebLayout`), never style values read back from a host renderer. Lane tests that
 * read styles passed while the live page broke (DESIGN-6 M2, DESIGN-7 M2).
 */

vi.mock('react-native', async () => vi.importActual('react-native-web'));
// Select Metro's browser implementation; the editor and its focus owner stay real.
vi.mock('@/components/ui/forms/MultiTextInput', async () => import('@/components/ui/forms/MultiTextInput.web'));
vi.mock('expo-crypto', async () => ({ randomUUID: (await import('node:crypto')).randomUUID }));
// A phone browser: the primary pointer is a finger (no hover). This is the platform boundary the
// shared pointer owner reads and subscribes to as the screen mounts.
const pointer = vi.hoisted(() => ({ coarse: true }));
const originalMatchMedia = Object.getOwnPropertyDescriptor(window, 'matchMedia');
const fallbackMatchMedia = typeof window.matchMedia === 'function' ? window.matchMedia.bind(window) : null;
// Hardware media queries are the browser boundary. Pointer classification and
// the shared interactive-target policy execute for real beneath it.
Object.defineProperty(window, 'matchMedia', { configurable: true, value: (query: string): MediaQueryList => ({
    matches: query === '(pointer: coarse)' || query === '(hover: none)' ? pointer.coarse
        : query === '(pointer: fine)' || query === '(hover: hover)' ? !pointer.coarse : fallbackMatchMedia?.(query).matches ?? false,
    media: query, onchange: null, addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => true,
}) });
vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});
vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    return createExpoRouterMock().module;
});
const restoreBrowserStorageLock = installBrowserStorageLockBoundary();
// The catalog now reads the selected Machine through admitted Action discovery. Serve its real
// protocol at the network boundary; the catalog, Account admission and projection loader stay real.
const network = await installSessionOpsNetworkBoundary();
await loadSyncSingletonForTests();
let serverId: string;
afterAll(async () => {
    await network.dispose();
    restoreBrowserStorageLock();
    if (originalMatchMedia) Object.defineProperty(window, 'matchMedia', originalMatchMedia);
    else Reflect.deleteProperty(window, 'matchMedia');
});

// Owners that size themselves from `onLayout` read the browser's boxes (names sized to their words).
installWebLayoutBridge();
// Source collection owns the cold editor graph; the case clock measures the actual interaction/layout.
await import('./WorkflowBlockListEditor');
const settle = (replay: () => Promise<void>) => act(replay);

let root: Root | null = null;
let host: HTMLElement | null = null;

afterEach(async () => {
    await act(async () => root?.unmount());
    root = null;
    host?.remove();
    host = null;
    const { disconnectActiveServerConnection } = await import('@/sync/runtime/orchestration/connectionManager');
    await disconnectActiveServerConnection();
});

const AGENT_TARGET = { kind: 'agent' as const, identity: { pluginId: 'happier.agent.claude', localId: 'claude' } };
const MACHINE_SCOPE = { kind: 'machine' as const, machineId: 'machine-1', serverId: 'server-a', directory: '/repo', machineHomeDir: '/Users/me' };

function step(id: string, name: string, text: string) {
    return { kind: 'step' as const, id, name, document: { text, references: [], attachments: [] }, input: [], result: { kind: 'text' as const } };
}

async function applyHomeFixture() {
    network.resetRequests();
    const deferred = buildDeferredDaemonProjectionSections(DaemonContributionRegistryProjectionDescribeResponseSchema.parse({
        protocolVersion: 1, projectionDigest: 'b'.repeat(64),
        projection: { v: 2, generation: 1, installedPackagesById: {}, actionsById: {}, agentsById: {}, familiesById: {} },
    }));
    network.setHttpResponder(async input => new URL(String(input)).pathname === '/v1/account/encryption'
        ? Response.json({ mode: 'plain', updatedAt: 1 }) : null);
    network.setRpcAckResponder(async request => {
        if (request.method !== RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) {
            return { ok: false, error: 'Unsupported fixture RPC', errorCode: RPC_ERROR_CODES.METHOD_NOT_FOUND };
        }
        const read = (request.payload as Readonly<{ sectionRead?: { digest: string; offset: number; includeDigests?: readonly string[] } }>).sectionRead;
        return { ok: true, result: read ? deferred.read(read.digest, read.offset, read.includeDigests) : deferred.manifest };
    });
    const home = await network.addHome('https://blocklist-layout.test', 'account-a');
    serverId = home.id;
    MACHINE_SCOPE.serverId = serverId;
    const { upsertAndActivateServer } = await import('@/sync/domains/server/serverRuntime');
    const { restoreConnectionToActiveServer } = await import('@/sync/runtime/orchestration/connectionManager');
    await upsertAndActivateServer({ serverUrl: home.serverUrl });
    await restoreConnectionToActiveServer({ token: home.token });
    const { clearDaemonMergedProjectionCacheForTests } = await import('@/agents/backendCatalog/loadDaemonMergedProjectionInputs');
    clearDaemonMergedProjectionCacheForTests();
}

async function renderDocument(blocks: readonly unknown[], width: number, selectedBlockId: string | null = null, documentGrid: 'wide' | 'compact' = 'wide',
    overrides: Record<string, unknown> = {}) {
    await applyHomeFixture();
    const editor = await import('./WorkflowBlockListEditor');
    const { WorkflowDocumentGridContext } = await import('./workflowEditorStyles');
    const drafts = await import('@/sync/domains/workflows/workflowEditorDraft');
    const edits = await import('@happier-dev/protocol/workflows/workflowDefinitionEditV1');
    const authoring = await import('@/sync/domains/workflows/workflowAuthoring');
    const custody = await import('@/components/sessions/authoring/authoringComposerCustody');
    const draft = edits.setWorkflowDefaultField(
        drafts.createWorkflowEditorDraft({ draftId: 'draft-1', name: 'Release', blocks: blocks as never }),
        'agentTarget', AGENT_TARGET,
    );
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => {
        root!.render(React.createElement(WorkflowDocumentGridContext.Provider, { value: documentGrid }, React.createElement(View, { style: { width } }, React.createElement(editor.WorkflowBlockListEditor, {
            draft, list: { kind: 'root' }, blocks: draft.blocks, depth: 0,
            composerScope: { ...MACHINE_SCOPE, serverId },
            composerCustody: custody.createWorkflowAuthoringComposerCustody(draft.draftId),
            selectedBlockId,
            validation: authoring.validateWorkflowEditorDraft(draft),
            onChange: () => {}, onSelect: () => {}, onCustomize: () => {}, ...overrides,
        }))));
    });
    return host;
}

/** Where a block's heading starts reading: its ordinal ring (a leaf) or kind mark (a container). */
function headingMark(layout: Awaited<ReturnType<typeof measureWebLayout>>, labelTestId: string) {
    return layout.rects.get(`${labelTestId}-ordinal`)?.[0] ?? layout.rect(`${labelTestId}-ordinal-mark`);
}

const centre = (rect: Readonly<{ top: number; height: number }>) => rect.top + rect.height / 2;
/** A lane caption's line (the meta type role, web). */
const LANE_LINE = 16;

async function measureRhythm(width: number, documentGrid: 'wide' | 'compact') {
    const container = await renderDocument([
        step('gather', 'Gather changes', 'Gather the changes since the last tag.'),
        // A non-default edge names itself in its gap; the default one says nothing (lab E1).
        { ...step('write', 'Write changelog', 'Write the changelog.'), runWhen: 'always' },
        { kind: 'if', id: 'gate', when: { kind: 'exists', value: { kind: 'result', producer: { blockId: 'write', scope: { kind: 'current' } }, path: [] } },
            then: [step('fix', 'Fix it', 'Fix one thing.')], otherwise: [] },
    ], width, null, documentGrid);
    return measureWebLayout(container, { viewport: { width, height: 1600 }, texts: ['Either way', 'If it succeeds'], settle });
}

function expectDocumentRhythm(layout: Awaited<ReturnType<typeof measureWebLayout>>, range: Readonly<{ min: number; max: number }>) {
    expect(layout.textRects('If it succeeds')).toHaveLength(0);
    const [caption] = layout.textRects('Either way');
    for (const [card, next, edgeCaption] of [
        ['workflow-editor-step-gather-card', 'workflow-editor-step-write-label', caption],
        ['workflow-editor-step-write-card', 'workflow-editor-if-gate-label', undefined],
    ] as const) {
        const cardBottom = layout.rect(card).bottom;
        const mark = headingMark(layout, next);
        // Card to the next heading reads as one step of the document's rhythm (lab P1 ≈ 45 px with
        // its "Returns" line), not a stacked band per edge (DESIGN-7: 93 px).
        expect(mark.top - cardBottom).toBeGreaterThanOrEqual(range.min);
        expect(mark.top - cardBottom).toBeLessThanOrEqual(range.max);
        if (edgeCaption === undefined) continue;
        // The edge's caption sits inside that gap, clear of the card and of the heading it leads to,
        // on the name column like every other line of the block.
        expect(edgeCaption.top).toBeGreaterThanOrEqual(cardBottom + 2);
        expect(edgeCaption.bottom).toBeLessThanOrEqual(mark.top);
        expect(Math.abs(edgeCaption.left - layout.rect(next).left)).toBeLessThanOrEqual(1);
    }
}

function expectHeadingsLevel(layout: Awaited<ReturnType<typeof measureWebLayout>>) {
    // The name reads level with its ordinal (DESIGN-7 N28: about 9 px high on a phone).
    for (const id of ['gather', 'write']) {
        const ring = layout.rect(`workflow-editor-step-${id}-label-ordinal`);
        const name = layout.rect(`workflow-editor-step-${id}-label`);
        expect(Math.abs(centre(name) - centre(ring))).toBeLessThanOrEqual(2);
    }
}

describe('the document rhythm, as a browser lays it out', () => {
    it('keeps a phone document at the lab rhythm, with each edge caption inside its gap (DESIGN-7 M2, N28)', async () => {
        const layout = await measureRhythm(390, 'compact');
        expectDocumentRhythm(layout, { min: 24, max: 48 });
        expectHeadingsLevel(layout);
    });

    it('keeps the desktop document at the same rhythm under a precise pointer', async () => {
        pointer.coarse = false;
        try {
            const layout = await measureRhythm(900, 'wide');
            expectDocumentRhythm(layout, { min: 20, max: 40 });
            expectHeadingsLevel(layout);
        } finally {
            pointer.coarse = true;
        }
    });
});

describe('the document grid, as a browser lays it out', () => {
    it('hangs each ordinal in the gutter so name, card and its lines share one left edge (lab E1)', async () => {
        pointer.coarse = false;
        try {
            const container = await renderDocument([
                { ...step('gather', 'Gather changes', 'Gather the changes.'), result: { kind: 'json', schema: { type: 'object', properties: { issues: { type: 'array' } } } } },
                { kind: 'action', id: 'notify', name: 'Announce it', actionId: 'notifications.notify_me', input: { message: { kind: 'literal', value: 'Ready' } },
                    onlyWhen: { kind: 'exists', value: { kind: 'result', producer: { blockId: 'gather', scope: { kind: 'current' } }, path: [] } } },
                { kind: 'loop', id: 'each', name: 'Each issue', body: [step('fix', 'Fix it', 'Fix it.')],
                    repetition: { kind: 'items', items: { kind: 'input', name: 'issues' }, execution: 'sequential', failurePolicy: 'fail_stop' } },
            ], 900);
            const layout = await measureWebLayout(container, { viewport: { width: 900, height: 1400 }, settle });
            const nameEdge = layout.rect('workflow-editor-step-gather-card').left;
            for (const id of ['workflow-editor-step-gather-label',
                'workflow-editor-action-notify-label', 'workflow-editor-action-notify-card', 'workflow-editor-action-notify-only-when',
                'workflow-editor-loop-each-label']) {
                expect(Math.abs(layout.rect(id).left - nameEdge), id).toBeLessThanOrEqual(1);
            }
            // The ordinal and a container's mark hang left of that edge, in one gutter column.
            expect(layout.rect('workflow-editor-step-gather-label-ordinal').right).toBeLessThan(nameEdge);
            expect(Math.abs(layout.rect('workflow-editor-loop-each-label-ordinal-mark').left - layout.rect('workflow-editor-step-gather-label-ordinal').left)).toBeLessThanOrEqual(1);
            // A nested list starts on its parent's edge: its ordinal hangs from the loop's name column.
            expect(Math.abs(layout.rect('workflow-editor-step-fix-label-ordinal').left - nameEdge)).toBeLessThanOrEqual(1);
        } finally {
            pointer.coarse = true;
        }
    });
});

describe('the phone List, as a browser lays it out (lab canvas-authoring-390)', () => {
    const phone = async (blocks: readonly unknown[]) => {
        const container = await renderDocument(blocks, 350, null, 'compact', { onOpenStep: () => {} });
        return { container, layout: await measureWebLayout(container, { viewport: { width: 390, height: 1600 }, settle }) };
    };
    const centreX = (rect: Readonly<{ left: number; width: number }>) => rect.left + rect.width / 2;

    it('gives every step the whole column, one short card each, with an Add on the spine between them', async () => {
        const { container, layout } = await phone([
            { ...step('find', 'Find the cause', 'Run the checks and find what broke.'), retry: { maxAttempts: 3 } },
            { kind: 'action', id: 'notify', name: 'Tell me', actionId: 'notifications.notify_me', input: { message: { kind: 'literal', value: 'Checks fixed' } } },
        ]);
        const page = container.getBoundingClientRect();
        const find = layout.rect('workflow-editor-step-find-card');
        const notify = layout.rect('workflow-editor-action-notify-card');
        for (const card of [find, notify]) {
            expect(Math.abs(card.left - page.left)).toBeLessThanOrEqual(1);
            expect(Math.abs(card.width - 350)).toBeLessThanOrEqual(1);
            expect(card.height).toBeGreaterThanOrEqual(56);
            expect(card.height).toBeLessThanOrEqual(64);
        }
        // Both names start on one edge, after marks of one size, whatever runs the step.
        expect(Math.abs(layout.rect('workflow-editor-step-find-ordinal').left - layout.rect('workflow-editor-action-notify-ordinal').left))
            .toBeLessThanOrEqual(1);
        // The spine joins the two cards and the Add sits on it, touching neither.
        const spine = layout.rects.get('workflow-editor-find-spine')![0]!;
        expect(Math.abs(spine.top - find.bottom)).toBeLessThanOrEqual(1);
        expect(Math.abs(spine.bottom - notify.top)).toBeLessThanOrEqual(1);
        const add = layout.rect('workflow-editor-insert-after-find');
        expect(Math.abs(centreX(add) - centreX(spine))).toBeLessThanOrEqual(1);
        expect(add.top).toBeGreaterThan(find.bottom);
        expect(add.bottom).toBeLessThan(notify.top);
    });

    it("hangs a step's failure steps off the spine that runs on to the next step", async () => {
        const { layout } = await phone([
            { ...step('find', 'Find the cause', 'Run the checks.'), onFailure: { then: 'stop', steps: [step('tell', 'Tell me', 'Say what broke.')] } },
            step('fix', 'Fix it', 'Fix one thing.'),
        ]);
        const find = layout.rect('workflow-editor-step-find-card');
        const tell = layout.rect('workflow-editor-step-tell-card');
        const fix = layout.rect('workflow-editor-step-fix-card');
        expect(tell.left).toBeGreaterThan(find.left);
        expect(Math.abs(tell.right - find.right)).toBeLessThanOrEqual(1);
        // Beside the lane, the line from this step reaches the gap before the next one.
        const beside = layout.rect('workflow-editor-find-failure-spine');
        expect(Math.abs(beside.top - find.bottom)).toBeLessThanOrEqual(1);
        expect(Math.abs(beside.bottom - layout.rects.get('workflow-editor-find-spine')![0]!.top)).toBeLessThanOrEqual(1);
        expect(beside.right).toBeLessThan(tell.left);
        // The lane's own Add sits clear of its last card and of the next step.
        const laneAdd = layout.rect('workflow-editor-add-stepFailure');
        expect(laneAdd.top).toBeGreaterThan(tell.bottom);
        expect(laneAdd.bottom).toBeLessThan(fix.top);
    });

    it('keeps the Adds of nested lanes apart', async () => {
        const when = { kind: 'exists', value: { kind: 'input', name: 'issues' } };
        const { layout } = await phone([{ kind: 'if', id: 'outer', name: 'If it is open', when, otherwise: [],
            then: [{ kind: 'if', id: 'inner', name: 'If it has a fix', when, otherwise: [], then: [step('deep', 'Review', 'Review it.')] }] }]);
        const [inner, outer] = layout.rects.get('workflow-editor-add-ifThen')!;
        expect(outer!.top).toBeGreaterThanOrEqual(inner!.bottom);
    });
});

describe('nesting, as a browser lays it out', () => {
    const nested = [
        { kind: 'loop', id: 'each', name: 'Each issue', repetition: { kind: 'items', items: { kind: 'input', name: 'issues' }, execution: 'sequential', failurePolicy: 'fail_stop' },
            body: [{ kind: 'if', id: 'outer', name: 'If it is open', when: { kind: 'exists', value: { kind: 'input', name: 'issues' } }, otherwise: [],
                then: [{ kind: 'if', id: 'inner', name: 'If it has a fix', when: { kind: 'exists', value: { kind: 'input', name: 'issues' } }, otherwise: [],
                    then: [step('deep', 'Review the fix', 'Review the proposed fix.')] }] }] },
    ];
    async function measureNesting(width: number, grid: 'wide' | 'compact') {
        const container = await renderDocument(nested, width, null, grid);
        const layout = await measureWebLayout(container, { viewport: { width, height: 1600 }, settle });
        const marks = [
            layout.rect('workflow-editor-loop-each-label-ordinal-mark'),
            layout.rect('workflow-editor-if-outer-label-ordinal-mark'),
            layout.rect('workflow-editor-if-inner-label-ordinal-mark'),
            layout.rect('workflow-editor-step-deep-label-ordinal'),
        ];
        const gutter = layout.rect('workflow-editor-loop-each-label').left - marks[0]!.left;
        const indents = marks.slice(1).map((mark, index) => mark.left - marks[index]!.left);
        // Each lane's fork leaves its container's spine (the mark's axis) and bends in before the lane's own marks.
        const forks = ['workflow-editor-loop-each-body-label-tick', 'workflow-editor-if-outer-then-label-tick', 'workflow-editor-if-inner-then-label-tick']
            .map((id, index) => ({ fork: layout.rect(id), parent: marks[index]!, lane: marks[index + 1]! }));
        return { gutter, indents, forks };
    }
    const axis = (rect: Readonly<{ left: number; width: number }>) => rect.left + rect.width / 2;

    it('on a phone, keeps the first level at the full gutter and steps each nested level in by half of it, spine and fork attached (owner 2026-11-23)', async () => {
        const { gutter, indents, forks } = await measureNesting(390, 'compact');
        expect(gutter).toBeGreaterThan(0);
        for (const indent of indents) expect(Math.abs(indent - gutter / 2)).toBeLessThanOrEqual(1);
        for (const { fork, parent, lane } of forks) {
            expect(Math.abs(fork.left - axis(parent))).toBeLessThanOrEqual(1);
            expect(fork.right).toBeLessThan(axis(lane));
        }
    });

    it('on the wide grid, steps every nested level in by the full gutter', async () => {
        pointer.coarse = false;
        try {
            const { gutter, indents, forks } = await measureNesting(900, 'wide');
            for (const indent of indents) expect(Math.abs(indent - gutter)).toBeLessThanOrEqual(1);
            for (const { fork, parent, lane } of forks) {
                expect(Math.abs(fork.left - axis(parent))).toBeLessThanOrEqual(1);
                expect(fork.right).toBeLessThan(axis(lane));
            }
        } finally {
            pointer.coarse = true;
        }
    });
});

describe('nested closings, as a browser lays it out (FIN-DESIGN-ACCEPT-9 P2, X1)', () => {
    const issues = { kind: 'exists', value: { kind: 'input', name: 'issues' } } as const;
    const notify = { kind: 'action', id: 'notify', name: 'Read outstanding reviews', actionId: 'notifications.notify_me',
        input: { message: { kind: 'literal', value: 'Reviews to read' } }, onlyWhen: issues };
    // A loop holding `ifs` nested named Ifs, the innermost holding one conditional Action.
    const document = (ifs: number) => {
        let lane: unknown[] = [notify];
        for (let level = ifs; level >= 1; level -= 1) {
            lane = [{ kind: 'if', id: `if${level}`, name: `Check level ${level}`, when: issues, otherwise: [], then: lane }];
        }
        return [{ kind: 'loop', id: 'each', name: 'Each item', body: lane,
            repetition: { kind: 'items', items: { kind: 'input', name: 'issues' }, execution: 'sequential', failurePolicy: 'fail_stop' } }];
    };
    async function measureClosing(ifs: number, width: number, grid: 'wide' | 'compact') {
        const container = await renderDocument(document(ifs), width, null, grid);
        const layout = await measureWebLayout(container, { viewport: { width, height: 2000 }, settle });
        const card = layout.rect('workflow-editor-action-notify-card');
        const add = layout.rect('workflow-editor-add-root');
        const joins = ['workflow-editor-loop-each-body-label-join',
            ...Array.from({ length: ifs }, (_, index) => `workflow-editor-if-if${index + 1}-then-label-join`)].map(id => layout.rect(id));
        return { layout, card, closing: add.top - card.bottom, joins };
    }

    it.each([[1440, 'wide'], [390, 'compact']] as const)('takes one closing after the innermost card at any depth at %i px', async (width, grid) => {
        pointer.coarse = grid === 'compact';
        try {
            const three = await measureClosing(2, width, grid);
            await act(async () => root?.unmount());
            host?.remove();
            const four = await measureClosing(3, width, grid);
            // One level deeper adds no closing space: every lane joins back in the innermost lane's band.
            expect(Math.abs(four.closing - three.closing)).toBeLessThanOrEqual(1);
            for (const join of four.joins) expect(Math.abs(join.top - four.joins[four.joins.length - 1]!.top)).toBeLessThanOrEqual(1);
            // That band follows the innermost lane's end inserter row, one rhythm step under the card.
            expect(four.joins[0]!.top - four.card.bottom).toBeLessThanOrEqual(40);
        } finally {
            pointer.coarse = true;
        }
    });

    it("says a block's own condition once, under its heading and above its card (X1)", async () => {
        const { layout } = await measureClosing(3, 390, 'compact');
        const lines = layout.rects.get('workflow-editor-action-notify-only-when') ?? [];
        expect(lines).toHaveLength(1);
        expect(lines[0]!.top).toBeGreaterThanOrEqual(layout.rect('workflow-editor-action-notify-label').bottom - 1);
        expect(lines[0]!.bottom).toBeLessThanOrEqual(layout.rect('workflow-editor-action-notify-card').top + 1);
    });
});

describe('the flow, as a browser lays it out', () => {
    it('joins every mark to the next with one spine, and forks a branch off it and back (lab round 1106 F1)', async () => {
        pointer.coarse = false;
        try {
            const container = await renderDocument([
                step('build', 'Check the build', 'Run the release checks.'),
                { kind: 'if', id: 'gate', name: 'If the build fails',
                    when: { kind: 'exists', value: { kind: 'result', producer: { blockId: 'build', scope: { kind: 'current' } }, path: [] } },
                    then: [step('fix', 'Fix the failures', 'Fix each failure.'), step('again', 'Check again', 'Run the checks again.')], otherwise: [] },
                step('notes', 'Write the notes', 'Write the release notes.'),
            ], 900);
            const layout = await measureWebLayout(container, { viewport: { width: 900, height: 1600 }, settle });
            const ring = (id: string) => layout.rect(`workflow-editor-step-${id}-label-ordinal`);
            const gateMark = layout.rect('workflow-editor-if-gate-label-ordinal-mark');
            const axis = (rect: Readonly<{ left: number; width: number }>) => rect.left + rect.width / 2;
            // Root: each mark's spine runs from under it to the next mark, on the marks' axis.
            for (const [from, to] of [[ring('build'), gateMark], [gateMark, ring('notes')]] as const) {
                const spine = layout.rects.get(`workflow-editor-${from === gateMark ? 'gate' : 'build'}-spine`)![0]!;
                expect(Math.abs(spine.top - from.bottom), 'starts at its mark').toBeLessThanOrEqual(1);
                expect(Math.abs(spine.bottom - to.top), 'reaches the next mark').toBeLessThanOrEqual(1);
                expect(Math.abs(axis(spine) - axis(from)), 'on the marks’ axis').toBeLessThanOrEqual(1);
            }
            // The lane forks off at its label's first line, on the If's axis, and its own marks join up.
            const label = layout.rect('workflow-editor-if-gate-then-label');
            const fork = layout.rect('workflow-editor-if-gate-then-label-tick');
            expect(Math.abs(fork.bottom - (label.top + LANE_LINE / 2))).toBeLessThanOrEqual(2);
            expect(Math.abs(fork.left - axis(gateMark))).toBeLessThanOrEqual(1);
            const inLane = layout.rects.get('workflow-editor-fix-spine')![0]!;
            expect(Math.abs(inLane.top - ring('fix').bottom)).toBeLessThanOrEqual(1);
            expect(Math.abs(inLane.bottom - ring('again').top)).toBeLessThanOrEqual(1);
            // The lane's last mark runs past its end inserter into the bend that joins the If's spine.
            const join = layout.rect('workflow-editor-if-gate-then-label-join');
            expect(Math.abs(layout.rects.get('workflow-editor-again-spine')![0]!.bottom - join.top)).toBeLessThanOrEqual(1);
            // A named If states its condition where its branch starts, once.
            const sentence = layout.rect('workflow-editor-if-gate-sentence');
            expect(sentence.top).toBeGreaterThanOrEqual(label.top - 1);
            expect(sentence.bottom).toBeLessThanOrEqual(label.bottom + 1);
            expect(layout.rects.get('workflow-editor-if-gate-sentence')).toHaveLength(1);
        } finally {
            pointer.coarse = true;
        }
    });
});

describe('a typed card, as a browser lays it out', () => {
    it('insets its foot from the bottom border as it does from the sides (DESIGN-7 N30)', async () => {
        pointer.coarse = false;
        try {
            const container = await renderDocument([
                { kind: 'action', id: 'notify', name: 'Announce it', actionId: 'notifications.notify_me', input: { message: { kind: 'literal', value: 'Release notes are ready' } } },
            ], 900);
            const { t } = await import('@/text');
            const noteLabel = t('workflows.page.blocks.actionSub');
            await vi.waitFor(() => expect(container.textContent).toContain(noteLabel));
            const layout = await measureWebLayout(container, { viewport: { width: 900, height: 900 }, texts: [noteLabel], settle });
            const card = layout.rect('workflow-editor-action-notify-card');
            const [note] = layout.textRects(noteLabel);
            expect(note).toBeDefined();
            const side = note!.left - card.left;
            const bottom = card.bottom - note!.bottom;
            expect(Math.abs(bottom - side)).toBeLessThanOrEqual(3);
        } finally {
            pointer.coarse = true;
        }
    });
});

describe('a lane, as a browser lays it out', () => {
    it('keeps a lane\'s caret and tick on its name\'s first line, right after its words (DESIGN-7 M1 d)', async () => {
        const container = await renderDocument([
            { kind: 'parallel', id: 'panel', failurePolicy: 'fail_stop', branches: [
                { id: 'one', name: 'Changelog', blocks: [step('a', 'A', 'Draft the changelog.')] },
                { id: 'two', name: 'Issues, edge cases and regressions found while preparing the release notes', blocks: [step('b', 'B', 'Check the issues.')] },
            ] },
        ], 390, null, 'compact');
        const layout = await measureWebLayout(container, { viewport: { width: 390, height: 900 }, settle });
        for (const lane of ['one', 'two']) {
            const name = layout.rect(`workflow-editor-parallel-panel-branch-${lane}-label`);
            const caret = layout.rect(`workflow-editor-parallel-panel-branch-${lane}-actions`);
            // The name's first line: its box starts at its text (no vertical padding), one caption line tall.
            const firstLine = name.top + LANE_LINE / 2;
            expect(Math.abs(centre(caret) - firstLine)).toBeLessThanOrEqual(2);
            // The lane forks off the spine into its line at the name's first line (lab round 1106 F1).
            expect(Math.abs(layout.rect(`workflow-editor-parallel-panel-branch-${lane}-label-tick`).bottom - firstLine)).toBeLessThanOrEqual(2);
            // The caret's glyph starts within a few pixels of the name's box (its button is wider than its glyph).
            expect(caret.left + (caret.width - 14) / 2 - name.right).toBeLessThanOrEqual(8);
        }
        expect(layout.rect('workflow-editor-parallel-panel-branch-two-label').height).toBeGreaterThan(LANE_LINE);
    });
});

describe('a typed card on a phone, as a browser lays it out', () => {
    it('keeps each label with its value and the pairs apart (DESIGN-7 N5)', async () => {
        const container = await renderDocument([
            { kind: 'workflow', id: 'review', name: 'Review the release', workflowRef: 'builtin:review-and-converge', input: {
                then: { kind: 'literal', value: 'report' },
                focus: { kind: 'literal', value: 'Check the release notes' },
            } },
        ], 360, null, 'compact');
        const layout = await measureWebLayout(container, { viewport: { width: 360, height: 1200 }, settle,
            texts: ['After the review', 'Report findings', 'What to focus on', 'Check the release notes'] });
        const [thenLabel] = layout.textRects('After the review');
        const [thenValue] = layout.textRects('Report findings');
        const [focusLabel] = layout.textRects('What to focus on');
        const [focusValue] = layout.textRects('Check the release notes');
        expect(thenLabel).toBeDefined();
        expect(thenValue).toBeDefined();
        expect(focusLabel).toBeDefined();
        expect(focusValue).toBeDefined();
        const withinPair = thenValue!.top - thenLabel!.bottom;
        const betweenPairs = focusLabel!.top - thenValue!.bottom;
        // The narrow card puts each value under its label (07 "Phones recompose")...
        expect(thenValue!.top).toBeGreaterThan(thenLabel!.top);
        expect(focusValue!.top).toBeGreaterThan(focusLabel!.top);
        // ...and a pair reads as one thing: the value right under its label, the next pair clearly
        // further away (lab P1), never an alternating list (DESIGN-7: 30 px within, 45 between).
        expect(withinPair).toBeLessThanOrEqual(6);
        expect(betweenPairs).toBeGreaterThanOrEqual(withinPair + 8);
    });
});

describe('a container heading on a phone, as a browser lays it out', () => {
    it('moves a long sentence under its name without a leading "·" and never cuts a token (DESIGN-7 N34)', async () => {
        const container = await renderDocument([
            { kind: 'loop', id: 'panel', name: 'Review with a panel', body: [step('lane', 'Lane', 'Review it.')],
                repetition: { kind: 'items', items: { kind: 'input', name: 'reviewEngines' }, maxConcurrent: 2 } },
        ], 390, null, 'compact');
        const layout = await measureWebLayout(container, { viewport: { width: 390, height: 900 }, settle });
        const name = layout.rect('workflow-editor-loop-panel-label');
        const meta = layout.rect('workflow-editor-loop-panel-label-meta');
        // The sentence moved beneath the name on this narrow line...
        expect(meta.top).toBeGreaterThanOrEqual(name.bottom - 2);
        // ...so it starts with its own words, not a separator, and shows its whole token.
        expect(meta.text?.trim().startsWith('·')).toBe(false);
        expect(meta.clipped).toBe(false);
    });
});

describe('selecting a step, as a browser lays it out', () => {
    it('moves nothing: the step footer carries only facts, selected or at rest (DESIGN-7 N27)', async () => {
        pointer.coarse = false;
        try {
            const blocks = [step('plain', 'Plain', 'Write the notes.'), step('next', 'Next', 'Publish them.')];
            const measureNext = async (selected: string | null) => {
                const container = await renderDocument(blocks, 900, selected);
                const layout = await measureWebLayout(container, { viewport: { width: 900, height: 900 }, settle });
                const top = layout.rect('workflow-editor-step-next-label-ordinal').top;
                await act(async () => root?.unmount());
                root = null;
                host?.remove();
                host = null;
                return top;
            };
            const atRest = await measureNext(null);
            const selected = await measureNext('plain');
            expect(selected).toBe(atRest);
        } finally {
            pointer.coarse = true;
        }
    });
});

describe('a step with issue lines, as a browser lays it out', () => {
    it('keeps the next edge caption as clear of its issue lines as of a card edge (DESIGN-9 N48)', async () => {
        pointer.coarse = false;
        try {
            const clearance = async (firstText: string, last: string) => {
                const container = await renderDocument([step('gather', 'Gather changes', firstText),
                    { ...step('write', 'Write changelog', 'Write it.'), runWhen: 'always' }], 900);
                const layout = await measureWebLayout(container, { viewport: { width: 900, height: 900 }, texts: ['Either way'], settle });
                const caption = layout.textRects('Either way')[0]!;
                const above = (layout.rects.get(last) ?? []).at(-1) ?? layout.rect(last);
                await act(async () => root?.unmount());
                root = null;
                host?.remove();
                host = null;
                return caption.top - above.bottom;
            };
            const fromCard = await clearance('Gather the changes since the last tag.', 'workflow-editor-step-gather-card');
            // An unwritten prompt is an issue: its line is the last thing the step shows.
            const fromIssue = await clearance('', 'workflow-editor-step-gather-issue');
            // A text line has no edge: its group ends with the block's own room (margins.xs), so the
            // caption clears the text by more than it clears a card's border (live: about 4 px of ink).
            expect(fromIssue).toBeGreaterThanOrEqual(fromCard + 4);
        } finally {
            pointer.coarse = true;
        }
    });
});

describe('setting a card value in a browser', () => {
    it('moves focus into the value it just opened, which says what goes in it (DESIGN-9 N5)', async () => {
        await applyHomeFixture();
        const editor = await import('./WorkflowBlockListEditor');
        const drafts = await import('@/sync/domains/workflows/workflowEditorDraft');
        const edits = await import('@happier-dev/protocol/workflows/workflowDefinitionEditV1');
        const authoring = await import('@/sync/domains/workflows/workflowAuthoring');
        const custody = await import('@/components/sessions/authoring/authoringComposerCustody');
        const initial = edits.setWorkflowDefaultField(
            drafts.createWorkflowEditorDraft({ draftId: 'draft-1', name: 'Release', blocks: [
                { kind: 'action', id: 'notify', actionId: 'notifications.notify_me', input: {} },
            ] as never }),
            'agentTarget', AGENT_TARGET,
        );
        const composerCustody = custody.createWorkflowAuthoringComposerCustody(initial.draftId);
        function Document() {
            const [draft, setDraft] = React.useState(initial);
            const [selected, setSelected] = React.useState<string | null>(null);
            return React.createElement(View, { style: { width: 900 } }, React.createElement(editor.WorkflowBlockListEditor, {
                draft, list: { kind: 'root' }, blocks: draft.blocks, depth: 0,
                composerScope: MACHINE_SCOPE, composerCustody, selectedBlockId: selected,
                validation: authoring.validateWorkflowEditorDraft(draft),
                onChange: (next: typeof draft) => setDraft(next), onSelect: setSelected, onCustomize: () => {},
            }));
        }
        host = document.createElement('div');
        document.body.appendChild(host);
        root = createRoot(host);
        await act(async () => root!.render(React.createElement(Document)));
        await vi.waitFor(() => expect(host!.querySelector('[data-testid="workflow-editor-action-notify-field-message-set"]')).not.toBeNull());
        const readySet = host.querySelector<HTMLElement>('[data-testid="workflow-editor-action-notify-field-message-set"]');
        await act(async () => { readySet!.focus(); readySet!.click(); });
        await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
        const well = host.querySelector<HTMLElement>('[data-testid="workflow-editor-action-notify-field-message-text"]');
        expect(well).not.toBeNull();
        // The pressed "+ Set" is gone; focus lands in the value, never on the page body.
        expect(document.activeElement).toBe(well);
        expect(well!.getAttribute('data-placeholder')).toBeTruthy();
    });
});
