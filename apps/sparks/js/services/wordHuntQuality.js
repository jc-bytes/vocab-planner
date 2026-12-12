export const WORD_HUNT_TEXT_RULES = Object.freeze({
    definition: Object.freeze({ minChars: 12, minWords: 3 }),
    example: Object.freeze({ minChars: 18, minWords: 4 })
});

/**
 * @param {string} value
 * @param {{ minChars: number, minWords: number }} [rules]
 */
export function hasMeaningfulWordHuntText(value, rules = WORD_HUNT_TEXT_RULES.definition) {
    const text = String(value || '').trim();
    if (text.length < rules.minChars) return false;
    return text.split(/\s+/).filter(Boolean).length >= rules.minWords;
}

export function hasWordHuntImagePath(entry) {
    return typeof entry?.imagePath === 'string' && entry.imagePath.trim().length > 0;
}

export function getWordHuntQuality(entry = {}, { requireUploadedImage = false } = {}) {
    const quality = {
        definition: hasMeaningfulWordHuntText(entry.definition, WORD_HUNT_TEXT_RULES.definition),
        image: !entry.pendingImageUpload && (hasWordHuntImagePath(entry) || (!requireUploadedImage && Boolean(entry.hasImage))),
        examples: (
            hasMeaningfulWordHuntText(entry.exampleOne, WORD_HUNT_TEXT_RULES.example) &&
            hasMeaningfulWordHuntText(entry.exampleTwo, WORD_HUNT_TEXT_RULES.example)
        )
    };
    return { ...quality, complete: Object.values(quality).every(Boolean) };
}
