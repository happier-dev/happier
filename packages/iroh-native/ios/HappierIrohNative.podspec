require 'json'
package = JSON.parse(File.read(File.join(__dir__, '..', 'package.json')))
Pod::Spec.new do |s|
  s.name = 'HappierIrohNative'
  s.version = package['version']
  s.summary = 'Happier native Iroh lifecycle transport substrate'
  s.description = package['description'] || s.summary
  s.homepage = 'https://happier.dev'
  s.license = { :type => 'MIT' }
  s.authors = { 'Happier' => 'dev@happier.dev' }
  s.platforms = { :ios => package.fetch('iosDeploymentTarget') }
  s.swift_version = '5.9'
  s.source = { :path => '.' }
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.prepare_command = <<-CMD
    set -euo pipefail
    bash "../scripts/build-rust-ios.sh"
  CMD
  s.vendored_frameworks = 'vendor/happier-iroh-native/HappierIrohNativeRust.xcframework'
  s.resources = '../release-evidence/*'
  s.pod_target_xcconfig = { 'DEFINES_MODULE' => 'YES' }
  s.source_files = '**/*.{h,m,mm,swift}'
end
