import { expect, it } from 'vitest';
import { CrewActionOutputSchemasV1 } from './crewActionsV1.js';
import { buildCrewArtifactHeaderV1, type CrewArtifactV1 } from './crewArtifactV1.js';
import { executeCrewActionV1 } from './executeCrewActionV1.js';

const crew: CrewArtifactV1 = { name: 'Release crew', lead: { rowId: 'lead', as: 'session', label: 'Lead', job: '' }, members: [] };
const owner = { kind: 'team', teamId: 'acme' } as const;

it('says which Team owns a crew and what its manager may do, in the list and when it opens', async () => {
  // A Team-owned row as the Home serves it: no owner Account.
  const row = { artifactId: 'release', owner, access: 'admin' as const, canManageGrants: true, canDelete: true,
    publicAudience: 'none' as const, header: buildCrewArtifactHeaderV1(crew), seq: 1, createdAt: 1, updatedAt: 1 };
  const run = async (request: Parameters<typeof executeCrewActionV1>[0]) => {
    const result = await executeCrewActionV1(request, {}, async ({ actionId }) => actionId === 'artifact.list'
      ? { items: [{ ...row, headerVersion: 1 }] }
      : { artifact: { ...row, body: JSON.stringify(crew), revision: { headerVersion: 1, bodyVersion: 1 } } });
    if (!result.ok) throw new Error(result.errorCode);
    return result.result;
  };
  const ownership = { access: 'admin', owner, canManageGrants: true, canDelete: true };
  expect(CrewActionOutputSchemasV1['crews.list'].parse(await run({ actionId: 'crews.list', input: {} })).items)
    .toEqual([expect.objectContaining({ crewId: 'release', ...ownership })]);
  expect(CrewActionOutputSchemasV1['crews.get'].parse(await run({ actionId: 'crews.get', input: { crewId: 'release' } })))
    .toMatchObject({ crewId: 'release', ...ownership });
});

it('creates a Crew for the named Team through the ordinary document create', async () => {
  const writes: unknown[] = [];
  const result = await executeCrewActionV1({ actionId: 'crews.create', input: { crew, owner } }, {}, async ({ actionId, input }) => {
    writes.push({ actionId, input });
    return { artifactId: 'release', revision: { headerVersion: 1, bodyVersion: 1 } };
  });
  expect(result).toEqual({ ok: true, result: { crewId: 'release', revision: { headerVersion: 1, bodyVersion: 1 } } });
  expect(writes).toEqual([{ actionId: 'artifact.create', input: expect.objectContaining({ owner, body: JSON.stringify(crew) }) }]);
});
