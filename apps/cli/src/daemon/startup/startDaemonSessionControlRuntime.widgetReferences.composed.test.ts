import { afterEach, expect, it, vi } from 'vitest';
import axios from 'axios';
import { buildMentionRefForKindV1, MENTION_KIND_V1 } from '@happier-dev/protocol/runtime/input/mentionRefV1';
import { formatInlineReferenceTokenV1 } from '@happier-dev/protocol/runtime/input/inlineReferenceTokenV1';
import { formatWidgetInstanceRefKeyV1 } from '@happier-dev/protocol/widgets';
import { buildWidgetSurfaceArtifactHeaderV1, buildWidgetSurfaceArtifactIdV1, WidgetAreaLayoutV1Schema } from '@happier-dev/protocol/widgets/widgetSurfaceArtifactV1';
import { ArtifactAccessGrantsListResponseV1Schema } from '@happier-dev/protocol/artifacts/artifactAccessV1';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { prepareSessionInputForProviderDispatch } from '@/agent/runtime/turns/prepareSessionInputForProviderDispatch';
import type { startDaemonControlServer } from '@/daemon/controlServer';
import { createInstalledProjectAgentDaemonFixture } from '@/daemon/testkit/installedProjectAgentDaemonFixture';

const boundary = vi.hoisted(() => ({ control: null as Parameters<typeof startDaemonControlServer>[0] | null }));
vi.mock('@/daemon/controlServer', () => ({ startDaemonControlServer: async (input: Parameters<typeof startDaemonControlServer>[0]) => {
  boundary.control = input;
  return { port: 43129, stop: async () => {} };
} }));
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); boundary.control = null; });

it('prepares provider input with the requester Widget title and a typed cross-person refusal', async () => {
  const serverId = 'srv_placed_widget';
  const h = await createInstalledProjectAgentDaemonFixture(() => boundary.control, undefined, true, undefined, undefined, {
    homeServerIdentityId: serverId,
    resolveCurrentMachineExecutionOriginContext: async () => ({ machineId: 'machine', serverIdentityId: serverId }),
  });
  const requester = h.requester.bootstrap.attribution.accountId;
  const requesterToken = h.requester.bootstrap.credentials.token;
  const layout = WidgetAreaLayoutV1Schema.parse({ v: 1, surface: { serverId, accountId: requester,
    owner: { kind: 'corePage', pageId: 'shared-catalog', area: 'start', layoutId: 'first' } }, items: [{ kind: 'widget', instance: {
    v: 1, id: 'selection', definition: { kind: 'builtin', id: 'session_summary' }, displayName: 'Requester widget',
    bindings: { private: { kind: 'value', value: 'PRIVATE WIDGET BODY' } },
  } }] });
  const deniedSurface = { ...layout.surface, accountId: 'another-person' };
  const artifactId = buildWidgetSurfaceArtifactIdV1(layout.surface);
  const deniedArtifactId = buildWidgetSurfaceArtifactIdV1(deniedSurface);
  const reads: unknown[] = [];
  const readHome = vi.mocked(axios.get).getMockImplementation()!;
  vi.mocked(axios.get).mockImplementation(async (url, config) => {
    const path = new URL(String(url)).pathname;
    if (path === `/v1/artifacts/${deniedArtifactId}`) throw new Error('Other Account artifact was requested');
    if (path === `/v1/artifacts/${artifactId}/access/grants`) {
      expect(config?.headers?.Authorization).toBe(`Bearer ${requesterToken}`);
      return { status: 200, data: ArtifactAccessGrantsListResponseV1Schema.parse({ artifactId,
        ownerAccountId: requester, access: 'owner', writtenByOthers: false, grants: [] }) };
    }
    if (path !== `/v1/artifacts/${artifactId}`) return readHome(url, config);
    reads.push(config?.headers?.Authorization);
    return { status: 200, data: { id: artifactId, ownerAccountId: requester, access: 'owner', encryptionMode: 'plain',
      publicAudience: 'none', dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
      header: encodePlainArtifactStoredContent(buildWidgetSurfaceArtifactHeaderV1(layout)),
      body: encodePlainArtifactStoredContent({ body: JSON.stringify(layout) }),
      headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 } };
  });
  const mentions = [layout.surface, deniedSurface].map(surface => {
    const opaque = formatWidgetInstanceRefKeyV1({ surface, instanceId: 'selection' });
    const ref = buildMentionRefForKindV1(MENTION_KIND_V1.widget, opaque);
    return { kind: MENTION_KIND_V1.widget, ref, opaque, label: 'Composer label',
      token: formatInlineReferenceTokenV1({ label: 'Composer label', ref }) };
  });
  const text = mentions.map(({ token }) => token).join(' ');
  const prepared = await prepareSessionInputForProviderDispatch({
    prompt: { text, localId: 'protected-widget-input', structuredInput: { v: 1,
      mentions: mentions.map(({ opaque, ...mention }) => mention) } },
    transformedUserText: text, providerNativeCommand: false, signal: h.signal, localId: 'protected-widget-input', services: {
      catalogs: { readWidgetMentions: async references => {
        const response = await h.dispatch({ kind: 'admitted_facts.read', demand: { kind: 'widget_references', references: [...references] } });
        expect(response).toMatchObject({ ok: true, result: { facts: { references: [
          { ref: mentions[0]?.ref, available: true, label: 'Requester widget' },
          { ref: mentions[1]?.ref, available: false, unavailableCode: 'account_target_mismatch' },
        ] } } });
        if (!response.ok || response.result.kind !== 'admitted_facts' || response.result.facts.kind !== 'widget_references') {
          throw new Error('Missing admitted Widget references');
        }
        return response.result.facts.references;
      } },
    },
  });
  expect(prepared.requiredPrompt).toContain('@Widget "Requester widget"');
  expect(prepared.requiredPrompt).toContain('label="Composer label"; unavailable');
  expect(prepared.requiredPrompt).not.toContain('PRIVATE WIDGET BODY');
  expect(reads).toEqual([`Bearer ${requesterToken}`]);
});
