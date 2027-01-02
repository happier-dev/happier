// @vitest-environment jsdom

import * as React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { View } from 'react-native';
import { afterEach, expect, it, vi } from 'vitest';

import {
  installWebLayoutBridge,
  measureWebLayout,
} from '@/dev/testkit/render/measureWebLayout';

vi.mock('react-native', async () => vi.importActual('react-native-web'));
vi.mock('react-native-unistyles', async () =>
  (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock(),
);
vi.mock('@/text', async () =>
  (await import('@/dev/testkit/mocks/text')).createTextModuleMock(),
);

installWebLayoutBridge();

let root: Root | null = null;
let host: HTMLElement | null = null;

afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  host?.remove();
  host = null;
});

/**
 * A card drawn with no number column (the Sentence view's Workflow options) on a phone's grid sits on its
 * host's edge, like the sentence above it. WF-REDESIGN 11-17: at 390 it ran full-bleed (x≈0).
 */
it("keeps a card with no number column on its host's edge on a phone grid", async () => {
  const { WorkflowCardGutterRow, WorkflowKindCard } =
    await import('./WorkflowKindCard');
  const { WorkflowDocumentGridContext } =
    await import('./workflowEditorStyles');
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () =>
    root!.render(
      <View style={{ width: 390, paddingLeft: 18, paddingRight: 18 }}>
        <View testID="edge" style={{ height: 1 }} />
        <WorkflowDocumentGridContext.Provider value="compact">
          <WorkflowCardGutterRow icon={null}>
            <WorkflowKindCard testID="card" title="How and where it runs" />
          </WorkflowCardGutterRow>
        </WorkflowDocumentGridContext.Provider>
      </View>,
    ),
  );
  const layout = await measureWebLayout(host, {
    viewport: { width: 390, height: 600 },
    settle: (replay) => act(replay),
  });
  const edge = layout.rect('edge');
  const card = layout.rect('card');
  expect(Math.abs(card.left - edge.left)).toBeLessThanOrEqual(0.5);
  expect(Math.abs(card.right - edge.right)).toBeLessThanOrEqual(0.5);
});

/** A plugin's Action has long words of its own: on a phone both its name and its plugin's are read whole. */
it('wraps a long title and its source whole at 390 and keeps a short one on one line', async () => {
  const { WorkflowKindCard } = await import('./WorkflowKindCard');
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () =>
    root!.render(
      <View style={{ width: 390 }}>
        <WorkflowKindCard testID="long" flat title="URL eines GitHub-Issues oder eines anderen Verweises lesen" source="PRs & Issues" />
        <WorkflowKindCard testID="short" flat title="Notify me" source="Happier" />
      </View>,
    ),
  );
  const layout = await measureWebLayout(host, { viewport: { width: 390, height: 600 }, settle: (replay) => act(replay) });
  expect(layout.rect('long-title').height).toBeGreaterThan(layout.rect('short-title').height * 1.5);
  for (const id of ['long-title', 'long-source', 'short-title', 'short-source']) expect(layout.rect(id).right, id).toBeLessThanOrEqual(390);
  expect(layout.rect('long').height).toBeGreaterThan(layout.rect('long-title').height);
  expect(layout.rect('short-source').top).toBeLessThan(layout.rect('short-title').bottom);
});

/** The phone's first cards (lab wcv2 `canvas-authoring-390`): each takes the column's whole width, as its steps do. */
it("gives a first card the phone column's whole width", async () => {
  const { WorkflowCardGutterRow, WorkflowKindCard } =
    await import('./WorkflowKindCard');
  const { WorkflowDocumentGridContext } =
    await import('./workflowEditorStyles');
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () =>
    root!.render(
      <View style={{ width: 390, paddingLeft: 18, paddingRight: 18 }}>
        <View testID="edge" style={{ height: 1 }} />
        <WorkflowDocumentGridContext.Provider value="compact">
          <WorkflowCardGutterRow icon="clock" spineTo="card">
            <WorkflowKindCard testID="card" title="When it runs" />
          </WorkflowCardGutterRow>
        </WorkflowDocumentGridContext.Provider>
      </View>,
    ),
  );
  const layout = await measureWebLayout(host, {
    viewport: { width: 390, height: 600 },
    settle: (replay) => act(replay),
  });
  const edge = layout.rect('edge');
  const card = layout.rect('card');
  expect(Math.abs(card.left - edge.left)).toBeLessThanOrEqual(0.5);
  expect(Math.abs(card.right - edge.right)).toBeLessThanOrEqual(0.5);
});

/**
 * Phones recompose (DESIGN.md, the inspector label column's Option A amendment): on the phone grid a card's rows stand
 * each label above its value, so "How and where it runs" never squeezes its Machine and Folder fields to an ellipsis
 * beside a 120 px label column at 390 (FINAL-UI-WORKFLOW live 390 pair).
 */
it("stacks a card row's label above its value on the phone grid, and keeps it beside its value when wide", async () => {
  const { WorkflowCardGutterRow, WorkflowKindCard } = await import('./WorkflowKindCard');
  const { renderWorkflowCardFieldRow } = await import('./workflowCardFieldRow');
  const { WorkflowDocumentGridContext } = await import('./workflowEditorStyles');
  const { Text } = await import('@/components/ui/text/Text');
  const render = async (grid: 'compact' | 'wide') => {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => root!.render(
      <View style={{ width: grid === 'compact' ? 390 : 720, paddingLeft: 18, paddingRight: 18 }}>
        <WorkflowDocumentGridContext.Provider value={grid}>
          <WorkflowCardGutterRow icon="laptop">
            <WorkflowKindCard testID="card" title="How and where it runs" disclosure={{ expanded: true, onExpandedChange: () => {} }}>
              {renderWorkflowCardFieldRow('machine', 'Machine',
                <View testID="value" style={{ height: 32 }}><Text>Mac Studio</Text></View>)}
              {renderWorkflowCardFieldRow('folder', 'Folder',
                <View testID="next" style={{ height: 32 }}><Text>happier-web</Text></View>)}
            </WorkflowKindCard>
          </WorkflowCardGutterRow>
        </WorkflowDocumentGridContext.Provider>
      </View>,
    ));
    const layout = await measureWebLayout(host, { viewport: { width: 800, height: 600 }, settle: (replay) => act(replay) });
    const label = [...host.querySelectorAll('div')].find((node) => node.textContent === 'Machine')!.getBoundingClientRect();
    const value = layout.rect('value');
    const nextLabel = [...host.querySelectorAll('div')].find((node) => node.textContent === 'Folder')!.getBoundingClientRect();
    await act(async () => root?.unmount());
    root = null;
    host.remove();
    host = null;
    return { label, value, nextLabel };
  };
  const phone = await render('compact');
  expect(phone.value.top).toBeGreaterThanOrEqual(phone.label.bottom - 0.5);
  // A pair reads as one thing and the next pair stands clearly apart (DESIGN-7 N5).
  const withinPair = phone.value.top - phone.label.bottom;
  expect(phone.nextLabel.top - phone.value.bottom).toBeGreaterThanOrEqual(withinPair + 8);
  const wide = await render('wide');
  expect(wide.value.left).toBeGreaterThanOrEqual(wide.label.right - 0.5);
  expect(Math.abs(wide.value.top - wide.label.top)).toBeLessThan(wide.value.height);
});
