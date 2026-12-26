---
trigger: always_on
description: 敏感数据与机密文件访问限制规则
---

# 敏感数据保护规则

本项目包含敏感数据，在任何情况下必须严格遵守以下规则：

1. **禁止读取或检索敏感文件**：
   - 环境变量与本地配置：`.env`、`.env.*`（仅 `.env.example` / `.env.sample` / `.env.template` 允许查看）、`config.local.json`、`.claude/settings.local.json`、`.npmrc`、`.pypirc`、`.netrc`。
   - 密钥、证书与凭证：`*.pem`、`*.key`、`*.p12`、`*.pfx`、`*.keystore`、`*.jks`、`credentials*.json`、`secrets*.json`、`id_rsa*`、`id_ed25519*`。
   - 系统与项目敏感目录：`~/.ssh/`、`~/.aws/`、`~/.gnupg/`、`~/.kube/`、`secrets/`、`dataSources/`、`scripts/extracted_data/`。
2. **禁止通过终端命令绕过**：
   - 不得使用 `cat`、`head`、`tail`、`grep`、`rg`、`sed`、`awk`、`python`、`node` 等命令读取、打印或导出上述文件内容，也不得执行 `env` / `printenv` 导出敏感环境变量。
3. **需要配置信息时的处理方式**：
   - 如需了解环境变量名或配置结构，仅可查看 `.env.example` 或源码中的字段定义；若缺少必要信息，请直接向用户询问脱敏后的占位符或结构说明。
