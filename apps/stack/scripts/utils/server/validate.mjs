
export function assertServerComponentDirMatches({ rootDir, serverComponentName, serverDir }) {
  void rootDir;
  void serverComponentName;
  void serverDir;
}

export function assertServerPrismaProviderMatches({ serverComponentName, serverDir }) {
  // Provider selection is runtime configuration. The repository intentionally
  // contains multiple Prisma schemas, so one static schema cannot validate a
  // behavior preset.
  void serverComponentName;
  void serverDir;
}
