'use client';

import { useState, useMemo } from 'react';
import Link from 'next/link';
import { Sparkles, Send, X, Loader2 } from 'lucide-react';
import BookCover from './BookCover';
import { getLangPath } from '@/lib/langPath';
import { joinPeople } from '@/lib/people';
import { scoreBookMatch } from '@/lib/searchMatch';
import { parseToc } from '@/lib/bookToc';
import styles from './AiLibrarian.module.css';

const SAMPLE_PROMPTS = [
  'มือใหม่อยากปูพื้นฐานอะกีดะฮ์ เริ่มเล่มไหนดี',
  'อยากอ่านเรื่องมารยาท การเลี้ยงลูก และครอบครัว',
  'ช่วงนี้รู้สึกท้อแท้ อยากหาหนังสือเพิ่มอีหม่าน',
  'มีหนังสือเกี่ยวกับการละหมาดและดุอาอ์เล่มไหนบ้าง',
];

function selectCandidateBooks(books, question, maxCount = 85) {
  if (books.length <= maxCount) return books;

  // Score by local keyword/alias overlap first so directly relevant titles are guaranteed included
  const ranked = books.map((book) => {
    const match = scoreBookMatch(book, question, book.toc ? parseToc(book.toc) : []);
    return { book, score: match ? match.score : 0 };
  });

  const hits = ranked
    .filter((r) => r.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, 50)
    .map((r) => r.book);

  const pickedIds = new Set(hits.map((b) => b.id));
  const rest = [];
  const step = Math.max(1, Math.floor(books.length / (maxCount - hits.length)));
  for (let i = 0; i < books.length && hits.length + rest.length < maxCount; i += step) {
    if (!pickedIds.has(books[i].id)) {
      pickedIds.add(books[i].id);
      rest.push(books[i]);
    }
  }
  return [...hits, ...rest];
}

export default function AiLibrarian({ books, onClose }) {
  const [question, setQuestion] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState(null);

  const bookMap = useMemo(() => {
    const map = new Map();
    for (const b of books) map.set(String(b.id), b);
    return map;
  }, [books]);

  const ask = async (customQuestion = null) => {
    const q = (customQuestion ?? question).trim();
    if (!q || loading) return;
    if (customQuestion) setQuestion(customQuestion);

    setLoading(true);
    setError('');
    try {
      const candidates = selectCandidateBooks(books, q, 85).map((b) => ({
        id: b.id,
        title: b.title,
        author: joinPeople(b.author),
        category: b.category || '',
        level: b.level || '',
        topics: Array.isArray(b.topics) ? b.topics : [],
        teaser: b.teaser || '',
        toc: b.toc || '',
      }));

      const res = await fetch('/api/ai/librarian', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ question: q, books: candidates }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data?.error || 'ไม่สามารถติดต่อ AI บรรณารักษ์ได้');
        return;
      }
      setResult(data);
    } catch {
      setError('เชื่อมต่อเซิร์ฟเวอร์ไม่สำเร็จ กรุณาลองใหม่อีกครั้ง');
    } finally {
      setLoading(false);
    }
  };

  const handleSubmit = (e) => {
    e.preventDefault();
    ask();
  };

  return (
    <section className={styles.box} aria-label="AI บรรณารักษ์แนะนำหนังสือ">
      <div className={styles.header}>
        <div>
          <div className={styles.titleRow}>
            <Sparkles size={17} color="var(--accent)" />
            <h2 className={styles.title}>ถาม AI บรรณารักษ์</h2>
            <span className={styles.badge}>ค้นหาด้วยความหมาย</span>
          </div>
          <p className={styles.sub}>
            บอกเรื่องที่อยากรู้หรือโจทย์ชีวิตเป็นประโยคธรรมดา ระบบจะช่วยคัดหนังสือที่มีจริงในคลังพร้อมเหตุผลมาให้เลือกอ่าน
          </p>
        </div>
        {onClose && (
          <button
            type="button"
            className="icon-btn icon-btn-quiet"
            onClick={onClose}
            aria-label="ปิด AI บรรณารักษ์"
          >
            <X size={18} />
          </button>
        )}
      </div>

      <form onSubmit={handleSubmit} className={styles.form}>
        <input
          type="text"
          className={styles.input}
          placeholder="เช่น อยากรู้เรื่องการเลี้ยงลูกตามซุนนะฮ์ มีเล่มไหนบ้าง..."
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
        />
        <button
          type="submit"
          className="btn btn-solid"
          disabled={loading || !question.trim()}
        >
          {loading ? (
            <><Loader2 size={15} className={styles.spin} /> กำลังค้นหา…</>
          ) : (
            <><Send size={15} /> แนะนำหนังสือ</>
          )}
        </button>
      </form>

      <div className={styles.prompts}>
        {SAMPLE_PROMPTS.map((sample) => (
          <button
            key={sample}
            type="button"
            className={styles.promptChip}
            onClick={() => ask(sample)}
            disabled={loading}
          >
            {sample}
          </button>
        ))}
      </div>

      {error && <div className={styles.error}>{error}</div>}

      {result && (
        <div className={styles.result}>
          {result.answer && <p className={styles.answer}>{result.answer}</p>}

          {result.recommendations?.length > 0 && (
            <div className={styles.recGrid}>
              {result.recommendations.map((rec) => {
                const book = bookMap.get(String(rec.id));
                if (!book) return null;
                return (
                  <Link
                    key={rec.id}
                    href={`/book/${getLangPath(book.language)}/${book.id}`}
                    className={styles.recCard}
                  >
                    <div className={styles.recCover}>
                      <BookCover src={book.coverUrl} title={book.title} author={book.author} />
                    </div>
                    <div className={styles.recMeta}>
                      <h3 className={styles.recTitle} dir="auto">{book.title}</h3>
                      {joinPeople(book.author) && (
                        <p className={styles.recAuthor} dir="auto">{joinPeople(book.author)}</p>
                      )}
                      {rec.reason && <p className={styles.recReason}>{rec.reason}</p>}
                    </div>
                  </Link>
                );
              })}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
