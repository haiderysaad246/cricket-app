# Cricket Offline Scorer

The current test build implements the offline **Players** and **Teams** screens.
Their layout, colors, and controls reuse the PWA's local styles. Players can be
added, searched, edited, and deleted; teams can be created, edited, and deleted
with player rosters and a captain. Player and team images and player stats are
not part of this app.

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

The browser preview uses local browser storage for development. Android uses
the app's SQLite database. Neither mode calls the PWA backend or requires an
internet connection.
