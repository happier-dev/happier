import { projectZodProtocolSchema } from '@happier-dev/protocol/plugins/actions/internalProtocolZodAdapter';
import { ArtifactActionOutputSchemasV1, ArtifactGetOutputV1ProtocolSchema } from '@happier-dev/protocol/artifacts/artifactActionsV1';
import {
    readArtifactBodyEditionFactsV1 as canonicalReadEditionFacts,
    type ArtifactBodyEditionFactsV1 as CanonicalEditionFacts,
} from '@happier-dev/protocol/artifacts/artifactBinaryV1';
import type { PluginActionResultById } from '../actions/actionTypeMap.generated.js';
import type { ProtocolComposableSchema } from './protocolFacade.js';

/** What a version of an Artifact file says about itself beside its bytes, such as an earlier picture that may still be inside. */
export type ArtifactBodyEditionFactsV1 = CanonicalEditionFacts;
export const readArtifactBodyEditionFactsV1: (edition?: ArtifactBodyEditionFactsV1 | null) => ArtifactBodyEditionFactsV1 = canonicalReadEditionFacts;

/** The ordinary Artifact Action keeps audience, revision and content admission. */
export const ProtocolArtifactGetOutputV1Schema: ProtocolComposableSchema<PluginActionResultById['artifact.get']> = ArtifactGetOutputV1ProtocolSchema;

export const ProtocolArtifactCreateOutputV1Schema: ProtocolComposableSchema<PluginActionResultById['artifact.create']> =
    projectZodProtocolSchema(ArtifactActionOutputSchemasV1['artifact.create']);
export const ProtocolArtifactListOutputV1Schema: ProtocolComposableSchema<PluginActionResultById['artifact.list']> =
    projectZodProtocolSchema(ArtifactActionOutputSchemasV1['artifact.list']);
