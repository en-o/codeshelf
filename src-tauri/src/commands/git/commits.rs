// 提交历史、详情、文件变更、搜索

use super::{run_git_command, run_git_command_async, CommitFileChange, CommitInfo};
use crate::error::AppResult;

/// 解析分支/标签引用
fn parse_refs(refs_str: &str) -> Option<Vec<String>> {
    let refs_str = refs_str.trim();
    if refs_str.is_empty() {
        return None;
    }

    let refs: Vec<String> = refs_str
        .split(',')
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .collect();

    if refs.is_empty() {
        None
    } else {
        Some(refs)
    }
}

/// 解析父提交哈希
fn parse_parent_hashes(hashes_str: &str) -> Option<Vec<String>> {
    let hashes_str = hashes_str.trim();
    if hashes_str.is_empty() {
        return None;
    }

    let hashes: Vec<String> = hashes_str
        .split_whitespace()
        .map(|s| s.to_string())
        .filter(|s| !s.is_empty())
        .collect();

    if hashes.is_empty() {
        None
    } else {
        Some(hashes)
    }
}

/// 解析 `--numstat` 输出块为 `(files_changed, insertions, deletions)`。
/// 按 `\t` 分割，避免路径含空格时切错列；二进制文件的 `-` 计为 0 行但计入文件数。
fn parse_numstat_block(output: &str) -> Option<(u32, u32, u32)> {
    let mut files_changed = 0u32;
    let mut insertions = 0u32;
    let mut deletions = 0u32;

    for line in output.lines() {
        let line = line.trim();
        if line.is_empty() {
            continue;
        }
        let parts: Vec<&str> = line.split('\t').collect();
        if parts.len() >= 3 {
            files_changed += 1;
            if let Ok(add) = parts[0].parse::<u32>() {
                insertions += add;
            }
            if let Ok(del) = parts[1].parse::<u32>() {
                deletions += del;
            }
        }
    }

    if files_changed == 0 {
        None
    } else {
        Some((files_changed, insertions, deletions))
    }
}

/// 获取单个提交的统计信息（供 `get_commit_detail` 单条查询使用）
fn get_commit_stats_sync(path: &str, commit_hash: &str) -> Option<(u32, u32, u32)> {
    let args = vec!["show", "--numstat", "--format=", commit_hash];
    let output = run_git_command(path, &args).ok()?;
    parse_numstat_block(&output)
}

/// 解析单次 `git log --numstat --format=%x1e...%x1f` 输出，彻底消除 N+1 子进程拉起。
fn parse_log_records(output: &str, with_numstat: bool) -> Vec<CommitInfo> {
    output
        .split('\x1e')
        .filter(|s| !s.trim().is_empty())
        .filter_map(|record| {
            let parts: Vec<&str> = record.split('\x1f').collect();
            if parts.len() >= 9 {
                let stats = if with_numstat {
                    parts.get(9).and_then(|block| parse_numstat_block(block))
                } else {
                    None
                };

                Some(CommitInfo {
                    hash: parts[0].trim().to_string(),
                    short_hash: parts[1].trim().to_string(),
                    message: parts[2].trim().to_string(),
                    author: parts[3].trim().to_string(),
                    email: parts[4].trim().to_string(),
                    date: parts[5].trim().to_string(),
                    body: {
                        let body = parts[6].trim();
                        if body.is_empty() {
                            None
                        } else {
                            Some(body.to_string())
                        }
                    },
                    refs: parse_refs(parts[7]),
                    parent_hashes: parse_parent_hashes(parts[8]),
                    files_changed: stats.map(|s| s.0),
                    insertions: stats.map(|s| s.1),
                    deletions: stats.map(|s| s.2),
                })
            } else {
                None
            }
        })
        .collect()
}

#[tauri::command]
#[specta::specta]
pub async fn get_commit_history(
    path: String,
    limit: Option<u32>,
    ref_name: Option<String>,
) -> AppResult<Vec<CommitInfo>> {
    let limit_str = limit.unwrap_or(50).to_string();

    // 使用 %x1f (Unit Separator) 作为字段分隔符，%x1e (Record Separator) 作为提交分隔符，
    // 末尾追加一个 %x1f 将 9 个元信息字段与紧随其后的 `--numstat` 行 cleanly 隔开。
    // 单条 `git log --numstat` 一次拿到全部提交和变更统计，替代原来的 1 + N 次子进程调用。
    let format = [
        "%H",  // hash - 完整哈希
        "%h",  // short_hash - 短哈希
        "%s",  // message - 提交标题
        "%an", // author - 作者名
        "%ae", // email - 作者邮箱
        "%aI", // date - ISO 8601 格式日期
        "%b",  // body - 完整提交信息体
        "%D",  // refs - 分支/标签引用
        "%P",  // parent_hashes - 父提交哈希
    ]
    .join("%x1f");

    let mut args = vec![
        "log".to_string(),
        format!("-{}", limit_str),
        "--numstat".to_string(),
        format!("--format=%x1e{}%x1f", format),
    ];

    // 如果指定了 ref_name（如 origin/main），则获取该引用的提交历史
    if let Some(ref_name) = ref_name {
        args.push(ref_name);
    }

    let output = run_git_command_async(path, args).await?;
    Ok(parse_log_records(&output, true))
}

/// 获取单个提交的详细信息（用于按需加载）
#[tauri::command]
#[specta::specta]
pub async fn get_commit_detail(path: String, commit_hash: String) -> AppResult<CommitInfo> {
    let format = ["%H", "%h", "%s", "%an", "%ae", "%aI", "%b", "%D", "%P"].join("%x1f");

    let args = vec!["show", "--format", &format, "-s", &commit_hash];
    let output = run_git_command(&path, &args)?;

    let parts: Vec<&str> = output.trim().split('\x1f').collect();
    if parts.len() < 9 {
        return Err(crate::error::AppError::from(
            "Invalid commit format".to_string(),
        ));
    }

    let stats = get_commit_stats_sync(&path, &commit_hash);

    Ok(CommitInfo {
        hash: parts[0].trim().to_string(),
        short_hash: parts[1].trim().to_string(),
        message: parts[2].trim().to_string(),
        author: parts[3].trim().to_string(),
        email: parts[4].trim().to_string(),
        date: parts[5].trim().to_string(),
        body: {
            let body = parts[6].trim();
            if body.is_empty() {
                None
            } else {
                Some(body.to_string())
            }
        },
        refs: parse_refs(parts[7]),
        parent_hashes: parse_parent_hashes(parts[8]),
        files_changed: stats.map(|s| s.0),
        insertions: stats.map(|s| s.1),
        deletions: stats.map(|s| s.2),
    })
}

/// 获取提交的文件变更列表
#[tauri::command]
#[specta::specta]
pub async fn get_commit_files(
    path: String,
    commit_hash: String,
) -> AppResult<Vec<CommitFileChange>> {
    let args = vec!["show", "--numstat", "--format=", commit_hash.as_str()];

    let output = run_git_command(&path, &args)?;

    let files: Vec<CommitFileChange> = output
        .lines()
        .filter_map(|line| {
            let line = line.trim();
            if line.is_empty() {
                return None;
            }

            let parts: Vec<&str> = line.split('\t').collect();
            if parts.len() >= 3 {
                Some(CommitFileChange {
                    insertions: parts[0].parse().unwrap_or(0),
                    deletions: parts[1].parse().unwrap_or(0),
                    filename: parts[2..].join("\t"),
                })
            } else {
                None
            }
        })
        .collect();

    Ok(files)
}

/// 搜索提交历史
#[tauri::command]
#[specta::specta]
pub async fn search_commits(
    path: String,
    query: String,
    search_type: Option<String>,
    limit: Option<u32>,
) -> AppResult<Vec<CommitInfo>> {
    let limit_str = limit.unwrap_or(50).to_string();
    let format = ["%H", "%h", "%s", "%an", "%ae", "%aI", "%b", "%D", "%P"].join("%x1f");

    let mut args = vec![
        "log".to_string(),
        format!("-{}", limit_str),
        format!("--format=%x1e{}", format),
    ];

    // 根据搜索类型添加参数
    match search_type.as_deref() {
        Some("author") => {
            args.push(format!("--author={}", query));
        }
        Some("message") => {
            args.push(format!("--grep={}", query));
        }
        Some("hash") => {
            // 直接查找特定提交
            return get_commit_detail(path, query).await.map(|c| vec![c]);
        }
        _ => {
            // 默认搜索提交信息
            args.push(format!("--grep={}", query));
        }
    }

    let output = run_git_command_async(path, args).await?;
    Ok(parse_log_records(&output, false))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_log_records_extracts_numstat_and_multiline_body() {
        let sample = concat!(
            "\x1e",
            "aaaa1111\x1faaaa111\x1ffeat: init\x1fAlice\x1fa@b.c\x1f2026-01-01T00:00:00Z\x1fline1\nline2\x1fHEAD -> main\x1f0000\x1f\n",
            "12\t3\tsrc/my file.ts\n",
            "-\t-\tassets/logo.png\n",
            "\x1e",
            "bbbb2222\x1fbbbb222\x1fMerge branch 'dev'\x1fBob\x1fb@b.c\x1f2026-01-02T00:00:00Z\x1f\x1f\x1faaaa1111 cccc3333\x1f\n",
        );

        let commits = parse_log_records(sample, true);
        assert_eq!(commits.len(), 2);

        assert_eq!(commits[0].hash, "aaaa1111");
        assert_eq!(commits[0].body.as_deref(), Some("line1\nline2"));
        assert_eq!(commits[0].files_changed, Some(2));
        assert_eq!(commits[0].insertions, Some(12));
        assert_eq!(commits[0].deletions, Some(3));

        assert_eq!(commits[1].hash, "bbbb2222");
        assert_eq!(commits[1].files_changed, None);
        assert_eq!(
            commits[1].parent_hashes,
            Some(vec!["aaaa1111".to_string(), "cccc3333".to_string()])
        );
    }
}
