export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const MAX_HTML_BYTES = 1_500_000;

function isPrivateHost(hostname) {
  const h = hostname.toLowerCase();
  if (
    h === 'localhost' ||
    h === '127.0.0.1' ||
    h === '::1' ||
    h === '0.0.0.0' ||
    h.endsWith('.local') ||
    h.endsWith('.internal')
  ) {
    return true;
  }
  // Private IPv4 ranges: 10.x, 172.16-31.x, 192.168.x, 169.254.x
  if (/^(10\.|192\.168\.|169\.254\.|127\.)/.test(h)) return true;
  const m172 = h.match(/^172\.(\d+)\./);
  if (m172 && Number(m172[1]) >= 16 && Number(m172[1]) <= 31) return true;
  return false;
}

function decodeHtmlEntities(str) {
  return str
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_, n) => {
      const code = Number(n);
      return Number.isFinite(code) ? String.fromCodePoint(code) : '';
    })
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
      const code = parseInt(hex, 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : '';
    });
}

function extractReadableText(html) {
  const titleMatch =
    html.match(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i) ||
    html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const title = titleMatch ? decodeHtmlEntities(titleMatch[1]).replace(/\s+/g, ' ').trim() : '';

  // Prefer <article> or <main> if present and substantial
  const articleMatch = html.match(/<article\b[^>]*>([\s\S]*?)<\/article>/i);
  const mainMatch = html.match(/<main\b[^>]*>([\s\S]*?)<\/main>/i);
  let scope = html;
  if (articleMatch && articleMatch[1].length > 400) {
    scope = articleMatch[1];
  } else if (mainMatch && mainMatch[1].length > 400) {
    scope = mainMatch[1];
  }

  // Strip non-content blocks
  scope = scope
    .replace(/<(script|style|noscript|svg|iframe|nav|footer|aside|form|button)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ');

  // Convert block tags into paragraph breaks
  scope = scope
    .replace(/<\/(p|div|h1|h2|h3|h4|h5|h6|li|blockquote|section|tr)>/gi, '\n\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, ' ');

  const decoded = decodeHtmlEntities(scope);
  const paragraphs = decoded
    .split(/\n{2,}/)
    .map((p) => p.replace(/[ \t]+/g, ' ').replace(/\n+/g, ' ').trim())
    .filter((p) => p.length >= 20);

  return {
    title,
    text: paragraphs.join('\n\n'),
  };
}

export async function POST(request) {
  let body;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: 'รูปแบบข้อมูลไม่ถูกต้อง' }, { status: 400 });
  }

  const rawUrl = String(body?.url ?? '').trim();
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return Response.json({ error: 'ลิงก์ไม่ถูกต้อง กรุณาใส่ลิงก์ที่ขึ้นต้นด้วย https://' }, { status: 400 });
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return Response.json({ error: 'รองรับเฉพาะลิงก์ http หรือ https เท่านั้น' }, { status: 400 });
  }
  if (isPrivateHost(parsed.hostname)) {
    return Response.json({ error: 'ไม่สามารถดึงเนื้อหาจากที่อยู่นี้ได้' }, { status: 400 });
  }

  if (/(^|\.)(facebook|fb|instagram|x|twitter)\.com$/i.test(parsed.hostname)) {
    return Response.json(
      {
        error:
          'โพสต์จาก Facebook / โซเชียลมีเดียจะบล็อกการดึงอัตโนมัติ กรุณาก๊อปปี้ข้อความจากโพสต์แล้ววางลงช่องด้านล่างได้เลยครับ',
      },
      { status: 422 },
    );
  }

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12000);
    const res = await fetch(parsed.toString(), {
      signal: controller.signal,
      headers: {
        'User-Agent':
          'Mozilla/5.0 (compatible; AlMaktabahReader/1.0; +https://al-maktabah.local)',
        Accept: 'text/html,application/xhtml+xml',
        'Accept-Language': 'th,en;q=0.9,ar;q=0.8',
      },
      redirect: 'follow',
    });
    clearTimeout(timer);

    if (!res.ok) {
      return Response.json(
        { error: `เปิดหน้าเว็บไม่สำเร็จ (รหัส ${res.status}) แนะนำให้ก๊อปปี้ข้อความมาวางโดยตรงครับ` },
        { status: 422 },
      );
    }

    const contentType = res.headers.get('content-type') || '';
    if (!contentType.includes('text/html') && !contentType.includes('application/xhtml')) {
      return Response.json(
        { error: 'ลิงก์นี้ไม่ใช่หน้าบทความเว็บ กรุณาก๊อปปี้ข้อความมาวางโดยตรงครับ' },
        { status: 422 },
      );
    }

    const html = (await res.text()).slice(0, MAX_HTML_BYTES);
    const { title, text } = extractReadableText(html);

    if (!text || text.length < 40) {
      return Response.json(
        { error: 'ดึงเนื้อหาจากหน้านี้ไม่ได้ (อาจต้องล็อกอินหรือโหลดด้วย JavaScript) กรุณาก๊อปปี้ข้อความมาวางแทนครับ' },
        { status: 422 },
      );
    }

    return Response.json({
      title,
      text: text.slice(0, 30000),
      sourceUrl: parsed.toString(),
    });
  } catch (error) {
    console.error('Article extract error:', error);
    return Response.json(
      { error: 'ไม่สามารถดึงบทความจากลิงก์นี้ได้ กรุณาก๊อปปี้ข้อความมาวางโดยตรงครับ' },
      { status: 422 },
    );
  }
}
