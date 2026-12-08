/**
 * Automatic PDF Table of Contents (`toc`) Extractor for Al-Maktabah Al-Athariyyah
 *
 * Downloads each book's PDF from Google Drive (skipping books that already have `toc`
 * and skipping oversized files >25MB) and extracts REAL chapter titles + page numbers:
 *   1. Embedded PDF bookmarks/outline (`pdf.getOutline()`) — 100% exact page numbers.
 *   2. Printed TOC pages ("สารบัญ", "Contents", "الفهرس", "المحتويات") in the first
 *      12 pages or last 4 pages (Arabic books often place الفهرس at the end).
 *
 * Also backfills `pages` if missing, and bumps `config/catalog` rev so readers
 * immediately see the interactive clickable Table of Contents and deep TOC search!
 *
 * Usage:
 *   node scripts/extract-all-toc.mjs
 *   node scripts/extract-all-toc.mjs --limit 20
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs';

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

const args = process.argv.slice(2);
const getArg = (flag, fallback) => {
  const idx = args.indexOf(flag);
  return idx !== -1 && args[idx + 1] ? args[idx + 1] : fallback;
};
const LIMIT = Number(getArg('--limit', '0')) || 0;
const CONCURRENCY = Math.max(1, Math.min(8, Number(getArg('--concurrency', '5')) || 5));
const MAX_PDF_BYTES = 25 * 1024 * 1024; // 25 MB cap to keep RAM light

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
        driveUrl: f.driveUrl?.stringValue || '',
        toc: f.toc?.stringValue || '',
        pages: Number(f.pages?.integerValue || f.pages?.stringValue || 0) || 0,
      });
    }
    pageToken = data.nextPageToken || '';
  } while (pageToken);
  return books;
}

async function patchBook(bookId, patch) {
  const keys = Object.keys(patch);
  if (!keys.length) return;
  const { token, base } = await getAuth();
  const mask = keys.map((k) => `updateMask.fieldPaths=${encodeURIComponent(k)}`).join('&');
  const fields = {};
  for (const [k, v] of Object.entries(patch)) {
    fields[k] = typeof v === 'number' ? { integerValue: String(v) } : { stringValue: String(v) };
  }
  const res = await fetch(`${base}/books/${encodeURIComponent(bookId)}?${mask}`, {
    method: 'PATCH',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ fields }),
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

async function extractOutline(pdf, maxEntries = 40) {
  const outline = await pdf.getOutline().catch(() => null);
  if (!Array.isArray(outline) || outline.length === 0) return '';

  const lines = [];
  const walk = async (items, depth = 0) => {
    for (const item of items) {
      if (lines.length >= maxEntries) return;
      const title = String(item?.title || '').replace(/\s+/g, ' ').trim();
      if (title) {
        let page = null;
        try {
          let dest = item.dest;
          if (typeof dest === 'string') dest = await pdf.getDestination(dest);
          if (Array.isArray(dest) && dest[0]) {
            const idx = await pdf.getPageIndex(dest[0]);
            if (Number.isInteger(idx) && idx >= 0) page = idx + 1;
          }
        } catch {
          // ignore unresolvable dest
        }
        const prefix = depth > 0 ? '— ' : '';
        lines.push(page ? `${prefix}${title} | ${page}` : `${prefix}${title}`);
      }
      if (depth < 1 && Array.isArray(item?.items) && item.items.length > 0) {
        await walk(item.items, depth + 1);
      }
    }
  };
  await walk(outline, 0);
  return lines.join('\n');
}

function normalizeArabicDigits(str) {
  return str
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[๐-๙]/g, (d) => String(d.charCodeAt(0) - 0x0E50));
}

async function getPageLines(pdf, pageNum) {
  const page = await pdf.getPage(pageNum);
  const content = await page.getTextContent();
  // Group items by Y coordinate to reconstruct visual lines
  const rows = [];
  for (const item of content.items || []) {
    const str = String(item.str || '');
    if (!str.trim()) continue;
    const y = Math.round((item.transform?.[5] || 0) / 3) * 3;
    let row = rows.find((r) => Math.abs(r.y - y) <= 4);
    if (!row) {
      row = { y, parts: [] };
      rows.push(row);
    }
    row.parts.push({ x: item.transform?.[4] || 0, str });
  }
  rows.sort((a, b) => b.y - a.y);
  return rows.map((r) =>
    r.parts
      .sort((a, b) => a.x - b.x)
      .map((p) => p.str)
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim(),
  );
}

const TOC_HEADER_RE = /(?:สารบัญ|table of contents|contents|فهرس|الفهرس|المحتويات)/i;

async function extractPrintedToc(pdf) {
  const total = pdf.numPages || 0;
  if (total < 3) return '';

  // Check first 12 pages + last 4 pages (Arabic books often place TOC at the back)
  const pagesToCheck = [];
  for (let p = 1; p <= Math.min(12, total); p += 1) pagesToCheck.push(p);
  for (let p = Math.max(13, total - 3); p <= total; p += 1) pagesToCheck.push(p);

  const entries = [];
  let inToc = false;
  let tocPagesFound = 0;

  for (const p of pagesToCheck) {
    const lines = await getPageLines(pdf, p);
    const joined = lines.join('\n');
    const hasHeader = TOC_HEADER_RE.test(joined);
    if (hasHeader) {
      inToc = true;
      tocPagesFound = 1;
    } else if (inToc) {
      tocPagesFound += 1;
      if (tocPagesFound > 4) break;
    } else {
      continue;
    }

    let pageMatches = 0;
    for (const rawLine of lines) {
      if (entries.length >= 40) break;
      const line = normalizeArabicDigits(rawLine).trim();
      if (line.length < 4 || line.length > 140) continue;
      if (TOC_HEADER_RE.test(line) && line.length < 28) continue;

      // Pattern 1: "Chapter Title .... 12" or "Chapter Title   12"
      const mEnd = line.match(/^(.+?)(?:\s*[.·…_\-–—]{2,}\s*|\s+)(\d{1,4})\s*$/);
      // Pattern 2 (RTL Arabic): "12 .... عنوان الفصل"
      const mStart = !mEnd && line.match(/^(\d{1,4})(?:\s*[.·…_\-–—]{2,}\s*|\s+)(.+)$/);

      let title = '';
      let pageNum = 0;
      if (mEnd) {
        title = mEnd[1].replace(/[.·…_\-–—\s]+$/, '').trim();
        pageNum = Number(mEnd[2]);
      } else if (mStart) {
        pageNum = Number(mStart[1]);
        title = mStart[2].replace(/^[.·…_\-–—\s]+/, '').trim();
      }

      if (title.length >= 3 && pageNum >= 1 && pageNum <= total + 20) {
        entries.push(`${title} | ${pageNum}`);
        pageMatches += 1;
      }
    }

    if (!hasHeader && pageMatches < 2) {
      inToc = false;
    }
  }

  return entries.length >= 2 ? entries.join('\n') : '';
}

async function processBook(book) {
  const driveId = extractDriveId(book.driveUrl);
  if (!driveId) return { status: 'no-drive' };

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 25000);
  let res;
  try {
    res = await fetch(`https://drive.google.com/uc?export=download&id=${encodeURIComponent(driveId)}`, {
      redirect: 'follow',
      headers: { 'User-Agent': 'Mozilla/5.0' },
      signal: controller.signal,
    });
  } catch {
    return { status: 'fetch-err' };
  } finally {
    clearTimeout(timer);
  }

  if (!res.ok) return { status: 'http-err' };
  const ct = res.headers.get('content-type') || '';
  if (ct.includes('text/html')) return { status: 'html-gate' };
  const cl = Number(res.headers.get('content-length') || 0);
  if (cl > MAX_PDF_BYTES) return { status: 'too-big' };

  const ab = await res.arrayBuffer();
  if (ab.byteLength > MAX_PDF_BYTES) return { status: 'too-big' };

  const loadingTask = pdfjsLib.getDocument({
    data: new Uint8Array(ab),
    isEvalSupported: false,
    verbosity: 0,
  });

  try {
    const pdf = await loadingTask.promise;
    const numPages = pdf.numPages || 0;

    let toc = await extractOutline(pdf);
    let source = 'outline';
    if (!toc) {
      toc = await extractPrintedToc(pdf);
      source = 'printed';
    }

    const patch = {};
    if (toc) patch.toc = toc;
    if (!book.pages && numPages > 0) patch.pages = numPages;

    if (Object.keys(patch).length > 0) {
      await patchBook(book.id, patch);
    }

    return {
      status: toc ? `toc-${source}` : 'no-toc',
      lines: toc ? toc.split('\n').length : 0,
      pages: numPages,
    };
  } catch {
    return { status: 'pdf-err' };
  } finally {
    try {
      await loadingTask.destroy();
    } catch {
      // ignore
    }
  }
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
  console.log('Loading books from Firestore...');
  const all = await listAllBooks();
  const missing = all.filter((b) => !b.toc.trim() && b.driveUrl);
  const targets = LIMIT > 0 ? missing.slice(0, LIMIT) : missing;
  console.log(`Total: ${all.length} | Missing TOC with Drive URL: ${missing.length} | Processing: ${targets.length}`);

  const stats = {};
  let processed = 0;
  let tocAdded = 0;

  await runPool(targets, CONCURRENCY, async (book) => {
    const res = await processBook(book);
    stats[res.status] = (stats[res.status] || 0) + 1;
    processed += 1;
    if (res.status.startsWith('toc-')) {
      tocAdded += 1;
      console.log(`  [TOC ${tocAdded}] #${book.id} "${book.title.slice(0, 42)}" (${res.status}, ${res.lines} chapters)`);
      if (tocAdded % 40 === 0) {
        await bumpCatalogRev();
      }
    }
    if (processed % 50 === 0 || processed === targets.length) {
      console.log(`Progress: ${processed}/${targets.length} | TOC found: ${tocAdded} |`, stats);
    }
  });

  if (tocAdded > 0) {
    await bumpCatalogRev();
  }
  console.log('\n=== TOC EXTRACTION SUMMARY ===');
  console.log({ processed, tocAdded, stats });
}

main().catch((err) => {
  console.error('Fatal error:', err);
  process.exit(1);
});
