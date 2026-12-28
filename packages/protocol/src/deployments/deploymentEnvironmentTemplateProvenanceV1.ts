import { z } from '../zodRuntimePolicy.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { DeploymentTemplateInstantiateInputV1Schema } from './deploymentTemplateInstantiationV1.js';
import { DeploymentTemplateDataV1Schema, DeploymentTemplateV1Schema } from '../plugins/contributions/deploymentTemplates.js';
import { DeploymentTemplateRefV1Schema, DeploymentDigestV1Schema, DeploymentRepositoryDefinitionV1Schema } from './storedAppInputV1.js';
import { DeploymentEnvironmentContentCasV1Schema } from './deploymentArtifactContentReferenceV1.js';
import { DeploymentRevisionV1Schema } from './deploymentIdentifiersV1.js';

// Current Environment artifacts may contain the scalar written before multiple database additions.
// Normalize that stored input once; every live consumer receives the same service inventory.
const databaseInventory = z.union([z.array(DeploymentTemplateDataV1Schema), DeploymentTemplateDataV1Schema]);

/** Private provenance only. Definition owns applied Compose; bindings own all credential references. */
export const DeploymentEnvironmentTemplateProvenanceV1Schema = z.strictObject({
    templateRef: DeploymentTemplateRefV1Schema,
    /** Selected catalog source for the next three-way merge, before bindings and local edits. */
    compose: z.optional(DeploymentTemplateV1Schema.shape.compose),
    /** Names chosen at installation. When present, compose already uses this namespace. */
    installation: z.optional(lazyZodSchema(() => z.strictObject({
        ordinal: z.number().check(z.int(), z.minimum(1)),
        volumeBindings: DeploymentTemplateInstantiateInputV1Schema.shape.volumeBindings,
    }))),
    definition: z.union([
        z.strictObject({ kind: z.literal('stored'), contentRevision: DeploymentRevisionV1Schema, composeDigest: DeploymentDigestV1Schema }),
        DeploymentRepositoryDefinitionV1Schema,
    ]),
    services: z.array(z.string().check(z.minLength(1))),
    health: DeploymentTemplateV1Schema.shape.health,
    volumes: z.optional(DeploymentTemplateV1Schema.shape.volumes),
    data: z.optional(z.pipe(databaseInventory, z.transform((data: z.infer<typeof databaseInventory>) => Array.isArray(data) ? data : [data]))),
    exports: DeploymentTemplateV1Schema.shape.exports,
    loginFields: DeploymentTemplateV1Schema.shape.loginFields,
    firstRunSetup: DeploymentTemplateV1Schema.shape.firstRunSetup,
});
export type DeploymentEnvironmentTemplateProvenanceV1 = z.infer<typeof DeploymentEnvironmentTemplateProvenanceV1Schema>;

/** Instantiation's private metadata CAS transport; a caller cannot acquire another writer with a flag. */
export const DeploymentEnvironmentTemplateSetInputV1Schema = DeploymentEnvironmentContentCasV1Schema;
export type DeploymentEnvironmentTemplateSetInputV1 = z.infer<typeof DeploymentEnvironmentTemplateSetInputV1Schema>;
