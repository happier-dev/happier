import * as React from 'react';
import { describe, expect, it } from 'vitest';

import { renderScreen } from '@/dev/testkit';

import {
  WelcomeEntryView,
  type WelcomeEntryViewModel,
} from './WelcomeEntryView';

const ways: NonNullable<WelcomeEntryViewModel['ways']> = [
  {
    id: 'email-login',
    index: 0,
    submit: 'Sign in with email',
    note: 'Your current Home won’t change',
    display: {
      testID: 'welcome-way-email',
      title: 'Email and password',
      subtitle: 'Sign in with the email you used before',
      iconName: 'envelope',
    },
  },
  {
    id: 'create-account',
    index: 1,
    submit: 'Create account',
    note: 'Nothing is created yet',
    display: {
      testID: 'welcome-way-new-account',
      title: 'New account',
      subtitle: 'Starts an empty account',
      iconName: 'plus',
    },
  },
];
const model: WelcomeEntryViewModel = {
  doors: [],
  quietWays: [],
  notices: [],
  ways,
};

function optionDisabled(
  screen: Awaited<ReturnType<typeof renderScreen>>,
  testID: string,
): boolean {
  return screen
    .findAllByTestId(testID)
    .some((node) => node.props.disabled === true);
}

describe('WelcomeEntryView as one Home’s ways list', () => {
  it('keeps the chosen way live while it signs in and holds only the others', async () => {
    const screen = await renderScreen(
      <WelcomeEntryView
        model={model}
        compact={false}
        chosenWay={{ id: ways[0]!.id }}
        interaction={{
          admission: {
            pendingActionId: 'welcome-way-email',
            run: async () => {},
          },
          getActionId: () => undefined,
          onAction: () => {},
          onNoticeAction: () => {},
          onSelfHosting: () => {},
        }}
      />,
    );
    expect(optionDisabled(screen, 'welcome-way-email')).toBe(false);
    expect(optionDisabled(screen, 'welcome-way-new-account')).toBe(true);
    await screen.unmount();
  });
});
