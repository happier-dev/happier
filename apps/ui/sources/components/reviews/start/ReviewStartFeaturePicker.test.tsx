import * as React from 'react';
import { expect, it, vi } from 'vitest';

import { act, renderScreen } from '@/dev/testkit';
import { dispatchEscapeToLayerStack } from '@/keyboard/escape';
import { t } from '@/text';

import { ReviewStartFeaturePicker } from './ReviewStartFeaturePicker';
import type { ReviewStartFeatures } from './useReviewStartFeatures';

vi.mock('react-native', async () =>
  (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock(),
);

const PAGES = [['filter', 'Keep a filter'], ['find', 'Find a payment'], ['export', 'Take a month as a file']]
  .map(([name, title]) => ({ name: name!, title: title!, way: [], tests: [] }));

function Harness(props: Readonly<{ initial: ReviewStartFeatures['chosen']; pages?: ReviewStartFeatures['pages']; suggesting?: boolean; issue?: ReviewStartFeatures['issue']; faceOf?: ReviewStartFeatures['faceOf'] }>) {
  const [chosen, setChosen] = React.useState(props.initial);
  const pages = props.pages ?? PAGES;
  return <ReviewStartFeaturePicker testID="features" features={{ pages, chosen, issue: props.issue, suggesting: props.suggesting ?? false,
    add: name => setChosen(before => [...before, { name, title: pages.find(page => page.name === name)!.title, reason: 'added_by_person' }]),
    remove: name => setChosen(before => before.filter(feature => feature.name !== name)),
    faceOf: props.faceOf ?? (() => null) }} />;
}

it('leaves one out and takes another from the rest of the map, each control named after its feature', async () => {
  const screen = await renderScreen(<Harness initial={[{ name: 'filter', title: 'Keep a filter', reason: 'This change is about it' }]} />);
  const label = (testID: string) => screen.findByTestId(testID)?.props.accessibilityLabel;
  expect(screen.getTextContent()).toContain('This change is about it');
  expect(label('features:remove:filter')).toBe(t('reviewWalkthrough.start.tryIt.leaveOutFeature', { title: 'Keep a filter' }));

  await screen.pressByTestIdAsync('features:more');
  expect(screen.findByTestId('features:add:filter')).toBeNull();
  expect(label('features:add:find')).toBe(t('reviewWalkthrough.start.tryIt.addFeature', { title: 'Find a payment' }));
  await screen.pressByTestIdAsync('features:add:find');
  expect(screen.findByTestId('features:rest')).toBeNull();
  expect(screen.findByTestId('features:chosen:find')).not.toBeNull();
  // The person's own choice says so in words, never as the stored reason.
  expect(screen.getTextContent()).toContain(t('reviewWalkthrough.start.tryIt.featureAddedByPerson'));
  expect(screen.getTextContent()).not.toContain('added_by_person');

  await screen.pressByTestIdAsync('features:remove:filter');
  expect(screen.findByTestId('features:chosen:filter')).toBeNull();
  await screen.pressByTestIdAsync('features:more');
  expect(screen.findByTestId('features:add:filter')).not.toBeNull();
});

it('shows a feature as its own picture, and says when it works only where there is none', async () => {
  const uri = 'data:image/png;base64,iVBORw0KGgo=';
  const screen = await renderScreen(<Harness initial={PAGES.slice(0, 2).map(({ name, title }) => ({ name, title, reason: 'Uses the same list' }))}
    faceOf={name => name === 'filter'
      ? { kind: 'saved', source: { kind: 'uri', uri }, worksWhen: 'The filter is still there' }
      : { kind: 'unavailable', worksWhen: 'The payment is in the list' }} />);
  const pictures = (testID: string) => screen.findByTestId(testID)!.findAll(node => node.props?.source?.uri === uri);
  await vi.waitFor(() => expect(pictures('features:chosen:filter')).not.toHaveLength(0));
  expect(pictures('features:chosen:find')).toHaveLength(0);
  expect(screen.getTextContent()).toContain('The payment is in the list');
  expect(screen.getTextContent()).not.toContain('The filter is still there');
});

it('offers nothing more once every feature is chosen', async () => {
  const screen = await renderScreen(<Harness initial={PAGES.map(({ name, title }) => ({ name, title, reason: 'Uses the same list' }))} />);
  expect(screen.findByTestId('features:more')).toBeNull();
});

it('shows progress only while features are being suggested, and lets the person choose meanwhile', async () => {
  const screen = await renderScreen(<Harness initial={[]} suggesting />);
  expect(screen.findByTestId('features:suggesting')).not.toBeNull();
  await screen.pressByTestIdAsync('features:more');
  await screen.pressByTestIdAsync('features:add:export');
  expect(screen.findByTestId('features:chosen:export')).not.toBeNull();
  const settled = await renderScreen(<Harness initial={[]} />);
  expect(settled.findByTestId('features:suggesting')).toBeNull();
});

it('closes its open list on Escape and leaves the next Escape to the sheet', async () => {
  const screen = await renderScreen(<Harness initial={[]} />);
  await screen.pressByTestIdAsync('features:more');
  let handled = false;
  await act(async () => { handled = dispatchEscapeToLayerStack({ key: 'Escape' }); });
  expect(handled).toBe(true);
  expect(screen.findByTestId('features:rest')).toBeNull();
  await act(async () => { handled = dispatchEscapeToLayerStack({ key: 'Escape' }); });
  expect(handled).toBe(false);
});

it('says that the other pages are shown only while some of them are', async () => {
  const screen = await renderScreen(<Harness initial={[]} issue={{ unreadable: 1, unreadableFiles: ['broken.md'], othersShown: true }} />);
  expect(screen.getTextContent()).toContain(t('appMap.unreadOne', { file: 'broken.md' }));
  expect(screen.getTextContent()).not.toContain(t('appMap.unreadOthers'));
  await screen.pressByTestIdAsync('features:more');
  await screen.pressByTestIdAsync('features:add:find');
  expect(screen.getTextContent()).toContain(t('appMap.unreadOthers'));
});

it('shows nothing for a project without a map', async () => {
  const screen = await renderScreen(<Harness initial={[]} pages={[]} />);
  expect(screen.findHostByTestId('features')).toBeNull();
});
