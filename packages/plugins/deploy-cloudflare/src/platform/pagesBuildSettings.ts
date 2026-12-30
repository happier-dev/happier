import { deploymentCreateBuildCommandPath as buildCommandPath, deploymentCreateOutputDirectoryPath as outputDirectoryPath,
  DeploymentTargetPreparationBaseV1ProtocolSchema as preparation, PluginError, type JsonValue } from '@happier-dev/plugin-sdk';
import type { PluginJsonSchema } from '@happier-dev/plugin-sdk/protocol';
import { cloudflareAccountIo, refuseCloudflareRole, request, type CloudflareAccountIo } from './deploymentHttp.js';
import { pagesCommon, pagesProjectPath, parsePagesProject, readPagesProject, relativeDirectory } from './pagesPrepare.js';

export const pagesBuildFieldHints = [
  { path: buildCommandPath, title: { key: 'bundledPlugins.deployCloudflare.text.buildCommand', fallback: 'Build command' }, widget: 'text' },
  { path: outputDirectoryPath, title: { key: 'bundledPlugins.deployCloudflare.text.outputFolder', fallback: 'Output folder' }, widget: 'text', required: true },
] as const;

export function readPagesBuildConfig(input: Readonly<{ buildCommand?: string; outputDirectory?: string }>) {
  const output = input[outputDirectoryPath]?.trim();
  if (!output || !relativeDirectory(output)) {
    throw new PluginError({ code: 'invalid_parameters', details: { phase: 'link', requiredDraftPath: outputDirectoryPath } });
  }
  return { destination_dir: output, build_command: input[buildCommandPath]?.trim() ?? '' };
}

const identifier = { type: 'string', minLength: 1 } as const;
const targetFields = { credentialRef: preparation.jsonSchema.properties!.credentialRef!,
  providerAccountId: identifier, providerResourceId: identifier, projectName: identifier };
const targetKeys = Object.keys(targetFields);
const resultSchema = { type: 'object', additionalProperties: false, properties: {
  [buildCommandPath]: { type: 'string' }, [outputDirectoryPath]: { type: 'string' } },
  required: [buildCommandPath, outputDirectoryPath] } satisfies PluginJsonSchema;
const updateInputSchema = { type: 'object', additionalProperties: false,
  properties: { ...targetFields, ...resultSchema.properties },
  required: [...targetKeys, buildCommandPath, outputDirectoryPath] } satisfies PluginJsonSchema;

type ProjectInput = Readonly<{ providerAccountId: string; providerResourceId: string; projectName: string;
  buildCommand?: string; outputDirectory?: string }>;

export const pagesBuildSettingsActions = {
  'pages-build-settings-read': { ...pagesCommon, surfaces: ['ui', 'cli', 'agent', 'plugin'],
    title: { key: 'bundledPlugins.deployCloudflare.text.readPagesBuildSettings', fallback: 'Read Pages build settings' },
    dangerLevel: 'safe', readOnly: true, returnsContent: 'none',
    inputSchema: { type: 'object', additionalProperties: false, properties: targetFields, required: targetKeys },
    resultSchema,
    async run(value: JsonValue, context: CloudflareAccountIo) {
      const input = value as unknown as ProjectInput;
      const { settings } = await readPagesProject(cloudflareAccountIo(context), input.providerAccountId, input.projectName, input.providerResourceId);
      return { [buildCommandPath]: settings.buildCommand ?? '', [outputDirectoryPath]: settings.buildOutputDirectory ?? '' };
    } },
  'pages-build-settings-update': { ...pagesCommon, surfaces: ['ui', 'cli', 'agent', 'plugin'],
    title: { key: 'bundledPlugins.deployCloudflare.text.changePagesBuildSettings', fallback: 'Change Pages build settings' },
    dangerLevel: 'writesRemote', readOnly: false, changesAccount: true,
    confirmation: {
      title: { key: 'bundledPlugins.deployCloudflare.text.updatePagesBuildSettingsQuestion', fallback: 'Update Cloudflare Pages build settings?' },
      inputFields: [{ path: 'projectName', title: { key: 'bundledPlugins.shared.projectName', fallback: 'Project name' } },
        ...pagesBuildFieldHints.map(({ path, title }) => ({ path, title }))],
    },
    inputSchema: updateInputSchema,
    resultSchema,
    async run(value: JsonValue, context: CloudflareAccountIo) {
      const input = value as unknown as ProjectInput;
      const build = readPagesBuildConfig(input);
      const io = cloudflareAccountIo(context);
      await readPagesProject(io, input.providerAccountId, input.projectName, input.providerResourceId);
      const reply = await request(io, input.providerAccountId, pagesProjectPath(input.projectName), 'link', ['write', 'PATCH'], { build_config: build });
      if ('code' in reply) refuseCloudflareRole(reply);
      const { settings } = parsePagesProject(reply.value, input.projectName, input.providerResourceId);
      const buildCommand = settings.buildCommand ?? '';
      if (buildCommand !== build.build_command || settings.buildOutputDirectory !== build.destination_dir) {
        throw new PluginError({ code: 'provider_response_invalid', details: { phase: 'link' } });
      }
      return { [buildCommandPath]: buildCommand, [outputDirectoryPath]: settings.buildOutputDirectory };
    } },
} as const;
