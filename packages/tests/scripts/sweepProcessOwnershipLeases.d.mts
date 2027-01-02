export function looksLikeServerLightCommand(command: string, lease: Readonly<{ metadata?: unknown }>): boolean;

export function sweepStaleProcessOwnershipLeases(params?: Readonly<{
  rootDir?: string;
  leaseKinds?: readonly string[];
}>): Promise<void>;
