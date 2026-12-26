"use strict";
const fs=require("node:fs/promises");
const path=require("node:path");
const {pathToFileURL}=require("node:url");
const {app,BrowserWindow,dialog}=require("electron");
const extensions=new Set([".mp3",".wav",".m4a",".aac",".flac",".ogg",".oga",".opus",".webm"]);
let player=null,owner=null,loading=null,timer=null,busy=false;
let queue=[],index=-1,volume=0.5,autoNext=false,cached=null,chosenRoot=null;
const reply=(ok,message)=>({ok,message,private:true});
const title=f=>path.basename(f,path.extname(f)).replace(/[_]+/g," ").slice(0,150);
const norm=s=>s.normalize("NFKD").toLowerCase().replace(/[^\p{L}\p{N}]+/gu," ").trim();
function parse(value){
  if(typeof value!=="string"||value.length>500)return null;
  const t=value.trim().replace(/^(?:(?:hey\s+)?(?:serie|siri)[,\s]+|please\s+|(?:can|could|would|will) (?:you|u)\s+|i want you to\s+|(?:i said|i meant)\s+)+/i,"").replace(/\s+please[.!?]*$/i,"").replace(/[.!?]+$/,"").trim();
  if(/^(?:choose|select|change|set)\s+(?:my\s+)?(?:local\s+)?music folder$/i.test(t))return {kind:"folder"};
  if(/^(?:refresh|rescan|scan)\s+(?:my\s+)?(?:local\s+)?music(?: library| collection| folder)?$/i.test(t))return {kind:"refresh"};
  if(/^(?:show|list|find)\s+(?:my\s+)?local\s+(?:music|songs|tracks)(?: library| collection)?$/i.test(t))return {kind:"list"};
  // Serie music toggle v1
  if(/^toggle local music$/i.test(t))return {kind:"toggle"};
  if(/^(?:pause|resume|restart|stop)\s+(?:the\s+|my\s+|local\s+)*(?:music|song|track|local player)$/i.test(t))return {kind:t.split(/\s+/)[0].toLowerCase()};
  if(/^(?:skip(?: this)?|next)\s+(?:the\s+)?(?:song|track)$/i.test(t))return {kind:"next"};
  if(/^(?:previous|last)\s+(?:song|track)$/i.test(t))return {kind:"previous"};
  if(/^(?:what(?:'s| is) playing|what song is playing|current song|now playing)$/i.test(t))return {kind:"status"};
  const vol=t.match(/^(?:(?:set|change)\s+(?:the\s+)?)?(?:local\s+)?music volume(?:\s+to)?\s+(\d{1,3})(?:\s*(?:percent|%))?$/i);
  if(vol)return {kind:"volume",value:Number(vol[1])};
  if(/^(?:lower|reduce|turn down)\s+(?:the\s+)?music(?: volume)?$/i.test(t))return {kind:"volume",delta:-0.15};
  if(/^(?:raise|increase|turn up)\s+(?:the\s+)?music(?: volume)?$/i.test(t))return {kind:"volume",delta:0.15};
  if(/^(?:mute|unmute)\s+(?:the\s+)?music$/i.test(t))return {kind:"volume",value:/^unmute/i.test(t)?50:0};
  if(/^(?:play|put on|listen to)\s+(?:(?:some|my)\s+)?(?:local|offline)\s+(?:music|songs|tracks|playlist|music collection)$/i.test(t)
       ||/^(?:play|shuffle)\s+(?:my\s+)?(?:local\s+)?music(?: collection| library)?\s+(?:offline|from (?:my|the) (?:laptop|pc|computer|music folder))$/i.test(t)
       ||/^(?:shuffle)\s+(?:my\s+)?local\s+(?:music|songs)$/i.test(t))return {kind:"play",query:""};
  let m=t.match(/^(?:play|put on|listen to)\s+(?:the\s+)?(?:local|offline)\s+(.+)$/i);
  if(!m)m=t.match(/^(?:play|put on|listen to)\s+(.+?)\s+(?:offline|from (?:my|the) (?:laptop|pc|computer|music folder))$/i);
  if(m){
    const query=m[1].replace(/^(?:(?:the\s+)?(?:song|track)\s+(?:called|named)\s+|the\s+(?:song|track)\s+)/i,"").trim();
    if(/^(?:(?:my|a|some|any|the)\s+)?(?:music|songs?|tracks?|playlist|music collection|local music)$/i.test(query))return {kind:"play",query:""};
    return {kind:"play",query};
  }
  return null;
}
function configPath(){return path.join(app.getPath("userData"),"serie-music-folder.json");}
async function root(){
  if(chosenRoot===null){
    try{const obj=JSON.parse(await fs.readFile(configPath(),"utf8"));if(typeof obj.folder==="string"&&path.isAbsolute(obj.folder))chosenRoot=obj.folder;}catch{}
    chosenRoot??=app.getPath("music");
  }
  return fs.realpath(chosenRoot);
}
function within(base,file){const rel=path.relative(base,file);return !!rel&&!rel.startsWith(".."+path.sep)&&rel!==".."&&!path.isAbsolute(rel);}
async function scan(force=false){
  const base=await root();
  if(!force&&cached&&cached.base===base&&Date.now()-cached.at<60000)return cached;
  const files=[],dirs=[base];let entries=0;
  while(dirs.length&&entries<20000&&files.length<5000){
    const dir=dirs.pop();
    try{
      for await(const e of await fs.opendir(dir)){
        if(++entries>20000||files.length>=5000)break;
        if(e.isSymbolicLink()||e.name.startsWith("."))continue;
        const p=path.join(dir,e.name);
        if(e.isDirectory()){
          // Never follow junctions/symlinks outside the approved root.
          try{const actual=await fs.realpath(p);if(within(base,actual)&&actual===p)dirs.push(p);}catch{}
        }else if(e.isFile()&&extensions.has(path.extname(e.name).toLowerCase()))files.push(p);
      }
    }catch{}
  }
  files.sort((a,b)=>title(a).localeCompare(title(b)));
  return cached={base,files,at:Date.now(),limited:entries>=20000||files.length>=5000};
}
function matches(files,q){
  const query=norm(q.replace(/\.(mp3|wav|m4a|aac|flac|ogg|oga|opus|webm)$/i,""));
  if(!query)return [];
  const exact=files.filter(f=>norm(title(f))===query);
  if(exact.length)return exact;
  const words=query.split(" ");
  return files.filter(f=>{const s=norm(title(f));return words.every(w=>s.includes(w));});
}
function destroy(){
  clearInterval(timer);timer=null;autoNext=false;queue=[];index=-1;
  const w=player;player=null;loading=null;
  if(w&&!w.isDestroyed())w.destroy();
}
app.on("before-quit",destroy);
async function getPlayer(win){
  if(player&&!player.isDestroyed()){if(loading)await loading;return player;}
  if(owner!==win&&win&&!win.isDestroyed()){
    owner=win;win.once("closed",()=>{if(owner===win){owner=null;destroy();}});
  }
  const w=new BrowserWindow({show:false,width:300,height:120,skipTaskbar:true,webPreferences:{nodeIntegration:false,contextIsolation:true,sandbox:true,backgroundThrottling:false}});
  player=w;
  w.webContents.setWindowOpenHandler(()=>({action:"deny"}));
  w.webContents.on("will-navigate",e=>e.preventDefault());
  w.once("closed",()=>{if(player===w){player=null;loading=null;clearInterval(timer);timer=null;autoNext=false;queue=[];index=-1;}});
  loading=w.loadFile(path.join(__dirname,"serie-local-player.html"));
  try{await loading;}
  catch(e){destroy();throw e;}
  loading=null;
  timer=setInterval(()=>{void tick();},750);
  timer.unref?.();
  return w;
}
async function control(action,value,win){
  const w=await getPlayer(win);
  // The only executable source is a fixed function call with JSON-encoded arguments.
  return w.webContents.executeJavaScript("window.serieMusic("+JSON.stringify(action)+","+JSON.stringify(value??null)+")",true);
}
async function startFile(file,base,win){
  const resolved=await fs.realpath(file);
  if(!within(base,resolved)||!extensions.has(path.extname(resolved).toLowerCase())||!(await fs.stat(resolved)).isFile())throw Error("This track is no longer in your music folder.");
  await control("volume",volume,win);
  await control("load",pathToFileURL(resolved).href,win);
}
let queueBase="";
async function tick(){
  if(busy||!autoNext||!player||player.isDestroyed()||index<0)return;
  busy=true;
  try{
    const state=await control("state",null,owner);
    if(state.error){autoNext=false;return;}
    if(state.ended){
      if(index+1>=queue.length){autoNext=false;return;}
      await startFile(queue[index+1],queueBase,owner);index++;
    }
  }catch{autoNext=false;}
  finally{busy=false;}
}
async function run(command,win){
  if(!command)return null;
  if(busy)return reply(false,"I'm handling another music action. Try again in a moment.");
  busy=true;
  try{
    if(command.kind==="folder"){
      const opts={title:"Choose your local music folder",properties:["openDirectory"]};
      const choice=win&&!win.isDestroyed()?await dialog.showOpenDialog(win,opts):await dialog.showOpenDialog(opts);
      if(choice.canceled||!choice.filePaths[0])return reply(false,"Okay, I kept your current music folder.");
      const selected=await fs.realpath(choice.filePaths[0]);
      // Don't scan an entire drive by accident.
      if(selected===path.parse(selected).root)return reply(false,"Choose a music folder rather than an entire drive.");
      destroy();chosenRoot=selected;cached=null;
      await fs.writeFile(configPath(),JSON.stringify({folder:chosenRoot}),"utf8");
      const lib=await scan(true);return reply(true,"I found "+lib.files.length+" local tracks"+(lib.limited?" in my scan so far":"")+".");
    }
    if(["play","refresh","list"].includes(command.kind)){
      const lib=await scan(command.kind==="refresh");
      if(!lib.files.length)return reply(false,"I couldn't find songs in your music folder. Add audio files or say choose music folder.");
      if(command.kind==="refresh")return reply(true,"I found "+lib.files.length+" local tracks"+(lib.limited?" in my scan so far":"")+".");
      if(command.kind==="list")return reply(true,"I found "+lib.files.length+" tracks. Here are a few: "+lib.files.slice(0,5).map(title).join(", ")+".");
      let order=lib.files.slice(),selected=0;
      if(command.query){
        const found=matches(order,command.query);
        if(!found.length)return reply(false,"I couldn't find that song by filename in your local collection.");
        if(found.length>1)return reply(false,"I found several matches: "+found.slice(0,4).map(title).join(", ")+". Say play local followed by the more specific filename.");
        selected=order.indexOf(found[0]);
      }else{
        for(let i=order.length-1;i>0;i--){const j=Math.floor(Math.random()*(i+1));[order[i],order[j]]=[order[j],order[i]];}
      }
      autoNext=false;
      await startFile(order[selected],lib.base,win);
      queue=order;queueBase=lib.base;index=selected;autoNext=true;
      return reply(true,"Playing "+title(queue[index])+".");
    }
    if(command.kind==="volume"){
      if(command.value!==undefined&&(command.value<0||command.value>100))return reply(false,"Choose a music volume from zero to one hundred percent.");
      volume=Math.max(0,Math.min(1,command.value===undefined?volume+command.delta:command.value/100));
      if(player&&!player.isDestroyed())await control("volume",volume,win);
      return reply(true,"Music volume "+Math.round(volume*100)+" percent.");
    }
    if(index<0||!player||player.isDestroyed())return reply(false,"No local song is loaded. Say play local music first.");
    if(command.kind==="status"){
      const state=await control("state",null,win);
      return reply(true,(state.paused?"Loaded: ":"Playing ")+title(queue[index])+".");
    }
    if(command.kind==="stop"){
      autoNext=false;await control("stop",null,win);destroy();return reply(true,"I stopped the local music.");
    }
    if(command.kind==="toggle"){
      const state=await control("state",null,win);
      if(state.paused){
        await control("resume",null,win);
        autoNext=true;
        return reply(true,"Music resumed.");
      }
      autoNext=false;
      await control("pause",null,win);
      return reply(true,"Music paused.");
    }
    if(command.kind==="pause"){
      autoNext=false;await control("pause",null,win);return reply(true,"Music paused.");
    }
    if(command.kind==="resume"||command.kind==="restart"){
      await control(command.kind,null,win);autoNext=true;return reply(true,"Playing "+title(queue[index])+".");
    }
    if(command.kind==="next"||command.kind==="previous"){
      const next=(index+(command.kind==="next"?1:-1)+queue.length)%queue.length;
      autoNext=false;await startFile(queue[next],queueBase,win);index=next;autoNext=true;
      return reply(true,"Playing "+title(queue[index])+".");
    }
    return reply(false,"Unknown music action.");
  }catch(e){
    autoNext=false;
    console.warn("Serie local music:",String(e?.message||e).slice(0,180));
    return reply(false,"I couldn't complete the local music action. Check your music folder or try a supported audio file.");
  }finally{busy=false;}
}
module.exports={parse,run};
