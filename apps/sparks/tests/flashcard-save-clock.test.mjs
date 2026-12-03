import assert from 'node:assert/strict';
import test from 'node:test';
globalThis.document = {
    readyState: 'loading',
    addEventListener() {},
    getElementById() { return null; },
    createElement() {
        return {
            style: {},
            appendChild() {},
            append() {},
            addEventListener() {},
            setAttribute() {},
            querySelector() { return null; },
            querySelectorAll() { return []; }
        };
    },
    body: { appendChild() {} },
    querySelector() { return null; },
    querySelectorAll() { return []; }
};
globalThis.window = {
    addEventListener() {},
    removeEventListener() {}
};

const { FlashcardsActivity } = await import('../js/activities/flashcards.js');
const { StudentActivityStateStore } = await import('../js/student/studentActivityStateStore.js');
const { sameFlashcardProgress } = await import('../js/student/studentActivityStateValues.js');

test('a flashcard clock alone cannot enqueue cloud work or become newer than another device', () => {
    const writes=[];
    const base={currentIndex:0,answeredCards:new Set(),questionReadyCards:new Set(),firstAttemptCorrectCards:new Set(),attemptsByCard:{}, getScore:()=>({score:0}), getStorageKey:()=> 'isolated-clock', onSaveState:s=>writes.push(s)};
    const save=()=>FlashcardsActivity.prototype.saveState.call(base);
    save(); assert.equal(writes.length,1);
    const originalTime=writes[0].savedAt;
    save(); assert.equal(writes.length,1); assert.equal(base.lastDeviceSnapshot.savedAt,originalTime);
    // A pending device copy still gets offered to the app on the next save.
    base.lastAppSnapshot={...base.lastAppSnapshot,currentIndex:1,savedAt:originalTime-10};
    save(); assert.equal(writes.length,2); assert.equal(writes[1].savedAt,originalTime);
    base.currentIndex=2;save();base.currentIndex=1;save();
    assert.deepEqual(writes.map(x=>x.currentIndex),[0,0,2,1]);
    assert.equal(sameFlashcardProgress({...writes[0],ember:{savedAt:5}}, {...writes[0],ember:{savedAt:6}}),false);
});

test('only the flashcard top-level save time is excluded from the change check',()=>{
    let saves=0; const unit={states:{flashcards:{currentIndex:3,savedAt:100},other:{currentIndex:3,savedAt:100}}};
    const sm={currentVocab:{},currentActivityType:'flashcards',progress:{saveLocalProgress(){saves++;}}};
    const store=new StudentActivityStateStore({sm,getCurrentUnitProgress:()=>unit});
    store.handleStateSave({currentIndex:3,savedAt:999}); assert.equal(saves,0); assert.equal(unit.states.flashcards.savedAt,100);
    store.handleStateSave({currentIndex:2,savedAt:1000}); assert.equal(saves,1);
    sm.currentActivityType='other';store.handleStateSave({currentIndex:3,savedAt:999});assert.equal(saves,2);
});
