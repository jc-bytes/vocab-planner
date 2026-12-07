import test from 'node:test';
import assert from 'node:assert/strict';
import { schoolDateTimeToISO, schoolDateTimeValue } from '../js/services/schoolTime.js';
test('Panama midnight and date editing ignore the browser timezone', () => {
    assert.equal(schoolDateTimeToISO('2026-10-14T00:00', 'America/Panama'), '2026-10-14T05:00:00.000Z');
    assert.equal(schoolDateTimeValue('2026-10-14T04:59:00Z', 'America/Panama'), '2026-10-13T23:59');
    assert.equal(schoolDateTimeToISO('', 'America/Panama'), null);
});
test('timezone conversion handles fractional offsets and rejects impossible/repeated clock times', () => {
    assert.equal(schoolDateTimeToISO('2026-10-14T00:00', 'Asia/Kathmandu'), '2026-10-13T18:15:00.000Z');
    assert.throws(() => schoolDateTimeToISO('2026-03-08T02:30', 'America/New_York'), /does not exist/);
    assert.throws(() => schoolDateTimeToISO('2026-11-01T01:30', 'America/New_York'), /occurs twice/);
    assert.throws(() => schoolDateTimeToISO('2026-02-30T00:00', 'America/Panama'), /does not exist/);
});
