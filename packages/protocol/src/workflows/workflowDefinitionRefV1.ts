import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';
import { buildQualifiedPluginContributionKey, parseQualifiedPluginContributionKey, type PluginContributionIdentityV1 } from '../plugins/contributionIdentity.js';

export type WorkflowDefinitionRefV1 =
  | Readonly<{ kind: 'artifact'; artifactId: string }>
  | Readonly<{ kind: 'builtin'; id: string }>
  | Readonly<{ kind: 'plugin'; contribution: PluginContributionIdentityV1 }>
  | Readonly<{ kind: 'repo'; path: string }>;

export const WORKFLOW_REPOSITORY_DIRECTORY_V1 = '.happier/workflows' as const;
export const WorkflowDefinitionContentUnavailableReasonV1Schema = lazyZodSchema(() => z.enum([
  'invalid_header', 'revision_mismatch', 'missing_body', 'invalid_body', 'not_found', 'history_not_readable',
]));
export type WorkflowDefinitionContentUnavailableReasonV1 = z.infer<typeof WorkflowDefinitionContentUnavailableReasonV1Schema>;
const REPOSITORY_REF_PREFIX = 'repo:';
/** A canonical cross-platform file name within the checkout's Workflow directory. */
const repositoryWorkflowPath = String.raw`\.happier/workflows/[^/\\:\x00-\x1f]+\.ya?ml$(?![\s\S])`;
export const WorkflowRepositoryPathV1Schema = lazyZodSchema(() => z.string().check(z.regex(new RegExp(`^${repositoryWorkflowPath}`, 'u'))));
export const WorkflowRepositoryRefV1Schema = lazyZodSchema(() => z.string().check(z.regex(new RegExp(`^${REPOSITORY_REF_PREFIX}${repositoryWorkflowPath}`, 'u'))));
export const WorkflowRepositoryDigestV1Schema = lazyZodSchema(() => z.string().check(z.regex(/^[0-9a-f]{64}$(?![\s\S])/u)));

const ArtifactIdSchema = lazyZodSchema(() => z.string().check(z.uuid()));
const BuiltinIdSchema = lazyZodSchema(() => z.string().check(z.regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$(?![\s\S])/u)));

/** Routing identities are canonical, never trimmed or repaired. Catalog availability is separate. */
export function parseWorkflowDefinitionRefV1(value: unknown): WorkflowDefinitionRefV1 | null {
  if (typeof value !== 'string') return null;
  if (value.startsWith('builtin:')) {
    const parsed = BuiltinIdSchema.safeParse(value.slice('builtin:'.length));
    return parsed.success ? { kind: 'builtin', id: parsed.data } : null;
  }
  if (value.startsWith('plugin:')) {
    const contribution = parseQualifiedPluginContributionKey(value.slice('plugin:'.length));
    return contribution ? { kind: 'plugin', contribution } : null;
  }
  if (value.startsWith(REPOSITORY_REF_PREFIX)) {
    const parsed = WorkflowRepositoryRefV1Schema.safeParse(value);
    return parsed.success ? { kind: 'repo', path: parsed.data.slice(REPOSITORY_REF_PREFIX.length) } : null;
  }
  return ArtifactIdSchema.safeParse(value).success ? { kind: 'artifact', artifactId: value } : null;
}

export function formatWorkflowDefinitionRefV1(ref: WorkflowDefinitionRefV1): string {
  const value = ref.kind === 'artifact' ? ref.artifactId
    : ref.kind === 'builtin' ? `builtin:${ref.id}`
      : ref.kind === 'repo' ? `${REPOSITORY_REF_PREFIX}${ref.path}`
        : `plugin:${buildQualifiedPluginContributionKey(ref.contribution)}`;
  if (!parseWorkflowDefinitionRefV1(value)) throw new TypeError('Invalid Workflow reference');
  return value;
}

export const WorkflowDefinitionRefV1StringSchema = lazyZodSchema(() => z.string().check(z.refine((value) => parseWorkflowDefinitionRefV1(value) !== null, 'Invalid canonical Workflow reference')));
/** Only these references may cross the server-readable Automation binding boundary. */
export const WorkflowAutomationDefinitionRefV1StringSchema = lazyZodSchema(() => z.string().check(z.refine((value) => {
  const ref = parseWorkflowDefinitionRefV1(value);
  return ref !== null && ref.kind !== 'repo';
}, 'Invalid Workflow reference for an Automation binding')));
export type WorkflowDefinitionRefV1String = z.infer<typeof WorkflowDefinitionRefV1StringSchema>;
