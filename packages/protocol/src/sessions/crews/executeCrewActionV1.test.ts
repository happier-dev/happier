import { expect, it } from 'vitest';
import {
  acknowledgeSessionCrewUpdateV1, applySessionCrewRowEditV1, readSessionRolesV1, snapshotSessionRolesAtSpawnV1,
} from '../../prompts/roles/sessionRolesSnapshot.js';
import { CrewActionInputSchemasV1, CrewActionOutputSchemasV1 } from './crewActionsV1.js';
import { buildCrewArtifactHeaderV1, type CrewArtifactV1, type CrewRowV1 } from './crewArtifactV1.js';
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

it('acknowledges a promoted Session edit after its parent is removed from the saved Crew', async () => {
  const parent: CrewRowV1 = { rowId: 'parent', as: 'session', label: 'Coordinator', job: '' };
  const retainedParent: CrewRowV1 = { ...parent, rowId: 'retained' };
  const scout: CrewRowV1 = { rowId: 'scout', parentRowId: 'parent', as: 'session', label: 'Scout', job: '' };
  const writer: CrewRowV1 = { ...scout, rowId: 'writer' };
  const reviewer: CrewRowV1 = { ...scout, rowId: 'reviewer', parentRowId: 'retained' };
  const sessionId = 'lead-session';
  const crewId = 'release';
  const startedRevision = { headerVersion: 1, bodyVersion: 1 };
  const expectedRevision = { headerVersion: 1, bodyVersion: 2 };
  const revision = { headerVersion: 1, bodyVersion: 3 };
  const started = { work: { sessionRolesV1: snapshotSessionRolesAtSpawnV1({ roles: {}, crew: {
    source: { kind: 'crew', crewId, crewName: crew.name, revision: startedRevision },
    rows: [parent, retainedParent, scout, writer, reviewer],
  } }) } };
  const reviewed: CrewRowV1 = { ...scout, parentRowId: undefined, job: 'Read overnight failures' };
  const input = CrewActionInputSchemasV1['crews.update'].parse({
    crewId, sessionId, expectedRevision, editedRowIds: ['scout', 'writer', 'reviewer'],
    crew: { ...crew, members: [
      retainedParent, reviewed, { ...reviewed, rowId: 'writer' }, { ...reviewed, rowId: 'reviewer' },
    ] },
  });
  const edited = [scout, writer, reviewer].reduce((metadata, row) => {
    const next = applySessionCrewRowEditV1(metadata, sessionId, { kind: 'upsert', row: { ...row, job: reviewed.job } });
    if (!next) throw new Error('Expected an editable Session Crew');
    return next;
  }, started);
  let metadata = edited;
  const result = await executeCrewActionV1({ actionId: 'crews.update', input }, {}, async request => {
    expect(request).toMatchObject({ actionId: 'artifact.update', input: {
      artifactId: crewId, expectedRevision, body: JSON.stringify(input.crew),
    } });
    // The writer's edit arrives after the Crew request has taken its copy.
    const next = applySessionCrewRowEditV1(metadata, sessionId, {
      kind: 'upsert', row: { ...writer, job: 'Write the release notes' },
    });
    if (!next) throw new Error('Expected an editable Session Crew');
    metadata = next;
    return { artifactId: crewId, revision };
  }, async () => ({
    ok: true,
    acknowledge: async saved => { metadata = acknowledgeSessionCrewUpdateV1(metadata, saved); },
  }));

  expect(result).toEqual({ ok: true, result: { crewId, revision, sessionEditAcknowledged: true } });
  expect(readSessionRolesV1(metadata)?.crew?.editedRowIds).toEqual(['writer', 'reviewer']);
});
