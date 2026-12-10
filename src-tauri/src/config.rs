//! Persistent runtime settings (`~/.reckod/config.json`).

use crate::paths;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Settings {
    pub cpus: u32,
    pub memory_gib: u32,
    pub disk_gib: u32,
    /// Mount the home directory writable inside the VM so bind mounts work.
    pub mount_home_writable: bool,
    pub start_on_launch: bool,
    /// Compose files the user opened manually.
    pub compose_files: Vec<String>,
    /// BuildKit's cache is pruned (oldest first) down to this size; 0 = no limit.
    pub build_cache_gib: u32,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            cpus: 2,
            memory_gib: 2,
            disk_gib: 60,
            mount_home_writable: true,
            start_on_launch: false,
            compose_files: vec![],
            build_cache_gib: 20,
        }
    }
}

impl Settings {
    pub fn load() -> Self {
        std::fs::read(paths::config_file())
            .ok()
            .and_then(|b| serde_json::from_slice(&b).ok())
            .unwrap_or_default()
    }

    pub fn save(&self) -> Result<(), String> {
        std::fs::create_dir_all(paths::root()).map_err(|e| e.to_string())?;
        let json = serde_json::to_vec_pretty(self).map_err(|e| e.to_string())?;
        std::fs::write(paths::config_file(), json).map_err(|e| e.to_string())
    }

    pub fn validate(&self) -> Result<(), String> {
        if !(1..=64).contains(&self.cpus) {
            return Err("CPUs must be between 1 and 64".into());
        }
        if !(1..=256).contains(&self.memory_gib) {
            return Err("Memory must be between 1 and 256 GiB".into());
        }
        if !(10..=2048).contains(&self.disk_gib) {
            return Err("Disk must be between 10 and 2048 GiB".into());
        }
        if self.build_cache_gib > self.disk_gib {
            return Err("The build cache limit cannot be larger than the disk".into());
        }
        Ok(())
    }
}
