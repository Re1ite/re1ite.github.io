import {
  VERSION, INTERVALS, CATEGORIES, STATUSES, SLOT, normalize, makeBank, mergeBank, storySlots, checkStory, freshState, nextDay,
  dueQueue, taskFor, createLesson, planLesson, matchesAnswer, submit, complete, markReview, statistics, restoreState, importHistory,
} from './engine.mjs';
import { openStorage } from './store.mjs';

const view = document.querySelector('#ls-view');
const main = document.querySelector('#main');
const notice = document.querySelector('#ls-notice');
const routes = new Set(['dashboard', 'stories', 'review', 'vocabulary', 'settings']);
const listFilters = { query: '', category: '', unit: '', page: 0 };
const pageSize = 30;
const steps = ['盲读', '对照精读', '拼写自测', '结果'];
const outcomes = { correct: '正确', wrong: '错误', skipped: '跳过' };
const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
const pct = (numerator, denominator) => denominator ? `${Math.round(numerator / denominator * 1000) / 10}%` : '—';
let base, builtIn, builtInCoverage, bank, state, storage, archived = null;
let vocabDebounce, spellingSave;

function route() {
  const hash = location.hash.slice(1);
  return routes.has(hash) ? hash : 'dashboard';
}

function announce(message, error = false) {
  notice.textContent = message;
  notice.hidden = !message;
  notice.dataset.error = String(error);
}

function save() {
  if (!storage) return;
  storage.save(state).catch((error) => announce(`进度未保存。${error?.message || '请导出备份。'}`, true));
}

function go(page) {
  if (location.hash === `#${page}`) render(true);
  else location.hash = page;
}

function refreshBank() { bank = mergeBank(base, state.extra); }
function allStories() { return [...builtIn, ...state.stories]; }
function activeLesson() { return archived ?? state.current; }
const option = (value, label, current) => `<option value="${esc(value)}"${String(value) === String(current) ? ' selected' : ''}>${esc(label)}</option>`;
const button = (text, action, primary = false, data = '') => `<button type="button" class="ls-btn${primary ? ' primary' : ''}" data-action="${action}" ${data}>${esc(text)}</button>`;
const link = (label, target) => `<a class="ls-btn" href="#${target}">${esc(label)}</a>`;
const blank = (text) => `<p class="ls-muted">${esc(text)}</p>`;
const panels = (title, items) => `<section class="ls-panel"><h2>${esc(title)}</h2>${items}</section>`;
const metrics = (values) => `<div class="ls-metrics">${values.map(([label, value]) => `<div class="ls-metric"><strong>${esc(value)}</strong><span>${esc(label)}</span></div>`).join('')}</div>`;
const pageHeading = (title, summary = '') => `<h1>${esc(title)}</h1>${summary ? `<p class="ls-muted">${esc(summary)}</p>` : ''}`;

function progressRow(label, group = { total: 0, studied: 0 }) {
  const current = group.studied || 0;
  return `<div class="ls-line"><span>${esc(label)}</span><progress aria-label="${esc(label)}" value="${current}" max="${group.total || 1}"></progress><span>${current}/${group.total} · ${pct(current, group.total)}</span></div>`;
}

function dashboard() {
  const stats = statistics(state, bank);
  const learnable = bank.words.filter((entry) => entry.senses.length).length;
  const action = state.current ? '继续学习' : '开始阅读';
  return `<div class="ls-page">
    <section class="ls-hero"><p class="ls-meta">第 ${nextDay(state)} 篇 · 虚拟记忆日</p>
    <h1>${state.current ? esc(state.current.story.title) : '从一篇故事开始'}</h1>
    <p>${state.current ? `${steps[state.current.stage - 1]}阶段` : '在中文故事里遇见英文单词，读完试着拼出来。'}</p>
    <div class="ls-actions">${button(action, 'start', true)}${link('查看到期复习', 'review')}</div></section>
    ${metrics([['完成故事', nextDay(state) - 1], ['已学单词', `${stats.words}/${bank.words.length}`], ['首次拼写正确率', pct(stats.correct, stats.attempts)], ['本篇到期词义', stats.due.length]])}
    <div class="ls-grid">${panels('词汇覆盖', `${Object.entries(CATEGORIES).filter(([key]) => key !== 'unclassified' || stats.groups[key]).map(([key, label]) => progressRow(label, stats.groups[key])).join('')}<p class="ls-note">有释义的词条 ${learnable} 个，覆盖率按当前载入的实际词库计算。</p>`)}
    ${panels('学习记录', historyList(5))}</div></div>`;
}

function historyList(limit = 20) {
  const history = state.history.slice(-limit).reverse();
  const baseline = state.baseline ? `<p class="ls-note">导入的历史共 ${state.baseline} 篇。历史答题分数未计入统计。</p>` : '';
  if (!history.length) return `${blank('完成新故事后会显示详细记录。')}${baseline}`;
  return `<ul class="ls-items ls-history">${history.map((item) => `<li><button class="ls-textbutton" data-action="history" data-day="${item.day}">${esc(item.title)}</button><div class="ls-meta">第 ${item.day} 篇 · 首次 ${pct(item.correct, item.correct + item.wrong + item.skipped)} · 新增 ${item.newWords} 词</div></li>`).join('')}</ul>${baseline}`;
}

function genreSelect() {
  const genres = [...new Set(allStories().map((story) => story.genre))];
  if (state.settings.genre && !genres.includes(state.settings.genre)) genres.push(state.settings.genre);
  return `<label class="ls-field">题材<select class="ls-control" data-setting="genre">${option('', '按进度自动选择', state.settings.genre)}${genres.map((genre) => option(genre, genre, state.settings.genre)).join('')}</select></label>`;
}

function quotaSelect() {
  return `<label class="ls-field">每篇新词上限<select class="ls-control" data-setting="quota">${[20, 30, 50].map((count) => option(count, `${count} 个新词`, state.settings.quota)).join('')}</select></label>`;
}

function storiesPage() {
  const lesson = activeLesson();
  if (lesson) return lessonPage(lesson);
  return `<div class="ls-page">${pageHeading('情境故事', '按学习进度挑选原创故事，也可以导入为这次复习定制的故事。')}
    <div class="ls-grid">${panels('下一篇故事', `<div class="ls-toolbar">${genreSelect()}${quotaSelect()}</div>${button('开始阅读', 'start', true)}<p class="ls-note">可用的原创故事 ${builtIn.length} 篇，本地已导入 ${state.stories.length} 篇。</p>`)}
    ${panels('生成任务', taskPanel())}</div>${panels('阅读历史', historyList(40))}</div>`;
}

function renderParagraph(paragraph, lesson, stage, seen, lookup, readOnly) {
  if (paragraph.startsWith('附页 · ')) return `<p class="ls-appendix">${esc(paragraph)}</p>`;
  let line = '';
  let cursor = 0;
  for (const match of paragraph.matchAll(SLOT)) {
    line += esc(paragraph.slice(cursor, match.index));
    cursor = match.index + match[0].length;
    const id = match[1];
    const sense = bank.bySense.get(id);
    const index = lookup.get(id);
    if (index === undefined) {
      line = line.trimEnd() + esc(sense.meaning.split(/[；;]/)[0]);
      while (paragraph[cursor] === ' ') cursor++;
      continue;
    }
    if (stage <= 2) {
      line += `<button type="button" lang="en" class="ls-token" data-action="word" data-index="${index}" aria-pressed="${Boolean(lesson.marked[id])}">${esc(sense.entry.word)}</button>`;
      if (stage === 2) line += `<span class="ls-gloss">（${esc(sense.pos)} ${esc(sense.meaning)}）</span>`;
      continue;
    }
    if (readOnly) { line += esc(sense.meaning); continue; }
    const label = `【${sense.meaning}】`;
    const filled = Boolean(lesson.answers[id]);
    line += `<span class="ls-cloze"><button type="button" class="ls-clue${filled ? ' has-answer' : ''}" data-action="cloze" data-index="${index}" aria-controls="ls-answer-${index}">${esc(label)}</button>`;
    if (!seen.has(id)) {
      const answer = lesson.answers[id] || '';
      line += `<span class="ls-answerbox" id="ls-answer-${index}"${answer ? '' : ' hidden'}><input class="ls-spelling" aria-label="词 ${index + 1} 的英文原形" type="text" lang="en" inputmode="text" autocomplete="off" autocapitalize="none" spellcheck="false" data-answer="${index}" maxlength="90" value="${esc(answer)}">${button('跳过', 'skip', false, `data-index="${index}"`)}</span>`;
      seen.add(id);
    }
    line += '</span>';
  }
  return `<p>${line}${esc(paragraph.slice(cursor))}</p>`;
}

function lessonPage(lesson) {
  const readOnly = Boolean(archived);
  const stage = readOnly ? 2 : lesson.stage;
  const lookup = new Map(lesson.entries.map(({ id }, index) => [id, index]));
  const seen = new Set();
  const labels = ['阅读完毕，显示释义', '记忆完毕，开始自测', '提交答案', '完成本篇，进入下一篇'];
  const next = readOnly ? button('返回情境故事', 'close-history') : button(labels[stage - 1], 'advance', true);
  return `<div class="ls-reading"><div class="ls-meta">第 ${lesson.day} 篇 · ${esc(lesson.story.genre)}${readOnly ? ' · 历史阅读' : ''}</div>
    <h1>${esc(lesson.story.title)}</h1>${readOnly ? `<div class="ls-actions">${next}</div>` : `<ol class="ls-steps">${steps.map((label, index) => `<li${stage === index + 1 ? ' aria-current="step"' : ''}>${label}</li>`).join('')}</ol>`}
    ${stage === 3 ? '<p class="ls-note">点击红色释义，输入目标词原形。按 Enter 去下一词，未作答视为跳过。</p>' : ''}
    ${stage === 4 ? resultPanel(lesson) : `<div class="ls-prose">${lesson.story.sections.map((part) => renderParagraph(part, lesson, stage, seen, lookup, readOnly)).join('')}</div>`}
    <div class="ls-actions">${next}</div><dialog id="ls-word-dialog" class="ls-panel ls-dialog"></dialog></div>`;
}

function resultPanel(lesson) {
  const scores = Object.values(lesson.first);
  const counts = Object.fromEntries(Object.keys(outcomes).map((key) => [key, scores.filter((item) => item.outcome === key).length]));
  const wellKnown = new Set(bank.words.filter((entry) => entry.senses.some((sense) => state.records[sense.id]?.seen)).map((entry) => entry.id));
  const newWords = new Set(lesson.entries.filter(({ kind }) => kind === 'new').map(({ id }) => bank.bySense.get(id).entry.id).filter((id) => !wellKnown.has(id)));
  const newSenses = lesson.entries.filter(({ id }) => !state.records[id]?.seen).length;
  const review = lesson.entries.filter(({ kind }) => ['review', 'practice'].includes(kind)).length;
  const pending = lesson.entries.filter(({ id }) => lesson.statuses[id] !== 'familiar' || lesson.first[id].outcome !== 'correct');
  return `${metrics([['首答正确率', pct(counts.correct, scores.length)], ['正确', counts.correct], ['错误', counts.wrong], ['跳过', counts.skipped], ['新学词汇', newWords.size], ['复习与抽查', review], ['新增词义', newSenses], ['需继续练习', pending.length]])}
    ${panels('逐词反馈', `<ul class="ls-items">${lesson.entries.map(({ id }, index) => {
      const { entry, pos, meaning } = bank.bySense.get(id);
      const score = lesson.first[id];
      const retry = lesson.retries[id];
      return `<li><div class="ls-toolbar ls-rating"><strong lang="en">${esc(entry.word)}</strong><span>${esc(pos)} ${esc(meaning)}</span><span class="ls-meta">首次${outcomes[score.outcome]}${score.answer ? ` · ${esc(score.answer)}` : ''}</span><label>掌握状态 <select class="ls-control" data-status="${index}">${Object.entries(STATUSES).map(([key, label]) => option(key, label, lesson.statuses[id])).join('')}</select></label></div>
      ${score.outcome !== 'correct' ? `<form class="ls-toolbar" data-retry="${index}"><input class="ls-control" type="text" aria-label="重试词 ${index + 1}" lang="en" autocomplete="off" spellcheck="false" maxlength="90" required><button class="ls-btn" type="submit">重试</button><span class="ls-meta" role="status">${retry ? esc(retry === 'correct' ? '重试正确' : '重试错误') : ''}</span></form>` : ''}</li>`;
    }).join('')}</ul>`)}`;
}

function reviewPage() {
  const currentDay = nextDay(state);
  const upcoming = Object.entries(state.records).filter(([, entry]) => entry.due !== null).sort((a, b) => a[1].due - b[1].due);
  const current = dueQueue(state);
  const mastered = Object.entries(state.records).filter(([, entry]) => entry.step === INTERVALS.length).length;
  return `<div class="ls-page">${pageHeading('间隔复习', '只有完成一篇故事才推进一个虚拟日。复习以首答和掌握状态为准。')}
    ${metrics([['本篇到期词义', current.length], ['已逾期', upcoming.filter(([, record]) => record.due < currentDay).length], ['排期中的词义', upcoming.length], ['长期掌握的词义', mastered]])}
    <div class="ls-actions">${button(state.current ? '继续当前故事' : '开始复习故事', 'review-start', true)}${button('生成含复习词的故事任务', 'task')}</div>
    ${panels('复习队列', upcoming.length ? `<ul class="ls-items">${upcoming.slice(0, 80).map(([id, item]) => {
      const sense = bank.bySense.get(id);
      return `<li><strong lang="en">${esc(sense.entry.word)}</strong> <span class="ls-muted">${esc(sense.pos)} ${esc(sense.meaning)}</span><div class="ls-meta">第 ${item.due} 篇 · ${item.due < currentDay ? '逾期 · ' : ''}${STATUSES[item.status]} · ${item.step}/${INTERVALS.length} 次累计复习</div></li>`;
    }).join('')}</ul>${upcoming.length > 80 ? '<p class="ls-note">显示最早到期的 80 个词义。</p>' : ''}` : blank('当前没有待复习词义。完成故事后会自动安排。'))}
    ${panels('复习节点', `<p>相对于学习起点，累计第 ${INTERVALS.join('、')} 个虚拟日。失败后从短间隔重新开始。未进入本篇的到期词继续留在队列。</p>${historyList(8)}`)}</div>`;
}

function senseDetails(sense) {
  return [['音标', sense.ipa], ['常用搭配', sense.collocation], ['辨析', sense.contrast], ['例句', sense.example]]
    .filter(([, value]) => value).map(([label, value]) => `<dt>${label}</dt><dd>${esc(value)}</dd>`).join('');
}

function listVocabulary() {
  const query = normalize(listFilters.query);
  const filtered = bank.words.filter((entry) => (!listFilters.category || entry.category === listFilters.category) &&
    (!listFilters.unit || String(entry.unit ?? '') === listFilters.unit) &&
    (!query || [entry.word, ...(entry.variants || []), ...entry.senses.map((sense) => sense.meaning)].some((text) => normalize(text).includes(query))));
  const maxPages = Math.max(1, Math.ceil(filtered.length / pageSize));
  listFilters.page = Math.min(listFilters.page, maxPages - 1);
  if (!filtered.length) return blank('没有匹配的词条。');
  const rows = filtered.slice(listFilters.page * pageSize, (listFilters.page + 1) * pageSize);
  return `<p class="ls-meta" role="status">${filtered.length} 个词条</p><ul class="ls-items">${rows.map((entry) => `<li><details><summary class="ls-vocab-head"><strong lang="en">${esc(entry.word)}</strong> · <span class="ls-meta">${CATEGORIES[entry.category]}${entry.unit ? ` · Unit ${entry.unit}` : ''}</span></summary>
    ${entry.senses.length ? `<ul class="ls-items">${entry.senses.map((sense) => {
      const item = state.records[sense.id];
      const status = item?.seen ? item.step === INTERVALS.length ? '长期掌握' : STATUSES[item.status] : item ? '待复习' : '未学习';
      const data = `data-id="${sense.id}"`;
      const details = senseDetails(sense);
      return `<li><strong>${esc(sense.pos)} ${esc(sense.meaning)}</strong> <span class="ls-meta">${status}</span>${details ? `<dl>${details}</dl>` : ''}<div class="ls-actions">${button('发音', 'speak', false, data)}${button('标记复习', 'queue-word', false, data)}</div></li>`;
    }).join('')}</ul>` : blank('此词条已定位到 Unit，暂无可用释义。')}</details></li>`).join('')}</ul>
    <div class="ls-actions"><button class="ls-btn" data-action="vocab-prev"${listFilters.page ? '' : ' disabled'}>上一页</button><span class="ls-meta">第 ${listFilters.page + 1} / ${maxPages} 页</span><button class="ls-btn" data-action="vocab-next"${listFilters.page + 1 >= maxPages ? ' disabled' : ''}>下一页</button></div>`;
}

function vocabUnits() {
  const units = [...new Set(bank.words.filter((entry) => entry.unit && (!listFilters.category || entry.category === listFilters.category)).map((entry) => entry.unit))].sort((a, b) => a - b);
  return option('', '全部 Unit', listFilters.unit) + units.map((unit) => option(unit, `Unit ${unit}`, listFilters.unit)).join('');
}

function vocabularyPage() {
  return `<div class="ls-page">${pageHeading('词库', '按分类和 Unit 复习，也可以搜索英文或中文释义。')}<p class="ls-meta">公开词库 ${base.length} 词，内置故事覆盖其中 ${builtInCoverage} 词。扩充词条的中文释义来自 <a href="https://github.com/skywind3000/ECDICT">ECDICT</a>。<a href="./data/ECDICT-LICENSE.txt">查看许可</a></p><div class="ls-toolbar">
    <input class="ls-control" type="search" id="ls-query" aria-label="搜索词库" placeholder="搜索英文或中文" value="${esc(listFilters.query)}">
    <select class="ls-control" id="ls-category" aria-label="词库分类">${option('', '全部分类', listFilters.category)}${Object.entries(CATEGORIES).map(([key, label]) => option(key, label, listFilters.category)).join('')}</select>
    <select class="ls-control" id="ls-unit" aria-label="Unit">${vocabUnits()}</select></div>
    <div class="ls-panel" id="ls-vocab-results">${listVocabulary()}</div></div>`;
}

function taskPanel() {
  const current = state.request;
  const counts = current && `${current.fresh.length} 个新词、${current.extra.length} 个新词义与 ${current.review.length} 个复习词义`;
  return `<p class="ls-muted">按当前词库与复习队列选词，再把提示词交给你使用的模型。生成的 JSON 可以在这里导入。</p>
    <div class="ls-actions">${button(current ? '重新选词' : '生成词汇任务', 'task', false, state.current ? 'disabled' : '')}${current ? button('复制提示词', 'copy-task') : ''}</div>
    ${current ? `<label class="ls-field">第 ${current.day} 篇 · ${counts}<textarea class="ls-control" readonly id="ls-task">${esc(promptFor(current))}</textarea></label>` : ''}
    <label class="ls-field">导入故事 JSON<input class="ls-control" type="file" accept=".json,application/json" id="ls-import-story"></label>`;
}

function promptFor(request) {
  const describe = (ids) => ids.map((id) => {
    const sense = bank.bySense.get(id);
    return `${id} | ${sense.entry.word} | ${sense.pos} | ${sense.meaning}`;
  }).join('\n');
  return `为 LexiStory 写一篇原创中文情境故事，题材${state.settings.genre ? `偏好 ${state.settings.genre}` : '自选'}。人物必须虚构，故事包含具体情节和转折。把指定英文原形自然嵌入中文，但每次出现都写成 [[词义ID]]，中文正文、标题和题材中不要拼出任何目标英文。根据给定词性与语境用词，只能使用清单中的 ID，每个 ID 至少出现一次。一次只返回一个 JSON 对象，不加 Markdown 代码围栏。\n\n格式\n{"id":"unique-lowercase-story-id","title":"中文标题","genre":"中文题材","sections":["第一个段落，中间出现 [[词义ID]]。","第二个段落。"]}\n\n新词\n${describe(request.fresh)}\n\n同词新义\n${describe(request.extra)}\n\n到期复习词\n${describe(request.review)}`;
}

function statisticsPanel(stats) {
  const units = Object.entries(stats.groups).filter(([key]) => key.includes('/')).sort(([a], [b]) => a.localeCompare(b, 'en', { numeric: true }));
  const recent = state.history.slice(-12);
  const trend = recent.length ? `<ul class="ls-chart" aria-label="最近 12 篇首答正确率">${recent.map((item) => {
    const total = item.correct + item.wrong + item.skipped;
    const ratio = total ? Math.round(100 * item.correct / total) : 0;
    return `<li title="第 ${item.day} 篇 · ${ratio}%"><span style="height:${ratio}%" aria-label="第 ${item.day} 篇 ${ratio}%"></span><small>${item.day}</small></li>`;
  }).join('')}</ul>` : blank('完成一次拼写测试并结束故事后会出现趋势。');
  return `${metrics([['已学词汇', stats.words], ['已学词义', stats.senses], ['词汇覆盖率', pct(stats.words, bank.words.length)], ['词义覆盖率', pct(stats.senses, bank.bySense.size)], ['完全掌握的词', stats.mastered], ['词汇掌握率', pct(stats.mastered, bank.words.length)], ['首次拼写正确率', pct(stats.correct, stats.attempts)], ['下一虚拟日到期', stats.next.length]])}
    ${panels('首答正确率趋势', trend)}
    ${panels('分类与 Unit', `${Object.entries(CATEGORIES).filter(([key]) => stats.groups[key]).map(([key, label]) => progressRow(label, stats.groups[key])).join('')}<details><summary>查看各 Unit 进度</summary>${units.map(([key, group]) => {
      const [category, unit] = key.split('/');
      return progressRow(`${CATEGORIES[category]} ${unit === '—' ? '' : `Unit ${unit}`}`, group);
    }).join('')}</details>`)}`;
}

function voiceOptions() {
  const voices = globalThis.speechSynthesis?.getVoices().filter((voice) => /^en\b/i.test(voice.lang)) || [];
  const options = option('', '浏览器默认英文发音', state.settings.voice);
  return options + voices.map((voice) => option(voice.voiceURI, `${voice.name} (${voice.lang})`, state.settings.voice)).join('');
}

function settingsPage() {
  const controls = `<div class="ls-grid">${quotaSelect()}${genreSelect()}<label class="ls-field">阅读外观<select class="ls-control" data-setting="theme">${option('light', '浅色', state.settings.theme)}${option('dark', '深色', state.settings.theme)}</select></label><label class="ls-field">英文发音<select class="ls-control" data-setting="voice" id="ls-voices">${voiceOptions()}</select></label><label class="ls-field">语速（${state.settings.rate}×）<input class="ls-control" type="range" min="0.5" max="1.5" step="0.1" data-setting="rate" value="${state.settings.rate}"></label><div class="ls-actions">${button('试听英语发音', 'sample-audio')}</div></div>`;
  const backups = `<p>学习进度、本地导入的词库与故事保存在此浏览器。备份可以迁移到另一个浏览器或设备。</p>
    <div class="ls-actions">${button('导出 JSON 备份', 'export', true)}${button('下载词库 JSON 示例', 'bank-template')}</div>
    <div class="ls-grid ls-toolbar"><label class="ls-field">导入备份或历史进度<input class="ls-control" type="file" accept=".json,application/json" id="ls-import-progress"></label><label class="ls-field">导入本地词库<input class="ls-control" type="file" accept=".json,application/json" id="ls-import-bank"></label></div>
    <p class="ls-note">当前共 ${bank.words.length} 个词条与 ${bank.bySense.size} 个词义。内置故事覆盖 ${builtInCoverage} 个词，其他带释义的词可以加入故事生成任务。词书的本地导入文件可能含 OCR 误差。</p>`;
  return `<div class="ls-page">${pageHeading('统计与设置')}${statisticsPanel(statistics(state, bank))}<div class="ls-grid">${panels('学习设置', controls)}${panels('本地数据', backups)}</div>${panels('完整学习历史', historyList(2000))}</div>`;
}

const pages = { dashboard, stories: storiesPage, review: reviewPage, vocabulary: vocabularyPage, settings: settingsPage };

function render(focus = false) {
  if (!state) return;
  document.body.dataset.theme = state.settings.theme;
  const page = route();
  for (const item of document.querySelectorAll('[data-view]')) {
    if (item.dataset.view === page) item.setAttribute('aria-current', 'page');
    else item.removeAttribute('aria-current');
  }
  document.querySelector('#ls-side-day').textContent = `虚拟记忆日 ${nextDay(state)}`;
  view.innerHTML = pages[page]();
  view.setAttribute('aria-busy', 'false');
  if (focus) {
    main.focus({ preventScroll: true });
    window.scrollTo(0, 0);
  }
}

function start(reviewOnly = false) {
  archived = null;
  if (!state.current) {
    state.current = planLesson(state, allStories(), bank, reviewOnly);
    if (!state.current) { announce('暂无可练的故事。你可以生成任务并导入一篇新故事。'); go('stories'); return; }
    save();
  }
  announce('');
  go('stories');
}

function speak(word) {
  if (!globalThis.speechSynthesis || typeof SpeechSynthesisUtterance !== 'function') {
    announce('此浏览器没有可用的英文发音功能。', true);
    return;
  }
  const utterance = new SpeechSynthesisUtterance(word);
  utterance.lang = 'en-US';
  utterance.rate = state.settings.rate;
  const voice = speechSynthesis.getVoices().find((item) => item.voiceURI === state.settings.voice);
  if (voice) utterance.voice = voice;
  utterance.onerror = (event) => {
    if (!['canceled', 'interrupted'].includes(event.error)) announce('发音失败，请检查浏览器的英文语音设置。', true);
  };
  speechSynthesis.cancel();
  speechSynthesis.speak(utterance);
}

function displayWord(index) {
  const lesson = activeLesson();
  const id = lesson.entries[index].id;
  const { entry } = bank.bySense.get(id);
  const dialog = document.querySelector('#ls-word-dialog');
  const reveal = lesson.stage !== 1 || archived;
  dialog.innerHTML = `<h2 id="ls-dialog-heading" lang="en">${esc(entry.word)}</h2>
    ${reveal ? `<ul class="ls-items">${entry.senses.map((item) => `<li><strong>${esc(item.pos)} ${esc(item.meaning)}</strong>${item.id === id ? ' <span class="ls-meta">本篇语境</span>' : ''}<dl>${senseDetails(item)}</dl></li>`).join('')}</ul>` : ''}
    <div class="ls-actions">${button('发音', 'speak', false, `data-id="${id}"`)}${archived ? '' : button(lesson.marked[id] ? '取消标记' : '标记不熟悉', 'mark', false, `data-index="${index}"`)}${button('关闭', 'close-dialog')}</div>`;
  dialog.setAttribute('aria-labelledby', 'ls-dialog-heading');
  if (!dialog.open) dialog.showModal();
}

function focusAnswer(index) {
  const holder = document.querySelector(`#ls-answer-${index}`);
  if (!holder) return;
  holder.hidden = false;
  holder.querySelector('input').focus();
}

function nextAnswer(index) {
  if (index + 1 < state.current.entries.length) focusAnswer(index + 1);
  else view.querySelector('[data-action="advance"]')?.focus();
}

function download(name, data) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = name;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function chooseTask() {
  if (state.current) { announce('请先完成当前故事。', true); return; }
  const request = taskFor(state, bank);
  if (![...request.fresh, ...request.review, ...request.extra].length) { announce('目前没有可加入任务的新词或复习词。'); return; }
  state.request = request;
  save();
  go('stories');
}

async function importLocal(input) {
  const file = input.files[0];
  if (!file) return;
  try {
    if (file.size > 25 * 1024 * 1024) throw new Error('单个 JSON 文件需要小于 25 MB。');
    const parsed = JSON.parse((await file.text()).replace(/^\uFEFF/, ''));
    if (!parsed || typeof parsed !== 'object') throw new Error('文件不是可识别的 JSON 对象。');
    if (input.id === 'ls-import-story') {
      const story = parsed.kind === 'lexistory-story' ? parsed.story : parsed;
      const request = state.request;
      if (!story || allStories().some((item) => item.id === story.id)) throw new Error('故事 ID 重复或无效。');
      const target = request ? [...request.fresh, ...request.review, ...request.extra] : undefined;
      checkStory(story, bank, target);
      if (request && (state.current || request.day !== nextDay(state))) throw new Error('当前故事任务已过期。');
      state.stories.push(story);
      if (request) {
        const entries = target.map((id) => ({ id, kind: request.review.includes(id) ? 'review' : request.extra.includes(id) ? 'sense' : 'new' }));
        state.current = createLesson(story, request.day, entries);
        state.request = null;
      }
      announce('故事已导入。');
    } else if (input.id === 'ls-import-bank') {
      if (parsed.kind !== 'lexistory-bank' || parsed.version !== VERSION) throw new Error('词库文件需为 LexiStory 词库第 1 版。');
      const imported = makeBank(parsed.words);
      const nextExtra = mergeBank(state.extra, imported.words).words;
      const targetBank = mergeBank(base, nextExtra);
      state.extra = nextExtra;
      if (!state.current) state.request = null;
      bank = targetBank;
      announce(`已载入本地词库，当前共 ${bank.words.length} 个词条。`);
    } else if (parsed.kind === 'lexistory-history') {
      importHistory(state, parsed, bank);
      announce(`已导入 ${state.baseline} 篇历史进度和待复习词。`);
    } else if (parsed.kind === 'lexistory-backup' && parsed.version === VERSION) {
      const restored = restoreState(parsed.state, base);
      if ((state.history.length || state.current || state.extra.length || state.baseline) && !confirm('导入备份会替换这个浏览器中的 LexiStory 进度。要继续吗？')) return;
      state = restored;
      refreshBank();
      announce('已恢复备份。');
    } else throw new Error('请选择 LexiStory 的学习备份或历史文件。');
    archived = null;
    save();
    render();
  } catch (error) {
    announce(`导入失败。${error.message}`, true);
  } finally {
    input.value = '';
  }
}

view.addEventListener('click', async (event) => {
  const control = event.target.closest('[data-action]');
  if (!control || !state) return;
  const { action, id, index: rawIndex, day } = control.dataset;
  const index = Number(rawIndex);
  switch (action) {
    case 'start': start(); break;
    case 'review-start': start(true); break;
    case 'advance': {
      const lesson = state.current;
      if (!lesson) break;
      if (lesson.stage < 3) lesson.stage++;
      else if (lesson.stage === 3) submit(lesson, bank);
      else {
        const result = complete(state, bank);
        if (!result) break;
        state.current = planLesson(state, allStories(), bank);
        announce(`已完成第 ${result.day} 篇。`);
      }
      save(); render(true); break;
    }
    case 'word': displayWord(index); break;
    case 'mark': {
      const senseId = state.current.entries[index].id;
      state.current.marked[senseId] = !state.current.marked[senseId];
      for (const token of view.querySelectorAll(`[data-action="word"][data-index="${index}"]`)) token.setAttribute('aria-pressed', String(state.current.marked[senseId]));
      save(); displayWord(index); break;
    }
    case 'close-dialog': document.querySelector('#ls-word-dialog').close(); break;
    case 'speak': speak(bank.bySense.get(id).entry.word); break;
    case 'sample-audio': speak('The story starts here.'); break;
    case 'cloze': focusAnswer(index); break;
    case 'skip': {
      const senseId = state.current.entries[index].id;
      state.current.skipped[senseId] = true;
      delete state.current.answers[senseId];
      const holder = document.querySelector(`#ls-answer-${index}`);
      holder.querySelector('input').value = '';
      holder.hidden = true;
      updateClue(index, false);
      save(); nextAnswer(index); break;
    }
    case 'queue-word': {
      markReview(state, id); save();
      announce(`${bank.bySense.get(id).entry.word} 已加入复习。`);
      control.closest('li').querySelector('.ls-meta').textContent = '待复习';
      break;
    }
    case 'history': {
      archived = state.history.find((item) => item.day === Number(day))?.lesson ?? null;
      go('stories'); break;
    }
    case 'close-history': archived = null; render(true); break;
    case 'vocab-prev': listFilters.page--; updateVocabulary(); break;
    case 'vocab-next': listFilters.page++; updateVocabulary(); break;
    case 'task': chooseTask(); break;
    case 'copy-task': {
      try { await navigator.clipboard.writeText(promptFor(state.request)); announce('已复制故事提示词。'); }
      catch { document.querySelector('#ls-task').select(); announce('请手动复制选中的提示词。'); }
      break;
    }
    case 'export': download('lexistory-backup.json', { kind: 'lexistory-backup', version: VERSION, state }); break;
    case 'bank-template': download('lexistory-bank-example.json', { kind: 'lexistory-bank', version: VERSION, words: [{ id: 'example', word: 'example', category: 'unclassified', unit: null, senses: [{ id: 'example-example', pos: 'n.', meaning: '例子' }] }] }); break;
  }
});

function updateVocabulary() {
  const results = view.querySelector('#ls-vocab-results');
  if (results) results.innerHTML = listVocabulary();
}

function updateClue(index, filled) {
  for (const clue of view.querySelectorAll(`[data-action="cloze"][data-index="${index}"]`)) clue.classList.toggle('has-answer', filled);
}

view.addEventListener('input', (event) => {
  const field = event.target;
  if (field.id === 'ls-query') {
    listFilters.query = field.value;
    listFilters.page = 0;
    clearTimeout(vocabDebounce);
    vocabDebounce = setTimeout(updateVocabulary, 110);
  }
  if (field.hasAttribute('data-answer') && state.current?.stage === 3) {
    const index = Number(field.dataset.answer);
    const id = state.current.entries[index].id;
    state.current.answers[id] = field.value;
    delete state.current.skipped[id];
    updateClue(index, Boolean(field.value));
    clearTimeout(spellingSave);
    spellingSave = setTimeout(save, 160);
  }
});

view.addEventListener('focusout', (event) => {
  if (event.target.hasAttribute('data-answer')) { clearTimeout(spellingSave); save(); }
});

view.addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && !event.isComposing && event.target.hasAttribute('data-answer')) {
    event.preventDefault();
    nextAnswer(Number(event.target.dataset.answer));
  }
});

view.addEventListener('change', (event) => {
  const field = event.target;
  if (field.type === 'file') { importLocal(field); return; }
  if (field.id === 'ls-category') {
    listFilters.category = field.value;
    listFilters.unit = '';
    listFilters.page = 0;
    view.querySelector('#ls-unit').innerHTML = vocabUnits();
    updateVocabulary();
  } else if (field.id === 'ls-unit') {
    listFilters.unit = field.value;
    listFilters.page = 0;
    updateVocabulary();
  } else if (field.dataset.setting) {
    const key = field.dataset.setting;
    state.settings[key] = ['rate', 'quota'].includes(key) ? Number(field.value) : field.value;
    if (key === 'quota' && !state.current) state.request = null;
    save();
    render();
    view.querySelector(`[data-setting="${key}"]`)?.focus({ preventScroll: true });
  } else if (field.hasAttribute('data-status')) {
    const id = state.current.entries[Number(field.dataset.status)].id;
    state.current.statuses[id] = field.value;
    save();
    render();
    view.querySelector(`[data-status="${field.dataset.status}"]`)?.focus({ preventScroll: true });
  }
});

view.addEventListener('submit', (event) => {
  if (!event.target.hasAttribute('data-retry')) return;
  event.preventDefault();
  const id = state.current.entries[Number(event.target.dataset.retry)].id;
  const result = matchesAnswer(event.target.querySelector('input').value, bank.bySense.get(id).entry) ? 'correct' : 'wrong';
  state.current.retries[id] = result;
  event.target.querySelector('[role="status"]').textContent = result === 'correct' ? '重试正确' : '重试错误';
  save();
});

window.addEventListener('hashchange', () => {
  if (location.hash === '#main') return;
  if (route() !== 'stories') archived = null;
  render(true);
});
window.addEventListener('pagehide', () => { if (state?.current?.stage === 3) save(); });
globalThis.speechSynthesis?.addEventListener('voiceschanged', () => {
  const select = document.querySelector('#ls-voices');
  if (select && state) select.innerHTML = voiceOptions();
});

async function fetchData(path) {
  const response = await fetch(path);
  if (!response.ok) throw new Error(`无法读取 ${path}。`);
  const data = await response.json();
  if (data.version !== VERSION) throw new Error('站点数据版本不匹配。');
  return data;
}

try {
  const [vocabulary, stories] = await Promise.all([fetchData('./data/vocabulary.json?v=2'), fetchData('./data/stories.json')]);
  base = vocabulary.words;
  builtIn = stories.stories;
  bank = makeBank(base);
  for (const story of builtIn) checkStory(story, bank);
  builtInCoverage = new Set(builtIn.flatMap(storySlots).map((id) => bank.bySense.get(id).entry.id)).size;
  state = freshState();
  try {
    storage = await openStorage();
    const saved = await storage.load();
    if (saved) state = restoreState(saved, base);
  } catch (error) {
    storage = null;
    announce(`暂时无法恢复浏览器进度。${error?.message || ''} 本次学习可以手动导出。`, true);
  }
  refreshBank();
  render();
} catch (error) {
  view.setAttribute('aria-busy', 'false');
  view.innerHTML = blank('LexiStory 暂时无法加载。');
  announce(error.message, true);
}
