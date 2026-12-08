// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { defineUiSurface } from '@happier-dev/plugin-ui';
import {
  createPluginUiTestkit,
  createSurfaceContextFixture,
  type PluginUiTestkit,
} from '@happier-dev/plugin-sdk/testing';
import { createPluginUiRnwSemanticSurfaceAdapter } from '@happier-dev/plugin-ui/testing';
import type { TriageEntryRefV1 } from '@happier-dev/triage-protocol/v1';
import { afterEach, describe, expect, it } from 'vitest';

import { TriageSourceCommentComposer } from './sourceWrites.js';

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const ISSUE: TriageEntryRefV1 = {
  source: { pluginId: 'fixture.source', localId: 'issues' },
  kindId: 'issue',
  collisionScope: 'acme/web',
  entryId: '2490',
} as TriageEntryRefV1;
const ACTION = {
  pluginId: 'fixture.source',
  localId: 'comment-create',
} as never;

const mounted: PluginUiTestkit[] = [];
afterEach(async () => {
  for (const fixture of mounted.splice(0)) await fixture.dispose();
});

async function mount(element: React.ReactElement): Promise<PluginUiTestkit> {
  let fixture!: PluginUiTestkit;
  await act(async () => {
    fixture = await createPluginUiTestkit({
      identity: {
        instanceId: 'comment-internal',
        mountNonce: 'comment-internal',
      },
      authorPlugin: { id: 'fixture.source', version: '0.0.0' },
      surface: defineUiSurface(() => element),
      surfaceContext: createSurfaceContextFixture(),
      adapter: createPluginUiRnwSemanticSurfaceAdapter({ hostWork: true }),
      launchInput: null,
    });
  });
  mounted.push(fixture);
  return fixture;
}

describe('TriageSourceCommentComposer', () => {
  it('opens on the source in the host’s one composer and names where Send posts', async () => {
    const fixture = await mount(
      <TriageSourceCommentComposer
        action={ACTION}
        sourceName="GitHub"
        destination="acme/web#2490"
        buildInput={(body) => ({ body })}
        internal={{ anchor: ISSUE }}
      />,
    );
    expect((await fixture.getByRole('radio', { name: 'GitHub' })).state?.checked).toBe(true);
    expect(await fixture.getByRole('button', { name: 'Post to GitHub' })).toBeTruthy();
    expect(await fixture.queryByRole('switch', { name: 'Internal' })).toBeUndefined();
    expect(await fixture.queryByRole('button', { name: 'Publish comment' })).toBeUndefined();
    expect(await fixture.queryByRole('textbox', { name: 'Comment' })).toBeTruthy();
    expect(document.querySelectorAll('[role="textbox"], textarea, input')).toHaveLength(1);
  });

  it('keeps the same input and draft across both choices, and Internal posts to the item’s thread', async () => {
    const fixture = await mount(
      <TriageSourceCommentComposer
        action={ACTION}
        sourceName="GitHub"
        buildInput={(body) => ({ body })}
        internal={{ anchor: ISSUE }}
      />,
    );
    const input = document.querySelector<HTMLInputElement | HTMLTextAreaElement>('[role="textbox"], textarea, input')!;
    expect(input).not.toBeNull();
    await act(async () => {
      const prototype = input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(prototype, 'value')!.set!.call(input, 'Keep this draft');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    for (const choice of ['Internal', 'GitHub']) {
      await act(async () => fixture.press(await fixture.getByRole('radio', { name: choice })));
      expect(document.querySelector('[role="textbox"], textarea, input')).toBe(input);
      expect(input.value).toBe('Keep this draft');
    }
    await act(async () => fixture.press(await fixture.getByRole('radio', { name: 'Internal' })));
    expect(await fixture.getByRole('group', { name: 'Comments on 2490, internal' })).toBeTruthy();
    // The choice stays where the person put it after an Internal send.
    await act(async () => fixture.press(await fixture.getByRole('button', { name: 'Send' })));
    expect((await fixture.getByRole('radio', { name: 'Internal' })).state?.checked).toBe(true);
  });

  it('says why the source cannot take a comment and disables posting to it', async () => {
    const fixture = await mount(
      <TriageSourceCommentComposer
        action={ACTION}
        sourceName="GitHub"
        buildInput={(body) => ({ body })}
        unavailableReason="GitHub needs comment permissions"
        internal={{ anchor: ISSUE }}
      />,
    );
    expect((await fixture.getByRole('button', { name: 'Post to GitHub' })).state?.disabled).toBe(true);
    await expect(fixture.getByText('GitHub needs comment permissions')).resolves.toBeDefined();
  });
});
