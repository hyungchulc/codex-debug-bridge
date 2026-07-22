# Installation

## Personal single-owner contract

One Codex Debug Bridge instance is bound to one owner, one conversation per enabled transport, and one dedicated Codex App task. Do not point a single instance at a shared channel or group where another participant can trigger it. Create a separate isolated instance for another owner, conversation, authority set, or Codex task.

## Base installation

1. Install the macOS Codex App and sign in to the intended account.
2. Create or open one dedicated Codex App task.
3. Install Node.js 22 or newer.
4. Clone the repository and run `npm ci`.
5. Copy `.env.example` to `.env`, set mode `0600`, and keep it outside commits.
6. Run the authority initializer into a private directory, review all seven files, and validate it.
7. Configure at least one transport using [TRANSPORTS.md](TRANSPORTS.md).
8. Start Codex App with `scripts/open-codex-debug.sh`, run the relevant probes, and start the bridge in `review` mode.
9. Test with the exact allowlisted owner and conversation, inspect the pending reply, and only then consider `full` mode.

The first start creates a private operator token. Keep `.env`, the token, generated authority, helper manifests, state, logs, attachments, transcripts, and Memory Forest content outside Git.

The only required local files are the repository checkout, a private mode-`0600` `.env`, and the seven generated authority files under a mode-`0700` directory. Helper manifests and Memory Forest directories are optional. Runtime inbox, pending, token, job, and attachment files are created under `BRIDGE_DATA_DIR`.

## Codex App capabilities

Browser and Computer Use belong to Codex App. The bridge routes a message into the selected task but does not install, enable, or authorize either capability.

- Browser needs its current Codex App plugin and sign-in state.
- Computer Use needs its plugin and, on macOS, Screen Recording and Accessibility permissions.
- App approvals, account eligibility, region, sandbox, and task permission state still apply.

Keep the Codex debug port on loopback. Never publish it through a reverse proxy or tunnel.

## Public webhook ingress

Telegram, Slack, WhatsApp, and Teams require an HTTPS provider callback. Keep the Node server bound to loopback and put a TLS reverse proxy or authenticated tunnel in front of only the required webhook path.

The proxy must connect locally, rewrite `Host` to the configured loopback host and bridge port, preserve the exact raw request body and authentication headers, and enforce its own request-size limit. Never expose `/ask`, `/pending`, `/transport-inbox/*`, `/health/details`, `/bluebubbles/*`, the Codex debug port, or the BlueBubbles REST port.

Set `BLUEBUBBLES_ENABLED=false` when only Telegram, Slack, WhatsApp, or Teams is enabled. Every unused cloud transport should remain disabled with blank credentials.

## Separate macOS user option

A dedicated standard, non-admin local account can reduce accidental access to everyday files. Log into it interactively and keep its GUI session active.

Create it in **System Settings → Users & Groups → Add User**, choose **Standard**, then sign into that account once before installing anything. Install and sign into Codex App and, if used, BlueBubbles inside that account. Open each app interactively before starting the LaunchAgent. Grant Screen Recording, Accessibility, Automation, Files and Folders, and other TCC permissions only when the selected Codex capability actually needs them. macOS permissions do not transfer from another account.

- Grant TCC permissions separately under that account.
- Do not copy another account's Messages database, Apple credentials, Codex auth, Keychain, Mail, Calendar, location cache, or TCC database.
- Do not point helpers across home-directory boundaries.
- Run BlueBubbles and Codex App under the account that owns their sessions.
- Logging that user out stops its LaunchAgent and GUI applications.
- A source owned by another account needs its own authenticated relay, which this release does not include.

This is optional process isolation, not enterprise multi-user support.

## LaunchAgent

After manual validation, create a user LaunchAgent under the bridge account. Keep secrets in the private `.env` file, set the repository as the working directory, and run the Node entry point directly. Do not run the bridge as root.

1. Copy `examples/launchagent/local.codex-debug-bridge.plist` to a private working copy.
2. Replace every `/ABSOLUTE/...` placeholder. Use `command -v node` for the Node path, the exact repository path for the script and working directory, and a mode-`0700` log directory outside the repository.
3. Validate that the edited file contains no placeholder.

```sh
plutil -lint ./local.codex-debug-bridge.plist
grep -n '/ABSOLUTE/' ./local.codex-debug-bridge.plist
```

The second command must print nothing. Install and start it for the currently logged-in bridge user.

```sh
mkdir -p "$HOME/Library/LaunchAgents"
cp ./local.codex-debug-bridge.plist \
  "$HOME/Library/LaunchAgents/local.codex-debug-bridge.plist"
chmod 600 "$HOME/Library/LaunchAgents/local.codex-debug-bridge.plist"
launchctl bootstrap "gui/$(id -u)" \
  "$HOME/Library/LaunchAgents/local.codex-debug-bridge.plist"
launchctl kickstart -k "gui/$(id -u)/local.codex-debug-bridge"
```

Check the configured stdout and stderr files, then run authenticated health checks from the repository.

```sh
node scripts/operator-request.js /health/details
node scripts/operator-request.js /pending
```

To stop and uninstall the LaunchAgent without deleting the plist, run:

```sh
launchctl bootout "gui/$(id -u)" \
  "$HOME/Library/LaunchAgents/local.codex-debug-bridge.plist"
mv "$HOME/Library/LaunchAgents/local.codex-debug-bridge.plist" \
  "$HOME/.Trash/local.codex-debug-bridge.plist"
```

To roll back an update, boot out the agent, restore the previously tested repository checkout while preserving the private `.env`, `BRIDGE_DATA_DIR`, authority directory, helper manifest, and Memory Forest, run `npm ci && npm run check`, then bootstrap the same plist again. Do not replace current private state with sample files. If the previous release cannot read newer state, keep the stopped state intact and restore from a private backup rather than deleting it.

Before automatic start, verify all of these.

- `/health` returns only minimal status.
- authenticated `/health/details` reports the intended enabled transports and Codex state.
- a wrong sender or conversation is ignored.
- a duplicated cloud-provider delivery does not create a second Codex turn across a normal restart.
- `review` creates a private pending reply that survives a normal restart.
- confirmed pending delivery reaches the exact originating transport once.
- `full` is enabled only after the same route passes review testing.

After a forced stop, inspect both recovery surfaces before restarting work.

```sh
node scripts/operator-request.js /pending
node scripts/operator-request.js /transport-inbox/attention
```

An `admitted` cloud item replays automatically. A `claimed` item needs an explicit confirmed retry only when the Codex task and pending queue prove the original turn did not finish. BlueBubbles inbound dedupe is process-memory only in version 0.3, so inspect the dedicated task before replaying the same iMessage event after restart.

## Updates

Stop the LaunchAgent, preserve private configuration and state, then run:

```sh
npm ci
npm run check
npm run validate:authority -- ./.bridge-authority
```

Restart in review mode and repeat one exact-route smoke test. Never replace private authority files with repository templates during an update.
