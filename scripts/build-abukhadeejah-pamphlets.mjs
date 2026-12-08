/**
 * Fetches 8 authentic Salafi leaflets from AbuKhadeejah.com (WP REST API),
 * translates them faithfully into natural Thai via Groq, renders gorgeous
 * print-ready 2-page A4 landscape 3-column trifold PDFs using local Kanit/Sarabun
 * fonts via headless Microsoft Edge, extracts crisp cover JPGs + combined bundle
 * via PyMuPDF, and saves `tmp/abukhadeejah-manifest.json`.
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
const TMP_DIR = path.join(os.tmpdir(), 'al-maktabah-pamphlets');
fs.mkdirSync(PDF_DIR, { recursive: true });
fs.mkdirSync(ASSET_DIR, { recursive: true });
fs.mkdirSync(TMP_DIR, { recursive: true });

const LEAFLETS = [
  {
    num: '26',
    postId: 18585,
    slug: '26-ahlus-sunnah-and-shiah',
    category: 'aqeedah',
    accent: '#0d6b4e',
    bgGrad: 'linear-gradient(155deg, #06251b 0%, #0d4a35 60%, #146c4e 100%)',
  },
  {
    num: '27',
    postId: 18360,
    slug: '27-when-will-you-truly-submit',
    category: 'general',
    accent: '#1a4f7a',
    bgGrad: 'linear-gradient(155deg, #071b2d 0%, #123a5c 60%, #1d5788 100%)',
  },
  {
    num: '28',
    postId: 18483,
    slug: '28-great-virtues-of-hajj',
    category: 'worship',
    accent: '#8a5a19',
    bgGrad: 'linear-gradient(155deg, #271907 0%, #57380f 60%, #8a5a19 100%)',
  },
  {
    num: '29',
    postId: 15199,
    slug: '29-divine-punishment-causes-and-cure',
    category: 'aqeedah',
    accent: '#7c2432',
    bgGrad: 'linear-gradient(155deg, #280a0f 0%, #581822 60%, #862535 100%)',
  },
  {
    num: '30',
    postId: 12450,
    slug: '30-evil-effects-of-pornography-and-zina',
    category: 'society',
    accent: '#5b2d7a',
    bgGrad: 'linear-gradient(155deg, #1b0b26 0%, #3d1c54 60%, #5f2c82 100%)',
  },
  {
    num: '31',
    postId: 11611,
    slug: '31-christmas-and-islamic-identity',
    category: 'aqeedah',
    accent: '#16606b',
    bgGrad: 'linear-gradient(155deg, #061f24 0%, #0f444d 60%, #196b78 100%)',
  },
  {
    num: '32',
    postId: 9768,
    slug: '32-al-afiyah-wellbeing-and-safety',
    category: 'worship',
    accent: '#1e6b43',
    bgGrad: 'linear-gradient(155deg, #072214 0%, #134a2d 60%, #207548 100%)',
  },
  {
    num: '33',
    postId: 9729,
    slug: '33-coping-with-trials-and-hardships',
    category: 'general',
    accent: '#37476b',
    bgGrad: 'linear-gradient(155deg, #0d1321 0%, #23304c 60%, #3a4f7a 100%)',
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

const SYSTEM_PROMPT = `คุณคือนักแปลหนังสือและแผ่นพับศาสนาอิสลามแนวทางสะละฟีมืออาชีพ (ภาษาอังกฤษ -> ภาษาไทย)
หน้าที่ของคุณคือแปลและเรียบเรียงบทความแผ่นพับดะอ์วะฮ์ของ ชัยค์ อบู เคาะดีญะฮ์ (AbuKhadeejah.com) เป็นภาษาไทยที่สละสลวย ถูกต้องตามหลักอะกีดะฮ์และซุนนะฮ์ รักษาหลักฐานจากอัลกุรอานและหะดีษให้แม่นยำ และจัดลงโครงสร้างแผ่นพับพับ 3 ตอน (A4 หน้า-หลัง)

กฎสำคัญ:
1. ห้ามแต่งหะดีษ อายะฮ์ หรือข้อมูลที่ไม่มีในต้นฉบับ
2. ใช้คำทับศัพท์อิสลามภาษาไทยที่ถูกต้อง (เช่น อัลลอฮ์, ท่านนบีมุฮัมมัด ﷺ, อัลกุรอาน, ซุนนะฮ์, อะกีดะฮ์, เตาฮีด, สะลัฟ, อิมามอันนะวาวีย์)
3. ตอบกลับเป็น JSON เท่านั้น ตามโครงสร้างนี้:
{
  "titleTh": "ชื่อเรื่องภาษาไทยที่กระชับ ชัดเจน และน่าอ่าน",
  "subtitleTh": "คำโปรยรองใต้ชื่อเรื่องบนหน้าปก (1-2 ประโยค)",
  "introQuote": "อายะฮ์ หะดีษ หรือประโยคสำคัญสั้นๆ จากบทความสำหรับวางบนหน้าปก (ไม่เกิน 180 ตัวอักษร)",
  "sections": [
    {
      "heading": "หัวข้อที่ 1",
      "paragraphs": ["ย่อหน้า 1 (ประมาณ 250-350 ตัวอักษร)", "ย่อหน้า 2 (ประมาณ 250-350 ตัวอักษร)"]
    },
    {
      "heading": "หัวข้อที่ 2",
      "paragraphs": ["ย่อหน้า 1", "ย่อหน้า 2"]
    },
    {
      "heading": "หัวข้อที่ 3",
      "paragraphs": ["ย่อหน้า 1", "ย่อหน้า 2"]
    },
    {
      "heading": "หัวข้อที่ 4",
      "paragraphs": ["ย่อหน้า 1", "ย่อหน้า 2"]
    }
  ],
  "takeaways": [
    "ข้อคิดสำคัญข้อที่ 1 (1 ประโยคกระชับ)",
    "ข้อคิดสำคัญข้อที่ 2 (1 ประโยคกระชับ)",
    "ข้อคิดสำคัญข้อที่ 3 (1 ประโยคกระชับ)"
  ]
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

async function translateToThaiTrifold(titleEn, articleText) {
  const prompt = `ชื่อเรื่องต้นฉบับ: ${titleEn}\n\nเนื้อหาต้นฉบับจาก AbuKhadeejah.com:\n"""\n${articleText.slice(0, 9500)}\n"""\n\nกรุณาแปลและเรียบเรียงเป็นแผ่นพับภาษาไทย 4 หัวข้อหลัก (sections 4 รายการ) + ข้อคิดสำคัญ 3 ข้อ (takeaways) ตามโครงสร้าง JSON`;

  for (let round = 0; round < 3; round += 1) {
    for (const model of GROQ_MODELS) {
      try {
        const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${GROQ_KEY}`,
          },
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
          console.log(`  [429 on ${model}] waiting ${wait}s...`);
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

function escapeHtml(s) {
  return String(s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function buildTrifoldHtml({ num, accent, bgGrad, sourceUrl, titleEn, th }) {
  const kanitReg = pathToFileURL(path.resolve('src/app/fonts/kanit/Kanit-Regular.ttf')).href;
  const kanitSemi = pathToFileURL(path.resolve('src/app/fonts/kanit/Kanit-SemiBold.ttf')).href;
  const sarabunReg = pathToFileURL(path.resolve('src/app/fonts/sarabun/Sarabun-Regular.ttf')).href;
  const sarabunSemi = pathToFileURL(path.resolve('src/app/fonts/sarabun/Sarabun-SemiBold.ttf')).href;

  const sections = th.sections.slice(0, 4);
  const s1 = sections[0] || { heading: '', paragraphs: [] };
  const s2 = sections[1] || { heading: '', paragraphs: [] };
  const s3 = sections[2] || { heading: '', paragraphs: [] };
  const s4 = sections[3] || { heading: '', paragraphs: [] };
  const takeaways = (th.takeaways || []).slice(0, 3);

  const renderSection = (sec, index) => `
    <div class="sec">
      <div class="secNum">0${index}</div>
      <h2>${escapeHtml(sec.heading)}</h2>
      ${(sec.paragraphs || []).map((p) => `<p>${escapeHtml(p)}</p>`).join('')}
    </div>
  `;

  return `<!doctype html>
<html lang="th">
<head>
<meta charset="utf-8" />
<style>
  @font-face { font-family: 'KanitLocal'; src: url('${kanitReg}'); font-weight: 400; }
  @font-face { font-family: 'KanitLocal'; src: url('${kanitSemi}'); font-weight: 600; }
  @font-face { font-family: 'SarabunLocal'; src: url('${sarabunReg}'); font-weight: 400; }
  @font-face { font-family: 'SarabunLocal'; src: url('${sarabunSemi}'); font-weight: 600; }

  @page { size: A4 landscape; margin: 0; }
  * { box-sizing: border-box; }
  html, body {
    margin: 0;
    padding: 0;
    font-family: 'SarabunLocal', sans-serif;
    color: #16201c;
    -webkit-print-color-adjust: exact;
    print-color-adjust: exact;
  }

  .sheet {
    width: 297mm;
    height: 210mm;
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    page-break-after: always;
    overflow: hidden;
    background: #ffffff;
  }
  .sheet:last-child { page-break-after: auto; }

  .panel {
    position: relative;
    padding: 13mm 9.5mm 11mm;
    border-right: 0.3mm dashed rgba(0, 0, 0, 0.14);
    display: flex;
    flex-direction: column;
    overflow: hidden;
  }
  .panel:last-child { border-right: none; }

  /* Front Cover Panel (Page 1, Right Panel — standard trifold outside front) */
  .coverPanel {
    background: ${bgGrad};
    color: #f4faf7;
    justify-content: space-between;
    padding: 14mm 10mm 12mm;
  }
  .coverTop {
    display: flex;
    justify-content: space-between;
    align-items: center;
    font-family: 'KanitLocal', sans-serif;
    font-size: 9pt;
    letter-spacing: 0.06em;
    opacity: 0.85;
    border-bottom: 0.4mm solid rgba(255, 255, 255, 0.22);
    padding-bottom: 3.5mm;
  }
  .coverBadge {
    padding: 1mm 2.8mm;
    border-radius: 99px;
    background: rgba(255, 255, 255, 0.16);
    font-weight: 600;
  }
  .coverCenter {
    margin: auto 0;
    padding: 6mm 0;
  }
  .coverTitle {
    font-family: 'KanitLocal', sans-serif;
    font-size: 20pt;
    font-weight: 600;
    line-height: 1.32;
    margin: 0 0 4.5mm;
    color: #ffffff;
  }
  .coverSub {
    font-size: 10.5pt;
    line-height: 1.65;
    color: rgba(240, 250, 246, 0.9);
    margin: 0 0 6mm;
  }
  .coverQuote {
    padding: 3.5mm 4.2mm;
    border-left: 1.1mm solid #5cf0b1;
    background: rgba(0, 0, 0, 0.24);
    border-radius: 2mm;
    font-size: 9.2pt;
    line-height: 1.6;
    color: #e2f5ec;
  }
  .coverFoot {
    border-top: 0.4mm solid rgba(255, 255, 255, 0.2);
    padding-top: 3.5mm;
    font-size: 8.5pt;
    line-height: 1.5;
    color: rgba(235, 248, 242, 0.86);
  }
  .coverFoot strong {
    display: block;
    font-family: 'KanitLocal', sans-serif;
    font-size: 9.5pt;
    color: #ffffff;
  }

  /* Back Panel (Page 1, Center Panel) */
  .backPanel {
    background: #f5f8f6;
    justify-content: space-between;
  }
  .takeawayBox {
    background: #ffffff;
    border: 0.35mm solid #d8e3de;
    border-top: 1.2mm solid ${accent};
    border-radius: 2.5mm;
    padding: 5.5mm 5mm;
  }
  .takeawayBox h3 {
    font-family: 'KanitLocal', sans-serif;
    font-size: 12pt;
    font-weight: 600;
    color: ${accent};
    margin: 0 0 3.5mm;
  }
  .takeawayBox ul {
    margin: 0;
    padding-left: 4.5mm;
  }
  .takeawayBox li {
    font-size: 9.4pt;
    line-height: 1.62;
    margin-bottom: 2.8mm;
    color: #1f2b26;
  }
  .colophon {
    margin-top: auto;
    padding-top: 4mm;
    border-top: 0.3mm solid #d0dcd7;
    font-size: 8.2pt;
    line-height: 1.58;
    color: #4b5d56;
  }
  .colophon strong { color: #16201c; }

  /* Content Panels */
  .sec { display: flex; flex-direction: column; height: 100%; }
  .secNum {
    font-family: 'KanitLocal', sans-serif;
    font-size: 8.5pt;
    font-weight: 600;
    color: ${accent};
    letter-spacing: 0.08em;
    margin-bottom: 1.2mm;
  }
  .sec h2 {
    font-family: 'KanitLocal', sans-serif;
    font-size: 13pt;
    font-weight: 600;
    line-height: 1.38;
    color: ${accent};
    margin: 0 0 3.5mm;
    padding-bottom: 2.2mm;
    border-bottom: 0.5mm solid ${accent};
  }
  .sec p {
    font-size: 9.6pt;
    line-height: 1.72;
    margin: 0 0 3.4mm;
    text-align: left;
    color: #1e2824;
  }
  .panelFooter {
    margin-top: auto;
    font-size: 7.5pt;
    color: #7b8c85;
    display: flex;
    justify-content: space-between;
    border-top: 0.25mm solid #e5ece9;
    padding-top: 2mm;
  }
</style>
</head>
<body>
  <!-- PAGE 1 (Outside): Left = Inside Flap (Section 4), Center = Back Cover, Right = Front Cover -->
  <section class="sheet">
    <div class="panel">
      ${renderSection(s4, 4)}
      <div class="panelFooter">
        <span>Al-Maktabah Al-Athariyyah</span>
        <span>แผ่นพับ #${escapeHtml(num)}</span>
      </div>
    </div>

    <div class="panel backPanel">
      <div class="takeawayBox">
        <h3>สรุปข้อคิดสำคัญ</h3>
        <ul>
          ${takeaways.map((t) => `<li>${escapeHtml(t)}</li>`).join('')}
        </ul>
      </div>

      <div class="colophon">
        <strong>ต้นฉบับภาษาอังกฤษ:</strong><br/>
        ${escapeHtml(titleEn)}<br/>
        ผู้เขียน: ชัยค์ อบู เคาะดีญะฮ์ อับดุลวาฮิด (AbuKhadeejah.com)<br/><br/>
        <strong>แปลและจัดทำแผ่นพับภาษาไทย:</strong><br/>
        คลังหนังสืออิสลาม Al-Maktabah Al-Athariyyah<br/>
        <em>อนุญาตให้พิมพ์และแจกจ่ายเพื่อการดะอ์วะฮ์ฟรี โดยไม่แก้ไขเนื้อหา</em>
      </div>
    </div>

    <div class="panel coverPanel">
      <div class="coverTop">
        <span>AL-MAKTABAH · DAʿWAH</span>
        <span class="coverBadge">#${escapeHtml(num)}</span>
      </div>

      <div class="coverCenter">
        <h1 class="coverTitle">${escapeHtml(th.titleTh)}</h1>
        <p class="coverSub">${escapeHtml(th.subtitleTh)}</p>
        ${th.introQuote ? `<div class="coverQuote">${escapeHtml(th.introQuote)}</div>` : ''}
      </div>

      <div class="coverFoot">
        <strong>ชัยค์ อบู เคาะดีญะฮ์ อับดุลวาฮิด</strong>
        AbuKhadeejah.com · ฉบับแปลภาษาไทยพร้อมพิมพ์
      </div>
    </div>
  </section>

  <!-- PAGE 2 (Inside): Sections 1, 2, 3 -->
  <section class="sheet">
    <div class="panel">
      ${renderSection(s1, 1)}
      <div class="panelFooter">
        <span>ชุดแผ่นพับ Abu Khadeejah (แปลไทย)</span>
        <span>1</span>
      </div>
    </div>
    <div class="panel">
      ${renderSection(s2, 2)}
      <div class="panelFooter">
        <span>ชุดแผ่นพับ Abu Khadeejah (แปลไทย)</span>
        <span>2</span>
      </div>
    </div>
    <div class="panel">
      ${renderSection(s3, 3)}
      <div class="panelFooter">
        <span>Al-Maktabah Al-Athariyyah</span>
        <span>3</span>
      </div>
    </div>
  </section>
</body>
</html>`;
}

async function renderPdfAndCover(htmlPath, pdfPath, coverJpgPath) {
  await execFileAsync(
    EDGE_EXE,
    [
      '--headless',
      '--disable-gpu',
      '--no-pdf-header-footer',
      `--print-to-pdf=${pdfPath}`,
      pathToFileURL(htmlPath).href,
    ],
    { timeout: 30000 },
  );

  // Crop the Front Cover (right 1/3 of Page 1) as a crisp portrait cover JPG
  const pyCode = [
    'import sys, pymupdf',
    'doc = pymupdf.open(sys.argv[1])',
    'page = doc[0]',
    'r = page.rect',
    'clip = pymupdf.Rect(r.width * 2 / 3.0, 0, r.width, r.height)',
    'pix = page.get_pixmap(matrix=pymupdf.Matrix(2.0, 2.0), clip=clip, alpha=False)',
    'pix.save(sys.argv[2], jpg_quality=88)',
    'doc.close()',
  ].join('; ');
  await execFileAsync('python', ['-c', pyCode, pdfPath, coverJpgPath], { timeout: 20000 });
}

async function mergePdfs(pdfPaths, outPath) {
  const pyCode = [
    'import sys, pymupdf',
    'out = pymupdf.open()',
    'for p in sys.argv[2:]:',
    '  src = pymupdf.open(p)',
    '  out.insert_pdf(src)',
    '  src.close()',
    'out.save(sys.argv[1])',
    'out.close()',
  ].join('\n');
  await execFileAsync('python', ['-c', pyCode, outPath, ...pdfPaths], { timeout: 30000 });
}

async function main() {
  const manifest = [];
  const generatedPdfs = [];

  for (const item of LEAFLETS) {
    console.log(`\n[${item.num}] Fetching post ${item.postId} from AbuKhadeejah.com...`);
    const res = await fetch(
      `https://abukhadeejah.com/wp-json/wp/v2/posts/${item.postId}?_fields=id,link,title,content`,
      { headers: { 'User-Agent': 'Mozilla/5.0' } },
    );
    if (!res.ok) throw new Error(`Failed to fetch post ${item.postId}: HTTP ${res.status}`);
    const post = await res.json();
    const titleEn = stripHtml(post.title?.rendered || '');
    const textEn = stripHtml(post.content?.rendered || '');
    const sourceUrl = post.link || `https://abukhadeejah.com/?p=${item.postId}`;

    console.log(`  Translating "${titleEn.slice(0, 60)}" into Thai...`);
    const th = await translateToThaiTrifold(titleEn, textEn);
    console.log(`  Thai title: ${th.titleTh}`);

    const html = buildTrifoldHtml({
      num: item.num,
      accent: item.accent,
      bgGrad: item.bgGrad,
      sourceUrl,
      titleEn,
      th,
    });

    const htmlPath = path.join(TMP_DIR, `${item.slug}.html`);
    const pdfPath = path.join(PDF_DIR, `${item.slug}.pdf`);
    const coverPath = path.join(ASSET_DIR, `${item.num}-cover-bg.jpg`);
    fs.writeFileSync(htmlPath, html, 'utf8');

    console.log(`  Rendering PDF & Cover JPG...`);
    await renderPdfAndCover(htmlPath, pdfPath, coverPath);
    generatedPdfs.push(pdfPath);

    manifest.push({
      num: item.num,
      slug: item.slug,
      titleTh: th.titleTh,
      titleEn,
      author: 'ชัยค์ อบู เคาะดีญะฮ์',
      category: item.category,
      collection: 'Abu Khadeejah · ฉบับแปลไทย',
      cover: `/pamphlets/assets/${item.num}-cover-bg.jpg`,
      pdfUrl: `/pamphlets/pdf/${item.slug}.pdf`,
      sourceUrl,
    });

    await sleep(1800);
  }

  const bundlePath = path.join(PDF_DIR, 'abukhadeejah-trifolds-print.pdf');
  console.log(`\nMerging ${generatedPdfs.length} pamphlets into bundle...`);
  await mergePdfs(generatedPdfs, bundlePath);

  fs.mkdirSync(path.resolve('tmp'), { recursive: true });
  fs.writeFileSync(
    path.resolve('tmp/abukhadeejah-manifest.json'),
    JSON.stringify(manifest, null, 2),
    'utf8',
  );
  console.log('\nDONE! Generated 8 Thai trifold pamphlets + covers + bundle.');
}

main().catch((err) => {
  console.error('Fatal error:', err);
  process.exit(1);
});
