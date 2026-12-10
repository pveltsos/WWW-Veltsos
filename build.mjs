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
const MAX_PER_PERSON = 8, MAX_NEWS = 12, MAX_OTHERS = 6;

const get = async (url, as = 'json') => {
  const r = await fetch(url, { headers: { 'User-Agent': 'veltsos-site-build/1.0' } });
  if (!r.ok) throw new Error(`${r.status} ${url}`);
  return as === 'json' ? r.json() : r.text();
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
  const a = await get('https://api.openalex.org/authors?search=veltsos&per-page=50&select=id,display_name,works_count');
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
  const stats = {
    authors: a.results.filter(x => /veltsos/i.test(x.display_name.normalize('NFD').replace(/\p{M}/gu, ''))).length,
    works: a.results.reduce((s, x) => s + (x.works_count || 0), 0),
    variants: [...new Set(a.results.map(x => x.display_name.split(' ').pop()))],
  };
  return { items: out, stats };
}
const work = (w, person) => ({
  kind: 'publication', person, title: decode(w.title || 'Untitled'), date: w.publication_date,
  type: (w.type || 'article').replace(/-/g, ' '),
  source: w.primary_location?.source?.display_name || '',
  url: w.doi || w.primary_location?.landing_page_url || w.id,
});

async function news() {
  const seen = new Set(), out = [];
  for (const q of NEWS_QUERIES) {
    const xml = await get(`https://news.google.com/rss/search?q=${encodeURIComponent(q)}&hl=en-US&gl=US&ceid=US:en`, 'text');
    for (const it of xml.split('<item>').slice(1)) {
      const raw = tag(it, 'title'), source = tag(it, 'source');
      const title = source && raw.endsWith(' - ' + source) ? raw.slice(0, -(source.length + 3)) : raw;
      if (!title || SKIP_NEWS.test(raw) || seen.has(title.toLowerCase())) continue;
      seen.add(title.toLowerCase());
      const person = PEOPLE.find(p => p.match.test(title) || q.includes(p.full))?.key || 'others';
      out.push({ kind: 'news', person, title, date: day(tag(it, 'pubDate')), source, url: tag(it, 'link') });
    }
  }
  return out.sort((a, b) => b.date.localeCompare(a.date)).slice(0, MAX_NEWS);
}

await mkdir('data', { recursive: true });
await mkdir('dist', { recursive: true });

let feed;
if (OFFLINE) {
  feed = JSON.parse(await readFile('data/feed.json', 'utf8'));
} else {
  const [pub, nw] = await Promise.all([publications(), news()]);
  let manual = [];
  try { manual = JSON.parse(await readFile('data/manual.json', 'utf8')); } catch {}
  const items = [...manual, ...pub.items, ...nw]
    .filter((x, i, a) => a.findIndex(y => key(y.title) === key(x.title)) === i)
    .sort((a, b) => (b.date || '').localeCompare(a.date || ''));
  feed = { updated: day(Date.now()), people: PEOPLE.map(({ key, name, full }) => ({ key, name, full })), stats: pub.stats, items };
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
