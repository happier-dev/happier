Pod::Spec.new do |s|
  s.name           = 'HappierNetworkPath'
  s.version        = '0.0.0'
  s.summary        = 'Default network path events for native Home reachability'
  s.homepage       = 'https://happier.dev'
  s.license        = { :type => 'MIT' }
  s.authors        = { 'Happier' => 'dev@happier.dev' }
  s.platforms      = { :ios => '15.1' }
  s.swift_version  = '5.9'
  s.source         = { :path => '.' }
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.frameworks     = 'Network'
  s.source_files   = '**/*.swift'
end
