export const VERSION = 1;
export const INTERVALS = [1, 2, 4, 7, 15, 30];
export const CATEGORIES = { required: '必考词', basic: '基础词', advanced: '超纲词', unclassified: '待核对' };
export const STATUSES = { familiar: '熟悉', fuzzy: '模糊', unfamiliar: '陌生', spelling: '拼写困难' };
export const SLOT = /\[\[([a-z0-9-]+)\]\]/g;
const ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const WORD = /^[a-z]+(?:[-' ][a-z]+)*$/;
const has = (object, key) => Object.hasOwn(object, key);
const object = (value) => value && typeof value === 'object' && !Array.isArray(value);
const integer = (value, minimum = 0) => Number.isSafeInteger(value) && value >= minimum;
const expect = (condition, message) => { if (!condition) throw new Error(message); };

export function normalize(value) {
  return String(value ?? '').normalize('NFKC').trim().toLowerCase().replace(/[’‘]/g, "'").replace(/\s+/g, ' ');
}

export function makeBank(words) {
  expect(Array.isArray(words) && words.length <= 15000, '词库需要一个有效的 words 数组。');
  const byWord = new Map();
  const bySense = new Map();
  for (const item of words) {
    expect(object(item) && ID.test(item.id) && typeof item.word === 'string' && WORD.test(normalize(item.word)), '词条 ID 或英文原形无效。');
    expect(item.id === normalize(item.word).replace(/[' ]/g, '-'), `词条 ID 与规范化词形不一致（${item.id}）。`);
    expect(has(CATEGORIES, item.category) && (item.unit == null || (integer(item.unit, 1) && item.unit <= 100)), `分类或 Unit 无效（${item.id}）。`);
    expect(!byWord.has(item.id) && Array.isArray(item.senses) && item.senses.length <= 30, `词条重复或词义无效（${item.id}）。`);
    expect(item.variants == null || (Array.isArray(item.variants) && item.variants.every((word) => typeof word === 'string' && WORD.test(normalize(word)))), `拼写变体无效（${item.id}）。`);
    byWord.set(item.id, item);
    for (const sense of item.senses) {
      expect(object(sense) && ID.test(sense.id) && sense.id.startsWith(`${item.id}-`) && !bySense.has(sense.id), `词义 ID 重复或无效（${item.id}）。`);
      expect(typeof sense.pos === 'string' && sense.pos.length <= 20 && typeof sense.meaning === 'string' && sense.meaning.trim() && sense.meaning.length <= 350, `词性或中文释义无效（${sense.id}）。`);
      expect(['ipa', 'collocation', 'contrast', 'example'].every((key) => sense[key] == null || (typeof sense[key] === 'string' && sense[key].length <= 600)), `词义补充字段无效（${sense.id}）。`);
      bySense.set(sense.id, { ...sense, entry: item });
    }
  }
  return { words, byWord, bySense };
}

export function mergeBank(base, extra) {
  makeBank(extra);
  const words = new Map(base.map((item) => [item.id, item]));
  for (const item of extra) {
    const known = words.get(item.id);
    if (!known) { words.set(item.id, item); continue; }
    const senses = new Map(known.senses.map((sense) => [sense.id, sense]));
    for (const sense of item.senses) if (!senses.has(sense.id)) senses.set(sense.id, sense);
    words.set(item.id, { ...item, ...known, senses: [...senses.values()] });
  }
  return makeBank([...words.values()]);
}

export function storySlots(story) {
  return [...new Set(story.sections.flatMap((section) => [...section.matchAll(SLOT)].map((match) => match[1])))];
}

export function checkStory(story, bank, expected) {
  expect(object(story) && typeof story.id === 'string' && story.id.length <= 120 && ID.test(story.id) && typeof story.title === 'string' && story.title.trim() && story.title.length <= 120 && typeof story.genre === 'string' && story.genre.trim() && story.genre.length <= 60, '故事缺少有效的 id、title 或 genre。');
  expect(Array.isArray(story.sections) && story.sections.length > 0 && story.sections.length <= 100 && story.sections.every((part) => typeof part === 'string' && part.trim() && part.length <= 3000), '故事需要非空的 sections 段落数组。');
  const slots = storySlots(story);
  expect(slots.length && slots.every((id) => bank.bySense.has(id)), '故事含有缺失或未知的词义 ID。');
  const plain = [story.title, story.genre, ...story.sections].join('\n').replace(SLOT, '');
  expect(!plain.includes('[[') && !plain.includes(']]'), '故事有无法解析的单词占位符。');
  if (expected) {
    expect(slots.length === expected.length && expected.every((id) => slots.includes(id)), '故事必须包含任务要求的全部词义，且不可额外加入目标词。');
  }
  for (const id of slots) {
    const entry = bank.bySense.get(id).entry;
    for (const word of [entry.word, ...(entry.variants || [])]) {
      const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      expect(!new RegExp(`(^|[^a-z])${escaped}(?=[^a-z]|$)`, 'i').test(plain), `请用占位符代替正文中的目标英文（${word}）。`);
    }
  }
  return slots;
}

export function freshState() {
  return { version: VERSION, baseline: 0, records: {}, history: [], current: null, request: null, extra: [], stories: [], settings: { quota: 30, genre: '', theme: 'light', rate: 0.9, voice: '' } };
}

export function nextDay(state) { return state.baseline + state.history.length + 1; }

export function dueQueue(state, day = nextDay(state)) {
  const risk = { unfamiliar: 0, spelling: 1, fuzzy: 2, familiar: 3 };
  return Object.entries(state.records).filter(([, record]) => record.due !== null && record.due <= day)
    .sort(([idA, a], [idB, b]) => a.due - b.due || risk[a.status] - risk[b.status] || a.success - b.success || idA.localeCompare(idB))
    .map(([id]) => id);
}

export function learnedWords(state, bank) {
  return new Set([...bank.bySense].filter(([id]) => state.records[id]?.seen).map(([, sense]) => sense.entry.id));
}

const rank = { required: 0, basic: 1, advanced: 2, unclassified: 3 };

function selectFresh(slots, state, bank, count, excluded = []) {
  const known = new Set(Object.keys(state.records).map((id) => bank.bySense.get(id).entry.id));
  const picked = new Set(excluded.map((id) => bank.bySense.get(id).entry.id));
  const matches = slots.filter((id) => !known.has(bank.bySense.get(id).entry.id));
  matches.sort((a, b) => rank[bank.bySense.get(a).entry.category] - rank[bank.bySense.get(b).entry.category]);
  const ids = [];
  for (const id of matches) {
    if (ids.length >= count) break;
    const word = bank.bySense.get(id).entry.id;
    if (picked.has(word)) continue;
    picked.add(word);
    ids.push(id);
  }
  return ids;
}

export function taskFor(state, bank) {
  const review = dueQueue(state).slice(0, 10);
  const fresh = selectFresh([...bank.bySense.keys()], state, bank, state.settings.quota, review);
  const learned = learnedWords(state, bank);
  const extra = [...bank.bySense.keys()].filter((id) => !state.records[id] && learned.has(bank.bySense.get(id).entry.id)).slice(0, 5);
  return { day: nextDay(state), fresh, review, extra };
}

export function createLesson(story, day, entries) {
  return { story, day, entries, stage: 1, marked: {}, answers: {}, skipped: {}, first: null, statuses: {}, retries: {} };
}

export function planLesson(state, library, bank, reviewOnly = false) {
  const queue = dueQueue(state);
  const day = nextDay(state);
  const useCount = new Map();
  for (const record of state.history) useCount.set(record.storyId, (useCount.get(record.storyId) || 0) + 1);
  const learned = learnedWords(state, bank);
  const candidates = library.map((story) => {
    const slots = storySlots(story);
    const review = queue.filter((id) => slots.includes(id));
    const fresh = reviewOnly ? [] : selectFresh(slots, state, bank, state.settings.quota, review);
    const extra = reviewOnly ? [] : slots.filter((id) => !state.records[id] && learned.has(bank.bySense.get(id).entry.id)).slice(0, 5);
    const category = fresh.length ? Math.min(...fresh.map((id) => rank[bank.bySense.get(id).entry.category])) : 4;
    return { story, slots, review, fresh, extra, category };
  });
  candidates.sort((a, b) => reviewOnly
    ? b.review.length - a.review.length
    : Number(Boolean(b.fresh.length)) - Number(Boolean(a.fresh.length)) ||
      (a.story.genre === state.settings.genre ? -1 : 0) - (b.story.genre === state.settings.genre ? -1 : 0) ||
      a.category - b.category || b.fresh.length - a.fresh.length || b.extra.length - a.extra.length ||
      (useCount.get(a.story.id) || 0) - (useCount.get(b.story.id) || 0) || b.review.length - a.review.length);
  let main = candidates.find((candidate) => candidate.fresh.length || candidate.extra.length || candidate.review.length);
  if (!main) main = candidates.find((candidate) => candidate.slots.some((id) => state.records[id]?.seen));
  if (!main) return null;

  const available = new Set(candidates.flatMap(({ slots }) => slots));
  const review = queue.filter((id) => available.has(id)).slice(0, 10);
  const sections = [...main.story.sections];
  const fresh = [...main.fresh];
  const included = new Set(main.slots);
  if (!reviewOnly && fresh.length < state.settings.quota) {
    const supplement = candidates.find((candidate) => candidate.story.id !== main.story.id &&
      selectFresh(candidate.slots, state, bank, 1, [...fresh, ...review]).length);
    if (supplement) {
      const more = selectFresh(supplement.slots, state, bank, state.settings.quota - fresh.length, [...fresh, ...review]);
      sections.push(`附页 · ${supplement.story.title}`, ...supplement.story.sections);
      fresh.push(...more);
      for (const id of supplement.slots) included.add(id);
    }
  }
  const active = new Set([...fresh, ...main.extra, ...review]);
  const remaining = new Set(review.filter((id) => !included.has(id)));
  for (const id of review) {
    if (!remaining.has(id)) continue;
    const source = candidates.filter((candidate) => candidate.slots.includes(id))
      .sort((a, b) => b.slots.filter((slot) => remaining.has(slot)).length - a.slots.filter((slot) => remaining.has(slot)).length)[0];
    const excerpts = source.story.sections.filter((part) => [...part.matchAll(SLOT)].some((match) => remaining.has(match[1])));
    sections.push(`附页 · ${source.story.title}`, ...excerpts);
    for (const part of excerpts) for (const match of part.matchAll(SLOT)) remaining.delete(match[1]);
  }
  if (!active.size) {
    for (const id of main.slots.filter((slot) => state.records[slot]?.seen).slice(0, 10)) active.add(id);
  }
  const story = { ...main.story, sections };
  const entries = storySlots(story).filter((id) => active.has(id)).map((id) => ({
    id, kind: review.includes(id) ? 'review' : fresh.includes(id) ? 'new' : main.extra.includes(id) ? 'sense' : 'practice',
  }));
  return createLesson(story, day, entries);
}

export function matchesAnswer(answer, entry) {
  return [entry.word, ...(entry.variants || [])].map(normalize).includes(normalize(answer));
}

export function submit(lesson, bank) {
  if (lesson.stage !== 3 || lesson.first) return false;
  lesson.first = {};
  for (const { id } of lesson.entries) {
    const answer = normalize(lesson.answers[id]);
    const outcome = lesson.skipped[id] || !answer ? 'skipped' : matchesAnswer(answer, bank.bySense.get(id).entry) ? 'correct' : 'wrong';
    lesson.first[id] = { answer, outcome };
    lesson.statuses[id] = lesson.marked[id] ? 'unfamiliar' : outcome === 'correct' ? 'familiar' : outcome === 'wrong' ? 'spelling' : 'unfamiliar';
  }
  lesson.stage = 4;
  return true;
}

export function complete(state, bank) {
  const lesson = state.current;
  if (!lesson || lesson.stage !== 4 || !lesson.first || lesson.day !== nextDay(state)) return null;
  const day = lesson.day;
  const previousWords = learnedWords(state, bank);
  const newWords = new Set();
  let newSenses = 0;
  for (const { id, kind } of lesson.entries) {
    const previous = state.records[id];
    const word = bank.bySense.get(id).entry.id;
    if (kind === 'new' && !previousWords.has(word)) newWords.add(word);
    if (!previous?.seen) newSenses++;
    const correct = lesson.first[id].outcome === 'correct';
    const status = lesson.statuses[id];
    const pass = correct && status === 'familiar';
    let { first, anchor, step, due } = previous?.seen ? previous : { first: day, anchor: day, step: 0, due: day + 1 };
    if (!pass) { anchor = day; step = 0; due = day + INTERVALS[0]; }
    else if (previous?.seen && kind === 'review' && previous.due !== null && previous.due <= day) {
      step = Math.min(INTERVALS.length, step + 1);
      due = step === INTERVALS.length ? null : Math.max(day + 1, anchor + INTERVALS[step]);
    }
    state.records[id] = { first, anchor, step, due, status, seen: (previous?.seen || 0) + 1, success: (previous?.success || 0) + Number(correct) };
  }
  const outcomes = Object.values(lesson.first);
  const record = { day, storyId: lesson.story.id, title: lesson.story.title, newWords: newWords.size, newSenses, review: lesson.entries.filter((entry) => ['review', 'practice'].includes(entry.kind)).length, correct: outcomes.filter((item) => item.outcome === 'correct').length, wrong: outcomes.filter((item) => item.outcome === 'wrong').length, skipped: outcomes.filter((item) => item.outcome === 'skipped').length, lesson: structuredClone(lesson) };
  state.history.push(record);
  state.current = null;
  state.request = null;
  return record;
}

export function markReview(state, id, targetDay = nextDay(state)) {
  const record = state.records[id];
  if (!record) state.records[id] = { first: null, anchor: null, step: 0, due: targetDay, status: 'unfamiliar', seen: 0, success: 0 };
  else state.records[id] = { ...record, step: 0, anchor: Math.max(1, targetDay - 1), due: Math.min(record.due ?? targetDay, targetDay), status: 'fuzzy' };
}

export function statistics(state, bank) {
  const words = learnedWords(state, bank);
  const senses = [...bank.bySense.keys()].filter((id) => state.records[id]?.seen).length;
  const scored = state.history.reduce((total, item) => ({ correct: total.correct + item.correct, attempts: total.attempts + item.correct + item.wrong + item.skipped }), { correct: 0, attempts: 0 });
  const groups = {};
  const mastered = bank.words.filter((entry) => entry.senses.length && entry.senses.every((sense) => state.records[sense.id]?.seen && state.records[sense.id].step === INTERVALS.length)).length;
  for (const entry of bank.words) {
    for (const key of [entry.category, `${entry.category}/${entry.unit ?? '—'}`]) {
      groups[key] ??= { total: 0, studied: 0 };
      groups[key].total++;
      if (words.has(entry.id)) groups[key].studied++;
    }
  }
  return { words: words.size, senses, mastered, groups, ...scored, due: dueQueue(state), next: dueQueue(state, nextDay(state) + 1), pending: Object.values(state.records).filter((record) => record.due !== null).length };
}

function validateLesson(lesson, bank, day, completed) {
  expect(object(lesson) && lesson.day === day && integer(lesson.stage, 1) && lesson.stage <= 4 && (!completed || lesson.stage === 4), '学习阶段或虚拟日无效。');
  const slots = checkStory(lesson.story, bank);
  expect(Array.isArray(lesson.entries) && lesson.entries.length > 0 && lesson.entries.length <= slots.length, '故事目标词列表无效。');
  const ids = new Set();
  for (const entry of lesson.entries) {
    expect(object(entry) && slots.includes(entry.id) && !ids.has(entry.id) && ['new', 'sense', 'review', 'practice'].includes(entry.kind), '故事目标词匹配失败。');
    ids.add(entry.id);
  }
  for (const key of ['marked', 'skipped', 'answers', 'statuses', 'retries']) {
    expect(object(lesson[key]) && Object.keys(lesson[key]).every((id) => ids.has(id)), '学习输入或标记无效。');
  }
  expect(lesson.stage === 4 ? object(lesson.first) && Object.keys(lesson.first).length === ids.size : lesson.first === null, '首次答题结果与当前阶段不符。');
  if (lesson.stage === 4) {
    for (const id of ids) {
      const item = lesson.first[id];
      expect(object(item) && typeof item.answer === 'string' && ['correct', 'wrong', 'skipped'].includes(item.outcome) && has(STATUSES, lesson.statuses[id]), '答题结果无效。');
    }
  }
}

export function restoreState(raw, base) {
  expect(object(raw) && raw.version === VERSION && integer(raw.baseline) && raw.baseline <= 10000 && Array.isArray(raw.history) && raw.history.length <= 2000 && object(raw.records) && Array.isArray(raw.stories) && raw.stories.length <= 2000 && Array.isArray(raw.extra), '无法识别备份版本或学习记录。');
  const bank = mergeBank(base, raw.extra);
  expect(object(raw.settings) && [20, 30, 50].includes(raw.settings.quota) && ['light', 'dark'].includes(raw.settings.theme) && typeof raw.settings.genre === 'string' && typeof raw.settings.voice === 'string' && Number.isFinite(raw.settings.rate) && raw.settings.rate >= 0.5 && raw.settings.rate <= 1.5, '学习设置无效。');
  for (const story of raw.stories) checkStory(story, bank);
  for (const [id, record] of Object.entries(raw.records)) {
    expect(bank.bySense.has(id) && object(record) && integer(record.seen) && integer(record.success) && record.success <= record.seen && integer(record.step) && record.step <= INTERVALS.length && has(STATUSES, record.status), '词义学习记录无效。');
    expect([record.first, record.anchor, record.due].every((value) => value === null || integer(value, 1)), '复习日期无效。');
  }
  for (const [index, item] of raw.history.entries()) {
    expect(object(item) && item.day === raw.baseline + index + 1 && typeof item.title === 'string' && ['newWords', 'newSenses', 'review', 'correct', 'wrong', 'skipped'].every((key) => integer(item[key])), '历史记录格式不正确。');
    validateLesson(item.lesson, bank, item.day, true);
  }
  if (raw.current !== null) validateLesson(raw.current, bank, nextDay(raw), false);
  if (raw.request !== null) {
    expect(object(raw.request) && raw.request.day === nextDay(raw) && ['fresh', 'review', 'extra'].every((key) => Array.isArray(raw.request[key]) && raw.request[key].every((id) => bank.bySense.has(id))), '故事任务无效。');
  }
  return raw;
}

export function importHistory(state, data, bank) {
  expect(data.version === VERSION && integer(data.completed, 1) && data.completed <= 10000 && Array.isArray(data.pending) && data.pending.length <= 500, '历史导入文件格式无效。');
  expect(!state.baseline && !state.history.length && !state.current, '请在开始第一篇新学习前导入旧进度。');
  const pending = data.pending.map((item) => {
    expect(object(item) && bank.bySense.has(item.id) && integer(item.day, data.completed + 1) && item.day <= data.completed + 30, '历史词义 ID 或虚拟日无效。');
    return item;
  });
  state.baseline = data.completed;
  state.request = null;
  for (const item of pending) markReview(state, item.id, item.day);
}
