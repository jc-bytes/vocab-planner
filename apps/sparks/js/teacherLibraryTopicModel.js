export function normalizeLibraryTopics(values = []) {
    if (!Array.isArray(values)) return [];
    const unique = new Map();
    for (const value of values) {
        const topic = String(value || '').trim();
        if (topic && !unique.has(topic.toLocaleLowerCase())) unique.set(topic.toLocaleLowerCase(), topic);
    }
    return [...unique.values()].sort((first, second) => first.localeCompare(second));
}

export function materialTopicRecord(records = [], kind, id) {
    return records.find(record => (kind === 'spark' ? record.spark_id : record.vocabulary_id) === id);
}

export function libraryTopicOptions(records = [], kind, ids = []) {
    const visible = new Set(ids);
    return normalizeLibraryTopics(records.filter(record => visible.has(kind === 'spark' ? record.spark_id : record.vocabulary_id))
        .flatMap(record => record.topics || []));
}

export function matchesLibraryTopic(record, topic = '') {
    if (!topic || topic === '__all__') return true;
    const topics = normalizeLibraryTopics(record?.topics);
    return topic === '__unsorted__' ? !topics.length : topics.some(value => value.toLocaleLowerCase() === topic.toLocaleLowerCase());
}

export function libraryTopicGroups(items, getRecord) {
    const groups = new Map();
    let unsorted = 0;
    for (const item of items) {
        const topics = normalizeLibraryTopics(getRecord(item)?.topics);
        if (!topics.length) unsorted++;
        for (const topic of topics) {
            const key = topic.toLocaleLowerCase();
            const group = groups.get(key) || { topic, label: topic, count: 0 };
            group.count++;
            groups.set(key, group);
        }
    }
    const result = [...groups.values()].sort((first, second) => first.label.localeCompare(second.label));
    if (unsorted) result.push({ topic: '__unsorted__', label: 'Unsorted', count: unsorted });
    if (items.length) result.push({ topic: '__all__', label: 'All materials', count: items.length });
    return result;
}
