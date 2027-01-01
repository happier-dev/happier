import { StrictJsonValueSchema } from '../json/strictJsonValue.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { SecretReferenceOverlayV1Schema } from '../profiles/secretReferenceOverlayV1.js';
import { CommandSuccessExitCodesV1Schema } from '../workflows/commandOutputV1.js';
import { WorkflowReadingBasisV1Schema } from '../workflows/workflowReadingV1.js';
import { WorkflowReadingReportDeclarationV1Schema } from '../workflows/workflowReportDeclarationV1.js';
import { ProjectMemoryDemandV1Schema, ProjectNativeRefV1Schema } from '../workspaces/projectSetup/projectManifestV1.js';
import { ProjectExecutionChoiceV1Schema } from '../workspaces/projectWorkerPreferencesV1.js';
import { WorkspaceAddressV1Schema } from '../workspaces/workspaceRefV1.js';
import { z } from '../zodRuntimePolicy.js';

const nonempty = lazyZodSchema(() => z.string().check(z.minLength(1)));

export const ProjectScriptSelectionV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('named'), name: nonempty }),
  z.strictObject({ kind: z.literal('native'), source: ProjectNativeRefV1Schema }),
]));

export const ProjectScriptRunInputV1Schema = lazyZodSchema(() => z.strictObject({
  workspace: WorkspaceAddressV1Schema,
  selection: ProjectScriptSelectionV1Schema,
  scriptInput: z.optional(z.record(z.string(), StrictJsonValueSchema)),
  environmentBindings: z.optional(SecretReferenceOverlayV1Schema),
  choice: z.optional(ProjectExecutionChoiceV1Schema), expectedEffectDigest: z.optional(nonempty),
  memoryDemand: z.optional(ProjectMemoryDemandV1Schema),
  successExitCodes: z.optional(CommandSuccessExitCodesV1Schema),
  report: z.optional(WorkflowReadingReportDeclarationV1Schema),
  expectedReading: z.optional(WorkflowReadingBasisV1Schema),
}).check(z.refine(input => input.expectedReading === undefined || input.selection.kind === 'named',
  { path: ['expectedReading'], message: 'A checked reading needs a named script' }),
z.refine(input => input.scriptInput === undefined || input.selection.kind === 'named',
  { path: ['scriptInput'], message: 'Script input needs a named script' })));
