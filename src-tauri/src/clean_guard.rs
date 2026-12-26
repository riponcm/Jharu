//! Final checks shared by the screens that remove individual paths.
use crate::safety::Facts;
use std::path::{Component, Path, PathBuf};

fn resolved(path: &Path) -> Result<PathBuf, String> {
    if !path.is_absolute() || path.components().any(|c| matches!(c, Component::ParentDir)) {
        return Err("Choose an absolute path without parent traversal.".into());
    }
    for ancestor in path.ancestors() {
        let meta = ancestor.symlink_metadata().map_err(|e| e.to_string())?;
        let linked = meta.file_type().is_symlink();
        #[cfg(windows)]
        let linked = {
            use std::os::windows::fs::MetadataExt;
            linked || meta.file_attributes() & 0x400 != 0
        };
        if linked {
            return Err("Links, junctions and cloud placeholders cannot be removed here.".into());
        }
    }
    let p = path.canonicalize().map_err(|e| e.to_string())?;
    // Windows canonicalize adds a device prefix that the existing rules do not use.
    let text = p.to_string_lossy();
    if text.starts_with(r"\\?\UNC\") || text.starts_with(r"\\") && !text.starts_with(r"\\?\") {
        return Err("Network locations cannot be moved to the local bin.".into());
    }
    Ok(PathBuf::from(text.strip_prefix(r"\\?\").unwrap_or(&text)))
}

fn under(path: &Path, root: &Path) -> bool {
    let key = |p: &Path| crate::spacehistory::path_key(&p.to_string_lossy());
    let (p, r) = (key(path), key(root));
    p == r || p.starts_with(&(r + "/"))
}

fn check_with(path: &Path, home: &Path, facts: &Facts) -> Result<(), String> {
    if under(home, path)
        || crate::deep::excluded(path)
        || crate::deep::classify(path).1
        || crate::protected::in_system_dir(&path.to_string_lossy().to_lowercase())
    {
        return Err("This location is protected.".into());
    }
    #[cfg(windows)]
    if std::env::var("SystemRoot").is_ok_and(|root| under(path, Path::new(&root)))
        || path.components().any(|c| {
            ["$recycle.bin", "system volume information"]
                .contains(&c.as_os_str().to_string_lossy().to_lowercase().as_str())
        })
    {
        return Err("This operating-system location is protected.".into());
    }
    for root in [
        dirs::data_local_dir(),
        dirs::config_dir(),
        dirs::cache_dir(),
    ]
    .into_iter()
    .flatten()
    {
        if under(&root, path) {
            return Err("This shared application-data folder is protected.".into());
        }
    }
    if !facts.running_from(path).is_empty() {
        return Err("A program is running from this location. Close it first.".into());
    }
    for rule in crate::rules::all_rules() {
        for root in rule.paths() {
            if under(path, &root) || under(&root, path) {
                if rule.id == "uv" && facts.uv_symlink_mode {
                    return Err("uv environments may link into this cache. Switch away from symlink mode before clearing it.".into());
                }
                if rule.tools.iter().any(|t| facts.running.contains(*t))
                    || rule
                        .lock
                        .is_some_and(|l| crate::safety::lock_held(&root.join(l)))
                {
                    return Err(format!("{} is in use. Close its tools first.", rule.name));
                }
            }
        }
    }
    if crate::places::in_use(path, home, facts) {
        return Err("An application using this location is running. Close it first.".into());
    }
    if !crate::places::verdict(path, home, &Default::default(), facts).clean_here {
        return Err("Use the dedicated cleanup action for this location.".into());
    }
    Ok(())
}

pub fn check(path: &Path) -> Result<(), String> {
    let path = resolved(path)?;
    let home = resolved(&dirs::home_dir().ok_or("No home directory")?)?;
    check_with(&path, &home, &Facts::gather())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn protects_roots_and_running_programs() {
        let home = dirs::home_dir().unwrap().join("jharu-guard-user");
        let path = home.join("project");
        let mut facts = Facts::default();
        assert!(check_with(&home, &home, &facts).is_err());
        assert!(check_with(home.parent().unwrap(), &home, &facts).is_err());
        assert!(check_with(&path, &home, &facts).is_ok());
        facts.exes.push(path.join("tool"));
        assert!(check_with(&path, &home, &facts).is_err());
        assert!(!under(&home.join("project-other"), &path));
        assert!(resolved(Path::new("relative/path")).is_err());
        assert!(resolved(&home.join("../other")).is_err());
    }

    #[test]
    fn refuses_busy_known_caches_and_application_data_roots() {
        let home = dirs::home_dir().unwrap();
        let rule = crate::rules::all_rules()
            .into_iter()
            .find(|r| r.id == "uv")
            .unwrap();
        let path = rule.paths().into_iter().next().unwrap();
        let facts = Facts {
            uv_symlink_mode: true,
            ..Facts::default()
        };
        assert!(check_with(&path, &home, &facts)
            .unwrap_err()
            .contains("symlink"));
        let rule = crate::rules::all_rules()
            .into_iter()
            .find(|r| r.id == "ollama")
            .unwrap();
        let path = rule.paths().into_iter().next().unwrap();
        let mut facts = Facts::default();
        facts.running.insert("ollama".into());
        assert!(check_with(&path, &home, &facts)
            .unwrap_err()
            .contains("in use"));
        assert!(check_with(&dirs::data_local_dir().unwrap(), &home, &Facts::default()).is_err());
    }
}
