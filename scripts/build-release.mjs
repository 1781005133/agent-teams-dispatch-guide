import './check-release.mjs';
import assert from 'node:assert/strict';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { resolve, relative, join, isAbsolute } from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { deflateRawSync, crc32 } from 'node:zlib';

const root=fileURLToPath(new URL('../',import.meta.url));
assert(process.argv.length===3||process.argv.length===4,'Usage: node scripts/build-release.mjs <output-directory-outside-source> [archive-name]');
const archive=process.argv[3];
const out=resolve(process.argv[2]);
const rel=relative(root,out);
assert(rel==='..'||rel.startsWith('..'+(process.platform==='win32'?'\\':'/'))||isAbsolute(rel),'Output must be outside release source');
const config=JSON.parse(await readFile(join(root,'release-files.json'),'utf8'));
assert(archive===undefined||Object.hasOwn(config.archives,archive),`Unknown archive: ${archive}`);
const digest=b=>createHash('sha256').update(b).digest('hex');

// Standard ZIP32, UTF-8 paths, DEFLATE, a fixed timestamp for reproducibility.
async function pack(kind,files){
    const locals=[],central=[];
    let offset=0;
    for(const file of files){
        const name=Buffer.from(kind==='agent-teams-dispatch-guide'&&file.startsWith('skills/')?file.slice(7):file,'utf8');
        const raw=await readFile(join(root,file));
        const compressed=deflateRawSync(raw,{level:9});
        const header=Buffer.alloc(30);
        header.writeUInt32LE(0x04034b50,0);header.writeUInt16LE(20,4);
        header.writeUInt16LE(0x0800,6);header.writeUInt16LE(8,8);header.writeUInt16LE(33,12);
        header.writeUInt32LE(crc32(raw),14);header.writeUInt32LE(compressed.length,18);header.writeUInt32LE(raw.length,22);header.writeUInt16LE(name.length,26);
        const row=Buffer.alloc(46);
        row.writeUInt32LE(0x02014b50,0);row.writeUInt16LE(20,4);header.copy(row,6,4,30);
        row.writeUInt32LE(offset,42);
        locals.push(header,name,compressed);central.push(row,name);
        offset+=header.length+name.length+compressed.length;
    }
    const directory=Buffer.concat(central);
    const end=Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50,0);end.writeUInt16LE(files.length,8);end.writeUInt16LE(files.length,10);
    end.writeUInt32LE(directory.length,12);end.writeUInt32LE(offset,16);
    return Buffer.concat([...locals,directory,end]);
}
await mkdir(out,{recursive:true});
for(const [kind,files] of Object.entries(config.archives)){
    if(archive!==undefined&&archive!==kind)continue;
    assert.match(kind,/^[a-z0-9-]+$/u);
    const version=config.archiveVersions?.[kind]??config.version;
    const file=join(out,`${kind}-${version}.zip`);
    const bytes=await pack(kind,files);
    try { await writeFile(file,bytes,{flag:'wx'}); }
    catch(error) {
        if(error.code!=='EEXIST'||!(await readFile(file)).equals(bytes)) throw error;
    }
    console.log(JSON.stringify({path:file,entries:files.length,bytes:bytes.length,sha256:digest(bytes)}));
}
