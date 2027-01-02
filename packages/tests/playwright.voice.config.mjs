// @ts-check
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import baseConfig from './playwright.ui.config.mjs';
import { playwrightRunnerTestApi } from './scripts/playwrightRunnerTestApi.mjs';
import {
  buildVoicePlaywrightProjects,
  resolveVoicePlaywrightFixturePath,
} from './scripts/playwrightVoiceProjects.shared.mjs';

const fixturePath = resolveVoicePlaywrightFixturePath({
  configuredPath: process.env.HAPPIER_E2E_VOICE_WAV,
  configDir: dirname(fileURLToPath(import.meta.url)),
  cwd: process.cwd(),
});

export const voiceProjects = buildVoicePlaywrightProjects({
  fixturePath,
  browserChannel: process.env.HAPPIER_E2E_BROWSER_CHANNEL,
});

const { defineConfig } = playwrightRunnerTestApi();
export default defineConfig(baseConfig, { projects: voiceProjects });
