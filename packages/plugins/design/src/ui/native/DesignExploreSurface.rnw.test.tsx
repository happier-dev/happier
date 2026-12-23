// @vitest-environment jsdom
/**
 * The Explore badge's popover over a Session composer: it edits the badge that is in the composer now, not the copy it
 * opened with, and says so when the composer refused.
 */
import { act, cloneElement, type ReactElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { JsonValue } from '@happier-dev/plugin-sdk';
import { createPluginUiTestkit, createSurfaceContextFixture, type PluginUiTestkit } from '@happier-dev/plugin-sdk/testing';
import type { ComposerSnapshotV1, RenderContext } from '@happier-dev/plugin-sdk/ui';
import { createPluginUiRnwSemanticSurfaceAdapter } from '@happier-dev/plugin-ui/testing';

import { DesignExploreAttachmentValueSchema, type DesignExploreAttachmentValue, type DesignExplorePart } from '../../artifacts/designExplore.js';
import { renderSurface } from './DesignExploreSurface.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const SESSION = { kind: 'session', sessionId: 'pricing' } as const;
const part = (name: string, designName: string, artifactId: string): DesignExplorePart => ({
  ref: { serverId: 'home', artifactId }, revision: { headerVersion: 1, bodyVersion: 3 },
  frameId: 'page', frameRevision: 1, nodeId: name.toLowerCase(), name, designName,
});
const PLANS = part('Plans', 'Plan picker', 'a2');
const HEADER = part('Header', 'Three plans', 'a1');

const pages: PluginUiTestkit[] = [];
afterEach(async () => {
  for (const page of pages.splice(0)) await act(async () => page.dispose());
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

/** A Session composer's own rules: one revision per change, and a change made against an older one is a conflict. */
async function mount(opened: DesignExploreAttachmentValue, live = opened) {
  let snapshot: ComposerSnapshotV1 = {
    revision: 7, ref: SESSION, text: 'Keep the header calm', references: [], layout: 'wrap',
    attachments: [{
      v: 1, instanceId: 'explore-1', attachment: { pluginId: 'happier.design', localId: 'mix-selection' }, key: 'explore-1',
      value: live as unknown as JsonValue,
      presentation: { typeLabel: 'Design selection', label: 'Explore' }, availability: { status: 'ready' },
    }],
    capabilities: { text: true, references: true, attachments: true, submit: true },
    state: { focused: true, editable: true, submittable: true, submitting: false, running: false },
  } as ComposerSnapshotV1;
  let beforeApply: (() => void) | undefined;
  const write = (change: Partial<ComposerSnapshotV1>) => {
    snapshot = { ...snapshot, ...change, revision: snapshot.revision + 1 };
    page.emitComposerSnapshot(SESSION, snapshot);
  };
  let page!: PluginUiTestkit;
  await act(async () => {
    page = await createPluginUiTestkit({
      identity: { instanceId: 'explore', mountNonce: 'explore-mount' },
      authorPlugin: { id: 'happier.design', version: '0.0.0' },
      surface: (context: RenderContext) => cloneElement(renderSurface(context) as ReactElement<Record<string, unknown>>, { composerRef: SESSION }),
      surfaceContext: createSurfaceContextFixture(),
      launchInput: {
        v: 1, role: 'attachmentPreview', composer: SESSION, attachmentLocalId: 'mix-selection',
        instance: { ...snapshot.attachments[0]!, value: opened },
      } as unknown as JsonValue,
      adapter: createPluginUiRnwSemanticSurfaceAdapter(),
      handlers: {
        readComposer: async () => ({ status: 'ready', snapshot }),
        watchComposer: () => undefined,
        applyComposer: async ({ transaction }) => {
          beforeApply?.();
          if (transaction.expectedRevision !== snapshot.revision) return { status: 'conflict', currentRevision: snapshot.revision };
          for (const operation of transaction.operations) {
            if (operation.kind !== 'attachment.update') throw new Error(`Unexpected ${operation.kind}`);
            write({ attachments: snapshot.attachments.map((attachment) => attachment.instanceId === operation.instanceId
              ? { ...attachment, value: operation.update.value, presentation: { ...attachment.presentation, ...operation.update.presentation } } : attachment) });
          }
          return { status: 'applied', revision: snapshot.revision };
        },
      },
    });
  });
  pages.push(page);
  const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  await settle();
  return {
    badge: () => ({ ...DesignExploreAttachmentValueSchema.parse(snapshot.attachments[0]!.value), label: snapshot.attachments[0]!.presentation.label }),
    raceWith: (change: () => void) => { beforeApply = () => { beforeApply = undefined; change(); }; },
    writeNow: write,
    press: async (role: 'button' | 'radio', name: string) => {
      const target = await page.getByRole(role, { name });
      await act(async () => page.press(target));
      await settle();
    },
    text: () => document.body.textContent ?? '',
  };
}

const EXPLORE: DesignExploreAttachmentValue = {
  intent: 'explore', mode: 'approaches', previous: { runId: '6f1c2f0e-4a53-4a7e-9a0e-0f6b6b1f7c11', round: 1 }, parts: [PLANS, HEADER],
};

describe('Design Explore popover', () => {
  it('changes the mode and removes one part, keeping the rest of the badge and what the person wrote', async () => {
    const view = await mount(EXPLORE);
    await view.press('radio', 'Styles');
    await view.press('button', 'Remove Plans from Plan picker');
    expect(view.badge()).toEqual({ ...EXPLORE, mode: 'styles', parts: [HEADER], label: 'Explore · Styles · 1 part' });
    await view.press('button', 'Remove Header from Three plans');
    expect(view.badge()).toMatchObject({ parts: [], label: 'Explore · Styles' });
  });

  it.each([
    { parts: [PLANS], remaining: [] },
    { parts: [PLANS, HEADER], remaining: [HEADER] },
  ])('provides a full phone hit area for a removable part (parts: $parts.length)', async ({ parts, remaining }) => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query === '(pointer: coarse)' || query === '(hover: none)',
    }));
    const view = await mount({ ...EXPLORE, parts });
    for (const part of parts) {
      const control = document.querySelector<HTMLElement>(
        `[role="button"][aria-label="Remove ${part.name} from ${part.designName}"]`,
      );
      expect(control).not.toBeNull();
      const frame = control!.querySelector<HTMLElement>('[data-happier-hit-area="true"]');
      expect(frame).not.toBeNull();
      const chip = getComputedStyle(control!);
      const hit = getComputedStyle(frame!);
      const hitHeight = Number.parseFloat(chip.minHeight) - Number.parseFloat(hit.top) - Number.parseFloat(hit.bottom)
        - Number.parseFloat(chip.borderTopWidth) - Number.parseFloat(chip.borderBottomWidth);
      expect(hitHeight).toBeGreaterThanOrEqual(44);
    }
    await view.press('button', 'Remove Plans from Plan picker');
    expect(view.badge().parts).toEqual(remaining);
  });

  it('edits the badge as it is now, after a part was added from the card while it was open', async () => {
    const view = await mount({ ...EXPLORE, parts: [PLANS] }, EXPLORE);
    await view.press('radio', 'Styles');
    expect(view.badge().parts).toEqual([PLANS, HEADER]);
  });

  it('says a change was not saved when the composer moved on under it', async () => {
    const view = await mount(EXPLORE);
    view.raceWith(() => view.writeNow({ text: 'Keep the header calm, please' }));
    await view.press('radio', 'Styles');
    expect(view.badge().mode).toBe('approaches');
    expect(view.text()).toContain('wasn’t saved');
    await view.press('radio', 'Styles');
    expect(view.badge().mode).toBe('styles');
    expect(view.text()).not.toContain('wasn’t saved');
  });
});
