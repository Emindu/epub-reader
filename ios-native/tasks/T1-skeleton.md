# T1 — Project skeleton and test harness

Goal: an empty but real SwiftUI app that builds and runs its tests on the simulator
from one script. Everything later builds on this, so keep it clean and minimal.

## Do

1. `ios-native/project.yml` for xcodegen:
   - Project `Read`, app target `Read` (bundle id `com.emindu.read.native`, display name
     "Read", iOS deployment target 17.0, iPhone only, portrait + landscape,
     `DEVELOPMENT_TEAM = HJ985CJ366`, automatic signing). Sources: `Read/`.
   - Unit test target `ReadTests` (hosted by the app). Sources: `ReadTests/`.
   - Swift package dependency GRDB (`https://github.com/groue/GRDB.swift`, from 7.0.0),
     linked to the app target (used in a later task; just make it resolve and link).
   - An xcconfig `Read/Config.xcconfig` with `SYNC_URL` and `FIREBASE_API_KEY` build
     settings, exposed through Info.plist keys `ReadSyncURL` / `ReadFirebaseAPIKey`.
     Values: SYNC_URL = `https://read-sync-82386277894.asia-south1.run.app`
     (note xcconfig treats `//` as a comment: write it as `https:/$()/...`), and the
     `VITE_FIREBASE_API_KEY` value from the repo root `.env`.
   - Generate an Info.plist via xcodegen `info:` (no storyboard; SwiftUI lifecycle).
2. `ios-native/.gitignore`: `Read.xcodeproj/`, `build/`, `DerivedData/`, `*.xcuserstate`,
   `Read/Resources/ReaderWeb/` (built output of a later task).
3. App code (`Read/App/`):
   - `ReadApp.swift`: `@main` App with a `TabView`: "Library" (books.vertical) and
     "Settings" (gearshape) tabs, each a placeholder view in its own file
     (`Read/Library/LibraryView.swift`, `Read/Settings/SettingsView.swift`).
   - `AppConfig.swift`: reads `ReadSyncURL` and `ReadFirebaseAPIKey` from
     `Bundle.main` into a struct; Settings shows the sync URL host as a small caption.
4. `ReadTests/AppConfigTests.swift`: asserts the config loads a non-empty https sync
   URL and API key.
5. `ios-native/scripts/test.sh` (bash, `set -euo pipefail`, runnable from any cwd):
   - `cd` to `ios-native/`, run `xcodegen generate --quiet`.
   - Pick a simulator: the first *available* iPhone from
     `xcrun simctl list devices available -j` (parse with `python3` or `plutil`), by UDID.
   - `xcodebuild test -project Read.xcodeproj -scheme Read -destination "id=<udid>"
     -derivedDataPath build/DerivedData CODE_SIGNING_ALLOWED=NO -quiet`
     (show failures clearly; exit non-zero on failure).
   - If `Read/Resources/ReaderWeb` is referenced later, it is fine for it to not exist yet.
6. `ios-native/README.md`: 10–20 lines — what this is, how to run tests, how to build
   for the phone (`xcodebuild -scheme Read -destination 'generic/platform=iOS' ...`
   is enough as a pointer; the supervisor will refine it).

## Acceptance (the supervisor will check)

- `ios-native/scripts/test.sh` exits 0 and the test ran (not skipped).
- `git status` shows only new files under `ios-native/` (no generated .xcodeproj committed).
- No secrets other than the public Firebase Web API key.
- `ios-native/tasks/T1-skeleton.report.md` written.
