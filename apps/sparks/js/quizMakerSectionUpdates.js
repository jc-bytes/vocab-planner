export function updateQuizSection(quiz, sectionId, fields) {
    const section = quiz.quizSections.find(item => item.id === sectionId);
    if (!section) return;
    const previous = quiz.questions;
    const owned = previous.filter(question => question.sectionId === sectionId);
    const count = Math.max(0, Number.parseInt(section.count, 10) || 0);
    const points = Math.max(0, Number.parseInt(section.points, 10) || 0);
    const bundled = ['matching', 'wordsearch', 'crossword'].includes(section.type);
    const rebuild = fields.has('regenerate') || fields.has('choices') || fields.has('correct')
        || (bundled && fields.has('count'));
    const kept = rebuild ? [] : owned.slice(0, bundled ? (count > 0 ? 1 : 0) : count);
    if (fields.has('points')) {
        kept.forEach(question => { question.points = section.type === 'matching' ? points * question.pairs.length : points; });
    }
    const retained = new Set(kept);
    quiz.questions = previous.filter(question => question.sectionId !== sectionId || retained.has(question));
    const missing = bundled ? (kept.length ? 0 : count) : count - kept.length;
    const added = missing > 0 ? quiz.generateQuestions(section.type, missing, points, section) : [];
    added.forEach(question => { question.sectionId = sectionId; });
    const last = previous.findLastIndex(question => question.sectionId === sectionId);
    const next = [];
    previous.forEach((question, index) => {
        if (question.sectionId !== sectionId || retained.has(question)) next.push(question);
        if (index === last) next.push(...added);
    });
    if (last === -1) {
        const position = quiz.quizSections.indexOf(section);
        const following = new Set(quiz.quizSections.slice(position + 1).map(item => item.id));
        const insertion = next.findIndex(question => following.has(question.sectionId));
        next.splice(insertion < 0 ? next.length : insertion, 0, ...added);
    }
    quiz.questions = next;
    if (section.type === 'wordsearch' || section.type === 'crossword') {
        section.count = [...kept, ...added].reduce((sum, question) => sum + question.sourceWords.length, 0);
    }
}
