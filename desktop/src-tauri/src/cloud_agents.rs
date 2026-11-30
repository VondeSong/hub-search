use serde::Deserialize;
use serde_json::Value;
use tauri::AppHandle;

mod materials;
mod personal;

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "camelCase")]
pub(crate) enum Action {
    Personal {
        request: Value,
    },
    Materials {
        kind: String,
        query: String,
        offset: u32,
    },
    Material {
        selection: Value,
    },
    PrepareMaterials {
        selections: Vec<Value>,
        #[serde(default)]
        mode: Option<String>,
        #[serde(default, rename = "expectedSha256")]
        expected_sha256: Option<Vec<String>>,
    },
    RecallMaterials {
        query: String,
        #[serde(default)]
        limit: Option<u32>,
        #[serde(default, rename = "maxBytes")]
        max_bytes: Option<u32>,
        #[serde(default, rename = "spaceIds")]
        space_ids: Option<Vec<String>>,
    },
    SkillVersions,
    PrepareSkill {
        version: String,
        paths: Vec<String>,
    },
}

fn id(value: &str) -> Result<&str, String> {
    if value.len() == 36
        && value.bytes().enumerate().all(|(index, byte)| {
            if matches!(index, 8 | 13 | 18 | 23) {
                byte == b'-'
            } else {
                byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte)
            }
        })
    {
        Ok(value)
    } else {
        Err("会话或消息编号无效。".into())
    }
}

#[tauri::command]
pub(crate) async fn cloud_agents(app: AppHandle, action: Action) -> Result<Value, String> {
    match action {
        Action::Personal { request } => personal::run(&app, request).await,
        Action::Materials {
            kind,
            query,
            offset,
        } => materials::list(&crate::active_data_root(&app)?, &kind, &query, offset),
        Action::Material { selection } => {
            materials::prepare(&crate::active_data_root(&app)?, selection)
        }
        Action::PrepareMaterials {
            selections,
            mode,
            expected_sha256,
        } => materials::prepare_bundle(
            &crate::active_data_root(&app)?,
            selections,
            mode,
            expected_sha256,
        ),
        Action::RecallMaterials {
            query,
            limit,
            max_bytes,
            space_ids,
        } => materials::recall(
            &crate::active_data_root(&app)?,
            &query,
            limit,
            max_bytes,
            space_ids,
        ),
        Action::SkillVersions => {
            crate::agent_work::skills::cloud_skill_versions(&crate::active_data_root(&app)?)
        }
        Action::PrepareSkill { version, paths } => crate::agent_work::skills::cloud_skill_payload(
            &crate::active_data_root(&app)?,
            &version,
            &paths,
        ),
    }
}

pub(crate) fn clear_retired_vps(app: &AppHandle, root: &std::path::Path) -> Result<(), String> {
    let cache = clear_retired_cache(root);
    let credential = clear_retired_credential(app, root);
    match (cache, credential) {
        (Err(cache), Err(credential)) => Err(format!("缓存：{cache}；凭据：{credential}")),
        (Err(error), _) | (_, Err(error)) => Err(error),
        _ => Ok(()),
    }
}

fn clear_retired_credential(app: &AppHandle, _root: &std::path::Path) -> Result<(), String> {
    const CREDENTIAL: &str = "hub-cloud-agents-v1";
    #[cfg(mobile)]
    {
        let _ = app;
        let directory = _root.join("mobile-secrets-v1");
        crate::craft_backup::reject_links(&directory)?;
        crate::mobile_secrets::delete(&directory, CREDENTIAL)
    }
    #[cfg(not(mobile))]
    {
        if crate::isolated_runtime::enabled() {
            crate::stored_secret_delete(app, CREDENTIAL);
            return Ok(());
        }
        match crate::credential_entry(CREDENTIAL)?.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(error) => Err(error.to_string()),
        }
    }
}

fn clear_retired_cache(root: &std::path::Path) -> Result<(), String> {
    let cache = root.join("cloud-agents-cache");
    crate::craft_backup::reject_links(&cache)?;
    match std::fs::remove_dir_all(cache) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(error.to_string()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn retirement_removes_only_the_vps_cache_and_can_run_twice() {
        let root =
            std::env::temp_dir().join(format!("hub-retirement-{:032x}", rand::random::<u128>()));
        let cache = root.join("cloud-agents-cache").join("old-binding");
        std::fs::create_dir_all(&cache).unwrap();
        std::fs::write(cache.join("thread.json"), b"{}").unwrap();
        let personal = root.join("personal-model-credentials");
        std::fs::create_dir(&personal).unwrap();
        let personal_file = personal.join("entry");
        std::fs::write(&personal_file, b"preserved").unwrap();

        clear_retired_cache(&root).unwrap();
        clear_retired_cache(&root).unwrap();
        assert!(!root.join("cloud-agents-cache").exists());
        assert_eq!(std::fs::read(personal_file).unwrap(), b"preserved");
        std::fs::remove_dir_all(root).unwrap();
    }
}
