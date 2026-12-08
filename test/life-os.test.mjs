import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createStore, parseMarkdown } from "../server/store.mjs";
import { createApplication } from "../server/index.mjs";
import { makeScanner, parseFeed, isPublicAddress } from "../server/feeds.mjs";

async function temp(t){
  const dir=await mkdtemp(join(tmpdir(),"life-os-test-"));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  return dir;
}
const task={id:"t-1",title:"准备材料",plan:"2026-12-04",due:"2026-12-04",status:"未完成",project:""};
const project={id:"p-1",title:"演示项目",description:"准备演示",status:"未开始",attachments:[]};

test("Markdown after save is readable, persists across restarts, and rejects stale updates",async t=>{
  const dir=await temp(t),store=await createStore(dir);
  const first=await store.get();
  const data=structuredClone(first.data);
  data.tasks.push(task);
  const saved=await store.update(first.revision,data);
  const path=join(dir,"01-事项","待办事项","t-1.md");
  const text=await readFile(path,"utf8");
  assert.match(text,/准备材料/);
  assert.equal(parseMarkdown(text).status,"未完成");
  assert.equal(parseMarkdown(await readFile(join(dir,"索引.md"),"utf8")).revision,saved.revision);
  const restart=await createStore(dir);
  assert.equal((await restart.get()).data.tasks[0].id,"t-1");
  await assert.rejects(restart.update(first.revision,first.data),{status:409});
  await restart.update(saved.revision,{...saved.data,tasks:[]});
  await assert.rejects(readFile(path),{code:"ENOENT"});
});

test("completes an interrupted journal before serving reads",async t=>{
  const dir=await temp(t),store=await createStore(dir);
  const current=await store.get();
  const order=parseMarkdown(await readFile(join(dir,"索引.md"),"utf8")).order;
  order.tasks.push(task.id);
  const md=value=>"```json\n"+JSON.stringify(value)+"\n```\n";
  const transaction={
    write:[["01-事项/待办事项/t-1.md",md(task)]],deleted:[],
    index:md({version:1,revision:current.revision+1,order}),removedFiles:[]
  };
  await writeFile(join(dir,".事务恢复.md"),md(transaction));
  const recover=await createStore(dir);
  assert.deepEqual((await recover.get()).data.tasks,[task]);
  await assert.rejects(stat(join(dir,".事务恢复.md")),{code:"ENOENT"});
});

test("only committed attachment files are readable and removed with their owner",async t=>{
  const dir=await temp(t),store=await createStore(dir);
  const first=await store.get();
  const bytes=Buffer.from([7,14,56,11]);
  await store.upload("file-1",bytes);
  await assert.rejects(store.attachment("file-1"),{status:404});
  const entry={id:"file-1",name:"资料.bin",size:bytes.length};
  const result=await store.update(first.revision,{...first.data,projects:[{...project,attachments:[entry]}]});
  assert.deepEqual(await readFile((await store.attachment("file-1")).path),bytes);
  const markdown=await readFile(join(dir,"05-项目","项目","p-1.md"),"utf8");
  assert.match(markdown,/资料\.bin/);
  await store.update(result.revision,{...result.data,projects:[]});
  await assert.rejects(stat(join(dir,"_附件原件","file-1")),{code:"ENOENT"});
});

test("validates domain boundaries, milestones, and unique categories",async t=>{
  const store=await createStore(await temp(t)),current=await store.get(),data=current.data;
  await assert.rejects(store.update(current.revision,{...data,projects:[{...project,goal:"g-1"}]}),{status:400});
  await assert.rejects(store.update(current.revision,{...data,tasks:[{...task,goal:"g-1"}]}),{status:400});
  const nodes=[{id:"m-1",project:"p-1",title:"交付",criteria:"可查看",status:"已验收",due:"2026-12-05"}];
  await assert.rejects(store.update(current.revision,{...data,projects:[project],milestones:nodes}),{status:400});
  await assert.rejects(store.update(current.revision,{...data,categories:[{id:"a",title:"Wiki"},{id:"b",title:"wiki"}]}),{status:400});
});

test("RSS and Atom parse titles, normalize URLs and reject private IPs",()=>{
  assert.deepEqual(parseFeed('<rss><channel><item><title><![CDATA[测试]]></title><link>/a#part</link></item></channel></rss>',"https://example.com/feed"),[
    {title:"测试",url:"https://example.com/a",date:""}
  ]);
  assert.equal(parseFeed('<feed xmlns="http://www.w3.org/2005/Atom"><entry><title>知识</title><link href="/atom"/><updated>2026-12-04T00:00:00Z</updated></entry></feed>',"https://example.com/")[0].date,"2026-12-04");
  assert.throws(()=>parseFeed("<!DOCTYPE rss SYSTEM 'file:///disk'><rss/>","https://example.com/"));
  for(const ip of ["127.0.0.1","169.254.169.254","192.168.1.1","::1","::ffff:127.0.0.1","fc00::1","2001:db8::1"])assert.equal(isPublicAddress(ip),false);
  assert.equal(isPublicAddress("8.8.8.8"),true);
});
test("subscription results isolate failures and deduplicate across runs",async t=>{
  const store=await createStore(await temp(t));
  await store.mutate(data=>{
    data.sources=["good","bad"].map(id=>({id,title:id,url:"https://example.com",feed:"https://"+id+".example.com/feed",active:true,cadence:"每周"}));
  });
  const scan=makeScanner(store,async address=>{
    if(address.includes("bad"))throw Error("格式错误");
    return [{title:"保存标题",url:"https://example.com/one",date:""}];
  });
  assert.deepEqual(await scan(["good","bad"]),{saved:1,failed:1});
  assert.deepEqual(await scan(["good"]),{saved:0,failed:0});
  assert.equal((await store.get()).data.sources.find(item=>item.id==="bad").scanError,"格式错误");
});

test("HTTP persists same-origin writes and denies unrelated origins and raw data paths",async t=>{
  const {server}=await createApplication({root:await temp(t),fixedDate:"2026-12-04"});
  await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
  try{
    const origin="http://127.0.0.1:"+server.address().port;
    const initial=await (await fetch(origin+"/api/state")).json();
    assert.equal(initial.today,"2026-12-04");
    const data={...initial.data,tasks:[task]};
    const endpoint=origin+"/api/state";
    const payload={method:"PUT",headers:{"Content-Type":"application/json"},body:JSON.stringify({revision:initial.revision,data})};
    assert.equal((await fetch(endpoint,{...payload,headers:{...payload.headers,Origin:"http://example.com"}})).status,403);
    assert.equal((await fetch(endpoint,payload)).status,200);
    assert.equal((await fetch(endpoint,payload)).status,409);
    assert.equal((await fetch(origin+"/数据/索引.md")).status,404);
    assert.equal((await fetch(origin+"/")).status,200);
  }finally{await new Promise(resolve=>server.close(resolve));}
});

