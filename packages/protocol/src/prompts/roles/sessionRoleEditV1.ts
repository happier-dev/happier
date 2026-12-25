import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';
import { ArtifactRevisionV1Schema } from '../../artifacts/artifactRevisionV1.js';
import { CrewRowV1Schema } from '../../sessions/crews/crewArtifactV1.js';
import { RoleActionRefusalV1 } from './accountRoleActions.js';
import { RoleActionInputSchemasV1 } from './roleActionsV1.js';
import { acknowledgeSessionCrewUpdateV1, applySessionCrewRowEditV1, readSessionRolesV1, SessionRoleIdV1Schema, SessionCrewRowV1Schema, SessionRoleConfigurationV1Schema, writeSessionRoleConfigurationV1ToMetadata, writeSessionRoleIdV1ToMetadata } from './sessionRolesSnapshot.js';

/** The Session follows the edit, and its runner can't write the owner's record: the device that asked saves it there. */
export const SESSION_ROLE_SAVED_BY_REQUESTER_V1 = 'session_role_saved_by_requester';
/** Nobody who could save this Role edit takes part in it. */
export const SESSION_ROLE_NOT_SAVED_V1 = 'session_role_not_saved';

const CrewUpdateAcknowledgementSchema = lazyZodSchema(() => z.strictObject({
  sessionId: SessionRoleIdV1Schema,
  crewId: SessionRoleIdV1Schema,
  revision: ArtifactRevisionV1Schema,
  saved: z.array(z.strictObject({ rowId: SessionRoleIdV1Schema, row: z.nullable(CrewRowV1Schema) })),
}));

/** Private journal intent; the public Action schemas remain the input authority. */
export const SessionRoleEditSchema = lazyZodSchema(() => z.discriminatedUnion('actionId', [
  z.strictObject({ actionId: z.literal('session.role.set'), input: RoleActionInputSchemasV1['session.role.set'] }),
  z.strictObject({ actionId: z.literal('session.notes.set'), input: RoleActionInputSchemasV1['session.notes.set'] }),
  z.strictObject({ actionId: z.literal('session.roles.override.set'), input: RoleActionInputSchemasV1['session.roles.override.set'] }),
  z.strictObject({ actionId: z.literal('session.roles.override.clear'), input: RoleActionInputSchemasV1['session.roles.override.clear'] }),
  z.strictObject({
    actionId: z.literal('session.roles.add'),
    input: z.extend(RoleActionInputSchemasV1['session.roles.add'], { row: SessionCrewRowV1Schema }),
  }),
  z.strictObject({ actionId: z.literal('session.roles.remove'), input: RoleActionInputSchemasV1['session.roles.remove'] }),
  z.strictObject({ actionId: z.literal('crews.update'), input: CrewUpdateAcknowledgementSchema }),
]));
export type SessionRoleEdit = z.infer<typeof SessionRoleEditSchema>;

/** Apply only the requested edit, including after a deferred write or journal recovery. */
export function applySessionRoleEditToMetadata<T extends Record<string, unknown>>(metadata: T, edit: SessionRoleEdit): T {
  if (edit.actionId === 'crews.update') return acknowledgeSessionCrewUpdateV1(metadata, edit.input);
  if (edit.actionId === 'session.roles.add' || edit.actionId === 'session.roles.remove') {
    const rowEdit = edit.actionId === 'session.roles.add'
      ? { kind: 'upsert' as const, row: edit.input.row }
      : { kind: 'remove' as const, rowId: edit.input.rowId };
    const next = applySessionCrewRowEditV1(metadata, edit.input.sessionId, rowEdit);
    if (!next) throw new RoleActionRefusalV1('invalid_parameters');
    return next;
  }
  if (edit.actionId === 'session.role.set' && edit.input.roleId !== undefined) {
    metadata = writeSessionRoleIdV1ToMetadata(metadata, edit.input.roleId);
  }
  const current = readSessionRolesV1(metadata);
  const configuration = SessionRoleConfigurationV1Schema.parse({
    overrides: current?.overrides ?? {}, sessionRoles: current?.sessionRoles ?? {}, notes: current?.notes ?? '',
    ...(current?.inheritedFrom ? { inheritedFrom: current.inheritedFrom } : {}),
  });
  switch (edit.actionId) {
    case 'session.role.set':
      if (edit.input.answersWorkerQuestions !== undefined) configuration.answersWorkerQuestions = edit.input.answersWorkerQuestions;
      break;
    case 'session.notes.set': configuration.notes = edit.input.notes; break;
    case 'session.roles.override.set': {
      const { sessionId: _sessionId, ...override } = edit.input;
      configuration.overrides[override.roleId] = { ...configuration.overrides[override.roleId], ...override };
      break;
    }
    case 'session.roles.override.clear': delete configuration.overrides[edit.input.roleId]; break;
  }
  return writeSessionRoleConfigurationV1ToMetadata(metadata, configuration);
}
