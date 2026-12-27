import { DOCKER_ENGINE_RECIPE_REF_V1, RAILPACK_RECIPE_REF_V1, CLOUDFLARED_RECIPE_REF_V1, SSH_HARDENING_RECIPE_REF_V1, type MachineRecipeV1 } from '@happier-dev/plugin-sdk';
import { binfmtQemu } from './binfmtQemu.js';
import { installPackage } from './installPackage.js';
import { googleChrome } from './googleChrome.js';
import { BACKUP_RECEIVER_RECIPE } from './backupReceiver.js';
import { JOURNAL_READER_RECIPE } from './journalReader.js';
import { dockerEngine } from './dockerEngine.js';
import { railpack } from './railpack.js';
import { cloudflared } from './cloudflared.js';
import { coolify } from './coolify.js';
import { dokploy } from './dokploy.js';
import { caddy } from './caddy.js';
import { coder } from './coder.js';
import { firewall } from './firewall.js';
import { automaticSecurityUpdates } from './automaticSecurityUpdates.js';
import { sshHardening } from './sshHardening.js';
import { sshFail2ban } from './sshFail2ban.js';
import { auditLogging } from './auditLogging.js';
import { boundedJournal } from './boundedJournal.js';
import { tailscaleServer } from './tailscaleServer.js';
import { packageSelection } from './packageSelection.js';

/**
 * Spelled out because an inferred registry type expands the SDK recipe type structurally, which declaration emit cannot
 * name portably. Every recipe must appear here and in the registry: a missing or extra one is a compile error.
 */
export type MachineRecipeName =
  | 'automatic-security-updates' | typeof SSH_HARDENING_RECIPE_REF_V1.recipeId | 'ssh-fail2ban' | 'audit-logging'
  | 'bounded-journal' | 'tailscale-server' | typeof DOCKER_ENGINE_RECIPE_REF_V1.recipeId
  | typeof RAILPACK_RECIPE_REF_V1.recipeId | typeof CLOUDFLARED_RECIPE_REF_V1.recipeId
  | 'coolify' | 'dokploy' | 'caddy' | 'coder' | 'firewall' | 'binfmt-qemu' | 'backup-receiver'
  | 'journal-reader' | 'install-package' | 'google-chrome' | 'fonts' | 'ffmpeg' | 'virtual-display';

export const machineRecipes: Readonly<Record<MachineRecipeName, Omit<MachineRecipeV1, 'id'>>> = {
  'automatic-security-updates': automaticSecurityUpdates,
  [SSH_HARDENING_RECIPE_REF_V1.recipeId]: sshHardening,
  'ssh-fail2ban': sshFail2ban,
  'audit-logging': auditLogging,
  'bounded-journal': boundedJournal,
  'tailscale-server': tailscaleServer,
  [DOCKER_ENGINE_RECIPE_REF_V1.recipeId]: dockerEngine,
  [RAILPACK_RECIPE_REF_V1.recipeId]: railpack,
  [CLOUDFLARED_RECIPE_REF_V1.recipeId]: cloudflared,
  coolify,
  dokploy,
  caddy,
  coder,
  firewall,
  'binfmt-qemu': binfmtQemu,
  'backup-receiver': BACKUP_RECEIVER_RECIPE,
  'journal-reader': JOURNAL_READER_RECIPE,
  'install-package': installPackage,
  'google-chrome': googleChrome,
  fonts: {
    revision: '1',
    title: { key: 'bundledPlugins.machineRecipes.recipes.fonts.title', fallback: 'Fonts' },
    icon: 'file',
    description: { key: 'bundledPlugins.machineRecipes.recipes.fonts.description', fallback: 'Fonts so screenshots and rendered pages read properly.' },
    software: true,
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    appliesWhen: { excludePlatforms: ['darwin', 'win32'] },
    ...packageSelection({
      apt: [{ name: 'fonts-dejavu-core' }],
      dnf: [{ name: 'dejavu-sans-fonts' }],
    }),
  },
  ffmpeg: {
    revision: '1',
    title: 'FFmpeg',
    icon: 'asset',
    description: { key: 'bundledPlugins.machineRecipes.recipes.ffmpeg.description', fallback: 'Record, convert and cut audio and video.' },
    software: true,
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    steps: [{ id: 'ffmpeg', kind: 'package', manager: 'apt', packages: [{ name: 'ffmpeg' }] }],
    removeSteps: [{ id: 'ffmpeg', kind: 'package', manager: 'apt', state: 'absent', packages: [{ name: 'ffmpeg' }] }],
  },
  'virtual-display': {
    revision: '1',
    title: { key: 'bundledPlugins.machineRecipes.recipes.virtualDisplay.title', fallback: 'Virtual display' },
    icon: 'desktop',
    description: { key: 'bundledPlugins.machineRecipes.recipes.virtualDisplay.description', fallback: 'A desktop for bots that need a screen. It starts only when one asks for it.' },
    software: true,
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    steps: [{ id: 'display-packages', kind: 'package', manager: 'apt', packages: [
      { name: 'xvfb' }, { name: 'openbox' }, { name: 'at-spi2-core' }, { name: 'dbus' }, { name: 'libglib2.0-bin' },
    ] }],
    removeSteps: [{ id: 'display-packages', kind: 'package', manager: 'apt', state: 'absent', packages: [
      { name: 'xvfb' }, { name: 'openbox' }, { name: 'at-spi2-core' }, { name: 'dbus' }, { name: 'libglib2.0-bin' },
    ] }],
  },
};
