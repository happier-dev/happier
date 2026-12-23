Pod::Spec.new do |s|
  s.name           = 'HappierHomeClientCertificate'
  s.version        = '0.0.0'
  s.summary        = 'Device identities for HTTPS Homes'
  s.homepage       = 'https://happier.dev'
  s.license        = { :type => 'MIT' }
  s.authors        = { 'Happier' => 'dev@happier.dev' }
  s.platforms      = { :ios => '16.4' }
  s.swift_version  = '5.9'
  s.source         = { :path => '.' }
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.dependency 'HappierIrohNative'
  s.frameworks     = 'CFNetwork', 'Security', 'UIKit', 'UniformTypeIdentifiers'
  s.weak_frameworks = 'ManagedApp'
  s.source_files   = '**/*.swift'
end
