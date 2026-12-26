// 分支命令：get_branches / checkout_branch / create_branch

use super::{run_git_command, run_git_command_async, BranchInfo};
use crate::error::AppResult;

/// 解析 `git for-each-ref` 输出，避免 `git branch -a -vv` 受 commit subject 中 `[tag]` 干扰，
/// 同时过滤 `refs/remotes/<remote>/HEAD` 符号引用。
fn parse_for_each_ref_branches(output: &str) -> Vec<BranchInfo> {
    output
        .lines()
        .filter_map(|line| {
            let parts: Vec<&str> = line.split('\x1f').collect();
            if parts.len() < 5 {
                return None;
            }
            let head = parts[0].trim();
            let refname = parts[1].trim();
            let short = parts[2].trim();
            let upstream = parts[3].trim();
            let symref = parts[4].trim();

            if short.is_empty() {
                return None;
            }

            let is_remote = refname.starts_with("refs/remotes/");
            // 过滤 origin/HEAD -> origin/main 等符号引用，点击这类伪分支必然失败
            if is_remote && (!symref.is_empty() || short.ends_with("/HEAD")) {
                return None;
            }

            Some(BranchInfo {
                name: short.to_string(),
                is_current: head == "*",
                is_remote,
                upstream: if upstream.is_empty() {
                    None
                } else {
                    Some(upstream.to_string())
                },
            })
        })
        .collect()
}

#[tauri::command]
#[specta::specta]
pub async fn get_branches(path: String) -> AppResult<Vec<BranchInfo>> {
    let output = run_git_command(
        &path,
        &[
            "for-each-ref",
            "--format=%(HEAD)%x1f%(refname)%x1f%(refname:short)%x1f%(upstream:short)%x1f%(symref)",
            "refs/heads",
            "refs/remotes",
        ],
    )?;

    Ok(parse_for_each_ref_branches(&output))
}

fn ref_exists(path: &str, full_ref: &str) -> bool {
    run_git_command(path, &["show-ref", "--verify", "--quiet", full_ref]).is_ok()
}

#[tauri::command]
#[specta::specta]
pub async fn checkout_branch(path: String, branch: String) -> AppResult<String> {
    let branch = branch.trim();
    if branch.is_empty() {
        return Err(crate::error::AppError::from("分支名不能为空".to_string()));
    }

    let local_ref = format!("refs/heads/{}", branch);
    let remote_ref = format!("refs/remotes/{}", branch);

    // 若传入的是远程分支（如 origin/feat-x）且本地没有同名分支，
    // 自动创建并跟踪本地分支，避免直接 `git checkout origin/feat-x` 掉进 detached HEAD。
    if !ref_exists(&path, &local_ref) && ref_exists(&path, &remote_ref) {
        if let Some((_, local_name)) = branch.split_once('/') {
            let target_local_ref = format!("refs/heads/{}", local_name);
            if ref_exists(&path, &target_local_ref) {
                return run_git_command(&path, &["checkout", local_name]);
            }
            return run_git_command(&path, &["checkout", "-b", local_name, "--track", branch]);
        }
    }

    run_git_command(&path, &["checkout", branch])
}

#[tauri::command]
#[specta::specta]
pub async fn create_branch(path: String, branch: String, checkout: bool) -> AppResult<String> {
    if checkout {
        // Create and checkout the new branch
        run_git_command(&path, &["checkout", "-b", &branch])
    } else {
        // Just create the branch without checking out
        run_git_command(&path, &["branch", &branch])
    }
}

#[tauri::command]
#[specta::specta]
pub async fn delete_branch(path: String, branch: String, force: bool) -> AppResult<String> {
    let branch = branch.trim();
    if branch.is_empty() {
        return Err(crate::error::AppError::from("分支名不能为空".to_string()));
    }
    let flag = if force { "-D" } else { "-d" };
    run_git_command(&path, &["branch", flag, branch])
}

#[tauri::command]
#[specta::specta]
pub async fn merge_branch(path: String, branch: String) -> AppResult<String> {
    let branch = branch.trim().to_string();
    if branch.is_empty() {
        return Err(crate::error::AppError::from("要合并的分支名不能为空".to_string()));
    }
    run_git_command_async(path, vec!["merge".to_string(), "--no-edit".to_string(), branch]).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_branches_skips_remote_head_symref_and_keeps_upstream() {
        let raw = concat!(
            "*\x1frefs/heads/main\x1fmain\x1forigin/main\x1f\n",
            " \x1frefs/heads/feat/a\x1ffeat/a\x1f\x1f\n",
            " \x1frefs/remotes/origin/HEAD\x1forigin/HEAD\x1f\x1frefs/remotes/origin/main\n",
            " \x1frefs/remotes/origin/main\x1forigin/main\x1f\x1f\n",
            " \x1frefs/remotes/origin/release/0.1\x1forigin/release/0.1\x1f\x1f\n",
        );

        let list = parse_for_each_ref_branches(raw);
        assert_eq!(list.len(), 4);
        assert!(list[0].is_current);
        assert_eq!(list[0].upstream.as_deref(), Some("origin/main"));
        assert!(!list.iter().any(|b| b.name.ends_with("/HEAD")));
        assert_eq!(list[3].name, "origin/release/0.1");
        assert!(list[3].is_remote);
    }
}
