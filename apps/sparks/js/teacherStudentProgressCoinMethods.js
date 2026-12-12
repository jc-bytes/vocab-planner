import { $ } from './main.js';
import { supabaseService } from './supabaseService.js';
import { setInlineStatus } from './ui/inlineStatus.js';
import { captureTeacherProgressOwner } from './teacherStudentProgressOwner.js';

class TeacherStudentProgressCoinMethods {
    /** @this {any} */
    updateCoinStatus(message, state = 'muted') {
        const el = $('#coin-adjust-status');
        if (!el) return;
        setInlineStatus(el, message, state);
    }

    /** @this {any} */
    async handleCoinAdjust() {
        if (!this.activeStudentId) return;
        const studentId = this.activeStudentId;
        const generation = this.studentProgressSessionGeneration || 0;
        const input = $('#coin-adjust-input');
        const amount = parseInt(input.value, 10) || 0;
        if (amount <= 0) {
            this.updateCoinStatus('Enter a positive number.', 'error');
            return;
        }
        this.updateCoinStatus('Saving...', 'muted');
        try {
            await this.adjustStudentCoins(studentId, amount);
            if (generation !== (this.studentProgressSessionGeneration || 0)
                || this.activeStudentId !== studentId) return;
            this.updateCoinStatus(`Added ${amount} coins.`, 'success');
            $('#coin-adjust-input').value = '10';
        } catch (err) {
            if (generation !== (this.studentProgressSessionGeneration || 0)
                || this.activeStudentId !== studentId) return;
            console.error('Failed to adjust coins', err);
            this.updateCoinStatus('Failed to update coins.', 'error');
        }
    }

    /** @this {any} */
    async adjustStudentCoins(studentId, amount, message = '') {
        const generation = this.studentProgressSessionGeneration || 0;
        const student = this.allStudentData.find(s => s.id === studentId)
            || (this.activeStudentProfile?.id === studentId ? this.activeStudentProfile : null);
        if (!student) throw new Error('Student not found');

        const progress = await supabaseService.giftStudentCoins({
            studentId,
            amount,
            message: message || 'Gift from teacher'
        });
        if (generation !== (this.studentProgressSessionGeneration || 0)
            || this.activeStudentId !== studentId) return null;

        // Update local student data (for display)
        student.coins = progress.coinData?.balance ?? progress.coins ?? student.coins ?? 0;
        student.coinData = progress.coinData || student.coinData;
        await this.invalidateStudentProgressQueries();
        const refreshed = await this.ensureStudentProgressDetail(student, { forceRefresh: true });
        if (generation !== (this.studentProgressSessionGeneration || 0)
            || this.activeStudentId !== studentId) return null;
        if (refreshed && refreshed !== student) Object.assign(student, refreshed);
        const filteredItem = this.filteredStudentData.find(s => s.id === studentId);
        if (filteredItem) {
            filteredItem.coins = student.coins;
            filteredItem.coinData = student.coinData;
        }

        $('#detail-student-coins').textContent = student.coins;
        this.renderProgressTable();
        if (this.activeStudentId === studentId && this.activeStudentProfile) {
            this.renderStudentProfile(student, { tab: 'account' });
        }
    }

    /** @this {any} */
    handleSelectAll(checked) {
        if (checked) {
            this.filteredStudentData.forEach(student => {
                this.selectedStudents.add(student.id);
            });
        } else {
            this.filteredStudentData.forEach(student => {
                this.selectedStudents.delete(student.id);
            });
        }
        this.updateStudentSelectionVisuals();
        this.updateBulkToolbar();
        this.updateSelectAllCheckbox();
    }

    /** @this {any} */
    clearSelection() {
        this.selectedStudents.clear();
        this.updateStudentSelectionVisuals();
        this.updateBulkToolbar();
        this.updateSelectAllCheckbox();
    }

    /** @this {any} */
    updateBulkToolbar() {
        const toolbar = $('#bulk-action-toolbar');
        const count = $('#bulk-selected-count');

        if (this.selectedStudents.size > 0) {
            toolbar?.classList.remove('hidden');
            if (count) {
                count.textContent = `${this.selectedStudents.size} student${this.selectedStudents.size > 1 ? 's' : ''} selected`;
            }
        } else {
            toolbar?.classList.add('hidden');
        }
    }

    /** @this {any} */
    updateSelectAllCheckbox() {
        const visibleStudentIds = this.filteredStudentData.map(s => s.id);
        const allVisibleSelected = visibleStudentIds.length > 0 &&
            visibleStudentIds.every(id => this.selectedStudents.has(id));
        const someVisibleSelected = visibleStudentIds.some(id => this.selectedStudents.has(id));

        ['#select-all-students', '#select-visible-students-mobile'].forEach(selector => {
            const checkbox = $(selector);
            if (!checkbox) return;
            checkbox.checked = allVisibleSelected;
            checkbox.indeterminate = !allVisibleSelected && someVisibleSelected;
        });
    }

    /** @this {any} */
    async handleBulkCoinAdjust() {
        if (this.selectedStudents.size === 0) {
            alert('Please select at least one student.');
            return;
        }

        const input = $('#bulk-coin-input');
        const amount = parseInt(input?.value, 10) || 0;

        if (amount <= 0) {
            alert('Please enter a positive number of coins.');
            return;
        }

        const isCurrent = captureTeacherProgressOwner(this);
        const selectedStudentIds = Array.from(this.selectedStudents);
        const confirmed = confirm(
            `Add ${amount} coins to ${selectedStudentIds.length} selected student${selectedStudentIds.length > 1 ? 's' : ''}?`
        );

        if (!confirmed || !isCurrent()) return;

        try {
            for (const studentId of selectedStudentIds) {
                if (!isCurrent()) return;
                const student = this.allStudentData.find(s => s.id === studentId);
                if (!student) continue;

                const progress = await supabaseService.giftStudentCoins({
                    studentId,
                    amount,
                    message: 'Bulk gift from teacher'
                });
                if (!isCurrent()) return;

                // Update local data
                student.coins = progress.coinData?.balance ?? progress.coins ?? student.coins ?? 0;
                student.coinData = progress.coinData || student.coinData;
                const filteredItem = this.filteredStudentData.find(s => s.id === studentId);
                if (filteredItem) {
                    filteredItem.coins = student.coins;
                    filteredItem.coinData = student.coinData;
                }
            }

            await this.invalidateStudentProgressQueries();
            if (!isCurrent()) return;

            alert(`Successfully gifted ${amount} coins to ${selectedStudentIds.length} student${selectedStudentIds.length > 1 ? 's' : ''}! They will receive a notification when they log in.`);

            // Clear selection and refresh UI
            this.clearSelection();
            this.renderProgressTable();
        } catch (error) {
            if (!isCurrent()) return;
            console.error('Bulk coin adjustment failed:', error);
            alert('Failed to update coins. Please try again.');
        }
    }
}

export function installTeacherStudentProgressCoinMethods(TeacherManager) {
    for (const name of Object.getOwnPropertyNames(TeacherStudentProgressCoinMethods.prototype)) {
        if (name === 'constructor') continue;
        Object.defineProperty(
            TeacherManager.prototype,
            name,
            Object.getOwnPropertyDescriptor(TeacherStudentProgressCoinMethods.prototype, name)
        );
    }
}
