/** Pure projection rendering; filesystem, preparation and publication stay in the generator. */
import {
  createSourceFile, isArrayLiteralExpression, isAsExpression, isCallExpression, isIdentifier,
  isPropertyAccessExpression, isSatisfiesExpression, isVariableStatement, ScriptTarget,
} from 'typescript';
import type { VariableStatement } from 'typescript';
import {
  renderJsonLiteral,
} from './literals.ts';
import type {
  BundledFirstPartyVoicePackageId,
  BundledFirstPartyVoiceProjectionSource,
  BundledVoiceRuntimePlatform,
  JsonValue,
} from './projectionFacts.ts';

type BundledVoiceDeclarationSource = Pick<BundledFirstPartyVoiceProjectionSource, 'manifest' | 'pluginPackageId' | 'presentations'>
  & Partial<BundledFirstPartyVoiceProjectionSource>;

function toBundledVoiceImportPrefix(packageId: BundledFirstPartyVoicePackageId): string {
  return packageId.toUpperCase().replace(/[^A-Z0-9]/g, '_');
}

function renderBundledVoiceManifestProjectionConstant(
  source: Pick<BundledFirstPartyVoiceProjectionSource, 'manifest' | 'pluginPackageId'>,
): readonly string[] {
  const prefix = toBundledVoiceImportPrefix(source.pluginPackageId);
  const projection = { id: source.manifest.id,
    contributes: { voiceProviders: source.manifest.contributes.voiceProviders } };
  return [
    `export const ${prefix}_BUNDLED_VOICE_MANIFEST = Object.freeze<BundledVoiceManifestProjectionInput>(`,
    `${renderJsonLiteral(projection as unknown as JsonValue)} satisfies BundledVoiceManifestProjectionInput,`,
    // Admission already established the output brands; JSON preserves their values, not their types.
    ') as BundledVoiceManifestProjection;',
  ];
}

export function renderBundledVoiceEntriesTs(
  sources: readonly BundledVoiceDeclarationSource[],
  retainedPresentations?: string,
): string {
  const lines: string[] = [];
  lines.push('/**');
  lines.push(' * GENERATED FILE CONTRACT (VOICE-FIRST-PARTY-PROJECTION)');
  lines.push(' *');
  lines.push(' * This file is emitted by:');
  lines.push(' * - `apps/cli/scripts/build-owned/generateBundledPluginEntries.ts`');
  lines.push(' *');
  lines.push(' * Normalized first-party manifest projection plus qualified presentation.');
  lines.push(' * Executable activation roots are emitted separately by host platform.');
  lines.push(' */');
  lines.push('');
  lines.push("import { projectBundledVoiceManifestContributions } from './bundledVoiceManifestProjection';");
  lines.push("import type { BundledVoiceManifestContribution, BundledVoiceManifestProjection, BundledVoiceManifestProjectionInput } from './bundledVoiceManifestProjection';");
  lines.push("import type { VoiceProviderPresentation } from './voiceProviderPresentation';");
  lines.push("import { createBundledVoiceProviderPresentations } from './bundledVoiceManifestProjection';");
  lines.push("import { BUNDLED_FIRST_PARTY_VOICE_SELECTION_OPTIONS } from '@happier-dev/protocol/voice/settings/generatedBundledVoiceSelectionOptions';");
  lines.push('');
  if (sources.length > 0) {
    lines.push('');
    for (const source of sources) {
      lines.push(...renderBundledVoiceManifestProjectionConstant(source));
      lines.push('');
    }
  }
  lines.push('export const BUNDLED_FIRST_PARTY_VOICE_CONTRIBUTIONS = Object.freeze([');
  for (const source of sources) {
    lines.push(`  ...projectBundledVoiceManifestContributions(${toBundledVoiceImportPrefix(source.pluginPackageId)}_BUNDLED_VOICE_MANIFEST),`);
  }
  lines.push(']) satisfies readonly BundledVoiceManifestContribution[];');
  lines.push('');
  if (retainedPresentations !== undefined) {
    lines.push(retainedPresentations, '');
    return lines.join('\n');
  }
  lines.push('export const BUNDLED_FIRST_PARTY_VOICE_PRESENTATIONS = createBundledVoiceProviderPresentations(');
  // Service marks are contribution semantics, supplied by the manifest owner.
  const presentations = sources.flatMap((source) => source.presentations)
    .map(({ mark: _mark, selectionOptions: _selectionOptions, ...presentation }) => presentation);
  lines.push(`${renderJsonLiteral(presentations as JsonValue)} as const,`);
  lines.push(').map((presentation) => Object.freeze({ ...presentation,');
  lines.push('  ...(BUNDLED_FIRST_PARTY_VOICE_SELECTION_OPTIONS[presentation.providerId]');
  lines.push('    ? { selectionOptions: BUNDLED_FIRST_PARTY_VOICE_SELECTION_OPTIONS[presentation.providerId] } : {}),');
  lines.push('})) satisfies readonly VoiceProviderPresentation[];');
  lines.push('');
  return lines.join('\n');
}

/** Read the membership and statement from full publication's generated JSON literal. */
export function readPublishedBundledVoicePresentations(source: string, outPath: string): Readonly<{
  statement: string;
  providerIds: ReadonlySet<string>;
}> {
  const parsed = createSourceFile(outPath, source, ScriptTarget.Latest);
  const statement = parsed.statements.find((statement): statement is VariableStatement =>
    isVariableStatement(statement) && statement.declarationList.declarations.some(declaration =>
      isIdentifier(declaration.name) && declaration.name.text === 'BUNDLED_FIRST_PARTY_VOICE_PRESENTATIONS'));
  const declaration = statement?.declarationList.declarations[0]?.initializer;
  const initializer = declaration && isSatisfiesExpression(declaration) ? declaration.expression : declaration;
  const factory = initializer && isCallExpression(initializer) && isPropertyAccessExpression(initializer.expression)
    ? initializer.expression.expression : undefined;
  const argument = factory && isCallExpression(factory) ? factory.arguments[0] : undefined;
  if (!statement || !argument || !isAsExpression(argument) || !isArrayLiteralExpression(argument.expression)) {
    throw new Error(`Missing published Voice presentations: ${outPath}`);
  }
  const presentations: readonly { providerId: string }[] = JSON.parse(argument.expression.getText(parsed));
  return { statement: statement.getText(parsed), providerIds: new Set(presentations.map(({ providerId }) => providerId)) };
}

/** Published selection semantics are the same data for UI controls and headless Actions. */
export function renderBundledVoiceSelectionOptionsTs(sources: readonly Pick<BundledFirstPartyVoiceProjectionSource, 'presentations'>[]): string {
  const selectionOptions = Object.fromEntries(sources.flatMap(source => source.presentations.flatMap(presentation =>
    typeof presentation.providerId === 'string' && Array.isArray(presentation.selectionOptions)
      ? [[presentation.providerId, presentation.selectionOptions]] : [])));
  return [
    '/** GENERATED by apps/cli/scripts/build-owned/generateBundledPluginEntries.ts. Do not hand-edit. */',
    "import type { VoiceProviderSelectionOption } from './providerRegistry.js';",
    'export type BundledVoiceProviderSelectionOptionV1 = VoiceProviderSelectionOption & Readonly<{ modeId: string; badgeKey?: string }>;',
    'export const BUNDLED_FIRST_PARTY_VOICE_SELECTION_OPTIONS: Readonly<Record<string, readonly BundledVoiceProviderSelectionOptionV1[]>> = Object.freeze(',
    `${renderJsonLiteral(selectionOptions as JsonValue)} as const,`,
    ');',
    '',
  ].join('\n');
}

/** Bundled speech the App can use without a Machine, apart from the conversation runtimes the registry must not load. */
export function renderBundledVoiceDirectSpeechTs(
  sources: readonly Pick<BundledFirstPartyVoiceProjectionSource, 'pluginPackageId' | 'packageName' | 'manifest'>[],
  excludedPackageNames: ReadonlySet<string> = new Set(),
): string {
  const speechSources = sources.filter(candidate => !excludedPackageNames.has(candidate.packageName)
    && candidate.manifest.contributes.voiceProviders.some(provider => provider.kind === 'speech'));
  return [
    '/** GENERATED by apps/cli/scripts/build-owned/generateBundledPluginEntries.ts. Do not hand-edit. */',
    ...speechSources.map(source =>
      `import { DIRECT_SPEECH as ${toBundledVoiceImportPrefix(source.pluginPackageId)}_DIRECT_SPEECH } from '${source.packageName}/ui/voice';`),
    '',
    'export const BUNDLED_FIRST_PARTY_VOICE_DIRECT_SPEECH = Object.freeze([',
    ...speechSources.map(source => `  ...${toBundledVoiceImportPrefix(source.pluginPackageId)}_DIRECT_SPEECH,`),
    ']);',
    '',
  ].join('\n');
}

export function renderBundledVoiceRuntimeEntriesTs(
  sources: readonly BundledFirstPartyVoiceProjectionSource[],
  platform: BundledVoiceRuntimePlatform,
  excludedPackageNames: ReadonlySet<string> = new Set(),
): string {
  const applicableSources = sources.filter(
    (candidate): candidate is BundledFirstPartyVoiceProjectionSource & Readonly<{
      conversationClient: Readonly<{ artifactId: string; exportName: string }>;
    }> => !excludedPackageNames.has(candidate.packageName)
      && candidate.hasConversationProvider
      && candidate.conversationClient !== null
      && candidate.conversationPlatforms.includes(platform),
  );
  const lines: string[] = [];
  lines.push('/**');
  lines.push(' * GENERATED FILE CONTRACT (VOICE-FIRST-PARTY-RUNTIME-PROJECTION)');
  lines.push(' *');
  lines.push(' * This file is emitted by:');
  lines.push(' * - `apps/cli/scripts/build-owned/generateBundledPluginEntries.ts`');
  lines.push(' *');
  lines.push(' * Executable first-party Voice activation roots for the declared host platforms.');
  lines.push(' * Contributions that do not declare this host platform are absent.');
  lines.push(' */');
  lines.push('');
  lines.push(applicableSources.length > 0
    ? "import { createBundledConversationRuntimeEntries, type BundledConversationRuntimeEntry } from './bundledConversationRuntimeEntries';"
    : "import type { BundledConversationRuntimeEntry } from './bundledConversationRuntimeEntries';");
  for (const source of applicableSources) {
    const prefix = toBundledVoiceImportPrefix(source.pluginPackageId);
    lines.push(
      `const ${prefix}_BUNDLED_VOICE_ACTIVATE = async () => (await import('${source.packageName}/happier-plugin-ui/${source.conversationClient.artifactId}')).${source.conversationClient.exportName};`,
    );
  }
  if (applicableSources.length > 0) lines.push(`import { ${applicableSources.map(source => `${toBundledVoiceImportPrefix(source.pluginPackageId)}_BUNDLED_VOICE_MANIFEST`).join(', ')} } from './generatedBundledVoiceEntries';`);
  for (const source of applicableSources) {
    const prefix = toBundledVoiceImportPrefix(source.pluginPackageId);
    lines.push(`const ${prefix}_BUNDLED_PUBLIC_VOICE_ACTIVATIONS = createBundledConversationRuntimeEntries(`);
    lines.push(`  ${prefix}_BUNDLED_VOICE_MANIFEST,`);
    lines.push(`  ${prefix}_BUNDLED_VOICE_ACTIVATE,`);
    lines.push(');');
  }
  if (applicableSources.length > 0) lines.push('');
  lines.push('export const BUNDLED_FIRST_PARTY_VOICE_CONVERSATION_RUNTIME_ENTRIES = Object.freeze([');
  for (const source of applicableSources) {
    lines.push(`  ...${toBundledVoiceImportPrefix(source.pluginPackageId)}_BUNDLED_PUBLIC_VOICE_ACTIVATIONS,`);
  }
  lines.push(']) satisfies readonly BundledConversationRuntimeEntry[];');
  lines.push('');
  const hostedSource = applicableSources.find(candidate => candidate.pluginPackageId === 'openai');
  lines.push(hostedSource
    ? `export const loadHappierHostedVoiceActivate = async () => (await import('${hostedSource.packageName}/happier-plugin-ui/${hostedSource.conversationClient.artifactId}')).activateHappierHostedVoice;`
    : 'export const loadHappierHostedVoiceActivate = null;');
  lines.push('');
  return lines.join('\n');
}
