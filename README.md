# Serie — 3D AI Desktop Assistant

**More than a chatbot. A companion that listens, reacts, and acts.**

Serie is a Windows desktop companion that combines an animated 3D avatar, natural voice interaction, hybrid AI routing, and practical desktop automation. Built by Hritik, it explores how a conversational assistant can feel present on the desktop while helping with everyday computer tasks.

> **Project status:** Active development. This repository contains the application source code, not a standalone Windows installer. Avatar assets, animation files, AI model weights, API keys and local audio files are intentionally excluded.

## Features

- **Expressive 3D companion** — VRM avatar, lip sync, autonomous idle gestures, greetings, emotional reactions and a listening pose.
- **Voice and text interaction** — hands-free microphone, speech detection, streamed responses, queued speech and interruptible replies.
- **Hybrid AI** — configurable cloud providers with quota-aware fallback; lightweight local chat with Ollama and Qwen2.5 0.5B.
- **Local voice synthesis** — native Kokoro ONNX inference on CPU, with browser-based Kokoro available as another speech engine.
- **Speech recognition** — Groq transcription with cached Faster-Whisper fallback after rate limits.
- **Desktop companion mode** — transparent Electron window, always-on-top option, tray controls and compact chat/microphone interface.
- **Windows automation** — launch supported apps, open folders, navigate websites, create documents and draft code in Notepad or VS Code.
- **Music controls** — play user-provided local audio files, pause/resume, skip and adjust volume; search YouTube in Brave.
- **Contextual task handling** — clarify ambiguous requests and retain context for document editing and follow-up commands.

## Example commands

| Command | What Serie can do |
| --- | --- |
| `Open calculator` | Launch a supported Windows app |
| `Open a folder from D drive` | Resolve the requested location or ask for clarification |
| `Open Discord in Brave` | Navigate to the website in Brave |
| `Write a C program to add two numbers in Notepad` | Draft a new program and open it in an editor |
| `Write a structured essay about AI in Notepad` | Generate a document |
| `Choose music folder` | Select a local collection |
| `Play local music` | Play tracks from that collection |
| `Pause music` | Pause the local player |
| `Search YouTube for relaxing music` | Open matching search results in Brave |
| `Spin` | Trigger an avatar animation |

Voice recognition and generated drafts can make mistakes. Serie may ask for clarification rather than execute an uncertain command. YouTube search opens results; automatic selection of search results is not implemented.

## Architecture

```mermaid
flowchart TD
    U[User: voice or text] --> UI[Electron desktop / Next.js UI]
    UI --> STT[Speech recognition]
    STT --> UI
    UI --> R{Request routing}
    R --> T[Validated Windows actions]
    R --> C[Streaming chat router]
    C --> P[Configured cloud providers]
    C --> O[Ollama local chat]
    C --> S[Speech chunk queue]
    T --> UI
    S --> K[Native or browser Kokoro]
    K --> A[VRM avatar: lip sync and gestures]
    UI --> A
```

| Layer | Technology |
| --- | --- |
| Desktop | Electron |
| Interface | Next.js 16, React 19, TypeScript, Tailwind CSS |
| 3D rendering | Three.js, three-vrm, VRM animations |
| Conversational AI | Groq, ZenMux, Gemini, OpenRouter, Ollama |
| Speech-to-text | Groq Whisper API, Faster-Whisper |
| Text-to-speech | Kokoro, ONNX Runtime, Web Audio |
| Desktop actions | Node.js and Electron IPC with local command validation |

## Getting started (Windows development setup)

### Prerequisites

- Windows 10 or 11; this project targets Windows desktop automation.
- A Node.js environment compatible with the project's Next.js and Electron versions, and npm.
- Python with compatible wheels for ONNX Runtime and Faster-Whisper. Separate virtual environments are recommended.
- A compatible VRM avatar and VRMA animation files you are permitted to use.
- Optional: Ollama for local chat, a microphone for voice interaction and cloud API credentials for hybrid mode.

Development has been carried out on a laptop with an Intel Core i5-1135G7, 8 GB RAM and an NVIDIA MX330. This is a development configuration, not a guaranteed minimum specification. Performance depends on the avatar, model, provider and available memory.

### 1. Clone and install

```powershell
git clone https://github.com/miraikairos/Serie-3D-AI-Assistant.git
cd Serie-3D-AI-Assistant
npm ci
```

### 2. Add avatar assets

The application loads `public/models/assistant.vrm` and animation clips from `public/animations/<name>.vrma`.

Use your own compatible files or assets you have permission to use. See the `ANIMATIONS` list in [components/Avatar.tsx](components/Avatar.tsx) for the expected clip names. For example, `Greeting.vrma`, `ModelPose.vrma` and `Thinking.vrma`.

Cached acknowledgement WAVs under `public/serie-reply-ack/` are optional and not included; ordinary speech generation does not require them.

### 3. Configure AI and speech

Create a **local, untracked** `.env.local` file at the project root.

```dotenv
# Hybrid chat tries configured providers and falls back to Ollama.
# Change to local to use only Ollama for text chat.
SERIE_CHAT_MODE=hybrid

# Optional cloud credentials (fill only the providers you want to use):
GROQ_API_KEY=
ZENMUX_API_KEY=
GEMINI_API_KEY=
OPENROUTER_API_KEY=

# Use native Kokoro on localhost:5000
NEXT_PUBLIC_TTS_ENGINE=native
```

Do not commit real credentials. Provider availability, model IDs, rate limits and costs depend on your account and provider; free access is not guaranteed.

For local chat, install Ollama separately, then download the model:

```powershell
ollama pull qwen2.5:0.5b
```

Ensure Ollama is running on `127.0.0.1:11434`.

**Offline note:** `SERIE_CHAT_MODE=local` disables cloud text chat. The current desktop speech recognition route still requires a valid Groq key and uses local Whisper after a Groq rate limit. Fully offline voice routing is not yet a supported configuration in this revision.

### 4. Set up native voice services

The Python sources are in [services/kokoro-native](services/kokoro-native). Obtain the compatible `kokoro-v1.0.onnx` and `voices-v1.0.bin` files from their authorized distribution and place them beside `server.py`.

From the repository root:

```powershell
cd services/kokoro-native
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install kokoro-onnx onnxruntime soundfile
.\.venv\Scripts\python.exe server.py
```

Native Kokoro listens on `127.0.0.1:5000`. Wait for **Voice ready!** before launching the assistant.

In a separate terminal, from the repository root:

```powershell
cd services/kokoro-native
python -m venv .whisper-venv
.\.whisper-venv\Scripts\python.exe -m pip install faster-whisper numpy
.\.whisper-venv\Scripts\python.exe -c "from faster_whisper import WhisperModel; WhisperModel('base.en', device='cpu', compute_type='int8')"
.\.whisper-venv\Scripts\python.exe whisper_stt.py
```

The first model download requires internet. The server subsequently uses the cached English model and listens on `127.0.0.1:5001`. Python dependencies are not yet locked to a tested release set; compatibility troubleshooting may be required on a new machine.

### 5. Launch Serie

From the repository root, start the Next.js backend:

```powershell
npm run dev -- --hostname localhost
```

In another terminal, also from the repository root:

```powershell
npm run desktop
```

Serie should appear as a desktop companion. For the full web interface, open `http://localhost:3000`.

Keep required services running during manual development.

### One-click Windows launcher

After completing the setup above, double-click [Serie.cmd](Serie.cmd) in File Explorer. The launcher starts missing local services, waits for the application to be ready, and opens Serie. It looks for the existing sibling `kokoro-native` installation first, or `services/kokoro-native` in the repository. Native Kokoro and Ollama are started when selected by your configuration; local Whisper is started if its environment exists. It does not download dependencies or models.

Use **Quit Serie** from the system tray to stop only the services the launcher started. Services already running are left alone. Startup logs, which may include transcripts, are stored locally under `%LOCALAPPDATA%\\SerieLauncher`. This is a development launcher, not an installer.

## Project layout

```text
Serie-3D-AI-Assistant/
├── app/                   Next.js UI and API routes
├── components/            VRM avatar and rendering
├── desktop/               Electron, local music and desktop actions
├── lib/                   AI router, microphone, speech and commands
├── public/                Static runtime assets
├── services/
│   └── kokoro-native/     Python TTS and STT server source
├── package.json
└── README.md
```

## Privacy and safety

Serie processes local music and desktop tasks on the user's machine. When cloud AI or cloud transcription is enabled, relevant text or detected speech clips are sent to the configured provider. The local services listen on loopback addresses. The desktop action system validates supported commands rather than executing unrestricted model-generated shell commands.

Keep the development server on your own machine, protect API keys and review generated documents or code before use.

## Roadmap

- [x] Interactive VRM avatar and expressive gestures
- [x] Streaming conversation and speech playback
- [x] Windows task automation and local music
- [x] Hybrid chat routing and lightweight local model support
- [ ] Fully offline voice mode without a cloud key
- [ ] Unified settings and service lifecycle management
- [x] Single-click development launcher
- [ ] Windows installer and versioned releases
- [ ] Reproducible installation, dependency locking and broader hardware testing

## Credits

Built by **[Hritik (miraikairos)](https://github.com/miraikairos)**.

Serie uses Electron, Next.js, Three.js, three-vrm, Kokoro, Faster-Whisper, Ollama and third-party AI services. Their respective licenses and terms apply. Third-party model weights, avatar materials, animations and music are not granted redistribution rights by this repository.

No project-wide open-source license has been declared yet.
