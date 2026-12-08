/**
 * Helpers for parsing, cleaning, and formatting a book's Table of Contents (`toc`).
 *
 * Also fixes two common PDF-extraction artifacts:
 *   1. Thai PDF Private-Use-Area (PUA) vowel/tone glyphs (`\uF700-\uF71A`)
 *      produced by older Windows/Adobe Thai fonts (e.g. `ความเป\uF712นจริง` -> `ความเป็นจริง`).
 *   2. Internal Microsoft Word hidden bookmarks (`_Hlk...`, `_Toc...`, `_Ref...`,
 *      `OLE_LINK...`, `_GoBack`) that Word exports into PDF outlines.
 */

const THAI_PUA_MAP = {
  '\uF700': '\u0E10', // ฐ
  '\uF701': '\u0E34', // ิ
  '\uF702': '\u0E35', // ี
  '\uF703': '\u0E36', // ึ
  '\uF704': '\u0E37', // ื
  '\uF705': '\u0E48', // ่
  '\uF706': '\u0E49', // ้
  '\uF707': '\u0E4A', // ๊
  '\uF708': '\u0E4B', // ๋
  '\uF709': '\u0E4C', // ์
  '\uF70A': '\u0E48', // ่ (shifted)
  '\uF70B': '\u0E49', // ้ (shifted)
  '\uF70C': '\u0E4A', // ๊ (shifted)
  '\uF70D': '\u0E4B', // ๋ (shifted)
  '\uF70E': '\u0E4C', // ์ (shifted)
  '\uF70F': '\u0E0D', // ญ
  '\uF710': '\u0E31', // ั
  '\uF711': '\u0E4D', // ํ
  '\uF712': '\u0E47', // ็
  '\uF713': '\u0E48', // ่ (high)
  '\uF714': '\u0E49', // ้ (high)
  '\uF715': '\u0E4A', // ๊ (high)
  '\uF716': '\u0E4B', // ๋ (high)
  '\uF717': '\u0E4C', // ์ (high)
  '\uF718': '\u0E38', // ุ
  '\uF719': '\u0E39', // ู
  '\uF71A': '\u0E3A', // ฺ
};

/** Maps Thai PDF Private-Use-Area glyphs back to standard Unicode Thai. */
export function fixThaiPdfPua(str) {
  let out = String(str ?? '').replace(/[\uF700-\uF71A]/g, (ch) => THAI_PUA_MAP[ch] || '');
  // Normalize decomposed Sara Am (นิคหิต + สระอา -> สระอำ)
  out = out.replace(/\u0E4D\u0E32/g, '\u0E33');
  // Strip any remaining unmapped PUA or replacement boxes
  out = out.replace(/[\uE000-\uF8FF\uFFFD]/g, '');
  return out.replace(/\s+/g, ' ').trim();
}

const JUNK_TOC_RE =
  /^(?:—\s*)?(?:_(?:Hlk|Toc|Ref|GoBack|Heading|Bookmark|dx|ftn|edn|MailAutoSig)[A-Za-z0-9_-]*|OLE_LINK\d*|BM_\d+|bkmk_\w+|page\s*\d+|slide\s*\d+|Untitled|\d+)$/i;

/** True when a PDF bookmark title is internal Word/Acrobat metadata rather than a real chapter. */
export function isJunkTocTitle(rawTitle) {
  const title = fixThaiPdfPua(rawTitle).replace(/^—\s*/, '').trim();
  if (title.length < 2) return true;
  if (JUNK_TOC_RE.test(title)) return true;
  // Reject strings that contain no letters from Thai, Arabic, or Latin
  if (!/[\u0E00-\u0E7F\u0600-\u06FFA-Za-z]/.test(title)) return true;
  return false;
}

export function parseToc(raw) {
  if (!raw) return [];
  const lines = Array.isArray(raw)
    ? raw.map((item) => (typeof item === 'string' ? item : `${item?.title || ''} | ${item?.page || ''}`))
    : String(raw).split(/\r?\n/);

  const entries = [];
  for (const rawLine of lines) {
    const line = fixThaiPdfPua(rawLine);
    if (!line) continue;

    let title = '';
    let page = null;

    // 1. Pipe format: "Title | 12"
    const pipeMatch = line.match(/^(.+?)\s*\|\s*(?:หน้า|p\.?|page)?\s*(\d+)\s*$/i);
    if (pipeMatch) {
      title = pipeMatch[1].trim();
      page = Number(pipeMatch[2]);
    } else {
      // 2. Dash/dot leader with page: "Title .... 12" or "Title - หน้า 12"
      const leaderMatch = line.match(/^(.+?)(?:\s*[.·…]{2,}\s*|\s*[-–—]\s*(?:หน้า|p\.?|page)\s*)(\d+)\s*$/i);
      if (leaderMatch) {
        title = leaderMatch[1].trim();
        page = Number(leaderMatch[2]);
      } else {
        title = line;
      }
    }

    if (!isJunkTocTitle(title)) {
      entries.push({ title, page });
    }
  }

  return entries;
}

export function formatTocLines(entries) {
  if (!Array.isArray(entries) || entries.length === 0) return '';
  return entries
    .filter((e) => !isJunkTocTitle(e.title))
    .map((e) => {
      const clean = fixThaiPdfPua(e.title);
      return e.page ? `${clean} | ${e.page}` : clean;
    })
    .join('\n');
}
