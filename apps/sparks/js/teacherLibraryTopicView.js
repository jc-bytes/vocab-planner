import { libraryTopicGroups } from './teacherLibraryTopicModel.js';

function icon(path) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '1.6');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('aria-hidden', 'true');
    const shape = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    shape.setAttribute('d', path);
    svg.append(shape);
    return svg;
}

export function showLibraryTopicCovers(state, available, topics) {
    return available && topics.length > 0 && !state.topic && !String(state.query || '').trim();
}

export function renderLibraryTopicCovers(host, { items, getRecord, onSelect }) {
    const grid = document.createElement('div');
    grid.className = 'teacher-library-topic-grid';
    grid.setAttribute('role', 'group');
    grid.setAttribute('aria-label', 'Library topics');
    for (const group of libraryTopicGroups(items, getRecord)) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'teacher-library-topic-cover';
        button.dataset.topic = group.topic;
        button.append(icon('M3 7a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z'));
        const label = document.createElement('span');
        label.className = 'teacher-library-topic-name';
        label.textContent = group.label;
        const count = document.createElement('small');
        count.textContent = `${group.count} ${group.count === 1 ? 'material' : 'materials'}`;
        button.append(label, count);
        button.addEventListener('click', () => onSelect(group.topic));
        grid.append(button);
    }
    host.append(grid);
}

export function renderLibraryTopicNavigation(host, { state, onBack }) {
    if (!host) return;
    host.replaceChildren();
    host.hidden = !state.topic;
    if (!state.topic) return;
    const nav = document.createElement('div');
    nav.className = 'teacher-library-topic-navigation';
    const back = document.createElement('button');
    back.type = 'button';
    back.className = 'btn text-btn teacher-library-topic-back';
    back.setAttribute('aria-label', 'Back to topics');
    back.title = 'Back to topics';
    back.append(icon('m12 19-7-7 7-7M5 12h14'));
    back.addEventListener('click', onBack);
    const label = document.createElement('span');
    label.textContent = state.topic === '__all__' ? 'All materials' : state.topic === '__unsorted__' ? 'Unsorted' : state.topic;
    nav.append(back, label);
    host.append(nav);
}
