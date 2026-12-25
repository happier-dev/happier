import React from 'react';
import renderer from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createPassThroughModule } from '@/dev/testkit/mocks/components';
import { renderScreen } from '@/dev/testkit';
import { installTranscriptCommonModuleMocks, resetTranscriptCommonModuleMockState } from './transcriptTestHelpers';


(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

installTranscriptCommonModuleMocks({
    unistyles: async () => {
        const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
        const base = await createUnistylesMock();
        const error = () => new Error('StyleSheet.create expected to be called with one argument.');
        return {
            ...base,
            StyleSheet: {
                ...base.StyleSheet,
                create: (...args: [unknown]) => {
                    const [input] = args;
                    if (args.length !== 1 || typeof input !== 'function') {
                        throw error();
                    }
                    const { theme, rt } = base.useUnistyles();
                    return (input as (theme: unknown, runtime: unknown) => unknown)(theme, rt);
                },
            },
        };
    },
});

vi.mock('@/components/ui/text/Text', () => createPassThroughModule(['Text']));

describe('CommandView (selection)', () => {
    afterEach(resetTranscriptCommonModuleMockState);

  it('renders command + output text as selectable', async () => {
    const { CommandView } = await import('./CommandView');

    let tree!: renderer.ReactTestRenderer;
    tree = (await renderScreen(<CommandView
          command="echo hi"
          stdout={'hello\nworld'}
          stderr={'warn'}
          error={'oops'}
        />)).tree;

    const texts = tree.findAllByType('Text' as any);
    expect(texts.length).toBeGreaterThan(0);
    for (const node of texts) {
      expect(node.props.selectable).toBe(true);
    }
  });

  it('tells the request that asks about it how tall its line is, so the decision never covers it', async () => {
    const { CommandView, CommandViewPresentationProvider } = await import('./CommandView');
    const { HappierApprovalFirstFactContext } = await import('@happier-dev/plugin-ui/presentation');
    const report = vi.fn();
    const { tree } = await renderScreen(
      <HappierApprovalFirstFactContext.Provider value={report}>
        <CommandViewPresentationProvider presentation="line"><CommandView command="rm -rf build" /></CommandViewPresentationProvider>
      </HappierApprovalFirstFactContext.Provider>,
    );
    const measured = tree.findAll((node) => typeof node.type === 'string' && typeof node.props.onLayout === 'function');
    renderer.act(() => { for (const node of measured) node.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 300, height: 27.4 } } }); });
    expect(report).toHaveBeenLastCalledWith(28);
  });

  it('never cuts the command a person is asked to allow: its end decides as much as its start', async () => {
    const { CommandView, CommandViewPresentationProvider } = await import('./CommandView');
    const command = `find ./build ${'-not -name keep '.repeat(30)}-delete`;
    const { tree } = await renderScreen(
      <CommandViewPresentationProvider presentation="line"><CommandView command={command} /></CommandViewPresentationProvider>,
    );
    const texts = tree.findAllByType('Text' as any);
    expect(texts.length).toBeGreaterThan(0);
    expect(texts.filter((node) => node.props.numberOfLines !== undefined)).toEqual([]);
  });

  it('renders legacy output text as selectable', async () => {
    const { CommandView } = await import('./CommandView');

    let tree!: renderer.ReactTestRenderer;
    tree = (await renderScreen(<CommandView
          command="echo legacy"
          // Legacy path: `output` used when stdout/stderr/error are all undefined.
          output={'legacy output'}
        />)).tree;

    const texts = tree.findAllByType('Text' as any);
    expect(texts.length).toBeGreaterThan(0);
    for (const node of texts) {
      expect(node.props.selectable).toBe(true);
    }
  });

  it('decorates the selected UTF-16 output span while preserving selectable command output', async () => {
    const { CommandView } = await import('./CommandView');
    const screen = await renderScreen(<CommandView command="echo hi" stdout="😀 needle remainder"
      stdoutFindRanges={[{ start: 3, end: 9, current: true }]} />);
    const match = screen.findByTestId('find-match-current');
    if (!match) throw new Error('Expected the selected command-output match');
    expect(match.props.children).toBe('needle');
    expect(screen.getTextContent()).toContain('😀 needle remainder');
    const output = screen.tree.findAllByType('Text' as never).find((node) => node.props.children?.props?.text === '😀 needle remainder');
    expect(output?.props.selectable).toBe(true);
  });
});
