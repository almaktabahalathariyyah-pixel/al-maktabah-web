import { resolveReader, tokenFrom, jsonError } from '@/lib/serverAuth';
import { callAiJson } from '@/lib/aiProvider';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const SYSTEM_PROMPT = `คุณคือบรรณารักษ์ผู้เชี่ยวชาญด้านหนังสืออิสลามและตำราวิชาการของห้องสมุด Al-Maktabah Al-Athariyyah
หน้าที่ของคุณคือสร้าง "คำโปรยชวนอ่าน", "คำอธิบายหนังสือ", "แท็กหัวข้อสำคัญ", และ "ระดับผู้อ่าน" เป็นภาษาไทยที่สละสลวย สุภาพ ชวนอ่าน และถูกต้องตามขอบเขตของชื่อเรื่อง ผู้แต่ง และหมวดหมู่ที่ให้มา

กฎสำคัญ:
1. ห้ามแต่งหะดีษ อายะฮ์ หรือข้อเท็จจริงเฉพาะที่ไม่ได้ระบุในข้อมูล
2. ทุกเล่มต้องมีภาษาไทยที่อ่านลื่นไหล ชวนให้คนอยากเปิดอ่าน (แม้ชื่อหนังสือจะเป็นภาษาอาหรับหรืออังกฤษ ให้เขียนคำโปรยและคำอธิบายเป็นภาษาไทย)
3. ตอบกลับเป็น JSON Object ที่มี key ชื่อ "items" เป็น Array เท่านั้น โดยทุก item ต้องมี "id" ตรงกับรายการที่ส่งให้เป๊ะๆ:
{
  "items": [
    {
      "id": "รหัสหนังสือ",
      "teaser": "คำโปรยสั้นๆ ชวนอ่าน 1-2 ประโยค (ไม่เกิน 160 ตัวอักษร)",
      "description": "คำอธิบายเนื้อหา 2-4 ประโยค ว่าเล่มนี้กล่าวถึงเรื่องอะไร สำคัญอย่างไร และเหมาะกับผู้อ่านกลุ่มใด",
      "topics": ["หัวข้อ1", "หัวข้อ2", "หัวข้อ3"],
      "level": "เริ่มต้น | ทั่วไป | เจาะลึก"
    }
  ]
}`;

const VALID_LEVELS = new Set(['เริ่มต้น', 'ทั่วไป', 'เจาะลึก']);

export async function POST(request) {
  try {
    const reader = await resolveReader(tokenFrom(request));
    if (reader.error) return jsonError(reader.error, reader.status);
    if (!reader.isAdmin) return jsonError('เฉพาะผู้ดูแลระบบเท่านั้น', 403);

    const body = await request.json().catch(() => null);
    const books = Array.isArray(body?.books) ? body.books.slice(0, 12) : [];
    if (books.length === 0) {
      return jsonError('ไม่มีรายการหนังสือที่ส่งมา', 400);
    }

    const lines = books.map((b) =>
      JSON.stringify({
        id: String(b?.id ?? ''),
        title: String(b?.title ?? ''),
        author: Array.isArray(b?.author) ? b.author.join(', ') : String(b?.author ?? ''),
        category: String(b?.category ?? ''),
        type: String(b?.type ?? ''),
        language: String(b?.language ?? ''),
      }),
    );

    const { data, provider } = await callAiJson({
      system: SYSTEM_PROMPT,
      prompt: `ช่วยเขียนคำโปรย คำอธิบาย แท็กหัวข้อ และระดับผู้อ่าน สำหรับหนังสือทั้ง ${books.length} เล่มนี้:\n${lines.join('\n')}`,
      temperature: 0.35,
    });

    const items = (Array.isArray(data?.items) ? data.items : []).map((item) => ({
      id: String(item?.id ?? '').trim(),
      teaser: String(item?.teaser ?? '').trim().slice(0, 220),
      description: String(item?.description ?? '').trim(),
      topics: Array.isArray(item?.topics)
        ? item.topics.map((t) => String(t).trim()).filter(Boolean).slice(0, 6)
        : [],
      level: VALID_LEVELS.has(item?.level) ? item.level : 'ทั่วไป',
    }));

    return Response.json({ items, provider });
  } catch (err) {
    return jsonError(err?.message || 'สร้างคำอธิบายด้วย AI ไม่สำเร็จ', err?.status || 500);
  }
}
