const test = require("node:test");
const assert = require("node:assert/strict");
const { registerGeminiLive } = require("../desktop/gemini-live.cjs");

test("Live is opt-in; bridge validates access, streams audio and clears on close", async () => {
  const original = global.WebSocket;
  const oldKey = process.env.SERIE_LIVE_API_KEY, oldFlag = process.env.SERIE_LIVE_FREE_TIER;
  const sockets = [];
  class FakeSocket extends EventTarget {
    constructor(url) { super(); this.url = url; this.sent = []; this.bufferedAmount = 0; sockets.push(this); }
    send(text) { this.sent.push(JSON.parse(text)); }
    close() { this.closed = true; }
    message(data) { this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(data) })); }
  }
  global.WebSocket = FakeSocket;
  process.env.SERIE_LIVE_API_KEY = "fake-test-key";
  process.env.SERIE_LIVE_FREE_TIER = "0";
  const handlers = {}, listeners = {}, received = [];
  const ipc = { handle: (name, fn) => handlers[name] = fn, on: (name, fn) => listeners[name] = fn };
  const sender = { isDestroyed: () => false, send: (...args) => received.push(args) };
  const event = { sender, allowed: true };
  const close = registerGeminiLive(ipc, e => e.allowed);
  try {
    const assertOpen = (voice = "Leda") => handlers["serie:live-open"](event, { id: "test", voice, memory: "" });
    assert.equal(handlers["serie:live-available"](event), false);
    assert.equal(assertOpen().ok, false);
    process.env.SERIE_LIVE_FREE_TIER = "1";
    assert.equal(handlers["serie:live-available"](event), true);
    assert.equal(handlers["serie:live-open"]({ sender, allowed: false }, { id: "test", voice: "Leda" }).ok, false);
    assert.equal(assertOpen("invalid").ok, false);
    assert.equal(assertOpen("Despina").ok, true);
    const ws = sockets[0];
    ws.dispatchEvent(new Event("open"));
    assert.equal(ws.sent[0].setup.generationConfig.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName, "Despina");
    assert.equal(ws.sent[0].setup.model, "models/gemini-live-1");
    // Nothing is uploaded until setup is acknowledged.
    listeners["serie:live-audio"](event, "test", "AAAA");
    assert.equal(ws.sent.length, 1);
    ws.message({ setupComplete: {} });
    await new Promise(resolve => setImmediate(resolve));
    listeners["serie:live-audio"](event, "wrong-id", "AAAA");
    listeners["serie:live-audio"]({ sender, allowed: false }, "test", "AAAA");
    listeners["serie:live-audio"](event, "test", "AAAA");
    assert.deepEqual(ws.sent[1].realtimeInput.audio, { data: "AAAA", mimeType: "audio/pcm;rate=16000" });
    listeners["serie:live-end"](event, "test");
    assert.deepEqual(ws.sent[2], { realtimeInput: { audioStreamEnd: true } });
    ws.message({ serverContent: { interrupted: true } });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(received.at(-1)[2].serverContent.interrupted, true);
    assert.ok(!JSON.stringify(received).includes("fake-test-key"));
    listeners["serie:live-close"](event, "test");
    assert.equal(ws.closed, true);
    listeners["serie:live-audio"](event, "test", "AAAA");
    assert.equal(ws.sent.length, 3);
  } finally {
    close(); global.WebSocket = original;
    if (oldKey === undefined) delete process.env.SERIE_LIVE_API_KEY; else process.env.SERIE_LIVE_API_KEY = oldKey;
    if (oldFlag === undefined) delete process.env.SERIE_LIVE_FREE_TIER; else process.env.SERIE_LIVE_FREE_TIER = oldFlag;
  }
});
