import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile, rename, rm, open, readdir, stat } from "node:fs/promises";
import { join } from "node:path";

// 每个业务集合对应一个固定目录。索引记录对象 ID、排序和全库修订号。
export const collections = {
  tasks:["01-事项/待办事项","待办事项"], habits:["01-事项/坚持事项","坚持事项"],
  goals:["02-领域/目标","目标"], areas:["02-领域/领域","领域"],
  snapshots:["02-领域/历史记录","领域记录"], reviews:["03-规划/周期复盘","周期复盘"],
  inbox:["04-便签/内容","便签内容"], projects:["05-项目/项目","项目"], milestones:["05-项目/里程碑","里程碑"],
  articles:["06-知识/WIKI","WIKI 文档"], categories:["06-知识/分类","知识分类"],
  sources:["06-知识/信息源","信息源"], discoveries:["06-知识/发现","发现条目"],
  records:["07-记录/记录","记录"]
};

const catalogName="索引.md";
const journalName=".事务恢复.md";
export const validId = id => typeof id==="string" && /^[a-z0-9][a-z0-9_-]{0,127}$/i.test(id) &&
  !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(id);
export function fail(message,status=400){return Object.assign(new Error(message),{status});}

const bodyFields = {
  text:"原内容", content:"正文", note:"观察", description:"交付结果", criteria:"达成或验收标准",
  evidence:"证据", blocker:"卡点或下一步", delivery:"交付证据", prediction:"预期结果",
  basis:"判断依据", result:"实际结果", next:"下一步", baseline:"基线"
};
function safeHeading(value){ return String(value).replace(/[\r\n]/g," "); }
function markdown(fields,title,body=""){
  return "```json\n"+JSON.stringify(fields,null,2)+"\n```\n\n# "+safeHeading(title)+"\n"+body+"\n";
}
// 文件开头的 JSON 代码块是可写回的数据。其后的 Markdown 从字段生成，供阅读和检索。
export function parseMarkdown(text){
  const match=/^```json\r?\n([\s\S]*?)\r?\n```(?:\r?\n|$)/.exec(text);
  if(!match) throw fail("Markdown 缺少文件开头的 JSON 数据块。",500);
  return JSON.parse(match[1]);
}
function recordMarkdown(key,row){
  const [,type]=collections[key];
  const body=[];
  for(const [field,label] of Object.entries(bodyFields)){
    if(row[field])body.push("\n## "+label+"\n\n"+row[field]);
  }
  if(row.url)body.push("\n原文 "+row.url);
  if(row.status)body.push("\n状态 "+row.status);
  if(row.thoughts?.length)body.push("\n## 项目思考\n\n"+row.thoughts.map(idea=>"- "+idea.date+" "+idea.text).join("\n"));
  if(row.done?.length)body.push("\n## 打卡日期\n\n"+row.done.map(day=>"- "+day).join("\n"));
  if(row.attachments?.length)body.push("\n## 附件原件\n\n"+row.attachments.map(file=>
    "- ["+safeHeading(file.name).replace(/[[\]\\]/g,"\\$&")+"](../../_附件原件/"+file.id+")"
  ).join("\n"));
  const name=row.title||row.name||row.text?.split(/\r?\n/,1)[0]||row.id;
  return markdown(row,type+"："+name,body.join("\n"));
}
function filePath(key,id){return collections[key][0]+"/"+id+".md";}
const keys=Object.keys(collections);
const datePattern=/^\d{4}-\d{2}-\d{2}$/;
const day = value => typeof value==="string" && datePattern.test(value) &&
  !Number.isNaN(Date.parse(value)) && new Date(value).toISOString().slice(0,10)===value;
const present=value=>typeof value==="string" && Boolean(value.trim());
const optional=(value,test)=>value==null||value===""||test(value);
const url=value=>{
  try {const v=new URL(value);return ["https:","http:"].includes(v.protocol)&&!v.username&&!v.password;}
  catch{return false;}
};
const canonical=value=>{const out=new URL(value);out.hash="";return out.href;};
// 提交前集中校验业务结构和引用，再进入磁盘写入。
function validate(state){
  if(!state||typeof state!=="object")throw fail("数据格式无效。");
  for(const key of keys){
    if(!Array.isArray(state[key]))throw fail("缺少数据集合 "+key+"。");
    const ids=new Set();
    for(const row of state[key]){
      if(!row||!validId(row.id)||ids.has(row.id.toLowerCase()))throw fail("数据编号无效或重复。");
      ids.add(row.id.toLowerCase());
    }
  }
  const has=(key,id)=>state[key].some(row=>row.id===id);
  const verify=(ok,msg)=>{if(!ok)throw fail(msg);};
  const reference=(key,id)=>!id||has(key,id);
  for(const row of state.tasks){
    verify(present(row.title)&&row.title.length<=120,"事项名称须为 1 至 120 个字符。");
    verify(optional(row.plan,day)&&optional(row.due,day),"事项日期无效。");
    verify(reference("projects",row.project)&&reference("milestones",row.milestone),"事项引用的项目或里程碑不存在。");
    verify(["未完成","等待","已完成"].includes(row.status)&&!row.goal,"事项状态或关系无效。");
  }
  for(const row of state.habits){
    verify(present(row.title)&&["每日","每周"].includes(row.cycle)&&optional(row.start,day)&&optional(row.end,day)&&(!row.end||!row.start||row.end>=row.start),"坚持事项的名称、频率或日期无效。");
    const weekdays=row.weekdays??[row.day];
    verify(row.cycle==="每日"||Array.isArray(weekdays)&&weekdays.length>0&&weekdays.every(x=>Number.isInteger(x)&&x>=0&&x<=6),"每周重复至少选择一天。");
    verify(Array.isArray(row.done)&&row.done.every(day)&&new Set(row.done).size===row.done.length,"打卡日期无效或重复。");
  }
  for(const row of state.goals){
    verify(present(row.title)&&present(row.criteria)&&reference("areas",row.area)&&optional(row.due,day),"目标名称、标准、领域或截止日无效。");
    verify(["未开始","进行中","已达成","暂停"].includes(row.status),"目标状态无效。");
    const seen=new Set([row.id]);
    for(let parent=row.parent;parent;){
      const next=state.goals.find(item=>item.id===parent);
      verify(next&&!seen.has(parent),"目标上级不存在或形成循环。");
      seen.add(parent); parent=next.parent;
    }
  }
  for(const row of state.projects){
    verify(present(row.title)&&present(row.description)&&["未开始","进行中","阻塞","暂停","完成"].includes(row.status)&&!row.area&&!row.goal,"项目名称、交付结果、状态或关系无效。");
  }
  for(const row of state.milestones){
    verify(present(row.title)&&present(row.criteria)&&day(row.due)&&has("projects",row.project),"里程碑须填写项目、交付节点、通过条件和截止日。");
    verify(["待推进","待验收","已验收"].includes(row.status)&&(row.status!=="已验收"||present(row.evidence)),"里程碑验收需要交付证据。");
  }
  for(const row of state.snapshots){
    verify(has("areas",row.area)&&day(row.date),"领域记录的归属或日期无效。");
    if(row.area==="finance") {
      const values=["fund","bank","expenses"].map(key=>row.values?.[key]);
      verify(values.some(x=>x!=null)&&values.every(x=>x==null||typeof x==="number"&&Number.isFinite(x)&&x>=0&&Math.abs(x*100-Math.round(x*100))<0.00001),"财务快照至少需要一项非负金额，精确到分。");
    } else verify(present(row.note),"请填写领域观察。");
  }
  for(const row of state.inbox)verify(present(row.text)&&day(row.date),"便签内容或日期无效。");
  for(const row of state.records){
    verify(present(row.title)&&day(row.date)&&optional(row.url,url)&&reference("projects",row.project)&&(!row.sourceInbox||!row.project)&&reference("tasks",row.taskId),"记录的标题、日期、链接或关系无效。");
    verify(["会议","决策","灵感","困惑与观察"].includes(row.type)&&(present(row.content)||Boolean(row.url))&&(row.type!=="灵感"||present(row.content)),"记录类型或正文无效。");
    if(row.type==="决策")verify(day(row.review)&&present(row.prediction)&&present(row.basis),"决策须填写预期、依据及验证日。");
  }
  const unique=(list,field,message)=>{
    const out=new Set();
    for(const row of list){const value=field(row);if(!value)continue;verify(!out.has(value),message);out.add(value);}
  };
  for(const row of state.categories)verify(present(row.title)&&row.title.trim().length<=30,"分类名称须为 1 至 30 个字符。");
  unique(state.categories,row=>row.title.trim().toLowerCase(),"分类名称已存在。");
  for(const row of state.articles){
    verify(present(row.title)&&optional(row.url,url)&&reference("categories",row.category)&&(present(row.content)||Boolean(row.url)||row.attachments?.length),"WIKI 文档至少需要正文、有效链接或附件。");
  }
  unique(state.articles,row=>row.url?canonical(row.url):"","WIKI 已有这篇原文。");
  for(const row of state.sources)verify(present(row.title)&&url(row.url)&&optional(row.feed,url)&&(!row.active||row.feed)&&["每日","每周"].includes(row.cadence)&&reference("categories",row.category),"信息源配置无效。");
  for(const row of state.discoveries)verify(present(row.title)&&url(row.url)&&has("sources",row.source)&&optional(row.date,day),"订阅发现条目无效。");
  unique(state.discoveries,row=>canonical(row.url),"订阅已存在相同原文。");
  for(const row of state.reviews)verify(present(row.result),"复盘须填写实际结果。");
}
function attachmentMap(state){
  const result=new Map();
  for(const key of ["projects","articles"])for(const row of state[key]){
    if(!Array.isArray(row.attachments))throw fail("附件清单无效。");
    for(const file of row.attachments){
      if(!file||!validId(file.id)||result.has(file.id)||!present(file.name)||file.name.length>250||
        !Number.isSafeInteger(file.size)||file.size<0)throw fail("附件属性无效或重复。");
      result.set(file.id,file);
    }
  }
  return result;
}
export function emptyState(){
  const captions={career:"保存职业当前状态与历史记录。",finance:"记录当前资金和支出情况。",health:"记录健康当前状态与历史观察。",family:"记录家庭当前状态与安排。"};
  return {...Object.fromEntries(keys.map(key=>[key,[]])),
    areas:["职业","财务","健康","家庭"].map((title,i)=>{
      const id=["career","finance","health","family"][i];return {id,title,baseline:captions[id]};
    })};
}
const nullIfMissing=error=>{if(error.code==="ENOENT")return null;throw error;};
export async function createStore(root,initial=emptyState()){
  const originals=join(root,"_附件原件");
  const staged=join(root,".待提交附件");
  await Promise.all([mkdir(originals,{recursive:true}),mkdir(staged,{recursive:true}),
    ...keys.map(key=>mkdir(join(root,collections[key][0]),{recursive:true}))]);
  function path(relative){
    if(relative!==catalogName&&relative!==journalName&&!keys.some(key=>{
      const dir=collections[key][0]+"/";return relative.startsWith(dir)&&relative.endsWith(".md")&&validId(relative.slice(dir.length,-3));
    }))throw fail("数据路径无效。",500);
    return join(root,relative);
  }
  const read=relative=>readFile(path(relative),"utf8").catch(nullIfMissing);
// 同目录临时文件写入并同步后替换目标，读者可以看见完整的单份文件。
  async function atomic(relative,value){
    const target=path(relative),temporary=target+"."+randomUUID()+".tmp";
    try{
      const handle=await open(temporary,"wx");
      try{await handle.writeFile(value,"utf8");await handle.sync();}finally{await handle.close();}
      await rename(temporary,target);
    }finally{await rm(temporary,{force:true});}
  }
  const remove=async relative=>rm(path(relative),{force:true});
// 重放顺序与正常提交相同：移动暂存附件、写记录、写索引、清理移除的附件，再删除恢复记录。
  const journal=async ()=>{
    const pending=await read(journalName);
    if(!pending)return;
    const {write,deleted,index,removedFiles,uploads=[]}=parseMarkdown(pending);
    for(const id of uploads){
      if(!validId(id))throw fail("事务中的附件编号无效。",500);
      const source=join(staged,id),target=join(originals,id);
      if(await stat(source).catch(nullIfMissing))await rename(source,target);
      else if(!await stat(target).catch(nullIfMissing))throw fail("待提交的附件原件不存在。",500);
    }
    for(const [relative,value] of write)await atomic(relative,value);
    for(const relative of deleted)await remove(relative);
    await atomic(catalogName,index);
    for(const id of removedFiles)if(validId(id))await rm(join(originals,id),{force:true});
    await remove(journalName);
  };
// 读取索引前先完成待恢复的写入，再按索引顺序读取各对象。
  async function load(){
    await journal();
    const stored=await read(catalogName);
    if(!stored)return {revision:0,data:null};
    const {revision,order}=parseMarkdown(stored);
    const data={};
    for(const key of keys){
      data[key]=await Promise.all(order[key].map(async id=>{
        const note=await read(filePath(key,id));
        if(!note)throw fail("缺少 Markdown 记录 "+id+"。",500);
        const row=parseMarkdown(note);
        if(row.id!==id)throw fail("Markdown 记录编号与索引不一致。",500);
        return row;
      }));
    }
    return {revision,data};
  }
  async function commit(current,next){
    validate(next);
    const nextFiles=attachmentMap(next),oldFiles=current.data?attachmentMap(current.data):new Map();
    const pending=[];
    for(const [id,file] of nextFiles){
      if(oldFiles.has(id)){
        if(oldFiles.get(id).size!==file.size)throw fail("已有附件的原件大小不可修改。");
        continue;
      }
      let where=join(staged,id);
      let item=await stat(where).catch(nullIfMissing);
      if(!item){where=join(originals,id);item=await stat(where).catch(nullIfMissing);}
      if(!item||item.size!==file.size)throw fail("附件原件未上传成功，请重新选择文件。");
      if(where!==join(originals,id))pending.push(id);
    }
// 对比新旧状态以生成最少量的记录文件写入，并保留创建时间。
    const write=[],deleted=[],order={}; const now=new Date().toISOString();
    for(const key of keys){
      const old=new Map((current.data?.[key]||[]).map(row=>[row.id,row]));
      order[key]=next[key].map(row=>row.id);
      for(const row of next[key]){
        const previous=old.get(row.id);
        const businessFields=({createdAt,updatedAt,...fields})=>fields;
        const changed=!previous||JSON.stringify(businessFields(previous))!==JSON.stringify(businessFields(row));
        row.createdAt=previous?.createdAt||now;
        row.updatedAt=changed?now:previous?.updatedAt||row.createdAt;
        if(changed||!previous?.createdAt||!previous?.updatedAt)write.push([filePath(key,row.id),recordMarkdown(key,row)]);
        old.delete(row.id);
      }
      for(const id of old.keys())deleted.push(filePath(key,id));
    }
    const previousOrder=current.data&&keys.every(key=>current.data[key].map(row=>row.id).join()===order[key].join());
    if(!write.length&&!deleted.length&&previousOrder)return current;

    const revision=current.revision+1;
    const listed=keys.map(key=>"\n## "+collections[key][1]+"\n\n"+(order[key].map(id=>"- ["+id+"]("+filePath(key,id)+")").join("\n")||"暂无记录。")).join("\n");
    const index=markdown({version:1,revision,order},"人生管理OS数据索引",listed);
// 计划先写入恢复记录。进程中断后，下次读取还可以继续重放。
    await atomic(journalName,markdown({write,deleted,index,uploads:pending,removedFiles:[...oldFiles.keys()].filter(id=>!nextFiles.has(id))},"待恢复事务"));
    await journal();
    return {revision,data:next};
  }
// 当前进程内串行处理读取、写入和清理。一个数据目录应交由一个服务实例维护。
  let queue=Promise.resolve();
  function serialize(task){
    const result=queue.then(task);
    queue=result.catch(()=>{});
    return result;
  }
  const store={
    get:()=>serialize(load),
    update:(base,next)=>serialize(async()=>{
      const current=await load();
// 修订号覆盖全库。来自旧页面的写入以 409 返回，保留已经提交的更改。
      if(base!==current.revision)throw fail("数据已被另一个页面更新，请重新打开表单再提交。",409);
      return commit(current,next);
    }),
    mutate:transform=>serialize(async()=>{
      const current=await load();
      const next=structuredClone(current.data);
      await transform(next);
      return commit(current,next);
    }),
    upload:(id,bytes)=>serialize(async()=>{
      if(!validId(id))throw fail("附件编号无效。");
      if(await stat(join(originals,id)).catch(nullIfMissing))throw fail("附件编号已存在。",409);
      await writeFile(join(staged,id),bytes,{flag:"wx"});
    }),
// 只清理还在暂存区的文件。正式原件的删除由对象写入后的事务清理。
    discard:id=>serialize(async()=>{
      if(!validId(id))throw fail("附件编号无效。");
      await rm(join(staged,id),{force:true});
    }),
    attachment:id=>serialize(async()=>{
      if(!validId(id))throw fail("附件不存在。",404);
      const {data}=await load();
      const metadata=attachmentMap(data).get(id);
      if(!metadata)throw fail("附件不存在。",404);
      const resolved=join(originals,id);
      if(!await stat(resolved).catch(nullIfMissing))throw fail("附件原件不存在。",404);
      return {metadata,path:resolved};
    }),
    removeExpiredUploads:()=>serialize(async()=>{
      for(const id of await readdir(staged)){
        const file=join(staged,id);
        if(validId(id)&&(await stat(file)).mtimeMs<Date.now()-86400000)await rm(file,{force:true});
      }
    })
  };
  const current=await load();
  if(!current.data)await commit(current,initial);
  return store;
}

