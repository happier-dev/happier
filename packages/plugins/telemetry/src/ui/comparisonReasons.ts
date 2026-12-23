const reasonFallbacks = {
  incompleteMeasurements: 'One window is missing comparable measurements.',
  zeroBaseline: 'Percentage change is unavailable because the baseline is zero.',
  previousDeploymentRequired: 'There is no previous distinct deployment to compare.',
  deploymentSourceUnavailable: 'One deployment has no recorded release identity.',
  previousWindowIncomplete: 'The previous deployment did not run long enough for this window.',
  emptyWindow: 'One deployment has no observations for this window.',
  noTraffic: 'One window has too little recorded traffic.',
  mixedVersions: 'Multiple service versions were observed in one window.',
  sampledTraffic: 'One window contains sampled traces instead of complete measurements.',
  missingCoverage: 'One window has gaps in retained telemetry.',
  incompatibleWindows: 'The recorded measurement windows cannot be compared.',
  incompatibleMeasurements: 'The windows contain different kinds of measurements.',
  reset: 'The metric reset during one window.',
  multipleGaugeSeries: 'Multiple instances reported this metric in one window.',
  httpStatusMissing: 'One window has requests without reported status codes.',
  metricsDisabled: 'Turn on Metrics in the Environment’s Telemetry settings.',
  collectorUnavailable: 'The telemetry collector is unavailable.',
} as const;

export type TelemetryComparisonReasonKey = keyof typeof reasonFallbacks;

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

/** Use the collector's reason codes in both the Environment detail and the optional Metric widget. */
export function telemetryComparisonReasons(
  reasons: readonly string[],
  text: (key: TelemetryComparisonReasonKey, fallback: string) => string,
): readonly string[] {
  const keys: readonly TelemetryComparisonReasonKey[] = reasons.length > 0
    ? [...new Set(reasons.map(reasonKey))]
    : ['incompleteMeasurements'];
  return keys.map(key => text(key, reasonFallbacks[key]));
}
