// node --test tests/tunnel-ui.test.mjs
// 仅在内存中打包页面逻辑。文件、IPC、确认弹窗和剪贴板全部使用本机桩。
import test from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { Children, createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

const stubs = {
  "mock": "export const mock = {};",
  "hooks": `
    import {mock} from "mock";
    export const useEffect = fn => mock.effects.push(fn);
    export const useRef = current => ({current});
    export const useState = initial => {
      const index = mock.cursor === undefined ? mock.state.length : mock.cursor++;
      if (index === mock.state.length) mock.state.push(initial);
      return [mock.state[index], next => {
        mock.state[index] = typeof next === "function" ? next(mock.state[index]) : next;
      }];
    };
  `,
  "@/bindings": `
    import {mock} from "mock";
    export const commands = {
      sshTrustHostKey: (...args) => mock.trust(...args),
      routingStart: secret => mock.start(secret),
      routingStop: () => mock.stop(),
      routingStatus: () => mock.status(),
      routingGetConfig: () => mock.routingConfig(),
      routingRestoreProxy: () => mock.restoreProxy(),
      routingConfirmProxyRestored: () => mock.confirmProxyRestored(),
    };
  `,
  "@/components/common/Dialog": 'export const Dialog = ({children}) => children;',
  "../ToolPanelHeader": "export const ToolPanelHeader = ({actions}) => actions;",
  "@/components/common/useConfirm": 'import {mock} from "mock"; export const confirmDialog = options => mock.confirm(options);',
  "@/components/common/MarkdownContent": "export const MarkdownContent = () => null;",
  "@/components/ui": `
    import {mock} from "mock";
    export {Button} from "@/components/ui/Button";
    export {Input} from "@/components/ui/Input";
    export const showToast = (...args) => mock.toast(...args);
  `,
  "@tauri-apps/plugin-dialog": 'export const open = async () => "mock.json"; export const save = async () => "mock.pac";',
  "@/utils/appProfile": "export const isDevApp = false;",
  "@tauri-apps/plugin-updater": 'import {mock} from "mock"; export const check = () => mock.update;',
  "@tauri-apps/plugin-process": 'import {mock} from "mock"; export const relaunch = () => mock.relaunch();',
  "@tauri-apps/plugin-shell": "export const open = () => {};",
  "@tauri-apps/api/core": "export const invoke = () => {};",
  "@tauri-apps/api/app": 'export const getVersion = () => "0.0.1";',
  "@tauri-apps/plugin-fs": 'import {mock} from "mock"; export const exists = () => false; export const readTextFile = async () => mock.file; export const writeTextFile = (...args) => mock.write(...args);',
  "@tauri-apps/api/path": "export const resolveResource = () => {}; export const homeDir = () => {}; export const join = () => {};",
  "@/services/toolbox": `
    import {mock} from "mock";
    export const importReverseTunnels = rows => mock.save("reverse", rows);
    export const importSshTunnels = rows => mock.save("ssh", rows);
  `,
};
const built = await build({
  stdin: {
    contents: `
      export {mock} from "mock";
      export {downloadUpdate, installUpdate, downloadAndInstallUpdate} from "@/services/updater";
      export * from "@/services/ssh/tunnelConfig";
      export * from "@/services/ssh/hostKeyTrust";
      export * from "@/pages/Toolbox/shared/importTunnelConfig";
      export * from "@/pages/Toolbox/shared/TunnelMessages";
      export * from "@/pages/Toolbox/shared/tunnelGrouping";
      export * from "@/pages/Toolbox/shared/useTunnelList";
      export * from "@/hooks/usePolling";
      export * from "@/pages/Toolbox/ReverseTunnel/ReverseTunnelDetails";
      export * from "@/pages/Toolbox/ReverseTunnel/TunnelFormDialog";
      export * from "@/pages/Toolbox/NetworkRouting/useRouting";
      export * from "@/pages/Toolbox/NetworkRouting";
      export * from "@/pages/Toolbox/NetworkRouting/ServerDialog";
      export * from "@/pages/Toolbox/NetworkRouting/SiteDialog";
      export * from "@/pages/Toolbox/NetworkRouting/BrowserRules";
      export * from "@/pages/Toolbox/NetworkRouting/PacSettings";
    `,
    resolveDir: process.cwd(),
  },
  plugins: [{
    name: "offline",
    setup(builder) {
      builder.onResolve({filter: /.*/}, ({path, importer}) => {
        if (path === "react" && /[\\/]((useTunnelList|usePolling|useRouting)\.ts|SiteDialog\.tsx|NetworkRouting[\\/]index\.tsx)$/.test(importer)) {
          return {namespace: "mock", path: "hooks"};
        }
        if (Object.hasOwn(stubs, path)) return {namespace: "mock", path};
        if (path.startsWith("@tauri-apps/")) throw new Error("未模拟 IPC " + path);
        if (/^(react|react\/jsx-runtime|lucide-react)$/.test(path)) return {path: import.meta.resolve(path), external: true};
      });
      builder.onLoad({filter: /.*/, namespace: "mock"}, ({path}) => ({contents: stubs[path], resolveDir: process.cwd()}));
    },
  }],
  bundle: true, write: false, platform: "node", format: "esm", jsx: "automatic",
});
const ui = await import("data:text/javascript;base64," + Buffer.from(built.outputFiles[0].contents).toString("base64"));
const { mock, SSH_FILE, REVERSE_FILE, parseTunnelFile, exportTunnel, startWithHostKeyTrust } = ui;
// 导入样本和泄露检查共用同一个测试标记。
const passwordMarker = "fixture-password";
const common = {
  id: "1", name: "dev", status: "stopped", localPort: 8080, remotePort: 9000,
  sshHost: "server.invalid", sshPort: 2207, sshUser: "demo",
  auth: {type: "password", password: passwordMarker}, hasSavedSecret: true,
  group: "A", connections: 0, bytesIn: 0, bytesOut: 0,
};
const ssh = {...common, remoteHost: "service.invalid"};
const reverse = {...common, localHost: "127.0.0.1", remoteBindAddr: "127.0.0.1"};
const file = (type, ...tunnels) => JSON.stringify({type, version: 1, tunnels});
const render = (component, props) => renderToStaticMarkup(createElement(component, props));

test("旧版裸数组及同向 v1 保留目标、TLS 与旧域名，缺省只申请回环", () => {
  const [legacy] = parseTunnelFile(JSON.stringify([ssh]), SSH_FILE);
  assert.equal(legacy.remoteHost, ssh.remoteHost);
  assert.equal(legacy.remoteTls, false);
  assert.equal(legacy.exposeLan, false);
  const [tls] = parseTunnelFile(file(SSH_FILE, {...ssh, remoteTls: true, remoteTlsSni: "sni.invalid"}), SSH_FILE);
  assert.equal(tls.remoteTlsSni, "sni.invalid");
  const [old] = parseTunnelFile(JSON.stringify([{...reverse, remoteBindAddr: undefined, domain: "old.invalid"}]), REVERSE_FILE);
  assert.equal(old.remoteBindAddr, "127.0.0.1");
  assert.equal(old.domain, "old.invalid");
  assert.equal(old.callbackUrl, undefined);
});

test("跨工具、错误版本、方向混杂、缺少目标、端口或绑定错误时整份文件不写入", async () => {
  const saves = [], alerts = [];
  mock.save = (...args) => saves.push(args);
  mock.toast = (...args) => alerts.push(args);
  for (const [type, bad] of [
    [SSH_FILE, file(REVERSE_FILE, reverse)], [REVERSE_FILE, file(SSH_FILE, ssh)],
    [SSH_FILE, JSON.stringify([reverse])], [REVERSE_FILE, JSON.stringify([ssh])],
    [SSH_FILE, file(SSH_FILE, ssh, {...ssh, remoteHost: undefined})],
    [REVERSE_FILE, file(REVERSE_FILE, reverse, {...reverse, localHost: ""})],
    [SSH_FILE, file(SSH_FILE, {...ssh, exposeLan: "true"})],
    [SSH_FILE, file(SSH_FILE, {...ssh, localPort: 65536})],
    [REVERSE_FILE, file(REVERSE_FILE, {...reverse, remoteBindAddr: "::"})],
    [REVERSE_FILE, file(REVERSE_FILE, {...reverse, remoteHost: "other.invalid"})],
    [SSH_FILE, JSON.stringify({type: SSH_FILE, version: 2, tunnels: [ssh]})],
    [REVERSE_FILE, JSON.stringify({type: REVERSE_FILE, version: "1", tunnels: [reverse]})],
    [SSH_FILE, JSON.stringify({password: passwordMarker}).slice(0, -1)], // 缺少末尾的 }
  ]) {
    mock.file = bad;
    await ui.importTunnelConfig(type, () => assert.fail("不应刷新"));
    assert.equal(alerts.at(-1)[0], "error");
  }
  assert.deepEqual(saves, []);
  assert.ok(!JSON.stringify(alerts).includes(passwordMarker));
});

test("通配监听先警告，确认后只调用一次对应导入命令，提示补填两类凭据", async () => {
  const saves = [], alerts = [];
  let confirmed = false;
  mock.save = (...args) => saves.push(args);
  mock.toast = (...args) => alerts.push(args);
  mock.confirm = () => confirmed;
  const key = {type: "key", keyPath: "fixture-path", passphrase: "fixture-passphrase"};
  mock.file = file(REVERSE_FILE, {...reverse, remoteBindAddr: "0.0.0.0"}, {...reverse, auth: key});
  await ui.importTunnelConfig(REVERSE_FILE, async () => {});
  assert.equal(saves.length, 0);
  confirmed = true;
  await ui.importTunnelConfig(REVERSE_FILE, async () => {});
  assert.equal(saves.length, 1);
  assert.equal(saves[0][0], "reverse");
  assert.equal(saves[0][1].length, 2);
  assert.match(alerts[0][2], /私钥.*密码/);
  const exported = [exportTunnel({...ssh, auth: key}), exportTunnel(reverse)];
  assert.doesNotMatch(JSON.stringify({saves, alerts, exported}), /fixture-/);
});

test("普通编辑保留凭据，切换 SSH 目标、复制新建和更换私钥时不沿用旧密码或口令", () => {
  const fields = {...common, sshPort: "2207", authType: "password", password: "", keyPath: "", passphrase: ""};
  assert.equal(ui.credentials(ssh, fields).keepSecret, true);
  assert.equal(ui.credentials(ssh, {...fields, password: "new"}).keepSecret, false);
  for (const patch of [{sshHost: "other.invalid"}, {sshPort: "22"}, {sshUser: "other"}]) {
    assert.throws(() => ui.credentials(ssh, {...fields, ...patch}), /重新输入密码/);
  }
  assert.throws(() => ui.credentials(null, fields), /密码/);
  const key = {...reverse, auth: {type: "key"}, hasSavedKey: true};
  const keyFields = {...fields, authType: "key"};
  const kept = ui.credentials(key, keyFields);
  assert.ok(kept.keepSecret && kept.keepKey);
  assert.equal(ui.credentials(key, {...keyFields, clearPassphrase: true}).keepSecret, false);
  assert.equal(ui.credentials(key, {...keyFields, keyPath: "new"}).keepSecret, false);
  assert.match(ui.missingCredential({...key, hasSavedKey: false}), /私钥/);
  assert.match(ui.missingCredential({...ssh, hasSavedSecret: false}), /密码/);
});

test("回环映射、空主机或旧域名都不推断回调，仅复制明确填写的完整 HTTPS 路径", async () => {
  mock.toast = () => {};
  const view = (patch) => render(ui.ReverseTunnelDetails, {tunnel: {...reverse, ...patch}});
  for (const patch of [{}, {domain: "dev.invalid"}, {sshHost: ""}, {callbackUrl: "https://https://dev.invalid"}]) {
    assert.doesNotMatch(view(patch), /复制回调|your-vps|http:\/\//);
  }
  for (const url of ["https://https://x.invalid", "https:///x.invalid", "https://a:b@x.invalid", "ftp://x.invalid", "https://x.invalid/#id", "http://x.invalid:0"]) {
    assert.equal(ui.validCallbackUrl(url), false);
    assert.throws(() => parseTunnelFile(file(REVERSE_FILE, {...reverse, callbackUrl: url}), REVERSE_FILE));
  }
  const callbackUrl = "https://dev.invalid:8443/wechat/callback?q=1";
  const [roundTrip] = parseTunnelFile(file(REVERSE_FILE, exportTunnel({...reverse, callbackUrl})), REVERSE_FILE);
  assert.equal(roundTrip.callbackUrl, callbackUrl);
  assert.match(view({callbackUrl}), /复制回调 URL/);
  let copied;
  const original = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  Object.defineProperty(globalThis, "navigator", {configurable: true, value: {clipboard: {writeText: value => { copied = value; }}}});
  try {
    const tree = ui.ReverseTunnelDetails({tunnel: {...reverse, callbackUrl}});
    const copy = tree.props.children.flatMap(child => child?.props?.children).find(child => child?.props?.title === "复制回调 URL");
    await copy.props.onClick();
    assert.equal(copied, callbackUrl);
  } finally {
    if (original) Object.defineProperty(globalThis, "navigator", original);
    else delete globalThis.navigator;
  }
});

test("表单和列表区分远端申请、SSH 已接受、实际范围及可达性，凭据不进入表单", () => {
  const form = render(ui.TunnelFormDialog, {mode: "edit", initial: reverse, groups: [], sshConfigHosts: [], existingTunnels: []});
  assert.match(form, /留空沿用原密码/);
  assert.ok(!form.includes(passwordMarker));
  assert.doesNotMatch(form, /仅 VPS 本机可达|未做 known_hosts/);
  assert.match(form, /no.*强制回环.*yes.*强制通配.*clientspecified.*按申请监听/);
  const rows = ["starting","running","reconnecting","stopped"].map((status, i) => ({...reverse, status, id: String(i)}));
  assert.equal(ui.buildOrderedTunnelGroups(rows, [])[0].activeCount, 3);
  assert.match(render(ui.ReverseTunnelDetails, {tunnel: rows[0]}), /启动中/);
  assert.match(render(ui.ReverseTunnelDetails, {tunnel: rows[1]}), /SSH 已接受.*远端申请.*实际监听范围与外部可达性未验证/);
});

const info = {host: "resolved.invalid", port: 2207, algorithm: "ssh-ed25519", fingerprint: "SHA256:mock", status: "unknown"};
const marker = "HOSTKEY_NOT_TRUSTED:" + JSON.stringify(info);
test("首次信任使用握手解析出的非默认端口，别名不复用原主机", async () => {
  const t = {...ssh, auth: {type: "sshConfig", hostAlias: "dev"}};
  assert.equal(ui.sshEndpoint(t), "别名 dev");
  assert.equal(exportTunnel(t).sshHost, "");
  let count = 0, trusted;
  mock.confirm = ({title, description}) => {
    assert.match(title, /resolved.invalid:2207/);
    assert.match(description.props.content, /SHA256:mock/);
    return true;
  };
  mock.trust = (...args) => { trusted = args; return {status: "ok"}; };
  await startWithHostKeyTrust(async () => { if (++count === 1) throw marker; }, () => true);
  assert.equal(count, 2);
  assert.deepEqual(trusted, [info.host, info.port, info.fingerprint]);
});

test("密钥变化不提供信任，停止或切页使旧确认失效且不会重启", async () => {
  mock.confirm = () => assert.fail("不应打开确认");
  mock.trust = () => assert.fail("不应信任");
  await assert.rejects(startWithHostKeyTrust(async () => { throw "主机密钥已变更"; }, () => true), /已变更/);
  let active = true, count = 0;
  const start = async () => { count++; throw marker; };
  mock.confirm = () => { active = false; return true; };
  await startWithHostKeyTrust(start, () => active);
  assert.equal(count, 1);
  active = true;
  mock.confirm = () => true;
  mock.trust = () => { active = false; return {status: "ok"}; };
  await startWithHostKeyTrust(start, () => active);
  assert.equal(count, 2);
});

test("开发版重复挂载只读一次，损坏文件提示保留到手动重试，旧轮询响应不能覆盖新状态", async () => {
  mock.state = [];
  mock.effects = [];
  let reads = 0, completeOldRead;
  const list = async () => {
    reads++;
    if (reads === 1) throw "文件损坏已备份";
    if (reads === 2) return new Promise(resolve => { completeOldRead = resolve; });
    return [{...ssh, status: "running"}];
  };
  const hooks = ui.useTunnelList(list, async () => []);
  const mount = mock.effects[0];
  mount()();
  const unmount = mount();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(reads, 1);
  assert.ok(mock.state.includes("文件损坏已备份"));
  const oldRead = hooks.loadAll();
  await hooks.loadAll();
  completeOldRead([ssh]);
  await oldRead;
  assert.ok(!mock.state.includes("文件损坏已备份"));
  assert.equal(mock.state[0][0].status, "running");
  unmount();
});

test("启动立刻可停止，交错重启后旧握手不触发确认，离开页面再返回显示后端状态", async () => {
  mock.state = [];
  mock.effects = [];
  mock.confirm = () => assert.fail("已停止的握手不应再触发确认");
  let stored = ssh, attempts = 0, rejectOld;
  const list = async () => [stored];
  const start = async () => {
    if (++attempts === 1) return new Promise((_, reject) => { rejectOld = reject; });
    stored = {...ssh, status: "running"};
  };
  const hooks = ui.useTunnelList(list, async () => [], start, async () => { stored = ssh; });
  const unmount = mock.effects[0]();
  await new Promise(resolve => setImmediate(resolve));
  const old = hooks.handleStart(ssh.id);
  assert.equal(mock.state[0][0].status, "starting");
  await hooks.handleStop(ssh.id);
  assert.equal(mock.state[0][0].status, "stopped");
  await hooks.handleStart(ssh.id);
  rejectOld(marker);
  await old;
  assert.equal(mock.state[0][0].status, "running");
  unmount();
  mock.state = [];
  mock.effects = [];
  ui.useTunnelList(list, async () => []);
  const leave = mock.effects[0]();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(mock.state[0][0].status, "running");
  leave();
});

test("窗口隐藏时暂停轮询，恢复显示后继续，卸载后停止", async () => {
  mock.effects = [];
  let tick, calls = 0;
  globalThis.window = {
    setTimeout: fn => { tick = fn; return 1; },
    clearTimeout: () => { tick = undefined; },
  };
  globalThis.document = {hidden: true};
  try {
    ui.usePolling(() => { calls++; }, 2000, true);
    const cancel = mock.effects[0]();
    await tick();
    assert.equal(calls, 0);
    document.hidden = false;
    await tick();
    assert.equal(calls, 1);
    cancel();
    assert.equal(tick, undefined);
  } finally {
    delete globalThis.window;
    delete globalThis.document;
  }
});

test("分流网址只取域名，预览保留协议与端口，拒绝 IP 变体及通配符", () => {
  assert.deepEqual(ui.parseTarget(" HTTPS://Shop.EXAMPLE.:443/login?token=fixture#secret "), {
    host: "shop.example", origin: "https://shop.example.",
  });
  assert.equal(ui.parseTarget("shop.example:8443/audio?auth=x").origin, "https://shop.example:8443");
  assert.equal(ui.parseTarget("http://shop.example").origin, "http://shop.example");
  assert.equal(ui.parseTarget("测试.example").host, "xn--0zwm56d.example");
  for (const input of ["127.0.0.1", "127.1", "0x7F000001", "[::1]", "*.site.test", "user:pwd@site.test", "ftp://site.test", "a..test"]) {
    assert.throws(() => ui.parseTarget(input));
  }
});

test("分流设置不收集密码，启动单独输入，网站默认精确匹配", () => {
  mock.state = [];
  const server = { sshHost: "server.test", sshUser: "user", sshPort: 22, localPort: 10808, auth: {type: "password"} };
  assert.doesNotMatch(render(ui.ServerDialog, {server}), /type="password"/);
  assert.match(render(ui.StartDialog, {server}), /type="password" required=""/);
  assert.doesNotMatch(render(ui.StartDialog, {server: {...server, auth: {type: "key", keyPath: "mock"}}}), / required=""/);
  assert.match(render(ui.SiteDialog, {site: null}), /type="checkbox"\/>包含子域名/);
});

test("编辑缺失域名的网站可补填，粘贴错误网址不会沿用旧值或保留令牌", () => {
  const site = {id: "1", name: "demo", enabled: true, domains: []};
  mock.state = [];
  assert.match(render(ui.SiteDialog, {site}), /aria-label="域名 1"/);
  const domain = {host: "old.example", includeSubdomains: true};
  const draft = { ...site, domains: [domain] };
  mock.state = [];
  const dialog = ui.SiteDialog({site: draft});
  const rows = dialog.props.children.props.children[1].props.children.find(Array.isArray);
  const input = rows[0].props.children[0];
  const paste = text => input.props.onPaste({preventDefault() {}, clipboardData: {getData: () => text}});
  paste("https://new.example/video?token=private");
  assert.deepEqual(mock.state[2], [{...domain, host: "new.example"}]);
  paste("https://127.1/login?token=private");
  assert.deepEqual(mock.state[2], [{...domain, host: ""}]);
  assert.doesNotMatch(JSON.stringify(mock.state), /private/);
  assert.equal(draft.domains[0].host, "old.example");
});

test("分流停止后已过期的启动响应不能触发信任或覆盖再次启动的状态", async () => {
  mock.state = [];
  mock.effects = [];
  const ok = data => ({status: "ok", data});
  let finish, status = "stopped";
  mock.status = () => ok({status});
  mock.stop = () => { status = "stopped"; return ok(null); };
  mock.start = () => new Promise(resolve => { finish = resolve; });
  mock.confirm = () => assert.fail("过期响应不能再次请求信任");
  const notices = [];
  mock.toast = (...args) => notices.push(args);
  const control = ui.useRouting();
  const cleanup = mock.effects[0]();
  const oldStart = control.start(passwordMarker);
  assert.equal(mock.state[0].status, "starting");
  await control.stop();
  assert.equal(mock.state[0].status, "stopped");
  mock.start = () => { status = "running"; return ok(null); };
  await control.start(null);
  finish({status: "error", error: marker});
  await oldStart;
  assert.equal(mock.state[0].status, "running");
  assert.ok(!JSON.stringify({state: mock.state, notices}).includes(passwordMarker));
  mock.status = () => ({status: "error", error: "读取状态失败"});
  await control.refresh();
  assert.ok(mock.state.includes("读取状态失败"));
  cleanup();
});

test("分流只导出后端生成的 PAC，写入失败保留错误原因", async () => {
  const pac = 'function FindProxyForURL(url,host){return "DIRECT";}';
  const notices = [];
  mock.toast = (...args) => notices.push(args);
  let written;
  mock.write = (...args) => { written = args; };
  const dialog = ui.PacDialog({pac});
  const download = dialog.props.footer.props.children[0].props.onClick;
  await download();
  assert.deepEqual(written, ["mock.pac", pac]);
  mock.write = () => { throw "磁盘空间不足"; };
  await download();
  assert.deepEqual(notices.at(-1), ["error", "导出失败", "磁盘空间不足"]);
});

test("系统 PAC 开关、恢复提示与手动配置引导按实际状态显示", () => {
  const props = {auto: true, active: false, disabled: false, status: {pacUrl: null, restorePending: false}};
  const initial = render(ui.PacSettings, props);
  assert.match(initial, /role="switch" aria-checked="true"/);
  assert.match(initial, /遇到已有代理会中止启动/);
  assert.match(initial, /异常退出时由守护进程尝试恢复/);
  assert.doesNotMatch(initial, /已写入系统|如何手动应用|复制地址/);
  const selected = [];
  const toggle = ui.PacSettings({...props, onChange: enabled => selected.push(enabled)}).props.children[0].props.children[1];
  toggle.props.onClick();
  assert.deepEqual(selected, [false]);
  const running = {...props, active:true, status:{pacUrl:"http://127.0.0.1:1234/token/codeshelf.pac?v=0"}};
  assert.match(render(ui.PacSettings, running), /已写入系统/);
  assert.doesNotMatch(render(ui.PacSettings, running), /token|复制地址/);
  const manual = render(ui.PacSettings, {...running, auto:false});
  assert.match(manual, /aria-checked="false".+disabled/);
  assert.match(manual, /守护进程不会清理手动配置/);
  for (const text of ["如何手动应用 PAC", "复制地址", running.status.pacUrl, "Firefox", "Chrome", "重新载入 PAC", "停用 PAC"]) {
    assert.ok(manual.includes(text), text);
  }
  const stale = render(ui.PacSettings, {...running, status:{...running.status, pacWarning:"未同步"}});
  assert.match(stale, /未同步/);
  assert.doesNotMatch(stale, /已写入系统/);
  const pending = render(ui.PacSettings, {...props, status:{restorePending:true}});
  assert.match(pending, /恢复系统代理/);
  assert.match(pending, /仅撤销 CodeShelf 写入的地址/);
});

// 用页面真实的状态读取和可见性轮询，仅替换时钟和 IPC。每轮渲染沿用之前的状态。
async function mountRouting(t, initial) {
  mock.state = [];
  let tick, cancel;
  globalThis.window = {
    setTimeout: fn => { tick = fn; return 1; },
    clearTimeout: () => { tick = undefined; },
  };
  globalThis.document = {hidden: false};
  mock.routingConfig = () => ({status:"ok", data:{
    autoPac:true, server:{sshHost:"server.test", sshUser:"user", sshPort:22, localPort:10808, auth:{type:"password"}},
    sites:[{id:"1", name:"home", enabled:true, domains:[]}],
  }});
  mock.status = () => ({status:"ok", data:initial});
  function page() {
    mock.effects = [];
    mock.cursor = 0;
    const tree = ui.NetworkRouting({});
    delete mock.cursor;
    return tree;
  }
  page();
  const cleanup = mock.effects.map(effect => effect());
  t.after(() => {
    cancel?.();
    cleanup.forEach(fn => fn?.());
    delete globalThis.window;
    delete globalThis.document;
  });
  await new Promise(resolve => setImmediate(resolve));
  return {
    page,
    render() {
      const tree = page();
      cancel?.();
      cancel = mock.effects[1]();
      return renderToStaticMarkup(tree);
    },
    get tick() { return tick; },
  };
}

test("强退后快速重开，守护进程完成恢复时自动解除启动限制，窗口隐藏时不读取", async t => {
  const view = await mountRouting(t, {status:"stopped", restorePending:true});
  const waiting = view.render();
  assert.match(waiting, /disabled="" title="请先恢复系统代理"/);
  assert.doesNotMatch(waiting, /已手动核对/);
  let reads = 0;
  mock.status = () => { reads++; return {status:"ok", data:{status:"stopped", restorePending:false}}; };
  document.hidden = true;
  await view.tick();
  assert.equal(reads, 0);
  document.hidden = false;
  await view.tick();
  assert.equal(reads, 1);
  const ready = view.render();
  assert.doesNotMatch(ready, /恢复系统代理|disabled=""/);
  assert.match(ready, /启动分流/);
  assert.equal(view.tick, undefined);
});

test("VPN 接管、守护异常、规则同步失败或状态读取失败都不会显示已写入系统", async t => {
  const running = {status:"running", pacUrl:"http://127.0.0.1:1234/token/codeshelf.pac?v=0"};
  const view = await mountRouting(t, running);
  assert.match(view.render(), /已写入系统/);
  for (const pacWarning of ["系统代理已被 VPN 接管", "守护进程已退出", "系统 PAC 未同步", "无法确认系统代理"]) {
    mock.status = () => ({status:"ok", data:{...running, pacWarning}});
    await view.tick();
    const html = view.render();
    assert.ok(html.includes(pacWarning));
    assert.doesNotMatch(html, /已写入系统/);
  }
  mock.status = () => ({status:"ok", data:running});
  await view.tick();
  assert.match(view.render(), /已写入系统/);
  mock.status = () => ({status:"error", error:"状态读取失败"});
  await view.tick();
  const failed = view.render();
  assert.match(failed, /状态读取失败/);
  assert.doesNotMatch(failed, /已写入系统/);
  mock.status = () => ({status:"ok", data:running});
  await view.tick();
  assert.match(view.render(), /已写入系统/);
});

test("恢复记录损坏时提示人工核对，取消不操作，确认后只归档记录", async t => {
  const view = await mountRouting(t, {status:"stopped", restorePending:true, restoreDamaged:true});
  const html = view.render();
  assert.match(html, /原网络服务/);
  assert.match(html, /codeshelf\.pac/);
  assert.match(html, /已手动核对/);
  function findSettings(node) {
    if (node.type === ui.PacSettings) return node;
    return Children.toArray(node.props?.children).map(findSettings).find(Boolean);
  }
  const settings = findSettings(view.page());
  let confirmed = false, archived = 0;
  mock.restoreProxy = () => assert.fail("不能继续自动恢复");
  mock.confirmProxyRestored = () => {
    archived++;
    mock.status = () => ({status:"ok", data:{status:"stopped", restorePending:false}});
    return {status:"ok", data:null};
  };
  mock.toast = () => {};
  mock.confirm = options => {
    assert.match(options.description, /保留.*其他代理/);
    assert.match(options.notice, /归档.*不会修改系统代理/);
    return confirmed;
  };
  await settings.props.onRestore();
  assert.equal(archived, 0);
  confirmed = true;
  await settings.props.onRestore();
  assert.equal(archived, 1);
  assert.doesNotMatch(view.render(), /已手动核对|请先手动核对系统代理|disabled=""/);
});

test("手动 PAC 停止提示用户恢复原配置，自动模式不会提示手动操作", async () => {
  mock.state = [];
  mock.effects = [];
  const notices = [];
  mock.toast = (...args) => notices.push(args);
  mock.stop = () => ({status:"ok", data:null});
  mock.status = () => ({status:"ok", data:{status:"stopped"}});
  const control = ui.useRouting();
  await control.stop(false);
  assert.match(notices.at(-1)[2], /手动应用 PAC/);
  await control.stop(true);
  assert.equal(notices.at(-1)[2], undefined);
});

test("安装更新前先恢复代理，恢复失败不会安装或退出，重试无需重新下载", async () => {
  const calls = [];
  mock.update = {
    version: "0.0.2",
    download: async () => { calls.push("download"); },
    install: async () => { calls.push("install"); },
  };
  mock.relaunch = () => { calls.push("relaunch"); };
  mock.stop = () => ({status: "error", error: "恢复代理失败"});
  await assert.rejects(ui.downloadAndInstallUpdate(), /恢复代理失败/);
  assert.deepEqual(calls, ["download"]);
  mock.stop = () => { calls.push("restore"); return {status: "ok", data: null}; };
  await ui.installUpdate();
  assert.deepEqual(calls, ["download", "restore", "install", "relaunch"]);
  calls.length = 0;
  await ui.downloadAndInstallUpdate();
  assert.deepEqual(calls, ["download", "restore", "install", "relaunch"]);
});
