import {
    HOME_DOMAIN_ACTION_IDS_V1,
    homeDomainActionOutputSchemaV1,
    type HomeDomainActionIdV1,
} from '../../src/actions/homeDomainActionFamily.js';
import { ManagedIdentityProviderTestStartResultV1Schema } from '../../src/identity/providers.js';
import { TeamIdentityConnectionTestStartResultV1Schema } from '../../src/teams/identity/connection.js';
import type { ZodMiniType } from '../../src/zodRuntimePolicy.js';
import { answerMembers, fixtureExample, validExample } from './example.js';
import { examples } from './fixtures.js';

export const addedHomeAnswerField = '__futureHomeActionField';
export const homeActionsForAnswerTransport = [...new Set(HOME_DOMAIN_ACTION_IDS_V1)];
const exactAnswers: ReadonlySet<ZodMiniType> = new Set([
    ManagedIdentityProviderTestStartResultV1Schema,
    TeamIdentityConnectionTestStartResultV1Schema,
]);
const provider = {
    v: 1, kind: 'oidc', owner: { kind: 'home' }, id: 'provider', displayName: 'Provider', enabled: false,
    firstEnabledAt: null, securityRevision: 1, revision: 1, lastSuccessfulTest: null, createdByAccountId: null,
    createdAt: 1, updatedAt: 1, teamConsumers: [],
    config: {
        v: 1, kind: 'oidc', issuer: 'https://identity.example', clientId: 'client', scopes: 'openid',
        clientAuthenticationMethod: 'client_secret_post', httpTimeoutSeconds: 30,
        claims: { login: 'login', email: 'email', groups: 'groups' },
        allow: { usersAllowlist: [], emailDomains: [], groupsAny: [], groupsAll: [] },
        fetchUserInfo: false, storeRefreshToken: false, ui: { buttonColor: null, iconHint: null },
    },
    secret: { configured: false, health: 'missing' },
};
// Refinements over scope words, composed token formats and URL origins need wire examples.
const handwritten = [
    ...Object.values(examples).flat(),
    provider,
    { provider, testedAt: 1, subjectPresent: true },
    {
        photoId: 'example', imageUrl: 'https://images.unsplash.com/example', mimeType: 'image/png',
        bytesBase64: 'Zml4dHVyZQ==',
        credit: { text: 'Example credit', url: 'https://unsplash.com/example', providerUrl: 'https://unsplash.com/' },
    },
    { kind: 'bytes', mediaType: 'image/png', contentBase64: 'Zml4dHVyZQ==', rights: { label: 'Example terms' }, credit: null },
];

function isObject(value: unknown): value is Record<string, unknown> {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function addField(value: unknown): unknown {
    if (isObject(value)) return { ...value, [addedHomeAnswerField]: true };
    if (Array.isArray(value)) return value.map(addField);
    return value;
}

export function homeActionTransportExample(id: HomeDomainActionIdV1) {
    const schema = homeDomainActionOutputSchemaV1(id);
    const matches = (value: unknown) => {
        const json = JSON.stringify(value);
        return json !== undefined && schema.safeParse(JSON.parse(json)).success;
    };
    const members = answerMembers(schema, () => false);
    const objectMatch = (value: unknown) => isObject(value) && matches(value);
    const generated = validExample(schema, objectMatch)
        ?? members.map(({ member }) => validExample(member, objectMatch)).find(Boolean);
    const example = generated
        ?? fixtureExample(schema, handwritten, objectMatch)
        ?? validExample(schema, matches)
        ?? fixtureExample(schema, handwritten, matches);
    if (!example || !matches(example.value)) throw new Error(`No wire answer fixture for ${id}`);
    const value: unknown = JSON.parse(JSON.stringify(example.value));
    const extended = addField(value);
    const original = schema.safeParse(extended);
    return {
        schema, value, extended,
        expected: original.success ? original.data : schema.parse(value),
        exact: !original.success && exactAnswers.has(schema),
    };
}
