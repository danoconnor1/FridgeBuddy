# Fridge Buddy

A web app to track items in your fridge and get recipe suggestions based on what you have.

## Features

- Track fridge items with expiration dates
- Get alerts for items expiring soon
- Store favorite recipes with ingredients
- Get recipe suggestions based on available items
- Fully persistent — data saves to your device
- Optional Google sign-in to share a household across devices
- Works on mobile (add to home screen on iPhone)

## How to use

1. Add items to your fridge with expiration dates
2. Add your favorite recipes and their ingredients
3. Get instant suggestions for recipes you can make
4. Be notified when items are about to expire

## Installation

Just open the URL in your browser. To add to iPhone home screen:

1. Open in Safari
2. Tap the Share button
3. Select "Add to Home Screen"
4. Name it "Fridge Buddy"
5. It appears as an app on your home screen

## Your data

Your data is saved in your browser's local storage, so it persists when you close the app and works offline. While you are signed out, nothing is sent to a server.

## Household sharing

Sign in with Google (the account button in the header) to share one fridge across devices and people. The button only appears once Supabase is set up (see below).

- **Create a household** to upload the data on this device.
- **Invite someone** to get a single-use code, valid for 7 days.
- **Join a household** with a code. A backup of this device's data downloads first, then the household's data replaces it.
- Each person can belong to one household. Theme and the current tab stay per device.
- If two people change the same item, the last change to sync wins. A delete wins over an edit.
- Emptying the fridge or importing a file affects the whole household.
- Signing out keeps a copy of the data on the device. Leaving a household does not delete it from the server.

## Setting up sync

Use two Supabase projects, one for local development and one for the live site.

1. Create the projects (for example `fridgebuddy-dev` and `fridgebuddy-prod`).
2. In Google Cloud, create a web OAuth client. Add `https://<project-ref>.supabase.co/auth/v1/callback` for each project as an authorized redirect URI, and publish the consent screen.
3. In each project, enable the Google provider under Authentication with the client ID and secret.
4. In each project's URL configuration, allow the app's address: `http://localhost:8000/**` for dev, the GitHub Pages URL for prod.
5. In each project's SQL editor, run `supabase/schema.sql`. It is safe to run again.
6. Put each project's URL and publishable (anon) key in `supabase-config.js`. `localhost` uses `dev`; everything else uses `prod`.

The publishable key is safe to commit because row level security protects the data. Never commit or share the `service_role` key.

Free Supabase projects pause after a week without activity. The app keeps working from local data; restore the project in the Supabase dashboard to resume syncing.

## Tests

```
node --test 'tests/*.test.js'
```