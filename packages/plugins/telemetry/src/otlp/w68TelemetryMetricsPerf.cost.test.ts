import { afterEach, describe, expect, it, vi } from "vitest";
import { normalizeOtlpEnvelope } from "./normalization.js";
import { metricSeriesKey } from "../store/metrics.js";
import { analyzeMetricWindow } from "../analysis/metrics.js";

afterEach(() => {
  vi.restoreAllMocks();
});

const noopNormalizeStatement = () => ({
  shape: null,
  fingerprint: null,
  statementKind: "unknown" as const,
  maskedSql: null,
});

describe("W68-PLUGINS-CHAN-P7 Telemetry metrics performance cost contracts", () => {
  it("normalizeOtlpEnvelope, metricSeriesKey, and analyzeMetricWindow avoid per-comparison String.prototype.localeCompare", () => {
    const dataPoints = Array.from({ length: 100 }, (_, i) => ({
      startTimeUnixNano: "1700000000000000000",
      timeUnixNano: String(1_700_000_000_000_000_000n + BigInt(i + 1) * 1_000_000_000n),
      asInt: String(i + 1),
      attributes: [
        { key: "http.route", value: { stringValue: "/api/orders" } },
        { key: "http.request.method", value: { stringValue: "POST" } },
        { key: "http.response.status_code", value: { intValue: "200" } },
        { key: "custom.region", value: { stringValue: "eu-west-1" } },
        { key: "custom.tier", value: { stringValue: "pro" } },
      ],
    }));

    const localeCompareSpy = vi.spyOn(String.prototype, "localeCompare");

    const batch = normalizeOtlpEnvelope(
      "metrics",
      {
        resourceMetrics: [{
          resource: { attributes: [{ key: "service.name", value: { stringValue: "billing" } }] },
          scopeMetrics: [{
            scope: { name: "http-metrics" },
            metrics: [{
              name: "http.server.request.count",
              unit: "1",
              sum: { aggregationTemporality: 2, isMonotonic: true, dataPoints },
            }],
          }],
        }],
      },
      noopNormalizeStatement,
    );

    expect(batch.metrics).toHaveLength(100);
    for (const pt of batch.metrics) {
      expect(metricSeriesKey(pt).length).toBeGreaterThan(0);
    }
    const analysis = analyzeMetricWindow(batch.metrics, {
      since: 1_700_000_000_000,
      until: 1_700_000_200_000,
      statistic: "sum",
    });
    expect(["complete", "partial", "inconclusive"]).toContain(analysis.status);

    // On HEAD: calls String.prototype.localeCompare hundreds of times across metricAttributeIdentity + metricSeriesKey + inMemorySeriesKey.
    expect(localeCompareSpy).toHaveBeenCalledTimes(0);
  });
});
