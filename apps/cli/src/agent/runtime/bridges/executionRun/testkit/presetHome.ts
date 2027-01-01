import type { FastifyInstance } from 'fastify';
import { ProfileRecordV1Schema } from '@happier-dev/protocol/profiles/profileRecordV1';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { sealSavedSecretResourceStoredContentV1 } from '@happier-dev/protocol/account/settings/savedSecretResourceContentV1';
import { SAVED_SECRET_RESOURCE_MATERIALS_ROUTE_V1 } from '@happier-dev/protocol/account/settings/savedSecretResourceActionsV1';
import { SESSION_PRESET_BODY_VERSION, type LaunchProfileV2 } from '@happier-dev/protocol/profiles/v2/schema';
import { artifactListResponse } from '@/testkit/http/artifactHome';

export type PresetVariables = readonly Readonly<{ name: string; value: string; isSecret?: boolean }>[];

/** What a Home answers when an Account reads its Presets and has the given one, or none. */
export function readPresetHomeAnswers(presetId: string, variables: PresetVariables | undefined,
  capabilitySelection?: LaunchProfileV2['capabilitySelection'], revision = 2): Readonly<Record<string, unknown>> {
  const transfer = { status: 'present', revision: 1, content: { t: 'plain', v: { v: 1, phase: 'active',
    sourceSettingsVersion: 7, migratedLogicalRevision: 7, inventory: variables ? [{ kind: 'account_row', id: presetId, revision: 1 }] : [] } } };
  return {
    '/v1/account/entity-rows/profiles': { status: 'listed', nextCursor: null, complete: true, diagnostics: [],
      referenceGuardRevision: 0, transferControl: transfer, rows: variables ? [{ id: presetId, revision, content: { t: 'plain',
        v: ProfileRecordV1Schema.parse({ v: 1, id: presetId, enabled: true, promptStack: [], secretBindings: {}, definition: { kind: 'inline',
          profile: { v: SESSION_PRESET_BODY_VERSION, id: presetId, name: 'Mine', createdAt: 1, updatedAt: 1,
            extraEnvironmentVariables: variables, capabilitySelection } } }) } }] : [] },
    '/v1/account/entity-rows/profiles/reference-guard': { status: 'ready', revision: 0 },
    '/v1/account/entity-rows/profiles/transfer': transfer,
    '/v1/account/authoring-memory/lastUsedProfile': { status: 'absent' },
  };
}

/** Adds a Home's Preset reads where every Account keeps its own value, `<accountId>-value`, under the same Preset id. */
export const registerOwnPresets = (presetId: string, variable: string, capabilitySelection?: LaunchProfileV2['capabilitySelection'], readRevision?: (accountId: string) => number) => (home: FastifyInstance): void => {
  home.post('/v1/actions/:actionId/execution-authorization/verify', async () => ({ ok: true }));
  // The fixture's own list predates the header page a Preset read asks for.
  home.addHook('preValidation', async (request, reply) => request.url.startsWith('/v1/artifacts?') && request.url.includes('launch-profile')
    ? reply.send(artifactListResponse(request.url, [])) : undefined);
  for (const path of Object.keys(readPresetHomeAnswers(presetId, undefined))) home.get(path, async request => {
    const { sub } = JSON.parse(Buffer.from(request.headers.authorization!.split('.')[1]!, 'base64url').toString()) as { sub: string };
    return readPresetHomeAnswers(presetId, [{ name: variable, value: `${sub}-value` }], capabilitySelection, readRevision?.(sub))[path];
  });
};

/** Adds a Home's Saved Secret read: every Account keeps its own `<accountId>-secret` under one id, and `privateTo` alone has the private one. */
export const registerOwnSavedSecrets = (ids: Readonly<{ own: string; private: string }>, privateTo: string) => (home: FastifyInstance): void => {
  home.get(SAVED_SECRET_RESOURCE_MATERIALS_ROUTE_V1, async request => {
    const { sub } = JSON.parse(Buffer.from(request.headers.authorization!.split('.')[1]!, 'base64url').toString()) as { sub: string };
    return { resources: [ids.own, ...(sub === privateTo ? [ids.private] : [])].map(resourceId => ({ resourceId, encryptionMode: 'plain', recipientEnvelope: null,
      storedContent: sealSavedSecretResourceStoredContentV1({ resourceId, mode: 'plain', content: { v: 1, name: 'Mine', kind: 'apiKey', value: `${sub}-secret` } }),
      entry: { ref: formatSharedSavedSecretRefV1(resourceId), source: 'shared_resource', relationship: 'owner', ownerAccountId: sub, name: 'Mine', kind: 'apiKey',
        revision: 3, materialStatus: 'ready', capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true } } })) };
  });
};
