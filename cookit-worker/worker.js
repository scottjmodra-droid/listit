// Cook It import helper — deployed automatically by Cloudflare from GitHub (cookit-worker/).
// Secrets (Settings → Variables and Secrets): ANTHROPIC_API_KEY, TMDB_API_KEY, OMDB_API_KEY

const APP_CODE = 'cindy';
const MODEL = 'claude-sonnet-5-5';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
};
const json = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { ...CORS, 'Content-Type': 'application/json' } });

const RULES = `Use Australian English, metric units (g, kg, ml, L, tsp, tbsp, cups ok for small amounts), °C oven temps, and Australian ingredient names (coriander, capsicum, zucchini, eggplant, spring onion, plain flour, caster sugar, mince).
Return ONLY JSON, no other text, in this shape:
{"title":"","servings":4,"calsPerServing":500,"tags":["2-4 short tags e.g. quick, vegetarian, pasta"],"ingredients":["400 g spaghetti","2 cloves garlic, finely chopped"],"steps":["One clear step per item, short enough to read from across the kitchen. Keep times like 10 minutes."],"notes":""}
Ingredients must start with the amount then unit. calsPerServing is your best estimate from the ingredients.`;

async function claude(env, content) {
  const r = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'x-api-key': env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
    body: JSON.stringify({ model: MODEL, max_tokens: 4000, messages: [{ role: 'user', content }] }),
  });
  const j = await r.json();
  if (!r.ok) throw new Error((j.error && j.error.message) || 'API error ' + r.status);
  const text = j.content.map(c => c.text || '').join('');
  const m = text.match(/\{[\s\S]*\}/);
  if (!m) throw new Error('Could not read a recipe');
  return JSON.parse(m[0]);
}

async function pageText(url) {
  const r = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1' } });
  if (!r.ok) throw new Error(r.status === 403 || r.status === 401 || r.status === 429 ? 'BLOCKED' : 'Site returned ' + r.status);
  const html = await r.text();
  const og = (html.match(/<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)/i) || html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:image/i) || [])[1] || '';
  // Most recipe sites include structured recipe data. Only trust it if it actually has the ingredients.
  const ld = [...html.matchAll(/<script[^>]*application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)].map(m => m[1]).filter(s => /recipeIngredient/.test(s));
  // Also send the readable page text, starting at the recipe card if we can find it
  let text = html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>|<nav[\s\S]*?<\/nav>|<header[\s\S]*?<\/header>|<footer[\s\S]*?<\/footer>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ');
  const at = text.search(/\bIngredients\b/i);
  if (at > 2000) text = text.slice(at - 2000);
  const parts = [];
  if (ld.length) parts.push('STRUCTURED RECIPE DATA:\n' + ld.join('\n').slice(0, 25000));
  parts.push('PAGE TEXT:\n' + text.slice(0, ld.length ? 15000 : 40000));
  return { og, text: parts.join('\n\n') };
}


// ---- To Watch lookups (TMDB for search/posters/where to watch, OMDb for Rotten Tomatoes + IMDb) ----
async function tmdb(env, path) {
  const sep = path.includes('?') ? '&' : '?';
  const r = await fetch(`https://api.themoviedb.org/3${path}${sep}api_key=${env.TMDB_API_KEY}`);
  if (!r.ok) throw new Error('TMDB ' + r.status);
  return r.json();
}
const IMG = p => p ? 'https://image.tmdb.org/t/p/w185' + p : '';
async function watchSearch(env, q) {
  const j = await tmdb(env, `/search/multi?query=${encodeURIComponent(q)}&include_adult=false&region=AU&language=en-AU`);
  return (j.results || []).filter(x => x.media_type === 'movie' || x.media_type === 'tv').slice(0, 8).map(x => ({
    id: x.id, type: x.media_type, title: x.title || x.name,
    year: (x.release_date || x.first_air_date || '').slice(0, 4), poster: IMG(x.poster_path),
  }));
}
async function watchDetail(env, id, type) {
  const d = await tmdb(env, `/${type}/${id}?append_to_response=external_ids,watch/providers,videos&language=en-AU`);
  const au = (d['watch/providers'] && d['watch/providers'].results && d['watch/providers'].results.AU) || {};
  const providers = (au.flatrate || []).map(p => p.provider_name);
  const vid = (d.videos && d.videos.results || []).find(v => v.site === 'YouTube' && v.type === 'Trailer');
  const imdbId = d.imdb_id || (d.external_ids && d.external_ids.imdb_id) || '';
  let rt = '', imdb = '';
  if (imdbId && env.OMDB_API_KEY) {
    try {
      const o = await (await fetch(`https://www.omdbapi.com/?i=${imdbId}&apikey=${env.OMDB_API_KEY}`)).json();
      imdb = o.imdbRating && o.imdbRating !== 'N/A' ? o.imdbRating : '';
      const r = (o.Ratings || []).find(x => x.Source === 'Rotten Tomatoes');
      rt = r ? r.Value : '';
    } catch (e) {}
  }
  return {
    tmdbId: id, type, title: d.title || d.name,
    year: (d.release_date || d.first_air_date || '').slice(0, 4),
    poster: IMG(d.poster_path), plot: d.overview || '',
    genres: (d.genres || []).map(g => g.name),
    runtime: d.runtime || (d.episode_run_time && d.episode_run_time[0]) || null,
    seasons: d.number_of_seasons || null,
    providers, trailer: vid ? 'https://www.youtube.com/watch?v=' + vid.key : '',
    imdbId, rt, imdb,
  };
}


// ---- Per-household monthly limits (stops a big bill if someone imports a whole website) ----
const LIMITS = { imports: 30, estimates: 100 };   // per household per month (Scott can override in KV: limit:<code>)
const DAILY_ALL = 150;                            // safety net across everyone per day
const DB = 'https://list-it-42be0-default-rtdb.firebaseio.com';
async function householdExists(code) {
  if (!/^[a-z]+(-[a-z]+){2}$/.test(code || '')) return false;
  const r = await fetch(`${DB}/households/${code}/meta/created.json`);
  return r.ok && (await r.text()) !== 'null';
}
const month = () => new Date().toISOString().slice(0, 7);
async function usage(env, hh) {
  const kv = env.USAGE; if (!kv) return null;
  const u = JSON.parse((await kv.get(`use:${hh}:${month()}`)) || '{"imports":0,"estimates":0}');
  const o = JSON.parse((await kv.get(`limit:${hh}`)) || '{}');
  return { u, lim: { ...LIMITS, ...o } };
}
async function charge(env, hh, kind, onlyCheck) {
  const kv = env.USAGE; if (!kv) return; // limits switch on once the USAGE store is connected
  const x = await usage(env, hh);
  if (x.u[kind] >= x.lim[kind]) throw new Error(`You've used this month's ${x.lim[kind]} ${kind === 'imports' ? 'recipe imports' : 'calorie estimates'} — it resets on the 1st.`);
  const dayKey = `day:${new Date().toISOString().slice(0, 10)}`;
  const day = parseInt((await kv.get(dayKey)) || '0');
  if (day >= DAILY_ALL) throw new Error('Imports are paused for today — try again tomorrow.');
  if (onlyCheck) return;
  x.u[kind] = (x.u[kind] || 0) + 1;
  await kv.put(`use:${hh}:${month()}`, JSON.stringify(x.u), { expirationTtl: 60 * 60 * 24 * 800 });
  await kv.put(dayKey, String(day + 1), { expirationTtl: 60 * 60 * 48 });
}

export default {
  async fetch(req, env) {
    if (req.method === 'OPTIONS') return new Response(null, { headers: CORS });
    if (req.method !== 'POST') return json({ error: 'POST only' }, 405);
    try {
      const b = await req.json();
      if (b.code !== APP_CODE) return json({ error: 'Wrong code' }, 403);
      // New multi-household app sends its household code; the old app doesn't (allowed until everyone moves over)
      const hh = b.household || '';
      if (hh && !(await householdExists(hh))) return json({ error: 'Unknown household' }, 403);
      const ADMIN_HH = 'clementine-cashew-lettuce';
      if (hh && env.USAGE && (await env.USAGE.get(`blocked:${hh}`))) return json({ error: 'This household has been closed.' }, 403);
      // Weekly backup sent by the app (photos excluded); keeps the last ~5 weeks
      if (b.backup && hh && env.USAGE) {
        const s = JSON.stringify(b.backup);
        if (s.length > 5000000) return json({ error: 'Backup too large' }, 413);
        await env.USAGE.put(`backup:${hh}:${new Date().toISOString().slice(0, 10)}`, s, { expirationTtl: 60 * 60 * 24 * 36 });
        return json({ ok: true });
      }
      // Scott's admin view: every household's names and monthly usage
      if (b.admin && hh === ADMIN_HH && env.USAGE) {
        if (b.block !== undefined && b.target) { if (b.block) await env.USAGE.put(`blocked:${b.target}`, '1'); else await env.USAGE.delete(`blocked:${b.target}`); }
        const rows = {};
        const row = code => (rows[code] = rows[code] || { code, months: {} });
        for (const k of (await env.USAGE.list({ prefix: 'use:' })).keys) { const [, code, m] = k.name.split(':'); row(code).months[m] = JSON.parse((await env.USAGE.get(k.name)) || '{}'); }
        for (const k of (await env.USAGE.list({ prefix: 'backup:' })).keys) { const [, code, d] = k.name.split(':'); const r = row(code); if (!r.lastBackup || d > r.lastBackup) r.lastBackup = d; }
        for (const k of (await env.USAGE.list({ prefix: 'blocked:' })).keys) row(k.name.slice(8)).blocked = true;
        await Promise.all(Object.values(rows).map(async r => { try { const m = await (await fetch(`${DB}/households/${r.code}/meta/members.json`)).json(); r.names = Object.values(m || {}).map(x => x.name); } catch (e) {} }));
        return json({ households: Object.values(rows) });
      }
      if (b.usage) { const x = hh ? await usage(env, hh) : null; return json(x ? { imports: x.u.imports || 0, importLimit: x.lim.imports, estimates: x.u.estimates || 0, estimateLimit: x.lim.estimates } : {}); }

      if (b.watchSearch) return json({ results: await watchSearch(env, b.watchSearch) });
      if (b.watchDetail) return json(await watchDetail(env, b.watchDetail.id, b.watchDetail.type));
      // Check the limit first, but only count it once a recipe actually comes back
      if (hh && (b.estimate || b.url || b.image)) await charge(env, hh, b.estimate ? 'estimates' : 'imports', true);
      const done = async res => { if (hh) await charge(env, hh, b.estimate ? 'estimates' : 'imports'); return json(res); };
      if (b.estimate) {
        const out = await claude(env, `Estimate calories per serving for this recipe serving ${b.estimate.servings}. Ingredients:\n${b.estimate.ingredients.join('\n')}\nReturn ONLY JSON: {"calsPerServing":number}`);
        return done({ calsPerServing: Math.round(out.calsPerServing) });
      }
      if (b.url) {
        const { og, text } = await pageText(b.url);
        const out = await claude(env, `Extract the recipe from this webpage content. Also include "imageUrl": the full URL of the main photo of the finished dish if one is in the content, else "".\n${RULES}\n\nPAGE:\n${text}`);
        out.imageUrl = out.imageUrl || og || '';
        if (out.imageUrl && !/^https?:/.test(out.imageUrl)) out.imageUrl = new URL(out.imageUrl, b.url).href;
        // Download the photo here so the app keeps its own copy (many sites block other apps loading their images)
        if (out.imageUrl) {
          try {
            const ir = await fetch(out.imageUrl, { headers: { 'User-Agent': 'Mozilla/5.0', 'Referer': b.url } });
            const type = ir.headers.get('content-type') || '';
            if (ir.ok && type.startsWith('image/')) {
              const buf = new Uint8Array(await ir.arrayBuffer());
              if (buf.length < 4000000) {
                let bin = '';
                for (let i = 0; i < buf.length; i += 32768) bin += String.fromCharCode(...buf.subarray(i, i + 32768));
                out.imageData = `data:${type.split(';')[0]};base64,${btoa(bin)}`;
              }
            }
          } catch (e) {}
        }
        return done(out);
      }
      if (b.image) {
        const [, type, data] = b.image.match(/^data:(image\/\w+);base64,(.*)$/) || [];
        if (!data) return json({ error: 'Bad image' }, 400);
        return done(await claude(env, [
          { type: 'image', source: { type: 'base64', media_type: type, data } },
          { type: 'text', text: `Read the recipe in this photo (could be a cookbook page, screenshot or handwritten card).
Also include "dishBox": if the image contains a photo of the finished dish, its position as [left, top, right, bottom] fractions of the image width/height (0 to 1); otherwise null.\n${RULES}` },
        ]));
      }
      return json({ error: 'Nothing to import' }, 400);
    } catch (e) {
      return json({ error: e.message }, 500);
    }
  },
};
