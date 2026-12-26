#!/usr/bin/env python3
"""
Antigravity PreToolUse hook: 阻止 Agent 读取、修改或通过终端访问敏感文件。

如需屏蔽项目自定义的敏感目录或文件，直接添加到下方的 EXTRA_BLOCKED_PATTERNS 中即可。
"""

import fnmatch
import json
import os
import re
import sys

# ==============================================================================
# 可自定义扩展区域：在此添加你的项目专属敏感路径/文件名模式（支持通配符）
# 例如: "private-data/*", "docs/confidential/*", "*.csv"
# ==============================================================================
EXTRA_BLOCKED_PATTERNS = [
    "scripts/extracted_data/*",
    "dataSources/*",
    ".claude/settings.local.json",
]

# 明确放行的示例模板文件（不含真实密钥）
ALLOWED_BASENAMES = {
    ".env.example",
    ".env.sample",
    ".env.template",
    ".env.dist",
}

# 敏感文件名模式（匹配 basename，忽略大小写）
SENSITIVE_BASENAME_PATTERNS = [
    ".env",
    ".env.*",
    "*.pem",
    "*.key",
    "*.p12",
    "*.pfx",
    "*.keystore",
    "*.jks",
    "id_rsa",
    "id_rsa.*",
    "id_ed25519",
    "id_ed25519.*",
    "id_ecdsa",
    "id_ecdsa.*",
    "id_dsa",
    "id_dsa.*",
    "credentials*.json",
    "secrets*.json",
    ".npmrc",
    ".pypirc",
    ".netrc",
    "config.local.json",
]

# 敏感目录名（只要路径中出现该目录段即拦截）
SENSITIVE_DIR_SEGMENTS = {
    ".ssh",
    ".aws",
    ".gnupg",
    ".kube",
    "secrets",
    "datasources",
}

# 终端命令中敏感目标的匹配正则（尽量避免误伤普通命令和代码文件）
COMMAND_SENSITIVE_REGEXES = [
    # .env 及 .env.*（排除 .env.example / .env.sample / .env.template / .env.dist）
    (
        re.compile(
            r"(?:^|[\s\"'=/\\:;])\.env(?:\.(?!example\b|sample\b|template\b|dist\b)[A-Za-z0-9_.-]+)?(?=$|[\s\"'/\\:;,&|])",
            re.IGNORECASE,
        ),
        "环境变量文件 (.env)",
    ),
    # 常见密钥/证书后缀
    (
        re.compile(
            r"(?:^|[\s\"'=/\\:;])[^\s\"'=/\\:;]+\.(?:pem|key|p12|pfx|keystore|jks)(?=$|[\s\"'/\\:;,&|])",
            re.IGNORECASE,
        ),
        "密钥或证书文件 (*.pem/*.key/*.p12/*.pfx/*.keystore/*.jks)",
    ),
    # SSH / AWS / GPG / Kube 凭证目录
    (
        re.compile(
            r"(?:^|[\s\"'=/\\:;])(?:~|/Users/[^/\s]+|/home/[^/\s]+|\$HOME|\$\{HOME\})?/?\.(?:ssh|aws|gnupg|kube)(?:/|$|[\s\"':;,&|])",
            re.IGNORECASE,
        ),
        "系统凭证目录 (.ssh/.aws/.gnupg/.kube)",
    ),
    # 私钥文件名
    (
        re.compile(
            r"(?:^|[\s\"'=/\\:;])id_(?:rsa|ed25519|ecdsa|dsa)(?:\.[A-Za-z0-9_.-]+)?(?=$|[\s\"'/\\:;,&|])",
            re.IGNORECASE,
        ),
        "SSH 私钥文件 (id_rsa/id_ed25519)",
    ),
    # 凭据/密钥 JSON、包管理器凭证、本地配置
    (
        re.compile(
            r"(?:^|[\s\"'=/\\:;])(?:credentials[^\s/\"']*|secrets[^\s/\"']*)\.json(?=$|[\s\"'/\\:;,&|])",
            re.IGNORECASE,
        ),
        "凭证/密钥 JSON 文件",
    ),
    (
        re.compile(
            r"(?:^|[\s\"'=/\\:;])(?:\.npmrc|\.pypirc|\.netrc|config\.local\.json)(?=$|[\s\"'/\\:;,&|])",
            re.IGNORECASE,
        ),
        "本地认证配置文件 (.npmrc/.pypirc/.netrc/config.local.json)",
    ),
    # 项目敏感目录
    (
        re.compile(
            r"(?:^|[\s\"'=/\\:;])(?:secrets|dataSources|scripts/extracted_data|\.claude/settings\.local\.json)(?:/|$|[\s\"':;,&|])",
            re.IGNORECASE,
        ),
        "项目敏感目录或本地配置",
    ),
]

PATH_ARG_KEYS = {
    "Path",
    "path",
    "AbsolutePath",
    "TargetFile",
    "SearchPath",
    "DirectoryPath",
    "File",
    "file",
    "FilePath",
    "filePath",
}


def normalize_path(raw_path: str, cwd: str) -> str:
    expanded = os.path.expanduser(raw_path.strip())
    if not os.path.isabs(expanded) and cwd:
        expanded = os.path.join(cwd, expanded)
    expanded = os.path.normpath(expanded)
    if os.path.exists(expanded):
        try:
            return os.path.realpath(expanded)
        except OSError:
            pass
    return expanded


def check_path(raw_path: str, cwd: str):
    if not raw_path or not isinstance(raw_path, str):
        return None

    candidates = [raw_path.replace("\\", "/")]
    normalized = normalize_path(raw_path, cwd).replace("\\", "/")
    if normalized not in candidates:
        candidates.append(normalized)

    # 计算相对路径用于匹配项目级自定义规则
    rel_path = ""
    if cwd:
        try:
            rel_path = os.path.relpath(normalized, os.path.realpath(cwd)).replace("\\", "/")
        except ValueError:
            rel_path = ""

    for candidate in candidates:
        basename = os.path.basename(candidate.rstrip("/")).lower()
        if basename in ALLOWED_BASENAMES:
            continue

        # 1. 检查敏感文件名模式
        for pat in SENSITIVE_BASENAME_PATTERNS:
            if fnmatch.fnmatch(basename, pat.lower()):
                return f"命中敏感文件规则 '{pat}' ({raw_path})"

        # 2. 检查敏感目录段
        segments = [seg.lower() for seg in candidate.split("/") if seg]
        for seg in segments:
            if seg in SENSITIVE_DIR_SEGMENTS:
                return f"命中敏感目录规则 '{seg}/' ({raw_path})"

        # 3. 检查自定义扩展规则
        for pat in EXTRA_BLOCKED_PATTERNS:
            pat_norm = pat.replace("\\", "/").lstrip("./").lower()
            pat_dir = pat_norm.rstrip("/*")
            for target in (candidate.lower(), rel_path.lower()):
                if not target:
                    continue
                target_clean = target.lstrip("./")
                if (
                    fnmatch.fnmatch(target_clean, pat_norm)
                    or fnmatch.fnmatch(target_clean, f"*/{pat_norm}")
                    or target_clean == pat_dir
                    or target_clean.endswith(f"/{pat_dir}")
                ):
                    return f"命中项目自定义敏感路径规则 '{pat}' ({raw_path})"

    return None


def check_command(cmd: str):
    if not cmd or not isinstance(cmd, str):
        return None
    for regex, label in COMMAND_SENSITIVE_REGEXES:
        if regex.search(cmd):
            return f"终端命令涉及{label}，已被敏感文件保护 Hook 拦截"
    return None


def main():
    try:
        payload = json.load(sys.stdin)
    except Exception:
        print(json.dumps({"decision": "allow"}))
        return

    tool_call = payload.get("toolCall") or {}
    tool_name = (tool_call.get("name") or "").lower()
    args = tool_call.get("args") or {}
    cwd = payload.get("cwd") or ""

    # 1. 检查所有路径类参数
    if isinstance(args, dict):
        for key, value in args.items():
            if key in PATH_ARG_KEYS and isinstance(value, str):
                reason = check_path(value, cwd)
                if reason:
                    print(
                        json.dumps(
                            {
                                "decision": "deny",
                                "reason": f"[敏感文件保护] 已阻止 {tool_name} 访问：{reason}",
                            },
                            ensure_ascii=False,
                        )
                    )
                    return

    # 2. 检查终端命令
    if tool_name == "run_command" and isinstance(args, dict):
        cmd = args.get("CommandLine") or args.get("command") or ""
        reason = check_command(cmd)
        if reason:
            print(
                json.dumps(
                    {
                        "decision": "deny",
                        "reason": f"[敏感文件保护] {reason}",
                    },
                    ensure_ascii=False,
                )
            )
            return

    print(json.dumps({"decision": "allow"}))


if __name__ == "__main__":
    main()
