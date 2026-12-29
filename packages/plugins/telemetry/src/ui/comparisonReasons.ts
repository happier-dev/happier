const reasonMessages = {
  incompleteMeasurements: ['plugins.telemetry.comparison.incompleteMeasurements', 'One window is missing comparable measurements.'],
  zeroBaseline: ['plugins.telemetry.comparison.zeroBaseline', 'Percentage change is unavailable because the baseline is zero.'],
  previousDeploymentRequired: ['plugins.telemetry.comparison.previousDeploymentRequired', 'There is no previous distinct deployment to compare.'],
  deploymentSourceUnavailable: ['plugins.telemetry.comparison.deploymentSourceUnavailable', 'One deployment has no recorded release identity.'],
  previousWindowIncomplete: ['plugins.telemetry.comparison.previousWindowIncomplete', 'The previous deployment did not run long enough for this window.'],
  emptyWindow: ['plugins.telemetry.comparison.emptyWindow', 'One deployment has no observations for this window.'],
  noTraffic: ['plugins.telemetry.comparison.noTraffic', 'One window has too little recorded traffic.'],
  mixedVersions: ['plugins.telemetry.comparison.mixedVersions', 'Multiple service versions were observed in one window.'],
  sampledTraffic: ['plugins.telemetry.comparison.sampledTraffic', 'One window contains sampled traces instead of complete measurements.'],
  missingCoverage: ['plugins.telemetry.comparison.missingCoverage', 'One window has gaps in retained telemetry.'],
  incompatibleWindows: ['plugins.telemetry.comparison.incompatibleWindows', 'The recorded measurement windows cannot be compared.'],
  incompatibleMeasurements: ['plugins.telemetry.comparison.incompatibleMeasurements', 'The windows contain different kinds of measurements.'],
  reset: ['plugins.telemetry.comparison.reset', 'The metric reset during one window.'],
  multipleGaugeSeries: ['plugins.telemetry.comparison.multipleGaugeSeries', 'Multiple instances reported this metric in one window.'],
  httpStatusMissing: ['plugins.telemetry.comparison.httpStatusMissing', 'One window has requests without reported status codes.'],
  metricsDisabled: ['plugins.telemetry.comparison.metricsDisabled', 'Turn on Metrics in the Environment’s Telemetry settings.'],
  collectorUnavailable: ['plugins.telemetry.comparison.collectorUnavailable', 'The telemetry collector is unavailable.'],
} as const;

export type TelemetryComparisonReasonKey = keyof typeof reasonMessages;

function reasonKey(reason: string): TelemetryComparisonReasonKey {
  switch (reason) {
    case 'zero_baseline': return 'zeroBaseline';
    case 'previous_deployment_required': return 'previousDeploymentRequired';
    case 'deployment_source_unavailable': return 'deploymentSourceUnavailable';
    case 'previous_window_incomplete': return 'previousWindowIncomplete';
    case 'observation_window_empty': return 'emptyWindow';
    case 'no_traffic': return 'noTraffic';
    case 'mixed_versions': return 'mixedVersions';
    case 'sampled_traffic': return 'sampledTraffic';
    case 'capture_coverage_lost':
    case 'boundary_gap':
    case 'gap':
    case 'missing_baseline':
    case 'no_complete_interval': return 'missingCoverage';
    case 'incompatible_windows':
    case 'incomparable_intervals': return 'incompatibleWindows';
    case 'incompatible_measurements':
    case 'incompatible_series':
    case 'incompatible_histograms': return 'incompatibleMeasurements';
    case 'reset': return 'reset';
    case 'multiple_gauge_series': return 'multipleGaugeSeries';
    case 'http_status_missing': return 'httpStatusMissing';
    case 'metrics_disabled': return 'metricsDisabled';
    case 'collector_unavailable': return 'collectorUnavailable';
    default: return 'incompleteMeasurements';
  }
}

function comparisonReasonKeys(reasons: readonly string[]): readonly TelemetryComparisonReasonKey[] {
  return reasons.length > 0 ? [...new Set(reasons.map(reasonKey))] : ['incompleteMeasurements'];
}

/** Format collector reasons with the caller's translation namespace. */
export function telemetryComparisonReasons(
  reasons: readonly string[],
  text: (key: TelemetryComparisonReasonKey, fallback: string) => string,
): readonly string[] {
  return comparisonReasonKeys(reasons).map(key => text(key, reasonMessages[key][1]));
}

export function translatedTelemetryComparisonReasons(
  reasons: readonly string[],
  text: (key: string, fallback: string) => string,
): readonly string[] {
  return comparisonReasonKeys(reasons).map(reason => {
    const [key, fallback] = reasonMessages[reason];
    return text(key, fallback);
  });
}
