//! File access for the TypeScript backend running in the webview.
//!
//! Each command mirrors a function in `electron/main/platform/host.ts`, so the
//! backend behaves the same under Node (tests) and under Tauri.

use std::{
    fs, io,
    path::{Path, PathBuf},
    sync::atomic::{AtomicU64, Ordering},
    time::{SystemTime, UNIX_EPOCH},
};

use serde::Serialize;

#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct FileInfo {
    size: u64,
    mtime_ms: f64,
    is_file: bool,
    is_directory: bool,
}

type CommandResult<T> = Result<T, String>;

fn describe(error: io::Error, path: &Path) -> String {
    format!("{error}: {}", path.display())
}

fn ignore_missing<T>(result: io::Result<T>) -> io::Result<Option<T>> {
    match result {
        Ok(value) => Ok(Some(value)),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error),
    }
}

/// Decode like Node's `readFile(path, "utf8")`: invalid sequences become
/// U+FFFD instead of failing, so legacy-encoded subtitles still load.
fn read_text(path: &Path) -> io::Result<String> {
    let bytes = fs::read(path)?;
    Ok(String::from_utf8(bytes)
        .unwrap_or_else(|error| String::from_utf8_lossy(error.as_bytes()).into_owned()))
}

/// Same formula as Node's `Stats.mtimeMs`, so source fingerprints stored in
/// checkpoints written by earlier releases still match.
fn milliseconds_since_epoch(time: SystemTime) -> f64 {
    let duration = time.duration_since(UNIX_EPOCH).unwrap_or_default();
    duration.as_secs() as f64 * 1e3 + f64::from(duration.subsec_nanos()) / 1e6
}

fn file_info(path: &Path) -> io::Result<Option<FileInfo>> {
    let Some(metadata) = ignore_missing(fs::metadata(path))? else {
        return Ok(None);
    };
    Ok(Some(FileInfo {
        size: metadata.len(),
        mtime_ms: milliseconds_since_epoch(metadata.modified()?),
        is_file: metadata.is_file(),
        is_directory: metadata.is_dir(),
    }))
}

fn temporary_sibling(path: &Path) -> io::Result<PathBuf> {
    static COUNTER: AtomicU64 = AtomicU64::new(0);
    let file_name = path
        .file_name()
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "path has no file name"))?;
    let unique = format!(
        "{}.{}.{}.{}.tmp",
        file_name.to_string_lossy(),
        std::process::id(),
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos(),
        COUNTER.fetch_add(1, Ordering::Relaxed),
    );
    Ok(path.with_file_name(unique))
}

fn write_atomic(path: &Path, content: &str) -> io::Result<()> {
    if let Some(parent) = path
        .parent()
        .filter(|parent| !parent.as_os_str().is_empty())
    {
        fs::create_dir_all(parent)?;
    }
    let temporary = temporary_sibling(path)?;
    let result = fs::write(&temporary, content).and_then(|()| fs::rename(&temporary, path));
    if result.is_err() {
        let _ = fs::remove_file(&temporary);
    }
    result
}

#[tauri::command]
pub async fn read_text_file(path: PathBuf) -> CommandResult<String> {
    read_text(&path).map_err(|error| describe(error, &path))
}

#[tauri::command]
pub async fn read_text_file_if_exists(path: PathBuf) -> CommandResult<Option<String>> {
    ignore_missing(read_text(&path)).map_err(|error| describe(error, &path))
}

#[tauri::command]
pub async fn write_text_file_atomic(path: PathBuf, content: String) -> CommandResult<()> {
    write_atomic(&path, &content).map_err(|error| describe(error, &path))
}

#[tauri::command]
pub async fn get_file_info(path: PathBuf) -> CommandResult<Option<FileInfo>> {
    file_info(&path).map_err(|error| describe(error, &path))
}

#[tauri::command]
pub async fn rename_path(from: PathBuf, to: PathBuf) -> CommandResult<()> {
    fs::rename(&from, &to).map_err(|error| describe(error, &from))
}

#[tauri::command]
pub async fn remove_file_if_exists(path: PathBuf) -> CommandResult<()> {
    ignore_missing(fs::remove_file(&path))
        .map(|_| ())
        .map_err(|error| describe(error, &path))
}

#[tauri::command]
pub async fn resolve_real_path(path: PathBuf) -> CommandResult<String> {
    dunce::canonicalize(&path)
        .map(|resolved| resolved.to_string_lossy().into_owned())
        .map_err(|error| describe(error, &path))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn atomic_write_creates_parents_and_leaves_no_temporary_file() {
        let directory = tempfile::tempdir().unwrap();
        let target = directory.path().join("nested dir").join("out.srt");
        write_atomic(&target, "first").unwrap();
        write_atomic(&target, "second").unwrap();
        assert_eq!(fs::read_to_string(&target).unwrap(), "second");
        let names: Vec<_> = fs::read_dir(target.parent().unwrap())
            .unwrap()
            .map(|entry| entry.unwrap().file_name())
            .collect();
        assert_eq!(names, vec![std::ffi::OsString::from("out.srt")]);
    }

    #[test]
    fn missing_files_are_reported_as_absent() {
        let directory = tempfile::tempdir().unwrap();
        let missing = directory.path().join("missing.srt");
        assert_eq!(ignore_missing(read_text(&missing)).unwrap(), None);
        assert_eq!(file_info(&missing).unwrap(), None);
        assert!(ignore_missing(fs::remove_file(&missing)).is_ok());
    }

    #[test]
    fn invalid_utf8_is_replaced_like_node() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("big5.srt");
        fs::write(&path, [b'O', b'K', 0xA4, 0xA4]).unwrap();
        assert_eq!(read_text(&path).unwrap(), "OK\u{FFFD}\u{FFFD}");
    }

    #[test]
    fn modification_time_uses_node_millisecond_formula() {
        let time = UNIX_EPOCH + std::time::Duration::new(1_700_000_000, 500_000_000);
        assert_eq!(milliseconds_since_epoch(time), 1_700_000_000_500.0);
    }
}
