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
const mockDispose = vi.fn();

vi.mock('@/sync/ops/actions/scopedHomeActionExecutor', () => ({
  scopedHomeActionExecutor: () => mockExecute,
}));

vi.mock('@/sync/ops/actions/actionAccountContext', () => ({
  captureLazyActionAccountContext: vi.fn(async () => ({
    createArtifactDocument: mockCreateArtifactDocument,
    dispose: mockDispose,
  })),
}));

const { adoptStoreWave2Artifact } = await import('./adoptStoreItem');

describe('adoptStoreWave2Artifact (R9)', () => {
  const scope = { serverId: 'home-1', accountId: 'acct-1' };
  const recipient = {
    scope,
    isCurrent: () => true,
  } as unknown as Parameters<typeof adoptStoreWave2Artifact>[2];

  beforeEach(() => {
    mockExecute.mockReset();
    mockCreateArtifactDocument.mockReset();
    mockDispose.mockReset();
  });

  it('accepts the real createArtifactDocument return shape without an ok field', async () => {
    const source = { sourceId: 'community', itemId: 'review-prompt', version: '1' };
    mockExecute.mockResolvedValueOnce({
      ok: true,
      result: {
        item: {
          summary: { sourceId: 'community', itemId: 'review-prompt', kind: 'prompt', title: 'Review prompt', version: '1' },
          payload: {
            kind: 'prompt',
            version: '1',
            artifactKind: 'prompt_doc.v2',
            header: { v: 1, kind: 'prompt_doc.v2', title: 'Review prompt' },
            body: JSON.stringify({ v: 1, markdown: 'Review carefully.' }),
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
    expect(mockDispose).toHaveBeenCalledTimes(1);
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
          instructions: { markdown: 'Give practical native-plant advice.' },
          memoryRules: [],
          skills: [],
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
