import * as React from 'react';
import { afterEach, expect, it } from 'vitest';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { renderScreen } from '@/dev/testkit/render/renderScreen';
import { describeApprovalRequestFields } from './approvalFieldValues';
import {
  ActionApprovalFieldsCard,
  type ApprovalFieldsPresentation,
} from './ActionApprovalFieldsCard';

afterEach(standardCleanup);

const parts = [
  {
    text: 'Fathom 1.42 is out. Search that understands your codebase.',
    media: [
      {
        path: '/Users/ada/fathom/demo-1.42.mp4',
        altText: 'Screen recording of a search',
      },
    ],
  },
  {
    text: 'Also new: inline PR previews.',
    media: [{ path: 'C:\\Users\\ada\\hero-1.42.png' }],
  },
];
const presentation: ApprovalFieldsPresentation = {
  rows: [
    {
      kind: 'value',
      path: 'input.parts',
      title: 'Posts',
      value: JSON.stringify(parts),
    },
    {
      kind: 'value',
      path: 'input.visibility',
      title: 'Visibility',
      value: 'Public',
    },
  ],
  postThreads: [
    { path: 'input.parts', parts, length: { max: 280, unit: 'weighted' } },
  ],
  unrepresentable: null,
};

it.each(['card', 'page'] as const)(
  'reads a post thread as it goes out on the %s, its operand only once',
  async (anatomy) => {
    const screen = await renderScreen(
      <ActionApprovalFieldsCard
        presentation={presentation}
        anatomy={anatomy}
      />,
    );
    const thread = 'approvals.post-thread:input.parts';
    expect(screen.findAllByTestId(`${thread}-part-0`).length).toBeGreaterThan(
      0,
    );
    expect(screen.findAllByTestId(`${thread}-part-1`).length).toBeGreaterThan(
      0,
    );
    // Each part counts in the network's unit, and an attachment without alt text says so.
    expect(
      screen.findAllByTestId(`${thread}-part-0-count`).length,
    ).toBeGreaterThan(0);
    expect(
      screen.findAllByTestId(`${thread}-part-0-alt-0-described`).length,
    ).toBeGreaterThan(0);
    expect(
      screen.findAllByTestId(`${thread}-part-1-alt-0-missing`).length,
    ).toBeGreaterThan(0);
    const text = screen.getTextContent();
    // The file reads by its name on any platform's path; the parts' JSON is not a second fact beside the thread.
    expect(text).toContain('hero-1.42.png');
    expect(text).not.toContain('C:\\Users');
    expect(text).not.toContain('"text":');
    expect(text).toContain('Public');
  },
);

it('keeps the thread in view on a folded prompt card', async () => {
  const screen = await renderScreen(
    <ActionApprovalFieldsCard presentation={presentation} collapsed />,
  );
  expect(
    screen.findAllByTestId('approvals.post-thread:input.parts-part-1').length,
  ).toBeGreaterThan(0);
});

it('never shows the raw account and service ids a post is published from', async () => {
  const account = { service: { pluginId: 'happier.social', localId: 'mastodon' }, accountId: 'raw-account-id' };
  const screen = await renderScreen(
    <ActionApprovalFieldsCard
      presentation={{ ...presentation, postThreads: [{ path: 'input.parts', parts, account }] }}
      collapsed
    />,
  );
  const text = screen.getTextContent();
  expect(text).toContain('Fathom 1.42 is out.');
  expect(text).not.toContain('raw-account-id');
  expect(text).not.toContain('happier.social/mastodon');
});

it('leads a folded schedule question with its time, and names each account once, above its post', async () => {
  const account = (accountId: string) => ({ service: { pluginId: 'happier.social', localId: 'mastodon' }, accountId });
  const screen = await renderScreen(
    <ActionApprovalFieldsCard
      presentation={describeApprovalRequestFields({
        kind: 'plugin_target_action', secretInputPaths: [],
        inputFields: [
          { path: 'targets.[].account', title: 'Connected Account' },
          { path: 'targets.[].parts', title: 'Posts', preview: { kind: 'postThread', accountPaths: ['targets.[].account'] } },
          { path: 'scheduledAt', title: 'Scheduled time' }, { path: 'project.directory', title: 'Project' },
        ],
        input: { scheduledAt: 1798273800000, project: { directory: '/work/lamps' },
          targets: ['news', 'support'].map(id => ({ account: account(id), parts: [{ text: `Post by ${id}` }] })) },
      })}
      collapsed
    />,
  );
  const text = screen.getTextContent();
  expect(text).toContain('Post by support');
  expect(text).toContain('Scheduled time');
  expect(text).not.toContain('Connected Account');
});

it('keeps the time and the account of a single scheduled post in view', async () => {
  const screen = await renderScreen(
    <ActionApprovalFieldsCard
      presentation={describeApprovalRequestFields({
        kind: 'plugin_target_action', secretInputPaths: [],
        inputFields: [
          { path: 'account', title: 'Connected Account' }, { path: 'parts', title: 'Posts', preview: { kind: 'postThread' } },
          { path: 'scheduledAt', title: 'Scheduled time' }, { path: 'project.directory', title: 'Project' },
        ],
        input: { scheduledAt: 1798273800000, project: { directory: '/work/lamps' }, parts: [{ text: 'One post' }],
          account: { service: { pluginId: 'happier.social', localId: 'mastodon' }, accountId: 'news' } },
      })}
      collapsed
    />,
  );
  const text = screen.getTextContent();
  expect(text).toContain('Connected Account');
  expect(text).toContain('Scheduled time');
});
