export const LOCAL_HISTORY_ACTION = {
  status: 'machines.localHistory.status.get',
  due: 'machines.localHistory.due.list',
  list: 'machines.localHistory.sessions.list',
  preview: 'machines.localHistory.cleanup.preview',
  setCleanup: 'machines.localHistory.cleanup.set',
  keep: 'machines.localHistory.keep',
  letGo: 'machines.localHistory.letGo',
  setRetention: 'machines.localHistory.retention.set',
} as const;

export const LOCAL_HISTORY_READ_ACTION_IDS = [
  LOCAL_HISTORY_ACTION.status, LOCAL_HISTORY_ACTION.due, LOCAL_HISTORY_ACTION.list, LOCAL_HISTORY_ACTION.preview,
] as const;
export const LOCAL_HISTORY_WRITE_ACTION_IDS = [
  LOCAL_HISTORY_ACTION.setCleanup, LOCAL_HISTORY_ACTION.keep, LOCAL_HISTORY_ACTION.letGo, LOCAL_HISTORY_ACTION.setRetention,
] as const;
