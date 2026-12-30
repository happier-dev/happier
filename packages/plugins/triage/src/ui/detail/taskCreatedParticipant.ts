import type { PluginUiHostApi } from '@happier-dev/plugin-sdk/ui';
import type { TriageEntryRefV1, TriageSourceInstanceIdV1, TriageSourceEntrySnapshotV1 } from '@happier-dev/triage-protocol/v1';

type PickerResult = Extract<Awaited<ReturnType<PluginUiHostApi['selectActionInput']>>, { kind: 'taskParticipant' }>;
export type TaskParticipantChoice = NonNullable<PickerResult['choice']>;
export type TaskExecutableParticipant = Exclude<TaskParticipantChoice, { kind: 'person' }>;

export type TriageCreatedTaskStart = Readonly<{
  participant: TaskExecutableParticipant;
  expectedVersion?: TriageSourceEntrySnapshotV1['version'];
}>;

export type TriageCreatedTask = Readonly<{
  entryRef: TriageEntryRefV1;
  sourceInstanceId: TriageSourceInstanceIdV1;
  start?: TriageCreatedTaskStart;
}>;
