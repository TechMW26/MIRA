# Windows system control

## User workflow

In MIRA Desktop, sign in and open a chat. Switch to the app you want to work in
and press **Ctrl+Alt+Space**. The panel names the selected application. Type a
task or choose **Dictate task**, review the transcript, and select **Run task**.
MIRA returns focus to that specific window, hides the panel, and checks the
foreground window again before working. A focus change stops the scoped task. Reopen the
panel to see the result or start a fresh task. The desktop companion shows a
**Stop control** button during a run. **Ctrl+Alt+Shift+Esc** also stops control
from another app. The sidebar also opens System control for tasks such
as launching an application. Visual tasks send a display capture to the
configured vision provider. Dictation uses MIRA's authenticated speech service.

## Implementation plan and acceptance criteria

| Stage | Windows implementation | Acceptance check |
| --- | --- | --- |
| Capture the user's intent | Desktop shortcut remembers the foreground process and window before MIRA opens. A short-lived selection is usable once by the same main window. | Changing the window, logging out, locking the PC or using an expired selection prevents a scoped task from acting elsewhere. |
| Find the right control | Read native Windows UI Automation roles and bounds on the foreground window. Combine these with the selected display and its coordinate scale. | An isolated desktop fixture exposes a named button and edit field. The pointed field accepts the expected Unicode text. A password field yields no editable target. |
| Send and verify input | Use a persistent native worker, a fresh observation for each decision and foreground checks at dispatch. Exact application launches use local activation. | A stale window or changed field receives no typed text. Uncertain writes are never automatically replayed. Completion requires a fresh verification. |
| Qualify releases | Build x64 and ARM64 workers. Run protocol tests and an interactive fixture on Windows. Package the verified source into the Windows desktop installer. | Record Windows job status and installer checksums. Exercise mixed-DPI displays, real microphones, packaged apps and browser surfaces on physical Windows devices before making hardware-wide accuracy claims. |

Skydive's shortcut, typed or spoken instruction, interruptibility and visible
results informed the workflow. Freefall's Windows preview and Microsoft's UI
Automation APIs informed the control strategy. The implementations use
different models and operating-system integrations. MIRA's accuracy and speed
must be measured independently.

- [OpenAI's Skydive announcement](https://openai.com/index/meet-skydive/)
- [Freefall Windows preview](https://github.com/walidboulanouar/freefall/releases/tag/v0.2.0)
- [Microsoft Windows UI Automation](https://learn.microsoft.com/en-us/windows/win32/winauto/entry-uiauto-win32)

## Windows validation

On an unlocked Windows desktop with Go and Node installed, run the following
from the repository root. The fixture creates and closes its own windows.
The CI job uses an ephemeral Windows runner and requires no provider credential.

```powershell
node -e "require('./desktop/buildComputerControl.cjs')({electronPlatformName:'win32',arch:1}).catch(e=>{console.error(e);process.exit(1)})"
node scripts/windows/check-control.cjs
```

For latency comparisons, record cold app launch and warm foreground checks
separately from speech recognition, observation, model response and
end-to-end task time. Compare repeated runs of the same task on the same PC.
