import { describe, expect, it } from 'vitest';

import type { TerminalHostHandle } from '@/integrations/terminalHost/_types';

import {
  buildTerminalAttachmentMetadataFromHostHandle,
  buildTerminalHostHandleFromAttachmentMetadata,
} from './attachmentMetadata';

describe('buildTerminalAttachmentMetadataFromHostHandle', () => {
  it('builds tmux terminal metadata from a host handle', () => {
    const handle: TerminalHostHandle = {
      kind: 'tmux',
      sessionName: 'happy',
      paneId: 'unified-window',
      attachMetadata: {
        attachStrategy: 'terminal_host',
        topology: 'shared',
        locality: 'same_machine',
        liveProbe: 'required',
      },
    };

    expect(buildTerminalAttachmentMetadataFromHostHandle(handle)).toEqual({
      mode: 'tmux',
      tmux: { target: 'happy:unified-window' },
    });
  });

  it('round-trips the tmux socket root used by released v1 attachments', () => {
    const terminal = {
      mode: 'tmux',
      tmux: {
        target: 'happy:legacy-window',
        tmpDir: '/tmp/happier-tmux-root',
      },
    } as const;

    const handle = buildTerminalHostHandleFromAttachmentMetadata(terminal);
    expect(handle).toMatchObject({
      kind: 'tmux',
      sessionName: 'happy',
      paneId: 'legacy-window',
      socketDir: '/tmp/happier-tmux-root',
    });
    expect(handle && buildTerminalAttachmentMetadataFromHostHandle(handle)).toEqual(terminal);
  });

  it('builds zellij terminal metadata from a host handle', () => {
    const handle: TerminalHostHandle = {
      kind: 'zellij',
      sessionName: 'happy-zellij',
      paneId: 'terminal_7',
      socketDir: '/tmp/happier-zellij-a',
      attachMetadata: {
        attachStrategy: 'terminal_host',
        topology: 'shared',
        locality: 'same_machine',
        liveProbe: 'required',
      },
    };

    expect(buildTerminalAttachmentMetadataFromHostHandle(handle)).toEqual({
      mode: 'zellij',
      zellij: {
        sessionName: 'happy-zellij',
        paneId: 'terminal_7',
        socketDirV1: '/tmp/happier-zellij-a',
      },
    });
  });

  it('round-trips a Herdr terminal using its stable terminal identity', () => {
    const handle: TerminalHostHandle = {
      kind: 'herdr',
      sessionName: 'default',
      paneId: 'w1:p2',
      terminalId: 'term_123',
      socketPath: '/tmp/herdr.sock',
      attachMetadata: {
        attachStrategy: 'terminal_host',
        topology: 'shared',
        locality: 'same_machine',
        liveProbe: 'required',
      },
    };
    const terminal = buildTerminalAttachmentMetadataFromHostHandle(handle);
    expect(terminal).toEqual({
      mode: 'herdr',
      herdr: {
        sessionName: 'default',
        socketPath: '/tmp/herdr.sock',
        terminalId: 'term_123',
        paneId: 'w1:p2',
      },
    });
    expect(terminal && buildTerminalHostHandleFromAttachmentMetadata(terminal)).toMatchObject(handle);
  });

  it('round-trips an agent-manager terminal so its row can be found again', () => {
    const handle: TerminalHostHandle = {
      kind: 'agent_manager',
      sessionName: 'am_1a2b3c4d',
      paneId: '@7',
      terminalId: '1a2b3c4d',
      socketPath: '/private/tmp/tmux-501/agentmgr',
      attachMetadata: {
        attachStrategy: 'terminal_host',
        topology: 'exclusive',
        locality: 'same_machine',
        maxClients: null,
        requiresLocalAttachmentInfo: true,
        liveProbe: 'required',
      },
    };
    const terminal = buildTerminalAttachmentMetadataFromHostHandle(handle);
    expect(terminal).toEqual({
      mode: 'agent_manager',
      agentManager: {
        sessionName: 'am_1a2b3c4d',
        socketPath: '/private/tmp/tmux-501/agentmgr',
        terminalId: '1a2b3c4d',
        paneId: '@7',
      },
    });
    expect(terminal && buildTerminalHostHandleFromAttachmentMetadata(terminal)).toEqual(handle);
  });

  it('round-trips a herdr-core terminal by its core socket and address', () => {
    const handle: TerminalHostHandle = {
      kind: 'herdr_core',
      sessionName: 'happier-claude-unified-1',
      paneId: 't7',
      terminalId: 't7',
      socketPath: '/run/user/1000/herdr-core/default.sock',
      attachMetadata: {
        attachStrategy: 'terminal_host',
        topology: 'shared',
        locality: 'same_machine',
        liveProbe: 'required',
      },
    };
    const terminal = buildTerminalAttachmentMetadataFromHostHandle(handle);
    expect(terminal).toEqual({
      mode: 'herdr_core',
      herdrCore: {
        sessionName: 'happier-claude-unified-1',
        socketPath: '/run/user/1000/herdr-core/default.sock',
        terminalId: 't7',
      },
    });
    expect(terminal && buildTerminalHostHandleFromAttachmentMetadata(terminal)).toMatchObject(handle);
    expect(buildTerminalHostHandleFromAttachmentMetadata({ mode: 'herdr_core' })).toBeNull();
  });

  it('reconstructs the versioned zellij socket root while accepting legacy markers', () => {
    expect(buildTerminalHostHandleFromAttachmentMetadata({
      mode: 'zellij',
      zellij: {
        sessionName: 'happy-zellij',
        paneId: 'terminal_7',
        socketDirV1: '/tmp/happier-zellij-a',
      },
    })).toMatchObject({
      kind: 'zellij',
      sessionName: 'happy-zellij',
      paneId: 'terminal_7',
      socketDir: '/tmp/happier-zellij-a',
    });

    const legacyHandle = buildTerminalHostHandleFromAttachmentMetadata({
      mode: 'zellij',
      zellij: {
        sessionName: 'legacy-zellij',
        paneId: 'terminal_8',
      },
    });
    expect(legacyHandle).toMatchObject({
      kind: 'zellij',
      sessionName: 'legacy-zellij',
      paneId: 'terminal_8',
    });
    expect(legacyHandle?.socketDir).toBeUndefined();
  });

  it('builds non-focusable Windows console metadata from a PTY host handle', () => {
    const handle: TerminalHostHandle = {
      kind: 'windows_console',
      sessionName: 'happy-windows-pty',
      paneId: 'happy-windows-pty',
      attachMetadata: {
        attachStrategy: 'terminal_host',
        topology: 'shared',
        locality: 'same_machine',
        liveProbe: 'required',
        requiresLocalAttachmentInfo: false,
      },
    };

    expect(buildTerminalAttachmentMetadataFromHostHandle(handle)).toEqual({
      mode: 'windows_console',
      requested: 'console',
      windows: {
        host: 'console',
      },
    });
  });
});
