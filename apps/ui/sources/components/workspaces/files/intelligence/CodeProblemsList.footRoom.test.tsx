import * as React from 'react';
import { StyleSheet } from 'react-native';
import { afterEach, expect, it } from 'vitest';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

import { SessionCockpitBottomChromeHeightContext } from '@/components/workspaceCockpit/session/SessionCockpitChromeRegistry';
import { renderScreen, standardCleanup } from '@/dev/testkit';

import { CodeProblemsList } from './CodeProblemsList';

afterEach(() => { standardCleanup(); });

async function footPadding(covered: number, asked: boolean) {
  const screen = await renderScreen(
    <SessionCockpitBottomChromeHeightContext.Provider value={covered}>
      <CodeProblemsList
        groups={[]}
        state="ready"
        count={1}
        progress={null}
        onOpen={() => {}}
        onCheck={() => {}}
        ask={{ label: 'Ask', busy: false, onPress: () => {} }}
        asked={asked}
      />
    </SessionCockpitBottomChromeHeightContext.Provider>,
  );
  const foot = screen.findByTestId(asked ? 'code-problems-asked' : 'code-problems-foot');
  const style = StyleSheet.flatten(foot!.props.style);
  return (style.paddingBottom ?? style.paddingVertical) as number;
}

it('keeps the Ask at its foot, and its answer, above what floats over the pane', async () => {
  for (const asked of [false, true]) {
    expect(await footPadding(56, asked) - await footPadding(0, asked)).toBe(56);
  }
});
