# Experimental Gemini Live voice mode

Standard remains the default. No billing configuration is changed by this feature.
Use a **dedicated Gemini API project with billing disabled**. Google AI Plus and
developer quotas are separate; the local opt-in flag is an acknowledgement, not
a billing-enforcement mechanism. Gemini can change its free-tier quotas or model
availability. No paid model is retried automatically.

## Set up safely on Windows

Stop Serie before switching branches. Preserve any uncommitted changes and private
avatar/model assets; do not reset, clean, or overwrite your working checkout.
Test on a separate copy/branch, copy only your own ignored assets and existing
local configuration, and install dependencies with `npm ci`. Start the existing
local services as usual.

Add these two lines to your local, **untracked** `.env.local`:
```dotenv
SERIE_LIVE_FREE_TIER=1
SERIE_LIVE_API_KEY=your_dedicated_free_tier_key
```
Use exactly the free-tier model already tested in the standalone Python demo:
`gemini-live-1`. Keep the API key out of screenshots, Git, and public variables.
Restart Electron after changing this file. No dependency changes are needed.

1. Start Serie as usual on Windows.
2. Click the new S/L/D button in the portrait controls. S = Standard, L = Leda,
   D = Despina. The button appears only after the desktop bridge detects the
   opt-in and a key.
3. Enable the microphone. In Live mode the mic stays local until speech is
   detected; the status shows Standby, Connecting or Listening.
4. Speak naturally, pause, interrupt a reply, then try the other voice.
5. If the Live service fails or the quota is exhausted, the app switches to
   Standard and asks you to repeat. Standard retains the existing configured
   chat/STT/Kokoro path; use local-only settings if you also want to avoid any
   charges from those providers. No extra cloud key is added for fallback.
6. For PC automation or animation commands, use typed chat or Standard voice.
   Live is conversational only: untrusted model text/transcripts never trigger
   desktop actions. Typed chat always uses the original routing and task bridge.

Gemini receives microphone audio and recent live-only conversation context;
using this mode sends audio to Google's service. Disable the mic or hide Serie
when privacy is needed. Automatic echo cancellation helps but use headphones
initially. Ambient speech can activate the energy detector; it is not a wake-word
or speaker-verification system.

## Design
- The permanent key is read only in Electron main, never returned to the page.
- The WebSocket uses the same BidiGenerateContent API as the tested Python SDK.
- Local audio energy gate, pre-roll and 16 kHz PCM input; Google automatic VAD
  detects conversational turn boundaries.
- Stream 24 kHz PCM output through Web Audio; the avatar reads the same
  playback analyser and uses its existing gesture director.
- No cloud session until speech; close after 45 seconds of idle, rotate at the
  next idle boundary after 8 minutes, and enforce a main-process safety timeout.
- Keep a bounded recent live-only text context in memory for new sessions.
  Completed turns also enter existing local chat history. No automatic retry
  after connection failure, no silent paid upgrade, and no automatic replay of
  uncertain requests. Cold starts will be slower than an already-open session.
- Stop, hiding, typed input, mode switch and application teardown close Live.

## Verification before merging
Run `node --test tests/gemini-live.test.cjs`, `npx next typegen`, and
`npx tsc --noEmit`. Test real Windows mic/audio, Leda/Despina, interruption,
lip-sync, gesture timing, typed and Standard desktop commands, hide/stop, and
quota fallback. Compare first-audio latency with the standalone Python script.
Check AI Studio usage after an idle period and verify the project stays free.
This is a draft integration, not a tested Windows release.
