import { fstatSync, writeSync } from 'node:fs';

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

export function takeExactTestStart(env) {
  const enabled = env.HAPPIER_EXACT_TEST_START_FD === '1';
  delete env.HAPPIER_EXACT_TEST_START_FD;
  if (!enabled) return;
  return workerElapsedMs => {
    // The test runner never inherits the control descriptor. A disconnected
    // observer also must not change the result of the worker's test.
    try { writeSync(controlFd, `${workerElapsedMs}\n`); }
    catch (error) {
      if (!['EBADF', 'EPIPE', 'ECONNRESET'].includes(error.code)) {
        console.error(`[exact-tree] could not send test start (${error.code ?? 'write-failed'})`);
      }
    }
  };
}
