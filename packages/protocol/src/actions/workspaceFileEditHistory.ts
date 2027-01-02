import { DaemonWorkspaceFileReplaceApplyResponseSchema } from '../machines/workspaceFiles.js';
import { projectSessionAllowedBatchOutcome, sessionAllowedReceipt } from './executor/sessionAllowedOutcome.js';

// Code intelligence and file replacement settle through the same guarded file writer.
export const projectWorkspaceFileEditHistory = sessionAllowedReceipt(DaemonWorkspaceFileReplaceApplyResponseSchema, receipt => {
  if (!receipt.ok) return;
  const applied = receipt.results.filter(item => item.status === 'replaced' || item.status === 'restored').length;
  return projectSessionAllowedBatchOutcome(applied, receipt.results.length - applied + (receipt.cancelled?.length ?? 0),
    receipt.truncated ? 1 : 0);
});
