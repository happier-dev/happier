//! Which of the person's own certificates each Home address uses on this computer.
//!
//! Only the reference and what names the certificate to its owner are kept. The key and the
//! certificate stay with the operating system, or in the person's own files.

use std::collections::HashMap;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::{fs, io};

use happier_iroh_native::home_https::HomeIdentity;
use serde::{Deserialize, Serialize};

const FILE_NAME: &str = "home-client-certificates.json";

/// One choice. The id is the attempt that made it, so a tried connection continues once it is saved.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub(super) struct Binding {
    pub(super) id: String,
    #[serde(flatten)]
    pub(super) identity: HomeIdentity,
}

#[derive(Debug, PartialEq, Eq)]
pub(super) enum Commit {
    Unchanged,
    Replaced(Option<Binding>),
}

struct Trial {
    origin: String,
    identity: HomeIdentity,
}

#[derive(Default)]
pub(super) struct Bindings {
    path: Option<PathBuf>,
    saved: HashMap<String, Binding>,
    trials: HashMap<String, Trial>,
}

impl Bindings {
    pub(super) fn load(folder: Option<&Path>) -> Self {
        let path = folder.map(|folder| folder.join(FILE_NAME));
        let saved = path.as_deref().map_or_else(|| Ok(HashMap::new()), read).unwrap_or_else(|error| {
            // The addresses then ask for a certificate again. The file is read again before it is replaced.
            log::warn!("Could not read the saved Home certificate choices: {error}");
            HashMap::new()
        });
        Self { path, saved, trials: HashMap::new() }
    }

    pub(super) fn find(&self, origin: &str, attempt: Option<&str>) -> Option<Binding> {
        let Some(attempt) = attempt else {
            return self.saved.get(origin).cloned();
        };
        let trial = self.trials.get(attempt).filter(|trial| trial.origin == origin)?;
        Some(Binding { id: attempt.to_owned(), identity: trial.identity.clone() })
    }

    /// The reference behind an id this address may use now: its saved choice, or one being tried.
    pub(super) fn reference(&self, origin: &str, id: &str) -> Option<String> {
        self.find(origin, None)
            .filter(|binding| binding.id == id)
            .or_else(|| self.find(origin, Some(id)))
            .map(|binding| binding.identity.reference)
    }

    pub(super) fn stage(&mut self, origin: &str, attempt: &str, identity: HomeIdentity) {
        self.trials.insert(attempt.to_owned(), Trial { origin: origin.to_owned(), identity });
    }

    pub(super) fn cancel(&mut self, origin: &str, attempt: &str) {
        if self.trials.get(attempt).is_some_and(|trial| trial.origin == origin) {
            self.trials.remove(attempt);
        }
    }

    /// Reconfirming the reference already in use consumes the trial without a save.
    pub(super) fn commit(
        &mut self,
        origin: &str,
        attempt: &str,
        already_in_use: impl FnOnce(&Binding) -> bool,
    ) -> io::Result<Commit> {
        let binding = self.find(origin, Some(attempt)).ok_or(io::ErrorKind::NotFound)?;
        if self.saved.get(origin).is_some_and(|saved| {
            saved.identity.reference == binding.identity.reference && already_in_use(saved)
        }) {
            self.trials.remove(attempt);
            return Ok(Commit::Unchanged);
        }
        let mut next = self.choices_to_change()?;
        next.insert(origin.to_owned(), binding);
        let previous = self.saved.get(origin).cloned();
        self.save(next)?;
        self.trials.remove(attempt);
        Ok(Commit::Replaced(previous))
    }

    pub(super) fn remove(&mut self, origin: &str) -> io::Result<Option<Binding>> {
        let mut next = self.choices_to_change()?;
        let removed = next.remove(origin);
        let previous = self.saved.get(origin).cloned().or(removed);
        if previous.is_some() {
            self.save(next)?;
        }
        Ok(previous)
    }

    /// The file may hold choices this run could not read at its start, so a file that cannot be read stops the change.
    /// Damaged content is kept beside it; the choices known to this run go on.
    fn choices_to_change(&self) -> io::Result<HashMap<String, Binding>> {
        let Some(path) = self.path.as_deref() else { return Ok(self.saved.clone()) };
        match fs::read(path) {
            Ok(bytes) => match serde_json::from_slice(&bytes) {
                Ok(choices) => Ok(choices),
                Err(_) => {
                    fs::rename(path, path.with_extension("damaged.json"))?;
                    Ok(self.saved.clone())
                }
            },
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(self.saved.clone()),
            Err(error) => Err(error),
        }
    }

    fn save(&mut self, next: HashMap<String, Binding>) -> io::Result<()> {
        let path = self.path.as_deref().ok_or(io::ErrorKind::NotFound)?;
        let folder = path.parent().ok_or(io::ErrorKind::NotFound)?;
        fs::create_dir_all(folder)?;
        let mut file = tempfile::NamedTempFile::new_in(folder)?;
        file.write_all(&serde_json::to_vec(&next)?)?;
        file.as_file().sync_all()?;
        file.persist(path)?;
        self.saved = next;
        Ok(())
    }
}

fn read(path: &Path) -> io::Result<HashMap<String, Binding>> {
    match fs::read(path) {
        Ok(bytes) => Ok(serde_json::from_slice(&bytes)?),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(HashMap::new()),
        Err(error) => Err(error),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const HOME: &str = "https://home.example.test:8443";
    const OTHER: &str = "https://other.example.test";

    fn identity(name: &str) -> HomeIdentity {
        HomeIdentity {
            reference: format!("reference-{name}"),
            label: name.to_owned(),
            issuer: Some("Fixture authority".to_owned()),
            expires_at_ms: 1,
        }
    }

    #[test]
    fn keeps_the_old_choice_until_the_new_one_is_saved_and_survives_a_restart() {
        let folder = tempfile::tempdir().unwrap();
        let mut bindings = Bindings::load(Some(folder.path()));
        bindings.stage(HOME, "first", identity("ana"));
        assert_eq!(bindings.find(HOME, None), None);
        assert_eq!(bindings.commit(HOME, "first", |_| false).unwrap(), Commit::Replaced(None));

        bindings.stage(HOME, "second", identity("ben"));
        assert_eq!(bindings.reference(HOME, "first").as_deref(), Some("reference-ana"));
        assert_eq!(bindings.reference(HOME, "second").as_deref(), Some("reference-ben"));
        bindings.cancel(HOME, "second");
        assert_eq!(bindings.reference(HOME, "second"), None);
        assert!(bindings.commit(HOME, "second", |_| false).is_err());

        let mut restarted = Bindings::load(Some(folder.path()));
        assert_eq!(restarted.find(HOME, None).unwrap().identity, identity("ana"));
        restarted.stage(HOME, "third", identity("ben"));
        let Commit::Replaced(Some(previous)) = restarted.commit(HOME, "third", |_| false).unwrap() else {
            panic!("a new identity must replace the saved choice");
        };
        assert_eq!(previous.id, "first");
        assert_eq!(restarted.reference(HOME, "first"), None);

        assert_eq!(restarted.remove(HOME).unwrap().unwrap().id, "third");
        assert_eq!(Bindings::load(Some(folder.path())).find(HOME, None), None);
    }

    #[test]
    fn a_choice_belongs_to_one_exact_address() {
        let folder = tempfile::tempdir().unwrap();
        let mut bindings = Bindings::load(Some(folder.path()));
        bindings.stage(HOME, "attempt", identity("ana"));
        assert_eq!(bindings.reference(OTHER, "attempt"), None);
        bindings.cancel(OTHER, "attempt");
        assert!(bindings.commit(OTHER, "attempt", |_| false).is_err());
        bindings.commit(HOME, "attempt", |_| false).unwrap();
        assert_eq!(bindings.reference(OTHER, "attempt"), None);
        assert_eq!(bindings.remove(OTHER).unwrap(), None);
        assert!(bindings.find(HOME, None).is_some());
    }

    #[test]
    fn recommitting_the_same_identity_consumes_the_trial_without_writing() {
        let folder = tempfile::tempdir().unwrap();
        let mut bindings = Bindings::load(Some(folder.path()));
        bindings.stage(HOME, "first", identity("ana"));
        bindings.commit(HOME, "first", |_| false).unwrap();

        // Turn any filesystem write into a failure.
        fs::remove_file(folder.path().join(FILE_NAME)).unwrap();
        fs::create_dir(folder.path().join(FILE_NAME)).unwrap();
        bindings.stage(HOME, "again", identity("ana"));
        assert_eq!(bindings.commit(HOME, "again", |saved| saved.id == "first").unwrap(), Commit::Unchanged);
        assert_eq!(bindings.find(HOME, None).unwrap().id, "first");
        assert!(bindings.find(HOME, Some("again")).is_none());
    }

    #[test]
    fn the_same_reference_is_saved_again_without_a_matching_live_chain() {
        let folder = tempfile::tempdir().unwrap();
        let mut bindings = Bindings::load(Some(folder.path()));
        bindings.stage(HOME, "first", identity("ana"));
        bindings.commit(HOME, "first", |_| false).unwrap();

        bindings.stage(HOME, "corrected", identity("ana"));
        let Commit::Replaced(Some(previous)) =
            bindings.commit(HOME, "corrected", |_| false).unwrap()
        else {
            panic!("a choice without a matching live chain must be saved");
        };
        assert_eq!(previous.id, "first");
        assert_eq!(bindings.find(HOME, None).unwrap().id, "corrected");
    }

    fn save_two(folder: &Path) -> Bindings {
        let mut bindings = Bindings::load(Some(folder));
        bindings.stage(HOME, "first", identity("ana"));
        bindings.commit(HOME, "first", |_| false).unwrap();
        bindings.stage(OTHER, "second", identity("ben"));
        bindings.commit(OTHER, "second", |_| false).unwrap();
        bindings
    }

    #[test]
    fn a_file_that_could_not_be_read_keeps_its_choices() {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join(FILE_NAME);
        let away = folder.path().join("away");
        save_two(folder.path());
        // A folder in its place cannot be read as a file on any system.
        fs::rename(&path, &away).unwrap();
        fs::create_dir(&path).unwrap();
        let mut restarted = Bindings::load(Some(folder.path()));
        let third = "https://third.example.test";
        restarted.stage(third, "third", identity("cam"));
        assert!(restarted.commit(third, "third", |_| false).is_err());
        assert!(restarted.remove(HOME).is_err());

        fs::remove_dir(&path).unwrap();
        fs::rename(&away, &path).unwrap();
        assert_eq!(restarted.commit(third, "third", |_| false).unwrap(), Commit::Replaced(None));
        assert_eq!(restarted.remove(HOME).unwrap().unwrap().id, "first");
        let reopened = Bindings::load(Some(folder.path()));
        assert!(reopened.find(HOME, None).is_none());
        assert_eq!(reopened.find(OTHER, None).unwrap().id, "second");
        assert_eq!(reopened.find(third, None).unwrap().id, "third");
    }

    #[test]
    fn damaged_content_is_kept_aside_and_a_new_choice_can_be_saved() {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join(FILE_NAME);
        let mut running = save_two(folder.path());
        for damaged in [&b"!"[..], &b"{\"https"[..]] {
            fs::write(&path, damaged).unwrap();
            let mut restarted = Bindings::load(Some(folder.path()));
            restarted.stage(HOME, "again", identity("cam"));
            restarted.commit(HOME, "again", |_| false).unwrap();
            assert_eq!(fs::read(path.with_extension("damaged.json")).unwrap(), damaged);
            assert_eq!(Bindings::load(Some(folder.path())).find(HOME, None).unwrap().id, "again");
        }

        fs::write(&path, b"!").unwrap();
        running.remove(HOME).unwrap();
        assert_eq!(Bindings::load(Some(folder.path())).find(OTHER, None).unwrap().id, "second");
    }

    #[test]
    fn a_failed_save_leaves_the_previous_choice() {
        let folder = tempfile::tempdir().unwrap();
        let mut bindings = Bindings::load(Some(folder.path()));
        bindings.stage(HOME, "first", identity("ana"));
        bindings.commit(HOME, "first", |_| false).unwrap();
        // A folder in the file's place refuses the save on every system.
        fs::remove_file(folder.path().join(FILE_NAME)).unwrap();
        fs::create_dir(folder.path().join(FILE_NAME)).unwrap();
        bindings.stage(HOME, "second", identity("ben"));
        assert!(bindings.commit(HOME, "second", |_| false).is_err());
        assert!(bindings.remove(HOME).is_err());
        assert_eq!(bindings.find(HOME, None).unwrap().id, "first");
        assert!(bindings.find(HOME, Some("second")).is_some());
    }
}
