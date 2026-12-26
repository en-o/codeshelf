// 暂存/还原/stash/commit/revert/cherry-pick

use super::{is_system_junk_file, run_git_command, StashEntry};
use crate::error::AppResult;

#[tauri::command]
#[specta::specta]
pub async fn git_add(path: String, files: Vec<String>) -> AppResult<String> {
    if files.is_empty() {
        // Add all changes while keeping macOS Finder metadata out of commits,
        // even when the target project has not configured its own .gitignore.
        run_git_command(
            &path,
            &[
                "add",
                "-A",
                "--",
                ".",
                ":(exclude).DS_Store",
                ":(exclude)**/.DS_Store",
            ],
        )
    } else {
        // Add specific files
        let files_to_add: Vec<String> = files
            .into_iter()
            .filter(|file| !is_system_junk_file(file))
            .collect();
        if files_to_add.is_empty() {
            Ok("没有需要暂存的文件".to_string())
        } else {
            let mut args = vec!["add", "--"];
            args.extend(files_to_add.iter().map(|s| s.as_str()));
            run_git_command(&path, &args)
        }
    }
}

fn has_head_commit(path: &str) -> bool {
    run_git_command(path, &["rev-parse", "--verify", "HEAD"]).is_ok()
}

#[tauri::command]
#[specta::specta]
pub async fn git_unstage(path: String, files: Vec<String>) -> AppResult<String> {
    // 全新仓库（git init 后尚无任何 commit）没有 HEAD，git reset HEAD 会报 ambiguous argument 'HEAD'，
    // 此时应使用 git rm --cached 仅从暂存区移除（不动工作区文件）。
    if !has_head_commit(&path) {
        return if files.is_empty() {
            run_git_command(&path, &["rm", "--cached", "-r", "--", "."])
        } else {
            let mut args = vec!["rm", "--cached", "-r", "--"];
            args.extend(files.iter().map(|s| s.as_str()));
            run_git_command(&path, &args)
        };
    }

    if files.is_empty() {
        run_git_command(&path, &["reset", "HEAD"])
    } else {
        let mut args = vec!["reset", "HEAD", "--"];
        args.extend(files.iter().map(|s| s.as_str()));
        run_git_command(&path, &args)
    }
}

#[tauri::command]
#[specta::specta]
pub async fn git_discard_files(
    path: String,
    files: Vec<String>,
    include_untracked: bool,
) -> AppResult<String> {
    if files.is_empty() {
        return Err(crate::error::AppError::from(
            "请选择要丢弃的文件".to_string(),
        ));
    }

    if include_untracked {
        // `-d` 确保未跟踪目录也能被一并清理
        let mut args = vec!["clean", "-fd", "--"];
        args.extend(files.iter().map(|s| s.as_str()));
        run_git_command(&path, &args)
    } else if !has_head_commit(&path) {
        // 尚无 HEAD 的新仓库没有可 restore 的基线，先从暂存区移出并清理未跟踪文件
        let mut unstage_args = vec!["rm", "--cached", "-r", "--"];
        unstage_args.extend(files.iter().map(|s| s.as_str()));
        run_git_command(&path, &unstage_args)?;
        let mut clean_args = vec!["clean", "-fd", "--"];
        clean_args.extend(files.iter().map(|s| s.as_str()));
        run_git_command(&path, &clean_args)
    } else {
        let mut args = vec!["restore", "--staged", "--worktree", "--"];
        args.extend(files.iter().map(|s| s.as_str()));
        run_git_command(&path, &args)
    }
}

fn validate_stash_ref(stash_ref: &str) -> AppResult<&str> {
    let trimmed = stash_ref.trim();
    let valid = trimmed
        .strip_prefix("stash@{")
        .and_then(|s| s.strip_suffix('}'))
        .map(|num| !num.is_empty() && num.bytes().all(|b| b.is_ascii_digit()))
        .unwrap_or(false);
    if !valid {
        return Err(crate::error::AppError::from(format!(
            "非法的 stash 引用: {}",
            stash_ref
        )));
    }
    Ok(trimmed)
}

#[tauri::command]
#[specta::specta]
pub async fn git_stash_list(path: String) -> AppResult<Vec<StashEntry>> {
    let output = run_git_command(&path, &["stash", "list", "--format=%gd%x1f%gs%x1f%aI"])?;
    let entries = output
        .lines()
        .enumerate()
        .filter_map(|(idx, line)| {
            let parts: Vec<&str> = line.split('\x1f').collect();
            if parts.len() < 3 {
                return None;
            }
            let reference = parts[0].trim().to_string();
            if reference.is_empty() {
                return None;
            }
            Some(StashEntry {
                index: idx as u32,
                reference,
                message: parts[1].trim().to_string(),
                date: parts[2].trim().to_string(),
            })
        })
        .collect();
    Ok(entries)
}

#[tauri::command]
#[specta::specta]
pub async fn git_stash_push(path: String, message: Option<String>) -> AppResult<String> {
    let label = message
        .filter(|m| !m.trim().is_empty())
        .unwrap_or_else(|| "CodeShelf stash".to_string());
    run_git_command(&path, &["stash", "push", "-u", "-m", &label])
}

#[tauri::command]
#[specta::specta]
pub async fn git_stash_pop(path: String, stash_ref: Option<String>) -> AppResult<String> {
    if let Some(r) = stash_ref.as_deref().filter(|s| !s.trim().is_empty()) {
        let valid = validate_stash_ref(r)?;
        run_git_command(&path, &["stash", "pop", valid])
    } else {
        run_git_command(&path, &["stash", "pop"])
    }
}

#[tauri::command]
#[specta::specta]
pub async fn git_stash_apply(path: String, stash_ref: Option<String>) -> AppResult<String> {
    if let Some(r) = stash_ref.as_deref().filter(|s| !s.trim().is_empty()) {
        let valid = validate_stash_ref(r)?;
        run_git_command(&path, &["stash", "apply", valid])
    } else {
        run_git_command(&path, &["stash", "apply"])
    }
}

#[tauri::command]
#[specta::specta]
pub async fn git_stash_drop(path: String, stash_ref: String) -> AppResult<String> {
    let valid = validate_stash_ref(&stash_ref)?;
    run_git_command(&path, &["stash", "drop", valid])
}

#[tauri::command]
#[specta::specta]
pub async fn git_revert_commit(path: String, commit_hash: String) -> AppResult<String> {
    run_git_command(&path, &["revert", "--no-edit", &commit_hash])
}

#[tauri::command]
#[specta::specta]
pub async fn git_cherry_pick(path: String, commit_hash: String) -> AppResult<String> {
    run_git_command(&path, &["cherry-pick", &commit_hash])
}

/// 将当前分支回滚/重置到指定提交（对应 IDEA 的 Reset Current Branch to Here）。
/// `mode` 仅允许 `soft` / `mixed` / `hard`：
/// - `soft`：回退指针，改动保留在暂存区；
/// - `mixed`：回退指针，改动保留在工作区（未暂存）；
/// - `hard`：回退指针并丢弃之后所有提交与本地改动。
#[tauri::command]
#[specta::specta]
pub async fn git_reset_to_commit(
    path: String,
    commit_hash: String,
    mode: String,
) -> AppResult<String> {
    let hash = commit_hash.trim();
    if hash.is_empty() {
        return Err(crate::error::AppError::from("目标提交哈希不能为空".to_string()));
    }
    let flag = match mode.as_str() {
        "soft" => "--soft",
        "mixed" => "--mixed",
        "hard" => "--hard",
        _ => {
            return Err(crate::error::AppError::from(format!(
                "不支持的回滚模式: {}（仅支持 soft / mixed / hard）",
                mode
            )));
        }
    };
    run_git_command(&path, &["reset", flag, hash])
}

#[tauri::command]
#[specta::specta]
pub async fn git_commit(path: String, message: String) -> AppResult<String> {
    if message.trim().is_empty() {
        return Err(crate::error::AppError::from("提交信息不能为空".to_string()));
    }
    run_git_command(&path, &["commit", "-m", &message])
}

#[tauri::command]
#[specta::specta]
pub async fn git_add_and_commit(
    path: String,
    files: Vec<String>,
    message: String,
) -> AppResult<String> {
    if message.trim().is_empty() {
        return Err(crate::error::AppError::from("提交信息不能为空".to_string()));
    }

    // First add files
    git_add(path.clone(), files).await?;

    // Then commit
    git_commit(path, message).await
}
