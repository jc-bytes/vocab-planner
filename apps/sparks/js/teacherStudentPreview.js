import '../css/teacher-student-library.css';
import { createElement, refreshIcons } from './main.js';
import { loadVocabularyFile } from './services/vocabularyApi.js';
import { vocabularyRepository } from './services/vocabularyRepository.js';
import { formatVocabularyCardTitle, formatVocabularyCardDescription } from './vocabularyCardView.js';
import { createClassSparkReader } from './student/studentClassSparkReader.js';
import { StudentActivityFlowConfig } from './student/studentActivityFlowConfig.js';
import { getStudentActivity } from './student/studentActivityRegistry.js';

let activePreview;
function openPreview(title, isCurrent) {
    activePreview?.close();
    const opener = document.activeElement;
    const dialog = createElement('dialog', 'teacher-student-preview teacher-student-library');
    const heading = createElement('h2', '', `Student preview · ${title}`);
    heading.id = 'student-preview-title'; dialog.setAttribute('aria-labelledby', heading.id);
    const close = createElement('button', 'btn secondary-btn', 'Close preview'); close.type = 'button';
    close.addEventListener('click', () => dialog.close());
    const header = createElement('header', 'teacher-library-browser-toolbar'); header.append(heading, close);
    const note = createElement('p', 'teacher-preview-notice', 'Preview of this library material. Class assignments use the copy saved when you assign it. Answers here are not saved.');
    const body = createElement('div', 'teacher-preview-body');
    dialog.append(header, note, body); document.body.append(dialog);
    const current = () => dialog.open && isCurrent();
    const watch = setInterval(() => { if (!isCurrent()) dialog.close(); }, 250);
    dialog.addEventListener('close', () => {
        clearInterval(watch); dialog.remove(); if (activePreview === dialog) activePreview = null;
        if (opener?.isConnected) opener.focus();
    }, { once: true });
    activePreview = dialog; dialog.showModal(); close.focus();
    return { body, current };
}

export async function previewTeacherUnit(owner, metadata, type, isCurrent = () => true) {
    const { body, current } = openPreview(formatVocabularyCardTitle(metadata), isCurrent);
    body.textContent = 'Loading unit…';
    try {
        const vocab = type === 'remote' ? await loadVocabularyFile(metadata.path)
            : type === 'cloud' ? await vocabularyRepository.get(metadata.id) : structuredClone(metadata);
        if (!current()) return;
        if (!vocab) throw new Error('This unit could not be loaded.');
        body.replaceChildren(createElement('h2', '', formatVocabularyCardTitle(vocab)),
            createElement('p', '', formatVocabularyCardDescription(vocab, formatVocabularyCardTitle(vocab))));
        const config = new StudentActivityFlowConfig(); config.sm = { currentVocab: vocab };
        const flow = config.getActivityFlowConfig(vocab);
        for (const [label, ids] of [['Required activities', flow.required], ['More practice', flow.additional]]) {
            if (!ids.length) continue;
            const section = createElement('section', 'teacher-preview-activities'); section.append(createElement('h3', '', label));
            const grid = createElement('div', 'teacher-preview-activity-grid');
            ids.forEach((id, index) => {
                const activity = getStudentActivity(id); if (!activity) return;
                const card = createElement('article', 'card activity-card');
                const icon = createElement('i'); icon.dataset.lucide = activity.icon || 'book-open';
                card.append(icon, createElement('h4', '', `${label === 'Required activities' ? `${index + 1}. ` : ''}${activity.title}`), createElement('p', '', activity.description));
                grid.append(card);
            }); section.append(grid); body.append(section);
        }
        const words = createElement('section', 'teacher-preview-words'); words.append(createElement('h3', '', 'Words in this unit'));
        for (const word of vocab.words || []) {
            const entry = createElement('details', 'teacher-preview-word');
            entry.append(createElement('summary', '', word.word), createElement('p', '', word.definition || ''));
            if (word.example) entry.append(createElement('p', '', word.example));
            if (word.image) { const img = createElement('img'); if (/^(https?:\/\/|data:image\/|\/|\.\/)/i.test(word.image)) { img.src = word.image; img.alt = word.word; img.loading = 'lazy'; entry.append(img); } }
            words.append(entry);
        }
        body.append(words); refreshIcons(body);
    } catch (error) { if (current()) body.textContent = error.message || 'Could not load student preview.'; }
}

export function previewTeacherSpark(spark, { isCurrent = () => true } = {}) {
    const { body, current } = openPreview('Spark', isCurrent);
    const grades = spark.targetGrades?.length ? spark.targetGrades : ['6', '7', '8', '9'];
    const grade = createElement('select'); grade.setAttribute('aria-label', 'Preview grade');
    grades.forEach(value => { const option = createElement('option', '', `Grade ${value}`); option.value = value; grade.append(option); });
    const reader = createElement('div', 'teacher-preview-spark-reader');
    const render = () => {
        const content = { ...spark, question: spark.gradeQuestions?.[grade.value] || spark.question };
        reader.replaceChildren(createClassSparkReader({ assignment: { id: spark.id, title: spark.title, content }, current,
            saveCheck: async () => { throw new Error('Preview only. Answers are not saved.'); },
            saveResponse: async () => { throw new Error('Preview only. Answers are not saved.'); }
        }));
    };
    grade.addEventListener('change', render); body.append(grade, reader); render();
}
