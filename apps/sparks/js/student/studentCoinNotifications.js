import { captureCoinSession } from './studentProgressCoinMethods.js';
import { $, refreshIcons } from '../main.js';

export class StudentCoinNotifications {
    constructor(progress) {
        this.progress = progress;
        this.sm = progress.sm;
    }

    showNotificationBadge() {
        this.sm.logStudentDomUpdate?.('coin-notification-badge', { source: 'showNotificationBadge' });
        if (this.sm.coinData.giftCoins <= 0) {
            this.hideNotificationBadge();
            return;
        }

        let badge = $('#coin-notification-badge');
        if (!badge) {
            const coinEl = $('#coin-balance');
            if (coinEl?.parentElement) {
                badge = document.createElement('button');
                badge.type = 'button';
                badge.id = 'coin-notification-badge';
                badge.className = 'card-caption student-coin-badge-pill';
                badge.setAttribute?.('aria-label', 'Pending teacher coins');
                badge.addEventListener('click', event => {
                    event.stopPropagation();
                    this.showNotificationPanel();
                });
                coinEl.parentElement.style.position = 'relative';
                coinEl.parentElement.appendChild(badge);
            }
        }

        if (badge) {
            const amount = this.sm.coinData.giftCoins;
            badge.textContent = amount > 99 ? '99+' : amount;
            badge.setAttribute?.('aria-label', `${amount} pending coins from your teacher`);
            badge.style.display = 'flex';
        }
    }

    hideNotificationBadge() {
        this.sm.logStudentDomUpdate?.('coin-notification-badge', { source: 'hideNotificationBadge' });
        const badge = $('#coin-notification-badge');
        if (badge) badge.style.display = 'none';
    }

    showNotificationPanel() {
        const isCurrent = captureCoinSession(this.progress);
        if (!isCurrent()) return;
        let panel = $('#coin-notification-panel');
        if (panel) panel.remove();
        if (this.sm.coinData.giftCoins <= 0) return;

        const amount = this.sm.coinData.giftCoins;
        panel = document.createElement('div');
        panel.id = 'coin-notification-panel';
        panel.className = 'student-coin-panel';
        panel.setAttribute('role', 'dialog');
        panel.setAttribute('aria-labelledby', 'coin-notification-title');
        panel.innerHTML = `
            <div class="student-coin-panel__header">
                <h3 id="coin-notification-title" class="notification-panel-title student-coin-panel__title">
                    <i data-lucide="coins" aria-hidden="true"></i>
                    <span>Coins from your teacher</span>
                </h3>
                <button id="close-notification-panel" class="btn-icon-only student-coin-panel__close" type="button" aria-label="Close coin notification">
                    <i data-lucide="x" aria-hidden="true"></i>
                </button>
            </div>
            <div class="student-coin-panel__card">
                <div class="notification-panel-metric student-coin-panel__metric">+${amount} Coins</div>
                <div class="notification-panel-secondary student-coin-panel__subtitle">Ready to add to your balance</div>
            </div>
            <button id="accept-gift-coins" class="btn primary-btn student-coin-panel__cta" type="button">
                Claim ${amount} Coins
            </button>
        `;

        document.body.appendChild(panel);
        refreshIcons(panel);

        const cleanupController = typeof AbortController === 'function' ? new AbortController() : null;
        const dismiss = () => {
            cleanupController?.abort();
            panel.remove();
        };

        $('#close-notification-panel')?.addEventListener('click', dismiss);
        $('#accept-gift-coins')?.addEventListener('click', async () => {
            if (!isCurrent()) { dismiss(); return; }
            const acceptBtn = $('#accept-gift-coins');
            if (acceptBtn) { acceptBtn.disabled = true; acceptBtn.textContent = 'Adding coins…'; }
            try {
                await this.progress.acceptGiftCoins();
            } finally {
                dismiss();
            }
        });

        const signal = cleanupController?.signal;
        if (signal) {
            document.addEventListener('keydown', event => {
                if (event.key === 'Escape') dismiss();
            }, { signal });
            setTimeout(() => {
                if (signal.aborted) return;
                document.addEventListener('click', event => {
                    const target = /** @type {Element | null} */ (event.target);
                    if (!panel.contains(target) && target?.id !== 'coin-notification-badge') {
                        dismiss();
                    }
                }, { signal });
            }, 100);
        }
    }
}
