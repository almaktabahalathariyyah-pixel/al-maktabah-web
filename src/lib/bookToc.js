/**
 * Helpers for parsing and formatting a book's Table of Contents (`toc`).
 *
 * Stored as a plain multiline string in Firestore so admins can paste or edit
 * chapters effortlessly without a complex nested editor. Supported formats:
 *   - "บทที่ 1: ความหมายของเตาฮีด | 12"
 *   - "บทที่ 1: ความหมายของเตาฮีด - หน้า 12"
 *   - "บทที่ 1: ความหมายของเตาฮีด .... 12"
 *   - "บทที่ 1: ความหมายของเตาฮีด" (page optional)
 */

export function parseToc(raw) {
  if (!raw) return [];
  const lines = Array.isArray(raw)
    ? raw.map((item) => (typeof item === 'string' ? item : `${item?.title || ''} | ${item?.page || ''}`))
    : String(raw).split(/\r?\n/);

  const entries = [];
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;

    // 1. Pipe format: "Title | 12"
    const pipeMatch = line.match(/^(.+?)\s*\|\s*(?:หน้า|p\.?|page)?\s*(\d+)\s*$/i);
    if (pipeMatch) {
      entries.push({ title: pipeMatch[1].trim(), page: Number(pipeMatch[2]) });
      continue;
    }

    // 2. Dash/dot leader with page: "Title .... 12" or "Title - หน้า 12"
    const leaderMatch = line.match(/^(.+?)(?:\s*[.·…]{2,}\s*|\s*[-–—]\s*(?:หน้า|p\.?|page)\s*)(\d+)\s*$/i);
    if (leaderMatch) {
      entries.push({ title: leaderMatch[1].trim(), page: Number(leaderMatch[2]) });
      continue;
    }

    // 3. Bare title without page number
    entries.push({ title: line, page: null });
  }

  return entries.filter((e) => e.title.length > 0);
}

export function formatTocLines(entries) {
  if (!Array.isArray(entries) || entries.length === 0) return '';
  return entries
    .map((e) => (e.page ? `${e.title} | ${e.page}` : e.title))
    .join('\n');
}
