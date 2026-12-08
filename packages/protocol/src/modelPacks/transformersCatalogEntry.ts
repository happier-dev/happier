import type { TransformersModelPackArtifactsV1 } from './artifactRolesV1.js';
import type { ModelPackLicenseV1 } from './contributionV1.js';
import type { ModelPackManifest, TransformersModelPackTask } from './manifest.js';

export function createTransformersModelPackCatalogEntry(input: Readonly<{
  packId: string;
  model: string;
  displayName: string;
  task: TransformersModelPackTask;
  version: string;
  files: ModelPackManifest['files'];
  runtimeArtifacts: TransformersModelPackArtifactsV1;
  license: ModelPackLicenseV1;
  defaultFor?: 'transformers_onnx';
}>) {
  const { version, files, ...catalog } = input;
  const manifest: ModelPackManifest = {
    packId: input.packId,
    kind: 'transformers_onnx',
    task: input.task,
    model: input.model,
    version,
    licenseNotices: [input.license.url],
    files,
  };
  return {
    ...catalog,
    kind: 'transformers_onnx',
    runtimeFamily: 'transformers_onnx',
    archiveUrl: null,
    streamingCapable: false,
    sizeBytes: files.reduce((total, file) => total + file.sizeBytes, 0),
    publicationStatus: 'published',
    manifest,
  } as const;
}
