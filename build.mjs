// Veltsos site build: refreshes the news + publications feed and writes dist/index.html.
// Run: node build.mjs            (fetch fresh feed, then build)
//      node build.mjs --offline  (rebuild from data/feed.json without fetching)
import { readFile, writeFile, mkdir } from 'node:fs/promises';

const OFFLINE = process.argv.includes('--offline');

// Family members followed in the feed. `openalex` ids come from https://api.openalex.org/authors?search=veltsos
// Add a person by adding a line; `match` is used to tag news headlines.
const PEOPLE = [
  { key: 'chris',    name: 'Chris',    full: 'Chris Veltsos',    match: /\b(chris|christophe)\b/i, openalex: ['A5042831305'] },
  { key: 'jennifer', name: 'Jennifer', full: 'Jennifer Veltsos', match: /\bjennifer\b/i,           openalex: ['A5052851049'] },
  { key: 'paris',    name: 'Paris',    full: 'Paris Veltsos',    match: /\bparis veltsos\b/i,      openalex: ['A5019328731'] },
  { key: 'philippe', name: 'Philippe', full: 'Philippe Veltsos', match: /\bphilippe\b/i,           openalex: ['A5049017307'] },
];
const NEWS_QUERIES = ['"Veltsos"', ...PEOPLE.map(p => `"${p.full}"`)];
const SKIP_NEWS = /obituar|funeral|memorial|passed away|in loving memory/i; // other families' obituaries are noise
// Countries already shown with a flag on the globe; other countries where people named Veltsos are recorded become plain dots.
const FAMILY_COUNTRIES = ['GR', 'CH', 'FR', 'DE', 'EG', 'US'];
// Known people named Veltsos who are not in OpenAlex: { country: 'CA', lat: 45.5, lng: -73.6, label: 'Montreal' }
const MANUAL_PLACES = [];
const MAX_PER_PERSON = 8, MAX_NEWS = 12, MAX_OTHERS = 6;

const sleep = ms => new Promise(r => setTimeout(r, ms));
// Retries rate limits (429) and server errors with a growing pause
const get = async (url, as = 'json') => {
  for (let attempt = 0; ; attempt++) {
    const r = await fetch(url, { headers: { 'User-Agent': 'veltsos-site-build/1.0' } });
    if (r.ok) return as === 'json' ? r.json() : r.text();
    if (attempt < 3 && (r.status === 429 || r.status >= 500)) { await sleep(4000 * (attempt + 1)); continue; }
    throw new Error(`${r.status} ${url}`);
  }
};
const decode = s => s.replace(/<!\[CDATA\[|\]\]>/g, '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
  .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").trim();
const tag = (xml, t) => decode((xml.match(new RegExp(`<${t}[^>]*>([\\s\\S]*?)</${t}>`)) || [])[1] || '');
const key = t => t.toLowerCase().normalize('NFD').replace(/[^a-z0-9]/g, '').slice(0, 60);
const day = d => new Date(d).toISOString().slice(0, 10);

async function publications() {
  const out = [];
  const known = new Set(PEOPLE.flatMap(p => p.openalex));
  for (const p of PEOPLE) {
    for (const id of p.openalex) {
      const d = await get(`https://api.openalex.org/works?filter=author.id:${id}&sort=publication_date:desc&per-page=${MAX_PER_PERSON}` +
        `&select=id,title,publication_date,type,primary_location,doi`);
      for (const w of d.results) out.push(work(w, p.key));
    }
  }
  // Other people named Veltsos in the index
  const a = await get('https://api.openalex.org/authors?search=veltsos&per-page=50&select=id,display_name,works_count,last_known_institutions,affiliations');
  const others = a.results.filter(x => !known.has(x.id.split('/').pop()) && /veltsos/i.test(x.display_name.normalize('NFD').replace(/\p{M}/gu, '')));
  if (others.length) {
    const ids = others.map(x => x.id.split('/').pop()).join('|');
    const d = await get(`https://api.openalex.org/works?filter=author.id:${ids}&sort=publication_date:desc&per-page=${MAX_OTHERS}` +
      `&select=id,title,publication_date,type,primary_location,doi,authorships`);
    for (const w of d.results) {
      const au = (w.authorships || []).find(x => others.some(o => o.id === x.author?.id));
      out.push({ ...work(w, 'others'), who: au?.author?.display_name || 'Veltsos' });
    }
  }
  // Institutions of everyone named Veltsos, current and past, outside the family countries
  const veltsos = a.results.filter(x => /veltsos/i.test(x.display_name.normalize('NFD').replace(/\p{M}/gu, '')));
  const inst = new Map();
  for (const x of veltsos) for (const i of [...(x.last_known_institutions || []), ...(x.affiliations || []).map(f => f.institution)])
    if (i?.country_code && !FAMILY_COUNTRIES.includes(i.country_code)) inst.set(i.id.split('/').pop(), i.country_code);
  let places = [];
  if (inst.size) {
    const g = await get(`https://api.openalex.org/institutions?filter=openalex_id:${[...inst.keys()].join('|')}&per-page=50&select=id,display_name,country_code,geo`);
    places = g.results.filter(i => i.geo?.latitude != null).map(i => ({ country: i.country_code, lat: i.geo.latitude, lng: i.geo.longitude, label: i.geo.city || i.display_name }));
  }
  places = [...places, ...MANUAL_PLACES].filter((p, i, all) => all.findIndex(q => q.label === p.label) === i);
  const stats = {
    otherCountries: [...new Set(places.map(p => p.country))].sort(),
    authors: a.results.filter(x => /veltsos/i.test(x.display_name.normalize('NFD').replace(/\p{M}/gu, ''))).length,
    works: a.results.reduce((s, x) => s + (x.works_count || 0), 0),
    variants: [...new Set(a.results.map(x => x.display_name.split(' ').pop()))],
  };
  return { items: out, stats, places };
}
const work = (w, person) => ({
  kind: 'publication', person, title: decode(w.title || 'Untitled'), date: w.publication_date,
  type: (w.type || 'article').replace(/-/g, ' '),
  source: w.primary_location?.source?.display_name || '',
  url: w.doi || w.primary_location?.landing_page_url || w.id,
});

async function news() {
  const seen = new Set(), out = [];
  let failed = 0;
  for (const q of NEWS_QUERIES) {
    let xml;
    try { xml = await get(`https://news.google.com/rss/search?q=${encodeURIComponent(q)}&hl=en-US&gl=US&ceid=US:en`, 'text'); }
    catch (e) { failed++; console.warn(`news: skipped ${q} (${e.message})`); continue; }
    await sleep(1500);
    for (const it of xml.split('<item>').slice(1)) {
      const raw = tag(it, 'title'), source = tag(it, 'source');
      const title = source && raw.endsWith(' - ' + source) ? raw.slice(0, -(source.length + 3)) : raw;
      if (!title || SKIP_NEWS.test(raw) || seen.has(title.toLowerCase())) continue;
      seen.add(title.toLowerCase());
      const person = PEOPLE.find(p => p.match.test(title) || q.includes(p.full))?.key || 'others';
      out.push({ kind: 'news', person, title, date: day(tag(it, 'pubDate')), source, url: tag(it, 'link') });
    }
  }
  if (failed === NEWS_QUERIES.length) throw new Error('Google News refused every query');
  return out.sort((a, b) => b.date.localeCompare(a.date)).slice(0, MAX_NEWS);
}

await mkdir('data', { recursive: true });
await mkdir('dist', { recursive: true });

let feed;
if (OFFLINE) {
  feed = JSON.parse(await readFile('data/feed.json', 'utf8'));
} else {
  // A source that fails keeps its items from the last successful build, so the site always deploys
  let prev = { items: [], stats: {}, places: [] };
  try { prev = JSON.parse(await readFile('data/feed.json', 'utf8')); } catch {}
  const pub = await publications().catch(e => {
    console.warn(`publications: kept previous (${e.message})`);
    return { items: prev.items.filter(x => x.kind === 'publication'), stats: prev.stats, places: prev.places || [] };
  });
  const nw = await news().catch(e => {
    console.warn(`news: kept previous (${e.message})`);
    return prev.items.filter(x => x.kind === 'news');
  });
  let manual = [];
  try { manual = JSON.parse(await readFile('data/manual.json', 'utf8')); } catch {}
  const items = [...manual, ...pub.items, ...nw]
    .filter((x, i, a) => a.findIndex(y => key(y.title) === key(x.title)) === i)
    .sort((a, b) => (b.date || '').localeCompare(a.date || ''));
  feed = { updated: day(Date.now()), people: PEOPLE.map(({ key, name, full }) => ({ key, name, full })), stats: pub.stats, places: pub.places, items };
  await writeFile('data/feed.json', JSON.stringify(feed, null, 1));
  console.log(`feed: ${items.length} items (${pub.items.length} publications, ${nw.length} news, ${manual.length} manual)`);
}

// JSON inside <script> must not be able to close the tag
const safe = o => JSON.stringify(o).replace(/</g, '\\u003c');
const land = JSON.parse(await readFile('node_modules/world-atlas/land-110m.json', 'utf8'));
const html = (await readFile('src/index.html', 'utf8'))
  .replace('__FEED__', () => safe(feed))
  .replace('__LAND__', () => safe(land));
await writeFile('dist/index.html', html);
console.log(`dist/index.html ${(html.length / 1024).toFixed(0)} KB`);
