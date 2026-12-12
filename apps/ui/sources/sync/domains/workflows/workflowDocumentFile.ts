import { Platform } from 'react-native';
import { t } from '@/text';
import { canDownloadWebFile, downloadWebFile } from '@/sync/runtime/files/downloadWebFile';
import { shareNativeDownload } from '@/sync/runtime/files/nativeCacheFileSink';

import { nativePickFiles, type NativePickedFile } from '@/utils/files/nativePickFiles';

export type WorkflowDocumentArtifact = Readonly<{ fileName: string; json: string }>;

type WorkflowDocumentSaveRuntime = Readonly<{
  platformOS: string;
  downloadWeb(artifact: WorkflowDocumentArtifact): Promise<void>;
  shareNative(artifact: WorkflowDocumentArtifact): Promise<void>;
}>;

export async function readPickedWorkflowDocument(
  picked: NativePickedFile,
  readNative: (uri: string) => Promise<string>,
): Promise<string> {
  return picked.kind === 'web' ? picked.file.text() : readNative(picked.uri);
}

async function readNativeWorkflowDocument(uri: string): Promise<string> {
  const { File } = await import('expo-file-system');
  return new File(uri).text();
}

export async function pickWorkflowDocumentText(): Promise<string | null> {
  const [picked] = await nativePickFiles({ multiple: false, type: 'application/json' });
  return picked === undefined ? null : readPickedWorkflowDocument(picked, readNativeWorkflowDocument);
}

async function downloadWorkflowDocumentWeb(artifact: WorkflowDocumentArtifact): Promise<void> {
  if (!canDownloadWebFile()) {
    throw new Error('Workflow export is unavailable on this platform');
  }
  downloadWebFile(new Blob([artifact.json], { type: 'application/json' }), artifact.fileName);
}

async function shareWorkflowDocumentNative(artifact: WorkflowDocumentArtifact): Promise<void> {
  const result = await shareNativeDownload({ name: artifact.fileName, mimeType: 'application/json' },
    sink => sink.writeBytes(new TextEncoder().encode(artifact.json)));
  if (result.status === 'cache_unavailable') throw new Error(result.error);
  if (result.status !== 'shared') throw new Error(t('files.fileSharingUnavailable'));
}

export async function saveWorkflowDocumentWithRuntime(
  artifact: WorkflowDocumentArtifact,
  runtime: WorkflowDocumentSaveRuntime,
): Promise<void> {
  if (runtime.platformOS === 'web') await runtime.downloadWeb(artifact);
  else await runtime.shareNative(artifact);
}

export async function saveWorkflowDocument(artifact: WorkflowDocumentArtifact): Promise<void> {
  await saveWorkflowDocumentWithRuntime(artifact, {
    platformOS: Platform.OS,
    downloadWeb: downloadWorkflowDocumentWeb,
    shareNative: shareWorkflowDocumentNative,
  });
}

/**
 * A portable document's file name: its name made file-safe, then its kind (`Release.workflow.json`,
 * `Reviewer.role.json`). `saveWorkflowDocument` saves any such JSON document, not only workflows.
 */
export function documentFileName(name: string, kind: string): string {
  const stem = name.trim().replace(/[^a-z0-9._-]+/giu, '-').replace(/^-+|-+$/gu, '') || kind;
  return `${stem}.${kind}.json`;
}

export function workflowDocumentFileName(name: string): string {
  return documentFileName(name, 'workflow');
}
