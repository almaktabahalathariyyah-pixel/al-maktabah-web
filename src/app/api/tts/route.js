import { MsEdgeTTS, OUTPUT_FORMAT } from 'msedge-tts';
import { VALID_VOICE_IDS } from '@/lib/ttsText';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const MAX_CHARS = 1500;

function formatRate(rate) {
  const num = Number(rate);
  if (!Number.isFinite(num)) return '+0%';
  const clamped = Math.max(0.5, Math.min(2.0, num));
  const pct = Math.round((clamped - 1) * 100);
  return `${pct >= 0 ? '+' : ''}${pct}%`;
}

function formatPitch(pitch) {
  const num = Number(pitch);
  if (!Number.isFinite(num) || num === 0) return '+0Hz';
  const clamped = Math.max(-20, Math.min(20, Math.round(num)));
  return `${clamped >= 0 ? '+' : ''}${clamped}Hz`;
}

/**
 * Maps Thai-Arabic Islamic transliterations (especially phinthu `ฺ` and silent
 * `ฮ์/ฮฺ` endings that Thai TTS mispronounces or splits awkwardly) into natural
 * Thai phonetic spelling — only for audio synthesis, never altering displayed text.
 */
const ISLAMIC_PRONUNCIATION_RULES = [
  [/ศ็อลลัลลอฮุอะลัยฮิวะสัลลัม|ซ็อลลัลลอฮุอะลัยฮิวะสัลลัม|ศอลลัลลอฮุอะลัยฮิวะสัลลัม/g, 'ศ็อลลัลลอฮุ อะลัยฮิ วะสัลลัม'],
  [/อัสสะลามุอะลัยกุม|อัสสลามุอะลัยกุม/g, 'อัสสะลามุ อะลัยกุม'],
  [/วะอะลัยกุมุสสะลาม/g, 'วะอะลัยกุมุส สะลาม'],
  [/ร่อซูลุลลอฮ[์ฺ]?|เราะซูลุลลอฮ[์ฺ]?|รซูลุลลอฮ[์ฺ]?/g, 'เราะซูลุลเลาะ'],
  [/บิสมิลลาฮ[์ฺ]?/g, 'บิสมิลละ'],
  [/อัลฮัมดุลิลลาฮ[์ฺ]?/g, 'อัลฮัมดุลิลละ'],
  [/อินชาอัลลอฮ[์ฺ]?/g, 'อินชาอัลเลาะ'],
  [/มาชาอัลลอฮ[์ฺ]?/g, 'มาชาอัลเลาะ'],
  [/ซุบฮานัลลอฮ[์ฺ]?/g, 'ซุบฮานัลเลาะ'],
  [/อัลลอฮุอักบัร/g, 'อัลลอฮุ อักบัร'],
  [/อัลลอฮ[์ฺ](?![ุูัิีึืเแโใไ])/g, 'อัลเลาะ'],
  [/อัลลอฮ(?=\s|$|[.,!?])/g, 'อัลเลาะ'],
  [/ฟิกฮ[์ฺ]?/g, 'ฟิก'],
  [/หะดีษ|ฮะดีษ|หะดิษ|ฮะดิษ/g, 'หะดีส'],
  [/ซะกาต|ษะกาต/g, 'ซะกาด'],
  [/ฮัจญ[์ฺ]?|หัจญ[์ฺ]?/g, 'ฮัจ'],
  [/อุมเราะฮ[์ฺ]?/g, 'อุมเราะ'],
  [/ซุนนะฮ[์ฺ]?|สุนนะฮ[์ฺ]?/g, 'ซุนนะ'],
  [/บิดอะฮ[์ฺ]?/g, 'บิดอะ'],
  [/อะกีดะฮ[์ฺ]?/g, 'อะกีดะ'],
  [/ชะรีอะฮ[์ฺ]?/g, 'ชะรีอะ'],
  [/เตาบะฮ[์ฺ]?/g, 'เตาบะ'],
  [/ดะอ์วะฮ[์ฺ]?|ดะอฺวะฮ[์ฺ]?/g, 'ดะวะ'],
  [/อัลมักตะบะฮ[์ฺ]?/g, 'อัลมักตะบะ'],
  [/ดุอาอ[์ฺ]?/g, 'ดุอา'],
  [/ศอฮาบะฮ[์ฺ]?|ซอฮาบะฮ[์ฺ]?/g, 'ศอฮาบะ'],
  [/นิกาห[์ฺ]?|นิกาฮ[์ฺ]?/g, 'นิกะ'],
  [/วะฮาบี/g, 'วะฮาบี'],
  // Strip stray Thai phinthu (ฺ) which breaks Thai TTS word segmentation
  [/\u0E3A/g, ''],
];

function applyPronunciationLexicon(text) {
  let out = text;
  for (const [pattern, replacement] of ISLAMIC_PRONUNCIATION_RULES) {
    out = out.replace(pattern, replacement);
  }
  return out;
}

function sanitizeForTts(text) {
  const normalized = applyPronunciationLexicon(String(text ?? ''));
  return normalized
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, ' ')
    // Escape XML special characters so SSML stays valid for arbitrary Facebook/web text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/\s+/g, ' ')
    .trim();
}

const FALLBACK_VOICE = {
  'th-TH-PremwadeeNeural': 'th-TH-NiwatNeural',
  'th-TH-NiwatNeural': 'th-TH-PremwadeeNeural',
  'ar-SA-ZariyahNeural': 'ar-SA-HamedNeural',
  'ar-SA-HamedNeural': 'ar-SA-ZariyahNeural',
  'en-US-AriaNeural': 'en-US-AndrewNeural',
  'en-US-AndrewNeural': 'en-US-AriaNeural',
};

async function synthesizeOnce(text, voice, rate, pitch) {
  let tts;
  try {
    tts = new MsEdgeTTS();
    await tts.setMetadata(voice, OUTPUT_FORMAT.AUDIO_24KHZ_48KBITRATE_MONO_MP3);

    const { audioStream } = tts.toStream(text, { rate, pitch });

    const chunks = [];
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error('TTS timeout'));
      }, 20000);

      audioStream.on('data', (chunk) => {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      });
      audioStream.on('end', () => {
        clearTimeout(timer);
        resolve();
      });
      audioStream.on('error', (err) => {
        clearTimeout(timer);
        reject(err);
      });
    });

    const audioBuffer = Buffer.concat(chunks);
    if (!audioBuffer.length) {
      throw new Error('Empty audio buffer');
    }
    return audioBuffer;
  } finally {
    try {
      tts?.close?.();
    } catch {
      // ignore close errors
    }
  }
}

export async function POST(request) {
  let body;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: 'รูปแบบข้อมูลไม่ถูกต้อง' }, { status: 400 });
  }

  const text = sanitizeForTts(body?.text);
  if (!text) {
    return Response.json({ error: 'กรุณาใส่ข้อความที่ต้องการให้ระบบอ่าน' }, { status: 400 });
  }
  if (text.length > MAX_CHARS) {
    return Response.json(
      { error: `ข้อความต่อท่อนยาวเกิน ${MAX_CHARS} ตัวอักษร` },
      { status: 400 },
    );
  }

  const requestedVoice = VALID_VOICE_IDS.has(body?.voice)
    ? body.voice
    : 'th-TH-NiwatNeural';
  const rate = formatRate(body?.rate ?? 1);
  const pitch = formatPitch(body?.pitch ?? 0);

  const candidates = [requestedVoice];
  if (FALLBACK_VOICE[requestedVoice]) {
    candidates.push(FALLBACK_VOICE[requestedVoice]);
  }

  let lastError = null;
  for (const voice of candidates) {
    try {
      const audioBuffer = await synthesizeOnce(text, voice, rate, pitch);
      return new Response(audioBuffer, {
        status: 200,
        headers: {
          'Content-Type': 'audio/mpeg',
          'Content-Length': String(audioBuffer.length),
          'X-TTS-Voice': voice,
          'Cache-Control': 'private, max-age=3600',
        },
      });
    } catch (error) {
      lastError = error;
      console.warn(`Neural TTS failed for ${voice}, trying fallback if available:`, error?.message || error);
    }
  }

  console.error('Neural TTS error (all candidates failed):', lastError);
  return Response.json(
    { error: 'เชื่อมต่อระบบเสียงธรรมชาติไม่สำเร็จ กรุณาลองใหม่อีกครั้ง' },
    { status: 502 },
  );
}
