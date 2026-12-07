import { resolveReader, tokenFrom, jsonError } from '@/lib/serverAuth';
import { callAiJson } from '@/lib/aiProvider';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const SYSTEM_PROMPT = `คุณคือบรรณารักษ์ผู้เชี่ยวชาญด้านหนังสืออิสลามและตำราวิชาการ (Al-Maktabah Al-Athariyyah)
หน้าที่ของคุณคือช่วยเขียนคำพรีวิวชวนอ่าน คำอธิบาย แท็กหัวข้อ ระดับผู้อ่าน และสารบัญ (ถ้ามีข้อมูลในตัวอย่างเนื้อหา) เป็นภาษาไทยที่สละสลวย สุภาพ ชวนติดตาม และถูกต้องตามข้อมูลจริง

กฎสำคัญ:
1. ห้ามแต่งหะดีษ อายะฮ์ หรือข้อมูลที่ไม่ปรากฏจริง
2. ถ้ามีตัวอย่างข้อความจาก PDF ให้ยึดตามเนื้อหานั้นเป็นหลัก หากไม่มีให้วิเคราะห์อย่างระมัดระวังจากชื่อเรื่อง ผู้แต่ง และหมวดหมู่
3. ตอบกลับเป็น JSON เท่านั้น ตามโครงสร้างนี้:
{
  "teaser": "คำโปรยสั้นๆ ชวนอ่าน 1-2 ประโยค (ไม่เกิน 180 ตัวอักษร)",
  "description": "คำอธิบายเนื้อหาหนังสือ 1-2 ย่อหน้า ว่าเล่มนี้พูดถึงอะไร จุดเด่นคืออะไร และเหมาะกับผู้อ่านกลุ่มไหน",
  "topics": ["หัวข้อ1", "หัวข้อ2", "หัวข้อ3"],
  "level": "เริ่มต้น | ทั่วไป | เจาะลึก",
  "toc": "ถ้าพบสารบัญในตัวอย่างเนื้อหา ให้เขียนบรรทัดละ 1 บท รูปแบบ 'ชื่อบท | เลขหน้า' ถ้าไม่พบให้ส่งสตริงว่าง ''"
}`;

export async function POST(request) {
  try {
    const reader = await resolveReader(tokenFrom(request));
    if (reader.error) return jsonError(reader.error, reader.status);
    if (!reader.isAdmin) return jsonError('เฉพาะผู้ดูแลระบบเท่านั้น', 403);

    const body = await request.json().catch(() => null);
    const title = String(body?.title ?? '').trim();
    if (!title) {
      return jsonError('กรุณากรอกชื่อหนังสือก่อนให้ AI ช่วยเขียนคำพรีวิว', 400);
    }

    const author = Array.isArray(body?.author)
      ? body.author.join(', ')
      : String(body?.author ?? '').trim();
    const category = String(body?.category ?? '').trim();
    const language = String(body?.language ?? '').trim();
    const type = String(body?.type ?? '').trim();
    const sampleText = String(body?.sampleText ?? '').trim().slice(0, 4500);

    const userPrompt = [
      `ชื่อหนังสือ: ${title}`,
      author && `ผู้แต่ง: ${author}`,
      category && `หมวดหมู่: ${category}`,
      type && `ประเภท: ${type}`,
      language && `ภาษา: ${language}`,
      sampleText && `\nตัวอย่างข้อความจากหน้าแรกๆ ของไฟล์ PDF:\n"""\n${sampleText}\n"""`,
    ]
      .filter(Boolean)
      .join('\n');

    const { data, provider } = await callAiJson({
      system: SYSTEM_PROMPT,
      prompt: userPrompt,
      temperature: 0.35,
    });

    const validLevels = new Set(['เริ่มต้น', 'ทั่วไป', 'เจาะลึก']);
    const topics = Array.isArray(data?.topics)
      ? data.topics.map((t) => String(t).trim()).filter(Boolean).slice(0, 8)
      : [];

    return Response.json({
      teaser: String(data?.teaser ?? '').trim().slice(0, 220),
      description: String(data?.description ?? '').trim(),
      topics,
      level: validLevels.has(data?.level) ? data.level : 'ทั่วไป',
      toc: String(data?.toc ?? '').trim(),
      provider,
    });
  } catch (err) {
    return jsonError(err?.message || 'สร้างคำพรีวิวด้วย AI ไม่สำเร็จ', err?.status || 500);
  }
}
