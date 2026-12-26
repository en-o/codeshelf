// Resume persistence commands.
//
// Background knowledge & fragment generation live in the Node resume-agent sidecar;
// pure filesystem read/write for knowledge & runs lives in `resume_node_agent.rs`.

use std::fs;

use crate::error::{AppError, AppResult};
use crate::storage::get_storage_config;

#[tauri::command]
#[specta::specta]
pub async fn get_resumes() -> AppResult<serde_json::Value> {
    let config = get_storage_config()?;
    let path = config.resumes_file();

    if !path.exists() {
        return Ok(serde_json::json!([]));
    }

    let content = fs::read_to_string(&path)
        .map_err(|e| AppError::from(format!("读取简历数据失败: {}", e)))?;

    if content.trim().is_empty() {
        return Ok(serde_json::json!([]));
    }

    // 不能 `unwrap_or(json!([]))`：解析失败静默回空数组，下一次 save_resumes
    // 就把空数组写回去，用户的简历数据永久没了。
    // parse_json_or_backup 会先把损坏文件改名成 `<原名>.corrupt-<时间戳>` 再回默认值。
    let data: serde_json::Value = crate::storage::parse_json_or_backup(&path, &content);
    // Value::default() 是 Null，对调用方来说不是合法的"空列表"，这里归一化一下
    Ok(if data.is_array() {
        data
    } else {
        serde_json::json!([])
    })
}

#[tauri::command]
#[specta::specta]
pub async fn save_resumes(data: serde_json::Value) -> AppResult<()> {
    let config = get_storage_config()?;
    config.ensure_dirs()?;

    let content = serde_json::to_string_pretty(&data)
        .map_err(|e| AppError::from(format!("序列化简历数据失败: {}", e)))?;

    crate::storage::write_atomic(config.resumes_file(), content)
        .map_err(|e| AppError::from(format!("保存简历数据失败: {}", e)))?;
    Ok(())
}
