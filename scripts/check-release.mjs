// Maintainer-side allowlist and privacy/link checks; does not read a DSH profile.
import assert from 'node:assert/strict';
import { readFile, readdir, lstat } from 'node:fs/promises';
import { dirname, isAbsolute, join, posix } from 'node:path';
import { fileURLToPath } from 'node:url';
const root=fileURLToPath(new URL('../',import.meta.url));
const config=JSON.parse(await readFile(join(root,'release-files.json'),'utf8'));
const versionPattern=/^v[0-9]+\.[0-9]+\.[0-9]+(?:-[a-z0-9]+(?:[.-][a-z0-9]+)*)?$/u;
assert.match(config.version,versionPattern);
for(const [name,version] of Object.entries(config.archiveVersions??{})){
    assert(Object.hasOwn(config.archives,name),`Version specified for unknown archive: ${name}`);
    assert.match(version,versionPattern);
}
const expected=new Set(config.repository);
assert.equal(expected.size,config.repository.length,'Duplicate files in release allowlist');
assert(expected.has('release-files.json'),'The release allowlist is itself a reviewed file');
const allowedKinds=/\.(?:md|mjs|json|txt)$|^(?:\.gitattributes|\.gitignore)$|(?:^|\/)LICENSE$/u;
const blockedNames=/(?:^|\/)(?:node_modules|\.dsh|\.agent-teams|\.env[^/]*|backups?|receipts?|logs?|app\.asar|dist|dsh-subagent-routing-v1)(?:\/|$)/iu;
const blockedText=[
    /\b[A-Z]:[\\/](?:Users|Program Files|deepseek部署)[\\/]/iu,
    /(?:\.dsh|\.agent-teams)[\\/]sessions[\\/]|session\.v4\.jsonl|ds-brief-[a-f0-9]{8}-/u,
    /BEGIN (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY|\b(?:gh[pousr]_[a-zA-Z0-9]{25,}|github_pat_[a-zA-Z0-9_]{25,}|sk-[a-zA-Z0-9_-]{25,})\b/u,
    /\b(?:access[_-]?token|api[_-]?key|authorization)\s*[:=]\s*["']?(?:Bearer\s+)?[\w-]{24,}/iu,
    /(?:^|[\s"'])https?:\/\/(?:127\.0\.0\.1|localhost):\d{2,}/iu,
];
const seen=[];
async function walk(dir=''){
    for(const name of await readdir(join(root,dir))){
        if(!dir&&name==='.git')continue;
        const rel=dir?`${dir}/${name}`:name;
        const stat=await lstat(join(root,rel));
        assert(!stat.isSymbolicLink(),`Linked path not allowed: ${rel}`);
        if(stat.isDirectory()){assert(!blockedNames.test(rel),`Private directory: ${rel}`);await walk(rel);continue;}
        assert(stat.isFile()&&expected.has(rel),`Unexpected file: ${rel}`);
        assert(allowedKinds.test(rel)&&!blockedNames.test(rel),`Forbidden file: ${rel}`);
        const text=await readFile(join(root,rel),'utf8');
        assert(!text.includes('\0')&&!text.includes('\uFFFD'),`Binary or invalid UTF-8 file: ${rel}`);
        for(const pattern of blockedText) assert(!pattern.test(text),`Privacy check hit in ${rel}: ${pattern}`);
        if(rel.endsWith('.md'))for(const match of text.matchAll(/\]\((?:<([^>]+)>|([^\s)]+))\)/gu)){
            const target=(match[1]??match[2]).split('#')[0];
            if(!target||/^(?:https?:|mailto:)/iu.test(target))continue;
            assert(!isAbsolute(target)&&!target.includes('\\'),`Nonportable link: ${rel} → ${target}`);
            const dest=posix.normalize(posix.join(posix.dirname(rel),decodeURIComponent(target)));
            assert(expected.has(dest),`Missing or non-release link: ${rel} → ${target}`);
        }
        seen.push(rel);
    }
}
await walk();
assert.deepEqual(new Set(seen),expected,'Missing release file');
assert((await readFile(join(root,'LICENSE'))).equals(await readFile(join(root,'skills','agent-teams-dispatch-guide','LICENSE'))), 'The installed Skill must carry the project license unchanged');
for(const [kind,files] of Object.entries(config.archives)){
    assert(Array.isArray(files)&&files.length&&new Set(files).size===files.length,`Bad archive: ${kind}`);
    for(const file of files) assert(expected.has(file),`Archive member not in release allowlist: ${file}`);
}
console.log(JSON.stringify({releaseFiles:seen.length,archives:Object.fromEntries(Object.entries(config.archives).map(([key,list])=>[key,list.length])),privacyAndLinks:'passed'}));
