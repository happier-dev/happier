import { SessionOrganizationBatchResponseV1Schema } from '../sessions/organization/batch.js';
import { projectSessionAllowedItems, sessionAllowedReceipt } from './executor/sessionAllowedOutcome.js';

export const projectSessionOrganizationHistory = sessionAllowedReceipt(SessionOrganizationBatchResponseV1Schema, receipt =>
  projectSessionAllowedItems(receipt.results, item => item.ok ? 'done' : undefined));
