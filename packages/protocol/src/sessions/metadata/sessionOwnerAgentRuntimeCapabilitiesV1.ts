import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';
import { PluginAgentSessionCompactionCapabilityV2Schema } from '../../plugins/contributions/agentSessionCapabilities.js';
import { SessionRollbackModesSchema } from '../rollback.js';
import { SessionCapabilityAgentFactsV1Schema } from '../../reach/capabilityApplyTimingV1.js';

const SessionOwnerCapabilitySupportV1Schema = lazyZodSchema(() => z.strictObject({
  supported: z.boolean(),
}));
const SessionOwnerAgentRuntimeCapabilitySupportLevelV1Schema = lazyZodSchema(() => z.enum([
  'supported',
  'experimental',
  'unsupported',
]));
export const SessionOwnerAgentRuntimeCapabilitiesV1Schema = lazyZodSchema(() => z.strictObject({
  capabilitySelection: z.optional(SessionCapabilityAgentFactsV1Schema),
  rollbackModes: z.optional(SessionRollbackModesSchema),
  localControl: z.optional(z.nullable(z.strictObject({
    supported: z.boolean(),
    topology: z.optional(z.enum(['exclusive', 'shared'])),
    attachStrategy: z.optional(z.enum([
      'terminal_host',
      'provider_attach',
      'unsupported',
    ])),
    remoteWritable: z.optional(z.boolean()),
  }))),
  sessionStorage: z.optional(z.nullable(z.strictObject({
    direct: z.boolean(),
    persisted: z.boolean(),
  }))),
  sessionCapabilities: z.optional(z.nullable(z.strictObject({
    sessionListing: SessionOwnerAgentRuntimeCapabilitySupportLevelV1Schema,
    sessionFork: z.strictObject({
      conversation: SessionOwnerAgentRuntimeCapabilitySupportLevelV1Schema,
      fromMessage: SessionOwnerAgentRuntimeCapabilitySupportLevelV1Schema,
      protocol: z.optional(z.literal('acp')),
    }),
    sessionRollback: z.strictObject({
      conversation: SessionOwnerAgentRuntimeCapabilitySupportLevelV1Schema,
    }),
    usageReporting: z.optional(SessionOwnerAgentRuntimeCapabilitySupportLevelV1Schema),
    usageLimitRecovery: z.optional(z.strictObject({
      checkNow: SessionOwnerAgentRuntimeCapabilitySupportLevelV1Schema,
      // Whether this opened Session's own mode can spend a declared reset credit.
      consumeResetCredit: z.optional(SessionOwnerAgentRuntimeCapabilitySupportLevelV1Schema),
    })),
    compaction: z.optional(z.nullable(PluginAgentSessionCompactionCapabilityV2Schema)),
  }))),
  tools: z.optional(z.nullable(z.strictObject({
    delivery: z.enum([
      'native_mcp',
      'native_extension',
      'shell_bridge',
      'unsupported',
    ]),
    support: SessionOwnerAgentRuntimeCapabilitySupportLevelV1Schema,
  }))),
  handoff: z.optional(z.nullable(z.strictObject({
    vendorStateTransfer: SessionOwnerAgentRuntimeCapabilitySupportLevelV1Schema,
    requiresExplicitSessionId: z.optional(z.boolean()),
  }))),
  executionRun: z.optional(z.nullable(z.strictObject({
    supported: z.boolean(),
    structuredOutputRecovery: z.optional(z.strictObject({
      plan: z.optional(z.enum(['loose-sections', 'none'])),
      delegate: z.optional(z.enum([
        'loose-deliverables',
        'loose-deliverables-with-single-fallback',
        'none',
      ])),
    })),
  }))),
  backend: z.optional(z.strictObject({
    executionRun: z.optional(z.strictObject({
      supported: z.boolean(),
      structuredOutputRecovery: z.optional(z.strictObject({
        plan: z.optional(z.enum(['loose-sections', 'none'])),
        delegate: z.optional(z.enum([
          'loose-deliverables',
          'loose-deliverables-with-single-fallback',
          'none',
        ])),
      })),
    })),
    session: z.optional(z.strictObject({
      media: z.optional(z.strictObject({
        acceptsImageInput: z.optional(SessionOwnerCapabilitySupportV1Schema),
        emitsSessionMedia: z.optional(z.strictObject({
          supported: z.boolean(),
          mediaKinds: z.optional(z.array(z.literal('image'))),
          sources: z.optional(z.array(z.enum([
            'provider-generated',
            'tool-output',
            'acp-content',
            'mcp-content',
          ]))),
          storage: z.optional(z.literal('session-media-file')),
        })),
        nativeImageGeneration: z.optional(z.strictObject({
          supported: z.boolean(),
          mediaKinds: z.optional(z.array(z.literal('image'))),
          streamingPartials: z.optional(z.boolean()),
        })),
      })),
      contextCompaction: z.optional(z.strictObject({
        events: z.strictObject({
          supported: z.boolean(),
          phases: z.optional(z.array(z.enum([
            'started',
            'progress',
            'completed',
            'failed',
            'cancelled',
          ]))),
          tokenCounts: z.optional(z.boolean()),
          progress: z.optional(z.boolean()),
        }),
        manualTrigger: z.strictObject({
          supported: z.boolean(),
          transport: z.optional(z.enum(['native-runtime-hook', 'raw-provider-command'])),
          acceptsInstructions: z.optional(z.boolean()),
        }),
        transcriptInference: SessionOwnerCapabilitySupportV1Schema,
      })),
    })),
  })),
}));
