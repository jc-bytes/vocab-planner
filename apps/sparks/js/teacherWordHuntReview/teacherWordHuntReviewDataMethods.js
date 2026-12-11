import { toDate } from '../services/dateUtils.js';
import { getWordHuntQuality, hasWordHuntImagePath } from '../services/wordHuntQuality.js';
import {
    getWordHuntReviewStudentName as getStudentName,
    getWordHuntReviewSubjectSlug as getWordHuntSubjectSlug,
    getWordHuntReviewUnitLabel as getUnitLabel
} from './wordHuntReviewModel.js';

const WORD_HUNT_REVIEW_QUERY_KEY = ['teacher', 'word-hunt-review'];

function getReviewAccountId(owner) {
    if (owner.isAuthenticationDisabled?.()) return 'local-development';
    const user = owner.getCurrentUser?.();
    return user?.uid || user?.id || '';
}

export const teacherWordHuntReviewDataMethods = {
async showWordHuntReviewView(options = {}) {
        if (!this.ensureAuthenticated(false)) return;
        this.activateReview({
            updateRoute: options.updateRoute !== false,
            replace: options.replace === true
        });
        await this.loadWordHuntReview(options);
    },

initWordHuntReview() {
        if (this.wordHuntReviewInitialized) return;
        this.wordHuntReviewInitialized = true;
        this.wordHuntReviewRows = [];
        this.filteredWordHuntReviewRows = [];
        this.activeWordHuntReviewKey = '';
        this.wordHuntReviewImageUrls = [];
        this.wordHuntReviewDrilldown = { subject: '', grade: '', group: '', unitId: '' };
        this.wordHuntReviewFilters = { status: '', search: '' };
        this.wordHuntReviewViewModes = this.getWordHuntReviewStoredViewModes();

        this.addPersistentListener(this.query('#word-hunt-review-content'), 'click', (event) => {
            const action = event.target.closest('[data-word-hunt-review-action]');
            if (!action) return;
            this.handleWordHuntReviewAction(action);
        });

        this.addPersistentListener(
            this.documentTarget,
            'keydown',
            (event) => this.handleWordHuntReviewKeyboardNavigation(event)
        );
    },

async loadWordHuntReview(options = {}) {
        if (!this.ensureAuthenticated(false)) return;
        this.initWordHuntReview();
        const generation = ++this.wordHuntReviewLoadGeneration;
        const classScope = this.getClassScope?.();

        const content = this.query('#word-hunt-review-content');
        if (content) content.innerHTML = '<div class="loading-spinner">Loading Word Hunt work...</div>';

        try {
            const forceRefresh = options.forceRefresh === true;
            const query = {
                accountId: getReviewAccountId(this),
                key: classScope ? [...WORD_HUNT_REVIEW_QUERY_KEY, classScope] : WORD_HUNT_REVIEW_QUERY_KEY,
                queryFn: () => this.repository.loadReviewData()
            };
            const [students, savedNotes] = await Promise.all([
                forceRefresh ? this.queryService.refresh(query) : this.queryService.ensure(query),
                classScope && !this.isAuthenticationDisabled?.() && this.repository.loadReviewNotes
                    ? this.repository.loadReviewNotes(classScope, query.accountId).catch(error => {
                        if (generation === this.wordHuntReviewLoadGeneration && this.getClassScope?.() === classScope) {
                            console.warn('Could not load saved Word Hunt notes:', error);
                            this.feedback.error('Could not load saved review notes.');
                        }
                        return {};
                    })
                    : {}
            ]);
            if (generation !== this.wordHuntReviewLoadGeneration || this.getClassScope?.() !== classScope
                || getReviewAccountId(this) !== query.accountId) return;
            this.wordHuntReviewRows = this.buildWordHuntReviewRows(students, savedNotes);
            this.renderWordHuntReviewBrowser({ preserveSelection: true });
        } catch (error) {
            if (generation !== this.wordHuntReviewLoadGeneration || this.getClassScope?.() !== classScope) return;
            console.error('Failed to load Word Hunt review:', error);
            if (content) content.innerHTML = '<p class="teacher-empty-state">Could not load Word Hunt responses.</p>';
            this.feedback.error('Could not load Word Hunt review.');
        }
    },

buildWordHuntReviewRows(students = [], savedNotes = {}) {
        const localNotes = this.getWordHuntReviewNotes();
        const subjects = this.getSubjects();
        const rows = [];

        students.forEach(student => {
            const profile = student.studentProfile || {};
            const units = student.units || {};

            Object.entries(units).forEach(([unitId, unitData = {}]) => {
                const wordHunt = unitData.wordHunt || {};
                const words = Object.entries(wordHunt)
                    .filter(([word]) => String(word || '').trim())
                    .map(([word, entry]) => {
                        const quality = getWordHuntQuality(entry || {}, { requireUploadedImage: true });
                        const complete = quality.complete;
                        return {
                            word,
                            entry: entry || {},
                            quality,
                            complete
                        };
                    })
                    .sort((a, b) => a.word.localeCompare(b.word));

                if (words.length === 0) return;

                const completeWords = words.filter(word => word.complete).length;
                const key = `${student.id || student.userId || student.email || 'student'}::${unitId}`;
                const note = savedNotes[key] || localNotes[key] || {};
                const lastUpdatedDates = words
                    .map(word => toDate(word.entry.updatedAt || word.entry.imageUpdatedAt))
                    .filter(Boolean);
                const lastUpdated = lastUpdatedDates.length
                    ? new Date(Math.max(...lastUpdatedDates.map(date => date.getTime())))
                    : toDate(unitData.updatedAt || student.updatedAt);

                rows.push({
                    key,
                    studentId: student.id || student.userId || '',
                    student,
                    studentName: getStudentName(student),
                    email: student.email || profile.email || '',
                    subjectSlug: getWordHuntSubjectSlug(unitId, subjects),
                    grade: String(profile.grade || ''),
                    group: String(profile.group || ''),
                    unitId,
                    unitLabel: getUnitLabel(unitId),
                    wordHunt,
                    words,
                    totalWords: words.length,
                    completeWords,
                    missingWords: words.length - completeWords,
                    complete: words.length > 0 && completeWords === words.length,
                    hasSavedWork: words.some(word => (
                        String(word.entry.definition || '').trim() ||
                        String(word.entry.exampleOne || '').trim() ||
                        String(word.entry.exampleTwo || '').trim() ||
                        hasWordHuntImagePath(word.entry)
                    )),
                    score: unitData.scores?.illustration?.score,
                    lastUpdated,
                    note,
                    deviceOnlyNote: Boolean(localNotes[key] && !savedNotes[key])
                });
            });
        });

        return rows.sort((a, b) => {
            const gradeCompare = a.grade.localeCompare(b.grade, undefined, { numeric: true });
            if (gradeCompare) return gradeCompare;
            const groupCompare = a.group.localeCompare(b.group);
            if (groupCompare) return groupCompare;
            return a.studentName.localeCompare(b.studentName);
        });
    },
};
