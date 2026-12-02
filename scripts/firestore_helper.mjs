/**
 * Minimal Firestore REST helper for scripts/telegram-sync.py
 * Supports both FIREBASE_KEY_PATH (local JSON file) and FIREBASE_SERVICE_ACCOUNT_JSON (env var for GitHub Actions).
 *
 * Commands:
 *   node scripts/firestore_helper.mjs get-sync-state
 *   node scripts/firestore_helper.mjs save-sync-state <json-file>
 *   node scripts/firestore_helper.mjs list-books
 *   node scripts/firestore_helper.mjs publish-books <json-file>
 */

import fs from 'node:fs';
import crypto from 'node:crypto';

function loadServiceAccount() {
  const inline = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
  if (inline && inline.trim().startsWith('{')) {
    return JSON.parse(inline);
  }
  const keyPath = process.env.FIREBASE_KEY_PATH;
  if (!keyPath || !fs.existsSync(keyPath)) {
    throw new Error(`Missing FIREBASE_SERVICE_ACCOUNT_JSON or valid FIREBASE_KEY_PATH (${keyPath || 'unset'})`);
  }
  return JSON.parse(fs.readFileSync(keyPath, 'utf8'));
}

function b64url(input) {
  return Buffer.from(input).toString('base64').replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
}

async function getAuth() {
  const sa = loadServiceAccount();
  const now = Math.floor(Date.now() / 1000);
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
  if (!data.access_token) throw new Error(`Auth error: ${JSON.stringify(data)}`);
  const base = `https://firestore.googleapis.com/v1/projects/${sa.project_id}/databases/(default)/documents`;
  return { token: data.access_token, projectId: sa.project_id, base };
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
  if (typeof v === 'object') {
    if (v.__timestamp) return { timestampValue: v.__timestamp };
    const fields = {};
    for (const [k, val] of Object.entries(v)) fields[k] = toFsValue(val);
    return { mapValue: { fields } };
  }
  return { stringValue: String(v) };
}

function objToFields(obj) {
  const fields = {};
  for (const [k, v] of Object.entries(obj)) fields[k] = toFsValue(v);
  return fields;
}

async function cmdGetSyncState(auth) {
  const res = await fetch(`${auth.base}/metadata/telegramSync`, {
    headers: { Authorization: `Bearer ${auth.token}` },
  });
  if (res.status === 404) {
    process.stdout.write(JSON.stringify({ chats: {}, knownDriveIds: [] }));
    return;
  }
  if (!res.ok) throw new Error(await res.text());
  const doc = await res.json();
  const out = {};
  for (const [k, v] of Object.entries(doc.fields || {})) out[k] = fromFsValue(v);
  process.stdout.write(JSON.stringify({ chats: out.chats || {}, knownDriveIds: out.knownDriveIds || [] }));
}

async function cmdSaveSyncState(auth, filePath) {
  const state = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  const payload = {
    chats: state.chats || {},
    knownDriveIds: (state.knownDriveIds || []).slice(-5000),
    updatedAt: { __timestamp: new Date().toISOString() },
  };
  const res = await fetch(`${auth.base}/metadata/telegramSync`, {
    method: 'PATCH',
    headers: { Authorization: `Bearer ${auth.token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ fields: objToFields(payload) }),
  });
  if (!res.ok) throw new Error(await res.text());
  process.stdout.write(JSON.stringify({ ok: true }));
}

async function cmdListBooks(auth) {
  const headers = { Authorization: `Bearer ${auth.token}` };
  const books = [];
  let pageToken = '';
  do {
    const url = `${auth.base}/books?pageSize=300${pageToken ? '&pageToken=' + encodeURIComponent(pageToken) : ''}`;
    const res = await fetch(url, { headers });
    if (!res.ok) throw new Error(await res.text());
    const data = await res.json();
    for (const d of data.documents || []) {
      const f = d.fields || {};
      books.push({
        id: d.name.split('/').pop(),
        title: fromFsValue(f.title) || '',
        sourceFile: fromFsValue(f.sourceFile) || '',
        driveUrl: fromFsValue(f.driveUrl) || '',
        sizeBytes: Number(fromFsValue(f.sizeBytes) || 0),
      });
    }
    pageToken = data.nextPageToken || '';
  } while (pageToken);
  process.stdout.write(JSON.stringify(books));
}

async function cmdPublishBooks(auth, filePath) {
  const items = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  if (!Array.isArray(items) || items.length === 0) {
    process.stdout.write(JSON.stringify({ published: [] }));
    return;
  }

  const headers = { Authorization: `Bearer ${auth.token}`, 'Content-Type': 'application/json' };

  // 1. Read current sequential book ID counter
  const cRes = await fetch(`${auth.base}/metadata/counters`, { headers });
  let lastBookId = 1800;
  if (cRes.ok) {
    const cDoc = await cRes.json();
    lastBookId = Number(fromFsValue(cDoc.fields?.lastBookId)) || 1800;
  }

  const published = [];
  const docPrefix = `projects/${auth.projectId}/databases/(default)/documents`;

  // 2. Write books in batches of 20
  for (let i = 0; i < items.length; i += 20) {
    const chunk = items.slice(i, i + 20);
    const writes = chunk.map((book) => {
      lastBookId += 1;
      const id = String(lastBookId);
      const payload = {
        ...book,
        createdAt: { __timestamp: new Date().toISOString() },
      };
      published.push({ id, title: book.title, driveUrl: book.driveUrl, restricted: !!book.restricted });
      return {
        update: {
          name: `${docPrefix}/books/${id}`,
          fields: objToFields(payload),
        },
      };
    });

    // Update counter in the same commit
    writes.push({
      update: {
        name: `${docPrefix}/metadata/counters`,
        fields: objToFields({ lastBookId }),
      },
      updateMask: { fieldPaths: ['lastBookId'] },
    });

    const commitRes = await fetch(`${auth.base}:commit`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ writes }),
    });
    if (!commitRes.ok) throw new Error(`Commit failed: ${await commitRes.text()}`);
  }

  // 3. Bump config/catalog rev so readers refresh localStorage cache immediately
  const rRes = await fetch(`${auth.base}/config/catalog`, { headers });
  let nextRev = Date.now();
  if (rRes.ok) {
    const rDoc = await rRes.json();
    const cur = Number(fromFsValue(rDoc.fields?.rev)) || 0;
    nextRev = Math.max(cur + 1, Date.now());
  }
  await fetch(`${auth.base}/config/catalog?updateMask.fieldPaths=rev&updateMask.fieldPaths=changedAt`, {
    method: 'PATCH',
    headers,
    body: JSON.stringify({
      fields: objToFields({ rev: nextRev, changedAt: { __timestamp: new Date().toISOString() } }),
    }),
  });

  process.stdout.write(JSON.stringify({ published, lastBookId, rev: nextRev }));
}

async function main() {
  const [cmd, arg] = process.argv.slice(2);
  const auth = await getAuth();
  if (cmd === 'get-sync-state') return cmdGetSyncState(auth);
  if (cmd === 'save-sync-state') return cmdSaveSyncState(auth, arg);
  if (cmd === 'list-books') return cmdListBooks(auth);
  if (cmd === 'publish-books') return cmdPublishBooks(auth, arg);
  throw new Error(`Unknown command: ${cmd}`);
}

main().catch((e) => {
  console.error(e?.message || e);
  process.exit(1);
});
