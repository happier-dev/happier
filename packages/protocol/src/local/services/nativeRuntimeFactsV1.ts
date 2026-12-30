import { z } from '../../zodRuntimePolicy.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';

export const DeploymentServiceCopiesUnavailableV1Schema = lazyZodSchema(() =>
  z.enum(['container_name', 'host_network', 'fixed_host_port', 'writable_volume', 'database']));
export type DeploymentServiceCopiesUnavailableV1 = z.infer<typeof DeploymentServiceCopiesUnavailableV1Schema>;

const scalar = lazyZodSchema(() => z.nullable(z.union([z.string(), z.number()])));

/** Same redacted structural configuration consumed by deployment review and service detail. */
export const DeploymentReviewServiceV1Schema = lazyZodSchema(() => z.strictObject({
  name: z.string(),
  replicas: scalar,
  replicasFromEnvironment: z.optional(z.literal(true)),
  copiesUnavailable: z.optional(DeploymentServiceCopiesUnavailableV1Schema),
  resources: z.strictObject({ cpus: scalar, memory: scalar }),
  restartPolicy: z.nullable(z.string()),
  healthcheck: z.enum(['configured', 'absent']),
  ports: z.array(z.strictObject({
    target: scalar,
    published: scalar,
    bindAddress: z.nullable(z.string()),
    protocol: z.nullable(z.string()),
  })),
  mounts: z.array(z.strictObject({
    type: z.nullable(z.string()),
    source: z.nullable(z.string()),
    target: z.nullable(z.string()),
    readOnly: z.boolean(),
  })),
}));
export type DeploymentReviewServiceV1 = z.infer<typeof DeploymentReviewServiceV1Schema>;

/** Observed native values only. Missing counters and start clocks stay absent. */
export const MachineServiceObservedAccountingV1Schema = lazyZodSchema(() => z.strictObject({
  memoryBytes: z.optional(z.number().check(z.int(), z.minimum(0))),
  startedAtMs: z.optional(z.number().check(z.int(), z.minimum(1))),
}));

/** The existing capture's facts; unavailable retains its last admitted observation. */
export const MachineServiceNativeRuntimeFactsV1Schema = lazyZodSchema(() => z.strictObject({
  configuration: z.nullable(DeploymentReviewServiceV1Schema),
  runningCopies: z.optional(z.number().check(z.int(), z.nonnegative())),
  lastCopyChange: z.optional(z.strictObject({
    when: z.number().check(z.int(), z.nonnegative()),
    from: z.number().check(z.int(), z.nonnegative()),
    to: z.number().check(z.int(), z.nonnegative()),
    reason: z.enum(['reviewed', 'cpu', 'unhealthy', 'route_unavailable', 'native_failed']),
    cpuPercent: z.optional(z.number().check(z.nonnegative())),
  })),
  /** Redacted effective Docker configuration, per immutable container; environment values never cross this boundary. */
  configurationDetails: z.optional(z.array(z.strictObject({
    nativeResourceId: z.string(),
    image: z.nullable(z.string()),
    imageDigest: z.nullable(z.string()),
    command: z.nullable(z.array(z.string())),
    networks: z.nullable(z.array(z.string())),
    networkMode: z.nullable(z.string()),
    variableNames: z.nullable(z.array(z.string())),
    healthcheck: z.nullable(z.strictObject({
      test: z.array(z.string()),
      intervalNs: z.nullable(z.number().check(z.int(), z.minimum(0))),
    })),
  }))),
  accounting: z.optional(MachineServiceObservedAccountingV1Schema),
  healthSince: z.optional(z.number().check(z.int(), z.minimum(1))),
  observedAt: z.nullable(z.number()),
  freshness: z.enum(['current', 'unavailable']),
}));
export type MachineServiceNativeRuntimeFactsV1 = Readonly<z.infer<typeof MachineServiceNativeRuntimeFactsV1Schema>>;
