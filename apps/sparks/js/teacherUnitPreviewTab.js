import { cloneTeacherPreviewData } from './teacherPreviewData.js';
import { loadVocabularyFile } from './services/vocabularyApi.js';
import { vocabularyRepository } from './services/vocabularyRepository.js';
import { notifications } from './notifications.js';
import { createUniqueId } from './randomUtils.js';

export async function openTeacherUnitPreviewTab(owner, metadata, type, isCurrent = () => true) {
    if (!isCurrent()) return;
    if (typeof BroadcastChannel !== 'function' || typeof globalThis.crypto?.getRandomValues !== 'function') {
        notifications.error('This browser cannot open an isolated preview. Try a current browser.');
        return;
    }
    const token = createUniqueId();
    const channel = new BroadcastChannel(`teacher-unit-preview:${token}`);
    const url = new URL('student-preview.html', document.baseURI);
    url.hash = new URLSearchParams({ preview: token }).toString();
    let ready = false;
    let closed = false;
    let response;
    const cleanup = () => {
        closed = true;
        clearTimeout(timeout);
        channel.close();
        window.removeEventListener('pagehide', cleanup);
    };
    const timeout = setTimeout(() => {
        notifications.error('The preview did not start. Close its tab and try again.');
        cleanup();
    }, 30000);
    window.addEventListener('pagehide', cleanup, { once: true });
    const send = () => {
        if (closed || !ready || !response) return;
        channel.postMessage(isCurrent() ? response : { type: 'error', message: 'Preview cancelled. Open it again from the editor.' });
    };
    channel.onmessage = event => {
        if (event.data?.type === 'ready') { ready = true; send(); }
        if (event.data?.type === 'received') cleanup();
    };
    const tab = window.open('about:blank', '_blank');
    if (!tab) {
        cleanup();
        // Keep the required browser-setting guidance visible until dismissed.
        notifications.error('Allow pop-ups for this site to open the preview.', 0);
        return;
    }
    tab.opener = null;
    tab.location.replace(url.href);
    try {
        const subjects = cloneTeacherPreviewData(owner.getSubjects?.() || []);
        const content = type === 'remote' ? await loadVocabularyFile(metadata.path)
            : type === 'cloud' ? await vocabularyRepository.get(metadata.id) : cloneTeacherPreviewData(metadata);
        if (!isCurrent()) throw new Error('Preview cancelled. Open it again from the Library.');
        if (!content) throw new Error('This material could not be loaded.');
        const payload = type === 'printable-quiz'
            ? { type: 'teacher-printable-quiz-preview', state: content }
            : type === 'spark'
            ? { type: 'teacher-spark-preview', spark: content, grade: owner.previewGrade || content.targetGrades?.[0] || '6' }
            : { type: 'teacher-unit-preview', vocab: content, subjects };
        response = { type: 'payload', payload: cloneTeacherPreviewData(payload) };
    } catch (error) {
        response = { type: 'error', message: error.message || 'Could not load student preview.' };
    }
    send();
}

/**
 * @param {any} spark
 * @param {{ isCurrent?: () => boolean, grade?: string }} [options]
 */
export function openTeacherSparkPreviewTab(spark, { isCurrent = () => true, grade } = {}) {
    const previewGrade = grade || Object.keys(spark.gradeQuestions || {}).find(value => Array.isArray(spark.gradeQuestions[value]) && spark.gradeQuestions[value].length);
    return openTeacherUnitPreviewTab({ previewGrade }, spark, 'spark', isCurrent);
}
