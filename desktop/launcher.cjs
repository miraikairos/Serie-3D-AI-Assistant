"use strict";
// Windows development launcher. Starts only missing local services and owns
// only the processes it creates. No dependency or model downloads.
const fs = require("node:fs");
const path = require("node:path");
const net = require("node:net");
const { spawn, spawnSync } = require("node:child_process");
const { createHash } = require("node:crypto");

const root = path.resolve(__dirname, "..");
const appData = process.env.LOCALAPPDATA || process.env.TEMP || root;
const logDir = path.join(appData, "SerieLauncher", createHash("sha256").update(root.toLowerCase()).digest("hex").slice(0, 10));
const lockPath = path.join(logDir, "launcher.pid");
const logPath = path.join(logDir, "launcher.log");
const owned = [];
let locked = false, stopping = false;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function log(message) {
  const line = new Date().toISOString() + " " + message;
  console.log(line);
  try { fs.appendFileSync(logPath, line + "\n"); } catch {}
}
function acquire() {
  fs.mkdirSync(logDir, { recursive: true });
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = fs.openSync(lockPath, "wx");
      try { fs.writeFileSync(fd, String(process.pid)); } finally { fs.closeSync(fd); }
      locked = true;
      return true;
    } catch (e) {
      if (e.code !== "EEXIST") throw e;
      let pid;
      try { pid = Number(fs.readFileSync(lockPath, "utf8").trim()); } catch {}
      if (Number.isInteger(pid) && pid > 0) {
        try { process.kill(pid, 0); return false; } catch (error) {
          if (error.code !== "ESRCH") return false;
        }
      } else {
        // A second launcher may have just created the lock and not written yet.
        return false;
      }
      try { fs.unlinkSync(lockPath); } catch (error) { if (error.code !== "ENOENT") throw error; }
    }
  }
  return false;
}

function cleanup() {
  if (stopping) return;
  stopping = true;
  for (const { child, label } of [...owned].reverse()) {
    if (child.pid && child.exitCode === null && child.signalCode === null) {
      log("Stopping launcher-owned " + label);
      // Next/Electron can create descendants. Do not stop by image name.
      if (process.platform === "win32") {
        spawnSync("taskkill.exe", ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore", timeout: 10000 });
      } else {
        try { child.kill(); } catch {}
      }
    }
  }
  if (locked) {
    try { if (fs.readFileSync(lockPath, "utf8").trim() === String(process.pid)) fs.unlinkSync(lockPath); } catch {}
    locked = false;
  }
}
function launch(label, exe, args, cwd, visible = false) {
  const out = fs.openSync(path.join(logDir, label + ".log"), "w");
  let child;
  try {
    child = spawn(exe, args, { cwd, windowsHide: !visible, stdio: ["ignore", out, out], env: { ...process.env, PYTHONUNBUFFERED: "1" } });
  } finally { fs.closeSync(out); }
  const entry = { child, label, error: null };
  child.once("error", e => { entry.error = e; log(label + ": " + e.message); });
  owned.push(entry);
  log("Starting " + label);
  return entry;
}
function portOpen(port, host = "127.0.0.1") {
  return new Promise(resolve => {
    const socket = net.createConnection({ port, host });
    const done = value => { socket.destroy(); resolve(value); };
    socket.setTimeout(700);
    socket.once("connect", () => done(true));
    socket.once("error", () => done(false));
    socket.once("timeout", () => done(false));
  });
}
async function waitFor(label, probe, entry, timeout) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    if (stopping) throw Error("Launcher stopped.");
    if (entry?.error) throw entry.error;
    if (entry && (entry.child.exitCode !== null || entry.child.signalCode !== null)) throw Error(label + " exited. Check " + entry.label + ".log.");
    if (await probe()) { log(label + " ready"); return; }
    await sleep(750);
  }
  throw Error(label + " did not become ready. Check its log in " + logDir);
}
function readSetting(name) {
  if (process.env[name]) return process.env[name].trim();
  try {
    const line = fs.readFileSync(path.join(root, ".env.local"), "utf8").split(/\r?\n/).find(l => l.trimStart().startsWith(name + "="));
    if (line) return line.slice(line.indexOf("=") + 1).trim().replace(/^["']|["']$/g, "");
  } catch {}
  return "";
}
function findVoice(name, env) {
  for (const dir of [path.join(root, "..", "kokoro-native"), path.join(root, "services", "kokoro-native")]) {
    const script = path.join(dir, name);
    const python = path.join(dir, env, "Scripts", "python.exe");
    if (fs.existsSync(script) && fs.existsSync(python)) return { dir, script, python };
  }
  return null;
}
async function startVoice(label, port, name, env, required) {
  if (await portOpen(port)) { log("Reusing service listening on port " + port + " (" + label + ")"); return; }
  const v = findVoice(name, env);
  if (!v) {
    const message = label + " installation missing. Expected " + name + " and " + env + " in kokoro-native.";
    if (required) throw Error(message);
    log("Warning: " + message);
    return;
  }
  const entry = launch(label, v.python, [v.script], v.dir);
  try { await waitFor(label, () => portOpen(port), entry, required ? 180000 : 30000); }
  catch (e) { if (required) throw e; log("Warning: " + e.message); }
}
function locateOllama() {
  const local = process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, "Programs", "Ollama", "ollama.exe");
  if (local && fs.existsSync(local)) return local;
  const found = spawnSync("where.exe", ["ollama.exe"], { encoding: "utf8", windowsHide: true, timeout: 5000 });
  return found.status === 0 ? found.stdout.split(/\r?\n/).map(x => x.trim()).find(Boolean) : null;
}
async function startOllama() {
  const mode = readSetting("SERIE_CHAT_MODE").toLowerCase();
  if (!["local", "hybrid"].includes(mode)) return;
  if (await portOpen(11434)) { log("Reusing Ollama on port 11434"); return; }
  const exe = locateOllama();
  if (!exe) {
    if (mode === "local") throw Error("Ollama is not installed or running. Install it and pull qwen2.5:0.5b first.");
    log("Warning: Ollama not found. Cloud chat may still work.");
    return;
  }
  const entry = launch("ollama", exe, ["serve"], root);
  try { await waitFor("Ollama", () => portOpen(11434), entry, 45000); }
  catch (e) { if (mode === "local") throw e; log("Warning: " + e.message); }
}
async function nextProbe() {
  // Check the actual app title rather than reusing any arbitrary web server.
  try {
    const response = await fetch("http://localhost:3000/", { signal: AbortSignal.timeout(60000), redirect: "error", cache: "no-store" });
    if (!response.ok) return false;
    const html = await response.text();
    return html.includes("Serie | AI Companion");
  } catch { return false; }
}
async function startNext() {
  const existing = await portOpen(3000, "localhost");
  let entry;
  if (existing) {
    log("Port 3000 is already in use; verifying it is Serie.");
  } else {
    const cli = path.join(root, "node_modules", "next", "dist", "bin", "next");
    if (!fs.existsSync(cli)) throw Error("Next.js is missing. Run npm install in anime-assistant.");
    entry = launch("next", process.execPath, [cli, "dev", "--hostname", "localhost", "--port", "3000"], root);
    await waitFor("Next.js port", () => portOpen(3000, "localhost"), entry, 120000);
  }
  await waitFor("Serie web app", nextProbe, entry, existing ? 90000 : 240000);
}
async function main() {
  if (process.platform !== "win32") throw Error("This launcher is for Windows.");
  if (!acquire()) { console.log("Serie launcher is already running. Use the tray icon."); return; }
  fs.writeFileSync(logPath, "");
  log("Serie startup. Logs: " + logDir);
  process.once("SIGINT", () => { cleanup(); process.exit(0); });
  process.once("SIGTERM", () => { cleanup(); process.exit(0); });
  // Warm up native voice before compiling Next on an 8 GB laptop.
  const native = readSetting("NEXT_PUBLIC_TTS_ENGINE") === "native";
  if (native) await startVoice("kokoro", 5000, "server.py", ".venv", true);
  else log("Native Kokoro not selected in .env.local; leaving voice engine unchanged.");
  await startVoice("whisper", 5001, "whisper_stt.py", ".whisper-venv", false);
  await startOllama();
  await startNext();
  const exe = path.join(root, "node_modules", "electron", "dist", "electron.exe");
  if (!fs.existsSync(exe)) throw Error("Electron is missing. Run npm install in anime-assistant.");
  const entry = launch("electron", exe, [path.join(root, "desktop", "main.cjs")], root, true);
  log("Serie started. Quit using the tray menu to stop launcher-owned services.");
  await new Promise((resolve, reject) => {
    entry.child.once("error", reject);
    entry.child.once("exit", code => code === 0 ? resolve() : reject(Error("Electron exited with code " + code + ". Check electron.log.")));
  });
}
main().catch(e => {
  if (locked) {
    log("Startup failed: " + e.message);
    // Make failures visible when the one-click console is minimized.
    try { const p = spawn("notepad.exe", [logPath], { detached: true, stdio: "ignore", windowsHide: false }); p.on("error", () => {}); p.unref(); } catch {}
  } else console.error(e.message);
  process.exitCode = 1;
}).finally(cleanup);
