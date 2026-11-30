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

describe('TriageSourceCommentComposer Internal switch', () => {
  it('starts public, moves to the item’s internal host thread, and is public again after an Internal send', async () => {
    const fixture = await mount(
      <TriageSourceCommentComposer
        action={ACTION}
        sourceName="GitHub"
        buildInput={(body) => ({ body })}
        internal={{ anchor: ISSUE }}
      />,
    );
    const toggle = await fixture.getByRole('switch', { name: 'Internal' });
    expect(toggle.state?.checked).toBe(false);
    expect(
      await fixture.getByRole('textbox', { name: 'Comment' }),
    ).toBeTruthy();
    expect(
      await fixture.queryByRole('group', {
        name: 'Comments on 2490, internal',
      }),
    ).toBeUndefined();

    await act(async () => {
      await fixture.press(toggle);
    });
    expect(
      await fixture.getByRole('group', { name: 'Comments on 2490, internal' }),
    ).toBeTruthy();
    expect(
      await fixture.queryByRole('button', { name: 'Publish comment' }),
    ).toBeUndefined();

    await act(async () => {
      await fixture.press(await fixture.getByRole('button', { name: 'Send' }));
    });
    expect(
      (await fixture.getByRole('switch', { name: 'Internal' })).state?.checked,
    ).toBe(false);
    expect(
      await fixture.queryByRole('group', {
        name: 'Comments on 2490, internal',
      }),
    ).toBeUndefined();
  });

  it('keeps the same input and draft across both audience changes', async () => {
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
    for (const checked of [true, false]) {
      await act(async () => fixture.press(await fixture.getByRole('switch', { name: 'Internal' })));
      expect((await fixture.getByRole('switch', { name: 'Internal' })).state?.checked).toBe(checked);
      expect(document.querySelector('[role="textbox"], textarea, input')).toBe(input);
      expect(input.value).toBe('Keep this draft');
    }
  });

  it('shows the public source’s reason when it disables Publish comment', async () => {
    const fixture = await mount(
      <TriageSourceCommentComposer
        action={ACTION}
        sourceName="GitHub"
        buildInput={(body) => ({ body })}
        unavailableReason="GitHub needs comment permissions"
        internal={{ anchor: ISSUE }}
      />,
    );
    expect((await fixture.getByRole('button', { name: 'Publish comment' })).state?.disabled).toBe(true);
    await expect(fixture.getByText('GitHub needs comment permissions')).resolves.toBeDefined();
  });

  it('offers no switch where the source names no entry for private comments', async () => {
    const fixture = await mount(
      <TriageSourceCommentComposer
        action={ACTION}
        sourceName="GitHub"
        buildInput={(body) => ({ body })}
      />,
    );
    expect(
      await fixture.queryByRole('switch', { name: 'Internal' }),
    ).toBeUndefined();
  });
});
