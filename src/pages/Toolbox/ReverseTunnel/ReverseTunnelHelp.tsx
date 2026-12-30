// 内网穿透「使用说明」应用内弹窗：怎么操作、服务器怎么配、nginx 怎么配、当前配置怎么套。
// 从内网穿透页头部的「使用说明」按钮打开。

import type { ReactNode } from "react";
import { BookOpen, Copy, X } from "lucide-react";
import { showToast } from "@/components/ui";
import { GatewayPolicy } from "../shared/TunnelMessages";

function CodeBlock({ code }: { code: string }) {
  return (
    <div className="relative">
      <pre className="overflow-auto whitespace-pre-wrap rounded-lg bg-gray-950 px-3 py-2.5 pr-10 text-xs leading-5 text-gray-100">
        {code}
      </pre>
      <button
        type="button"
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(code);
            showToast("success", "已复制");
          } catch {
            /* ignore */
          }
        }}
        className="absolute right-2 top-2 rounded p-1 text-gray-400 hover:bg-white/10 hover:text-white"
        title="复制"
      >
        <Copy size={13} />
      </button>
    </div>
  );
}

function FlowDiagram() {
  return (
    <svg viewBox="0 0 600 250" className="w-full" role="img" aria-label="内网穿透数据流向图">
      <defs>
        <marker id="rt-arrow" markerWidth="9" markerHeight="9" refX="7" refY="3" orient="auto" markerUnits="strokeWidth">
          <path d="M0,0 L7,3 L0,6 Z" fill="#10b981" />
        </marker>
        <marker id="rt-arrow-dashed" markerWidth="9" markerHeight="9" refX="7" refY="3" orient="auto" markerUnits="strokeWidth">
          <path d="M0,0 L7,3 L0,6 Z" fill="#94a3b8" />
        </marker>
      </defs>

      {/* 三个节点 */}
      <g className="fill-gray-50 stroke-gray-300 dark:fill-gray-800 dark:stroke-gray-600">
        <rect x="8" y="46" width="150" height="78" rx="10" strokeWidth="1.5" />
        <rect x="442" y="46" width="150" height="78" rx="10" strokeWidth="1.5" />
      </g>
      {/* 中间的 VPS 节点用强调色 */}
      <rect x="225" y="46" width="150" height="78" rx="10" strokeWidth="1.5" className="fill-emerald-50 stroke-emerald-300 dark:fill-emerald-900/30 dark:stroke-emerald-700" />

      {/* 节点文字 */}
      <g className="fill-gray-800 dark:fill-gray-100" textAnchor="middle" fontSize="13" fontWeight="600">
        <text x="83" y="78">外网请求</text>
        <text x="300" y="78">你的 VPS</text>
        <text x="517" y="78">你的电脑</text>
      </g>
      <g className="fill-gray-400" textAnchor="middle" fontSize="10">
        <text x="83" y="98">微信 / 浏览器</text>
        <text x="83" y="112">（公网发起）</text>
        <text x="300" y="98">公网 IP / 域名</text>
        <text x="300" y="112">HTTPS 443 → 回环 9000</text>
        <text x="517" y="98">本地服务</text>
        <text x="517" y="112">127.0.0.1:8080</text>
      </g>

      {/* 主数据流箭头 */}
      <g stroke="#10b981" strokeWidth="2" markerEnd="url(#rt-arrow)" fill="none">
        <line x1="160" y1="85" x2="222" y2="85" />
        <line x1="377" y1="85" x2="439" y2="85" />
      </g>
      <g className="fill-emerald-600 dark:fill-emerald-400" textAnchor="middle" fontSize="10" fontWeight="600">
        <text x="191" y="36">① 公网请求</text>
        <text x="191" y="78" className="fill-gray-400" fontWeight="400">HTTPS</text>
        <text x="408" y="36">② SSH 反向隧道</text>
        <text x="408" y="78" className="fill-gray-400" fontWeight="400">加密</text>
      </g>

      {/* 底部：SSH 连接由本机主动外连建立 */}
      <path d="M470,124 C470,168 300,168 300,128" stroke="#94a3b8" strokeWidth="1.5" strokeDasharray="4 3" fill="none" markerEnd="url(#rt-arrow-dashed)" />
      <text x="385" y="182" textAnchor="middle" fontSize="10" className="fill-gray-400">
        SSH 连接由本机主动外连建立（本机无需公网 IP）
      </text>

      {/* 底注 */}
      <text x="300" y="216" textAnchor="middle" fontSize="10" className="fill-gray-400">
        外部回调 → VPS 的 HTTPS 入口 → SSH 反向隧道 → 本机服务
      </text>
    </svg>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="space-y-2">
      <h4 className="text-sm font-semibold text-gray-900 dark:text-white">{title}</h4>
      <div className="space-y-2 text-[13px] leading-6 text-gray-600 dark:text-gray-300">{children}</div>
    </section>
  );
}

export function ReverseTunnelHelpDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  if (!open) return null;
  return (
    <div className="fixed inset-0 top-8 z-50 flex items-center justify-center bg-black/50">
      <div className="mx-4 flex max-h-[90vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl bg-white shadow-2xl dark:bg-gray-900">
        <div className="flex items-center justify-between border-b border-gray-100 px-6 py-4 dark:border-gray-800">
          <div className="flex items-center gap-2">
            <BookOpen size={18} className="text-orange-500" />
            <h3 className="text-base font-semibold text-gray-900 dark:text-white">内网穿透 · 使用说明</h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md p-1.5 text-gray-400 hover:bg-gray-100 hover:text-gray-700 dark:hover:bg-gray-800"
            aria-label="关闭"
          >
            <X size={18} />
          </button>
        </div>

        <div className="space-y-5 overflow-y-auto px-6 py-5">
          <Section title="本地接收第三方回调">
            <p>
              先启动本地服务，再从本机连接你的 SSH 服务器并申请远端监听。第三方通过服务器上的外部入口发送回调，
              SSH 反向隧道将请求转发到本机。电脑无需公网 IP。
            </p>
            <div className="rounded-xl border border-gray-100 bg-gray-50/60 p-3 dark:border-gray-800 dark:bg-gray-800/40">
              <FlowDiagram />
            </div>
          </Section>

          <Section title="① 新建映射">
            <ol className="list-decimal space-y-1 pl-5">
              <li>填入实际接收请求的本地服务，例如 <code>127.0.0.1:8080</code>。</li>
              <li>填写 SSH 主机、端口和用户，选择密码或私钥。手填路径支持 <code>~/</code>，加密私钥需要口令。</li>
              <li>也可选择 SSH config 别名。仅使用 HostName、Port、User 和 IdentityFile。暂不支持 SSH Agent、ProxyJump 和 ProxyCommand。加密私钥请用「私钥」方式。</li>
              <li>默认向服务器申请回环地址 <code>127.0.0.1</code>，示例远端端口为 <code>9000</code>。申请 <code>0.0.0.0</code> 可能允许其他设备直接访问本地服务，需先限制来源并校验请求。</li>
              <li>单击「启动」。首次连接请通过可信渠道核对实际 SSH 主机、端口和密钥指纹，再确认信任。已记录的主机密钥发生变化时应用会拒绝连接。</li>
            </ol>
            <p className="text-xs text-amber-600 dark:text-amber-400">
              密码和私钥口令在本机明文保存。导出及复制新建均不带密码、私钥路径与口令。导入后请先编辑补齐凭据，再启动。
            </p>
          </Section>

          <Section title="② 核实 SSH 服务器的实际监听范围">
            <p><b>「SSH 已接受」仅表示服务器接受了转发申请。</b> <GatewayPolicy /></p>
            <p>
              即使申请回环，服务器也可能改为监听所有网卡。请确认示例端口 9000 实际只在服务器回环地址监听，
              检查入站规则，避免它被直接访问。工具不会修改服务器配置。
            </p>
          </Section>

          <Section title="③ 配置外部入口和回调 URL">
            <p>
              如果服务器已有 nginx 和证书，可以让 HTTPS 入口将指定路径转到回环端口。
              下面是现有 HTTPS 站点中单个回调路径的示例。
            </p>
            <CodeBlock
              code={`location = /wechat/callback {
    proxy_pass http://127.0.0.1:9000;
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
}`}
            />
            <p>
              在「外部回调 URL」中填写实际入口，例如 <code className="break-all">https://dev.example.com/wechat/callback</code>。
              若入口使用 8443，请完整填写 <code className="break-all">https://dev.example.com:8443/wechat/callback</code>。
              回调地址可复制，也会随配置导出，请勿添加密钥。留空时不生成地址，旧域名仅供参考。
            </p>
            <p>
              应用不会检测外网可达性，也不会替业务服务鉴权。请在回调处理程序中按第三方平台要求校验签名。
            </p>
          </Section>

          <Section title="④ 回调未到达时逐段排查">
            <ul className="list-disc space-y-1 pl-5">
              <li><b>SSH 连接失败</b>　核对主机、端口、用户名和凭据。已建立的连接临时断网后可自动重连，认证或密钥错误需先处理再手动启动。</li>
              <li><b>远端申请被拒</b>　检查 SSH 服务器端口占用及转发权限。先确认原监听的用途，再选择空闲端口。</li>
              <li><b>本地连接失败</b>　检查本地服务是否启动、主机和端口是否正确。服务恢复后可接收新的回调。</li>
              <li><b>外部入口失败</b>　核对平台填写的 URL、DNS、HTTPS 证书、反代路径及外部入口的防火墙和安全组。</li>
            </ul>
          </Section>

          <Section title="⑤ 停止与修改">
            <p>
              启动中、运行中或重连中均可停止。编辑保存或删除会先停止连接，保存后请手动启动。
              如果远端撤销超时，需确认原端口已释放再重启。调试结束后请同时收回临时的外部入口和放行规则。
            </p>
          </Section>
        </div>

        <div className="border-t border-gray-100 px-6 py-3 text-right dark:border-gray-800">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg bg-gray-100 px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-200 dark:bg-gray-800 dark:text-gray-200 dark:hover:bg-gray-700"
          >
            我知道了
          </button>
        </div>
      </div>
    </div>
  );
}
