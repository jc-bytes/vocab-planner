import '../../css/student-class-spark.css';
import { getReleasedClassSparks, getAutomaticClassSparkLocation } from './studentClassSparkModel.js';
import { renderClassSparkLibrary, sparkBreadcrumb, renderSparkViewToggle } from './studentClassSparkLibrary.js';
import { classroomRepository } from '../services/classroomRepository.js';
import { createClassSparkReader } from './studentClassSparkReader.js';
import { getStudentPageSkeleton, setStudentPageLoading } from './studentLoadingSkeletons.js';

function element(tag, text, className) {
    const node = document.createElement(tag);
    if (text) node.textContent = text;
    if (className) node.className = className;
    return node;
}

export async function showStudentClassSparks(routing, route = routing.sm.parseRoute()) {
    const { sm } = routing;
    if (!routing.sparkViewMode) {
        try { routing.sparkViewMode = localStorage.getItem('student_sparks_view_mode') === 'rows' ? 'rows' : 'cards'; }
        catch { routing.sparkViewMode = 'cards'; }
    }
    renderSparkViewToggle(routing.sparkViewMode, mode => {
        routing.sparkViewMode = mode;
        try { localStorage.setItem('student_sparks_view_mode', mode); } catch { /* Keep this session's preference when storage is unavailable. */ }
        void showStudentClassSparks(routing, sm.parseRoute());
    }, Boolean(route.sparkId));
    const owner = sm.currentUser?.uid || sm.currentUser?.id;
    const generation = routing.gamesGeneration;
    const request = routing.sparkReadGeneration = (routing.sparkReadGeneration || 0) + 1;
    routing.sparkReadController?.abort();
    const controller = routing.sparkReadController = new AbortController();
    const signal = controller.signal;
    const view = document.getElementById('student-sparks-view');
    const root = document.getElementById('student-sparks-library');
    const repository = routing.sparkRepository || classroomRepository;
    let classId;
    const current = () => !signal.aborted && request === routing.sparkReadGeneration
        && generation === routing.gamesGeneration && owner === (sm.currentUser?.uid || sm.currentUser?.id)
        && sm.parseRoute()?.view === 'sparks'
        && ['all','trimester','month','sparkId'].every(key => (sm.parseRoute()?.[key] || null) === (route[key] || null))
        && (!classId || classId === sm.activities.vocabularyData.classSelection?.selectedId);
    const showMessage = text => root.replaceChildren(element('p', text, 'teacher-empty-state'));
    sm.cleanupActivity();
    sm.currentVocab = null;
    if (!view.classList.contains('active')) sm.switchView('student-sparks-view');
    view.scrollTop = 0;
    root.classList.remove('classrooms');
    delete root.dataset.classLoading;
    setStudentPageLoading(view, true);
    root.innerHTML = getStudentPageSkeleton(route.sparkId ? 'sparks' : route.month ? 'units' : 'months', 'Loading Sparks');
    try {
        await sm.activities.vocabularyData.loadClassSelection();
        if (!current()) return;
        const selection = sm.activities.vocabularyData.classSelection;
        classId = selection.selectedId;
        sm.activities.vocabularyData.renderSubjectPicker('#spark-subject-picker');
        sm.activities.vocabularyData.renderSubjectPicker('#student-subject-picker');
        const selected = selection.classes.find(item => item.id === classId);
        if (!selected || selected.archived) { showMessage('No current Spark is available for this class.'); return; }
        const assignments = await repository.listAssignments(classId, { signal });
        if (!current()) return;
        const items = getReleasedClassSparks(assignments, sm.activities.schoolCalendar);
        if (!route.all && !route.trimester && !route.month && !route.sparkId) {
            const location = getAutomaticClassSparkLocation(items, sm.activities.schoolCalendar);
            if (location) {
                route = { view: 'sparks', ...location };
                sm.setRoute(route, { replace: true });
            }
        }
        const navigate = next => sm.navigateTo(next);
        if (!route.sparkId) {
            await renderClassSparkLibrary(root, {items, route, navigate, repository, signal, current, viewMode:routing.sparkViewMode});
            return;
        }
        const selectedSpark = items.find(item => item.id === route.sparkId);
        if (!selectedSpark) {
            root.replaceChildren(sparkBreadcrumb({}, navigate), element('p', 'This Spark is not available for this class.', 'teacher-empty-state'));
            return;
        }
        const [assignment, responses] = await Promise.all([
            repository.readAssignment(selectedSpark.id, { signal }), repository.listResponses(selectedSpark.id, { signal })
        ]);
        if (!current()) return;
        const card = createClassSparkReader({ assignment, saved: responses[0], current, closed: selectedSpark.closed,
            saveCheck: (answers, revision) => repository.checkSpark(assignment.id, answers, revision),
            saveResponse: (answer, revision) => repository.saveResponse(assignment.id, answer, revision)
        });
        const location = {trimester:selectedSpark.trimester,month:selectedSpark.month,sparkId:selectedSpark.id};
        root.replaceChildren(sparkBreadcrumb(location, navigate), card);
    } catch (error) { if (current()) showMessage(error.message || 'Could not load Sparks. Please try again.'); }
    finally { if (current()) setStudentPageLoading(view, false); }
}
