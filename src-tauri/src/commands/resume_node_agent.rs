use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::Mutex;

use once_cell::sync::Lazy;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Manager};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::Command;

use crate::error::{AppError, AppResult};
use crate::storage::schema::{AiProviderConfig, Project};
use crate::storage::get_storage_config;

const RUN_EVENT: &str = "resume-agent-run-event-v3";

// std Mutex（非 tokio）：锁内只有 HashMap 增删，且应用退出的同步路径也要能拿锁杀进程。
static RUN_PIDS: Lazy<Mutex<HashMap<String, u32>>> = Lazy::new(|| Mutex::new(HashMap::new()));

#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "lowercase")]
pub enum NodeJobDirection {
    Backend,
    Frontend,
    Fullstack,
}

#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "lowercase")]
pub enum NodeTone {
    Professional,
    Concise,
}

#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub enum ToolPermissionMode {
    ReadOnly,
    WorkspaceWrite,
    FullAgent,
}

#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct RunResumeDeepAgentRequest {
    pub request_id: String,
    pub project_id: String,
    pub provider: AiProviderConfig,
    pub job_direction: NodeJobDirection,
    pub jd_keywords: Vec<String>,
    pub tone: NodeTone,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub prompt_config: Option<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tool_permission_mode: Option<ToolPermissionMode>,
}

#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct KnowledgeInput {
    pub project_id: String,
    pub project_name: String,
    pub project_path: String,
    pub content: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct GenerateResumeFragmentRequest {
    pub request_id: String,
    pub provider: AiProviderConfig,
    pub job_direction: NodeJobDirection,
    pub jd_keywords: Vec<String>,
    pub tone: NodeTone,
    pub knowledge_docs: Vec<KnowledgeInput>,
    pub fragment: Value,
}

#[tauri::command]
#[specta::specta]
pub async fn run_resume_deep_agent(
    app: AppHandle,
    request: RunResumeDeepAgentRequest,
) -> AppResult<Value> {
    let project = load_project(&request.project_id).await?;
    let data_dir = get_storage_config()?.data_dir.to_string_lossy().to_string();
    let sensitive_rules = crate::commands::settings::load_sensitive_file_patterns()
        .unwrap_or_else(|_| crate::commands::settings::default_sensitive_file_patterns())
        .into_iter()
        .map(|pattern| json!({ "pattern": pattern, "enabled": true }))
        .collect::<Vec<_>>();

    let params = json!({
        "requestId": request.request_id,
        "project": {
            "id": project.id,
            "name": project.name,
            "path": project.path,
            "tags": project.tags,
            "labels": project.labels,
        },
        "provider": request.provider,
        "jobDirection": request.job_direction,
        "jdKeywords": request.jd_keywords,
        "tone": request.tone,
        "dataDir": data_dir,
        "sensitiveRules": sensitive_rules,
        "promptConfig": request.prompt_config,
        "toolPermissionMode": request.tool_permission_mode.unwrap_or(ToolPermissionMode::ReadOnly),
    });
    call_node_rpc_with_events(
        Some(app),
        "run_agent",
        params,
        Some(request.request_id.clone()),
    )
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn generate_resume_fragment(
    app: AppHandle,
    request: GenerateResumeFragmentRequest,
) -> AppResult<Value> {
    let params = json!({
        "requestId": request.request_id,
        "provider": request.provider,
        "jobDirection": request.job_direction,
        "jdKeywords": request.jd_keywords,
        "tone": request.tone,
        "dataDir": data_dir_string()?,
        "knowledgeDocs": request.knowledge_docs,
        "fragment": request.fragment,
    });
    call_node_rpc_with_events(
        Some(app),
        "generate_resume_fragment",
        params,
        Some(request.request_id.clone()),
    )
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn cancel_resume_deep_agent(request_id: String) -> AppResult<()> {
    let pid = RUN_PIDS.lock().ok().and_then(|mut m| m.remove(&request_id));
    if let Some(pid) = pid {
        crate::process_guard::kill_tree_async(pid).await;
    }
    Ok(())
}

/// 应用退出时杀掉所有仍在跑的 agent 子进程。
/// node 是独立进程，不随 Tauri 退出而死；不杀会变成孤儿继续消耗 LLM 配额。
pub fn kill_all_runs_on_exit() {
    let pids: Vec<u32> = match RUN_PIDS.lock() {
        Ok(mut m) => m.drain().map(|(_, pid)| pid).collect(),
        Err(_) => return,
    };
    for pid in pids {
        crate::process_guard::kill_tree(pid);
    }
}

/// 与 `src-node/resume-agent/src/storage/paths.ts` 保持 1:1 一致的路径规则，
/// 让纯本地文件/JSON 读写直接在 Rust 毫秒级完成，避免每次都冷启动 4MB 的 Node.js + LangChain 进程。
fn sanitize_project_id(id: &str) -> String {
    id.chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '_' || c == '-' {
                c
            } else {
                '_'
            }
        })
        .collect()
}

fn resume_agent_root() -> AppResult<PathBuf> {
    Ok(get_storage_config()?.data_dir.join("resume_agent"))
}

fn resume_project_dir(project_id: &str) -> AppResult<PathBuf> {
    Ok(resume_agent_root()?
        .join("projects")
        .join(sanitize_project_id(project_id)))
}

#[tauri::command]
#[specta::specta]
pub async fn get_resume_agent_runs(_app: AppHandle, project_id: String) -> AppResult<Value> {
    let run_file = resume_project_dir(&project_id)?
        .join("runs")
        .join("current")
        .join("run.json");
    tokio::task::spawn_blocking(move || {
        if !run_file.exists() {
            return Ok(json!({}));
        }
        let content = std::fs::read_to_string(&run_file)
            .map_err(|e| AppError::from(format!("读取运行记录失败: {}", e)))?;
        if content.trim().is_empty() {
            return Ok(json!({}));
        }
        let parsed: Value = crate::storage::parse_json_or_backup(&run_file, &content);
        if parsed.is_null() {
            Ok(json!({}))
        } else {
            Ok(json!({ "current": parsed }))
        }
    })
    .await
    .map_err(|e| AppError::from(format!("读取运行记录线程失败: {}", e)))?
}

#[tauri::command]
#[specta::specta]
pub async fn read_resume_agent_artifact(
    _app: AppHandle,
    project_id: String,
    artifact_id: String,
) -> AppResult<Value> {
    let artifacts_dir = resume_project_dir(&project_id)?
        .join("runs")
        .join("current")
        .join("artifacts");
    let file = crate::path_guard::safe_data_path(&artifacts_dir, &artifact_id, "")?;
    tokio::task::spawn_blocking(move || {
        let content = std::fs::read_to_string(&file)
            .map_err(|e| AppError::from(format!("读取产物失败: {}", e)))?;
        Ok(json!({
            "artifactId": artifact_id,
            "content": content,
        }))
    })
    .await
    .map_err(|e| AppError::from(format!("读取产物线程失败: {}", e)))?
}

#[tauri::command]
#[specta::specta]
pub async fn get_resume_agent_prompt_config(app: AppHandle) -> AppResult<Value> {
    // 快路径：prompts.json 已存在且版本匹配时直接由 Rust 毫秒级读取，零 Node 启动；
    // 缺失或旧版本时回退 Node 生成默认提示词（保持 promptStore.ts 为唯一默认值真相源）。
    let prompts_path = resume_agent_root()?.join("prompts.json");
    if let Ok(Some(cached)) = tokio::task::spawn_blocking(move || -> Option<Value> {
        if !prompts_path.exists() {
            return None;
        }
        let content = std::fs::read_to_string(&prompts_path).ok()?;
        if content.trim().is_empty() {
            return None;
        }
        let parsed: Value = crate::storage::parse_json_or_backup(&prompts_path, &content);
        let version = parsed.get("version").and_then(|v| v.as_str()).unwrap_or("");
        let bg = parsed
            .get("backgroundPrompt")
            .and_then(|v| v.as_str())
            .map(|s| s.trim())
            .unwrap_or("");
        let res = parsed
            .get("resumePrompt")
            .and_then(|v| v.as_str())
            .map(|s| s.trim())
            .unwrap_or("");
        if version == "resume-deep-agent-v10" && !bg.is_empty() && !res.is_empty() {
            Some(json!({
                "version": version,
                "backgroundPrompt": bg,
                "resumePrompt": res,
            }))
        } else {
            None
        }
    })
    .await
    {
        return Ok(cached);
    }

    call_node_rpc(
        app,
        "get_prompt_config",
        json!({ "dataDir": data_dir_string()? }),
    )
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn save_resume_agent_prompt_config(app: AppHandle, config: Value) -> AppResult<Value> {
    // 版本和必填项均有效时直接原子落盘，否则交给 Node 补齐默认值
    let version = config.get("version").and_then(|v| v.as_str()).unwrap_or("");
    let bg = config
        .get("backgroundPrompt")
        .and_then(|v| v.as_str())
        .map(|s| s.trim())
        .unwrap_or("");
    let res = config
        .get("resumePrompt")
        .and_then(|v| v.as_str())
        .map(|s| s.trim())
        .unwrap_or("");
    if version == "resume-deep-agent-v10" && !bg.is_empty() && !res.is_empty() {
        let next = json!({
            "version": version,
            "backgroundPrompt": bg,
            "resumePrompt": res,
        });
        let prompts_path = resume_agent_root()?.join("prompts.json");
        let serialized = serde_json::to_string_pretty(&next)
            .map_err(|e| AppError::from(format!("序列化提示词失败: {}", e)))?;
        tokio::task::spawn_blocking(move || {
            if let Some(parent) = prompts_path.parent() {
                std::fs::create_dir_all(parent)
                    .map_err(|e| AppError::from(format!("创建目录失败: {}", e)))?;
            }
            crate::storage::write_atomic(&prompts_path, serialized)
                .map_err(|e| AppError::from(format!("写入提示词失败: {}", e)))
        })
        .await
        .map_err(|e| AppError::from(format!("保存提示词线程失败: {}", e)))??;
        return Ok(next);
    }

    call_node_rpc(
        app,
        "save_prompt_config",
        json!({
            "dataDir": data_dir_string()?,
            "config": config,
        }),
    )
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn reset_resume_agent_prompt_config(app: AppHandle) -> AppResult<Value> {
    call_node_rpc(
        app,
        "reset_prompt_config",
        json!({ "dataDir": data_dir_string()? }),
    )
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn load_resume_agent_background(
    _app: AppHandle,
    project_id: String,
) -> AppResult<Option<String>> {
    let file = resume_project_dir(&project_id)?.join("background.md");
    tokio::task::spawn_blocking(move || match std::fs::read_to_string(&file) {
        Ok(content) => Ok(Some(content)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(AppError::from(format!("读取背景知识失败: {}", e))),
    })
    .await
    .map_err(|e| AppError::from(format!("读取背景知识线程失败: {}", e)))?
}

#[tauri::command]
#[specta::specta]
pub async fn save_resume_agent_background(
    _app: AppHandle,
    project_id: String,
    content: String,
) -> AppResult<()> {
    let file = resume_project_dir(&project_id)?.join("background.md");
    tokio::task::spawn_blocking(move || {
        if let Some(parent) = file.parent() {
            std::fs::create_dir_all(parent)
                .map_err(|e| AppError::from(format!("创建背景知识目录失败: {}", e)))?;
        }
        crate::storage::write_atomic(&file, content)
            .map_err(|e| AppError::from(format!("保存背景知识失败: {}", e)))
    })
    .await
    .map_err(|e| AppError::from(format!("保存背景知识线程失败: {}", e)))?
}

#[tauri::command]
#[specta::specta]
pub async fn list_resume_agent_background(_app: AppHandle) -> AppResult<Value> {
    let projects_root = resume_agent_root()?.join("projects");
    tokio::task::spawn_blocking(move || {
        let mut ids: Vec<String> = Vec::new();
        if let Ok(entries) = std::fs::read_dir(&projects_root) {
            for entry in entries.flatten() {
                let path = entry.path();
                if path.is_dir() && path.join("background.md").is_file() {
                    ids.push(entry.file_name().to_string_lossy().into_owned());
                }
            }
        }
        Ok(Value::Array(ids.into_iter().map(Value::String).collect()))
    })
    .await
    .map_err(|e| AppError::from(format!("列举背景知识线程失败: {}", e)))?
}

#[tauri::command]
#[specta::specta]
pub async fn delete_resume_agent_background(_app: AppHandle, project_id: String) -> AppResult<()> {
    let dir = resume_project_dir(&project_id)?;
    tokio::task::spawn_blocking(move || {
        if dir.exists() {
            std::fs::remove_dir_all(&dir)
                .map_err(|e| AppError::from(format!("删除背景知识失败: {}", e)))?;
        }
        Ok(())
    })
    .await
    .map_err(|e| AppError::from(format!("删除背景知识线程失败: {}", e)))?
}

#[tauri::command]
#[specta::specta]
pub async fn delete_resume_agent_runs(_app: AppHandle, project_id: String) -> AppResult<()> {
    let dir = resume_project_dir(&project_id)?.join("runs");
    tokio::task::spawn_blocking(move || {
        if dir.exists() {
            std::fs::remove_dir_all(&dir)
                .map_err(|e| AppError::from(format!("删除运行记录失败: {}", e)))?;
        }
        Ok(())
    })
    .await
    .map_err(|e| AppError::from(format!("删除运行记录线程失败: {}", e)))?
}

fn data_dir_string() -> AppResult<String> {
    Ok(get_storage_config()?.data_dir.to_string_lossy().to_string())
}

async fn call_node_rpc(app: AppHandle, method: &str, params: Value) -> AppResult<Value> {
    call_node_rpc_with_events(Some(app), method, params, None).await
}

async fn call_node_rpc_with_events(
    app: Option<AppHandle>,
    method: &str,
    params: Value,
    request_id_for_pid: Option<String>,
) -> AppResult<Value> {
    let runtime = node_agent_runtime(app.as_ref())?;
    let mut command = Command::new(&runtime.node_executable);
    command
        .arg(&runtime.entry_script)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        // future 被丢弃（超时/上层取消）时杀掉 node，不留孤儿进程
        .kill_on_drop(true);
    // 独立进程组（Unix）/ 隐藏 node.exe 控制台窗口（Windows）。
    // node agent 自己会拉起 shell、git、网络请求，取消时必须整组回收，
    // 否则它们会继续写文件、烧 LLM 配额。
    crate::process_guard::configure(&mut command);
    let mut child = command
        .spawn()
        .map_err(|e| AppError::from(format!("启动 Node resume agent 失败: {}", e)))?;

    let rpc_id = format!("rpc-{}", chrono::Utc::now().timestamp_micros());
    // 所有 sidecar 进程均登记到 RUN_PIDS（无 request_id 的轻查询用 rpc_id 作为键），
    // 确保应用退出或超时时都能整组回收进程树而不留孤儿进程。
    let pid_key = request_id_for_pid.clone().unwrap_or_else(|| rpc_id.clone());
    let child_pid = child.id();
    if let Some(pid) = child_pid {
        if let Ok(mut pids) = RUN_PIDS.lock() {
            pids.insert(pid_key.clone(), pid);
        }
    }

    let app_for_io = app.clone();
    let rpc_id_for_io = rpc_id.clone();
    let io = async move {
        let mut stdin = child
            .stdin
            .take()
            .ok_or_else(|| AppError::from("Node resume agent stdin 不可用"))?;
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| AppError::from("Node resume agent stdout 不可用"))?;
        let stderr = child.stderr.take();

        let payload = json!({ "id": rpc_id_for_io, "method": method, "params": params });
        stdin
            .write_all(format!("{}\n", payload).as_bytes())
            .await
            .map_err(|e| AppError::from(format!("写入 Node resume agent 请求失败: {}", e)))?;
        drop(stdin);

        // stderr 封顶 64KB，防止异常刷屏日志导致内存无限增长
        const MAX_STDERR_BYTES: usize = 64 * 1024;
        let stderr_task = tokio::spawn(async move {
            let Some(stderr) = stderr else {
                return String::new();
            };
            let mut lines = BufReader::new(stderr).lines();
            let mut out = String::new();
            while let Ok(Some(line)) = lines.next_line().await {
                if out.len() < MAX_STDERR_BYTES {
                    let remain = MAX_STDERR_BYTES - out.len();
                    if line.len() <= remain {
                        out.push_str(&line);
                        out.push('\n');
                    } else {
                        let safe: String = line.chars().take(remain / 2).collect();
                        out.push_str(&safe);
                        out.push_str("\n…[stderr 超过 64KB 已截断]\n");
                    }
                }
            }
            out
        });

        let mut lines = BufReader::new(stdout).lines();
        let mut response: Option<Value> = None;
        while let Some(line) = lines
            .next_line()
            .await
            .map_err(|e| AppError::from(format!("读取 Node resume agent 输出失败: {}", e)))?
        {
            let parsed: Value = match serde_json::from_str(&line) {
                Ok(value) => value,
                Err(_) => continue,
            };
            if parsed.get("type").and_then(|v| v.as_str()) == Some("event") {
                if let Some(app) = app_for_io.as_ref() {
                    let _ = app.emit(RUN_EVENT, parsed);
                }
                continue;
            }
            if parsed.get("id").and_then(|v| v.as_str()) == Some(rpc_id_for_io.as_str()) {
                response = Some(parsed);
                break;
            }
        }

        let status = match tokio::time::timeout(std::time::Duration::from_secs(5), child.wait())
            .await
        {
            Ok(res) => res.map_err(|e| {
                AppError::from(format!("等待 Node resume agent 退出失败: {}", e))
            })?,
            Err(_) => {
                // 收到 RPC 响应后 5 秒仍未退出（例如 HTTP keep-alive 句柄残留），主动回收进程树
                if let Some(pid) = child.id() {
                    crate::process_guard::kill_tree_async(pid).await;
                }
                child.wait().await.map_err(|e| {
                    AppError::from(format!("等待 Node resume agent 退出失败: {}", e))
                })?
            }
        };
        stderr_task.abort();
        let stderr_text = stderr_task.await.unwrap_or_default();
        Ok::<_, AppError>((status, response, stderr_text))
    };

    // 生成类调用（带 request_id，可被 cancel 杀掉）不限时；
    // 轻查询挂 120s 超时，防止 node 卡死导致命令永不返回。
    let result = if request_id_for_pid.is_some() {
        io.await
    } else {
        match tokio::time::timeout(std::time::Duration::from_secs(120), io).await {
            Ok(r) => r,
            Err(_) => {
                if let Some(pid) = child_pid {
                    crate::process_guard::kill_tree_async(pid).await;
                }
                Err(AppError::from("Node resume agent 超时（120 秒），已终止"))
            }
        }
    };

    if let Ok(mut pids) = RUN_PIDS.lock() {
        pids.remove(&pid_key);
    }

    let (status, response, stderr_text) = result?;
    let Some(response) = response else {
        return Err(AppError::from(format!(
            "Node resume agent 无响应, status={}, stderr={}",
            status, stderr_text
        )));
    };
    if response.get("ok").and_then(|v| v.as_bool()) == Some(true) {
        Ok(response.get("result").cloned().unwrap_or(Value::Null))
    } else {
        Err(AppError::from(
            response
                .get("error")
                .and_then(|v| v.as_str())
                .unwrap_or("Node resume agent 调用失败")
                .to_string(),
        ))
    }
}

#[derive(Debug, Clone)]
struct NodeAgentRuntime {
    node_executable: PathBuf,
    entry_script: PathBuf,
}

/// Windows 上 canonicalize 过的路径带 `\\?\` verbatim 前缀（Tauri 的 resource_dir()
/// 基于 canonicalize 后的 exe 路径派生，打包安装后必然带该前缀）。Node 的入口模块
/// 解析器（resolveMainPath -> realpathSync）不支持 verbatim 路径，会报
/// `EISDIR: illegal operation on a directory, lstat '盘符:'` 并以 exit code 1 退出。
/// 传给子进程前必须剥掉该前缀。
fn simplify_verbatim_path(path: PathBuf) -> PathBuf {
    #[cfg(target_os = "windows")]
    {
        let text = path.as_os_str().to_string_lossy();
        if let Some(rest) = text.strip_prefix(r"\\?\UNC\") {
            return PathBuf::from(format!(r"\\{}", rest));
        }
        if let Some(rest) = text.strip_prefix(r"\\?\") {
            return PathBuf::from(rest.to_string());
        }
    }
    path
}

fn make_node_runtime(node_executable: PathBuf, entry_script: PathBuf) -> NodeAgentRuntime {
    NodeAgentRuntime {
        node_executable: simplify_verbatim_path(node_executable),
        entry_script: simplify_verbatim_path(entry_script),
    }
}

fn node_agent_runtime(app: Option<&AppHandle>) -> AppResult<NodeAgentRuntime> {
    // 子进程会收到 AI 供应商凭据。正式版只从安装资源和可执行文件所在目录选取程序。
    let dev_cwd = crate::profile::IS_DEV
        .then(std::env::current_dir)
        .transpose()
        .map_err(|e| AppError::from(format!("获取开发工作目录失败: {e}")))?;

    let mut roots: Vec<PathBuf> = Vec::new();
    if let Some(dir) = app.and_then(|handle| handle.path().resource_dir().ok()) {
        roots.push(dir);
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(parent) = exe.parent() {
            roots.push(parent.to_path_buf());
            roots.push(parent.join("resources"));
            // exe 名去掉后缀作为可能的资源子目录名（通用兜底）
            if let Some(stem) = exe.file_stem() {
                roots.push(parent.join(stem));
            }
        }
    }
    find_node_runtime(dev_cwd.as_deref(), &roots)
}

fn sidecar_at(base: &Path, attempted: &mut Vec<String>) -> Option<NodeAgentRuntime> {
    let node = base
        .join("sidecars/node/node")
        .with_extension(std::env::consts::EXE_EXTENSION);
    let entry = base.join("sidecars/resume-agent/main.cjs");
    if node.is_file() && entry.is_file() {
        return Some(make_node_runtime(node, entry));
    }
    attempted.push(format!(
        "node={} | entry={}",
        node.display(),
        entry.display()
    ));
    None
}

fn find_node_runtime(dev_cwd: Option<&Path>, roots: &[PathBuf]) -> AppResult<NodeAgentRuntime> {
    let mut attempted = Vec::new();
    if let Some(cwd) = dev_cwd {
        for dir in cwd.ancestors().take(2) {
            if let Some(runtime) = sidecar_at(&dir.join("src-tauri/resources"), &mut attempted) {
                return Ok(runtime);
            }
        }
        for dir in cwd.ancestors().take(2) {
            let entry = dir.join("src-node/resume-agent/dist/main.js");
            if entry.is_file() {
                return Ok(make_node_runtime(PathBuf::from("node"), entry));
            }
            attempted.push(format!("开发: entry={}", entry.display()));
        }
    }

    // Windows 便携版的 sidecars 紧邻 exe，旧 NSIS 安装可能多一层产品名。
    for root in roots.iter().filter(|path| path.is_absolute()) {
        for base in [root, &root.join(crate::profile::APP_NAME)] {
            if let Some(runtime) = sidecar_at(base, &mut attempted) {
                return Ok(runtime);
            }
        }
    }
    if attempted.is_empty() {
        return Err("未找到内置 Node resume agent 资源目录".into());
    }

    Err(AppError::from(format!(
        "未找到内置 Node resume agent，请重新执行应用打包构建。已尝试以下路径: {}",
        attempted.join("; ")
    )))
}

async fn load_project(project_id: &str) -> AppResult<Project> {
    crate::commands::project::get_projects()
        .await?
        .into_iter()
        .find(|project| project.id == project_id)
        .ok_or_else(|| AppError::from(format!("项目不存在: {}", project_id)))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn mock_sidecar(base: &Path) -> PathBuf {
        let node = base.join(if cfg!(windows) {
            "sidecars/node/node.exe"
        } else {
            "sidecars/node/node"
        });
        let entry = base.join("sidecars/resume-agent/main.cjs");
        for path in [&node, &entry] {
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, b"stub").unwrap();
        }
        node
    }

    #[test]
    fn release_ignores_development_files_even_if_packaged_runtime_is_missing() {
        let dir = crate::storage::unique_test_dir("codeshelf-agent");
        let cwd = dir.join("src-tauri");
        let local_node = mock_sidecar(&cwd.join("resources"));
        let script = dir.join("src-node/resume-agent/dist/main.js");
        fs::create_dir_all(script.parent().unwrap()).unwrap();
        fs::write(&script, b"stub").unwrap();

        // 模拟安装目录与源码目录重合。正式版缺少资源时不能回退到开发脚本或系统 Node。
        let roots = std::slice::from_ref(&dir);
        assert!(find_node_runtime(None, roots).is_err());
        let portable_node = mock_sidecar(&dir);
        let release = find_node_runtime(None, roots).unwrap();
        assert_eq!(release.node_executable, portable_node);
        assert_eq!(
            release.entry_script,
            dir.join("sidecars/resume-agent/main.cjs")
        );

        let dev = find_node_runtime(Some(&cwd), roots).unwrap();
        assert_eq!(dev.node_executable, local_node);
        fs::remove_file(local_node).unwrap();
        let dev = find_node_runtime(Some(&cwd), roots).unwrap();
        assert_eq!(dev.node_executable, Path::new("node"));
        assert_eq!(dev.entry_script, script);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn packaged_runtime_uses_a_complete_pair_in_the_same_directory() {
        let dir = crate::storage::unique_test_dir("codeshelf-agent-nsis");
        let missing_node = mock_sidecar(&dir);
        fs::remove_file(missing_node).unwrap();
        let nested = dir.join(crate::profile::APP_NAME);
        let node = mock_sidecar(&nested);
        let runtime = find_node_runtime(None, std::slice::from_ref(&dir)).unwrap();
        assert_eq!(runtime.node_executable, node);
        assert_eq!(
            runtime.entry_script,
            nested.join("sidecars/resume-agent/main.cjs")
        );
        fs::remove_dir_all(dir).unwrap();
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn simplify_verbatim_path_strips_prefix() {
        assert_eq!(
            simplify_verbatim_path(PathBuf::from(
                r"\\?\F:\apps\CodeShelf\sidecars\resume-agent\main.cjs"
            )),
            PathBuf::from(r"F:\apps\CodeShelf\sidecars\resume-agent\main.cjs")
        );
        assert_eq!(
            simplify_verbatim_path(PathBuf::from(r"\\?\UNC\server\share\main.cjs")),
            PathBuf::from(r"\\server\share\main.cjs")
        );
        assert_eq!(
            simplify_verbatim_path(PathBuf::from(r"F:\apps\main.cjs")),
            PathBuf::from(r"F:\apps\main.cjs")
        );
    }
}
