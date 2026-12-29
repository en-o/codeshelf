import cli from "@tauri-apps/cli";

// 打包器在 Rust 程序启动前决定安装目录、文件名和系统集成。
// 参数分隔符之后属于 cargo 或应用本身，不能把配置追加到那里。
const args = process.argv.slice(2);
const separator = args.indexOf("--");
const end = separator < 0 ? args.length : separator;
const options = args.slice(0, end);
const command = options.find(arg => !arg.startsWith("-"));
const debug = options.includes("--debug") || options.includes("-d");
if (command === "dev" || (debug && ["build", "bundle"].includes(command))) {
  args.splice(end, 0, "--config", "src-tauri/tauri.dev.conf.json");
}

await cli.run(args, "npm run tauri");
