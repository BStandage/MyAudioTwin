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

Each person gives three things:

1. **Their "How we're connected" card.** Identical for both twins. This is the public hook.
2. **Their "My Audio Twin" card.** It describes the *other* person (city, age, star sign).
3. **Their own age, star sign and nearest city.** Private: only ever compared, never returned by the API.

Screenshots of the two cards can be uploaded instead of typed. The form they fill is the confirm
screen: every field stays editable and anything unread is highlighted.

- **Server reader (first choice):** the browser downscales each screenshot and posts it to
  `/api/read-cards`, which asks a Workers AI vision model (`VISION_MODEL` in [src/worker.js](src/worker.js))
  for the fields as JSON. It goes by meaning, so the cards' different wordings all work. Images are not stored.
- **On-device fallback:** if that call fails (for example the free daily AI allowance is used up), the
  browser reads the screenshots itself with tesseract.js and tolerant patterns.
- **Failure log:** any read that comes back incomplete is recorded in the `parse_log` table with the
  missing field names and the text the reader produced, never the image. View it with `npm run parse-log`.

### Verification ([lib/match.js](lib/match.js))

Two people are shown to each other only if **all** of this holds:

- same bridge artists (unordered, normalized), same connected song, same play count
- same shared-artist count and same shared genre, where both people filled those in (not every card shows them)
- at least 2 of 3 facts on my twin card match what they said about themselves (age may be off by one)
- at least 2 of 3 facts on their twin card match what I said about myself

The connected card alone proves nothing, because it gets posted publicly. The share image therefore hides the
numbers, and an impostor has no card that describes the person they are imitating. People who copy the
public part but fail the proof are counted ("1 person entered your card but couldn't prove it") and never shown.

A verified match shows only the other person's display name. Contact details appear once **both** have tapped share.

`score()` keeps the original point values (bridge +50, song +30, plays +15, count +15, instant 100 on
bridge + song + count). It is used to spot people who hold the public part of a card.

### Limits worth knowing

- Someone who knows a person's age, star sign and city, and guesses both hidden numbers, could pass. Writes are
  rate limited per IP (12 per 10 minutes) and the mutual share tap is the backstop.
- If someone posts the original Spotify share instead of ours, the numbers are public and only the facts protect them.
- The server reader runs on the Workers AI free allowance (10,000 neurons a day). Past that, uploads use the
  on-device fallback until the allowance resets.
- No notifications. People come back to the site in the same browser to see whether their twin has arrived.
  The browser holds the only key to their profile, so clearing site data loses access.

## API

- `POST /api/profiles` → `{ id, token }`
- `PUT /api/profiles/:id`, `DELETE /api/profiles/:id`
- `GET /api/profiles/:id/matches` → `{ matches: [{ ref, display_name, you_shared, they_shared, contact }], unverified }`
- `POST /api/profiles/:id/share` with `{ ref }`
- `POST /api/read-cards` with `{ images: [base64 JPEG, ...] }` → `{ fields, cards }` (no auth, rate limited)
- `POST /api/parse-log` with `{ missing, detail }` (used by the on-device fallback)

The profile routes other than create need `Authorization: Bearer <token>`.
