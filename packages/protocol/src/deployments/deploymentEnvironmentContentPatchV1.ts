import { z } from '../zodRuntimePolicy.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { readRecord } from '../inputs/inputRecords.js';
import { DeploymentRetainPreviousDeploymentsV1Schema } from '../projects/deploymentCreationDefaultsV1.js';
import { DeploymentEnvironmentCopyRestoreV1Schema } from './deploymentEnvironmentCopyV1.js';
import { DeploymentRevisionV1Schema } from './deploymentIdentifiersV1.js';
import { DeploymentFolderDefinitionInputV1Schema, DeploymentIngressV1Schema, DeploymentRepositoryDefinitionInputV1Schema, DeploymentStoredDefinitionInputV1Schema,
    DEPLOYMENT_COMPOSE_AUTOMATIC_COPIES_EXTENSION_V1, DeploymentCopiesPerComputerV1Schema, DeploymentPrivateServiceExportsV1Schema, DeploymentRailpackOverridesV1Schema, DeploymentTextV1Schema,
    OwnServerEnvironmentReleasePolicyV1Schema, OwnServerEnvironmentMigrationPolicyV1Schema } from './storedAppInputV1.js';
import { DeploymentPreviewTemplateV1Schema } from './deploymentPreviewTemplateV1.js';
import { DeploymentBindingsPatchV1Schema } from './deploymentBindingPatchV1.js';

import { DeploymentSavedHealthWatcherPinV1Schema, DeploymentTelemetryFunnelPatchV1Schema } from './deploymentTelemetryV1.js';

const composePreloadLibraryName = z.string().check(
    z.trim(),
    z.minLength(1),
    z.regex(/^[A-Za-z0-9_.-]+$/u, 'Library names must contain only letters, digits, underscores, dots or hyphens.'),
);

/** Add one or more libraries to a PostgreSQL service's `shared_preload_libraries` setting in Compose. */
export const DeploymentPostgresSharedPreloadLibrariesEditV1Schema = lazyZodSchema(() => z.strictObject({
    kind: z.literal('postgresSharedPreloadLibraries'),
    add: z.array(composePreloadLibraryName).check(
        z.minLength(1),
        z.refine(values => new Set(values).size === values.length, { message: 'Select each library once.' }),
    ),
}));
export type DeploymentPostgresSharedPreloadLibrariesEditV1 = z.infer<typeof DeploymentPostgresSharedPreloadLibrariesEditV1Schema>;

/** Merge command, appended command args, or environment entries into one Compose service. */
export const DeploymentComposeServiceMergeEditV1Schema = lazyZodSchema(() => z.strictObject({
    kind: z.literal('composeService'),
    command: z.optional(z.array(z.string()).check(z.minLength(1))),
    appendCommandArgs: z.optional(z.array(z.string()).check(z.minLength(1))),
    environment: z.optional(z.record(z.string().check(z.minLength(1)), z.string())),
}).check(
    z.refine(value => value.command === undefined || value.appendCommandArgs === undefined, {
        message: 'Provide either command or appendCommandArgs, not both.',
    }),
    z.refine(value => value.command !== undefined || value.appendCommandArgs !== undefined
        || (value.environment !== undefined && Object.keys(value.environment).length > 0), {
        message: 'Provide at least one service definition change.',
    }),
));
export type DeploymentComposeServiceMergeEditV1 = z.infer<typeof DeploymentComposeServiceMergeEditV1Schema>;

/** One guided edit targeting a single service in a stored Compose Environment definition. */
export const DeploymentServiceDefinitionEditV1Schema = lazyZodSchema(() => z.strictObject({
    service: DeploymentTextV1Schema,
    change: z.discriminatedUnion('kind', [
        DeploymentPostgresSharedPreloadLibrariesEditV1Schema,
        DeploymentComposeServiceMergeEditV1Schema,
    ]),
}));
export type DeploymentServiceDefinitionEditV1 = z.infer<typeof DeploymentServiceDefinitionEditV1Schema>;

const DeploymentEnvironmentServiceEditV1Schema = lazyZodSchema(() => z.union([
    DeploymentServiceDefinitionEditV1Schema,
    z.strictObject({
        service: DeploymentTextV1Schema,
        change: z.strictObject({ kind: z.literal('copiesPerComputer'), copies: DeploymentCopiesPerComputerV1Schema }),
    }),
]));
type DeploymentEnvironmentServiceEditV1 = z.infer<typeof DeploymentEnvironmentServiceEditV1Schema>;

/** Pinned single-service edit carried into O-DEPLOY's Environment review at an exact Environment revision. */
export const DeploymentEnvironmentProposedServiceEditV1Schema = lazyZodSchema(() => z.strictObject({
    expectedRevision: DeploymentRevisionV1Schema,
    edit: DeploymentServiceDefinitionEditV1Schema,
    redeploy: z.optional(z.boolean()),
}));
export type DeploymentEnvironmentProposedServiceEditV1 = z.infer<typeof DeploymentEnvironmentProposedServiceEditV1Schema>;

/**
 * Guided input accepted by `openDeployment`. When a caller (such as Database Workbench) does not hold an
 * Environment revision, omitting `expectedRevision` lets the host's existing `deployments.environments.get`
 * read pin the canonical `environment.revision` before opening the review.
 */
export const DeploymentEnvironmentOpenProposedServiceEditV1Schema = lazyZodSchema(() => z.strictObject({
    expectedRevision: z.optional(DeploymentRevisionV1Schema),
    edit: DeploymentServiceDefinitionEditV1Schema,
    redeploy: z.optional(z.boolean()),
}));
export type DeploymentEnvironmentOpenProposedServiceEditV1 = z.infer<typeof DeploymentEnvironmentOpenProposedServiceEditV1Schema>;

export type DeploymentServiceDefinitionEditResultV1 =
    | Readonly<{ ok: true; document: string; changed: boolean }>
    | Readonly<{ ok: false; error: 'deployment_invalid'; reason: 'invalid_compose' | 'service_not_found' }>;

function mergeSharedPreloadLibrariesValue(currentRaw: string, add: readonly string[]): { value: string; changed: boolean } {
    const trimmed = currentRaw.trim();
    const quote = (trimmed.startsWith("'") && trimmed.endsWith("'")) || (trimmed.startsWith('"') && trimmed.endsWith('"'))
        ? trimmed[0] : '';
    const inner = quote ? trimmed.slice(1, -1) : trimmed;
    const existing = inner.split(',').map(part => part.trim()).filter(part => part.length > 0);
    const next = [...existing];
    let changed = false;
    for (const library of add) {
        if (!next.includes(library)) {
            next.push(library);
            changed = true;
        }
    }
    const joined = next.join(',');
    return { value: quote ? `${quote}${joined}${quote}` : joined, changed };
}

function mergePostgresPreloadIntoCommandArray(args: readonly string[], add: readonly string[]): { next: string[]; changed: boolean } {
    const next = [...args];
    const preloadPrefix = /^((?:-c|--)?shared_preload_libraries=)(.*)$/u;
    for (let i = 0; i < next.length; i += 1) {
        const token = next[i]!;
        const match = preloadPrefix.exec(token);
        if (match) {
            const merged = mergeSharedPreloadLibrariesValue(match[2]!, add);
            if (!merged.changed) return { next, changed: false };
            next[i] = `${match[1]!}${merged.value}`;
            return { next, changed: true };
        }
    }
    next.push('-c', `shared_preload_libraries=${add.join(',')}`);
    return { next, changed: true };
}

type CommandStringToken = Readonly<{
    start: number;
    end: number;
    raw: string;
    unquoted: string;
    hasUnescapedExpansion: boolean;
}>;

const UNSUPPORTED_UNQUOTED_SHELL_CHARS = new Set(['\n', '\r', ';', '|', '&', '<', '>', '(', ')', '`']);

function tokenizePostgresCommandString(command: string): readonly CommandStringToken[] | null {
    const tokens: CommandStringToken[] = [];
    let i = 0;
    while (i < command.length) {
        while (i < command.length && (command[i] === ' ' || command[i] === '\t')) i += 1;
        if (i >= command.length) break;
        if (UNSUPPORTED_UNQUOTED_SHELL_CHARS.has(command[i]!)) return null;

        const start = i;
        let unquoted = '';
        let quoteState: null | "'" | '"' = null;
        let hasUnescapedExpansion = false;

        while (i < command.length) {
            const ch = command[i]!;
            if (quoteState === null) {
                if (ch === ' ' || ch === '\t') break;
                if (UNSUPPORTED_UNQUOTED_SHELL_CHARS.has(ch)) return null;
                if (ch === "'" || ch === '"') {
                    quoteState = ch;
                    i += 1;
                } else if (ch === '\\') {
                    if (i + 1 >= command.length) return null;
                    unquoted += command[i + 1]!;
                    i += 2;
                } else {
                    if (ch === '$') {
                        if (command[i + 1] === '(') return null;
                        hasUnescapedExpansion = true;
                    }
                    unquoted += ch;
                    i += 1;
                }
            } else if (quoteState === "'") {
                if (ch === "'") {
                    quoteState = null;
                    i += 1;
                } else {
                    unquoted += ch;
                    i += 1;
                }
            } else {
                if (ch === '"') {
                    quoteState = null;
                    i += 1;
                } else if (ch === '\\') {
                    if (i + 1 >= command.length) return null;
                    const next = command[i + 1]!;
                    unquoted += next === '"' || next === '\\' || next === '$' || next === '`' ? next : `\\${next}`;
                    i += 2;
                } else {
                    if (ch === '`') return null;
                    if (ch === '$') {
                        if (command[i + 1] === '(') return null;
                        hasUnescapedExpansion = true;
                    }
                    unquoted += ch;
                    i += 1;
                }
            }
        }

        if (quoteState !== null) return null;
        tokens.push({
            start,
            end: i,
            raw: command.slice(start, i),
            unquoted,
            hasUnescapedExpansion,
        });
    }
    return tokens;
}

function formatUpdatedPreloadToken(rawToken: string, updatedUnquoted: string): string | null {
    const isWholeSingleQuoted = rawToken.length >= 2
        && rawToken.startsWith("'")
        && rawToken.endsWith("'")
        && !rawToken.slice(1, -1).includes("'");
    if (isWholeSingleQuoted) {
        return updatedUnquoted.includes("'") ? null : `'${updatedUnquoted}'`;
    }
    const isWholeDoubleQuoted = rawToken.length >= 2
        && rawToken.startsWith('"')
        && rawToken.endsWith('"')
        && !rawToken.slice(1, -1).replace(/\\./gu, '').includes('"');
    if (isWholeDoubleQuoted) {
        return /["$`]/u.test(updatedUnquoted) ? null : `"${updatedUnquoted}"`;
    }
    if (!/[\s'"\\;|&<>()$`]/u.test(updatedUnquoted)) {
        return updatedUnquoted;
    }
    return updatedUnquoted.includes("'") ? null : `'${updatedUnquoted}'`;
}

function mergePostgresPreloadIntoCommandString(
    command: string,
    add: readonly string[],
): Readonly<{ ok: true; next: string; changed: boolean }> | Readonly<{ ok: false }> {
    const tokens = tokenizePostgresCommandString(command);
    if (tokens === null) return { ok: false };

    const preloadPrefix = /^((?:-c|--)?shared_preload_libraries=)(.*)$/u;
    for (const token of tokens) {
        const match = preloadPrefix.exec(token.unquoted);
        if (!match) continue;
        if (token.hasUnescapedExpansion) return { ok: false };
        const merged = mergeSharedPreloadLibrariesValue(match[2]!, add);
        if (!merged.changed) return { ok: true, next: command, changed: false };
        const formatted = formatUpdatedPreloadToken(token.raw, `${match[1]!}${merged.value}`);
        if (formatted === null) return { ok: false };
        const replaced = `${command.slice(0, token.start)}${formatted}${command.slice(token.end)}`;
        return { ok: true, next: replaced, changed: true };
    }
    const base = command.trimEnd();
    return { ok: true, next: `${base ? `${base} ` : 'postgres '}-c shared_preload_libraries=${add.join(',')}`, changed: true };
}

/**
 * Canonical pure Compose merge owner for single-service definition edits.
 * Shared by host `deployments.environments.update` preparation and the UI Environment review preview.
 */
export async function applyDeploymentServiceDefinitionEditV1(
    document: string,
    rawEdit: DeploymentEnvironmentServiceEditV1,
): Promise<DeploymentServiceDefinitionEditResultV1> {
    const parsedEdit = DeploymentEnvironmentServiceEditV1Schema.safeParse(rawEdit);
    if (!parsedEdit.success) return { ok: false, error: 'deployment_invalid', reason: 'invalid_compose' };
    const edit = parsedEdit.data;
    const yaml = await import('yaml');
    const api = { ...yaml.default, ...yaml };
    const doc = api.parseDocument(document, { merge: true });
    if (doc.errors.length > 0 || !api.isMap(doc.contents)) {
        return { ok: false, error: 'deployment_invalid', reason: 'invalid_compose' };
    }
    const services = doc.get('services', true);
    if (!api.isMap(services)) {
        return { ok: false, error: 'deployment_invalid', reason: 'invalid_compose' };
    }
    const serviceNode = services.get(edit.service, true);
    if (!api.isMap(serviceNode)) {
        return { ok: false, error: 'deployment_invalid', reason: 'service_not_found' };
    }

    const readCommandValue = (): string | string[] | null | undefined | 'invalid' => {
        // The effective service includes a command inherited through a merge key.
        const value: unknown = serviceNode.toJS(doc).command;
        if (value === undefined || value === null) return undefined;
        if (typeof value === 'string') return value;
        return Array.isArray(value) && value.every((entry): entry is string => typeof entry === 'string') ? value : 'invalid';
    };

    let changed = false;
    const relocateAnchorToRemainingAlias = (anchorName: string, originalNode: unknown): void => {
        let aliasCount = 0;
        api.visit(doc, {
            Alias(_key, node) {
                if (node.source === anchorName) aliasCount += 1;
            },
        });
        if (aliasCount === 0) return;
        if (aliasCount === 1 && api.isNode(originalNode)) {
            delete originalNode.anchor;
        }
        let relocated = false;
        api.visit(doc, {
            Alias(_key, node) {
                if (relocated || node.source !== anchorName) return undefined;
                relocated = true;
                return originalNode as never;
            },
        });
    };
    const setServiceField = (field: string, value: unknown, map = serviceNode): void => {
        const existing = map.get(field, true);
        const anchor = api.isNode(existing) ? existing.anchor : undefined;
        // YAMLMap.set can update a Scalar's value in place. Keep the original node for its aliases.
        map.set(field, anchor ? doc.createNode(value) : value);
        if (anchor) relocateAnchorToRemainingAlias(anchor, existing);
        changed = true;
    };
    const deleteServiceField = (field: string): void => {
        const existing = serviceNode.get(field, true);
        if (!serviceNode.delete(field)) return;
        const anchor = api.isNode(existing) ? existing.anchor : undefined;
        if (anchor) relocateAnchorToRemainingAlias(anchor, existing);
        changed = true;
    };
    const setCommand = (value: string | string[]) => setServiceField('command', value);

    if (edit.change.kind === 'copiesPerComputer') {
        const { copies } = edit.change;
        const effective = serviceNode.toJS(doc);
        const extension = DEPLOYMENT_COMPOSE_AUTOMATIC_COPIES_EXTENSION_V1;
        const deploy = readRecord(effective.deploy);
        if (typeof copies !== 'number') {
            const previous = DeploymentCopiesPerComputerV1Schema.safeParse(effective[extension]);
            if (previous.success && typeof previous.data !== 'number'
                && previous.data.least === copies.least && previous.data.most === copies.most
                && previous.data.targetCpu === copies.targetCpu) return { ok: true, document, changed };
            deleteServiceField('scale');
            if (Object.hasOwn(deploy, 'replicas')) {
                const { replicas: _replicas, ...otherDeployFields } = deploy;
                setServiceField('deploy', otherDeployFields);
            }
            setServiceField(extension, copies);
        } else {
            if (effective[extension] != null) {
                deleteServiceField(extension);
                // Override a rule inherited through a YAML merge.
                if (serviceNode.toJS(doc)[extension] != null) setServiceField(extension, null);
            }
            const usesReplicas = Object.hasOwn(deploy, 'replicas');
            if (usesReplicas && deploy.replicas !== copies) {
                const deployNode = serviceNode.get('deploy', true);
                if (api.isMap(deployNode) && !deployNode.anchor) {
                    setServiceField('replicas', copies, deployNode);
                } else {
                    setServiceField('deploy', { ...deploy, replicas: copies });
                }
            }
            // Compose requires equal values if the source declares both.
            if ((!usesReplicas || Object.hasOwn(effective, 'scale')) && effective.scale !== copies) {
                setServiceField('scale', copies);
            }
        }
        if (!changed) return { ok: true, document, changed };
    } else if (edit.change.kind === 'postgresSharedPreloadLibraries') {
        const currentCommand = readCommandValue();
        if (currentCommand === 'invalid') {
            return { ok: false, error: 'deployment_invalid', reason: 'invalid_compose' };
        }
        if (currentCommand === undefined || currentCommand === null) {
            setCommand(['postgres', '-c', `shared_preload_libraries=${edit.change.add.join(',')}`]);
        } else if (typeof currentCommand === 'string') {
            const merged = mergePostgresPreloadIntoCommandString(currentCommand, edit.change.add);
            if (!merged.ok) {
                return { ok: false, error: 'deployment_invalid', reason: 'invalid_compose' };
            }
            if (merged.changed) {
                setCommand(merged.next);
            }
        } else {
            const merged = mergePostgresPreloadIntoCommandArray(currentCommand, edit.change.add);
            if (merged.changed) {
                setCommand(merged.next);
            }
        }
    } else {
        if (edit.change.command !== undefined) {
            setCommand([...edit.change.command]);
        } else if (edit.change.appendCommandArgs !== undefined) {
            const currentCommand = readCommandValue();
            if (currentCommand === 'invalid') {
                return { ok: false, error: 'deployment_invalid', reason: 'invalid_compose' };
            }
            if (currentCommand === undefined || currentCommand === null) {
                setCommand([...edit.change.appendCommandArgs]);
            } else if (Array.isArray(currentCommand)) {
                setCommand([...currentCommand, ...edit.change.appendCommandArgs]);
            } else {
                setCommand(`${currentCommand.trimEnd()} ${edit.change.appendCommandArgs.join(' ')}`.trim());
            }
        }
        if (edit.change.environment !== undefined) {
            const envNode = serviceNode.get('environment', true);
            if (envNode === undefined) {
                serviceNode.set('environment', { ...edit.change.environment });
                changed = true;
            } else {
                const envAnchor = api.isNode(envNode) && typeof envNode.anchor === 'string' && envNode.anchor.length > 0
                    ? envNode.anchor : null;
                const hasMergeKey = api.isMap(envNode) && envNode.items.some(
                    pair => api.isScalar(pair.key) && pair.key.value === '<<',
                );

                if (envAnchor !== null || api.isAlias(envNode) || hasMergeKey) {
                    const resolvedNode = api.isAlias(envNode) ? envNode.resolve(doc) : envNode;
                    if (!resolvedNode || (!api.isMap(resolvedNode) && !api.isSeq(resolvedNode))) {
                        return { ok: false, error: 'deployment_invalid', reason: 'invalid_compose' };
                    }
                    const resolvedValue = resolvedNode.toJS(doc);
                    if (Array.isArray(resolvedValue)) {
                        const nextEntries = [...resolvedValue];
                        let envChanged = false;
                        for (const [key, value] of Object.entries(edit.change.environment)) {
                            const existingIndex = nextEntries.findIndex(
                                entry => typeof entry === 'string' && (entry === key || entry.startsWith(`${key}=`)),
                            );
                            const nextEntry = `${key}=${value}`;
                            if (existingIndex >= 0) {
                                if (nextEntries[existingIndex] !== nextEntry) {
                                    nextEntries[existingIndex] = nextEntry;
                                    envChanged = true;
                                }
                            } else {
                                nextEntries.push(nextEntry);
                                envChanged = true;
                            }
                        }
                        if (envChanged) {
                            serviceNode.set('environment', doc.createNode(nextEntries));
                            if (envAnchor !== null) relocateAnchorToRemainingAlias(envAnchor, envNode);
                            changed = true;
                        }
                    } else if (resolvedValue !== null && typeof resolvedValue === 'object') {
                        const nextMap: Record<string, unknown> = { ...(resolvedValue as Record<string, unknown>) };
                        let envChanged = false;
                        for (const [key, value] of Object.entries(edit.change.environment)) {
                            if (nextMap[key] !== value) {
                                nextMap[key] = value;
                                envChanged = true;
                            }
                        }
                        if (envChanged) {
                            serviceNode.set('environment', doc.createNode(nextMap));
                            if (envAnchor !== null) relocateAnchorToRemainingAlias(envAnchor, envNode);
                            changed = true;
                        }
                    } else {
                        return { ok: false, error: 'deployment_invalid', reason: 'invalid_compose' };
                    }
                } else if (api.isMap(envNode)) {
                    for (const [key, value] of Object.entries(edit.change.environment)) {
                        if (envNode.get(key) !== value) {
                            const previous = envNode.get(key, true);
                            const anchor = api.isScalar(previous) ? previous.anchor : undefined;
                            envNode.set(key, anchor ? doc.createNode(value) : value);
                            if (anchor) relocateAnchorToRemainingAlias(anchor, previous);
                            changed = true;
                        }
                    }
                } else if (api.isSeq(envNode)) {
                    for (const [key, value] of Object.entries(edit.change.environment)) {
                        const existingIndex = envNode.items.findIndex((_, index) => {
                            const entry = envNode.get(index);
                            return typeof entry === 'string' && (entry === key || entry.startsWith(`${key}=`));
                        });
                        const nextEntry = `${key}=${value}`;
                        if (existingIndex >= 0) {
                            if (envNode.get(existingIndex) !== nextEntry) {
                                const previous = envNode.get(existingIndex, true);
                                const anchor = api.isScalar(previous) ? previous.anchor : undefined;
                                envNode.set(existingIndex, anchor ? doc.createNode(nextEntry) : nextEntry);
                                if (anchor) relocateAnchorToRemainingAlias(anchor, previous);
                                changed = true;
                            }
                        } else {
                            envNode.add(nextEntry);
                            changed = true;
                        }
                    }
                } else if (envNode === null || (api.isScalar(envNode) && envNode.value === null)) {
                    if (Object.keys(edit.change.environment).length > 0) {
                        serviceNode.set('environment', { ...edit.change.environment });
                        changed = true;
                    }
                } else {
                    return { ok: false, error: 'deployment_invalid', reason: 'invalid_compose' };
                }
            }
        }
    }

    const options = {
        collectionStyle: 'block' as const,
        lineWidth: 0,
        defaultKeyType: 'PLAIN' as const,
        defaultStringType: 'PLAIN' as const,
    };
    const nextDocument = document.trimStart().startsWith('{')
        ? api.stringify(doc.toJSON(), options)
        : api.stringify(doc, options);
    return { ok: true, document: nextDocument, changed };
}

/** Content authoring operands share one schema and classification across admission and preparation. */
export const DeploymentEnvironmentContentPatchV1Schema = lazyZodSchema(() => z.strictObject({
    ingress: z.optional(z.nullable(DeploymentIngressV1Schema)),
    ownServer: z.optional(z.strictObject({ ...z.partial(OwnServerEnvironmentReleasePolicyV1Schema).shape,
        ...OwnServerEnvironmentMigrationPolicyV1Schema.shape,
        migration: z.optional(z.nullable(OwnServerEnvironmentMigrationPolicyV1Schema.shape.migration)),
        serviceExports: z.optional(DeploymentPrivateServiceExportsV1Schema) })),
    definition: z.optional(z.union([DeploymentStoredDefinitionInputV1Schema, DeploymentFolderDefinitionInputV1Schema,
        DeploymentRepositoryDefinitionInputV1Schema])),
    serviceEdit: z.optional(DeploymentEnvironmentServiceEditV1Schema),
    railpack: z.optional(DeploymentRailpackOverridesV1Schema),
    bindings: z.optional(DeploymentBindingsPatchV1Schema),
    retainPreviousDeployments: z.optional(DeploymentRetainPreviousDeploymentsV1Schema),
    telemetryFunnel: z.optional(DeploymentTelemetryFunnelPatchV1Schema),
    savedHealthWatcherPin: z.optional(DeploymentSavedHealthWatcherPinV1Schema),
    completedCopyRestore: z.optional(z.strictObject({ service: DeploymentEnvironmentCopyRestoreV1Schema.shape.service,
        snapshotId: DeploymentEnvironmentCopyRestoreV1Schema.shape.source.shape.snapshotId })),
    previewTemplate: z.optional(z.nullable(DeploymentPreviewTemplateV1Schema)),
}).check(z.refine(patch => patch.definition === undefined || patch.serviceEdit === undefined, {
    message: 'Choose either a full Compose definition or a single-service edit.',
})));

/** These authored leaves travel only in the private invocation and prepared Artifact. */
export const deploymentEnvironmentPrivateContentPatchFieldsV1 = { previewTemplate: true, definition: true, serviceEdit: true, railpack: true,
    bindings: true, telemetryFunnel: true, savedHealthWatcherPin: true, completedCopyRestore: true } as const;

type MetadataPatch<T extends object> = Omit<T, keyof typeof deploymentEnvironmentPrivateContentPatchFieldsV1 | 'ownServer'> & {
    ownServer?: T extends { ownServer?: infer Policy } ? Omit<NonNullable<Policy>, 'serviceExports' | 'migration'> : never;
};

export function omitDeploymentEnvironmentPrivateContentPatchV1<T extends object>(patch: T): MetadataPatch<T> {
    const metadata = Object.fromEntries(Object.entries(patch).filter(([key]) =>
        !Object.hasOwn(deploymentEnvironmentPrivateContentPatchFieldsV1, key)));
    const ownServer = readRecord(metadata.ownServer);
    if (Object.hasOwn(ownServer, 'serviceExports') || Object.hasOwn(ownServer, 'migration')) {
        const { serviceExports: _exports, migration: _migration, ...policy } = ownServer;
        if (Object.keys(policy).length > 0) metadata.ownServer = policy;
        else delete metadata.ownServer;
    }
    return metadata as MetadataPatch<T>;
}

export function hasDeploymentEnvironmentContentPatchV1(patch: unknown): boolean {
    const value = readRecord(patch);
    return Object.keys(DeploymentEnvironmentContentPatchV1Schema.shape).some(key => value[key] !== undefined);
}
