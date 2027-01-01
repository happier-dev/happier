export const TRIAGE_DEFAULT_FIX_ACTION_ID_V1 = 'fix';
export const TRIAGE_SESSION_HANDOFF_ACTION_REF_V1 = Object.freeze({ pluginId: 'happier.triage', localId: 'sessions/run-configured-v1' });

export const TRIAGE_TASKS_COPY_JOB_ACTION_LOCAL_ID_V1 = 'tasks/copy-job-v1';
export const TRIAGE_TASKS_COPY_JOB_ACTION_REF_V1 = Object.freeze({
  pluginId: TRIAGE_SESSION_HANDOFF_ACTION_REF_V1.pluginId, localId: TRIAGE_TASKS_COPY_JOB_ACTION_LOCAL_ID_V1,
});

export const TRIAGE_TASKS_TRANSITION_ACTION_LOCAL_ID_V1 = 'tasks/transition-v1';
export const TRIAGE_TASKS_TRANSITION_ACTION_REF_V1 = Object.freeze({
  pluginId: TRIAGE_SESSION_HANDOFF_ACTION_REF_V1.pluginId, localId: TRIAGE_TASKS_TRANSITION_ACTION_LOCAL_ID_V1,
});

export const TRIAGE_TASKS_READ_ORIGIN_ERROR_ACTION_LOCAL_ID_V1 = 'tasks/read-origin-error-v1';

export const TRIAGE_INTERNAL_TASK_GET_ACTION_LOCAL_ID_V1 = 'internal/tasks/get-v1';

export const INTERNAL_TASK_LIST_ACTION_ID_V1 = 'tasks.internal.list';
export const INTERNAL_TASK_CREATE_ACTION_ID_V1 = 'tasks.internal.create';
export const INTERNAL_TASK_READ_ACTION_ID_V1 = 'tasks.internal.read';
export const INTERNAL_TASK_EDIT_ACTION_ID_V1 = 'tasks.internal.edit';
export const INTERNAL_TASK_TRANSITION_ACTION_ID_V1 = 'tasks.internal.transition';

export const INTERNAL_TASK_DELETE_ACTION_ID_V1 = 'tasks.internal.delete';

export const INTERNAL_TASK_ACTION_IDS = [INTERNAL_TASK_LIST_ACTION_ID_V1, INTERNAL_TASK_CREATE_ACTION_ID_V1, INTERNAL_TASK_EDIT_ACTION_ID_V1, INTERNAL_TASK_TRANSITION_ACTION_ID_V1, INTERNAL_TASK_DELETE_ACTION_ID_V1,
  INTERNAL_TASK_READ_ACTION_ID_V1, 'tasks.internal.share', 'tasks.internal.unshare', 'tasks.internal.grants', 'tasks.internal.prepare',
  'tasks.internal.labels.setColor', 'tasks.internal.labels.clearColor'] as const;
