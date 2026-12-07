/**
 * Transliteration-tolerant search for Thai, Arabic, and English library queries.
 *
 * Readers searching an Islamic library rarely spell a scholar's name or Arabic
 * loanword the exact same way the catalogue does: "อุษัยมีน" vs "อุซัยมีน" vs
 * "Uthaymin", "หะดีษ" vs "ฮะดีษ", "ฟิกฮ์" vs "ฟิกฮฺ". Normalising both the
 * query and the haystack — plus expanding well-known scholar aliases — lets
 * any reasonable spelling find the canonical record.
 */

export function normalizeSearch(text) {
  return String(text ?? '')
    .toLowerCase()
    .normalize('NFD')
    // Strip Latin combining diacritics (ā, ī, ū, ṣ, ḥ, ṭ, etc.) without touching Thai vowels.
    .replace(/[\u0300-\u036f]/g, '')
    // Strip Thai phinthu (ฺ) and thanthakhat (์) which vary wildly across transliterations.
    .replace(/[\u0E3A\u0E4C]/g, '')
    // Fold common Thai transliteration equivalents for Arabic consonants.
    .replace(/[ษศซ]/g, 'ส')
    .replace(/[ฎฏ]/g, 'ด')
    .replace(/[หฮ]/g, 'ฮ')
    .replace(/[ฆค]/g, 'ค')
    // Strip punctuation/hyphens/apostrophes into spaces.
    .replace(/[’'`"“”‘’\-–—_.,:;!?()[\]{}\\/|]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Groups of equivalent terms across Thai and English transliterations.
 * If a query term matches any entry in a group, a haystack containing ANY
 * entry from that group counts as a match.
 */
const ALIAS_GROUPS = [
  ['uthaymin', 'uthaymeen', 'usaymin', 'อุษัยมีน', 'อุซัยมีน', 'อุไษมีน', 'อุไซมีน'],
  ['fawzan', 'fawzaan', 'เฟาซาน', 'ฟาวซาน'],
  ['albani', 'albaani', 'อัลบานี', 'อัลบานีย์', 'อัลบานีย'],
  ['ibn baz', 'bin baz', 'ibn baaz', 'bin baaz', 'บินบาซ', 'บิน บาซ', 'อิบนุบาซ', 'อิบนุ บาซ'],
  ['ibn taymiyyah', 'ibn taymiyah', 'taymiyyah', 'ตัยมียะฮ์', 'ตัยมียะฮ', 'ไตกียะฮ'],
  ['ibn al qayyim', 'ibn qayyim', 'qayyim', 'ก็อยยิม', 'กอยยิม'],
  ['ibn kathir', 'ibn katheer', 'กะซีร', 'กะษีร'],
  ['munajjid', 'มุนัจญิด', 'มุนัจญีด'],
  ['nawawi', 'nawawee', 'นะวาวี', 'นะวะวี', 'นะวาวีย์'],
  ['bukhari', 'bukhaari', 'บุคอรี', 'บุคอรีย์'],
  ['abdul wahhab', 'abdul-wahhab', 'อับดุลวะฮ์ฮาบ', 'อับดุลวะฮาบ', 'อับดิลวะฮาบ'],
  ['madkhali', 'rabee', 'ร่อบีอ', 'รอบีอ', 'มัดคอลี'],
  ['sadi', 'saadi', 'ซะอ์ดี', 'สะอ์ดี', 'ซะดี'],
  ['abbad', 'al-badr', 'อัลอับบาด', 'อับบาด'],
  ['ibn rajab', 'รอญับ', 'เราะญับ'],
  ['ajurri', 'อาญุรรี', 'อาญุรรีย์'],
  ['hadith', 'hadeeth', 'หะดีษ', 'ฮะดีษ', 'หะดิษ', 'ฮะดิษ'],
  ['fiqh', 'ฟิกฮ์', 'ฟิกฮฺ', 'ฟิกห'],
  ['aqidah', 'aqeedah', 'อะกีดะฮ์', 'อะกีดะฮฺ', 'อะกีดะห'],
  ['tawhid', 'tawheed', 'เตาฮีด', 'เตาฮีต'],
  ['tafsir', 'tafseer', 'ตัฟซีร', 'ตัฟสีร'],
  ['sunnah', 'ซุนนะฮ์', 'ซุนนะฮฺ', 'สุนนะฮ'],
  ['salafi', 'salafiyyah', 'ซะละฟี', 'สะละฟี', 'สลัฟ'],
  ['manhaj', 'มันฮัจญ์', 'มันฮัจ'],
  ['shia', 'shiite', 'ชีอะฮ์', 'ชีอะฮฺ', 'ชีอะห'],
  ['sufi', 'sufism', 'ซูฟี', 'ศูฟี'],
  ['ramadan', 'ramadhan', 'รอมฎอน', 'เราะมะฎอน', 'ร่อมะฎอน'],
  ['hijab', 'ฮิญาบ', 'หิญาบ'],
  ['dua', 'duaa', 'ดุอาอ์', 'ดุอาอฺ', 'ดุอา', 'ขอพร'],
  ['salah', 'salat', 'prayer', 'ละหมาด', 'ศอลาต', 'นมาซ'],
  ['fasting', 'sawm', 'siyam', 'ถือศีลอด', 'ศีลอด', 'ซิยาม', 'บวช'],
  ['zakat', 'zakah', 'ซะกาต', 'ซะกาด', 'ซะกาฮ'],
  ['hajj', 'umrah', 'ฮัจญ์', 'ฮัจญ', 'อุมเราะฮ์', 'อุมเราะฮ'],
  ['nikah', 'marriage', 'family', 'นิกาห', 'แต่งงาน', 'สมรส', 'ครอบครัว', 'สามี', 'ภรรยา'],
  ['parenting', 'children', 'เลี้ยงลูก', 'อบรมลูก', 'บุตร', 'พ่อแม่'],
  ['akhlaq', 'adab', 'manners', 'มารยาท', 'อัคลาก', 'อะดับ', 'จริยธรรม'],
  ['tawbah', 'repentance', 'เตาบะฮ์', 'เตาบะฮ', 'กลับตัว', 'ขออภัยโทษ'],
  ['akhirah', 'hereafter', 'อาคิเราะฮ์', 'อาคิเราะฮ', 'วันกิยามะฮ', 'กิยามะฮ', 'กุโบร์', 'สวรรค์', 'นรก'],
  ['riba', 'interest', 'ริบา', 'ดอกเบี้ย'],
  ['quran', 'quraan', 'กุรอาน', 'อัลกุรอาน', 'กรุอาน'],
  ['dhikr', 'zikr', 'ซิกรุลลอฮ', 'ซิกร', 'รำลึกถึงอัลลอฮ', 'อัซการ'],
  ['bidah', 'bida', 'บิดอะฮ์', 'บิดอะฮ', 'อุตริกรรม'],
  ['shirk', 'ชิริก', 'ชิรก', 'ตั้งภาคี'],
];

const NORM_GROUPS = ALIAS_GROUPS.map((g) => g.map(normalizeSearch).filter(Boolean));

/** Returns normalised variants for a single query term (always includes the term itself). */
function expandTerm(normTerm) {
  if (!normTerm) return [];
  const variants = new Set([normTerm]);
  if (normTerm.length >= 3) {
    for (const group of NORM_GROUPS) {
      if (group.some((alias) => alias === normTerm || (normTerm.length >= 4 && alias.includes(normTerm)))) {
        for (const alias of group) variants.add(alias);
      }
    }
  }
  return [...variants];
}

/**
 * True when every whitespace-separated term in `queryText` matches `rawHaystack`
 * under transliteration-tolerant normalisation and scholar/topic aliases.
 */
export function matchesSearch(rawHaystack, queryText) {
  const normQuery = normalizeSearch(queryText);
  if (!normQuery) return true;
  const terms = normQuery.split(' ').filter(Boolean);
  if (terms.length === 0) return true;

  const normHaystack = normalizeSearch(rawHaystack);
  const compactHaystack = normHaystack.replace(/\s+/g, '');

  return terms.every((term) => {
    const variants = expandTerm(term);
    return variants.some((v) => {
      if (normHaystack.includes(v)) return true;
      const compact = v.replace(/\s+/g, '');
      return compact.length >= 3 && compactHaystack.includes(compact);
    });
  });
}

/** Single-value match helper for autocomplete suggestions. */
export function matchesSuggestion(value, queryText) {
  return matchesSearch(value, queryText);
}

/**
 * Deep relevance scorer across metadata, topics, teaser, description, and TOC.
 *
 * Returns `null` when the book does not match `queryText`, or an object:
 *   { score, matchBadge }
 * where `matchBadge` explains a non-obvious content match (e.g. a matching TOC
 * chapter with page number, or a matching topic tag) so readers immediately
 * see *which* book covers the subject they searched for.
 */
export function scoreBookMatch(book, queryText, tocEntries = []) {
  const normQuery = normalizeSearch(queryText);
  if (!normQuery) return { score: 0, matchBadge: null };

  const title = String(book.title ?? '');
  const people = [
    ...(Array.isArray(book.author) ? book.author : [book.author]),
    ...(Array.isArray(book.translator) ? book.translator : [book.translator]),
    book.publisher,
  ]
    .filter(Boolean)
    .join(' ');
  const taxonomy = [book.category, book.type, book.year, book.level]
    .filter(Boolean)
    .join(' ');
  const topicsList = Array.isArray(book.topics)
    ? book.topics
    : book.topics
      ? [String(book.topics)]
      : [];
  const topicsText = topicsList.join(' ');
  const teaser = String(book.teaser ?? '');
  const description = String(book.description ?? '');
  const tocText = String(book.toc ?? '');

  // Full combined haystack ensures multi-word queries spanning two fields
  // (e.g. "เตาฮีด อุษัยมีน" or "ละหมาด มือใหม่") still match reliably.
  const combined = `${title} ${people} ${taxonomy} ${topicsText} ${teaser} ${description} ${tocText}`;
  if (!matchesSearch(combined, queryText)) return null;

  let score = 10;
  let matchBadge = null;

  const titleMatch = matchesSearch(title, queryText);
  if (titleMatch) score += 100;

  if (people && matchesSearch(people, queryText)) score += 65;
  if (taxonomy && matchesSearch(taxonomy, queryText)) score += 45;

  // Check matching topic tags
  const matchedTopic = topicsList.find((t) => matchesSearch(t, queryText));
  if (matchedTopic) {
    score += 75;
    if (!titleMatch) {
      matchBadge = { kind: 'topic', label: `หัวข้อ: ${matchedTopic}` };
    }
  } else if (topicsText && matchesSearch(topicsText, queryText)) {
    score += 55;
  }

  // Check matching TOC chapter (gives exact chapter + page hint!)
  if (tocEntries.length > 0) {
    const matchedChapter = tocEntries.find((entry) => matchesSearch(entry.title, queryText));
    if (matchedChapter) {
      score += 70;
      if (!titleMatch) {
        matchBadge = {
          kind: 'toc',
          label: matchedChapter.page
            ? `สารบัญ: ${matchedChapter.title} (หน้า ${matchedChapter.page})`
            : `สารบัญ: ${matchedChapter.title}`,
          page: matchedChapter.page || null,
        };
      }
    }
  } else if (tocText && matchesSearch(tocText, queryText)) {
    score += 50;
  }

  if (teaser && matchesSearch(teaser, queryText)) {
    score += 40;
    if (!titleMatch && !matchBadge) {
      matchBadge = { kind: 'preview', label: 'พบในคำโปรยหนังสือ' };
    }
  }

  if (description && matchesSearch(description, queryText)) {
    score += 30;
    if (!titleMatch && !matchBadge) {
      matchBadge = { kind: 'preview', label: 'พบในคำอธิบายเนื้อหา' };
    }
  }

  return { score, matchBadge };
}
