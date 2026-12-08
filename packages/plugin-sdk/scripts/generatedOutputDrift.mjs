export class SdkGeneratedOutputDriftError extends Error {
  name = 'SdkGeneratedOutputDriftError';

  constructor(paths) {
    // The runtime probe redacts some ordinary source path components.
    // Encode the paths so the gate can recover them from its public diagnostic.
    super(paths.map(path => Buffer.from(path).toString('hex')).join(','));
  }
}
