import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';

const viewport = vi.hoisted(() => ({
  width: 390,
  height: 844,
  scale: 1,
  fontScale: 1,
}));

vi.mock('@/text', async () => {
  const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
  return createTextModuleMock({ translate: (key, params) => params ? `${key}:${JSON.stringify(params)}` : key });
});
vi.mock('react-native', async () => {
  const { createReactNativeWebMock } =
    await import('@/dev/testkit/mocks/reactNative');
  return createReactNativeWebMock({ useWindowDimensions: () => viewport });
});
vi.mock('react-native-unistyles', async () => {
  const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
  return createUnistylesMock();
});
// Radix owns the DOM boundary; modal custody and chrome stay real.
vi.mock('@/utils/web/radixCjs', async () => {
  const { createRadixCjsModuleMock } = await import('@/dev/testkit/mocks/radixCjs');
  return createRadixCjsModuleMock();
});

const { ModalProvider, useModal } = await import('@/modal/ModalProvider');
const { WorkflowSaveStatus } = await import('./WorkflowSaveStatus');

type ModalEntries = ReturnType<typeof useModal>['state']['modals'];

afterEach(async () => {
  await standardCleanup();
});

const draft = {
  draftId: 'local-draft',
  name: 'Review',
  version: 1 as const,
  defaults: {},
  inputs: [],
  blocks: [
    {
      kind: 'step' as const,
      id: 'review',
      document: {
        text: 'Review local changes',
        references: [],
        attachments: [],
      },
      input: [],
      result: { kind: 'text' as const },
    },
  ],
};

async function renderConflict() {
  let entries: ModalEntries = [];
  function ObserveModals() {
    entries = useModal().state.modals;
    return null;
  }
  const screen = await renderScreen(
    <ModalProvider>
      <ObserveModals />
      <WorkflowSaveStatus
        state={{
          kind: 'conflict',
          conflict: {
            currentDraft: { ...draft, draftId: 'current', name: 'Theirs' },
            currentRevision: { headerVersion: 2, bodyVersion: 3 },
          },
        }}
        localDraft={draft}
        onSaveAsCopy={() => {}}
        testIDPrefix="editor"
      />
    </ModalProvider>,
  );
  return {
    screen,
    visible: () =>
      entries.filter((entry) => 'visible' in entry && entry.visible === true),
  };
}

describe('WorkflowSaveStatus Compare width', () => {
  it('titles each card of a Store comparison with the workflow it runs', async () => {
    const { useWorkflowDraftComparison } = await import('./WorkflowSaveStatus');
    const { buildWorkflowDefinitionCandidate } = await import('@/sync/domains/workflows/workflowAuthoring');
    const ids = { review: '11111111-1111-4111-8111-000000000001', ship: '11111111-1111-4111-8111-000000000002' };
    const call = (id: string, workflowRef: string) => ({ kind: 'workflow' as const, id, workflowRef, input: {} });
    const content = (title: string, blocks: readonly ReturnType<typeof call>[] = []) => ({ title, automations: [],
      definition: { ...buildWorkflowDefinitionCandidate(draft), blocks: [...draft.blocks, ...blocks] } });
    const comparison: NonNullable<Parameters<typeof useWorkflowDraftComparison>[0]['comparison']> = {
      basis: 'storeCopy', currentRevision: null,
      localDraft: { ...draft, blocks: [call('first', ids.review)] },
      currentDraft: { ...draft, blocks: [call('first', ids.review), call('second', ids.ship)] },
      bundle: { automations: { local: [], current: [] }, members: [
        { key: '21111111-1111-4111-8111-000000000001', definitionId: ids.review,
          local: content('Review'), current: content('Review', [call('inner', ids.ship)]) },
        { key: '21111111-1111-4111-8111-000000000002', definitionId: ids.ship, current: content('Ship it') },
      ] },
    };
    function StoreCompare() {
      useWorkflowDraftComparison({ title: 'Compare', testIDPrefix: 'bundle', onRequestClose: () => {}, comparison });
      return null;
    }
    const screen = await renderScreen(<ModalProvider><StoreCompare /></ModalProvider>);
    const text = screen.getTextContent();
    expect(text).not.toContain('workflows.page.blocks.menuRun');
    const cards = (map: string) => screen.tree.root.findAll(node => typeof node.type === 'string'
      && String(node.props.testID ?? '').startsWith(`${map}-map`) && typeof node.props.accessibilityLabel === 'string')
      .map(node => String(node.props.accessibilityLabel).split(',')[0]);
    expect(cards('bundle-comparison-sheet')).toEqual(expect.arrayContaining(['Review', 'Ship it']));
    expect(cards(`bundle-comparison-sheet-member:${ids.review}`)).toContain('Ship it');
  });

  it('links named member prompt and trigger differences to the shared comparison map', async () => {
    const { useWorkflowDraftComparison } = await import('./WorkflowSaveStatus');
    const { buildWorkflowDefinitionCandidate } = await import('@/sync/domains/workflows/workflowAuthoring');
    const definition = buildWorkflowDefinitionCandidate(draft);
    const unchanged = { ...draft.blocks[0]!, id: 'ship', name: 'Ship' };
    const notify = (channel: string) => ({ kind: 'action' as const, id: 'notify', name: 'Notify',
      actionId: 'notifications.notify_me', input: { releaseChannel: { kind: 'literal' as const, value: channel } } });
    const event = (sourceContractVersion: number) => ({ kind: 'pluginEvent' as const,
      eventRef: { pluginId: 'example.release', localId: 'release-ready' }, sourceContractVersion });
    const weekdayReview = (timezone: string) => ({ name: 'Weekday signoff', triggers: [{ kind: 'schedule' as const,
      schedule: { kind: 'cron' as const, scheduleExpr: '0 15 * * 1-5', everyMs: null, timezone } }] });
    const memberId = 'cda7fbaa-46e6-41f0-81d1-e54284cac59a';
    const comparison: NonNullable<Parameters<typeof useWorkflowDraftComparison>[0]['comparison']> = {
        basis: 'storeCopy', localDraft: draft, currentDraft: draft, currentRevision: null,
        bundle: { automations: { local: [], current: [] }, members: [{
        key: 'bab76a8d-4c54-4b79-9af0-ef328db3498c', definitionId: memberId,
        local: { title: 'Release checklist', definition: { ...definition, blocks: [...definition.blocks, unchanged, notify('Preview')] }, automations: [
          { name: 'Daily review', triggers: [{ kind: 'schedule', schedule: { kind: 'once', scheduledAt: 1800000000000 } }] },
          { name: 'Release event', triggers: [event(11)] },
          weekdayReview('Europe/Amsterdam'),
        ] },
        current: { title: 'Release checklist', definition: { ...definition, blocks: [{ ...draft.blocks[0]!,
          document: { ...draft.blocks[0]!.document, text: 'Check the release' } }, unchanged, notify('Production')] }, automations: [
          { name: 'Daily review', triggers: [{ kind: 'schedule', schedule: { kind: 'once', scheduledAt: 1800100000000 } }] },
          { name: 'Release event', triggers: [event(12)] },
          weekdayReview('America/New_York'),
        ] },
        }], prompts: [{
          key: '2c3920a8-39d3-4f48-9841-ef23be816028', locallyModified: true,
          local: { title: 'Review guide', markdown: 'Follow my team’s review steps.' },
          current: { title: 'Review guide', markdown: 'Read the new reviewer handbook.' },
        }] },
      };
    function StoreCompare() {
      useWorkflowDraftComparison({ title: 'Compare', testIDPrefix: 'bundle', onRequestClose: () => {}, comparison });
      return null;
    }
    const screen = await renderScreen(<ModalProvider><StoreCompare /></ModalProvider>);
    expect(screen.getTextContent()).toContain('Release checklist');
    expect(screen.getTextContent()).toContain('Review local changes');
    expect(screen.getTextContent()).toContain('Check the release');
    expect(screen.getTextContent()).toContain('Daily review');
    const prompt = 'bundle-comparison-sheet-prompt:2c3920a8-39d3-4f48-9841-ef23be816028';
    expect(screen.findByTestId(prompt)?.findAll(node => node.props.children === 'workflows.page.saveStatus.yourEdits').length).toBeGreaterThan(0);
    expect(screen.findByTestId(`${prompt}-yours`)?.props.children).toContain('Follow my team’s review steps.');
    expect(screen.findByTestId(`${prompt}-saved`)?.props.children).toContain('Read the new reviewer handbook.');
    const prefix = `bundle-comparison-sheet-member:${memberId}`;
    expect(screen.findByTestId(`${prefix}-automation:0-yours`)?.props.children)
      .not.toEqual(screen.findByTestId(`${prefix}-automation:0-saved`)?.props.children);
    expect(screen.findByTestId(`${prefix}-automation:1-yours`)?.props.children).toContain('11');
    expect(screen.findByTestId(`${prefix}-automation:1-saved`)?.props.children).toContain('12');
    expect(screen.findByTestId(`${prefix}-automation:2-yours`)?.props.children).toContain('Europe/Amsterdam');
    expect(screen.findByTestId(`${prefix}-automation:2-saved`)?.props.children).toContain('America/New_York');
    expect(screen.findByTestId(`${prefix}-block:notify-field:0`)?.props.accessibilityLabel).toContain('Release Channel');
    expect(screen.findByTestId(`${prefix}-block:notify-field:0-yours`)?.props.children).toContain('Preview');
    expect(screen.findByTestId(`${prefix}-block:notify-field:0-saved`)?.props.children).toContain('Production');
    // What the Store offers was never saved here, and an untouched copy holds no edits.
    expect(screen.findByTestId(`${prefix}-block:notify-field:0-saved`)?.props.children).toContain('workflows.page.saveStatus.newerVersion');
    expect(screen.getTextContent()).toContain('workflows.page.saveStatus.compareStoreCopy');
    await screen.pressByTestIdAsync(`${prefix}-block:review-field:0`);
    // On the web the open map node is announced through `aria-current`; React Native Web drops `accessibilityState`.
    const selected = screen.findAll(node => node.props.testID === `${prefix}-map-node-review` && node.props['aria-current'] === true);
    expect(selected.length).toBeGreaterThan(0);
    const status = selected[0]!.props.accessibilityLabel.split(', ').slice(1).join(', ');
    expect(status).not.toBe('');
    expect(selected[0]!.props.accessibilityLabel).not.toContain(` · ${status}`);
    await screen.pressByTestIdAsync(`${prefix}-map-node-ship`);
    expect(screen.findByTestId(`${prefix}-block:review-field:0`)?.props['aria-pressed']).toBe(false);
    await screen.pressByTestIdAsync(`${prefix}-map-node-review`);
    expect(screen.findByTestId(`${prefix}-block:review-field:0`)?.props['aria-pressed']).toBe(true);
  });

  it('opens the comparison as a full-width bottom sheet on a phone instead of inside the status column', async () => {
    viewport.width = 390;
    const { screen, visible } = await renderConflict();
    await screen.pressByTestIdAsync('editor-compare');
    expect(screen.findByTestId('editor-comparison')).toBeNull();
    expect(visible()).toHaveLength(1);
    const [sheet] = visible();
    expect(sheet?.type === 'custom' ? sheet.chrome : null).toMatchObject({
      kind: 'card',
      phonePresentation: 'sheet',
    });
  });

  it('opens the comparison in the centred card on a wide layout, not in the header status column', async () => {
    viewport.width = 1440;
    const { screen, visible } = await renderConflict();
    await screen.pressByTestIdAsync('editor-compare');
    expect(screen.findByTestId('editor-comparison')).toBeNull();
    expect(visible()).toHaveLength(1);
    // Pressing Compare again takes the comparison down.
    await screen.pressByTestIdAsync('editor-compare');
    expect(visible()).toHaveLength(0);
  });
});
