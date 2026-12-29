use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use keyring::{Entry, Error as KeyringError};
use sha2::{Digest, Sha256};

const SERVICE_NAMESPACE: &str = "dev.happier.desktop.device-local-storage.v1";
const KEY_DOMAIN: &[u8] = b"happier.desktop.device-local-storage.v1\0";
/// The shipped app's bundle identifier (`tauri.conf.json`). Its items live under the
/// unscoped service, so released installs keep reading what they already stored.
const RELEASE_IDENTIFIER: &str = "dev.happier.app";

/// The OS keychain service this build flavour owns.
///
/// Every other flavour (preview, public dev, stack/QA identifiers, debug builds) gets its own
/// service. Sharing one made a rebuilt, differently signed app read another build's items, and
/// macOS then held the first credential read on an access prompt for an item it never wrote.
pub(crate) fn service_namespace_for_build(identifier: &str, debug_build: bool) -> String {
    match (identifier == RELEASE_IDENTIFIER, debug_build) {
        (true, false) => SERVICE_NAMESPACE.to_owned(),
        (_, false) => format!("{SERVICE_NAMESPACE}.{identifier}"),
        (_, true) => format!("{SERVICE_NAMESPACE}.{identifier}.debug"),
    }
}

fn opaque_scoped_key(key: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(KEY_DOMAIN);
    hasher.update(key.as_bytes());
    format!("{:x}", hasher.finalize())
}

trait SecureStorageBackend {
    const SKIP_UNCHANGED_WRITES: bool = true;

    fn read(&self, key: &str) -> Result<Option<String>, String>;
    fn write(&self, key: &str, value: &str) -> Result<(), String>;
    fn remove(&self, key: &str) -> Result<(), String>;
}

struct OsKeyringBackend {
    service: String,
}

impl OsKeyringBackend {
    fn entry(&self, key: &str) -> Result<Entry, String> {
        Entry::new(&self.service, &opaque_scoped_key(key))
            .map_err(|error| format!("secure storage entry unavailable: {error}"))
    }
}

impl SecureStorageBackend for OsKeyringBackend {
    fn read(&self, key: &str) -> Result<Option<String>, String> {
        match self.entry(key)?.get_password() {
            Ok(value) => Ok(Some(value)),
            Err(KeyringError::NoEntry) => Ok(None),
            Err(error) => Err(format!("secure storage read failed: {error}")),
        }
    }

    fn write(&self, key: &str, value: &str) -> Result<(), String> {
        self.entry(key)?
            .set_password(value)
            .map_err(|error| format!("secure storage write failed: {error}"))
    }

    fn remove(&self, key: &str) -> Result<(), String> {
        match self.entry(key)?.delete_credential() {
            Ok(()) | Err(KeyringError::NoEntry) => Ok(()),
            Err(error) => Err(format!("secure storage remove failed: {error}")),
        }
    }
}

#[cfg(target_os = "windows")]
mod windows {
    use std::{collections::HashMap, fs, io::Write, path::PathBuf};

    use base64::{engine::general_purpose::STANDARD, Engine};
    use ring::{
        aead::{Aad, LessSafeKey, Nonce, UnboundKey, AES_256_GCM, NONCE_LEN},
        rand::{SecureRandom, SystemRandom},
    };

    use super::SecureStorageBackend;

    pub(super) const FILE_KEY_ENTRY: &str = "key";
    type Values = HashMap<String, String>;

    enum StoredFile {
        Missing,
        Unreadable(Option<LessSafeKey>),
        Ready(LessSafeKey, Values),
    }

    pub(super) struct FileBackend<B> {
        pub(super) path: Result<PathBuf, String>,
        pub(super) legacy: B,
        pub(super) keyring: B,
    }

    impl<B: SecureStorageBackend> FileBackend<B> {
        fn path(&self) -> Result<&std::path::Path, String> {
            self.path.as_deref().map_err(Clone::clone)
        }

        fn file_key(&self) -> Result<Option<LessSafeKey>, String> {
            let Some(encoded) = self.keyring.read(FILE_KEY_ENTRY)? else {
                return Ok(None);
            };
            let bytes = STANDARD
                .decode(encoded)
                .map_err(|_| "secure storage file key is invalid".to_owned())?;
            UnboundKey::new(&AES_256_GCM, &bytes)
                .map(LessSafeKey::new)
                .map(Some)
                .map_err(|_| "secure storage file key is invalid".to_owned())
        }

        fn create_file_key(&self) -> Result<LessSafeKey, String> {
            let mut bytes = vec![0; AES_256_GCM.key_len()];
            let failed = || "secure storage file key generation failed".to_owned();
            SystemRandom::new().fill(&mut bytes).map_err(|_| failed())?;
            let key = UnboundKey::new(&AES_256_GCM, &bytes).map_err(|_| failed())?;
            self.keyring.write(FILE_KEY_ENTRY, &STANDARD.encode(&bytes))?;
            Ok(LessSafeKey::new(key))
        }

        fn load(&self) -> Result<StoredFile, String> {
            let mut bytes = match fs::read(self.path()?) {
                Ok(bytes) => bytes,
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                    return Ok(StoredFile::Missing);
                }
                Err(error) => return Err(format!("secure storage file read failed: {error}")),
            };
            let Some(key) = self.file_key()? else {
                return Ok(StoredFile::Unreadable(None));
            };
            let Some((nonce, ciphertext)) = bytes.split_first_chunk_mut::<NONCE_LEN>() else {
                return Ok(StoredFile::Unreadable(Some(key)));
            };
            let nonce = Nonce::assume_unique_for_key(*nonce);
            let Ok(plaintext) = key.open_in_place(nonce, Aad::empty(), ciphertext) else {
                return Ok(StoredFile::Unreadable(Some(key)));
            };
            let values = serde_json::from_slice(plaintext)
                .map_err(|_| "secure storage file contents are invalid".to_owned())?;
            Ok(StoredFile::Ready(key, values))
        }

        fn save(
            &self,
            key: &LessSafeKey,
            values: &Values,
            archive_unreadable: bool,
        ) -> Result<(), String> {
            let failed = || "secure storage file encryption failed".to_owned();
            let mut ciphertext = serde_json::to_vec(values).map_err(|_| failed())?;
            let mut nonce = [0; NONCE_LEN];
            SystemRandom::new().fill(&mut nonce).map_err(|_| failed())?;
            key.seal_in_place_append_tag(
                Nonce::assume_unique_for_key(nonce),
                Aad::empty(),
                &mut ciphertext,
            )
            .map_err(|_| failed())?;

            let path = self.path()?;
            let directory = path.parent().expect("secure storage file is in the app data directory");
            let write = || -> std::io::Result<()> {
                fs::create_dir_all(directory)?;
                let mut temporary = tempfile::NamedTempFile::new_in(directory)?;
                temporary.write_all(&nonce)?;
                temporary.write_all(&ciphertext)?;
                temporary.as_file().sync_all()?;
                if archive_unreadable {
                    let mut archive = path.as_os_str().to_owned();
                    archive.push(".unreadable");
                    fs::rename(path, archive)?;
                }
                temporary.persist(path)?;
                Ok(())
            };
            write().map_err(|error| format!("secure storage file write failed: {error}"))
        }
    }

    impl<B: SecureStorageBackend> SecureStorageBackend for FileBackend<B> {
        // An identical write can still migrate a value read from the old store.
        const SKIP_UNCHANGED_WRITES: bool = false;

        fn read(&self, key: &str) -> Result<Option<String>, String> {
            let value = match self.load()? {
                StoredFile::Ready(_, mut values) => values.remove(key),
                StoredFile::Missing | StoredFile::Unreadable(_) => None,
            };
            match value {
                Some(value) => Ok(Some(value)),
                None => self.legacy.read(key),
            }
        }

        fn write(&self, key: &str, value: &str) -> Result<(), String> {
            let (file_key, mut values, archive_unreadable) = match self.load()? {
                StoredFile::Ready(key, values) => (Some(key), values, false),
                StoredFile::Unreadable(key) => (key, Values::new(), true),
                StoredFile::Missing => (self.file_key()?, Values::new(), false),
            };
            if values.get(key).map(String::as_str) != Some(value) {
                let file_key = match file_key {
                    Some(key) => key,
                    None => self.create_file_key()?,
                };
                values.insert(key.to_owned(), value.to_owned());
                self.save(&file_key, &values, archive_unreadable)?;
            }
            self.legacy.remove(key)
        }

        fn remove(&self, key: &str) -> Result<(), String> {
            let file = self.load()?;
            // If this remove is interrupted, a legacy copy cannot reappear.
            self.legacy.remove(key)?;
            if let StoredFile::Ready(file_key, mut values) = file {
                if values.remove(key).is_some() {
                    self.save(&file_key, &values, false)?;
                }
            }
            Ok(())
        }
    }
}

/// The app's one device-local custody owner, shared by every window of this process.
///
/// Every window reads and writes through this owner (the `desktop_secure_storage_*`
/// commands). It holds the last value it read or wrote for each key, so windows read that
/// over IPC instead of asking persistent storage on every authenticated request. A
/// compare-and-swap in one window sees what another window just wrote. Single-instance
/// guarantees no second process writes this service.
///
/// The lock is held across the backend call so a read miss can never publish a value older
/// than a write that finished while it waited. A failed call leaves the key uncached.
struct DeviceLocalCustody<B: SecureStorageBackend> {
    backend: B,
    values: Mutex<HashMap<String, Option<String>>>,
}

impl<B: SecureStorageBackend> DeviceLocalCustody<B> {
    fn new(backend: B) -> Self {
        Self { backend, values: Mutex::new(HashMap::new()) }
    }

    fn values(&self) -> Result<std::sync::MutexGuard<'_, HashMap<String, Option<String>>>, String> {
        self.values.lock().map_err(|_| "secure storage owner unavailable".to_owned())
    }

    /// Non-blocking cache-hit fast path: returns `Some(cached)` only when the lock is
    /// uncontended and the key is already resident, avoiding a Tokio `spawn_blocking` hop.
    /// Contended locks (concurrent write/remove) or misses return `None` and fall through
    /// to the serialized blocking path, preserving strict linearizability.
    fn try_read_cached(&self, key: &str) -> Option<Option<String>> {
        let values = self.values.try_lock().ok()?;
        values.get(key).cloned()
    }

    fn read(&self, key: &str) -> Result<Option<String>, String> {
        let mut values = self.values()?;
        if let Some(value) = values.get(key) {
            return Ok(value.clone());
        }
        let value = self.backend.read(key)?;
        values.insert(key.to_owned(), value.clone());
        Ok(value)
    }

    fn write(&self, key: &str, value: &str) -> Result<(), String> {
        let mut values = self.values()?;
        if B::SKIP_UNCHANGED_WRITES && values.get(key).and_then(Option::as_deref) == Some(value) {
            return Ok(());
        }
        // After a failed call, the next read goes back to persistent storage.
        values.remove(key);
        self.backend.write(key, value)?;
        values.insert(key.to_owned(), Some(value.to_owned()));
        Ok(())
    }

    fn remove(&self, key: &str) -> Result<(), String> {
        let mut values = self.values()?;
        if matches!(values.get(key), Some(None)) {
            return Ok(());
        }
        values.remove(key);
        self.backend.remove(key)?;
        values.insert(key.to_owned(), None);
        Ok(())
    }
}

#[cfg(not(target_os = "windows"))]
type PlatformBackend = OsKeyringBackend;
#[cfg(target_os = "windows")]
type PlatformBackend = windows::FileBackend<OsKeyringBackend>;

/// Managed Tauri state: this build flavour's custody owner.
#[derive(Clone)]
pub struct DesktopSecureStorage(Arc<DeviceLocalCustody<PlatformBackend>>);

impl DesktopSecureStorage {
    #[cfg(not(target_os = "windows"))]
    pub fn for_build(identifier: &str) -> Self {
        let service = service_namespace_for_build(identifier, cfg!(debug_assertions));
        Self(Arc::new(DeviceLocalCustody::new(OsKeyringBackend { service })))
    }

    #[cfg(target_os = "windows")]
    pub fn for_build(identifier: &str) -> Self {
        let service = service_namespace_for_build(identifier, cfg!(debug_assertions));
        // Resolve Tauri's default app data directory before any window can invoke storage.
        let path = dirs::data_dir()
            .map(|dir| dir.join(identifier).join(format!("{service}.bin")))
            .ok_or_else(|| "secure storage app data directory unavailable".to_owned());
        let keyring = OsKeyringBackend {
            service: format!("file-key.{service}"),
        };
        let legacy = OsKeyringBackend { service };
        Self(Arc::new(DeviceLocalCustody::new(windows::FileBackend {
            path,
            legacy,
            keyring,
        })))
    }
}

async fn run_blocking<T: Send + 'static>(
    operation: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(operation)
        .await
        .map_err(|error| format!("secure storage operation could not complete: {error}"))?
}

#[tauri::command]
pub async fn desktop_secure_storage_read(
    storage: tauri::State<'_, DesktopSecureStorage>,
    key: String,
) -> Result<Option<String>, String> {
    if let Some(cached) = storage.0.try_read_cached(&key) {
        return Ok(cached);
    }
    let owner = storage.0.clone();
    run_blocking(move || owner.read(&key)).await
}

#[tauri::command]
pub async fn desktop_secure_storage_write(
    storage: tauri::State<'_, DesktopSecureStorage>,
    key: String,
    value: String,
) -> Result<(), String> {
    let owner = storage.0.clone();
    run_blocking(move || owner.write(&key, &value)).await
}

#[tauri::command]
pub async fn desktop_secure_storage_remove(
    storage: tauri::State<'_, DesktopSecureStorage>,
    key: String,
) -> Result<(), String> {
    let owner = storage.0.clone();
    run_blocking(move || owner.remove(&key)).await
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::Mutex;

    use super::{
        opaque_scoped_key, service_namespace_for_build, DeviceLocalCustody, SecureStorageBackend,
        SERVICE_NAMESPACE,
    };

    #[cfg(target_os = "windows")]
    #[test]
    fn windows_storage_uses_tauris_app_data_dir() {
        use tauri::test::{mock_builder, mock_context, noop_assets};
        use tauri::Manager;

        for identifier in [super::RELEASE_IDENTIFIER, "dev.happier.app.test"] {
            let mut context = mock_context(noop_assets());
            context.config_mut().identifier = identifier.to_owned();
            let app = mock_builder()
                .manage(super::DesktopSecureStorage::for_build(identifier))
                .build(context)
                .unwrap();
            let storage = app.state::<super::DesktopSecureStorage>();
            let file = storage.0.backend.path.as_ref().unwrap();
            assert_eq!(file.parent().unwrap(), app.path().app_data_dir().unwrap());
        }
    }

    #[derive(Default)]
    struct MemoryBackend {
        value: std::sync::Mutex<Option<String>>,
    }

    impl SecureStorageBackend for MemoryBackend {
        fn read(&self, _key: &str) -> Result<Option<String>, String> {
            Ok(self.value.lock().expect("memory backend lock").clone())
        }

        fn write(&self, _key: &str, value: &str) -> Result<(), String> {
            *self.value.lock().expect("memory backend lock") = Some(value.to_owned());
            Ok(())
        }

        fn remove(&self, _key: &str) -> Result<(), String> {
            *self.value.lock().expect("memory backend lock") = None;
            Ok(())
        }
    }

    /// The OS keychain boundary, counted: every call here is one keychain round trip.
    #[derive(Default)]
    struct CountingKeychain {
        items: Mutex<HashMap<String, String>>,
        reads: AtomicUsize,
        writes: AtomicUsize,
        removes: AtomicUsize,
        fail_next_write: Mutex<bool>,
        fail_next_read: Mutex<bool>,
    }

    impl SecureStorageBackend for &CountingKeychain {
        fn read(&self, key: &str) -> Result<Option<String>, String> {
            self.reads.fetch_add(1, Ordering::SeqCst);
            if std::mem::take(&mut *self.fail_next_read.lock().unwrap()) {
                return Err("user denied keychain access".into());
            }
            Ok(self.items.lock().unwrap().get(key).cloned())
        }

        fn write(&self, key: &str, value: &str) -> Result<(), String> {
            self.writes.fetch_add(1, Ordering::SeqCst);
            if std::mem::take(&mut *self.fail_next_write.lock().unwrap()) {
                return Err("keychain write failed".into());
            }
            self.items.lock().unwrap().insert(key.to_owned(), value.to_owned());
            Ok(())
        }

        fn remove(&self, key: &str) -> Result<(), String> {
            self.removes.fetch_add(1, Ordering::SeqCst);
            self.items.lock().unwrap().remove(key);
            Ok(())
        }
    }

    #[test]
    fn repeated_reads_across_windows_reach_the_keychain_once_per_key() {
        let keychain = CountingKeychain::default();
        keychain.items.lock().unwrap().insert("credential".into(), "v1".into());
        let owner = DeviceLocalCustody::new(&keychain);

        // Boot plus navigation in two windows: 61 authenticated requests and one absent key.
        for _ in 0..61 {
            assert_eq!(owner.read("credential").unwrap(), Some("v1".into()));
        }
        assert_eq!(owner.read("absent").unwrap(), None);
        assert_eq!(owner.read("absent").unwrap(), None);

        assert_eq!(keychain.reads.load(Ordering::SeqCst), 2);
    }

    #[test]
    fn compare_and_swap_in_one_window_sees_another_windows_write() {
        let keychain = CountingKeychain::default();
        keychain.items.lock().unwrap().insert("credential".into(), "v1".into());
        let owner = DeviceLocalCustody::new(&keychain);

        // Window A and window B both observed v1.
        let observed_by_a = owner.read("credential").unwrap();
        let observed_by_b = owner.read("credential").unwrap();
        assert_eq!(observed_by_a, observed_by_b);

        // A swaps first.
        owner.write("credential", "v2-from-a").unwrap();

        // B's compare re-reads custody and must see A's write, not its stale v1: conflict.
        let current_for_b = owner.read("credential").unwrap();
        assert_ne!(current_for_b, observed_by_b);
        assert_eq!(current_for_b, Some("v2-from-a".into()));
        assert_eq!(keychain.items.lock().unwrap().get("credential").cloned(), Some("v2-from-a".into()));

        owner.remove("credential").unwrap();
        assert_eq!(owner.read("credential").unwrap(), None);
        assert_eq!(keychain.items.lock().unwrap().get("credential"), None);
    }

    #[test]
    fn failed_keychain_calls_are_never_cached() {
        let keychain = CountingKeychain::default();
        keychain.items.lock().unwrap().insert("credential".into(), "v1".into());
        let owner = DeviceLocalCustody::new(&keychain);

        *keychain.fail_next_read.lock().unwrap() = true;
        assert!(owner.read("credential").is_err());
        assert_eq!(owner.read("credential").unwrap(), Some("v1".into()));

        *keychain.fail_next_write.lock().unwrap() = true;
        assert!(owner.write("credential", "v2").is_err());
        // The keychain may or may not hold v2 after a failed write; the next read asks it.
        let reads_before = keychain.reads.load(Ordering::SeqCst);
        assert_eq!(owner.read("credential").unwrap(), Some("v1".into()));
        assert_eq!(keychain.reads.load(Ordering::SeqCst), reads_before + 1);
    }

    #[test]
    fn release_keeps_its_service_and_every_other_flavour_gets_its_own() {
        assert_eq!(service_namespace_for_build("dev.happier.app", false), SERVICE_NAMESPACE);
        let services = [
            service_namespace_for_build("dev.happier.app", true),
            service_namespace_for_build("dev.happier.app.preview", false),
            service_namespace_for_build("dev.happier.app.publicdev", false),
            service_namespace_for_build("com.happier.stack.qa-one", false),
            service_namespace_for_build("com.happier.stack.qa-one", true),
        ];
        for (index, service) in services.iter().enumerate() {
            assert_ne!(service, SERVICE_NAMESPACE);
            assert!(service.starts_with(SERVICE_NAMESPACE));
            assert!(!services[index + 1..].contains(service));
        }
    }

    #[test]
    fn scoped_keys_are_stable_opaque_and_domain_separated() {
        let key = opaque_scoped_key("home:https://example.test:token");
        assert_eq!(key.len(), 64);
        assert!(key.chars().all(|value| value.is_ascii_hexdigit()));
        assert!(!key.contains("example"));
        assert_eq!(key, opaque_scoped_key("home:https://example.test:token"));
        assert_ne!(key, opaque_scoped_key("home:https://other.test:token"));
    }

    #[cfg(target_os = "windows")]
    #[test]
    #[ignore = "requires an interactive Windows logon with Credential Manager access"]
    fn windows_native_storage_round_trip() {
        use super::{windows, OsKeyringBackend};

        let directory = tempfile::tempdir().unwrap();
        let service = format!(
            "dev.happier.desktop.storage-test.{}",
            directory.path().file_name().unwrap().to_string_lossy()
        );
        let open = || windows::FileBackend {
            path: Ok(directory.path().join("values.bin")),
            legacy: OsKeyringBackend { service: service.clone() },
            keyring: OsKeyringBackend { service: format!("file-key.{service}") },
        };

        let runs = [5_000, 21_000].map(|length| -> Result<bool, String> {
            let value = "é".repeat(length);
            open().write("value", &value)?;
            let long_reopened = open().read("value")?.as_deref() == Some(value.as_str());
            open().write("value", "short")?;
            let short_reopened = open().read("value")?.as_deref() == Some("short");
            open().remove("value")?;
            Ok(long_reopened && short_reopened && open().read("value")?.is_none())
        });
        let cleanup = [open().legacy.remove("value"), open().keyring.remove(windows::FILE_KEY_ENTRY)];
        assert!(runs.iter().all(|result| matches!(result, Ok(true))), "{runs:?}");
        assert!(cleanup.iter().all(Result::is_ok), "{cleanup:?}");
    }

    #[cfg(target_os = "windows")]
    mod windows_file {
        use base64::{engine::general_purpose::STANDARD, Engine};

        use super::super::windows::{FileBackend, FILE_KEY_ENTRY};
        use super::{CountingKeychain, DeviceLocalCustody, SecureStorageBackend};

        struct Fixture {
            directory: tempfile::TempDir,
            legacy: CountingKeychain,
            keys: CountingKeychain,
        }

        impl Fixture {
            fn new() -> Self {
                Self {
                    directory: tempfile::tempdir().unwrap(),
                    legacy: CountingKeychain::default(),
                    keys: CountingKeychain::default(),
                }
            }

            fn path(&self) -> std::path::PathBuf {
                self.directory.path().join("values.bin")
            }

            fn open(&self) -> DeviceLocalCustody<FileBackend<&CountingKeychain>> {
                DeviceLocalCustody::new(FileBackend {
                    path: Ok(self.path()),
                    legacy: &self.legacy,
                    keyring: &self.keys,
                })
            }
        }

        #[test]
        fn long_values_survive_reopening_replacement_and_removal() {
            let fixture = Fixture::new();
            // The test supplies the keyring boundary in a headless Windows session.
            (&fixture.keys)
                .write(FILE_KEY_ENTRY, &STANDARD.encode([0x42; 32]))
                .unwrap();
            let medium = "é".repeat(5_000);
            let large = "é".repeat(21_000);

            let writer = fixture.open();
            writer.write("medium", &medium).unwrap();
            writer.write("large", &large).unwrap();
            drop(writer);

            let reopened = fixture.open();
            assert_eq!(reopened.read("medium").unwrap(), Some(medium));
            assert_eq!(reopened.read("large").unwrap(), Some(large));
            reopened.write("medium", "shorter").unwrap();
            reopened.write("large", "short").unwrap();
            drop(reopened);

            let reopened = fixture.open();
            assert_eq!(reopened.read("medium").unwrap().as_deref(), Some("shorter"));
            assert_eq!(reopened.read("large").unwrap().as_deref(), Some("short"));
            reopened.remove("medium").unwrap();
            assert_eq!(fixture.open().read("large").unwrap().as_deref(), Some("short"));
            reopened.remove("large").unwrap();

            assert_eq!(fixture.open().read("medium").unwrap(), None);
            assert_eq!(fixture.open().read("large").unwrap(), None);
        }

        #[test]
        fn legacy_values_are_read_then_replaced_or_removed() {
            let fixture = Fixture::new();
            (&fixture.legacy).write("replace", "legacy").unwrap();
            (&fixture.legacy).write("remove", "another legacy value").unwrap();
            let owner = fixture.open();
            assert_eq!(owner.read("replace").unwrap().as_deref(), Some("legacy"));

            owner.write("replace", "legacy").unwrap();
            assert_eq!((&fixture.legacy).read("replace").unwrap(), None);
            assert_eq!(fixture.open().read("replace").unwrap().as_deref(), Some("legacy"));

            // A legacy copy left after a committed write loses to the file, and removal clears both.
            (&fixture.legacy).write("replace", "older").unwrap();
            assert_eq!(fixture.open().read("replace").unwrap().as_deref(), Some("legacy"));
            assert_eq!(fixture.open().read("remove").unwrap().as_deref(), Some("another legacy value"));
            owner.remove("remove").unwrap();
            owner.remove("replace").unwrap();
            assert_eq!((&fixture.legacy).read("replace").unwrap(), None);
            assert_eq!(fixture.open().read("replace").unwrap(), None);
            assert_eq!(fixture.open().read("remove").unwrap(), None);
        }

        #[test]
        fn damaged_file_reads_from_legacy_and_next_write_replaces_the_archive() {
            let fixture = Fixture::new();
            fixture.open().write("value", "saved").unwrap();
            (&fixture.legacy).write("value", "older").unwrap();
            let key = (&fixture.keys).read(FILE_KEY_ENTRY).unwrap();
            let archive = fixture.path().with_file_name("values.bin.unreadable");
            std::fs::write(&archive, b"previous archive").unwrap();
            let mut damaged = std::fs::read(fixture.path()).unwrap();
            *damaged.last_mut().unwrap() ^= 1;
            std::fs::write(fixture.path(), &damaged).unwrap();

            let reopened = fixture.open();
            assert_eq!(reopened.read("value").unwrap().as_deref(), Some("older"));
            assert_eq!(std::fs::read(fixture.path()).unwrap(), damaged);
            assert_eq!(std::fs::read(&archive).unwrap(), b"previous archive");

            reopened.write("value", "replacement").unwrap();
            assert_eq!(std::fs::read(&archive).unwrap(), damaged);
            assert_eq!((&fixture.keys).read(FILE_KEY_ENTRY).unwrap(), key);
            assert_eq!((&fixture.legacy).read("value").unwrap(), None);
            assert_eq!(fixture.open().read("value").unwrap().as_deref(), Some("replacement"));
        }

        #[test]
        fn missing_key_reads_as_empty_and_next_write_creates_a_key() {
            let fixture = Fixture::new();
            fixture.open().write("value", "saved").unwrap();
            let original = std::fs::read(fixture.path()).unwrap();
            let previous_key = (&fixture.keys).read(FILE_KEY_ENTRY).unwrap().unwrap();
            (&fixture.keys).remove(FILE_KEY_ENTRY).unwrap();
            let archive = fixture.path().with_file_name("values.bin.unreadable");

            let reopened = fixture.open();
            assert_eq!(reopened.read("value").unwrap(), None);
            assert_eq!(std::fs::read(fixture.path()).unwrap(), original);
            assert!(!archive.exists());
            assert_eq!((&fixture.keys).read(FILE_KEY_ENTRY).unwrap(), None);

            *fixture.keys.fail_next_write.lock().unwrap() = true;
            assert_eq!(
                reopened.write("value", "replacement").unwrap_err(),
                "keychain write failed",
            );
            assert_eq!(std::fs::read(fixture.path()).unwrap(), original);
            assert!(!archive.exists());

            reopened.write("value", "replacement").unwrap();
            let replacement_key = (&fixture.keys).read(FILE_KEY_ENTRY).unwrap().unwrap();
            assert_ne!(replacement_key, previous_key);
            assert_eq!(std::fs::read(&archive).unwrap(), original);
            assert_eq!(fixture.open().read("value").unwrap().as_deref(), Some("replacement"));
        }

        #[test]
        fn keyring_error_preserves_a_file_even_if_it_is_truncated() {
            let fixture = Fixture::new();
            fixture.open().write("value", "saved").unwrap();
            (&fixture.legacy).write("value", "older").unwrap();
            std::fs::write(fixture.path(), b"short").unwrap();

            let reopened = fixture.open();
            *fixture.keys.fail_next_read.lock().unwrap() = true;
            assert_eq!(reopened.read("value").unwrap_err(), "user denied keychain access");
            *fixture.keys.fail_next_read.lock().unwrap() = true;
            assert_eq!(
                reopened.write("value", "replacement").unwrap_err(),
                "user denied keychain access",
            );

            assert_eq!(std::fs::read(fixture.path()).unwrap(), b"short");
            assert!(!fixture.path().with_file_name("values.bin.unreadable").exists());
            assert_eq!((&fixture.legacy).read("value").unwrap().as_deref(), Some("older"));
        }

        #[test]
        fn filesystem_read_error_prevents_legacy_fallback_and_replacement() {
            let fixture = Fixture::new();
            std::fs::create_dir(fixture.path()).unwrap();
            (&fixture.legacy).write("value", "older").unwrap();

            let reopened = fixture.open();
            assert!(reopened.read("value").unwrap_err().starts_with("secure storage file read failed"));
            assert!(reopened
                .write("value", "replacement")
                .unwrap_err()
                .starts_with("secure storage file read failed"));
            assert!(fixture.path().is_dir());
            assert!(!fixture.path().with_file_name("values.bin.unreadable").exists());
            assert_eq!((&fixture.keys).read(FILE_KEY_ENTRY).unwrap(), None);
            assert_eq!((&fixture.legacy).read("value").unwrap().as_deref(), Some("older"));
        }
    }

    #[test]
    fn backend_roundtrip_and_idempotent_remove_preserve_command_contract() {
        let backend = MemoryBackend::default();
        assert_eq!(backend.read("key").expect("initial read"), None);
        backend.write("key", "secret").expect("write");
        assert_eq!(
            backend.read("key").expect("readback"),
            Some("secret".to_owned())
        );
        backend.remove("key").expect("remove");
        backend.remove("key").expect("idempotent remove");
        assert_eq!(backend.read("key").expect("removed read"), None);
    }

    #[test]
    fn redundant_writes_and_removes_skip_keychain_and_try_read_cached_serves_uncontended_hits() {
        let keychain = CountingKeychain::default();
        let owner = DeviceLocalCustody::new(&keychain);

        assert_eq!(owner.try_read_cached("token"), None);
        assert_eq!(owner.read("token").unwrap(), None);
        assert_eq!(owner.try_read_cached("token"), Some(None));

        owner.remove("token").unwrap();
        assert_eq!(keychain.removes.load(Ordering::SeqCst), 0);

        owner.write("token", "secret-v1").unwrap();
        assert_eq!(keychain.writes.load(Ordering::SeqCst), 1);
        for _ in 0..20 {
            owner.write("token", "secret-v1").unwrap();
        }
        assert_eq!(keychain.writes.load(Ordering::SeqCst), 1);
        assert_eq!(owner.try_read_cached("token"), Some(Some("secret-v1".into())));

        owner.write("token", "secret-v2").unwrap();
        assert_eq!(keychain.writes.load(Ordering::SeqCst), 2);
        assert_eq!(owner.try_read_cached("token"), Some(Some("secret-v2".into())));

        owner.remove("token").unwrap();
        owner.remove("token").unwrap();
        assert_eq!(keychain.removes.load(Ordering::SeqCst), 1);
        assert_eq!(owner.try_read_cached("token"), Some(None));

        let _guard = owner.values.lock().unwrap();
        assert_eq!(owner.try_read_cached("token"), None);
    }
}
