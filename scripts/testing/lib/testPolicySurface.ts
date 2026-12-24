const TEST_FILE = /\.(?:test|spec)\.[cm]?[jt]sx?$/;
const TEST_FOLDER = /(?:^|\/)(?:testkit|__tests__)\//;

export function isTestPolicyFile(filePath: string): boolean {
  return TEST_FILE.test(filePath) || TEST_FOLDER.test(filePath);
}
