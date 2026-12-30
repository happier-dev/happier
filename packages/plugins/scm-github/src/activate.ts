import { githubPlugin } from './definition.js';

export const activate = githubPlugin.activate;
export { activate as activateAccount } from './accountRuntime.js';
