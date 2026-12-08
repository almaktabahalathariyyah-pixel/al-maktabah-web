/**
 * Fetches 10 more authentic Salafi da'wah articles from SalafiSounds.com,
 * Daar us Sunnah (dusunnah.com), and IslamHouse.com (Thai), formats/translates
 * them into natural Thai 3-column A4 landscape trifold PDFs + portrait cover JPGs
 * + combined collection bundles, and writes `tmp/more-salafi-manifest.json`.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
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
const GROQ_KEY = (process.env.GROQ_API_KEY || '').trim();
if (!GROQ_KEY) throw new Error('Missing GROQ_API_KEY in .env.local');

const EDGE_EXE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const PDF_DIR = path.resolve('public/pamphlets/pdf');
const ASSET_DIR = path.resolve('public/pamphlets/assets');
const TMP_DIR = path.join(os.tmpdir(), 'al-maktabah-pamphlets-more');
fs.mkdirSync(PDF_DIR, { recursive: true });
fs.mkdirSync(ASSET_DIR, { recursive: true });
fs.mkdirSync(TMP_DIR, { recursive: true });

const ITEMS = [
  // SalafiSounds.com (5)
  {
    num: '40',
    source: 'wp',
    apiUrl: 'https://salafisounds.com/wp-json/wp/v2/posts/13080?_fields=id,link,title,content',
    slug: '40-importance-of-tawhid-uluhiyyah',
    titleThOverride: 'ความสำคัญของเตาฮีด อัล-อุลูฮียะฮ์ (การให้เอกภาพแด่อัลลอฮ์ในอิบาดะฮ์)',
    authorTh: 'ชัยค์ อบู ฟุฎ็อยล์ อับดุรร่อกีบ',
    category: 'aqeedah',
    collection: 'SalafiSounds · ฉบับแปลไทย',
    brandLabel: 'SALAFISOUNDS · DAʿWAH',
    accent: '#0d6352',
    bgGrad: 'linear-gradient(155deg, #06221c 0%, #0d473b 60%, #156e5c 100%)',
  },
  {
    num: '41',
    source: 'wp',
    apiUrl: 'https://salafisounds.com/wp-json/wp/v2/posts/13065?_fields=id,link,title,content',
    slug: '41-nullifiers-of-islam',
    titleThOverride: 'คำอธิบายสิ่งที่ทำให้ความเป็นอิสลามเป็นโมฆะ 10 ประการ',
    authorTh: 'ชัยค์ อบู อิดรีส มุฮัมมัด คาน',
    category: 'aqeedah',
    collection: 'SalafiSounds · ฉบับแปลไทย',
    brandLabel: 'SALAFISOUNDS · DAʿWAH',
    accent: '#7a2335',
    bgGrad: 'linear-gradient(155deg, #260910 0%, #561724 60%, #852539 100%)',
  },
  {
    num: '42',
    source: 'wp',
    apiUrl: 'https://salafisounds.com/wp-json/wp/v2/posts/13087?_fields=id,link,title,content',
    slug: '42-dispraise-of-kibr-arrogance',
    titleThOverride: 'การตำหนิความหยิ่งยโส (กิบร์) และความโอหังในอิสลาม',
    authorTh: 'ชัยค์ อบู ฟุฎ็อยล์ อับดุรร่อกีบ',
    category: 'society',
    collection: 'SalafiSounds · ฉบับแปลไทย',
    brandLabel: 'SALAFISOUNDS · DAʿWAH',
    accent: '#593373',
    bgGrad: 'linear-gradient(155deg, #1a0d24 0%, #3d2152 60%, #613680 100%)',
  },
  {
    num: '43',
    source: 'wp',
    apiUrl: 'https://salafisounds.com/wp-json/wp/v2/posts/13059?_fields=id,link,title,content',
    slug: '43-ten-levels-of-believers',
    titleThOverride: '10 ระดับและคุณลักษณะของผู้ศรัทธาชายและหญิงในอัลกุรอาน',
    authorTh: 'อบู รุกอยยะฮ์ ซัยด์',
    category: 'general',
    collection: 'SalafiSounds · ฉบับแปลไทย',
    brandLabel: 'SALAFISOUNDS · DAʿWAH',
    accent: '#1a5375',
    bgGrad: 'linear-gradient(155deg, #071c29 0%, #123c57 60%, #1d5d85 100%)',
  },
  {
    num: '44',
    source: 'wp',
    apiUrl: 'https://salafisounds.com/wp-json/wp/v2/posts/13074?_fields=id,link,title,content',
    slug: '44-hospital-bed-return-to-allah',
    titleThOverride: 'บนเตียงคนไข้: สัจธรรมที่เราทุกคนต้องกลับคืนสู่อัลลอฮ์',
    authorTh: 'SalafiSounds.com',
    category: 'general',
    collection: 'SalafiSounds · ฉบับแปลไทย',
    brandLabel: 'SALAFISOUNDS · DAʿWAH',
    accent: '#3b4a5e',
    bgGrad: 'linear-gradient(155deg, #10161f 0%, #273342 60%, #3f5269 100%)',
  },
  // Daar us Sunnah (1)
  {
    num: '45',
    source: 'wp',
    apiUrl: 'https://dusunnah.com/wp-json/wp/v2/posts/7382?_fields=id,link,title,content',
    slug: '45-tales-of-tawbah-repentance',
    titleThOverride: 'เรื่องราวของผู้กลับตัวเตาบะฮ์: ประตูแห่งความเมตตาที่ยังเปิดอยู่เสมอ',
    authorTh: 'ชัยค์ อบู ฮะกีม บิลาล เดวิส',
    category: 'general',
    collection: 'Daar us Sunnah · ฉบับแปลไทย',
    brandLabel: 'DAAR US SUNNAH · DAʿWAH',
    accent: '#236341',
    bgGrad: 'linear-gradient(155deg, #092014 0%, #16472d 60%, #247349 100%)',
  },
  // IslamHouse Thai (4)
  {
    num: '46',
    source: 'islamhouse',
    itemId: 2845336,
    slug: '46-who-created-you-and-why',
    titleThOverride: 'คุณเคยถามตัวเองบ้างไหม? ใครเป็นผู้สร้างคุณ และสร้างมาเพื่ออะไร?',
    titleEn: 'Who Created You and Why?',
    authorTh: 'IslamHouse (ภาษาไทย)',
    category: 'interfaith',
    collection: 'IslamHouse · คู่มือดะอ์วะฮ์ไทย',
    brandLabel: 'ISLAMHOUSE · DAʿWAH',
    accent: '#185c6b',
    bgGrad: 'linear-gradient(155deg, #071e24 0%, #10424d 60%, #1a697a 100%)',
  },
  {
    num: '47',
    source: 'islamhouse',
    itemId: 2839686,
    slug: '47-virtues-and-rights-of-sahabah',
    titleThOverride: 'ความประเสริฐของบรรดาเศาะฮาบะฮ์และสิทธิ์ของพวกเขา',
    titleEn: 'The Virtues and Rights of the Companions (Sahabah)',
    authorTh: 'IslamHouse (ภาษาไทย)',
    category: 'aqeedah',
    collection: 'IslamHouse · คู่มือดะอ์วะฮ์ไทย',
    brandLabel: 'ISLAMHOUSE · DAʿWAH',
    accent: '#7a5216',
    bgGrad: 'linear-gradient(155deg, #241606 0%, #52350e 60%, #825517 100%)',
  },
  {
    num: '48',
    source: 'islamhouse',
    itemId: 2839684,
    slug: '48-prayer-of-the-prophet',
    titleThOverride: 'ลักษณะการละหมาดของท่านนบีมุฮัมมัด ﷺ ตามแบบฉบับซุนนะฮ์',
    titleEn: 'The Prayer of the Prophet ﷺ',
    authorTh: 'IslamHouse (ภาษาไทย)',
    category: 'worship',
    collection: 'IslamHouse · คู่มือดะอ์วะฮ์ไทย',
    brandLabel: 'ISLAMHOUSE · DAʿWAH',
    accent: '#0f6b47',
    bgGrad: 'linear-gradient(155deg, #052418 0%, #0d4d34 60%, #167a52 100%)',
  },
  {
    num: '49',
    source: 'islamhouse',
    itemId: 2839683,
    slug: '49-wudu-ghusl-tayammum-salah',
    titleThOverride: 'คู่มืออาบน้ำละหมาด อาบน้ำฆุสลฺ ตะยัมมุม และวิธีการละหมาด',
    titleEn: 'Guide to Wudu, Ghusl, Tayammum and Salah',
    authorTh: 'IslamHouse (ภาษาไทย)',
    category: 'worship',
    collection: 'IslamHouse · คู่มือดะอ์วะฮ์ไทย',
    brandLabel: 'ISLAMHOUSE · DAʿWAH',
    accent: '#28527a',
    bgGrad: 'linear-gradient(155deg, #0b1926 0%, #1b3a57 60%, #2b5d8a 100%)',
  },
];

function stripHtml(html) {
  return String(html || '')
    .replace(/<(script|style|noscript|figure|iframe)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<\/(p|div|h1|h2|h3|h4|li|blockquote)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#8217;|&#8216;|&rsquo;|&lsquo;/gi, "'")
    .replace(/&#8220;|&#8221;|&rdquo;|&ldquo;/gi, '"')
    .replace(/&#8211;|&#8212;|&mdash;|&ndash;/gi, '—')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

const SYSTEM_PROMPT = `คุณคือนักแปลและบรรณาธิการแผ่นพับดะอ์วะฮ์อิสลามแนวทางสะละฟีมืออาชีพ
หน้าที่ของคุณคือแปลหรือเรียบเรียงบทความต้นฉบับเป็นภาษาไทยที่สละสลวย ถูกต้องตามหลักอัลกุรอานและซุนนะฮ์ตามความเข้าใจของชาวสะลัฟ และจัดลงโครงสร้างแผ่นพับพับ 3 ตอน (A4 หน้า-หลัง)

กฎสำคัญ:
1. ห้ามแต่งหะดีษ อายะฮ์ หรือข้อมูลที่ไม่ถูกต้องตามหลักศาสนา
2. ใช้คำศัพท์อิสลามภาษาไทยที่ถูกต้องเป็นธรรมชาติ (อัลลอฮ์, ท่านนบีมุฮัมมัด ﷺ, อัลกุรอาน, ซุนนะฮ์, เตาฮีด, อะกีดะฮ์, เศาะฮาบะฮ์, อีหม่าน)
3. ตอบกลับเป็น JSON เท่านั้น:
{
  "subtitleTh": "คำโปรยรองใต้ชื่อเรื่องบนหน้าปก (1-2 ประโยค)",
  "introQuote": "อายะฮ์ หะดีษ หรือประโยคสำคัญสั้นๆ จากเรื่องนี้สำหรับวางบนหน้าปก (ไม่เกิน 180 ตัวอักษร)",
  "sections": [
    { "heading": "หัวข้อที่ 1", "paragraphs": ["ย่อหน้า 1", "ย่อหน้า 2"] },
    { "heading": "หัวข้อที่ 2", "paragraphs": ["ย่อหน้า 1", "ย่อหน้า 2"] },
    { "heading": "หัวข้อที่ 3", "paragraphs": ["ย่อหน้า 1", "ย่อหน้า 2"] },
    { "heading": "หัวข้อที่ 4", "paragraphs": ["ย่อหน้า 1", "ย่อหน้า 2"] }
  ],
  "takeaways": ["ข้อคิดสำคัญข้อที่ 1", "ข้อคิดสำคัญข้อที่ 2", "ข้อคิดสำคัญข้อที่ 3"]
}`;

const GROQ_MODELS = ['openai/gpt-oss-120b', 'qwen/qwen3.8-27b', 'openai/gpt-oss-20b'];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function parseLooseJson(raw) {
  const trimmed = String(raw || '').trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : trimmed;
  try {
    return JSON.parse(candidate);
  } catch {
    const a = candidate.indexOf('{');
    const b = candidate.lastIndexOf('}');
    if (a !== -1 && b > a) return JSON.parse(candidate.slice(a, b + 1));
    throw new Error('Invalid JSON');
  }
}

async function generateTrifoldContent(titleTh, titleEn, sourceText) {
  const prompt = `ชื่อเรื่องภาษาไทย: ${titleTh}\nชื่อเรื่องต้นฉบับ: ${titleEn}\n\nเนื้อหาต้นฉบับ:\n"""\n${sourceText.slice(0, 8500)}\n"""\n\nกรุณาแปลและเรียบเรียงเป็นแผ่นพับภาษาไทย 4 หัวข้อหลัก (sections 4 รายการ ย่อหน้าละ 220-320 ตัวอักษร) + ข้อคิดสำคัญ 3 ข้อ ตามโครงสร้าง JSON`;

  for (let round = 0; round < 3; round += 1) {
    for (const model of GROQ_MODELS) {
      try {
        const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${GROQ_KEY}` },
          body: JSON.stringify({
            model,
            messages: [
              { role: 'system', content: SYSTEM_PROMPT },
              { role: 'user', content: prompt },
            ],
            temperature: 0.3,
            max_tokens: 4096,
            response_format: { type: 'json_object' },
          }),
        });
        if (res.status === 429) {
          const wait = Math.min(25, Number(res.headers.get('retry-after')) || 8);
          await sleep(wait * 1000);
          continue;
        }
        const data = await res.json().catch(() => null);
        if (!res.ok) continue;
        const parsed = parseLooseJson(data?.choices?.[0]?.message?.content || '');
        if (Array.isArray(parsed?.sections) && parsed.sections.length >= 3) return parsed;
      } catch (err) {
        console.warn(`  [${model}] ${err.message}`);
      }
    }
    await sleep(4000);
  }
  throw new Error(`Failed for ${titleTh}`);
}

const escapeHtml = (s) =>
  String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function buildHtml({ num, accent, bgGrad, brandLabel, authorTh, collection, titleTh, titleEn, th }) {
  const kanitReg = pathToFileURL(path.resolve('src/app/fonts/kanit/Kanit-Regular.ttf')).href;
  const kanitSemi = pathToFileURL(path.resolve('src/app/fonts/kanit/Kanit-SemiBold.ttf')).href;
  const sarabunReg = pathToFileURL(path.resolve('src/app/fonts/sarabun/Sarabun-Regular.ttf')).href;
  const sarabunSemi = pathToFileURL(path.resolve('src/app/fonts/sarabun/Sarabun-SemiBold.ttf')).href;

  const secs = th.sections.slice(0, 4);
  const s1 = secs[0] || { heading: '', paragraphs: [] };
  const s2 = secs[1] || { heading: '', paragraphs: [] };
  const s3 = secs[2] || { heading: '', paragraphs: [] };
  const s4 = secs[3] || { heading: '', paragraphs: [] };
  const takeaways = (th.takeaways || []).slice(0, 3);

  const renderSec = (sec, idx) => `
    <div class="sec">
      <div class="secNum">0${idx}</div>
      <h2>${escapeHtml(sec.heading)}</h2>
      ${(sec.paragraphs || []).map((p) => `<p>${escapeHtml(p)}</p>`).join('')}
    </div>
  `;

  return `<!doctype html>
<html lang="th"><head><meta charset="utf-8" /><style>
  @font-face { font-family: 'KanitLocal'; src: url('${kanitReg}'); font-weight: 400; }
  @font-face { font-family: 'KanitLocal'; src: url('${kanitSemi}'); font-weight: 600; }
  @font-face { font-family: 'SarabunLocal'; src: url('${sarabunReg}'); font-weight: 400; }
  @font-face { font-family: 'SarabunLocal'; src: url('${sarabunSemi}'); font-weight: 600; }
  @page { size: A4 landscape; margin: 0; }
  * { box-sizing: border-box; }
  html, body { margin: 0; padding: 0; font-family: 'SarabunLocal', sans-serif; color: #16201c; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  .sheet { width: 297mm; height: 210mm; display: grid; grid-template-columns: repeat(3, 1fr); page-break-after: always; overflow: hidden; background: #fff; }
  .sheet:last-child { page-break-after: auto; }
  .panel { position: relative; padding: 13mm 9.5mm 11mm; border-right: 0.3mm dashed rgba(0,0,0,0.14); display: flex; flex-direction: column; overflow: hidden; }
  .panel:last-child { border-right: none; }
  .coverPanel { background: ${bgGrad}; color: #f4faf7; justify-content: space-between; padding: 14mm 10mm 12mm; }
  .coverTop { display: flex; justify-content: space-between; align-items: center; font-family: 'KanitLocal', sans-serif; font-size: 8.5pt; letter-spacing: 0.06em; opacity: 0.85; border-bottom: 0.4mm solid rgba(255,255,255,0.22); padding-bottom: 3.5mm; }
  .coverBadge { padding: 1mm 2.8mm; border-radius: 99px; background: rgba(255,255,255,0.16); font-weight: 600; }
  .coverCenter { margin: auto 0; padding: 6mm 0; }
  .coverTitle { font-family: 'KanitLocal', sans-serif; font-size: 19pt; font-weight: 600; line-height: 1.32; margin: 0 0 4.5mm; color: #fff; }
  .coverSub { font-size: 10.2pt; line-height: 1.65; color: rgba(240,250,246,0.9); margin: 0 0 6mm; }
  .coverQuote { padding: 3.5mm 4.2mm; border-left: 1.1mm solid #5cf0b1; background: rgba(0,0,0,0.24); border-radius: 2mm; font-size: 9.2pt; line-height: 1.6; color: #e2f5ec; }
  .coverFoot { border-top: 0.4mm solid rgba(255,255,255,0.2); padding-top: 3.5mm; font-size: 8.5pt; line-height: 1.5; color: rgba(235,248,242,0.86); }
  .coverFoot strong { display: block; font-family: 'KanitLocal', sans-serif; font-size: 9.5pt; color: #fff; }
  .backPanel { background: #f5f8f6; justify-content: space-between; }
  .takeawayBox { background: #fff; border: 0.35mm solid #d8e3de; border-top: 1.2mm solid ${accent}; border-radius: 2.5mm; padding: 5.5mm 5mm; }
  .takeawayBox h3 { font-family: 'KanitLocal', sans-serif; font-size: 12pt; font-weight: 600; color: ${accent}; margin: 0 0 3.5mm; }
  .takeawayBox ul { margin: 0; padding-left: 4.5mm; }
  .takeawayBox li { font-size: 9.4pt; line-height: 1.62; margin-bottom: 2.8mm; color: #1f2b26; }
  .colophon { margin-top: auto; padding-top: 4mm; border-top: 0.3mm solid #d0dcd7; font-size: 8.2pt; line-height: 1.58; color: #4b5d56; }
  .colophon strong { color: #16201c; }
  .sec { display: flex; flex-direction: column; height: 100%; }
  .secNum { font-family: 'KanitLocal', sans-serif; font-size: 8.5pt; font-weight: 600; color: ${accent}; letter-spacing: 0.08em; margin-bottom: 1.2mm; }
  .sec h2 { font-family: 'KanitLocal', sans-serif; font-size: 13pt; font-weight: 600; line-height: 1.38; color: ${accent}; margin: 0 0 3.5mm; padding-bottom: 2.2mm; border-bottom: 0.5mm solid ${accent}; }
  .sec p { font-size: 9.6pt; line-height: 1.72; margin: 0 0 3.4mm; color: #1e2824; }
  .panelFooter { margin-top: auto; font-size: 7.5pt; color: #7b8c85; display: flex; justify-content: space-between; border-top: 0.25mm solid #e5ece9; padding-top: 2mm; }
</style></head><body>
  <section class="sheet">
    <div class="panel">${renderSec(s4, 4)}<div class="panelFooter"><span>Al-Maktabah Al-Athariyyah</span><span>แผ่นพับ #${escapeHtml(num)}</span></div></div>
    <div class="panel backPanel">
      <div class="takeawayBox"><h3>สรุปข้อคิดสำคัญ</h3><ul>${takeaways.map((t) => `<li>${escapeHtml(t)}</li>`).join('')}</ul></div>
      <div class="colophon"><strong>ต้นฉบับ / แหล่งอ้างอิง:</strong><br/>${escapeHtml(titleEn)}<br/>ผู้เรียบเรียง: ${escapeHtml(authorTh)}<br/>ชุด: ${escapeHtml(collection)}<br/><br/><strong>จัดทำแผ่นพับภาษาไทย:</strong><br/>คลังหนังสืออิสลาม Al-Maktabah Al-Athariyyah<br/><em>อนุญาตให้พิมพ์และแจกจ่ายเพื่อการดะอ์วะฮ์ฟรี</em></div>
    </div>
    <div class="panel coverPanel">
      <div class="coverTop"><span>${escapeHtml(brandLabel)}</span><span class="coverBadge">#${escapeHtml(num)}</span></div>
      <div class="coverCenter">
        <h1 class="coverTitle">${escapeHtml(titleTh)}</h1>
        <p class="coverSub">${escapeHtml(th.subtitleTh)}</p>
        ${th.introQuote ? `<div class="coverQuote">${escapeHtml(th.introQuote)}</div>` : ''}
      </div>
      <div class="coverFoot"><strong>${escapeHtml(authorTh)}</strong>${escapeHtml(collection)} · พร้อมพิมพ์</div>
    </div>
  </section>
  <section class="sheet">
    <div class="panel">${renderSec(s1, 1)}<div class="panelFooter"><span>${escapeHtml(collection)}</span><span>1</span></div></div>
    <div class="panel">${renderSec(s2, 2)}<div class="panelFooter"><span>${escapeHtml(collection)}</span><span>2</span></div></div>
    <div class="panel">${renderSec(s3, 3)}<div class="panelFooter"><span>Al-Maktabah Al-Athariyyah</span><span>3</span></div></div>
  </section>
</body></html>`;
}

async function renderPdfAndCover(htmlPath, pdfPath, coverJpgPath) {
  await execFileAsync(
    EDGE_EXE,
    ['--headless', '--disable-gpu', '--no-pdf-header-footer', `--print-to-pdf=${pdfPath}`, pathToFileURL(htmlPath).href],
    { timeout: 30000 },
  );
  const pyCode = [
    'import sys, pymupdf',
    'doc = pymupdf.open(sys.argv[1])',
    'page = doc[0]; r = page.rect',
    'clip = pymupdf.Rect(r.width * 2 / 3.0, 0, r.width, r.height)',
    'pix = page.get_pixmap(matrix=pymupdf.Matrix(2.0, 2.0), clip=clip, alpha=False)',
    'pix.save(sys.argv[2], jpg_quality=88); doc.close()',
  ].join('; ');
  await execFileAsync('python', ['-c', pyCode, pdfPath, coverJpgPath], { timeout: 20000 });
}

async function mergePdfs(pdfPaths, outPath) {
  const pyCode = 'import sys, pymupdf\nout = pymupdf.open()\nfor p in sys.argv[2:]:\n  s = pymupdf.open(p); out.insert_pdf(s); s.close()\nout.save(sys.argv[1]); out.close()';
  await execFileAsync('python', ['-c', pyCode, outPath, ...pdfPaths], { timeout: 30000 });
}

async function fetchSourceItem(item) {
  if (item.source === 'wp') {
    const res = await fetch(item.apiUrl, { headers: { 'User-Agent': 'Mozilla/5.0' } });
    if (!res.ok) throw new Error(`HTTP ${res.status} on ${item.apiUrl}`);
    const post = await res.json();
    return {
      titleEn: stripHtml(post.title?.rendered || item.titleThOverride),
      text: stripHtml(post.content?.rendered || ''),
      sourceUrl: post.link || item.apiUrl,
    };
  }
  // IslamHouse item API
  const res = await fetch(`https://api3.islamhouse.com/v3/paV29H2gm56kvLPy/main/get-item-details/${item.itemId}/th/json`, {
    headers: { 'User-Agent': 'Mozilla/5.0' },
  });
  const data = await res.json().catch(() => ({}));
  const desc = stripHtml(data.full_description || data.description || item.titleThOverride);
  return {
    titleEn: item.titleEn || item.titleThOverride,
    text: `${item.titleThOverride}\n\n${desc}`,
    sourceUrl: `https://islamhouse.com/th/articles/${item.itemId}`,
  };
}

async function main() {
  const manifest = [];
  const byBundle = { salafisounds: [], islamhouse: [] };

  for (const item of ITEMS) {
    console.log(`\n[${item.num}] Fetching ${item.slug}...`);
    const { titleEn, text, sourceUrl } = await fetchSourceItem(item);
    const th = await generateTrifoldContent(item.titleThOverride, titleEn, text);

    const htmlPath = path.join(TMP_DIR, `${item.slug}.html`);
    const pdfPath = path.join(PDF_DIR, `${item.slug}.pdf`);
    const coverPath = path.join(ASSET_DIR, `${item.num}-cover-bg.jpg`);
    fs.writeFileSync(
      htmlPath,
      buildHtml({ ...item, titleTh: item.titleThOverride, titleEn, th }),
      'utf8',
    );
    await renderPdfAndCover(htmlPath, pdfPath, coverPath);
    console.log(`  OK: ${item.titleThOverride}`);

    if (item.collection.startsWith('SalafiSounds')) byBundle.salafisounds.push(pdfPath);
    if (item.collection.startsWith('IslamHouse')) byBundle.islamhouse.push(pdfPath);

    manifest.push({
      num: item.num,
      slug: item.slug,
      titleTh: item.titleThOverride,
      titleEn,
      author: item.authorTh,
      category: item.category,
      collection: item.collection,
      cover: `/pamphlets/assets/${item.num}-cover-bg.jpg`,
      pdfUrl: `/pamphlets/pdf/${item.slug}.pdf`,
      sourceUrl,
    });
    await sleep(1400);
  }

  if (byBundle.salafisounds.length) {
    await mergePdfs(byBundle.salafisounds, path.join(PDF_DIR, 'salafisounds-trifolds-print.pdf'));
  }
  if (byBundle.islamhouse.length) {
    await mergePdfs(byBundle.islamhouse, path.join(PDF_DIR, 'islamhouse-trifolds-print.pdf'));
  }

  fs.mkdirSync(path.resolve('tmp'), { recursive: true });
  fs.writeFileSync(path.resolve('tmp/more-salafi-manifest.json'), JSON.stringify(manifest, null, 2), 'utf8');
  console.log('\nDONE! Generated 10 more Thai Salafi pamphlets + covers + bundles.');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
