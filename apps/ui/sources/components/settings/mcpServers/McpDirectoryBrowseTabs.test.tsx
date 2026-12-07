import * as React from 'react';
import { act, ReactTestRenderer } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DetectedMcpServerV1 } from '@happier-dev/protocol';
import { pressTestInstanceAsync, renderScreen } from '@/dev/testkit';
import {
    installMcpServersCommonModuleMocks,
    mcpServersModuleState,
    resetMcpServersCommonModuleMockState,
} from './mcpServersTestHelpers';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

installMcpServersCommonModuleMocks({
    reactNative: async () => {
        const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
        return createReactNativeWebMock({
            View: 'View',
            Pressable: 'Pressable',
            Platform: {
                OS: 'web',
                select: <T,>(values: { default?: T; web?: T; ios?: T; android?: T }) =>
                    values.web ?? values.default ?? values.ios ?? values.android,
            },
        });
    },
    unistyles: async () => {
        const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
        return createUnistylesMock({
            theme: {
                colors: {
                    textSecondary: '#666',
                    input: { background: '#fff', text: '#111', placeholder: '#888' },
                    divider: '#ddd',
                    accent: { blue: '#00f', indigo: '#60f', green: '#0f0' },
                },
            },
        });
    },
});

describe('MCP directory browse tabs', () => {
  beforeEach(() => {
    resetMcpServersCommonModuleMockState();
    mcpServersModuleState.openMachinePathBrowserModalSpy.mockResolvedValue('/repo/from-browser');
  });

  it('opens the shared path browser from the detected directory input', async () => {
    const onChangeDirectory = vi.fn();
    const { McpDetectedServersTab } = await import('./McpDetectedServersTab');

    let tree!: ReactTestRenderer;
        tree = (await renderScreen(<McpDetectedServersTab
                    machines={[{ id: 'machine-1', serverId: 'server-1', metadata: { displayName: 'Machine 1' } } as any]}
                    machineItems={[]}
                    selectedMachineId="machine-1"
                    onSelectMachine={() => {}}
                    machineMenuOpen={false}
          onMachineMenuOpenChange={() => {}}
          directory="/repo"
          onChangeDirectory={onChangeDirectory}
          loading={false}
          detected={[]}
          warnings={[]}
          onRefresh={() => {}}
          onImport={() => {}}
        />)).tree;

    const browseButton = tree.findByType('PathInputBrowseButton');
    await act(async () => {
      await pressTestInstanceAsync(browseButton);
    });

    expect(mcpServersModuleState.openMachinePathBrowserModalSpy).toHaveBeenCalledWith({
      machineId: 'machine-1',
      serverId: 'server-1',
      initialPath: '/repo',
      title: 'settings.mcpServersDetectedDirectoryTitle',
    });
    expect(onChangeDirectory).toHaveBeenCalledWith('/repo/from-browser');
  });

  it('opens the shared path browser from the preview directory input', async () => {
    const onChangeDirectory = vi.fn();
    const { McpPreviewServersTab } = await import('./McpPreviewServersTab');

    let tree!: ReactTestRenderer;
        tree = (await renderScreen(<McpPreviewServersTab
                    machines={[{ id: 'machine-1', serverId: 'server-1', metadata: { displayName: 'Machine 1' } } as any]}
                    machineItems={[]}
                    agentItems={[]}
                    selectedAgentTools={{ delivery: 'manual' } as any}
          selectedMachineId="machine-1"
          onSelectMachine={() => {}}
          machineMenuOpen={false}
          onMachineMenuOpenChange={() => {}}
          selectedAgentId="codex"
          onSelectAgentId={() => {}}
          agentMenuOpen={false}
          onAgentMenuOpenChange={() => {}}
          directory="/repo"
          onChangeDirectory={onChangeDirectory}
          loading={false}
          preview={null}
          onRefresh={() => {}}
        />)).tree;

    const browseButton = tree.findByType('PathInputBrowseButton');
    await act(async () => {
      await pressTestInstanceAsync(browseButton);
    });

    expect(mcpServersModuleState.openMachinePathBrowserModalSpy).toHaveBeenCalledWith({
      machineId: 'machine-1',
      serverId: 'server-1',
      initialPath: '/repo',
      title: 'settings.mcpServersPreviewDirectoryTitle',
    });
    expect(onChangeDirectory).toHaveBeenCalledWith('/repo/from-browser');
  });

  it('distinguishes same-name detected servers by the scope the user can import', async () => {
    const userServer: DetectedMcpServerV1 = {
      provider: 'claude',
      name: 'project-tools',
      transport: 'stdio',
      stdio: { command: 'tool', args: ['--serve'] },
      envKeys: [],
      enabled: null,
      source: { kind: 'user', path: '/home/alice/.claude.json' },
    };
    const projectServer: DetectedMcpServerV1 = {
      ...userServer,
      source: { kind: 'project', path: userServer.source.path, workspaceRoot: '/work/repo ' },
    };
    const onImport = vi.fn();
    const { McpDetectedServersTab } = await import('./McpDetectedServersTab');
    const screen = await renderScreen(<McpDetectedServersTab
      machines={[]}
      machineItems={[]}
      selectedMachineId="machine-1"
      onSelectMachine={() => {}}
      machineMenuOpen={false}
      onMachineMenuOpenChange={() => {}}
      directory="/work/repo "
      onChangeDirectory={() => {}}
      loading={false}
      detected={[userServer, projectServer]}
      warnings={[]}
      onRefresh={() => {}}
      onImport={onImport}
    />);

    const userRow = screen.findByTestId('mcp.detected.card.0');
    const projectRow = screen.findByTestId('mcp.detected.card.1');
    expect(userRow?.props.subtitle.props).toMatchObject({
      primary: 'settings.mcpServersScopeProviderUser · /home/alice/.claude.json',
      secondary: 'tool --serve',
    });
    expect(projectRow?.props.subtitle.props).toMatchObject({
      primary: 'settings.mcpServersScopeProviderProject · /work/repo ',
      secondary: 'tool --serve',
    });
    await pressTestInstanceAsync(projectRow!);
    expect(onImport).toHaveBeenCalledWith(projectServer);
  });
});
