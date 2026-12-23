import { randomUUID } from 'node:crypto';
import { z } from 'zod/mini';
import { ArtifactRevisionV1Schema } from '@happier-dev/protocol/artifacts/artifactRevisionV1';
import { CrewRowV1Schema } from '@happier-dev/protocol/sessions/crews/crewArtifactV1';
import type { RegisteredSessionStateFieldMutationV1 } from '@/api/session/client/transport/mutations/sessionClientDurableMutationTypes';
import { RoleActionRefusalV1 } from '@happier-dev/protocol/prompts/roles/accountRoleActions';
import { RoleActionInputSchemasV1 } from '@happier-dev/protocol/prompts/roles/roleActionsV1';
import { acknowledgeSessionCrewUpdateV1, applySessionCrewRowEditV1, projectSessionRoleConfigurationV1, readSessionRolesV1, SessionRoleIdV1Schema, SessionCrewRowV1Schema, SessionRoleConfigurationV1Schema, writeSessionRoleConfigurationV1ToMetadata, writeSessionRoleIdV1ToMetadata } from '@happier-dev/protocol/prompts/roles/sessionRolesSnapshot';

const CrewUpdateAcknowledgementSchema = z.strictObject({
  sessionId: SessionRoleIdV1Schema,
  crewId: SessionRoleIdV1Schema,
  revision: ArtifactRevisionV1Schema,
  saved: z.array(z.strictObject({ rowId: SessionRoleIdV1Schema, row: z.nullable(CrewRowV1Schema) })),
});

/** Private journal intent; the public Action schemas remain the input authority. */
export const SessionRoleEditSchema = z.discriminatedUnion('actionId', [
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
]);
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

/** Only the execution path that persisted this Crew revision can stage this acknowledgement. */
export async function stageSessionCrewUpdateAcknowledgement(params: Parameters<typeof acknowledgeSessionCrewUpdateV1>[1] & Readonly<{
  metadata: Record<string, unknown>;
  source: 'ui' | 'runtime';
  stageSessionStateMutation: (mutation: RegisteredSessionStateFieldMutationV1) => Promise<void>;
}>): Promise<void> {
  const { metadata, source, stageSessionStateMutation, ...saved } = params;
  const edit = SessionRoleEditSchema.parse({ actionId: 'crews.update', input: saved });
  const candidate = applySessionRoleEditToMetadata(metadata, edit);
  if (candidate === metadata) return;
  const next = readSessionRolesV1(candidate);
  if (!next) throw new RoleActionRefusalV1('session_target_unavailable');
  await stageSessionStateMutation({
    v: 1, sessionId: edit.input.sessionId, mutationId: randomUUID(), fieldId: 'intent.sessionRoles',
    deliveryClass: 'durable_required', op: { kind: 'set', value: projectSessionRoleConfigurationV1(next) },
    sessionRoleEdit: edit, source, observedAt: Date.now(),
  });
}
