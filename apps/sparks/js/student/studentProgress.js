/**
 * Student Progress & Coin Management Module
 * Handles progress saving/loading (local & cloud) and coin operations
 */

import { StudentProgressCloud } from './studentProgressCloudMethods.js';
import { StudentProgressCoins } from './studentProgressCoinMethods.js';
import { StudentProgressCore } from './studentProgressCoreMethods.js';
import { StudentCoinNotifications } from './studentCoinNotifications.js';
import { getOptionalSessionStorage, readOptionalPreference, writeOptionalPreference } from '../services/optionalPreferences.js';
import { createUniqueId } from '../randomUtils.js';

export class StudentProgress {
    constructor(studentManager) {
        this.sm = studentManager;
        const storage = getOptionalSessionStorage();
        this.clientId = readOptionalPreference('student_coin_client_id', storage) ||
            createUniqueId('client-');
        writeOptionalPreference('student_coin_client_id', this.clientId, storage);
        this.scheduledCloudSaveTimeout = null;
        this.core = new StudentProgressCore(this);
        this.cloud = new StudentProgressCloud(this);
        this.syncQueue = this.cloud.syncQueue;
        this.coins = new StudentProgressCoins(this);
        this.notifications = new StudentCoinNotifications(this);
    }

    getExperience() {
        return this.core.getExperience();
    }

    updateLevelDisplay() {
        return this.core.updateLevelDisplay();
    }

    migrateCoinData(data) {
        return this.core.migrateCoinData(data);
    }

    normalizeCoinData(coinData = {}) {
        return this.core.normalizeCoinData(coinData);
    }

    normalizeTimestamp(timestamp) {
        return this.core.normalizeTimestamp(timestamp);
    }

    coinHistoryFingerprint(entry = {}) {
        return this.core.coinHistoryFingerprint(entry);
    }

    normalizeCoinHistory(history = []) {
        return this.core.normalizeCoinHistory(history);
    }

    timestampMs(value) {
        return this.core.timestampMs(value);
    }

    latestCoinHistoryMs(history = this.sm.coinHistory) {
        return this.core.latestCoinHistoryMs(history);
    }

    getUnsyncedLocalCoinHistory(cloudHistory = []) {
        return this.core.getUnsyncedLocalCoinHistory(cloudHistory);
    }

    loadLocalProgress(options = {}) {
        return this.core.loadLocalProgress(options);
    }

    saveLocalProgress(skipCloud = false, options = {}) {
        return this.core.saveLocalProgress(skipCloud, options);
    }

    resetSessionState() {
        return this.core.resetSessionState();
    }

    scheduleCloudSync() {
        if (!this.sm.currentUser) return;
        this.sm.setAuthStatus('Saving...');
        this.cancelScheduledCloudSync();
        this.scheduledCloudSaveTimeout = setTimeout(() => {
            this.scheduledCloudSaveTimeout = null;
            this.cloud.saveProgressToCloud();
        }, 1000);
    }

    cancelScheduledCloudSync() {
        if (!this.scheduledCloudSaveTimeout) return;
        clearTimeout(this.scheduledCloudSaveTimeout);
        this.scheduledCloudSaveTimeout = null;
    }

    applyCoinSnapshot(coinData, coinHistory, options = {}) {
        return this.core.applyCoinSnapshot(coinData, coinHistory, options);
    }

    applyProgressSnapshot(progress, options = {}) {
        return this.core.applyProgressSnapshot(progress, options);
    }

    shouldApplyIncomingLocalCoins(data) {
        return this.core.shouldApplyIncomingLocalCoins(data);
    }

    applyLocalProgressFromStorage(rawValue) {
        return this.core.applyLocalProgressFromStorage(rawValue);
    }

    startCoinSync() {
        return this.cloud.startCoinSync();
    }

    stopCoinSync() {
        return this.cloud.stopCoinSync();
    }

    scheduleCoinRefresh(options = {}) {
        return this.cloud.scheduleCoinRefresh(options);
    }

    applyRemoteCoinProgress(progress) {
        return this.cloud.applyRemoteCoinProgress(progress);
    }

    refreshCoinsFromCloud(options = {}) {
        return this.cloud.refreshCoinsFromCloud(options);
    }

    loadCloudProgress(options = {}) {
        return this.cloud.loadCloudProgress(options);
    }

    buildUnitWorkSyncPayload() {
        return this.syncQueue.buildUnitWorkSyncPayload();
    }

    enqueueProgressSync(options = {}) {
        return this.syncQueue.enqueueProgressSync(options);
    }

    flushLocalSyncQueue(options = {}) {
        return this.syncQueue.flushLocalSyncQueue(options);
    }

    restoreImagesFromProgress() {
        return this.cloud.restoreImagesFromProgress();
    }

    dataURLToBlob(dataUrl) {
        return this.cloud.dataURLToBlob(dataUrl);
    }

    addCoinHistory(type, amount, source, description = '') {
        return this.coins.addCoinHistory(type, amount, source, description);
    }

    addCoins(amount, source = 'activity', description = '', options = {}) {
        return this.coins.addCoins(amount, source, description, options);
    }

    deductCoins(amount) {
        return this.coins.deductCoins(amount);
    }

    acceptGiftCoins() {
        return this.coins.acceptGiftCoins();
    }

    updateCoinDisplay() {
        return this.coins.updateCoinDisplay();
    }

    showNotificationBadge() {
        return this.notifications.showNotificationBadge();
    }

    hideNotificationBadge() {
        return this.notifications.hideNotificationBadge();
    }

    showNotificationPanel() {
        return this.notifications.showNotificationPanel();
    }
}
