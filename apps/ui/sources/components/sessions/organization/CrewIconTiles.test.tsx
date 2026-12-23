import * as React from 'react';
import { View } from 'react-native';
import { describe, expect, it } from 'vitest';

import { CrewMark } from '@/agents/presentation/CrewMark';
import { AgentIcon } from '@/agents/registry/AgentIcon';
import { Icon } from '@/components/ui/icons/Icon';
import { renderScreen } from '@/dev/testkit';

import { CrewIconTiles } from './CrewIconTiles';
import type { SectionAndCrewIconToken } from './sessionSectionIcons';

const ROSTER = ['claude', 'codex', 'gemini', 'opencode'];

describe('Crew identity marks', () => {
  it('uses the chosen glyph in place of its agents and restores the agent marks when cleared', async () => {
    function Fixture() {
      const [icon, setIcon] = React.useState<SectionAndCrewIconToken | null>(null);
      return (
        <View>
          <CrewMark testID="crew-preview" icon={icon} agentIds={ROSTER} size={16} />
          <CrewIconTiles
            value={icon}
            onChange={setIcon}
            defaultMark={<CrewMark agentIds={ROSTER} size={16} />}
            defaultLabel="Its agents"
            accessibilityLabel="Crew icon"
            testIDPrefix="crew"
          />
        </View>
      );
    }
    const screen = await renderScreen(<Fixture />);
    expect(screen.findByTestId('crew-icon:default')?.props.accessibilityState.checked).toBe(true);
    await screen.pressByTestIdAsync('crew-icon:branch');
    expect(screen.findByTestId('crew-icon:branch')?.props.accessibilityState.checked).toBe(true);
    expect(screen.findAllByType(Icon).some((node) => node.props.name === 'git-branch' && node.props.testID === 'crew-preview')).toBe(true);
    await screen.pressByTestIdAsync('crew-icon:default');
    expect(screen.findByTestId('crew-icon:default')?.props.accessibilityState.checked).toBe(true);
    expect(screen.findAllByType(Icon).some((node) => node.props.testID === 'crew-preview')).toBe(false);
    await screen.unmount();
  });

  it('shows two marks in the list slot and reports any additional agents only in the page stack', async () => {
    const list = await renderScreen(<CrewMark agentIds={ROSTER} size={16} />);
    expect(list.findAllByType(AgentIcon).map((mark) => mark.props.agentId)).toEqual(['claude', 'codex']);
    expect(list.getTextContent()).toBe('');
    await list.unmount();

    const page = await renderScreen(<CrewMark agentIds={ROSTER} size={28} presentation="stack" />);
    expect(page.findAllByType(AgentIcon).map((mark) => mark.props.agentId)).toEqual(['claude', 'codex', 'gemini']);
    expect(page.getTextContent()).toContain('+1');
    await page.unmount();
  });
});
