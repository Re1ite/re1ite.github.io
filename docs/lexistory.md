# LexiStory

LexiStory lives at `/lexistory/` and uses its own HTML, CSS, JavaScript, and IndexedDB store. The blog's Vivia menu links to it. Hexo publishes it as part of the usual GitHub Pages build.

## Local development

Run `npm ci`, `npm run build`, and `npm start` from the repository root. Open `http://localhost:4000/lexistory/`. Run `node --test tests/lexistory.test.mjs` for the data and scheduling checks.

## Add vocabulary or stories

- Edit `source/lexistory/data/vocabulary.json` to add public words and independently written definitions. Give each word and each sense a stable lowercase ID. Existing IDs are referenced by stories and browser backups. Set `category` to `required`, `basic`, `advanced`, or `unclassified`. Use `null` for an unknown unit.
- Edit `source/lexistory/data/stories.json` for public stories. Put each new story in the `stories` array with `id`, `title`, `genre`, and a `sections` array. Embed English targets as `[[sense-id]]`. Leave their literal spellings out of the surrounding story text so the spelling stage can hide them.
- In the app, use the story task in **情境故事** to select an exact list of new and due senses. Copy the prompt into a model of your choice, then import its story JSON. LexiStory checks that the story matches the task. Standalone story JSON also imports into the local library.
- Use **统计与设置** to import a local bank or move your progress with a JSON backup. The local bank format accepts words without usable definitions for lookup. Those words are unavailable to the story task until a sense is supplied.

## Review scheduling

Completing a story advances one virtual day. Passed reviews use cumulative offsets of 1, 2, 4, 7, 15, and 30 from the learning anchor. A wrong, skipped, or manually flagged answer resets the short interval. Up to ten due senses with authored scenes can be included in each offline session. Other due senses stay in the queue and can be requested in an imported story. Once the built-in library runs low on unseen words, smaller sessions and review sessions remain available.

Imported banks, backups, prior scores, and book files belong outside the repository. The public bank uses independently written starter glosses and a subset of [ECDICT](https://github.com/skywind3000/ECDICT) for the expanded headwords. `vocabulary.json` records the source revision and extraction counts. Keep `source/lexistory/data/ECDICT-LICENSE.txt` with the derived data. Book classification and Unit come from the supplied PDF's index and heading checks. OCR can omit or misread entries, and ECDICT senses can differ from those emphasized by the book. The built-in stories use the separately curated senses. Other senses can be selected in a story-generation task.
