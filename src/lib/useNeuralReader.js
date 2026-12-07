'use client';

import { useState, useRef, useCallback, useEffect } from 'react';
import { detectPreferredVoice } from './ttsText';

/**
 * Streaming, pre-fetching Microsoft Neural TTS player hook.
 *
 * Splits long text into paragraphs/chunks, starts playing chunk 0 immediately
 * (~1-2s), and preloads chunk i+1 in the background so transitions sound
 * seamless. Changing speed updates `audio.playbackRate` instantaneously
 * without re-synthesizing.
 */
export function useNeuralReader({ initialVoice = 'th-TH-PremwadeeNeural', initialRate = 1.0 } = {}) {
  const [chunks, setChunks] = useState([]);
  const [activeIndex, setActiveIndex] = useState(-1);
  const [status, setStatus] = useState('idle'); // idle | loading | playing | paused | error
  const [error, setError] = useState('');
  const [voice, setVoice] = useState(initialVoice);
  const [rate, setRate] = useState(initialRate);
  const [downloading, setDownloading] = useState(false);

  const audioRef = useRef(null);
  const audioUrlRef = useRef('');
  const blobCacheRef = useRef(new Map());
  const inflightRef = useRef(new Map());
  const sessionRef = useRef(0);
  const chunksRef = useRef([]);
  const voiceRef = useRef(initialVoice);
  const rateRef = useRef(initialRate);
  const playChunkAtRef = useRef(null);

  useEffect(() => {
    voiceRef.current = voice;
  }, [voice]);

  useEffect(() => {
    rateRef.current = rate;
    if (audioRef.current) {
      audioRef.current.playbackRate = rate;
    }
  }, [rate]);

  const resolveVoice = useCallback((text, voiceChoice) => {
    if (voiceChoice === 'auto-female') return detectPreferredVoice(text, 'female');
    if (voiceChoice === 'auto-male') return detectPreferredVoice(text, 'male');
    return voiceChoice || 'th-TH-PremwadeeNeural';
  }, []);

  const fetchChunkBlob = useCallback(
    async (text, voiceChoice) => {
      const actualVoice = resolveVoice(text, voiceChoice);
      const cacheKey = `${actualVoice}::${text}`;
      if (blobCacheRef.current.has(cacheKey)) {
        return blobCacheRef.current.get(cacheKey);
      }
      if (inflightRef.current.has(cacheKey)) {
        return inflightRef.current.get(cacheKey);
      }

      const promise = (async () => {
        const res = await fetch('/api/tts', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ text, voice: actualVoice, rate: 1.0 }),
        });

        if (!res.ok) {
          let message = 'ไม่สามารถสร้างเสียงอ่านได้';
          try {
            const data = await res.json();
            if (data?.error) message = data.error;
          } catch {
            // ignore
          }
          throw new Error(message);
        }

        const blob = await res.blob();
        blobCacheRef.current.set(cacheKey, blob);
        return blob;
      })();

      inflightRef.current.set(cacheKey, promise);
      try {
        return await promise;
      } finally {
        inflightRef.current.delete(cacheKey);
      }
    },
    [resolveVoice],
  );

  const cleanupAudio = useCallback(() => {
    if (audioRef.current) {
      audioRef.current.onended = null;
      audioRef.current.onerror = null;
      audioRef.current.pause();
      audioRef.current.src = '';
    }
    if (audioUrlRef.current) {
      URL.revokeObjectURL(audioUrlRef.current);
      audioUrlRef.current = '';
    }
  }, []);

  const stop = useCallback(() => {
    sessionRef.current += 1;
    cleanupAudio();
    setStatus('idle');
    setActiveIndex(-1);
    setError('');
  }, [cleanupAudio]);

  const playChunkAt = useCallback(
    async (index, overrideChunks = null, overrideVoice = null) => {
      const list = overrideChunks ?? chunksRef.current;
      if (!Array.isArray(list) || list.length === 0) return;
      if (index < 0 || index >= list.length) {
        stop();
        return;
      }

      if (overrideChunks) {
        chunksRef.current = overrideChunks;
        setChunks(overrideChunks);
      }

      const mySession = ++sessionRef.current;
      cleanupAudio();
      setActiveIndex(index);
      setStatus('loading');
      setError('');

      const activeVoice = overrideVoice ?? voiceRef.current;

      try {
        const blob = await fetchChunkBlob(list[index], activeVoice);
        if (sessionRef.current !== mySession) return;

        const url = URL.createObjectURL(blob);
        audioUrlRef.current = url;

        const audio = new Audio(url);
        audio.playbackRate = rateRef.current;
        audioRef.current = audio;

        audio.onended = () => {
          if (sessionRef.current !== mySession) return;
          if (index + 1 < list.length) {
            playChunkAtRef.current?.(index + 1, list, activeVoice);
          } else {
            setStatus('idle');
            setActiveIndex(-1);
          }
        };

        audio.onerror = () => {
          if (sessionRef.current !== mySession) return;
          setStatus('error');
          setError('เล่นไฟล์เสียงไม่สำเร็จ กรุณากดลองใหม่อีกครั้ง');
        };

        await audio.play();
        if (sessionRef.current !== mySession) return;
        setStatus('playing');

        // Preload the next chunk in the background for gapless playback
        if (index + 1 < list.length) {
          fetchChunkBlob(list[index + 1], activeVoice).catch(() => {});
        }
      } catch (err) {
        if (sessionRef.current !== mySession) return;
        setStatus('error');
        setError(err?.message || 'สร้างเสียงอ่านไม่สำเร็จ กรุณาลองใหม่');
      }
    },
    [cleanupAudio, fetchChunkBlob, stop],
  );

  useEffect(() => {
    playChunkAtRef.current = playChunkAt;
  }, [playChunkAt]);

  const togglePlayPause = useCallback(
    (fallbackChunks = null) => {
      if (status === 'playing' && audioRef.current) {
        audioRef.current.pause();
        setStatus('paused');
        return;
      }
      if (status === 'paused' && audioRef.current) {
        audioRef.current.play().then(
          () => setStatus('playing'),
          () => setStatus('error'),
        );
        return;
      }
      const list = fallbackChunks ?? chunksRef.current;
      if (list.length > 0) {
        playChunkAt(activeIndex >= 0 && activeIndex < list.length ? activeIndex : 0, list);
      }
    },
    [activeIndex, playChunkAt, status],
  );

  const prev = useCallback(() => {
    if (activeIndex > 0) playChunkAt(activeIndex - 1);
  }, [activeIndex, playChunkAt]);

  const next = useCallback(() => {
    if (activeIndex >= 0 && activeIndex + 1 < chunksRef.current.length) {
      playChunkAt(activeIndex + 1);
    }
  }, [activeIndex, playChunkAt]);

  const downloadMp3 = useCallback(
    async (listToDownload, filename = 'al-maktabah-audio.mp3') => {
      const list = listToDownload ?? chunksRef.current;
      if (!list?.length || downloading) return;
      setDownloading(true);
      setError('');
      try {
        const blobs = [];
        for (const chunk of list) {
          const blob = await fetchChunkBlob(chunk, voiceRef.current);
          blobs.push(blob);
        }
        const merged = new Blob(blobs, { type: 'audio/mpeg' });
        const url = URL.createObjectURL(merged);
        const a = document.createElement('a');
        a.href = url;
        a.download = filename.endsWith('.mp3') ? filename : `${filename}.mp3`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 5000);
      } catch (err) {
        setError(err?.message || 'ดาวน์โหลดไฟล์เสียงไม่สำเร็จ');
      } finally {
        setDownloading(false);
      }
    },
    [downloading, fetchChunkBlob],
  );

  useEffect(() => {
    return () => {
      sessionRef.current += 1;
      cleanupAudio();
    };
  }, [cleanupAudio]);

  return {
    chunks,
    setChunks: (nextChunks) => {
      chunksRef.current = nextChunks;
      setChunks(nextChunks);
    },
    activeIndex,
    status,
    error,
    voice,
    setVoice,
    rate,
    setRate,
    downloading,
    playChunkAt,
    togglePlayPause,
    stop,
    prev,
    next,
    downloadMp3,
  };
}
