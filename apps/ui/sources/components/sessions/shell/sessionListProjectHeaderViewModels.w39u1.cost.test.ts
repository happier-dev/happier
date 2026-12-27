import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SessionListIndexItem } from '@/sync/domains/sessionList/sessionListIndex';
import type { WorkspaceRefV1 } from '@/sync/domains/workspaces/workspaceRefModel';
import type { ProjectOrganizationRow } from '@/sync/domains/workspaces/projectAccountRows';
import type { HappierWebRuntimeConfig } from '@/sync/runtime/webRuntimeConfig';
import * as desktopHost from '@/utils/platform/desktopHost';
import * as serverProfiles from '@/sync/domains/server/serverProfiles';
import { getFeatureBuildPolicyDecision } from '@/sync/domains/features/featureBuildPolicy';
import { readConfiguredServerUrlEnv, readConfiguredServerUrlEnvRaw } from '@/sync/domains/server/readConfiguredServerUrlEnv';
import { readOrganizationPolicy } from '@/sync/domains/organizationPolicy/organizationPolicy';
import { canonicalizeServerUrl, createServerUrlComparableKey } from '@/sync/domains/server/url/serverUrlCanonical';
import {
    buildProjectGroupDisplayIndex,
    projectGroupIdentityKey,
    readProjectGroupIdentityKey,
} from '@/sync/domains/workspaces/projectGroupDisplay';
import { buildSessionListProjectHeaderViewModels } from './sessionListProjectHeaderViewModels';

function buildHeaderFixture(count: number, homePrefix: string) {
    const serverId = `${homePrefix}-home`;
    const workspaceRefs: WorkspaceRefV1[] = [];
    const projectOrganizations: ProjectOrganizationRow[] = [];
    const listItems: SessionListIndexItem[] = [];

    for (let i = 0; i < count; i += 1) {
        const projectKey = `proj_${i}`;
        const refId = `wr_${i}`;
        const machineId = `machine_${i % 4}`;
        const rootPath = `/workspace/${homePrefix}/repo-${i}`;
        workspaceRefs.push({
            id: refId,
            serverId,
            machineId,
            rootPath,
            label: `Repo ${i}`,
            projectKey,
            createdAtMs: i + 1,
            lastOpenedAtMs: null,
        });
        projectOrganizations.push({
            key: { kind: 'project-organization', serverId, projectKey },
            revision: 1,
            value: { label: `Project ${i}` },
        });
        listItems.push({
            type: 'header',
            headerKind: 'project',
            groupKey: `group_${homePrefix}_${i}`,
            title: rootPath,
            workspaceKey: `legacy_${i}`,
            projectKey: { serverId, projectKey },
            workspace: { t: 'workspaceScope', serverId, machineId, rootPath },
            workspaceScopeHint: { serverId, machineId, rootPath },
            seedSessionId: `seed_${i}`,
            serverId,
            serverName: 'Primary Home',
        });
    }

    return { serverId, workspaceRefs, projectOrganizations, listItems };
}

function setDesktopRuntimeConfig(config: HappierWebRuntimeConfig | undefined, isTauri = true) {
    vi.stubGlobal('isTauri', isTauri);
    vi.stubGlobal('document', {});
    vi.stubGlobal('window', {
        location: { hostname: 'tauri.localhost' },
        ...(config !== undefined ? { __HAPPIER_WEB_RUNTIME_CONFIG__: config } : {}),
    });
}

afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
});

describe('W39-U1 hot-render env/policy & project-header cost contracts', () => {
    it('eliminates JSON.stringify/JSON.parse and redundant server-profile lookups on N=250 project header rebuilds', () => {
        const { workspaceRefs, projectOrganizations, listItems } = buildHeaderFixture(250, 'w39u1-cost');

        // Prime cache with initial render.
        const initial = buildSessionListProjectHeaderViewModels({
            listItems,
            workspaceRefs,
            projectOrganizations,
        });
        expect(initial.projectHeaderViewModelByGroupKey.size).toBe(250);

        const stringifySpy = vi.spyOn(JSON, 'stringify');
        const parseSpy = vi.spyOn(JSON, 'parse');
        const resolveScopeSpy = vi.spyOn(serverProfiles, 'resolveServerProfileScopeIdForIdentifier');

        // Fresh array references with identical structural content (typical list re-derivation).
        const start = performance.now();
        const repeated = buildSessionListProjectHeaderViewModels({
            listItems: [...listItems],
            workspaceRefs: [...workspaceRefs],
            projectOrganizations: [...projectOrganizations],
        });
        const elapsedMs = performance.now() - start;

        expect(repeated).toBe(initial);
        expect(stringifySpy.mock.calls.length).toBe(0);
        // At most 1 server-profile scope resolution per distinct serverId (0 JSON.parse from header/key code;
        // unpersisted default-profile seeding in serverProfiles may parse build defaults at most twice on that 1 call).
        expect(resolveScopeSpy.mock.calls.length).toBe(1);
        expect(parseSpy.mock.calls.length).toBeLessThanOrEqual(2);
        expect(elapsedMs).toBeGreaterThanOrEqual(0);
    });

    it('avoids JSON.stringify/JSON.parse in projectGroupIdentityKey and preserves exact wire format for special characters', () => {
        const stringifySpy = vi.spyOn(JSON, 'stringify');

        const normal = { serverId: 'home-alpha', projectKey: 'proj_123-abc/def' };
        const key = projectGroupIdentityKey(normal);
        expect(key).toBe('["project","home-alpha","proj_123-abc/def"]');
        expect(stringifySpy.mock.calls.length).toBe(0);

        const parseSpy = vi.spyOn(JSON, 'parse');
        expect(readProjectGroupIdentityKey(key)).toEqual(normal);
        expect(parseSpy.mock.calls.length).toBe(0);

        // Special characters must still match exact JSON.stringify / JSON.parse semantics.
        const special = { serverId: 'home"with\\slash', projectKey: 'line\nbreak","extra' };
        const specialKey = projectGroupIdentityKey(special);
        expect(specialKey).toBe('["project","home\\"with\\\\slash","line\\nbreak\\",\\"extra"]');
        expect(readProjectGroupIdentityKey(specialKey)).toEqual(special);

        // Malformed / non-project strings remain rejected.
        expect(readProjectGroupIdentityKey('["other","home","proj"]')).toBeNull();
        expect(readProjectGroupIdentityKey('["project","","proj"]')).toBeNull();
        expect(readProjectGroupIdentityKey('["project","home",""]')).toBeNull();
        expect(readProjectGroupIdentityKey('["project","home","a","b"]')).toBeNull();
        expect(readProjectGroupIdentityKey('not-json')).toBeNull();
    });

    it('batches server scope resolution once per distinct serverId inside buildProjectGroupDisplayIndex', () => {
        const { workspaceRefs, projectOrganizations } = buildHeaderFixture(100, 'w39u1-index');
        const resolveScopeSpy = vi.spyOn(serverProfiles, 'resolveServerProfileScopeIdForIdentifier');
        const stringifySpy = vi.spyOn(JSON, 'stringify');

        const index = buildProjectGroupDisplayIndex(workspaceRefs, projectOrganizations);
        expect(index.size).toBe(100);
        expect(resolveScopeSpy.mock.calls.length).toBe(1);
        expect(stringifySpy.mock.calls.length).toBe(0);
    });

    it('skips desktopHostKind probes in readOrganizationPolicy when no policy inputs exist and respects runtime overrides', () => {
        const hostKindSpy = vi.spyOn(desktopHost, 'desktopHostKind');

        // Without window/__HAPPIER_WEB_RUNTIME_CONFIG__, policy is absent with 0 desktopHostKind probes.
        for (let i = 0; i < 200; i += 1) {
            expect(readOrganizationPolicy().status).toBe('absent');
        }
        expect(hostKindSpy.mock.calls.length).toBe(0);

        // With empty web runtime config (no org policy fields), still 0 desktopHostKind probes.
        setDesktopRuntimeConfig({ serverUrl: 'https://relay.example.test' }, false);
        for (let i = 0; i < 200; i += 1) {
            expect(readOrganizationPolicy().status).toBe('absent');
        }
        expect(hostKindSpy.mock.calls.length).toBe(0);

        // When org policy inputs appear in Tauri host, policy loads immediately.
        setDesktopRuntimeConfig({
            organizationPolicyJson: JSON.stringify({
                schemaVersion: 1,
                organization: 'Acme',
                home: { url: 'https://acme.example.test', locked: true },
                features: { deny: ['bots'] },
            }),
        }, true);
        expect(readOrganizationPolicy()).toMatchObject({ status: 'loaded', policy: { organization: 'Acme' } });

        // Flipping isTauri to false immediately drops policy on ordinary web.
        vi.stubGlobal('isTauri', false);
        expect(readOrganizationPolicy().status).toBe('absent');
    });

    it('caches feature build policy decisions across steady calls while immediately invalidating on process.env mutations', () => {
        vi.stubEnv('EXPO_PUBLIC_HAPPIER_FEATURE_POLICY_ENV', '');
        vi.stubEnv('EXPO_PUBLIC_HAPPIER_BUILD_FEATURES_ALLOW', '');
        vi.stubEnv('EXPO_PUBLIC_HAPPIER_BUILD_FEATURES_DENY', '');

        expect(getFeatureBuildPolicyDecision('bots')).toBe('neutral');

        // Steady calls hit the cached decision map with 0 desktopHostKind probes.
        const hostKindSpy = vi.spyOn(desktopHost, 'desktopHostKind');
        for (let i = 0; i < 1000; i += 1) {
            expect(getFeatureBuildPolicyDecision('bots')).toBe('neutral');
        }
        expect(hostKindSpy.mock.calls.length).toBe(0);

        // Test-time env mutations immediately invalidate.
        vi.stubEnv('EXPO_PUBLIC_HAPPIER_BUILD_FEATURES_DENY', 'bots');
        expect(getFeatureBuildPolicyDecision('bots')).toBe('deny');

        vi.stubEnv('EXPO_PUBLIC_HAPPIER_BUILD_FEATURES_DENY', '');
        vi.stubEnv('EXPO_PUBLIC_HAPPIER_BUILD_FEATURES_ALLOW', 'bots');
        expect(getFeatureBuildPolicyDecision('bots')).toBe('allow');
        expect(getFeatureBuildPolicyDecision('workflows')).toBe('deny');
    });

    it('fast-paths readConfiguredServerUrlEnvRaw/Env without breaking process.env or globalThis overrides', () => {
        const hostKindSpy = vi.spyOn(desktopHost, 'desktopHostKind');
        vi.stubEnv('EXPO_PUBLIC_HAPPIER_SERVER_URL', '  https://primary.example.test  ');
        vi.stubEnv('EXPO_PUBLIC_HAPPY_SERVER_URL', 'https://legacy.example.test');
        vi.stubEnv('EXPO_PUBLIC_SERVER_URL', 'https://fallback.example.test');

        for (let i = 0; i < 500; i += 1) {
            expect(readConfiguredServerUrlEnvRaw()).toBe('https://primary.example.test');
        }
        expect(hostKindSpy.mock.calls.length).toBe(0);

        // Test-time process.env override takes effect immediately.
        vi.stubEnv('EXPO_PUBLIC_HAPPIER_SERVER_URL', '');
        expect(readConfiguredServerUrlEnvRaw()).toBe('https://legacy.example.test');

        // Web runtime config override takes precedence over env immediately.
        setDesktopRuntimeConfig({ serverUrl: 'https://runtime.example.test' }, false);
        expect(readConfiguredServerUrlEnvRaw()).toBe('https://runtime.example.test');
        expect(readConfiguredServerUrlEnv()).toBe('https://runtime.example.test');

        // Locked organization policy overrides runtime config and env immediately.
        setDesktopRuntimeConfig({
            serverUrl: 'https://runtime.example.test',
            organizationPolicyJson: JSON.stringify({
                schemaVersion: 1,
                organization: 'LockedCorp',
                home: { url: 'https://locked.example.test', locked: true },
            }),
        }, true);
        expect(readConfiguredServerUrlEnvRaw()).toBe('https://locked.example.test');
    });

    it('avoids Map.delete churn on repeated serverUrlCanonical cache hits while preserving bounded eviction', () => {
        const url = 'https://W39U1-Cache.Example.Test:443/api/?q=1#h';
        expect(canonicalizeServerUrl(url)).toBe('https://w39u1-cache.example.test/api');
        expect(createServerUrlComparableKey(url)).toBe('https://w39u1-cache.example.test/api');

        const deleteSpy = vi.spyOn(Map.prototype, 'delete');
        for (let i = 0; i < 500; i += 1) {
            expect(canonicalizeServerUrl(url)).toBe('https://w39u1-cache.example.test/api');
            expect(createServerUrlComparableKey(url)).toBe('https://w39u1-cache.example.test/api');
        }
        expect(deleteSpy.mock.calls.length).toBe(0);
    });

    it('keeps length-prefixed project header cache keys collision-free across delimiters and workspace variants', () => {
        const baseHeader = (rootPath: string, title: string): SessionListIndexItem => ({
            type: 'header',
            headerKind: 'project',
            groupKey: 'collision-group',
            title,
            workspaceKey: 'legacy',
            workspace: { t: 'workspaceScope', serverId: 'home-c', machineId: 'm-1', rootPath },
            workspaceScopeHint: { serverId: 'home-c', machineId: 'm-1', rootPath },
            serverId: 'home-c',
        });

        const first = buildSessionListProjectHeaderViewModels({
            listItems: [baseHeader('/a:b', 'c')],
            workspaceRefs: [],
        });
        const second = buildSessionListProjectHeaderViewModels({
            listItems: [baseHeader('/a', 'b:c')],
            workspaceRefs: [],
        });

        expect(first).not.toBe(second);
        expect(first.projectHeaderViewModelByGroupKey.get('collision-group')?.scopeHint?.rootPath).toBe('/a:b');
        expect(second.projectHeaderViewModelByGroupKey.get('collision-group')?.scopeHint?.rootPath).toBe('/a');
    });
});
