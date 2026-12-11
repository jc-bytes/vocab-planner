import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { ensureViteServer } from './lib/local-vite-server.mjs';

const port = 19879;
const baseUrl = `http://127.0.0.1:${port}`;
let server, browser;
try {
    server = await ensureViteServer({ baseUrl, probePath: '/teacher.html', host: '127.0.0.1', port });
    browser = await chromium.launch();
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
    await page.route('**/quiz-layout-fixture', route => route.fulfill({ contentType: 'text/html', body: `
        <link rel="stylesheet" href="/css/teacherQuiz.css">
        <style>html { font-size: 16px; } body { margin: 0; } .quiz-canvas { box-sizing: border-box; }</style>
        <main id="quiz-maker-view"><div class="quiz-canvas"><div id="quiz-questions-list" class="quiz-list"></div></div></main>
    ` }));
    await page.goto(`${baseUrl}/quiz-layout-fixture`);
    await page.evaluate(async () => {
        const { QuizMaker } = await import('/js/quizMaker.js');
        window.quizLayout = Object.assign(Object.create(QuizMaker.prototype), {
            questions: [], questionSortables: [],
            vocabSet: { words: ['Length', 'Width', 'Height', 'Dimension', 'Model'].map(word => ({ word, definition: `The definition of ${word.toLowerCase()}.` })) },
            meta: { title: 'Measured model review', schoolName: 'ACADEMIA INTERNACIONAL DE DAVID', teacherName: 'Fixture teacher', grade: '6', fontFamily: 'Arial', showBorder: true,
                instructions: 'This is an individual summative activity. Follow the instructions given by the teacher. Answer every question clearly.',
                rubric: [{ title: 'Content:', desc: '', points: 31 }, { title: 'Follows instructions:', desc: 'Follow the assignment guidelines.', points: 1 }] }
        });
        for (const [type, count, points] of [['mc', 2, 1], ['tf', 2, 1], ['matching', 2, 1], ['short', 5, 1], ['crossword', 5, 10], ['wordsearch', 5, 10]]) {
            window.quizLayout.addQuestions(type, count, points);
        }
    });
    for (const width of [1000, 740, 400]) {
        for (const editable of [true, false]) {
            const result = await page.evaluate(({ width, editable }) => {
                document.querySelector('.quiz-canvas').style.width = `${width}px`;
                window.quizLayout.renderDocument({ editable });
                const pages = [...document.querySelectorAll('.document-page')];
                const errors = [];
                const limit = paper => {
                    const bounds = paper.getBoundingClientRect();
                    const style = getComputedStyle(paper);
                    return bounds.top + (1056 - parseFloat(style.paddingBottom) - parseFloat(style.borderBottomWidth)) * bounds.width / paper.offsetWidth;
                };
                for (const [index, paper] of pages.entries()) {
                    const last = paper.lastElementChild;
                    if (last?.getBoundingClientRect().bottom > limit(paper) + 1) errors.push(`Page ${index + 1} overflows`);
                    if (last?.classList.contains('section-header')) errors.push(`Page ${index + 1} has an orphan heading`);
                    const next = pages[index + 1];
                    if (!next) continue;
                    const originals = [...next.children];
                    const group = originals[0].classList.contains('section-header') ? originals.slice(0, 2) : originals.slice(0, 1);
                    const copies = group.map(element => element.cloneNode(true));
                    paper.append(...copies);
                    if (copies.at(-1).getBoundingClientRect().bottom <= limit(paper) - 1) errors.push(`Page ${index + 1} leaves enough space for the next question`);
                    copies.forEach(element => element.remove());
                }
                return { errors, pages: pages.length, cards: document.querySelectorAll('.doc-q-card').length,
                    controls: document.querySelectorAll('.quiz-question-regenerate').length };
            }, { width, editable });
            assert.deepEqual(result.errors, [], `Pagination at width ${width}, editable ${editable}`);
            assert.equal(result.cards, 12);
            assert.equal(result.controls, editable ? 12 : 0);
            assert.ok(result.pages >= 2);
        }
    }
    await page.evaluate(() => {
        const canvas = document.querySelector('.quiz-canvas');
        canvas.style.width = '1000px';
        canvas.style.height = '600px';
        window.quizLayout.renderDocument({ editable: true });
        canvas.scrollTop = 900;
    });
    const beforeEdit = await page.locator('.quiz-canvas').evaluate(canvas => canvas.scrollTop);
    assert.ok(beforeEdit > 500, 'Regression fixture must be scrolled down');
    await page.evaluate(() => {
        window.quizLayout.meta.grade = '7';
        window.quizLayout.renderEditor();
    });
    await page.waitForTimeout(100);
    assert.equal(await page.locator('.quiz-canvas').evaluate(canvas => canvas.scrollTop), beforeEdit,
        'Editing quiz settings must preserve the preview scroll position');
    await page.screenshot({ path: '/tmp/quiz-pagination-layout.png', fullPage: true });
    console.log('Quiz pagination passed: mixed questions and puzzles; no avoidable page gaps, orphan headings or overflow; three preview scales; editable and read-only; edits preserve preview scroll.');
} finally {
    await browser?.close();
    server?.kill();
}
