import { getTeacherStartupRoute } from './teacherStartupRoute.js';

const shell = document.getElementById('teacher-tab-shell');
const app = shell?.closest('.app-container');
const loading = document.getElementById('teacher-loading-view');
const hintKey = 'teacher_session_reserved';
const sectionsKey = 'teacher_sidebar_sections';
const railKey = 'teacher_settings_rail_groups';

function highlightRoute() {
    const route = getTeacherStartupRoute(location.hash);
    const isSettings = ['settings', 'data', 'administration', 'platform'].includes(route.section);
    const navSection = isSettings ? 'settings' : route.section;
    shell.querySelectorAll('.teacher-tab').forEach(el => {
        const tab = /** @type {HTMLElement} */ (el);
        const active = tab.dataset.section === navSection;
        tab.classList.toggle('active', active);
        tab.classList.toggle('primary-nav__item--active', active);
        tab.setAttribute('aria-selected', String(active));
        tab.tabIndex = active ? 0 : -1;
        if (active) tab.hidden = false;
    });
    const rail = document.getElementById('teacher-settings-rail');
    if (rail) {
        rail.classList.toggle('hidden', !isSettings);
        shell.classList.toggle('teacher-settings-mode', isSettings);
        if (isSettings) {
            const [, query = ''] = location.hash.split('?');
            const tabParam = new URLSearchParams(query).get('tab');
            const activeSection = route.section === 'data' ? 'settings' : route.section;
            const activeTab = tabParam || (activeSection === 'settings' ? 'subjects' : activeSection === 'platform' ? 'schools' : 'members');
            rail.querySelectorAll('[data-settings-nav]').forEach(el => {
                const btn = /** @type {HTMLElement} */ (el);
                const match = btn.dataset.settingsNav === activeSection && (!btn.dataset.settingsTab || btn.dataset.settingsTab === activeTab);
                btn.classList.toggle('is-active', match);
                if (match) btn.setAttribute('aria-current', 'page');
                else btn.removeAttribute('aria-current');
            });
        }
    }
    const labelText = isSettings ? 'Settings' : route.label;
    for (const id of ['teacher-mobile-section-label', 'teacher-top-bar-section']) {
        const label = document.getElementById(id);
        if (label) label.textContent = labelText;
    }
    return route;
}

function releaseShell() {
    delete shell.dataset.sessionReserved;
    shell.inert = false;
    shell.removeAttribute('aria-hidden');
    app?.classList.remove('teacher-session-restoring');
    loading?.removeAttribute('aria-busy');
}

if (shell) {
    document.addEventListener('teacher-shell-view', event => {
        const { detail } = /** @type {CustomEvent} */ (event);
        const login = detail.viewId === 'teacher-login-view';
        const pending = detail.viewId === 'teacher-loading-view';
        if (pending && shell.dataset.sessionReserved === 'true') {
            shell.classList.remove('hidden');
            highlightRoute();
            loading?.removeAttribute('aria-busy');
            return;
        }
        releaseShell();
        try {
            if (login) {
                localStorage.setItem(hintKey, 'false');
                localStorage.removeItem(sectionsKey);
                localStorage.removeItem(railKey);
            } else if (!pending && detail.authenticated) {
                localStorage.setItem(hintKey, 'true');
                localStorage.setItem(sectionsKey, JSON.stringify(/** @type {HTMLElement[]} */ ([...shell.querySelectorAll('.teacher-tab')])
                    .filter(tab => !tab.hidden && !tab.classList.contains('hidden')).map(tab => tab.dataset.section)));
                const rail = document.getElementById('teacher-settings-rail');
                if (rail) {
                    localStorage.setItem(railKey, JSON.stringify(/** @type {HTMLElement[]} */ ([...rail.querySelectorAll('[data-settings-group]')])
                        .filter(group => !group.hidden).map(group => group.dataset.settingsGroup)));
                }
            }
        } catch { /* Browser storage is optional. */ }
    });
    try {
        const hint = localStorage.getItem(hintKey);
        const returning = hint === 'true' || (hint === null && localStorage.getItem('was_logged_in') === 'true');
        if (localStorage.getItem('teacher_sidebar_collapsed') === 'true') app?.classList.add('teacher-sidebar-collapsed');
        if (returning && loading?.classList.contains('active') && !loading.classList.contains('hidden')) {
            let sections, railGroups;
            try { sections = JSON.parse(localStorage.getItem(sectionsKey)); } catch { /* Use the static menu. */ }
            try { railGroups = JSON.parse(localStorage.getItem(railKey)); } catch { /* Use the static rail. */ }
            if (Array.isArray(sections) && sections.includes('classes') && !sections.includes('students')) sections.push('students');
            if (Array.isArray(sections)) shell.querySelectorAll('.teacher-tab').forEach(el => { const tab = /** @type {HTMLElement} */ (el); tab.hidden = !sections.includes(tab.dataset.section); });
            if (Array.isArray(railGroups)) {
                document.querySelectorAll('#teacher-settings-rail [data-settings-group]').forEach(el => {
                    const group = /** @type {HTMLElement} */ (el);
                    group.hidden = !railGroups.includes(group.dataset.settingsGroup);
                });
            }
            const route = highlightRoute();
            shell.classList.remove('hidden');
            shell.dataset.sessionReserved = 'true';
            shell.inert = true;
            shell.setAttribute('aria-hidden', 'true');
            app?.classList.add('teacher-session-restoring');
            const status = document.getElementById('teacher-cloud-status');
            if (status) {
                status.dataset.state = 'pending'; status.title = 'Loading saved session';
                status.setAttribute('aria-label', 'Loading saved session');
            }
            const statusLabel = document.getElementById('teacher-cloud-status-label');
            if (statusLabel) statusLabel.textContent = 'Connecting…';
            loading.setAttribute('aria-busy', 'true');
            const placeholder = loading.firstElementChild;
            void import('./teacherRouteLoading.js').then(({ createTeacherRouteLoading }) => {
                if (shell.dataset.sessionReserved === 'true' && loading.classList.contains('active') && loading.firstElementChild === placeholder) {
                    loading.replaceChildren(createTeacherRouteLoading(route));
                }
            }).catch(error => console.warn('Teacher loading layout unavailable:', error));
        }
    } catch { /* Session checks still run when browser storage is unavailable. */ }
    const activeView = document.querySelector('.teacher-main > .view.active:not(.hidden)');
    if (activeView && activeView.id !== 'teacher-loading-view') {
        document.dispatchEvent(new CustomEvent('teacher-shell-view', { detail: { viewId: activeView.id, authenticated: window.teacherApp?.isAuthenticated } }));
    }
}
