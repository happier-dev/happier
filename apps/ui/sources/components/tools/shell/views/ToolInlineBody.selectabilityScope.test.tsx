import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  findTestInstanceByTypeWithProps,
  renderScreen,
  standardCleanup,
} from '@/dev/testkit';
import { installToolShellCommonModuleMocks } from './ToolView.testHelpers';
import { createUseSettingMock } from '@/dev/testkit/mocks/storage';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

installToolShellCommonModuleMocks({
  storage: async (importOriginal) => {
    const { createStorageModuleMock } = await import('@/dev/testkit/mocks/storage');
    return createStorageModuleMock({
      importOriginal,
      overrides: {
        useSetting: createUseSettingMock({ fallback: (key) => {
          return undefined;
        } }),
      },
    });
  },
  text: async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock({
    translate: (key: string) => key,
  }),
});

const specificToolViewState = vi.hoisted(() => ({
  contextValues: [] as unknown[],
}));

vi.mock('@/components/ui/text/Text', () => ({
  Text: (props: any) => React.createElement('Text', props, props.children),
  TextSelectabilityScope: (props: any) => React.createElement('TextSelectabilityScope', props, props.children),
}));

vi.mock('@/components/tools/shell/presentation/ToolError', () => ({
  ToolError: (props: any) => React.createElement('ToolError', props),
}));

vi.mock('@/components/tools/renderers/core/_registry', async () => {
  const ReactModule = await import('react');
  const { ToolHeaderActionsContext } = await import('@/components/tools/shell/presentation/ToolHeaderActionsContext');
  return {
    getToolViewComponent: () => {
      return function SpecificToolView() {
        specificToolViewState.contextValues.push(ReactModule.useContext(ToolHeaderActionsContext));
        return ReactModule.createElement('SpecificToolView');
      };
    },
  };
});

vi.mock('@/components/tools/catalog', () => ({
  knownTools: {},
}));

vi.mock('@/components/tools/shell/presentation/ToolSectionView', async (importOriginal) => {
    const { installToolSectionViewModuleMock } = await import('@/dev/testkit/mocks/toolSectionView');
    return installToolSectionViewModuleMock('host')(importOriginal);
});

vi.mock('@/utils/errors/toolErrorParser', () => ({
  parseToolUseError: () => ({ isToolUseError: false }),
}));

const { ToolInlineBody } = await import('./ToolInlineBody');

describe('ToolInlineBody (text selection scope)', () => {
  afterEach(() => {
    specificToolViewState.contextValues = [];
    standardCleanup();
  });

  it('wraps tool body output in a TextSelectabilityScope so content defaults to selectable', async () => {

    const tool: any = {
      id: 't1',
      name: 'unknown',
      state: 'error',
      input: {},
      result: 'boom',
      createdAt: 1,
      startedAt: null,
      completedAt: null,
      permission: { kind: 'filesystem', status: 'denied' },
    };

    const screen = await renderScreen(
      <ToolInlineBody
        mode="card"
        tool={tool}
        normalizedToolName="unknown"
        metadata={null}
        messages={[]}
        detailLevel="summary"
        setHeaderActions={() => {}}
      />
    );

    expect(
      findTestInstanceByTypeWithProps(screen, 'TextSelectabilityScope', {
        selectable: true,
      }),
    ).toBeTruthy();
    expect(screen.findByType('ToolError' as any)).toBeTruthy();
  });

  it('keeps the tool header actions context value stable across equivalent rerenders', async () => {
    const tool: any = {
      id: 't-specific',
      name: 'Specific',
      state: 'completed',
      input: {},
      result: 'ok',
      createdAt: 1,
      startedAt: null,
      completedAt: 2,
      permission: undefined,
    };
    const setHeaderActions = vi.fn();

    const screen = await renderScreen(
      <ToolInlineBody
        mode="card"
        tool={tool}
        normalizedToolName="Specific"
        metadata={null}
        messages={[]}
        detailLevel="summary"
        setHeaderActions={setHeaderActions}
      />
    );

    await screen.update(
      <ToolInlineBody
        mode="card"
        tool={tool}
        normalizedToolName="Specific"
        metadata={null}
        messages={[]}
        detailLevel="summary"
        setHeaderActions={setHeaderActions}
      />
    );

    expect(specificToolViewState.contextValues).toHaveLength(2);
    expect(specificToolViewState.contextValues[1]).toBe(specificToolViewState.contextValues[0]);
  });
});
