import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright';

test('the regular writing forms recover pending typing after a reload and submit through the original buttons', async (t) => {
    const browser = await chromium.launch();
    t.after(() => browser.close());
    const root = new URL('../', import.meta.url);
    for (const structured of [false, true]) {
        const context = await browser.newContext();
        const written = structured ? 'q' : 'response';
        const fixture = `<main></main><script type="module">
            import {createClassSparkReader} from '/js/student/studentClassSparkReader.js';
            import {attachClassWritingDraft,openWritingWriter,showClosedWritingDrafts} from '/js/student/classWritingDraft.js';
            const controller=new AbortController(), current=()=>window.active!==false;
            const assignment={id:'unit',title:'Write',content:{sparkText:'Read the example.',
                questions:${JSON.stringify(structured ? [{ id: 'q', type: 'short_text', prompt: 'Describe the example.' }] : [])}}};
            const closed=new URL(location.href).searchParams.has('closed');
            const writerLease=closed?null:await openWritingWriter('student','unit',controller.signal);
            window.writerId=writerLease?.id;
            const repo={readWritingDrafts:()=>readCurrent(),saveWritingDraft:(a,i)=>saveDraft(i)};
            const official=await readCurrent().catch(()=>({responseRevision:0,submitted:null}));
            const card=createClassSparkReader({assignment,current,closed,saved:{revision:official.responseRevision,response:official.submitted?.response,answers:official.submitted},
                writing:{attach:attachClassWritingDraft,showClosed:showClosedWritingDrafts,writerLease,owner:'student',signal:controller.signal,repository:repo},
                saveResponse:(value,rev)=>submitWork({response:value},rev),saveCheck:(answers,rev)=>submitWork(answers,rev)});
            document.querySelector('main').append(card);
        </script>`;
        await context.route('https://writing.test/**', async (route) => {
            const url = new URL(route.request().url());
            if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: fixture });
            if (!url.pathname.startsWith('/js/') || !url.pathname.endsWith('.js')) return route.abort();
            await route.fulfill({
                contentType: 'text/javascript',
                body: await readFile(new URL('.' + url.pathname, root), 'utf8'),
            });
        });
        let state = { status: 'ready', drafts: [], responseRevision: 0, submitted: null },
            writes = [],
            submits = [],
            available = true;
        await context.exposeFunction('readCurrent', () => {
            if (!available) throw Error('offline');
            return state;
        });
        await context.exposeFunction('saveDraft', (item) => {
            if (!available) throw Error('offline');
            writes.push(item);
            state = {
                ...state,
                status: 'saved',
                drafts: [
                    {
                        id: item.writer,
                        version: item.version,
                        answers: item.answers,
                        responseRevision: item.responseRevision,
                    },
                ],
            };
            return state;
        });
        await context.exposeFunction('submitWork', (answers, revision) => {
            assert.equal(revision, state.responseRevision);
            submits.push(answers);
            state = { ...state, responseRevision: revision + 1, submitted: answers, drafts: [], status: 'ready' };
            return {
                revision: state.responseRevision,
                response: answers.response,
                answers: structured ? answers : null,
                evaluation: { needsTeacherReview: true },
            };
        });
        const page = await context.newPage();
        await page.goto('https://writing.test/');
        const field = page.locator('textarea'),
            button = page.getByRole('button', { name: structured ? 'Check answers' : 'Save answer' });
        await field.waitFor();
        const writer = await page.evaluate(() => window.writerId);
        await field.fill('First local writing draft.');
        await page.waitForFunction(() =>
            document.querySelector('.class-writing-recovery').textContent.includes('Draft synced.'),
        );
        assert.equal(submits.length, 0);
        available = false;
        await field.fill('Changed while the network was disconnected.');
        await page.reload();
        await field.waitFor();
        await page.waitForFunction(() =>
            document.querySelector('textarea').value.includes('network was disconnected'),
        );
        assert.equal(await page.evaluate(() => window.writerId), writer);
        available = true;
        await page.evaluate(() => window.dispatchEvent(new Event('online')));
        await page.waitForFunction(() =>
            document.querySelector('.class-writing-recovery').textContent.includes('Draft synced.'),
        );
        assert.equal(submits.length, 0);
        await field.fill('My latest writing ready for review.');
        await button.click();
        await page.waitForFunction(() =>
            document.querySelector('form > [role=status]')?.textContent.includes('saved'),
        );
        assert.deepEqual(submits, [{ [written]: 'My latest writing ready for review.' }]);
        await page.reload();
        await field.waitFor();
        assert.equal(await field.inputValue(), 'My latest writing ready for review.');
        assert.equal(new Set(writes.map((row) => row.writer)).size, 1);
        assert.ok(writes.at(-1).version > writes[0].version);
        const popupPromise = context.waitForEvent('page');
        await page.evaluate(() => window.open('/', '_blank'));
        const popup = await popupPromise;
        await popup.locator('textarea').waitFor();
        assert.notEqual(
            await popup.evaluate(() => window.writerId),
            writer,
            'duplicated sessionStorage must not share an active writer',
        );
        await popup.close();
        available = false;
        await field.fill('A draft that stayed on this device.');
        const writesBeforeClose = writes.length;
        state.drafts = [
            { id: 'other', version: 1, responseRevision: 0, answers: { [written]: 'An earlier synced draft.' } },
        ];
        available = true;
        await page.goto('https://writing.test/?closed');
        await page.getByText('Synced draft', { exact: true }).waitFor();
        await page.getByText('Draft on this device', { exact: true }).waitFor();
        assert.match(await page.locator('.class-writing-recovery').textContent(), /An earlier synced draft/);
        assert.match(
            await page.locator('.class-writing-recovery').textContent(),
            /A draft that stayed on this device/,
        );
        assert.equal(await field.inputValue(), 'My latest writing ready for review.');
        assert.equal(await field.isDisabled(), true);
        assert.equal(await page.locator('.class-writing-recovery button').count(), 0);
        assert.equal(writes.length, writesBeforeClose);
        await context.close();
    }
});
