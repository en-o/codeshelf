// 代理恢复属于当前机器，不能随 data 目录的备份切换。主记录和副本都写好后才改系统。
use super::{config, AppResult, Lease};
use crate::storage;
use std::{
    fs,
    io::ErrorKind,
    path::{Path, PathBuf},
};

const NAME: &str = ".routing-pac.json";
const DAMAGED: &str = "系统 PAC 恢复记录损坏，无法确认地址归属。请在网络分流页核对原代理设置。";

pub(super) fn path() -> AppResult<PathBuf> {
    Ok(config()?.data_dir.with_file_name(NAME))
}

fn paths() -> AppResult<[PathBuf; 2]> {
    let primary = path()?;
    let backup = primary.with_extension("backup.json");
    Ok([primary, backup])
}

pub(in super::super) fn pending() -> AppResult<bool> {
    let [primary, backup] = paths()?;
    Ok(primary.try_exists()?
        || backup.try_exists()?
        || config()?.data_dir.join(NAME).try_exists()?)
}

// 只在跨进程锁内迁出早期版本的恢复记录。不能拿备份中的旧记录覆盖当前会话。
pub(super) fn adopt_legacy() -> AppResult<()> {
    let legacy = config()?.data_dir.join(NAME);
    if legacy.try_exists()? {
        let [primary, backup] = paths()?;
        if primary.try_exists()? || backup.try_exists()? {
            return Err("检测到两次分流的恢复记录，请检查系统代理".into());
        }
        fs::rename(legacy, primary)?;
    }
    Ok(())
}

pub(super) fn save(lease: &Lease) -> AppResult<()> {
    for file in paths()? {
        storage::save_json_atomic(&file, lease, "系统 PAC 恢复记录")?;
    }
    Ok(())
}

enum Record {
    Missing,
    Damaged,
    Valid(Lease),
}

fn read(file: &Path) -> AppResult<Record> {
    let bytes = match fs::read(file) {
        Ok(bytes) => bytes,
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok(Record::Missing),
        Err(e) => return Err(e.into()),
    };
    // 不使用会把坏文件立刻移走的普通配置读取器。损坏必须持续可见，不能等同于已恢复。
    match serde_json::from_slice::<Lease>(&bytes) {
        Ok(lease) if lease.valid() => Ok(Record::Valid(lease)),
        _ => Ok(Record::Damaged),
    }
}

pub(in super::super) fn recovery_status() -> AppResult<(bool, bool)> {
    let (valid, damaged) = inspect()?;
    let pending =
        valid.is_some() || !damaged.is_empty() || config()?.data_dir.join(NAME).try_exists()?;
    Ok((pending, valid.is_none() && !damaged.is_empty()))
}

pub(super) fn check_session(target: &str, url: &str) -> AppResult<()> {
    let (valid, _) = inspect()?;
    let lease = valid.ok_or("未找到有效的 PAC 恢复记录。")?;
    if lease.target != target || lease.url != url || lease.restoring {
        return Err("当前网络服务或 PAC 会话已变化。".into());
    }
    Ok(())
}

// 归档损坏原件，只能在另有可用记录或用户已确认手动恢复后移走最后一份。
fn archive(file: &Path) -> AppResult<()> {
    fs::rename(
        file,
        file.with_extension(format!("corrupt-{}", chrono::Utc::now().format("%s%f"))),
    )?;
    Ok(())
}

fn inspect() -> AppResult<(Option<Lease>, Vec<PathBuf>)> {
    let mut valid = None;
    let mut damaged = Vec::new();
    for file in paths()? {
        match read(&file)? {
            Record::Valid(lease) if valid.is_none() => valid = Some(lease),
            Record::Damaged => damaged.push(file),
            _ => {}
        }
    }
    Ok((valid, damaged))
}

pub(super) fn load() -> AppResult<Lease> {
    let (valid, damaged) = inspect()?;
    let lease = valid.ok_or(DAMAGED)?;
    for file in damaged {
        archive(&file)?;
    }
    Ok(lease)
}

pub(super) fn confirm_damaged() -> AppResult<()> {
    let _lock = super::guard::lock()?;
    adopt_legacy()?;
    if !recovery_status()?.1 {
        return Err("恢复记录已变化，请重新检查系统代理".into());
    }
    for file in paths()? {
        if matches!(read(&file)?, Record::Damaged) {
            archive(&file)?;
        }
    }
    Ok(())
}

pub(super) fn clear() -> AppResult<()> {
    // 若中途退出，优先保留版本最新的主记录。
    for file in paths()?.iter().rev() {
        match fs::remove_file(file) {
            Ok(()) => {}
            Err(e) if e.kind() == ErrorKind::NotFound => {}
            Err(e) => return Err(e.into()),
        }
    }
    Ok(())
}
