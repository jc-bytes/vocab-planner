import { installQuizMakerRenderMethods } from '../quizMakerRenderMethods.js';
import { validateQuizMakerState } from '../quizMakerStateValidation.js';
import documentStyles from '../../css/teacherQuiz.css?inline';
import '../../css/teacher-quiz-preview.css';

class PrintableQuizPreview {}
installQuizMakerRenderMethods(PrintableQuizPreview);

export async function mountTeacherPrintableQuizPreview(state) {
    const snapshot = validateQuizMakerState(state);
    if (!snapshot) throw new Error('This quiz preview is invalid. Open it again from the editor.');
    const stylesheet = document.createElement('style');
    stylesheet.textContent = documentStyles;
    document.head.prepend(stylesheet);
    document.title = `${snapshot.meta.title || 'Quiz'} · Preview`;
    document.body.className = 'teacher-quiz-preview';
    document.body.innerHTML = '<header class="quiz-preview-toolbar"><h1></h1><button type="button">Print</button></header><main class="quiz-canvas" aria-label="Quiz document preview"><div id="quiz-questions-list" class="quiz-list"></div></main>';
    document.querySelector('h1').textContent = snapshot.meta.title || 'Quiz';
    document.querySelector('button').addEventListener('click', () => window.print());
    const preview = /** @type {any} */ (Object.assign(new PrintableQuizPreview(), snapshot));
    preview.renderDocument();
    preview.observeQuizPreview();
    window.addEventListener('pagehide', () => preview.previewResizeObserver?.disconnect(), { once: true });
}
