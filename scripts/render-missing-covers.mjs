/**
 * Renders page 1 of each book's PDF (via PyMuPDF) for books whose current
 * coverUrl is broken (404 / non-image) and uploads the crisp JPEG cover to ImgBB,
 * then updates `coverUrl` in Firestore and bumps `catalogRev`.
 *
 * Skips `/api/image/...` Telegram covers (those are valid when TELEGRAM_BOT_TOKEN
 * is set on Vercel) and focuses on genuinely broken external URLs & broken Drive thumbs.
 *
 * Usage:
 *   node scripts/render-missing-covers.mjs
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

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

const IMGBB_KEY = (process.env.NEXT_PUBLIC_IMGBB_API_KEY || '').trim();
if (!IMGBB_KEY) {
  console.error('Missing NEXT_PUBLIC_IMGBB_API_KEY in .env.local');
  process.exit(1);
}

const MAX_PDF_BYTES = 350 * 1024 * 1024;
const TMP_DIR = path.join(os.tmpdir(), 'al-maktabah-covers');
fs.mkdirSync(TMP_DIR, { recursive: true });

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
  const timer = setTimeout(() => controller.abort(), 9000);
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

async function downloadPdf(driveUrl, destPath) {
  const driveId = extractDriveId(driveUrl);
  const url = driveId
    ? `https://drive.usercontent.google.com/download?id=${encodeURIComponent(driveId)}&export=download&confirm=t`
    : /^https?:\/\/.+\.pdf(\?|$)/i.test(driveUrl)
      ? driveUrl
      : '';
  if (!url) return false;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 90000);
  try {
    const res = await fetch(url, {
      redirect: 'follow',
      headers: { 'User-Agent': 'Mozilla/5.0' },
      signal: controller.signal,
    });
    if (!res.ok) return false;
    const ct = res.headers.get('content-type') || '';
    if (ct.includes('text/html')) return false;
    const cl = Number(res.headers.get('content-length') || 0);
    if (cl > MAX_PDF_BYTES) return false;
    const ab = await res.arrayBuffer();
    if (ab.byteLength < 500 || ab.byteLength > MAX_PDF_BYTES) return false;
    fs.writeFileSync(destPath, Buffer.from(ab));
    return true;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

async function renderPage1ToJpg(pdfPath, jpgPath) {
  const pyCode = [
    'import sys, pymupdf',
    'doc = pymupdf.open(sys.argv[1])',
    'page = doc[0]',
    'scale = 600.0 / max(1.0, page.rect.width)',
    'scale = max(0.5, min(2.5, scale))',
    'pix = page.get_pixmap(matrix=pymupdf.Matrix(scale, scale), alpha=False)',
    'pix.save(sys.argv[2], jpg_quality=84)',
    'doc.close()',
  ].join('; ');
  await execFileAsync('python', ['-c', pyCode, pdfPath, jpgPath], { timeout: 20000 });
  return fs.existsSync(jpgPath) && fs.statSync(jpgPath).size > 500;
}

async function uploadToImgBB(jpgPath, name) {
  const b64 = fs.readFileSync(jpgPath).toString('base64');
  const form = new URLSearchParams();
  form.set('key', IMGBB_KEY);
  form.set('image', b64);
  form.set('name', name);

  const res = await fetch('https://api.imgbb.com/1/upload', {
    method: 'POST',
    body: form,
  });
  const data = await res.json().catch(() => null);
  if (!res.ok || !data?.data?.url) {
    throw new Error(`ImgBB upload failed (${res.status}): ${JSON.stringify(data)?.slice(0, 150)}`);
  }
  return data.data.url;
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
  await Promise.all(
    Array.from({ length: concurrency }, async () => {
      while (idx < items.length) {
        const item = items[idx++];
        await worker(item);
      }
    }),
  );
}

async function main() {
  console.log('Loading books to find broken external/empty covers...');
  const books = await listAllBooks();

  // Target remaining /api/image/... (Telegram) covers whose Drive thumbnail wasn't
  // available, plus any empty coverUrl — render page 1 of their PDF directly to ImgBB!
  const broken = books.filter((b) => !b.coverUrl.trim() || b.coverUrl.startsWith('/api/image/'));
  console.log(`Found ${broken.length} remaining Telegram/empty covers. Rendering page 1 from PDFs...`);

  let fixed = 0;
  let skipped = 0;

  await runPool(broken, 4, async (book) => {
    const pdfPath = path.join(TMP_DIR, `${book.id}.pdf`);
    const jpgPath = path.join(TMP_DIR, `${book.id}.jpg`);
    try {
      if (!book.driveUrl) {
        skipped += 1;
        return;
      }
      const downloaded = await downloadPdf(book.driveUrl, pdfPath);
      if (!downloaded) {
        skipped += 1;
        return;
      }
      const rendered = await renderPage1ToJpg(pdfPath, jpgPath);
      if (!rendered) {
        skipped += 1;
        return;
      }
      const imgUrl = await uploadToImgBB(jpgPath, `book-${book.id}`);
      await patchCoverUrl(book.id, imgUrl);
      fixed += 1;
      console.log(`  [COVER ${fixed}] #${book.id} "${book.title.slice(0, 42)}" -> ${imgUrl}`);
      if (fixed % 20 === 0) await bumpCatalogRev();
    } catch (err) {
      skipped += 1;
      console.warn(`  [SKIP] #${book.id}: ${err.message}`);
    } finally {
      try { fs.unlinkSync(pdfPath); } catch {}
      try { fs.unlinkSync(jpgPath); } catch {}
    }
  });

  if (fixed > 0) await bumpCatalogRev();
  console.log('\n=== RENDER MISSING COVERS SUMMARY ===');
  console.log({ brokenTotal: broken.length, fixed, skipped });
}

main().catch((err) => {
  console.error('Fatal error:', err);
  process.exit(1);
});
