/**
 * Parallel Cover Auditor & Repair Script for Al-Maktabah Al-Athariyyah
 *
 * 1. Migrates `/api/image/...` (Telegram-proxied covers that break whenever
 *    TELEGRAM_BOT_TOKEN is unset or Telegram fails) to `/api/drive-thumb/{driveId}`
 *    after verifying that Google Drive returns a valid thumbnail image.
 * 2. Audits external cover URLs (`talibclub`, `munadiya`, `imgbb`, etc.) and
 *    repairs any broken ones using `/api/drive-thumb/{driveId}` when available.
 * 3. Bumps `config/catalog` rev so readers immediately see the fixed covers.
 *
 * Usage:
 *   node scripts/fix-broken-covers.mjs
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

function loadEnvFile(filePath) {
  if (!fs.existsSync(filePath)) return;
  for (const raw of fs.readFileSync(filePath, 'utf8').split(/\r?\n/)) {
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

function b64url(input) {
  return Buffer.from(input).toString('base64').replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
}

let cachedAuth = null;
async function getAuth() {
  const now = Math.floor(Date.now() / 1000);
  if (cachedAuth && cachedAuth.expiresAt > now + 120) return cachedAuth;

  const sa = JSON.parse(fs.readFileSync(process.env.FIREBASE_KEY_PATH, 'utf8'));
  const header = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claim = b64url(JSON.stringify({
    iss: sa.client_email,
    scope: 'https://www.googleapis.com/auth/datastore',
    aud: sa.token_uri || 'https://oauth2.googleapis.com/token',
    iat: now,
    exp: now + 3600,
  }));
  const sig = crypto.createSign('RSA-SHA256').update(`${header}.${claim}`).sign(sa.private_key, 'base64')
    .replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');

  const res = await fetch(sa.token_uri || 'https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion: `${header}.${claim}.${sig}`,
    }),
  });
  const data = await res.json();
  if (!data.access_token) throw new Error(`Auth error: ${JSON.stringify(data)}`);
  cachedAuth = {
    token: data.access_token,
    base: `https://firestore.googleapis.com/v1/projects/${sa.project_id}/databases/(default)/documents`,
    expiresAt: now + 3500,
  };
  return cachedAuth;
}

function extractDriveId(url) {
  if (!url) return '';
  const m =
    String(url).match(/\/file\/d\/([A-Za-z0-9_-]{10,120})/) ||
    String(url).match(/[?&]id=([A-Za-z0-9_-]{10,120})/);
  return m ? m[1] : '';
}

async function listAllBooks() {
  const { token, base } = await getAuth();
  const books = [];
  let pageToken = '';
  do {
    const url = `${base}/books?pageSize=300${pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ''}`;
    const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
    const data = await res.json();
    for (const doc of data.documents || []) {
      const f = doc.fields || {};
      books.push({
        id: doc.name.split('/').pop(),
        title: f.title?.stringValue || '',
        coverUrl: f.coverUrl?.stringValue || '',
        driveUrl: f.driveUrl?.stringValue || '',
      });
    }
    pageToken = data.nextPageToken || '';
  } while (pageToken);
  return books;
}

async function checkImageUrl(url) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10000);
  try {
    const res = await fetch(url, {
      method: 'GET',
      redirect: 'follow',
      headers: { 'User-Agent': 'Mozilla/5.0' },
      signal: controller.signal,
    });
    const ct = res.headers.get('content-type') || '';
    res.body?.cancel?.();
    return res.ok && ct.startsWith('image/');
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

async function checkDriveThumb(driveId) {
  if (!driveId) return false;
  return checkImageUrl(`https://drive.google.com/thumbnail?id=${encodeURIComponent(driveId)}&sz=w600`);
}

async function patchCoverUrl(bookId, coverUrl) {
  const { token, base } = await getAuth();
  const res = await fetch(`${base}/books/${encodeURIComponent(bookId)}?updateMask.fieldPaths=coverUrl`, {
    method: 'PATCH',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      fields: {
        coverUrl: { stringValue: coverUrl },
      },
    }),
  });
  if (!res.ok) throw new Error(`PATCH ${bookId} failed (${res.status})`);
}

async function bumpCatalogRev() {
  const { token, base } = await getAuth();
  await fetch(`${base}/config/catalog?updateMask.fieldPaths=rev&updateMask.fieldPaths=updatedAt`, {
    method: 'PATCH',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      fields: {
        rev: { integerValue: String(Date.now()) },
        updatedAt: { timestampValue: new Date().toISOString() },
      },
    }),
  });
}

async function runPool(items, concurrency, worker) {
  let idx = 0;
  const runners = Array.from({ length: concurrency }, async () => {
    while (idx < items.length) {
      const current = items[idx++];
      await worker(current);
    }
  });
  await Promise.all(runners);
}

async function main() {
  console.log('Loading all books for cover audit & repair...');
  const books = await listAllBooks();
  console.log(`Loaded ${books.length} books.`);

  let fixedFromTelegram = 0;
  let fixedFromBrokenExternal = 0;
  let stillBroken = 0;
  let checked = 0;

  // Priority 1: Books using /api/image/... (Telegram proxy) or empty coverUrl
  const tgOrEmpty = books.filter((b) => !b.coverUrl.trim() || b.coverUrl.startsWith('/api/image/'));
  console.log(`Phase 1: Repairing ${tgOrEmpty.length} Telegram/empty covers via Drive thumbnails...`);

  await runPool(tgOrEmpty, 12, async (book) => {
    const driveId = extractDriveId(book.driveUrl);
    if (driveId && (await checkDriveThumb(driveId))) {
      await patchCoverUrl(book.id, `/api/drive-thumb/${driveId}`);
      fixedFromTelegram += 1;
    } else {
      stillBroken += 1;
    }
    checked += 1;
    if (checked % 50 === 0 || checked === tgOrEmpty.length) {
      console.log(`  Phase 1 progress: ${checked}/${tgOrEmpty.length} (fixed: ${fixedFromTelegram}, no-thumb: ${stillBroken})`);
    }
  });

  if (fixedFromTelegram > 0) {
    await bumpCatalogRev();
  }

  // Priority 2: Audit external URLs (imgbb, talibclub, munadiya, etc.)
  const external = books.filter((b) => /^https?:\/\//i.test(b.coverUrl));
  console.log(`Phase 2: Auditing ${external.length} external cover URLs...`);
  let extChecked = 0;
  await runPool(external, 12, async (book) => {
    const ok = await checkImageUrl(book.coverUrl);
    if (!ok) {
      const driveId = extractDriveId(book.driveUrl);
      if (driveId && (await checkDriveThumb(driveId))) {
        await patchCoverUrl(book.id, `/api/drive-thumb/${driveId}`);
        fixedFromBrokenExternal += 1;
      } else {
        stillBroken += 1;
      }
    }
    extChecked += 1;
    if (extChecked % 50 === 0 || extChecked === external.length) {
      console.log(`  Phase 2 progress: ${extChecked}/${external.length} (repaired: ${fixedFromBrokenExternal})`);
    }
  });

  if (fixedFromBrokenExternal > 0) {
    await bumpCatalogRev();
  }

  console.log('\n=== COVER REPAIR SUMMARY ===');
  console.log({ fixedFromTelegram, fixedFromBrokenExternal, stillBroken });
}

main().catch((err) => {
  console.error('Cover repair fatal error:', err);
  process.exit(1);
});
