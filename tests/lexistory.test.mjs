import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import {
  INTERVALS, checkStory, complete, createLesson, dueQueue, freshState, importHistory, makeBank,
  markReview, matchesAnswer, nextDay, planLesson, restoreState, statistics, submit, taskFor,
} from '../source/lexistory/engine.mjs';

const data = (name) => JSON.parse(fs.readFileSync(new URL(`../source/lexistory/data/${name}.json`, import.meta.url)));
const { words, audit } = data('vocabulary');
const { stories } = data('stories');
const bank = makeBank(words);
const target = 'observe-notice';
const word = bank.bySense.get(target).entry.word;

function lesson(id = target) {
  return { id: 'test-story', title: '林间回信', genre: '虚构', sections: [`在树林里，我试着 [[${id}]] 树上的新标记。`] };
}

function finish(state, { id = target, kind = 'practice', answer = word, status } = {}) {
  const current = createLesson(lesson(id), nextDay(state), [{ id, kind }]);
  state.current = current;
  current.stage = 3;
  if (answer) current.answers[id] = answer;
  submit(current, bank);
  if (status) current.statuses[id] = status;
  return complete(state, bank);
}

test('public data and all authored stories validate without exposed answers', () => {
  assert.equal(bank.words.length, audit.publicWords);
  assert.equal(bank.bySense.size, audit.publicSenses);
  assert.ok(bank.words.length >= 6500);
  assert.ok(bank.words.every((entry) => entry.senses.length));
  assert.equal(new Set(words.filter((item) => item.category === 'required').map((item) => item.unit)).size, 26);
  assert.equal(new Set(words.filter((item) => item.category === 'basic').map((item) => item.unit)).size, 31);
  assert.ok(stories.length >= 6);
  const covered = new Set(stories.flatMap((story) => checkStory(story, bank)));
  assert.equal(covered.size, 218);
  assert.throws(() => checkStory({ ...lesson(), sections: ['observe [[observe-notice]]'] }, bank), /占位符/);
  assert.throws(() => checkStory(lesson(), bank, ['observe-obey']), /全部词义/);
});

test('initial new-word quotas and review queues count independently', () => {
  for (const quota of [20, 30, 50]) {
    const state = freshState();
    state.settings.quota = quota;
    const pending = [target, 'derive-infer'];
    for (const id of pending) markReview(state, id);
    const current = planLesson(state, stories, bank);
    assert.equal(current.entries.filter((entry) => entry.kind === 'new').length, quota);
    assert.equal(current.entries.filter((entry) => entry.kind === 'review').length, 2);
    assert.equal(nextDay(state), 1);
    assert.ok(checkStory(current.story, bank).includes(target));
  }
});

test('spelling normalization uses only explicit variants and never rewrites first results', () => {
  const state = freshState();
  const current = createLesson(lesson('fulfill-complete'), 1, [{ id: 'fulfill-complete', kind: 'new' }]);
  current.stage = 3;
  current.answers['fulfill-complete'] = '  FULFIL  ';
  assert.ok(submit(current, bank));
  assert.equal(current.first['fulfill-complete'].outcome, 'correct');
  current.answers['fulfill-complete'] = 'wrong';
  assert.equal(submit(current, bank), false);
  assert.equal(current.first['fulfill-complete'].answer, 'fulfil');
  assert.equal(matchesAnswer('fulfilled', bank.bySense.get('fulfill-complete').entry), false);
  state.current = current;
  assert.equal(complete(state, bank).correct, 1);
  assert.equal(complete(state, bank), null);
  assert.equal(nextDay(state), 2);
});

test('successful reviews occur on cumulative offsets and mastery is per sense', () => {
  const state = freshState();
  state.baseline = 4;
  finish(state, { kind: 'new' });
  const expected = INTERVALS.map((interval) => 5 + interval);
  const seen = [];
  while (nextDay(state) <= 35) {
    const day = nextDay(state);
    const due = dueQueue(state).includes(target);
    if (due) seen.push(day);
    finish(state, { kind: due ? 'review' : 'practice' });
  }
  assert.deepEqual(seen, expected);
  assert.equal(state.records[target].due, null);
  assert.equal(state.records[target].step, 6);
  assert.equal(statistics(state, bank).mastered, 0);
  finish(state, { id: 'observe-obey', kind: 'sense' });
  const counts = statistics(state, bank);
  assert.equal(counts.words, 1);
  assert.equal(counts.senses, 2);
});

test('missed, marked and overdue targets remain independently reviewable', () => {
  const state = freshState();
  finish(state, { kind: 'new' });
  finish(state, { kind: 'review', status: 'fuzzy' });
  assert.equal(state.records[target].step, 0);
  assert.equal(state.records[target].due, 3);
  finish(state, { kind: 'review', answer: '' });
  assert.equal(state.records[target].due, 4);
  markReview(state, 'observe-obey', 5);
  finish(state, { id: 'object-goal', answer: 'object', kind: 'new' });
  assert.deepEqual(dueQueue(state).slice(0, 2), ['observe-notice', 'observe-obey']);
  const prompt = taskFor(state, bank);
  assert.equal(prompt.day, 5);
  assert.ok(prompt.review.includes(target));
});

test('history, raw drafts and nested backups restore without guessing earlier scores', () => {
  const state = freshState();
  importHistory(state, { version: 1, completed: 4, pending: [{ id: target, day: 5 }, { id: 'observe-obey', day: 8 }] }, bank);
  assert.equal(nextDay(state), 5);
  assert.deepEqual(dueQueue(state), [target]);
  assert.equal(statistics(state, bank).attempts, 0);
  assert.equal(statistics(state, bank).words, 0);
  state.current = createLesson(lesson(), 5, [{ id: target, kind: 'review' }]);
  state.current.stage = 3;
  state.current.answers[target] = 'obs';
  const backup = JSON.parse(JSON.stringify(state));
  assert.equal(restoreState(backup, words).current.answers[target], 'obs');
  backup.current.day = 6;
  assert.throws(() => restoreState(backup, words), /虚拟日/);
});
