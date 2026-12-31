/**
 * The capture views every capture reader draws (the Environment's Telemetry tab, a worktree's local capture,
 * the exception detail's request): one component set over the `capture/*` read answers.
 */
export {
  CaptureEndpoints, CaptureLogs, CaptureQueries, CaptureTraces, CapturedLogLines, requestLabelOf,
  type CapturedLogBodyReader, type CaptureEndpointAction, type CaptureListDetail, type CapturePageMore,
} from '@happier-dev/plugin-ui/components';
export { CaptureAppLlmCalls, type CaptureAppLlmCallV1 } from './CaptureViews.js';
export {
  CapturedRequestLogs, CapturedRequestSlowest, CapturedRequestWaterfall, projectCapturedLogBody,
  type CapturedTraceV1,
} from './CapturedRequest.js';
export { captureSummaryFailed } from './model.js';
export { telemetryComparisonReasons, type TelemetryComparisonReasonKey } from '../comparisonReasons.js';
export { funnelConversionRate, resolveFunnelPatch, selectFunnel, selectVersionWayFunnel } from '../../analytics/funnels.js';
export { regressionCompareResultSchema } from '../../regressionSchemas.js';
export { compareProductRegression, productAnalyticsBreakdownLimit, resolveDeploymentRegression } from '../../regressionComparison.js';
export { countCapturedQueryExecutions, resolveCapturedLogRequest } from '../../analysis/requests.js';
export { projectWaterfall, slowestSteps } from '../traceWaterfall.js';
export { TELEMETRY_LAST_ISSUE_SEEN_FACT_ID, TELEMETRY_LATEST_ISSUE_ENTRY_FACT_ID, TELEMETRY_OPEN_ISSUES_FIELD } from '../../exceptions/serviceFactIds.js';
/** The metric vocabulary the Telemetry widgets read, shared with the Environment's Metrics view. */
export {
  formatTelemetryMetric,
  intervalErrorRate,
  intervalMetricValue,
  readMetricValue,
  formatTelemetryRoute,
  telemetryWidgetMeasure,
  telemetryWidgetComparedMeasure,
  type TelemetryWidgetMetricV1,
} from '../widgets/telemetryWidgetModel.js';
/** The regression check Workflow an Environment's Telemetry setup opens prefilled (P7 J3). */
export { TELEMETRY_REGRESSION_WORKFLOW_ID_V1 } from '../../regressionWorkflowId.js';
export { ANALYTICS_DIRECT_SOURCE_KEY } from '@happier-dev/analytics/attribution';
