import type { NormalizedMetricPoint } from './types.js';

const compareDimensionEntry = (left: readonly [string, unknown], right: readonly [string, unknown]): number =>
 left[0] < right[0] ? -1 : left[0] > right[0] ? 1 : 0;

/** Same emitter stream, independent of its samples and aggregation start/reset. */
export function metricSeriesKey(point: NormalizedMetricPoint): string {
 const dims = Object.entries(point.dimensions);
 if (dims.length > 1) dims.sort(compareDimensionEntry);
 return JSON.stringify([point.name,point.unit,point.metricType,point.temporality,point.scopeName,point.scopeVersion,
  point.resourceSchemaUrl,point.scopeSchemaUrl,point.serviceName,point.serviceVersion,point.serviceInstanceId,point.streamIdentity,
  dims, point.metricType === 'sum' ? point.isMonotonic : null]);
}
