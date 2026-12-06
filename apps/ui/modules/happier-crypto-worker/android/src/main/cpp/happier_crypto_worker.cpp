#include <jni.h>
#include <sodium.h>

#include <algorithm>
#include <cstdint>
#include <vector>

namespace {
constexpr int kLegacyTag = 0;
constexpr int kSelfTag = 1;
constexpr int kEnvelopeVersionBytes = 1;
constexpr int kPublicKeyBytes = crypto_box_PUBLICKEYBYTES;
constexpr int kSecretKeyBytes = crypto_box_SECRETKEYBYTES;
constexpr int kNonceBytes = crypto_box_NONCEBYTES;
constexpr int kMacBytes = crypto_box_MACBYTES;
constexpr int kSha512Bytes = crypto_hash_sha512_BYTES;
constexpr int kDataKeyBytes = 32;
constexpr int kLegacyEnvelopeBytes = kEnvelopeVersionBytes + kPublicKeyBytes + kNonceBytes + kMacBytes + kDataKeyBytes;
constexpr int kSecretboxKeyBytes = crypto_secretbox_KEYBYTES;
constexpr int kSecretboxNonceBytes = crypto_secretbox_NONCEBYTES;
constexpr int kSecretboxMacBytes = crypto_secretbox_MACBYTES;
constexpr int kSelfEnvelopeBytes = kEnvelopeVersionBytes + kSecretboxNonceBytes + kSecretboxMacBytes + kDataKeyBytes;

std::vector<unsigned char> toVector(JNIEnv *env, jbyteArray value) {
  const jsize size = env->GetArrayLength(value);
  std::vector<unsigned char> out(static_cast<size_t>(size));
  if (size > 0) {
    env->GetByteArrayRegion(value, 0, size, reinterpret_cast<jbyte *>(out.data()));
  }
  return out;
}

jbyteArray toJByteArray(JNIEnv *env, const std::vector<unsigned char> &value) {
  auto out = env->NewByteArray(static_cast<jsize>(value.size()));
  if (out != nullptr && !value.empty()) {
    env->SetByteArrayRegion(out, 0, static_cast<jsize>(value.size()), reinterpret_cast<const jbyte *>(value.data()));
  }
  return out;
}

bool openBoxBundle(
    const unsigned char *ephemeralPublicKey,
    const unsigned char *nonce,
    const unsigned char *boxed,
    size_t boxedLength,
    const unsigned char *secretKey,
    std::vector<unsigned char> &out) {
  if (boxedLength < kMacBytes) {
    return false;
  }
  out.assign(boxedLength - kMacBytes, 0);
  return crypto_box_open_easy(out.data(), boxed, static_cast<unsigned long long>(boxedLength), nonce, ephemeralPublicKey, secretKey) == 0;
}

bool openDataKeyEnvelope(
    const std::vector<unsigned char> &envelope,
    const std::vector<unsigned char> &legacyKey,
    const std::vector<unsigned char> &selfKey,
    std::vector<unsigned char> &opened) {
  if (envelope.size() == kSelfEnvelopeBytes && envelope[0] == kSelfTag && selfKey.size() == kSecretboxKeyBytes) {
    const unsigned char *nonce = envelope.data() + kEnvelopeVersionBytes;
    const unsigned char *boxed = nonce + kSecretboxNonceBytes;
    opened.assign(kDataKeyBytes, 0);
    return crypto_secretbox_open_easy(opened.data(), boxed, kDataKeyBytes + kSecretboxMacBytes, nonce, selfKey.data()) == 0;
  }
  if (envelope.size() != kLegacyEnvelopeBytes || envelope[0] != kLegacyTag || legacyKey.size() != kSecretKeyBytes) {
    return false;
  }

  const unsigned char *ephemeralPublicKey = envelope.data() + kEnvelopeVersionBytes;
  const unsigned char *nonce = ephemeralPublicKey + kPublicKeyBytes;
  const unsigned char *boxed = nonce + kNonceBytes;
  constexpr size_t boxedLength = kMacBytes + kDataKeyBytes;
  if (openBoxBundle(ephemeralPublicKey, nonce, boxed, boxedLength, legacyKey.data(), opened)) return true;

  unsigned char hash[kSha512Bytes] = {};
  crypto_hash_sha512(hash, legacyKey.data(), legacyKey.size());
  const bool authenticated = openBoxBundle(ephemeralPublicKey, nonce, boxed, boxedLength, hash, opened);
  sodium_memzero(hash, sizeof hash);
  return authenticated;
}
} // namespace

extern "C" JNIEXPORT jobjectArray JNICALL
Java_dev_happier_cryptoworker_HappierCryptoWorkerNative_openDataKeyEnvelopeV1Batch(
    JNIEnv *env, jclass, jobjectArray envelopes, jbyteArray legacyValue, jbyteArray selfValue) {
  const jsize count = env->GetArrayLength(envelopes);
  jclass byteArrayClass = env->FindClass("[B");
  if (byteArrayClass == nullptr) return nullptr;
  auto result = env->NewObjectArray(count, byteArrayClass, nullptr);
  env->DeleteLocalRef(byteArrayClass);
  if (result == nullptr || sodium_init() < 0) return result;

  auto legacyKey = legacyValue == nullptr ? std::vector<unsigned char>{} : toVector(env, legacyValue);
  auto selfKey = selfValue == nullptr ? std::vector<unsigned char>{} : toVector(env, selfValue);
  std::vector<unsigned char> opened;
  for (jsize index = 0; index < count && !env->ExceptionCheck(); ++index) {
    auto item = static_cast<jbyteArray>(env->GetObjectArrayElement(envelopes, index));
    if (item == nullptr) continue;
    const auto envelope = toVector(env, item);
    env->DeleteLocalRef(item);
    if (openDataKeyEnvelope(envelope, legacyKey, selfKey, opened)) {
      auto value = toJByteArray(env, opened);
      if (value != nullptr) {
        env->SetObjectArrayElement(result, index, value);
        env->DeleteLocalRef(value);
      }
    }
    if (!opened.empty()) sodium_memzero(opened.data(), opened.size());
  }
  if (!legacyKey.empty()) sodium_memzero(legacyKey.data(), legacyKey.size());
  if (!selfKey.empty()) sodium_memzero(selfKey.data(), selfKey.size());
  return result;
}

extern "C" JNIEXPORT jbyteArray JNICALL
Java_dev_happier_cryptoworker_HappierCryptoWorkerNative_openSecretboxJson(
    JNIEnv *env,
    jclass,
    jbyteArray ciphertextValue,
    jbyteArray keyValue) {
  if (ciphertextValue == nullptr || keyValue == nullptr) {
    return nullptr;
  }
  if (sodium_init() < 0) {
    return nullptr;
  }

  const auto ciphertext = toVector(env, ciphertextValue);
  const auto key = toVector(env, keyValue);
  if (
      key.size() != kSecretboxKeyBytes ||
      ciphertext.size() < static_cast<size_t>(kSecretboxNonceBytes + kSecretboxMacBytes)) {
    return nullptr;
  }

  const unsigned char *nonce = ciphertext.data();
  const unsigned char *boxed = ciphertext.data() + kSecretboxNonceBytes;
  const size_t boxedLength = ciphertext.size() - kSecretboxNonceBytes;
  std::vector<unsigned char> opened(boxedLength - kSecretboxMacBytes, 0);
  if (crypto_secretbox_open_easy(
          opened.data(),
          boxed,
          static_cast<unsigned long long>(boxedLength),
          nonce,
          key.data()) != 0) {
    return nullptr;
  }

  return toJByteArray(env, opened);
}

extern "C" JNIEXPORT jbyteArray JNICALL
Java_dev_happier_cryptoworker_HappierCryptoWorkerNative_derivePasswordEnvelopeKey(
    JNIEnv *env, jclass, jbyteArray passwordValue, jbyteArray saltValue,
    jlong opsLimit, jlong memLimitBytes, jint outputBytes) {
  // Mirror PasswordEnvelopeKdfV1Schema before copying inputs or allocating Argon2 memory.
  if (passwordValue == nullptr || saltValue == nullptr || outputBytes != 32 ||
      opsLimit != 3 || memLimitBytes != 67108864 ||
      env->GetArrayLength(passwordValue) < 15 || env->GetArrayLength(passwordValue) > 1024 ||
      env->GetArrayLength(saltValue) != crypto_pwhash_SALTBYTES || sodium_init() < 0) {
    return nullptr;
  }
  auto password = toVector(env, passwordValue);
  const auto salt = toVector(env, saltValue);
  std::vector<unsigned char> output(32, 0);
  const int status = crypto_pwhash(
      output.data(), output.size(), reinterpret_cast<const char *>(password.data()),
      password.size(), salt.data(), static_cast<unsigned long long>(opsLimit),
      static_cast<size_t>(memLimitBytes), crypto_pwhash_ALG_ARGON2ID13);
  sodium_memzero(password.data(), password.size());
  jbyteArray result = status == 0 ? toJByteArray(env, output) : nullptr;
  sodium_memzero(output.data(), output.size());
  return result;
}
