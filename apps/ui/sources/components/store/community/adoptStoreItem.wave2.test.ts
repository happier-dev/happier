import { randomUUID } from 'node:crypto';
import { freezeWave2StoreArtifactContentV1 } from '@happier-dev/protocol/artifacts/artifactSharingV1';
import { createActionExecutor } from '@happier-dev/protocol';
import { STORE_ADOPT_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { StoreAdoptResultV1Schema, type RegistryItemPointerV1, type Wave2CommunityArtifactKindV1 } from '@happier-dev/protocol/registries';
import { buildWorkBoardArtifactHeaderV1, readWorkBoardArtifactV1 } from '@happier-dev/protocol/boards/workBoardArtifactV1';
import { buildWorkBoardWidgetKeyV1, WorkBoardV1Schema } from '@happier-dev/protocol/boards/workBoardV1';
import { LaunchProfileV2Schema, SESSION_PRESET_BODY_VERSION } from '@happier-dev/protocol/profiles/v2/schema';
import { roleInstructionsFromTextV1 } from '@happier-dev/protocol/prompts/roles/roleInstructionsV1';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  BOT_TEMPLATE_ARTIFACT_KIND_V1,
  BotTemplateArtifactV1Schema,
  BotTemplateContentV1Schema,
  projectBotTemplateArtifactHeaderV1,
  readBotTemplateArtifactV1,
} from '@happier-dev/protocol/bots/templates/botTemplateV1';
import {
  buildWidgetDefinitionArtifactHeaderV1,
  readWidgetDefinitionArtifactSummaryV1,
  readWidgetDefinitionArtifactV1,
  WIDGET_DEFINITION_ARTIFACT_KIND_V1,
} from '@happier-dev/protocol/widgets/widgetDefinitionArtifactV1';
import { WidgetDefinitionV1Schema } from '@happier-dev/protocol/widgets/widgetDefinitionV1';

const mockExecute = vi.fn();
const mockCreateArtifactDocument = vi.fn();

type TestRecipient = Readonly<{ scope: Readonly<{ serverId: string; accountId: string }>; isCurrent: () => boolean }>;

const executor = createActionExecutor({
  randomUUID,
  registryActionExecute: async ({ actionId, input }) => (await mockExecute(actionId, input)).result,
  artifactAction: async ({ input }) => {
    // The Account's own writer names an item that came without an id.
    const { artifactId = randomUUID(), ...item } = input as Readonly<{ artifactId?: string }>;
    await mockCreateArtifactDocument({ artifactId, ...item });
    return { artifactId, revision: { headerVersion: 1, bodyVersion: 1 } };
  },
});

async function copy(kind: 'asset' | Wave2CommunityArtifactKindV1, source: RegistryItemPointerV1,
  recipient: TestRecipient): Promise<string> {
  const result = await executor.execute(STORE_ADOPT_ACTION_ID_V1, { kind, source }, {
    surface: 'ui', authority: 'present_user', bypassApprovals: true,
    serverId: recipient.scope.serverId, runtimeAccountId: recipient.scope.accountId,
  });
  if (!result.ok) throw Object.assign(new Error(result.error), { code: result.errorCode });
  return StoreAdoptResultV1Schema.parse(result.result).artifactId;
}

async function adoptStoreWave2Artifact(kind: Wave2CommunityArtifactKindV1, source: RegistryItemPointerV1,
  recipient: TestRecipient): Promise<string> {
  return copy(kind, source, recipient);
}

describe('adoptStoreWave2Artifact (R9)', () => {
  const scope = { serverId: 'home-1', accountId: 'acct-1' };
  const recipient = {
    scope,
    isCurrent: () => true,
  } satisfies TestRecipient;

  beforeEach(() => {
    mockExecute.mockReset();
    mockCreateArtifactDocument.mockReset();
  });

  it('copies a pinned Prompt and returns its Artifact identity', async () => {
    const source = { sourceId: 'community', itemId: 'review-prompt', version: '1' };
    const header = { v: 1, kind: 'prompt_doc.v2', title: 'Review prompt' };
    const published = freezeWave2StoreArtifactContentV1('prompt', {
      artifactId: 'publisher-prompt',
      header,
      body: JSON.stringify({ v: 1, markdown: 'Review carefully.', createdAtMs: 1, updatedAtMs: 1 }),
    });
    if (!published) throw new Error('Expected the Prompt publication producer to accept the source');

    mockExecute.mockResolvedValueOnce({
      ok: true,
      result: {
        item: {
          summary: { sourceId: 'community', itemId: 'review-prompt', kind: 'prompt', title: 'Review prompt', version: '1' },
          payload: {
            kind: 'prompt',
            version: '1',
            artifactKind: 'prompt_doc.v2',
            header: published.header,
            body: published.body,
          },
          fetchedAt: 1,
        },
      },
    });
    mockCreateArtifactDocument.mockImplementationOnce(async ({ artifactId }: { artifactId: string }) => ({
      artifactId,
      artifact: { id: artifactId, isDecrypted: true, headerVersion: 1, bodyVersion: 1 },
      revision: { headerVersion: 1, bodyVersion: 1 },
    }));

    const createdId = await adoptStoreWave2Artifact('prompt', source, recipient);

    expect(createdId).toEqual(expect.any(String));
    expect(createdId.length).toBeGreaterThan(0);
    expect(mockCreateArtifactDocument).toHaveBeenCalledTimes(1);
  });

  it('creates a Board that the canonical Board reader can reopen by the allocated ID', async () => {
    const source = { sourceId: 'community', itemId: 'team-board', version: '1' };
    const ref = { instanceId: 'widget', surface: { serverId: 'store', accountId: 'store',
      owner: { kind: 'workBoard' as const, boardId: 'source-board' } } };
    const position = { x: 2, y: 3 };
    const key = buildWorkBoardWidgetKeyV1(ref);
    const board = WorkBoardV1Schema.parse({ id: 'source-board', name: 'Team Board', source: { picked: [], sections: ['running'] },
      widgets: [{ kind: 'widget', ref, instance: { v: 1, id: ref.instanceId, definition: { kind: 'builtin', id: 'summary' }, bindings: {} } }],
      positionsByItemRef: { [key]: position }, itemOrder: [key],
    });
    const header = buildWorkBoardArtifactHeaderV1(board);
    mockExecute.mockResolvedValueOnce({ ok: true, result: { item: {
      summary: { ...source, kind: 'board', title: board.name },
      payload: { kind: 'board', version: source.version, artifactKind: header.kind, header, body: JSON.stringify(board) },
      fetchedAt: 1,
    } } });
    const written = new Map<string, Parameters<typeof readWorkBoardArtifactV1>[0]>();
    mockCreateArtifactDocument.mockImplementationOnce(async row => { written.set(row.artifactId, row); return row; });
    const createdId = await adoptStoreWave2Artifact('board', source, recipient);
    expect(createdId).not.toBe(board.id);
    const reopened = readWorkBoardArtifactV1(written.get(createdId)!);
    const destinationRef = { instanceId: ref.instanceId, surface: { ...scope, owner: { kind: 'workBoard' as const, boardId: createdId } } };
    const destinationKey = buildWorkBoardWidgetKeyV1(destinationRef);
    expect(reopened).toEqual({ ...board, id: createdId, widgets: [{ ...board.widgets![0]!, ref: destinationRef }],
      positionsByItemRef: { [destinationKey]: position }, itemOrder: [destinationKey] });

  });

  it('remaps Widget body and header summary artifact IDs to the newly created Artifact ID', async () => {
    const source = { sourceId: 'community', itemId: 'status-widget', version: '1' };
    const sourceDefinition = WidgetDefinitionV1Schema.parse({
      v: 1,
      id: 'source-widget-id',
      name: 'Status Widget',
      inputs: { fields: [] },
      inputSchema: { type: 'object', additionalProperties: false },
      sizeDeclaration: { sizes: ['medium'], defaultSize: 'medium' },
      provenance: { source: { kind: 'authored' } },
      body: { kind: 'installed', surface: { pluginId: 'acme.widgets', localId: 'status' } },
    });
    const sourceHeader = buildWidgetDefinitionArtifactHeaderV1(sourceDefinition);

    mockExecute.mockResolvedValueOnce({
      ok: true,
      result: {
        item: {
          summary: { sourceId: 'community', itemId: 'status-widget', kind: 'widget', title: 'Status Widget', version: '1' },
          payload: {
            kind: 'widget',
            version: '1',
            artifactKind: WIDGET_DEFINITION_ARTIFACT_KIND_V1,
            header: sourceHeader,
            body: JSON.stringify(sourceDefinition),
          },
          fetchedAt: 1,
        },
      },
    });

    let written: { artifactId: string; header: Record<string, unknown>; body: string } | undefined;
    mockCreateArtifactDocument.mockImplementationOnce(async (args: { artifactId: string; header: Record<string, unknown>; body: string }) => {
      written = args;
      return {
        artifactId: args.artifactId,
        artifact: { id: args.artifactId, isDecrypted: true, headerVersion: 1, bodyVersion: 1 },
        revision: { headerVersion: 1, bodyVersion: 1 },
      };
    });

    const createdId = await adoptStoreWave2Artifact('widget', source, recipient);

    expect(createdId).not.toBe('source-widget-id');
    expect(written).toBeDefined();
    expect(written!.artifactId).toBe(createdId);

    // Canonical Widget readers MUST accept the created Artifact without error.
    const parsedDef = readWidgetDefinitionArtifactV1({
      artifactId: createdId,
      header: written!.header,
      body: written!.body,
    });
    expect(parsedDef.id).toBe(createdId);
    expect(parsedDef.name).toBe('Status Widget');

    const parsedSummary = readWidgetDefinitionArtifactSummaryV1(createdId, written!.header);
    expect(parsedSummary).not.toBeNull();
    expect(parsedSummary?.artifactId).toBe(createdId);
    expect(written!.header.storeCopy).toMatchObject({
      lineage: { source },
    });
  });

  it('produces a Bot template artifact accepted by readBotTemplateArtifactV1', async () => {
    const source = { sourceId: 'community', itemId: 'garden-bot', version: '1.0.0' };
    const botArtifact = BotTemplateArtifactV1Schema.parse({
      v: 1,
      state: 'released',
      release: {
        v: 1,
        version: '1.0.0',
        releasedAtMs: 1_700_000_000_000,
        changelog: 'Initial release',
        content: BotTemplateContentV1Schema.parse({
          v: 1,
          identity: { name: 'Garden Bot', description: 'Helpful gardening advisor' },
          startsAs: {
            preset: LaunchProfileV2Schema.parse({
              v: SESSION_PRESET_BODY_VERSION,
              id: 'template-preset',
              name: 'Garden Bot',
              createdAt: 1,
              updatedAt: 1,
            }),
            role: {
              name: 'Garden Bot',
              instructions: roleInstructionsFromTextV1('Give practical native-plant advice.'),
              runsAs: { kind: 'session' },
              workspaceWrites: 'deny',
              secondOpinion: 'off',
              enabled: true,
            },
            skills: [],
          },
          memoryRules: [],
          needs: { software: [], connectedAccounts: [], mcpServers: [] },
        }),
      },
    });
    const sourceHeader = projectBotTemplateArtifactHeaderV1(botArtifact);

    mockExecute.mockResolvedValueOnce({
      ok: true,
      result: {
        item: {
          summary: { sourceId: 'community', itemId: 'garden-bot', kind: 'botTemplate', title: 'Garden Bot', version: '1.0.0' },
          payload: {
            kind: 'botTemplate',
            version: '1.0.0',
            artifactKind: BOT_TEMPLATE_ARTIFACT_KIND_V1,
            header: sourceHeader,
            body: JSON.stringify(botArtifact),
          },
          fetchedAt: 1,
        },
      },
    });

    let written: { artifactId: string; header: Record<string, unknown>; body: string } | undefined;
    mockCreateArtifactDocument.mockImplementationOnce(async (args: { artifactId: string; header: Record<string, unknown>; body: string }) => {
      written = args;
      return {
        artifactId: args.artifactId,
        artifact: { id: args.artifactId, isDecrypted: true, headerVersion: 1, bodyVersion: 1 },
        revision: { headerVersion: 1, bodyVersion: 1 },
      };
    });

    const createdId = await adoptStoreWave2Artifact('botTemplate', source, recipient);

    expect(createdId).toEqual(expect.any(String));
    expect(written).toBeDefined();
    expect(written!.header.storeCopy).toMatchObject({
      lineage: { source },
    });
    // Canonical Bot template reader MUST accept the adopted Bot release cleanly.
    const parsedBot = readBotTemplateArtifactV1({
      header: written!.header,
      body: written!.body,
    });
    expect(parsedBot).toEqual(botArtifact);
  });
});
