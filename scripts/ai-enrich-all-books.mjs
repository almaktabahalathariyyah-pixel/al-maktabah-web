/**
 * Batch AI Enrichment Script for Al-Maktabah Al-Athariyyah
 *
 * Reads all books from Firestore, finds those missing `teaser` / `description` / `topics`,
 * generates accurate, inviting Thai book previews in batches of 10 via Groq (free tier),
 * writes ONLY the missing preview fields back to Firestore, and bumps `catalogRev`.
 *
 * Safe & resumable: re-running skips books that already have both `teaser` and `description`.
 *
 * Usage:
 *   node scripts/ai-enrich-all-books.mjs             # enrich all missing books
 *   node scripts/ai-enrich-all-books.mjs --limit 20  # enrich up to 20 books
 *   node scripts/ai-enrich-all-books.mjs --batch 8   # 8 books per AI call
 *   node scripts/ai-enrich-all-books.mjs --dry-run   # preview without writing
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

// ---------- Load .env.local and .env.telegram ----------
function loadEnvFile(filePath) {
  if (!fs.existsSync(filePath)) return;
  const lines = fs.readFileSync(filePath, 'utf8').split(/\r?\n/);
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq === -1) continue;
    const key = line.slice(0, eq).trim();
    let val = line.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (!process.env[key]) process.env[key] = val;
  }
}

loadEnvFile(path.resolve('.env.local'));
loadEnvFile(path.resolve('.env.telegram'));

// ---------- CLI args ----------
const args = process.argv.slice(2);
const getArg = (flag, fallback) => {
  const idx = args.indexOf(flag);
  return idx !== -1 && args[idx + 1] ? args[idx + 1] : fallback;
};
const LIMIT = Number(getArg('--limit', '0')) || 0;
const BATCH_SIZE = Math.max(1, Math.min(10, Number(getArg('--batch', '5')) || 5));
const DRY_RUN = args.includes('--dry-run');

// ---------- Firestore REST Auth ----------
function loadServiceAccount() {
  const inline = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
  if (inline && inline.trim().startsWith('{')) return JSON.parse(inline);
  const keyPath = process.env.FIREBASE_KEY_PATH;
  if (!keyPath || !fs.existsSync(keyPath)) {
    throw new Error(`Missing FIREBASE_KEY_PATH (${keyPath || 'unset'})`);
  }
  return JSON.parse(fs.readFileSync(keyPath, 'utf8'));
}

function b64url(input) {
  return Buffer.from(input).toString('base64').replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
}

let cachedAuth = null;
async function getAuth() {
  const now = Math.floor(Date.now() / 1000);
  if (cachedAuth && cachedAuth.expiresAt > now + 120) return cachedAuth;

  const sa = loadServiceAccount();
  const header = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claim = b64url(JSON.stringify({
    iss: sa.client_email,
    scope: 'https://www.googleapis.com/auth/datastore',
    aud: sa.token_uri || 'https://oauth2.googleapis.com/token',
    iat: now,
    exp: now + 3600,
  }));
  const signer = crypto.createSign('RSA-SHA256');
  signer.update(`${header}.${claim}`);
  const sig = signer.sign(sa.private_key, 'base64').replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');

  const res = await fetch(sa.token_uri || 'https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion: `${header}.${claim}.${sig}`,
    }),
  });
  const data = await res.json();
  if (!data.access_token) throw new Error(`Firebase Auth error: ${JSON.stringify(data)}`);
  cachedAuth = {
    token: data.access_token,
    projectId: sa.project_id,
    base: `https://firestore.googleapis.com/v1/projects/${sa.project_id}/databases/(default)/documents`,
    expiresAt: now + 3500,
  };
  return cachedAuth;
}

function fromFsValue(v) {
  if (!v || typeof v !== 'object') return null;
  if ('stringValue' in v) return v.stringValue;
  if ('integerValue' in v) return Number(v.integerValue);
  if ('doubleValue' in v) return Number(v.doubleValue);
  if ('booleanValue' in v) return v.booleanValue;
  if ('nullValue' in v) return null;
  if ('timestampValue' in v) return v.timestampValue;
  if ('arrayValue' in v) return (v.arrayValue.values || []).map(fromFsValue);
  if ('mapValue' in v) {
    const out = {};
    for (const [k, val] of Object.entries(v.mapValue.fields || {})) out[k] = fromFsValue(val);
    return out;
  }
  return v;
}

function toFsValue(v) {
  if (v === null || v === undefined) return { nullValue: null };
  if (typeof v === 'boolean') return { booleanValue: v };
  if (typeof v === 'number') return Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
  if (v instanceof Date) return { timestampValue: v.toISOString() };
  if (Array.isArray(v)) return { arrayValue: { values: v.map(toFsValue) } };
  return { stringValue: String(v) };
}

async function listAllBooks() {
  const { token, base } = await getAuth();
  const books = [];
  let pageToken = '';
  do {
    const url = `${base}/books?pageSize=300${pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ''}`;
    const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
    const data = await res.json();
    if (!res.ok) throw new Error(`listAllBooks error: ${JSON.stringify(data)}`);
    for (const doc of data.documents || []) {
      const id = doc.name.split('/').pop();
      const obj = { id };
      for (const [k, v] of Object.entries(doc.fields || {})) obj[k] = fromFsValue(v);
      books.push(obj);
    }
    pageToken = data.nextPageToken || '';
  } while (pageToken);
  return books;
}

async function patchBook(bookId, patchObj) {
  const keys = Object.keys(patchObj);
  if (keys.length === 0) return;
  const { token, base } = await getAuth();
  const mask = keys.map((k) => `updateMask.fieldPaths=${encodeURIComponent(k)}`).join('&');
  const fields = {};
  for (const [k, v] of Object.entries(patchObj)) fields[k] = toFsValue(v);

  const res = await fetch(`${base}/books/${encodeURIComponent(bookId)}?${mask}`, {
    method: 'PATCH',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ fields }),
  });
  if (!res.ok) {
    const txt = await res.text();
    throw new Error(`PATCH books/${bookId} failed (${res.status}): ${txt}`);
  }
}

async function bumpCatalogRev() {
  const { token, base } = await getAuth();
  const rev = Date.now();
  const res = await fetch(`${base}/config/catalog?updateMask.fieldPaths=rev&updateMask.fieldPaths=updatedAt`, {
    method: 'PATCH',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      fields: {
        rev: toFsValue(rev),
        updatedAt: toFsValue(new Date()),
      },
    }),
  });
  if (!res.ok) {
    console.warn('Warning: could not bump config/catalog rev:', res.status);
  }
}

// ---------- Groq Batch AI Call ----------
const GROQ_MODELS = ['openai/gpt-oss-120b', 'qwen/qwen3.8-27b', 'openai/gpt-oss-20b'];

const SYSTEM_PROMPT = `คุณคือบรรณารักษ์ผู้เชี่ยวชาญด้านหนังสืออิสลามและตำราวิชาการของห้องสมุด Al-Maktabah Al-Athariyyah
หน้าที่ของคุณคือสร้าง "คำโปรยชวนอ่าน", "คำอธิบายหนังสือ", "แท็กหัวข้อสำคัญ", และ "ระดับผู้อ่าน" เป็นภาษาไทยที่สละสลวย สุภาพ ชวนอ่าน และถูกต้องตามขอบเขตของชื่อเรื่อง ผู้แต่ง และหมวดหมู่ที่ให้มา

กฎสำคัญ:
1. ห้ามแต่งหะดีษ อายะฮ์ หรือข้อเท็จจริงเฉพาะที่ไม่ได้ระบุในข้อมูล
2. ทุกเล่มต้องมีภาษาไทยที่อ่านลื่นไหล ชวนให้คนอยากเปิดอ่าน (แม้ชื่อหนังสือจะเป็นภาษาอาหรับหรืออังกฤษ ให้เขียนคำโปรยและคำอธิบายเป็นภาษาไทย)
3. ตอบกลับเป็น JSON Object ที่มี key ชื่อ "items" เป็น Array เท่านั้น โดยทุก item ต้องมี "id" ตรงกับรายการที่ส่งให้เป๊ะๆ:
{
  "items": [
    {
      "id": "รหัสหนังสือ",
      "teaser": "คำโปรยสั้นๆ ชวนอ่าน 1-2 ประโยค (ไม่เกิน 160 ตัวอักษร)",
      "description": "คำอธิบายเนื้อหา 2-4 ประโยค ว่าเล่มนี้กล่าวถึงเรื่องอะไร สำคัญอย่างไร และเหมาะกับผู้อ่านกลุ่มใด",
      "topics": ["หัวข้อ1", "หัวข้อ2", "หัวข้อ3"],
      "level": "เริ่มต้น | ทั่วไป | เจาะลึก"
    }
  ]
}`;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function parseLooseJson(raw) {
  const trimmed = String(raw ?? '').trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : trimmed;
  try {
    return JSON.parse(candidate);
  } catch {
    const first = candidate.indexOf('{');
    const last = candidate.lastIndexOf('}');
    if (first !== -1 && last > first) return JSON.parse(candidate.slice(first, last + 1));
    throw new Error('Invalid JSON from AI');
  }
}

async function generateBatch(booksBatch) {
  const apiKey = process.env.GROQ_API_KEY?.trim();
  if (!apiKey) throw new Error('Missing GROQ_API_KEY in .env.local');

  const lines = booksBatch.map((b) => {
    const author = Array.isArray(b.author) ? b.author.join(', ') : b.author || '';
    const translator = Array.isArray(b.translator) ? b.translator.join(', ') : b.translator || '';
    return JSON.stringify({
      id: String(b.id),
      title: b.title || '',
      author,
      translator,
      category: b.category || '',
      type: b.type || '',
      language: b.language || '',
      pages: b.pages || '',
    });
  });

  const prompt = `ช่วยเขียนคำโปรย คำอธิบาย แท็กหัวข้อ และระดับผู้อ่าน สำหรับหนังสือทั้ง ${booksBatch.length} เล่มนี้:\n${lines.join('\n')}`;

  for (let round = 0; round < 3; round += 1) {
    for (const model of GROQ_MODELS) {
      try {
        const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${apiKey}`,
          },
          body: JSON.stringify({
            model,
            messages: [
              { role: 'system', content: SYSTEM_PROMPT },
              { role: 'user', content: prompt },
            ],
            temperature: 0.35,
            max_tokens: 4096,
            response_format: { type: 'json_object' },
          }),
        });

        if (res.status === 429) {
          const retryAfter = Number(res.headers.get('retry-after')) || 8;
          console.log(`  [429 on ${model}] waiting ${retryAfter}s...`);
          await sleep(Math.min(30, retryAfter) * 1000);
          continue;
        }

        const data = await res.json().catch(() => null);
        if (!res.ok) {
          console.warn(`  [${model} HTTP ${res.status}] ${data?.error?.message || ''}`);
          continue;
        }

        const content = data?.choices?.[0]?.message?.content || '';
        const parsed = parseLooseJson(content);
        if (Array.isArray(parsed?.items) && parsed.items.length > 0) {
          return { items: parsed.items, model };
        }
      } catch (err) {
        console.warn(`  [${model} error] ${err.message}`);
      }
    }
    await sleep(5000);
  }
  throw new Error('All Groq models failed for this batch');
}

// ---------- Main ----------
const VALID_LEVELS = new Set(['เริ่มต้น', 'ทั่วไป', 'เจาะลึก']);

async function main() {
  console.log('Loading books from Firestore...');
  const allBooks = await listAllBooks();
  const needsWork = allBooks.filter((b) => {
    const hasDesc = typeof b.description === 'string' && b.description.trim().length > 10;
    const hasTeaser = typeof b.teaser === 'string' && b.teaser.trim().length > 5;
    const hasTopics = Array.isArray(b.topics) && b.topics.length > 0;
    return !hasDesc || !hasTeaser || !hasTopics;
  });

  console.log(`Total books: ${allBooks.length} | Already complete: ${allBooks.length - needsWork.length} | Remaining: ${needsWork.length}`);
  const targets = LIMIT > 0 ? needsWork.slice(0, LIMIT) : needsWork;
  if (targets.length === 0) {
    console.log('All books already have descriptions, teasers, and topics!');
    return;
  }

  let updated = 0;
  let failed = 0;

  for (let i = 0; i < targets.length; i += BATCH_SIZE) {
    const batch = targets.slice(i, i + BATCH_SIZE);
    const batchMap = new Map(batch.map((b) => [String(b.id), b]));

    console.log(`\nBatch ${Math.floor(i / BATCH_SIZE) + 1}/${Math.ceil(targets.length / BATCH_SIZE)} (${i + 1}..${i + batch.length} of ${targets.length})...`);
    try {
      const { items, model } = await generateBatch(batch);
      for (const item of items) {
        const id = String(item?.id ?? '').trim();
        const orig = batchMap.get(id);
        if (!orig) continue;

        const patch = {};
        const teaser = String(item.teaser ?? '').trim().slice(0, 220);
        const description = String(item.description ?? '').trim();
        const topics = Array.isArray(item.topics)
          ? item.topics.map((t) => String(t).trim()).filter(Boolean).slice(0, 6)
          : [];
        const level = VALID_LEVELS.has(item.level) ? item.level : 'ทั่วไป';

        if (!orig.teaser && teaser) patch.teaser = teaser;
        if (!orig.description && description) patch.description = description;
        if ((!Array.isArray(orig.topics) || orig.topics.length === 0) && topics.length > 0) {
          patch.topics = topics;
        }
        if (!orig.level && level) patch.level = level;

        if (Object.keys(patch).length === 0) continue;

        if (DRY_RUN) {
          console.log(`  [DRY] #${id} "${orig.title}": ${patch.teaser || ''}`);
        } else {
          await patchBook(id, patch);
          updated += 1;
          console.log(`  [OK ${updated}] #${id} "${orig.title.slice(0, 45)}" (${model})`);
        }
      }

      // Periodically bump catalogRev so readers see new previews live
      if (!DRY_RUN && updated > 0 && updated % 50 < BATCH_SIZE) {
        await bumpCatalogRev();
      }
    } catch (err) {
      failed += batch.length;
      console.error(`  Batch failed: ${err.message}`);
    }

    // Gentle pacing to stay comfortably under Groq free RPM/TPM limits
    if (i + BATCH_SIZE < targets.length) {
      await sleep(2200);
    }
  }

  if (!DRY_RUN && updated > 0) {
    await bumpCatalogRev();
  }
  console.log(`\nDone! Updated: ${updated} | Failed: ${failed}`);
}

main().catch((err) => {
  console.error('Fatal error:', err);
  process.exit(1);
});
