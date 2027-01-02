// @ts-check
import baseConfig from './playwright.ui.config.mjs';
import { voiceProjects } from './playwright.voice.config.mjs';
import { playwrightRunnerTestApi } from './scripts/playwrightRunnerTestApi.mjs';

const { defineConfig } = playwrightRunnerTestApi();
const voiceSpecMatchers = voiceProjects.flatMap((project) => project.testMatch ?? []);

export default defineConfig(baseConfig, {
  projects: [
    {
      name: 'ui',
      // Each named Voice family already belongs to its browser contract.
      testIgnore: ['**/live/**', ...voiceSpecMatchers],
    },
    ...voiceProjects,
  ],
});
