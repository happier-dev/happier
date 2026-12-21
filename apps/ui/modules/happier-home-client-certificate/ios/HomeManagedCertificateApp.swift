import Foundation
import ManagedApp
import Security

/// Bridges the two ManagedApp streams without retaining their identities.
@available(iOS 18.4, *)
struct HomeManagedCertificateApp {
  private struct Configuration: Decodable {
    let organizationPolicyJson: String

    private enum CodingKeys: String, CodingKey {
      case organizationPolicyJson
    }

    init(from decoder: Decoder) throws {
      let values = try? decoder.container(keyedBy: CodingKeys.self)
      // Route a delivered but invalid value to the shared policy parser.
      // ManagedApp uses nil for both absent and undecodable configurations.
      organizationPolicyJson = (try? values?.decode(String.self, forKey: .organizationPolicyJson)) ?? "null"
    }
  }

  func observePolicy(_ receive: @escaping (String?) -> Void) -> Task<Void, Never> {
    Task {
      let provider = ManagedAppConfigurationProvider()
      for await configuration in await provider.configurations(Configuration.self) {
        guard !Task.isCancelled else { break }
        receive(configuration?.organizationPolicyJson)
      }
    }
  }

  func observeIdentities(_ receive: @escaping ([String], Bool) -> Void) -> Task<Void, Never> {
    Task {
      let provider = ManagedAppIdentitiesProvider()
      var initial = true
      for await identifiers in await provider.identifiers {
        guard !Task.isCancelled else { break }
        receive(identifiers, initial)
        initial = false
      }
    }
  }

  func identity(reference: String) async throws -> SecIdentity {
    do {
      return try await ManagedAppIdentitiesProvider().identity(withIdentifier: reference)
    } catch ManagedAppError.invalidIdentifier {
      throw HomeCertificateFailure.revoked
    } catch {
      throw HomeCertificateFailure.unavailable
    }
  }
}
