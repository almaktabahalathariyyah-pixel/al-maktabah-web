/**
 * Text cleaning, language detection, and smart paragraph chunking for
 * natural-sounding Thai/Arabic/English Text-to-Speech (Facebook posts,
 * web articles, and book previews).
 */

export const TTS_VOICES = [
  {
    id: 'th-TH-PremwadeeNeural',
    label: 'เปรมวดี (หญิง · ไทยธรรมชาติ)',
    shortLabel: 'เปรมวดี (หญิง)',
    lang: 'th',
    gender: 'female',
  },
  {
    id: 'th-TH-NiwatNeural',
    label: 'นิวัฒน์ (ชาย · ไทยนุ่มลึก)',
    shortLabel: 'นิวัฒน์ (ชาย)',
    lang: 'th',
    gender: 'male',
  },
  {
    id: 'ar-SA-HamedNeural',
    label: 'Hamed (ชาย · อาหรับ)',
    shortLabel: 'Hamed (อาหรับ)',
    lang: 'ar',
    gender: 'male',
  },
  {
    id: 'ar-SA-ZariyahNeural',
    label: 'Zariyah (หญิง · อาหรับ)',
    shortLabel: 'Zariyah (อาหรับ)',
    lang: 'ar',
    gender: 'female',
  },
  {
    id: 'en-US-AndrewNeural',
    label: 'Andrew (ชาย · อังกฤษ)',
    shortLabel: 'Andrew (อังกฤษ)',
    lang: 'en',
    gender: 'male',
  },
  {
    id: 'en-US-AriaNeural',
    label: 'Aria (หญิง · อังกฤษ)',
    shortLabel: 'Aria (อังกฤษ)',
    lang: 'en',
    gender: 'female',
  },
];

export const VALID_VOICE_IDS = new Set(TTS_VOICES.map((v) => v.id));

// Unicode emoji & pictograph ranges + variation selectors + ZWJ
const EMOJI_RE =
  /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0E}\u{FE0F}\u{200D}\u{20E3}\u{E0020}-\u{E007F}]/gu;

const URL_RE = /(?:https?:\/\/|www\.)[^\s]+/gi;
const DIVIDER_RE = /^[\s=\-_~*•·▪▫—–│┃╔╗╚╝═─━]+$/gm;
const HASHTAG_RE = /(?:^|\s)#[\p{L}\p{M}\p{N}_]+/gu;

/**
 * Strips social-media clutter (emojis, URLs, hashtags, decorative dividers)
 * while preserving natural paragraph breaks for comfortable listening.
 */
export function cleanArticleText(
  raw,
  { stripEmojis = true, stripUrls = true, stripHashtags = true } = {},
) {
  let text = String(raw ?? '').replace(/\r\n?/g, '\n');

  if (stripUrls) {
    text = text.replace(URL_RE, ' ');
  }
  if (stripEmojis) {
    text = text.replace(EMOJI_RE, ' ');
  }
  if (stripHashtags) {
    text = text.replace(HASHTAG_RE, ' ');
  }

  // Remove decorative divider lines and bullet clutter at line starts
  text = text.replace(DIVIDER_RE, '');
  text = text.replace(/^[ \t]*[•·▪▫►▶▸➤➜➔➤–—*-]+[ \t]*/gm, '');

  // Collapse multiple spaces inside each line, preserve paragraph breaks
  const lines = text
    .split('\n')
    .map((line) => line.replace(/[ \t]{2,}/g, ' ').trim());

  const paragraphs = [];
  let buffer = [];

  for (const line of lines) {
    if (!line) {
      if (buffer.length > 0) {
        paragraphs.push(buffer.join(' '));
        buffer = [];
      }
    } else {
      buffer.push(line);
    }
  }
  if (buffer.length > 0) {
    paragraphs.push(buffer.join(' '));
  }

  return paragraphs.join('\n\n').trim();
}

/**
 * Splits cleaned text into comfortably sized chunks so the first paragraph
 * starts playing within ~1–2 seconds while subsequent chunks preload.
 */
export function splitIntoChunks(cleanedText, maxChars = 480) {
  const rawParagraphs = String(cleanedText ?? '')
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean);

  const chunks = [];

  for (const para of rawParagraphs) {
    if (para.length <= maxChars) {
      chunks.push(para);
      continue;
    }

    // Long paragraph: split cleanly at sentence/clause boundaries or spaces.
    let remaining = para;
    while (remaining.length > maxChars) {
      const slice = remaining.slice(0, maxChars);
      let cut = Math.max(
        slice.lastIndexOf('. '),
        slice.lastIndexOf('? '),
        slice.lastIndexOf('! '),
        slice.lastIndexOf('। '),
        slice.lastIndexOf('؟ '),
        slice.lastIndexOf(' '),
      );
      if (cut < Math.floor(maxChars * 0.45)) {
        cut = maxChars;
      }
      const part = remaining.slice(0, cut).trim();
      if (part) chunks.push(part);
      remaining = remaining.slice(cut).trim();
    }
    if (remaining) chunks.push(remaining);
  }

  return chunks;
}

/**
 * Picks a suitable neural voice for a text snippet when the user chooses
 * automatic language detection.
 */
export function detectPreferredVoice(text, gender = 'female') {
  const sample = String(text ?? '');
  const thai = (sample.match(/[\u0E00-\u0E7F]/g) || []).length;
  const arabic = (sample.match(/[\u0600-\u06FF]/g) || []).length;
  const latin = (sample.match(/[A-Za-z]/g) || []).length;

  if (thai >= arabic && thai >= latin * 0.35 && thai > 0) {
    return gender === 'male' ? 'th-TH-NiwatNeural' : 'th-TH-PremwadeeNeural';
  }
  if (arabic > latin && arabic > 0) {
    return gender === 'male' ? 'ar-SA-HamedNeural' : 'ar-SA-ZariyahNeural';
  }
  if (latin > 0) {
    return gender === 'male' ? 'en-US-AndrewNeural' : 'en-US-AriaNeural';
  }
  return gender === 'male' ? 'th-TH-NiwatNeural' : 'th-TH-PremwadeeNeural';
}

/** Estimates listening time in seconds for Thai/Arabic/English text. */
export function estimateListenSeconds(text, rate = 1) {
  const len = String(text ?? '').replace(/\s+/g, '').length;
  if (!len) return 0;
  // Thai spoken naturally is roughly 12.5 non-space characters per second at 1x.
  const charsPerSec = 12.5 * Math.max(0.5, Math.min(2.5, Number(rate) || 1));
  return Math.max(1, Math.round(len / charsPerSec));
}

export function formatListenTime(seconds) {
  const s = Math.max(0, Math.round(seconds));
  const mins = Math.floor(s / 60);
  const rem = s % 60;
  if (mins === 0) return `${rem} วินาที`;
  if (rem === 0) return `${mins} นาที`;
  return `${mins} นาที ${rem} วินาที`;
}
