# Talio Mira personality and execution parity

## Implemented locally

- Shared standalone personality mirrors Talio Mira: concise helpful answers,
  context continuity, feminine Hindi grammar, proportionate expressive speech,
  no waiting fillers and no unverified action claims. Existing coding, projects,
  browser inspection, document/media tools and research are preserved.
- Direct DeepSeek streaming remains the voice response generator. The existing
  desktop conversation transcribes speech with ElevenLabs Scribe v2 Realtime using
  a short-lived token issued by the authenticated voice API. When `ELEVENLABS_API_KEY` is set
  **on the server**, speech uses the selected Talio curated voice and full
  `eleven_v4` through the proven text-to-speech streaming API. Only supported
  stability/similarity fields are sent; `[fast]` controls delivery, not pitch-
  changing playback-rate tricks. No provider credential was copied from Talio.
- Current English/Hindi language is persisted under the user's existing profile
  preferences. A meaningful language switch overrides a stale transcription
  hint. Short ambiguous fragments retain the current language.
- Spoken conversation closure is a model intent decision using a private
  control marker. The marker is not spoken or displayed. Delivery cues drive
  corresponding existing avatar expressions.
- Runtime-aware `computer.task` is available in compatible macOS 14+, Windows
  and local Linux X11 builds with the matching native helper installed.
  DeepSeek selects it with the complete user goal and prior corrections; the
  existing vision service grounds the next native input from a fresh screenshot
  and, on macOS, accessibility targets. It prefers installed applications, supports guarded
  predictable 2–4-input batches, retries from fresh observations and requires a
  fresh final screen plus native-state verification before completion.
- Desktop control requires first-use application approval. macOS also requires
  Accessibility and Screen Recording. Screen text is untrusted. Password/security
  applications and generated shell commands are not operated. Main-process IPC
  retains the existing trusted-origin/main-frame checks. Native sessions expire
  after five minutes or 32 inputs. The emergency stop is Command+Shift+Escape on
  macOS and Control+Alt+Shift+Escape on Windows and Linux. The desktop settings
  include revocation. Packaging compiles the target helper from source and places
  its executable outside ASAR.
- Planning preserves explicit prior-step dependencies; failed prerequisites
  block dependent work. Transient generation errors really retry with bounded
  backoff. Inline tool orchestration carries actual receipts into follow-up tool
  calls, normalizes failed/uncertain results, allows bounded read retries and
  prevents identical write replay. Fragmented provider tool calls are assembled
  once before execution, including in voice mode.
- `reminder.create/list/update` and `activity.feed` use device-local storage
  scoped to the signed-in UID. The Activity panel supports manual creation,
  quiet hours/category opt-in, snooze/dismiss/complete, notification deduplication
  via Web Locks and overdue catch-up on reopen/focus/reconnect. Explicit requested
  reminders alert regardless of proactive opt-in or quiet hours. Events follow
  the shared Talio schema and are reference data, never instructions.

## Explicit boundaries

- Explicit Talio account linking is implemented in Settings → Account. A short-lived
  device approval binds a scoped, revocable grant to the signed-in Talio account
  and the current MIRA browser/app account. Read-only is the default; writes need
  an approved action scope and individual confirmation. Accounts are never merged.
  Own task/project/meeting/attendance/leave context and the existing Talio attention
  feed use fresh role/tenant checks. This is not unrestricted workplace parity.
  Workplace replies synchronize encrypted, not as plaintext in legacy history.
  Their decryption is bound to the current account, grant and message identity;
  disconnecting or re-linking makes earlier encrypted replies unavailable.
- Separate email, calendar, WhatsApp and calls are not connected by this flow. The UI and model context
  say so. Future adapters can insert verified events through `addProactiveEvent`
  only after authenticating the source account. No private event data is placed
  in the repository's existing unauthenticated Firebase REST paths.
- Standalone reminders are **one-time and device-local**, not synchronized
  background OS alarms. Keep the main app open for timely delivery. Reopening
  catches overdue reminders. Recurring schedules and delivery while completely
  closed require a server/native scheduler and are not claimed here.
- Windows and Linux x64/ARM64 builds use the fixed-action worker. It verifies the
  foreground process, window and frame before input. Windows uses physical monitor
  coordinates and Unicode keyboard input. Linux requires an unlocked local X11
  session, a single 1× display, and `loginctl`, `xprop`, `xdotool`, `wmctrl` and
  `gio` in `/usr/bin`. Wayland is unsupported. Windows uses native UI Automation controls alongside
  screenshots, and rechecks focused fields before typing. Linux uses individual
  actions with fresh visual observations when an editable target is unavailable.
  [Windows workflow and acceptance plan](WINDOWS_SYSTEM_CONTROL.md)
- In the desktop sidebar, open **System control** to enter a task or talk to MIRA.
  Exact app launches use native lookup and verify the foreground app locally.
  Visual tasks reuse one native helper for the duration of the approved task.
  Stop from the panel or use the global shortcut.
- Enable **Hey MIRA** in System control or Settings. The signed-in main chat owns
  the microphone while listening, including when minimized. Say the wake phrase
  on its own, then speak when voice opens. Recognition of the wake phrase uses
  Talio's checksummed Vosk model locally. The conversation streams speech to
  ElevenLabs, displays partial transcripts, and uses the active MIRA chat and
  tools. Locking or suspending the computer pauses listening and stops control.

## Validation

Use Node >=22.12.0:

```sh
npm test
npm run build
node -e 'require("./desktop/buildComputerControl.cjs")({electronPlatformName:"darwin",arch:3})'
node -e 'require("./desktop/buildComputerControl.cjs")({electronPlatformName:"darwin",arch:1})'
(cd desktop/native/portable && go test ./...)
node -e 'require("./desktop/buildComputerControl.cjs")({electronPlatformName:"win32",arch:1})'
node -e 'require("./desktop/buildComputerControl.cjs")({electronPlatformName:"linux",arch:1})'
```

Windows and Linux helper builds use Go 1.22 or later and the standard library.
Set `arch:3` for their ARM64 targets. The macOS helper compile commands require
macOS and Xcode command-line tools. Both macOS
architectures were compiled from the checked-in source. Focused tests cover
consent/OS grants, stale screen and manual-input guards, protected apps, messaging
channel mismatch, bounded batching, revocation/cancellation, fresh completion,
provider tool fragments, V4 transport settings, English/Hindi switching, reminder
isolation/delivery/dedup/snooze and safe follow-up tool recovery.

Provider compatibility references:

- [ElevenLabs model overview](https://elevenlabs.io/docs/overview/models)
- [ElevenLabs official voice settings guidance](https://github.com/elevenlabs/skills/blob/main/text-to-speech/references/voice-settings.md)
- [DeepSeek function calling](https://api-docs.deepseek.com/guides/function_calling)

No commits, deployment changes or release publication are performed by these
validation commands.
