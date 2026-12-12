import { createUniqueId, shuffled } from './randomUtils.js';
import { getQuizWords, getQuizRelations, getQuizQuestionSourceWords, quizWordKey } from './quizMakerCapacity.js';

class QuizMakerQuestionMethods {
    /** @this {any} */
    addQuestions(type, count, basePoints = 1, options = {}) {
        const newQuestions = this.generateQuestions(type, count, basePoints, options);
        if (options.id) newQuestions.forEach(question => { question.sectionId = options.id; });
        this.questions = [...this.questions, ...newQuestions];
    }

    /** @this {any} */
    generateQuestions(type, count, basePoints = 1, options = {}) {
        const allWords = getQuizWords(this.vocabSet, type);
        const used = new Set((this.questions || []).filter(question => (question.sourceType || (question.type === 'matching_section' ? 'matching' : question.type)) === type)
            .flatMap(question => getQuizQuestionSourceWords(question, allWords)).map(quizWordKey));
        const previous = new Set((options.previousSourceWords || []).map(quizWordKey));
        const words = shuffled(allWords.filter(word => !used.has(quizWordKey(word.word))))
            .sort((first, second) => Number(previous.has(quizWordKey(first.word))) - Number(previous.has(quizWordKey(second.word))));
        const puzzleLimit = type === 'wordsearch' ? 15 : type === 'crossword' ? 8 : words.length;
        count = Math.min(Math.max(0, Number.parseInt(count, 10) || 0), words.length, puzzleLimit);
        if (count === 0) return [];

        const generated = [];
        for (let i = 0; i < count; i++) {
            const w = words[i];
            const id = createUniqueId('quiz-question-');

            let q = { id, type, points: basePoints, sourceType: type, sourceWords: [w.word] };

            if (type === 'mc') {
                const distractors = this.getDistractors(w, allWords, 3);
                const options = shuffled([w.word, ...distractors]);
                q.prompt = w.definition;
                q.options = options;
                q.answer = w.word;
                q.points = basePoints;
            } else if (type === 'sata') {
                const choiceCount = Math.min(8, allWords.length, Math.max(3, parseInt(options.choices) || 5));
                const correctCount = Math.min(choiceCount - 1, Math.max(2, parseInt(options.correct) || 2));
                const start = allWords.findIndex(item => item.word === w.word);
                const correctWords = Array.from({ length: correctCount }, (_, offset) => allWords[(start + offset) % allWords.length]);
                const wrongWords = shuffled(allWords.filter(item => !correctWords.includes(item))).slice(0, choiceCount - correctCount);
                const correctOptions = correctWords.map(item => ({
                    text: `${item.word} means "${item.definition}".`,
                    correct: true
                }));
                const wrongOptions = wrongWords.map(item => {
                    const wrongDefinition = shuffled(allWords.filter(other => other.definition !== item.definition))[0].definition;
                    return {
                        text: `${item.word} means "${wrongDefinition}".`,
                        correct: false
                    };
                });
                q.prompt = 'Select all correct term-definition matches.';
                q.options = shuffled([...correctOptions, ...wrongOptions]);
                q.answer = q.options.filter(option => option.correct).map(option => option.text);
                q.points = basePoints;
            } else if (type === 'tf') {
                const wrongWords = allWords.filter(other => quizWordKey(other.definition) !== quizWordKey(w.definition));
                const isTrue = wrongWords.length === 0 || Math.random() > 0.5;
                let text = `${w.word} means "${w.definition}".`;
                if (!isTrue) {
                    const wrongWord = shuffled(wrongWords)[0];
                    text = `${w.word} means "${wrongWord.definition}".`;
                }
                q.prompt = text;
                q.answer = isTrue ? 'True' : 'False';
                q.points = basePoints;
            } else if (type === 'matching') {
                // Matching Section logic
                // We create ONE question object that contains multiple pairs
                // But the loop above creates 'count' questions.
                // We should break the loop if type is matching and just create one section with 'count' pairs.

                const pairs = [];
                // Get 'count' random words
                const selectedWords = shuffled(words).slice(0, count);
                selectedWords.forEach(w => {
                    pairs.push({ term: w.word, def: w.definition });
                });

                q = {
                    id,
                    type: 'matching_section',
                    sourceType: type,
                    sourceWords: selectedWords.map(word => word.word),
                    points: basePoints * pairs.length,
                    pairs: pairs,
                    prompt: 'Match the terms with their definitions.'
                };

                generated.push(q);
                break; // Exit loop since we created the section
            } else if (type === 'short') {
                q.prompt = `Describe the meaning of "${w.word}" in your own words.`;
                q.answer = w.definition;
                q.points = basePoints;
            } else if (type === 'synonym') {
                const relations = getQuizRelations(w);
                const relation = shuffled(relations)[0];
                const excluded = new Set([quizWordKey(w.word), ...relations.map(item => quizWordKey(item.answer))]);
                const distractors = shuffled(getQuizWords(this.vocabSet).filter(item => !excluded.has(quizWordKey(item.word)))).slice(0, 3).map(item => item.word);
                q.prompt = `Which word is ${relation.kind === 'SYNONYM' ? 'a SYNONYM (similar meaning)' : 'an ANTONYM (opposite meaning)'} of "${w.word}"?`;
                q.options = shuffled([relation.answer, ...distractors]);
                q.answer = relation.answer;
                q.points = basePoints;
            } else if (type === 'wordsearch') {
                // Word Search - create one puzzle with multiple words
                const selectedWords = shuffled(words).slice(0, Math.min(count || 15, 15, words.length));
                const wordList = selectedWords.map(w => w.word);
                const puzzleData = this.generateWordSearchGrid(wordList, 15);

                q = {
                    id,
                    type: 'wordsearch',
                    sourceType: type,
                    sourceWords: puzzleData.words,
                    points: basePoints,
                    grid: puzzleData.grid,
                    words: puzzleData.words,
                    prompt: 'Find all the vocabulary words in the word search below.'
                };
                generated.push(q);
                break; // Only create one word search
            } else if (type === 'crossword') {
                // Crossword - create one puzzle with multiple words
                const selectedWords = shuffled(words).slice(0, Math.min(count || 10, 10, words.length));
                const wordData = selectedWords.map(w => ({ word: w.word, clue: w.definition }));
                const puzzleData = this.generateCrosswordLayout(wordData, 15);

                q = {
                    id,
                    type: 'crossword',
                    sourceType: type,
                    sourceWords: [...puzzleData.clues.across, ...puzzleData.clues.down].map(clue => clue.answer),
                    points: basePoints,
                    grid: puzzleData.grid,
                    clues: puzzleData.clues,
                    prompt: 'Complete the crossword puzzle using the clues provided.'
                };
                generated.push(q);
                break; // Only create one crossword
            }

            generated.push(q);
        }
        return generated;
    }

    /** @this {any} */
    generateWordSearchGrid(words, size = 15) {
        // Create empty grid
        const grid = Array(size).fill(null).map(() => Array(size).fill(''));
        const placedWords = [];

        // Directions: right, down, diagonal-down-right
        const directions = [
            { dx: 1, dy: 0 },   // horizontal
            { dx: 0, dy: 1 },   // vertical
            { dx: 1, dy: 1 },   // diagonal
        ];

        // Try to place each word
        words.forEach(word => {
            const upperWord = word.toUpperCase();
            let placed = false;
            let attempts = 0;

            while (!placed && attempts < 50) {
                attempts++;
                const dir = directions[Math.floor(Math.random() * directions.length)];
                const startX = Math.floor(Math.random() * size);
                const startY = Math.floor(Math.random() * size);

                // Check if word fits
                let fits = true;
                for (let i = 0; i < upperWord.length; i++) {
                    const x = startX + dir.dx * i;
                    const y = startY + dir.dy * i;

                    if (x >= size || y >= size || (grid[y][x] !== '' && grid[y][x] !== upperWord[i])) {
                        fits = false;
                        break;
                    }
                }

                // Place word if it fits
                if (fits) {
                    for (let i = 0; i < upperWord.length; i++) {
                        const x = startX + dir.dx * i;
                        const y = startY + dir.dy * i;
                        grid[y][x] = upperWord[i];
                    }
                    placedWords.push(word);
                    placed = true;
                }
            }
        });

        // Fill empty cells with random letters
        const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
        for (let y = 0; y < size; y++) {
            for (let x = 0; x < size; x++) {
                if (grid[y][x] === '') {
                    grid[y][x] = letters[Math.floor(Math.random() * letters.length)];
                }
            }
        }

        return { grid, words: placedWords };
    }

    /** @this {any} */
    generateCrosswordLayout(wordData, size = 15) {
        // Simple crossword layout - place words in a grid pattern
        const grid = Array(size).fill(null).map(() => Array(size).fill(null));
        const clues = { across: [], down: [] };
        let clueNumber = 1;

        // Sort words by length (longest first)
        const sorted = wordData.sort((a, b) => b.word.length - a.word.length);

        // Place first word horizontally in the middle
        if (sorted.length > 0) {
            const firstWord = sorted[0].word.toUpperCase();
            const startY = Math.floor(size / 2);
            const startX = Math.floor((size - firstWord.length) / 2);

            for (let i = 0; i < firstWord.length; i++) {
                grid[startY][startX + i] = { letter: firstWord[i], number: i === 0 ? clueNumber : null };
            }
            clues.across.push({ number: clueNumber, clue: sorted[0].clue, answer: sorted[0].word });
            clueNumber++;
        }

        // Try to place remaining words
        for (let i = 1; i < Math.min(sorted.length, 8); i++) {
            const word = sorted[i].word.toUpperCase();
            const isHorizontal = i % 2 === 0;
            let placed = false;

            // Try to find intersection point
            for (let y = 1; y < size - 1 && !placed; y++) {
                for (let x = 1; x < size - 1 && !placed; x++) {
                    if (grid[y][x] && grid[y][x].letter) {
                        const letter = grid[y][x].letter;
                        const letterIndex = word.indexOf(letter);

                        if (letterIndex >= 0) {
                            // Try to place word through this intersection
                            let fits = true;
                            const positions = [];

                            if (isHorizontal) {
                                const startX = x - letterIndex;
                                if (startX >= 0 && startX + word.length <= size) {
                                    for (let j = 0; j < word.length; j++) {
                                        const cell = grid[y][startX + j];
                                        if (cell && cell.letter && cell.letter !== word[j]) {
                                            fits = false;
                                            break;
                                        }
                                        positions.push({ x: startX + j, y });
                                    }

                                    if (fits) {
                                        positions.forEach((pos, idx) => {
                                            grid[pos.y][pos.x] = {
                                                letter: word[idx],
                                                number: idx === 0 ? clueNumber : (grid[pos.y][pos.x]?.number || null)
                                            };
                                        });
                                        clues.across.push({ number: clueNumber, clue: sorted[i].clue, answer: sorted[i].word });
                                        clueNumber++;
                                        placed = true;
                                    }
                                }
                            } else {
                                const startY = y - letterIndex;
                                if (startY >= 0 && startY + word.length <= size) {
                                    for (let j = 0; j < word.length; j++) {
                                        const cell = grid[startY + j][x];
                                        if (cell && cell.letter && cell.letter !== word[j]) {
                                            fits = false;
                                            break;
                                        }
                                        positions.push({ x, y: startY + j });
                                    }

                                    if (fits) {
                                        positions.forEach((pos, idx) => {
                                            grid[pos.y][pos.x] = {
                                                letter: word[idx],
                                                number: idx === 0 ? clueNumber : (grid[pos.y][pos.x]?.number || null)
                                            };
                                        });
                                        clues.down.push({ number: clueNumber, clue: sorted[i].clue, answer: sorted[i].word });
                                        clueNumber++;
                                        placed = true;
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }

        return { grid, clues };
    }

    /** @this {any} */
    getDistractors(targetWord, allWords, count) {
        const others = allWords.filter(w => w.word !== targetWord.word);
        return shuffled(others).slice(0, count).map(w => w.word);
    }
}

export function installQuizMakerQuestionMethods(QuizMaker) {
    for (const name of Object.getOwnPropertyNames(QuizMakerQuestionMethods.prototype)) {
        if (name === 'constructor') continue;
        Object.defineProperty(
            QuizMaker.prototype,
            name,
            Object.getOwnPropertyDescriptor(QuizMakerQuestionMethods.prototype, name)
        );
    }
}
