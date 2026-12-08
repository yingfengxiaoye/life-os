import { createServer } from "node:http";
import { readFile, stat } from "node:fs/promises";
import { createReadStream } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { join, resolve } from "node:path";
import { createStore, emptyState, fail, validId } from "./store.mjs";
import { makeScanner } from "./feeds.mjs";
import { localDay, timeZone } from "./clock.mjs";

const home=fileURLToPath(new URL("../",import.meta.url));
// 可直接访问的静态资源采用白名单。Markdown 和原件由存储层和 API 管理。
const publicFiles={
  "/":["index.html","text/html; charset=utf-8"],
  "/app.js":["app.js","text/javascript; charset=utf-8"],
  "/styles.css":["styles.css","text/css; charset=utf-8"]
};
function reply(res,code,data){
  res.writeHead(code,{"Content-Type":"application/json; charset=utf-8"});
  res.end(JSON.stringify(data));
}
// 检查声明的长度，并在读取过程中再次计数，用于 JSON 写入和文件上传。
async function body(req,limit){
  let length=0;
  const buffers=[];
  if(Number(req.headers["content-length"])>limit)throw fail("内容超过允许的大小。",413);
  for await(const piece of req){
    length+=piece.length;
    if(length>limit){throw fail("内容超过允许的大小。",413);}
    buffers.push(piece);
  }
  return Buffer.concat(buffers);
}
async function json(req,limit){
  if(!/^application\/json\b/i.test(req.headers["content-type"]||""))throw fail("需要 JSON 请求。",415);
  const content=await body(req,limit);
  try{return JSON.parse(content);}catch{throw fail("JSON 格式有误。");}
}
export async function createApplication({root=join(home,"数据"),initial=emptyState(),fixedDate,feedReader}={}){
  const store=await createStore(root,initial);
  const scanner=makeScanner(store,feedReader);
  const today=()=>fixedDate||localDay();
  const server=createServer(async(req,res)=>{
    res.setHeader("Cache-Control","no-store");
    res.setHeader("X-Content-Type-Options","nosniff");
    res.setHeader("Referrer-Policy","no-referrer");
    res.setHeader("Content-Security-Policy","default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'");
    try{
// 本机版校验 Host 和 Origin。接入 HTTPS 代理时在此处明确配置外部来源，并在受信任入口验权。
      const host=req.headers.host||"";
      if(!/^(localhost|127\.0\.0\.1)(:\d+)?$/i.test(host))throw fail("请通过本机地址打开人生管理OS。",403);
      if(req.headers.origin&&req.headers.origin!=="http://"+host)throw fail("请求来源无效。",403);
      if(req.headers["sec-fetch-site"]==="cross-site"&&req.method!=="GET")throw fail("请求来源无效。",403);
      const url=new URL(req.url,"http://"+host);
      const method=req.method, path=url.pathname;
      if(method==="GET"&&Object.hasOwn(publicFiles,path)){
        const [name,type]=publicFiles[path];
        const file=await readFile(join(home,"public",name));
        res.writeHead(200,{"Content-Type":type});
        res.end(file);return;
      }
// 浏览器提交完整状态和读取时的修订号。存储层会计算需要更新的 Markdown，并拒绝过期写入。
      if(path==="/api/state"){
        if(method==="GET"){
          const result=await store.get();
          reply(res,200,{...result,today:today(),timeZone});return;
        }
        if(method==="PUT"){
          const input=await json(req,16*1024*1024);
          const result=await store.update(input?.revision,input?.data);
          reply(res,200,{revision:result.revision,today:today()});return;
        }
      }
      if(path==="/api/feeds/scan"&&method==="POST"){
        const input=await json(req,128*1024);
        if(!Array.isArray(input?.ids)||!input.ids.every(validId))throw fail("信息源编号无效。");
        const result=await scanner(input.ids);
        if(result.busy)throw fail("正在抓取，请稍后重试。",409);
        reply(res,200,{...result,...await store.get(),today:today()});return;
      }
// 上传原件先暂存。状态提交成功后原件成为正式附件，下载按记录中的附件 ID 查找。
      const asset=/^\/api\/files\/([a-z0-9_-]+)$/i.exec(path);
      if(asset){
        const id=asset[1];
        if(method==="PUT"){
          if(req.headers["content-type"]!=="application/octet-stream")throw fail("文件内容格式无效。",415);
          await store.upload(id,await body(req,Number(process.env.LIFE_OS_MAX_FILE_BYTES||64*1024*1024)));
          reply(res,201,{id});return;
        }
        if(method==="DELETE"){await store.discard(id);reply(res,200,{id});return;}
        if(method==="GET"){
          const item=await store.attachment(id);
          const length=(await stat(item.path)).size;
          const stream=createReadStream(item.path);
          stream.on("error",()=>res.destroy());
          res.on("close",()=>stream.destroy());
          res.writeHead(200,{"Content-Type":"application/octet-stream","Content-Length":length,
            "Content-Disposition":"attachment; filename*=UTF-8''"+encodeURIComponent(item.metadata.name).replace(/['()]/g,escape)});
          stream.pipe(res);return;
        }
      }
      throw fail("找不到请求的资源。",404);
    }catch(error){
      if(res.headersSent){res.destroy();return;}
      const status=error.status|| (error.code==="EEXIST"?409:500);
      if(status===500)console.error(error);
      reply(res,status,{error:status===500?"本地数据读写失败，请检查磁盘和数据目录。":error.message});
    }
  });
// 订阅与暂存文件清理由本机服务运行，定时器随 HTTP 服务关闭。
  const runBackground=()=>Promise.resolve(scanner()).catch(error=>console.error("订阅扫描失败",error.message));
  server.on("listening",()=>{
    const timer=setInterval(runBackground,60000);
    const cleanup=setInterval(()=>store.removeExpiredUploads().catch(error=>console.error(error.message)),3600000);
    server.once("close",()=>{clearInterval(timer);clearInterval(cleanup);});
    void runBackground();
  });
  return {server,store};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
// 演示模式使用独立数据目录和固定日期。生产数据目录由 LIFE_OS_DATA_DIR 配置。
  const demo=process.argv.includes("--demo");
  const root=process.env.LIFE_OS_DATA_DIR?resolve(process.env.LIFE_OS_DATA_DIR):join(home,demo?"演示数据":"数据");
  const initial=demo?JSON.parse(await readFile(join(home,"server","demo.json"),"utf8")):emptyState();
  const {server}=await createApplication({root,initial,fixedDate:demo?"2026-11-30":undefined});
  const port=Number(process.env.PORT||(demo?4174:4173));
  server.on("error",error=>{
    console.error(error.code==="EADDRINUSE"?"端口 "+port+" 已使用，请关闭原服务或设置 PORT。":error.message);
    process.exitCode=1;
  });
// 本机服务绑定回环地址。代理和 Node 在同一台主机时可以继续使用该地址。
  server.listen(port,"127.0.0.1",()=>console.log("人生管理OS "+(demo?"演示环境 ":"")+"http://127.0.0.1:"+server.address().port+"\nMarkdown 数据 "+root));
}

