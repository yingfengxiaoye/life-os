
"use strict";

let BASE = new Intl.DateTimeFormat("sv-SE",{timeZone:"Asia/Shanghai",year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date());
const monthDays = day => {
  const first=day.slice(0,7)+"-01", next=date(first);
  next.setUTCMonth(next.getUTCMonth()+1);
  const start=monday(first), weeks=Math.ceil((date(iso(next))-date(start))/604800000);
  return Array.from({length:weeks*7},(_,i)=>shift(start,i));
};
const dayLabels=["一","二","三","四","五","六","日"];
let previewState = "";
const navItems = [
  ["today","今天","⌂"], ["inbox","便签","▱"], ["plan","规划与日历","▦"],
  ["areas","领域","◈"], ["projects","项目","▥"], ["knowledge","知识","▤"], ["records","记录","≡"]
];

const $ = (selector,root=document) => root.querySelector(selector);
const all = (selector,root=document) => [...root.querySelectorAll(selector)];
const esc = value => String(value ?? "").replace(/[&<>"']/g, ch => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[ch]));
const date = iso => new Date(iso+"T12:00:00Z");
const iso = d => d.toISOString().slice(0,10);
const shift = (day,n) => { const d=date(day); d.setUTCDate(d.getUTCDate()+n); return iso(d); };
const dayNames = ["日","一","二","三","四","五","六"];
const shortDate = day => day ? Number(day.slice(5,7))+"月"+Number(day.slice(8))+"日" : "未排期";
const fullDate = day => day.slice(0,4)+"年"+shortDate(day);
const monday = day => shift(day, -(date(day).getUTCDay()+6)%7);
const normalize = s => String(s || "").trim();
const num = value => new Intl.NumberFormat("zh-CN",{maximumFractionDigits:2}).format(value);
const safeUrl = input => {
  let url;
  try { url=new URL(input); } catch { throw Error("链接格式有误，请填写完整的域名和地址。"); }
  if (!["https:","http:"].includes(url.protocol)) throw Error("请输入以 http:// 或 https:// 开头的链接。");
  if(url.username||url.password)throw Error("链接不能包含账号或密码。");
  url.hash="";
  return url.href;
};
const clone = source => JSON.parse(JSON.stringify(source));

// db 表示页面当前编辑状态，committed 是最后一次读到或成功写入的快照。state 保存界面选项。
let db=null, committed=null, revision=0, saving=false, submitting=false;
const state={screen:"today",calendar:"月",cursor:BASE,selected:BASE,homeMonth:BASE,homeDay:BASE,
            planMode:"日历",goalView:"月",goalCursor:BASE,
            area:"finance",project:"job",knowledge:"知识世界",folder:"all",query:"",sourceFilter:"",record:"会议",compareA:"f-baseline",compareB:"f-sample"};
if (navItems.some(i=>i[0]===location.hash.slice(1))) state.screen=location.hash.slice(1);
const model = {
  area: id=>db.areas.find(x=>x.id===id), task:id=>db.tasks.find(x=>x.id===id),
  record:id=>db.records.find(x=>x.id===id), project:id=>db.projects.find(x=>x.id===id),
  milestone:id=>db.milestones.find(x=>x.id===id), goal:id=>db.goals.find(x=>x.id===id)
};
const uid = prefix => prefix+"-"+(globalThis.crypto?.randomUUID?.() ?? Date.now().toString(36)+Math.random().toString(36).slice(2));
const button = (label,action,id="",style="") => `<button type="button" class="btn ${style}" data-action="${esc(action)}"${id ? ' data-id="'+esc(id)+'"' : ""}>${esc(label)}</button>`;
const badge = (label,tone="") => `<span class="pill ${tone}">${esc(label)}</span>`;
const goalStates=["未开始","进行中","已达成","暂停"];
const status = label => badge(label,{"已完成":"green","已验收":"green","进行中":"green","等待中":"orange","阻塞":"red","已逾期":"red","已达成":"green","仅链接":"blue","逾期":"red"}[label] || "");
const demoBadge = () => "";
const empty = (message,cta="") => `<div class="empty"><p>${esc(message)}</p>${cta?'<div class="section-gap">'+cta+'</div>':""}</div>`;
const panel = (title,detail,body,action="",cls="") => `<section class="panel ${cls}"><div class="panel-top"><div><h2>${esc(title)}</h2>${detail?'<p class="subtext">'+esc(detail)+'</p>':""}</div>${action}</div><div class="panel-body">${body}</div></section>`;
const tabs = (values,selected,action,label) => `<div class="tabs" aria-label="${esc(label)}">${values.map(v=>`<button type="button" class="tab" aria-pressed="${selected===v}" data-action="${action}" data-id="${esc(v)}">${esc(v)}</button>`).join("")}</div>`;
const statusForTask = item => item.status==="已完成" ? "已完成" : item.due && item.due<BASE ? "已逾期" : item.status==="等待"?"等待中":item.status;
const milestoneState = item => item.status==="已验收" ? "已验收" : item.due&&item.due<BASE ? "已逾期" : item.status;
const nav = $("#nav"), view=$("#view"), dialog=$("#modal");
const contexts = {
  today:"",
  inbox:"",
  plan:"按日期查看事项，按周期管理目标",
  areas:"查看领域目标、当前状态和历史对比",
  projects:"查看状态、里程碑和下一步",
  knowledge:"浏览信息源的更新，沉淀值得保留的内容",
  records:"保存会议、决策、灵感与观察"
};
let toastTimer;
function announce(message){
  const box=$("#toast"); box.textContent=message; box.hidden=false;
  clearTimeout(toastTimer); toastTimer=setTimeout(()=>box.hidden=true,3200);
}

// 请求路径和页面同源。部署时将静态页面与 /api 放在同一个域名下即可复用此入口。
async function api(path, options={}){
  const response=await fetch(path,{...options,cache:"no-store"});
  if(!response.ok){
    const result=await response.json().catch(()=>null);
    throw Object.assign(Error(result?.error||"连接本地服务失败，请重试。"),{status:response.status});
  }
  return response;
}
function acceptState(result){
  const prior=BASE;
  BASE=result.today||BASE;
  for(const key of ["cursor","selected","homeDay","homeMonth","goalCursor"])
    if(state[key]===prior)state[key]=BASE;
  revision=result.revision;
  db=result.data;
  committed=clone(db);
}
// 提交失败后恢复最后一次已确认的状态。按 ID 保留已有对象引用，便于弹窗继续处理。
function restoreData(){
  const next=clone(committed);
  for(const key of Object.keys(next)){
    const refs=new Map(db[key].map(row=>[row.id,row]));
    next[key]=next[key].map(row=>{
      const current=refs.get(row.id);
      if(!current)return row;
      for(const field of Object.keys(current))if(!Object.hasOwn(row,field))delete current[field];
      return Object.assign(current,row);
    });
  }
  db=next;
}
// 写入携带全库 revision。冲突后页面恢复原快照，用户刷新数据后可重新提交。
async function persistData(){
  if(saving)throw Error("正在保存，请稍后重试。");
  saving=true;
  try{
    const response=await api("/api/state",{method:"PUT",headers:{"Content-Type":"application/json"},body:JSON.stringify({revision,data:db})});
    revision=(await response.json()).revision;
    committed=clone(db);
  }catch(error){
    restoreData();
    if(error.status===409)throw Error("另一处已更新数据，请刷新页面后重新提交。");
    throw error;
  }finally{saving=false;}
}
async function save(message){
  try{await persistData();}
  catch(error){render();throw error;}
  render();
  if(message)announce(message);
}
// 刷新用于感知另一台设备的写入。正在提交或编辑弹窗打开时暂缓接收新快照。
async function refresh(force=false){
  if(saving||submitting||scanning||dialog.open)return;
  const base=revision;
  if(force){previewState="loading";render();}
  try{
    const result=await (await api("/api/state")).json();
    if(saving||submitting||scanning||dialog.open||revision!==base)return;
    if(!db||force||result.revision!==revision||result.today!==BASE){acceptState(result);previewState="";render();}
  }catch(error){if(force){previewState="error";render();}else if(!db){announce(error.message);}}
}
function go(screen) {
  if (!Object.hasOwn(contexts,screen)) return;
  if (state.screen!==screen){state.screen=screen; history.replaceState(null,"","#"+screen);window.scrollTo({top:0});}
  render();
}
const iconButton=(glyph,label,action,id="")=>`<button type="button" class="icon-btn" aria-label="${esc(label)}" title="${esc(label)}" data-action="${esc(action)}" data-id="${esc(id)}">${esc(glyph)}</button>`;
const columns=(...items)=>'<div class="fields-2">'+items.join("")+'</div>';
const formGroup=(title,body)=>'<section class="form-group"><h3>'+esc(title)+'</h3><div class="form-stack">'+body+'</div></section>';
const extraFields=(body,title="更多设置")=>'<details class="form-extra"><summary>'+esc(title)+'</summary><div class="form-stack">'+body+'</div></details>';
// 弹窗共用字段校验和防重复提交。提交失败保留弹窗和输入。
function modal(title,description,markup,handler,label="保存",options={}){
  if(dialog.open) dialog.close();
  dialog.className=[handler?"form-dialog":"view-dialog",options.wide?"wide-dialog":""].join(" ");
  if(description)dialog.setAttribute("aria-describedby","modal-description");else dialog.removeAttribute("aria-describedby");
  const heading=`<header class="modal-head"><div><h2 id="modal-title">${esc(title)}</h2>${description?'<p class="subtext" id="modal-description">'+esc(description)+'</p>':""}</div>${iconButton("×","关闭","close")}</header>`;
  const footer=`<footer class="modal-actions">${button("取消","close")}<button class="btn btn-primary" type="submit">${esc(label)}</button></footer>`;
  dialog.innerHTML=heading+(handler?`<form class="fields" novalidate><div class="modal-body form-stack">${markup}<p class="form-error error" role="alert" hidden></p></div>${footer}</form>`:`<div class="modal-body">${markup}</div>`);
  if(handler){
    const form=$("form",dialog), error=$(".form-error",form), submit=$("button[type=submit]",form);
    function clearField(input){
      input.removeAttribute("aria-invalid");
      const hint=input.closest("label")?.querySelector(".field-error");
      if(hint){hint.hidden=true;hint.textContent="";}
    }
    form.addEventListener("input",event=>{clearField(event.target);error.hidden=true;});
    form.addEventListener("submit",async event=>{
      event.preventDefault();
      if(submit.disabled)return;
      error.hidden=true;
      all("[aria-invalid=true]",form).forEach(clearField);
      const invalid=[...form.elements].find(input=>input.willValidate &&
        (!input.validity.valid || (input.required && input.type==="text" && !input.value.trim()) || (input.required && input.tagName==="TEXTAREA" && !input.value.trim())));
      if(invalid){
        if(invalid.closest("details"))invalid.closest("details").open=true;
        const label=$(".field-name",invalid.closest("label")||form)?.textContent;
        const message=invalid.validity.valueMissing || !invalid.value.trim()?"请填写"+(label||"此项")+"。":invalid.validationMessage;
        const hint=invalid.closest("label")?.querySelector(".field-error");
        if(hint){hint.textContent=message;hint.hidden=false;}
        else{error.textContent=message;error.hidden=false;}
        invalid.setAttribute("aria-invalid","true");invalid.focus();
        return;
      }
      submitting=true;submit.disabled=true;
      try{
        const result=await handler(new FormData(form),form);
        if(result!==false && dialog.open && dialog.contains(form)) dialog.close();
      }catch(cause){
        error.textContent=cause.message||"保存失败，请重试。";error.hidden=false;error.scrollIntoView({block:"nearest"});
      }finally{submitting=false;submit.disabled=false;}
    });
  }
  dialog.showModal();
  if(handler){
    const first=$(".modal-body input:not([type=file]):not([type=hidden]), .modal-body textarea, .modal-body select",dialog);
    if(first && matchMedia("(pointer:fine)").matches)first.focus({preventScroll:true});
  }
}
function labeled(label,name,control,required=false,help=""){
  const helpId="field-"+name+"-help", errorId="field-"+name+"-error", labelId="field-"+name+"-label";
  return `<label class="input-field"><span class="field-label"><span class="field-name" id="${esc(labelId)}">${esc(label)}</span>${required?'<span class="required-tag" aria-hidden="true">必填</span>':""}</span>${control([help?helpId:"",errorId].filter(Boolean).join(" "),labelId)}${help?'<span class="field-help" id="'+esc(helpId)+'">'+esc(help)+'</span>':""}<span class="field-error error" id="${esc(errorId)}" hidden></span></label>`;
}
const inp=(label,name,{value="",type="text",required=false,placeholder="",min="",help="",maxlength="",accept=""}={})=>labeled(label,name,(description,labelId)=>`<input name="${esc(name)}" type="${esc(type)}" ${type==="file"?'accept="'+esc(accept)+'" multiple':'value="'+esc(value)+'"'} ${min!==""?'min="'+esc(min)+'"':""} ${required?"required":""} ${maxlength?'maxlength="'+maxlength+'"':""} aria-labelledby="${esc(labelId)}" aria-describedby="${esc(description)}" placeholder="${esc(placeholder)}">`,required,help);
const areaField=(label,name,value="",required=false,{placeholder="",help="",rows=4}={})=>labeled(label,name,(description,labelId)=>`<textarea name="${esc(name)}" rows="${rows}" aria-labelledby="${esc(labelId)}" aria-describedby="${esc(description)}" placeholder="${esc(placeholder)}" ${required?"required":""}>${esc(value)}</textarea>`,required,help);
function sel(label,name,values,value="",blank=false,{required=false,help=""}={}){
  return labeled(label,name,(description,labelId)=>`<select name="${esc(name)}" aria-labelledby="${esc(labelId)}" aria-describedby="${esc(description)}" ${required?"required":""}>${blank?'<option value="">'+esc(typeof blank==="string"?blank:"请选择")+'</option>':""}${values.map(option=>{
    const [key,text]=Array.isArray(option)?option:[option,option];
    return `<option value="${esc(key)}"${key===value?" selected":""}>${esc(text)}</option>`;
  }).join("")}</select>`,required,help);
}
const g = (form,name) => normalize(form.get(name));
const field = (form,name,error) => g(form,name) || (()=>{throw Error(error);})();
const projectOptions=()=>db.projects.map(row=>[row.id,row.title]);
const areaOptions=()=>db.areas.map(row=>[row.id,row.title]);
// 首页和日历共用日期聚合。首页调用时排除周期目标，相同事项在同一天合并计划与截止信息。
function dayContext(day,includeGoals=true) {
  const result=[];
  for(const item of db.tasks){
    const planned=item.plan===day,due=item.due===day;
    if(planned||due){
      const label=planned&&due?"计划日和截止日":planned?"计划日":"截止日";
      result.push({type:"task",id:item.id,title:item.title,tone:planned?"":"deadline",label,done:item.status==="已完成"});
    }
  }
  for(const m of db.milestones.filter(item=>item.due===day)) result.push({type:"milestone",id:m.id,title:m.title,tone:"deadline",done:m.status==="已验收"});
  for(const r of db.records.filter(item=>item.review===day)) result.push({type:"record",id:r.id,title:r.title,tone:"review",done:!!r.result});
  for(const goal of includeGoals?db.goals:[]){
    const planned=goalPeriod(goal)==="日"&&goalCycle(goal)===day;
    const due=goal.due===day;
    if(planned||due)result.push({type:"goal",id:goal.id,title:goal.title,tone:due?"deadline":"",label:goalPeriod(goal)+"目标",done:goal.status==="已达成"});
  }
  for(const habit of habitsFor(day))result.push({type:"habit-edit",id:habit.id,title:habit.title,tone:"routine",done:habit.done?.includes(day)});
  return result;
}
function taskCheck(item){
  const checked=item.status==="已完成",label=(checked?"撤销完成 ":"完成 ")+item.title;
  return `<button class="check" type="button" aria-pressed="${checked}" aria-label="${esc(label)}" data-action="toggle-task" data-id="${esc(item.id)}">✓</button>`;
}
function taskRow(item){
  const checked=item.status==="已完成", source=model.project(item.project)?.title||"独立事项";
  return `<li class="task ${checked?"is-done":""}">${taskCheck(item)}<div><button type="button" class="task-title" data-action="task" data-id="${esc(item.id)}">${esc(item.title)}</button><p class="task-meta">${esc(source)}${item.plan?' / 计划 '+esc(shortDate(item.plan)):""}${item.due?' / 截止 '+esc(shortDate(item.due)):""}</p></div>${status(statusForTask(item))}</li>`;
}
function taskList(items,otherwise="暂无待办事项。",cta=""){
  return items.length ? '<ul class="task-list">'+items.map(taskRow).join("")+'</ul>' : empty(otherwise,cta);
}
function render(){
  const title=navItems.find(i=>i[0]===state.screen)[1];
  $("#page-title").textContent=title;
  $("#page-context").textContent=contexts[state.screen];
  $("#page-context").hidden=!contexts[state.screen];
  nav.innerHTML=navItems.map(([id,title,icon])=>`<button type="button" class="nav-btn" data-action="nav" data-id="${id}" aria-label="${title}" ${state.screen===id?'aria-current="page"':""}><span class="nav-symbol" aria-hidden="true">${icon}</span><span class="nav-full">${title}</span><span class="nav-mobile" aria-hidden="true">${id==="plan"?"规划":title}</span></button>`).join("");
  if(!db||previewState){
    view.innerHTML=previewState==="error"
      ?panel("数据加载失败","",'接通本地服务后可重试。',button("重试","retry-today","","btn-small"))
      :panel("正在加载","",'<div class="loading-preview" role="status" aria-busy="true"><span class="skeleton"></span><p>正在读取 Markdown 数据。</p></div>');
    return;
  }
  const content={today:renderToday,inbox:renderInbox,plan:renderPlan,areas:renderAreas,projects:renderProjects,knowledge:renderKnowledge,records:renderRecords};
  view.innerHTML=content[state.screen]();
}


function todayRows(items,day){
  const label="待办事项";
  if(!items.length)return empty(day===BASE?"今天还没有待办事项。":"这天没有待办事项。");
  const rows=items.map(item=>{
    const completed=item.status==="已完成", project=model.project(item.project);
    const context=[project?.title,item.due&&item.due!==day?"截止 "+shortDate(item.due):""].filter(Boolean).join(" · ");
    return '<li class="task '+(completed?'is-done':'')+'">'+taskCheck(item)+'<div><button type="button" class="task-title" data-action="today-task" data-id="'+esc(item.id)+'">'+esc(item.title)+'</button>'+(context?'<p class="task-meta">'+esc(context)+'</p>':'')+'</div>'+button("删除","delete-task",item.id,"btn-plain btn-small btn-danger delete-area")+'</li>';
  }).join("");
  return '<ul class="task-list today-list" aria-label="'+esc(label)+'">'+rows+'</ul>';
}
function dailyGroup(title,body,actions="",style=""){
  return '<section class="daily-group '+style+'"><div class="daily-group-head"><h3>'+esc(title)+'</h3>'+actions+'</div>'+body+'</section>';
}
function renderToday(){
  const day=state.homeDay, isToday=day===BASE;
  const items=db.tasks.filter(row=>row.plan===day||row.due===day);
  const open=items.filter(row=>row.status!=="已完成"), done=items.length-open.length;
  const description=fullDate(day)+" · 周"+dayNames[date(day).getUTCDay()];
  const upcoming=db.milestones.filter(row=>row.due>=BASE&&row.status!=="已验收").sort((a,b)=>a.due.localeCompare(b.due))[0];
  const composer='<form id="today-add" class="today-add"><input name="title" aria-label="'+(isToday?"新增今日事项":"新增"+shortDate(day)+"事项")+'" placeholder="写一件要做的事" maxlength="120" required><button class="btn btn-primary" type="submit">新增事项</button></form>';
  const busy='<div class="loading-preview" role="status" aria-busy="true"><span class="skeleton"></span><span class="skeleton short"></span><p>正在加载待办事项…</p></div>';
  const error='<div class="today-error" role="alert"><div><strong>待办事项加载失败</strong><p>重试后可查看和新增事项。</p></div>'+button("重试","retry-today","","btn-small")+'</div>';
  const taskSection=dailyGroup("待办事项",composer+todayRows([...open,...items.filter(row=>row.status==="已完成")],day),
    items.length?'<span class="subtext">'+done+' / '+items.length+' 已完成</span>':"");
  const habitSection=dailyGroup("坚持事项",habitRows(day),habitActions(),"daily-habits");
  const content=previewState==="loading"?busy:previewState==="error"?error:taskSection+habitSection;
  const events=dayContext(day,false).filter(row=>["milestone","record"].includes(row.type));
  const reminders=events.length?panel("日程提醒","",'<ul class="plain-list">'+events.map(event=>'<li class="cardline"><div>'+button(event.title,event.type,event.id,"btn-plain")+'</div>'+badge(event.tone==="review"?"决策验证日":"里程碑截止日",event.tone==="review"?"violet":"blue")+'</li>').join("")+'</ul>'):"";
  const isCurrentMonth=state.homeMonth.startsWith(BASE.slice(0,7));
  const aside=panel(isCurrentMonth?"本月日历":"月历","",miniCalendar()+(upcoming?'<div class="home-next"><strong>下一项交付</strong><div class="subtext">'+shortDate(upcoming.due)+'</div>'+button(upcoming.title,"milestone",upcoming.id,"btn-plain btn-small")+'</div>':""),isCurrentMonth?"":button("回本月","home-current","","btn-plain btn-small"),"day-aside");
  const controls='<div class="actions">'+(isToday?"":button("回到今天","home-current","","btn-small"))+button("查看日历","today-calendar","","btn-small")+'</div>';
  const title=isToday?"今日事项":shortDate(day)+"事项";
  return '<div class="today-layout"><div class="stack today-agenda" tabindex="-1" aria-label="'+esc(title)+'">'+panel(title,description,content,controls,"daily-agenda-panel")+
    '</div><div class="stack">'+aside+(!previewState?reminders:"")+'</div></div>';
}

function miniCalendar(){
  const month=state.homeMonth.slice(0,7);
  return '<div class="mini-month-head">'+iconButton("‹","上个月","home-step","-1")+
    '<strong>'+month.slice(0,4)+' 年 '+Number(month.slice(5))+' 月</strong>'+iconButton("›","下个月","home-step","1")+'</div>'+
    '<div class="mini-grid" aria-label="'+month+' 月历">'+dayLabels.map(day=>'<span class="mini-label">'+day+'</span>').join("")+
    monthDays(state.homeMonth).map(day=>{
      const items=dayContext(day,false),count=items.length;
      const routineOnly=count&&items.every(item=>item.tone==="routine");
      const cls=[day===BASE?"is-today":"",day===state.homeDay?"is-selected":"",day.startsWith(month)?"":"outside",count?"has-entry":"",routineOnly?"routine-only":""].filter(Boolean).join(" ");
      return `<button type="button" class="mini-date ${cls}" data-action="today-day" data-id="${day}" aria-label="查看 ${fullDate(day)}${count?"，"+count+" 项安排":""}" aria-pressed="${day===state.homeDay}" ${day===BASE?'aria-current="date"':""}>${Number(day.slice(8))}</button>`;
    }).join("")+'</div>';
}
function showTodayTask(item){
  const project=model.project(item.project);
  const body='<div class="stack"><p>'+esc(item.title)+'</p><div class="badges">'+status(statusForTask(item))+(item.due?badge("截止 "+shortDate(item.due)):"")+'</div>'+

    (project?button("查看项目","project-open",project.id,"btn-small"):'')+
    (item.evidence?'<p class="preview-text">'+esc(item.evidence)+'</p>':'')+
    '<div class="actions">'+button(item.status==="已完成"?"撤销完成":"完成","toggle-task",item.id,item.status==="已完成"?"":"btn-primary")+button("删除","delete-task",item.id,"btn-danger")+'</div></div>';
  modal("事项详情","",body);
}
function confirmDeleteTask(item){
  modal("删除事项","",'<p class="preview-text">'+esc(item.title)+'</p><p class="subtext">删除后，首页、日历以及所属项目会同步移除此事项。</p><div class="modal-actions">'+button("取消","close")+button("删除事项","confirm-delete",item.id,"btn-danger")+'</div>');
}
function renderInbox(){
  const cards=db.inbox.filter(row=>!row.target).map(row=>{
    const url=linkFromText(row.text), content=row.text.trim();
    return '<article class="list-card note-row"><div><h3><button class="task-title" type="button" data-action="inbox-item" data-id="'+esc(row.id)+'">'+esc(content.split("\n")[0].slice(0,64))+'</button></h3><p class="subtext">'+shortDate(row.date)+'</p>'+(content.length>64?'<p class="preview-text clamp">'+esc(content)+'</p>':'')+'</div><div class="actions">'+(url?button("存入 WIKI","inbox-knowledge",row.id,"btn-small"):button("整理","inbox-suggest",row.id,"btn-small"))+'</div></article>';
  }).join("");
  return panel("待整理内容","",cards||empty("暂无待整理内容。可记下想法或保存链接。"),button("新增内容","capture","","btn-primary"));
}
function detailDay(day){
  const parts=dayContext(day).filter(event=>event.type!=="habit-edit");
  const body=parts.map(p=>`<div class="detail-item ${p.tone}">${p.type==="goal"?badge(p.label,"type-goal"):""}<button type="button" class="task-title" data-action="${p.type}" data-id="${esc(p.id)}">${esc(p.title)}</button><p class="subtext">${p.type==="task"?esc(p.label):p.type==="milestone"?"里程碑截止日":p.tone==="review"?"决策验证日":p.tone==="deadline"?"目标截止日":"目标日期"}${p.done?(p.type==="goal"?" · 已达成":p.type==="milestone"?" · 已验收":p.type==="record"?" · 已验证":" · 已完成"):""}</p></div>`).join("");
  const actionable=parts.length?body:empty("这天没有临时安排。");
  return panel(fullDate(day)+" · 周"+dayNames[date(day).getUTCDay()],"",actionable);
}
function calendarCell(day,month){
  const related=dayContext(day);
  const marked=related.slice(0,3).map(event=>`<button class="cal-chip ${event.tone} ${event.type==="goal"?"type-goal":""} ${event.done?"is-finished":""}" type="button" data-action="${event.type}" data-id="${esc(event.id)}" title="${esc(event.title)}" ${event.type==="task" && !event.tone && !event.done?'draggable="true" data-drag="'+esc(event.id)+'"':""}>${event.type==="goal"?'<span>'+esc(event.label)+' · </span>':""}${esc(event.title)}</button>`).join("");
  return `<div class="cal-cell ${month && day.slice(0,7)!==month?"is-outside":""} ${state.selected===day?"is-selected":""}" data-drop="${day}"><button class="cal-day ${day===BASE?"is-today":""}" type="button" data-action="cal-day" data-id="${day}" aria-label="${fullDate(day)}" aria-pressed="${state.selected===day}">${Number(day.slice(8))}</button>${marked}${related.length>3?' <button type="button" class="cal-count" data-action="cal-overflow" data-id="'+day+'">还有 '+(related.length-3)+' 项</button>':""}</div>`;
}
function renderCalendar(){
  const month=state.cursor.slice(0,7), first=month+"-01", year=first.slice(0,4);
  const monthLabel=year+" 年 "+Number(month.slice(5))+" 月";
  const headings='<div class="cal-grid">'+dayLabels.map(x=>'<div class="cal-heading">周'+x+'</div>').join("");
  let canvas;
  let title=monthLabel;
  if(state.calendar==="年"){
    title=year+" 年";
    canvas='<div class="years-grid">'+Array.from({length:12},(_,i)=>{
      const key=year+"-"+String(i+1).padStart(2,"0");
      const count=db.milestones.filter(m=>m.due.startsWith(key)).length+db.goals.filter(g=>goalPeriod(g)==="月"&&goalCycle(g)===key).length;
      return `<button type="button" class="year-month" data-action="cal-month" data-id="${key}"><strong>${i+1} 月</strong><span class="subtext">${count?count+" 项交付或月目标":"暂无安排"}</span></button>`;
    }).join("")+'</div>';
  } else if(state.calendar==="周") {
    const firstDay=monday(state.selected);
    title=shortDate(firstDay)+"至"+shortDate(shift(firstDay,6));
    canvas=headings+Array.from({length:7},(_,i)=>calendarCell(shift(firstDay,i),null)).join("")+"</div>";
  } else if(state.calendar==="日"){
    title=fullDate(state.selected);
    canvas=detailDay(state.selected);
  } else {
    canvas=headings+monthDays(first).map(day=>calendarCell(day,month)).join("")+"</div>";
  }
  const reviewTitle=state.calendar==="年"?year:state.calendar==="周"?monday(state.selected):state.calendar==="日"?state.selected:month;
  const prior=db.reviews.find(r=>r.id===({年:"year",月:"month",周:"week",日:"day"}[state.calendar]+"-"+reviewTitle));
  const critical=db.tasks.filter(t=>!t.plan && t.status!=="已完成");
  const goals=db.goals.filter(g=>!goalCycle(g)&&g.status!=="已达成");
  const unplanned=[...critical.map(t=>[t.id,t.title,"task","未设计划日"]),...goals.map(g=>[g.id,g.title,"goal","待设目标周期"])];
  const agenda=state.calendar==="日"?"":detailDay(state.selected);
  return `<div class="layout layout-calendar"><div class="panel panel-pad"><div class="calendar-toolbar"><div class="toolbar">${button("上期","cal-step","-1","btn-small")}<h2 class="mono">${esc(title)}</h2>${button("下期","cal-step","1","btn-small")}${button("今天","cal-today","","btn-small")}</div>${tabs(["年","月","周","日"],state.calendar,"cal-view","日历周期")}</div>
  ${canvas}<div class="cal-legend">${badge("计划日","green")}${badge("截止日","blue")}${badge("决策验证日","violet")}${badge("坚持事项","type-habit")}${badge("周期目标","type-goal")}</div>
  <div class="actions section-gap">${button("新增事项","new-task",state.selected,"btn-primary btn-small")}${button(prior?"查看复盘":"本期复盘","review",reviewTitle,"btn-small")}</div></div>
  <div class="stack">${showPlanGoals()}${agenda}${showHabits(state.selected,true)}${panel("待安排","",unplanned.length?'<ul class="plain-list">'+unplanned.map(([id,title,kind,label])=>'<li class="cardline"><div>'+button(title,kind,id,"btn-plain btn-small")+'</div>'+badge(label,kind==="goal"?"type-goal":"")+'</li>').join("")+'</ul>':empty("暂无待安排的事项或目标。"))}</div></div>`;
}
const financeFields = [["fund","公积金"],["bank","银行日理财"],["expenses","月必要支出"]];
function renderComparison(){
  const history=db.snapshots.filter(s=>s.area==="finance").sort((a,b)=>a.date.localeCompare(b.date));
  if(!history.length)return empty("暂无财务记录。",button("新增快照","snapshot","finance","btn-small"));
  const a=history.find(v=>v.id===state.compareA) || history[0], b=history.find(v=>v.id===state.compareB)||history.at(-1);
  const variants=history.map(s=>[s.id,shortDate(s.date)+(s.demo?"（演示）":"")]);
  const renderValue=value=>value===null || value===undefined ? "未记录" : num(value)+" 元";
  const table=financeFields.map(([key,label])=>{
    const prev=a.values[key],next=b.values[key];
    const both=typeof prev==="number" && typeof next==="number";
    const diff=both?next-prev:0;
    return `<tr><td>${label}</td><td>${renderValue(prev)}</td><td>${renderValue(next)}</td><td class="${diff<0?"neg":diff>0?"pos":""}">${both?(diff>0?"+":"")+num(diff)+" 元":"暂无对比"}</td></tr>`;
  }).join("");

  const selectedField="bank";
  const scale=Math.max(1,...history.map(s=>s.values[selectedField]||0));
  const trend=history.filter(s=>typeof s.values[selectedField]==="number").map(s=>'<div class="trend-item"><span>'+shortDate(s.date)+'</span><span class="trend-track"><i style="width:'+100*s.values[selectedField]/scale+'%"></i></span><strong>'+renderValue(s.values[selectedField])+'</strong></div>').join("");

  const current=history.at(-1);
  const metrics=current?`<div class="metrics">${financeFields.slice(0,2).map(([key,label])=>`<div class="metric"><span>${label}</span><b>${renderValue(current.values[key])}</b></div>`).join("")}</div><p class="subtext section-gap">最近记录 ${fullDate(current.date)}</p>`:empty("暂无已确认的财务快照。");
  return metrics+'<div class="compare-form section-gap" id="compare">'+sel("起点","compareA",variants,a.id)+sel("对比日期","compareB",variants,b.id)+'</div>'
    +(a.demo||b.demo?'<p class="info notice">对比包含演示数据，实录金额见上方。</p>':"")
    +(trend?'<div class="section-gap"><h3>银行日理财趋势</h3>'+trend+'</div>':"")
    +'<div class="table-wrap"><table><thead><tr><th>科目</th><th>起点</th><th>对比</th><th>差额</th></tr></thead><tbody>'+table+'</tbody></table></div>';
}
function areaGoalStatus(goal){
  const current=goalStates.includes(goal.status)?goal.status:goalStates[0];
  const options=goalStates.map(value=>`<option value="${value}"${value===current?" selected":""}>${value}</option>`).join("");
  return `<select class="goal-status-picker" name="area-goal-status" data-id="${esc(goal.id)}" data-value="${current}" aria-label="${esc(goal.title+"的目标状态")}">${options}</select>`;
}
function renderAreas(){
  const current=model.area(state.area) || db.areas[0];
  const chooser='<div class="tabs section-gap" aria-label="选择领域">'+db.areas.map(a=>'<button type="button" class="tab" aria-pressed="'+(a.id===current.id)+'" data-action="area-select" data-id="'+esc(a.id)+'">'+esc(a.title)+'</button>').join("")+'</div>';
  const goals=db.goals.filter(g=>g.area===current.id);
  const rows=list=>list.map(g=>'<li><div class="cardline area-goal-row"><div>'+button(g.title,"goal",g.id,"btn-plain btn-small")+'<p class="subtext">'+esc(g.criteria)+'</p>'+(g.due?'<p class="task-meta">'+shortDate(g.due)+'</p>':'')+'</div>'+areaGoalStatus(g)+'</div></li>').join("");
  const section=(label,list)=>'<h3 class="section-gap">'+label+'</h3>'+(list.length?'<ul class="plain-list">'+rows(list)+'</ul>':'<p class="subtext section-gap">暂未设置。</p>');
  const hist=db.snapshots.filter(s=>s.area===current.id).sort((a,b)=>b.date.localeCompare(a.date));
  const baseline=current.id==="finance"?renderComparison():areaHistory(current,hist);
  return chooser+'<div class="layout section-gap"><div class="stack">'+panel(current.title+"目标","",section("终极目标",goals.filter(g=>g.level==="长期"))+section("短期目标",goals.filter(g=>g.level==="短期")),button("新增目标","new-goal",current.id,"btn-primary btn-small"))+
    '</div>'+
    panel("当前与历史","",baseline,button("新增记录","snapshot",current.id,"btn-small"))+'</div>';
}
function renderProjects(){
  const selected=model.project(state.project) || db.projects[0];
  if(!selected)return panel("项目","",empty("还没有项目。写下要交付的结果。"),button("新建项目","new-project","","btn-primary"));
  const choices='<div class="tabs" aria-label="选择项目">'+db.projects.map(p=>'<button class="tab" type="button" data-action="project-select" data-id="'+esc(p.id)+'" aria-pressed="'+(selected.id===p.id)+'">'+esc(p.title)+'</button>').join("")+'</div>';
  const tasks=db.tasks.filter(t=>t.project===selected.id), next=tasks.find(t=>t.status==="未完成");
  const marks=db.milestones.filter(m=>m.project===selected.id).sort((a,b)=>a.due.localeCompare(b.due));
  const summary='<div class="badges">'+status(selected.status)+button("变更状态","project-status",selected.id,"btn-small")+'</div>'+
    (selected.blocker?'<p class="info notice">'+esc(selected.blocker)+'</p>':'')+
    (selected.delivery?'<p class="preview-text">'+esc(selected.delivery)+'</p>':"")+
    (next?'<p class="section-gap"><strong>下一步</strong> '+button(next.title,"task",next.id,"btn-plain btn-small")+'</p>':'');
  const markUI=marks.map(m=>'<article class="milestone"><div class="cardline"><div>'+button(m.title,"milestone",m.id,"btn-plain btn-small")+'<p class="subtext">'+shortDate(m.due)+'截止</p></div>'+'<div class="actions milestone-actions">'+status(milestoneState(m))+button("删除","delete-milestone",m.id,"btn-danger btn-plain btn-small")+'</div></div><p class="subtext">'+esc(m.criteria)+'</p>'+(m.evidence?'<p class="preview-text">'+esc(m.evidence)+'</p>':'')+'</article>').join("");
  return '<div class="toolbar section-gap">'+choices+button("新建项目","new-project","","btn-small")+'</div><div class="layout section-gap"><div class="stack">'+
    panel(selected.title,selected.description,summary,
      '<div class="actions">'+button("编辑","project-edit",selected.id,"btn-small")+button("删除项目","project-delete",selected.id,"btn-danger btn-small")+'</div>')+
    panel("行动清单","",taskList(tasks,"这个项目还没有待办事项。"),button("新增事项","project-add-task",selected.id,"btn-primary btn-small"))+projectAttachments(selected)+
    '</div><div class="stack">'+panel("里程碑","",markUI||empty("尚未设置里程碑。"),button("新增里程碑","new-milestone",selected.id,"btn-small"))+thoughtRows(selected)+'</div></div>';
}

function projectAttachments(project){
  const files=project.attachments;
  return panel("附件",files.length?files.length+" 个文件":"",
    files.length?fileRows(files,true,true):empty("上传项目资料、参考文件或交付物。"),
    button("上传附件","project-add-files",project.id,"btn-small"),"project-files");
}
function addProjectFiles(project){
  const input=inp("选择文件","files",{type:"file",required:true,help:"可一次选择多个文件。原件保存在本地附件目录。"});
  modal("上传项目附件",project.title,input,async values=>{
    const files=values.getAll("files").filter(file=>file.name);
    if(!files.length)throw Error("请选择要上传的文件。");
    const entries=files.map(file=>({id:uid("file"),name:file.name,type:file.type,size:file.size}));
    await storeFiles(entries,files);
    const target=model.project(project.id);

    try{
      if(!target)throw Error("这个项目已删除。");
      target.attachments=[...entries,...target.attachments];
      await persistData();
    }catch(error){await removeStoredFiles(entries.map(entry=>entry.id));throw error;}
    render();announce("已上传 "+entries.length+" 个附件");
  },"上传附件");
}
function confirmRemoveProjectFile(id){
  const project=db.projects.find(row=>row.attachments.some(file=>file.id===id));
  const file=project?.attachments.find(row=>row.id===id);
  if(!file)return;
  modal("移除附件",project.title,'<p class="preview-text">'+esc(file.name)+'</p><p class="subtext">此文件将从项目的附件中移除。</p>',
    async ()=>{

      project.attachments=project.attachments.filter(row=>row.id!==id);
      await save("附件已移除");
    },"确认移除");
}
function confirmDeleteMilestone(item){
  modal("删除里程碑",model.project(item.project)?.title||"",
    '<p class="preview-text">'+esc(item.title)+'</p><p class="subtext">将删除这条项目节点和它的日历提醒。项目的行动清单会保留。</p>'+
    '<div class="modal-actions">'+button("取消","close")+button("确认删除里程碑","confirm-delete-milestone",item.id,"btn-danger")+'</div>');
}
async function deleteMilestone(id){
  if(!model.milestone(id))return;
  db.milestones=db.milestones.filter(row=>row.id!==id);
  for(const item of db.tasks)if(item.milestone===id)item.milestone="";
  await save("里程碑已删除");
  if(dialog.open)dialog.close();
}

function editThought(project){
  modal("记一条思考","",areaField("想法或卡点","thought","",true,{placeholder:"例如：先访谈两位目标用户，再决定演示流程。"}),async values=>{
    const entry={id:uid("thought"),date:BASE,text:field(values,"thought","写下你的想法。")};
    (project.thoughts || (project.thoughts=[])).unshift(entry);
    await save("项目思考已保存");
  },"保存思考");
}
function thoughtRows(project){
  const body=(project.thoughts||[]).map(row=>'<article class="list-card"><small>'+shortDate(row.date)+'</small><p class="preview-text">'+esc(row.text)+'</p></article>').join("");
  return panel("项目思考","",body||empty("随时记录设想、卡点或下一步。"),button("记思考","new-thought",project.id,"btn-small"),"project-thoughts");
}
function areaHistory(selected,hist){
  const options=hist.map(s=>[s.id,fullDate(s.date)]);
  const first=hist.find(s=>s.id===state.compareA) || hist.at(-1);
  const second=hist.find(s=>s.id===state.compareB) || hist[0];
  const body=hist.length?hist.map(s=>'<div class="detail-item"><strong>'+fullDate(s.date)+'</strong><p class="preview-text">'+esc(s.note)+'</p></div>').join(""):empty("还没有历史记录。");
  const compare=hist.length>1?'<div class="compare-form section-gap" id="compare">'+sel("起点","compareA",options,first.id)+sel("对比日期","compareB",options,second.id)+'</div><div class="layout layout-even"><div class="metric"><span>'+shortDate(first.date)+'</span><p class="preview-text">'+esc(first.note)+'</p></div><div class="metric"><span>'+shortDate(second.date)+'</span><p class="preview-text">'+esc(second.note)+'</p></div></div>':"";
  return '<p class="info">'+esc(hist[0]?.note||selected.baseline)+'</p>'+compare+body;
}

function habitWeekdays(item){
  return item.weekdays||([0,1,2,3,4,5,6].includes(item.day)?[item.day]:[]);
}
// 坚持事项根据周期和日期推导。已打卡的历史日期也可以查看和撤销。
function habitsFor(day){
  return db.habits.filter(item=>item.done?.includes(day)||(
    (!item.start||day>=item.start)&&(!item.end||day<=item.end)&&
    (item.cycle==="每日"||habitWeekdays(item).includes(date(day).getUTCDay()))
  ));
}
function habitSchedule(item){
  const days=habitWeekdays(item);
  const cycle=item.cycle==="每日"?"每天":"每周 "+[1,2,3,4,5,6,0].filter(day=>days.includes(day)).map(day=>"周"+dayNames[day]).join("、");
  const range=item.end?(item.start?fullDate(item.start)+"至"+fullDate(item.end):fullDate(item.end)+"结束"):item.start?fullDate(item.start)+"开始":"";
  return [cycle,range].filter(Boolean).join(" · ");
}
function activeViewDay(){
  return state.screen==="today"?state.homeDay:state.selected;
}
function habitRows(day){
  const rows=habitsFor(day).map(item=>{
    const done=item.done?.includes(day);
    return '<li class="habit-row"><div>'+badge("坚持事项","type-habit")+button(item.title,"habit-edit",item.id,"btn-plain btn-small")+
      '<p class="subtext">'+esc(habitSchedule(item))+'</p></div>'+
      button(done?"已打卡":"打卡","check-habit",item.id,(done?"habit-checked":"")+" btn-small")+'</li>';
  }).join("");
  return rows?'<ul class="habit-list">'+rows+'</ul>':'<p class="subtext group-empty">这天没有安排坚持事项。</p>';
}
function habitActions(){
  return '<div class="actions">'+(db.habits.length?button("管理","habit-manage","","btn-small btn-plain"):"")+button("新增坚持事项","new-habit","","btn-small")+'</div>';
}
function showHabits(day,showDate=false){
  return panel("坚持事项",showDate?fullDate(day):"",habitRows(day),habitActions(),"habit-panel");
}
function manageHabits(){
  const rows=db.habits.map(item=>'<li class="habit-row"><div>'+button(item.title,"habit-edit",item.id,"btn-plain btn-small")+
    '<p class="subtext">'+esc(habitSchedule(item))+'</p></div>'+button("编辑","habit-edit",item.id,"btn-small")+'</li>').join("");
  modal("管理坚持事项","编辑重复日和起止日期。",rows?'<ul class="habit-list">'+rows+'</ul>':empty("还没有坚持事项。"));
}
function editHabit(item){
  const day=activeViewDay(), current=item||{}, days=habitWeekdays(current);
  const picked=days.length?days:[date(day).getUTCDay()];
  const weekdays='<fieldset class="habit-weekdays" id="habit-weekdays"><legend>每周哪几天</legend><div class="weekday-picks">'+
    [1,2,3,4,5,6,0].map(n=>'<label><input type="checkbox" name="weekdays" value="'+n+'"'+(picked.includes(n)?" checked":"")+'><span>周'+dayNames[n]+'</span></label>').join("")+'</div></fieldset>';
  const timing=columns(inp("开始日期","start",{type:"date",value:current.start??day,required:true}),
    inp("结束日期","end",{type:"date",value:current.end||"",help:"留空就持续重复。"}));
  const markup=inp("要坚持的事","title",{value:current.title,required:true,placeholder:"例如：走路 30 分钟"})+
    formGroup("出现在哪些日期",sel("重复频率","cycle",["每日","每周"],current.cycle||"每日")+weekdays+timing);
  modal(item?"编辑坚持事项":"新增坚持事项","在所选日期自动显示，每天分别记录打卡。",markup,async values=>{
    const title=field(values,"title","请填写要坚持的事。"), start=g(values,"start"),end=g(values,"end"),cycle=g(values,"cycle");
    const selectedDays=values.getAll("weekdays").map(Number);
    if(cycle==="每周"&&!selectedDays.length)throw Error("请至少选一天。");
    if(end&&end<start)throw Error("结束日期须在开始日期当天或之后。");
    const next={title,cycle,weekdays:cycle==="每周"?selectedDays:[],start,end};
    if(item)Object.assign(item,next);
    else db.habits.push({id:uid("habit"),done:[],...next});
    await save(item?"坚持事项已更新":"坚持事项已添加");
  },item?"保存配置":"创建坚持事项");
  updateHabitFields($("form",dialog));
}
function updateHabitFields(form){
  const weekdays=$("#habit-weekdays",form);
  if(weekdays){weekdays.hidden=form.elements.cycle.value!=="每周";weekdays.disabled=weekdays.hidden;}
}
async function toggleHabit(id){
  const day=activeViewDay(), item=habitsFor(day).find(row=>row.id===id);
  if(!item)return;
  item.done??=[];
  if(item.done.includes(day)){item.done=item.done.filter(when=>when!==day);await save(shortDate(day)+"打卡已撤销");}
  else{item.done.push(day);await save(shortDate(day)+"已打卡");}
}

const goalPeriod=goal=>goal.period||(goal.level==="长期"?"年":"月");
const periodKey=(period,day)=>day?.slice(0,period==="年"?4:period==="月"?7:10)||"";
const goalCycle=goal=>goal.cycleKey??periodKey(goalPeriod(goal),goal.due);
const goalLabel=goal=>goal.title+(goalCycle(goal)?" · "+goalCycle(goal):"");
// 领域目标按上级 ID 寻找祖先。目标显示与事项和项目状态各自维护。
function goalAncestors(goal){
  const trail=[];
  for(let current=goal;current&&!trail.some(row=>row.id===current.id);current=model.goal(current.parent))trail.unshift(current);
  return trail;
}
function goalTrail(goal){
  return '<div class="goal-trail">'+goalAncestors(goal).map(row=>
    '<span><small>'+esc(goalPeriod(row))+'目标</small>'+button(row.title,"goal",row.id,"btn-plain btn-small")+'</span>'
  ).join('<i aria-hidden="true">›</i>')+'</div>';
}

const planModes=["日历","目标列表"];
function renderPlan(){
  return '<div class="plan-mode-bar">'+tabs(planModes,state.planMode,"plan-mode","规划与日历页面")+'</div>'+
    (state.planMode==="目标列表"?renderGoalList():renderCalendar());
}
function calendarGoalScope(){
  return state.calendar==="周"?"日":state.calendar;
}
function openGoalList(day,period){
  state.goalCursor=day;
  state.goalView=period;
  state.planMode="目标列表";
  go("plan");
}
function stepGoalList(step){
  const day=state.goalCursor,period=state.goalView;
  if(period==="日"){state.goalCursor=shift(day,step);render();return;}
  const marker=date(day.slice(0,7)+"-01");
  if(period==="年")marker.setUTCFullYear(marker.getUTCFullYear()+step);
  else marker.setUTCMonth(marker.getUTCMonth()+step);
  state.goalCursor=iso(marker);
  render();
}
function goalPeriodLabel(period,day){
  if(period==="年")return day.slice(0,4)+" 年";
  if(period==="日")return fullDate(day);
  return day.slice(0,4)+" 年 "+Number(day.slice(5,7))+" 月";
}
function renderGoalList(){
  const period=state.goalView,day=state.goalCursor;
  const headings=["月","年","日"].map(key=>'<button type="button" class="tab" aria-pressed="'+(period===key)+'" data-action="goal-list-period" data-id="'+key+'">'+key+'目标</button>').join("");
  const entries=goalsInPeriod(period,day);
  const content=entries.length?'<ul class="goal-rows goal-list-full">'+entries.map(goal=>goalRow(goal,{verbose:true})).join("")+'</ul>':
    empty("这个周期还没有"+period+"目标。");
  const unit=period==="年"?"年":period==="月"?"月":"天";
  const controls='<div class="goal-list-controls">'+iconButton("‹","上一"+unit,"goal-list-step","-1")+
    '<strong class="mono">'+goalPeriodLabel(period,day)+'</strong>'+iconButton("›","下一"+unit,"goal-list-step","1")+'</div>';
  return panel("目标列表","",'<div class="goal-list-toolbar">'+controls+button("新增"+period+"目标","new-list-goal","","btn-primary btn-small")+'</div>'+content,
    '<div class="tabs goal-period-tabs" aria-label="目标周期">'+headings+'</div>',"goal-list-panel");
}
function goalsInPeriod(period,day){
  const key=periodKey(period,day);
  return db.goals.filter(row=>goalPeriod(row)===period&&goalCycle(row)===key);
}
function goalTypeBadge(goal){
  return badge(goalPeriod(goal)+"目标","type-goal");
}
function goalRow(goal,{day="",verbose=false}={}){
  const parent=model.goal(goal.parent), cycle=goalCycle(goal), period=goalPeriod(goal);
  const cycleText=cycle?period==="年"?cycle+" 年":period==="月"?goalPeriodLabel("月",cycle+"-01"):fullDate(cycle):"待设目标周期";
  const labels=[day?(goal.due===day?"当天截止":cycleText):goal.due?"截止日 "+fullDate(goal.due):"",verbose&&parent?"承接「"+parent.title+"」":""].filter(Boolean);
  return '<li class="goal-summary"><div class="goal-summary-main">'+goalTypeBadge(goal)+button(goal.title,"goal",goal.id,"btn-plain btn-small")+
    (labels.length?'<p class="subtext">'+esc(labels.join(" · "))+'</p>':"")+
    (verbose&&goal.criteria?'<p class="subtext goal-criteria">'+esc(goal.criteria)+'</p>':"")+
    '</div>'+status(goal.status)+'</li>';
}
function showPlanGoals(){
  const period=calendarGoalScope(), scope=state.calendar;
  const day=period==="日"?state.selected:state.cursor;
  const entries=scope==="周"?db.goals.filter(row=>goalPeriod(row)==="日"&&goalCycle(row)>=monday(day)&&goalCycle(row)<=shift(monday(day),6)):goalsInPeriod(period,day);
  const title=scope==="周"?"本周的日目标":period+"目标";
  return panel(title,scope==="周"?"":goalPeriodLabel(period,day),entries.length?'<ul class="goal-rows">'+entries.map(goal=>goalRow(goal,{day:scope==="周"?day:""})).join("")+'</ul>':
    '<p class="subtext group-empty">这个周期还没有'+period+'目标。</p>',
    button("查看目标列表","calendar-goals","","btn-small btn-plain"),"calendar-goals-panel");
}
function showGoal(goal){
  const period=goalPeriod(goal),cycle=goalCycle(goal);
  const children=db.goals.filter(row=>row.parent===goal.id);
  const lines=children.map(row=>'<li class="cardline"><div>'+button(row.title,"goal",row.id,"btn-plain btn-small")+
    '<p class="subtext">'+esc(goalCycle(row)||"未设周期")+'</p></div>'+status(row.status)+'</li>').join("");
  const breakdown=period==="日"?"":button(period==="年"?"拆成月目标":"拆成日目标","goal-child",goal.id,period==="年"?"btn-small btn-primary":"btn-small");
  const content='<div class="stack">'+goalTrail(goal)+
    '<div class="detail-item"><h3>达成标准</h3><p class="preview-text">'+esc(goal.criteria||"尚未填写达成标准。")+'</p></div>'+
    (period!=="日"?'<div><h3>'+ (period==="年"?"下属月目标":"下属日目标")+'</h3>'+
    (lines?'<ul class="plain-list">'+lines+'</ul>':empty(period==="年"?"暂无下属月目标。":"暂无下属日目标。"))+'</div>':"")+
    '<div class="actions">'+breakdown+button("编辑目标","goal-edit",goal.id,"btn-small")+'</div></div>';
  modal(goal.title,[model.area(goal.area)?.title,cycle,cycle?period+"目标":"领域目标",goal.status,goal.due?"截止 "+shortDate(goal.due):""].filter(Boolean).join(" · "),content,null,"",{wide:true});
}
function dateForGoal(goal){
  const day=activeViewDay(),period=goalPeriod(goal),key=goalCycle(goal);
  if(!key||periodKey(period,day)===key)return day;
  return period==="日"?key:period==="月"?key+"-01":key+"-01-01";
}
function goalParentOptions(period,current){
  const desired={月:"年",日:"月"}[period];
  return db.goals.filter(row=>row.id!==current.id&&(
    (desired&&goalPeriod(row)===desired&&!goalAncestors(row).some(parent=>parent.id===current.id))||
    (period===goalPeriod(current)&&row.id===current.parent)
  )).map(row=>[row.id,goalLabel(row)]);
}
function updateGoalFields(form,current){
  const period=form.elements.period.value;
  for(const group of all("[data-goal-period]",form)){
    group.hidden=group.dataset.goalPeriod!==period;
    $("input",group).disabled=group.hidden;
  }
  const group=$("#goal-parent",form),selected=form.elements.parent?.value??current.parent;
  const options=goalParentOptions(period,current);
  group.hidden=period==="年"&&!options.length;
  const label=period==="日"?"承接月目标":period==="年"?"原承接目标":"承接年目标";
  group.innerHTML=sel(label,"parent",options,selected,"暂不关联");
  form.elements.parent.disabled=group.hidden;
}
function goalEditor(existing,area,preset={}){
  const item=existing||preset,period=goalPeriod(item),selectedDay=activeViewDay(),key=goalCycle(item);
  const defaults=preset.anchor||((existing||area)?"":selectedDay);
  const cycleInputs=[
    ["年","目标年份","year","number"],
    ["月","目标月份","month","month"],
    ["日","目标日期","day","date"]
  ].map(([scope,label,name,type])=>'<div data-goal-period="'+scope+'">'+
    inp(label,name,{type,value:scope===period&&key?key:periodKey(scope,defaults),placeholder:scope==="年"?"例如：2026":""})+'</div>').join("");
  const markup=formGroup("目标与验收",
    sel("所属领域","area",areaOptions(),item.area||area,"请选择领域",{required:!existing||!!item.area,help:"目标保存在所属领域中。"})+
    inp("想达成什么","title",{value:item.title,required:true,placeholder:"例如：12 月完成两版可投递简历"})+
    areaField("达成标准","criteria",item.criteria||"",true,{placeholder:"例如：两版简历都写清本人贡献和可核对的结果。"}))+
    formGroup("周期与承接关系",columns(sel("目标周期","period",["年","月","日"],period),'<div>'+cycleInputs+'</div>')+
      '<div id="goal-parent"></div>')+
    extraFields(inp("截止日","due",{type:"date",value:item.due,help:"用于在日历提醒，可与目标周期分别填写。"})+
      sel("领域目标类型","level",[["长期","终极目标"],["短期","短期目标"]],item.level||"短期",false,{help:"用于在领域页分组。"})+
      sel("目标状态","status",goalStates,item.status||"未开始"),"截止日、目标类型与状态")+
    (item.history?.length?extraFields(item.history.map(row=>'<p class="subtext">'+esc(row.date+" / "+row.title+" / "+row.criteria)+(row.due?" / "+shortDate(row.due):"")+'</p>').join(""),"历史版本"):"");
  modal(existing?"编辑目标":"新增"+period+"目标","写下要达成的结果、判断标准和所属周期。",markup,async form=>{
    const title=field(form,"title","请写清目标。"),criteria=field(form,"criteria","请填写达成标准。");
    const due=g(form,"due"),period=g(form,"period"),parent=g(form,"parent"),level=g(form,"level");
    const cycleKey=g(form,{年:"year",月:"month",日:"day"}[period])||periodKey(period,due);
    if(period==="年"&&cycleKey&&!/^[1-9]\d{3}$/.test(cycleKey))throw Error("请填写四位数的目标年份，例如 2026。");
    if(preset.anchor&&!cycleKey)throw Error("请为这个目标指定所属周期。");
    if(existing&&period!==goalPeriod(existing)&&db.goals.some(row=>row.parent===existing.id))
      throw Error("这个目标还有下属目标。请先调整下属目标的承接关系。");
    const history=item.history||[];
    if(existing&&(title!==item.title||criteria!==item.criteria||due!==item.due||period!==goalPeriod(item)||cycleKey!==goalCycle(item)||level!==item.level||parent!==(item.parent||"")))
      history.unshift({date:BASE,title:item.title,criteria:item.criteria,due:item.due,period:goalPeriod(item),cycleKey:goalCycle(item),parent:item.parent||""});
    const result={id:item.id||uid("g"),area:g(form,"area"),level,period,cycleKey,parent,title,criteria,due,status:g(form,"status"),history};
    if(existing)Object.assign(existing,result);else db.goals.push(result);
    if(result.area)state.area=result.area;
    if(state.screen==="plan"&&state.planMode==="目标列表"&&cycleKey){
      state.goalView=period;
      if(periodKey(period,state.goalCursor)!==cycleKey)state.goalCursor=period==="年"?cycleKey+"-01-01":period==="月"?cycleKey+"-01":cycleKey;
    }
    await save(existing?"目标已更新":"目标已保存");
  },"保存目标");
  const form=$("form",dialog);
  updateGoalFields(form,item);
  form.elements.period.addEventListener("change",()=>updateGoalFields(form,item));
}
function renderRecords(){
  const entries=db.records.filter(r=>r.type===state.record).sort((a,b)=>b.date.localeCompare(a.date));
  const tiles=entries.map(r=>`<article class="list-card"><div class="cardline"><div><h3><button class="task-title" type="button" data-action="record" data-id="${esc(r.id)}">${esc(r.title)}</button></h3><p class="subtext">${shortDate(r.date)}${r.project?' / '+esc(model.project(r.project)?.title||""):""}</p></div><div class="badges">${demoBadge(r)}${badge(r.type,r.type==="决策"?"violet":"blue")}</div></div>
  ${r.content?'<p class="preview-text clamp">'+esc(r.content)+'</p>':""}
  <div class="actions section-gap">${button("查看记录","record",r.id,"btn-small")}${r.type==="会议" && r.action ? button(r.taskId?"查看原事项":"转为事项",r.taskId?"task":"record-task",r.taskId||r.id,"btn-small"):""}${r.type==="决策" && !r.result ? button("回填结果","decision",r.id,"btn-small"):""}</div></article>`).join("");
  return panel("记录库","",tabs(["会议","决策","灵感","困惑与观察"],state.record,"record-tab","记录类型")+
    (tiles||empty("还没有"+state.record+"记录。",button("新建"+state.record,"new-record",state.record,"btn-small"))),
    button("新建"+state.record,"new-record",state.record,"btn-primary btn-small"));
}


// 首页、日历和项目引用同一个事项对象。改计划日不改变截止日。
function taskEditor(item,plan="",project="",context={}){
  const current=item || {};
  const linked=model.project(current.project || project);
  const fields=inp("事项名称","title",{value:current.title||context.title||"",required:true,placeholder:"例如：整理两版简历的项目证据"})+
    columns(inp("计划日","plan",{type:"date",value:current.plan||plan,help:"打算哪天做"}),inp("截止日","due",{type:"date",value:current.due||"",help:"最晚哪天交付，可留空"}))+
    extraFields(columns(sel("所属项目","project",projectOptions(),current.project||project,"不关联项目"),sel("事项状态","status",["未完成",["等待","等待中"],"已完成"],current.status||"未完成"))+
      areaField("结果或证据","evidence",current.evidence||"",false,{placeholder:"记录实际结果，或贴上交付物链接。"}),"项目、状态与结果")+
    (current.sourceRecord?'<p class="info">来自记录 '+esc(model.record(current.sourceRecord)?.title||"")+'</p>':"");
  modal(item?"事项详情":"新增事项",linked?.title||"填写事项名称，可设置计划日和截止日。",fields,async form=>{
    const ids=g(form,"project"), title=field(form,"title","请描述下一步动作。");
    const updated={id:current.id||uid("t"),title,project:ids,plan:g(form,"plan"),due:g(form,"due"),
      status:g(form,"status"),completed:g(form,"status")==="已完成"?(current.completed||new Date().toISOString()):"",evidence:g(form,"evidence"),
      milestone:ids===current.project ? current.milestone||"" : "",...context.links};
    if(item)Object.assign(item,updated);else db.tasks.push(updated);
    if(context.commit) context.commit(updated);
    await save(item?"事项已更新":"事项已创建");
  },item?"保存事项":"创建事项");
}

function snapshotEditor(area){
  const finances=area==="finance";
  const items=finances ? financeFields.map(([id,label])=>labeled(label+"（元）",id,description=>
    `<input name="${id}" type="number" step="0.01" min="0" placeholder="留空表示未记录" aria-describedby="${description}">`)).join("") :
    areaField("本次观察","note","",true,{placeholder:"记录一个可回头对比的事实、数字或变化。"});
  modal(finances?"新增财务快照":"新增领域记录",finances?"填本次实际金额，保存后可选日期对比。":model.area(area)?.title||"",inp("记录日期","date",{type:"date",value:BASE,required:true})+items,async form=>{
    const when=field(form,"date","请选择记录日期。");
    const result={id:uid("snap"),area,date:when,demo:false};
    if(finances){
      result.values=Object.fromEntries(financeFields.map(([key])=>[key,g(form,key)===""?null:Number(g(form,key))]));
      if(!Object.values(result.values).some(v=>typeof v==="number"))throw Error("至少填写一个科目的实际金额。");
      state.compareB=result.id;
    } else result.note=field(form,"note","请填写这次的记录。");
    db.snapshots.push(result); await save("记录已保存");
  },"保存记录");
}
const projectStates=["未开始","进行中","阻塞","暂停","完成"];
function projectEditor(existing){
  const item=existing||{};
  const markup=formGroup("项目要交付什么",inp("项目名称","title",{value:item.title,required:true,placeholder:"例如：个人产品 DEMO"})+
    areaField("交付结果","description",item.description||"",true,{placeholder:"例如：做出从用户输入到结果输出的一条可演示流程。"}))+
    extraFields(inp("卡点或下一步","blocker",{value:item.blocker,placeholder:"例如：先确认两组演示用的样例数据"})+
      areaField("交付证据","delivery",item.delivery||"",false,{placeholder:"可填写结果、验收说明或链接。"}),"卡点与交付证据");
  modal(existing?"编辑项目":"新建项目","先写项目名称和交付结果，创建后可新增事项。",markup,async form=>{
    const next={id:item.id||uid("p"),title:field(form,"title","请输入项目名称。"),
      description:field(form,"description","请输入交付内容。"),
      status:item.status||"未开始",blocker:g(form,"blocker"),delivery:g(form,"delivery")};
    if(existing)Object.assign(existing,next);else db.projects.push({...next,attachments:[]});
    state.project=next.id;await save(existing?"项目已更新":"项目已创建");
  },existing?"保存项目":"创建项目");
}
function projectStatus(item){
  modal("变更项目状态",item.title,sel("项目状态","status",projectStates,item.status),async form=>{
    const next=g(form,"status");
    item.status=next;item.completed=next==="完成"?(item.completed||new Date().toISOString()):"";
    await save("项目状态已更新为"+next);
  },"更新状态");
}
function confirmDeleteProject(item){
  const count=db.tasks.filter(row=>row.project===item.id).length;
  modal("删除项目",item.title,
    '<p>项目、里程碑、项目思考和附件将被删除。'+(count?"关联的 "+count+" 条事项会保留在日历或未排期列表。":"相关记录会保留。")+'</p>'+
    '<div class="modal-actions">'+button("取消","close")+button("确认删除","project-confirm-delete",item.id,"btn-danger")+'</div>');
}
// 删除项目前解除待办和记录的项目引用，并移除该项目的里程碑及附件索引。
async function deleteProject(id){
  const project=model.project(id);
  if(!project)return;
  const affected=new Set(db.milestones.filter(row=>row.project===id).map(row=>row.id));
  db.projects=db.projects.filter(row=>row.id!==id);
  db.milestones=db.milestones.filter(row=>row.project!==id);
  for(const key of ["tasks","articles","records"]){
    db[key]=db[key].map(row=>row.project===id||affected.has(row.milestone)?{
      ...row,...(row.project===id?{project:""}:{}),...(affected.has(row.milestone)?{milestone:""}:{})
    }:row);
  }

  await save("项目已删除");
  state.project=db.projects[0]?.id||"";
  if(dialog.open)dialog.close();
  render();
}
function milestoneEditor(existing,project){
  const item=existing||{};
  const markup=inp("交付节点","title",{value:item.title,required:true,placeholder:"例如：完成两版可投递简历"})+
    areaField("怎样通过验收","criteria",item.criteria||"",true,{placeholder:"例如：每版都写清项目背景、本人贡献与结果。"})+
    columns(inp("截止日","due",{type:"date",value:item.due,required:true}),sel("验收状态","status",["待推进","待验收","已验收"],item.status||"待推进"))+
    areaField("交付证据","evidence",item.evidence||"",false,{placeholder:"可填写验收结果，或贴上交付物链接。",help:"只有确认里程碑已验收时必填。"});
  modal(existing?"编辑里程碑":"新增里程碑",model.project(item.project||project)?.title||"",markup,async form=>{
    const status=g(form,"status"), evidence=g(form,"evidence");
    if(status==="已验收" && !evidence)throw Error("确认验收前，请填写交付链接或可核对的结果。");
    const updates={id:item.id||uid("m"),project:item.project||project,title:field(form,"title","请写交付节点。"),
      due:field(form,"due","请选择截止日。"),criteria:field(form,"criteria","请填写通过条件。"),status,evidence};
    if(existing)Object.assign(existing,updates); else db.milestones.push(updates);
    await save(status==="已验收"?"里程碑已验收":"里程碑已保存");
  },"保存里程碑");
}
function capture(){
  modal("新增内容","可记录文字、链接或想法。",areaField("内容","text","",true,{rows:6,placeholder:"粘贴一个文章链接，或记下一条想到的事。"}),async form=>{
    db.inbox.unshift({id:uid("i"),text:field(form,"text","请先写入内容。"),date:BASE,target:null,demo:false});
    await save("内容已保存");
    go("inbox");
  },"保存内容");
}
const linkFromText = text => normalize(text).match(/https?:\/\/[^\s，。；！）]+/i)?.[0] || "";
function suggestion(text){
  if(linkFromText(text))return "知识 WIKI";
  if(/(纪要|会议|决定[:：]|待办(?:事项)?[:：])/i.test(text))return "会议";
  if(/(完成|提交|整理|找|确定|发送|投递|检查|准备)/.test(text))return "待办事项";
  return "保留便签";
}
let suggestRun=0;
function suggestInbox(item){
  const token=++suggestRun;
  modal("正在整理内容","正在建议整理去向。",'<div class="loading-preview" aria-busy="true" role="status"><span class="skeleton"></span><span class="skeleton short"></span><p>正在分析内容…</p></div>');
  setTimeout(()=>{
    if(token!==suggestRun || !dialog.open || $("#modal-title").textContent!=="正在整理内容")return;
    try {
      const link=linkFromText(item.text); if(link) safeUrl(link);
      inboxEditor(item,suggestion(item.text));
    } catch {
      modal("链接格式有误","可以保留原文，或手动选择整理去向。",
        '<p class="info notice" role="alert">完整的链接需要包含可访问的域名。</p>'+button("手动整理","inbox-item",item.id,"btn-small"));
    }
  },650);
}
function updateInboxFields(form){
  const kind=form.elements.kind.value;
  for(const group of all("[data-inbox-kind]",form)){
    group.hidden=!group.dataset.inboxKind.split("|").includes(kind);
    for(const input of all("input,select",group))input.disabled=group.hidden;
  }
}
// 转出目标与便签的 target 在同一次状态提交写入。目标类型决定展示的表单字段。
function inboxEditor(item,defaultType="灵感"){
  if(item.target)return;
  if(defaultType==="保留便签")defaultType="灵感";
  const label=item.text.split("\n")[0].slice(0,60);
  modal("整理内容","选择去向，转出后原内容会从便签列表收起。",
    '<p class="preview-text">'+esc(item.text)+'</p>'+
    '<div class="form-stack" id="inbox-form-options">'+sel("整理为","kind",["待办事项","知识 WIKI","灵感","会议","困惑与观察"],defaultType)+
    inp("标题","title",{value:label,required:true,placeholder:"用一句话命名这条内容"})+
    '<div data-inbox-kind="待办事项">'+inp("计划日","plan",{type:"date",value:BASE})+'</div>'+
    '<div data-inbox-kind="知识 WIKI">'+sel("WIKI 分类","category",categoryOptions(),"","未分类")+'</div></div>',
    async form=>{
      if(item.target)return;
      const type=g(form,"kind"),title=field(form,"title","请填写标题。");
      if(type==="待办事项"){
        const task={id:uid("t"),title,project:"",milestone:"",plan:g(form,"plan"),due:"",status:"未完成",evidence:"",sourceInbox:item.id};
        db.tasks.push(task);item.target={type:"task",id:task.id};
      }else if(type==="知识 WIKI"){
        const link=linkFromText(item.text),url=link?safeUrl(link):"";
        const existing=url&&db.articles.find(row=>row.url===url);
        const entry=existing||newWiki({title,url,content:url===item.text?"":item.text,category:g(form,"category"),sourceInbox:item.id});
        if(!existing)db.articles.unshift(entry);
        item.target={type:"article",id:entry.id};
      }else{
        const entry=recordFrom({type,title,date:BASE,project:"",content:item.text,url:"",sourceInbox:item.id});
        db.records.unshift(entry);item.target={type:"record",id:entry.id};
      }
      await save("内容已整理");
    },"完成整理");
  updateInboxFields($("form",dialog));
}
async function inboxToKnowledge(item){
  const raw=linkFromText(item.text),url=safeUrl(raw);
  const existing=db.articles.find(row=>row.url===url);
  if(existing){item.target={type:"article",id:existing.id};await save("已关联 WIKI 条目");return;}
  const title=item.text.replace(raw,"").trim().slice(0,80);
  wikiEditor(null,{url,title,sourceInbox:item.id});
}
const knowledgeTabs=["知识世界","知识 WIKI","信息源"];
const supportedFiles=/\.(pdf|doc|docx|odt|rtf|txt|md|markdown)$/i;
const categoryName=id=>db.categories.find(row=>row.id===id)?.title||"未分类";
const categoryOptions=()=>db.categories.map(row=>[row.id,row.title]);
const categoryNew="__new__";
const sourceName=id=>db.sources.find(row=>row.id===id)?.title||"信息源";
const withCategory=(category,label="WIKI 分类",help="")=>'<div class="form-stack">'+sel(label,"category",[...categoryOptions(),[categoryNew,"新建分类…"]],category,"未分类",{help})+
  '<div class="category-inline" hidden>'+inp("新分类名称","categoryName",{required:true,placeholder:"例如：AI 产品",maxlength:30})+'</div></div>';
function updateCategoryInput(form){
  const box=$(".category-inline",form);
  if(!box)return;
  box.hidden=form.elements.category.value!==categoryNew;
  form.elements.categoryName.disabled=box.hidden;
  form.elements.categoryName.required=!box.hidden;
}
function categoryFrom(form){
  const id=g(form,"category");
  if(id!==categoryNew)return {id};
  const title=field(form,"categoryName","请给新分类起个名字。");
  const existing=db.categories.find(row=>row.title.toLowerCase()===title.toLowerCase());
  return existing||{id:uid("category"),title};
}
function persistCategory(category){
  if(category.title&&!db.categories.some(row=>row.id===category.id))db.categories.push(category);
}
function newWiki(fields){
  return {id:uid("k"),title:"",url:"",content:"",category:"",attachments:[],created:BASE,...fields};
}
function savedDiscovery(row){
  return db.articles.find(entry=>entry.origin===row.id || row.url && entry.url===row.url);
}
function renderKnowledge(){
  const pages={"知识世界":renderWorld,"知识 WIKI":renderWiki,"信息源":renderSources};
  return '<div class="knowledge-tabs">'+tabs(knowledgeTabs,state.knowledge,"knowledge-tab","知识视图")+'</div>'+pages[state.knowledge]();
}
function renderWorld(){
  const filtered=db.discoveries.filter(row=>!state.sourceFilter||row.source===state.sourceFilter);
  filtered.sort((a,b)=>(b.date||"").localeCompare(a.date||""));
  const rows=filtered.map(row=>{
    const existing=savedDiscovery(row);
    return `<li class="world-row"><div><a class="world-title" href="${esc(row.url)}" target="_blank" rel="noopener noreferrer">${esc(row.title)}</a><p class="subtext">${esc(sourceName(row.source))}${row.date?" · "+shortDate(row.date):""}</p></div>
      ${existing?button("查看 WIKI","wiki-open",existing.id,"btn-small"):button("归类入库","world-save",row.id,"btn-small")}</li>`;
  }).join("");
  const select=db.sources.length?'<div class="knowledge-filter">'+sel("来源","world-source",db.sources.map(row=>[row.id,row.title]),state.sourceFilter,"全部信息源")+'</div>':"";
  return panel("知识世界","每条更新保留标题与原文。感兴趣时，归类保存到 WIKI。",
    select+(rows?'<ul class="world-list">'+rows+'</ul>':empty(state.sourceFilter?"此来源还没有更新。":"暂无更新。添加订阅后可以抓取标题。",button("配置信息源","knowledge-tab","信息源","btn-small"))),
    db.sources.some(row=>row.feed)?scanButton(""):"");
}
function renderWiki(){
  const folders=[["all","全部文档"],["uncategorized","未分类"],...categoryOptions()];
  const selected=folders.find(row=>row[0]===state.folder)||folders[0];
  const inFolder=(row,id)=>id==="all"||(id==="uncategorized"?!row.category:row.category===id);
  const filter=state.query.toLowerCase();
  const entries=db.articles.filter(row=>inFolder(row,selected[0])&&
    [row.title,row.content,categoryName(row.category),...row.attachments.map(file=>file.name)]
      .some(value=>String(value||"").toLowerCase().includes(filter)));
  const list=entries.map(row=>{
    const types=[row.content?"正文":"",...new Set(row.attachments.map(file=>file.name.split(".").pop().toUpperCase())),row.url?"原文":""].filter(Boolean);
    const detail=[categoryName(row.category),...types].join(" · ");
    return '<li class="wiki-row"><div><button type="button" class="task-title" data-action="wiki-open" data-id="'+esc(row.id)+'">'+esc(row.title)+'</button><p class="subtext">'+esc(detail)+'</p></div>'+button("编辑","wiki-edit",row.id,"btn-plain btn-small")+'</li>';
  }).join("");
  const tree=folders.map(([id,title])=>`<button type="button" class="folder-item" aria-pressed="${id===selected[0]}" data-action="folder" data-id="${esc(id)}"><span>${esc(title)}</span><small>${db.articles.filter(row=>inFolder(row,id)).length}</small></button>`).join("");
  const search='<form class="filter-row knowledge-filter" id="knowledge-search"><input name="keyword" aria-label="搜索 WIKI" placeholder="搜索标题、正文或文件名" value="'+esc(state.query)+'"><button class="btn btn-small" type="submit">搜索</button>'+(state.query?button("清除","search-clear","","btn-small"):"")+'</form>';
  const categorize=selected[0]!=="all"&&selected[0]!=="uncategorized"?button("重命名","category",selected[0],"btn-small"):"";
  return '<div class="knowledge-library">'+panel("分类","",'<div class="folder-list">'+tree+'</div>',button("新建分类","category","","btn-small"))+
    panel(selected[1],selected[0]==="all"?"用正文、PDF 或文档保存值得反复查阅的材料。":"",
      search+(list?'<ul class="wiki-list">'+list+'</ul>':empty(state.query?"没有匹配的文档。":"这里还没有文档。")),
      '<div class="actions">'+categorize+button("新建文档","wiki-edit","","btn-primary btn-small")+'</div>')+'</div>';
}
function scanButton(id){
  return scanning?'<button type="button" class="btn btn-small" disabled>正在抓取…</button>':button("立即抓取","scan",id,"btn-small");
}
function renderSources(){
  const rows=db.sources.map(row=>{
    const result=row.scanError?'<p class="subtext" role="status">'+esc(row.scanError)+'</p>':row.lastSuccess?'<p class="subtext">上次抓取 '+esc(shortDate(row.lastSuccess))+'</p>':"";
    return '<article class="list-card"><div class="cardline"><div><h3><button type="button" class="task-title" data-action="source" data-id="'+esc(row.id)+'">'+esc(row.title)+'</button></h3><p class="subtext">'+esc([categoryName(row.category),row.cadence,row.topic].filter(Boolean).join(" · "))+'</p></div>'+
      badge(row.demo?"示例":row.feed?(row.active?"自动抓取已开启":"自动抓取已暂停"):"网站入口",row.active?"green":"")+'</div>'+
      (row.url?'<p class="subtext"><a href="'+esc(row.url)+'" target="_blank" rel="noopener noreferrer">'+esc(row.url)+'</a></p>':"")+result+
      (row.feed?'<div class="actions section-gap">'+scanButton(row.id)+'</div>':"")+'</article>';
  }).join("");
  return panel("信息源","保存网站和基础分类。填写 RSS 或 Atom 地址后，本地服务按频率抓取。",
    rows||empty("添加第一个你长期关注的网站。"),button("添加信息源","source","","btn-primary btn-small"));
}
function categoryEditor(id){
  const row=db.categories.find(item=>item.id===id);
  modal(row?"重命名分类":"新建分类","用你习惯查找资料的方式命名。",
    inp("分类名称","title",{value:row?.title||"",required:true,maxlength:30,placeholder:"例如：AI 产品、业务研究、写作资料"}),async form=>{
    const title=field(form,"title","请填写分类名称。");
    if(db.categories.some(item=>item.id!==id&&item.title.toLowerCase()===title.toLowerCase()))throw Error("这个分类已存在。");
    if(row)row.title=title;
    else{const created={id:uid("category"),title};db.categories.push(created);state.folder=created.id;}
    state.query="";
    await save(row?"分类已重命名":"分类已创建");
  },row?"保存名称":"创建分类");
}
function saveDiscovery(id){
  const row=db.discoveries.find(item=>item.id===id);
  if(!row)return;
  const existing=savedDiscovery(row);
  if(existing){openWiki(existing.id);return;}
  const source=db.sources.find(item=>item.id===row.source);
  modal("归类到知识 WIKI",row.title,withCategory(source?.category||""),async form=>{
    const category=categoryFrom(form);
    if(!category.id)throw Error("请选择一个分类，或新建分类。");
    persistCategory(category);
    const existing=savedDiscovery(row);
    if(!existing)db.articles.unshift(newWiki({title:row.title,url:row.url,category:category.id,origin:row.id}));
    await save("已保存到「"+categoryName(category.id)+"」");
  },"保存到 WIKI");
  updateCategoryInput($("form",dialog));
}
// 附件原件先上传，再将附件索引和文档一起提交。失败时尝试清理暂存原件。
function wikiEditor(existing,preset={}){
  const item=existing||preset;
  const folder=categoryOptions().some(([id])=>id===state.folder)?state.folder:"";
  const fields=columns(inp("文档标题","title",{value:item.title,required:true,placeholder:"给文章或资料起一个便于查找的名字"}),withCategory(item.category??folder))+
    areaField("正文","content",item.content||"",false,{rows:10,placeholder:"粘贴文章全文，或写下你的笔记。支持 Markdown 标题、列表与代码块。"})+
    inp("添加 PDF 或文档","files",{type:"file",accept:".pdf,.doc,.docx,.odt,.rtf,.txt,.md,.markdown",help:"可选多份文件，原文件保存在本地附件目录。"})+
    ((item.attachments?.length||0)?fileRows(item.attachments,false):"")+
    (item.url?inp("原文链接","url",{value:item.url,placeholder:"https://…"}):extraFields(inp("原文链接","url",{placeholder:"https://…"}),"原文链接（选填）"));
  modal(existing?"编辑 WIKI 文档":preset.sourceInbox?"内容存入 WIKI":"新建 WIKI 文档",
    "写正文、选文件或保留原文地址，至少填写其中一项。",fields,async form=>{
    const title=field(form,"title","请填写文档标题。"),link=g(form,"url"),url=link?safeUrl(link):"",content=g(form,"content");
    const files=form.getAll("files").filter(file=>file.name);
    if(files.some(file=>!supportedFiles.test(file.name)))throw Error("请添加 PDF、Word、ODT、RTF、Markdown 或文本文件。");
    if(!url&&!content&&!files.length&&!item.attachments?.length)throw Error("请写一段正文，添加文件，或填写原文链接。");
    const duplicate=url&&db.articles.find(row=>row.id!==item.id&&row.url===url);
    if(duplicate)throw Error("WIKI 已有这篇原文。可以搜索标题，打开原文档补充内容。");
    const category=categoryFrom(form);
    const added=files.map(file=>({id:uid("file"),name:file.name,size:file.size,type:file.type}));
    if(added.length)await storeFiles(added,files);
    const entry=newWiki({...item,title,url,content,category:category.id,attachments:[...(item.attachments||[]),...added]});
    persistCategory(category);
    if(existing)Object.assign(existing,entry);else db.articles.unshift(entry);
    if(item.sourceInbox){
      const note=db.inbox.find(row=>row.id===item.sourceInbox);
      if(note)note.target={type:"article",id:entry.id};
    }
    if(state.screen==="knowledge"&&state.knowledge==="知识 WIKI"){
      state.folder=category.id||"uncategorized";state.query="";
    }
    try{await save("WIKI 文档已保存");}
    catch(error){await removeStoredFiles(added.map(file=>file.id));throw error;}

  },"保存文档",{wide:true});
  updateCategoryInput($("form",dialog));
}
const fileExtension=name=>name.includes(".")?name.slice(name.lastIndexOf(".")+1).toLowerCase():"";
const fileSize=size=>size<1024?num(size)+" B":size<1048576?num(size/1024)+" KB":num(size/1048576)+" MB";
function fileRows(files,interactive=true,project=false){
  return '<ul class="file-list" aria-label="附件">'+files.map(file=>{
    const ext=fileExtension(file.name);
    const preview=["pdf","md","markdown","txt"].includes(ext);
    return '<li><div><strong>'+esc(file.name)+'</strong><p class="subtext">'+esc(ext.toUpperCase()||'文件')+' · '+esc(fileSize(file.size))+'</p></div>'+
      (project?'<div class="actions file-actions">'+(preview?button("打开","attachment",file.id,"btn-small"):"")+
        button("下载","attachment-download",file.id,"btn-small")+
        button("移除","project-remove-file",file.id,"btn-danger btn-plain btn-small")+'</div>':
        interactive?button(preview?"打开":"下载","attachment",file.id,"btn-small"):"")+'</li>';
  }).join("")+'</ul>';
}
function documentBody(text){
  return normalize(text).split(/\n{2,}/).filter(Boolean).map(block=>{
    if(/^```/.test(block))return '<pre>'+esc(block.replace(/^```[^\n]*\n/,"").replace(/\n```$/,""))+'</pre>';
    return block.split(/\n/).reduce((parts,line)=>{
      const heading=/^#{1,6}\s+(.+)$/.exec(line);
      const bullet=/^[-*]\s+(.+)$/.exec(line);
      const last=parts.at(-1);
      if(heading)parts.push({tag:"h3",lines:[heading[1]]});
      else if(bullet){if(last?.tag==="ul")last.lines.push(bullet[1]);else parts.push({tag:"ul",lines:[bullet[1]]});}
      else if(last?.tag==="p")last.lines.push(line);
      else parts.push({tag:"p",lines:[line]});
      return parts;
    },[]).map(({tag,lines})=>tag==="ul"?'<ul>'+lines.map(line=>'<li>'+esc(line)+'</li>').join("")+'</ul>':'<'+tag+'>'+esc(lines.join("\n"))+'</'+tag+'>').join("");
  }).join("");
}
function openWiki(id){
  const row=db.articles.find(item=>item.id===id);
  if(!row)return;
  const body='<article class="wiki-paper">'+
    (row.content?documentBody(row.content):'<p class="subtext">'+(row.attachments.length?"文档原件见下方附件。":"已保存原文地址，可补充正文或文件。")+'</p>')+
    (row.attachments.length?'<section><h3>附件</h3>'+fileRows(row.attachments)+'</section>':"")+
    '<div class="actions wiki-tools">'+button("编辑文档","wiki-edit",row.id,"btn-primary btn-small")+
    (row.url?'<a class="btn btn-small" href="'+esc(row.url)+'" target="_blank" rel="noopener noreferrer">打开原文</a>':"")+'</div></article>';
  modal(row.title,categoryName(row.category),body,null,"",{wide:true});
}

async function storeFiles(entries,files){
  const uploaded=[];
  try{
    for(let i=0;i<entries.length;i++){
      await api("/api/files/"+entries[i].id,{method:"PUT",headers:{"Content-Type":"application/octet-stream"},body:files[i]});
      uploaded.push(entries[i].id);
    }
  }catch(error){await removeStoredFiles(uploaded);throw error;}
}
async function removeStoredFiles(ids){
  await Promise.allSettled(ids.map(id=>api("/api/files/"+id,{method:"DELETE"})));
}
async function openAttachment(id,download=false){
  const project=db.projects.find(row=>row.attachments.some(file=>file.id===id));
  const entry=project||db.articles.find(row=>row.attachments.some(file=>file.id===id));
  const file=entry?.attachments.find(item=>item.id===id);
  if(!file)return;
  try{

    const blob=await (await api("/api/files/"+id)).blob();
    const ext=fileExtension(file.name);
    if(!download&&["txt","md","markdown"].includes(ext)){
      const content=await blob.text();
      const back=project?button("返回项目","project-open",entry.id,"btn-small"):button("返回文档","wiki-open",entry.id,"btn-small");
      modal(file.name,entry.title,'<article class="wiki-paper">'+documentBody(content)+'</article><div class="wiki-tools">'+back+'</div>',null,"",{wide:true});
    }else{
      const pdf=!download&&ext==="pdf";
      const url=URL.createObjectURL(pdf?new Blob([blob],{type:"application/pdf"}):blob);
      const link=document.createElement("a");
      link.href=url;
      if(pdf){link.target="_blank";link.rel="noopener noreferrer";}else link.download=file.name;
      document.body.append(link);link.click();link.remove();
      setTimeout(()=>URL.revokeObjectURL(url),60000);
    }
  }catch(error){
    const message=error.message||"暂时无法打开附件。";
    if(!dialog.open){announce(message);return;}
    $(".wiki-attachment-error",dialog)?.remove();
    $(".modal-body",dialog)?.insertAdjacentHTML("afterbegin",'<p role="alert" class="form-error error wiki-attachment-error">'+esc(message)+'</p>');
  }
}
function sourceEditor(existing){
  const item=existing||{};
  const fields=formGroup("网站信息",inp("来源名称","title",{value:item.title,required:true,placeholder:"例如：Anthropic Engineering"})+
    inp("网站地址","url",{value:item.url,required:true,placeholder:"https://…"})+
    withCategory(item.category,"默认 WIKI 分类","此来源的内容归类入库时，会默认选中这里的分类。"))+
    extraFields(inp("RSS 或 Atom 地址","feed",{value:item.feed,placeholder:"例如：https://站点/feed.xml",help:"提供可读取的订阅地址以抓取标题。只填写网站地址可保存站点入口。"})+
      columns(sel("抓取频率","cadence",["每日","每周"],item.cadence||"每周"),sel("自动抓取","active",["已开启","已暂停"],item.active?"已开启":"已暂停")),
      "订阅地址与抓取频率");
  modal(existing?"编辑信息源":"添加信息源","先保存你会反复回访的网站。",fields,async form=>{
    const url=safeUrl(field(form,"url","请填写网站地址。")),input=g(form,"feed"),feed=input?safeUrl(input):"";
    const active=g(form,"active")==="已开启";
    if(active&&!feed)throw Error("开启自动抓取前，请填写 RSS 或 Atom 地址。");
    const category=categoryFrom(form);
    const next={id:item.id||uid("s"),title:field(form,"title","请填写来源名称。"),url,feed,category:category.id,
      cadence:g(form,"cadence"),active,demo:item.demo&&!feed,topic:item.topic||""};
    if(feed!==item.feed)Object.assign(next,{lastAttempt:0,lastSuccess:"",scanError:""});
    persistCategory(category);
    if(existing)Object.assign(existing,next);else db.sources.unshift(next);
    await save("信息源已保存");

  },"保存信息源");
  updateCategoryInput($("form",dialog));
}

let scanning=false;
async function scanFeeds(ids=[]){
  if(scanning)return;
  scanning=true;
  render();
  try{
    const result=await (await api("/api/feeds/scan",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({ids})})).json();
    acceptState(result);
    announce(result.failed?"抓取结束，新增 "+result.saved+" 条，"+result.failed+" 个来源读取失败":"已抓取，新增 "+result.saved+" 条标题");
  }catch(error){announce(error.message);}
  finally{scanning=false;render();}
}
// 会议只提取首条匹配的行动项，实际创建事项时由用户确认。
function recordFrom(input){
  const match=input.type==="会议" ? input.content.split("\n").map(line=>line.match(/^\s*(?:[-*]\s*)?(?:(?:待办事项|待办)\s*[:：]|\[\s\])\s*(.+)$/)).find(Boolean) : null;
  return {id:uid("r"),review:"",prediction:"",basis:"",result:"",taskId:"",...input,action:match ? normalize(match[1]).replace(/[。；]+$/,"") : "",demo:false};
}
function recordEditor(type){
  const fields={
    "会议":["纪要原文","例如：决定：先做一条主流程。待办事项：整理演示数据。"],
    "决策":["选项与取舍","例如：对比 AI FDE 和 AI 产品经理，先各投三家。"],
    "灵感":["灵感内容","记下想法、触发它的观察，或一个可尝试的方向。"],
    "困惑与观察":["事实、感受与困惑","发生了什么？你看到了什么？还有哪里不确定？"]
  }[type];
  const markup=inp("标题","title",{required:true,placeholder:"用一句话概括这条"+type})+
    areaField(fields[0],"content","",type==="灵感",{placeholder:fields[1]})+
    (type==="决策"?formGroup("事前判断",areaField("预期结果","prediction","",true,{placeholder:"你认为会发生什么？"})+
      areaField("判断依据","basis","",true,{placeholder:"哪些信息支持这个预期？"})+
      inp("验证日","review",{type:"date",required:true,help:"到这天回来看实际结果。"})):"")+
    extraFields(columns(inp("记录日期","date",{type:"date",value:BASE,required:true}),sel("关联项目","project",projectOptions(),"","暂不关联"))+
      inp("原文链接","url",{placeholder:"https://…"}),"日期、项目与原文链接");
  modal("新建"+type,type==="灵感"?"保留以后值得重新看的想法。":type==="决策"?"先写下预测，结果出来后回填验证。":"记录核心内容，之后可回看原文。",markup,async form=>{
    const source=g(form,"url"),content=g(form,"content");
    if(!content&&!source)throw Error("请填写"+fields[0]+"，或在选填信息中添加原文链接。");
    db.records.unshift(recordFrom({type,title:field(form,"title","请填写记录标题。"),date:field(form,"date","请选择记录日期。"),
      project:g(form,"project"),url:source?safeUrl(source):"",content,review:g(form,"review"),prediction:g(form,"prediction"),basis:g(form,"basis")}));
    state.record=type;await save(type+"已保存");
  },"保存"+type);
}
function showRecord(row){
  let body='<div class="badges">'+badge(row.type,"blue")+demoBadge(row)+'</div>'+
    '<p class="preview-text">'+esc(row.content||"已保存链接，原文尚未录入。")+'</p>';
  if(row.url)body+='<p><a href="'+esc(row.url)+'" target="_blank" rel="noopener noreferrer">打开原文</a></p>';
  if(row.type==="会议" && row.action){
    body+='<div class="detail-item"><h3>会议待办事项</h3><p class="preview-text">'+esc(row.action)+'</p>'+
      button(row.taskId?"查看原事项":"转为事项",row.taskId?"task":"record-task",row.taskId||row.id,"btn-small btn-primary")+'</div>';
  }
  if(row.type==="会议" && !row.action)body+='<p class="info">在会议原文中用「待办事项：」标记要转为事项的内容。</p>';
  if(row.type==="决策"){
    body+='<div class="detail-item review"><h3>事前判断</h3><p class="preview-text">'+esc(row.prediction)+'</p><p class="subtext">'+esc(row.basis)+'</p><p class="subtext">验证日 '+esc(shortDate(row.review))+'</p></div>';
    if(row.result)body+='<div class="detail-item"><h3>实际结果</h3><p class="preview-text">'+esc(row.result)+'</p></div>';
    body+=button(row.result?"编辑复盘":"回填结果","decision",row.id,"btn-small btn-primary");
  }
  modal(row.title,fullDate(row.date),body);
}
function reviewDecision(row){
  modal("回填决策结果",row.title,'<div class="detail-item review"><strong>原预期</strong><p class="preview-text">'+esc(row.prediction)+'</p></div>'+
    areaField("实际结果与证据","result",row.result||"",true,{placeholder:"实际发生了什么？和当时的预期哪里一致，哪里不同？"}),async form=>{
      row.result=field(form,"result","请填写实际结果或可核对的反馈。");await save("决策复盘已保存");
    },"保存复盘");
}
function periodReview(id){
  const key={年:"year",月:"month",周:"week",日:"day"}[state.calendar]+"-"+id;
  const prior=db.reviews.find(r=>r.id===key);
  const text=db.milestones.filter(m=>state.calendar==="周" ? m.due>=id && m.due<=shift(id,6) : m.due.startsWith(id)).map(m=>m.title+" / "+milestoneState(m));
  modal("计划复盘",id,(text.length?'<p class="info">'+esc(text.join("、"))+'</p>':"")+
    areaField("实际结果、差距和证据","result",prior?.result||"",true,{placeholder:"原来计划做什么？实际完成了什么？有哪些可核对的结果？"})+
    areaField("下一步","next",prior?.next||"",false,{placeholder:"写下一件你准备继续或调整的事。"}),async form=>{
      const summary={id:key,period:state.calendar,anchor:id,result:field(form,"result","请记录本期实际结果。"),next:g(form,"next")};
      if(prior)Object.assign(prior,summary);else db.reviews.push(summary);await save("复盘已保存");
    },"保存复盘");
}


function changeCalendar(step){
  if(state.calendar==="日" || state.calendar==="周"){
    state.selected=shift(state.selected,step*(state.calendar==="周"?7:1));
    state.cursor=state.selected;
  } else {
    const marker=date(state.cursor.slice(0,7)+"-01");
    if(state.calendar==="年")marker.setUTCFullYear(marker.getUTCFullYear()+step);
    else marker.setUTCMonth(marker.getUTCMonth()+step);
    state.cursor=iso(marker);state.selected=state.cursor;
  }
  render();
}
function selectHomeDay(day){
  state.homeDay=day;state.homeMonth=day;render();
  if(matchMedia("(max-width: 700px)").matches){
    const agenda=$(".today-agenda",view);
    agenda?.focus({preventScroll:true});
    agenda?.scrollIntoView({block:"start"});
  }else $('[data-action="today-day"][data-id="'+day+'"]',view)?.focus({preventScroll:true});
}
// 按钮在统一事件入口按 data-action 路由。数据操作成功后再刷新页面。
document.addEventListener("click",async event=>{
  const target=event.target.closest("[data-action]");
  if(!target)return;
  const {action,id=""}=target.dataset;
  if(action==="retry-today"){await refresh(true);return;}
  if(!db||saving||scanning||submitting)return;
  try{switch(action){


    case "today-calendar": {
      state.selected=state.homeDay;state.cursor=state.homeDay;state.calendar="月";state.planMode="日历";go("plan");break;
    }
    case "today-task": {const item=model.task(id);if(item)showTodayTask(item);break;}
    case "delete-task": {const item=model.task(id);if(item)confirmDeleteTask(item);break;}
    case "confirm-delete": {
      if(!model.task(id))break;
      db.tasks=db.tasks.filter(t=>t.id!==id);
      db.records.forEach(row=>{if(row.taskId===id)row.taskId="";});
      await save("事项已删除");if(dialog.open)dialog.close();break;
    }
    case "inbox-knowledge": {const item=db.inbox.find(r=>r.id===id);if(item) {try{await inboxToKnowledge(item);}catch(error){modal("暂时无法保存链接","",'<p class="error" role="alert">'+esc(error.message)+'</p>'+button("手动整理","inbox-item",item.id,"btn-small"));}}break;}
    case "new-thought": {const project=model.project(id);if(project)editThought(project);break;}

    case "calendar-goals": openGoalList(calendarGoalScope()==="日"?state.selected:state.cursor,calendarGoalScope());break;
    case "plan-mode":
      if(id==="日历"){state.planMode=id;render();}
      else if(state.planMode!=="目标列表")openGoalList(state.selected,"月");
      break;
    case "goal-list-period": state.goalView=id;render();break;
    case "goal-list-step": stepGoalList(Number(id));break;
    case "new-list-goal": goalEditor(null,"",{period:state.goalView,anchor:state.goalCursor});break;
    case "new-habit": editHabit(null);break;
    case "habit-edit": {const item=db.habits.find(row=>row.id===id);if(item)editHabit(item);break;}
    case "habit-manage": manageHabits();break;
    case "check-habit": await toggleHabit(id);break;
    case "goal-child": {
      const goal=model.goal(id);
      if(goal)goalEditor(null,goal.area,{period:goalPeriod(goal)==="年"?"月":"日",anchor:dateForGoal(goal),parent:goal.id});
      break;
    }

    case "nav":
      if(id==="plan" && state.screen!=="plan"){state.planMode="日历";state.calendar="月";state.cursor=BASE;state.selected=BASE;}
      go(id);break;
    case "home-step": {
      const month=date(state.homeMonth.slice(0,7)+"-01");
      month.setUTCMonth(month.getUTCMonth()+Number(id));state.homeMonth=iso(month);render();break;
    }
    case "home-current": selectHomeDay(BASE);break;
    case "close": dialog.close(); break;
    case "capture": capture(); break;
    case "inbox-item": {const item=db.inbox.find(r=>r.id===id);if(item)inboxEditor(item);break;}
    case "inbox-suggest": {const item=db.inbox.find(r=>r.id===id);if(item)suggestInbox(item);break;}
    case "today-day": selectHomeDay(id);break;
    case "cal-overflow":
    case "cal-day": state.selected=id;render();break;
    case "cal-step": changeCalendar(Number(id));break;
    case "cal-today": state.selected=BASE;state.cursor=BASE;render();break;
    case "cal-view": state.calendar=id;if(id==="日"||id==="周")state.cursor=state.selected;render();break;
    case "cal-month": state.calendar="月";state.cursor=id+"-01";state.selected=state.cursor;render();break;
    case "new-task": taskEditor(null,id);break;
    case "task": {const item=model.task(id);if(item)taskEditor(item);break;}
    case "toggle-task": {
      const item=model.task(id);
      if(item) {
        const done=item.status==="已完成";
        item.status=done?"未完成":"已完成";
        item.completed=done?"":new Date().toISOString();
        const fromDetail=dialog.open&&dialog.contains(target);

        await save(done?"事项已恢复为未完成":"事项已完成");
        if(fromDetail&&dialog.open)dialog.close();
        $('.check[data-id="'+CSS.escape(id)+'"]',view)?.focus({preventScroll:true});
      }
      break;
    }
    case "area-select": state.area=id;render();break;
    case "snapshot": snapshotEditor(id);break;
    case "new-goal": goalEditor(null,id);break;
    case "goal": {const item=model.goal(id);if(item)showGoal(item);break;}
    case "goal-edit": {const item=model.goal(id);if(item)goalEditor(item);break;}
    case "project-select": state.project=id;render();break;
    case "project-open": if(dialog.open)dialog.close();state.project=id;go("projects");break;
    case "new-project": projectEditor(null);break;
    case "project-edit": {const item=model.project(id);if(item)projectEditor(item);break;}
    case "project-status": {const item=model.project(id);if(item)projectStatus(item);break;}
    case "project-delete": {const item=model.project(id);if(item)confirmDeleteProject(item);break;}
    case "project-confirm-delete": await deleteProject(id);break;
    case "project-add-task": taskEditor(null,"",id);break;
    case "new-milestone": milestoneEditor(null,id);break;
    case "milestone": {const item=model.milestone(id);if(item)milestoneEditor(item);break;}
    case "delete-milestone": {const item=model.milestone(id);if(item)confirmDeleteMilestone(item);break;}
    case "confirm-delete-milestone": await deleteMilestone(id);break;
    case "project-add-files": {const project=model.project(id);if(project)addProjectFiles(project);break;}
    case "project-remove-file": confirmRemoveProjectFile(id);break;
    case "knowledge-tab": state.knowledge=id;state.query="";render();break;
    case "search-clear": state.query="";render();break;
    case "wiki-open": openWiki(id);break;
    case "wiki-edit": wikiEditor(db.articles.find(item=>item.id===id));break;
    case "folder": state.folder=id;state.query="";render();break;
    case "category": categoryEditor(id);break;
    case "world-save": saveDiscovery(id);break;
    case "attachment": void openAttachment(id);break;
    case "attachment-download": void openAttachment(id,true);break;
    case "scan": void scanFeeds(id?[id]:db.sources.filter(row=>row.feed).map(row=>row.id));break;
    case "source": sourceEditor(db.sources.find(item=>item.id===id));break;
    case "record-tab": state.record=id;render();break;
    case "new-record": recordEditor(id || state.record);break;
    case "record": {const item=model.record(id);if(item)showRecord(item);break;}
    case "record-task": {
      const item=model.record(id);
      if(item?.taskId && model.task(item.taskId))taskEditor(model.task(item.taskId));
      else if(item)taskEditor(null,"",item.project,{title:item.action,links:{sourceRecord:item.id},commit:task=>item.taskId=task.id});
      break;
    }
    case "decision": {const item=model.record(id);if(item)reviewDecision(item);break;}
    case "review": periodReview(id);break;
  }}catch(error){announce(error.message);}
});
view.addEventListener("submit",async event=>{

  if(event.target.id==="today-add"){
    event.preventDefault();
    if(saving||scanning)return;
    const title=g(new FormData(event.target),"title");if(!title)return;
    db.tasks.push({id:uid("t"),title,project:"",milestone:"",plan:state.homeDay,due:"",status:"未完成",evidence:""});
    try{await save(state.homeDay===BASE?"事项已添加到今天":"事项已添加到"+shortDate(state.homeDay));}
    catch(error){const field=$("#today-add input");if(field)field.value=title;announce(error.message);}
    $("#today-add input")?.focus();
    return;
  }
  if(event.target.id!=="knowledge-search")return;
  event.preventDefault();
  state.query=g(new FormData(event.target),"keyword");render();
});
document.addEventListener("change",async event=>{
  const input=event.target;
  if(input.name==="area-goal-status"&&state.screen==="areas"){
    if(saving||scanning)return;
    const id=input.dataset.id,goal=model.goal(id);
    if(goal&&goalStates.includes(input.value)&&goal.status!==input.value){
      goal.status=input.value;
      try{await save("目标状态已更新为"+goal.status);}catch(error){announce(error.message);}
      $('.goal-status-picker[data-id="'+CSS.escape(id)+'"]',view)?.focus({preventScroll:true});
    }
    return;
  }
  if(input.name==="cycle" && input.closest("#modal form"))updateHabitFields(input.closest("form"));
  if(input.name==="world-source" && input.closest("#view")){state.sourceFilter=input.value;render();return;}
  if(input.name==="kind" && input.closest("#inbox-form-options")) updateInboxFields(input.closest("form"));
  if(input.name==="category" && input.closest("#modal form")) updateCategoryInput(input.closest("form"));
  if(input.closest("#compare") && ["compareA","compareB"].includes(input.name)){
    state[input.name]=input.value;render();
  }
});
let dragTask="";
view.addEventListener("dragstart",event=>{
  const node=event.target.closest("[data-drag]");
  if(!node)return;
  dragTask=node.dataset.drag;event.dataTransfer.setData("text/plain",dragTask);
  event.dataTransfer.effectAllowed="move";
});
view.addEventListener("dragover",event=>{
  const cell=event.target.closest("[data-drop]");
  if(!cell || !dragTask)return;
  event.preventDefault();
  all(".drop-target",view).forEach(el=>{if(el!==cell)el.classList.remove("drop-target");});
  cell.classList.add("drop-target");
});
view.addEventListener("dragend",()=>{
  dragTask="";all(".drop-target",view).forEach(el=>el.classList.remove("drop-target"));
});
view.addEventListener("drop",async event=>{
  const cell=event.target.closest("[data-drop]");
  const task=dragTask ? model.task(dragTask) : null;
  if(!cell||!task||saving||scanning)return;
  event.preventDefault();
  task.plan=cell.dataset.drop;state.selected=task.plan;dragTask="";
  try{await save("计划改到 "+shortDate(task.plan)+(task.due?"，截止仍为 "+shortDate(task.due):""));}catch(error){announce(error.message);}
});

dialog.addEventListener("cancel",event=>{if(submitting||saving)event.preventDefault();});
void refresh(true);
// 可见页面每 12 秒尝试同步，重新聚焦时也会刷新。
window.setInterval(()=>{if(!document.hidden)void refresh();},12000);
window.addEventListener("focus",()=>void refresh());
