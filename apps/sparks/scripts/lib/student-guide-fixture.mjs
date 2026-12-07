// Flow/layout fixtures represent returning students. Guide interaction has its
// own acceptance checks; keep the help control available without automatic modals.
export async function seedReturningStudentGuidePreferences(page, ownerUserId, activityGuides = []) {
    await page.addInitScript(({ owner, activityGuides }) => {
        const screens = ['main-menu-view', 'vocab-selection-view', 'student-sparks-view', 'activity-menu-view', 'activity-view', 'arcade-view'];
        const guides = [...screens.map(type => `screen:${type}`), ...activityGuides];
        for (const guide of guides) {
            const key = `student:v2:${encodeURIComponent(owner)}:${encodeURIComponent(`ember-guide:${guide}`)}`;
            const preferences = { introduced: true, skipped: true };
            if (activityGuides.includes(guide)) preferences.completed = true;
            localStorage.setItem(key, JSON.stringify(preferences));
        }
    }, { owner: ownerUserId, activityGuides });
}
