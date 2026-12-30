import { describe, it, expect } from 'vitest';

import { getAttachCommandForSession, getTmuxFallbackReason, getTmuxTargetForSession } from './terminalSessionDetails';

describe('terminalSessionDetails', () => {
    it('offers attach for an exact, usable Agent Manager terminal identity', () => {
        const agentManager = { sessionName: 'am_0123abcd', socketPath: '/tmp/agentmgr', paneId: '@7', terminalId: '0123abcd' };
        expect(getAttachCommandForSession({ sessionId: 's-am', terminal: { mode: 'agent_manager', agentManager } }))
            .toBe('happier attach s-am');
        expect(getAttachCommandForSession({
            sessionId: 's-am',
            terminal: { mode: 'agent_manager', agentManager: { ...agentManager, sessionName: 'am_12345678' } },
        })).toBeNull();
    });

    it('offers attach for a usable Herdr Core identity', () => {
        const herdrCore = { sessionName: 'happier-dev', socketPath: ' /tmp/core.sock ', terminalId: 't7' };
        expect(getAttachCommandForSession({ sessionId: 's-core', terminal: { mode: 'herdr_core', herdrCore } }))
            .toBe('happier attach s-core');
        expect(getAttachCommandForSession({
            sessionId: 's-core',
            terminal: { mode: 'herdr_core', herdrCore: { ...herdrCore, socketPath: '  ' } },
        })).toBeNull();
    });

    it('does not offer attach for a borrowed Herdr Core terminal saved by 0.2', () => {
        expect(getAttachCommandForSession({
            sessionId: 's-core',
            terminal: {
                mode: 'herdr_core',
                herdrCore: { sessionName: 'adopted-0-42-42', socketPath: '/tmp/core.sock', terminalId: 't7' },
            },
        })).toBeNull();
    });

    it('offers attach for a named Zellij Session and a complete classic Herdr terminal', () => {
        const zellij = { sessionName: ' work ' };
        const herdr = { sessionName: 'work', socketPath: ' /tmp/herdr.sock ', terminalId: 't7' };
        expect(getAttachCommandForSession({ sessionId: 's-zellij', terminal: { mode: 'zellij', zellij } }))
            .toBe('happier attach s-zellij');
        expect(getAttachCommandForSession({ sessionId: 's-herdr', terminal: { mode: 'herdr', herdr } }))
            .toBe('happier attach s-herdr');
        expect(getAttachCommandForSession({
            sessionId: 's-zellij', terminal: { mode: 'zellij', zellij: { sessionName: '  ' } },
        })).toBeNull();
        expect(getAttachCommandForSession({
            sessionId: 's-herdr', terminal: { mode: 'herdr', herdr: { ...herdr, socketPath: '  ' } },
        })).toBeNull();
    });

    it('returns an attach command when tmux target exists', () => {
        expect(getAttachCommandForSession({
            sessionId: 's1',
            terminal: {
                mode: 'tmux',
                tmux: { target: 'happy:win-1' },
            },
        } as any)).toBe('happier attach s1');
    });

    it('returns null attach command when terminal is not tmux', () => {
        expect(getAttachCommandForSession({
            sessionId: 's1',
            terminal: {
                mode: 'plain',
                requested: 'tmux',
            },
        } as any)).toBeNull();
    });

    it('returns an attach command for windows terminal sessions', () => {
        expect(getAttachCommandForSession({
            sessionId: 's1',
            terminal: {
                mode: 'windows_terminal',
                windows: { host: 'windows_terminal', windowId: 'happy-session-1' },
            },
        } as any)).toBe('happier attach s1');
    });

    it('returns an attach command for windows console sessions even when the remote metadata does not include a pid', () => {
        expect(getAttachCommandForSession({
            sessionId: 's1',
            terminal: {
                mode: 'windows_console',
                windows: { host: 'console' },
            },
        } as any)).toBe('happier attach s1');
    });

    it('returns an attach command for a Session whose Agent runs in its holder terminal (pty)', () => {
        expect(getAttachCommandForSession({ sessionId: 's1', terminal: { mode: 'pty', pty: { host: 'holder' } } })).toBe('happier attach s1');
    });

    it('returns tmux target when present', () => {
        expect(getTmuxTargetForSession({
            mode: 'tmux',
            tmux: { target: 'happy:win-1', tmpDir: '/tmp' },
        } as any)).toBe('happy:win-1');
    });

    it('returns tmux fallback reason when present', () => {
        expect(getTmuxFallbackReason({
            mode: 'plain',
            requested: 'tmux',
            fallbackReason: 'tmux not found',
        } as any)).toBe('tmux not found');
    });

    it('returns null attach command when tmux metadata is malformed', () => {
        expect(getAttachCommandForSession({
            sessionId: 's1',
            terminal: {
                mode: 'tmux',
                tmux: {} as any,
            },
        } as any)).toBeNull();
    });

    it('returns null tmux fallback reason when terminal mode/request do not match fallback path', () => {
        expect(getTmuxFallbackReason({
            mode: 'plain',
            requested: 'plain',
            fallbackReason: 'ignored',
        } as any)).toBeNull();
        expect(getTmuxFallbackReason({
            mode: 'tmux',
            requested: 'tmux',
            fallbackReason: 'ignored',
        } as any)).toBeNull();
    });
});
