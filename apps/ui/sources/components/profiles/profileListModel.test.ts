import { describe, expect, it, vi } from 'vitest';
import { joinHappierFacts } from '@happier-dev/plugin-ui/presentation';
import type { ProfileCompatibilitySummary } from '@/sync/domains/profiles/profileCompatibility';
import { AIBackendProfileSchema } from '@/sync/domains/profiles/profileCompatibility';
import { buildProfilesListGroups, getProfileBackendSubtitle, getProfileFacts, getProfileStartTargetTitle, getProfileSubtitle, type ProfileListStrings } from '@/components/profiles/profileListModel';
import { DEFAULT_SESSION_PRESET_ID } from '@happier-dev/protocol/profiles/visibilityV1';
import type { AgentId } from '@/agents/catalog/catalog';
import { installProfilesCommonModuleMocks } from './profilesTestHelpers';

installProfilesCommonModuleMocks({ text: async () => vi.importActual('@/text') });

describe('profileListModel', () => {
    const strings: ProfileListStrings = {
        builtInLabel: 'Built-in',
        customLabel: 'Custom',
        anyAgentLabel: 'Any agent',
        variableCount: (count) => `${count} variable${count === 1 ? '' : 's'}`,
        agentLabelById: {
            claude: 'Claude',
            codex: 'Codex',
            opencode: 'OpenCode',
            gemini: 'Gemini',
            auggie: 'Auggie',
            qwen: 'Qwen',
            kimi: 'Kimi',
            kilo: 'Kilo',
            kiro: 'Kiro',
            pi: 'Pi',
            copilot: 'Copilot',
        } as Record<AgentId, string>,
    };

    function buildProfile(params: {
        isBuiltIn?: boolean;
        compatibility?: Record<string, boolean>;
        compatibilityByTargetKey?: Record<string, boolean>;
    }): ProfileCompatibilitySummary {
        return {
            isBuiltIn: params.isBuiltIn ?? false,
            compatibility: params.compatibility ?? {},
            compatibilityByTargetKey: params.compatibilityByTargetKey,
        };
    }

    it('names a Preset’s Crew and fixed Machine from the supplied catalogs, including unavailable states', () => {
        const profile = {
            startsAs: { kind: 'crew' as const, crewId: 'crew-1' },
            placement: { fixed: { serverId: 'server-1', machineId: 'machine-1' } },
        };
        const base = {
            crewNamesById: new Map([['crew-1', 'Release crew']]), crewCatalogPending: false,
            machineNamesById: { 'machine-1': 'Build box' }, unavailableLabel: 'Unavailable', loadingLabel: 'Loading',
        } as const;
        expect(getProfileStartTargetTitle(profile, base)).toBe(joinHappierFacts('Release crew', 'Build box'));
        expect(getProfileStartTargetTitle({ ...profile, startsAs: { kind: 'crew', crewId: 'gone' } },
            { ...base, machineNamesById: {} })).toBe(joinHappierFacts('Unavailable', 'Unavailable'));
        expect(getProfileStartTargetTitle({ ...profile, startsAs: { kind: 'crew', crewId: 'gone' } },
            { ...base, crewCatalogPending: true, machineNamesById: {} })).toBe(joinHappierFacts('Loading', 'Unavailable'));
    });

    it('builds backend subtitle for enabled compatible agents', () => {
        const profile = buildProfile({
            compatibility: { claude: true, codex: true, opencode: true, gemini: true, auggie: true, qwen: false, kimi: false },
        });
        expect(getProfileBackendSubtitle({ profile, enabledAgentIds: ['claude', 'codex'], strings })).toBe('Claude · Codex');
    });

    it('summarizes compatible agents while retaining the first two identities and the remainder count', () => {
        const profile = buildProfile({ compatibility: { claude: true, codex: true, opencode: true, gemini: true, auggie: true } });
        const enabledAgentIds: AgentId[] = ['claude', 'codex', 'opencode', 'gemini', 'auggie'];
        expect(getProfileBackendSubtitle({ profile, enabledAgentIds, strings })).toBe('Claude · Codex · +3 more');
        expect(getProfileBackendSubtitle({ profile, enabledAgentIds, strings, backendEntries: enabledAgentIds.map(id => ({
            backendTargetKey: `agent:${id}`, builtInAgentId: id, title: strings.agentLabelById[id]!,
        })) })).toBe('Claude · Codex · +3 more');
    });

    it('skips disabled agents even if compatible', () => {
        const profile = buildProfile({
            compatibility: { claude: true, codex: true, opencode: true, gemini: true, auggie: true, qwen: false, kimi: false },
        });
        expect(getProfileBackendSubtitle({ profile, enabledAgentIds: ['claude', 'gemini'], strings })).toBe('Claude · Gemini');
    });

    it('returns empty backend subtitle when no enabled compatible agents exist', () => {
        const profile = buildProfile({
            compatibility: { claude: false, codex: false, opencode: false, gemini: false, auggie: false, qwen: false, kimi: false, kilo: false },
        });
        expect(getProfileBackendSubtitle({ profile, enabledAgentIds: ['claude', 'codex', 'kilo'], strings })).toBe('');
    });

    it('ignores compatible agents when display labels are missing', () => {
        const profile = buildProfile({
            compatibility: { kilo: true },
        });
        const stringsWithMissingKilo = {
            ...strings,
            agentLabelById: { ...strings.agentLabelById, kilo: '' },
        };
        expect(getProfileBackendSubtitle({ profile, enabledAgentIds: ['kilo'], strings: stringsWithMissingKilo })).toBe('');
    });

    it('builds built-in subtitle with backend', () => {
        const profile = buildProfile({
            isBuiltIn: true,
            compatibility: { claude: true, codex: false, opencode: false, gemini: false, auggie: false, qwen: false, kimi: false },
        });
        expect(getProfileSubtitle({ profile, enabledAgentIds: ['claude', 'codex'], strings })).toBe('Claude');
    });

    it('includes configured ACP backend titles when profile compatibility is target-keyed', () => {
        const profile = {
            ...buildProfile({}),
            compatibilityByTargetKey: {
                'backend:custom-backend:configured:custom-backend': true,
                'agent:happier.agent.claude/claude': false,
            },
        } satisfies ProfileCompatibilitySummary;

        expect(getProfileSubtitle({
            profile,
            enabledAgentIds: ['claude'],
            backendEntries: [
                { backendTargetKey: 'agent:happier.agent.claude/claude', title: 'Claude' },
                { backendTargetKey: 'backend:custom-backend:configured:custom-backend', title: 'Custom Backend' },
            ],
            strings,
        })).toBe('Custom Backend');
    });

    it('lists Code and Presets compatible only with configured or installed targets while honoring explicit refusals', () => {
        const bundledKey = 'agent:happier.agent.claude/claude';
        const configuredKey = 'agent:happier.agent.custom-acp/custom-acp:definition:custom-backend';
        const installedKey = 'agent:acme.agent/native';
        const backendEntries = [
            { backendTargetKey: bundledKey, builtInAgentId: 'claude', title: 'Claude' },
            { backendTargetKey: configuredKey, title: 'Custom Backend' },
            { backendTargetKey: installedKey, title: 'Installed Agent' },
        ];
        const make = (id: string, compatibilityByTargetKey: Record<string, boolean>) => AIBackendProfileSchema.parse({
            id, name: id, environmentVariables: [], compatibility: { claude: true }, compatibilityByTargetKey,
            isBuiltIn: false, createdAt: 1, updatedAt: 1, version: '1.0.0',
        });
        const configured = make('configured', { [bundledKey]: false, [configuredKey]: true, [installedKey]: false });
        const installed = make('installed', { [bundledKey]: false, [configuredKey]: false });
        const refused = make('refused', { [bundledKey]: false, [configuredKey]: false, [installedKey]: false });
        const code = { ...make(DEFAULT_SESSION_PRESET_ID, {}), isBuiltIn: true, compatibility: {} };
        const candidates = { enabledAgentIds: ['claude'], backendEntries };
        const params = { ...candidates, customProfiles: [configured, installed, refused], builtInProfiles: [code], favoriteProfileIds: [] };
        const groups = buildProfilesListGroups(params);
        expect(groups.customProfiles.map((profile) => profile.id)).toEqual(['configured', 'installed']);
        for (const backendEntry of backendEntries.slice(1)) {
            const soleTarget = { ...params, enabledAgentIds: [], backendEntries: [backendEntry] };
            expect(buildProfilesListGroups(soleTarget).builtInProfiles.map((profile) => profile.id)).toEqual([code.id]);
            expect(getProfileBackendSubtitle({ profile: code, ...soleTarget, strings })).toBe(backendEntry.title);
        }
        expect(getProfileSubtitle({ profile: configured, ...candidates, strings })).toBe('Custom Backend');
        expect(getProfileSubtitle({ profile: installed, ...candidates, strings })).toBe('Installed Agent');
        expect(getProfileBackendSubtitle({ profile: refused, ...candidates, strings })).toBe('');
    });

    it('builds custom subtitle without backend', () => {
        const profile = buildProfile({
            compatibility: { claude: false, codex: false, opencode: false, gemini: false, auggie: false, qwen: false, kimi: false },
        });
        expect(getProfileSubtitle({ profile, enabledAgentIds: ['claude', 'codex', 'gemini'], strings })).toBe('Custom');
    });

    it('says what distinguishes a profile instead of repeating the same agent inventory', () => {
        const everyAgent = { claude: true, codex: true, gemini: true };
        const enabledAgentIds: AgentId[] = ['claude', 'codex', 'gemini'];
        const describe = (profile: Parameters<typeof getProfileSubtitle>[0]['profile']) =>
            getProfileSubtitle({ profile, enabledAgentIds, strings });

        // The person's own description leads when there is one.
        expect(describe({ ...buildProfile({ compatibility: everyAgent }), description: '  Reviews frontend PRs with Playwright  ' }))
            .toBe('Reviews frontend PRs with Playwright');
        // An agent list appears only when the profile is limited to some agents; what it sets follows.
        expect(describe({ ...buildProfile({ compatibility: { claude: true, codex: false, gemini: false } }),
            environmentVariables: [{ name: 'ANTHROPIC_BASE_URL', value: 'https://proxy.internal' }] }))
            .toBe('Claude · 1 variable');
        expect(describe({ ...buildProfile({ compatibility: everyAgent }), environmentVariables: [
            { name: 'NODE_ENV', value: 'test' }, { name: 'CI', value: '1' }] }))
            .toBe('Any agent · 2 variables');
        expect(describe(buildProfile({ compatibility: everyAgent }))).toBe('Any agent');
    });

    it('states the facts of a profile without its description, for a page that already shows the description', () => {
        const profile = {
            ...buildProfile({ compatibility: { claude: true, codex: false, gemini: false } }),
            description: 'Reviews frontend PRs with Playwright',
            environmentVariables: [{ name: 'ANTHROPIC_BASE_URL', value: 'https://proxy.internal' }],
        };
        expect(getProfileFacts({ profile, enabledAgentIds: ['claude', 'codex', 'gemini'], strings })).toBe('Claude · 1 variable');
    });

    it('leads the facts with the agent a profile starts with, instead of "Any agent"', () => {
        const profile = {
            ...buildProfile({ compatibility: { claude: true, codex: true, gemini: true } }),
            environmentVariables: [{ name: 'CI', value: '1' }],
        };
        expect(getProfileFacts({ profile, enabledAgentIds: ['claude', 'codex', 'gemini'], strings, preferredAgentTitle: 'Codex' }))
            .toBe('Codex · 1 variable');
    });
});

