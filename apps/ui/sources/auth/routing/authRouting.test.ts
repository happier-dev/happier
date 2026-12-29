import { describe, expect, it, vi } from 'vitest';
import { isPublicRouteForUnauthenticated } from './authRouting';

type DevGlobal = typeof globalThis & { __DEV__?: boolean };

function withDevBuild<T>(enabled: boolean, run: () => T): T {
    const devGlobal = globalThis as DevGlobal;
    const hadOwnDevFlag = Object.prototype.hasOwnProperty.call(devGlobal, '__DEV__');
    const previousDevFlag = devGlobal.__DEV__;
    vi.stubGlobal('__DEV__', enabled);
    try {
        return run();
    } finally {
        if (hadOwnDevFlag) {
            vi.stubGlobal('__DEV__', previousDevFlag);
        } else {
            Reflect.deleteProperty(devGlobal, '__DEV__');
        }
    }
}

function withDebugRouteEnv<T>(value: string | undefined, run: () => T): T {
    const previousDebugFlag = process.env.EXPO_PUBLIC_DEBUG;
    if (value === undefined) {
        delete process.env.EXPO_PUBLIC_DEBUG;
    } else {
        process.env.EXPO_PUBLIC_DEBUG = value;
    }
    try {
        return run();
    } finally {
        if (previousDebugFlag === undefined) {
            delete process.env.EXPO_PUBLIC_DEBUG;
        } else {
            process.env.EXPO_PUBLIC_DEBUG = previousDebugFlag;
        }
    }
}

describe('isPublicRouteForUnauthenticated', () => {
    const routeCases: Array<{ name: string; segments: string[]; expected: boolean }> = [
        { name: 'Source setup import before sign-in', segments: ['(app)', 'projects', 'setup'], expected: true },
        { name: 'Source collection stays private', segments: ['(app)', 'projects', 'sources'], expected: false },
        { name: 'nested setup routes stay private', segments: ['(app)', 'projects', 'setup', 'other'], expected: false },
        { name: 'empty root', segments: [], expected: true },
        { name: 'group-only route', segments: ['(app)'], expected: true },
        { name: 'home index', segments: ['index'], expected: true },
        { name: 'grouped home index', segments: ['(app)', 'index'], expected: true },
        { name: 'nested home index', segments: ['(app)', '(group)', 'index'], expected: true },
        { name: 'setup route', segments: ['setup'], expected: true },
        { name: 'nested setup route', segments: ['(app)', 'setup'], expected: true },
        { name: 'legacy account-entry redirect', segments: ['(app)', 'setup', 'wizard'], expected: true },
        { name: 'unrelated nested setup route stays private', segments: ['setup', 'other'], expected: false },
        { name: 'nested legacy route stays private', segments: ['setup', 'wizard', 'other'], expected: false },
        { name: 'server route', segments: ['server'], expected: true },
        { name: 'nested server route', segments: ['(app)', 'server', 'saved'], expected: true },
        { name: 'signed-out Homes collection', segments: ['(app)', 'settings', 'server'], expected: true },
        { name: 'signed-out Add a Home', segments: ['(app)', 'settings', 'server', 'add'], expected: true },
        { name: 'signed-out saved Home recovery', segments: ['(app)', 'settings', 'server', '[homeId]'], expected: true },
        { name: 'signed-out Home connection settings', segments: ['(app)', 'settings', 'server', 'device'], expected: true },
        { name: 'signed-out Home group selection', segments: ['(app)', 'settings', 'server', 'groups', '[groupId]'], expected: true },
        { name: 'Home administration stays private', segments: ['(app)', 'settings', 'home'], expected: false },
        { name: 'Account settings stay private', segments: ['(app)', 'settings', 'account'], expected: false },
        { name: 'restore route', segments: ['restore'], expected: true },
        { name: 'nested restore route', segments: ['(app)', 'restore', 'lost-access'], expected: true },
        { name: 'bare share route without a bearer stays private', segments: ['share'], expected: false },
        { name: 'nested share route', segments: ['(app)', 'share', 'abc123'], expected: true },
        { name: 'deeper share route stays private', segments: ['share', 'abc123', 'admin'], expected: false },
        { name: 'signed-in Artifact link landing before authentication', segments: ['share', 'artifact', 'lookup'], expected: true },
        { name: 'grouped signed-in Artifact link landing', segments: ['(app)', 'share', 'artifact', '[lookupId]'], expected: true },
        { name: 'signed-in Artifact link siblings stay private', segments: ['share', 'artifact', 'lookup', 'admin'], expected: false },
        { name: 'people-share Service preview landing before authentication', segments: ['(app)', 'preview-link', '[exposureId]'], expected: true },
        { name: 'people-share landing siblings stay private', segments: ['preview-link', 'exposure', 'admin'], expected: false },
        { name: 'bare join route without a bearer stays private', segments: ['join'], expected: false },
        { name: 'other team route stays private', segments: ['(app)', 'teams', '[teamId]', 'sessions'], expected: false },
        { name: 'team root stays private', segments: ['(app)', 'teams'], expected: false },
        { name: 'terminal route', segments: ['terminal'], expected: true },
        { name: 'nested terminal route', segments: ['(app)', 'terminal', 'connect'], expected: true },
        { name: 'account connect route', segments: ['account'], expected: true },
        { name: 'grouped account connect route', segments: ['(app)', 'account'], expected: true },
        { name: 'oauth return route', segments: ['oauth', 'github'], expected: true },
        { name: 'grouped oauth return route', segments: ['(app)', 'oauth', 'github'], expected: true },
        { name: 'certificate return route', segments: ['(app)', 'mtls'], expected: true },
        { name: 'nested certificate route stays private', segments: ['(app)', 'mtls', 'other'], expected: false },
        { name: 'signed-out MCP OAuth callback', segments: ['(app)', 'oauth', 'mcp', 'callback'], expected: true },
        { name: 'Team invitation route', segments: ['join', 'opaque-invitation'], expected: true },
        { name: 'grouped Team invitation route', segments: ['(app)', 'join', 'opaque-invitation'], expected: true },
        { name: 'nested Team invitation route stays private', segments: ['join', 'opaque-invitation', 'admin'], expected: false },
        { name: 'Team authentication entry route', segments: ['teams', 'team-1', 'sign-in'], expected: true },
        { name: 'grouped Team authentication entry route', segments: ['(app)', 'teams', 'team-1', 'sign-in'], expected: true },
        { name: 'account-service sign-in return route', segments: ['(app)', 'homes', 'sign-in'], expected: true },
        { name: 'other Homes routes stay private', segments: ['(app)', 'homes', 'add'], expected: false },
        { name: 'email verification landing', segments: ['auth', 'email', 'verify', 'opaque-bearer'], expected: true },
        { name: 'password reset landing', segments: ['auth', 'password', 'reset', 'opaque-bearer'], expected: true },
        { name: 'E2EE recovery-key password replacement', segments: ['auth', 'password', 'recover'], expected: true },
        { name: 'unrelated auth route stays private', segments: ['auth', 'internal'], expected: false },
        { name: 'ordinary Team routes stay private', segments: ['teams', 'team-1', 'sessions'], expected: false },
        { name: 'desktop activity overlay route', segments: ['desktop', 'activity-overlay'], expected: true },
        { name: 'desktop Capture window route', segments: ['(app)', 'desktop', 'capture'], expected: true },
        { name: 'desktop capture selection route', segments: ['(app)', 'desktop', 'capture-selection'], expected: true },
        { name: 'desktop opening presenter is public', segments: ['(app)', 'desktop', 'opening'], expected: true },
        { name: 'children of the desktop opening presenter stay private', segments: ['desktop', 'opening', 'nested'], expected: false },
        { name: 'grouped desktop activity overlay route', segments: ['(app)', 'desktop', 'activity-overlay'], expected: true },
        { name: 'other dev route stays private', segments: ['(app)', 'dev', 'other'], expected: false },
        { name: 'private settings route', segments: ['settings'], expected: false },
        { name: 'grouped private settings route', segments: ['(app)', 'settings'], expected: false },
        { name: 'unknown private route', segments: ['inbox'], expected: false },
        { name: 'nested unknown private route', segments: ['(app)', 'session', '[id]'], expected: false },
        { name: 'ambiguous grouped segment only', segments: ['(auth)', '(protected)'], expected: true },
        { name: 'case-sensitive route mismatch', segments: ['Server'], expected: false },
    ];

    it.each(routeCases)('$name', ({ segments, expected }) => {
        expect(isPublicRouteForUnauthenticated(segments)).toBe(expected);
    });

    it('allows credential-free QA routes before auth only in dev or debug-export builds', () => {
        withDevBuild(true, () => {
            withDebugRouteEnv(undefined, () => {
                expect(isPublicRouteForUnauthenticated(['(app)', 'dev', 'terminal-qa'])).toBe(true);
                expect(isPublicRouteForUnauthenticated(['dev', 'glyphs'])).toBe(true);
                expect(isPublicRouteForUnauthenticated(['dev', 'glyphs', 'nested'])).toBe(false);
                expect(isPublicRouteForUnauthenticated(['dev', 'first-open'])).toBe(true);
                expect(isPublicRouteForUnauthenticated(['dev', 'first-open', 'nested'])).toBe(false);
                expect(isPublicRouteForUnauthenticated(['(app)', 'dev', 'agent-setup'])).toBe(true);
                expect(isPublicRouteForUnauthenticated(['(app)', 'dev', 'changes'])).toBe(true);
                expect(isPublicRouteForUnauthenticated(['(app)', 'dev', 'changes', 'other'])).toBe(false);
                expect(isPublicRouteForUnauthenticated(['(app)', 'dev', 'find'])).toBe(true);
                expect(isPublicRouteForUnauthenticated(['(app)', 'dev', 'find', 'other'])).toBe(false);
                expect(isPublicRouteForUnauthenticated(['(app)', 'dev', 'prompts'])).toBe(true);
                expect(isPublicRouteForUnauthenticated(['(app)', 'dev', 'prompts', 'other'])).toBe(false);
                expect(isPublicRouteForUnauthenticated(['(app)', 'dev', 'scripts'])).toBe(true);
                expect(isPublicRouteForUnauthenticated(['(app)', 'dev', 'scripts', 'other'])).toBe(false);
                expect(isPublicRouteForUnauthenticated(['(app)', 'dev', 'soft-surfaces'])).toBe(true);
                expect(isPublicRouteForUnauthenticated(['dev', 'soft-surfaces'])).toBe(true);
                expect(isPublicRouteForUnauthenticated(['(app)', 'dev', 'cloud-compute'])).toBe(true);
                expect(isPublicRouteForUnauthenticated(['(app)', 'dev', 'cloud-compute', 'other'])).toBe(false);
                expect(isPublicRouteForUnauthenticated(['(app)', 'dev', 'action-confirmations'])).toBe(true);
                expect(isPublicRouteForUnauthenticated(['dev', 'bots-sidebars'])).toBe(true);
                expect(isPublicRouteForUnauthenticated(['dev', 'bots-sidebars', 'nested'])).toBe(false);
                expect(isPublicRouteForUnauthenticated(['(app)', 'dev', 'soft-surfaces', 'other'])).toBe(false);
                expect(isPublicRouteForUnauthenticated(['(app)', 'dev', 'media'])).toBe(true);
                expect(isPublicRouteForUnauthenticated(['(app)', 'dev', 'media', 'other'])).toBe(false);
                expect(isPublicRouteForUnauthenticated(['(app)', 'dev', 'native-approvals'])).toBe(true);
                expect(isPublicRouteForUnauthenticated(['(app)', 'dev', 'native-approvals', 'other'])).toBe(false);
                expect(isPublicRouteForUnauthenticated(['(app)', 'dev', 'session-defaults'])).toBe(true);
                expect(isPublicRouteForUnauthenticated(['(app)', 'dev', 'team-shared'])).toBe(true);
                expect(isPublicRouteForUnauthenticated(['(app)', 'dev', 'team-shared', 'other'])).toBe(false);
                expect(isPublicRouteForUnauthenticated(['(app)', 'dev', 'model-picker-states'])).toBe(true);
                expect(isPublicRouteForUnauthenticated(['dev', 'account-devices'])).toBe(true);
                expect(isPublicRouteForUnauthenticated(['(app)', 'dev', 'workflow-run'])).toBe(true);
                expect(isPublicRouteForUnauthenticated(['(app)', 'dev', 'workflow-run', 'other'])).toBe(false);
                expect(isPublicRouteForUnauthenticated(['dev', 'account-devices', 'other'])).toBe(false);
                expect(isPublicRouteForUnauthenticated(['(app)', 'dev', 'pet-faces'])).toBe(true);
                expect(isPublicRouteForUnauthenticated(['(app)', 'dev', 'pet-faces', 'other'])).toBe(false);
                // Only the exact fixture specimens: other dev screens read the signed-in account.
                expect(isPublicRouteForUnauthenticated(['(app)', 'dev', 'logs'])).toBe(false);
            });
        });

        withDevBuild(false, () => {
            withDebugRouteEnv(undefined, () => {
                expect(isPublicRouteForUnauthenticated(['(app)', 'dev', 'agent-setup'])).toBe(false);
                expect(isPublicRouteForUnauthenticated(['(app)', 'dev', 'changes'])).toBe(false);
                expect(isPublicRouteForUnauthenticated(['(app)', 'dev', 'find'])).toBe(false);
                expect(isPublicRouteForUnauthenticated(['(app)', 'dev', 'prompts'])).toBe(false);
                expect(isPublicRouteForUnauthenticated(['(app)', 'dev', 'scripts'])).toBe(false);
                expect(isPublicRouteForUnauthenticated(['(app)', 'dev', 'soft-surfaces'])).toBe(false);
                expect(isPublicRouteForUnauthenticated(['dev', 'bots-sidebars'])).toBe(false);
                expect(isPublicRouteForUnauthenticated(['(app)', 'dev', 'glyphs'])).toBe(false);
                expect(isPublicRouteForUnauthenticated(['(app)', 'dev', 'first-open'])).toBe(false);
                expect(isPublicRouteForUnauthenticated(['(app)', 'dev', 'media'])).toBe(false);
                expect(isPublicRouteForUnauthenticated(['(app)', 'dev', 'native-approvals'])).toBe(false);
                expect(isPublicRouteForUnauthenticated(['(app)', 'dev', 'session-defaults'])).toBe(false);
                expect(isPublicRouteForUnauthenticated(['(app)', 'dev', 'team-shared'])).toBe(false);
                expect(isPublicRouteForUnauthenticated(['(app)', 'dev', 'model-picker-states'])).toBe(false);
                expect(isPublicRouteForUnauthenticated(['(app)', 'dev', 'terminal-qa'])).toBe(false);
                expect(isPublicRouteForUnauthenticated(['(app)', 'dev', 'action-confirmations'])).toBe(false);
                expect(isPublicRouteForUnauthenticated(['dev', 'account-devices'])).toBe(false);
                expect(isPublicRouteForUnauthenticated(['(app)', 'dev', 'pet-faces'])).toBe(false);
            });
        });

        withDevBuild(false, () => {
            withDebugRouteEnv('1', () => {
                expect(isPublicRouteForUnauthenticated(['(app)', 'dev', 'terminal-qa'])).toBe(true);
                expect(isPublicRouteForUnauthenticated(['(app)', 'dev', 'changes'])).toBe(true);
                expect(isPublicRouteForUnauthenticated(['(app)', 'dev', 'soft-surfaces'])).toBe(true);
            });
        });
    });
});
