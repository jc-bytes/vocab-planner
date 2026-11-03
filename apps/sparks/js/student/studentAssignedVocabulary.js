import { classroomRepository, assignmentVocabulary } from '../services/classroomRepository.js';
import { schoolContext } from '../services/schoolContext.js';
import { studentSchoolScope, waitStudentSchoolReady } from './studentSchoolSession.js';

// Published class snapshots are the only authenticated vocabulary source.
export async function loadAssignedVocabulary(activities, { force = false } = {}) {
    const sm = activities.sm, owner = sm.currentUser?.uid || sm.currentUser?.id;
    if (!owner) throw new Error('Sign in to see your assigned vocabulary.');
    const sameOwner = () => owner === (sm.currentUser?.uid || sm.currentUser?.id);
    try { if (schoolContext.getAccountId() !== owner) await schoolContext.load(owner); }
    catch (error) { if (!sameOwner()) throw new DOMException('Vocabulary account changed', 'AbortError'); throw error; }
    if (!sameOwner()) throw new DOMException('Vocabulary account changed', 'AbortError');
    await waitStudentSchoolReady(sm);
    if (!sameOwner()) throw new DOMException('Vocabulary account changed', 'AbortError');
    const schoolKey = studentSchoolScope(sm).key;
    let selectedClassId = sm.studentClassScope === schoolKey ? sm.selectedClassId || '' : '';
    let key = `${schoolKey}:class:${selectedClassId}`;
    const generation = schoolContext.getGeneration();
    if (!schoolKey) throw new Error('No school membership is available. Ask your teacher for access.');
    if (!force && activities.assignedVocabulary?.key === key && activities.assignedVocabulary.isCurrent?.()
        && Date.now() - activities.assignedVocabulary.loadedAt < 60000) return activities.assignedVocabulary.vocabs;
    if (!force && activities.assignedVocabularyLoad?.key === key && activities.assignedVocabularyLoad.generation === generation) return activities.assignedVocabularyLoad.promise;
    activities.assignedVocabularyLoad?.controller.abort();
    const controller = new AbortController(), signal = controller.signal;
    const current = () => !signal.aborted && owner === (sm.currentUser?.uid || sm.currentUser?.id)
        && schoolKey === studentSchoolScope(sm).key && generation === schoolContext.getGeneration()
        && (sm.studentClassScope !== schoolKey || selectedClassId === (sm.selectedClassId || ''));
    const check = () => { if (!current()) throw new DOMException('Vocabulary scope changed', 'AbortError'); };
    const promise = (async () => {
        const classes = (await classroomRepository.listMyClasses({ signal })).filter(item => item.schoolId === schoolContext.getSchoolId() && !item.archived);
        check();
        let preferred = selectedClassId;
        if (!preferred) { try { preferred = localStorage.getItem(`${schoolKey}:class`); } catch { /* Optional preference. */ } }
        selectedClassId = classes.find(item => item.id === preferred)?.id || classes[0]?.id || '';
        sm.studentClassScope = schoolKey; sm.studentClasses = classes; sm.selectedClassId = selectedClassId;
        key = `${schoolKey}:class:${selectedClassId}`;
        try { localStorage.setItem(`${schoolKey}:class`, selectedClassId); } catch { /* Optional preference. */ }
        const assignments = (await Promise.all(classes.filter(item => item.id === selectedClassId).map(item => classroomRepository.listAssignments(item.id, { signal })))).flat()
            .filter(item => item.kind === 'vocabulary' && !item.withdrawn && Number.isFinite(Date.parse(item.release_at)) && Date.parse(item.release_at) <= Date.now());
        check();
        const vocabs = [];
        for (let start = 0; start < assignments.length; start += 4) {
            const batch = await Promise.all(assignments.slice(start, start + 4).map(async assignment => {
                const detail = await classroomRepository.readAssignment(assignment.id, { signal }); check();
                const vocab = assignmentVocabulary(detail);
                return { ...vocab, subjectSlug: detail.content.subjectSlug || 'assignment',
                    month: detail.content.month || new Date(assignment.release_at).toLocaleString('en-US', { month: 'long', timeZone: 'America/Panama' }).toLowerCase(),
                    releaseAt: assignment.release_at, dueAt: assignment.due_at, closeAt: assignment.close_at };
            }));
            check(); vocabs.push(...batch);
        }
        check(); activities.assignedVocabulary = { key, vocabs, loadedAt: Date.now(), isCurrent: current }; return vocabs;
    })();
    activities.assignedVocabularyLoad = { key, promise, controller, generation };
    try { return await promise; }
    catch (error) { check(); throw error; }
    finally { if (activities.assignedVocabularyLoad?.promise === promise) activities.assignedVocabularyLoad = null; }
}

// Use enrolled private classes for the familiar Class control.
export function renderAssignedClassPicker(activities, container) {
    const sm = activities.sm;
    container.replaceChildren();
    if (sm.studentClassScope !== studentSchoolScope(sm).key) return;
    const classes = sm.studentClasses || [];
    if (!classes.length) return;
    const picker = document.createElement('div'); picker.className = 'student-class-picker';
    const label = document.createElement('label'); label.className = 'student-class-picker-label'; label.textContent = 'Class';
    const id = `${container.id}-class-select`;
    if (classes.length === 1) {
        const value = document.createElement('span'); value.className = 'student-subject-value';
        value.textContent = `${classes[0].subjectName || ''} ${classes[0].name}`.trim();
        picker.append(label, value);
    } else {
        const select = document.createElement('select'); select.id = id; select.className = 'student-subject-select'; label.htmlFor = id;
        for (const item of classes) { const option = document.createElement('option'); option.value = item.id;
            option.textContent = `${item.subjectName || ''} ${item.name}`.trim(); select.append(option); }
        select.value = sm.selectedClassId;
        select.addEventListener('change', () => {
            sm.selectedClassId = select.value;
            try { localStorage.setItem(`${sm.studentClassScope}:class`, select.value); } catch { /* Optional preference. */ }
            activities.assignedVocabularyLoad?.controller.abort(); activities.assignedVocabulary = null;
            sm.resetStudentVocabularyDrilldown(); sm.studentVocabularyAutoSelect = true;
            void sm.navigateTo({ view: 'units' });
        });
        picker.append(label, select);
    }
    container.append(picker);
}
