// Serie action registry v1. All execution is implemented locally; no model-generated shell.
const fs=require("node:fs").promises;
const path=require("node:path").win32;
const {app,shell,clipboard}=require("electron");
const SITES={
  google:"https://www.google.com/", youtube:"https://www.youtube.com/",
  gmail:"https://mail.google.com/", github:"https://github.com/",
  chatgpt:"https://chatgpt.com/", reddit:"https://www.reddit.com/",
  wikipedia:"https://www.wikipedia.org/", amazon:"https://www.amazon.in/",
  flipkart:"https://www.flipkart.com/", spotify:"https://open.spotify.com/",
  instagram:"https://www.instagram.com/", linkedin:"https://www.linkedin.com/",
  whatsapp:"https://web.whatsapp.com/", maps:"https://maps.google.com/",
  "google maps":"https://maps.google.com/", "google drive":"https://drive.google.com/",
  discord:"https://discord.com/app", "discord web":"https://discord.com/app",
  facebook:"https://www.facebook.com/", messenger:"https://www.messenger.com/",
  telegram:"https://web.telegram.org/", "telegram web":"https://web.telegram.org/",
  x:"https://x.com/", twitter:"https://x.com/", netflix:"https://www.netflix.com/",
  "google classroom":"https://classroom.google.com/", "google docs":"https://docs.google.com/",
  "google sheets":"https://sheets.google.com/", outlook:"https://outlook.live.com/",
  "microsoft copilot":"https://copilot.microsoft.com/", gemini:"https://gemini.google.com/",
  groq:"https://groq.com/", "groq console":"https://console.groq.com/", canva:"https://www.canva.com/",
  stackoverflow:"https://stackoverflow.com/", "stack overflow":"https://stackoverflow.com/",
  "leetcode":"https://leetcode.com/", "geeks for geeks":"https://www.geeksforgeeks.org/",
  "geeksforgeeks":"https://www.geeksforgeeks.org/", "hackerrank":"https://www.hackerrank.com/"
};
const SPECIAL={desktop:"desktop",downloads:"downloads",documents:"documents",pictures:"pictures",music:"music",videos:"videos",home:"home"};
const FILE_EXT=new Set([".txt",".md",".pdf",".csv",".docx",".xlsx",".pptx",".rtf",".odt",".ods",".odp",".png",".jpg",".jpeg",".gif",".webp",".bmp",".mp3",".wav",".m4a",".mp4",".mkv",".avi",".mov"]);
const TYPES=new Set(["open_folder","open_file","list_folder","create_folder","reveal_file","copy_path","open_url","search_web","search_youtube","search_wikipedia","open_app"]);
let lastFolder=null;
// Serie natural folder commands v1
function clean(value) {
  return value.trim().replace(/^(?:(?:hey\s+)?(?:serie|siri)[,\s]+|please[,\s]+|(?:can|could|would|will) (?:you|u)\s+|i want you to\s+|i would like you to\s+|(?:no[,\s]+)?(?:i (?:said|meant|mean|asked(?: you)? to|told you to)|what i (?:said|meant) was)[,:\s]+|(?:and )?then\s+)+/i,"").replace(/\s+please[.!?]*$/i,"").trim();
}
function unquote(s){return s.trim().replace(/^["'](.+)["']$/,"$1").trim();}
function norm(s){return s.toLowerCase().replace(/[\s()]/g,"");}
function safePart(s){
  return !!s && s!=="." && s!==".." && s.length<=120 && !/[<>:"/\\|?*\x00-\x1f]/.test(s) && !/[. ]$/.test(s)
    && !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(s);
}
function validAbsolute(s){
  if(typeof s!=="string"||s.length>260||!/^[a-z]:[\\/]/i.test(s))return false;
  return s.slice(3).split(/[\\/]/).filter(Boolean).every(safePart);
}
function pathSpec(value) {
  if(typeof value!=="string")return null;
  const text=unquote(value).trim();
  if(validAbsolute(text))return path.normalize(text);
  const special=text.toLowerCase().replace(/^(?:my|the)\s+/,"").replace(/\s+folder$/,"");
  if(Object.hasOwn(SPECIAL,special))return "@"+special;
  if(/^(?:last|previous) (?:folder|directory)$/i.test(value.trim()))return "@last";
  let m=text.match(/^(?:(?:drive|disk)\s+([a-z])|([a-z])\s+(?:drive|disk)|([a-z]):?)$/i);
  if(m)return (m[1]||m[2]||m[3]).toUpperCase()+":\\";
  m=text.match(/^(.+?)\s+(?:from|in|on|under)\s+(?:(?:the\s+)?drive\s+([a-z])|([a-z])\s*(?:drive|disk)|([a-z]):)$/i);
  if(m&&safePart(unquote(m[1])))return (m[2]||m[3]||m[4]).toUpperCase()+":\\"+unquote(m[1]);
  m=text.match(/^(.+?)\s+(?:from|in|on|under)\s+(?:my\s+)?(desktop|downloads|documents|pictures|music|videos|home)$/i);
  if(m&&safePart(unquote(m[1])))return "@"+m[2].toLowerCase()+"\\"+unquote(m[1]);
  return null;
}
function safeSpec(s){
  if(validAbsolute(s))return true;
  if(typeof s!=="string")return false;
  const m=s.match(/^@(desktop|downloads|documents|pictures|music|videos|home|last)(?:\\(.+))?$/);
  return !!m&&(!m[2]||m[2].split("\\").every(safePart));
}
function urlFor(value){
  let s=unquote(value).replace(/[.!?,]+$/,"");
  const key=s.toLowerCase();
  if(Object.hasOwn(SITES,key))return SITES[key];
  if(!/^https?:\/\//i.test(s)){
    if(!/^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}(?::\d{1,5})?(?:[/?#].*)?$/i.test(s))return null;
    s="https://"+s;
  }
  try{
    const u=new URL(s);
    if(!["https:","http:"].includes(u.protocol)||!u.hostname||u.username||u.password||u.href.length>1500)return null;
    return u.href;
  }catch{return null;}
}
// Serie browser routing v1
const BROWSER_ALIASES={
  brave:"Brave","brave browser":"Brave",
  chrome:"Chrome","google chrome":"Chrome","chrome browser":"Chrome",
  edge:"Edge","microsoft edge":"Edge","edge browser":"Edge",
  firefox:"Firefox","mozilla firefox":"Firefox","firefox browser":"Firefox",
  browser:"default","default browser":"default"
};
const BROWSER_WORDS=Object.keys(BROWSER_ALIASES).sort((a,b)=>b.length-a.length).join("|").replace(/ /g,"\\s+");
const learnedSites=new Map();
function browserName(value){
  if(typeof value!=="string")return null;
  const key=value.toLowerCase().trim().replace(/\s+/g," ");
  return Object.hasOwn(BROWSER_ALIASES,key)?BROWSER_ALIASES[key]:null;
}
function webAction(type,target,browser){
  return {type,target,...(browser&&browser!=="default"?{browser}:{})};
}
function siteAddress(value){
  const text=unquote(value).trim();
  const known=learnedSites.get(text.toLowerCase());
  if(known)return known;
  // Recognize dictated domain names such as "example dot com".
  if(/^[a-z0-9-]+(?:\s+dot\s+[a-z0-9-]+)+$/i.test(text))
    return urlFor(text.replace(/\s+dot\s+/gi,"."));
  // Use the existing URL and site-alias validator.
  return urlFor(text);
}
// Serie speech repair v1
function speechLetters(value){
  return value.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]/g,"");
}
function speechSound(value){
  return speechLetters(value).replace(/ph/g,"f").replace(/gh/g,"g")
    .replace(/[ckq]/g,"k").replace(/[vf]/g,"f").replace(/[sz]/g,"s")
    .replace(/[aeiouy]/g,"").replace(/(.)\1+/g,"$1");
}
function speechMatch(value,entries){
  const input=speechLetters(value),sound=speechSound(value);
  // Short names are too ambiguous for approximate matching.
  if(input.length<4||input.length>60||sound.length<2)return null;
  const ranked=[];
  for(const entry of entries){
    const label=speechLetters(entry.label),key=speechSound(entry.label);
    if(!label||!key)continue;
    const letters=nameDistance(input,label),phonetic=nameDistance(sound,key);
    const similar=letters<=(input.length>=7?2:1)
      || (letters<=3&&phonetic===0)
      || (letters<=3&&phonetic<=1&&Math.min(sound.length,key.length)>=3&&Math.abs(sound.length-key.length)<=1);
    if(!similar)continue;
    ranked.push({...entry,score:letters*2+phonetic*3});
  }
  ranked.sort((a,b)=>a.score-b.score||a.label.localeCompare(b.label));
  const best=ranked[0];
  if(!best)return null;
  // Multiple aliases for the same site/browser are not multiple candidates.
  const alternative=ranked.find(item=>item.target!==best.target);
  return alternative&&alternative.score-best.score<2?null:best;
}
function speechSite(value){
  return speechMatch(value,[...Object.entries(SITES),...learnedSites.entries()].map(([label,target])=>({label,target})));
}
function speechBrowser(value){
  return speechMatch(value,Object.entries(BROWSER_ALIASES).filter(([,target])=>target!=="default").map(([label,target])=>({label,target})));
}
function webConfirmation(label,url,browser){
  const destination=browser&&browser!=="default"?browser:"your browser";
  return {clarify:"Did you mean open "+label+" in "+destination+"? Say yes or no.",
    pendingBrowser:{name:label,browser:browser||"default",suggestedUrl:url}};
}
function needWebsite(name,browser){
  const destination=browser&&browser!=="default"?browser:"your browser";
  return {clarify:"I heard "+name+" in "+destination+". Which website should I open? Tell me its name or address.",
    pendingBrowser:{name,browser:browser||"default",awaitingSite:true}};
}
function repairBrowserSpeech(value){
  const text=clean(value).replace(/[.!?]+$/,"").trim();
  const match=text.match(/^(.+?)\s+(?:in|on|using|with|through)\s+(?:the\s+)?([a-z][a-z ]{1,35})$/i);
  if(!match)return null;
  let name=match[1].trim();
  const verb=name.match(/^(?:open|go to|navigate to|visit|bring up|take me to|launch)\s+/i);
  if(verb)name=name.slice(verb[0].length).trim();
  name=name.replace(/^(?:the\s+)?(?:website|site)\s+/i,"").trim();
  // Never reinterpret statements, writing requests, search commands, private
  // filesystem paths, or ordinary questions as a website-opening instruction.
  if(!name||name.length>80||/[\\/:"\x00-\x1f]/.test(name)||
      /^(?:i|you|we|they|he|she|it|what|why|how|is|are|do|does|can|could|would|will|search|find|look up|write|type|create|close|delete|remove|install|use|using|switch|tell|show)\b/i.test(name)||
      /\b(?:file|folder|directory|drive|disk|password|secret|private|program|code|script|essay|article)\b/i.test(name))return null;
  const exactBrowser=browserName(match[2]);
  const approxBrowser=exactBrowser?null:speechBrowser(match[2]);
  const browser=exactBrowser||approxBrowser?.target;
  if(!browser)return null;
  const exactUrl=siteAddress(name);
  if(exactUrl&&exactBrowser&&verb)return null; // existing exact route wins
  const guess=exactUrl?null:speechSite(name);
  if(exactUrl||guess)return webConfirmation(exactUrl?name:guess.label,exactUrl||guess.target,browser);
  // A guessed browser alone is not enough evidence to intercept general chat.
  if(!exactBrowser)return null;
  if(!verb)return needWebsite(name,browser);
  return null; // existing explicit unknown-site search/address clarification
}
function browserCommand(value,firstOnly=false){
  const text=clean(value).replace(/[.!?]+$/,"").trim();
  let browser=null,request=text;
  const first=text.match(new RegExp("^(?:open|launch|start)\\s+(?:the\\s+)?("+BROWSER_WORDS+")\\s+(?:and then|then|and|to)\\s+(.+)$","i"));
  if(first){
    browser=browserName(first[1]);
    request=first[2];
    if(/\s+(?:and then|then)\s+/i.test(request))return null;
    if(!/^(?:open|go to|navigate to|visit|search|look up|find)\s+/i.test(request))request="open "+request;
  }else{
    if(firstOnly)return null;
    const suffix=text.match(new RegExp("^(.+?)\\s+(?:in|on|using|with|through)\\s+(?:the\\s+)?("+BROWSER_WORDS+")$","i"));
    if(suffix){request=suffix[1];browser=browserName(suffix[2]);}
  }
  let m=request.match(/^(?:search|look up|find)\s+(?:(?:on\s+)?(google|youtube|wikipedia|the web|web)(?:\s+for)?\s+|for\s+)?(.+)$/i);
  if(m&&browser){
    const q=m[2].trim(),engine=(m[1]||"google").toLowerCase();
    if(!q||q.length>300||/[\x00-\x1f]/.test(q))return {clarify:"What would you like me to search for?"};
    return webAction(engine==="youtube"?"search_youtube":engine==="wikipedia"?"search_wikipedia":"search_web",q,browser);
  }
  m=request.match(/^(?:open|go to|navigate to|visit|bring up|take me to|launch)\s+(.+)$/i);
  if(!m)return null;
  const explicitWebsite=/^(?:the\s+)?(?:website|site)\s+/i.test(m[1]);
  // Without a browser or an explicit website request, leave normal app and
  // folder routing unchanged. Only known/learned sites pass this branch.
  const name=m[1].trim().replace(/^(?:the\s+)?(?:website|site)\s+/i,"")
    .replace(/^(?:a\s+)?new tab\s+(?:for|to|with)\s+/i,"").trim();
  if(!browser&&!explicitWebsite&&!learnedSites.has(name.toLowerCase()))return null;
  if(/^(?:a\s+)?new tab$/i.test(name))return webAction("open_url",SITES.google,browser);
  if(!/^https?:\/\//i.test(name)&&FILE_EXT.has(path.extname(name).toLowerCase()))
    return {clarify:"Is that a website or a local file? Tell me the web address or full file path."};
  const url=siteAddress(name);
  if(url)return webAction("open_url",url,browser);
  if(/^(?:this|that|current|the current|the existing)\s+tab$/i.test(name))
    return {clarify:"Which website or address should I open? I can't switch existing tabs yet."};
  // Unknown targets may be app names or misheard websites. Never manufacture
  // a domain, silently pick a browser, or upload a local filesystem path.
  if(!/^[\p{L}\p{N}][\p{L}\p{N} .&'_-]{0,79}$/u.test(name)||
      /\b(?:folder|directory|drive|disk|file|password|secret|private)\b/i.test(name))
    return {clarify:"Tell me the website address, or ask me to open a local folder in File Explorer."};
  const possible=browser?speechSite(name):null;
  if(possible)return webConfirmation(possible.label,possible.target,browser);
  const inBrowser=browser&&browser!=="default"?" in "+browser:" in your browser";
  return {clarify:"I don't know the exact website for "+name+". Should I search for it"+inBrowser+", or can you tell me its web address? Say yes to search.",pendingBrowser:{name,browser:browser||"default"}};
}
function resolveBrowserFollowup(value,pending){
  if(!pending||typeof value!=="string"||value.length>1500)return null;
  const t=clean(value).replace(/[.!?]+$/,"").trim();
  if(/^(?:no|cancel|never mind|stop|nope)$/i.test(t))return {clarify:"Okay, I won't open it."};
  if(/^(?:yes|yeah|yep|sure|correct|go ahead|yes please|do it|that's right)$/i.test(t)){
    if(pending.suggestedUrl)return {actions:[webAction("open_url",pending.suggestedUrl,pending.browser)]};
    if(pending.awaitingSite)return needWebsite(pending.name,pending.browser);
    return {actions:[webAction("search_web",pending.name,pending.browser)]};
  }
  if(/^(?:search|search it|search for it)$/i.test(t))
    return {actions:[webAction("search_web",pending.name,pending.browser)]};
  const address=t.replace(/^(?:(?:no[,\s]+)?(?:the\s+)?(?:website|web address|address|url|link)\s+(?:is|was)\s+|(?:go to|open)\s+)/i,"").trim();
  // Accept explicitly supplied URLs or a dictated domain, not a guess.
  const url=siteAddress(address);
  if(url){
    const u=new URL(url);
    // Remember a clearly supplied mapping for this Electron session only.
    // Do not retain URLs containing potentially sensitive query or fragment data.
    if(!pending.awaitingSite&&!pending.suggestedUrl&&!u.search&&!u.hash&&learnedSites.size<100)learnedSites.set(pending.name.toLowerCase(),url);
    return {actions:[webAction("open_url",url,pending.browser)]};
  }
  if(pending.awaitingSite||pending.suggestedUrl){
    const guess=speechSite(address);
    if(guess)return webConfirmation(guess.label,guess.target,pending.browser);
  }
  return null;
}
// Serie Brave YouTube music v1
function youtubeMusic(value) {
  let text=clean(value).replace(/[.!?]+$/,"").trim();
  // Brave is the default; honor an explicitly requested supported browser.
  let browser="Brave";
  const suffix=text.match(/\s+(?:in|on|using|with|through)\s+(?:the\s+)?(brave(?: browser)?|chrome(?: browser)?|google chrome|(?:microsoft )?edge(?: browser)?|(?:mozilla )?firefox(?: browser)?)$/i);
  if(suffix){
    browser=browserName(suffix[1])||"Brave";
    text=text.slice(0,suffix.index).trim();
  }
  // User-supplied YouTube links use the normal website player.
  const supplied=text.match(/^(?:play|open|watch)\s+(https?:\/\/\S+)$/i);
  if(supplied){
    try{
      const u=new URL(supplied[1]);
      if(["www.youtube.com","youtube.com","m.youtube.com","youtu.be","music.youtube.com"].includes(u.hostname.toLowerCase())
          && !u.username&&!u.password&&!u.port&&u.href.length<=1500)
        return webAction("open_url",u.href,browser);
    }catch{}
    return null;
  }
  if(/^(?:open|launch|show)\s+(?:my\s+)?youtube music$/i.test(text))
    return webAction("open_url","https://music.youtube.com/",browser);
  if(/^(?:open|show|play)\s+my\s+(?:youtube\s+)?(?:playlists?|favou?rite songs)$/i.test(text))
    return webAction("open_url","https://www.youtube.com/feed/playlists",browser);
  let match=text.match(/^(?:search|find|look up)\s+(?:on\s+)?(?:youtube|you tube|yt)(?:\s+for)?\s+(.+)$/i);
  if(!match)match=text.match(/^(?:search|find|look up)\s+(?:for\s+)?(.+?)\s+(?:on|in)\s+(?:youtube|you tube|yt)$/i);
  let q;
  if(match)q=match[1].trim();
  else {
    match=text.match(/^(?:play|put on|put some|listen to)\s+(.+)$/i);
    if(!match){
      if(/^(?:play|put on|listen to)$/i.test(text))return {clarify:"Which song or playlist would you like me to find?"};
      return null;
    }
    q=match[1].trim().replace(/\s+(?:on|in|from)\s+(?:youtube|you tube|yt)$/i,"").trim();
    if(/^(?:it|this|that|this song|that song|the same song|the next song|next song|previous song|again|more|my favourite|my favorite)$/i.test(q))
      return {clarify:"Tell me the song or playlist name. I can't control existing Brave media tabs yet."};
    // Do not turn local file requests, games, avatar gestures or ordinary conversation into web searches.
    if(/^(?:with\b|a game\b|games?\b|chess\b|ludo\b|hand cricket\b|rock paper scissors\b|the role of\b|as\b|around\b)/i.test(q)
        || /\b(?:animation|gesture|vrma|local file|from (?:my|the) (?:computer|pc|laptop|music folder)|offline)\b/i.test(q)
        || /[a-z]:[\\/]|\.(?:mp3|wav|flac|m4a|mp4|vrma)$/i.test(q))return null;
    if(/^https?:\/\//i.test(q))return null;
    q=q.replace(/^(?:the\s+)?song\s+(?:called\s+|named\s+)?/i,"").replace(/^(?:some|a few)\s+/i,"").trim();
    if(/^music$/i.test(q))q="music playlist";
    if(/^(?:a|the|one|any|some)?\s*(?:song|songs|playlist)$/i.test(q))
      return {clarify:"What song, artist, or kind of music would you like?"};
  }
  if(!q||q.length>300||/[\x00-\x1f]/.test(q))return {clarify:"What song or playlist should I search for?"};
  return webAction("search_youtube",q,browser);
}

function one(value,matchApp,allowApp=false){
  const music=youtubeMusic(value);
  if(music)return music;
  const web=repairBrowserSpeech(value)||browserCommand(value);
  if(web)return web;
  const text=clean(value).replace(/[.!?]+$/,"").trim();
  if(/^(?:open|launch|start)\s+(?:the |my |default )?browser$/i.test(text))return {type:"open_url",target:SITES.google};
  if(/^(?:open|create)\s+(?:a\s+)?new tab$/i.test(text))return {type:"open_url",target:SITES.google};
  if(/^(?:open|switch to|close)\s+(?:this|that|current|the current|the existing)\s+tab$/i.test(text))
    return {clarify:"Tell me the website or URL you want to open. I can't control existing browser tabs yet."};
  let m=text.match(/^(?:search|look up|find)\s+(?:(?:on\s+)?(google|youtube|wikipedia|the web|web)(?:\s+for)?\s+|for\s+)?(.+)$/i);
  if(m&&!/\b(?:file|folder|directory|drive)\b/i.test(m[2])){
    const engine=(m[1]||"google").toLowerCase();
    const q=m[2].trim();
    if(q.length<=300)return {type:engine==="youtube"?"search_youtube":engine==="wikipedia"?"search_wikipedia":"search_web",target:q};
  }
  m=text.match(/^(?:create|make)\s+(?:a\s+)?(?:new\s+)?folder\s+(?:(?:called|named)\s+)?(.+?)\s+(?:in|on|under|from)\s+(.+)$/i);
  if(m){
    const parent=pathSpec(m[2]),name=unquote(m[1]);
    if(parent&&safePart(name))return {type:"create_folder",target:parent.replace(/\\$/,"")+"\\"+name};
    return {clarify:"Tell me the folder name and a location, such as Downloads or the D drive."};
  }
  m=text.match(/^(?:list|show|tell me)\s+(?:(?:me\s+)?(?:the\s+)?(?:files|contents|folders|items)\s+(?:in|inside|of)\s+)(.+)$/i);
  if(m){const target=pathSpec(m[1]);return target?{type:"list_folder",target}:{clarify:"Which folder should I list? Give me its path or drive."};}
  m=text.match(/^(?:copy|reveal|show)\s+(?:the\s+)?(?:path OF|path of|location of|file location of|containing folder of)\s+(.+)$/i);
  if(m){const target=pathSpec(m[1]);return target?{type:/^copy/i.test(text)?"copy_path":"reveal_file",target}:{clarify:"Give me the full file or folder path."};}
  m=text.match(/^(?:open|launch|start)\s+(?:the\s+)?(?:browser\s+and\s+)?(?:go to|navigate to|open)\s+(.+)$/i);
  if(m){const url=urlFor(m[1]);if(url)return {type:"open_url",target:url};}
  m=text.match(/^(?:open|go to|navigate to|visit|bring up|take me to|show me|launch)\s+(?:(?:a\s+)?new tab(?:\s+(?:for|to|with))?\s+|(?:this|the)\s+tab\s+|(?:the\s+)?(?:website|site)\s+)?(.+)$/i);
  if(!m)return null;
  let target=m[1].trim();
  const rootOnly=target.match(/^(?:(?:a|the|some)\s+)?(?:folder|directory)\s+(?:from|in|on|under)\s+(.+)$/i);
  if(rootOnly){
    const root=pathSpec(rootOnly[1]);
    if(root)return {clarify:"Which folder should I open there? Tell me its name.",pending:{root}};
  }
  if(allowApp&&matchApp){const matched=matchApp(target);if(matched)return {type:"open_app",target:matched.name};}
  const url=urlFor(target);
  if(url)return {type:"open_url",target:url};
  let mode="open_folder";
  if(/^file\s+/i.test(target)){mode="open_file";target=target.replace(/^file\s+/i,"");}
  else target=target.replace(/^(?:the\s+)?(?:folder|directory)\s+(?:(?:named|called)\s+)?/i,"");
  const spec=pathSpec(target);
  if(spec){
    // An explicitly named supported document file may be opened, never an executable.
    const extension=path.extname(spec).toLowerCase();
    if(mode==="open_folder"&&FILE_EXT.has(extension))mode="open_file";
    return {type:mode,target:spec};
  }
  if(allowApp&&matchApp){const matched=matchApp(target);if(matched)return {type:"open_app",target:matched.name};}
  if(/\b(?:folder|directory)\b/i.test(m[1]) && mode==="open_folder" && safePart(unquote(target)) && !/^(?:folder|directory|a folder|the folder|this folder|that folder)$/i.test(target))
    return {clarify:"Which drive or folder contains "+unquote(target)+"?",pending:{name:unquote(target)}};
  if(/\b(?:folder|directory|drive|disk|file)\b/i.test(m[1]) || /[a-z]:[\\/]/i.test(m[1]))
    return {clarify:"Please tell me the exact folder or file path and drive. I won't guess a file location."};
  return null;
}
function parseLocal(value,matchApp){
  if(typeof value!=="string"||value.length>1600)return null;
  if(!/\s+(?:and then|then)\s+/i.test(value)){
    const music=youtubeMusic(value);
    if(music)return music.clarify?music:{actions:[music]};
  }
  const text=clean(value);
  // Do not split dictation, drafting or document revision into independent commands.
  if(/^(?:write|writer|right|type|put|jot|dictate|draft|compose|generate|remove|delete|cut|edit)\b/i.test(text))return null;
  const browserFirst=browserCommand(text,true);
  if(browserFirst)return browserFirst.clarify?browserFirst:{actions:[browserFirst]};
  const parts=text.split(/\s+(?:and then|then)\s+/i);
  if(parts.length>1){
    if(parts.length>3)return {clarify:"I can handle up to three desktop actions at a time. Please split the request."};
    const tools=parts.map(p=>one(p,matchApp,true));
    if(tools.some(x=>!x||x.clarify))return {clarify:"I couldn't identify every step. Please give the actions separately, so I don't perform the wrong one."};
    return {actions:tools};
  }
  const specificWeb=repairBrowserSpeech(text)||browserCommand(text);
  if(specificWeb)return specificWeb.clarify?specificWeb:{actions:[specificWeb]};
  // Leave previously supported exact app opens on the original executor path.
  const directApp=text.match(/^(?:open|launch|start|bring up|pull up)\s+(.+?)[.!?]*$/i);
  if(directApp && matchApp?.(directApp[1]))return null;
  const parsed=one(text,matchApp);
  return parsed?(parsed.clarify?parsed:{actions:[parsed]}):null;
}
// Serie grounded folder choices v1
function spokenName(value){
  return norm(value.toLowerCase().replace(/\b(?:zero|one|won|two|too|to|three|four|for|five|six|seven|eight|ate|nine|ten)\b(?=\s*\)?$)/i,
    word=>({zero:"0",one:"1",won:"1",two:"2",too:"2",to:"2",three:"3",four:"4",for:"4",five:"5",six:"6",seven:"7",eight:"8",ate:"8",nine:"9",ten:"10"})[word.toLowerCase()]));
}
function nameDistance(a,b){
  let row=Array.from({length:b.length+1},(_,i)=>i);
  for(let i=1;i<=a.length;i++){
    const next=[i];
    for(let j=1;j<=b.length;j++)next[j]=Math.min(next[j-1]+1,row[j]+1,row[j-1]+(a[i-1]===b[j-1]?0:1));
    row=next;
  }
  return row[b.length];
}
async function folderChoices(spec,signal){
  // Only inspect the explicitly requested parent, never crawl a drive.
  try{
    const full=await expandSpec(spec);
    if(full===path.parse(full).root)return [];
    const parent=await resolveLocal(path.dirname(full));
    const query=spokenName(path.basename(full));
    if(query.length<3||query.length>120||!(await fs.stat(parent)).isDirectory())return [];
    const found=[];let n=0;
    const dir=await fs.opendir(parent);
    for await(const entry of dir){
      if(signal?.aborted||++n>1500)return [];
      if(!entry.isDirectory()||!safePart(entry.name))continue;
      const name=spokenName(entry.name);
      const distance=nameDistance(query,name);
      const limit=query.length>=9?2:query.length>=5?1:0;
      if(distance<=limit)found.push({name:entry.name,target:path.join(parent,entry.name),distance});
    }
    found.sort((a,b)=>a.distance-b.distance||a.name.localeCompare(b.name));
    // Don't dilute a homophone match with unrelated numbered folders.
    const exact=found.filter(item=>item.distance===0);
    return (exact.length?exact:found).slice(0,3).map(({name,target})=>({name,target}));
  }catch{return [];}
}
function resolveFolderFollowup(value,pending){
  if(!pending||typeof value!=="string"||value.length>160)return null;
  const t=clean(value).replace(/[.!?]+$/,"").trim();
  if(/^(?:no|cancel|never mind|stop|nope)$/i.test(t))return {clarify:"Okay, I won't open that folder."};
  if(Array.isArray(pending.choices)&&pending.choices.length){
    const items=pending.choices;
    const selection=t.match(/^(?:yes[,\s]+)?(?:the\s+)?(?:(?:option|number)\s+)?(1|2|3|one|two|too|three|first|second|third)(?:\s+(?:one|option|folder|please))?$/i);
    let choice=null;
    if(selection){
      const index=({one:1,two:2,too:2,three:3,first:1,second:2,third:3})[selection[1].toLowerCase()]||Number(selection[1]);
      choice=items[index-1]||null;
    }else if(items.length===1&&/^(?:yes|yeah|yep|correct|that's right|that one|go ahead|sure|yes please)$/i.test(t))choice=items[0];
    else {
      const named=t.replace(/^(?:the\s+)?folder(?:\s+name)?\s+(?:is|called|named)\s+/i,"");
      const matches=items.filter(item=>spokenName(item.name)===spokenName(named));
      if(matches.length===1)choice=matches[0];
    }
    if(choice&&safeSpec(choice.target))return {actions:[{type:"open_folder",target:choice.target}]};
    if(selection||/^(?:yes|yeah|yep|correct|sure|that one)$/i.test(t))
      return {clarify:"Please choose "+items.map((item,i)=>"option "+(i+1)+", "+item.name).join("; ")+".",pending:{choices:items},folderChoice:true};
    return null;
  }
  if(pending.name){
    const place=t.replace(/^(?:(?:it|the folder)\s+(?:is|was)\s+)?(?:(?:in|on|from|under)\s+)?(?:the\s+)?/i,"").trim();
    const root=pathSpec(place);
    if(root&&safeSpec(root)&&safePart(pending.name))return {actions:[{type:"open_folder",target:root.replace(/\\$/,"")+"\\"+pending.name}]};
    return null;
  }
  if(pending.root){
    const named=t.match(/^(?:the\s+)?folder(?:\s+name)?\s+(?:is|called|named)\s+(.+)$/i);
    const name=unquote(named?named[1]:t);
    if(safePart(name)&&safeSpec(pending.root)&&(named||/\bfolder\b|\d/i.test(name)))
      return {actions:[{type:"open_folder",target:pending.root.replace(/\\$/,"")+"\\"+name}]};
  }
  return null;
}
function candidate(value){
  if(typeof value!=="string"||value.length>140)return false;
  const t=clean(value);
  if(!/^[a-z0-9][a-z0-9 ,.!?'’-]{1,130}$/i.test(t))return false;
  if(/\b(?:password|secret|private|write|draft|essay|dictate|code|script|command|delete|remove|format|shutdown)\b/i.test(t))return false;
  return /^(?:open|go|navigate|visit|show|bring|take|launch|switch|find|search|look|list|make|create|copy|reveal|get)\b/i.test(t)
    && /\b(?:folder|directory|drive|disk|file|files|browser|tab|website|site|youtube|google|downloads|documents|desktop|pictures|music|videos|explorer|settings)\b/i.test(t);
}
function validatePlan(raw,matchApp){
  if(!Array.isArray(raw)||raw.length<1||raw.length>3)return null;
  const result=[];
  for(const item of raw){
    if(!item||typeof item!=="object"||!TYPES.has(item.type)||typeof item.target!=="string")return null;
    let target=item.target.trim();
    if(!target||target.length>1500)return null;
    if(item.type==="open_url"){target=urlFor(target);if(!target)return null;}
    else if(item.type.startsWith("search_")){if(target.length>300||/[\x00-\x1f]/.test(target))return null;}
    else if(item.type==="open_app"){const a=matchApp?.(target);if(!a)return null;target=a.name;}
    else {target=safeSpec(target)?target:pathSpec(target);if(!target||!safeSpec(target))return null;}
    let browser=null;
    if(item.browser!==undefined){
      if(item.type!=="open_url"&&!item.type.startsWith("search_"))return null;
      browser=browserName(item.browser);
      if(!browser)return null;
    }
    result.push(webAction(item.type,target,browser));
  }
  return result;
}
async function expandSpec(spec){
  if(!safeSpec(spec))throw Error("Invalid local path");
  if(!spec.startsWith("@"))return spec;
  const [head,...parts]=spec.slice(1).split("\\");
  const root=head==="last"?lastFolder:app.getPath(SPECIAL[head]);
  if(!root||!validAbsolute(root))throw Error("Folder location unavailable");
  return path.join(root,...parts);
}
async function resolveLocal(spec){
  let full=await expandSpec(spec);
  // Exact names first. For a spoken name like New folder 2, ignore only spaces
  // and parentheses, and only accept one unambiguous directory entry.
  try{await fs.stat(full);}
  catch{
    const root=path.parse(full).root;
    let cursor=root;
    for(const part of full.slice(root.length).split("\\").filter(Boolean)){
      const exact=path.join(cursor,part);
      try{await fs.stat(exact);cursor=exact;continue;}catch{}
      const matches=[];
      const dir=await fs.opendir(cursor);
      let n=0;
      for await(const e of dir){
        if(++n>1500)break;
        if(norm(e.name)===norm(part))matches.push(e.name);
      }
      if(n>1500||matches.length!==1)throw Error(matches.length>1?"Several names matched. Give me the exact path.":"I couldn't find that exact file or folder.");
      cursor=path.join(cursor,matches[0]);
    }
    full=cursor;
  }
  const actual=await fs.realpath(full);
  if(!validAbsolute(actual))throw Error("Only local Windows paths are supported");
  return actual;
}
function describe(actions){
  const labels={open_folder:"open folder",open_file:"open file",list_folder:"list folder",create_folder:"create folder",reveal_file:"show location",copy_path:"copy path",open_url:"open website",search_web:"search Google for",search_youtube:"search YouTube for",search_wikipedia:"search Wikipedia for",open_app:"open app"};
  return actions.map(a=>labels[a.type]+" "+a.target+(a.browser?" in "+a.browser:"")).join(", then ");
}
async function executePlan(actions,{matchApp,openApp,openBrowser,signal}){
  const plan=validatePlan(actions,matchApp);
  if(!plan)return {ok:false,message:"I couldn't validate that desktop action.",private:true};
  const messages=[];
  for(const action of plan){
    if(signal?.aborted)return {ok:false,message:"Okay, I stopped the remaining desktop actions.",private:true};
    try{
      const t=action.type;
      if(t==="open_app"){await openApp(action.target);messages.push("I opened "+action.target+".");continue;}
      if(t==="open_url"){
        if(action.browser)await openBrowser(action.browser,action.target);
        else await shell.openExternal(action.target);
        messages.push("I opened the website in "+(action.browser||"your browser")+".");continue;
      }
      if(t.startsWith("search_")){
        const q=encodeURIComponent(action.target);
        const url=t==="search_youtube"?"https://www.youtube.com/results?search_query="+q:t==="search_wikipedia"?"https://en.wikipedia.org/w/index.php?search="+q:"https://www.google.com/search?q="+q;
        if(action.browser)await openBrowser(action.browser,url);
        else await shell.openExternal(url);
        messages.push("I opened the search results"+(action.browser?" in "+action.browser:"")+".");continue;
      }
      if(t==="create_folder"){
        const full=await expandSpec(action.target),name=path.basename(full);
        if(!safePart(name)||full===path.parse(full).root)throw Error("Invalid folder name");
        const parent=await resolveLocal(path.dirname(full));
        if(!(await fs.stat(parent)).isDirectory())throw Error("Parent is not a folder");
        const target=path.join(parent,name);
        try{await fs.mkdir(target);}catch(e){if(e?.code==="EEXIST")throw Error("That folder already exists.");throw e;}
        messages.push("I created the folder.");continue;
      }
      let target;
      try { target=await resolveLocal(action.target); }
      catch(error){
        // Exact path resolution always wins. Suggestions are not actions.
        if(t==="open_folder"&&plan.length===1&&!signal?.aborted){
          const choices=await folderChoices(action.target,signal);
          if(choices.length&&!signal?.aborted){
            const message=choices.length===1
              ?"Did you mean "+choices[0].name+"? Say yes or no."
              :"Which folder did you mean? "+choices.map((item,i)=>"Option "+(i+1)+": "+item.name).join(". ")+". Say the option number.";
            return {ok:false,message,private:true,folderChoice:true,folderChoices:choices};
          }
        }
        throw error;
      }
      const info=await fs.stat(target);
      if(t==="copy_path"){clipboard.writeText(target);messages.push("I copied the path to your clipboard.");continue;}
      if(t==="reveal_file"){shell.showItemInFolder(target);messages.push("I showed its location in File Explorer.");continue;}
      if(t==="list_folder"){
        if(!info.isDirectory())throw Error("That location is not a folder.");
        const entries=[];let n=0;
        const dir=await fs.opendir(target);
        for await(const entry of dir){if(++n>8)break;entries.push(entry.name);}
        lastFolder=target;
        messages.push(entries.length?"I found "+entries.join(", ")+(n>8?", and more.":"."):"That folder is empty.");
        continue;
      }
      if(t==="open_folder"&&!info.isDirectory())throw Error("That location is not a folder.");
      if(t==="open_file"&&(!info.isFile()||!FILE_EXT.has(path.extname(target).toLowerCase())))throw Error("I only open supported document and media files, not programs or scripts.");
      const error=await shell.openPath(target);
      if(error)throw Error("Windows couldn't open that location.");
      if(info.isDirectory())lastFolder=target;
      messages.push(t==="open_folder"?"I opened the folder in File Explorer.":"I opened the file.");
    }catch(error){
      const safe=error instanceof Error&&["ENOENT","EACCES","EPERM"].includes(error.code)?"That location is missing or inaccessible.":String(error?.message||"I couldn't complete the action.").slice(0,160);
      return {ok:false,message:[...messages,safe].join(" "),private:true};
    }
  }
  return {ok:true,message:messages.join(" "),private:true};
}
module.exports={parseLocal,resolveFolderFollowup,resolveBrowserFollowup,candidate,validatePlan,describe,executePlan,pathSpec,urlFor};
