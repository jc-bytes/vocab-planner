function node(tag, text) {
    const result = document.createElement(tag);
    if (text !== undefined) result.textContent = text;
    return result;
}

function readable(key) {
    return key.replace(/([a-z])([A-Z])/g,'$1 $2').replace(/[_-]+/g,' ');
}

// Keep every answer and checkpoint available, including activity-specific fields.
// Separate nested objects and arrays into named values so long answers can wrap.
export function describeDraft(value, parent, path = []) {
    if (value && typeof value === 'object' && Object.keys(value).length) {
        for (const [key,item] of Object.entries(value)) {
            describeDraft(item,parent,[...path, Array.isArray(value) ? String(Number(key)+1) : readable(key)]);
        }
        return;
    }
    if (!path.length || value === undefined || (value && typeof value === 'object')) return;
    const term = node('dt',path.join(' / ')), detail = node('dd',String(value ?? 'Empty'));
    parent.append(term,detail);
}

function version(label,work) {
    const section = node('section');
    section.append(node('h4',label));
    const list = node('dl');
    describeDraft(work,list);
    section.append(list.childElementCount ? list : node('p','No answers or resume point yet.'));
    return section;
}

export function renderDraftRecovery(root, reply, resolve) {
    root.hidden = false;
    const content = document.createDocumentFragment();
    content.append(node('h3','Choose a saved version'),
        node('p','Two copies of this unit were edited. Compare the answers and resume points before choosing which copy to use.'));
    for (const conflict of reply.conflicts) {
        const group = node('div');
        group.className = 'student-draft-versions';
        const feedback = node('p');
        feedback.setAttribute('role','status');
        const buttons = [];
        for (const [choice,label,work] of [['current','Current version',reply.work],['mine','Recovered version',conflict.work]]) {
            const panel = version(label,work);
            const button = node('button',choice === 'current' ? 'Keep current version' : 'Use recovered version');
            button.type = 'button';
            button.className = 'btn secondary-btn';
            button.dataset.draftChoice = choice;
            buttons.push(button);
            button.addEventListener('click', async () => {
                buttons.forEach(item=>{item.disabled=true;});
                try {
                    const result = await resolve(conflict.editId,reply.revision,choice);
                    if (result?.status === 'needs_refresh' && root.isConnected) {
                        const message = node('p','A new edit arrived. Compare the updated versions and choose again.');
                        message.setAttribute('role','status');
                        root.prepend(message);
                    }
                } catch {
                    feedback.textContent = 'Your versions are saved. Reconnect and try again.';
                } finally {
                    buttons.forEach(item=>{item.disabled=false;});
                }
            });
            panel.append(button);
            group.append(panel);
        }
        content.append(group,feedback);
    }
    root.replaceChildren(content);
}
