import { roleInstructionsFromTextV1 } from '@happier-dev/protocol/prompts/roles/roleInstructionsV1';
import { LaunchProfileV2Schema, SESSION_PRESET_BODY_VERSION } from '@happier-dev/protocol/profiles/v2/schema';
import { buildWorkBoardArtifactHeaderV1 } from '@happier-dev/protocol/boards/workBoardArtifactV1';
import { WorkBoardV1Schema } from '@happier-dev/protocol/boards/workBoardV1';
import { RegistryItemPayloadV1Schema } from '@happier-dev/protocol/registries';
import { openStorePayloadPreview } from '../catalog/storePayloadPreview';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  BOT_TEMPLATE_ARTIFACT_KIND_V1,
  BotTemplateArtifactV1Schema,
  BotTemplateContentV1Schema,
  projectBotTemplateArtifactHeaderV1,
  readBotTemplateArtifactV1,
} from '@happier-dev/protocol/bots/templates/botTemplateV1';

const mockReadArtifact = vi.fn();
const mockAssertCurrent = vi.fn();
const mockDispose = vi.fn();

vi.mock('@/sync/ops/actions/actionAccountContext', () => ({
  captureLazyActionAccountContext: vi.fn(async () => ({
    readArtifact: mockReadArtifact,
    assertCurrent: mockAssertCurrent,
    dispose: mockDispose,
  })),
}));

const { freezeArtifactForStore } = await import('./freezeArtifactForStore');

describe('freezeArtifactForStore Wave 2 Bot projection (R9)', () => {
  const scope = { serverId: 'home-1', accountId: 'acct-1' };

  beforeEach(() => {
    mockReadArtifact.mockReset();
    mockAssertCurrent.mockReset();
    mockDispose.mockReset();
  });

  it('projects a draft Bot template through its released-content owner, stripping private candidates and source Session context', async () => {
    const content = BotTemplateContentV1Schema.parse({
      v: 1,
      identity: {
        name: 'Garden Bot',
        description: 'Reusable gardening advice',
        face: {
          style: 'solid',
          body: 'cat',
          palette: 'lagoon',
          seed: 'source-face',
          pet: { kind: 'accountPet', accountPetId: 'private-pet-id' },
        },
      },
      startsAs: { preset: LaunchProfileV2Schema.parse({ v: SESSION_PRESET_BODY_VERSION, id: 'template-preset', name: 'Garden Bot', createdAt: 1, updatedAt: 1 }),
        role: { name: 'Garden Bot', instructions: roleInstructionsFromTextV1('Explain the tradeoffs.'), runsAs: { kind: 'session' as const },
          workspaceWrites: 'deny' as const, secondOpinion: 'off' as const, enabled: true }, skills: [] },
      memoryRules: [],

      needs: { software: [], connectedAccounts: [], mcpServers: [] },
    });
    const draft = BotTemplateArtifactV1Schema.parse({
      v: 1,
      state: 'draft',
      sourceSessionRef: { serverId: 'home-1', sessionId: 'private-session-123' },
      releaseArtifactId: '8e60ee82-ac53-4f6f-b04c-ff7ef873b9c9',
      content,
      candidates: {
        memoryRules: [
          { key: 'selected-rule', text: 'Prefer native plants', selected: true, personal: false, sourceRef: 'private-mem-ref' },
          { key: 'private-rule', text: 'PRIVATE_SECRET_MEMORY', selected: false, personal: true },
        ],
        skills: [
          {
            key: 'private-skill',
            title: 'Private Skill',
            bundleSchemaId: 'skills.skill_md_v1',
            entries: [{ path: 'SKILL.md', contentBase64: Buffer.from('PRIVATE_SKILL_CONTENT').toString('base64'), contentKind: 'utf8' }],
            selection: 'private',
          },
          {
            key: 'general-skill',
            title: 'Raw Local Skill',
            bundleSchemaId: 'skills.skill_md_v1',
            entries: [{ path: 'SKILL.md', contentBase64: Buffer.from('RAW_LOCAL_CONTENT').toString('base64'), contentKind: 'utf8' }],
            selection: 'general_copy',
            generalCopy: {
              title: 'Generalized Skill',
              entries: [{ path: 'SKILL.md', contentBase64: Buffer.from('---\nname: generalized-skill\ndescription: A portable Skill fixture.\n---\nPORTABLE_CONTENT').toString('base64'), contentKind: 'utf8' }],
            },
          },
        ],
      },
    });
    const draftHeader = projectBotTemplateArtifactHeaderV1(draft);

    mockReadArtifact.mockResolvedValueOnce({
      id: 'draft-bot-1',
      access: 'owner',
      title: 'Garden Bot',
      bodyVersion: 2,
      updatedAt: 1_700_000_000_000,
      rawHeader: { ...draftHeader, kind: BOT_TEMPLATE_ARTIFACT_KIND_V1 },
      body: JSON.stringify(draft),
    });

    const frozen = await freezeArtifactForStore(scope, 'draft-bot-1', new AbortController().signal);

    expect(frozen).not.toBeNull();
    expect(frozen!.publication.registryKind).toBe('botTemplate');
    const payload = frozen!.publication.payload;
    if (payload.kind !== 'botTemplate') throw new Error('Expected botTemplate payload');

    const serialized = JSON.stringify(payload);
    expect(serialized).not.toContain('PRIVATE_SECRET_MEMORY');
    expect(serialized).not.toContain('private-session-123');
    expect(serialized).not.toContain('sourceSessionRef');
    expect(serialized).not.toContain('releaseArtifactId');
    expect(serialized).not.toContain('private-mem-ref');
    expect(serialized).not.toContain('private-pet-id');
    expect(serialized).not.toContain('PRIVATE_SKILL_CONTENT');
    expect(serialized).not.toContain('RAW_LOCAL_CONTENT');
    expect(serialized).not.toContain('"candidates"');

    const parsed = readBotTemplateArtifactV1({ header: payload.header, body: payload.body });
    expect(parsed?.state).toBe('released');
    if (parsed?.state !== 'released') throw new Error('Expected released bot template');
    expect(parsed.release.content.memoryRules).toEqual([{ key: 'selected-rule', text: 'Prefer native plants' }]);
    expect(parsed.release.content.startsAs.skills.map(s => s.title)).toEqual(['Generalized Skill']);
    expect(parsed.release.content.identity.face?.pet).toBeUndefined();
  });
});


it('freezes a Board without private Machine selectors and previews the exact admitted payload', async () => {
  const board = WorkBoardV1Schema.parse({
    id: 'source-board', name: 'Board', source: { picked: [], filter: {
      show: ['sessions'], startedBy: [], scope: 'all_accessible', attention: 'any',
      homeServerIds: [], audiences: { include: [], exclude: [] }, tagIds: { include: [], exclude: [] }, source: 'all',
      machines: { include: [{ serverId: 'private-home', machineId: 'private-machine' }], exclude: [] },
    } },
  });
  const rawHeader = buildWorkBoardArtifactHeaderV1(board);
  const body = JSON.stringify(board);
  mockReadArtifact.mockResolvedValueOnce({ id: board.id, access: 'owner', title: board.name, bodyVersion: 1, rawHeader, body });
  const frozen = await freezeArtifactForStore({ serverId: 'home-1', accountId: 'acct-1' }, board.id, new AbortController().signal);
  const payload = frozen?.publication.payload;
  if (!payload || payload.kind !== 'board') throw new Error('Expected a frozen Board');
  expect(JSON.stringify(payload)).not.toContain('private-machine');
  expect(JSON.stringify(payload)).not.toContain('private-home');
  expect(RegistryItemPayloadV1Schema.parse(payload)).toEqual(payload);
  const preview = await openStorePayloadPreview(payload, board.name);
  expect(JSON.parse(preview!.exactText)).toEqual(payload);
});
