import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { listActionSpecs } from '@happier-dev/protocol/actions';
import { listHappierToolAutoApprovedNamesV1 } from '@happier-dev/protocol/tools/happierToolAutoApprovalV1';

import {
    buildClaudeHookPluginHooks,
    buildClaudeHookPluginManifest,
    buildClaudeHookSettingsOverlay,
    buildClaudeSdkSessionHooks,
} from './settings.js';

const WINDOWS_SESSION_HOOK_NAMES = [
    'SessionStart',
    'UserPromptSubmit',
    'Stop',
    'StopFailure',
    'SessionEnd',
    'PostToolUse',
    'PreCompact',
    'PostCompact',
    'Notification',
    'SubagentStart',
    'SubagentStop',
] as const;

const WINDOWS_PERMISSION_HOOK_NAMES = ['PermissionRequest', 'PreToolUse'] as const;

function decodeEncodedPowerShellHookCommand(command: string): string {
    const match = /^powershell\.exe -NoProfile -NonInteractive -EncodedCommand ([A-Za-z0-9+/]+={0,2})$/.exec(command);
    expect(match).toBeTruthy();
    expect(command).not.toMatch(/[&|<>'"`$();]/);
    return Buffer.from(match![1]!, 'base64').toString('utf16le');
}

describe('Claude hook settings leaf', () => {
    it('uses the public Agent runtime shell-command projection', () => {
        const source = readFileSync(new URL('./settings.ts', import.meta.url), 'utf8');

        expect(source).toContain(
            "import { buildShellCommand } from '@happier-dev/plugin-sdk/agents/runtime';",
        );
        expect(source).not.toContain('buildEncodedPowerShellCommand');
        expect(source).not.toContain("from '@happier-dev/agents/process/shellCommand'");
    });

    it('builds the non-hook settings overlay without lifecycle hooks', () => {
        const settings = buildClaudeHookSettingsOverlay();

        expect(settings.hooks).toBeUndefined();
        expect(settings.permissions?.allow).toEqual(expect.arrayContaining([
            'mcp__happier__change_title',
            'mcp__happier__session_title_set',
        ]));
        for (const spec of listActionSpecs()) {
            if (spec.safety === 'safe' && spec.bindings?.mcpToolName) {
                expect(settings.permissions?.allow).toContain(`mcp__happier__${spec.bindings.mcpToolName}`);
            }
        }
        expect(settings.permissions?.allow).toContain('mcp__happier__action_execute');
        expect(settings.permissions?.allow).toEqual(listHappierToolAutoApprovedNamesV1().map((name) => `mcp__happier__${name}`));
    });

    it('delivers startup before SDK initialization and uses exactly one carrier for each lifecycle event', () => {
        const params = {
            port: 43123,
            nodeExecutable: '/bin/node',
            sessionForwarderScript: '/app/session_hook_forwarder.cjs',
            sessionHookSecretFile: '/tmp/happier-hooks/session.secret',
        } as Parameters<typeof buildClaudeHookPluginHooks>[0] & { sessionHookSecretFile: string };
        const hooksJson = buildClaudeHookPluginHooks(params);

        const sdkHooks = buildClaudeHookPluginHooks({ ...params, transport: 'sdk' });
        expect(Object.keys(sdkHooks.hooks)).toEqual(['SessionStart']);
        const sdkCallbacks = buildClaudeSdkSessionHooks();
        expect(sdkCallbacks.SessionStart).toBeUndefined();
        const { Notification, PreCompact, PostCompact, ...terminalLifecycleHooks } = hooksJson.hooks;
        expect(PreCompact?.[0]?.matcher).toBe('');
        expect(PostCompact?.[0]?.matcher).toBe('');
        expect(sdkCallbacks.PreCompact).toBeUndefined();
        expect(sdkCallbacks.PostCompact).toBeUndefined();
        expect(Object.keys({ ...sdkHooks.hooks, ...sdkCallbacks }).sort()).toEqual(Object.keys(terminalLifecycleHooks).sort());
        expect(Notification?.[0]?.matcher).toBe('agent_needs_input');
        expect(Object.keys(sdkCallbacks).filter(event => event in sdkHooks.hooks)).toEqual([]);

        for (const hookName of [
            'SessionStart',
            'UserPromptSubmit',
            'Stop',
            'StopFailure',
            'SessionEnd',
            'PostToolUse',
            'Notification',
            'PreCompact',
            'PostCompact',
            'SubagentStart',
            'SubagentStop',
        ]) {
            const command = hooksJson.hooks[hookName]?.[0]?.hooks[0]?.command;
            expect(command).toBe(`'/bin/node' '/app/session_hook_forwarder.cjs' '43123' '${hookName}' '--secret-file' '/tmp/happier-hooks/session.secret'`);
            expect(command).not.toContain('session-secret-123');
        }
        expect(hooksJson.hooks.PermissionRequest).toBeUndefined();
        expect(hooksJson.hooks.PreToolUse).toBeUndefined();
    });

    it.each(['sdk', 'terminal'] as const)('retains PermissionRequest and AskUserQuestion enforcement on the %s permission carrier', transport => {
        const hooksJson = buildClaudeHookPluginHooks({
            transport,
            port: 43124,
            nodeExecutable: '/bin/node',
            sessionForwarderScript: '/app/session_hook_forwarder.cjs',
            permissionForwarderScript: '/app/permission_hook_forwarder.cjs',
            enableLocalPermissionBridge: true,
            permissionHookSecretFile: '/tmp/happier-hooks/permission.secret',
        });

        expect(hooksJson.hooks.PermissionRequest?.[0]?.matcher).toBe('*');
        expect(hooksJson.hooks.PermissionRequest?.[0]?.hooks[0]?.command).toBe(
            "'/bin/node' '/app/permission_hook_forwarder.cjs' '43124' 'PermissionRequest' '--secret-file' '/tmp/happier-hooks/permission.secret'",
        );
        expect(hooksJson.hooks.PreToolUse?.[0]?.matcher).toBe('AskUserQuestion');
        expect(hooksJson.hooks.PreToolUse?.[0]?.hooks[0]?.command).toBe(
            "'/bin/node' '/app/permission_hook_forwarder.cjs' '43124' 'PreToolUse' '--secret-file' '/tmp/happier-hooks/permission.secret'",
        );
        expect(JSON.stringify(hooksJson)).not.toContain('secret-123');
        if (transport === 'sdk') expect(Object.keys(hooksJson.hooks)).toEqual(['SessionStart', 'PermissionRequest', 'PreToolUse']);
    });

    it.each([undefined, 'deny'] as const)('observes exact native tool calls alongside permission enforcement (%s)', (unlistedTools) => {
        const hooksJson = buildClaudeHookPluginHooks({
            port: 43124,
            nodeExecutable: '/bin/node',
            sessionForwarderScript: '/app/session_hook_forwarder.cjs',
            permissionForwarderScript: '/app/permission_hook_forwarder.cjs',
            sessionHookSecretFile: '/tmp/happier-hooks/session.secret',
            permissionHookSecretFile: '/tmp/happier-hooks/permission.secret',
            enableLocalPermissionBridge: true,
            observeNativeToolPrompts: true,
            unlistedTools,
        });

        expect(hooksJson.hooks.PreToolUse).toEqual([
            expect.objectContaining({
                matcher: unlistedTools === 'deny' ? '*' : 'AskUserQuestion',
                hooks: [expect.objectContaining({
                    command: expect.stringContaining("'/app/permission_hook_forwarder.cjs' '43124' 'PreToolUse'"),
                    timeout: 604800,
                })],
            }),
            {
                matcher: '*',
                hooks: [{ type: 'command', command:
                    "'/bin/node' '/app/session_hook_forwarder.cjs' '43124' 'PreToolUse' '--secret-file' '/tmp/happier-hooks/session.secret'" }],
            },
        ]);
        if (unlistedTools === 'deny') {
            expect(hooksJson.hooks.PreToolUse?.[0]?.hooks[0]?.command).toContain("'--deny-on-unavailable'");
        }
    });

    it('observes native calls without enabling permission decisions', () => {
        const hooksJson = buildClaudeHookPluginHooks({
            port: 43124,
            nodeExecutable: '/bin/node',
            sessionForwarderScript: '/app/session_hook_forwarder.cjs',
            observeNativeToolPrompts: true,
        });
        expect(hooksJson.hooks.PermissionRequest).toBeUndefined();
        expect(hooksJson.hooks.PreToolUse).toEqual([{
            matcher: '*', hooks: [{ type: 'command', command:
                "'/bin/node' '/app/session_hook_forwarder.cjs' '43124' 'PreToolUse'" }],
        }]);
    });

    it('installs an effectively-unlimited (7d) timeout on the permission hooks only', () => {
        const hooksJson = buildClaudeHookPluginHooks({
            port: 43125,
            nodeExecutable: '/bin/node',
            sessionForwarderScript: '/app/session_hook_forwarder.cjs',
            permissionForwarderScript: '/app/permission_hook_forwarder.cjs',
            enableLocalPermissionBridge: true,
        });

        // The permission hooks Claude itself enforces a timeout on must be effectively unlimited
        // (7 days) so a user can answer overnight; session lifecycle hooks keep no special timeout.
        expect(hooksJson.hooks.PermissionRequest?.[0]?.hooks[0]?.timeout).toBe(604800);
        expect(hooksJson.hooks.PreToolUse?.[0]?.hooks[0]?.timeout).toBe(604800);
        for (const hookName of ['SessionStart', 'Stop', 'PostToolUse']) {
            expect(hooksJson.hooks[hookName]?.[0]?.hooks[0]?.timeout).toBeUndefined();
        }
    });

    it('honors an explicit permission-hook timeout seconds override', () => {
        const hooksJson = buildClaudeHookPluginHooks({
            port: 43126,
            nodeExecutable: '/bin/node',
            sessionForwarderScript: '/app/session_hook_forwarder.cjs',
            permissionForwarderScript: '/app/permission_hook_forwarder.cjs',
            enableLocalPermissionBridge: true,
            awaitTurnPublication: true,
            permissionHookTimeoutSeconds: 120,
        });

        expect(hooksJson.hooks.PermissionRequest?.[0]?.hooks[0]?.timeout).toBe(120);
        expect(hooksJson.hooks.PreToolUse?.[0]?.hooks[0]?.timeout).toBe(120);
        expect(hooksJson.hooks.UserPromptSubmit?.[0]?.hooks[0]?.timeout).toBe(120);
    });

    it('quotes shell-sensitive POSIX argv without command substitution or token splitting', () => {
        const hooksJson = buildClaudeHookPluginHooks({
            port: 43127,
            nodeExecutable: "/Applications/Happier $() `node`/node",
            sessionForwarderScript: "/tmp/hook path/forwarder's \\\\script.cjs",
            sessionHookSecretFile:
                "/tmp/secret path/$() `secret` &|<>^%!()'token",
        });

        expect(hooksJson.hooks.Stop?.[0]?.hooks[0]?.command).toBe(
            "'/Applications/Happier $() `node`/node' "
            + "'/tmp/hook path/forwarder'\\''s \\\\script.cjs' "
            + "'43127' 'Stop' '--secret-file' "
            + "'/tmp/secret path/$() `secret` &|<>^%!()'\\''token'",
        );
    });

    it('encodes every Windows hook command so the outer hook shell cannot interpret its argv', () => {
        const nodeExecutable = String.raw`C:\Program Files\nodejs\node.exe`;
        const sessionForwarderScript = String.raw`C:\happier hooks\session_hook_forwarder.cjs`;
        const permissionForwarderScript = String.raw`C:\happier hooks\permission_hook_forwarder.cjs`;
        const sessionHookSecretFile = String.raw`C:\happier hooks\session.secret`;
        const permissionHookSecretFile = String.raw`C:\happier hooks\permission.secret`;
        const hooksJson = buildClaudeHookPluginHooks({
            port: 43128,
            platform: 'win32',
            nodeExecutable,
            sessionForwarderScript,
            permissionForwarderScript,
            enableLocalPermissionBridge: true,
            sessionHookSecretFile,
            permissionHookSecretFile,
        });

        for (const hookName of WINDOWS_SESSION_HOOK_NAMES) {
            const command = hooksJson.hooks[hookName]?.[0]?.hooks[0]?.command;
            expect(decodeEncodedPowerShellHookCommand(command!)).toBe(
                `& '${nodeExecutable}' '${sessionForwarderScript}' '43128' '${hookName}' '--secret-file' '${sessionHookSecretFile}'`,
            );
        }
        for (const hookName of WINDOWS_PERMISSION_HOOK_NAMES) {
            const command = hooksJson.hooks[hookName]?.[0]?.hooks[0]?.command;
            expect(decodeEncodedPowerShellHookCommand(command!)).toBe(
                `& '${nodeExecutable}' '${permissionForwarderScript}' '43128' '${hookName}' '--secret-file' '${permissionHookSecretFile}'`,
            );
        }
    });

    it('builds a session-scoped Claude plugin manifest', () => {
        expect(buildClaudeHookPluginManifest({ instanceId: 'abc123' })).toEqual({
            name: 'happier-session-hooks-abc123',
            version: '1.0.0',
            description: 'Happier session-scoped Claude Code hooks.',
            author: { name: 'Happier' },
        });
    });
});
