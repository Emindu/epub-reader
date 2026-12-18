//! One authenticated, length-bounded JSON request per loopback connection.
//! Only the desktop webview owns reading state and decides which tools may run.
use serde_json::{json, Value};
use std::{
    fs,
    io::{self, BufRead, BufReader, Read, Write},
    net::{TcpListener, TcpStream},
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        mpsc, Arc, Mutex,
    },
    thread,
    time::Duration,
};
use tauri::{Emitter, Manager};

const LIMIT: u64 = 512 * 1024;
static NEXT: AtomicU64 = AtomicU64::new(1);
type Pending = Arc<Mutex<Option<(u64, mpsc::Sender<Value>)>>>;

struct Session {
    active: Arc<AtomicBool>,
    pending: Pending,
    file: PathBuf,
    owner: String,
}
impl Drop for Session {
    fn drop(&mut self) {
        self.active.store(false, Ordering::Release);
        self.pending.lock().unwrap().take();
        if fs::read_to_string(&self.file).ok().as_ref() == Some(&self.owner) {
            let _ = fs::remove_file(&self.file);
        }
    }
}

#[derive(Default)]
pub struct Connect(Mutex<Option<Session>>);

fn read_line(input: &mut impl BufRead, bound: u64) -> io::Result<String> {
    let mut line = String::new();
    input.take(bound).read_line(&mut line)?;
    if !line.ends_with('\n') {
        return Err(io::ErrorKind::InvalidData.into());
    }
    line.pop();
    Ok(line)
}

fn serve(
    mut stream: TcpStream,
    token: &str,
    active: &AtomicBool,
    pending: &Pending,
    dispatch: &impl Fn(Value) -> bool,
) -> io::Result<()> {
    // On Windows, accepted sockets inherit the listener's nonblocking mode.
    // The client waits for "ready" before sending the request.
    stream.set_nonblocking(false)?;
    stream.set_read_timeout(Some(Duration::from_secs(3)))?;
    stream.set_write_timeout(Some(Duration::from_secs(3)))?;
    let mut reader = BufReader::new(stream.try_clone()?);
    if read_line(&mut reader, 80)? != token {
        return Ok(());
    }
    stream.write_all(b"ready\n")?;
    let request: Value = serde_json::from_str(&read_line(&mut reader, LIMIT)?)?;
    let id = NEXT.fetch_add(1, Ordering::Relaxed);
    let (tx, rx) = mpsc::channel();
    *pending.lock().unwrap() = Some((id, tx));
    if active.load(Ordering::Acquire) && dispatch(json!({"id":id, "request":request})) {
        let answer = rx
            .recv_timeout(Duration::from_secs(20))
            .unwrap_or_else(|_| json!({"error":"Read timed out. Check the app before retrying."}));
        if active.load(Ordering::Acquire) {
            writeln!(stream, "{answer}")?;
        }
    }
    pending.lock().unwrap().take();
    Ok(())
}

#[tauri::command]
pub fn connect_start(
    app: tauri::AppHandle,
    state: tauri::State<Connect>,
    token: Option<String>,
) -> Result<(), String> {
    let mut slot = state.0.lock().unwrap();
    slot.take();
    let Some(token) = token else { return Ok(()) };
    if token.len() != 64 || !token.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err("Invalid Read Connect session".into());
    }
    let path = app
        .path()
        .app_local_data_dir()
        .map_err(|e| e.to_string())?
        .join("connect");
    let active = Arc::new(AtomicBool::new(true));
    let pending = Pending::default();
    let session = start(path, token, active, pending, move |payload| {
        app.emit_to("main", "read-connect-request", payload).is_ok()
    })
    .map_err(|e| e.to_string())?;
    *slot = Some(session);
    Ok(())
}

fn start(
    dir: PathBuf,
    token: String,
    active: Arc<AtomicBool>,
    pending: Pending,
    dispatch: impl Fn(Value) -> bool + Send + 'static,
) -> io::Result<Session> {
    let listener = TcpListener::bind(("127.0.0.1", 0))?;
    listener.set_nonblocking(true)?;
    fs::create_dir_all(&dir)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&dir, fs::Permissions::from_mode(0o700))?;
    }
    let file = dir.join("session.json");
    let owner = json!({"port":listener.local_addr()?.port(), "token":token}).to_string();
    let temp = dir.join(format!("session-{}.tmp", std::process::id()));
    fs::write(&temp, &owner)?;
    fs::rename(temp, &file)?;
    let session = Session {
        active: active.clone(),
        pending: pending.clone(),
        file,
        owner,
    };
    thread::Builder::new()
        .name("read-connect".into())
        .spawn(move || {
            while active.load(Ordering::Acquire) {
                match listener.accept() {
                    Ok((stream, _)) => {
                        let _ = serve(stream, &token, &active, &pending, &dispatch);
                    }
                    Err(_) => thread::sleep(Duration::from_millis(80)),
                }
            }
        })?;
    Ok(session)
}

#[tauri::command]
pub fn connect_reply(state: tauri::State<Connect>, id: u64, result: Value) {
    if let Some(session) = state.0.lock().unwrap().as_ref() {
        if let Some((expected, tx)) = session.pending.lock().unwrap().as_ref() {
            if *expected == id {
                let _ = tx.send(result);
            }
        }
    }
}

pub fn stop(app: &tauri::AppHandle) {
    app.state::<Connect>().0.lock().unwrap().take();
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn authenticates_and_revokes() {
        let dir = std::env::temp_dir().join(format!("read-connect-test-{}", std::process::id()));
        let pending = Pending::default();
        let reply = pending.clone();
        let s = start(
            dir.clone(),
            "abc".into(),
            Arc::new(AtomicBool::new(true)),
            pending,
            move |msg| {
                reply
                    .lock()
                    .unwrap()
                    .as_ref()
                    .unwrap()
                    .1
                    .send(msg["request"].clone())
                    .unwrap();
                true
            },
        )
        .unwrap();
        let info: Value = serde_json::from_str(&s.owner).unwrap();
        let addr = ("127.0.0.1", info["port"].as_u64().unwrap() as u16);
        let mut invalid = TcpStream::connect(addr).unwrap();
        invalid.write_all(b"bad\n").unwrap();
        let mut buf = [0; 8];
        assert_eq!(invalid.read(&mut buf).unwrap(), 0);
        let mut valid = TcpStream::connect(addr).unwrap();
        valid.write_all(b"abc\n").unwrap();
        let mut greeting = [0; 6];
        valid.read_exact(&mut greeting).unwrap();
        assert_eq!(&greeting, b"ready\n");
        thread::sleep(Duration::from_millis(40));
        valid.write_all(b"123\n").unwrap();
        let mut answer = String::new();
        valid.read_to_string(&mut answer).unwrap();
        assert_eq!(answer, "123\n");
        drop(s);
        assert!(!dir.join("session.json").exists());
        let _ = fs::remove_dir(dir);
    }
}
