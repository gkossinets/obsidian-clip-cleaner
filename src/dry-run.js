const fs=require('fs'),path=require('path'),C=require(require('fs').existsSync(__dirname+'/clean.js')?'./clean.js':'./src/clean.js');
const V=process.env.VAULT||path.resolve(__dirname,'../../../..'); if(!fs.existsSync(path.join(V,'.obsidian'))){console.error('Set VAULT to your vault folder.');process.exit(1);}
const names=new Set(), entries=[];
(function walk(d){for(const e of fs.readdirSync(d,{withFileTypes:true})){if(e.name.startsWith('.'))continue;const p=path.join(d,e.name);
 if(e.isDirectory())walk(p);else{names.add(e.name);if(e.name.endsWith('.md')){const t=fs.readFileSync(p,'utf8');const n=C.parseNote(t);const dm=C.domainOf(n.source);if(dm)entries.push({domain:dm,body:n.body});}}}})(V);
const index=C.buildIndex(entries);

const exists=p=>names.has(p.split('/').pop());
module.exports={index,exists};
if(require.main===module){
 const files=process.argv.slice(2);
 for(const f of files){const t=fs.readFileSync(f,'utf8');const r=C.analyze(t,{exists,index});
  const out=C.assemble(r);
  console.log('\n######',path.basename(f),'|',r.kind,r.domain,'| blocks',r.blocks.length,'dropped',r.blocks.filter(b=>b.drop).length,'| chars',t.length,'->',out.length);
  for(const b of r.blocks){ if(b.drop) console.log('  DROP',b.id,'['+b.reason+']',JSON.stringify(b.raw.slice(0,90)));
   else if(b.edits.length) console.log('  EDIT',b.id,b.edits.join(','),JSON.stringify(b.text.slice(0,90)));}
  if(process.env.SHOW) console.log('------ OUTPUT\n'+out);
 }}
