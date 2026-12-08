import { SaxesParser } from "saxes";
import { lookup } from "node:dns/promises";
import { isIP, BlockList } from "node:net";
import { request as http } from "node:http";
import { request as https } from "node:https";
import { randomUUID } from "node:crypto";
import { localDay } from "./clock.mjs";

const blocked = new BlockList();
for(const [address,bits] of [["0.0.0.0",8],["10.0.0.0",8],["100.64.0.0",10],["127.0.0.0",8],["169.254.0.0",16],["172.16.0.0",12],["192.0.0.0",24],["192.0.2.0",24],["192.168.0.0",16],["198.18.0.0",15],["198.51.100.0",24],["203.0.113.0",24],["224.0.0.0",3]])blocked.addSubnet(address,bits);
const ipv6Global=new BlockList();
ipv6Global.addSubnet("2000::",3,"ipv6");
const ipv6Reserved=new BlockList();
for(const [a,b] of [["2001::",32],["2001:db8::",32],["2002::",16]])ipv6Reserved.addSubnet(a,b,"ipv6");
export function isPublicAddress(ip){
  if(isIP(ip)===4)return !blocked.check(ip);
  return isIP(ip)===6&&ipv6Global.check(ip,"ipv6")&&!ipv6Reserved.check(ip,"ipv6");
}
export function feedUrl(input,base){
  const parsed=new URL(input,base);
  if(!["http:","https:"].includes(parsed.protocol)||parsed.username||parsed.password)throw Error("请使用有效的 HTTP 或 HTTPS 链接。");
  parsed.hash="";return parsed;
}
// 只允许公开网络地址，连接使用已经校验的 DNS 结果。重定向目标需要重新校验。
async function fetchFeed(address,redirects=0,signal=AbortSignal.timeout(12000)){
  const url=feedUrl(address);
  if(url.port&&url.port!=="80"&&url.port!=="443")throw Error("订阅地址须使用标准 HTTP 或 HTTPS 端口。");
  const hostname=url.hostname.replace(/^\[|\]$/g,"");
  if(signal.aborted)throw Error("连接超时，可稍后重试。");
  const answers=await lookup(hostname,{all:true,verbatim:true});
  if(!answers.length||answers.some(item=>!isPublicAddress(item.address)))throw Error("订阅地址须指向公开网站。");
  const target=answers.find(item=>item.family===4)||answers[0];
  const response=await new Promise((resolve,reject)=>{
    const request=(url.protocol==="https:"?https:http)(url,{
      signal,agent:false,family:target.family,
      lookup:(_host,options,callback)=>options.all?callback(null,[target]):callback(null,target.address,target.family),
      headers:{Accept:"application/rss+xml, application/atom+xml, application/xml, text/xml","User-Agent":"LifeOS/1.0"}
    },resolve);
    request.on("error",reject);
    request.end();
  });
  try{
    if([301,302,303,307,308].includes(response.statusCode)&&response.headers.location){
      if(redirects>=4)throw Error("订阅跳转次数过多。");
      response.destroy();
      return fetchFeed(feedUrl(response.headers.location,url).href,redirects+1,signal);
    }
    if(response.statusCode<200||response.statusCode>=300)throw Error("服务器返回 "+response.statusCode+"。");
    let size=0;const chunks=[];
    for await(const chunk of response){
      size+=chunk.length;
      if(size>2*1024*1024)throw Error("订阅内容超过读取上限。");
      chunks.push(chunk);
    }
    return parseFeed(Buffer.concat(chunks).toString("utf8"),url);
  }finally{response.destroy();}
}
// 流式提取 RSS 与 Atom 的标题、原文地址和发布时间，去除 URL 片段。
export function parseFeed(text,address){
  const parser=new SaxesParser({xmlns:true});
  let depth=0,root="",entry=null,entryDepth=0,current=null;
  const items=[];
  parser.on("doctype",()=>{throw Error("订阅含有不受支持的 XML 声明。");});
  parser.on("opentag",tag=>{
    depth++;
    const tagName=tag.local.toLowerCase();
    if(depth===1)root=tagName;
    if(!entry&&["entry","item"].includes(tagName)){entry={};entryDepth=depth;return;}
    if(!entry||depth!==entryDepth+1)return;
    current=null;
    if(tagName==="link"){
      const type=tag.attributes.rel?.value||"alternate";
      const href=tag.attributes.href?.value;
      if(href&&type==="alternate")entry.url=href;
      if(!href)current="url";
    }
    if(["title","pubdate","published","updated","date"].includes(tagName))current=tagName;
  });
  function append(text){if(entry&&current)entry[current]=(entry[current]||"")+text;}
  parser.on("text",append);
  parser.on("cdata",append);
  parser.on("closetag",()=>{
    if(entry&&depth===entryDepth+1)current=null;
    if(entry&&depth===entryDepth){
      const title=entry.title?.trim();
      try{
        if(title&&entry.url?.trim()&&items.length<100){
          const href=feedUrl(entry.url.trim(),address).href;
          const published=new Date(entry.pubdate||entry.published||entry.updated||entry.date||"");
          items.push({title,url:href,date:Number.isNaN(published.valueOf())?"":localDay(published)});
        }
      }catch{}
      entry=null;
    }
    depth--;
  });
  parser.write(text).close();
  if(!["rss","rdf","feed"].includes(root))throw Error("地址没有返回 RSS 或 Atom 内容。");
  return items;
}
// 手动抓取使用指定来源。后台抓取筛选已启用且达到抓取间隔的来源。
export function makeScanner(store,loadFeed=fetchFeed){
  let pending;
  async function run(ids){
    const {data}=await store.get();
    const now=Date.now();
    const sources=data.sources.filter(row=>row.feed&&(ids?ids.includes(row.id):
      row.active&&now-(row.lastAttempt||0)>=(row.cadence==="每日"?1:7)*86400000));
    if(!sources.length)return {saved:0,failed:0};
    const results=[];
    for(const row of sources){
      const attemptedAt=Date.now();
      try{results.push({row,attemptedAt,items:await loadFeed(row.feed)});}
      catch(error){results.push({row,attemptedAt,error:error.name==="AbortError"?"连接超时，可稍后重试。":error.message||"读取失败。"});}
    }
    let failed=0,saved=0;
// 联网请求在存储队列之外执行。提交时再检查来源是否仍使用同一订阅地址，并按 URL 去重。
    await store.mutate(next=>{
      const seen=new Set(next.discoveries.map(row=>row.url));
      for(const result of results){
        const source=next.sources.find(row=>row.id===result.row.id&&row.feed===result.row.feed);
        if(!source)continue;
        source.lastAttempt=result.attemptedAt;
        if(result.error){failed++;source.scanError=result.error;continue;}
        for(const item of result.items){
          if(seen.has(item.url))continue;
          seen.add(item.url);saved++;
          next.discoveries.push({id:"world-"+randomUUID(),source:source.id,...item});
        }
        source.lastSuccess=localDay();
        source.scanError="";
      }
    });
    return {saved,failed};
  }
  return ids=>{
    if(pending)return ids?{busy:true}:pending;
    pending=run(ids).finally(()=>{pending=null;});
    return pending;
  };
}

