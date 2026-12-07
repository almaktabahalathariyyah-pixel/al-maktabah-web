'use client';

import { useMemo, useState, useEffect, useRef, useCallback, useDeferredValue } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  Search, Filter, X, User, Book, ArrowLeftRight, Building, Tag, FolderTree,
  ChevronLeft, ChevronRight, Dices, Layers, Sparkles,
} from 'lucide-react';
import BookCover from '@/components/BookCover';
import AiLibrarian from '@/components/AiLibrarian';
import { useAuth } from '@/context/AuthContext';
import { collection, getDocs, query, orderBy, where, limit, startAfter } from 'firebase/firestore';
import { db } from '@/lib/firebase';
import { readCatalogRev } from '@/lib/catalogRev';
import { readBookCache, writeBookCache, toBook, CACHE_TTL_MS } from '@/lib/bookCatalog';
import { getLangPath } from '@/lib/langPath';
import AuthorSidebar from '@/components/AuthorSidebar';
import BackToTop from '@/components/BackToTop';
import { asList, joinPeople, hasPerson, hasBookName, BOOK_NAME_ROLES } from '@/lib/people';
import { matchesSuggestion, scoreBookMatch } from '@/lib/searchMatch';
import { parseToc } from '@/lib/bookToc';
import { groupBooksIntoAlbums } from '@/lib/series';
import { useBodyScrollLock } from '@/lib/bodyScrollLock';
import { useCountUp } from '@/lib/useCountUp';
import styles from './page.module.css';

/** Filters that live in the URL, so a shelf can be linked to and bookmarked. */
const URL_FILTERS = ['category', 'type', 'language', 'year', 'publisher', 'person'];
/** Roughly three rows of covers on a laptop — enough to browse, not a wall. */
const PAGE_SIZE = 20;
/** Books fetched per Firestore round trip while the shelf fills in. */
const FETCH_CHUNK = 500;

const FILTER_LABELS = {
  category: 'หมวดหมู่',
  type: 'ประเภท',
  language: 'ภาษา',
  year: 'ปีพิมพ์',
  publisher: 'สำนักพิมพ์',
  person: 'บุคคล / สำนักพิมพ์',
};

/**
 * Each group needs a mark that means only this.
 *
 * Translator was `Languages`, which is now the language filter's own glyph, and
 * type was `Bookmark`, which everywhere else means "saved to my shelf" — both
 * pointed the reader at the wrong idea.
 */
const SUGGESTION_GROUPS = [
  { key: 'title', label: 'ชื่อเรื่อง', icon: Book },
  { key: 'topics', label: 'หัวข้อในหนังสือ', icon: Tag },
  { key: 'author', label: 'ผู้แต่ง', icon: User },
  { key: 'translator', label: 'ผู้แปล', icon: ArrowLeftRight },
  { key: 'publisher', label: 'สำนักพิมพ์', icon: Building },
  { key: 'category', label: 'หมวดหมู่', icon: FolderTree },
  { key: 'type', label: 'ประเภท', icon: Tag },
];

/**
 * The page numbers to show, with gaps where numbers are skipped.
 *
 * 365 books at 20 a page is 19 pages, which fits; 10,000 would be 500 and would
 * not. So the list is always first, last, and a window around the current page,
 * with '…' standing in for the rest — the shape stays constant however far the
 * library grows.
 */
function pageWindow(current, total, span = 1) {
  const wanted = new Set([1, total]);
  for (let p = current - span; p <= current + span; p += 1) {
    if (p > 1 && p < total) wanted.add(p);
  }

  const sorted = [...wanted].sort((a, b) => a - b);
  const out = [];
  let previous = 0;

  for (const p of sorted) {
    // A single skipped number is not worth an ellipsis — show the number.
    if (p - previous === 2) out.push(previous + 1);
    else if (p - previous > 2) out.push(`gap-${p}`);
    out.push(p);
    previous = p;
  }
  return out;
}

/** Reads the opening state out of the address bar (client-only). */
function readUrlState() {
  if (typeof window === 'undefined') return { q: '', filters: {}, page: 1, sort: 'desc' };
  const params = new URLSearchParams(window.location.search);
  const filters = {};
  for (const key of URL_FILTERS) {
    const value = params.get(key);
    if (value) filters[key] = value;
  }
  // Keep previously shared publisher links working with the combined name shelf.
  if (filters.publisher) {
    filters.person ||= filters.publisher;
    delete filters.publisher;
  }
  const rawPage = Number(params.get('page'));
  const page = Number.isInteger(rawPage) && rawPage >= 1 ? rawPage : 1;
  const rawSort = params.get('sort') || 'desc';
  const sort = ['desc', 'asc', 'title', 'title-desc'].includes(rawSort) ? rawSort : 'desc';
  return { q: params.get('q') || '', filters, page, sort };
}

function BookCard({ book, matchBadge = null }) {
  return (
    <Link
      href={`/book/${getLangPath(book.language)}/${book.id}`}
      className={`${styles.item} hover-card reveal`}
    >
      <div className={styles.coverWrap}>
        <BookCover src={book.coverUrl} title={book.title} author={book.author} />
        {book.level && <span className={styles.levelPill}>{book.level}</span>}
      </div>
      <div className={styles.meta}>
        <h3 className={styles.bookTitle} dir="auto">{book.title}</h3>
        {joinPeople(book.author) && (
          <p className={styles.author} dir="auto">
            <User size={12} className={styles.authorIcon} /> {joinPeople(book.author)}
          </p>
        )}
        {matchBadge ? (
          <p className={styles.matchBadge} dir="auto" title={matchBadge.label}>
            {matchBadge.label}
          </p>
        ) : book.teaser ? (
          <p className={styles.cardTeaser} dir="auto">{book.teaser}</p>
        ) : null}
      </div>
    </Link>
  );
}

function AlbumCard({ album, onOpen }) {
  const { coverBook, title, items, unit } = album;
  return (
    <button
      type="button"
      onClick={() => onOpen(album)}
      className={`${styles.item} ${styles.albumBtn} hover-card reveal`}
      aria-label={`เปิดอัลบั้ม ${title} (${items.length} ${unit})`}
    >
      <div className={`${styles.coverWrap} ${styles.albumCoverWrap}`}>
        <BookCover src={coverBook.coverUrl} title={title} author={coverBook.author} />
        <span className={styles.albumBadge}>
          <Layers size={12} aria-hidden />
          {items.length.toLocaleString('th-TH')} {unit}
        </span>
      </div>
      <div className={styles.meta}>
        <h3 className={styles.bookTitle} dir="auto">{title}</h3>
        {joinPeople(coverBook.author) && (
          <p className={styles.author} dir="auto">
            <User size={12} className={styles.authorIcon} /> {joinPeople(coverBook.author)}
          </p>
        )}
      </div>
    </button>
  );
}

function AlbumModal({ album, onClose }) {
  useBodyScrollLock(Boolean(album));

  useEffect(() => {
    if (!album) return undefined;
    const onKey = (e) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [album, onClose]);

  if (!album) return null;

  return (
    <div
      className={styles.albumBackdrop}
      role="dialog"
      aria-modal="true"
      aria-labelledby="album-modal-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className={styles.albumDialog}>
        <div className={styles.albumDialogHead}>
          <div>
            <p className="eyebrow">อัลบั้มชุดเดียวกัน · {album.items.length.toLocaleString('th-TH')} {album.unit}</p>
            <h2 id="album-modal-title" className={styles.albumDialogTitle} dir="auto">
              {album.title}
            </h2>
          </div>
          <button
            type="button"
            className="icon-btn"
            onClick={onClose}
            aria-label="ปิดหน้าต่างอัลบั้ม"
          >
            <X size={18} />
          </button>
        </div>

        <div className={styles.albumDialogGrid}>
          {album.items.map(({ book, label }) => (
            <Link
              key={book.id}
              href={`/book/${getLangPath(book.language)}/${book.id}`}
              className={styles.albumEpCard}
              onClick={onClose}
            >
              <div className={styles.albumEpCover}>
                <BookCover src={book.coverUrl} title={book.title} author={book.author} />
                <span className={styles.albumEpTag}>{label}</span>
              </div>
              <span className={styles.albumEpTitle} dir="auto">{book.title}</span>
            </Link>
          ))}
        </div>
      </div>
    </div>
  );
}

export default function Home() {
  // Starts empty so the server and the first client render agree; the address
  // bar is read once on mount, below.
  const [queryText, setQueryText] = useState('');
  const [filters, setFilters] = useState({});
  const [sortOrder, setSortOrder] = useState('desc');
  const [urlReady, setUrlReady] = useState(false);
  const [books, setBooks] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [showFilters, setShowFilters] = useState(false);
  const [showAiLibrarian, setShowAiLibrarian] = useState(false);
  const [showSuggestions, setShowSuggestions] = useState(false);
  const [highlight, setHighlight] = useState(-1);
  const [page, setPage] = useState(1);
  const [jumpInput, setJumpInput] = useState('');
  const [activeAlbum, setActiveAlbum] = useState(null);
  const [adminShelfView, setAdminShelfView] = useState('all'); // 'all' | 'public' | 'restricted'

  const [fullyLoaded, setFullyLoaded] = useState(false);
  const searchRef = useRef(null);
  const router = useRouter();
  const { approved, isAdmin, loading: authLoading } = useAuth();

  const canSeeAll = approved || isAdmin;

  /**
   * Which load() run is the current one.
   *
   * Signing in flips `canSeeAll` a moment AFTER `user` arrives — the session
   * reads the profile document before it knows whether the reader is
   * approved — so an approved reader starts a 'public' load and then a 'full'
   * one. Both walk the collection a chunk at a time, painting as they go, and
   * the public walk is the shorter of the two, so it usually lands last and
   * puts the restricted titles back out of sight until a reload. The token
   * lets a superseded run finish its in-flight page quietly instead.
   */
  const runId = useRef(0);

  /**
   * Fills the shelf in chunks, painting after each one — or, when the
   * catalogue has not changed since this browser last looked, straight from
   * the cache without reading a single book document.
   *
   * Two reasons the cold-start fetch is not a single getDocs. The first page
   * now appears without waiting for the whole collection, and — since the
   * security rules judge a query by every document it could return — a
   * reader who is not approved has to ASK only for public titles. Requesting
   * everything would be refused outright rather than quietly filtered.
   */
  const load = useCallback(async () => {
    const run = ++runId.current;
    const current = () => runId.current === run;

    setLoadError(false);
    setFullyLoaded(false);

    const scope = canSeeAll ? 'full' : 'public';
    const cached = readBookCache(scope);
    if (cached) {
      setBooks(cached.books);
      setLoading(false);
    } else {
      setLoading(true);
    }

    // One document. Everything below hangs on whether it still matches.
    const rev = await readCatalogRev();
    if (!current()) return;

    // Same revision means no book has been added, edited or removed since
    // this list was cached, so there is nothing to ask for.
    if (cached && rev !== null && cached.rev === rev) {
      setFullyLoaded(true);
      setLoading(false);
      return;
    }

    // The revision was unreadable, but the cache is recent — better to show
    // a slightly old shelf than to spend 400 reads proving it was fine.
    if (cached && rev === null && Date.now() - cached.fetchedAt < CACHE_TTL_MS) {
      setFullyLoaded(true);
      setLoading(false);
      return;
    }

    const base = collection(db, 'books');

    const scoped = (filterRestricted, ...extra) =>
      filterRestricted
        ? query(base, where('restricted', '==', false), orderBy('createdAt', 'desc'), ...extra)
        : query(base, orderBy('createdAt', 'desc'), ...extra);

    // `stale` rather than a plain return, so a superseded run still stops
    // asking for pages it will not be allowed to paint.
    const stale = Symbol('stale');

    const fetchAll = async (filterRestricted) => {
      const collected = [];
      let cursor = null;

      for (;;) {
        const snapshot = await getDocs(
          cursor
            ? scoped(filterRestricted, startAfter(cursor), limit(FETCH_CHUNK))
            : scoped(filterRestricted, limit(FETCH_CHUNK))
        );
        if (!current()) return stale;
        if (snapshot.empty) break;

        snapshot.forEach((d) => collected.push(toBook(d)));
        setBooks([...collected]);
        setLoading(false);

        if (snapshot.size < FETCH_CHUNK) break;
        cursor = snapshot.docs[snapshot.docs.length - 1];
      }
      return collected;
    };

    try {
      const fetched = await fetchAll(!canSeeAll);
      if (fetched === stale) return;
      writeBookCache(scope, fetched, rev);
      setFullyLoaded(true);
    } catch (error) {
      if (!current()) return;
      // The narrowed query needs a composite index and the new rules. Until
      // both are deployed it throws, so fall back to the plain query rather
      // than showing an empty library. Once the rules ARE live this fallback
      // is refused for a guest, and the error path below takes over.
      console.warn('Filtered query failed, retrying unfiltered:', error);
      try {
        const fetched = await fetchAll(false);
        if (fetched === stale) return;
        writeBookCache(scope, fetched, rev);
        setFullyLoaded(true);
      } catch (retryError) {
        if (!current()) return;
        console.error('Error loading library:', retryError);
        if (!cached) setLoadError(true);
      }
    } finally {
      if (current()) setLoading(false);
    }
  }, [canSeeAll]);

  // Hydrate immediately from localStorage cache on mount (before Firebase Auth
  // settles) so returning visitors see the shelf in <50ms instead of a blank
  // skeleton. `allowedBooks` still filters out restricted items until auth confirms.
  useEffect(() => {
    const quick = readBookCache('public') || readBookCache('full');
    if (quick?.books?.length) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setBooks(quick.books);
      setLoading(false);
    }
  }, []);

  // Re-runs once the session settles, because what a reader may ask for
  // depends on whether they have been approved.
  useEffect(() => {
    if (authLoading) return;
    // set-state-in-effect: load() is a fetch against Firestore — subscribing
    // to an external system is what effects are for. Its opening
    // setLoadError/setFullyLoaded clear the last run's outcome before this
    // one starts; deferring them past the first await would leave a stale
    // error banner on screen while the new request is in flight.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load();
  }, [load, authLoading]);

  // Adopt whatever the shared link or back-button history asked for.
  useEffect(() => {
    const { q, filters: fromUrl, page: fromPage, sort: fromSort } = readUrlState();
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (q) setQueryText(q);
    if (Object.keys(fromUrl).length) setFilters(fromUrl);
    if (fromSort && fromSort !== 'desc') setSortOrder(fromSort);
    if (fromPage > 1) setPage(fromPage);
    setUrlReady(true);
  }, []);

  // Mirror the current view (including page and sort) back into the address bar
  // so pressing Back from a book page returns to the exact page you were on.
  useEffect(() => {
    if (!urlReady) return;
    const params = new URLSearchParams();
    if (queryText.trim()) params.set('q', queryText.trim());
    for (const key of URL_FILTERS) {
      if (filters[key]) params.set(key, filters[key]);
    }
    if (sortOrder && sortOrder !== 'desc') params.set('sort', sortOrder);
    if (page > 1) params.set('page', String(page));
    const search = params.toString();
    const next = `${window.location.pathname}${search ? `?${search}` : ''}`;
    if (next !== window.location.pathname + window.location.search) {
      window.history.replaceState(null, '', next);
    }
  }, [queryText, filters, sortOrder, page, urlReady]);

  // "/" jumps to the search box the way it does in every library catalogue.
  useEffect(() => {
    const onKey = (e) => {
      if (e.key !== '/' || e.metaKey || e.ctrlKey || e.altKey) return;
      const tag = document.activeElement?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || document.activeElement?.isContentEditable) return;
      e.preventDefault();
      searchRef.current?.focus();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const allowedBooks = useMemo(
    () => books.filter((book) => !book.restricted || canSeeAll),
    [books, canSeeAll]
  );

  const visibleBooks = useMemo(() => {
    if (!isAdmin || adminShelfView === 'all') return allowedBooks;
    if (adminShelfView === 'restricted') return allowedBooks.filter((book) => Boolean(book.restricted));
    return allowedBooks.filter((book) => !book.restricted);
  }, [allowedBooks, isAdmin, adminShelfView]);

  const deferredQuery = useDeferredValue(queryText);

  const { results, matchBadges } = useMemo(() => {
    const hasQuery = deferredQuery.trim() !== '';
    const badges = new Map();
    const scored = [];

    for (const book of visibleBooks) {
      let passFilters = true;
      for (const [key, value] of Object.entries(filters)) {
        if (!value) continue;
        if (key === 'person') {
          if (!hasBookName(book, value)) { passFilters = false; break; }
          continue;
        }
        // String conversion matters for year, which may be stored as a number.
        if (String(book[key] ?? '').trim() !== value) { passFilters = false; break; }
      }
      if (!passFilters) continue;

      if (!hasQuery) {
        scored.push({ book, score: 0 });
        continue;
      }

      const tocEntries = book.toc ? parseToc(book.toc) : [];
      const match = scoreBookMatch(book, deferredQuery, tocEntries);
      if (!match) continue;

      if (match.matchBadge) badges.set(book.id, match.matchBadge);
      scored.push({ book, score: match.score });
    }

    if (sortOrder === 'title') {
      scored.sort((a, b) =>
        String(a.book.title ?? '').localeCompare(String(b.book.title ?? ''), 'th')
      );
    } else if (sortOrder === 'title-desc') {
      scored.sort((a, b) =>
        String(b.book.title ?? '').localeCompare(String(a.book.title ?? ''), 'th')
      );
    } else if (sortOrder === 'asc') {
      scored.reverse();
    } else if (hasQuery) {
      // Relevance-first when actively searching, preserving newest-first ties.
      scored.sort((a, b) => b.score - a.score);
    }

    return { results: scored.map((s) => s.book), matchBadges: badges };
  }, [visibleBooks, filters, deferredQuery, sortOrder]);

  /**
   * A fresh query or sort means a fresh first page, and no leftover highlight
   * in a suggestion list that has just been rebuilt.
   *
   * Adjusted during render rather than in an effect. React applies these
   * before it paints, so the shelf never shows one frame of page 5 of a list
   * that has just become one page long — where an effect would have let that
   * frame through and then corrected it.
   *
   * The key is a string because `filters` is a new object every time it
   * changes; entries are sorted so that setting A then B looks the same as B
   * then A, and falsy values are dropped so clearing a filter matches never
   * having set it.
   */
  const viewKey = JSON.stringify([
    queryText,
    sortOrder,
    adminShelfView,
    Object.entries(filters).filter(([, v]) => Boolean(v)).sort(),
  ]);
  const [prevViewKey, setPrevViewKey] = useState(viewKey);
  if (viewKey !== prevViewKey) {
    setPrevViewKey(viewKey);
    // Do not clobber a `?page=N` loaded from the URL on initial mount.
    if (urlReady) setPage(1);
    setHighlight(-1);
  }

  // --- Autocomplete ---
  const suggestions = useMemo(() => {
    const q = queryText.trim().toLowerCase();
    if (!q) return [];

    const buckets = { topics: [], author: [], translator: [], publisher: [], category: [], type: [], title: [] };
    const seen = { topics: new Set(), author: new Set(), translator: new Set(), publisher: new Set(), category: new Set(), type: new Set(), title: new Set() };
    const caps = { title: 3, topics: 4, author: 3, translator: 3, publisher: 2, category: 2, type: 2 };

    for (const book of visibleBooks) {
      for (const key of Object.keys(buckets)) {
        // Each credited person is its own suggestion — searching for the
        // second author of a book has to offer that author, not "A,B".
        for (const value of asList(book[key])) {
          if (seen[key].has(value)) continue;
          if (buckets[key].length >= caps[key]) break;
          if (matchesSuggestion(value, queryText)) {
            seen[key].add(value);
            buckets[key].push(value);
          }
        }
      }
    }

    // Flatten so arrow keys can walk the list as one sequence.
    return SUGGESTION_GROUPS.flatMap((group) =>
      buckets[group.key].map((value) => ({ ...group, value }))
    );
  }, [queryText, visibleBooks]);

  const suggestionsOpen = showSuggestions && queryText.trim() !== '' && suggestions.length > 0;

  const activeFilters = Object.entries(filters).filter(([, v]) => Boolean(v));
  const activeCount = activeFilters.length;
  const narrowed = activeCount > 0 || queryText.trim() !== '';

  /**
   * The tally rolls to its new value rather than swapping. The chip that was
   * pressed is at the bottom of a phone screen and this line is at the top —
   * counting is what says the press did something.
   */
  const shownTotal = useCountUp(visibleBooks.length);
  const shownResults = useCountUp(results.length);

  /** What "สุ่มเล่ม" draws from: whatever the filters currently allow. */
  const pool = narrowed ? results : visibleBooks;
  const openRandomBook = () => {
    if (pool.length === 0) return;
    const book = pool[Math.floor(Math.random() * pool.length)];
    router.push(`/book/${getLangPath(book.language)}/${book.id}`);
  };

  const uniqueSorted = useCallback(
    (key, sorter) =>
      // flatMap through asList: a two-author book puts both names in the rail,
      // and a single-string field still yields exactly one.
      Array.from(new Set(visibleBooks.flatMap((b) => asList(b[key])))).sort(sorter),
    [visibleBooks]
  );

  const thai = (a, b) => String(a).localeCompare(String(b), 'th');

  /**
   * The chip row runs on language, not category.
   *
   * Categories are a long tail — dozens of them, most holding one or two books,
   * so the row wrapped into a wall of pills nobody read. Language is the first
   * question a reader actually has, and there are only ever a handful. Counts
   * come along because "is there anything in Thai?" deserves an answer before
   * the click, and they double as a hint that the shelf is still filling in.
   */
  const languageChips = useMemo(() => {
    const counts = new Map();
    for (const book of visibleBooks) {
      const value = String(book.language ?? '').trim();
      if (!value) continue;
      counts.set(value, (counts.get(value) || 0) + 1);
    }
    return Array.from(counts, ([value, count]) => ({ value, count }))
      // Biggest shelf first; ties fall back to Thai collation so the order is
      // stable rather than dependent on which book loaded first.
      .sort((a, b) => b.count - a.count || thai(a.value, b.value));
  }, [visibleBooks]);

  const categories = useMemo(() => uniqueSorted('category', thai), [uniqueSorted]);
  const authors = useMemo(() => uniqueSorted('author', thai), [uniqueSorted]);
  const translators = useMemo(() => uniqueSorted('translator', thai), [uniqueSorted]);
  const publishers = useMemo(() => uniqueSorted('publisher', thai), [uniqueSorted]);
  const types = useMemo(() => uniqueSorted('type', thai), [uniqueSorted]);
  const languages = useMemo(() => uniqueSorted('language', thai), [uniqueSorted]);
  const years = useMemo(
    () => uniqueSorted('year', (a, b) => Number(b) - Number(a)).map(String),
    [uniqueSorted]
  );

  const setFilter = (key, value) =>
    setFilters((prev) => {
      const next = { ...prev };
      // All name entry points open the same shelf, regardless of the role
      // where the reader found the name. Other filters still narrow it.
      const isName = key === 'person' || BOOK_NAME_ROLES.some((role) => role.key === key);
      const filterKey = isName ? 'person' : key;
      if (isName) delete next.publisher;
      if (value) next[filterKey] = value;
      else delete next[filterKey];
      return next;
    });

  const resetAll = () => {
    setFilters({});
    setQueryText('');
  };

  const applySuggestion = (item) => {
    if (item.key === 'title' || item.key === 'topics') setQueryText(item.value);
    else {
      setFilter(item.key, item.value);
      setQueryText('');
    }
    setShowSuggestions(false);
    setHighlight(-1);
  };

  const onSearchKeyDown = (e) => {
    if (e.key === 'Escape') {
      if (suggestionsOpen) setShowSuggestions(false);
      else setQueryText('');
      return;
    }
    if (!suggestionsOpen) return;

    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setHighlight((i) => (i + 1) % suggestions.length);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setHighlight((i) => (i <= 0 ? suggestions.length - 1 : i - 1));
    } else if (e.key === 'Enter' && highlight >= 0) {
      e.preventDefault();
      applySuggestion(suggestions[highlight]);
    }
  };

  const shelfEntries = useMemo(() => groupBooksIntoAlbums(results), [results]);

  const pageCount = Math.max(1, Math.ceil(shelfEntries.length / PAGE_SIZE));
  // The shelf can shrink under a new filter while sitting on a high page.
  const current = Math.min(page, pageCount);
  const shown = shelfEntries.slice((current - 1) * PAGE_SIZE, current * PAGE_SIZE);

  // One book may appear in several roles, while the result total counts it once.
  const nameSections = filters.person
    ? BOOK_NAME_ROLES.map((role) => {
      const roleBooks = results.filter((book) => hasPerson(book[role.key], filters.person));
      return {
        ...role,
        books: roleBooks,
        entries: groupBooksIntoAlbums(roleBooks),
      };
    }).filter((section) => section.books.length > 0)
    : [];

  const goToPage = (next) => {
    setPage(next);
    // Otherwise page 5 opens halfway down page 4's covers.
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const filterSelects = [
    ['category', categories],
    ['type', types],
    ['language', languages],
    ['year', years],
    ['publisher', publishers],
  ];

  return (
    <div className="container">
      <section className={styles.hero}>
        <p className="eyebrow">Al-Maktabah Al-Athariyyah</p>
        <h1 className={styles.heroTitle}>คลังหนังสืออิสลาม</h1>
        <p className={styles.heroSub}>
          รวบรวมตำราคลาสสิกไว้ในที่เดียว ค้นหาง่าย เปิดอ่านได้ทันที
        </p>
      </section>

      <header className={styles.bar}>
        <p className={styles.count} aria-live="polite">
          {loading ? (
            'กำลังโหลดรายการ…'
          ) : narrowed ? (
            <>พบ <span className="tally-num">{shownResults.toLocaleString('th-TH')}</span>{' '}
              จาก <span className="tally-num">{shownTotal.toLocaleString('th-TH')}</span> เล่ม</>
          ) : (
            <><span className="tally-num">{shownTotal.toLocaleString('th-TH')}</span> เล่มในคลัง</>
          )}
          {!loading && !fullyLoaded && !loadError && (
            <span className={styles.stillLoading}> · กำลังโหลดเพิ่ม…</span>
          )}
        </p>

        <div className={styles.barTools}>
          <div className={styles.searchWrap}>
            <input
              ref={searchRef}
              className={styles.search}
              type="search"
              role="combobox"
              aria-expanded={suggestionsOpen}
              aria-controls="search-suggestions"
              aria-label="ค้นหาหนังสือ"
              autoComplete="off"
              placeholder="ค้นหาชื่อเรื่อง ผู้แต่ง หัวข้อ หรือเรื่องที่อยากรู้…"
              value={queryText}
              onChange={(e) => {
                setQueryText(e.target.value);
                setShowSuggestions(true);
              }}
              onFocus={() => setShowSuggestions(true)}
              onKeyDown={onSearchKeyDown}
              // A click on a suggestion fires after blur; give it room to land.
              onBlur={() => setTimeout(() => setShowSuggestions(false), 150)}
            />
            {queryText && (
              <button
                className={styles.searchClear}
                onClick={() => {
                  setQueryText('');
                  searchRef.current?.focus();
                }}
                aria-label="ล้างคำค้นหา"
              >
                <X size={14} />
              </button>
            )}
            <Search size={15} className={styles.searchIcon} />
            {!queryText && (
              <kbd className={styles.kbd} aria-hidden>/</kbd>
            )}

            {suggestionsOpen && (
              <div className={styles.suggestions} id="search-suggestions" role="listbox">
                {SUGGESTION_GROUPS.map((group) => {
                  const items = suggestions.filter((s) => s.key === group.key);
                  if (items.length === 0) return null;
                  return (
                    <div key={group.key} className={styles.suggestionGroup}>
                      <div className={styles.suggestionTitle}>{group.label}</div>
                      {items.map((item) => {
                        const index = suggestions.indexOf(item);
                        const Icon = item.icon;
                        return (
                          <button
                            key={`${group.key}-${item.value}`}
                            role="option"
                            aria-selected={index === highlight}
                            className={`${styles.suggestionItem} ${index === highlight ? styles.suggestionOn : ''}`}
                            onMouseEnter={() => setHighlight(index)}
                            onMouseDown={(e) => e.preventDefault()}
                            onClick={() => applySuggestion(item)}
                          >
                            <Icon size={14} className={styles.suggestionIcon} />
                            <span className={styles.suggestionText}>{item.value}</span>
                          </button>
                        );
                      })}
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          <button
            className={`btn ${showAiLibrarian ? 'btn-solid' : ''}`}
            onClick={() => setShowAiLibrarian((v) => !v)}
            aria-expanded={showAiLibrarian}
            title="ถาม AI บรรณารักษ์แนะนำหนังสือ"
          >
            <Sparkles size={15} />
            <span className={styles.hideMobile}>ถาม AI</span>
          </button>

          <button
            className={`btn ${showFilters ? 'btn-solid' : ''}`}
            onClick={() => setShowFilters((v) => !v)}
            aria-expanded={showFilters}
            aria-label="ตัวกรอง"
            title="ตัวกรอง"
          >
            <Filter size={15} />
            <span className={styles.hideMobile}>ตัวกรอง</span>
            {activeCount > 0 && <span className={styles.pip}>{activeCount}</span>}
          </button>

          {/* Four hundred books, and most readers never leave the first
              screenful. This opens one of them at random — drawn from what
              the current filters allow, so narrowing to Arabic and pressing
              it gives an Arabic book, not a surprise from the whole shelf. */}
          <button
            className="btn"
            onClick={openRandomBook}
            disabled={pool.length === 0}
            aria-label="เปิดเล่มสุ่ม"
            title="เปิดเล่มสุ่ม"
          >
            <Dices size={15} />
            <span className={styles.hideMobile}>สุ่มเล่ม</span>
          </button>
        </div>
      </header>

      {/* Admin-only shelf scope switcher: all / public-only / restricted-only */}
      {isAdmin && (
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: '0.5rem',
            flexWrap: 'wrap',
            marginBottom: '1rem',
            padding: '0.5rem 0.75rem',
            borderRadius: '10px',
            background: 'var(--surface-2, rgba(128,128,128,0.08))',
            border: '1px solid var(--border, rgba(128,128,128,0.18))',
            fontSize: '0.85rem',
          }}
        >
          <span style={{ opacity: 0.75, fontWeight: 500, marginRight: '0.25rem' }}>มุมมองแอดมิน:</span>
          {[
            { id: 'all', label: `ทั้งหมด (${allowedBooks.length.toLocaleString('th-TH')})` },
            { id: 'public', label: `สาธารณะ (${allowedBooks.filter((b) => !b.restricted).length.toLocaleString('th-TH')})` },
            { id: 'restricted', label: `สงวนสิทธิ์ (${allowedBooks.filter((b) => b.restricted).length.toLocaleString('th-TH')})` },
          ].map((opt) => (
            <button
              key={opt.id}
              type="button"
              onClick={() => setAdminShelfView(opt.id)}
              className={`btn ${adminShelfView === opt.id ? 'btn-solid' : ''}`}
              style={{ padding: '0.28rem 0.75rem', fontSize: '0.82rem' }}
            >
              {opt.label}
            </button>
          ))}
        </div>
      )}

      {/* Whatever is narrowing the shelf stays visible and removable. */}
      {activeCount > 0 && (
        <div className={styles.activeRow}>
          {activeFilters.map(([key, value]) => (
            <button
              key={key}
              className={styles.activePill}
              onClick={() => setFilter(key, '')}
              title={`เอา${FILTER_LABELS[key] || key}ออก`}
            >
              <span className={styles.activeKey}>{FILTER_LABELS[key] || key}</span>
              {value}
              <X size={13} />
            </button>
          ))}
          <button className={styles.activeClear} onClick={resetAll}>
            ล้างทั้งหมด
          </button>
        </div>
      )}

      {showFilters && (
        <div className={styles.filterBottomRow}>
          {filterSelects.map(([key, options]) => (
            <div key={key} className={styles.filterField}>
              <label className={styles.filterLabel} htmlFor={`filter-${key}`}>
                {FILTER_LABELS[key]}
              </label>
              <select
                id={`filter-${key}`}
                className={styles.filterSelect}
                value={key === 'publisher' ? (publishers.includes(filters.person) ? filters.person : '') : filters[key] || ''}
                onChange={(e) => setFilter(key, e.target.value)}
              >
                <option value="">ทั้งหมด</option>
                {options.map((o) => (
                  <option key={o} value={o}>{o}</option>
                ))}
              </select>
            </div>
          ))}
          <div className={`${styles.filterField} ${styles.sortFilterMobile}`}>
            <label className={styles.filterLabel} htmlFor="filter-sort">
              เรียงลำดับ
            </label>
            <select
              id="filter-sort"
              className={styles.filterSelect}
              value={sortOrder}
              onChange={(e) => setSortOrder(e.target.value)}
            >
              <option value="desc">ใหม่ไปเก่า</option>
              <option value="asc">เก่าไปใหม่</option>
              <option value="title">ชื่อเรื่อง ก–ฮ</option>
              <option value="title-desc">ชื่อเรื่อง ฮ–ก</option>
            </select>
          </div>
        </div>
      )}

      <div className={styles.chipsRow}>
        {languageChips.length > 0 ? (
          <div className={styles.chips} role="group" aria-label="กรองตามภาษา">
            <button
              className={`chip ${!filters.language ? 'chip-on' : ''}`}
              onClick={() => setFilter('language', '')}
            >
              ทุกภาษา
              <span className={styles.chipCount}>
                {visibleBooks.length.toLocaleString('th-TH')}
              </span>
            </button>
            {languageChips.map(({ value, count }) => (
              <button
                key={value}
                className={`chip ${filters.language === value ? 'chip-on' : ''}`}
                onClick={() => setFilter('language', filters.language === value ? '' : value)}
              >
                {value}
                <span className={styles.chipCount}>{count.toLocaleString('th-TH')}</span>
              </button>
            ))}
          </div>
        ) : (
          <div />
        )}
        
        {/* sortFilterDesktop, not sortFilter — the latter is not a class in
            this stylesheet, so it resolved to undefined and the wrapper went
            out with no class at all. The rule that hides this control below
            560px never fired, which is why the sort dropdown sat alone on its
            own row on a phone while a second copy of it waited inside the
            filter panel. */}
        <div className={styles.sortFilterDesktop}>
          <select
            value={sortOrder}
            onChange={(e) => setSortOrder(e.target.value)}
            className={styles.sortSelect}
          >
            <option value="desc">ใหม่ไปเก่า</option>
            <option value="asc">เก่าไปใหม่</option>
            <option value="title">ชื่อเรื่อง ก–ฮ</option>
            <option value="title-desc">ชื่อเรื่อง ฮ–ก</option>
          </select>
        </div>
      </div>

      {showAiLibrarian && (
        <AiLibrarian
          books={visibleBooks}
          onClose={() => setShowAiLibrarian(false)}
        />
      )}

      <div className={styles.layout}>
        <AuthorSidebar
          authors={authors}
          translators={translators}
          publishers={publishers}
          selectedPerson={filters.person || ''}
          onSelect={(name) => setFilter('person', name)}
        />

        <div className={styles.shelf}>
          {loading ? (
            <section className={styles.grid} aria-hidden>
              {Array.from({ length: 10 }).map((_, i) => (
                <div key={i} className={`${styles.skeleton} shimmer`}>
                  <div className={styles.skeletonCover} />
                  <div className={styles.skeletonLine} />
                  <div className={`${styles.skeletonLine} ${styles.skeletonShort}`} />
                </div>
              ))}
            </section>
          ) : loadError ? (
            <div className={styles.emptyBlock}>
              <p className={styles.emptyLead}>โหลดคลังหนังสือไม่สำเร็จ</p>
              <p className={styles.emptyBody}>
                การเชื่อมต่ออาจขัดข้องชั่วคราว ลองโหลดใหม่อีกครั้ง
              </p>
              <button className="btn btn-solid" onClick={load}>ลองใหม่</button>
            </div>
          ) : results.length === 0 ? (
            <div className={styles.emptyBlock}>
              <p className={styles.emptyLead}>
                {visibleBooks.length === 0 ? 'ยังไม่มีหนังสือในคลัง' : 'ไม่พบหนังสือที่ตรงกับเงื่อนไข'}
              </p>
              <p className={styles.emptyBody}>
                {visibleBooks.length === 0
                  ? isAdmin
                    ? 'เริ่มต้นด้วยการเพิ่มเล่มแรก หรืออัปโหลดทีละหลายเล่มจากแผงควบคุม'
                    : 'โปรดติดตามหนังสือเล่มใหม่เร็วๆ นี้'
                  : 'ลองเปลี่ยนคำค้นหา หรือเอาตัวกรองบางตัวออก'}
              </p>
              {visibleBooks.length === 0 ? (
                isAdmin ? <Link href="/admin" className="btn btn-solid">ไปที่แผงควบคุม</Link> : null
              ) : (
                <button className="btn" onClick={resetAll}>ล้างทั้งหมด</button>
              )}
            </div>
          ) : filters.person ? (
            <div className={styles.personSections}>
              {nameSections.map(({ key, label, books: sectionBooks, entries }) => (
                <section key={key} aria-labelledby={`name-section-${key}`}>
                  <h2 id={`name-section-${key}`} className={styles.sectionHead}>
                    {label} <span className={styles.sectionCount}>({sectionBooks.length.toLocaleString('th-TH')} เล่ม)</span>
                  </h2>
                  <div className={`${styles.grid} stagger`}>
                    {entries.map((entry) =>
                      entry.kind === 'album' ? (
                        <AlbumCard key={entry.id} album={entry} onOpen={setActiveAlbum} />
                      ) : (
                        <BookCard key={entry.id} book={entry.book} matchBadge={matchBadges.get(entry.book.id) || null} />
                      )
                    )}
                  </div>
                </section>
              ))}
            </div>
          ) : (
            <>
              <section className={`${styles.grid} stagger`}>
                {shown.map((entry) =>
                  entry.kind === 'album' ? (
                    <AlbumCard key={entry.id} album={entry} onOpen={setActiveAlbum} />
                  ) : (
                    <BookCard key={entry.id} book={entry.book} matchBadge={matchBadges.get(entry.book.id) || null} />
                  )
                )}
              </section>

              {pageCount > 1 && (
                <nav className={styles.pager} aria-label="หน้าของรายการหนังสือ">
                  <button
                    className={styles.pageStep}
                    onClick={() => goToPage(current - 1)}
                    disabled={current === 1}
                    aria-label="หน้าก่อนหน้า"
                  >
                    <ChevronLeft size={16} />
                  </button>

                  <ol className={styles.pageList}>
                    {pageWindow(current, pageCount).map((item) =>
                      typeof item === 'string' ? (
                        <li key={item} className={styles.pageGap} aria-hidden>…</li>
                      ) : (
                        <li key={item}>
                          <button
                            className={`${styles.pageNum} ${item === current ? styles.pageOn : ''}`}
                            onClick={() => goToPage(item)}
                            aria-label={`หน้า ${item}`}
                            aria-current={item === current ? 'page' : undefined}
                          >
                            {item.toLocaleString('th-TH')}
                          </button>
                        </li>
                      )
                    )}
                  </ol>

                  <button
                    className={styles.pageStep}
                    onClick={() => goToPage(current + 1)}
                    disabled={current === pageCount}
                    aria-label="หน้าถัดไป"
                  >
                    <ChevronRight size={16} />
                  </button>

                  <span className={styles.pageCount} aria-live="polite">
                    หน้า {current.toLocaleString('th-TH')} จาก {pageCount.toLocaleString('th-TH')}
                  </span>

                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      const n = Math.max(1, Math.min(pageCount, Math.floor(Number(jumpInput))));
                      if (Number.isFinite(n) && n >= 1) {
                        goToPage(n);
                        setJumpInput('');
                      }
                    }}
                    style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem', marginLeft: '0.5rem' }}
                  >
                    <input
                      type="number"
                      min={1}
                      max={pageCount}
                      value={jumpInput}
                      onChange={(e) => setJumpInput(e.target.value)}
                      placeholder="ไปหน้า…"
                      aria-label="พิมพ์เลขหน้าเพื่อข้ามไปทันที"
                      style={{
                        width: '4.8rem',
                        padding: '0.32rem 0.45rem',
                        fontSize: '0.82rem',
                        borderRadius: 'var(--r-sm)',
                        border: '1px solid var(--border)',
                        background: 'var(--surface)',
                        color: 'var(--fg)',
                        textAlign: 'center',
                      }}
                    />
                    <button
                      type="submit"
                      className={styles.pageNum}
                      style={{ padding: '0.32rem 0.65rem', width: 'auto' }}
                    >
                      ไป
                    </button>
                  </form>
                </nav>
              )}
            </>
          )}
        </div>
      </div>
      <AlbumModal album={activeAlbum} onClose={() => setActiveAlbum(null)} />
      <BackToTop />
    </div>
  );
}
