import test from 'node:test';
import assert from 'node:assert/strict';
import { studentActivityWork, verifiedActivityComplete } from '../js/teacherActivityWorkModel.js';

test('required and published optional work includes untouched tasks with partial work separate from accuracy', () => {
    const tasks = studentActivityWork({settings:{requiredActivities:['flashcards','matching'],additionalActivities:['quiz']},
        rows:[{activity:'flashcards',score:80,accuracy:75,status:'Complete'}],completions:[]});
    assert.deepEqual(tasks.map(task => [task.activity,task.progress,task.status,task.required]), [
        ['flashcards',80,'in-progress',true],['matching',0,'not-started',true],['quiz',0,'not-started',false]
    ]);
    assert.equal(tasks[0].row.accuracy,75);
});

test('replacement credit satisfies a requirement without inventing work or accuracy', () => {
    const [task] = studentActivityWork({settings:{requiredActivities:['matching']},completions:[],
        replacementCredits:[{activityType:'matching',sourceTitle:'Other work'}]});
    assert.equal(task.satisfied,true);
    assert.equal(task.progress,0);
    assert.equal(task.status,'not-started');
    assert.equal(task.row,undefined);
});

test('completion requires verification and unavailable verification is not called complete', () => {
    assert.equal(verifiedActivityComplete({is_complete:true,score:100}),false);
    assert.equal(verifiedActivityComplete({verified:true,is_complete:true}),true);
    assert.equal(verifiedActivityComplete({verified:true,score:100}),true);
    const [task] = studentActivityWork({settings:{requiredActivities:['quiz']}, rows:[{activity:'quiz',score:100}],completions:null});
    assert.equal(task.verified,null);
    assert.equal(task.progress,null);
});
