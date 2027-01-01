/** Shared fallback messages; native plugins merge this into their declared locale bundle. */
export const FORGE_CI_ENGLISH_V1 = Object.freeze({
  'forgeCi.state.declined.title': 'Not done',
  'forgeCi.state.declined.body': 'You declined the confirmation. Nothing on {forge} was changed.',
  'forgeCi.state.executionUnavailable.title': '{forge} Actions unavailable',
  'forgeCi.state.executionUnavailable.body': 'This project’s Machine can’t run {forge} Actions right now. Nothing on {forge} was changed.',
  'forgeCi.state.answerLost.body': 'The connection was lost before the answer arrived. Nothing on {forge} was changed.',
  'forgeCi.state.workflowNotAtRef.title': 'Workflow not found there',
  'forgeCi.state.workflowNotAtRef.body': 'This workflow isn’t on the branch or tag you chose. Choose one that has it.',
  'forgeCi.state.rateLimited.title': '{forge} request limit',
  'forgeCi.state.rateLimited.reset': '{forge} is limiting requests from {who}. Requests can resume after {time}.',
  'forgeCi.state.rateLimited.waitingTitle': 'Waiting on {forge}',
  'forgeCi.state.rateLimited.waiting': '{forge} is limiting requests from {who}. Try again when the limit has eased.',
  'forgeCi.state.retry': 'Retry',
  'forgeCi.state.tryAgain': 'Try again',
  'forgeCi.count.running': 'Running',
  'forgeCi.count.failed': 'Failed',
  'forgeCi.count.population': 'Recent branch runs',
  'forgeCi.credentialsExpired': 'Reconnect account',
  'forgeCi.uncertainWriteOutcome': 'Result unknown — check status',
  'forgeCi.safeStatusRefresh': 'Refresh status',
  'forgeCi.annotationsCountUnknown': 'Annotations — count unknown',
});

export const FORGE_CI_TRANSLATIONS_V1 = Object.freeze({ en: FORGE_CI_ENGLISH_V1 });
