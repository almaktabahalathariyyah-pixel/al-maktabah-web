/**
 * Fetches 6 authentic Salafi scholar articles from AbdurRahman.org (WP REST API),
 * translates them faithfully into natural Thai via Groq, renders print-ready
 * 2-page A4 landscape 3-column trifold PDFs using local Kanit/Sarabun fonts via
 * headless Edge, extracts cover JPGs + combined bundle via PyMuPDF, and saves
 * `tmp/abdurrahman-manifest.json`.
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
const TMP_DIR = path.join(os.tmpdir(), 'al-maktabah-pamphlets-ar');
fs.mkdirSync(PDF_DIR, { recursive: true });
fs.mkdirSync(ASSET_DIR, { recursive: true });
fs.mkdirSync(TMP_DIR, { recursive: true });

const ITEMS = [
  {
    num: '34',
    postId: 444028,
    slug: '34-benefits-from-story-of-yusuf',
    authorTh: 'อิมาม อับดุรเราะห์มาน อัสสะอ์ดีย์',
    category: 'general',
    accent: '#0f5c4d',
    bgGrad: 'linear-gradient(155deg, #06211c 0%, #0d453a 60%, #156e5c 100%)',
  },
  {
    num: '35',
    postId: 435554,
    slug: '35-tafsir-la-ilaha-illallah',
    authorTh: 'ชัยค์ อับดุรร็อซซาก อัลบัดร์',
    category: 'aqeedah',
    accent: '#1b4965',
    bgGrad: 'linear-gradient(155deg, #081822 0%, #13364b 60%, #1e5575 100%)',
  },
  {
    num: '36',
    postId: 435492,
    slug: '36-believers-firm-during-trials',
    authorTh: 'ชัยค์ ศอลิหฺ อัลเฟาซาน',
    category: 'aqeedah',
    accent: '#6b3e1b',
    bgGrad: 'linear-gradient(155deg, #211207 0%, #4b2a11 60%, #78441c 100%)',
  },
  {
    num: '37',
    postId: 434549,
    slug: '37-lowering-gaze-sweetness-of-iman',
    authorTh: 'ชัยค์ อับดุสสะลาม อัชชุวัยอีร์',
    category: 'society',
    accent: '#4a2c6b',
    bgGrad: 'linear-gradient(155deg, #160c21 0%, #341e4d 60%, #55327d 100%)',
  },
  {
    num: '38',
    postId: 435648,
    slug: '38-etiquettes-visiting-prophets-masjid',
    authorTh: 'ชัยค์ อับดุรร็อซซาก อัลบัดร์',
    category: 'worship',
    accent: '#1b633c',
    bgGrad: 'linear-gradient(155deg, #072013 0%, #12462a 60%, #1f7346 100%)',
  },
  {
    num: '39',
    postId: 435641,
    slug: '39-multiple-umrahs-in-one-journey',
    authorTh: 'ชัยค์ อับดุรร็อซซาก อัลบัดร์',
    category: 'worship',
    accent: '#7a3b2e',
    bgGrad: 'linear-gradient(155deg, #24100c 0%, #52261d 60%, #823e30 100%)',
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

const SYSTEM_PROMPT = `คุณคือนักแปลตำราและแผ่นพับศาสนาอิสลามแนวทางสะละฟีมืออาชีพ (ภาษาอังกฤษ/อาหรับ -> ภาษาไทย)
หน้าที่ของคุณคือแปลและเรียบเรียงบทความคำสอนของอุลามาอ์สะลัฟจาก AbdurRahman.org เป็นภาษาไทยที่สละสลวย ถูกต้องตามหลักอะกีดะฮ์และซุนนะฮ์ รักษาหลักฐานจากอัลกุรอานและหะดีษให้แม่นยำ และจัดลงโครงสร้างแผ่นพับพับ 3 ตอน (A4 หน้า-หลัง)

กฎสำคัญ:
1. ห้ามแต่งหะดีษ อายะฮ์ หรือข้อมูลที่ไม่มีในต้นฉบับ
2. ใช้คำศัพท์อิสลามภาษาไทยที่ถูกต้องเป็นธรรมชาติ (เช่น อัลลอฮ์, ท่านนบีมุฮัมมัด ﷺ, อะฮ์ลุสซุนนะฮ์, เตาฮีด, อีหม่าน, ซุนนะฮ์, อิมามอัสสะอ์ดีย์)
3. ตอบกลับเป็น JSON เท่านั้น:
{
  "titleTh": "ชื่อเรื่องภาษาไทยที่กระชับ สละสลวย ชัดเจน",
  "subtitleTh": "คำโปรยรองใต้ชื่อเรื่องบนหน้าปก (1-2 ประโยค)",
  "introQuote": "อายะฮ์ หะดีษ หรือคำกล่าวสำคัญสั้นๆ จากบทความสำหรับวางบนหน้าปก (ไม่เกิน 180 ตัวอักษร)",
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

async function translateToThai(titleEn, articleText) {
  const prompt = `ชื่อเรื่องต้นฉบับ: ${titleEn}\n\nเนื้อหาต้นฉบับจาก AbdurRahman.org:\n"""\n${articleText.slice(0, 9000)}\n"""\n\nกรุณาแปลและเรียบเรียงเป็นแผ่นพับภาษาไทย 4 หัวข้อหลัก + ข้อคิดสำคัญ 3 ข้อ ตามโครงสร้าง JSON`;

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
        if (parsed?.titleTh && Array.isArray(parsed?.sections) && parsed.sections.length >= 3) {
          return parsed;
        }
      } catch (err) {
        console.warn(`  [${model}] ${err.message}`);
      }
    }
    await sleep(4000);
  }
  throw new Error(`Translation failed for ${titleEn}`);
}

const escapeHtml = (s) =>
  String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function buildHtml({ num, accent, bgGrad, authorTh, titleEn, th }) {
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
  .coverTop { display: flex; justify-content: space-between; align-items: center; font-family: 'KanitLocal', sans-serif; font-size: 9pt; letter-spacing: 0.06em; opacity: 0.85; border-bottom: 0.4mm solid rgba(255,255,255,0.22); padding-bottom: 3.5mm; }
  .coverBadge { padding: 1mm 2.8mm; border-radius: 99px; background: rgba(255,255,255,0.16); font-weight: 600; }
  .coverCenter { margin: auto 0; padding: 6mm 0; }
  .coverTitle { font-family: 'KanitLocal', sans-serif; font-size: 19.5pt; font-weight: 600; line-height: 1.32; margin: 0 0 4.5mm; color: #fff; }
  .coverSub { font-size: 10.5pt; line-height: 1.65; color: rgba(240,250,246,0.9); margin: 0 0 6mm; }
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
      <div class="colophon"><strong>ต้นฉบับภาษาอังกฤษ:</strong><br/>${escapeHtml(titleEn)}<br/>อุลามาอ์: ${escapeHtml(authorTh)} (AbdurRahman.org)<br/><br/><strong>แปลและจัดทำแผ่นพับภาษาไทย:</strong><br/>คลังหนังสืออิสลาม Al-Maktabah Al-Athariyyah<br/><em>อนุญาตให้พิมพ์และแจกจ่ายเพื่อการดะอ์วะฮ์ฟรี โดยไม่แก้ไขเนื้อหา</em></div>
    </div>
    <div class="panel coverPanel">
      <div class="coverTop"><span>ABDURRAHMAN.ORG · DAʿWAH</span><span class="coverBadge">#${escapeHtml(num)}</span></div>
      <div class="coverCenter">
        <h1 class="coverTitle">${escapeHtml(th.titleTh)}</h1>
        <p class="coverSub">${escapeHtml(th.subtitleTh)}</p>
        ${th.introQuote ? `<div class="coverQuote">${escapeHtml(th.introQuote)}</div>` : ''}
      </div>
      <div class="coverFoot"><strong>${escapeHtml(authorTh)}</strong>AbdurRahman.org · ฉบับแปลภาษาไทยพร้อมพิมพ์</div>
    </div>
  </section>
  <section class="sheet">
    <div class="panel">${renderSec(s1, 1)}<div class="panelFooter"><span>AbdurRahman.org · อุลามาอ์สะลัฟ</span><span>1</span></div></div>
    <div class="panel">${renderSec(s2, 2)}<div class="panelFooter"><span>AbdurRahman.org · อุลามาอ์สะลัฟ</span><span>2</span></div></div>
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

async function main() {
  const manifest = [];
  const pdfs = [];
  for (const item of ITEMS) {
    console.log(`\n[${item.num}] Fetching AbdurRahman.org post ${item.postId}...`);
    const res = await fetch(`https://abdurrahman.org/wp-json/wp/v2/posts/${item.postId}?_fields=id,link,title,content`, {
      headers: { 'User-Agent': 'Mozilla/5.0' },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status} on ${item.postId}`);
    const post = await res.json();
    const titleEn = stripHtml(post.title?.rendered || '');
    const textEn = stripHtml(post.content?.rendered || '');
    const sourceUrl = post.link || `https://abdurrahman.org/?p=${item.postId}`;

    const th = await translateToThai(titleEn, textEn);
    console.log(`  Thai title: ${th.titleTh}`);

    const htmlPath = path.join(TMP_DIR, `${item.slug}.html`);
    const pdfPath = path.join(PDF_DIR, `${item.slug}.pdf`);
    const coverPath = path.join(ASSET_DIR, `${item.num}-cover-bg.jpg`);
    fs.writeFileSync(htmlPath, buildHtml({ ...item, titleEn, th }), 'utf8');
    await renderPdfAndCover(htmlPath, pdfPath, coverPath);
    pdfs.push(pdfPath);

    manifest.push({
      num: item.num,
      slug: item.slug,
      titleTh: th.titleTh,
      titleEn,
      author: item.authorTh,
      category: item.category,
      collection: 'AbdurRahman.org · อุลามาอ์สะลัฟ',
      cover: `/pamphlets/assets/${item.num}-cover-bg.jpg`,
      pdfUrl: `/pamphlets/pdf/${item.slug}.pdf`,
      sourceUrl,
    });
    await sleep(1600);
  }

  await mergePdfs(pdfs, path.join(PDF_DIR, 'abdurrahman-trifolds-print.pdf'));
  fs.mkdirSync(path.resolve('tmp'), { recursive: true });
  fs.writeFileSync(path.resolve('tmp/abdurrahman-manifest.json'), JSON.stringify(manifest, null, 2), 'utf8');
  console.log('\nDONE! Generated 6 AbdurRahman.org Thai pamphlets + covers + bundle.');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
