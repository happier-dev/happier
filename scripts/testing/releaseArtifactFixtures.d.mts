export function createMinisignTestSigner(options?: Readonly<{
  keyIdByte?: number;
  trustedComment?: string;
}>): { publicKeyFile: string; sign: (message: string | Uint8Array) => string };

export function createBaseCliRuntimeSmokeFixtureFiles(version: string): Record<string, string>;
export function createWindowsBaseCliRuntimeSmokeFixtureFiles(version: string): Record<string, string>;
