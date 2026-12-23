import { assertTestHomePath } from '../../../scripts/testing/testHomeEnvironment.mjs';
import { resolveCliHappyHomeDir } from './configuration/resolveCliHappyHomeDir';

// The function that gives `configuration` its Home. Every test file loads this guard, so it leaves out
// the 660 files behind `configuration` itself.
assertTestHomePath(resolveCliHappyHomeDir(process.env));
