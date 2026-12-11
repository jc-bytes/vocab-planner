import { ACTIVITY_DEFINITIONS } from './activityMetadata.js';

export const VOCAB_ACTIVITY_OPTIONS = ACTIVITY_DEFINITIONS.map(activity => ({
    id: activity.id,
    label: activity.label,
    settingKey: activity.settingKey
}));

export const VOCAB_ACTIVITY_IDS = VOCAB_ACTIVITY_OPTIONS.map(activity => activity.id);

export const VOCAB_ACTIVITY_SETTING_KEYS = Object.fromEntries(
    VOCAB_ACTIVITY_OPTIONS.map(activity => [activity.id, activity.settingKey])
);
