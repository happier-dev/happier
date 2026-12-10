import { existsSync } from 'node:fs';
import { resolve as resolvePath } from 'node:path';

export function resolveExpoCliPath(params: Readonly<{
  rootDir: string;
  uiWorkspaceDir: string;
}>): string {
  // Expo's Node-side startup resolves Router Server from the CLI installation.
  // Prefer the UI workspace's CLI so Router Server can see the app's Router peer.
  const workspaceCandidate = resolvePath(params.uiWorkspaceDir, 'node_modules', 'expo', 'bin', 'cli');
  if (existsSync(workspaceCandidate)) return workspaceCandidate;

  return resolvePath(params.rootDir, 'node_modules', 'expo', 'bin', 'cli');
}
