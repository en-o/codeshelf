// 直接运行 tauri build/bundle --debug 会绕过 npm 的开发配置。
// 禁止用正式版的安装目录和卸载钩子包装调试程序。
if (process.env.TAURI_ENV_DEBUG === "true") {
  console.error("调试包缺少开发版配置，请使用 npm run tauri build -- --debug");
  process.exit(1);
}
