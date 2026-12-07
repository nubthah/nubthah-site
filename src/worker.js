// نُبذة — سيرفر Cloudflare Worker
// الصفحات (public/) يخدمها Cloudflare مباشرة، وهذا الملف يستقبل /api فقط.
// المفاتيح أسرار في Cloudflare (ما تنحط في الملفات):
//   ANTHROPIC_API_KEY  — للذكاء الاصطناعي (الكلمات المفتاحية + ترتيب السيرة + الدورات والشهادات)
//   GOOGLE_CLIENT_ID   — لتسجيل الدخول بـ Google (متغير عادي في wrangler.toml)
//   SESSION_SECRET     — لتوقيع جلسة الدخول
// بدون المفاتيح الموقع يشتغل عادي، والذكاء الاصطناعي يرجع للقاعدة المحلية.

const MODEL = 'claude-haiku-5-5';
const json = (o, s = 200, h = {}) => new Response(JSON.stringify(o), { status: s, headers: { 'content-type': 'application/json; charset=utf-8', ...h } });

function kwPrompt(field){
  return `You are a senior recruiter and ATS (Applicant Tracking System) expert for the Saudi Arabia / GCC job market and global employers.
The user typed their field, specialization or job title: «${field.replace(/[«»]/g,'').slice(0,120)}»

Return ONLY a JSON object, no prose, no markdown fences:
{"field":"<the specialization name in Arabic, short and normalized>",
 "h":[12-16 hard skills / domain keywords exactly as they appear in job postings for this field],
 "t":[6-10 tools, software, systems or equipment used in this field],
 "s":[6 soft skills most valued for this field],
 "c":[3-6 recognized professional certifications or licenses for this field; include Saudi licensing bodies when relevant, e.g. SCFHS, SCE, SOCPA, FAL]}
Every item is {"ar":"<Arabic phrasing used in Saudi job postings>","en":"<standard English term>"}. For brand names (software, certifications) "ar" may equal "en".
Keep each item 1-5 words. No duplicates across groups. Prefer specific, searchable terms over generic ones.
If the input is not a real field, profession or job title, return {"error":"not_a_field"}.`;
}
function crPrompt(field){
  return `You are a senior career advisor for the Saudi Arabia / GCC job market who knows which credentials employers actually value.
The user typed their field, specialization or job title: «${field.replace(/[«»]/g,'').slice(0,120)}»

List the licenses, professional certifications and short courses that add the most value to a CV in this field.
Rules:
- Only real, currently offered, widely recognized credentials and courses. Never invent a certificate, issuer or acronym. If unsure about something, leave it out.
- Put Saudi requirements first when they exist (e.g. SCFHS classification, Saudi Council of Engineers accreditation, SOCPA, FAL license, Ministry of Justice law license, ETEC teaching license).
- Include a few quick, affordable or free courses for beginners (e.g. Google Skillshop, HubSpot Academy, Coursera, Doroob, Tuwaiq Academy) when relevant.
- No prices, no URLs.
Return ONLY a JSON object, no prose, no markdown:
{"field":"<the specialization name in Arabic, short>",
 "items":[{"t":"L|C|S","ar":"<Arabic name as used in Saudi job postings>","en":"<official English name or acronym>","by":"<issuing body>","lvl":"مبتدئ|متوسط|متقدم","why":"<one short Arabic sentence: why it is valuable for this field in Saudi Arabia>","free":false}]}
t: L = license or mandatory professional registration, C = professional certification, S = short course or practical skill program.
Return 8-12 items ordered by value. For brand names "ar" may equal "en".
If the input is not a real field, profession or job title, return {"error":"not_a_field"}.`;
}
function arrPrompt(text, lang){
  return `You are an expert CV writer and ATS specialist for the Saudi Arabia / GCC and global job market.
A job seeker wrote this free text about themselves. It may be messy, in Saudi dialect, mixed Arabic/English, or just a list:
"""
${text.slice(0,12000)}
"""
Organize it into a CV. Write all CV content in ${lang==='ltr'?'professional English':'professional Modern Standard Arabic'}; keep brand, tool and certificate names as they are.
Rules:
- Use ONLY facts the person stated. Never invent companies, dates, numbers, degrees, certificates or skills. Unknown fields are "".
- Rephrase each achievement professionally, starting with a strong action verb; one achievement per line separated by \\n.
- "summary": 2-4 sentences, no first-person pronouns, built only from stated facts (field, years of experience, strengths).
- "title": the professional title implied by the text.
Return ONLY a JSON object, no markdown:
{"p":{"name":"","title":"","email":"","phone":"","city":""},
"summary":"",
"links":[{"t":"LinkedIn|GitHub|Behance|Dribbble|X|Instagram|YouTube|موقع شخصي|Portfolio|أخرى","u":""}],
"xp":[{"a":"job title","b":"company","c":"period, e.g. 2019 – 2024","d":"achievements, one per line"}],
"edu":[{"a":"degree and major","b":"institution","c":"year","d":""}],
"skills":["..."],
"langs":[{"a":"language name","b":"اللغة الأم|متقدم|متوسط|مبتدئ"}],
"certs":[{"a":"name","b":"issuer","c":"year"}],
"courses":[{"a":"name","b":"provider","c":"year"}],
"projects":[{"a":"name","b":"link","c":"year","d":"description"}],
"vol":[{"a":"role","b":"organization","c":"period","d":""}],
"awards":[{"a":"award","b":"issuer","c":"year"}],
"interests":["..."],
"extra":[{"k":"الجنسية|تاريخ الميلاد|رخصة القيادة|الحالة الاجتماعية|العنوان","v":""}],
"tips":["3-6 short, specific suggestions in Saudi-friendly Arabic about what is missing or weak in this CV, e.g. achievements without numbers, no LinkedIn link, missing skills section, summary too generic"]}
Omit keys whose arrays would be empty.`;
}

// حد بسيط للطلبات (لكل نسخة من الـ Worker)
const hits = new Map();
function limited(ip, key, max){
  const k = key + ':' + ip, now = Date.now(), h = (hits.get(k) || []).filter(t => now - t < 3600e3);
  if (h.length >= max) return true; h.push(now); hits.set(k, h); return false;
}
const normKey = s => String(s).trim().toLowerCase().replace(/[ً-ْـ]/g,'').replace(/[أإآ]/g,'ا').replace(/ة/g,'ه').replace(/ى/g,'ي').replace(/\s+/g,' ');

async function askClaude(env, prompt, maxTokens, img){
  const r = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'x-api-key': env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
    body: JSON.stringify({ model: env.AI_MODEL || MODEL, max_tokens: maxTokens, messages: [{ role: 'user', content: img ? [{ type: 'image', source: { type: 'base64', media_type: img.type, data: img.data } }, { type: 'text', text: prompt }] : prompt }] })
  });
  if (!r.ok) { let m = ''; try { m = (await r.json()).error?.type || ''; } catch (e) {} throw new Error('ai_' + r.status + (m ? ':' + m : '')); }
  const d = await r.json(), m = (d.content || []).map(c => c.text || '').join('').match(/\{[\s\S]*\}/);
  if (!m) throw new Error('bad_ai_output');
  return JSON.parse(m[0]);
}

/* حصة الذكاء الاصطناعي: لما تكون الحسابات مفعّلة، المجاني له ٣ تجارب */
const FREE_AI = 3;
const accountsOn = env => !!(env.DB && (env.RESEND_API_KEY || env.GOOGLE_CLIENT_ID));
async function aiGate(req, env){
  if (!accountsOn(env)) return { ok: true };
  const u = await sessionUser(req, env);
  if (!u) return { res: json({ error: 'login_required' }, 401) };
  if (u.plan !== 'pro' && (u.ai_used || 0) >= FREE_AI) return { res: json({ error: 'upgrade_required', used: u.ai_used, limit: FREE_AI }, 402) };
  return { ok: true, u };
}
async function aiCount(env, g){ if (g && g.u && g.u.plan !== 'pro') await env.DB.prepare('UPDATE users SET ai_used=ai_used+1 WHERE id=?').bind(g.u.id).run(); }

/* الكلمات المفتاحية والدورات: المجاني يشوف عيّنة (بدون ما تنحسب من تجاربه)، والمشترك يشوف القائمة كاملة */
const KW_FREE = { h: 4, t: 2, s: 2, c: 1 }, CR_FREE = 3;
function limitKW(o){ const out = { ...o, more: {} }; for (const k in KW_FREE) { const a = Array.isArray(o[k]) ? o[k] : []; out[k] = a.slice(0, KW_FREE[k]); out.more[k] = Math.max(0, a.length - out[k].length); } return out; }
function limitCR(o){ const a = Array.isArray(o.items) ? o.items : [], pick = [];
  for (const t of ['L', 'C', 'S']) { const x = a.find(i => i && i.t === t); if (x) pick.push(x); }
  for (const x of a) { if (pick.length >= CR_FREE) break; if (!pick.includes(x)) pick.push(x); }
  const items = pick.slice(0, CR_FREE); return { ...o, items, more: Math.max(0, a.length - items.length) }; }
async function previewTool(req, env, ip, ctx, kind){
  if (!env.ANTHROPIC_API_KEY) return json({ error: 'ai_not_configured' }, 503);
  const { field = '' } = await req.json().catch(() => ({}));
  const f = String(field).replace(/[«»<>]/g, '').trim().slice(0, 120);
  if (f.length < 2) return json({ error: 'field_required' }, 400);
  let pro = true;
  if (accountsOn(env)) { const u = await sessionUser(req, env); if (!u) return json({ error: 'login_required' }, 401); pro = u.plan === 'pro'; }
  const lim = o => (pro || o.error) ? o : (kind === 'kw' ? limitKW(o) : limitCR(o));
  const cache = caches.default, ck = new Request('https://cache.nubthah/' + kind + '/' + encodeURIComponent(normKey(f)));
  const hit = await cache.match(ck);
  if (hit) { try { const o = await hit.json(); bump(env, ctx, 'ai_' + kind); return json(lim(o)); } catch (e) {} }
  if (limited(ip, kind, 30)) return json({ error: 'rate_limited' }, 429);
  try {
    const out = await askClaude(env, kind === 'kw' ? kwPrompt(f) : crPrompt(f), kind === 'kw' ? 4000 : 4500);
    if (!out.error) ctx.waitUntil(cache.put(ck, json(out, 200, { 'cache-control': 'public, max-age=2592000' })));
    if (!out.error) bump(env, ctx, 'ai_' + kind);
    return json(lim(out));
  } catch (e) { return json({ error: 'ai_failed', reason: String(e.message || e).slice(0, 80) }, 502); }
}
const keywords = (req, env, ip, ctx) => previewTool(req, env, ip, ctx, 'kw');
const courses = (req, env, ip, ctx) => previewTool(req, env, ip, ctx, 'cr');

async function arrange(req, env, ip, ctx){
  if (!env.ANTHROPIC_API_KEY) return json({ error: 'ai_not_configured' }, 503);
  const { text = '', lang = 'rtl' } = await req.json().catch(() => ({}));
  const t = String(text).trim();
  if (t.length < 15) return json({ error: 'text_too_short' }, 400);
  if (t.length > 20000) return json({ error: 'text_too_long' }, 413);
  const g = await aiGate(req, env); if (g.res) return g.res;
  if (limited(ip, 'arr', 20)) return json({ error: 'rate_limited' }, 429);
  try { const out = await askClaude(env, arrPrompt(t, lang === 'ltr' ? 'ltr' : 'rtl'), 7000); await aiCount(env, g); bump(env, ctx, 'ai_arr'); return json(out); }
  catch (e) { return json({ error: 'ai_failed', reason: String(e.message || e).slice(0, 80) }, 502); }
}

/* ---------- الحسابات (قاعدة بيانات D1) ---------- */
let schemaReady = null;
function ensureSchema(env){
  if (!env.DB) return Promise.resolve(false);
  if (!schemaReady) schemaReady = env.DB.prepare("SELECT v FROM kv WHERE k='schema_v'").first().catch(() => null).then(r => (r && r.v === SCHEMA_V) ? true : migrate(env)).catch(e => { schemaReady = null; throw e; });
  return schemaReady;
}
// رقم نسخة الجداول: إذا تطابق نتخطى إنشاء الجداول (أسرع بكثير عند تشغيل السيرفر)، ولو أضفنا جدول أو عمود نزيد الرقم
const SCHEMA_V = '9';
function migrate(env){
  return env.DB.batch([
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS users(id TEXT PRIMARY KEY, email TEXT UNIQUE, name TEXT, picture TEXT, via TEXT, plan TEXT DEFAULT 'free', ai_used INTEGER DEFAULT 0, created INTEGER)`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS cvs(uid TEXT PRIMARY KEY, data TEXT, docs TEXT, updated INTEGER)`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS codes(email TEXT PRIMARY KEY, hash TEXT, name TEXT, exp INTEGER, tries INTEGER DEFAULT 0, sent INTEGER)`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS kv(k TEXT PRIMARY KEY, v TEXT)`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS cv_hist(uid TEXT, data TEXT, docs TEXT, updated INTEGER, saved INTEGER)`),
    env.DB.prepare(`CREATE INDEX IF NOT EXISTS cv_hist_uid ON cv_hist(uid, saved)`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS views(uid TEXT, day TEXT, views INTEGER DEFAULT 0, scans INTEGER DEFAULT 0, PRIMARY KEY(uid, day))`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS tracker(uid TEXT PRIMARY KEY, data TEXT, updated INTEGER)`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS rem_sent(uid TEXT, doc TEXT, stage INTEGER, sent INTEGER, PRIMARY KEY(uid, doc, stage))`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS daily(day TEXT, k TEXT, n INTEGER DEFAULT 0, PRIMARY KEY(day, k))`)
  ]).then(async () => {
    // أعمدة جديدة (تُتجاهل لو موجودة)
    for (const q of ['ALTER TABLE users ADD COLUMN username TEXT', 'ALTER TABLE users ADD COLUMN pub TEXT', 'ALTER TABLE cvs ADD COLUMN meta TEXT',
      'ALTER TABLE users ADD COLUMN pro_until INTEGER', 'ALTER TABLE users ADD COLUMN sub_id TEXT', 'ALTER TABLE users ADD COLUMN sub_status TEXT', 'ALTER TABLE users ADD COLUMN spc TEXT',
      'CREATE TABLE IF NOT EXISTS orders(id TEXT PRIMARY KEY, uid TEXT, link TEXT, status TEXT, created INTEGER, paid INTEGER, pay_id TEXT)',
      'CREATE TABLE IF NOT EXISTS contacts(id TEXT PRIMARY KEY, uid TEXT, data TEXT, created INTEGER, seen INTEGER DEFAULT 0)',
      'CREATE INDEX IF NOT EXISTS contacts_uid ON contacts(uid, created)',
      'ALTER TABLE views ADD COLUMN pdfs INTEGER DEFAULT 0', 'ALTER TABLE views ADD COLUMN saves INTEGER DEFAULT 0', 'ALTER TABLE views ADD COLUMN clicks INTEGER DEFAULT 0'])
      await env.DB.prepare(q).run().catch(() => {});
    await env.DB.prepare('CREATE UNIQUE INDEX IF NOT EXISTS users_username ON users(username)').run().catch(() => {});
    await env.DB.prepare('CREATE UNIQUE INDEX IF NOT EXISTS users_pub ON users(pub)').run().catch(() => {});
    await env.DB.prepare("INSERT INTO kv(k,v) VALUES('schema_v',?) ON CONFLICT(k) DO UPDATE SET v=excluded.v").bind(SCHEMA_V).run().catch(() => {});
    return true;
  });
}
// مفتاح توقيع الجلسات: من الأسرار إن وُجد، وإلا يتولّد مرة وحدة ويُحفظ في القاعدة
let secretCache = null;
async function sessionSecret(env){
  if (env.SESSION_SECRET) return env.SESSION_SECRET;
  if (secretCache) return secretCache;
  if (!env.DB) return null;
  await ensureSchema(env);
  const row = await env.DB.prepare('SELECT v FROM kv WHERE k=?').bind('session_secret').first();
  if (row) return secretCache = row.v;
  const v = b64u(crypto.getRandomValues(new Uint8Array(32)));
  await env.DB.prepare('INSERT OR IGNORE INTO kv(k,v) VALUES(?,?)').bind('session_secret', v).run();
  const again = await env.DB.prepare('SELECT v FROM kv WHERE k=?').bind('session_secret').first();
  return secretCache = again.v;
}
const sha = async t => b64u(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(t)));
const cookieOf = (req, name) => (req.headers.get('cookie') || '').split(/;\s*/).map(c => c.split('=')).find(([k]) => k === name)?.slice(1).join('=') || '';
async function hmac(env, body){
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(await sessionSecret(env)), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return b64u(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(body)));
}
async function sessionUser(req, env){
  const c = cookieOf(req, 'nb_session'); if (!c || !env.DB) return null;
  const [body, sig] = c.split('.'); if (!body || !sig) return null;
  if (await hmac(env, body) !== sig) return null;
  let p; try { p = JSON.parse(atob(body.replace(/-/g,'+').replace(/_/g,'/'))); } catch (e) { return null; }
  if (!p.uid || p.exp < Date.now()) return null;
  await ensureSchema(env);
  const u = await env.DB.prepare('SELECT id,email,name,picture,via,plan,ai_used,username,pub,pro_until,sub_id,sub_status,spc FROM users WHERE id=?').bind(p.uid).first();
  if (!u) return u;
  // حسابات الفريق: Pro دائمًا (PRO_EMAILS في wrangler.toml)
  const team = String(env.PRO_EMAILS || '').toLowerCase().split(/[\s,]+/).includes(u.email);
  // المشتركين: Pro لين نهاية الفترة المدفوعة (pro_until)
  const want = team ? 'pro' : (u.pro_until ? (u.pro_until > Date.now() ? 'pro' : 'free') : (u.plan || 'free'));
  if (want !== u.plan) { u.plan = want; await env.DB.prepare('UPDATE users SET plan=? WHERE id=?').bind(want, u.id).run().catch(() => {}); }
  u.team = team;
  return u;
}
async function startSession(env, user){
  const body = b64u(new TextEncoder().encode(JSON.stringify({ uid: user.id, exp: Date.now() + 60 * 864e5 })));
  return `nb_session=${body}.${await hmac(env, body)}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${60 * 86400}`;
}
async function upsertUser(env, u){
  await ensureSchema(env);
  const ex = await env.DB.prepare('SELECT * FROM users WHERE email=?').bind(u.email).first();
  if (ex) {
    await env.DB.prepare('UPDATE users SET name=COALESCE(NULLIF(name,\'\'),?), picture=COALESCE(NULLIF(?,\'\'),picture) WHERE id=?').bind(u.name || '', u.picture || '', ex.id).run();
    return await env.DB.prepare('SELECT id,email,name,picture,via,plan,ai_used,username,pub FROM users WHERE id=?').bind(ex.id).first();
  }
  const id = 'u_' + b64u(crypto.getRandomValues(new Uint8Array(12)));
  await env.DB.prepare('INSERT INTO users(id,email,name,picture,via,created) VALUES(?,?,?,?,?,?)').bind(id, u.email, u.name || '', u.picture || '', u.via, Date.now()).run();
  return { id, email: u.email, name: u.name || '', picture: u.picture || '', via: u.via, plan: 'free', ai_used: 0, _new: true };
}
const pub = u => u && ({ id: u.id, email: u.email, name: u.name, picture: u.picture, via: u.via, plan: u.plan || 'free', ai_used: u.ai_used || 0, username: u.username || '', pub: u.pub || '',
  pro_until: u.pro_until || null, sub: u.sub_id ? (u.sub_status || 'active') : null, team: !!u.team, link: 'https://nubthah.com/' + (u.username ? u.username : 'cv/' + (u.pub || '')) });
async function ensurePub(env, u){
  if (!u || u.pub) return u;
  for (let i = 0; i < 5; i++) {
    const p = Array.from(crypto.getRandomValues(new Uint8Array(7))).map(b => 'abcdefghjkmnpqrstuvwxyz23456789'[b % 31]).join('');
    const r = await env.DB.prepare('UPDATE users SET pub=? WHERE id=? AND pub IS NULL').bind(p, u.id).run().catch(() => null);
    if (r) { u.pub = p; return u; }
  }
  return u;
}
const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]{1,190}\.[a-z]{2,}$/i;

function codeMail(code, name){
  return `<div dir="rtl" style="font-family:Tahoma,Arial,sans-serif;background:#f6f3fb;padding:28px">
  <div style="max-width:460px;margin:auto;background:#fff;border-radius:16px;padding:28px;border:1px solid #e6def3">
    <div style="font-size:22px;font-weight:700;color:#5639C9;margin-bottom:6px">نُبذة</div>
    <p style="color:#2A2038;font-size:15px">أهلًا ${String(name || '').replace(/[<>&"]/g,'')}،</p>
    <p style="color:#2A2038;font-size:15px">رمز التحقق لتسجيل دخولك في نُبذة:</p>
    <div style="font-size:34px;letter-spacing:10px;font-weight:700;color:#2A2038;background:#F4EFFA;border-radius:12px;padding:14px;text-align:center;direction:ltr">${code}</div>
    <p style="color:#756680;font-size:13px;margin-top:16px">الرمز صالح لمدة ١٠ دقائق. إذا ما طلبته أنت، تجاهل هذه الرسالة.</p>
  </div></div>`;
}
async function emailStart(req, env, ip){
  if (!env.DB || !env.RESEND_API_KEY) return json({ error: 'email_not_configured' }, 503);
  const { email = '', name = '' } = await req.json().catch(() => ({}));
  const e = String(email).trim().toLowerCase(), n = String(name).trim().slice(0, 80);
  if (!EMAIL_RE.test(e)) return json({ error: 'bad_email' }, 400);
  if (limited(ip, 'code', 8)) return json({ error: 'rate_limited' }, 429);
  await ensureSchema(env);
  const prev = await env.DB.prepare('SELECT sent FROM codes WHERE email=?').bind(e).first();
  if (prev && Date.now() - prev.sent < 45e3) return json({ error: 'wait' }, 429);
  const code = String(100000 + (crypto.getRandomValues(new Uint32Array(1))[0] % 900000));
  await env.DB.prepare('INSERT OR REPLACE INTO codes(email,hash,name,exp,tries,sent) VALUES(?,?,?,?,0,?)')
    .bind(e, await sha(code + e + (await sessionSecret(env))), n, Date.now() + 600e3, Date.now()).run();
  const r = await fetch('https://api.resend.com/emails', {
    method: 'POST', headers: { authorization: 'Bearer ' + env.RESEND_API_KEY, 'content-type': 'application/json' },
    body: JSON.stringify({ from: env.MAIL_FROM || 'نُبذة <no-reply@nubthah.com>', to: [e], subject: `رمز التحقق: ${code}`, html: codeMail(code, n), text: `رمز التحقق لتسجيل دخولك في نُبذة: ${code}` })
  });
  if (!r.ok) return json({ error: 'send_failed' }, 502);
  return json({ ok: true });
}
async function emailVerify(req, env, ctx){
  if (!env.DB) return json({ error: 'email_not_configured' }, 503);
  const { email = '', code = '' } = await req.json().catch(() => ({}));
  const e = String(email).trim().toLowerCase(), c = String(code).replace(/\D/g, '');
  await ensureSchema(env);
  const row = await env.DB.prepare('SELECT * FROM codes WHERE email=?').bind(e).first();
  if (!row || row.exp < Date.now()) return json({ error: 'expired' }, 400);
  if (row.tries >= 5) return json({ error: 'too_many' }, 429);
  if (await sha(c + e + (await sessionSecret(env))) !== row.hash) {
    await env.DB.prepare('UPDATE codes SET tries=tries+1 WHERE email=?').bind(e).run();
    return json({ error: 'wrong_code' }, 400);
  }
  await env.DB.prepare('DELETE FROM codes WHERE email=?').bind(e).run();
  const user = await upsertUser(env, { email: e, name: row.name, via: 'email' });
  if (user._new) bump(env, ctx, 'signup');
  return json({ user: pub(user) }, 200, { 'set-cookie': await startSession(env, user) });
}
async function cvGet(req, env){
  const u = await sessionUser(req, env); if (!u) return json({ error: 'unauthorized' }, 401);
  const r = await env.DB.prepare('SELECT data,docs,updated FROM cvs WHERE uid=?').bind(u.id).first();
  return json({ data: r ? JSON.parse(r.data || 'null') : null, docs: r ? JSON.parse(r.docs || '[]') : [], updated: r ? r.updated : 0 });
}
async function cvPut(req, env){
  const u = await sessionUser(req, env); if (!u) return json({ error: 'unauthorized' }, 401);
  const t = await req.text(); if (t.length > 1900000) return json({ error: 'too_large' }, 413);
  let b; try { b = JSON.parse(t); } catch (e) { return json({ error: 'bad_json' }, 400); }
  if (!b || typeof b.data !== 'object') return json({ error: 'bad_data' }, 400);
  const now = Date.now();
  const old = await env.DB.prepare('SELECT data,docs,updated FROM cvs WHERE uid=?').bind(u.id).first();
  /* حماية من الكتابة فوق نسخة أحدث (صفحة قديمة مفتوحة في جهاز ثاني) */
  if (old && typeof b.base === 'number' && old.updated > b.base)
    return json({ error: 'conflict', data: JSON.parse(old.data || 'null'), docs: JSON.parse(old.docs || '[]'), updated: old.updated }, 409);
  /* نسخة احتياطية قبل الكتابة — آخر ٣٠ نسخة لكل مستخدم (وحدة كل ١٠ دقائق على الأكثر) */
  if (old && old.data) {
    const last = await env.DB.prepare('SELECT saved FROM cv_hist WHERE uid=? ORDER BY saved DESC LIMIT 1').bind(u.id).first();
    if (!last || now - last.saved > 600000) {
      await env.DB.prepare('INSERT INTO cv_hist(uid,data,docs,updated,saved) VALUES(?,?,?,?,?)').bind(u.id, old.data, old.docs, old.updated, now).run();
      await env.DB.prepare('DELETE FROM cv_hist WHERE uid=? AND saved NOT IN (SELECT saved FROM cv_hist WHERE uid=? ORDER BY saved DESC LIMIT 30)').bind(u.id, u.id).run();
    }
  }
  const meta = JSON.stringify({ name: b.data.p?.name || '', title: b.data.p?.title || '', docs: (Array.isArray(b.docs) ? b.docs : []).map(d => ({ id: String(d.id || ''), name: String(d.name || '').slice(0, 120), until: String(d.until || '').slice(0, 10) })) });
  await env.DB.prepare('INSERT INTO cvs(uid,data,docs,meta,updated) VALUES(?,?,?,?,?) ON CONFLICT(uid) DO UPDATE SET data=excluded.data, docs=COALESCE(excluded.docs,cvs.docs), meta=excluded.meta, updated=excluded.updated')
    .bind(u.id, JSON.stringify(b.data), b.docs ? JSON.stringify(b.docs) : null, meta, now).run();
  return json({ ok: true, updated: now });
}

/* ---------- إحصائيات الموقع (للوحة الإدارة) ---------- */
const today = () => new Date(Date.now() + 3 * 3600e3).toISOString().slice(0, 10); // بتوقيت السعودية
function bump(env, ctx, k, n = 1){
  if (!env.DB || !ctx) return;
  ctx.waitUntil(ensureSchema(env).then(() => env.DB.prepare('INSERT INTO daily(day,k,n) VALUES(?,?,?) ON CONFLICT(day,k) DO UPDATE SET n=n+excluded.n').bind(today(), k, n).run()).catch(() => {}));
}
const EVENTS = new Set(['pdf', 'card_share', 'qr_dl', 'vcard', 'checkout', 'cv_import', 'ats_check', 'signup_open']);
const BOT = /bot|crawl|spider|slurp|facebookexternalhit|whatsapp|telegram|preview|monitor|curl|wget|python|headless/i;
async function trackEvent(req, env, ctx, ip){
  const { e = '' } = await req.json().catch(() => ({}));
  if (!EVENTS.has(e) || limited(ip, 'ev', 400)) return json({ ok: false });
  bump(env, ctx, 'ev_' + e); return json({ ok: true });
}
const isAdmin = (env, u) => !!u && String(env.ADMIN_EMAILS || env.PRO_EMAILS || '').toLowerCase().split(/[\s,]+/).filter(Boolean).includes(u.email);
async function adminStats(req, env){
  const u = await sessionUser(req, env); if (!isAdmin(env, u)) return json({ error: 'forbidden' }, 403);
  const days = Math.min(90, Math.max(7, +new URL(req.url).searchParams.get('days') || 30));
  const since = new Date(Date.now() + 3 * 3600e3 - (days - 1) * 864e5).toISOString().slice(0, 10), sinceMs = Date.parse(since) - 3 * 3600e3, now = Date.now();
  const team = String(env.PRO_EMAILS || '').toLowerCase().split(/[\s,]+/).filter(Boolean);
  const q = (sql, ...a) => env.DB.prepare(sql).bind(...a);
  const [daily, pv, users, signups, pro, orders, recentUsers, subs, cvs] = await env.DB.batch([
    q('SELECT day,k,n FROM daily WHERE day>=?', since),
    q('SELECT day,SUM(views) v,SUM(scans) s FROM views WHERE day>=? GROUP BY day', since),
    q('SELECT COUNT(*) n, SUM(created>=?) recent, SUM(via=\'google\') g FROM users', sinceMs),
    q("SELECT strftime('%Y-%m-%d', created/1000 + 10800, 'unixepoch') day, COUNT(*) n FROM users WHERE created>=? GROUP BY day", sinceMs),
    q("SELECT SUM(pro_until>?) active, SUM(pro_until>? AND sub_status='canceling') canceling, SUM(pro_until IS NOT NULL) ever FROM users", now, now),
    q("SELECT COUNT(*) started, SUM(status='paid') paid, SUM(status='paid' AND paid>=?) paid_recent, SUM(created>=?) started_recent FROM orders", sinceMs, sinceMs),
    q('SELECT email,name,via,plan,created,pro_until FROM users ORDER BY created DESC LIMIT 25'),
    q("SELECT u.email,u.name,u.pro_until,u.sub_status,(SELECT MAX(paid) FROM orders o WHERE o.uid=u.id AND o.status='paid') paid FROM users u WHERE u.pro_until IS NOT NULL ORDER BY u.pro_until DESC LIMIT 50"),
    q('SELECT COUNT(*) n FROM cvs')
  ]);
  const D = {}; const row = d => D[d] || (D[d] = { day: d });
  for (let i = 0; i < days; i++) row(new Date(Date.parse(since) + i * 864e5).toISOString().slice(0, 10));
  for (const r of daily.results || []) if (D[r.day]) D[r.day][r.k] = r.n;
  for (const r of pv.results || []) if (D[r.day]) { D[r.day].pv = r.v || 0; D[r.day].scan = r.s || 0; }
  for (const r of signups.results || []) if (D[r.day]) D[r.day].signup = r.n;
  const tot = await q('SELECT k,SUM(n) n FROM daily GROUP BY k').all();
  const allT = Object.fromEntries((tot.results || []).map(r => [r.k, r.n]));
  const pvAll = await q('SELECT SUM(views) v,SUM(scans) s FROM views').first();
  const U = users.results[0] || {}, PR = pro.results[0] || {}, O = orders.results[0] || {};
  return json({ days, since, daily: Object.values(D).sort((a, b) => a.day < b.day ? -1 : 1),
    totals: { users: U.n || 0, users_recent: U.recent || 0, users_google: U.g || 0, cvs: (cvs.results[0] || {}).n || 0,
      pro_active: PR.active || 0, pro_canceling: PR.canceling || 0, pro_ever: PR.ever || 0,
      orders_started: O.started || 0, orders_paid: O.paid || 0, paid_recent: O.paid_recent || 0, started_recent: O.started_recent || 0, price: PRO_PRICE,
      all: allT, pv_all: (pvAll && pvAll.v) || 0, scan_all: (pvAll && pvAll.s) || 0 },
    recent_users: (recentUsers.results || []).map(r => ({ ...r, team: team.includes(r.email) })),
    subscribers: (subs.results || []).filter(r => !team.includes(r.email)) });
}

/* ---------- الرابط الشخصي + الصفحة العامة + الإحصائيات ---------- */
const RESERVED = new Set('api img og cv c home build admin www mail about privacy terms pricing login signup logout dashboard settings help support info nubthah profile u app static assets index favicon robots sitemap templates connect inbox'.split(' '));
const isPro = u => u && u.plan === 'pro';
async function setUsername(req, env){
  const u = await sessionUser(req, env); if (!u) return json({ error: 'unauthorized' }, 401);
  const { username = '' } = await req.json().catch(() => ({}));
  const n = String(username).trim().toLowerCase();
  if (!/^[a-z][a-z0-9_-]{2,29}$/.test(n)) return json({ error: 'bad_username' }, 400);
  if (RESERVED.has(n)) return json({ error: 'taken' }, 409);
  const r = await env.DB.prepare('UPDATE users SET username=? WHERE id=?').bind(n, u.id).run().catch(() => null);
  if (!r) return json({ error: 'taken' }, 409);
  return json({ ok: true, link: 'https://nubthah.com/' + n });
}
function countView(env, uid, scan, ctx){
  const day = new Date().toISOString().slice(0, 10);
  ctx.waitUntil(env.DB.prepare('INSERT INTO views(uid,day,views,scans) VALUES(?,?,1,?) ON CONFLICT(uid,day) DO UPDATE SET views=views+1, scans=scans+excluded.scans').bind(uid, day, scan ? 1 : 0).run().catch(() => {}));
}
async function stats(req, env){
  const u = await sessionUser(req, env); if (!u) return json({ error: 'unauthorized' }, 401);
  const since = new Date(Date.now() - 29 * 864e5).toISOString().slice(0, 10);
  await ensureSchema(env);
  const r = await env.DB.prepare('SELECT day,views,scans,pdfs,saves,clicks FROM views WHERE uid=? AND day>=? ORDER BY day').bind(u.id, since).all();
  const rows = r.results || [], tot = rows.reduce((a, x) => ({ views: a.views + (x.views || 0), scans: a.scans + (x.scans || 0), pdfs: a.pdfs + (x.pdfs || 0), saves: a.saves + (x.saves || 0), clicks: a.clicks + (x.clicks || 0) }), { views: 0, scans: 0, pdfs: 0, saves: 0, clicks: 0 });
  const inbox = await env.DB.prepare('SELECT COUNT(*) n, SUM(seen=0) unseen FROM contacts WHERE uid=?').bind(u.id).first().catch(() => null);
  return json({ days: rows, ...tot, contacts: (inbox && inbox.n) || 0, unseen: (inbox && inbox.unseen) || 0, pro: isPro(u) });
}
/* تنظيف بيانات الصفحة العامة: أي قيمة تدخل في ستايل أو رابط أو صورة لازم تكون من الشكل المتوقع، عشان ما أحد يحقن كود في صفحته ويضر زوّارها */
function cleanPubData(d, docs){
  const S_=(v,re,def='')=>typeof v==='string'&&re.test(v)?v:def, txt=v=>v==null?'':String(v).slice(0,4000);
  const IMG=/^data:image\/(png|jpe?g|webp|gif);base64,[A-Za-z0-9+/=]+$/, FILE=/^data:(image\/(png|jpe?g|webp|gif)|application\/pdf);base64,[A-Za-z0-9+/=]+$/;
  const num=(v,a,b,def)=>{v=+v;return isFinite(v)?Math.min(b,Math.max(a,v)):def};
  d=d&&typeof d==='object'?d:{};
  const p={};for(const k of Object.keys(d.p||{}))p[k]=txt(d.p[k]);p.photo=S_(p.photo,IMG);
  const f=d.fmt&&typeof d.fmt==='object'?d.fmt:{};
  const secs=(Array.isArray(d.secs)?d.secs:[]).filter(s=>s&&typeof s==='object').slice(0,40).map(s=>{
    const st=s.style&&typeof s.style==='object'?s.style:{};
    return {...s,type:S_(s.type,/^[a-z]{1,16}$/,'custom'),id:S_(s.id,/^[\w-]{1,40}$/,'s'+Math.random().toString(36).slice(2,8)),title:s.title==null?null:txt(s.title),
      items:Array.isArray(s.items)?s.items.filter(i=>i&&typeof i==='object').map(i=>({a:txt(i.a),b:txt(i.b),c:txt(i.c),d:txt(i.d)})):[],
      tags:Array.isArray(s.tags)?s.tags.map(txt):[],lv:Array.isArray(s.lv)?s.lv.map(x=>num(x,1,5,4)):[],gr:Array.isArray(s.gr)?s.gr.map(x=>S_(x,/^[hts]?$/)):[],
      style:{view:S_(st.view,/^[a-z]{0,12}$/),cols:num(st.cols,1,3,1)|0,group:!!st.group,...(st.sym!=null?{sym:txt(st.sym).slice(0,4)}:{})}};});
  const out={p,summary:txt(d.summary),links:(Array.isArray(d.links)?d.links:[]).filter(l=>l&&typeof l==='object').map(l=>({t:txt(l.t).slice(0,40),u:txt(l.u).slice(0,300)})),
    extra:(Array.isArray(d.extra)?d.extra:[]).filter(e=>e&&typeof e==='object').map(e=>({k:txt(e.k).slice(0,60),v:txt(e.v).slice(0,300)})),secs,
    tpl:S_(d.tpl,/^(ats|modern|aca|eu)$/,'modern'),color:S_(d.color,/^#[0-9a-f]{3,8}$/i,'#6b3fd4'),dir:S_(d.dir,/^(rtl|ltr)$/,'rtl'),card:S_(d.card,/^[a-z0-9]{1,16}$/,'noir'),font:S_(d.font,/^[a-z0-9]{0,16}$/),
    pg:(()=>{const g=d.pg&&typeof d.pg==='object'?d.pg:{};return {mode:S_(g.mode,/^(job|biz)$/,'job'),bio:txt(g.bio).slice(0,600),cta:txt(g.cta).slice(0,40),connect:g.connect!==false,
      services:(Array.isArray(g.services)?g.services:[]).filter(x=>x&&typeof x==='object').slice(0,12).map(x=>({t:txt(x.t).slice(0,80),d:txt(x.d).slice(0,300),p:txt(x.p).slice(0,40)}))}})(),
    fmt:{font:S_(f.font,/^[a-z0-9]{0,16}$/),k:num(f.k,.6,1.6,1),g:num(f.g,.6,1.6,1),head:S_(f.head,/^[a-z0-9]{0,16}$/),bul:S_(f.bul,/^[^'"\;<>{}()]{0,2}$/),photo:f.photo!==false}};
  const dc=(Array.isArray(docs)?docs:[]).filter(x=>x&&typeof x==='object').slice(0,60).map(x=>{const o={};for(const k of ['id','name','type','issuer','expiry','until','no'])if(x[k]!=null)o[k]=txt(x[k]).slice(0,200);
    if(x.file&&typeof x.file==='object'&&S_(x.file.data,FILE)&&/^(image\/(png|jpe?g|webp|gif)|application\/pdf)$/.test(String(x.file.mime)))o.file={name:txt(x.file.name).slice(0,120),mime:String(x.file.mime),data:x.file.data};
    if(o.until&&!/^\d{4}-\d{2}-\d{2}$/.test(o.until))delete o.until;return o});
  return {data:out,docs:dc};
}
async function publicPage(req, env, ctx, key, byUsername){
  await ensureSchema(env);
  const u = await env.DB.prepare(`SELECT id,plan,username,pub FROM users WHERE ${byUsername ? 'username' : 'pub'}=?`).bind(key.toLowerCase()).first();
  let payload = null;
  if (u) {
    const cv = await env.DB.prepare('SELECT data,docs FROM cvs WHERE uid=?').bind(u.id).first();
    if (cv && cv.data) {
      const d = JSON.parse(cv.data);
      let docs = []; try { docs = JSON.parse(cv.docs || '[]'); } catch (e) {}
      payload = { ...cleanPubData(d, docs), link: 'https://nubthah.com/' + (u.username ? u.username : 'cv/' + u.pub), key: u.username || u.pub, pro: isPro(u) };
      countView(env, u.id, new URL(req.url).searchParams.get('s') === 'qr', ctx);
    }
  }
  const page = await env.ASSETS.fetch(new Request(new URL('/', req.url)));
  let html = await page.text();
  const inj = '<script>window.NB_PUBLIC=' + JSON.stringify(payload || { missing: true }).replace(/</g, '\\u003c') + ';</script>';
  html = html.replace('<script>window.NUBTHAH_API', inj + '<script>window.NUBTHAH_API');
  return new Response(html, { status: payload ? 200 : 404, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } });
}


/* ---------- احجز رابطك + العداد + شارك بياناتك معي + أحداث الصفحة العامة ---------- */
async function userByKey(env, key){
  const k = String(key || '').trim().toLowerCase();
  if (!/^[a-z0-9_-]{3,30}$/.test(k)) return null;
  return env.DB.prepare('SELECT id,email,name,plan,username,pub FROM users WHERE username=? OR pub=? LIMIT 1').bind(k, k).first();
}
async function usernameCheck(req, env, ip){
  if (limited(ip, 'ucheck', 300)) return json({ error: 'rate_limited' }, 429);
  const n = String(new URL(req.url).searchParams.get('u') || '').trim().toLowerCase();
  if (!/^[a-z][a-z0-9_-]{2,29}$/.test(n)) return json({ ok: true, available: false, reason: 'bad' });
  if (RESERVED.has(n)) return json({ ok: true, available: false, reason: 'taken' });
  await ensureSchema(env);
  const r = await env.DB.prepare('SELECT 1 FROM users WHERE username=?').bind(n).first();
  return json({ ok: true, available: !r, reason: r ? 'taken' : '' });
}
let countCache = null;
async function publicCount(env){
  if (countCache && Date.now() - countCache.t < 600e3) return json(countCache.v);
  await ensureSchema(env);
  const [c, u] = await env.DB.batch([env.DB.prepare('SELECT COUNT(*) n FROM cvs'), env.DB.prepare('SELECT COUNT(*) n FROM users')]);
  const v = { cvs: (c.results[0] || {}).n || 0, users: (u.results[0] || {}).n || 0 };
  countCache = { t: Date.now(), v }; return json(v, 200, { 'cache-control': 'public, max-age=300' });
}
const clip = (v, n) => String(v == null ? '' : v).replace(/[\u0000-\u001f<>]/g, ' ').trim().slice(0, n);
function connectMail(owner, c, link){
  const e = s => String(s || '').replace(/[<>&"]/g, '');
  const row = (k, v) => v ? `<tr><td style="color:#756680;padding:4px 0 4px 12px;white-space:nowrap">${k}</td><td style="color:#2A2038;padding:4px 0">${e(v)}</td></tr>` : '';
  return `<div dir="rtl" style="font-family:Tahoma,Arial,sans-serif;background:#f6f3fb;padding:28px">
  <div style="max-width:480px;margin:auto;background:#fff;border-radius:16px;padding:28px;border:1px solid #e6def3">
    <div style="font-size:22px;font-weight:700;color:#4B2AAE;margin-bottom:6px">نُبذة</div>
    <p style="color:#2A2038;font-size:15px">أهلًا ${e(owner)}، شخص زار صفحتك وشاركك بياناته:</p>
    <table style="font-size:14px;margin:10px 0 16px">${row('الاسم', c.name)}${row('المسمى', c.title)}${row('الجهة', c.company)}${row('الجوال', c.phone)}${row('البريد', c.email)}${row('رسالته', c.note)}</table>
    <a href="https://nubthah.com/#home/inbox" style="display:inline-block;background:#4B2AAE;color:#fff;text-decoration:none;padding:10px 18px;border-radius:999px;font-size:14px">افتح صندوق التواصل</a>
    <p style="color:#756680;font-size:12px;margin-top:16px">وصلتك لأن صفحتك ${e(link)} فيها زر «شارك بياناتك معي».</p>
  </div></div>`;
}
async function connectPost(req, env, ctx, ip){
  if (limited(ip, 'connect', 12)) return json({ error: 'rate_limited' }, 429);
  const b = await req.json().catch(() => ({}));
  const c = { name: clip(b.name, 80), title: clip(b.title, 80), company: clip(b.company, 80), phone: clip(b.phone, 30), email: clip(b.email, 120).toLowerCase(), note: clip(b.note, 500) };
  if (!c.name || (!c.phone && !c.email)) return json({ error: 'missing' }, 400);
  if (c.email && !EMAIL_RE.test(c.email)) return json({ error: 'bad_email' }, 400);
  if (b.hp) return json({ ok: true });
  await ensureSchema(env);
  const u = await userByKey(env, b.to); if (!u) return json({ error: 'not_found' }, 404);
  const id = crypto.randomUUID();
  await env.DB.prepare('INSERT INTO contacts(id,uid,data,created,seen) VALUES(?,?,?,?,0)').bind(id, u.id, JSON.stringify(c), Date.now()).run();
  bump(env, ctx, 'connect');
  if (env.RESEND_API_KEY && u.email) ctx.waitUntil(fetch('https://api.resend.com/emails', {
    method: 'POST', headers: { authorization: 'Bearer ' + env.RESEND_API_KEY, 'content-type': 'application/json' },
    body: JSON.stringify({ from: env.MAIL_FROM || 'نُبذة <no-reply@nubthah.com>', to: [u.email], subject: `${c.name} شاركك بياناته عبر نُبذة`, html: connectMail(u.name, c, 'nubthah.com/' + (u.username || 'cv/' + u.pub)), text: `${c.name} شاركك بياناته عبر صفحتك في نُبذة. افتح صندوق التواصل: https://nubthah.com/#home/inbox` })
  }).catch(() => {}));
  return json({ ok: true });
}
async function connectGet(req, env){
  const u = await sessionUser(req, env); if (!u) return json({ error: 'unauthorized' }, 401);
  await ensureSchema(env);
  const r = await env.DB.prepare('SELECT id,data,created,seen FROM contacts WHERE uid=? ORDER BY created DESC LIMIT 200').bind(u.id).all();
  const items = (r.results || []).map(x => { let d = {}; try { d = JSON.parse(x.data); } catch (e) {} return { id: x.id, ...d, created: x.created, seen: !!x.seen }; });
  await env.DB.prepare('UPDATE contacts SET seen=1 WHERE uid=? AND seen=0').bind(u.id).run().catch(() => {});
  return json({ items });
}
async function connectDel(req, env){
  const u = await sessionUser(req, env); if (!u) return json({ error: 'unauthorized' }, 401);
  const { id = '' } = await req.json().catch(() => ({}));
  await env.DB.prepare('DELETE FROM contacts WHERE uid=? AND id=?').bind(u.id, String(id).slice(0, 60)).run();
  return json({ ok: true });
}
const PV_COL = { pdf: 'pdfs', save: 'saves', click: 'clicks' };
async function pvEvent(req, env, ctx, ip){
  const { to = '', e = '' } = await req.json().catch(() => ({}));
  const col = PV_COL[e]; if (!col || limited(ip, 'pv', 300)) return json({ ok: false });
  await ensureSchema(env);
  const u = await userByKey(env, to); if (!u) return json({ ok: false });
  const day = new Date().toISOString().slice(0, 10);
  ctx.waitUntil(env.DB.prepare(`INSERT INTO views(uid,day,views,scans,${col}) VALUES(?,?,0,0,1) ON CONFLICT(uid,day) DO UPDATE SET ${col}=COALESCE(${col},0)+1`).bind(u.id, day).run().catch(() => {}));
  return json({ ok: true });
}

/* ---------- متتبع التقديمات ---------- */
async function trackerGet(req, env){
  const u = await sessionUser(req, env); if (!u) return json({ error: 'unauthorized' }, 401);
  const r = await env.DB.prepare('SELECT data FROM tracker WHERE uid=?').bind(u.id).first();
  return json({ items: r ? JSON.parse(r.data || '[]') : [], pro: isPro(u) });
}
async function trackerPut(req, env){
  const u = await sessionUser(req, env); if (!u) return json({ error: 'unauthorized' }, 401);
  if (!isPro(u)) return json({ error: 'upgrade_required' }, 402);
  const t = await req.text(); if (t.length > 900000) return json({ error: 'too_large' }, 413);
  let b; try { b = JSON.parse(t); } catch (e) { return json({ error: 'bad_json' }, 400); }
  if (!Array.isArray(b.items)) return json({ error: 'bad_data' }, 400);
  await env.DB.prepare('INSERT INTO tracker(uid,data,updated) VALUES(?,?,?) ON CONFLICT(uid) DO UPDATE SET data=excluded.data, updated=excluded.updated').bind(u.id, JSON.stringify(b.items.slice(0, 300)), Date.now()).run();
  return json({ ok: true });
}

/* ---------- أدوات الذكاء الاصطناعي: نسخة لكل وظيفة، المقابلة، الترجمة ---------- */
function cvBrief(cv){
  try { const c = typeof cv === 'string' ? JSON.parse(cv) : cv; return JSON.stringify({ p: c.p, summary: c.summary, secs: (c.secs || []).map(s => ({ type: s.type, title: s.title, items: s.items, tags: s.tags })) }).slice(0, 14000); }
  catch (e) { return ''; }
}
const Q3 = '"""';
const AI_PROMPTS = {
  tailor: b => `You are an expert CV writer and ATS specialist for the Saudi / GCC job market.
Here is a job posting:
${Q3}${String(b.job || '').slice(0, 6000) || '(no text — the job posting is in the attached image)'}${Q3}
${b.img ? 'The job posting (or part of it) is in the attached image/screenshot: read ALL of its text carefully (Arabic or English) and use it as the job posting. If the image is not a job posting at all, return {"error":"not_a_job"}.\n' : ''}Here is the candidate's CV as JSON:
${cvBrief(b.cv)}
Tailor the CV to this job WITHOUT inventing anything: only reword, reorder and emphasize facts that already exist in the CV.
Write in ${b.lang === 'ltr' ? 'professional English' : 'professional Modern Standard Arabic'}.
Return ONLY JSON:
{"job_title":"<the job title from the posting>","company":"<company name if mentioned, else empty>",
"match":<0-100 estimate of how well the CV matches before tailoring>,
"summary":"<a new 2-4 sentence summary aimed at this job>",
"skills_order":["<the candidate's existing skills reordered, most relevant first>"],
"missing_keywords":["<important keywords from the posting that are NOT in the CV; the candidate should add them only if true>"],
"xp":[{"i":<index of the item inside the xp section>,"d":"<reworded achievements for that item, one per line, emphasizing what this job needs>"}],
"tips":["<3-5 short Arabic tips specific to applying for this job>"]}`,
  interview: b => `You are a senior recruiter in Saudi Arabia preparing a candidate for a job interview.
Job title or posting:
${Q3}${String(b.job || '').slice(0, 5000)}${Q3}
Candidate CV (JSON, may be empty):
${cvBrief(b.cv || '{}')}
Write 10 likely interview questions for this job in Saudi Arabia: a mix of behavioral, technical/field-specific, and situational questions, plus common Saudi HR questions (e.g. expected salary, why this company).
For each question give, in Saudi-friendly Modern Standard Arabic: why they ask it, and how to answer well using the candidate's real experience when available (never invent facts; suggest what to mention).
Return ONLY JSON: {"role":"<job title in Arabic>","questions":[{"q":"","type":"سلوكي|تخصصي|موقفي|عام","why":"","tip":""}],"advice":["<3 short general tips for this interview>"]}`,
  translate: b => `Translate this CV JSON ${b.to === 'en' ? 'from Arabic to professional English' : 'from English to professional Modern Standard Arabic'}.
Keep exactly the same JSON structure and keys; translate only human-readable values (titles, descriptions, skills, section titles). Transliterate people's names properly; keep emails, phone numbers, URLs, brand names, certificate acronyms and numbers unchanged.
${b.to === 'en' ? 'Use English month names and Western digits for dates.' : 'Use Arabic month names where dates are written.'}
CV JSON:
${cvBrief(b.cv)}
Return ONLY the translated JSON object with keys p, summary, secs.`
};
async function aiTool(req, env, ip, kind, ctx){
  if (!env.ANTHROPIC_API_KEY) return json({ error: 'ai_not_configured' }, 503);
  const b = await req.json().catch(() => ({}));
  let img = null;
  if (kind === 'tailor' && b.img) {
    const m = /^data:(image\/(?:jpeg|png|webp|gif));base64,([A-Za-z0-9+/=]+)$/.exec(String(b.img));
    if (!m || m[2].length > 6e6) return json({ error: 'bad_image' }, 400);
    img = { type: m[1], data: m[2] }; b.img = true;
  } else b.img = false;
  if ((kind === 'tailor' || kind === 'interview') && !img && String(b.job || '').trim().length < 5) return json({ error: 'job_required' }, 400);
  if ((kind === 'tailor' || kind === 'translate') && !b.cv) return json({ error: 'cv_required' }, 400);
  const g = await aiGate(req, env); if (g.res) return g.res;
  if (g.u && g.u.plan !== 'pro') return json({ error: 'pro_required' }, 402);
  if (limited(ip, kind, 20)) return json({ error: 'rate_limited' }, 429);
  try { const out = await askClaude(env, AI_PROMPTS[kind](b), kind === 'translate' ? 8000 : 5000, img); if (out && out.error) return json({ error: String(out.error).slice(0, 40) }, 422); await aiCount(env, g); bump(env, ctx, 'ai_' + kind); return json(out); }
  catch (e) { return json({ error: 'ai_failed', reason: String(e.message || e).slice(0, 80) }, 502); }
}

/* ---------- تذكير انتهاء الرخص (يومي) ---------- */
const STAGES = [90, 30, 7, 0];
const escH = t => String(t || '').replace(/[<>&"]/g, '');
function remMail(name, doc, days, until){
  const when = days > 0 ? `بعد ${days} يوم (${until})` : `اليوم (${until})`;
  return `<div dir="rtl" style="font-family:Tahoma,Arial,sans-serif;background:#f6f3fb;padding:28px"><div style="max-width:480px;margin:auto;background:#fff;border-radius:16px;padding:28px;border:1px solid #e6def3">
  <div style="font-size:22px;font-weight:700;color:#5639C9;margin-bottom:6px">نُبذة</div>
  <p style="color:#2A2038;font-size:15px">أهلًا ${escH(name)}،</p>
  <p style="color:#2A2038;font-size:15px"><b>${escH(doc)}</b> ينتهي ${when}.</p>
  <p style="color:#2A2038;font-size:15px">جدّده بدري عشان ما تتأثر وظيفتك أو تقديماتك، وبعد التجديد حدّث التاريخ في نُبذة.</p>
  <a href="https://nubthah.com/#home/licenses" style="display:inline-block;margin-top:10px;background:#5639C9;color:#fff;padding:10px 18px;border-radius:99px;text-decoration:none;font-weight:700">افتح رخصي في نُبذة</a>
  </div></div>`;
}
function stageFor(days){ // 90 → بين 31 و90، 30 → بين 8 و30، 7 → بين 1 و7، 0 → اليوم أو أمس
  if (days <= 90 && days > 30) return 90;
  if (days <= 30 && days > 7) return 30;
  if (days <= 7 && days > 0) return 7;
  if (days <= 0 && days >= -1) return 0;
  return null;
}
async function remindLicenses(env){
  if (!env.DB || !env.RESEND_API_KEY) return;
  await ensureSchema(env);
  const r = await env.DB.prepare(`SELECT u.id,u.email,u.name,c.meta FROM users u JOIN cvs c ON c.uid=u.id WHERE u.plan='pro' AND c.meta LIKE '%"until":"2%'`).all();
  const today = Date.parse(new Date().toISOString().slice(0, 10));
  for (const row of r.results || []) {
    let meta; try { meta = JSON.parse(row.meta); } catch (e) { continue; }
    for (const d of meta.docs || []) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(d.until)) continue;
      const days = Math.round((Date.parse(d.until) - today) / 864e5), stage = stageFor(days);
      if (stage === null) continue;
      const key = d.id + ':' + d.until;
      if (await env.DB.prepare('SELECT 1 FROM rem_sent WHERE uid=? AND doc=? AND stage=?').bind(row.id, key, stage).first()) continue;
      const ok = await fetch('https://api.resend.com/emails', { method: 'POST', headers: { authorization: 'Bearer ' + env.RESEND_API_KEY, 'content-type': 'application/json' },
        body: JSON.stringify({ from: env.MAIL_FROM || 'نُبذة <no-reply@nubthah.com>', to: [row.email], subject: days > 0 ? `${d.name} ينتهي بعد ${days} يوم` : `${d.name} ينتهي اليوم`, html: remMail(row.name || meta.name, d.name, Math.max(days, 0), d.until) }) }).then(x => x.ok).catch(() => false);
      if (ok) await env.DB.prepare('INSERT OR IGNORE INTO rem_sent(uid,doc,stage,sent) VALUES(?,?,?,?)').bind(row.id, key, stage, Date.now()).run();
    }
  }
}

const b64u = buf => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
async function googleAuth(req, env, ctx){
  if (!env.GOOGLE_CLIENT_ID || !env.DB) return json({ error: 'google_not_configured' }, 503);
  const { credential = '' } = await req.json().catch(() => ({}));
  if (!credential || credential.length > 4096) return json({ error: 'missing_credential' }, 400);
  const r = await fetch('https://oauth2.googleapis.com/tokeninfo?id_token=' + encodeURIComponent(credential));
  if (!r.ok) return json({ error: 'invalid_token' }, 401);
  const t = await r.json();
  if (t.aud !== env.GOOGLE_CLIENT_ID) return json({ error: 'wrong_audience' }, 401);
  if (!['accounts.google.com', 'https://accounts.google.com'].includes(t.iss)) return json({ error: 'wrong_issuer' }, 401);
  if (Number(t.exp) * 1000 < Date.now()) return json({ error: 'expired' }, 401);
  if (String(t.email_verified) !== 'true') return json({ error: 'email_not_verified' }, 401);
  const user = await upsertUser(env, { email: String(t.email).toLowerCase(), name: t.name || '', picture: t.picture || '', via: 'google' });
  if (user._new) bump(env, ctx, 'signup');
  return json({ user: pub(user) }, 200, { 'set-cookie': await startSession(env, user) });
}

/* ---------- الدفع: StreamPay (منظمة نُبذة المستقلة) ---------- */
const STREAM = 'https://stream-app-service.streampay.sa';
const PRO_PRICE = 29, PERIOD = 31 * 864e5;
async function stream(env, path, opt = {}){
  if (!env.STREAM_API_KEY) throw new Error('no key');
  const r = await fetch(STREAM + path, { ...opt, headers: { 'x-api-key': env.STREAM_API_KEY, 'content-type': 'application/json', accept: 'application/json', ...(opt.headers || {}) } });
  const t = await r.text(); let j = null; try { j = JSON.parse(t); } catch (e) {}
  return { ok: r.ok, status: r.status, j, t, d: j && (j.data || j) };
}
const listOf = j => Array.isArray(j) ? j : (j && (j.data || j.items || j.results || j.products)) || [];
const numOf = v => { const n = parseFloat(typeof v === 'object' && v ? (v.amount ?? v.value ?? v.unit_amount) : v); return isFinite(n) ? n : null; };
const okStatus = s => /^(SUCCEEDED|PAID|COMPLETED|SUCCESS|CAPTURED)$/i.test(String(s || ''));
const findStr = (o, s) => { try { return !!s && JSON.stringify(o).includes(s); } catch (e) { return false; } };
// يدوّر على مفتاح داخل أي مستوى من الرد (subscription_id مثلًا)
function deepFind(o, keys, depth = 0){
  if (!o || typeof o !== 'object' || depth > 6) return null;
  for (const k of keys) if (typeof o[k] === 'string' && o[k]) return o[k];
  if (o.subscription && typeof o.subscription === 'object' && o.subscription.id && keys.includes('subscription_id')) return o.subscription.id;
  for (const v of Object.values(o)) { const x = deepFind(v, keys, depth + 1); if (x) return x; }
  return null;
}
async function kvGet(env, k){ const r = await env.DB.prepare('SELECT v FROM kv WHERE k=?').bind(k).first(); return r ? r.v : null; }
async function kvPut(env, k, v){ await env.DB.prepare('INSERT INTO kv(k,v) VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v').bind(k, v).run(); }
async function proProduct(env){
  if (env.STREAM_PRODUCT_PRO) return env.STREAM_PRODUCT_PRO;
  const ck = 'stream_product:' + (await sha(env.STREAM_API_KEY)).slice(0, 10); // مفتاح التجربة غير المفتاح الفعلي
  const c = await kvGet(env, ck); if (c) return c;
  const r = await stream(env, '/api/v2/products?page=1&limit=100&active=true');
  if (!r.ok) throw new Error('products ' + r.status);
  const list = listOf(r.j).filter(p => p && p.id && p.is_active !== false && p.active !== false);
  const price = p => numOf(p.price) ?? numOf(p.amount) ?? numOf(p.unit_amount) ?? numOf((p.prices || [])[0]);
  const hit = list.find(p => /pro/i.test(p.name || '') && price(p) === PRO_PRICE) || list.find(p => price(p) === PRO_PRICE) || list.find(p => /pro/i.test(p.name || ''));
  if (!hit) return null;
  await kvPut(env, ck, hit.id); return hit.id;
}
// العميل في StreamPay: يتسجّل مرة وحدة بإيميل حسابه، فصفحة الدفع ما تطلب منه يكتب بياناته
async function consumerFor(env, u){
  const tag = (await sha(env.STREAM_API_KEY)).slice(0, 6);
  if (u.spc && u.spc.startsWith(tag + ':')) return u.spc.slice(tag.length + 1);
  let id = null;
  try {
    const f = await stream(env, '/api/v2/consumers?search_term=' + encodeURIComponent(u.email));
    const hit = f.ok && listOf(f.j).find(c => c && (c.external_id === u.email || c.external_id === u.id || String(c.email || '').toLowerCase() === u.email));
    if (hit) id = hit.id;
  } catch (e) {}
  if (!id) {
    const nm = (String(u.name || '').trim() || u.email.split('@')[0]).slice(0, 120);
    let r = await stream(env, '/api/v2/consumers', { method: 'POST', body: JSON.stringify({ name: nm, email: u.email, external_id: u.email, communication_methods: ['EMAIL'], preferred_language: 'AR' }) });
    if (!(r.ok && r.d && r.d.id)) r = await stream(env, '/api/v2/consumers', { method: 'POST', body: JSON.stringify({ name: nm, email: u.email, external_id: u.email, communication_methods: ['EMAIL'] }) });
    if (!(r.ok && r.d && r.d.id)) { console.error('consumer', r.status, (r.t || '').slice(0, 300)); u._cerr = r.status + ' ' + (r.t || '').slice(0, 300); return null; }
    id = r.d.id;
  }
  await env.DB.prepare('UPDATE users SET spc=? WHERE id=?').bind(tag + ':' + id, u.id).run(); u.spc = tag + ':' + id; return id;
}
// تفعيل Pro: نهاية الفترة = بعد ٣١ يوم من الدفع (تكرار نفس الإشعار ما يزيد المدة)
async function grantPro(env, uid, payId, subId){
  if (payId) { const seen = await kvGet(env, 'pay:' + payId); if (seen) return false; }
  const u = await env.DB.prepare('SELECT pro_until,sub_id FROM users WHERE id=?').bind(uid).first(); if (!u) return false;
  const until = Math.max(u.pro_until || 0, Date.now() + PERIOD);
  await env.DB.prepare("UPDATE users SET plan='pro', pro_until=?, sub_id=COALESCE(?, sub_id), sub_status='active' WHERE id=?").bind(until, subId || null, uid).run();
  if (payId) await kvPut(env, 'pay:' + payId, uid);
  return true;
}
// نتأكد من الدفعة من البوابة نفسها، ونربطها بالطلب والمشترك
async function settlePayment(env, payId, orderHint){
  const r = await stream(env, '/api/v2/payments/' + encodeURIComponent(payId)); const x = r.d;
  if (!r.ok || !x || !okStatus(x.status)) return null;
  const subId = deepFind(x, ['subscription_id']);
  let o = null;
  const oid = orderHint || deepFind(x, ['order']);
  if (oid) o = await env.DB.prepare('SELECT * FROM orders WHERE id=?').bind(oid).first();
  if (o && !(findStr(x, o.link) || findStr(x, o.id))) o = null; // الدفعة لازم تخص نفس الطلب
  let uid = o && o.uid;
  if (!uid && subId) { const u = await env.DB.prepare('SELECT id FROM users WHERE sub_id=?').bind(subId).first(); uid = u && u.id; }
  if (!uid) { const c = deepFind(x, ['organization_consumer_id', 'consumer_id']); if (c) { const u = await env.DB.prepare("SELECT id FROM users WHERE spc LIKE '%:' || ?").bind(c).first(); uid = u && u.id; } }
  if (!uid) return null;
  await grantPro(env, uid, payId, subId);
  if (o && o.status !== 'paid') await env.DB.prepare("UPDATE orders SET status='paid', paid=?, pay_id=? WHERE id=?").bind(Date.now(), payId, o.id).run();
  return uid;
}
async function payStart(req, env){
  const u = await sessionUser(req, env); if (!u) return json({ error: 'login' }, 401);
  if (!env.STREAM_API_KEY) return json({ error: 'الدفع مو مفعّل' }, 503);
  if (u.plan === 'pro' && u.sub_id && u.sub_status === 'active') return json({ error: 'اشتراكك فعّال' }, 409);
  let pid = null; try { pid = await proProduct(env); } catch (e) {}
  if (!pid) return json({ error: 'ما قدرنا نجهّز الدفع، جرّب بعد شوي' }, 503);
  const id = b64u(crypto.getRandomValues(new Uint8Array(9))).replace(/[^A-Za-z0-9]/g, 'x');
  let oc = null; try { oc = await consumerFor(env, u); } catch (e) {}
  const mk = oc => stream(env, '/api/v2/payment_links', { method: 'POST', body: JSON.stringify({
    name: 'نُبذة Pro', description: 'اشتراك نُبذة Pro الشهري — nubthah.com', items: [{ product_id: pid, quantity: 1 }], currency: 'SAR', max_number_of_payments: 1,
    ...(oc ? { organization_consumer_id: oc } : { contact_information_type: 'EMAIL' }),
    success_redirect_url: 'https://nubthah.com/?paid=' + id, failure_redirect_url: 'https://nubthah.com/?paid=' + id + '&f=1',
    custom_metadata: { order: id, uid: u.id } }) });
  let r = await mk(oc);
  if (oc && !(r.ok && r.d && r.d.url)) { console.error('pay link w/ consumer', r.status, (r.t || '').slice(0, 300)); r = await mk(null); }
  if (!r.ok || !r.d || !r.d.url || !r.d.id) { console.error('pay link', r.status, (r.t || '').slice(0, 300)); return json({ error: 'ما قدرنا نفتح الدفع، جرّب بعد شوي' }, 502); }
  await env.DB.prepare("INSERT INTO orders(id,uid,link,status,created) VALUES(?,?,?,'pending',?)").bind(id, u.id, r.d.id, Date.now()).run();
  return json({ url: r.d.url, order: id });
}
async function payCheck(req, env){
  const u = await sessionUser(req, env); if (!u) return json({ error: 'login' }, 401);
  let b = {}; try { b = await req.json(); } catch (e) {}
  const o = await env.DB.prepare('SELECT * FROM orders WHERE id=?').bind(String(b.o || '')).first();
  if (!o || o.uid !== u.id) return json({ error: 'not_found' }, 404);
  if (o.status !== 'paid' && env.STREAM_API_KEY) {
    try {
      const pidQ = String(b.payment_id || '').replace(/[^\w-]/g, '');
      if (pidQ) await settlePayment(env, pidQ, o.id);
      if ((await env.DB.prepare('SELECT status FROM orders WHERE id=?').bind(o.id).first()).status !== 'paid') {
        // نسأل البوابة عن مدفوعات هذا الرابط
        const r = await stream(env, '/api/v2/payments?search_term=' + encodeURIComponent(o.link));
        for (const pm of (r.ok ? listOf(r.j) : [])) if (pm && pm.id && findStr(pm, o.link) && okStatus(pm.status)) { await settlePayment(env, pm.id, o.id); break; }
      }
    } catch (e) {}
  }
  const o2 = await env.DB.prepare('SELECT status FROM orders WHERE id=?').bind(o.id).first();
  const me = await sessionUser(req, env);
  return json({ paid: o2.status === 'paid', user: pub(me) });
}
async function payCancel(req, env, resume){
  const u = await sessionUser(req, env); if (!u) return json({ error: 'login' }, 401);
  if (!u.sub_id) return json({ error: 'ما عندك اشتراك' }, 404);
  const r = await stream(env, '/api/v2/subscriptions/' + encodeURIComponent(u.sub_id) + (resume ? '/uncancel' : '/cancel'), { method: 'POST', body: '{}' });
  if (!r.ok) { console.error('sub cancel', r.status, (r.t || '').slice(0, 300)); return json({ error: 'ما قدرنا ننفّذ الطلب، راسلنا على help@nubthah.com' }, 502); }
  await env.DB.prepare('UPDATE users SET sub_status=? WHERE id=?').bind(resume ? 'active' : 'canceling', u.id).run();
  return json({ ok: true, user: pub(await sessionUser(req, env)) });
}
async function hmacHex(key, msg){
  const k = await crypto.subtle.importKey('raw', new TextEncoder().encode(key), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return [...new Uint8Array(await crypto.subtle.sign('HMAC', k, new TextEncoder().encode(msg)))].map(b => b.toString(16).padStart(2, '0')).join('');
}
const safeEq = (a, b) => { if (a.length !== b.length) return false; let x = 0; for (let i = 0; i < a.length; i++) x |= a.charCodeAt(i) ^ b.charCodeAt(i); return x === 0; };
async function payWebhook(req, env){
  const raw = await req.text(); let body = {}; try { body = JSON.parse(raw); } catch (e) { return json({ error: 'bad' }, 400); }
  await ensureSchema(env);
  // التوقيع: X-Webhook-Signature: t=...,v1=...  (HMAC-SHA256 على "t.body")
  if (env.STREAM_WEBHOOK_SECRET) {
    const parts = Object.fromEntries(String(req.headers.get('x-webhook-signature') || '').split(',').map(x => { const i = x.indexOf('='); return [x.slice(0, i).trim(), x.slice(i + 1).trim()]; }));
    const ok = parts.t && parts.v1 && safeEq(await hmacHex(env.STREAM_WEBHOOK_SECRET, parts.t + '.' + raw), parts.v1);
    if (!ok) return json({ error: 'bad_signature' }, 401);
  }
  const ev = String(body.event_type || ''), d = body.data || {}, eid = String(body.entity_id || '');
  try {
    if (ev === 'PAYMENT_SUCCEEDED') {
      const payId = eid || (d.payment && d.payment.id);
      const uid = payId && await settlePayment(env, payId, d.metadata && d.metadata.order);
      return json({ ok: true, matched: !!uid });
    }
    if (ev === 'PAYMENT_REFUNDED') { // استرجاع: نوقف Pro
      const subId = deepFind(d, ['subscription_id']), oid = d.metadata && d.metadata.order;
      let uid = null;
      if (oid) { const o = await env.DB.prepare('SELECT uid FROM orders WHERE id=?').bind(oid).first(); uid = o && o.uid; }
      if (!uid && subId) { const u = await env.DB.prepare('SELECT id FROM users WHERE sub_id=?').bind(subId).first(); uid = u && u.id; }
      if (uid) await env.DB.prepare("UPDATE users SET plan='free', pro_until=? WHERE id=?").bind(Date.now(), uid).run();
      return json({ ok: true });
    }
    if (/^SUBSCRIPTION_/.test(ev) || /^(INVOICE_COMPLETED|CYCLE_RENEWED_SUCCESSFULLY|CYCLE_RENEWAL_FAILED|CANCEL_AT_PERIOD_END)$/.test(ev)) {
      const subId = deepFind(d, ['subscription_id']) || (ev === 'INVOICE_COMPLETED' ? null : eid) || null;
      if (!subId) return json({ ok: true });
      // الحالة من البوابة نفسها
      const r = await stream(env, '/api/v2/subscriptions/' + encodeURIComponent(subId)); const st = String((r.d && r.d.status) || '').toUpperCase();
      let u = await env.DB.prepare('SELECT id FROM users WHERE sub_id=?').bind(subId).first();
      if (!u && r.ok) { // أول مرة نشوف الاشتراك: نربطه بصاحبه عن طريق العميل أو الطلب
        const c = deepFind(r.d, ['organization_consumer_id', 'consumer_id']), oid = deepFind(r.d, ['order']);
        if (c) u = await env.DB.prepare("SELECT id FROM users WHERE spc LIKE '%:' || ?").bind(c).first();
        if (!u && oid) { const o = await env.DB.prepare('SELECT uid FROM orders WHERE id=?').bind(oid).first(); if (o) u = { id: o.uid }; }
        if (u) await env.DB.prepare('UPDATE users SET sub_id=? WHERE id=?').bind(subId, u.id).run();
      }
      if (!u) return json({ ok: true, unknown: true });
      const cancelAt = r.d && (r.d.cancel_at_period_end || r.d.cancel_at);
      const status = st === 'ACTIVE' ? (cancelAt ? 'canceling' : 'active') : st === 'CANCELED' ? 'canceled' : st ? 'inactive' : null;
      if (status) await env.DB.prepare('UPDATE users SET sub_status=? WHERE id=?').bind(status, u.id).run();
      // التجديد الشهري: الفاتورة اكتملت والاشتراك فعّال ← نمدّد Pro شهر من اليوم (ما يتكرر لنفس الإشعار)
      if ((ev === 'INVOICE_COMPLETED' || ev === 'CYCLE_RENEWED_SUCCESSFULLY') && st === 'ACTIVE')
        await grantPro(env, u.id, 'ev:' + ev + ':' + (eid || (subId + ':' + new Date().toISOString().slice(0, 10))), subId);
      return json({ ok: true });
    }
  } catch (e) { console.error('webhook', ev, String(e)); return json({ error: 'retry' }, 500); }
  return json({ ok: true, ignored: true });
}

const SEC_HEADERS = { 'x-content-type-options': 'nosniff', 'referrer-policy': 'strict-origin-when-cross-origin', 'strict-transport-security': 'max-age=31536000',
  'permissions-policy': 'camera=(), microphone=(), geolocation=()', 'content-security-policy': "frame-ancestors 'self'" };
export default {
  async fetch(req, env, ctx){
    const res = await route(req, env, ctx);
    if (!res || res.status === 101 || (res.status >= 300 && res.status < 400)) return res;
    const out = new Response(res.body, res);
    for (const [k, v] of Object.entries(SEC_HEADERS)) if (!out.headers.has(k)) out.headers.set(k, v);
    return out;
  },
  async scheduled(event, env, ctx){ ctx.waitUntil(remindLicenses(env)); }
};
async function route(req, env, ctx){
    const url = new URL(req.url), p = url.pathname;
    // www → الدومين الرئيسي
    if (url.hostname === 'www.nubthah.com') return Response.redirect('https://nubthah.com' + p + url.search, 301);
    if (p.startsWith('/api/')) {
      const ip = req.headers.get('cf-connecting-ip') || 'x', m = req.method;
      try {
        if (p === '/api/auth/config' && m === 'GET') return json({ google: !!(env.GOOGLE_CLIENT_ID && env.DB), email: !!(env.RESEND_API_KEY && env.DB), googleClientId: env.GOOGLE_CLIENT_ID || '', db: !!env.DB, ai: !!env.ANTHROPIC_API_KEY });
        if (p === '/api/me' && m === 'GET') { const u = await ensurePub(env, await sessionUser(req, env)); return u ? json({ user: { ...pub(u), admin: isAdmin(env, u) } }) : json({ user: null }); }
        if (p === '/api/username' && m === 'POST') return await setUsername(req, env);
        if (p === '/api/username/check' && m === 'GET') return await usernameCheck(req, env, ip);
        if (p === '/api/count' && m === 'GET') return await publicCount(env);
        if (p === '/api/connect' && m === 'GET') return await connectGet(req, env);
        if (p === '/api/connect' && m === 'POST') return await connectPost(req, env, ctx, ip);
        if (p === '/api/connect/del' && m === 'POST') return await connectDel(req, env);
        if (p === '/api/pv' && m === 'POST') return await pvEvent(req, env, ctx, ip);
        if (p === '/api/stats' && m === 'GET') return await stats(req, env);
        if (p === '/api/admin/stats' && m === 'GET') return await adminStats(req, env);
        if (p === '/api/tracker' && m === 'GET') return await trackerGet(req, env);
        if (p === '/api/tracker' && m === 'PUT') return await trackerPut(req, env);
        if (p === '/api/tailor' && m === 'POST') return await aiTool(req, env, ip, 'tailor', ctx);
        if (p === '/api/interview' && m === 'POST') return await aiTool(req, env, ip, 'interview', ctx);
        if (p === '/api/translate' && m === 'POST') return await aiTool(req, env, ip, 'translate', ctx);
        if (p === '/api/pay/webhook' && m === 'POST') return await payWebhook(req, env);
        if (p === '/api/pay/start' && m === 'POST') return await payStart(req, env);
        if (p === '/api/pay/check' && m === 'POST') return await payCheck(req, env);
        if (p === '/api/pay/cancel' && m === 'POST') return await payCancel(req, env, false);
        if (p === '/api/pay/resume' && m === 'POST') return await payCancel(req, env, true);
        if (p === '/api/cv' && m === 'GET') return await cvGet(req, env);
        if (p === '/api/cv' && m === 'PUT') return await cvPut(req, env);
        if (m !== 'POST') return json({ error: 'method_not_allowed' }, 405);
        if (p === '/api/keywords') return await keywords(req, env, ip, ctx);
        if (p === '/api/courses') return await courses(req, env, ip, ctx);
        if (p === '/api/arrange') return await arrange(req, env, ip, ctx);
        if (p === '/api/ev') return await trackEvent(req, env, ctx, ip);
        if (p === '/api/auth/google') return await googleAuth(req, env, ctx);
        if (p === '/api/auth/email/start') return await emailStart(req, env, ip);
        if (p === '/api/auth/email/verify') return await emailVerify(req, env, ctx);
        if (p === '/api/auth/logout') return json({ ok: true }, 200, { 'set-cookie': 'nb_session=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0' });
      } catch (e) { return json({ error: 'server_error' }, 500); }
      return json({ error: 'not_found' }, 404);
    }
    // زيارات الموقع: نحسب تحميل الصفحات (مو الملفات)، والزائر الفريد مرة باليوم عن طريق كوكي
    let visitCookie = null;
    if (req.method === 'GET' && env.DB && !/\.[a-z0-9]{2,5}$/i.test(p) && !BOT.test(req.headers.get('user-agent') || '')) {
      const d = today(); bump(env, ctx, 'visit');
      if (cookieOf(req, 'nb_v') !== d) { bump(env, ctx, 'uniq'); visitCookie = `nb_v=${d}; Path=/; Max-Age=172800; Secure; SameSite=Lax`; }
      if (/^\/(cv|c)\//.test(p) || (p.length > 1 && !RESERVED.has(p.slice(1).replace(/\/$/, '').toLowerCase()))) bump(env, ctx, 'visit_pub');
    }
    const pageRes = await servePage(req, env, ctx, p);
    if (visitCookie && pageRes && pageRes.status < 300) { const r2 = new Response(pageRes.body, pageRes); r2.headers.append('set-cookie', visitCookie); return r2; }
    return pageRes;
}
async function servePage(req, env, ctx, p){
    // الصفحة العامة: nubthah.com/cv/xxxx أو nubthah.com/username
    if (req.method === 'GET' && env.DB) {
      let mm = p.match(/^\/(?:cv|c)\/([a-z0-9]{5,12})\/?$/i);
      if (mm) return publicPage(req, env, ctx, mm[1], false);
      mm = p.match(/^\/([a-z][a-z0-9_-]{2,29})\/?$/i);
      if (mm && !RESERVED.has(mm[1].toLowerCase())) return publicPage(req, env, ctx, mm[1], true);
    }
    return env.ASSETS.fetch(req);
}
