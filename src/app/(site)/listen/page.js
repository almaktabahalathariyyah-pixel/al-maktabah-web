'use client';

import { useState, useMemo, useEffect, useRef } from 'react';
import {
  Headphones,
  Play,
  Pause,
  Square,
  SkipBack,
  SkipForward,
  Download,
  Link2,
  ClipboardPaste,
  Trash2,
  Bookmark,
  Sparkles,
  Loader2,
  Volume2,
  Check,
} from 'lucide-react';
import {
  TTS_VOICES,
  cleanArticleText,
  splitIntoChunks,
  estimateListenSeconds,
  formatListenTime,
} from '@/lib/ttsText';
import { useNeuralReader } from '@/lib/useNeuralReader';
import { useToast } from '@/context/ToastContext';
import styles from './page.module.css';

const SAVED_KEY = 'al-maktabah:listen:saved:v1';
const SPEEDS = [0.85, 1, 1.15, 1.3, 1.5];

const SAMPLE_ARTICLE = `📌 ความประเสริฐของการแสวงหาความรู้

ท่านนบี ศ็อลลัลลอฮุอะลัยฮิวะสัลลัม กล่าวว่า ผู้ใดที่เดินบนเส้นทางเพื่อแสวงหาความรู้ อัลลอฮ์จะทรงทำให้เส้นทางสู่สวรรค์เป็นเรื่องง่ายสำหรับเขา

การอ่านและการฟังความรู้ศาสนาอย่างสม่ำเสมอ แม้เพียงวันละไม่กี่นาที จะช่วยหล่อเลี้ยงหัวใจให้สงบ เพิ่มพูนความเข้าใจที่ถูกต้อง และป้องกันเราจากความสับสนในยุคที่ข้อมูลข่าวสารหลั่งไหลอย่างรวดเร็ว

✨ ลองวางโพสต์จาก Facebook หรือบทความยาวๆ ที่อยากรู้แต่ยังไม่มีเวลาอ่าน แล้วกดฟังระหว่างเดินทางหรือทำงานบ้านได้เลยครับ

#ความรู้ศาสนา #อัลมักตะบะฮ์`;

function loadSavedArticles() {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(SAVED_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export default function ListenPage() {
  const { toast } = useToast();

  const [urlInput, setUrlInput] = useState('');
  const [fetchingUrl, setFetchingUrl] = useState(false);

  const [title, setTitle] = useState('');
  const [rawText, setRawText] = useState('');
  const [originalBeforeSummary, setOriginalBeforeSummary] = useState('');
  const [summarizing, setSummarizing] = useState(false);

  const [stripEmojis, setStripEmojis] = useState(true);
  const [stripUrls, setStripUrls] = useState(true);
  const [stripHashtags, setStripHashtags] = useState(true);

  const [savedList, setSavedList] = useState([]);
  const activeChunkRef = useRef(null);

  const reader = useNeuralReader({
    initialVoice: 'auto-male',
    initialRate: 1.0,
  });

  useEffect(() => {
    let alive = true;
    Promise.resolve().then(() => {
      if (alive) setSavedList(loadSavedArticles());
    });
    return () => {
      alive = false;
    };
  }, []);

  const cleanedText = useMemo(
    () => cleanArticleText(rawText, { stripEmojis, stripUrls, stripHashtags }),
    [rawText, stripEmojis, stripUrls, stripHashtags],
  );

  const chunks = useMemo(() => splitIntoChunks(cleanedText, 460), [cleanedText]);

  const totalSeconds = useMemo(
    () => estimateListenSeconds(cleanedText, reader.rate),
    [cleanedText, reader.rate],
  );

  // Auto-scroll active paragraph into view inside the teleprompter list
  useEffect(() => {
    if (reader.activeIndex >= 0 && activeChunkRef.current) {
      activeChunkRef.current.scrollIntoView({
        behavior: 'smooth',
        block: 'nearest',
      });
    }
  }, [reader.activeIndex]);

  const handleExtractUrl = async (e) => {
    e.preventDefault();
    const target = urlInput.trim();
    if (!target) return;
    setFetchingUrl(true);
    try {
      const res = await fetch('/api/extract-article', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: target }),
      });
      const data = await res.json();
      if (!res.ok) {
        toast.error(data?.error || 'ดึงบทความไม่สำเร็จ');
        return;
      }
      reader.stop();
      if (data.title) setTitle(data.title);
      setRawText(data.text || '');
      toast.success('ดึงเนื้อหาบทความเรียบร้อยแล้ว กดฟังได้เลย');
    } catch {
      toast.error('เชื่อมต่อเซิร์ฟเวอร์ไม่สำเร็จ กรุณาลองใหม่');
    } finally {
      setFetchingUrl(false);
    }
  };

  const handlePasteClipboard = async () => {
    try {
      const clip = await navigator.clipboard.readText();
      if (!clip.trim()) {
        toast.error('ไม่พบข้อความในคลิปบอร์ด');
        return;
      }
      reader.stop();
      setRawText(clip);
      toast.success('วางข้อความจากคลิปบอร์ดแล้ว');
    } catch {
      toast.error('เบราว์เซอร์ไม่อนุญาตให้อ่านคลิปบอร์ด กรุณากด Ctrl+V / วางในช่องข้อความโดยตรง');
    }
  };

  const handleSaveArticle = () => {
    if (!cleanedText) {
      toast.error('ยังไม่มีข้อความให้บันทึก');
      return;
    }
    const autoTitle =
      title.trim() ||
      chunks[0]?.slice(0, 60) ||
      `บทความ (${new Date().toLocaleDateString('th-TH')})`;

    const entry = {
      id: String(Date.now()),
      title: autoTitle,
      rawText,
      savedAt: Date.now(),
    };
    const next = [entry, ...savedList.filter((item) => item.rawText !== rawText)].slice(0, 20);
    setSavedList(next);
    try {
      window.localStorage.setItem(SAVED_KEY, JSON.stringify(next));
      toast.success('บันทึกบทความไว้ในรายการฟังแล้ว');
    } catch {
      toast.error('พื้นที่จัดเก็บเต็ม ไม่สามารถบันทึกได้');
    }
  };

  const handleRemoveSaved = (id) => {
    const next = savedList.filter((item) => item.id !== id);
    setSavedList(next);
    try {
      window.localStorage.setItem(SAVED_KEY, JSON.stringify(next));
    } catch {
      // ignore
    }
  };

  const handleLoadSaved = (item) => {
    reader.stop();
    setTitle(item.title || '');
    setRawText(item.rawText || '');
  };

  const handleMainPlay = () => {
    if (!chunks.length) {
      toast.error('กรุณาวางข้อความบทความก่อนกดฟัง');
      return;
    }
    reader.togglePlayPause(chunks);
  };

  const handleSummarize = async () => {
    if (!cleanedText || cleanedText.length < 80 || summarizing) {
      toast.error('บทความสั้นอยู่แล้ว หรือยังไม่ได้วางข้อความ');
      return;
    }
    setSummarizing(true);
    try {
      const res = await fetch('/api/ai/summarize', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: cleanedText }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(data?.error || 'สรุปบทความไม่สำเร็จ');
        return;
      }
      reader.stop();
      if (!originalBeforeSummary) setOriginalBeforeSummary(rawText);
      setRawText(data.summary || '');
      toast.success('AI สรุปบทความให้ฟังง่ายขึ้นแล้ว กดฟังได้เลย');
    } catch {
      toast.error('เชื่อมต่อระบบ AI ไม่สำเร็จ กรุณาลองใหม่');
    } finally {
      setSummarizing(false);
    }
  };

  const handleDownload = () => {
    if (!chunks.length) return;
    const safeName = (title.trim() || 'al-maktabah-article')
      .replace(/[\\/:*?"<>|]+/g, '')
      .slice(0, 60);
    reader.downloadMp3(chunks, `${safeName || 'article'}.mp3`);
  };

  const isPlaying = reader.status === 'playing';
  const isLoading = reader.status === 'loading';

  return (
    <div className={`container ${styles.page}`}>
      <header className={styles.hero}>
        <p className="eyebrow">ห้องฟังบทความ · NEURAL VOICE</p>
        <h1 className={styles.title}>วางโพสต์หรือบทความ แล้วฟังด้วยเสียงธรรมชาติ</h1>
        <p className={styles.subtitle}>
          คัดลอกโพสต์จาก Facebook หรือบทความยาวๆ มาวางที่นี่ ระบบจะช่วยตัดอิโมจิ ลิงก์
          และแฮชแท็กออกให้อัตโนมัติ แล้วอ่านให้ฟังด้วยเสียง Neural ที่เป็นธรรมชาติ รองรับทั้งไทย อาหรับ และอังกฤษ
        </p>
      </header>

      <div className={styles.grid}>
        {/* ---------- Left: Input & Cleaning ---------- */}
        <section className={styles.panel}>
          <div className={styles.panelHeader}>
            <h2 className={styles.panelTitle}>
              <Headphones size={18} /> ใส่เนื้อหาที่อยากฟัง
            </h2>
            <div className={styles.quickBtns}>
              <button
                type="button"
                className="btn btn-sm"
                onClick={handlePasteClipboard}
              >
                <ClipboardPaste size={14} /> วางข้อความ
              </button>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => {
                  reader.stop();
                  setTitle('ความประเสริฐของการแสวงหาความรู้');
                  setRawText(SAMPLE_ARTICLE);
                }}
              >
                <Sparkles size={14} /> ลองตัวอย่าง
              </button>
              {rawText && (
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => {
                    reader.stop();
                    setRawText('');
                    setTitle('');
                  }}
                >
                  <Trash2 size={14} /> ล้าง
                </button>
              )}
            </div>
          </div>

          <form onSubmit={handleExtractUrl} className={styles.urlForm}>
            <input
              type="url"
              className={styles.input}
              placeholder="หรือวางลิงก์บทความเว็บ https://... (สำหรับโพสต์ Facebook ให้ก๊อปข้อความมาวางด้านล่าง)"
              value={urlInput}
              onChange={(e) => setUrlInput(e.target.value)}
            />
            <button
              type="submit"
              className="btn"
              disabled={fetchingUrl || !urlInput.trim()}
            >
              {fetchingUrl ? <Loader2 size={15} className={styles.spin} /> : <Link2 size={15} />}
              ดึงบทความ
            </button>
          </form>

          <input
            type="text"
            className={`${styles.input} ${styles.titleInput}`}
            placeholder="ชื่อบทความ (ไม่บังคับ — ใช้ตอนบันทึกหรือดาวน์โหลด MP3)"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
          />

          <textarea
            className={styles.textarea}
            placeholder="วางข้อความจากโพสต์ Facebook, บทความ, หรือบันทึกยาวๆ ที่นี่..."
            value={rawText}
            onChange={(e) => {
              if (reader.status !== 'idle') reader.stop();
              setRawText(e.target.value);
            }}
            dir="auto"
          />

          <div className={styles.cleanRow}>
            <div className={styles.toggles}>
              <button
                type="button"
                className={`${styles.toggleChip} ${stripEmojis ? styles.toggleChipActive : ''}`}
                onClick={() => setStripEmojis((v) => !v)}
              >
                {stripEmojis && <Check size={12} />} ข้ามอิโมจิ
              </button>
              <button
                type="button"
                className={`${styles.toggleChip} ${stripUrls ? styles.toggleChipActive : ''}`}
                onClick={() => setStripUrls((v) => !v)}
              >
                {stripUrls && <Check size={12} />} ข้ามลิงก์ URL
              </button>
              <button
                type="button"
                className={`${styles.toggleChip} ${stripHashtags ? styles.toggleChipActive : ''}`}
                onClick={() => setStripHashtags((v) => !v)}
              >
                {stripHashtags && <Check size={12} />} ข้ามแฮชแท็ก
              </button>
            </div>

            <div className={styles.quickBtns}>
              {originalBeforeSummary && (
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => {
                    reader.stop();
                    setRawText(originalBeforeSummary);
                    setOriginalBeforeSummary('');
                  }}
                >
                  กลับไปฉบับเต็ม
                </button>
              )}
              <button
                type="button"
                className="btn btn-sm"
                onClick={handleSummarize}
                disabled={summarizing || cleanedText.length < 80}
                title="ให้ AI ย่อบทความยาวๆ เป็นภาษาพูดฟังสบาย"
              >
                {summarizing ? (
                  <><Loader2 size={14} className={styles.spin} /> กำลังสรุป…</>
                ) : (
                  <><Sparkles size={14} /> AI สรุปก่อนฟัง</>
                )}
              </button>
              <button
                type="button"
                className="btn btn-sm"
                onClick={handleSaveArticle}
                disabled={!cleanedText}
              >
                <Bookmark size={14} /> บันทึกไว้ฟังทีหลัง
              </button>
            </div>
          </div>
        </section>

        {/* ---------- Right: Neural Player & Teleprompter ---------- */}
        <aside className={styles.playerCard}>
          <div className={styles.panelHeader}>
            <h2 className={styles.panelTitle}>
              <Volume2 size={18} /> เครื่องเล่นเสียงธรรมชาติ
            </h2>
          </div>

          <div className={styles.controlsGrid}>
            <div>
              <label htmlFor="tts-voice" className={styles.fieldLabel}>
                เลือกเสียงผู้อ่าน
              </label>
              <select
                id="tts-voice"
                className={styles.select}
                value={reader.voice}
                onChange={(e) => {
                  const nextVoice = e.target.value;
                  reader.setVoice(nextVoice);
                  if (reader.status === 'playing' || reader.status === 'paused') {
                    reader.playChunkAt(Math.max(0, reader.activeIndex), chunks, nextVoice);
                  }
                }}
              >
                <option value="auto-male">อัตโนมัติตามภาษา (เสียงชาย · แนะนำ)</option>
                <option value="auto-female">อัตโนมัติตามภาษา (เสียงหญิง)</option>
                {TTS_VOICES.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.label}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <span className={styles.fieldLabel}>ความเร็ว</span>
              <div className={styles.speedGroup} role="group" aria-label="ความเร็วเสียงอ่าน">
                {SPEEDS.map((sp) => (
                  <button
                    key={sp}
                    type="button"
                    className={`${styles.speedBtn} ${reader.rate === sp ? styles.speedBtnActive : ''}`}
                    onClick={() => reader.setRate(sp)}
                  >
                    {sp}x
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div className={styles.transport}>
            <button
              type="button"
              className={`btn btn-solid ${styles.playPrimary}`}
              onClick={handleMainPlay}
              disabled={!chunks.length || isLoading}
            >
              {isLoading ? (
                <>
                  <Loader2 size={16} className={styles.spin} /> กำลังสร้างเสียง…
                </>
              ) : isPlaying ? (
                <>
                  <Pause size={16} /> พักชั่วคราว
                </>
              ) : (
                <>
                  <Play size={16} /> {reader.status === 'paused' ? 'ฟังต่อ' : 'เริ่มฟัง'}
                </>
              )}
            </button>

            <button
              type="button"
              className="btn"
              onClick={reader.prev}
              disabled={reader.activeIndex <= 0}
              title="ย่อหน้าก่อนหน้า"
              aria-label="ย่อหน้าก่อนหน้า"
            >
              <SkipBack size={15} />
            </button>

            <button
              type="button"
              className="btn"
              onClick={reader.next}
              disabled={reader.activeIndex < 0 || reader.activeIndex >= chunks.length - 1}
              title="ย่อหน้าถัดไป"
              aria-label="ย่อหน้าถัดไป"
            >
              <SkipForward size={15} />
            </button>

            <button
              type="button"
              className="btn"
              onClick={reader.stop}
              disabled={reader.status === 'idle'}
              title="หยุด"
              aria-label="หยุด"
            >
              <Square size={15} />
            </button>

            <button
              type="button"
              className="btn"
              onClick={handleDownload}
              disabled={!chunks.length || reader.downloading}
              title="ดาวน์โหลดเป็นไฟล์ MP3"
            >
              {reader.downloading ? (
                <Loader2 size={15} className={styles.spin} />
              ) : (
                <Download size={15} />
              )}
              MP3
            </button>
          </div>

          {chunks.length > 0 && (
            <div className={styles.metaStats}>
              <span>
                {chunks.length} ย่อหน้า · ประมาณ {formatListenTime(totalSeconds)}
              </span>
              <span>
                {reader.activeIndex >= 0
                  ? `กำลังอ่านท่อน ${reader.activeIndex + 1} / ${chunks.length}`
                  : 'คลิกที่ย่อหน้าใดก็ได้เพื่อเริ่มฟัง'}
              </span>
            </div>
          )}

          {reader.error && <div className={styles.errorBox}>{reader.error}</div>}

          {chunks.length === 0 ? (
            <div className={styles.emptyChunks}>
              วางบทความทางซ้าย หรือกด <strong>“ลองตัวอย่าง”</strong> เพื่อทดสอบฟังเสียงธรรมชาติได้เลยครับ
            </div>
          ) : (
            <div className={styles.chunkList}>
              {chunks.map((chunk, idx) => {
                const isActive = idx === reader.activeIndex;
                return (
                  <button
                    key={`${idx}-${chunk.slice(0, 16)}`}
                    ref={isActive ? activeChunkRef : null}
                    type="button"
                    dir="auto"
                    className={`${styles.chunkItem} ${isActive ? styles.chunkActive : ''}`}
                    onClick={() => reader.playChunkAt(idx, chunks)}
                  >
                    <span className={styles.chunkNum}>#{idx + 1}</span>
                    {chunk}
                  </button>
                );
              })}
            </div>
          )}
        </aside>
      </div>

      {/* ---------- Saved Playlist ---------- */}
      {savedList.length > 0 && (
        <section className={`${styles.panel} ${styles.savedSection}`}>
          <div className={styles.panelHeader}>
            <h2 className={styles.panelTitle}>
              <Bookmark size={17} /> บทความที่บันทึกไว้ในเครื่องนี้ ({savedList.length})
            </h2>
          </div>
          <div className={styles.savedList}>
            {savedList.map((item) => (
              <div key={item.id} className={styles.savedCard}>
                <h3 className={styles.savedTitle} dir="auto">
                  {item.title}
                </h3>
                <p className={styles.savedSnippet} dir="auto">
                  {cleanArticleText(item.rawText).slice(0, 120)}
                </p>
                <div className={styles.savedActions}>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => handleLoadSaved(item)}
                  >
                    <Play size={13} /> โหลดมาฟัง
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => handleRemoveSaved(item.id)}
                    aria-label="ลบออกจากรายการ"
                  >
                    <Trash2 size={13} />
                  </button>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
