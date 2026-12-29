import { getIdentifier } from "@tauri-apps/api/app";
import { isTauri } from "@tauri-apps/api/core";

// 调试包也会使用生产构建的前端。以桌面端的应用标识为准，React 挂载前只读取一次。
export let isDevApp = true;

export async function initAppProfile() {
  if (!isTauri()) return;
  const identifier = await getIdentifier();
  if (identifier !== "com.codeshelf.desktop" && identifier !== "com.codeshelf.desktop.dev") {
    throw new Error(`无法识别应用标识 ${identifier}`);
  }
  isDevApp = identifier === "com.codeshelf.desktop.dev";
}

export function appName() {
  return isDevApp ? "CodeShelf Dev" : "CodeShelf";
}
