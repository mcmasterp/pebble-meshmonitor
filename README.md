# MeshMonitor for Pebble

Read and send mesh messages from a Pebble watch through your own [MeshMonitor](https://github.com/Yeraze/meshmonitor) server.
Meshtastic and MeshCore sources both work.

- **Channels**: latest message and unread count for each, full history, delivery state
- **Direct chats**: the same, per person
- **Write**: dictate (watches with a microphone) or pick a quick message, which asks before sending
- **Reply and react** to a message; see its hops, SNR and RSSI
- **Contacts**: favorites first, then last heard, with distance, battery and signal; search by voice
- **Contact actions**: traceroute, request position, exchange info, request telemetry
- **Status** of your node, and a source switcher when the server has more than one

Runs on every Pebble: aplite, basalt, chalk, diorite, emery, flint, gabbro.

## Set up

1. Needs MeshMonitor **4.14 or later**, at an address your phone can reach.
2. In MeshMonitor, open the user menu, choose **API Token** and generate one (it starts with `mm_v1_`).
3. Install `meshmonitor.pbw`, open the app's settings in the Pebble phone app, and enter the address and token.
4. Allow the network access that the phone app asks for.

A token can do whatever its user can do. A separate MeshMonitor user for the watch, with only these permissions, is safest:

| Permission | For |
| --- | --- |
| `messages:read` | everything; no chat or channel list works without it |
| `channel_N:read`, `channel_N:write` | reading, and sending to, channel N |
| `messages:write` | direct messages, and position, info and telemetry requests |
| `nodes:read` | contacts and names |
| `info:read` | link state and which node is yours |
| `traceroute:read`, `traceroute:write` | traceroutes |

## Limits

- **No alerts while the app is closed.** Pebble runs an app's phone code only while the app is open on the watch.
  For alerts at other times, turn on MeshMonitor's own notifications on your phone; the Pebble app forwards them.
- Unread counts are kept on the phone, apart from MeshMonitor's. Everything before the first run counts as read.
- Reactions, position requests and info exchange are Meshtastic only. MeshCore replies start with `@[name]`.
- An `http://` address sends the token unencrypted. Use `https://` for a server outside your home network.

## Build

```sh
uv tool install pebble-tool && pebble sdk install latest
pebble build                      # build/*.pbw
pebble install --phone <address>  # or --emulator basalt
npm test                          # the phone side, against a mock server
```

`src/pkjs` runs on the phone and does all the work: API calls, formatting, paging. `src/c` is the watch, which shows
packed rows and sends requests. `src/pkjs/proto.js` and `src/c/comm.h` define the messages between them.
