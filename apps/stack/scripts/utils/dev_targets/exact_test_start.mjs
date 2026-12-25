import { fstatSync } from 'node:fs';

export const FOCUSED_PREPARATION_NEEDS_BUILD = 'HSTACK_FOCUSED_NEEDS_BUILD';
const controlFd = 10;

export function exactTestStartStdio(stdio, kind) {
  return kind ? [...stdio, ...Array(controlFd - stdio.length).fill('ignore'), kind] : stdio;
}

export function exactTestStartPipe(child) {
  return child.stdio[controlFd];
}

export function inheritExactTestStart(env) {
  if (env.HAPPIER_EXACT_TEST_START_PIPE !== '1') return;
  try {
    if (fstatSync(controlFd).isSocket()) {
      return { ...env, HAPPIER_EXACT_TEST_START_PIPE: undefined, HAPPIER_EXACT_TEST_START_FD: '1' };
    }
  } catch { /* An older or disconnected launcher can still execute the test. */ }
}

