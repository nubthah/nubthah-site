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
const SCHEMA_V = '11';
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
      'CREATE TABLE IF NOT EXISTS orgs(id TEXT PRIMARY KEY, slug TEXT UNIQUE, name TEXT, owner TEXT, brand TEXT, seats INTEGER DEFAULT 5, trial_until INTEGER, paid_until INTEGER, sub_id TEXT, sub_status TEXT, code TEXT UNIQUE, domain TEXT, auto_join INTEGER DEFAULT 0, created INTEGER)',
      'CREATE TABLE IF NOT EXISTS org_members(org TEXT, mkey TEXT, uid TEXT, email TEXT, role TEXT, status TEXT, data TEXT, created INTEGER, joined INTEGER, PRIMARY KEY(org, mkey))',
      'CREATE UNIQUE INDEX IF NOT EXISTS org_members_email ON org_members(org, email)', 'CREATE INDEX IF NOT EXISTS org_members_uid ON org_members(uid)', 'CREATE INDEX IF NOT EXISTS org_members_em ON org_members(email)',
      'ALTER TABLE contacts ADD COLUMN org TEXT', 'ALTER TABLE contacts ADD COLUMN mkey TEXT', 'CREATE INDEX IF NOT EXISTS contacts_org ON contacts(org, created)',
      'ALTER TABLE orders ADD COLUMN org TEXT', 'ALTER TABLE orders ADD COLUMN seats INTEGER',
      'ALTER TABLE views ADD COLUMN pdfs INTEGER DEFAULT 0', 'ALTER TABLE views ADD COLUMN saves INTEGER DEFAULT 0', 'ALTER TABLE views ADD COLUMN clicks INTEGER DEFAULT 0',
      'CREATE TABLE IF NOT EXISTS pv_kv(uid TEXT, day TEXT, k TEXT, n INTEGER DEFAULT 0, PRIMARY KEY(uid, day, k))'])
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
const RESERVED = new Set('api img og cv c home build admin www mail about privacy terms pricing login signup logout dashboard settings help support info nubthah profile u app static assets index favicon robots sitemap templates connect inbox join team org teams business company'.split(' '));
const isPro = u => u && u.plan === 'pro';
async function setUsername(req, env){
  const u = await sessionUser(req, env); if (!u) return json({ error: 'unauthorized' }, 401);
  const { username = '' } = await req.json().catch(() => ({}));
  const n = String(username).trim().toLowerCase();
  if (!/^[a-z][a-z0-9_-]{2,29}$/.test(n)) return json({ error: 'bad_username' }, 400);
  if (RESERVED.has(n)) return json({ error: 'taken' }, 409);
  if (await env.DB.prepare('SELECT 1 FROM orgs WHERE slug=?').bind(n).first().catch(() => null)) return json({ error: 'taken' }, 409);
  const r = await env.DB.prepare('UPDATE users SET username=? WHERE id=?').bind(n, u.id).run().catch(() => null);
  if (!r) return json({ error: 'taken' }, 409);
  return json({ ok: true, link: 'https://nubthah.com/' + n });
}
function countView(env, uid, scan, ctx){
  const day = new Date().toISOString().slice(0, 10);
  ctx.waitUntil(env.DB.prepare('INSERT INTO views(uid,day,views,scans) VALUES(?,?,1,?) ON CONFLICT(uid,day) DO UPDATE SET views=views+1, scans=scans+excluded.scans').bind(uid, day, scan ? 1 : 0).run().catch(() => {}));
}
function pvKv(env, ctx, uid, k){
  const day = new Date().toISOString().slice(0, 10);
  ctx.waitUntil(env.DB.prepare('INSERT INTO pv_kv(uid,day,k,n) VALUES(?,?,?,1) ON CONFLICT(uid,day,k) DO UPDATE SET n=n+1').bind(uid, day, k).run().catch(() => {}));
}
async function stats(req, env){
  const u = await sessionUser(req, env); if (!u) return json({ error: 'unauthorized' }, 401);
  const since = new Date(Date.now() - 29 * 864e5).toISOString().slice(0, 10);
  await ensureSchema(env);
  const r = await env.DB.prepare('SELECT day,views,scans,pdfs,saves,clicks FROM views WHERE uid=? AND day>=? ORDER BY day').bind(u.id, since).all();
  const rows = r.results || [], tot = rows.reduce((a, x) => ({ views: a.views + (x.views || 0), scans: a.scans + (x.scans || 0), pdfs: a.pdfs + (x.pdfs || 0), saves: a.saves + (x.saves || 0), clicks: a.clicks + (x.clicks || 0) }), { views: 0, scans: 0, pdfs: 0, saves: 0, clicks: 0 });
  const inbox = await env.DB.prepare('SELECT COUNT(*) n, SUM(seen=0) unseen FROM contacts WHERE uid=?').bind(u.id).first().catch(() => null);
  const kv = await env.DB.prepare('SELECT k, SUM(n) n FROM pv_kv WHERE uid=? AND day>=? GROUP BY k ORDER BY n DESC LIMIT 60').bind(u.id, since).all().catch(() => ({ results: [] }));
  const by = { src: {}, clk: {} };
  for (const x of kv.results || []) { const [t, k] = String(x.k).split(':'); if (t === 's') by.src[k] = x.n; else if (t === 'c') by.clk[k] = x.n; }
  return json({ days: rows, ...tot, by, contacts: (inbox && inbox.n) || 0, unseen: (inbox && inbox.unseen) || 0, pro: isPro(u) });
}
/* إعدادات البطاقة الإلكترونية: كل قيمة لها شكل محدد (روابط، صور، صوت) ومفاتيح تشغيل وإيقاف */
const CARD_ON = { wa: 1, save: 1, ft: 1, cv: 1, vf: 1, ad: 0, en: 0, bk: 0, py: 0, vc: 0, gl: 0, sv: 0, ev: 0, fu: 1 };
function cardClean(c, txt, S_, IMG){
  c = c && typeof c === 'object' ? c : {};
  const ob = v => v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  const ft = ob(c.feat), o = ob(c.on), en = ob(c.en), ev = ob(c.ev), py = ob(c.pay);
  const im = (v, n) => typeof v === 'string' && IMG.test(v) && v.length < n ? v : '';
  const AUD = /^data:audio\/(webm|mp4|mpeg|ogg|aac|x-m4a|wav)(;codecs=[\w.]+)?;base64,[A-Za-z0-9+/=]+$/;
  const url = v => { v = txt(v).trim().slice(0, 300); return /^(https?:\/\/)?[^\s<>"'`]+\.[^\s<>"'`]+$/i.test(v) ? v : ''; };
  const on = {}; for (const k in CARD_ON) on[k] = typeof o[k] === 'boolean' ? o[k] : !!CARD_ON[k];
  if (c.wa === false && typeof o.wa !== 'boolean') on.wa = false;
  return {
    layout: S_(c.layout, /^(cover|bold|dark)$/, 'cover'), color: S_(c.color, /^#[0-9a-f]{6}$/i, ''), cc: S_(c.cc, /^#[0-9a-f]{6}$/i, ''), wa: on.wa, on,
    feat: { t: txt(ft.t).slice(0, 60), d: txt(ft.d).slice(0, 120), u: txt(ft.u).slice(0, 300) },
    logo: im(c.logo, 220000), cover: im(c.cover, 400000),
    book: url(c.book), pay: { t: txt(py.t).slice(0, 40), u: url(py.u) },
    voice: typeof c.voice === 'string' && AUD.test(c.voice) && c.voice.length < 260000 ? c.voice : '',
    gal: (Array.isArray(c.gal) ? c.gal : []).map(v => im(v, 110000)).filter(Boolean).slice(0, 6),
    en: { name: txt(en.name).slice(0, 80), title: txt(en.title).slice(0, 80), org: txt(en.org).slice(0, 80), bio: txt(en.bio).slice(0, 600) },
    ev: { t: txt(ev.t).slice(0, 60), end: S_(ev.end, /^\d{4}-\d{2}-\d{2}$/, '') },
    srcs: (Array.isArray(c.srcs) ? c.srcs : []).filter(x => x && typeof x === 'object').map(x => ({ id: S_(x.id, /^[a-z0-9-]{1,20}$/, ''), t: txt(x.t).slice(0, 40) })).filter(x => x.id).slice(0, 12)
  };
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
      ...(Array.isArray(g.order)?{order:g.order.filter(k=>/^(svc|proj|xp|edu|skills|cv|docs)$/.test(k)).slice(0,10)}:{}),lang:g.lang==='en'?'en':'ar',
      services:(Array.isArray(g.services)?g.services:[]).filter(x=>x&&typeof x==='object').slice(0,12).map(x=>({t:txt(x.t).slice(0,80),d:txt(x.d).slice(0,300),p:txt(x.p).slice(0,40)})),
      card:cardClean(g.card,txt,S_,IMG)}})(),
    fmt:{font:S_(f.font,/^[a-z0-9]{0,16}$/),k:num(f.k,.6,1.6,1),g:num(f.g,.6,1.6,1),head:S_(f.head,/^[a-z0-9]{0,16}$/),bul:S_(f.bul,/^[^'"\;<>{}()]{0,2}$/),photo:f.photo!==false}};
  const dc=(Array.isArray(docs)?docs:[]).filter(x=>x&&typeof x==='object').slice(0,60).map(x=>{const o={};for(const k of ['id','name','type','issuer','expiry','until','no'])if(x[k]!=null)o[k]=txt(x[k]).slice(0,200);
    if(x.file&&typeof x.file==='object'&&S_(x.file.data,FILE)&&/^(image\/(png|jpe?g|webp|gif)|application\/pdf)$/.test(String(x.file.mime)))o.file={name:txt(x.file.name).slice(0,120),mime:String(x.file.mime),data:x.file.data};
    if(o.until&&!/^\d{4}-\d{2}-\d{2}$/.test(o.until))delete o.until;return o});
  return {data:out,docs:dc};
}
/* صفحة لسه ما نشرها صاحبها (من الاستوديو) */
async function draftPage(req, env){
  const page = await env.ASSETS.fetch(new Request(new URL('/', req.url)));
  const html = (await page.text()).replace('<script>window.NUBTHAH_API', '<script>window.NB_PUBLIC={"missing":true};</script><script>window.NUBTHAH_API');
  return new Response(html, { status: 404, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } });
}
async function publicPage(req, env, ctx, key, byUsername){
  await ensureSchema(env);
  const u = await env.DB.prepare(`SELECT id,plan,username,pub FROM users WHERE ${byUsername ? 'username' : 'pub'}=?`).bind(key.toLowerCase()).first();
  let payload = null;
  if (u) {
    const cv = await env.DB.prepare('SELECT data,docs FROM cvs WHERE uid=?').bind(u.id).first();
    if (cv && cv.data) {
      const d = JSON.parse(cv.data);
      if (d && d.pg && d.pg.draft === true) return draftPage(req, env);
      let docs = []; try { docs = JSON.parse(cv.docs || '[]'); } catch (e) {}
      payload = { ...cleanPubData(d, docs), link: 'https://nubthah.com/' + (u.username ? u.username : 'cv/' + u.pub), key: u.username || u.pub, pro: isPro(u), verified: true };
      const src = String(new URL(req.url).searchParams.get('s') || '').toLowerCase();
      countView(env, u.id, !!src, ctx);
      if (/^[a-z0-9-]{1,20}$/.test(src) && src !== 'qr') pvKv(env, ctx, u.id, 's:' + src);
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
  const r = await env.DB.prepare('SELECT 1 FROM users WHERE username=?').bind(n).first() || await env.DB.prepare('SELECT 1 FROM orgs WHERE slug=?').bind(n).first().catch(() => null);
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
  const c = { name: clip(b.name, 80), title: clip(b.title, 80), company: clip(b.company, 80), phone: clip(b.phone, 30), email: clip(b.email, 120).toLowerCase(), note: clip(b.note, 500), ev: clip(b.ev, 60), src: /^[a-z0-9-]{1,20}$/.test(String(b.s || '')) ? String(b.s) : '' };
  if (!c.name || (!c.phone && !c.email)) return json({ error: 'missing' }, 400);
  if (c.email && !EMAIL_RE.test(c.email)) return json({ error: 'bad_email' }, 400);
  if (b.hp) return json({ ok: true });
  await ensureSchema(env);
  if (b.org && b.m) { const oid = await orgConnect(env, ctx, c, b.org, b.m); bump(env, ctx, 'connect'); return oid ? json({ ok: true }) : json({ error: 'not_found' }, 404); }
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
async function connectNote(req, env){
  const u = await sessionUser(req, env); if (!u) return json({ error: 'unauthorized' }, 401);
  const b = await req.json().catch(() => ({}));
  const row = await env.DB.prepare('SELECT data FROM contacts WHERE uid=? AND id=?').bind(u.id, String(b.id || '').slice(0, 60)).first();
  if (!row) return json({ error: 'not_found' }, 404);
  let d = {}; try { d = JSON.parse(row.data); } catch (e) {}
  if (b.mine != null) d.mine = clip(b.mine, 500);
  if (b.done != null) d.done = b.done ? Date.now() : 0;
  await env.DB.prepare('UPDATE contacts SET data=? WHERE uid=? AND id=?').bind(JSON.stringify(d), u.id, String(b.id).slice(0, 60)).run();
  return json({ ok: true });
}
async function connectDel(req, env){
  const u = await sessionUser(req, env); if (!u) return json({ error: 'unauthorized' }, 401);
  const { id = '' } = await req.json().catch(() => ({}));
  await env.DB.prepare('DELETE FROM contacts WHERE uid=? AND id=?').bind(u.id, String(id).slice(0, 60)).run();
  return json({ ok: true });
}
const PV_COL = { pdf: 'pdfs', save: 'saves', click: 'clicks' };
/* «بلّغني لما يتوفر»: نقيس الاهتمام بالمنتجات الجاية، ونحفظ إيميل المسجّل عشان نبلّغه */
async function interest(req, env, ctx, ip){
  if (limited(ip, 'interest', 20)) return json({ error: 'rate_limited' }, 429);
  const { k = '' } = await req.json().catch(() => ({}));
  if (!/^(badge|wallet)$/.test(String(k))) return json({ error: 'bad' }, 400);
  await ensureSchema(env);
  const u = await sessionUser(req, env).catch(() => null);
  if (u) { const r = await env.DB.prepare('INSERT OR IGNORE INTO kv(k,v) VALUES(?,?)').bind('want_' + k + ':' + u.id, u.email).run().catch(() => null); if (!r || !r.meta || !r.meta.changes) return json({ ok: true, again: true }); }
  bump(env, ctx, 'want_' + k);
  return json({ ok: true });
}
async function pvEvent(req, env, ctx, ip){
  const { to = '', e = '', org = '', m = '', k = '' } = await req.json().catch(() => ({}));
  const col = PV_COL[e]; if (!col || limited(ip, 'pv', 300)) return json({ ok: false });
  const kk = /^[a-z0-9]{1,12}$/.test(String(k)) ? String(k) : '';
  await ensureSchema(env);
  if (org && m) return json({ ok: await orgPv(env, ctx, org, m, col) });
  const u = await userByKey(env, to); if (!u) return json({ ok: false });
  const day = new Date().toISOString().slice(0, 10);
  ctx.waitUntil(env.DB.prepare(`INSERT INTO views(uid,day,views,scans,${col}) VALUES(?,?,0,0,1) ON CONFLICT(uid,day) DO UPDATE SET ${col}=COALESCE(${col},0)+1`).bind(u.id, day).run().catch(() => {}));
  if (e === 'click' && kk) pvKv(env, ctx, u.id, 'c:' + kk);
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

async function remindFollowUps(env){
  if (!env.DB || !env.RESEND_API_KEY) return;
  await ensureSchema(env);
  const now = Date.now();
  const r = await env.DB.prepare(`SELECT c.id,c.uid,c.data,u.email,u.name FROM contacts c JOIN users u ON u.id=c.uid LEFT JOIN cvs v ON v.uid=c.uid
    WHERE c.org IS NULL AND c.created BETWEEN ? AND ? AND COALESCE(json_extract(v.data,'$.pg.card.on.fu'),1)!=0 LIMIT 500`).bind(now - 3 * 864e5, now - 2 * 864e5).all().catch(() => ({ results: [] }));
  const byUser = {};
  for (const x of r.results || []) { let d = {}; try { d = JSON.parse(x.data); } catch (e) {} if (d.done) continue; (byUser[x.uid] = byUser[x.uid] || { email: x.email, name: x.name, list: [] }).list.push({ id: x.id, ...d }); }
  const e = s => String(s || '').replace(/[<>&"]/g, '');
  for (const uid of Object.keys(byUser)) {
    const o = byUser[uid], key = 'fu:' + new Date().toISOString().slice(0, 10);
    if (await env.DB.prepare('SELECT 1 FROM rem_sent WHERE uid=? AND doc=? AND stage=0').bind(uid, key).first()) continue;
    const rows = o.list.slice(0, 10).map(c => `<li style="margin:6px 0"><b>${e(c.name)}</b>${c.company ? ' · ' + e(c.company) : ''}${c.ev ? ' <span style="color:#756680">(' + e(c.ev) + ')</span>' : ''}</li>`).join('');
    const html = `<div dir="rtl" style="font-family:Tahoma,Arial,sans-serif;background:#f6f3fb;padding:28px"><div style="max-width:480px;margin:auto;background:#fff;border-radius:16px;padding:28px;border:1px solid #e6def3">
      <div style="font-size:22px;font-weight:700;color:#4B2AAE;margin-bottom:6px">نُبذة</div><p style="color:#2A2038;font-size:15px">أهلًا ${e(o.name)}، قبل يومين شاركك هؤلاء بياناتهم. وقت مناسب تتابع معهم:</p>
      <ul style="color:#2A2038;font-size:14px;padding-inline-start:18px">${rows}</ul>
      <a href="https://nubthah.com/#home/inbox" style="display:inline-block;background:#4B2AAE;color:#fff;text-decoration:none;padding:10px 18px;border-radius:999px;font-size:14px">افتح صندوق التواصل</a>
      <p style="color:#756680;font-size:12px;margin-top:16px">تقدر تقفل هذا التذكير من «شارك بطاقتك» في حسابك.</p></div></div>`;
    const ok = await fetch('https://api.resend.com/emails', { method: 'POST', headers: { authorization: 'Bearer ' + env.RESEND_API_KEY, 'content-type': 'application/json' },
      body: JSON.stringify({ from: env.MAIL_FROM || 'نُبذة <no-reply@nubthah.com>', to: [o.email], subject: o.list.length > 1 ? `تابع مع ${o.list.length} أشخاص قابلتهم` : `تابع مع ${o.list[0].name}`, html }) }).then(x => x.ok).catch(() => false);
    if (ok) await env.DB.prepare('INSERT OR IGNORE INTO rem_sent(uid,doc,stage,sent) VALUES(?,?,0,?)').bind(uid, key, now).run();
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


/* ---------- نُبذة للشركات: مساحة الشركة، الفريق، صفحات الموظفين ---------- */
const ORG_SEAT_PRICE = 25, ORG_TRIAL_DAYS = 14, ORG_MIN_SEATS = 3, ORG_MAX_SEATS = 500;
const ORG_IMG = /^data:image\/(png|jpe?g|webp|svg\+xml);base64,[A-Za-z0-9+/=]+$/;
const HEX = /^#[0-9a-f]{6}$/i;
const now_ = () => Date.now();
function orgBrand(b, old){
  b = b && typeof b === 'object' ? b : {};
  const s = (v, n) => clip(v, n), img = (v, max) => typeof v === 'string' && ORG_IMG.test(v) && v.length <= max ? v : '';
  const url = v => { const t = s(v, 200).replace(/^https?:\/\//i, ''); return /^[\w.-]+\.[a-z]{2,}(\/[^\s"'<>]*)?$/i.test(t) ? t : ''; };
  const sb = b.banner && typeof b.banner === 'object' ? b.banner : {};
  return { logo: img(b.logo, 280000), color: HEX.test(b.color) ? b.color : '#4B2AAE', color2: HEX.test(b.color2) ? b.color2 : '#2E1A75', accent: HEX.test(b.accent) ? b.accent : '#C9F06B',
    tagline: s(b.tagline, 90), about: clip(String(b.about || '').replace(/\r/g, ''), 700).replace(/ {2,}/g, ' '), website: url(b.website), phone: s(b.phone, 30), email: EMAIL_RE.test(s(b.email, 120)) ? s(b.email, 120).toLowerCase() : '',
    address: s(b.address, 160), map: url(b.map), linkedin: url(b.linkedin), x: url(b.x),
    banner: { t: s(sb.t, 90), u: url(sb.u) },
    vbg: 'vbg' in b ? orgVbg(b.vbg) : orgVbg(old && old.vbg) };
}
/* قالب خلفية المقابلات الموحّد للفريق */
function orgVbg(v){
  if (!v || typeof v !== 'object') return null;
  const S_ = (x, re, d) => typeof x === 'string' && re.test(x) ? x : d, sh = v.show && typeof v.show === 'object' ? v.show : {}, show = {};
  for (const k of ['title', 'company', 'city', 'phone', 'email', 'link', 'logo', 'qr', 'qrlogo']) show[k] = sh[k] ? 1 : 0;
  return { on: !!v.on, lock: !!v.lock, sc: S_(v.sc, /^[a-z]{1,10}$/, 'wave'), lib: S_(v.lib, /^[0-9a-f-]{8,40}$/, ''), col: S_(v.col, HEX, ''),
    lay: S_(v.lay, /^(corner|band|panel)$/, 'corner'), side: S_(v.side, /^(r|l)$/, 'r'), extra: clip(v.extra, 60), label: clip(v.label, 40),
    dim: v.dim !== false, blur: !!v.blur, show, photo: typeof v.photo === 'string' && ORG_IMG.test(v.photo) && v.photo.length <= 450000 ? v.photo : '' };
}
function memberData(d){
  d = d && typeof d === 'object' ? d : {};
  const photo = typeof d.photo === 'string' && /^data:image\/(png|jpe?g|webp|svg\+xml);base64,[A-Za-z0-9+/=]+$/.test(d.photo) && d.photo.length <= 200000 ? d.photo : '';
  return { name: clip(d.name, 80), title: clip(d.title, 80), dept: clip(d.dept, 60), phone: clip(d.phone, 30), mobile: clip(d.mobile, 30), linkedin: clip(d.linkedin, 160).replace(/^https?:\/\//i, ''), photo, showCv: !!d.showCv };
}
const orgState = o => { const t = now_(); return o.paid_until > t ? 'active' : o.trial_until > t ? 'trial' : 'expired'; };
const orgLive = o => orgState(o) !== 'expired' || (o.paid_until || o.trial_until || 0) > now_() - 7 * 864e5; // أسبوع سماح بعد الانتهاء
function orgPub(o, extra = {}){
  let brand = {}; try { brand = orgBrand(JSON.parse(o.brand || '{}')); } catch (e) { brand = orgBrand({}); }
  return { id: o.id, slug: o.slug, name: o.name, brand, seats: o.seats, state: orgState(o), trial_until: o.trial_until || null, paid_until: o.paid_until || null,
    sub: o.sub_id ? (o.sub_status || 'active') : null, demo: String(o.id).startsWith('o_demo_'), code: o.code, domain: o.domain || '', auto_join: !!o.auto_join, price: ORG_SEAT_PRICE, min_seats: ORG_MIN_SEATS, ...extra };
}
const mKey = s => String(s || '').toLowerCase().replace(/@.*$/, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 24) || 'm';
async function freeMKey(env, org, base){
  base = /^[a-z]/.test(base) ? base : 'm-' + base;
  for (let i = 0; i < 50; i++) { const k = i ? base + '-' + (i + 1) : base;
    if (!(await env.DB.prepare('SELECT 1 FROM org_members WHERE org=? AND mkey=?').bind(org, k).first())) return k; }
  return base + '-' + Math.random().toString(36).slice(2, 6);
}
async function slugFree(env, s, exceptOrg){
  if (!/^[a-z][a-z0-9-]{2,29}$/.test(s) || RESERVED.has(s)) return false;
  if (await env.DB.prepare('SELECT 1 FROM users WHERE username=?').bind(s).first()) return false;
  const o = await env.DB.prepare('SELECT id FROM orgs WHERE slug=?').bind(s).first();
  return !o || o.id === exceptOrg;
}
// عضويتي: أي شركة أنا فيها وبأي دور
async function myOrg(env, u){
  const m = await env.DB.prepare("SELECT * FROM org_members WHERE (uid=? OR email=?) AND status IN ('active','pending','invited') ORDER BY CASE role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 ELSE 2 END LIMIT 1").bind(u.id, u.email).first();
  if (!m) return null;
  // دعوة بنفس الإيميل: تنربط تلقائيًا أول ما يسجّل
  if (m.status === 'invited' && m.email === u.email) { await env.DB.prepare("UPDATE org_members SET uid=?, status='active', joined=? WHERE org=? AND mkey=?").bind(u.id, now_(), m.org, m.mkey).run(); m.uid = u.id; m.status = 'active'; }
  else if (!m.uid && m.email === u.email) { await env.DB.prepare('UPDATE org_members SET uid=? WHERE org=? AND mkey=?').bind(u.id, m.org, m.mkey).run(); m.uid = u.id; }
  const o = await env.DB.prepare('SELECT * FROM orgs WHERE id=?').bind(m.org).first();
  return o ? { o, m } : null;
}
const isOrgAdmin = x => x && x.m.status === 'active' && (x.m.role === 'owner' || x.m.role === 'admin');
const seatsUsed = async (env, org) => ((await env.DB.prepare("SELECT COUNT(*) n FROM org_members WHERE org=? AND status IN ('active','invited')").bind(org).first()) || {}).n || 0;
function memberOut(m, st){
  let d = {}; try { d = JSON.parse(m.data || '{}'); } catch (e) {}
  return { key: m.mkey, email: m.email, role: m.role, status: m.status, linked: !!m.uid, created: m.created, joined: m.joined || null, ...memberData(d), stats: st || null };
}
async function orgGet(req, env){
  const u = await sessionUser(req, env); if (!u) return json({ error: 'unauthorized' }, 401);
  await ensureSchema(env);
  const x = await myOrg(env, u); if (!x) return json({ org: null });
  const me = memberOut(x.m);
  if (!isOrgAdmin(x)) return json({ org: orgPub(x.o, { code: undefined, domain: undefined }), me, admin: false, link: 'https://nubthah.com/' + x.o.slug + '/' + x.m.mkey });
  const since = new Date(now_() - 29 * 864e5).toISOString().slice(0, 10);
  const [ms, vs, cs] = await env.DB.batch([
    env.DB.prepare("SELECT * FROM org_members WHERE org=? AND status!='removed' ORDER BY CASE role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 ELSE 2 END, created").bind(x.o.id),
    env.DB.prepare("SELECT uid, SUM(views) v, SUM(scans) s, SUM(saves) sv, SUM(clicks) c FROM views WHERE uid LIKE ? AND day>=? GROUP BY uid").bind('m:' + x.o.id + ':%', since),
    env.DB.prepare('SELECT mkey, COUNT(*) n FROM contacts WHERE org=? GROUP BY mkey').bind(x.o.id)]);
  const V = Object.fromEntries((vs.results || []).map(r => [r.uid.split(':').pop(), r])), C = Object.fromEntries((cs.results || []).map(r => [r.mkey, r.n]));
  const members = (ms.results || []).map(m => memberOut(m, { views: (V[m.mkey] || {}).v || 0, scans: (V[m.mkey] || {}).s || 0, saves: (V[m.mkey] || {}).sv || 0, clicks: (V[m.mkey] || {}).c || 0, contacts: C[m.mkey] || 0 }));
  return json({ org: orgPub(x.o, { used: members.filter(m => m.status === 'active' || m.status === 'invited').length }), me, admin: true, members, link: 'https://nubthah.com/' + x.o.slug + '/' + x.m.mkey });
}
async function orgCreate(req, env){
  const u = await sessionUser(req, env); if (!u) return json({ error: 'unauthorized' }, 401);
  await ensureSchema(env);
  if (await myOrg(env, u)) return json({ error: 'already' }, 409);
  const b = await req.json().catch(() => ({}));
  const name = clip(b.name, 80), slug = String(b.slug || '').trim().toLowerCase();
  if (!name) return json({ error: 'name' }, 400);
  if (!(await slugFree(env, slug))) return json({ error: 'slug' }, 409);
  const id = 'o_' + b64u(crypto.getRandomValues(new Uint8Array(9))), code = b64u(crypto.getRandomValues(new Uint8Array(6))).replace(/[^A-Za-z0-9]/g, 'x');
  const dom = String(u.email.split('@')[1] || '').toLowerCase(), freeMail = /^(gmail|googlemail|hotmail|outlook|live|yahoo|icloud|me|proton(mail)?|msn|aol)\./.test(dom);
  const t = now_(), mk = await freeMKey(env, id, mKey(u.username || u.email));
  await env.DB.batch([
    env.DB.prepare('INSERT INTO orgs(id,slug,name,owner,brand,seats,trial_until,code,domain,auto_join,created) VALUES(?,?,?,?,?,?,?,?,?,0,?)').bind(id, slug, name, u.id, JSON.stringify(orgBrand(b.brand || {})), 5, t + ORG_TRIAL_DAYS * 864e5, code, freeMail ? '' : dom, t),
    env.DB.prepare("INSERT INTO org_members(org,mkey,uid,email,role,status,data,created,joined) VALUES(?,?,?,?,'owner','active',?,?,?)").bind(id, mk, u.id, u.email, JSON.stringify(memberData({ name: u.name })), t, t)]);
  return await orgGet(req, env);
}
async function orgUpdate(req, env){
  const u = await sessionUser(req, env); if (!u) return json({ error: 'unauthorized' }, 401);
  await ensureSchema(env);
  const x = await myOrg(env, u); if (!isOrgAdmin(x)) return json({ error: 'forbidden' }, 403);
  const t = await req.text(); if (t.length > 1200000) return json({ error: 'too_large' }, 413);
  let b; try { b = JSON.parse(t); } catch (e) { return json({ error: 'bad_json' }, 400); }
  const name = b.name != null ? clip(b.name, 80) : x.o.name;
  let slug = x.o.slug;
  if (b.slug != null && String(b.slug).toLowerCase() !== x.o.slug) { slug = String(b.slug).trim().toLowerCase(); if (!(await slugFree(env, slug, x.o.id))) return json({ error: 'slug' }, 409); }
  const brand = b.brand ? JSON.stringify(orgBrand(b.brand, (() => { try { return JSON.parse(x.o.brand || '{}'); } catch (e) { return {}; } })())) : x.o.brand;
  const dom = b.domain != null ? (String(b.domain).trim().toLowerCase().replace(/^@/, '').match(/^[a-z0-9.-]+\.[a-z]{2,}$/) || [''])[0] : x.o.domain;
  const aj = b.auto_join != null ? (b.auto_join ? 1 : 0) : x.o.auto_join;
  await env.DB.prepare('UPDATE orgs SET name=?, slug=?, brand=?, domain=?, auto_join=? WHERE id=?').bind(name || x.o.name, slug, brand, dom || '', aj, x.o.id).run();
  return await orgGet(req, env);
}
function inviteMail(org, inviter, link, name){
  const e = s => String(s || '').replace(/[<>&"]/g, '');
  return `<div dir="rtl" style="font-family:Tahoma,Arial,sans-serif;background:#f6f3fb;padding:28px"><div style="max-width:480px;margin:auto;background:#fff;border-radius:16px;padding:28px;border:1px solid #e6def3">
    <div style="font-size:22px;font-weight:700;color:#4B2AAE;margin-bottom:6px">نُبذة</div>
    <p style="color:#2A2038;font-size:15px">أهلًا${name ? ' ' + e(name) : ''}، ${e(inviter)} أضافك لفريق <b>${e(org)}</b> في نُبذة.</p>
    <p style="color:#2A2038;font-size:14px">سجّل دخولك بنفس هذا الإيميل، وتطلع لك بطاقة أعمال وصفحة بهوية الشركة، وتقدر تعدّل اسمك ومسماك ورقمك.</p>
    <a href="${e(link)}" style="display:inline-block;background:#4B2AAE;color:#fff;text-decoration:none;padding:10px 18px;border-radius:999px;font-size:14px">انضم للفريق</a>
    <p style="color:#756680;font-size:12px;margin-top:16px">إذا ما تعرف الجهة، تجاهل الرسالة.</p></div></div>`;
}
async function orgInvite(req, env, ctx){
  const u = await sessionUser(req, env); if (!u) return json({ error: 'unauthorized' }, 401);
  await ensureSchema(env);
  const x = await myOrg(env, u); if (!isOrgAdmin(x)) return json({ error: 'forbidden' }, 403);
  if (orgState(x.o) === 'expired') return json({ error: 'expired' }, 402);
  const b = await req.json().catch(() => ({}));
  const list = (Array.isArray(b.people) ? b.people : []).slice(0, 200).map(p => ({ email: clip(p && p.email, 120).toLowerCase(), d: memberData(p) })).filter(p => EMAIL_RE.test(p.email));
  if (!list.length) return json({ error: 'empty' }, 400);
  let used = await seatsUsed(env, x.o.id); const added = [], skipped = [];
  for (const p of list) {
    const ex = await env.DB.prepare('SELECT mkey,status FROM org_members WHERE org=? AND email=?').bind(x.o.id, p.email).first();
    if (ex && ex.status !== 'removed') { skipped.push({ email: p.email, why: 'exists' }); continue; }
    if (used >= x.o.seats) { skipped.push({ email: p.email, why: 'seats' }); continue; }
    // الموظف عنده حساب في شركة ثانية؟
    const other = await env.DB.prepare("SELECT 1 FROM org_members WHERE email=? AND org!=? AND status IN ('active','invited','pending')").bind(p.email, x.o.id).first();
    if (other) { skipped.push({ email: p.email, why: 'other_org' }); continue; }
    const acc = await env.DB.prepare('SELECT id,name FROM users WHERE email=?').bind(p.email).first();
    if (!p.d.name && acc) p.d.name = clip(acc.name, 80);
    const t = now_();
    if (ex) await env.DB.prepare("UPDATE org_members SET uid=NULL, role='member', status='invited', data=?, created=?, joined=NULL WHERE org=? AND mkey=?").bind(JSON.stringify(p.d), t, x.o.id, ex.mkey).run();
    else await env.DB.prepare("INSERT INTO org_members(org,mkey,uid,email,role,status,data,created) VALUES(?,?,NULL,?,'member','invited',?,?)").bind(x.o.id, await freeMKey(env, x.o.id, mKey(p.email)), p.email, JSON.stringify(p.d), t).run();
    used++; added.push(p.email);
    if (env.RESEND_API_KEY && b.send !== false && !/\.example$/i.test(p.email)) ctx.waitUntil(fetch('https://api.resend.com/emails', { method: 'POST', headers: { authorization: 'Bearer ' + env.RESEND_API_KEY, 'content-type': 'application/json' },
      body: JSON.stringify({ from: env.MAIL_FROM || 'نُبذة <no-reply@nubthah.com>', to: [p.email], subject: `انضم لفريق ${x.o.name} في نُبذة`, html: inviteMail(x.o.name, u.name || x.o.name, 'https://nubthah.com/join/' + x.o.code, p.d.name),
        text: `${u.name || x.o.name} أضافك لفريق ${x.o.name} في نُبذة. انضم من هنا: https://nubthah.com/join/${x.o.code}` }) }).catch(() => {}));
  }
  const r = await orgGet(req, env); const d = await r.json();
  return json({ ...d, added, skipped });
}
async function orgMember(req, env){
  const u = await sessionUser(req, env); if (!u) return json({ error: 'unauthorized' }, 401);
  await ensureSchema(env);
  const x = await myOrg(env, u); if (!x || x.m.status !== 'active') return json({ error: 'forbidden' }, 403);
  const b = await req.json().catch(() => ({}));
  const key = String(b.key || x.m.mkey);
  const self = key === x.m.mkey, admin = isOrgAdmin(x);
  if (!self && !admin) return json({ error: 'forbidden' }, 403);
  const m = await env.DB.prepare("SELECT * FROM org_members WHERE org=? AND mkey=? AND status!='removed'").bind(x.o.id, key).first(); if (!m) return json({ error: 'not_found' }, 404);
  let d = {}; try { d = JSON.parse(m.data || '{}'); } catch (e) {}
  const nd = memberData({ ...d, ...(b.data || {}) });
  let role = m.role, status = m.status;
  if (admin && !self && b.role && /^(admin|member)$/.test(b.role) && m.role !== 'owner') role = b.role;
  if (admin && b.approve && m.status === 'pending') { if ((await seatsUsed(env, x.o.id)) >= x.o.seats) return json({ error: 'seats' }, 402); status = 'active'; }
  await env.DB.prepare('UPDATE org_members SET data=?, role=?, status=?, joined=COALESCE(joined, CASE WHEN ?=\'active\' THEN ? END) WHERE org=? AND mkey=?').bind(JSON.stringify(nd), role, status, status, now_(), x.o.id, key).run();
  return await orgGet(req, env);
}
async function orgRemove(req, env){
  const u = await sessionUser(req, env); if (!u) return json({ error: 'unauthorized' }, 401);
  await ensureSchema(env);
  const x = await myOrg(env, u); if (!x) return json({ error: 'forbidden' }, 403);
  const b = await req.json().catch(() => ({}));
  const key = String(b.key || '');
  const leaving = !key || key === x.m.mkey;
  if (leaving) { if (x.m.role === 'owner') return json({ error: 'owner' }, 400); }
  else if (!isOrgAdmin(x)) return json({ error: 'forbidden' }, 403);
  const k = leaving ? x.m.mkey : key;
  const m = await env.DB.prepare('SELECT role FROM org_members WHERE org=? AND mkey=?').bind(x.o.id, k).first();
  if (!m || m.role === 'owner') return json({ error: 'owner' }, 400);
  // ما نحذف السجل: الرابط يتحوّل لصفحة الشركة، وجهات التواصل تبقى للشركة
  await env.DB.prepare("UPDATE org_members SET status='removed', uid=NULL WHERE org=? AND mkey=?").bind(x.o.id, k).run();
  return leaving ? json({ ok: true, org: null }) : await orgGet(req, env);
}
async function orgJoin(req, env){
  const u = await sessionUser(req, env); if (!u) return json({ error: 'unauthorized' }, 401);
  await ensureSchema(env);
  const b = await req.json().catch(() => ({}));
  const o = await env.DB.prepare('SELECT * FROM orgs WHERE code=?').bind(String(b.code || '').slice(0, 20)).first(); if (!o) return json({ error: 'not_found' }, 404);
  const cur = await myOrg(env, u);
  if (cur && cur.o.id !== o.id) return json({ error: 'other_org', org: cur.o.name }, 409);
  if (cur && cur.o.id === o.id) return json({ ok: true, status: cur.m.status, org: { name: o.name, slug: o.slug } });
  if (orgState(o) === 'expired') return json({ error: 'expired' }, 402);
  const dom = String(u.email.split('@')[1] || '').toLowerCase(), auto = o.auto_join && o.domain && dom === o.domain;
  const used = await seatsUsed(env, o.id);
  const status = auto && used < o.seats ? 'active' : 'pending';
  const ex = await env.DB.prepare('SELECT mkey FROM org_members WHERE org=? AND email=?').bind(o.id, u.email).first();
  const d = JSON.stringify(memberData({ name: u.name })), t = now_();
  if (ex) await env.DB.prepare("UPDATE org_members SET uid=?, role='member', status=?, data=?, created=?, joined=? WHERE org=? AND mkey=?").bind(u.id, status, d, t, status === 'active' ? t : null, o.id, ex.mkey).run();
  else await env.DB.prepare("INSERT INTO org_members(org,mkey,uid,email,role,status,data,created,joined) VALUES(?,?,?,?,'member',?,?,?,?)").bind(o.id, await freeMKey(env, o.id, mKey(u.username || u.email)), u.id, u.email, status, d, t, status === 'active' ? t : null).run();
  return json({ ok: true, status, org: { name: o.name, slug: o.slug } });
}
async function orgJoinInfo(req, env){
  await ensureSchema(env);
  const o = await env.DB.prepare('SELECT * FROM orgs WHERE code=?').bind(String(new URL(req.url).searchParams.get('c') || '').slice(0, 20)).first();
  if (!o) return json({ error: 'not_found' }, 404);
  const p = orgPub(o); return json({ name: p.name, slug: p.slug, logo: p.brand.logo, color: p.brand.color, domain: o.auto_join ? o.domain : '' });
}
async function orgContacts(req, env){
  const u = await sessionUser(req, env); if (!u) return json({ error: 'unauthorized' }, 401);
  await ensureSchema(env);
  const x = await myOrg(env, u); if (!isOrgAdmin(x)) return json({ error: 'forbidden' }, 403);
  const r = await env.DB.prepare('SELECT id,mkey,data,created FROM contacts WHERE org=? ORDER BY created DESC LIMIT 500').bind(x.o.id).all();
  return json({ items: (r.results || []).map(c => { let d = {}; try { d = JSON.parse(c.data); } catch (e) {} return { id: c.id, key: c.mkey, ...d, created: c.created }; }) });
}
// واجهة الموقع لصفحات الشركات: أثناء المعاينة نستخدم /v2 (فيها ميزة الشركات)، وبعد اعتمادها تصير الرئيسية
async function appShell(req, env){
  try { const r = await env.ASSETS.fetch(new Request(new URL('/v2', req.url))); if (r.ok) { const t = await r.text(); if (t.includes('NB_ORG')) return t; } } catch (e) {}
  return (await env.ASSETS.fetch(new Request(new URL('/', req.url)))).text();
}
/* صفحات الشركة العامة: nubthah.com/slug و nubthah.com/slug/موظف */
async function orgPage(req, env, ctx, slug, key){
  const o = await env.DB.prepare('SELECT * FROM orgs WHERE slug=?').bind(slug.toLowerCase()).first();
  if (!o) return null;
  const op = orgPub(o), live = orgLive(o);
  const pubOrg = { slug: op.slug, name: op.name, brand: op.brand, live, demo: op.demo, link: 'https://nubthah.com/' + op.slug };
  let payload;
  if (key) {
    const m = await env.DB.prepare('SELECT * FROM org_members WHERE org=? AND mkey=?').bind(o.id, key.toLowerCase()).first();
    if (!m || m.status === 'removed' || m.status === 'pending' || !live) return Response.redirect('https://nubthah.com/' + o.slug, 302);
    const mm = memberOut(m); let cv = null, email = m.email;
    if (m.uid) {
      const acc = await env.DB.prepare('SELECT email FROM users WHERE id=?').bind(m.uid).first(); if (acc) email = acc.email;
      if (mm.showCv) { const c = await env.DB.prepare('SELECT data,docs FROM cvs WHERE uid=?').bind(m.uid).first(); if (c && c.data) { try { cv = cleanPubData(JSON.parse(c.data), []).data; } catch (e) {} } }
      if (!mm.photo) { const c = cv || await env.DB.prepare('SELECT data FROM cvs WHERE uid=?').bind(m.uid).first().then(r => { try { return r && JSON.parse(r.data); } catch (e) { return null; } }); const ph = c && c.p && c.p.photo; if (typeof ph === 'string' && /^data:image\/(png|jpe?g|webp);base64,/.test(ph) && ph.length < 300000) mm.photo = ph; }
    }
    payload = { org: pubOrg, member: { key: mm.key, name: mm.name, title: mm.title, dept: mm.dept, phone: mm.phone, mobile: mm.mobile, email, linkedin: mm.linkedin, photo: mm.photo }, cv, link: pubOrg.link + '/' + mm.key };
    countView(env, 'm:' + o.id + ':' + m.mkey, new URL(req.url).searchParams.get('s') === 'qr', ctx);
  } else {
    const r = live ? await env.DB.prepare("SELECT mkey,data FROM org_members WHERE org=? AND status='active'" + (op.demo ? ' AND uid IS NULL' : '') + " ORDER BY CASE role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 ELSE 2 END, created LIMIT 300").bind(o.id).all() : { results: [] };
    payload = { org: pubOrg, team: (r.results || []).map(m => { const d = memberOut(m); return { key: d.key, name: d.name, title: d.title, dept: d.dept, photo: d.photo }; }).filter(m => m.name), link: pubOrg.link };
    countView(env, 'o:' + o.id, new URL(req.url).searchParams.get('s') === 'qr', ctx);
  }
  let html = await appShell(req, env);
  const inj = '<script>window.NB_ORG=' + JSON.stringify(payload).replace(/</g, '\\u003c') + ';</script>';
  html = html.replace('<script>window.NUBTHAH_API', inj + '<script>window.NUBTHAH_API');
  if (op.demo && !html.includes('noindex')) html = html.replace('<head>', '<head><meta name="robots" content="noindex,nofollow">');
  return new Response(html, { status: 200, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } });
}
async function orgPv(env, ctx, org, key, col){
  const o = await env.DB.prepare('SELECT id FROM orgs WHERE slug=?').bind(String(org).toLowerCase()).first(); if (!o) return false;
  const m = await env.DB.prepare("SELECT mkey FROM org_members WHERE org=? AND mkey=? AND status='active'").bind(o.id, String(key).toLowerCase()).first(); if (!m) return false;
  const day = new Date().toISOString().slice(0, 10);
  ctx.waitUntil(env.DB.prepare(`INSERT INTO views(uid,day,views,scans,${col}) VALUES(?,?,0,0,1) ON CONFLICT(uid,day) DO UPDATE SET ${col}=COALESCE(${col},0)+1`).bind('m:' + o.id + ':' + m.mkey, day).run().catch(() => {}));
  return true;
}
// «شارك بياناتك معي» من صفحة موظف: توصل للموظف، وتنحفظ للشركة
async function orgConnect(env, ctx, c, org, key){
  const o = await env.DB.prepare('SELECT id,name FROM orgs WHERE slug=?').bind(String(org).toLowerCase()).first(); if (!o) return null;
  const m = await env.DB.prepare("SELECT * FROM org_members WHERE org=? AND mkey=? AND status='active'").bind(o.id, String(key).toLowerCase()).first(); if (!m) return null;
  const id = crypto.randomUUID();
  await env.DB.prepare('INSERT INTO contacts(id,uid,data,created,seen,org,mkey) VALUES(?,?,?,?,0,?,?)').bind(id, m.uid || ('m:' + o.id + ':' + m.mkey), JSON.stringify(c), now_(), o.id, m.mkey).run();
  let to = m.email, name = ''; try { name = JSON.parse(m.data || '{}').name || ''; } catch (e) {}
  if (m.uid) { const a = await env.DB.prepare('SELECT email FROM users WHERE id=?').bind(m.uid).first(); if (a) to = a.email; }
  if (env.RESEND_API_KEY && to && !/\.example$/i.test(to)) ctx.waitUntil(fetch('https://api.resend.com/emails', { method: 'POST', headers: { authorization: 'Bearer ' + env.RESEND_API_KEY, 'content-type': 'application/json' },
    body: JSON.stringify({ from: env.MAIL_FROM || 'نُبذة <no-reply@nubthah.com>', to: [to], subject: `${c.name} شاركك بياناته عبر نُبذة`, html: connectMail(name, c, 'nubthah.com/' + org + '/' + m.mkey), text: `${c.name} شاركك بياناته عبر صفحتك في نُبذة.` }) }).catch(() => {}));
  return id;
}
/* اشتراك الشركة: StreamPay برابط دفع (عدد المقاعد × سعر المقعد) */
async function orgProduct(env){
  if (env.STREAM_PRODUCT_TEAM) return env.STREAM_PRODUCT_TEAM;
  const ck = 'stream_team:' + ORG_SEAT_PRICE + ':' + (await sha(env.STREAM_API_KEY)).slice(0, 10);
  const c = await kvGet(env, ck); if (c) return c;
  const r = await stream(env, '/api/v2/products?page=1&limit=100&active=true'); if (!r.ok) return null;
  const price = p => numOf(p.price) ?? numOf(p.amount) ?? numOf(p.unit_amount) ?? numOf((p.prices || [])[0]);
  const hit = listOf(r.j).find(p => p && p.id && /شركات|فريق|team|business/i.test(p.name || '') && price(p) === ORG_SEAT_PRICE);
  if (!hit) return null;
  await kvPut(env, ck, hit.id); return hit.id;
}
async function orgPay(req, env){
  const u = await sessionUser(req, env); if (!u) return json({ error: 'login' }, 401);
  await ensureSchema(env);
  const x = await myOrg(env, u); if (!isOrgAdmin(x)) return json({ error: 'forbidden' }, 403);
  const b = await req.json().catch(() => ({}));
  const used = await seatsUsed(env, x.o.id);
  const seats = Math.min(ORG_MAX_SEATS, Math.max(ORG_MIN_SEATS, used, parseInt(b.seats, 10) || 0));
  if (!env.STREAM_API_KEY) return json({ error: 'manual', seats }, 503);
  let pid = null; try { pid = await orgProduct(env); } catch (e) {}
  if (!pid) return json({ error: 'manual', seats }, 503);
  const id = b64u(crypto.getRandomValues(new Uint8Array(9))).replace(/[^A-Za-z0-9]/g, 'x');
  let oc = null; try { oc = await consumerFor(env, u); } catch (e) {}
  const mk = oc => stream(env, '/api/v2/payment_links', { method: 'POST', body: JSON.stringify({
    name: 'نُبذة للشركات', description: `اشتراك ${x.o.name} الشهري: ${seats} موظف`, items: [{ product_id: pid, quantity: seats }], currency: 'SAR', max_number_of_payments: 1,
    ...(oc ? { organization_consumer_id: oc } : { contact_information_type: 'EMAIL' }),
    success_redirect_url: 'https://nubthah.com/?paid=' + id + '#home/team', failure_redirect_url: 'https://nubthah.com/?paid=' + id + '&f=1#home/team',
    custom_metadata: { order: id, uid: u.id, org: x.o.id } }) });
  let r = await mk(oc); if (oc && !(r.ok && r.d && r.d.url)) r = await mk(null);
  if (!r.ok || !r.d || !r.d.url || !r.d.id) { console.error('org pay link', r.status, (r.t || '').slice(0, 300)); return json({ error: 'ما قدرنا نفتح الدفع، جرّب بعد شوي' }, 502); }
  await env.DB.prepare("INSERT INTO orders(id,uid,link,status,created,org,seats) VALUES(?,?,?,'pending',?,?,?)").bind(id, u.id, r.d.id, now_(), x.o.id, seats).run();
  return json({ url: r.d.url, order: id });
}
async function grantOrg(env, orgId, seats, payId, subId){
  if (payId) { const seen = await kvGet(env, 'pay:' + payId); if (seen) return false; }
  const o = await env.DB.prepare('SELECT paid_until,seats FROM orgs WHERE id=?').bind(orgId).first(); if (!o) return false;
  const until = Math.max(o.paid_until || 0, now_()) + PERIOD;
  await env.DB.prepare('UPDATE orgs SET paid_until=?, seats=?, sub_id=COALESCE(?, sub_id), sub_status=\'active\' WHERE id=?').bind(until, Math.max(seats || 0, ORG_MIN_SEATS), subId || null, orgId).run();
  if (payId) await kvPut(env, 'pay:' + payId, 'org:' + orgId);
  return true;
}

/* ---------- شركات تجريبية: أسماء وأشخاص افتراضيين، عشان نشوف الشكل ---------- */
function demoAv(kind, bg, skin){
  let c = `<svg viewBox="0 0 64 64" xmlns="http://www.w3.org/2000/svg"><defs><clipPath id="c"><circle cx="32" cy="32" r="32"/></clipPath></defs><g clip-path="url(#c)"><rect width="64" height="64" fill="${bg}"/>`;
  if (kind !== 'suit') {
    const cloth = kind === 'shm' ? '#C8323C' : '#F4F2EE';
    const pat = kind === 'shm' ? '<path d="M10 40L32 8 54 40M14 48L32 20 50 48" fill="none" stroke="#fff" stroke-width="1" stroke-dasharray="1.6 2.4" opacity=".55"/>' : '';
    c += `<path d="M6 64c1-12 11-18 26-18s25 6 26 18z" fill="#FBFAF7"/><path d="M28 46l4 7 4-7z" fill="#E7E3DA"/><path d="M14 24c0-12 7-20 18-20s18 8 18 20l4 26c-6 4-11 5-15 5l-3-22H25l-3 22c-4 0-9-1-15-5z" fill="${cloth}"/>${pat}<rect x="27" y="36" width="10" height="9" fill="${skin}"/><ellipse cx="32" cy="30" rx="11" ry="12.5" fill="${skin}"/><path d="M22 30c1 9 5 13 10 13s9-4 10-13c-2 3-4 4-6 4h-8c-2 0-4-1-6-4z" fill="#2A211C"/><path d="M28 34.5c2-1 6-1 8 0" stroke="#2A211C" stroke-width="2.2" fill="none" stroke-linecap="round"/><circle cx="28" cy="27" r="1.3" fill="#2A211C"/><circle cx="36" cy="27" r="1.3" fill="#2A211C"/><path d="M25.5 24.2l4.4-.6M38.5 24.2l-4.4-.6" stroke="#2A211C" stroke-width="1.3" stroke-linecap="round"/><path d="M20 21c1-7 6-11 12-11s11 4 12 11c-3-1.6-7-2.4-12-2.4s-9 .8-12 2.4z" fill="${cloth}"/><path d="M19.5 15.5c3-2.4 7.5-3.4 12.5-3.4s9.5 1 12.5 3.4" stroke="#1B1530" stroke-width="2.6" fill="none"/><path d="M20 12.6c3-2.4 7.5-3.4 12-3.4s9 1 12 3.4" stroke="#1B1530" stroke-width="2.2" fill="none"/>`;
  } else {
    c += `<path d="M6 64c1-12 11-18 26-18s25 6 26 18z" fill="#2C3550"/><path d="M25 46l7 12 7-12z" fill="#F4F2EE"/><path d="M31 49h2l1 9h-4z" fill="#4B2AAE"/><rect x="27" y="35" width="10" height="11" fill="${skin}"/><ellipse cx="32" cy="28" rx="10" ry="12" fill="${skin}"/><path d="M22 24c0-8 5-12 10-12s10 4 10 12c-2-3-5-5-10-5s-8 2-10 5z" fill="#231A15"/><path d="M24 31c1 6 4 9 8 9s7-3 8-9c-2 2-4 3-8 3s-6-1-8-3z" fill="#231A15" opacity=".85"/><circle cx="28" cy="27" r="1.3" fill="#231A15"/><circle cx="36" cy="27" r="1.3" fill="#231A15"/><path d="M25.5 24.2l4.4-.6M38.5 24.2l-4.4-.6" stroke="#231A15" stroke-width="1.3" stroke-linecap="round"/>`;
  }
  return 'data:image/svg+xml;base64,' + btoa(c + '</g></svg>');
}
const demoLogo = svg => 'data:image/svg+xml;base64,' + btoa(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">${svg}</svg>`);
const DEMO_ORGS = [
  { slug: 'rawasi', name: 'رواسي للمقاولات', domain: 'rawasi.example',
    brand: { color: '#0F5B4E', color2: '#083B33', accent: '#F2C14E', tagline: 'نبني المستقبل منذ ٢٠٠٥', about: 'شركة مقاولات عامة تنفّذ مشاريع سكنية وتجارية وبنية تحتية في مناطق المملكة.', website: 'rawasi.example', phone: '011 000 0000', email: 'info@rawasi.example', address: 'الرياض، حي الملقا', banner: { t: 'زورونا في معرض البناء ٢٠٢٧', u: 'rawasi.example' },
      logo: demoLogo('<rect x="6" y="6" width="88" height="88" rx="22" fill="#F2C14E"/><path d="M18 72L40 34l12 18 8-12 22 32z" fill="#083B33"/><circle cx="68" cy="30" r="7" fill="#083B33"/>') },
    team: [['عبدالرحمن السبيعي', 'الرئيس التنفيذي', 'الإدارة', 'shm', '#E9F4EF', '#D9A47A'], ['تركي المطيري', 'مهندس مشاريع', 'المشاريع', 'ghu', '#E9F4EF', '#C68E62'], ['فهد القحطاني', 'مدير المبيعات', 'المبيعات', 'shm', '#FFF3D6', '#C68E62'], ['ماجد العنزي', 'خدمة العملاء', 'العملاء', 'suit', '#E9F4EF', '#E0B48C'], ['سعد الدوسري', 'مهندس موقع', 'المشاريع', 'ghu', '#FFF3D6', '#D9A47A'], ['نايف الشمري', 'مسؤول المشتريات', 'المشتريات', 'shm', '#E9F4EF', '#C68E62']] },
  { slug: 'nakhla', name: 'نخلة للحلول التقنية', domain: 'nakhla.example',
    brand: { color: '#4B2AAE', color2: '#2E1A75', accent: '#C9F06B', tagline: 'برمجيات تُصنع هنا', about: 'نبني تطبيقات ومنصات رقمية للشركات والجهات، من الفكرة إلى الإطلاق.', website: 'nakhla.example', phone: '012 000 0000', email: 'hello@nakhla.example', address: 'جدة، حي الشاطئ', banner: { t: 'نوظّف مطورين، قدّم الحين', u: 'nakhla.example/jobs' },
      logo: demoLogo('<rect x="6" y="6" width="88" height="88" rx="22" fill="#C9F06B"/><path d="M50 84V46" stroke="#2E1A75" stroke-width="8" stroke-linecap="round"/><path d="M50 46c-6-14-20-18-30-14 12 0 22 6 30 14zM50 46c6-14 20-18 30-14-12 0-22 6-30 14zM50 46c-12-6-26-2-32 8 10-6 22-8 32-8zM50 46c12-6 26-2 32 8-10-6-22-8-32-8z" fill="#2E1A75"/>') },
    team: [['خالد العتيبي', 'المؤسس والرئيس التنفيذي', '', 'shm', '#EEE8FB', '#D9A47A'], ['عمر الزهراني', 'مطوّر برمجيات أول', 'الهندسة', 'suit', '#EEE8FB', '#E0B48C'], ['يوسف الغامدي', 'مصمم منتجات', 'التصميم', 'ghu', '#F1F9DE', '#C68E62'], ['بندر الحربي', 'مدير المنتجات', 'المنتجات', 'shm', '#EEE8FB', '#C68E62'], ['سلمان العمري', 'مهندس بيانات', 'الهندسة', 'suit', '#F1F9DE', '#D9A47A']] },
  { slug: 'masar', name: 'مسار للاستشارات المالية', domain: 'masar.example',
    brand: { color: '#1E2A44', color2: '#0E1626', accent: '#E8774A', tagline: 'قرارات مالية أوضح', about: 'مكتب استشارات مالية وضريبية يخدم المنشآت الصغيرة والمتوسطة.', website: 'masar.example', phone: '013 000 0000', email: 'contact@masar.example', address: 'الخبر، حي العليا', banner: { t: 'احجز استشارة مجانية', u: 'masar.example/book' },
      logo: demoLogo('<rect x="6" y="6" width="88" height="88" rx="22" fill="#E8774A"/><path d="M22 74c14-4 18-22 28-30s18-8 28-20" stroke="#0E1626" stroke-width="9" fill="none" stroke-linecap="round"/><path d="M64 22h16v16" stroke="#0E1626" stroke-width="9" fill="none" stroke-linecap="round" stroke-linejoin="round"/>') },
    team: [['عبدالله المالكي', 'مستشار مالي أول', 'الاستشارات', 'shm', '#EDEFF4', '#C68E62'], ['فيصل الشهري', 'مدير علاقات العملاء', 'العملاء', 'ghu', '#FCE9E1', '#D9A47A'], ['راكان البقمي', 'محلل مالي', 'التحليل', 'suit', '#EDEFF4', '#E0B48C'], ['حمد السهلي', 'مستشار ضريبي', 'الضرائب', 'shm', '#FCE9E1', '#D9A47A'], ['زياد الرشيدي', 'محاسب', 'المحاسبة', 'ghu', '#EDEFF4', '#C68E62']] }
];
const DEMO_KEYS = ['abdulrahman', 'turki', 'fahad', 'majed', 'saad', 'naif', 'khalid', 'omar', 'yousef', 'bandar', 'salman', 'abdullah', 'faisal', 'rakan', 'hamad', 'ziyad'];
const DEMO_VISITORS = [['سلطان الحربي', 'مدير مشتريات', 'شركة الأفق'], ['ناصر القرني', 'مهندس معماري', ''], ['إبراهيم الجهني', 'رائد أعمال', 'متجر بيان'], ['مشعل العصيمي', 'مدير موارد بشرية', 'مجموعة الوفاق']];
async function demoSeed(env, u){
  await demoClear(env);
  const t = now_(), day = 864e5; let ki = 0; const made = [];
  const inOrg = await myOrg(env, u);
  for (let oi = 0; oi < DEMO_ORGS.length; oi++) {
    const d = DEMO_ORGS[oi], id = 'o_demo_' + (oi + 1);
    let slug = d.slug; if (!(await slugFree(env, slug))) slug = d.slug + '-demo'; if (!(await slugFree(env, slug))) continue;
    await env.DB.prepare('INSERT INTO orgs(id,slug,name,owner,brand,seats,trial_until,paid_until,code,domain,auto_join,created) VALUES(?,?,?,?,?,?,?,?,?,?,0,?)')
      .bind(id, slug, d.name, u.id, JSON.stringify(orgBrand(d.brand)), 25, t + 14 * day, t + 365 * day, 'demo' + (oi + 1) + b64u(crypto.getRandomValues(new Uint8Array(4))).replace(/[^A-Za-z0-9]/g, 'x'), d.domain, t - (40 - oi * 7) * day).run();
    for (let mi = 0; mi < d.team.length; mi++) {
      const [name, title, dept, kind, bg, skin] = d.team[mi], key = DEMO_KEYS[ki++];
      const data = JSON.stringify(memberData({ name, title, dept, phone: '05' + (oi + 3) + ' 000 00' + String(10 + mi), photo: '' }));
      const photoData = JSON.stringify({ ...JSON.parse(data), photo: demoAv(kind, bg, skin) });
      await env.DB.prepare("INSERT INTO org_members(org,mkey,uid,email,role,status,data,created,joined) VALUES(?,?,NULL,?,?, 'active',?,?,?)")
        .bind(id, key, key + '@' + d.domain, mi === 0 ? 'admin' : 'member', photoData, t - 30 * day, t - 30 * day).run();
      // إحصائيات تجريبية لآخر ٣٠ يوم
      for (let k = 0; k < 30; k += 1 + ((mi + k) % 3)) {
        const dd = new Date(t - k * day).toISOString().slice(0, 10), v = 1 + ((mi * 7 + k * 3 + oi) % 9);
        await env.DB.prepare('INSERT INTO views(uid,day,views,scans,saves,clicks) VALUES(?,?,?,?,?,?) ON CONFLICT(uid,day) DO NOTHING').bind('m:' + id + ':' + key, dd, v, Math.floor(v / 2), Math.floor(v / 3), Math.floor(v / 4)).run();
      }
      if (mi < 3) { const [vn, vt, vc] = DEMO_VISITORS[(oi + mi) % DEMO_VISITORS.length];
        await env.DB.prepare('INSERT INTO contacts(id,uid,data,created,seen,org,mkey) VALUES(?,?,?,?,1,?,?)').bind(crypto.randomUUID(), 'm:' + id + ':' + key, JSON.stringify({ name: vn, title: vt, company: vc, phone: '050 000 00' + (20 + mi), email: '', note: 'تشرفنا بمقابلتك في المعرض' }), t - (mi + 1) * 2 * day, id, key).run(); }
    }
    // ريان مالك أول شركة عشان يشوف لوحة الشركة من الداخل
    if (oi === 0 && !inOrg) await env.DB.prepare("INSERT INTO org_members(org,mkey,uid,email,role,status,data,created,joined) VALUES(?,?,?,?,'owner','active',?,?,?)")
      .bind(id, await freeMKey(env, id, mKey(u.username || u.email)), u.id, u.email, JSON.stringify(memberData({ name: u.name, title: 'مدير الحساب' })), t, t).run();
    made.push(slug);
  }
  return made;
}
async function demoClear(env){
  await env.DB.batch([
    env.DB.prepare("DELETE FROM org_members WHERE org LIKE 'o_demo_%'"),
    env.DB.prepare("DELETE FROM contacts WHERE org LIKE 'o_demo_%'"),
    env.DB.prepare("DELETE FROM views WHERE uid LIKE 'm:o_demo_%' OR uid LIKE 'o:o_demo_%'"),
    env.DB.prepare("DELETE FROM orgs WHERE id LIKE 'o_demo_%'")]);
}
async function adminDemo(req, env){
  const u = await sessionUser(req, env); if (!isAdmin(env, u)) return json({ error: 'forbidden' }, 403);
  await ensureSchema(env);
  const b = await req.json().catch(() => ({}));
  if (b.action === 'clear') { await demoClear(env); return json({ ok: true, cleared: true }); }
  return json({ ok: true, made: await demoSeed(env, u) });
}

/* لوحة ريان: الشركات، وتعديل المقاعد والمدة يدويًا */
async function adminOrgs(req, env){
  const u = await sessionUser(req, env); if (!isAdmin(env, u)) return json({ error: 'forbidden' }, 403);
  await ensureSchema(env);
  if (req.method === 'POST') {
    const b = await req.json().catch(() => ({}));
    const o = await env.DB.prepare('SELECT * FROM orgs WHERE id=?').bind(String(b.id || '')).first(); if (!o) return json({ error: 'not_found' }, 404);
    const seats = b.seats != null ? Math.min(ORG_MAX_SEATS, Math.max(1, parseInt(b.seats, 10) || o.seats)) : o.seats;
    const until = b.days != null ? Math.max(now_(), o.paid_until || 0) + Math.min(400, Math.max(0, +b.days || 0)) * 864e5 : o.paid_until;
    await env.DB.prepare('UPDATE orgs SET seats=?, paid_until=? WHERE id=?').bind(seats, until, o.id).run();
  }
  const r = await env.DB.prepare("SELECT o.*, (SELECT COUNT(*) FROM org_members m WHERE m.org=o.id AND m.status IN ('active','invited')) used, (SELECT email FROM users WHERE id=o.owner) owner_email FROM orgs o ORDER BY created DESC LIMIT 200").all();
  return json({ items: (r.results || []).map(o => ({ id: o.id, demo: String(o.id).startsWith('o_demo_'), slug: o.slug, name: o.name, owner: o.owner_email, seats: o.seats, used: o.used, state: orgState(o), trial_until: o.trial_until, paid_until: o.paid_until, created: o.created })) });
}

/* ---------- الدفع: StreamPay (منظمة نُبذة المستقلة) ---------- */
const STREAM = 'https://stream-app-service.streampay.sa';
const PRO_PRICE = 39, PERIOD = 31 * 864e5;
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
  const ck = 'stream_product:' + PRO_PRICE + ':' + (await sha(env.STREAM_API_KEY)).slice(0, 10); // مفتاح التجربة غير المفتاح الفعلي
  const c = await kvGet(env, ck); if (c) return c;
  const r = await stream(env, '/api/v2/products?page=1&limit=100&active=true');
  if (!r.ok) throw new Error('products ' + r.status);
  const list = listOf(r.j).filter(p => p && p.id && p.is_active !== false && p.active !== false);
  const price = p => numOf(p.price) ?? numOf(p.amount) ?? numOf(p.unit_amount) ?? numOf((p.prices || [])[0]);
  const hit = list.find(p => /pro/i.test(p.name || '') && price(p) === PRO_PRICE) || list.find(p => price(p) === PRO_PRICE); // لازم السعر يطابق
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
  if (o && o.org) { await grantOrg(env, o.org, o.seats, payId, subId); if (o.status !== 'paid') await env.DB.prepare("UPDATE orders SET status='paid', paid=?, pay_id=? WHERE id=?").bind(Date.now(), payId, o.id).run(); return o.uid; }
  if (!o && subId) { const og = await env.DB.prepare('SELECT id,seats FROM orgs WHERE sub_id=?').bind(subId).first(); if (og) { await grantOrg(env, og.id, og.seats, payId, subId); return 'org'; } }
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
/* حذف الحساب: المستخدم يحذف حسابه بنفسه من «حسابي»، وينحذف كل شيء فورًا */
async function accountDelete(req, env){
  const u = await sessionUser(req, env); if (!u) return json({ error: 'login' }, 401);
  await ensureSchema(env);
  const b = await req.json().catch(() => ({}));
  const own = await env.DB.prepare("SELECT o.id,o.name,o.sub_id,o.sub_status FROM org_members m JOIN orgs o ON o.id=m.org WHERE m.uid=? AND m.role='owner' AND m.status='active' AND o.id NOT LIKE 'o_demo_%'").bind(u.id).all().catch(() => ({ results: [] }));
  const orgs = (own && own.results) || [];
  const proSub = !!(u.sub_id && u.sub_status === 'active');
  if (b.check) return json({ email: u.email, orgs: orgs.map(o => o.name), pro: proSub });
  if (String(b.confirm || '').trim() !== 'احذف') return json({ error: 'اكتب «احذف» للتأكيد' }, 400);
  // نوقف أي تجديد تلقائي قبل الحذف، عشان ما ينخصم منه شيء بعدين
  const stop = async id => { try { const r = await stream(env, '/api/v2/subscriptions/' + encodeURIComponent(id) + '/cancel', { method: 'POST', body: '{}' }); if (!r.ok) console.error('del sub cancel', r.status, (r.t || '').slice(0, 200)); } catch (e) {} };
  if (u.sub_id && env.STREAM_API_KEY && u.sub_status !== 'canceled') await stop(u.sub_id);
  const q = [];
  for (const o of orgs) {
    if (o.sub_id && env.STREAM_API_KEY) await stop(o.sub_id);
    q.push(env.DB.prepare('DELETE FROM contacts WHERE org=?').bind(o.id));
    q.push(env.DB.prepare('DELETE FROM views WHERE uid LIKE ?').bind('m:' + o.id + ':%'));
    q.push(env.DB.prepare('DELETE FROM org_members WHERE org=?').bind(o.id));
    q.push(env.DB.prepare('DELETE FROM orgs WHERE id=?').bind(o.id));
  }
  // عضويته في شركات غيره: تنفك (صفحته بهوية الشركة تتحول لصفحة الشركة)، وما يرجع ينربط لو سجّل من جديد
  q.push(env.DB.prepare("UPDATE org_members SET status='removed', uid=NULL, email='' WHERE uid=? OR email=?").bind(u.id, u.email));
  for (const t of ['cvs', 'cv_hist', 'tracker', 'rem_sent', 'views', 'pv_kv']) q.push(env.DB.prepare('DELETE FROM ' + t + ' WHERE uid=?').bind(u.id));
  q.push(env.DB.prepare('DELETE FROM contacts WHERE uid=? AND (org IS NULL OR org=\'\')').bind(u.id));
  q.push(env.DB.prepare('DELETE FROM codes WHERE email=?').bind(u.email));
  // سجلات الدفع نبقيها بدون ربط بالحساب (يلزمنا النظام نحتفظ بالفواتير)
  q.push(env.DB.prepare("UPDATE orders SET uid='deleted' WHERE uid=?").bind(u.id));
  q.push(env.DB.prepare('DELETE FROM users WHERE id=?').bind(u.id));
  for (const st of q) { try { await st.run(); } catch (e) { console.error('del', String(e).slice(0, 200)); } }
  return json({ ok: true }, 200, { 'set-cookie': 'nb_session=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0' });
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
      const og = await env.DB.prepare('SELECT id,seats FROM orgs WHERE sub_id=?').bind(subId).first();
      if (og) { const cancelAt0 = r.d && (r.d.cancel_at_period_end || r.d.cancel_at); await env.DB.prepare('UPDATE orgs SET sub_status=? WHERE id=?').bind(st === 'ACTIVE' ? (cancelAt0 ? 'canceling' : 'active') : st === 'CANCELED' ? 'canceled' : 'inactive', og.id).run();
        if ((ev === 'INVOICE_COMPLETED' || ev === 'CYCLE_RENEWED_SUCCESSFULLY') && st === 'ACTIVE') await grantOrg(env, og.id, og.seats, 'ev:' + ev + ':' + (eid || (subId + ':' + new Date().toISOString().slice(0, 10))), subId);
        return json({ ok: true, org: true }); }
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
  'permissions-policy': 'camera=(), microphone=(self), geolocation=()', 'content-security-policy': "frame-ancestors 'self'" };
export default {
  async fetch(req, env, ctx){
    const res = await route(req, env, ctx);
    if (!res || res.status === 101 || (res.status >= 300 && res.status < 400)) return res;
    const out = new Response(res.body, res);
    for (const [k, v] of Object.entries(SEC_HEADERS)) if (!out.headers.has(k)) out.headers.set(k, v);
    return out;
  },
  async scheduled(event, env, ctx){ ctx.waitUntil(remindLicenses(env)); ctx.waitUntil(remindFollowUps(env)); }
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
        if (p === '/api/connect/note' && m === 'POST') return await connectNote(req, env);
        if (p === '/api/pv' && m === 'POST') return await pvEvent(req, env, ctx, ip);
        if (p === '/api/interest' && m === 'POST') return await interest(req, env, ctx, ip);
        if (p === '/api/stats' && m === 'GET') return await stats(req, env);
        if (p === '/api/admin/stats' && m === 'GET') return await adminStats(req, env);
        if (p === '/api/tracker' && m === 'GET') return await trackerGet(req, env);
        if (p === '/api/tracker' && m === 'PUT') return await trackerPut(req, env);
        if (p === '/api/tailor' && m === 'POST') return await aiTool(req, env, ip, 'tailor', ctx);
        if (p === '/api/interview' && m === 'POST') return await aiTool(req, env, ip, 'interview', ctx);
        if (p === '/api/translate' && m === 'POST') return await aiTool(req, env, ip, 'translate', ctx);
        if (p === '/api/account/delete' && m === 'POST') return await accountDelete(req, env);
        if (p === '/api/pay/webhook' && m === 'POST') return await payWebhook(req, env);
        if (p === '/api/pay/start' && m === 'POST') return await payStart(req, env);
        if (p === '/api/pay/check' && m === 'POST') return await payCheck(req, env);
        if (p === '/api/pay/cancel' && m === 'POST') return await payCancel(req, env, false);
        if (p === '/api/pay/resume' && m === 'POST') return await payCancel(req, env, true);
        if (p === '/api/org' && m === 'GET') return await orgGet(req, env);
        if (p === '/api/org/join' && m === 'GET') return await orgJoinInfo(req, env);
        if (p === '/api/org/contacts' && m === 'GET') return await orgContacts(req, env);
        if (p === '/api/admin/orgs') return await adminOrgs(req, env);
        if (p === '/api/admin/demo' && m === 'POST') return await adminDemo(req, env);
        if (p === '/api/org/create' && m === 'POST') return await orgCreate(req, env);
        if (p === '/api/org/update' && m === 'POST') return await orgUpdate(req, env);
        if (p === '/api/org/invite' && m === 'POST') return await orgInvite(req, env, ctx);
        if (p === '/api/org/member' && m === 'POST') return await orgMember(req, env);
        if (p === '/api/org/remove' && m === 'POST') return await orgRemove(req, env);
        if (p === '/api/org/join' && m === 'POST') return await orgJoin(req, env);
        if (p === '/api/org/pay' && m === 'POST') return await orgPay(req, env);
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
      if (/^\/join\/[A-Za-z0-9]{4,20}\/?$/.test(p)) return new Response(await appShell(req, env), { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } });
      mm = p.match(/^\/([a-z][a-z0-9-]{2,29})\/([a-z][a-z0-9-]{0,40})\/?$/i);
      if (mm && !RESERVED.has(mm[1].toLowerCase())) { await ensureSchema(env); const r = await orgPage(req, env, ctx, mm[1], mm[2]); if (r) return r; }
      mm = p.match(/^\/([a-z][a-z0-9_-]{2,29})\/?$/i);
      if (mm && !RESERVED.has(mm[1].toLowerCase())) { await ensureSchema(env); const r = await orgPage(req, env, ctx, mm[1], null); if (r) return r; return publicPage(req, env, ctx, mm[1], true); }
    }
    return env.ASSETS.fetch(req);
}
