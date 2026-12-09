import { REVIEW_IMPORT_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { readReviewStartActionResultV1 } from '@happier-dev/protocol/actions/specs/executionRunCompletion';
import { readRecord } from '@happier-dev/protocol/inputs/inputRecords';
import { reviewReviewersForEngineIdsV1 } from '@happier-dev/protocol/reviews/reviewStart';

import { openCatalogAction } from '@/components/sessions/actions/openCatalogAction';
import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';

const executeAction = createFrontDoorActionExecute();

/**
 * Import saved review: the catalog Action's own form (Machine, reviewer, saved document, project directory) through
 * the one Action front door. Loading and typed refusals stay in that form; an admitted import opens its Review.
 */
export function openSavedReviewImport(
  params: Readonly<{
    serverId: string;
    onImported: (reviewId: string) => void;
  }>,
): Promise<void> {
  return openCatalogAction({
    spec: getActionSpec(REVIEW_IMPORT_ACTION_ID_V1),
    context: {},
    targetMode: 'ask',
    pickerContext: { serverId: params.serverId },
    execute: async (input) => {
      const result = await executeAction(REVIEW_IMPORT_ACTION_ID_V1, input, {
        surface: 'ui',
      });
      const { engineId } = readRecord(input);
      const started =
        result.ok && typeof engineId === 'string'
          ? readReviewStartActionResultV1(result, {
              reviewers: reviewReviewersForEngineIdsV1([engineId]),
            })
          : null;
      if (started && started.kind !== 'outcome_unknown' && started.reviewRound)
        params.onImported(started.reviewRound.reviewId);
      return result;
    },
  });
}
