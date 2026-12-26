import onnxruntime as ort
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from kokoro_onnx import Kokoro
import soundfile as sf
import io
import json
import time
import threading
import socket
import select

print("Loading Kokoro FP32...")

# Optimized CPU configuration
options = ort.SessionOptions()
options.intra_op_num_threads = 8
options.inter_op_num_threads = 1

session = ort.InferenceSession(
    "kokoro-v1.0.onnx",
    sess_options=options,
    providers=["CPUExecutionProvider"]
)

kokoro = Kokoro.from_session(
    session,
    "voices-v1.0.bin"
)

print("ONNX Providers:", kokoro.sess.get_providers())

# Measure inference time
original_run = kokoro.sess.run

def timed_run(*args, **kwargs):
    start = time.perf_counter()

    result = original_run(*args, **kwargs)

    print(
        "ONNX inference:",
        round(time.perf_counter() - start, 2),
        "seconds"
    )

    return result

kokoro.sess.run = timed_run

lock = threading.Lock()

# Preload and warm up the model
print("Warming up voice...")

kokoro.create(
    "Hello!",
    voice="af_heart",
    lang="en-us"
)

print("Voice ready!")


# Serie native TTS cancellation v1
class Handler(BaseHTTPRequestHandler):

    @staticmethod
    def disconnected(error):
        return (
            isinstance(error, (BrokenPipeError, ConnectionResetError, ConnectionAbortedError))
            or getattr(error, "winerror", None) in (10053, 10054, 10058)
        )

    def client_closed(self):
        # The request body has already been read. A readable socket with
        # no remaining data normally means that the HTTP client closed it.
        # Best-effort optimization; ONNX already running cannot be interrupted here.
        try:
            ready, _, _ = select.select([self.connection], [], [], 0)
            return bool(ready) and self.connection.recv(1, socket.MSG_PEEK) == b""
        except OSError as e:
            return self.disconnected(e)
        except (ValueError, TypeError):
            return False

    def do_POST(self):
        response_started = False
        start = time.perf_counter()
        try:
            try:
                length = int(self.headers.get("Content-Length", "0"))
            except ValueError:
                length = 0

            if not 0 < length <= 16384:
                response_started = True
                self.send_error(413 if length > 16384 else 400)
                return

            try:
                data = json.loads(self.rfile.read(length))
            except (ValueError, UnicodeError):
                response_started = True
                self.send_error(400)
                return

            text = data.get("text", "") if isinstance(data, dict) else ""
            if not isinstance(text, str) or not text.strip() or len(text) > 2000:
                response_started = True
                self.send_error(400)
                return
            text = text.strip()

            queued_at = time.perf_counter()
            with lock:
                acquired_at = time.perf_counter()
                if self.client_closed():
                    self.close_connection = True
                    print("TTS cancelled while queued; skipped inference.", flush=True)
                    return
                samples, sample_rate = kokoro.create(
                    text,
                    voice="af_heart",
                    speed=1.0,
                    lang="en-us"
                )
                synthesis_done = time.perf_counter()

            print(
                f"TTS queue: {acquired_at-queued_at:.2f}s | "
                f"synthesis: {synthesis_done-acquired_at:.2f}s | "
                f"characters: {len(text)}",
                flush=True
            )

            if self.client_closed():
                self.close_connection = True
                print("TTS cancelled during synthesis; audio discarded.", flush=True)
                return

            buffer = io.BytesIO()
            sf.write(buffer, samples, sample_rate, format="WAV")
            audio = buffer.getvalue()

            # Once a response is started, never try to send a second one.
            response_started = True
            self.send_response(200)
            self.send_header("Content-Type", "audio/wav")
            self.send_header("Content-Length", str(len(audio)))
            self.end_headers()
            self.wfile.write(audio)

            print(f"Voice delivered in: {time.perf_counter()-start:.2f}s", flush=True)

        except Exception as e:
            if self.disconnected(e):
                self.close_connection = True
                print(f"TTS client disconnected after {time.perf_counter()-start:.2f}s.", flush=True)
                return
            print("TTS error:", type(e).__name__, str(e), flush=True)
            if response_started:
                self.close_connection = True
                return
            try:
                self.send_error(500)
            except OSError as send_error:
                self.close_connection = True
                if not self.disconnected(send_error):
                    print("Could not send error response:", type(send_error).__name__, flush=True)


print("Server running on http://127.0.0.1:5000")

ThreadingHTTPServer(
    ("127.0.0.1", 5000), Handler
).serve_forever()