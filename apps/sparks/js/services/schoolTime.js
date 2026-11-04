const partsAt = (instant, timeZone) => Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
}).formatToParts(new Date(instant)).map(part => [part.type, part.value]));
const wallTime = parts => Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), Number(parts.hour), Number(parts.minute));

export function schoolDateTimeToISO(value, timeZone) {
    if (!value) return null;
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) throw new Error('Choose a valid date and time.');
    const target = Date.parse(`${value}:00Z`);
    let instant = target;
    for (let index = 0; index < 4; index++) instant += target - wallTime(partsAt(instant, timeZone));
    if (schoolDateTimeValue(instant, timeZone) !== value) throw new Error('This time does not exist in the school timezone. Choose another time.');
    // A repeated clock time needs an explicit offset, which the current field cannot supply.
    if ([-120, -90, -60, -30, 30, 60, 90, 120].some(minutes => schoolDateTimeValue(instant + minutes * 60000, timeZone) === value)) {
        throw new Error('This time occurs twice in the school timezone. Choose another time.');
    }
    return new Date(instant).toISOString();
}

export function schoolDateTimeValue(instant, timeZone) {
    if (instant === null || instant === undefined || instant === '') return '';
    const parts = partsAt(instant, timeZone);
    return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`;
}

export function formatSchoolTime(instant, timeZone) {
    return instant ? new Intl.DateTimeFormat(undefined, { timeZone, dateStyle: 'medium', timeStyle: 'short' }).format(new Date(instant)) : 'No deadline';
}
