import { createClassWorkspaceLoading } from './classWorkspaceLoading.js';

export function beginTeacherPageLoading(manager, viewId) {
    const root = document.getElementById(viewId);
    const main = root?.closest('.teacher-main');
    if (!main || !manager.ensureAuthenticated(false)) return () => {};
    manager.teacherPageLoading?.finish();
    if (!root.classList.contains('active') || root.classList.contains('hidden')) {
        manager.switchView(viewId, { updateRoute: false });
    }
    const placeholder = document.createElement('div');
    placeholder.className = 'teacher-page-loading';
    const skeleton = createClassWorkspaceLoading();
    skeleton.setAttribute('aria-label', 'Loading page');
    placeholder.append(skeleton);
    root.dataset.pageLoading = 'true';
    main.append(placeholder);
    const pending = { viewId, finish };
    manager.teacherPageLoading = pending;
    function finish() {
        placeholder.remove();
        if (manager.teacherPageLoading !== pending) return;
        delete root.dataset.pageLoading;
        manager.teacherPageLoading = null;
    }
    return finish;
}
