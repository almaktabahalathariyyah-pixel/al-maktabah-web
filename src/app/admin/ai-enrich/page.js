'use client';

import { useState, useEffect, useRef } from 'react';
import { doc, updateDoc } from 'firebase/firestore';
import { Sparkles, Play, Square, Loader2, CheckCircle2, RefreshCw } from 'lucide-react';
import { db } from '@/lib/firebase';
import { useAuth } from '@/context/AuthContext';
import { useToast } from '@/context/ToastContext';
import { loadAllBooks } from '@/lib/bookCatalog';
import { bumpCatalogRev } from '@/lib/catalogRev';
import { joinPeople } from '@/lib/people';

const BATCH_SIZE = 10;

export default function AdminAiEnrichPage() {
  const { user } = useAuth();
  const { toast } = useToast();

  const [books, setBooks] = useState([]);
  const [loading, setLoading] = useState(true);
  const [running, setRunning] = useState(false);
  const [doneCount, setDoneCount] = useState(0);
  const [targetCount, setTargetCount] = useState(0);
  const [logs, setLogs] = useState([]);
  const stopRef = useRef(false);

  const loadBooks = async () => {
    setLoading(true);
    try {
      const list = await loadAllBooks({ scope: 'full', force: true });
      setBooks(list);
    } catch {
      toast.error('โหลดรายการหนังสือไม่สำเร็จ');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    let alive = true;
    loadAllBooks({ scope: 'full', force: true })
      .then((list) => {
        if (alive) setBooks(list);
      })
      .catch(() => {
        if (alive) toast.error('โหลดรายการหนังสือไม่สำเร็จ');
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [toast]);

  const missingBooks = books.filter((b) => {
    const hasDesc = typeof b.description === 'string' && b.description.trim().length > 10;
    const hasTeaser = typeof b.teaser === 'string' && b.teaser.trim().length > 5;
    const hasTopics = Array.isArray(b.topics) && b.topics.length > 0;
    return !hasDesc || !hasTeaser || !hasTopics;
  });

  const startEnrich = async (limitCount = 0) => {
    if (!user || running) return;
    const targets = limitCount > 0 ? missingBooks.slice(0, limitCount) : missingBooks;
    if (targets.length === 0) {
      toast.info('หนังสือทุกเล่มมีคำอธิบายครบแล้วครับ!');
      return;
    }

    stopRef.current = false;
    setRunning(true);
    setDoneCount(0);
    setTargetCount(targets.length);
    setLogs([]);

    let updated = 0;

    try {
      const idToken = await user.getIdToken();

      for (let i = 0; i < targets.length; i += BATCH_SIZE) {
        if (stopRef.current) break;
        const batch = targets.slice(i, i + BATCH_SIZE);
        const batchMap = new Map(batch.map((b) => [String(b.id), b]));

        const res = await fetch('/api/ai/batch-preview', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${idToken}`,
          },
          body: JSON.stringify({
            books: batch.map((b) => ({
              id: b.id,
              title: b.title,
              author: joinPeople(b.author),
              category: b.category || '',
              type: b.type || '',
              language: b.language || '',
            })),
          }),
        });

        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          toast.error(data?.error || 'AI ตอบกลับไม่สำเร็จ หยุดการทำงานชั่วคราว');
          break;
        }

        for (const item of data.items || []) {
          const orig = batchMap.get(String(item.id));
          if (!orig) continue;
          const patch = {};
          if (!orig.teaser && item.teaser) patch.teaser = item.teaser;
          if (!orig.description && item.description) patch.description = item.description;
          if ((!Array.isArray(orig.topics) || orig.topics.length === 0) && item.topics?.length) {
            patch.topics = item.topics;
          }
          if (!orig.level && item.level) patch.level = item.level;

          if (Object.keys(patch).length > 0) {
            await updateDoc(doc(db, 'books', String(orig.id)), patch);
            updated += 1;
            setDoneCount(updated);
            setLogs((prev) => [
              { id: orig.id, title: orig.title, teaser: patch.teaser || orig.teaser || '' },
              ...prev.slice(0, 29),
            ]);
          }
        }

        if (i + BATCH_SIZE < targets.length && !stopRef.current) {
          await new Promise((r) => setTimeout(r, 1800));
        }
      }

      if (updated > 0) {
        await bumpCatalogRev();
        toast.success(`เติมคำอธิบายสำเร็จ ${updated} เล่ม และอัปเดตคลังเรียบร้อยแล้ว`);
        await loadBooks();
      }
    } catch (err) {
      console.error(err);
      toast.error('เกิดข้อผิดพลาดระหว่างเติมคำอธิบาย');
    } finally {
      setRunning(false);
    }
  };

  return (
    <div style={{ maxWidth: 880, margin: '0 auto', padding: '1.5rem 0 4rem' }}>
      <header style={{ marginBottom: '1.5rem' }}>
        <p className="eyebrow">AI ENRICHMENT</p>
        <h1 style={{ fontFamily: 'var(--display)', fontSize: 'var(--t-h1)', margin: '0.25rem 0 0.5rem' }}>
          AI เติมคำอธิบายหนังสือทั้งคลัง
        </h1>
        <p style={{ color: 'var(--fg-2)', margin: 0 }}>
          สร้างคำโปรยชวนอ่าน คำอธิบาย แท็กหัวข้อ และระดับผู้อ่านให้หนังสือที่ยังว่างโดยอัตโนมัติ (ข้ามเล่มที่มีอยู่แล้ว และกดหยุดได้ทุกเมื่อ)
        </p>
      </header>

      <div
        style={{
          background: 'var(--surface)',
          border: '1px solid var(--border)',
          borderRadius: 'var(--r-lg)',
          padding: '1.25rem',
          marginBottom: '1.25rem',
        }}
      >
        {loading ? (
          <p style={{ color: 'var(--fg-2)', margin: 0 }}>กำลังนับหนังสือในคลัง…</p>
        ) : (
          <>
            <div style={{ display: 'flex', gap: '1.5rem', flexWrap: 'wrap', marginBottom: '1rem' }}>
              <div>
                <div style={{ fontSize: 'var(--t-micro)', color: 'var(--fg-3)' }}>หนังสือทั้งหมด</div>
                <div style={{ fontSize: '1.4rem', fontWeight: 700 }}>{books.length.toLocaleString('th-TH')} เล่ม</div>
              </div>
              <div>
                <div style={{ fontSize: 'var(--t-micro)', color: 'var(--fg-3)' }}>มีคำอธิบายครบแล้ว</div>
                <div style={{ fontSize: '1.4rem', fontWeight: 700, color: 'var(--accent)' }}>
                  {(books.length - missingBooks.length).toLocaleString('th-TH')} เล่ม
                </div>
              </div>
              <div>
                <div style={{ fontSize: 'var(--t-micro)', color: 'var(--fg-3)' }}>ยังว่าง / รอเติม</div>
                <div style={{ fontSize: '1.4rem', fontWeight: 700, color: 'var(--hot)' }}>
                  {missingBooks.length.toLocaleString('th-TH')} เล่ม
                </div>
              </div>
            </div>

            <div style={{ display: 'flex', gap: '0.6rem', flexWrap: 'wrap' }}>
              {!running ? (
                <>
                  <button
                    type="button"
                    className="btn btn-solid"
                    onClick={() => startEnrich(50)}
                    disabled={missingBooks.length === 0}
                  >
                    <Sparkles size={15} /> เติมทีละ 50 เล่ม
                  </button>
                  <button
                    type="button"
                    className="btn"
                    onClick={() => startEnrich(0)}
                    disabled={missingBooks.length === 0}
                  >
                    <Play size={15} /> เติมทั้งหมดที่ยังว่าง ({missingBooks.length.toLocaleString('th-TH')} เล่ม)
                  </button>
                  <button type="button" className="btn" onClick={loadBooks}>
                    <RefreshCw size={15} /> รีเฟรชยอด
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  className="btn"
                  onClick={() => {
                    stopRef.current = true;
                  }}
                >
                  <Square size={15} /> หยุดหลังจบรอบนี้ ({doneCount}/{targetCount})
                </button>
              )}
            </div>

            {running && (
              <div style={{ marginTop: '1rem', display: 'flex', alignItems: 'center', gap: '0.6rem', color: 'var(--accent)', fontSize: 'var(--t-small)' }}>
                <Loader2 size={16} style={{ animation: 'spin 1s linear infinite' }} />
                กำลังให้ AI เขียนและบันทึก… {doneCount} / {targetCount} เล่ม
              </div>
            )}
          </>
        )}
      </div>

      {logs.length > 0 && (
        <section
          style={{
            background: 'var(--surface)',
            border: '1px solid var(--border)',
            borderRadius: 'var(--r-lg)',
            padding: '1.15rem',
          }}
        >
          <h2 style={{ fontSize: '0.98rem', margin: '0 0 0.75rem', display: 'flex', alignItems: 'center', gap: '0.45rem' }}>
            <CheckCircle2 size={16} color="var(--accent)" /> บันทึกล่าสุด ({doneCount} เล่ม)
          </h2>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
            {logs.map((entry) => (
              <div
                key={entry.id}
                style={{
                  padding: '0.65rem 0.85rem',
                  borderRadius: 'var(--r-sm)',
                  background: 'var(--surface-2)',
                  border: '1px solid var(--border)',
                }}
              >
                <div style={{ fontWeight: 600, fontSize: 'var(--t-small)' }}>
                  #{entry.id} {entry.title}
                </div>
                {entry.teaser && (
                  <div style={{ fontSize: 'var(--t-micro)', color: 'var(--fg-2)', marginTop: '0.2rem' }}>
                    {entry.teaser}
                  </div>
                )}
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
