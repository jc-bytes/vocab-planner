import { refreshArcadeHeader } from './studentArcadeHeader.js';
import { DEFAULT_COIN_DATA } from '../studentProgressDefaults.js';
import { getStudentExperience } from './studentExperience.js';
import {
    readStudentJson,
    writeStudentJson
} from './persistence/studentStorage.js';

export class StudentProgressCore {
    constructor(progress) {
        this.progress = progress;
        this.sm = progress.sm;
    }

    getExperience() {
        return getStudentExperience(this.sm.progressData);
    }

    updateLevelDisplay() {
        refreshArcadeHeader(this.sm);
        const levelDisplay = document.querySelector('#student-level-display');
        if (!levelDisplay) return;

        const experience = this.getExperience();
        const progressPercent = Math.min(100, Math.max(0, (experience.xpIntoLevel / experience.xpPerLevel) * 100));
        const setText = (selector, value) => {
            const target = levelDisplay.querySelector(selector);
            if (target) target.textContent = String(value);
        };
        setText('[data-student-level]', experience.level);
        setText('[data-student-level-title]', experience.title);
        setText('[data-student-xp-current]', experience.xpIntoLevel);
        setText('[data-student-xp-goal]', experience.xpPerLevel);
        setText('[data-student-xp-remaining]', experience.xpToNextLevel);
        setText('[data-student-next-level]', experience.level + 1);
        const xpFill = /** @type {HTMLElement | null} */ (levelDisplay.querySelector('[data-student-xp-fill]'));
        if (xpFill) xpFill.style.width = `${progressPercent}%`;
        /** @type {HTMLElement} */ (levelDisplay).title = `${experience.completedCount} activities completed | ${experience.totalXp} XP total | ${experience.xpIntoLevel}/${experience.xpPerLevel} XP in this level | ${experience.xpToNextLevel} XP to Level ${experience.level + 1}`;
        levelDisplay.setAttribute('aria-valuemax', String(experience.xpPerLevel));
        levelDisplay.setAttribute('aria-valuenow', String(experience.xpIntoLevel));
        levelDisplay.setAttribute('aria-valuetext', `${experience.xpIntoLevel} of ${experience.xpPerLevel} XP. ${experience.xpToNextLevel} XP to Level ${experience.level + 1}.`);
        levelDisplay.setAttribute(
            'aria-label',
            `Level ${experience.level} ${experience.title}. ${experience.xpIntoLevel} of ${experience.xpPerLevel} experience points in this level. ${experience.xpToNextLevel} experience points to Level ${experience.level + 1}. ${experience.totalXp} experience points total.`
        );
    }

    migrateCoinData(data) {
        // If already new format, return as-is
        if (data.coinData) {
            return {
                coinData: this.normalizeCoinData(data.coinData),
                coinUpdatedAt: this.readCoinUpdatedAt(data)
            };
        }

        // Migrate from old format
        const oldCoins = data.coins || 0;
        return {
            coinData: this.normalizeCoinData({
                balance: oldCoins,
                giftCoins: 0,
                totalEarned: oldCoins, // Estimate - assume all were earned
                totalSpent: 0,
                totalGifted: 0
            }),
            coinUpdatedAt: this.readCoinUpdatedAt(data)
        };
    }

    normalizeCoinData(coinData = {}) {
        return {
            balance: Number(coinData.balance) || 0,
            giftCoins: Number(coinData.giftCoins) || 0,
            totalEarned: Number(coinData.totalEarned) || 0,
            totalSpent: Number(coinData.totalSpent) || 0,
            totalGifted: Number(coinData.totalGifted) || 0
        };
    }

    timestampMs(value) {
        if (!value) return 0;
        if (typeof value === 'object' && value.seconds !== undefined) return value.seconds * 1000;
        if (typeof value.toDate === 'function') return value.toDate().getTime();
        const parsed = new Date(value).getTime();
        return Number.isNaN(parsed) ? 0 : parsed;
    }

    readCoinUpdatedAt(data) {
        if (Number.isFinite(data.coinUpdatedAt)) return data.coinUpdatedAt;
        // Old browser saves used the last transaction time to order wallet updates.
        if (!Array.isArray(data.coinHistory)) return 0;
        return data.coinHistory.reduce((latest, entry) =>
            Math.max(latest, this.timestampMs(entry?.timestamp)), 0);
    }

    resetSessionState() {
        this.sm.progressData = { studentProfile: {}, units: {} };
        this.sm.coinData = { ...DEFAULT_COIN_DATA };
        this.sm.coinUpdatedAt = 0;
        this.sm.coins = 0;
        this.sm.updateCoinDisplay?.();
        this.updateLevelDisplay();
    }

    loadLocalProgress(options = {}) {
        try {
            const parsed = readStudentJson('progress', null, {
                owner: options.ownerUserId || this.sm.currentUser,
                legacyKeys: ['student_progress']
            });
            if (parsed) {
                if (parsed && typeof parsed === 'object') {
                    this.sm.progressData = parsed;
                    if (this.sm.progressData.studentProfile && typeof this.sm.progressData.studentProfile === 'object') {
                        this.sm.studentProfile = this.sm.mergeStudentProfile(
                            this.sm.studentProfile,
                            this.sm.progressData.studentProfile
                        );
                        this.sm.progressData.studentProfile = this.sm.studentProfile;
                    }
                    
                    // Migrate coin data
                    const migrated = this.migrateCoinData(parsed);
                    this.sm.coinData = migrated.coinData;
                    this.sm.coinUpdatedAt = migrated.coinUpdatedAt;
                    
                    // Legacy support
                    this.sm.coins = this.sm.coinData.balance;
                    this.sm.updateCoinDisplay();
                    this.updateLevelDisplay();
                }
            }
        } catch (e) {
            console.error('Error loading progress:', e);
            this.resetSessionState();
        }
    }

    saveLocalProgress(skipCloud = false, options = {}) {
        if (!skipCloud) this.progress?.cloud?.syncQueue?.drafts?.capture();
        try {
            const canPersist = Boolean(globalThis.localStorage);
            this.sm.progressData ||= { studentProfile: {}, units: {} };
            this.sm.progressData.studentProfile = this.sm.studentProfile;
            this.sm.coinData = this.normalizeCoinData(this.sm.coinData);
            // Save both old and new format for compatibility
            this.sm.coins = this.sm.coinData.balance; // Legacy support
            this.sm.progressData.coins = this.sm.coins;
            this.sm.progressData.coinData = this.sm.coinData;
            delete this.sm.progressData.coinHistory;
            this.sm.progressData.coinUpdatedAt = this.sm.coinUpdatedAt;
            writeStudentJson('progress', this.sm.progressData, {
                owner: options.ownerUserId || this.sm.currentUser
            });
            this.updateLevelDisplay();
            if (!navigator.onLine && this.sm.currentUser) {
                this.sm.setAuthStatus(canPersist ? 'Saved locally - offline' : 'Local storage unavailable');
            }
            if (!skipCloud) {
                this.sm.scheduleCloudSync();
            }
            return canPersist;
        } catch (e) {
            console.error('Error saving progress:', e);
            return false;
        }
    }

    applyCoinSnapshot(coinData, { saveLocal = false, coinUpdatedAt = this.sm.coinUpdatedAt } = {}) {
        this.sm.logStudentDomUpdate?.('student-progress', { source: 'applyCoinSnapshot' });
        const normalizedCoinData = this.normalizeCoinData(coinData);

        this.sm.coinData = normalizedCoinData;
        this.sm.coinUpdatedAt = coinUpdatedAt;
        this.sm.coins = normalizedCoinData.balance;
        this.sm.progressData.coinData = normalizedCoinData;
        this.sm.progressData.coinUpdatedAt = coinUpdatedAt;
        this.sm.progressData.coins = normalizedCoinData.balance;
        this.sm.updateCoinDisplay();

        if (saveLocal) {
            this.saveLocalProgress(true);
        }
    }

    applyProgressSnapshot(progress, options = {}) {
        if (!progress) return;
        this.sm.logStudentDomUpdate?.('student-progress', { source: 'applyProgressSnapshot' });

        const migrated = this.migrateCoinData(progress);
        const mergedStudentProfile = typeof this.sm.mergeStudentProfile === 'function'
            ? this.sm.mergeStudentProfile(this.sm.studentProfile, progress.studentProfile || {})
            : (progress.studentProfile || this.sm.studentProfile || {});

        const protectedUnit = options.preserveLocalStateForUnit;
        let units = this.progress?.cloud?.syncQueue?.drafts?.restoreUnits(progress.units || {}, []) || progress.units || {};
        if (protectedUnit && this.sm.progressData.units?.[protectedUnit]) {
            units = { ...units, [protectedUnit]: { ...units[protectedUnit],
                states: options.preservedUnitStates ?? this.sm.progressData.units[protectedUnit].states ?? {} } };
        }
        this.sm.studentProfile = mergedStudentProfile;
        this.sm.progressData = {
            studentProfile: mergedStudentProfile,
            units,
            totalXp: Number(progress.totalXp) || 0,
            coins: migrated.coinData.balance,
            coinData: migrated.coinData,
            coinUpdatedAt: migrated.coinUpdatedAt
        };
        this.sm.coinData = migrated.coinData;
        this.sm.coinUpdatedAt = migrated.coinUpdatedAt;
        this.sm.coins = migrated.coinData.balance;

        if (this.sm.currentVocab && this.sm.activities?.getUnitProgressKey) {
            const unitKey = this.sm.activities.getUnitProgressKey(this.sm.currentVocab);
            const unitProgress = this.sm.progressData.units?.[unitKey];
            if (unitProgress) {
                this.sm.unitScores = unitProgress.scores || {};
                this.sm.unitImages = unitProgress.images || {};
                this.sm.unitWordHunt = unitProgress.wordHunt || {};
                this.sm.unitStates = unitProgress.states || {};
            }
        }

        this.sm.updateCoinDisplay();
        this.updateLevelDisplay();
        if (options.saveLocal !== false) {
            this.saveLocalProgress(true);
        }
    }

    shouldApplyIncomingLocalCoins(data) {
        const incoming = this.migrateCoinData(data || {});
        const incomingLatest = incoming.coinUpdatedAt;
        const currentLatest = (this.sm.coinUpdatedAt || 0);

        if (incomingLatest > currentLatest) return true;
        if (incomingLatest < currentLatest) return false;

        const incomingCoins = incoming.coinData;
        if (incomingCoins.balance < this.sm.coinData.balance) return false;
        return (
            incomingCoins.balance !== this.sm.coinData.balance ||
            incomingCoins.giftCoins !== this.sm.coinData.giftCoins ||
            incomingCoins.totalEarned !== this.sm.coinData.totalEarned ||
            incomingCoins.totalSpent !== this.sm.coinData.totalSpent ||
            incomingCoins.totalGifted !== this.sm.coinData.totalGifted
        );
    }

    applyLocalProgressFromStorage(rawValue) {
        if (!rawValue) return;

        try {
            const parsed = JSON.parse(rawValue);
            if (!this.shouldApplyIncomingLocalCoins(parsed)) return;

            const incoming = this.migrateCoinData(parsed);
            this.applyCoinSnapshot(incoming.coinData, { coinUpdatedAt: incoming.coinUpdatedAt });
        } catch (error) {
            console.warn('Ignored invalid local coin sync payload:', error);
        }
    }
}
