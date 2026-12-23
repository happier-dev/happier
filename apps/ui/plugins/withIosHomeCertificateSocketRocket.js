const { withPodfile } = require('@expo/config-plugins');

const marker = '# BEGIN happier-home-certificate-socketrocket';
const patchSource = `    ${marker}
    socketrocket_root = installer.sandbox.pod_dir('SocketRocket').to_s
    unless File.directory?(socketrocket_root)
      raise 'Home certificate forwarding requires the SocketRocket source pod. Regenerate iOS with React Native source dependencies.'
    end

    socketrocket_patch = File.expand_path('../../../patches/socketrocket@0.7.1-home-certificate-loopback.patch', __dir__)
    patch_command = ['patch', '-f', '-p1', '-d', socketrocket_root, '-i', socketrocket_patch]
    # CocoaPods can reuse an already patched sandbox. Verify the whole patch in either direction.
    unless system(*patch_command, '-R', '--dry-run', out: File::NULL, err: File::NULL)
      unless system(*patch_command, '--dry-run') && system(*patch_command)
        raise 'Failed to apply the Home certificate loopback patch to the SocketRocket source pod.'
      end
    end
    # END happier-home-certificate-socketrocket`;

module.exports = function withIosHomeCertificateSocketRocket(config) {
    return withPodfile(config, (result) => {
        const { contents } = result.modResults;
        if (contents.includes(marker)) {
            if (!contents.includes(patchSource)) throw new Error('Incomplete Home certificate SocketRocket Podfile hook');
            return result;
        }

        const hooks = contents.match(/^  post_install do \|installer\|$/gm);
        if (hooks?.length !== 1) throw new Error('Expected one Expo CocoaPods post_install hook for the SocketRocket patch');
        result.modResults.contents = contents.replace(hooks[0], `${hooks[0]}\n${patchSource}`);
        return result;
    });
};
