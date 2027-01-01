# Pathfindr

A demo lane director: live camera view, GPS, and glass-style prompts telling you which lane to be in.

## Run

```sh
cp config.example.js config.js   # add your Google Maps key
npm start                        # http://127.0.0.1:8080
npm test
```

Camera and location need HTTPS or `localhost`, so to use it on a phone, host it over HTTPS.

**Try sample drive** needs no key. **Preview the drive** simulates a real route.

## How lane advice works

The Google Maps web APIs don't provide lane data. Pathfindr **estimates** the target lane from your next turn, ramp or fork. The camera is a backdrop only (it does not detect lanes), so you set the lane count (2–5) and tap the lane you're in. The app can't see lane changes, so tap again after moving. Right-hand traffic is assumed.

## API key safety

- `config.js` is git-ignored; never commit a key.
- Any key used in a browser is visible to visitors. Restrict it to your site's HTTP referrers and to the Maps JavaScript and Routes APIs, and set a daily quota.
- Maps loads only when you request a real route. Rerouting is limited to 5 per trip, at least 30 s apart.

This is a demo, not a certified navigation system. Road signs and markings always come first.