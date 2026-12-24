import { definePlugin } from '@happier-dev/plugin-sdk';

const mac = { assetName: 'marksman-macos', kind: 'executable' as const, executableSubpath: 'marksman' };

export const LANG_MARKDOWN_PLUGIN = definePlugin({
  id: 'happier.language.markdown', version: '0.0.0', displayName: 'Markdown',
  description: { key: 'bundledPlugins.langMarkdown.description', fallback: 'Markdown links, headings, references and diagnostics on the workspace Machine.' },
  languageServers: { markdown: { title: 'Markdown', languageIds: { markdown: 'markdown' }, filePatterns: ['*.md', '*.markdown', '*.mdown'],
    rootMarkers: ['.marksman.toml', '.git'], executable: { kind: 'managedDependency', id: 'marksman' }, args: ['server'] } },
  managedDependencies: { marksman: { title: 'Marksman', executable: 'marksman',
    platforms: ['linux', 'macos', 'windows'], architectures: ['x64', 'arm64'],
    sources: [{ kind: 'githubReleaseArchive', installId: 'dep.marksman-language-server', repo: 'artempyanykh/marksman', assetsByPlatform: {
      'linux-x64': { assetName: 'marksman-linux-x64', kind: 'executable', executableSubpath: 'marksman' },
      'linux-arm64': { assetName: 'marksman-linux-arm64', kind: 'executable', executableSubpath: 'marksman' },
      'darwin-x64': mac, 'darwin-arm64': mac,
      'win32-x64': { assetName: 'marksman.exe', kind: 'executable', executableSubpath: 'marksman.exe' },
    } }] } },
});

export const { manifest: PLUGIN_MANIFEST, activate } = LANG_MARKDOWN_PLUGIN;
