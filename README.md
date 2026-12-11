# veltsos.com

A single-page site for the Veltsos family name: animated globe, the name in Latin and Greek letters,
figures, the name's origin, a news + publications feed, and contact.

## Build

    npm ci
    node build.mjs            # fetch fresh feed (OpenAlex + Google News), write dist/index.html
    node build.mjs --offline  # rebuild from data/feed.json without fetching

`dist/index.html` is the whole site: upload it to any static host (GitHub Pages, Cloudflare Pages, Netlify).
Behind a corporate proxy, run with `NODE_USE_ENV_PROXY=1` (Node 22.21+).

## Editing

- Page and styles: `src/index.html` (`__FEED__` and `__LAND__` are filled in by the build).
- People followed in the feed: `PEOPLE` at the top of `build.mjs` (OpenAlex author ids).
- Hand-picked items: `data/manual.json`, an array of
  `{"kind":"news","person":"chris","title":"…","date":"2026-05-01","source":"…","url":"https://…"}`.
- News headlines mentioning obituaries or funerals are skipped (they are other families' notices).
- Dots on the globe: institutions (from OpenAlex) of anyone named Veltsos outside the six family countries
  (`FAMILY_COUNTRIES` in `build.mjs`). Add people not in OpenAlex to `MANUAL_PLACES`.
- Translation: the GTranslate flag widget (EN default; FR, EL, AR, DE), configured in `window.gtranslateSettings`
  near the end of `src/index.html`. Mark text that must stay as written with `class="notranslate" translate="no"`.

## Refresh

`.github/workflows/refresh.yml` rebuilds and deploys quarterly and on every push to `main`.
