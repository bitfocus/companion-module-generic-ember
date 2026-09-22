# companion-module-generic-ember

Companion module for the **legacy Ember** protocol (Glow over TCP). It is **not** Ember+.

This is a **generic** Ember client for Bitfocus Companion 5. Actions, feedbacks, and path fields aim to follow the Ember+ module (`generic-emberplus`) where practical. They are, however, different protocols.

For Ember+ devices, use `generic-emberplus`.

Tested against Studer Vista.

Development used AI assistance (Cursor). SM0VXI specified the behaviour and tested the module against a live Studer Vista Ember server.

The Ember+ Viewer application does not work with this protocol. Locate parameters with **Tree Navigation** in the button editor (Browse + Learn Values). How to use the connection is in [companion/HELP.md](./companion/HELP.md) — that is the text Companion shows to users.

## Getting started

Requires Node.js 26 LTS (for local build tooling). Companion 5 runs the module with its own Node 26 runtime.

```bash
yarn
yarn build
```

While developing, `yarn dev` rebuilds on change.
