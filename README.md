# MyAudioTwin

Find the person on the other side of your audio twin card. Unofficial. Not affiliated with Spotify.

Runs entirely on Cloudflare's free tier: a Worker for the API, D1 (SQLite) for storage, static assets for the site.
There are no accounts and no paid services.

## Run locally

```sh
npm install
npm run dev      # applies migrations to a local database, serves http://localhost:8787
npm test
```

## Deploy (free)

```sh
npx wrangler login
npx wrangler d1 create myaudiotwin     # copy the printed database_id into wrangler.toml
npm run deploy                         # applies migrations, then deploys
```

The site comes up at `https://myaudiotwin.<your-subdomain>.workers.dev`. A custom domain can be attached in the
Cloudflare dashboard; the share card prints whatever host the site is served from.

## How it works

Each person gives:

1. **Their "How we're connected" card, if they got one.** Not everyone does, so the whole section has a
   "Didn't get this screen? Skip" button and the twin card alone is enough. Identical for both twins. It is modular: each card shows a random
   subset of bridge artists, shared genre, a shared song with play count, a shared listening-age decade, and a
   shared-artist count.
2. **Their "My Audio Twin" card.** It describes the *other* person (location, age, star sign).
3. **Their own age, star sign and nearest city.** Private: only ever compared, never returned by the API.

**Every card field is optional.** A profile needs either both bridge artists, or the twin's location plus two
more twin-card details; otherwise the form says "Add a couple more details so we can match you." Each section
says once to leave blank anything the card didn't show.

The listening-age decade ("Your listening ages are both in the 20s") is Wrapped's listening age for the pair.
It is stored as `shared_listening_age_decade` and is never compared with, or read into, anyone's real age.

### Reading screenshots

A screenshot of the twin card (and of the connected card, if there is one) can be uploaded instead of typed. The form they fill is the confirm screen:
every field stays editable, and anything not read is simply left blank.

- **Server reader (first choice):** the browser downscales each screenshot and posts it to
  `/api/read-cards`, which asks a Workers AI vision model (`VISION_MODEL` in [src/worker.js](src/worker.js))
  for the fields as JSON. It goes by meaning, so the cards' different wordings all work. Images are not stored.
- **Paid fallback (optional):** when the free Workers AI allowance is used up, the same request goes to
  Gemini if a key is set with `npx wrangler secret put GEMINI_API_KEY`. `GEMINI_DAILY_CAP` in
  [wrangler.toml](wrangler.toml) limits how many images it may read per day, which caps the bill.
- **On-device fallback:** if that call fails (for example the free daily AI allowance is used up), the
  browser reads the screenshots itself with tesseract.js and tolerant patterns.
- **Failure log:** a read is recorded in the `parse_log` table when a card is not recognised, a connected card
  yields nothing, or a twin card is missing location, age or sign. It stores the missing field names and the
  text the reader produced, never the image. View it with `npm run parse-log`.

### Matching ([lib/match.js](lib/match.js))

Only fields **both** people filled in are compared. A field missing on either side cannot match and cannot
count against. Confidence is points earned / points possible over those shared fields:

| Field | Points | On the share card? |
| --- | --- | --- |
| Bridge artists (unordered pair, normalized) | 50 | yes |
| Connected song | 30 | yes |
| Song play count | 15 | hidden |
| Shared-artist count | 15 | hidden |
| Shared genre | 10 | yes |
| Listening-age decade | 10 | yes |
| Each twin-card fact vs. the other person's own answer (age within one, star sign, city), both directions | 25 each | age and sign: no. city: yes |

Two people are shown to each other only when it is certain. With thousands of sign-ups, popular bridge
artists, ages bunched in the early twenties and twelve star signs collide by chance all the time, so all of
these must hold:

- **both directions pass:** each person's twin card gets the other's age (within one year) and star sign
  (exactly) right. A blank twin card cannot be verified, so it cannot match
- at least 4 fields in common, with confidence of at least 70%
- if both gave bridge artists, they are the same pair
- they do not hold the identical twin card (that is one person who signed up twice)
- without matching bridge artists or song (twin-card-only profiles): at least one card also names the other
  person's city, and neither names a different one. With them, a different city is ignored (the card names
  a nearby metro area, people type their own town)

A **near miss** (same bridge artists and something more in common, but not a match) is never shown. Both
people just see "some details don't line up, double-check yours against your screenshot", which never says
which detail. Strangers who merely share popular artists, and repeat sign-ups, are not mentioned at all.

The details that prove a twin (ages, signs, cities) can be changed at most 3 times a day per profile. Hitting
the limit flags the profile (`flagged` column, counted on the admin page).

A match shows the other person's display name and the confidence. Contact details appear once **both** have
tapped share.

### Limits worth knowing

- "Missing never penalizes" means someone who leaves their own twin card blank is not checked against you in
  that direction. If a person posts their original Spotify cards (which show the hidden numbers and the twin's
  age and sign), a copycat who enters only that can reach a match. The match card then says their twin card
  does not describe you, and the mutual share tap is the backstop.
- Writes are rate limited per IP (12 per 10 minutes), which also caps guessing.
- The server reader runs on the Workers AI free allowance (10,000 neurons a day). Past that, uploads use the
  on-device fallback until the allowance resets.
- No notifications. People come back to the site in the same browser to see whether their twin has arrived.
  The browser holds the only key to their profile, so clearing site data loses access.

## API

- `POST /api/profiles` → `{ id, token }`
- `PUT /api/profiles/:id`, `DELETE /api/profiles/:id`
- `GET /api/profiles/:id/matches` → `{ matches: [{ ref, display_name, confidence, describes_you, you_shared, they_shared, contact }], unverified }`
- `POST /api/profiles/:id/share` with `{ ref }`
- `POST /api/read-cards` with `{ images: [base64 JPEG, ...] }` → `{ fields, cards }` (no auth, rate limited)
- `POST /api/parse-log` with `{ missing, detail }` (used by the on-device fallback)
- `GET /api/waiting` → `{ total, waiting, lines: [[count, text]] }` for the front-page ticker. Counts only
  (artists, cities, star signs, age decades), groups of 3 or more, cached at the edge for 5 minutes.
  "Waiting" means nobody else has entered the same bridge artists yet.

The profile routes other than create need `Authorization: Bearer <token>`.
