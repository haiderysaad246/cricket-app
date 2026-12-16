# Cricket Offline Scorer

The mobile app provides offline counterparts for the PWA's **Players**,
**Teams**, **Points**, player profiles, and **TCL** tournament and live-scoring
workflows. It includes tournament fixtures, temporary matches, substitutes,
fielding records, match/session MVPs, Super Overs, and automatic playoff
progression. Layout and controls reuse the PWA styles where practical.

In live matches, tap the **Batters** panel on the score card to change the
striker or non-striker. Choose **Add substitute** in the player picker to use a
reserve player; runs and balls carry over when replacing an active batter.
Tap the current **Bowler** to change bowlers. During an over, choose whether to
split the over with a new bowler or correct a wrong bowler. Both player pickers
include eligible substitutes. Fixture matches use the single non-playing
reserve team; temporary matches use players assigned to the tournament teams.
Full Records logs manual strike rotations and batter/bowler changes in the
PWA's natural-language format; scored deliveries use its matching commentary,
such as "Alex hits six to Sam."

Android stores data in the app's SQLite database. The browser preview uses
local browser storage. Neither mode syncs with the PWA backend, so PWA login,
server administration, and cross-device data sync are not available.

## Tournament archive

Open a tournament and choose **Export tournament archive** under **More
actions**. On Android, use the share sheet to save or transfer the JSON file;
the browser version downloads it directly. The archive contains the selected
tournament's matches and scoring history, plus the local player and team
catalog needed to recreate the records.

In the PWA, sign in as an admin, open **TCL**, choose the JSON file under
**Import Archive**, and confirm. Import creates new player, team, tournament,
and match records with remapped IDs; it never replaces existing records. The
PWA accepts archive files up to 100 MB.

## Requirements

- Node.js 24 or newer
- Android Studio with the Android SDK installed

## Run in Android Studio

From this directory:

```powershell
npm install
npm run android:sync
npm run android:open
```

The Android project has already been generated. `android:add` is only needed
when creating the native project for the first time. After code changes, run
`npm run android:sync` and launch the app from Android Studio.

The source handoff archive is `mobile-scorer-source.zip`. It omits dependency
folders, generated web assets, and the built APK.
