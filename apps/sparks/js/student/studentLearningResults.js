import {localSourceAttempts, mountReadingAttemptHistory} from './readingAttemptHistory.js';
import {LearningCoordinator} from '../learningResults/coordinator.js';
import {ensureLearningQueue} from '../learningResults/queue.js';
import {ReadingLearningRuntime} from '../learningResults/readingRuntime.js';
import {VocabularyLearningRuntime} from '../learningResults/vocabularyRuntime.js';
import {learningAssetsReady} from '../learningResults/runtimeAssets.js';
import {getActiveStudentStorageOwner} from './persistence/studentStorage.js';
import {ACTIVITIES} from '../learningResults/contract.js';
export function studentLearningCoordinator(sm) {
    if(sm.progress?.syncQueue)return ensureLearningQueue(sm.progress.syncQueue);
    const owner=()=>sm.currentUser?.uid && sm.currentUser.uid===getActiveStudentStorageOwner()?sm.currentUser.uid:null;
    if(!sm.learningResults){
        const coordinator=new LearningCoordinator({owner,prepareAssets:learningAssetsReady});sm.learningResults={coordinator,queue:null,unregister:null};
    }
    const state=sm.learningResults,queue=sm.progress?.syncQueue;
    if(queue && queue!==state.queue){state.unregister?.();state.unregister=state.coordinator.register(queue);state.queue=queue;}
    return state.coordinator;
}
export function scheduleLearningSync(sm){const queue=sm.progress?.syncQueue,owner=sm.currentUser?.uid;if(queue && owner)queue.scheduleRetry({ownerUserId:owner,generation:queue.cloud?.cloudGeneration},0);}
export async function prepareSourceLearning(sm,{source,grade,activity,signal}) {
    if(sm.isTeacherUnitPreview || sm.authDisabled || !sm.currentUser)return null;
    const coordinator=studentLearningCoordinator(sm),contextKey=source.kind==='assignment'?`assignment:${source.id}`:`spark:${source.id}`;
    const attempts=await coordinator.store.listAttempts(coordinator.owner()),packages=await coordinator.store.list('learningPackages',coordinator.owner());
    const local=localSourceAttempts(attempts,packages,contextKey,activity).filter(a=>a.syncStatus!=='held');
    if(local.length){const pkg=packages.find(p=>p.preparationId===local[0].preparationId);if(globalThis.navigator?.onLine===false && (!pkg.offlineReady || !await learningAssetsReady()))throw new Error('PREVIOUS_DOWNLOAD_REQUIRED');return {coordinator,session:await coordinator.resume(local[0].id),pkg};}
    if(globalThis.navigator?.onLine!==false){
        try {
            const heldIds=new Set(attempts.filter(a=>a.syncStatus==='held').map(a=>a.id)),seen=new Set();
            let afterId=null,latestSubmittedReading=null;
            do {
                const history=await coordinator.history(contextKey,activity,{limit:100,...(afterId?{afterId}:{})});
                if(activity==='reading-check' && !latestSubmittedReading)latestSubmittedReading=history.attempts.find(a=>(a.finishedAt || a.points!=null) && !heldIds.has(a.attemptId));
                const unfinished=history.attempts.find(a=>!a.finishedAt && (activity!=='reading-check' || a.points==null) && !heldIds.has(a.attemptId));
                if(unfinished){
                    try{const session=await coordinator.recover(unfinished.attemptId,{signal}),pkg=await coordinator.store.get('learningPackages',coordinator.owner(),session.attempt.preparationId);return {coordinator,session,pkg};}
                    catch(error){if(activity==='reading-check' || error.code==='OWNER_CHANGED' || error.name==='AbortError')throw error;/* A replacement computer can start a fresh independent attempt. */}
                    break;
                }
                afterId=history.nextAfterId;
                if(afterId && seen.has(afterId))throw new Error('INVALID_HISTORY_CURSOR');
                seen.add(afterId);
            }while(afterId);
            if(latestSubmittedReading){
                const session=await coordinator.recover(latestSubmittedReading.attemptId,{signal});
                return {coordinator,session,pkg:await coordinator.store.get('learningPackages',coordinator.owner(),session.attempt.preparationId)};
            }
        }catch(error){if(error.code==='PGRST202')return null;throw error;}
    }
    let pkg;
    if(globalThis.navigator?.onLine===false){pkg=await coordinator.available({source,grade,activity});if(!pkg)return null;}
    else{
        try{pkg=await coordinator.download({source,grade,activity,signal});}
        catch(error){if(['TASK_NOT_PUBLISHED','NO_SCORED_QUESTIONS'].includes(error.message) || error.code==='PGRST202')return null;throw error;}
    }
    return {coordinator,pkg,session:await coordinator.start(pkg)};
}
/**
 * @param {any} sm
 * @param {string} type
 * @param {{ signal?: AbortSignal }} [options]
 */
export async function prepareVocabularyLearning(sm,type,{signal}={}) {
    if(!sm.currentVocab?.assignmentId || !ACTIVITIES.includes(type) || type==='reading-check')return null;
    return prepareSourceLearning(sm,{source:{kind:'assignment',id:sm.currentVocab.assignmentId},grade:Number(sm.studentProfile?.grade),activity:type,signal});
}
async function retryLearning(prepared,runtime,predecessorAttemptId) {
    const owner=prepared.coordinator.owner(),saved=await prepared.coordinator.store.get('learningAttempts',owner,predecessorAttemptId);
    if(globalThis.navigator?.onLine!==false)prepared.pkg=await prepared.coordinator.download({source:prepared.pkg.source,grade:prepared.pkg.grade,activity:prepared.pkg.task.activity});
    const continuous=saved?.syncStatus!=='held' && prepared.pkg.task.id===runtime.session.attempt.task.id;
    return prepared.coordinator.start(prepared.pkg,{predecessorAttemptId:continuous?predecessorAttemptId:null,writingSnapshot:continuous?runtime.session.attempt.writingSnapshot:prepared.pkg.writing});
}
/**
 * @param {any} sm
 * @param {HTMLElement} root
 * @param {any} prepared
 * @param {{ isCurrent?: () => boolean }} [options]
 */
export async function mountVocabularyLearning(sm,root,prepared,{isCurrent=()=>true}={}) {
    let runtime;
    const mount=async session=>{runtime=new VocabularyLearningRuntime({root,session,coordinator:prepared.coordinator,isCurrent,onSaved:()=>scheduleLearningSync(sm),onRetry:async predecessorAttemptId=>{
        const next=await retryLearning(prepared,runtime,predecessorAttemptId);await runtime.destroy();if(!isCurrent())return;await mount(next);
    }});await runtime.render();};
    await mount(prepared.session);return {destroy(){return runtime?.destroy();}};
}

/**
 * @param {any} sm
 * @param {HTMLElement} root
 * @param {{ source?: any, grade?: number, isCurrent?: () => boolean, signal?: AbortSignal }} [options]
 */
export async function mountReadingLearning(sm,root,{source,grade,isCurrent=()=>true,signal}={}) {
    const prepared=await prepareSourceLearning(sm,{source,grade,activity:'reading-check',signal});if(!prepared)return null;
    return mountPreparedReading(sm,root,prepared,{isCurrent});
}
/**
 * @param {any} sm
 * @param {HTMLElement} root
 * @param {any} prepared
 * @param {{ isCurrent?: () => boolean }} [options]
 */
export async function mountPreparedReading(sm,root,prepared,{isCurrent=()=>true}={}) {
    const {coordinator}=prepared;
    let runtime, historyPanel, changing=false, closed=false;
    const current=()=>!closed && isCurrent();
    async function mount(session){
        runtime=new ReadingLearningRuntime({root,session,coordinator,content:prepared.pkg.content.source,isCurrent:current,
            onSaved:()=>scheduleLearningSync(sm),onRetry:async predecessorAttemptId=>{
                const next=await retryLearning(prepared,runtime,predecessorAttemptId);
                await runtime.destroy();
                if(current())await mount(next);
            }});
        await runtime.render();
        if(!current())return;
        historyPanel=mountReadingAttemptHistory({root,coordinator,session,pkg:prepared.pkg,openAttempt:async id=>{
            if(changing || !current())return;
            changing=true;
            try {
                await runtime.flushDraft();
                const next=await coordinator.recover(id);
                const pkg=await coordinator.store.get('learningPackages',coordinator.owner(),next.attempt.preparationId);
                if(!pkg)throw new Error('ATTEMPT_UNAVAILABLE');
                if(globalThis.navigator?.onLine===false && (!pkg.offlineReady || !await learningAssetsReady()))throw new Error('PREVIOUS_DOWNLOAD_REQUIRED');
                if(!current())return;
                await runtime.destroy();
                if(!current())return;
                prepared.pkg=pkg;
                await mount(next);
            } finally {changing=false;}
        }});
    }
    await mount(prepared.session);
    return {destroy(){closed=true;historyPanel?.remove();return runtime?.destroy();}};
}
