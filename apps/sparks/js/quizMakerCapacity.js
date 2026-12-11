import { parseVocabularyRelationList } from './teacherVocabularyWordModel.js';

export const quizWordKey = value => String(value || '').trim().toLowerCase();

export function getQuizQuestionSourceWords(question, words) {
    if (Array.isArray(question.sourceWords)) return question.sourceWords;
    if (question.pairs) return question.pairs.map(pair => pair.term);
    if (question.words) return question.words;
    if (question.clues) return [...(question.clues.across || []), ...(question.clues.down || [])].map(clue => clue.answer);
    const source = words.find(word => quizWordKey(question.answer) === quizWordKey(word.word)
        || quizWordKey(question.answer) === quizWordKey(word.definition)
        || String(question.prompt || '').includes(`"${word.word}"`)
        || String(question.prompt || '').startsWith(`${word.word} means `));
    return source ? [source.word] : [];
}

export function getQuizWords(vocabSet, type) {
    const seen = new Set();
    let words = (vocabSet?.words || []).filter(item => {
        const key = quizWordKey(item?.word);
        if (!key || !quizWordKey(item?.definition) || seen.has(key)) return false;
        seen.add(key);
        return true;
    }).map(item => ({ ...item, word: item.word.trim(), definition: item.definition.trim() }));
    if (type === 'mc' || type === 'matching' || type === 'sata') {
        const definitions = new Set();
        words = words.filter(item => {
            const key = quizWordKey(item.definition);
            if (definitions.has(key)) return false;
            definitions.add(key);
            return true;
        });
    }
    if (type === 'mc' && words.length < 2) return [];
    if (type === 'sata' && words.length < 3) return [];
    if (type === 'synonym') {
        words = words.filter(item => {
            const relations = getQuizRelations(item);
            const excluded = new Set([quizWordKey(item.word), ...relations.map(relation => quizWordKey(relation.answer))]);
            return relations.length > 0 && words.some(other => !excluded.has(quizWordKey(other.word)));
        });
    }
    if (type === 'wordsearch' || type === 'crossword') {
        words = words.filter(item => /^[a-z]{1,15}$/i.test(item.word));
    }
    return words;
}

export function getQuizRelations(word) {
    return ['synonyms', 'antonyms'].flatMap(field => parseVocabularyRelationList(word[field])
        .filter(value => quizWordKey(value) !== quizWordKey(word.word))
        .map(answer => ({ answer, kind: field === 'synonyms' ? 'SYNONYM' : 'ANTONYM' })));
}

export function getQuizSectionCapacity(vocabSet, section, sections = []) {
    const total = getQuizWords(vocabSet, section.type).length;
    const allocated = sections.filter(item => item !== section && item.type === section.type)
        .reduce((sum, item) => sum + Math.max(0, Number.parseInt(item.count, 10) || 0), 0);
    const puzzleLimit = section.type === 'wordsearch' ? 15 : section.type === 'crossword' ? 8 : total;
    return Math.max(0, Math.min(puzzleLimit, total - allocated));
}

export function clampQuizSections(vocabSet, sections, editedId) {
    let changed = false;
    const allocated = [];
    const ordered = editedId ? [...sections.filter(section => section.id !== editedId), ...sections.filter(section => section.id === editedId)] : sections;
    ordered.forEach(section => {
        const capacity = getQuizSectionCapacity(vocabSet, section, allocated);
        const count = Math.min(capacity, Math.max(0, Number.parseInt(section.count, 10) || 0));
        if (Number(section.count) !== count) changed = true;
        section.count = count;
        if (section.type === 'sata') {
            const choices = Math.max(3, Math.min(8, getQuizWords(vocabSet, 'sata').length, Number.parseInt(section.choices, 10) || 5));
            const correct = Math.max(2, Math.min(choices - 1, Number.parseInt(section.correct, 10) || 2));
            if (Number(section.choices) !== choices || Number(section.correct) !== correct) changed = true;
            section.choices = choices;
            section.correct = correct;
        }
        allocated.push(section);
    });
    return changed;
}
