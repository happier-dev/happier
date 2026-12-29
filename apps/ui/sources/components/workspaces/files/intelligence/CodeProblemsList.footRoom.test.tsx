import * as React from 'react';
import { StyleSheet } from 'react-native';
import { afterEach, expect, it } from 'vitest';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

import { SessionCockpitBottomChromeHeightContext } from '@/components/workspaceCockpit/session/SessionCockpitChromeRegistry';
import { renderScreen, standardCleanup } from '@/dev/testkit';

import { CodeProblemsList } from './CodeProblemsList';

afterEach(() => { standardCleanup(); });

async function bottomRoom(covered: number, state: 'ask' | 'asked' | 'list') {
  const screen = await renderScreen(
    <SessionCockpitBottomChromeHeightContext.Provider value={covered}>
      <CodeProblemsList
        groups={[]}
        state="ready"
        count={1}
        progress={null}
        onOpen={() => {}}
        onCheck={() => {}}
        ask={state === 'list' ? undefined : { label: 'Ask', busy: false, onPress: () => {} }}
        asked={state === 'asked'}
      />
    </SessionCockpitBottomChromeHeightContext.Provider>,
  );
  const pane = StyleSheet.flatten(screen.findByTestId('code-problems')!.props.style);
  const foot = screen.findByTestId(state === 'asked' ? 'code-problems-asked' : 'code-problems-foot');
  const style = StyleSheet.flatten(foot?.props.style);
  return (pane.paddingBottom ?? 0) + (style?.paddingBottom ?? style?.paddingVertical ?? 0);
}

it.each(['ask', 'asked', 'list'] as const)('clears the pane foot once in the %s state', async (state) => {
  expect(await bottomRoom(56, state) - await bottomRoom(0, state)).toBe(56);
});
