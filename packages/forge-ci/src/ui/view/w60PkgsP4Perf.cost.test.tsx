import { afterEach, describe, expect, it } from "vitest";
import { formatForgeCiArtifactSizeV1, formatForgeCiRunStartedV1 } from "./format.js";

const OriginalNumberFormat = Intl.NumberFormat;
const OriginalDateTimeFormat = Intl.DateTimeFormat;

afterEach(() => {
  Object.defineProperty(Intl, "NumberFormat", { value: OriginalNumberFormat, configurable: true, writable: true });
  Object.defineProperty(Intl, "DateTimeFormat", { value: OriginalDateTimeFormat, configurable: true, writable: true });
});

describe("W60-PKGS-P4 forge-ci formatting cost contracts", () => {
  it("reuses Intl.NumberFormat and Intl.DateTimeFormat across artifact rows and run facts", () => {
    let nfCount = 0;
    const CountingNF = function (this: unknown, locales?: Intl.LocalesArgument, options?: Intl.NumberFormatOptions) {
      nfCount += 1;
      return new OriginalNumberFormat(locales, options);
    } as unknown as typeof Intl.NumberFormat;
    Object.defineProperty(Intl, "NumberFormat", { value: CountingNF, configurable: true, writable: true });

    let dtfCount = 0;
    const CountingDTF = function (this: unknown, locales?: Intl.LocalesArgument, options?: Intl.DateTimeFormatOptions) {
      dtfCount += 1;
      return new OriginalDateTimeFormat(locales, options);
    } as unknown as typeof Intl.DateTimeFormat;
    Object.defineProperty(Intl, "DateTimeFormat", { value: CountingDTF, configurable: true, writable: true });

    for (let i = 0; i < 100; i += 1) {
      expect(formatForgeCiArtifactSizeV1(512_000, "en-US")).toBeTruthy();
      expect(formatForgeCiArtifactSizeV1(5_400_000, "en-US")).toBeTruthy();
      expect(formatForgeCiRunStartedV1(1_765_000_000_000, "en-US")).toBeTruthy();
    }
    expect(nfCount).toBe(2);
    expect(dtfCount).toBe(1);
  });
});
