// 只在自动 PAC 会话期间运行。独立进程组 + 私有管道，不轮询 PID，不安装系统服务。
use super::{path, pending, recover_owned, AppResult};
use std::{
    fs::{File, OpenOptions},
    io::{self, BufRead, Read, Write},
};

const ARG: &str = "--codeshelf-pac-guard";
const READY: u8 = b'R';
const STOP: u8 = b'S';

pub(super) struct Lock {
    _file: File,
}

#[cfg(unix)]
impl Drop for Lock {
    fn drop(&mut self) {
        use std::os::fd::AsRawFd;
        // 并发 fork 的子进程可能在 exec 前仍持有副本。显式解锁让下一次恢复立即可用。
        if unsafe { libc::flock(self._file.as_raw_fd(), libc::LOCK_UN) } != 0 {
            log::warn!("释放 PAC 文件锁失败：{}", io::Error::last_os_error());
        }
    }
}

// 锁文件不随 JSON 的原子替换而变化。进程被杀后内核释放锁，无需清理 PID 文件。
// 守护进程持锁到恢复结束，防止快速重启时旧进程删除新会话的恢复记录。
pub(super) fn lock() -> AppResult<Lock> {
    let mut options = OpenOptions::new();
    options.write(true).create(true).truncate(false);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        options.share_mode(0);
    }
    let file = options.open(path()?.with_extension("lock"))?;
    #[cfg(unix)]
    {
        use std::os::fd::AsRawFd;
        if unsafe { libc::flock(file.as_raw_fd(), libc::LOCK_EX | libc::LOCK_NB) } != 0 {
            return Err(io::Error::last_os_error().into());
        }
    }
    Ok(Lock { _file: file })
}

pub(crate) fn run_proxy_guard() -> bool {
    if std::env::args_os().nth(1).as_deref() != Some(ARG.as_ref()) {
        return false;
    }
    // Unix 会向刚失去父进程的已暂停进程组发送 SIGHUP 和 SIGCONT。
    // 仅此子进程忽略挂断，恢复调度后仍由管道 EOF 触发清理。
    #[cfg(unix)]
    if unsafe { libc::signal(libc::SIGHUP, libc::SIG_IGN) } == libc::SIG_ERR {
        eprintln!("无法设置 PAC 守护进程信号：{}", io::Error::last_os_error());
        std::process::exit(1);
    }
    if let Err(error) = watch(io::stdin().lock(), io::stdout().lock()) {
        eprintln!("PAC 守护进程退出：{error}");
        std::process::exit(1);
    }
    true
}

fn watch(mut input: impl BufRead, mut output: impl Write) -> AppResult<()> {
    // 地址只经父子管道传递，子进程不接受外部指定的数据目录或代理恢复值。
    let mut url = String::new();
    input.by_ref().take(128).read_line(&mut url)?;
    let url = url.strip_suffix('\n').ok_or("缺少 PAC 会话地址")?;
    if !super::super::pac::is_local_url(url) {
        return Err("无效的 PAC 会话地址".into());
    }
    let _lock = lock()?;
    if pending()? {
        return Err("仍有待恢复的系统代理".into());
    }
    output.write_all(&[READY])?;
    output.flush()?;
    // 正常停止先由主进程恢复，再发送 STOP。崩溃、强退时内核关闭管道写端。
    let mut command = [0];
    match input.read(&mut command) {
        Ok(1) if command[0] == STOP => Ok(()),
        Ok(0) => recover_owned(Some(url)),
        Err(e) if e.kind() == io::ErrorKind::BrokenPipe => recover_owned(Some(url)),
        Err(e) => Err(e.into()),
        _ => Err("无效的 PAC 守护命令".into()),
    }
}

pub(in super::super) struct Guard {
    #[cfg(not(test))]
    child: tokio::process::Child,
    #[cfg(test)]
    _lock: Lock,
}

#[cfg(not(test))]
impl Guard {
    pub(in super::super) fn alive(&mut self) -> bool {
        matches!(self.child.try_wait(), Ok(None))
    }

    pub(super) async fn start(url: &str) -> AppResult<Self> {
        use std::{process::Stdio, time::Duration};
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let mut command = tokio::process::Command::new(std::env::current_exe()?);
        command
            .arg(ARG)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped());
        crate::process_guard::configure(&mut command);
        // 不启用 kill_on_drop。主进程意外关闭管道时，子进程仍需独立完成恢复。
        let mut child = command.spawn()?;
        let input = child.stdin.as_mut().ok_or("无法打开守护进程管道")?;
        input.write_all(format!("{url}\n").as_bytes()).await?;
        let mut output = child.stdout.take().ok_or("无法读取守护进程状态")?;
        match tokio::time::timeout(Duration::from_secs(10), output.read_u8()).await {
            Ok(Ok(READY)) => Ok(Self { child }),
            result => {
                let _ = child.kill().await;
                match result {
                    Err(_) => Err("PAC 守护进程启动超时".into()),
                    Ok(Err(e)) => Err(e.into()),
                    _ => Err("PAC 守护进程未就绪".into()),
                }
            }
        }
    }

    pub(super) async fn disarm(mut self) {
        use tokio::io::AsyncWriteExt;
        if let Some(mut input) = self.child.stdin.take() {
            if let Err(e) = input.write_all(&[STOP]).await {
                log::warn!("PAC 守护进程管道已断开：{e}");
            }
        }
        // 主进程已完成恢复尝试，不能因子进程被挂起而卡住停止或退出。
        match tokio::time::timeout(std::time::Duration::from_secs(3), self.child.wait()).await {
            Ok(Ok(_)) => {}
            Ok(Err(e)) => log::warn!("等待 PAC 守护进程退出失败：{e}"),
            Err(_) => {
                if let Err(e) = self.child.kill().await {
                    log::warn!("停止 PAC 守护进程失败：{e}");
                }
            }
        }
    }
}

// libtest 的入口和存储目录都不同于桌面进程。常规单测模拟持锁，管道协议另测。
#[cfg(test)]
impl Guard {
    pub(in super::super) fn alive(&mut self) -> bool {
        true
    }

    pub(super) async fn start(_: &str) -> AppResult<Self> {
        Ok(Self { _lock: lock()? })
    }

    pub(super) async fn disarm(self) {}
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::toolbox::{network_routing::system_proxy::*, tunnel_store};
    use crate::storage;
    use std::io::{pipe, BufReader};

    const URL: &str = "http://127.0.0.1:2222/0123456789abcdef0123456789abcdef/codeshelf.pac?v=0";

    #[cfg(unix)]
    #[tokio::test]
    async fn duplicate_descriptor_does_not_delay_the_next_recovery() {
        let _guard = tunnel_store::tests::COMMANDS.lock().await;
        config().unwrap().ensure_dirs().unwrap();
        let owner = lock().unwrap();
        // 模拟同时启动的其他子进程在 exec 前暂时持有同一个文件描述。
        let inherited = owner._file.try_clone().unwrap();
        assert!(lock().is_err());
        drop(owner);
        let next = lock().unwrap();
        drop(inherited);
        assert!(lock().is_err());
        drop(next);
    }

    fn armed() -> (io::PipeWriter, std::thread::JoinHandle<AppResult<()>>) {
        let (read, mut parent) = pipe().unwrap();
        let (mut reply, write) = pipe().unwrap();
        let worker = std::thread::spawn(move || watch(BufReader::new(read), write));
        writeln!(parent, "{URL}").unwrap();
        let mut ready = [0];
        if let Err(error) = reply.read_exact(&mut ready) {
            drop(parent);
            panic!(
                "守护进程未就绪：{error}，退出结果：{:?}",
                worker.join().unwrap()
            );
        }
        assert_eq!(ready, [READY]);
        (parent, worker)
    }

    #[tokio::test]
    async fn closed_pipe_recovers_both_sides_of_refresh_and_excludes_startup() {
        let _guard = tunnel_store::tests::COMMANDS.lock().await;
        config().unwrap().ensure_dirs().unwrap();
        for after_write in [false, true] {
            let (parent, worker) = armed();
            apply(None, URL.into()).unwrap();
            let next = URL.replace("v=0", "v=1");
            let plan = prepare(Some(URL.into()), next).unwrap();
            if after_write {
                commit(plan).unwrap();
            } else {
                storage::save_json_atomic(&path().unwrap(), &plan.0, "测试恢复记录").unwrap();
            }
            assert!(recover().is_err());
            assert!(pending().unwrap());
            drop(parent);
            worker.join().unwrap().unwrap();
            assert!(!pending().unwrap());
            assert_eq!(platform::read("").unwrap(), Settings::default());
        }
    }

    #[tokio::test]
    async fn stop_or_foreign_session_never_undo_a_new_lease() {
        let _guard = tunnel_store::tests::COMMANDS.lock().await;
        config().unwrap().ensure_dirs().unwrap();
        for stop in [false, true] {
            let (mut parent, worker) = armed();
            let other = URL.replace("0123", "ffff");
            apply(None, other.clone()).unwrap();
            if stop {
                parent.write_all(&[STOP]).unwrap();
            }
            drop(parent);
            assert_eq!(worker.join().unwrap().is_ok(), stop);
            assert_eq!(platform::read("").unwrap().url, Some(other));
            assert!(pending().unwrap());
            recover().unwrap();
        }
    }

    #[tokio::test]
    async fn no_proxy_write_without_guard_and_no_recovery_before_commit() {
        let _guard = tunnel_store::tests::COMMANDS.lock().await;
        config().unwrap().ensure_dirs().unwrap();
        let (parent, worker) = armed();
        assert!(install(URL.into()).await.is_err());
        assert!(!pending().unwrap());
        assert_eq!(platform::read("").unwrap(), Settings::default());
        drop(parent);
        worker.join().unwrap().unwrap();
    }
}
