import { listCommunityIndexReports } from '@/sync/ops/home/communityIndexModerationOperations';

import { createHomeAdministrationRead } from './homeAdministrationReads';

/**
 * The open Community Index queue of one Home, for its operators. It keeps the last answer while it
 * reads again, and re-reads when the Home publishes a governance change (a decision on any device).
 */
export const homeCommunityReportsRead = createHomeAdministrationRead(listCommunityIndexReports);
