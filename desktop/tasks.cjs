// Local Windows command executor. No shell commands from model or user input.
const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { spawn, execFile } = require("node:child_process");
const { promisify } = require("node:util");
const exec = promisify(execFile);
const { app, dialog, shell } = require("electron");
// Serie extensible desktop actions v1
const actionTools = require("./action-tools.cjs");
// Serie offline music v1
const localMusic = require("./serie-local-music.cjs");

const apps = [
  { name: "Paint", aliases: ["paint", "ms paint", "mspaint"], system: "mspaint.exe", process: "mspaint" },
  { name: "Task Manager", aliases: ["task manager", "taskmgr"], system: "Taskmgr.exe", process: "Taskmgr" },
  { name: "Control Panel", aliases: ["control panel"], system: "control.exe" },
  { name: "Snipping Tool", aliases: ["snipping tool", "screenshot tool", "screen snip"], uri: "ms-screenclip:" },
  { name: "Microsoft Store", aliases: ["microsoft store", "windows store", "store"], uri: "ms-windows-store:" },
  { name: "Display Settings", aliases: ["display settings", "screen settings"], uri: "ms-settings:display" },
  { name: "Sound Settings", aliases: ["sound settings", "audio settings"], uri: "ms-settings:sound" },
  { name: "Wi-Fi Settings", aliases: ["wifi settings", "wi fi settings", "network settings"], uri: "ms-settings:network-wifi" },
  { name: "Bluetooth Settings", aliases: ["bluetooth settings", "bluetooth"], uri: "ms-settings:bluetooth" },
  { name: "Storage Settings", aliases: ["storage settings", "disk settings"], uri: "ms-settings:storagesense" },
  { name: "Windows Update", aliases: ["windows update", "update settings"], uri: "ms-settings:windowsupdate" },
  { name: "Notepad", aliases: ["notepad", "note pad"], system: "notepad.exe", process: "notepad" },
  { name: "Calculator", aliases: ["calculator", "calc"], system: "calc.exe", process: "CalculatorApp" },
  { name: "File Explorer", aliases: ["file explorer", "explorer", "files"], system: "explorer.exe" },
  { name: "Settings", aliases: ["settings", "windows settings"], uri: "ms-settings:" },
  { name: "VS Code", aliases: ["vs code", "vscode", "visual studio code", "code editor", "vs"],
    paths: [["LOCALAPPDATA","Programs","Microsoft VS Code","Code.exe"],["ProgramFiles","Microsoft VS Code","Code.exe"]],
    process: "Code" },
  { name: "Chrome", aliases: ["chrome", "google chrome"],
    paths: [["ProgramFiles","Google","Chrome","Application","chrome.exe"],["ProgramFiles(x86)","Google","Chrome","Application","chrome.exe"],["LOCALAPPDATA","Google","Chrome","Application","chrome.exe"]],
    process: "chrome" },
  { name: "Brave", aliases: ["brave", "brave browser"],
    paths: [["ProgramFiles","BraveSoftware","Brave-Browser","Application","brave.exe"],["ProgramFiles(x86)","BraveSoftware","Brave-Browser","Application","brave.exe"],["LOCALAPPDATA","BraveSoftware","Brave-Browser","Application","brave.exe"]],
    process: "brave" },
  { name: "Firefox", aliases: ["firefox", "mozilla firefox"],
    paths: [["ProgramFiles","Mozilla Firefox","firefox.exe"],["ProgramFiles(x86)","Mozilla Firefox","firefox.exe"],["LOCALAPPDATA","Programs","Mozilla Firefox","firefox.exe"]],
    process: "firefox" },
  { name: "Edge", aliases: ["edge", "microsoft edge"],
    paths: [["ProgramFiles(x86)","Microsoft","Edge","Application","msedge.exe"],["ProgramFiles","Microsoft","Edge","Application","msedge.exe"]],
    process: "msedge" },
];
// Resolve names only against the explicit list of supported Windows apps.
const normalizeApp = text => text.toLowerCase().replace(/[^a-z0-9]/g,"");
const appCorrections = {
  nodepad:"notepad", woodpad:"notepad", calculated:"calculator",
  calculater:"calculator", setting:"settings", visualstudiocoat:"vscode",
};
function distance(a,b) {
  let prev=Array.from({length:b.length+1},(_,i)=>i);
  for(let i=1;i<=a.length;i++){
    const next=[i];
    for(let j=1;j<=b.length;j++) next[j]=Math.min(
      next[j-1]+1,prev[j]+1,prev[j-1]+(a[i-1]===b[j-1]?0:1));
    prev=next;
  }
  return prev[b.length];
}
// Serie smart tasks v1
// Only user-confirmed short app-name corrections are remembered, never full utterances.
let learnedApps;
function aliasesFile() { return path.join(app.getPath("userData"), "serie-confirmed-apps.json"); }
function getLearnedApps() {
  if (learnedApps) return learnedApps;
  learnedApps = Object.create(null);
  try {
    const parsed = JSON.parse(fs.readFileSync(aliasesFile(), "utf8"));
    for (const [key, name] of Object.entries(parsed).slice(0, 50)) {
      if (/^[a-z0-9]{2,40}$/.test(key) && apps.some(a => a.name === name) && key !== "wordpad")
        learnedApps[key] = name;
    }
  } catch { /* first run or invalid cache */ }
  return learnedApps;
}
function rememberApp(query, target) {
  if (typeof query !== "string" || !target || !/^[a-z][a-z0-9 ]{1,40}$/i.test(query)) return;
  const key = normalizeApp(query);
  if (key === "wordpad" || /^(this|that|it|one|app|browser|your|unknown)$/.test(key)) return;
  if (apps.some(a => a.aliases.some(alias => normalizeApp(alias) === key))) return;
  const learned = getLearnedApps();
  learned[key] = target.name;
  const entries = Object.entries(learned).slice(-50);
  learnedApps = Object.assign(Object.create(null), Object.fromEntries(entries));
  try {
    fs.mkdirSync(path.dirname(aliasesFile()), {recursive:true});
    fs.writeFileSync(aliasesFile(), JSON.stringify(learnedApps, null, 2), "utf8");
  } catch { /* correction still works for this session */ }
}
function directAppMatch(query) {
  const q = normalizeApp(query);
  if (!q || q === "wordpad") return null;
  return apps.find(a => a.aliases.some(v => normalizeApp(v) === q))
    || apps.find(a => a.name === getLearnedApps()[q]) || null;
}
function appMatch(query) {
  let q=normalizeApp(query);
  if(!q || q==="wordpad") return null; // WordPad is a different app.
  q=Object.hasOwn(appCorrections,q)?appCorrections[q]:q;
  const exact=apps.find(a=>a.aliases.some(v=>normalizeApp(v)===q));
  if(exact) return exact;
  if(q.length<5) return null;
  const scores=apps.map(a=>({target:a,score:Math.min(...a.aliases.map(v=>distance(q,normalizeApp(v))))}))
    .sort((a,b)=>a.score-b.score);
  const limit=q.length>=8?2:1;
  return scores[0].score<=limit && scores[1].score>=scores[0].score+2?scores[0].target:null;
}
// Serie program writing v1
const LANG_FILES={"C":"main.c","C++":"main.cpp","Java":"Main.java","Python":"main.py","JavaScript":"main.js","TypeScript":"main.ts","C#":"Program.cs","Go":"main.go","Rust":"main.rs","Kotlin":"Main.kt","SQL":"query.sql","HTML":"index.html","CSS":"style.css","PHP":"main.php"};
function codingLanguage(value) {
  const t=value.trim();
  if(/(?:^|\s)(?:c\+\+|cpp|c plus plus)(?:\s|$|[.,!?])/i.test(t))return "C++";
  if(/(?:^|\s)(?:c#|c sharp)(?:\s|$|[.,!?])/i.test(t))return "C#";
  if(/\b(?:javascript|java script|js)\b/i.test(t))return "JavaScript";
  if(/\b(?:typescript|type script|ts)\b/i.test(t))return "TypeScript";
  if(/\bpython\b/i.test(t))return "Python";
  if(/\bjava\b/i.test(t))return "Java";
  if(/^(?:c|in c|using c|c language|c programming)[.!?]*$/i.test(t)||/\b(?:in|using|with)\s+c(?:\s|$|[.!?])|\bc\s+(?:program|code|language|programming)\b/i.test(t))return "C";
  if(/\b(?:golang|go language)\b|^(?:go|in go)$/i.test(t))return "Go";
  for(const l of ["Rust","Kotlin","SQL","HTML","CSS","PHP"])if(new RegExp("\\b"+l+"\\b","i").test(t))return l;
  return null;
}
function codeIntent(note,editor="Notepad") {
  if(typeof note!=="string" || /^\s*["'“‘]/.test(note))return null;
  if(!/\b(?:program(?:ming)?|code|function|algorithm|script)\b/i.test(note))return null;
  const request=note.trim().slice(0,800);
  const language=codingLanguage(request);
  if(language)return {kind:"code-draft",request,language,editor};
  return {kind:"clarify-code-language",request,editor};
}
function writingIntent(note) {
  // Quoted text is deliberately literal, not a writing instruction.
  const result=note.match(/^(?:(?:me|for me)\s+)?(?:(?:a|an|the)\s+)?((?:(?:short|long|structured|formal|informal|simple|brief|detailed|professional|friendly|well[- ]structured)\s+)*(?:essay|paragraph|story|poem|letter|email|article|report|summary|speech))\b(?:\s+([\s\S]*))?$/i);
  if(!result) return null;
  const genre=result[1].trim();
  const topic=(result[2] || "").trim().replace(/^(?:about|on|regarding)\s+/i,"");
  return !topic || /^(?:about|on|regarding|this|it|me)[.!?]?$/i.test(topic)
    ? {kind:"clarify-draft-topic",genre}
    : {kind:"draft-note",request:genre+" about "+topic};
}
function buildNote(note) {
  note=note.trim();
  if(!note || /^this[.!?]?$/i.test(note)) return {kind:"clarify-note"};
  const repeat=note.match(/^([\s\S]+?)\s+(\d+|one|two|three|four|five|six|seven|eight|nine|ten|twenty)\s+times[.!?]?$/i);
  if(repeat) {
    const words={one:1,two:2,three:3,four:4,five:5,six:6,seven:7,eight:8,nine:9,ten:10,twenty:20};
    const count=words[repeat[2].toLowerCase()] ?? Number(repeat[2]);
    const line=repeat[1].trim();
    if(!line || !Number.isInteger(count) || count<1 || count>100 || (line.length+2)*count>16000)
      return {kind:"clarify-repeat"};
    return {kind:"note",text:Array(count).fill(line).join("\r\n")};
  }
  return writingIntent(note) || codeIntent(note) || {kind:"note",text:note};
}
function cleanRequest(value) {
  let text=value.trim();
  for(let i=0;i<6;i++) text=text.replace(/^(?:(?:hey\s+)?(?:serie|siri)|please|(?:can|could|would|will) (?:you|u)|i want you to|i would like you to|(?:no[,\s]+)?(?:i (?:said|meant|mean|asked(?: you)? to|told you to)|what i (?:said|meant) was)|go ahead and|and then|then)[,:\s]+/i,"").trim();
  // Serie spoken writing fix v1
  // Speech recognition sometimes adds "I" before an imperative.
  // Restrict this repair to explicit document/code requests naming an editor.
  if (/^i\s+(?=(?:write|writer|right|draft|compose|generate|create|type)\b)/i.test(text)
      && /\b(?:essay|paragraph|story|poem|letter|email|article|report|summary|speech|program|code|function|algorithm|script)\b/i.test(text)
      && /\b(?:in|into|on)\s+(?:(?:the|a)\s+)?(?:notepad|note\s*pad|nodepad|woodpad|vs\s*code|vscode|visual studio code|vs)[.!?]*$/i.test(text)) {
    text=text.replace(/^i\s+/i,"");
  }
  return text;
}
// Serie writing context v1
function writingParts(text,previous=null){
  text=text.trim().replace(/[.!?]+$/,"").trim();
  // Strip only an actual writing verb, not arbitrary words inside the task.
  const verb=text.match(/^(?:write|writer|right|draft|compose|generate|create|type|put)\b[,\s]*/i);
  if(verb)text=text.slice(verb[0].length).trim();
  else if(!previous)return null;
  if(/^["'“‘]/.test(text))return null;
  if(previous && /^(?:no|nope|cancel|never mind|nevermind|stop)$/i.test(text))return {kind:"cancel-task"};
  if(verb && !text && !previous)return {kind:"clarify-writing",body:"",editor:null,question:"What should I write, and where?"};

  // Editor and task are independent slots. Do not send a local app name
  // to the code generator as part of its programming instructions.
  const slot=text.match(/\b(?:in|into|on)\s+(?:(?:the|a)\s+)?(notepad|note\s*pad|nodepad|woodpad|vs\s*code|vscode|visual studio code|vs)\b/i)
      || (previous ? text.match(/^(notepad|note\s*pad|nodepad|woodpad|vs\s*code|vscode|visual studio code|vs)$/i) : null);
  let editor=previous?.editor||null;
  if(slot){
    const target=directAppMatch(slot[1]);
    // Unknown editor aliases still go through the established confirmation path.
    if(!target || !["Notepad","VS Code"].includes(target.name))return null;
    editor=target.name;
    text=(text.slice(0,slot.index)+" "+text.slice(slot.index+slot[0].length)).replace(/\s+/g," ").trim();
    text=text.replace(/^(?:please|for me)\s+|\s+(?:please|for me)$/gi,"").trim();
  }
  let body=text;
  if(previous?.body){
    if(!body)body=previous.body;
    else if(!verb)body=previous.body+" "+body;
  }
  body=body.trim();
  const draft=writingIntent(body);
  const isCode=/\b(?:program(?:ming)?|code|function|algorithm|script)\b/i.test(body);
  const generated=!!draft||isCode;

  if(!previous){
    // A complete chat-only writing request remains ordinary chat.
    // Only handle generated content explicitly targeting an editor.
    if(!slot||!generated)return null;
  }else if(!slot&&!verb&&!generated){
    // Do not consume unrelated greetings as the next instruction.
    return null;
  }
  if(!body)return {kind:"clarify-writing",body:"",editor,question:"What should I write?"};
  if(!editor){
    if(!generated)return null;
    return {kind:"clarify-writing",body,editor:null,question:"Should I write it in Notepad or VS Code?"};
  }
  if(draft && editor==="Notepad")return draft;
  if(isCode && !draft){
    // A common speech-to-text homophone, limited to a clear arithmetic-code request.
    body=body.replace(/\b(add|multiply)\s+(?:to|too)\s+numbers?\b/gi,"$1 two numbers");
    const command=codeIntent(body,editor);
    if(!command)return null;
    const goal=body.replace(/^(?:(?:me|for me)\s+)?(?:(?:a|an|the)\s+)?/i,"")
      .replace(/\b(?:c\+\+|c#|c|java|python|javascript|typescript|go|rust|kotlin|sql|html|css|php)\s+(?=program|code|function|algorithm|script)/gi,"")
      .replace(/\b(?:in|using|with)\s+(?:c\+\+|c#|c|java|python|javascript|typescript|go|rust|kotlin|sql|html|css|php)\s*$/i,"").trim();
    if(/^(?:simple\s+|basic\s+)?(?:program|code|function|algorithm|script)$/i.test(goal))
      return {kind:"clarify-writing",body,editor,question:"What should the program do?"};
    return command;
  }
  // A previously requested note can contain literal text, but only once an
  // explicit supported editor was identified. Do not turn it into AI prose.
  if(previous && editor==="Notepad" && body)return buildNote(body);
  return null;
}
// Serie missing writing verb v1
const WRITING_EDITOR_REPLY=/^(?:(?:yes|yeah|yep|sure|no)[,\s]+)?(?:(?:in|into|on|use|using)\s+)?(?:the\s+)?(notepad|note\s*pad|nodepad|woodpad|vs\s*code|vscode|visual studio code|vs)(?:\s+please)?$/i;
function missingWritingVerb(text){
  text=text.trim().replace(/[.!?]+$/,"").trim();
  if(!text||text.length>800||/^["'“‘]/.test(text))return null;
  // A task-shaped noun phrase is not permission to write anything.
  // Questions and statements with other leading verbs stay ordinary chat.
  if(!/^(?:(?:a|an|the)\s+)?(?:(?:simple|basic|short|long|structured|formal|informal|detailed|brief|professional)\s+)*(?:(?:c\+\+|c#|c|java|python|javascript|typescript|go|rust|kotlin|sql|html|css|php)\s+)?(?:program|code|function|algorithm|script|essay|paragraph|story|poem|letter|email|article|report|summary|speech)\b/i.test(text))return null;
  const proposal=writingParts("write "+text,{body:"",editor:null});
  if(!proposal||!["code-draft","draft-note","clarify-draft-topic","clarify-code-language","clarify-writing"].includes(proposal.kind))return null;
  const editor=proposal.editor||(["draft-note","clarify-draft-topic"].includes(proposal.kind)?"Notepad":null);
  return {kind:"confirm-writing-fragment",proposal,raw:text,editor,
    question:editor?"Should I write that in "+editor+"? Say yes or no.":"Should I write that? If so, say Notepad or VS Code."};
}
function answerWritingFragment(text,pending){
  text=text.trim().replace(/[.!?]+$/,"").trim();
  if(/^(?:no|nope|cancel|never mind|nevermind|stop|not that)$/i.test(text))return {kind:"cancel-task"};
  if(/^(?:yes|yeah|yep|correct|sure|yes please|go ahead|do it|that's right)$/i.test(text))return pending.proposal;
  const selected=text.match(WRITING_EDITOR_REPLY);
  if(selected){
    const target=directAppMatch(selected[1]);
    if(!target||!["Notepad","VS Code"].includes(target.name))return {kind:"confirm-writing-fragment",...pending};
    const body=pending.raw.replace(/\b(?:in|into|on)\s+(?:(?:the|a)\s+)?(?:notepad|note\s*pad|nodepad|woodpad|vs\s*code|vscode|visual studio code|vs)\b/i," ").replace(/\s+/g," ").trim();
    const command=writingParts("write "+body,{body:"",editor:target.name});
    if(command)return command;
    return {kind:"clarify-writing",body,editor:null,question:"Should I write it in Notepad or VS Code?"};
  }
  return null;
}
function parseTask(value) {
  if(typeof value!=="string" || value.length>4000) return null;
  const text=cleanRequest(value);
  const flexible=writingParts(text);
  if(flexible)return flexible;
  // Parse the task verb and app slot separately from the note payload.
  // The note's wording is not sent to a model for correction.
  let m=text.match(/^(?:write|writer|right|type|put|jot|dictate|draft|compose|generate|create)[,\s]+(?:this\s+)?(?:in|into|on)\s+(?:(?:the|a)\s+)?([a-z][a-z ]{0,35}?)\s*[:,]\s*([\s\S]+)$/i);
  if(m) {
    const target=directAppMatch(m[1]);
    if(target?.name==="Notepad") return buildNote(m[2]);
    if(target?.name==="VS Code") return codeIntent(m[2],"VS Code") || {kind:"clarify-code-task",editor:"VS Code"};
    return {kind:"resolve-app",action:"note",query:m[1],note:m[2]};
  }
  m=text.match(/^(?:write|writer|right|type|put|jot|dictate|draft|compose|generate|create)[,\s]+([\s\S]+)\s+(?:in|into|on)\s+(?:(?:the|a)\s+)?([a-z][a-z ]{0,40}?)[.!?]?$/i);
  if(m) {
    const target=directAppMatch(m[2]);
    if(target?.name==="Notepad") return buildNote(m[1]);
    if(target?.name==="VS Code") return codeIntent(m[1],"VS Code") || {kind:"clarify-code-task",editor:"VS Code"};
    return {kind:"resolve-app",action:"note",query:m[2],note:m[1]};
  }
  m=text.match(/^(?:write|writer|right|type|put|jot|dictate|draft|compose|generate|create)[,\s]+(?:this\s+)?(?:in|into|on)\s+(?:(?:the|a)\s+)?((?:note\s*pad|node\s*pad|wood\s*pad))\b[.!?]?\s*([\s\S]*)$/i);
  if(m) return directAppMatch(m[1])?.name==="Notepad"
    ? buildNote(m[2]) : {kind:"resolve-app",action:"note",query:m[1],note:m[2]};
  m=text.match(/^(open|launch|start|bring up|pull up|close|shut down|exit)(?=$|[,\s.!?])[,\s.!?]*(.*)$/i);
  if(!m) return null;
  const action=/^(close|shut down|exit)$/i.test(m[1])?"close":"open";
  const query=m[2].trim().replace(/^(?:up\s+)?(?:(?:the|a|an|my)\s+)?/i,"")
    .replace(/(?:\s+(?:please|for me|now|app|application))+[.!?]*$/i,"").replace(/[,.!?]+$/,"").trim();
  if(!query || /^(this|it|that|app|browser|one)$/i.test(query)) return {kind:"clarify-app",action};
  // Do not reinterpret prose, paths, shell syntax, or questions as an app.
  if(!/^[a-z][a-z0-9 ]{0,55}$/i.test(query) || /^your (?:eyes|mouth|heart|hands)$/i.test(query)) return null;
  const target=directAppMatch(query);
  return target?{kind:action,target}:{kind:"resolve-app",action,query};
}

// Serie document follow-ups v1
let lastGeneratedDraft=null;
let lastDraftFocused=false;
// Serie local document editing v1
function parseParagraphEdit(value) {
  if(typeof value!=="string" || value.length>180) return null;
  const text=value.trim().replace(/^(?:(?:hey\s+)?(?:serie|siri)[,\s]+|please[,\s]+|(?:can|could|would|will) (?:you|u)\s+|i want you to\s+|now\s+|(?:and )?then\s+)+/i,"").replace(/[.!?]+$/,"").trim();
  const m=text.match(/^(?:remove|delete|cut|take out|omit)\s+(?:the\s+)?(first|last|final)\s+(?:(one|two|three|four|five|[1-5])\s+)?paragraphs?(?:\s+(?:from|of|in)\s+(?:it|that|this|(?:(?:the|my|that|this|last|latest|previous)\s+)?(?:article|essay|draft|document|report|story|note)))?(?:\s+please)?$/i);
  if(!m) return null;
  const counts={one:1,two:2,three:3,four:4,five:5};
  return {where:m[1].toLowerCase()==="first"?"first":"last",count:m[2]?(counts[m[2].toLowerCase()]||Number(m[2])):1};
}
function isDraftExpansion(value) {
  if(typeof value!=="string" || value.length>150) return false;
  const text=value.trim().replace(/^(?:(?:hey\s+)?(?:serie|siri)[,\s]+|please[,\s]+|(?:can|could|would|will) (?:you|u)\s+|i want you to\s+|i would like you to\s+|now\s+|(?:and )?then\s+)+/i,"").replace(/[.!?]+$/,"").trim();
  return /^(?:write|add|include|give|put)\s+(?:me\s+)?(?:(?:a bit|a little|some|even)\s+)?more(?:\s+(?:details?|information|content|paragraphs?|examples?|points?|sections?))?(?:\s+(?:on|about|to|in|into)\s+(?:that|this|it|(?:(?:the|my|that|this|last|previous)\s+)?(?:article|essay|draft|document|report|story)))?(?:\s+please)?$/i.test(text)
    || /^(?:expand|extend|continue|elaborate on)\s+(?:writing(?:\s+(?:it|that|this))?|it|that|this|(?:(?:the|my|that|this|last|previous)\s+)?(?:article|essay|draft|document|report|story))(?:\s+(?:a bit|a little|more|please))?$/i.test(text)
    || /^make\s+(?:it|that|this|(?:(?:the|my|that|this|last|previous)\s+)?(?:article|essay|draft|document|report|story))\s+(?:(?:a bit|a little|even)\s+)?(?:longer|more detailed)(?:\s+please)?$/i.test(text);
}
function mergeContinuation(original,extra) {
  const text=original.trim();
  const more=extra.trim();
  // Keep the original text unchanged; insert new material before a clear final conclusion.
  const blocks=text.split(/(\r?\n\s*\r?\n)/);
  let conclusion=-1;
  for(let i=blocks.length-1;i>=0;i-=2) {
    if(/^(?:#{1,6}\s*)?(?:\*{1,2})?(?:conclusion|in conclusion|to conclude|overall|in summary)\b/i.test(blocks[i].trim())) {
      conclusion=i;
      break;
    }
  }
  // Only use a conclusion near the end, not a similarly named section near the start.
  if(conclusion>0 && conclusion>=blocks.length-5)
    return blocks.slice(0,conclusion).join("")+more+"\n\n"+blocks.slice(conclusion).join("");
  return text+"\n\n"+more;
}
let pendingTask=null;
function readCommand(value) {
  const direct=parseTask(value);
  const previous=pendingTask;
  pendingTask=null;
  // An explicit expansion is not a new literal note in an app named "that".
  const hasPending=!!previous && Date.now()<=previous.until;
  if(hasPending && previous.writingFragment && typeof value==="string"){
    const answer=answerWritingFragment(cleanRequest(value),previous.writingFragment);
    if(answer){lastDraftFocused=false;return answer;}
  }
  if(hasPending && previous.writingRequest && typeof value==="string"){
    const continuation=writingParts(cleanRequest(value),previous.writingRequest);
    if(continuation){lastDraftFocused=false;return continuation;}
  }
  if(!hasPending) {
    const edit=parseParagraphEdit(value);
    if(edit) {
      if(!lastGeneratedDraft || Date.now()-lastGeneratedDraft.at>=1800000)
        return {kind:"no-document-for-edit"};
      const proposal={kind:"edit-draft-paragraph",document:lastGeneratedDraft,...edit};
      if(lastDraftFocused || /\b(?:article|essay|draft|document|report|story|note)\b/i.test(value)) return proposal;
      return {kind:"clarify-edit",proposal};
    }
  }
  if(!hasPending && isDraftExpansion(value)) {
    if(!lastGeneratedDraft || Date.now()-lastGeneratedDraft.at>=1800000) return null;
    const proposal={kind:"expand-draft",document:lastGeneratedDraft,request:value.trim()};
    if(lastDraftFocused || /\b(?:article|essay|draft|document|report|story)\b/i.test(value)) return proposal;
    return {kind:"clarify-expand",proposal};
  }
  if(direct) {
    lastDraftFocused=false;
    return direct;
  }
  if(!hasPending || typeof value!=="string") {
    lastDraftFocused=false;
    return typeof value==="string" ? missingWritingVerb(cleanRequest(value)) : null;
  }
  const text=cleanRequest(value).replace(/[.!?]+$/,"").trim();
  if(previous.proposal) {
    if(/^(yes|yeah|yep|correct|that one|do it|go ahead|sure|yes please|yeah sure)$/i.test(text)) {
      if(previous.learn) rememberApp(previous.learn.query, previous.learn.target);
      return previous.proposal;
    }
    if(/^(no|nope|cancel|not that|never mind)$/i.test(text)) return {kind:"cancel-task"};
    // An explicit correction is accepted only when it identifies a supported app.
    const correction=text.match(/^(?:no[, ]+)?(?:i meant|i mean|i said|actually|not that[, ]+i meant)\s+(.+)$/i);
    if(correction && previous.learn) {
      const corrected=directAppMatch(correction[1]);
      if(corrected && (previous.learn.action!=="note" || corrected.name==="Notepad")) {
        rememberApp(previous.learn.query,corrected);
        return previous.learn.action==="note"?previous.proposal:{kind:previous.learn.action,target:corrected};
      }
      if(previous.learn.action==="note") return {kind:"unsupported-note-editor"};
      return {kind:"clarify-app",action:previous.learn.action};
    }
    return null;
  }
  if(previous.codeTask || previous.codeEditor) {
    if(/^(no|nope|cancel|stop|stop it|never mind|nevermind)$/i.test(text))return {kind:"cancel-task"};
    if(previous.codeEditor) {
      const request=text.slice(0,800);
      const language=codingLanguage(request);
      return language?{kind:"code-draft",request,language,editor:previous.codeEditor}
        :{kind:"clarify-code-language",request,editor:previous.codeEditor};
    }
    const language=codingLanguage(text);
    return language?{kind:"code-draft",request:previous.codeTask.request,language,editor:previous.codeTask.editor}
      :{kind:"clarify-code-language",...previous.codeTask};
  }
  if(previous.draftTopic || previous.literalNote) {
    if(/^(no|nope|cancel|stop|stop it|never mind|nevermind)$/i.test(text)) return {kind:"cancel-task"};
    if(!text || text.length>1000) return null;
    if(previous.literalNote) return buildNote(text);
    return {kind:"draft-note",request:previous.draftTopic+" about "+text.replace(/^(?:about|on|regarding)\s+/i,"")};
  }
  if(previous.action && /^[a-z][a-z0-9 ]{1,40}$/i.test(text)) {
    const target=directAppMatch(text);
    if(target) return {kind:previous.action,target};
    if(text.split(/\s+/).length<=3)
      return {kind:"resolve-app",action:previous.action,query:text};
  }
  return null;
}
let activeIntent=null;
async function taskModel(kind,text,signal) {
  try {
    const response=await fetch("http://127.0.0.1:3000/api/desktop-intent",{
      method:"POST",headers:{"Content-Type":"application/json"},
      body:JSON.stringify({kind,text}),redirect:"error",
      signal:AbortSignal.any([signal,AbortSignal.timeout(kind==="draft"?37000:11500)])
    });
    if(!response.ok) return null;
    const result=await response.json();
    if(result.model) console.info("Serie task AI:", "ZenMux", result.model);
    return result;
  } catch { return null; }
}
function intentCandidate(value) {
  if(typeof value!=="string" || value.length>140) return false;
  const text=cleanRequest(value).trim();
  // Never send dictation, literal note payloads, ordinary chat, or shell/path syntax.
  if(!/^[a-z][a-z0-9 ,.!?'’-]{1,110}$/i.test(text)) return false;
  if(/\b(?:write|writer|right|type|put|jot|dictate|draft|compose|generate|create|note|essay|password|secret)\b/i.test(text)) return false;
  if(/\byour\b/i.test(text)) return false;
  return /^(?:get|show|bring|pull|switch to|go to|run|load|fire up|can you|could you)\b/i.test(text)
    && (/\b(?:app|application|browser|window|chrome|brave|edge|calculator|calc|explorer|notepad|settings|vscode|vs code)\b/i.test(text)
        || (/^(?:get|bring|pull|fire up|run|load)\b/i.test(text) && text.split(/\s+/).length<=5));
}
async function interpretAppRequest(value,signal) {
  const result=await taskModel("intent",cleanRequest(value),signal);
  if(signal.aborted || !result || !["open","close"].includes(result.action)) return null;
  const target=apps.find(a=>a.name===result.app);
  return target?{kind:result.action,target}:null;
}
async function suggestApp(query,action,signal) {
  // Ask local Qwen only about the ambiguous app name, not the private note.
  // The result is a suggestion, never permission to run a command.
  if(query.length>60 || !/^[a-z][a-z0-9 ]*$/i.test(query)) return null;
  const result=await taskModel("app",query,signal);
  if(signal.aborted) return null;
  const cloudTarget=apps.find(a=>a.name===result?.app);
  if(cloudTarget && (action!=="note" || cloudTarget.name==="Notepad")) return cloudTarget;
  try {
    const response=await fetch("http://127.0.0.1:11434/api/chat",{
      method:"POST",headers:{"Content-Type":"application/json"},
      body:JSON.stringify({
        model:"qwen2.5:0.5b",stream:false,format:"json",keep_alive:"5m",
        options:{num_ctx:512,num_predict:32,temperature:0},
        messages:[{role:"system",content:"Resolve a possibly misheard Windows application name. Reply with JSON {\"app\":\"Name\"}. Allowed names: Notepad, Calculator, File Explorer, Settings, VS Code, Chrome, Brave, Edge. If unclear or not listed, use an empty app. Never invent an app."},
          {role:"user",content:query}]
      }),signal:AbortSignal.any([signal,AbortSignal.timeout(5000)]),redirect:"error"
    });
    if(!response.ok) return null;
    const json=await response.json();
    const obj=JSON.parse(json.message?.content || "{}");
    const target=apps.find(a=>typeof obj.app==="string" && normalizeApp(obj.app)===normalizeApp(a.name));
    if(action==="note" && target?.name!=="Notepad") return null;
    return target || null;
  } catch {return null;}
}
function systemExe(name) {
  return path.join(process.env.SystemRoot || "C:\\Windows", "System32", name);
}
function executable(target) {
  if (target.system) return systemExe(target.system);
  for (const [root,...rest] of target.paths || []) {
    if (!process.env[root]) continue;
    const candidate = path.join(process.env[root], ...rest);
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}
function launch(file, args = []) {
  return new Promise((resolve, reject) => {
    const child = spawn(file, args, { detached: true, stdio: "ignore", windowsHide: false, shell: false });
    child.once("error", reject);
    child.once("spawn", () => { child.unref(); resolve(); });
  });
}
let activeDraft=null;
function cancelDraft(clearPending=false) {
  if(clearPending) pendingTask=null;
  activeDraft?.abort();
  activeIntent?.abort();
}
async function generateDraft(request, controller) {
  // Only an explicit document-writing topic is sent, never literal dictation.
  const cloud=await taskModel("draft",request.slice(0,1000),controller.signal);
  if(controller.signal.aborted) throw new Error("Draft cancelled");
  if(typeof cloud?.text==="string" && cloud.text.trim())
    return {text:cloud.text.slice(0,10000),truncated:cloud.truncated===true};
  const response=await fetch("http://127.0.0.1:11434/api/chat",{
    method:"POST",headers:{"Content-Type":"application/json"},
    body:JSON.stringify({
      model:"qwen2.5:0.5b",stream:false,keep_alive:"5m",
      options:{num_ctx:1536,num_predict:500,temperature:0.55},
      messages:[
        {role:"system",content:"You are a document writing tool. Write the requested original document directly, in plain text. Do not chat or include AI/personality/mood tags. For an essay or report use a title, introduction, clearly organized body and conclusion. For other genres follow their usual form. Aim for 150-230 words unless a shorter length is requested. Do not invent citations. Do not output shell commands or instructions to run computer actions. If the request starts CONTINUE_DOCUMENT, output only additional substantive sections and paragraphs, not a full new document or repeated introduction or conclusion. If the request starts CODE_DOCUMENT, return only complete source code in the requested programming language, without Markdown fences or explanatory prose. Java source must use Main with no package."},
        {role:"user",content:"Draft this document: "+request.slice(0,1000)}
      ]
    }),signal:AbortSignal.any([controller.signal,AbortSignal.timeout(60000)]),redirect:"error"
  });
  if(!response.ok) throw new Error("Local Qwen HTTP "+response.status);
  const json=await response.json();
  const text=typeof json.message?.content==="string"?json.message.content.trim():"";
  if(!text || json.error) throw new Error("Qwen returned no draft");
  return {text:text.slice(0,10000),truncated:json.done_reason==="length" || text.length>10000};
}
async function writeNewCode(text,language,editor) {
  const name=LANG_FILES[language];
  if(!name)throw Error("Unsupported programming language");
  // Store each program in its own new folder; never modify an existing project.
  const folder=path.join(app.getPath("documents"),"Serie Code","Program-"+new Date().toISOString().slice(0,10)+"-"+randomUUID().slice(0,8));
  await fs.promises.mkdir(folder,{recursive:true});
  const filename=path.join(folder,name);
  const code=text.trim().replace(/^```[a-z0-9+#_-]*\s*\r?\n/i,"").replace(/\r?\n```\s*$/,"").trim();
  if(!code)throw Error("No code returned");
  await fs.promises.writeFile(filename,code.replace(/\r?\n/g,"\r\n")+"\r\n",{encoding:"utf8",flag:"wx"});
  try{
    const editorFile=editor==="VS Code"?executable(apps.find(a=>a.name==="VS Code")):systemExe("notepad.exe");
    if(!editorFile)return false;
    await launch(editorFile,[filename]);
    return true;
  }catch{return false;}
}
async function writeNewNote(text) {
  const folder=path.join(app.getPath("documents"),"Serie Notes");
  await fs.promises.mkdir(folder,{recursive:true});
  const filename=path.join(folder,"Note-"+new Date().toISOString().slice(0,10)+"-"+randomUUID().slice(0,8)+".txt");
  await fs.promises.writeFile(filename,text.replace(/\r?\n/g,"\r\n")+"\r\n",{encoding:"utf8",flag:"wx"});
  try { await launch(systemExe("notepad.exe"),[filename]); return true; }
  catch {return false;}
}
let working = false;
async function runTask(value, win) {
  const musicCommand = localMusic.parse(value);
  if (musicCommand) {
    if (process.platform !== "win32") return {ok:false,message:"Local music is configured for Windows."};
    return localMusic.run(musicCommand, win);
  }
  if (working) return { ok:false, message:"One moment, I'm already handling a desktop task." };
  // Existing document commands, confirmations and direct app actions are retained.
  const pendingFolder=pendingTask?.folderAction && Date.now()<=pendingTask.until ? pendingTask.folderAction : null;
  // Serie browser routing v1
  const pendingBrowser=pendingTask?.browserRequest && Date.now()<=pendingTask.until ? pendingTask.browserRequest : null;
  const localPlan=actionTools.parseLocal(value,directAppMatch) || actionTools.resolveBrowserFollowup(value,pendingBrowser) || actionTools.resolveFolderFollowup(value,pendingFolder);
  let command;
  if(localPlan) {
    pendingTask=null;
    if(typeof lastDraftFocused!=="undefined") lastDraftFocused=false;
    if(localPlan.clarify) {
      if(localPlan.pendingBrowser) pendingTask={browserRequest:localPlan.pendingBrowser,until:Date.now()+60000};
      else if(localPlan.pending) pendingTask={folderAction:localPlan.pending,until:Date.now()+45000};
      return {ok:false,message:localPlan.clarify,private:true,folderChoice:localPlan.folderChoice===true||!!localPlan.pendingBrowser};
    }
    command={kind:"tool-plan",actions:localPlan.actions};
  } else command=readCommand(value);
  const planCandidate=(!command || (command.kind==="resolve-app"&&command.action==="open")) && actionTools.candidate(value);
  if (!command && !intentCandidate(value) && !planCandidate) return null;
  if (process.platform !== "win32") return { ok: false, message:"These desktop commands require Windows." };
  working = true;
  try {
    // For an ambiguous new action ask the cloud planner, validate its tool names/arguments,
    // and require a second explicit user confirmation before any action.
    if(planCandidate) {
      const controller=new AbortController();
      activeIntent=controller;
      let suggestion;
      try { suggestion=await taskModel("plan",value,controller.signal); }
      finally { if(activeIntent===controller) activeIntent=null; }
      if(controller.signal.aborted) return {ok:false,message:"Okay, I stopped."};
      const actions=actionTools.validatePlan(suggestion?.actions,directAppMatch);
      if(actions) {
        pendingTask={proposal:{kind:"tool-plan",actions},until:Date.now()+45000};
        return {ok:false,message:"Should I "+actionTools.describe(actions)+"? Say yes or no.",private:true};
      }
      if(!command) return {ok:false,message:"I'm not sure which desktop action you mean. Tell me the app, website, or folder path.",private:true};
    }
    if(command?.kind==="tool-plan") {
      const controller=new AbortController();
      activeIntent=controller;
      try {
        // Serie grounded folder choices v1
        const result=await actionTools.executePlan(command.actions,{
          matchApp:directAppMatch,signal:controller.signal,
          openBrowser:async (name,url)=>{
            const target=apps.find(a=>a.name===name&&["Brave","Chrome","Edge","Firefox"].includes(a.name));
            if(!target)throw Error("That browser is not supported.");
            const parsed=new URL(url);
            if(!["http:","https:"].includes(parsed.protocol)||parsed.username||parsed.password)throw Error("Invalid website address.");
            const file=executable(target);
            if(!file)throw Error("I couldn't find "+name+". Is it installed?");
            // Fixed executable; URL is one argument, never shell code.
            await launch(file,[parsed.href]);
          },
          openApp:async name=>{
            const target=apps.find(a=>a.name===name);
            if(!target)throw Error("That app is not supported.");
            if(target.uri)await shell.openExternal(target.uri);
            else {
              const file=executable(target);
              if(!file)throw Error("I couldn't find that app in its usual installation folders.");
              await launch(file);
            }
          }
        });
        if(!controller.signal.aborted&&Array.isArray(result.folderChoices)&&result.folderChoices.length)
          pendingTask={folderAction:{choices:result.folderChoices},until:Date.now()+60000};
        return result;
      } finally { if(activeIntent===controller) activeIntent=null; }
    }
    if(!command) {
      const controller=new AbortController();
      activeIntent=controller;
      try { command=await interpretAppRequest(value,controller.signal); }
      finally { if(activeIntent===controller) activeIntent=null; }
      if(controller.signal.aborted) return {ok:false,message:"Okay, I stopped."};
      if(!command) return null;
      pendingTask={proposal:command,until:Date.now()+45000};
      return {ok:false,message:"Did you want me to "+command.kind+" "+command.target.name+", sweetheart? Say yes or no."};
    }
    if (command.kind === "cancel-task")
      return {ok:false,message:"Okay, I won't do that."};
    if (command.kind === "clarify-app") {
      pendingTask = {action:command.action || "open",until:Date.now()+30000};
      return {ok:false,message:"Which app do you mean? Tell me its name."};
    }
    if (command.kind === "resolve-app") {
      // For a writing request, Notepad is currently the only supported editor.
      // Ask rather than silently treating an unknown path or app as Notepad.
      let target = command.action === "note"
        ? apps.find(a=>a.name==="Notepad")
        : appMatch(command.query);
      if(!target) {
        const controller=new AbortController();
        activeIntent=controller;
        try { target=await suggestApp(command.query,command.action,controller.signal); }
        finally { if(activeIntent===controller) activeIntent=null; }
        if(controller.signal.aborted) return {ok:false,message:"Okay, I stopped."};
      }
      if (!target) {
        if (command.action !== "note") pendingTask={action:command.action,until:Date.now()+45000};
        return {ok:false,message:"I couldn't identify that app. Please tell me its name again."};
      }
      const proposal=command.action==="note"?buildNote(command.note):{kind:command.action,target};
      pendingTask={proposal,learn:{query:command.query,target,action:command.action},until:Date.now()+45000};
      return {ok:false,message:"Did you mean "+target.name+", sweetheart? Say yes or no."};
    }
    if (command.kind === "unsupported-note-editor")
      return {ok:false,message:"I can write local notes in Notepad, but that editor is not supported."};
    if (command.kind === "clarify-repeat")
      return {ok:false,message:"Please ask for between one and one hundred repetitions, with shorter text."};
    if (command.kind === "clarify-note") {
      pendingTask={literalNote:true,until:Date.now()+60000};
      return {ok:false,message:"Of course. Tell me what you want me to write in Notepad."};
    }
    if(command.kind==="confirm-writing-fragment"){
      const {proposal,raw,editor,question}=command;
      pendingTask={writingFragment:{proposal,raw,editor,question},until:Date.now()+60000};
      return {ok:false,message:question};
    }
    if(command.kind==="clarify-writing"){
      pendingTask={writingRequest:{body:command.body,editor:command.editor},until:Date.now()+60000};
      return {ok:false,message:command.question};
    }
    if(command.kind==="clarify-code-task"){
      pendingTask={codeEditor:command.editor,until:Date.now()+60000};
      return {ok:false,message:"What program should I write, and in which language?"};
    }
    if(command.kind==="clarify-code-language"){
      pendingTask={codeTask:{request:command.request,editor:command.editor},until:Date.now()+60000};
      return {ok:false,message:"Which programming language should I use? C, C++, Java, Python, or another supported language?"};
    }
    if(command.kind==="code-draft"){
      const controller=new AbortController();
      activeDraft=controller;
      try{
        const request=("CODE_DOCUMENT: Language: "+command.language+". Filename: "+LANG_FILES[command.language]+". Task: "+command.request+
          ". Output complete valid source code only, no Markdown fences or explanatory prose. If Java, use class Main with no package.").slice(0,1000);
        const draft=await generateDraft(request,controller);
        if(controller.signal.aborted)return {ok:false,message:"Okay, I stopped writing."};
        const opened=await writeNewCode(draft.text,command.language,command.editor);
        // A code file is not the earlier article; don't accidentally edit the previous article.
        if(typeof lastGeneratedDraft!=="undefined"){lastGeneratedDraft=null;lastDraftFocused=false;}
        if(!opened)return {ok:false,message:"I saved the source file in Documents, Serie Code, but couldn't open the editor."};
        return {ok:true,message:draft.truncated?"I opened your "+command.language+" code in "+command.editor+". The output may need finishing.":"Your "+command.language+" program is ready. I've opened the source file in "+command.editor+"."};
      }catch(error){
        if(controller.signal.aborted)return {ok:false,message:"Okay, I stopped writing."};
        console.warn("Serie code draft failed:",error?.message||String(error));
        return {ok:false,message:"Sorry, I couldn't generate or save that source file."};
      }finally{if(activeDraft===controller)activeDraft=null;}
    }
    if (command.kind === "clarify-draft-topic") {
      pendingTask={draftTopic:command.genre,until:Date.now()+60000};
      return {ok:false,message:"What topic should I write about?"};
    }
    if(command.kind==="no-document-for-edit")
      return {ok:false,message:"I don't have a recent generated document to edit in this session. Ask me to write a new one first."};
    if(command.kind==="clarify-edit") {
      pendingTask={proposal:command.proposal,until:Date.now()+45000};
      return {ok:false,message:"Do you mean edit the latest document I opened in Notepad? Say yes or no."};
    }
    if(command.kind==="edit-draft-paragraph") {
      // Editing is deterministic and local. Never modify an existing file or send this edit to AI.
      if(command.document!==lastGeneratedDraft)
        return {ok:false,message:"The current document changed. Please repeat the edit request."};
      const original=command.document;
      const blocks=original.text.trim().split(/\r?\n[ \t]*(?:\r?\n)+/).filter(x=>x.trim());
      const count=command.count;
      if(!Number.isInteger(count) || count<1 || count>5 || blocks.length<=count)
        return {ok:false,message:"I couldn't safely identify enough separate paragraphs to remove. Your document is unchanged."};
      const retained=command.where==="first"?blocks.slice(count):blocks.slice(0,-count);
      const text=retained.join("\n\n");
      const opened=await writeNewNote(text);
      lastGeneratedDraft={request:original.request,text,at:Date.now()};
      lastDraftFocused=true;
      const description=(count===1?"the "+command.where+" paragraph":"the "+command.where+" "+count+" paragraphs");
      return opened
        ? {ok:true,message:"I removed "+description+" from the latest document and opened an edited copy in Notepad. Your original is safe."}
        : {ok:false,message:"I saved the edited copy in Documents, Serie Notes, but couldn't open Notepad."};
    }
    if (command.kind === "clarify-expand") {
      pendingTask={proposal:command.proposal,until:Date.now()+45000};
      return {ok:false,message:"Do you mean expand the last document in Notepad, sweetheart? Say yes or no."};
    }
    if(command.kind === "expand-draft" || command.kind === "draft-note") {
      const expanding=command.kind==="expand-draft";
      const previous=expanding?command.document:null;
      if(expanding && (!previous || previous.text.length>=18000))
        return {ok:false,message:"That document is at my current writing limit. I can create a separate continuation instead."};
      const request=expanding
        ? ("CONTINUE_DOCUMENT: Topic: "+previous.request.slice(0,200)+
           ". User wants: "+command.request.slice(0,100)+
           ". Write only new substantive material, with new details and examples; no repeated introduction or conclusion. Previous generated excerpt: "+previous.text.slice(-440)).slice(0,1000)
        : command.request;
      const controller=new AbortController();
      activeDraft=controller;
      let draft;
      try {
        draft=await generateDraft(request,controller);
      } catch(error) {
        if(controller.signal.aborted) return {ok:false,message:"Okay, I stopped writing."};
        console.warn("Serie draft failed:",error?.message || String(error));
        return {ok:false,message:"I couldn't generate the draft. My cloud writing assistant and local fallback did not return a document."};
      } finally {
        if(activeDraft===controller) activeDraft=null;
      }
      if(controller.signal.aborted) return {ok:false,message:"Okay, I stopped writing."};
      const fullText=expanding?mergeContinuation(previous.text,draft.text):draft.text;
      if(fullText.length>24000) return {ok:false,message:"That expansion would exceed my document size limit. I left the original untouched."};
      const opened=await writeNewNote(fullText);
      lastGeneratedDraft={request:expanding?previous.request:command.request,text:fullText,at:Date.now()};
      lastDraftFocused=true;
      if(!opened) return {ok:false,message:"I saved the "+(expanding?"expanded copy":"draft")+" in Documents, Serie Notes, but couldn't open Notepad."};
      if(expanding) return {ok:true,message:draft.truncated
        ?"I opened an expanded copy in Notepad. My new section reached its writing limit. Your original is safe."
        :"I opened an expanded copy in Notepad with more detail. Your original is safe."};
      return {ok:true,message:draft.truncated
        ?"I opened the draft in Notepad. It reached my writing length limit, so it may need finishing."
        :"Your draft is ready. I've opened it in Notepad for you."};
    }
    if (command.kind === "note") {
      if (!command.text) return {ok:false,message:"What should I write?"};
      const folder = path.join(app.getPath("documents"), "Serie Notes");
      await fs.promises.mkdir(folder, { recursive: true });
      const filename = path.join(folder, "Note-" + new Date().toISOString().slice(0,10) + "-" + randomUUID().slice(0,8) + ".txt");
      await fs.promises.writeFile(filename, command.text + "\r\n", {encoding:"utf8", flag:"wx"});
      try { await launch(systemExe("notepad.exe"), [filename]); }
      catch { return {ok:false,message:"I saved your note in Documents, Serie Notes, but couldn't open Notepad."}; }
      return {ok:true,message:"There you go! I wrote a new note and opened it in Notepad."};
    }
    const target = command.target;
    if (command.kind === "open") {
      if (target.uri) await shell.openExternal(target.uri);
      else {
        const file = executable(target);
        if (!file) return {ok:false,message:"I couldn't find " + target.name + " in its usual installation folders."};
        await launch(file);
      }
      return {ok:true,message:"I sent the request to open " + target.name + "."};
    }
    if (!target.process)
      return {ok:false,message:"I can open " + target.name + ", but closing it isn't supported yet."};
    // Confirm potentially disruptive closes even when the input came from voice.
    const response = await dialog.showMessageBox(win, {
      type:"question", title:"Close " + target.name + "?",
      message:"Close " + target.name + "?", detail:"This asks its open windows to close normally. Save your work if prompted.",
      buttons:["Cancel","Close"], defaultId:0, cancelId:0, noLink:true
    });
    if (response.response !== 1) return {ok:false,message:"Alright, I'll leave it open."};
    // The only embedded name is an internal constant, never user or model text.
    const script = "$n=0; Get-Process -Name '" + target.process + "' -ErrorAction SilentlyContinue | " +
      "Where-Object {$_.MainWindowHandle -ne 0} | ForEach-Object {if($_.CloseMainWindow()){$n++}}; Write-Output $n";
    const {stdout} = await exec(systemExe("WindowsPowerShell\\v1.0\\powershell.exe"),
      ["-NoProfile","-NonInteractive","-Command",script], {windowsHide:true,timeout:10000,maxBuffer:16384});
    const count = Number(stdout.trim());
    return count > 0
      ? {ok:true,message:"I asked " + target.name + " to close. Save anything if it prompts you."}
      : {ok:false,message:"I couldn't find an open " + target.name + " window to close."};
  } catch (error) {
    console.warn("Serie desktop task:", error?.message || String(error));
    return {ok:false,message:"Sorry, I couldn't complete that desktop task."};
  } finally { working = false; }
}
module.exports = { runTask, parseTask, cancelDraft };
