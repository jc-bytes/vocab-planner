import { createUniqueId } from './randomUtils.js';

// Small DOM primitives shared by the assignment tools; no retained account data.
export function node(tag, text, className) {
    const result = document.createElement(tag);
    if (text !== undefined) result.textContent = text;
    if (className) result.className = className;
    return result;
}
export function action(label, run, primary = false) {
    const result = node('button', label, `btn ${primary ? 'primary' : 'secondary'}-btn`);
    result.type = 'button'; result.addEventListener('click', run); return result;
}
export function iconAction(label, icon, run) {
    const button = action('', run); button.classList.add('student-work-icon-button');
    button.setAttribute('aria-label', label); button.title = label;
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24'); svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('fill', 'none'); svg.setAttribute('stroke', 'currentColor'); svg.setAttribute('stroke-width', '2');
    svg.setAttribute('stroke-linecap', 'round'); svg.setAttribute('stroke-linejoin', 'round');
    const path = document.createElementNS(svg.namespaceURI, 'path');
    path.setAttribute('d', {close:'M6 6l12 12M18 6 6 18',previous:'m15 18-6-6 6-6',next:'m9 18 6-6-6-6',download:'M12 3v12m-5-5 5 5 5-5M5 16v5h14v-5'}[icon]);
    svg.append(path); button.append(svg); return button;
}
export function inputField(form, label, name, type = 'text') {
    const wrapper = node('label', label); const input = node('input');
    input.name = name; input.type = type; wrapper.append(input); form.append(wrapper); return input;
}
export function selectField(form, label, name, options) {
    const wrapper = node('label', label); const select = node('select'); select.name = name;
    for (const [value, text] of options) { const option = node('option', text); option.value = value; select.append(option); }
    wrapper.append(select); form.append(wrapper); return select;
}
export function createAssignmentDialog(title, onClose = () => {}) {
    const previousFocus = document.activeElement;
    const dialog = node('dialog', undefined, 'teacher-assignment-dialog classrooms');
    const heading = node('h2', title); heading.id = createUniqueId('assignment-dialog-');
    dialog.setAttribute('aria-labelledby', heading.id);
    const body = node('div'); const footer = node('div', undefined, 'modal-footer');
    let closed = false;
    function close() {
        if (closed) return; closed = true;
        if (dialog.open) dialog.close(); dialog.remove(); onClose();
        if (previousFocus?.isConnected) /** @type {HTMLElement} */ (previousFocus).focus();
    }
    dialog.addEventListener('cancel', event => { event.preventDefault(); close(); });
    footer.append(action('Cancel', close)); dialog.append(heading, body, footer);
    document.body.append(dialog); dialog.showModal();
    return { dialog, body, footer, close };
}
