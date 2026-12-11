import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Shrink-only per-file ceiling for `!important` declarations across css/.
// Files not listed here are locked at 0 `!important` declarations.
export const IMPORTANT_CEILINGS = Object.freeze({
    'ember.css': 2,
    'landing.css': 2,
    'learning-library-appearance.css': 1,
    'student-arcade.css': 1,
    'student-class-spark.css': 15,
    'student-features.css': 27,
    'student-home.css': 150,
    'student-library.css': 4,
    'student-runtime-views.css': 1,
    'student-unit-menu.css': 13,
    'student.css': 805,
    'teacher-route-loading.css': 1,
    'teacher-student-library.css': 1,
    'teacher-vocabulary-gradebook.css': 1,
    'teacher.css': 21
});

export async function auditCssImportant(cssDir) {
    const entries = (await readdir(cssDir)).filter(name => name.endsWith('.css')).sort();
    const violations = [];
    const improvable = [];
    let total = 0;

    for (const file of entries) {
        const content = await readFile(path.join(cssDir, file), 'utf8');
        const count = (content.match(/!important/g) || []).length;
        const limit = IMPORTANT_CEILINGS[file] ?? 0;
        total += count;
        if (count > limit) {
            violations.push({ file, count, limit });
        } else if (count < limit) {
            improvable.push({ file, count, limit });
        }
    }

    return { total, violations, improvable };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const cssDir = fileURLToPath(new URL('../css/', import.meta.url));
    const { total, violations, improvable } = await auditCssImportant(cssDir);
    if (violations.length) {
        console.error('CSS !important ceiling exceeded:');
        for (const v of violations) {
            console.error(`  - css/${v.file}: ${v.count} (max allowed: ${v.limit})`);
        }
        process.exit(1);
    }
    if (improvable.length) {
        console.log('Nice! Lower the shrink-only ceiling in scripts/check-css-hygiene.mjs for:');
        for (const item of improvable) {
            console.log(`  - css/${item.file}: ${item.limit} -> ${item.count}`);
        }
    }
    console.log(`CSS hygiene check passed (${total} tracked !important total, 0 regressions).`);
}
