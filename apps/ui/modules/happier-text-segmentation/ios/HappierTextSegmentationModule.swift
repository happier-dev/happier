import ExpoModulesCore
import Foundation
import NaturalLanguage

public class HappierTextSegmentationModule: Module {
  private static let threadTokenizerKey = "dev.happier.textsegmentation.wordTokenizer"

  private static func threadWordTokenizer() -> NLTokenizer {
    let dictionary = Thread.current.threadDictionary
    if let existing = dictionary[threadTokenizerKey] as? NLTokenizer {
      return existing
    }
    let created = NLTokenizer(unit: .word)
    dictionary[threadTokenizerKey] = created
    return created
  }

  public func definition() -> ModuleDefinition {
    Name("HappierTextSegmentation")

    Function("segmentWords") { (text: String) -> [String] in
      guard !text.isEmpty else { return [] }
      // Reuse one NLTokenizer per thread (NLTokenizer is not thread-safe across
      // threads) and detach `string` on return so input text is never retained.
      // Voice text policy stays in the JS normalizer.
      let tokenizer = Self.threadWordTokenizer()
      tokenizer.string = text
      defer { tokenizer.string = nil }
      return tokenizer.tokens(for: text.startIndex..<text.endIndex).map { String(text[$0]) }
    }
  }
}
