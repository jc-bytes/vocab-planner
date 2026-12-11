import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { classifyLibraryMaterial } from './lib/library-topic-classification.mjs';

const quote = value => `'${String(value).replaceAll("'", "''")}'`;

export function buildTopicBackfillSql(materials) {
    const identities = new Set();
    const statements = [];
    for (const material of materials) {
        if (!['vocabulary', 'spark'].includes(material.kind) || !material.id || !material.school_id || !material.owner_id) {
            throw new Error('Expected a school-owned vocabulary or Spark export.');
        }
        const identity = `${material.kind}:${material.id}`;
        if (identities.has(identity)) throw new Error(`Duplicate material: ${identity}`);
        identities.add(identity);
        const topics = classifyLibraryMaterial(material);
        if (!topics.length) continue;
        const vocabulary = material.kind === 'vocabulary';
        const table = vocabulary ? 'vocabularies' : 'weekly_sparks';
        const column = vocabulary ? 'vocabulary_id' : 'spark_id';
        const content = vocabulary ? 'words' : "jsonb_build_object('text',spark_text,'question',question)";
        const title = vocabulary ? 'name' : 'title';
        statements.push(`
    if not exists (select 1 from public.${table} where id=${quote(material.id)}
        and school_id=${quote(material.school_id)}::uuid and owner_id=${quote(material.owner_id)}::uuid
        and ${title} is not distinct from ${quote(material.title)}
        and ${content} is not distinct from ${quote(JSON.stringify(material.content))}::jsonb) then
        raise exception 'Material changed since topic review: %',${quote(identity)};
    end if;
    if not exists (select 1 from public.library_material_topics where ${column}=${quote(material.id)}
        and school_id=${quote(material.school_id)}::uuid) then
        perform set_config('request.jwt.claim.sub',${quote(material.owner_id)},true);
        perform public.save_library_topics_v1(${quote(material.school_id)}::uuid,${quote(material.kind)},
            ${quote(material.id)},array[${topics.map(quote).join(',')}]::text[],0);
    end if;`);
    }
    const body = statements.join('\n');
    let delimiter = '$backfill$';
    while (body.includes(delimiter)) delimiter = delimiter.replace(/\$$/, '_$');
    return `begin transaction isolation level repeatable read;\nset local statement_timeout='90s';\ndo ${delimiter} begin\n${body}\nend ${delimiter};\ncommit;\n`;
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(new URL(import.meta.url).pathname)) {
    const [input, output] = process.argv.slice(2);
    if (!input || !output) throw new Error('Usage: node scripts/library-topic-backfill.mjs <material-export.json> <review.sql>');
    const exported = JSON.parse(readFileSync(input, 'utf8'));
    writeFileSync(output, buildTopicBackfillSql(exported.rows || exported), { mode: 0o600 });
    console.log(`Wrote topic-only SQL for review: ${output}. No database writes performed.`);
}
