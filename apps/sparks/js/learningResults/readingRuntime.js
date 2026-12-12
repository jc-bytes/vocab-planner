import { VocabularyLearningRuntime } from './vocabularyRuntime.js';
import { node, button } from './games/ui.js';
export class ReadingLearningRuntime extends VocabularyLearningRuntime {
    constructor(options) {
        super(options);
        this.content = options.content || {};
        this.section = this.session.attempt.readingSection || 'reading';
        this.resultView = null;
        /** @type {ReturnType<typeof setTimeout> | undefined} */
        this.refreshTimeout = undefined;
        this.refreshing = false;
        this.stopReadingUpdates = null;
        this.flushOnHide = null;
        this.reconnect = null;
        if (this.session.attempt.readingDevice) {
            this.stopReadingUpdates = this.coordinator.store.onReadingChange?.(id => {
                if (id === this.session.attempt.id) this.scheduleReadingRefresh();
            });
            this.flushOnHide = () => {
                if (document.hidden && this.pendingDraft)
                    void this.flushDraft().catch(error => this.error(error));
            };
            document.addEventListener('visibilitychange', this.flushOnHide);
            this.reconnect = () => this.scheduleReadingRefresh();
            globalThis.addEventListener?.('online', this.reconnect);
        }
    }
    scheduleReadingRefresh() {
        clearTimeout(this.refreshTimeout);
        this.refreshTimeout = setTimeout(() => {
            if (!this.current()) return;
            if (this.busy || this.refreshing) {
                this.scheduleReadingRefresh();
                return;
            }
            this.run(() => this.refreshReading()).catch(error => this.error(error));
        }, 100);
    }
    async refreshReading(deliver = false) {
        this.refreshing = true;
        try {
            const session = this.session;
            if (
                deliver &&
                !session.attempt.confirmed &&
                session.attempt.status !== 'submitted' &&
                !session.attempt.readingRemote?.conflicts?.length &&
                session.attempt.readingRemote?.status !== 'finished' &&
                session.timer.opened !== null
            )
                await session.checkpoint();
            if (deliver && this.coordinator.online())
                await this.coordinator.sync.drain(session.attempt.ownerUserId);
            await this.coordinator.refreshReading(session);
            this.section = session.attempt.readingSection || 'reading';
            await this.render();
        } finally {
            this.refreshing = false;
        }
    }
    savedVersionsButton() {
        return button(
            'Check for saved versions',
            () => this.run(() => this.refreshReading(true)),
            'btn secondary-btn'
        );
    }
    showVersions(snapshot) {
        const finished = snapshot.status === 'finished';
        const box = node('section');
        box.append(node('h3', finished ? 'Saved answers' : 'Choose a saved draft'));
        box.append(
            node(
                'p',
                finished
                    ? 'These are the answers your teacher can grade. Additional drafts are available to read.'
                    : 'Two devices saved different answers. Read both versions and choose which one to continue.'
            )
        );
        const show = (label, version) => {
            const group = node('section');
            group.append(node('h4', label));
            for (const opportunity of this.session.attempt.schedule) {
                const word = this.session.attempt.task.words.find(item => item.id === opportunity.wordId);
                const option = word?.options?.find(
                    item => item.id === version.draft?.multipleChoice?.[opportunity.id]?.optionId
                );
                if (option) group.append(node('p', word.word + ' — ' + option.text));
            }
            for (const question of this.session.attempt.task.writingQuestions || []) {
                const answer = version.draft?.writing?.[question.id];
                if (answer)
                    group.append(node('p', question.prompt), node('p', answer, 'learning-reading-answer'));
            }
            group.append(
                node(
                    'p',
                    'Last section: ' +
                        ({
                            reading: 'Read',
                            writing: 'Written responses',
                            'multiple-choice': 'Multiple choice'
                        }[version.section] || 'Read')
                )
            );
            box.append(group);
        };
        show(finished ? 'Submitted answers' : 'Current draft', snapshot);
        for (const [index, branch] of snapshot.conflicts.entries()) {
            show(snapshot.conflicts.length > 1 ? 'Other draft ' + (index + 1) : 'Other draft', branch);
            if (!finished)
                for (const [label, useOther] of [
                    ['Use current draft', false],
                    ['Use other draft', true]
                ]) {
                    box.append(
                        button(
                            label,
                            () =>
                                this.run(async () => {
                                    await this.session.resolveReadingDraft(branch.editId, useOther);
                                    this.saved();
                                    await this.refreshReading(true);
                                }),
                            'btn secondary-btn'
                        )
                    );
                }
        }
        this.body.append(box);
    }
    async destroy() {
        clearTimeout(this.refreshTimeout);
        this.stopReadingUpdates?.();
        if (this.flushOnHide) document.removeEventListener('visibilitychange', this.flushOnHide);
        if (this.reconnect) globalThis.removeEventListener?.('online', this.reconnect);
        await super.destroy();
    }
    async render() {
        if (!this.current()) return;
        this.cleanup?.();
        if (this.resultView) this.resultView.destroy();
        this.resultView = null;
        this.body.replaceChildren();
        const attempt = this.session.attempt,
            snapshot = attempt.readingRemote;
        if (
            attempt.readingDevice &&
            !attempt.confirmed &&
            (snapshot?.conflicts.length || snapshot?.status === 'finished')
        ) {
            this.session.timer.pause();
            this.status.textContent =
                snapshot.status === 'finished'
                    ? 'This check has been submitted.'
                    : 'Both drafts have been saved.';
            this.combo.textContent = '';
            this.showVersions(snapshot);
            this.body.append(this.savedVersionsButton());
            return;
        }
        if (attempt.confirmed || attempt.status === 'submitted') {
            await this.showResult();
            return;
        }
        const draft = this.pendingDraft || attempt.state.draft,
            answers = { ...(draft.multipleChoice || {}) },
            writing = { ...(attempt.writingSnapshot?.responses || {}), ...(draft.writing || {}) };
        this.status.textContent =
            'Answer every multiple-choice question and complete the written responses, then submit the whole check. Only multiple-choice answer time is scored.';
        this.combo.textContent = 'Combos appear after submission.';
        const tabs = node('div');
        tabs.setAttribute('role', 'group');
        tabs.setAttribute('aria-label', 'Reading check sections');
        for (const [id, label] of [
            ['reading', 'Read'],
            ['multiple-choice', 'Multiple choice'],
            ['writing', 'Written responses']
        ]) {
            if (id === 'writing' && !attempt.task.writingQuestions?.length) continue;
            const control = button(
                label,
                () =>
                    this.run(async () => {
                        await this.flushDraft();
                        this.section = id;
                        await this.render();
                    }),
                'btn secondary-btn'
            );
            control.setAttribute('aria-pressed', String(this.section === id));
            tabs.append(control);
        }
        this.body.append(tabs);
        if (this.section === 'multiple-choice') {
            if (
                attempt.state.phase !== 'answer' ||
                (attempt.readingDevice && this.session.timer.opened === null)
            )
                await this.session.resume();
            for (const opportunity of attempt.schedule) {
                const word = attempt.task.words.find(w => w.id === opportunity.wordId),
                    group = node('fieldset'),
                    legend = node('legend', word.word);
                group.append(legend);
                for (const option of word.options) {
                    const label = node('label', option.text),
                        input = node('input');
                    input.type = 'radio';
                    input.name = `learning-${attempt.id}-${opportunity.id}`;
                    input.value = option.id;
                    input.checked = answers[opportunity.id]?.optionId === option.id;
                    input.addEventListener('change', () => {
                        answers[opportunity.id] = { optionId: option.id };
                        this.pendingDraft = {
                            ...(this.pendingDraft || this.session.attempt.state.draft),
                            multipleChoice: { ...answers }
                        };
                        this.scheduleDraft();
                    });
                    label.prepend(input);
                    group.append(label);
                }
                this.body.append(group);
            }
        } else {
            if (attempt.state.phase !== this.section) await this.session.setPhase(this.section);
            if (this.section === 'reading') {
                this.body.append(
                    node('h3', this.content.title || 'Read this Spark'),
                    node('p', this.content.sparkText || this.content.spark_text || '')
                );
                if (this.content.whyItMatters) this.body.append(node('p', this.content.whyItMatters));
            } else
                for (const question of attempt.task.writingQuestions || []) {
                    const label = node('label', question.prompt),
                        input = node('textarea');
                    input.minLength = 12;
                    input.maxLength = 3000;
                    input.required = true;
                    input.value = writing[question.id] || '';
                    input.addEventListener('input', () => {
                        writing[question.id] = input.value;
                        this.pendingDraft = {
                            ...(this.pendingDraft || this.session.attempt.state.draft),
                            writing: { ...writing }
                        };
                        this.scheduleDraft();
                    });
                    label.append(input);
                    this.body.append(label);
                }
        }
        this.body.append(
            button('Submit whole reading check', () =>
                this.run(async () => {
                    await this.flushDraft();
                    const saved = this.session.attempt.state.draft,
                        choices = saved.multipleChoice || {},
                        responses = {
                            ...(this.session.attempt.writingSnapshot?.responses || {}),
                            ...(saved.writing || {})
                        };
                    if (attempt.schedule.some(o => !choices[o.id])) {
                        this.status.textContent =
                            'Choose an answer for every multiple-choice question before submitting.';
                        return;
                    }
                    if (
                        (attempt.task.writingQuestions || []).some(
                            q => [...(responses[q.id] || '').trim()].length < 12
                        )
                    ) {
                        this.status.textContent =
                            'Complete every written response with at least 12 characters before submitting.';
                        return;
                    }
                    this.session.timer.pause();
                    const writingRevisionId = attempt.task.writingQuestions?.length
                        ? await this.session.stageWriting(responses)
                        : null;
                    await this.session.submitReading({ responses: choices, writingRevisionId });
                    this.saved();
                    await this.showResult();
                })
            )
        );
        if (attempt.readingDevice) this.body.append(this.savedVersionsButton());
        this.saved();
    }
    async showResult() {
        await super.showResult();
        if (!this.current()) return;
        const list = node('ol');
        for (const opportunity of this.session.attempt.schedule) {
            const outcome = this.session.attempt.state.originals[opportunity.id],
                word = this.session.attempt.task.words.find(w => w.id === opportunity.wordId);
            if (outcome)
                list.append(
                    node('li', `${word.word}: ${outcome.correct ? 'Correct' : 'Review this answer'}.`)
                );
        }
        this.body.append(list);
        if (this.session.attempt.readingDevice) {
            if (this.session.attempt.readingRemote?.status === 'finished')
                this.showVersions(this.session.attempt.readingRemote);
            this.body.append(this.savedVersionsButton());
        }
        const combo = this.session.combo();
        this.combo.textContent = `Longest combo: ${combo.longest}.`;
    }
}
