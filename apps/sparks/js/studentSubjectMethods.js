import { studentApi as supabaseService } from './services/studentApi.js';
import { readOptionalPreference, writeOptionalPreference } from './services/optionalPreferences.js';
import {
    DEFAULT_SUBJECT_SLUG,
    getSubjectBySlug,
    getVocabSubjectSlug,
    loadSubjects
} from './services/vocabularyApi.js';

const STUDENT_VOCABULARY_TRIMESTER_KEY = 'student_vocabulary_last_trimester';
const STUDENT_VOCABULARY_MONTH_KEY = 'student_vocabulary_last_month';

export class StudentSubjects {
    constructor(studentManager) {
        this.sm = studentManager;
        this.subjects = [];
        this.selectedSubjectSlug = readOptionalPreference('student_selected_subject') || DEFAULT_SUBJECT_SLUG;
        this.vocabularyDrilldown = {
            trimester: null,
            month: null
        };
        this.vocabularyAutoSelect = false;
    }

    async loadSubjectSettings(options = {}) {
        const useLocalDefaults = this.sm.authDisabled || !this.sm.currentUser || !navigator.onLine;
        this.subjects = await loadSubjects(useLocalDefaults ? null : supabaseService, options);
        this.ensureSelectedSubject();
    }

    getActiveSubjects() {
        return (this.subjects || []).filter(subject => subject.active !== false);
    }

    getSelectedSubject() {
        return getSubjectBySlug(this.subjects, this.selectedSubjectSlug);
    }

    selectSubject(subjectSlug) {
        this.selectedSubjectSlug = getVocabSubjectSlug({ subjectSlug });
        writeOptionalPreference('student_selected_subject', this.selectedSubjectSlug);
        this.resetStudentVocabularyDrilldown();
        this.vocabularyAutoSelect = true;
        const routeView = this.sm.parseRoute()?.view;
        if (routeView === 'units') {
            this.sm.setRoute({ view: 'units' }, { replace: true });
        }
        if (routeView === 'units') this.sm.activities.renderDashboard();
        if (routeView === 'menu') this.sm.activities.renderStudentHome();
        if (routeView === 'sparks') this.sm.activities.renderSparkLibrary();
    }

    ensureSelectedSubject(vocabs = null) {
        const activeSubjects = this.getActiveSubjects();
        const subjectSlugs = new Set(activeSubjects.map(subject => subject.slug));
        if (Array.isArray(vocabs) && vocabs.length > 0) {
            const availableSubjectSlugs = new Set(vocabs.map(vocab => getVocabSubjectSlug(vocab)));
            if (!availableSubjectSlugs.has(this.selectedSubjectSlug)) {
                const firstAvailable = activeSubjects.find(subject => availableSubjectSlugs.has(subject.slug));
                if (firstAvailable) this.selectedSubjectSlug = firstAvailable.slug;
            }
        }
        if (!subjectSlugs.has(this.selectedSubjectSlug)) {
            this.selectedSubjectSlug = activeSubjects[0]?.slug || DEFAULT_SUBJECT_SLUG;
        }
        writeOptionalPreference('student_selected_subject', this.selectedSubjectSlug);
        return this.selectedSubjectSlug;
    }

    resetStudentVocabularyDrilldown() {
        this.vocabularyDrilldown = {
            trimester: null,
            month: null
        };
    }

    setStudentVocabularyDrilldownToCurrentTrimester() {
        this.vocabularyDrilldown = {
            trimester: this.sm.activities.getCurrentTrimesterKey(),
            month: null
        };
    }

    getStoredStudentVocabularyLocation() {
        return {
            trimester: readOptionalPreference(STUDENT_VOCABULARY_TRIMESTER_KEY),
            month: readOptionalPreference(STUDENT_VOCABULARY_MONTH_KEY)
        };
    }

    rememberStudentVocabularyLocation(trimester, month) {
        if (!trimester || !month) return;
        writeOptionalPreference(STUDENT_VOCABULARY_TRIMESTER_KEY, trimester);
        writeOptionalPreference(STUDENT_VOCABULARY_MONTH_KEY, month);
    }
}
