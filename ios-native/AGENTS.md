# Working on ios-native/

You are implementing one task at a time for the native iPhone app. Read `SPEC.md`
in this folder first, then the task file you were given.

Rules:
- Only change files under `ios-native/` unless the task says otherwise. Never change
  `sync-server/`, `src/` or the Tauri app; read them freely as reference.
- Never commit, push, or run `git` commands that change history. The supervisor reviews and commits.
- Never print, read or store secrets (API keys, tokens, passwords). Test accounts use
  the local memory server's `dev:<uid>` tokens.
- Finish by running `ios-native/scripts/test.sh` (once it exists) and make it pass.
  If something cannot be done, stop and write what blocked you in
  `ios-native/tasks/<task>.report.md`.
- Always end by writing `ios-native/tasks/<task>.report.md`: what you changed (files),
  how you tested it, anything left undone or uncertain. Be factual; do not claim a
  test passed unless you ran it and saw it pass.
- Do not install packages globally or change system settings. `xcodegen` and
  `xcodebuild` are available; Node and the repo's `node_modules` are available.
