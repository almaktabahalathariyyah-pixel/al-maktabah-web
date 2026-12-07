import { callAiText } from '@/lib/aiProvider';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const SYSTEM_PROMPT = `คุณคือนักเล่าเรื่องและผู้สรุปบทความมืออาชีพ
หน้าที่ของคุณคือสรุปบทความหรือโพสต์ยาวๆ ให้เป็นภาษาไทยที่ "ฟังสบายเหมือนคนเล่าให้ฟัง" เพื่อนำไปอ่านออกเสียง

กฎสำคัญ:
1. เก็บใจความสำคัญ ข้อคิด และประเด็นหลักให้ครบถ้วน ถูกต้องตามต้นฉบับ ไม่แต่งเติมข้อมูลที่ไม่มีในบทความ
2. ใช้ภาษาพูดสุภาพ ลื่นไหล แบ่งเป็น 2-4 ย่อหน้าสั้นๆ
3. ห้ามใช้สัญลักษณ์ Markdown เช่น **, *, #, -, หรืออิโมจิ เพราะข้อความนี้จะถูกส่งไปอ่านออกเสียงโดยตรง`;

export async function POST(request) {
  let body;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: 'รูปแบบข้อมูลไม่ถูกต้อง' }, { status: 400 });
  }

  const text = String(body?.text ?? '').trim();
  if (text.length < 80) {
    return Response.json(
      { error: 'ข้อความสั้นอยู่แล้ว (ต้องยาวอย่างน้อย 80 ตัวอักษรจึงจะสรุปได้)' },
      { status: 400 },
    );
  }

  try {
    const { text: summary, provider } = await callAiText({
      system: SYSTEM_PROMPT,
      prompt: `ช่วยสรุปบทความต่อไปนี้ให้กระชับและเหมาะสำหรับเปิดฟัง:\n\n"""\n${text.slice(0, 18000)}\n"""`,
      temperature: 0.35,
    });

    return Response.json({ summary, provider });
  } catch (err) {
    return Response.json(
      { error: err?.message || 'สรุปบทความด้วย AI ไม่สำเร็จ กรุณาลองใหม่' },
      { status: err?.status || 500 },
    );
  }
}
