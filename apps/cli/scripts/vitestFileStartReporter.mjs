export default class VitestFileStartReporter {
  onTestModuleQueued(testModule) {
    process.stdout.write(`[vitest] start ${testModule.relativeModuleId}\n`);
  }
}
