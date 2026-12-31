import { invoke } from "@tauri-apps/api/core";

export type VaultEntryKind = "bookmark" | "secret";
export type VaultLockMode = "none" | "global" | "custom";

export interface VaultStatus {
  hasMasterPassword: boolean;
  unlocked: boolean;
  autoLockSecs: number;
  clipboardClearSecs: number;
  unlockedRemainingSecs?: number | null;
}

export interface VaultExtraField {
  label: string;
  value: string;
}

export interface VaultSecretPayload {
  username: string;
  password: string;
  privateNote: string;
  extraFields: VaultExtraField[];
}

export interface VaultEntrySummary {
  id: string;
  kind: VaultEntryKind;
  title: string;
  url?: string | null;
  group: string;
  tags: string[];
  note?: string | null;
  isFavorite: boolean;
  sortOrder: number;
  hasSecret: boolean;
  lockMode: VaultLockMode;
  createdAt: string;
  updatedAt: string;
}

export interface VaultEntryInput {
  id?: string | null;
  kind: VaultEntryKind;
  title: string;
  url?: string | null;
  group?: string | null;
  tags: string[];
  note?: string | null;
  isFavorite?: boolean | null;
  lockMode: VaultLockMode;
  secret?: VaultSecretPayload | null;
  customPassword?: string | null;
  oldCustomPassword?: string | null;
}

export function vaultGetStatus(): Promise<VaultStatus> {
  return invoke("vault_get_status");
}

export function vaultSetupMasterPassword(password: string): Promise<VaultStatus> {
  return invoke("vault_setup_master_password", { password });
}

export function vaultUnlock(password: string): Promise<VaultStatus> {
  return invoke("vault_unlock", { password });
}

export function vaultLock(): Promise<VaultStatus> {
  return invoke("vault_lock");
}

export function vaultChangeMasterPassword(
  oldPassword: string,
  newPassword: string,
): Promise<VaultStatus> {
  return invoke("vault_change_master_password", { oldPassword, newPassword });
}

export function vaultResetMasterPassword(newPassword: string): Promise<VaultStatus> {
  return invoke("vault_reset_master_password", { newPassword });
}

export function vaultUpdateSettings(
  autoLockSecs: number,
  clipboardClearSecs: number,
): Promise<VaultStatus> {
  return invoke("vault_update_settings", { autoLockSecs, clipboardClearSecs });
}

export function vaultListEntries(): Promise<VaultEntrySummary[]> {
  return invoke("vault_list_entries");
}

export function vaultGetGroupOrder(): Promise<string[]> {
  return invoke("vault_get_group_order");
}

export function vaultReorderGroups(groupOrder: string[]): Promise<string[]> {
  return invoke("vault_reorder_groups", { groupOrder });
}

export function vaultReorderEntries(group: string, orderedIds: string[]): Promise<void> {
  return invoke("vault_reorder_entries", { group, orderedIds });
}

export function vaultMoveEntries(ids: string[], targetGroup: string): Promise<number> {
  return invoke("vault_move_entries", { ids, targetGroup });
}

export function vaultSaveEntry(input: VaultEntryInput): Promise<VaultEntrySummary> {
  return invoke("vault_save_entry", { input });
}

export function vaultDeleteEntry(id: string): Promise<void> {
  return invoke("vault_delete_entry", { id });
}

export function vaultToggleFavorite(id: string): Promise<VaultEntrySummary> {
  return invoke("vault_toggle_favorite", { id });
}

export function vaultRevealSecret(
  id: string,
  customPassword?: string,
): Promise<VaultSecretPayload> {
  return invoke("vault_reveal_secret", {
    id,
    customPassword: customPassword ?? null,
  });
}

export function vaultCopySecret(
  id: string,
  field: string,
  customPassword?: string,
): Promise<number> {
  return invoke("vault_copy_secret", {
    id,
    field,
    customPassword: customPassword ?? null,
  });
}

export function vaultExportBookmarks(): Promise<string> {
  return invoke("vault_export_bookmarks");
}

export function vaultExportEncrypted(): Promise<string> {
  return invoke("vault_export_encrypted");
}

export function vaultImportBookmarks(json: string): Promise<number> {
  return invoke("vault_import_bookmarks", { json });
}

/** 密码学安全随机强密码生成器（优先 crypto.getRandomValues） */
export function generateStrongPassword(
  length = 16,
  options = { upper: true, lower: true, digits: true, symbols: true },
): string {
  const pools: string[] = [];
  if (options.upper) pools.push("ABCDEFGHJKLMNPQRSTUVWXYZ");
  if (options.lower) pools.push("abcdefghijkmnopqrstuvwxyz");
  if (options.digits) pools.push("23456789");
  if (options.symbols) pools.push("!@#$%^&*_-+=");
  if (pools.length === 0) pools.push("abcdefghijkmnopqrstuvwxyz23456789");

  const all = pools.join("");
  const randInt = (max: number) => {
    const arr = new Uint32Array(1);
    crypto.getRandomValues(arr);
    return arr[0] % max;
  };

  const chars: string[] = pools.map((p) => p[randInt(p.length)]);
  while (chars.length < length) {
    chars.push(all[randInt(all.length)]);
  }
  for (let i = chars.length - 1; i > 0; i--) {
    const j = randInt(i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  return chars.join("");
}
