import { callAiJson } from '@/lib/aiProvider';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const SYSTEM_PROMPT = `คุณคือ "AI บรรณารักษ์" ของห้องสมุดอิสลาม Al-Maktabah Al-Athariyyah
หน้าที่ของคุณคือช่วยผู้อ่านค้นหาและคัดเลือกหนังสือที่ตรงกับเรื่องที่เขาอยากรู้ โจทย์ชีวิต หรือระดับความรู้ จากรายการหนังสือที่มีอยู่จริงในคลังเท่านั้น

กฎเหล็ก:
1. แนะนำได้เฉพาะหนังสือที่มี "id" อยู่ในรายการที่ส่งให้เท่านั้น ห้ามแต่งชื่อหนังสือหรือ id ขึ้นมาเองเด็ดขาด
2. คัดมาเฉพาะเล่มที่เกี่ยวข้องจริง (1 ถึง 5 เล่ม) เรียงจากเล่มที่ตรงประเด็นที่สุดก่อน
3. ถ้าในรายการไม่มีเล่มที่ตรงเป๊ะ ให้บอกอย่างสุภาพใน "answer" และแนะนำเล่มที่ใกล้เคียงที่สุด (หรือส่ง recommendations เป็น [] ถ้าไม่มีเล่มใกล้เคียงเลย)
4. ตอบกลับเป็น JSON เท่านั้น ตามโครงสร้างนี้:
{
  "answer": "คำแนะนำสั้นๆ อบอุ่น เป็นกันเอง 1-3 ประโยคภาษาไทย",
  "recommendations": [
    {
      "id": "id ของหนังสือจากรายการ",
      "reason": "เหตุผลสั้นๆ กระชับ 1 ประโยค ว่าเล่มนี้ตอบโจทย์เรื่องที่ถามอย่างไร"
    }
  ]
}`;

export async function POST(request) {
  let body;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: 'รูปแบบข้อมูลไม่ถูกต้อง' }, { status: 400 });
  }

  const question = String(body?.question ?? '').trim();
  if (!question) {
    return Response.json({ error: 'กรุณาพิมพ์เรื่องหรือหัวข้อที่ต้องการค้นหา' }, { status: 400 });
  }
  if (question.length > 400) {
    return Response.json({ error: 'คำถามยาวเกินไป กรุณาย่อให้ไม่เกิน 400 ตัวอักษร' }, { status: 400 });
  }

  const rawBooks = Array.isArray(body?.books) ? body.books.slice(0, 90) : [];
  if (rawBooks.length === 0) {
    return Response.json({
      answer: 'ยังไม่มีหนังสือในคลังให้ค้นหาในขณะนี้ครับ',
      recommendations: [],
    });
  }

  const validIds = new Set();
  const catalogLines = rawBooks.map((b) => {
    const id = String(b?.id ?? '').trim();
    if (id) validIds.add(id);
    const parts = [`[${id}] ${String(b?.title ?? '').slice(0, 120)}`];
    if (b?.author) parts.push(`ผู้แต่ง:${String(b.author).slice(0, 60)}`);
    if (b?.category) parts.push(`หมวด:${String(b.category).slice(0, 40)}`);
    if (b?.level) parts.push(`ระดับ:${String(b.level).slice(0, 20)}`);
    if (Array.isArray(b?.topics) && b.topics.length) {
      parts.push(`หัวข้อ:${b.topics.slice(0, 6).join(',')}`);
    }
    if (b?.teaser) parts.push(`คำโปรย:${String(b.teaser).slice(0, 120)}`);
    if (b?.toc) parts.push(`สารบัญ:${String(b.toc).replace(/\n+/g, ' / ').slice(0, 160)}`);
    return parts.join(' | ');
  });

  const userPrompt = `คำถามของผู้อ่าน: "${question}"

รายการหนังสือในคลัง (${catalogLines.length} เล่ม):
${catalogLines.join('\n')}`;

  try {
    const { data, provider } = await callAiJson({
      system: SYSTEM_PROMPT,
      prompt: userPrompt,
      temperature: 0.3,
    });

    const seen = new Set();
    const recommendations = (Array.isArray(data?.recommendations) ? data.recommendations : [])
      .map((rec) => ({
        id: String(rec?.id ?? '').trim(),
        reason: String(rec?.reason ?? '').trim().slice(0, 200),
      }))
      .filter((rec) => {
        if (!rec.id || !validIds.has(rec.id) || seen.has(rec.id)) return false;
        seen.add(rec.id);
        return true;
      })
      .slice(0, 5);

    return Response.json({
      answer: String(data?.answer ?? '').trim(),
      recommendations,
      provider,
    });
  } catch (err) {
    return Response.json(
      { error: err?.message || 'เชื่อมต่อ AI บรรณารักษ์ไม่สำเร็จ กรุณาลองใหม่' },
      { status: err?.status || 500 },
    );
  }
}
