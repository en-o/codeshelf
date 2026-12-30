import type { LucideIcon } from "lucide-react";
import {
  Activity,
  Box,
  ClipboardList,
  Download,
  FileText,
  Globe,
  Keyboard,
  Network,
  Radio,
  Route,
  Send,
  Server,
  Shield,
  Terminal,
  Wifi,
} from "lucide-react";
import type { ToolType } from "@/types/toolbox";
import { isDevApp } from "@/utils/appProfile";

export interface ToolCatalogItem {
  id: ToolType;
  name: string;
  description: string;
  keywords: string;
  icon: LucideIcon;
  color: string;
  beta?: boolean;
}

export const TOOL_CATALOG: ToolCatalogItem[] = [
  {
    id: "monitor",
    name: "系统监控",
    description: "端口扫描、本地端口占用查看、进程管理和系统资源监控",
    keywords: "monitor port process cpu memory 端口 进程",
    icon: Activity,
    color: "bg-blue-500",
  },
  {
    id: "downloader",
    name: "文件下载",
    description: "下载远程文件，支持断点续传、重试机制和下载队列管理",
    keywords: "download http file 断点续传 下载",
    icon: Download,
    color: "bg-green-500",
  },
  {
    id: "server",
    name: "本地服务",
    description: "统一管理 Web 静态服务和端口转发，支持 CORS、gzip 和多代理规则",
    keywords: "server http proxy static 静态 代理 转发",
    icon: Server,
    color: "bg-orange-500",
  },
  {
    id: "docker",
    name: "Docker 镜像",
    description: "发现和编辑 Dockerfile，生成模板，构建、运行、推送和删除镜像",
    keywords: "docker container image dockerfile 容器 镜像",
    icon: Box,
    color: "bg-sky-500",
  },
  {
    id: "claude",
    name: "Claude Code",
    description: "管理 Claude Code 配置文件，检查安装状态，编辑全局设置",
    keywords: "claude code anthropic mcp config",
    icon: Terminal,
    color: "bg-purple-500",
    beta: true,
  },
  {
    id: "netcat",
    name: "Netcat",
    description: "TCP/UDP 协议测试工具，支持客户端和服务器模式，用于调试物联网设备",
    keywords: "nc netcat tcp udp socket 协议 物联网",
    icon: Radio,
    color: "bg-cyan-500",
  },
  {
    id: "netdiag",
    name: "网络环境诊断",
    description: "排查本机网卡、路由、系统与环境变量代理、DNS，以及 GitHub/npm/Crates 等开发服务的连通性",
    keywords: "network dns proxy route ping 诊断 代理 连通",
    icon: Wifi,
    color: "bg-teal-500",
  },
  {
    id: "shortcuts",
    name: "快捷键备忘",
    description: "预置 Mac/Windows 常用快捷键，支持自定义编辑、搜索、导入导出",
    keywords: "shortcut keymap hotkey 快捷键 备忘",
    icon: Keyboard,
    color: "bg-amber-500",
  },
  {
    id: "clipboard",
    name: "剪贴板历史",
    get description() {
      return isDevApp ? "开发版已停用系统剪贴板监控" : "自动记录复制内容，支持搜索、置顶、持久化存储，快捷键快速呼出";
    },
    keywords: "clipboard copy paste history 剪贴板 复制",
    icon: ClipboardList,
    color: "bg-teal-500",
  },
  {
    id: "resume",
    name: "简历生成",
    description: "基于 LangChain Deep Agents 分析项目代码，生成项目背景知识和 STAR 简历经历",
    keywords: "resume cv star ai 简历",
    icon: FileText,
    color: "bg-indigo-500",
  },
  {
    id: "sshTunnel",
    name: "SSH 隧道",
    description: "通过 SSH 将远程内网端口映射到本地，例如远程 Redis/MySQL/管理面板",
    keywords: "ssh tunnel forward redis mysql 隧道 转发",
    icon: Network,
    color: "bg-emerald-500",
  },
  {
    id: "reverseTunnel",
    name: "内网穿透",
    description: "通过 SSH 反向隧道把本地服务映射到你的 VPS 公网端口，用于 webhook 等外网回调调试",
    keywords: "reverse tunnel vps webhook 穿透 反向隧道",
    icon: Globe,
    color: "bg-orange-500",
  },
  {
    id: "networkRouting",
    name: "网络分流",
    description: "通过自有 SSH 服务器访问指定网站，支持自动配置系统 PAC 或手动应用浏览器规则。",
    keywords: "network routing proxy ssh socks5 pac 浏览器 代理 网站 域名 直连",
    icon: Route,
    color: "bg-violet-500",
  },
  {
    id: "pairdrop",
    name: "跨设备传输",
    description: "局域网内一对一收发文字和文件，浏览器扫码即用，所有数据内存中转",
    keywords: "pairdrop lan transfer file qrcode 局域网 传输 手机",
    icon: Send,
    color: "bg-pink-500",
  },
  {
    id: "vault",
    name: "导航与密码本",
    description: "本地管理常用链接、访问账密与隐私备注，支持全局主密码与单条独立二次密码加密",
    keywords: "vault bookmark password secret 导航 密码本 书签 账号",
    icon: Shield,
    color: "bg-indigo-600",
  },
];
