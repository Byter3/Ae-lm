# Agent handoff — connection reliability

Current candidate: **0.1.0-dev.2**. Read `AGENTS.md` and the [release notes](releases/0.1.0-dev.2.md). The shared backend needs no change for this update. [Hou-lm handoff](https://github.com/Byter3/Hou-lm/blob/main/docs/agent-handoff.md).

## Implementation map

- `extension/lib/settings.js`: allowlisted preferences; endpoint-bound CurrentUser DPAPI; `loadToken`, `saveToken`, `forgetToken`, `saveSettings`; read-only `loadHouToken` compatibility. Tokens are never stored in preferences. Save returns false when cancelled/superseded; use a signal for connection cancellation. The hidden DPAPI helper has a 15-second deadline: the initial 5-second limit failed on a cold hosted Windows runner. This is separate from network request timeouts.
- `extension/panel.js`: auto-connect and explicit Hou refresh, remember/forget controls, stale connection epochs, model-choice protection, draft retention and scroll/progress behavior. Failed persistence must not turn a successfully authenticated session into a failed connection.
- `extension/lib/controller.js`: HTTP 401 clears only the in-memory token and exposes `authenticationRequired`; recorded results survive. `configure` clears that state. Explicit Retry can continue from receipts after reconnecting, never replay commands.
- `tests/credentials.test.js`, `tests/settings.test.js`: synthetic credential/store tests, including actual Windows DPAPI without reading any real login.
- `tests/ui-smoke.js`: shipped panel/controller in a mocked CEP browser. Its synthetic browser credential store is a test adapter, not production credential storage.

## Verification

Run `node --test tests/*.test.js` and `python -m unittest discover -s tests -p "test_*.py"`. Browser acceptance uses `node tests/ui-smoke.js` with Playwright available through `NODE_PATH`; `AELM_BROWSER_CHANNEL=msedge` can select an installed Edge. No runtime browser dependency is packaged. Build with `python scripts/package_plugin.py`.

Recorded candidate results: 239 Node tests passed; browser smoke passed; 9 Python package tests, 7 passed and 2 Windows symlink privilege skips. Build contents/checksums are verified separately. Do not equate these with native AE or live model acceptance.

## Next acceptance work

The installed extension and artist sessions were not modified by the code review. Replace the complete extension when AE can safely restart. On a disposable project:

1. Connect once with Remember login on, reopen the panel and restart AE; confirm the selected model reconnects.
2. Test Remember off and Forget; neither may silently restore Hou-lm credentials. Test explicit Hou settings refresh separately.
3. Test an expired/revoked key: Settings must open, project/history remain and no command is resent. Network outages must retain the saved login.
4. Check a missing model, an unsent image/text draft, reading expanded receipts during a response, and the first task progress label.
5. Run the existing [inspect/edit/resume prompts](first-milestone.md). Record AE/Windows build, source revision and results without private scene data.

Do not change native JSX, transport strategy, backend deployment or model context as incidental UI cleanup. Preserve source-written scripts, local approval, no replay, bounded model context and full archives. Never include actual credentials, sidecars, logs, screenshots or social drafts in commits.
