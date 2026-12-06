import { SavedDatabaseQueryRefV1Schema } from '@happier-dev/database-protocol/v1';
import { DatabaseValueV1Schema } from '@happier-dev/plugin-sdk/database';
import {
    defineProtocolArray, defineProtocolLiteral, defineProtocolObject, defineProtocolString, defineProtocolUnion,
    type ProtocolSchemaOutput,
} from '@happier-dev/plugin-sdk/protocol';
import { ArtifactRevisionV1Schema, type ArtifactDocumentV1Schema, type ArtifactRevisionV1 } from '@happier-dev/plugin-sdk/resources';
import { createProtocolComposableSchema, ProtocolValidationError } from '@happier-dev/protocol/plugins/actions/protocol-composable-schema';
import { toJSONSchema } from 'zod/mini';

const closed = { policy: 'closed' } as const;
const id = defineProtocolString({ minLength: 1 });
const artifactRevision = createProtocolComposableSchema<ArtifactRevisionV1, ArtifactRevisionV1>(
    () => ({ ...toJSONSchema(ArtifactRevisionV1Schema, { target: 'draft-7' }) }),
    value => {
        const parsed = ArtifactRevisionV1Schema.safeParse(value);
        if (parsed.success) return parsed;
        return {
            success: false,
            error: new ProtocolValidationError(parsed.error.issues.map(issue => ({
                path: issue.path.map(segment => typeof segment === 'number' ? segment : String(segment)),
                code: issue.code,
                message: issue.message,
            }))),
        };
    },
);

export const DataViewRefV1Schema = defineProtocolObject({
    kind: defineProtocolLiteral('database-query'), savedQuery: SavedDatabaseQueryRefV1Schema,
}, closed);
export type DataViewRefV1 = ProtocolSchemaOutput<typeof DataViewRefV1Schema>;

export const AnalyticsViewPresentationV1Schema = defineProtocolObject({ kind: defineProtocolLiteral('table') }, closed);
export const AnalyticsViewParametersV1Schema = defineProtocolArray(DatabaseValueV1Schema);
export const AnalyticsViewTitleV1Schema = defineProtocolString({ minLength: 1 });

export const AnalyticsViewDefinitionInputV1Fields = {
    title: AnalyticsViewTitleV1Schema,
    source: DataViewRefV1Schema,
    presentation: AnalyticsViewPresentationV1Schema,
    parameters: AnalyticsViewParametersV1Schema.optional(),
} as const;

export const AnalyticsViewDefinitionInputV1Schema = defineProtocolObject(AnalyticsViewDefinitionInputV1Fields, closed);
export type AnalyticsViewDefinitionInputV1 = ProtocolSchemaOutput<typeof AnalyticsViewDefinitionInputV1Schema>;

type ArtifactFacts = Pick<ReturnType<typeof ArtifactDocumentV1Schema.parse>,
    'artifactId' | 'ownerAccountId' | 'access' | 'publicAudience' | 'sharedWithTeamScope' | 'revision'>;

export type SavedAnalyticsViewV1 = Readonly<AnalyticsViewDefinitionInputV1 & ArtifactFacts & {
    v: 1;
    hostedDataViewId?: string;
}>;

export const AnalyticsViewUpdateInputV1Schema = defineProtocolObject({
    artifactId: id,
    expectedRevision: artifactRevision,
    ...AnalyticsViewDefinitionInputV1Fields,
}, closed);
export type AnalyticsViewUpdateInputV1 = ProtocolSchemaOutput<typeof AnalyticsViewUpdateInputV1Schema>;

export const AnalyticsViewUpdateResultV1Schema = defineProtocolObject({
    artifactId: id,
    revision: artifactRevision,
    executableChanged: defineProtocolUnion([defineProtocolLiteral(true), defineProtocolLiteral(false)]),
}, closed);
export type AnalyticsViewUpdateResultV1 = ProtocolSchemaOutput<typeof AnalyticsViewUpdateResultV1Schema>;

/** Content-owner assertion supplied under explicit hosted opt-in or renewed consent. */
export const AnalyticsViewHostedConsentInputV1Schema = defineProtocolObject({
    viewRef: defineProtocolObject({ artifactId: id, revision: artifactRevision }, closed),
    sourceRef: SavedDatabaseQueryRefV1Schema,
    contentDigest: id,
    artifactAccess: defineProtocolObject({ ownerAccountId: id, teamId: id.optional() }, closed),
    hostedDataViewId: id.optional(),
}, closed);
export type AnalyticsViewHostedConsentInputV1 = ProtocolSchemaOutput<typeof AnalyticsViewHostedConsentInputV1Schema>;
