"""Local Faster-Whisper fallback for Serie. Run in the separate .whisper-venv."""
from http.server import BaseHTTPRequestHandler, HTTPServer
import gc
import io
import json
import time
import wave

MAX_BYTES = 3 * 1024 * 1024
IDLE_SECONDS = 300

def decode(raw):
    import numpy as np
    with wave.open(io.BytesIO(raw), "rb") as wav:
        rate = wav.getframerate()
        frames = wav.getnframes()
        if wav.getnchannels() != 1 or wav.getsampwidth() != 2 or wav.getcomptype() != "NONE":
            raise ValueError("Expected mono PCM16 WAV")
        if not 8000 <= rate <= 96000 or not 0 < frames <= 20 * rate:
            raise ValueError("Unsupported audio duration or rate")
        audio = np.frombuffer(wav.readframes(frames), dtype="<i2").astype(np.float32) / 32768.0
    if rate != 16000:
        audio = np.interp(
            np.arange(int(len(audio) * 16000 / rate)) * rate / 16000,
            np.arange(len(audio)), audio,
        ).astype(np.float32)
    return audio

def main():
    model = None
    last_used = 0.0

    def recognize(audio):
        nonlocal model, last_used
        if not len(audio) or float(abs(audio).max()) < 0.001:
            return ""
        if model is None:
            from faster_whisper import WhisperModel
            print("Loading cached Whisper Base.en...", flush=True)
            t = time.perf_counter()
            model = WhisperModel("base.en", device="cpu", compute_type="int8",
                                 cpu_threads=4, num_workers=1, local_files_only=True)
            print("Model loaded in:", round(time.perf_counter() - t, 2), "seconds", flush=True)
        t = time.perf_counter()
        try:
            segments, _ = model.transcribe(audio, language="en", beam_size=1, vad_filter=False)
            parts = [s.text.strip() for s in segments]
            text = " ".join(p for p in parts if p).strip()
            print("Whisper heard:", text, "|", round(time.perf_counter() - t, 2), "seconds", flush=True)
            return text
        finally:
            last_used = time.monotonic()

    class Handler(BaseHTTPRequestHandler):
        def setup(self):
            super().setup()
            self.connection.settimeout(20)

        def json_reply(self, status, value):
            payload = json.dumps(value).encode("utf-8")
            try:
                self.send_response(status)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(payload)))
                self.end_headers()
                self.wfile.write(payload)
            except (OSError, TimeoutError):
                # A cancelled browser request must not trigger another response.
                pass

        def do_GET(self):
            if self.path == "/health":
                self.json_reply(200, {"ready": True, "model": "base.en", "loaded": model is not None})
            else:
                self.json_reply(404, {"error": "Not found"})

        def do_POST(self):
            if self.path != "/transcribe":
                self.json_reply(404, {"error": "Not found"})
                return
            if self.headers.get("Origin") or self.headers.get("Host") not in ("127.0.0.1:5001", "localhost:5001"):
                self.json_reply(403, {"error": "Local backend only"})
                return
            if self.headers.get("Content-Type", "").split(";")[0].strip() != "audio/wav":
                self.json_reply(415, {"error": "Expected WAV"})
                return
            try:
                length = int(self.headers.get("Content-Length", "0"))
                if not 44 <= length <= MAX_BYTES:
                    self.json_reply(413, {"error": "Invalid audio length"})
                    return
                raw = self.rfile.read(length)
                if len(raw) != length:
                    self.json_reply(400, {"error": "Incomplete WAV"})
                    return
                audio = decode(raw)
            except (ValueError, wave.Error, EOFError):
                self.json_reply(400, {"error": "Invalid WAV"})
                return
            except OSError:
                return
            try:
                start = time.perf_counter()
                text = recognize(audio)
                print("Total local STT:", round(time.perf_counter() - start, 2), "seconds", flush=True)
                self.json_reply(200, {"text": text})
            except Exception as e:
                print("Whisper error:", type(e).__name__, str(e), flush=True)
                self.json_reply(500, {"error": "Local Whisper failed. Check its terminal."})

    with HTTPServer(("127.0.0.1", 5001), Handler) as server:
        server.timeout = 1
        print("Whisper standby: http://127.0.0.1:5001 (model not loaded)", flush=True)
        while True:
            server.handle_request()
            if model is not None and time.monotonic() - last_used > IDLE_SECONDS:
                model = None
                gc.collect()
                print("Whisper model released after 5 minutes idle.", flush=True)

if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        print("\nWhisper stopped.")
