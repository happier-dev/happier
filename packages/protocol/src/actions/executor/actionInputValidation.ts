import { z, type core } from '../../zodRuntimePolicy.js';
import type { ErrorObject } from 'ajv';
import type { PluginJsonSchemaValidator } from '../../plugins/actions/protocolComposableSchema.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { BotFaceShapeConstraintSchema, type BotFaceShapeConstraint } from '../../sessions/identity/botFaceShapeValidation.js';
import { INVITATION_TOKEN_EXPECTED_MESSAGE } from '../../teams/invitationToken.js';

import type { ActionExecuteFailure } from '../actionExecutionResult.js';

type JsonPrimitive = string | number | boolean | null;
type ActionInputIssue = Readonly<{
  code: string;
  path: readonly (string | number)[];
  message?: string;
  expected?: string;
  acceptedValues?: readonly JsonPrimitive[];
  constraint?: BotFaceShapeConstraint;
}>;

/** Diagnostic facts are additive-open/drop; input-bearing extras never survive forwarding. */
export const ActionInputIssueSchema = lazyZodSchema(() => z.object({
  code: z.string(),
  path: z.array(z.union([z.string(), z.number()])),
  message: z.optional(z.string()),
  expected: z.optional(z.string()),
  acceptedValues: z.optional(z.array(z.union([z.string(), z.number(), z.boolean(), z.null()]))),
  constraint: z.optional(BotFaceShapeConstraintSchema),
}));

function isJsonPrimitive(value: unknown): value is JsonPrimitive {
  return value === null || typeof value === 'string' || typeof value === 'boolean'
    || typeof value === 'number' && Number.isFinite(value);
}

const { localeError: formatSchemaIssue } = z.locales.en();

// Registered, because the command line loads the Action catalog with `require` beside its imports: two copies of this module.
const safeRefinementMessage = Symbol.for('happier.safeActionInputRefinementMessage');

export const MANAGED_PURPOSE_BINDING_INPUT_ISSUE = {
  code: 'managed_purpose_bindings_invalid',
  message: 'Choose a connected account or group owned by the Account configuring this Provider.',
} as const;

/** Declare a schema-authored repair message. The message must be independent of the submitted input. */
export function actionInputRefinementMessage(message: string, path?: (string | number)[]) {
  return { message, path, params: { [safeRefinementMessage]: message } };
}

/** A submitted key can itself be a secret, so only one that reads like a field name is repeated. */
export function readActionInputFieldNames(keys: readonly unknown[]): string[] {
  return keys.filter((key): key is string => typeof key === 'string' && key.length <= 40 && /^[A-Za-z]+(?:_[A-Za-z]+)*$/u.test(key));
}

function describeUnrecognizedFields(keys: readonly unknown[]): string {
  const names = readActionInputFieldNames(keys);
  return names.length ? `Unrecognized input fields: ${names.join(', ')}` : 'Unrecognized input fields';
}

/** Use schema-authored repair messages and defaults that omit the submitted input. */
export function projectActionInputIssueMessage(issue: core.$ZodIssue): string {
  if (issue.code === 'custom' && issue.params) {
    const message: unknown = Reflect.get(issue.params, safeRefinementMessage);
    if (typeof message === 'string') return message;
  }
  if (issue.code === 'invalid_type') return `Expected ${issue.expected}`;
  if (issue.code === 'unrecognized_keys') return describeUnrecognizedFields(issue.keys);
  const formatted = formatSchemaIssue({ ...issue, input: undefined });
  return typeof formatted === 'string' ? formatted : formatted?.message ?? 'Invalid input';
}

/** The caller wrote another shape of the union: another `kind`, a field this one doesn't have, or another type altogether. */
function isOtherShape(branch: readonly core.$ZodIssue[]): boolean {
  return branch.some(issue => issue.code === 'unrecognized_keys'
    || issue.code === 'invalid_value' && issue.values.length === 1
    || issue.code === 'invalid_union' && (issue.errors.length === 0 || issue.path.length === 0 && issue.errors.every(isOtherShape))
    || issue.code === 'invalid_type' && issue.path.length === 0);
}

/** Only the shapes the caller may have meant can say what to repair. When none stands out, every one is told. */
function projectUnionBranches(branches: readonly (readonly core.$ZodIssue[])[], path: readonly (string | number)[]): ActionInputIssue[] {
  const meant = branches.filter(branch => !isOtherShape(branch));
  return (meant.length ? meant : branches).flatMap(branch => branch.flatMap(child => projectIssue(child, path)));
}

function projectIssue(issue: core.$ZodIssue, parentPath: readonly (string | number)[] = []): ActionInputIssue[] {
  const path = [...parentPath, ...issue.path.filter((part): part is string | number => typeof part === 'string' || typeof part === 'number')];
  if (issue.code === 'invalid_union' && issue.discriminator === 'kind'
    && issue.message === MANAGED_PURPOSE_BINDING_INPUT_ISSUE.code) {
    return [{ ...MANAGED_PURPOSE_BINDING_INPUT_ISSUE, path: path.slice(0, -1) }];
  }
  if (issue.message === 'theme_document_invalid') {
    return [{ code: 'theme_document_invalid', path: issue.path.filter((part): part is string | number => typeof part === 'string' || typeof part === 'number') }];
  }
  if (issue.message === 'invitation_token_expected') {
    return [{ code: 'invitation_token_expected', path: ['token'], message: INVITATION_TOKEN_EXPECTED_MESSAGE }];
  }
  const values = issue.code === 'invalid_value' ? issue.values
    : issue.code === 'invalid_union' && 'options' in issue ? issue.options : undefined;
  const acceptedValues = values?.filter(isJsonPrimitive);
  const constraint = issue.code === 'custom' ? BotFaceShapeConstraintSchema.safeParse(issue.params?.constraint) : undefined;
  return [{
    code: issue.code,
    path,
    message: projectActionInputIssueMessage(issue),
    ...(issue.code === 'invalid_type' ? { expected: issue.expected } : {}),
    ...(issue.code === 'invalid_format' && issue.format === 'starts_with'
      && 'prefix' in issue && typeof issue.prefix === 'string'
      ? { expected: `starts_with ${JSON.stringify(issue.prefix)}` } : {}),
    ...(acceptedValues?.length ? { acceptedValues } : {}),
    ...(constraint?.success ? { constraint: constraint.data } : {}),
  }, ...(issue.code === 'invalid_union' ? projectUnionBranches(issue.errors, path) : [])];
}

/** Never echo rejected values, unknown keys that do not read like a field name, or unverified custom issue prose. */
export function actionInputValidationFailure(error: core.$ZodError): ReturnType<typeof actionInputIssueFailure> {
  return actionInputIssueFailure(...projectActionInputIssues(error));
}

/** Shared content-free repair facts for Action results and Voice refusals. */
export function projectActionInputIssues(error: core.$ZodError): readonly ActionInputIssue[] {
  return error.issues.flatMap(issue => projectIssue(issue));
}

function readAuthoredStringConstraintMessage(schema: unknown, error: ErrorObject): string | undefined {
  if ((error.keyword !== 'maxLength' && error.keyword !== 'pattern') || !error.schemaPath.startsWith('#/')) return;
  for (const encoded of error.schemaPath.slice(2).split('/').slice(0, -1)) {
    const key = encoded.replace(/~1/g, '/').replace(/~0/g, '~');
    if (schema === null || typeof schema !== 'object' || !Object.hasOwn(schema, key)) return;
    schema = Reflect.get(schema, key);
  }
  if (schema === null || typeof schema !== 'object' || !Object.hasOwn(schema, 'description')) return;
  const description: unknown = Reflect.get(schema, 'description');
  return typeof description === 'string' && description ? description : undefined;
}

/** Read the canonical compiler's last failure without revalidating or copying the submitted value. */
export function projectActionInputJsonSchemaIssues(
  validate: PluginJsonSchemaValidator,
  input: unknown,
): readonly ActionInputIssue[] {
  // The Protocol JSON Schema compiler owns this AJV error-bag boundary.
  const { errors, schema } = validate as PluginJsonSchemaValidator & {
    errors?: readonly ErrorObject<string, Record<string, unknown>>[] | null;
    schema?: unknown;
  };
  return (errors ?? []).map(error => {
    let cursor = input;
    const path = error.instancePath === '' ? [] : error.instancePath.slice(1).split('/').map(encoded => {
      const segment = encoded.replace(/~1/g, '/').replace(/~0/g, '~');
      const key = Array.isArray(cursor) && /^\d+$/u.test(segment) ? Number(segment) : segment;
      cursor = cursor !== null && typeof cursor === 'object' ? Reflect.get(cursor, key) : undefined;
      return key;
    });
    if (error.keyword === 'required' && typeof error.params.missingProperty === 'string') path.push(error.params.missingProperty);
    const { allowedValues, allowedValue } = error.params;
    const acceptedValues = error.keyword === 'enum' && Array.isArray(allowedValues) ? allowedValues.filter(isJsonPrimitive)
      : error.keyword === 'const' && isJsonPrimitive(allowedValue) ? [allowedValue] : undefined;
    const expected = error.keyword === 'type' && typeof error.params.type === 'string' ? error.params.type
      : error.keyword === 'required' ? 'nonoptional' : undefined;
    // AJV prose can carry rejected content; use only the declared repair facts.
    const message = error.keyword === 'required' ? 'Required input field'
      : expected ? `Expected ${expected}`
        : acceptedValues?.length ? `Expected one of ${acceptedValues.map(value => JSON.stringify(value)).join(', ')}`
          : error.keyword === 'additionalProperties' ? describeUnrecognizedFields([error.params.additionalProperty])
            : readAuthoredStringConstraintMessage(schema, error) ?? 'Invalid input';
    return { code: error.keyword, path, message,
      ...(expected === undefined ? {} : { expected }),
      ...(acceptedValues?.length ? { acceptedValues } : {}),
    };
  });
}

/** Semantic checks use the same content-free repair envelope as schema validation. */
export function actionInputIssueFailure(...issues: readonly ActionInputIssue[]) {
  if (issues.some(issue => issue.code === 'theme_document_invalid')) {
    return { ok: false, errorCode: 'theme_document_invalid', error: 'theme_document_invalid' } satisfies ActionExecuteFailure;
  }
  if (issues.some(issue => issue.code === 'invitation_token_expected')) {
    return { ok: false, errorCode: 'invitation_token_expected', error: INVITATION_TOKEN_EXPECTED_MESSAGE } satisfies ActionExecuteFailure;
  }
  return { ok: false, errorCode: 'invalid_parameters', error: 'invalid_parameters', details: { issues: issues.map(issue => ActionInputIssueSchema.parse({
    ...issue,
    ...(issue.acceptedValues === undefined ? {} : { acceptedValues: issue.acceptedValues.filter(isJsonPrimitive) }),
  })) } } satisfies ActionExecuteFailure;
}
