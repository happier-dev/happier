import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installEmptyProjectAccountRowsHttpBoundary } from '@/testkit/http/projectAccountRows';
import { PLUGIN_MANIFEST as antigravity } from '../../../../../../packages/plugins/antigravity/src/manifest';
import { PLUGIN_MANIFEST as claude } from '../../../../../../packages/plugins/claude/src/manifest';
import { PLUGIN_MANIFEST as coderabbit } from '../../../../../../packages/plugins/review-coderabbit/src/manifest';
import { PLUGIN_MANIFEST as customAcp } from '../../../../../../packages/plugins/custom-acp/src/manifest';
import { PLUGIN_MANIFEST as droid } from '../../../../../../packages/plugins/droid/src/manifest';
import { PLUGIN_MANIFEST as fx } from '../../../../../../packages/plugins/fx/src/manifest';
import { PLUGIN_MANIFEST as kilo } from '../../../../../../packages/plugins/kilo/src/manifest';
import { PLUGIN_MANIFEST as kimi } from '../../../../../../packages/plugins/kimi/src/manifest';
import { PLUGIN_MANIFEST as kiro } from '../../../../../../packages/plugins/kiro/src/manifest';
import { PLUGIN_MANIFEST as muse } from '../../../../../../packages/plugins/muse/src/manifest';
import { PLUGIN_MANIFEST as ohmypi } from '../../../../../../packages/plugins/ohmypi/src/manifest';
import { PLUGIN_MANIFEST as opencode } from '../../../../../../packages/plugins/opencode/src/manifest';
import { PLUGIN_MANIFEST as pi } from '../../../../../../packages/plugins/pi/src/manifest';
import { resolveBundledAgentIdFromContributionIdentity } from '@happier-dev/agents';
import { readCatalogEntriesSnapshot } from '@/agent/catalog/registry';
import { createSessionPromptPlanResolver } from './sessionPromptPlan';
import { accountSettingsParse, PluginAgentContributionV2Schema } from '@happier-dev/protocol';
import { resolveSessionSkillPlanV1 } from '@happier-dev/protocol/prompts/library/skills/resolveSessionSkillPlanV1';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import { createApiSessionClientFixture } from '@/testkit/backends/sessionFixtures';
import { resetActiveAccountSettingsSnapshotForTests } from '@/settings/accountSettings/activeAccountSettingsSnapshot';

type Manifest = Readonly<{ id: string; contributes: Readonly<{ agents?: readonly unknown[] }> }>;

const items = Array.from({ length: 140 }, (_, i) => ({ skillId: `skill-${i}`, name: `review-${i}`, digest: '',
  description: `Review description ${i}`, disableModelInvocation: false, userInvocable: true }));
Object.assign(items[0]!, { skillMd: 'Private full skill instructions' });
items.push({ skillId: 'manual', name: 'manual', digest: '', description: 'Only invoked by the user',
  disableModelInvocation: true, userInvocable: true });

/** The first message's instructions of one Session, with the Agent's own declarations. */
async function readSessionInstructions(manifest: Manifest, options: Readonly<{
  nativeSessionId?: string; toolDelivery?: 'native_extension' | 'shell_bridge'; settings?: Record<string, unknown>; metadata?: Parameters<typeof createTestMetadata>[0];
}> = {}) {
  const agent = PluginAgentContributionV2Schema.parse(manifest.contributes.agents?.[0]);
  const toolDelivery = options.toolDelivery ?? ('tools' in agent.capabilities ? agent.capabilities.tools?.delivery : undefined) ?? 'unsupported';
  const plan = resolveSessionSkillPlanV1({
    items, selected: items.map(item => ({ kind: 'skill', id: item.skillId, name: item.name, selected: true, reachEnabled: true,
      selectable: true, reason: 'rule_on', decidedBy: null, sessionOverride: null })),
    excludeNativeSkillNames: [], nativeSkills: { status: 'ok', names: [] },
    agentSkills: ('skills' in agent.capabilities ? agent.capabilities.skills : undefined) ?? null,
    agentHasActionChannel: toolDelivery !== 'unsupported',
  });
  const unexpected = async () => { throw new Error('Unexpected request'); };
  const resolve = createSessionPromptPlanResolver({
    opts: { credentials: { token: 'skill-index-test', encryption: null },
      accountSettingsContext: { source: 'network', settings: accountSettingsParse(options.settings ?? {}),
        settingsVersion: 0, loadedAtMs: 0, settingsSecretsReadKeys: [], whenRefreshed: null } },
    session: Object.assign(createApiSessionClientFixture(), { sessionId: 'session', getMetadataSnapshot: () => createTestMetadata(options.metadata) }),
    agentId: resolveBundledAgentIdFromContributionIdentity({ pluginId: manifest.id, localId: agent.id }) ?? agent.id, ...(options.toolDelivery ? { agentCatalog: { ...readCatalogEntriesSnapshot().claude!, id: agent.id, toolDelivery: options.toolDelivery } } : {}),
    machineId: 'machine', directory: '/repo', memoryRecallGuidanceEnabled: false,
    readNativeSessionId: () => options.nativeSessionId ?? null,
    readSessionSkills: () => ({ plan, indexItems: plan.plan === 'index' ? items : [] }),
    daemonBridge: { resolvePrompt: async () => ({ kind: 'prompt', promptAssetBlocks: [], toolPromptContributions: [] }),
      resolveAgentComposition: unexpected, resolveComposerReference: unexpected, resolveComposerAttachment: unexpected,
      afterComposerAttachmentMessageAccepted: unexpected, transformAgentContext: unexpected,
      transformSessionInput: unexpected, transformAgentRequest: unexpected },
  });
  return { plan: plan.plan, text: await resolve({ baseOverride: 'Base instructions' }) };
}

describe('Skills in a Session\'s instructions', () => {
  beforeEach(() => { installEmptyProjectAccountRowsHttpBoundary(); });
  afterEach(() => { vi.restoreAllMocks(); resetActiveAccountSettingsSnapshotForTests(); });

  it.each(Object.entries({ antigravity, customAcp, droid, fx, kilo, kimi, kiro, muse, ohmypi, opencode }))(
    'lists them for %s, which has no Skill folder of its own', async (_name, manifest) => {
      const { plan, text } = await readSessionInstructions(manifest);
      expect(plan).toBe('index');
      expect(text).toContain('review-139: Review description 139');
      expect(text).toContain('skills_read');
      expect(text).not.toContain('Only invoked by the user');
      expect(text).not.toContain('Private full skill instructions');
    });

  it('lists them again when the Session reopens its native conversation or continues with another Agent', async () => {
    expect((await readSessionInstructions(opencode, { nativeSessionId: 'ses_saved' })).text).toContain('review-139: Review description 139');
    const before = await readSessionInstructions(claude, { nativeSessionId: 'claude-saved' });
    expect(before).toMatchObject({ plan: 'session_dir' });
    expect(before.text).not.toContain('review-139:');
    expect((await readSessionInstructions(opencode)).text).toContain('review-139: Review description 139');
  });

  it.each(['native_extension', 'shell_bridge'] as const)('lists them for a plugin Agent with %s tools and names the call it has', async toolDelivery => {
    const { plan, text } = await readSessionInstructions(kimi, { toolDelivery });
    expect(plan).toBe('index');
    expect(text).toContain('review-139: Review description 139');
    expect(text).toContain('actionId "skills.read"');
    expect(text).not.toContain('skills_read');
  });

  it('names the reading call beside a Skill folder, as the Session offers it', async () => {
    expect((await readSessionInstructions(claude)).text).toContain('skills_read');
    const extension = await readSessionInstructions(pi);
    expect(extension).toMatchObject({ plan: 'session_dir', text: expect.stringContaining('actionId "skills.read"') });
    expect(extension.text).not.toContain('skills_read');
    expect(await readSessionInstructions(coderabbit)).toMatchObject({ plan: 'none', text: expect.not.stringContaining('skills_read') });
  });

  it('names no Skill the Agent cannot read', async () => {
    const withoutTools = await readSessionInstructions(opencode, { metadata: {
      mcpSelectionV1: { v: 1, managedServersEnabled: true, happierToolsEnabled: false, forceIncludeServerIds: [], forceExcludeServerIds: [] } } });
    const switchedOff = await readSessionInstructions(opencode, { settings: {
      actionsSettingsV1: { v: 1, actions: { 'skills.read': { enabled: false } } } } });
    for (const { text } of [withoutTools, switchedOff]) {
      expect(text).toContain('Base instructions');
      expect(text).not.toContain('review-139:');
      expect(text).not.toMatch(/skills[._]read/);
    }
  });
});
