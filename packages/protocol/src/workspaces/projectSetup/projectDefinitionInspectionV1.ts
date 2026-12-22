import { ProjectSetupReadinessV1Schema, ProjectSetupReviewV1Schema } from '../../actions/projectSetupConsentFailure.js';
import { lazyDefinition, lazyZodSchema } from '../../lazyZodSchema.js';
import { projectZodProtocolSchema } from '../../plugins/actions/internalProtocolZodAdapter.js';
import { EnvVarRequirementSchema } from '../../profiles/environmentVariables.js';
import { ProjectSharedSetupChangeV1Schema } from '../../projects/projectSetupChangeV1.js';
import { z } from '../../zodRuntimePolicy.js';
import { ProjectEffectiveDefinitionV1Schema } from './projectDefinitionCompositionV1.js';
import { ProjectManifestDiagnosticSchema, ProjectManifestFileBasisV1Schema } from './projectManifestDocument.js';
import {
  ProjectDefinitionDetectionV1Schema, ProjectDefinitionImportCandidateV1Schema, ProjectExecutionInputV1Schema,
  ProjectManifestV1Schema, ProjectNativeInvocationPreviewV1Schema, ProjectNativeRefV1Schema, ProjectToolInspectionV1Schema,
} from './projectManifestV1.js';
import { ProjectSetupExportV1Schema } from './projectSetupExportV1.js';

/** Raw author text is delivered only to an open editor or a guarded authoring operation. */
export const ProjectManifestInspectionSnapshotSchema = lazyZodSchema(() => z.strictObject({
  basis: ProjectManifestFileBasisV1Schema,
  document: z.nullable(z.union([
    z.strictObject({ status: z.literal('valid'), manifest: ProjectManifestV1Schema, diagnostics: z.array(ProjectManifestDiagnosticSchema),
      bytes: z.optional(z.string()), original: z.optional(z.record(z.string(), z.unknown())) }),
    z.strictObject({ status: z.literal('invalid'), diagnostics: z.array(ProjectManifestDiagnosticSchema),
      bytes: z.optional(z.string()), original: z.optional(z.unknown()) }),
  ])),
}).check(z.refine(snapshot => (snapshot.basis.kind === 'absent') === (snapshot.document === null),
  'An absent file has no document; a present file has an inspected document')));
export type ProjectManifestInspectionSnapshot = z.infer<typeof ProjectManifestInspectionSnapshotSchema>;
/** Names only: an example's values never cross the Machine inspection boundary. */
export const ProjectEnvironmentImportV1Schema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('environment'), file: z.literal('.env.example'), requirements: z.array(EnvVarRequirementSchema),
  diagnostics: z.array(z.strictObject({ line: z.optional(z.number().check(z.int(), z.positive())),
    code: z.enum(['malformed_dotenv', 'outside_root', 'unreadable_definition']) })),
}));
export type ProjectEnvironmentImportV1 = z.infer<typeof ProjectEnvironmentImportV1Schema>;
export const ProjectDefinitionInspectOutputSchema = lazyZodSchema(() => z.strictObject({
  /** Content hash of this projected result, for a later `ifRevision` revalidation. */
  revision: z.optional(z.string().check(z.minLength(1))),
  /** Import/native/tool detail reads carry only file status, not a complete declaration projection. */
  definitionScope: z.optional(z.literal('statusOnly')),
  definition: ProjectManifestInspectionSnapshotSchema, detection: ProjectDefinitionDetectionV1Schema,
  sharedSetupChange: z.optional(ProjectSharedSetupChangeV1Schema),
  setupExport: z.optional(ProjectSetupExportV1Schema),
  effectiveDefinition: z.optional(ProjectEffectiveDefinitionV1Schema),
  detectionSummary: z.optional(z.strictObject({ total: z.number().check(z.int(), z.nonnegative()),
    scripts: z.number().check(z.int(), z.nonnegative()), services: z.number().check(z.int(), z.nonnegative()),
    sourceFiles: z.optional(z.array(z.string())),
    files: z.array(z.strictObject({ file: z.string(), total: z.number().check(z.int(), z.nonnegative()),
      scripts: z.number().check(z.int(), z.nonnegative()), services: z.number().check(z.int(), z.nonnegative()) })),
  })),
  importCandidates: z.array(ProjectDefinitionImportCandidateV1Schema),
  environmentImport: z.optional(ProjectEnvironmentImportV1Schema),
  commands: z.optional(z.array(z.strictObject({
    name: z.string().check(z.minLength(1)), usage: z.enum(['script', 'service', 'setup']), source: ProjectNativeRefV1Schema,
    availability: z.enum(['available', 'unavailable', 'unresolved', 'ambiguous']), code: z.optional(z.string()),
    invocation: z.optional(ProjectNativeInvocationPreviewV1Schema),
    executionInputs: z.optional(z.array(ProjectExecutionInputV1Schema)),
  }))),
  toolchainExecutionInputs: z.optional(z.array(ProjectExecutionInputV1Schema)),
  /** Non-ignored checkout files the selected literal `execution` command runs, hashed on the SOURCE Machine. */
  commandExecutedFiles: z.optional(z.array(ProjectExecutionInputV1Schema)),
  tools: z.optional(z.array(ProjectToolInspectionV1Schema)),
  setupReadiness: z.optional(ProjectSetupReadinessV1Schema),
  setupReview: z.optional(ProjectSetupReviewV1Schema),
  /** Passive decision from the same setup admission owner used by execution. */
  setupConsent: z.optional(z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('admitted') }),
    z.strictObject({ kind: z.literal('required'), code: z.enum(['project_setup_consent_required', 'project_setup_effect_changed']) }),
    z.strictObject({ kind: z.literal('unavailable'), code: z.string().check(z.minLength(1)) }),
  ])),
}));
export type ProjectDefinitionInspectOutput = z.infer<typeof ProjectDefinitionInspectOutputSchema>;
export const ProjectDefinitionInspectOutputProtocolSchema = lazyDefinition(() => projectZodProtocolSchema(ProjectDefinitionInspectOutputSchema));
