// node --test tests/updater.test.mjs
// 真实更新服务和两个组件共用同一份模块状态。更新、重启、IPC 全部由内存桩接管。
import test from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { Children, isValidElement } from "react";
import * as jsx from "react/jsx-runtime";
import { renderToStaticMarkup } from "react-dom/server";
import * as icons from "lucide-react";

const bundle = await build({
  stdin: {
    contents: `
      export * from "@/services/updater";
      export {UpdateSettings} from "@/pages/Settings/UpdateSettings";
      export {UpdateNotification} from "./src/components/ui/UpdateNotification";`,
    resolveDir: process.cwd(),
  },
  external: ["@tauri-apps/*", "@/bindings", "@/utils/appProfile", "@/stores/*", "@/components/ui",
    "@/components/ui/Toast", "@/components/ui/ArchMismatchDialog", "react", "react/jsx-runtime", "lucide-react"],
  bundle: true, write: false, platform: "node", format: "cjs", jsx: "automatic",
});
const load = new Function("module", "require", "setTimeout", "console", bundle.outputFiles[0].text);
const tick = () => new Promise(resolve => setImmediate(resolve));

function fixture({portable = false, local = "1.0.0", dev = false} = {}) {
  const calls = [], notices = [];
  const mock = {
    calls, notices,
    version: "1.0.1",
    stop: async () => ({status: "ok"}),
    download: async () => {},
    install: async () => {},
  };
  let hooks;
  const toast = {showToast: (...args) => notices.push(args)};
  const stubs = {
    react: {
      useEffect: fn => { if (hooks.mounting) hooks.effects.push(fn); },
      useState(initial) {
        const {values} = hooks;
        const i = hooks.index++;
        if (hooks.mounting) values[i] = initial;
        return [values[i], value => { values[i] = typeof value === "function" ? value(values[i]) : value; }];
      },
    },
    "react/jsx-runtime": jsx,
    "lucide-react": icons,
    "@/components/ui": toast,
    "@/components/ui/Toast": toast,
    "@/components/ui/ArchMismatchDialog": {},
    "@/stores/settingsStore": {useSettingsStore: select => select({autoUpdate: true})},
    "@/utils/appProfile": {isDevApp: dev},
    "@/bindings": {commands: {routingStop: () => { calls.push("stop"); return mock.stop(); }}},
    "@tauri-apps/api/app": {getVersion: async () => local},
    "@tauri-apps/api/core": {invoke: async () => ({mismatch: false})},
    "@tauri-apps/api/path": {resolveResource: async name => name},
    "@tauri-apps/plugin-fs": {exists: async () => portable},
    "@tauri-apps/plugin-shell": {open: () => assert.fail("不应打开浏览器")},
    "@tauri-apps/plugin-process": {relaunch: () => calls.push("relaunch")},
    "@tauri-apps/plugin-updater": {check: async () => {
      calls.push("check");
      const version = mock.version;
      return {
        version, currentVersion: local,
        download() { calls.push("download"); return mock.download(); },
        install() { calls.push("install"); return mock.install(); },
      };
    }},
  };
  const mod = {};
  load(mod, name => {
    assert.ok(Object.hasOwn(stubs, name), `未模拟的模块 ${name}`);
    return stubs[name];
  }, fn => fn(), {warn() {}, log() {}, error() {}});
  return {mock, service: mod.exports, async mount(name) {
    const state = {effects: [], values: [], mounting: true};
    function render() {
      hooks = state;
      hooks.index = 0;
      const element = mod.exports[name]({});
      hooks.mounting = false;
      return element;
    }
    function button(label) {
      function find(element) {
        if (!isValidElement(element)) return;
        if (element.type === "button" && renderToStaticMarkup(element).includes(label)) return element;
        return Children.toArray(element.props.children).map(find).find(Boolean);
      }
      return find(render());
    }
    render();
    for (const effect of state.effects) effect();
    await tick();
    return {
      html: () => renderToStaticMarkup(render()),
      async click(label) {
        const target = button(label);
        assert.ok(target && !target.props.disabled, `没有可点击的「${label}」`);
        await target.props.onClick();
        await tick();
      },
    };
  }};
}

for (const name of ["UpdateSettings", "UpdateNotification"]) {
  test(`${name} 显示 PAC 恢复错误，直接重试安装且不重新下载`, async () => {
    const {mock, mount} = fixture();
    mock.stop = async () => ({status: "error", error: "恢复代理失败，缺少权限"});
    const page = await mount(name);
    if (name === "UpdateSettings") {
      await page.click("检查更新");
      await page.click("下载并安装更新");
    } else {
      await page.click("立即安装并重启");
      assert.match(mock.notices.at(-1)[2], /缺少权限/);
      assert.doesNotMatch(page.html(), /前往下载页面/);
    }
    assert.match(page.html(), /缺少权限.*网络分流.*重试安装/);
    assert.deepEqual(mock.calls, ["check", "download", "stop"]);
    mock.stop = async () => ({status: "ok"});
    await page.click("重试安装并重启");
    assert.deepEqual(mock.calls, ["check", "download", "stop", "stop", "install", "relaunch"]);
  });
}

test("同版复查和两个入口同时重试共用一次安装，第二次清理失败仍可重试", async () => {
  const {mock, service} = fixture();
  mock.stop = async () => { throw "无法调用分流清理"; };
  await assert.rejects(service.downloadAndInstallUpdate(), service.UpdateRoutingError);
  await service.checkForUpdates();
  const retries = await Promise.allSettled([service.installUpdate(), service.downloadAndInstallUpdate()]);
  assert.ok(retries.every(r => r.status === "rejected" && r.reason instanceof service.UpdateRoutingError));
  mock.stop = async () => ({status: "ok"});
  await Promise.all([service.downloadAndInstallUpdate(), service.installUpdate()]);
  assert.deepEqual(mock.calls, ["check", "download", "stop", "check", "stop", "stop", "install", "relaunch"]);
});

test("另一个入口发现新版本后，旧通知不能安装不同的版本", async () => {
  const {mock, service} = fixture();
  await service.downloadUpdate();
  mock.version = "1.0.2";
  await service.checkForUpdates();
  await service.downloadUpdate();
  await assert.rejects(service.installUpdate("1.0.1"), /版本已变化/);
  assert.deepEqual(mock.calls, ["check", "download", "check", "download"]);
});

test("下载或等待系统代理恢复时版本发生变化，禁止继续安装旧版", async () => {
  for (const stage of ["download", "stop"]) {
    const {mock, service} = fixture();
    mock[stage] = async () => {
      mock.version = "1.0.2";
      await service.checkForUpdates();
      return {status: "ok"};
    };
    await assert.rejects(service.downloadAndInstallUpdate(), /版本已变化/);
    assert.ok(!mock.calls.includes("install"));
    assert.ok(!mock.calls.includes("relaunch"));
  }
});

test("下载和安装器错误保留手动下载提示，不显示分流重试按钮", async () => {
  for (const failure of ["download", "install"]) {
    const {mock, mount, service} = fixture();
    mock[failure] = async () => { throw new Error("fixture"); };
    const page = await mount("UpdateNotification");
    if (failure === "install") await page.click("立即安装并重启");
    assert.match(page.html(), /前往下载页面/);
    assert.doesNotMatch(page.html(), /重试安装|网络分流/);
    assert.ok(!mock.calls.includes("relaunch"));
    mock[failure] = async () => {};
    await service.downloadAndInstallUpdate();
    assert.deepEqual(mock.calls.slice(-4), ["download", "stop", "install", "relaunch"]);
  }
});

test("便携版、开发版和跨渠道更新不会触发下载或分流清理", async () => {
  for (const options of [{portable: true}, {dev: true}, {local: "1.0.0-1"}]) {
    const {mock, service} = fixture(options);
    assert.ok(!(await service.silentCheckForUpdates())?.available);
    await assert.rejects(service.downloadAndInstallUpdate());
    assert.deepEqual(mock.calls, options.local ? ["check", "check"] : []);
  }
});
