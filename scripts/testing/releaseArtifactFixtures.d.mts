export function createMinisignTestSigner(options?: Readonly<{
  keyIdByte?: number;
  trustedComment?: string;
}>): { publicKeyFile: string; sign: (message: string | Uint8Array) => string };

export function useMinisignProgram(): void;

export function createMinisignProgramKey(options?: Readonly<{ kind?: '0.2' | '0.3' }>): { publicKeyFile: string; signFile: (path: string) => void };

export function releaseTestKeyNodeArgs(keys: Readonly<{ publicKeyFile: string; publicKeyFile02: string }>): string[];

export function createBaseCliRuntimeSmokeFixtureFiles(version: string): Record<string, string>;
export function createWindowsBaseCliRuntimeSmokeFixtureFiles(version: string): Record<string, string>;
