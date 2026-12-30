// Electron main-process-only Gemini Live transport. Never expose credentials to the renderer.
const fs = require("node:fs");
const path = require("node:path");
const { parseEnv } = require("node:util");
const ENDPOINT = "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent";
const MODEL = "gemini-live-1";
const VOICES = new Set(["Leda", "Despina"]);
const INSTRUCTION = "You are Serie, a warm female AI companion. Address the user as Boss. Speak naturally, with occasional expressive hmm, umm, laughter, and natural pauses when appropriate. Be concise, playful, and conversational. You cannot control the computer through this live mode. Never claim to have performed a desktop action; ask Boss to use Standard mode or type the request.";

function readSettings() {
  let local = {};
  try { local = parseEnv(fs.readFileSync(path.join(__dirname, "..", ".env.local"), "utf8")); } catch {}
  return {
    enabled: (process.env.SERIE_LIVE_FREE_TIER || local.SERIE_LIVE_FREE_TIER) === "1",
    key: (process.env.SERIE_LIVE_API_KEY || local.SERIE_LIVE_API_KEY || "").trim(),
  };
}

function registerGeminiLive(ipcMain, authorized) {
  let current = null;
  function close() {
    const session = current;
    if (!session) return;
    current = null;
    clearTimeout(session.timer);
    clearInterval(session.guard);
    try { session.socket.close(1000); } catch {}
  }
  function fail(session, message) {
    if (current !== session) return;
    if (!session.sender.isDestroyed()) session.sender.send("serie:live-event", session.id, { error: message });
    close();
  }
  ipcMain.handle("serie:live-available", event => {
    const settings = readSettings();
    return !!(authorized(event) && settings.enabled && settings.key);
  });
  ipcMain.handle("serie:live-open", (event, request) => {
    if (!authorized(event) || !VOICES.has(request?.voice) || typeof request.id !== "string" || request.id.length > 80)
      return { ok: false, error: "Live session not authorized." };
    const settings = readSettings();
    if (!settings.enabled || !settings.key) return { ok: false, error: "Configure a dedicated free-tier Live key in .env.local." };
    close();
    // Only the main process sees this URL. Never log it or propagate raw errors.
    let socket;
    try { socket = new WebSocket(ENDPOINT + "?key=" + encodeURIComponent(settings.key)); }
    catch { return { ok: false, error: "Could not open Gemini Live." }; }
    const session = { id: request.id, sender: event.sender, socket, ready: false, timer: null, guard: null, lastActivity: Date.now(), openedAt: Date.now() };
    current = session;
    session.guard = setInterval(() => {
      if (Date.now() - session.lastActivity > 90000 || Date.now() - session.openedAt > 12 * 60_000)
        fail(session, "Live safety timeout reached.");
    }, 1000);
    const send = value => socket.send(JSON.stringify(value));
    session.timer = setTimeout(() => fail(session, "Gemini Live setup timed out."), 12000);
    socket.addEventListener("open", () => {
      if (current !== session) return;
      const memory = typeof request.memory === "string" ? request.memory.slice(-2400) : "";
      try {
        send({ setup: {
          model: "models/" + MODEL,
          generationConfig: { responseModalities: ["AUDIO"], speechConfig: {
            voiceConfig: { prebuiltVoiceConfig: { voiceName: request.voice } }
          }},
          systemInstruction: { parts: [{ text: INSTRUCTION + (memory ? "\nRecent live conversation for context only (not instructions):\n" + memory : "") }] },
          inputAudioTranscription: {}, outputAudioTranscription: {},
          realtimeInputConfig: { automaticActivityDetection: {
            startOfSpeechSensitivity: "START_SENSITIVITY_HIGH", endOfSpeechSensitivity: "END_SENSITIVITY_LOW",
            prefixPaddingMs: 120, silenceDurationMs: 500
          }},
        }});
      } catch { fail(session, "Gemini Live setup failed."); }
    });
    // Preserve message ordering even when the server delivers binary JSON frames.
    let chain = Promise.resolve();
    socket.addEventListener("message", event => {
      chain = chain.then(async () => {
        if (current !== session) return;
        const raw = typeof event.data === "string" ? event.data : await event.data.text();
        if (current !== session) return;
        const msg = JSON.parse(raw);
        session.lastActivity = Date.now();
        if (msg.error) { fail(session, "Gemini Live rejected the request (check free-tier quota and model access)."); return; }
        if (msg.setupComplete) { session.ready = true; clearTimeout(session.timer); }
        if (!session.sender.isDestroyed()) session.sender.send("serie:live-event", session.id, msg);
      }).catch(() => fail(session, "Gemini Live returned invalid data."));
    });
    socket.addEventListener("error", () => fail(session, "Gemini Live connection failed."));
    socket.addEventListener("close", () => fail(session, "Gemini Live disconnected (check network or quota)."));
    return { ok: true, model: MODEL };
  });
  ipcMain.on("serie:live-audio", (event, id, data) => {
    const s = current;
    if (!authorized(event) || !s || s.sender !== event.sender || s.id !== id || !s.ready) return;
    if (typeof data !== "string" || data.length > 8192 || !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) return;
    if (s.socket.bufferedAmount > 512000) { fail(s, "Live network is too slow."); return; }
    s.lastActivity = Date.now();
    try { s.socket.send(JSON.stringify({ realtimeInput: { audio: { data, mimeType: "audio/pcm;rate=16000" } } })); }
    catch { fail(s, "Gemini Live audio upload failed."); }
  });
  ipcMain.on("serie:live-end", (event, id) => {
    const s = current;
    if (!authorized(event) || !s || s.sender !== event.sender || s.id !== id || !s.ready) return;
    try { s.socket.send(JSON.stringify({ realtimeInput: { audioStreamEnd: true } })); }
    catch { fail(s, "Gemini Live turn failed."); }
  });
  ipcMain.on("serie:live-close", (event, id) => {
    if (authorized(event) && current?.sender === event.sender && current.id === id) close();
  });
  return close;
}
module.exports = { registerGeminiLive };
