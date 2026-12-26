"use strict";
// Local HTTPS bridge for a trusted home LAN. Desktop stays on HTTP localhost.
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const http = require("node:http");
const https = require("node:https");
const { X509Certificate, randomBytes } = require("node:crypto");

const PORT = 3443;
const UPSTREAM = "http://localhost:3000";
const POST_PATHS = new Set(["/api/chat", "/api/native-tts", "/api/desktop-stt", "/api/tts"]);
const LOCAL_ONLY = new Set(["/api/desktop-intent"]);
const folder = path.join(process.env.LOCALAPPDATA || os.homedir(), "SerieMobile");
function ipv4Number(value) {
  const parts = String(value).replace(/^::ffff:/i, "").split(".");
  if (parts.length !== 4 || parts.some(p => !/^\d+$/.test(p) || Number(p) > 255)) return null;
  return parts.reduce((n, p) => ((n << 8) | Number(p)) >>> 0, 0);
}
function privateIPv4(ip) {
  const n=ipv4Number(ip);
  return n !== null && ((n >>> 24) === 10 || (n >>> 20) === 0xac1 || (n >>> 16) === 0xc0a8);
}
function findInterface(cert) {
  for (const list of Object.values(os.networkInterfaces())) {
    for (const item of list || []) {
      if (!item.internal && item.family === "IPv4" && privateIPv4(item.address) && cert.checkIP(item.address)) return item;
    }
  }
  throw Error("The certificate does not match a private IPv4 address on this laptop. Check ipconfig and regenerate it if the IP changed.");
}
// The bearer never leaves the laptop. It lets the backend distinguish this
// validated HTTPS gateway from a direct LAN request.
function gatewayToken() {
  const tokenPath = path.join(folder, "gateway-token");
  try { fs.writeFileSync(tokenPath, randomBytes(32).toString("hex"), {flag:"wx",mode:0o600}); }
  catch (error) { if(error.code!=="EEXIST")throw error; }
  const token=fs.readFileSync(tokenPath,"utf8").trim();
  if(!/^[a-f0-9]{64}$/.test(token))throw Error("Mobile gateway token is invalid.");
  return token;
}
function createGateway({ip, netmask, key, cert, token}) {
  if (!/^[a-f0-9]{64}$/.test(token || "")) throw Error("Missing mobile gateway token.");
  const origin = "https://" + ip + ":" + PORT;
  const host = ip + ":" + PORT;
  const mask = ipv4Number(netmask), network = ipv4Number(ip) & mask;
  function trustedRequest(req) {
    const remote = ipv4Number(req.socket.remoteAddress);
    return req.headers.host === host && remote !== null && mask !== null &&
      (remote & mask) === network &&
      req.headers["sec-fetch-site"] !== "cross-site" &&
      (!req.headers.origin || req.headers.origin === origin);
  }
  function headersFor(req, target) {
    const headers = {...req.headers, host:"localhost:3000"};
    for (const name of Object.keys(headers)) {
      if (name.startsWith("x-forwarded-") || name.startsWith("proxy-") || name === "forwarded") delete headers[name];
    }
    delete headers["x-serie-mobile-token"];
    if (req.method === "POST" && target?.pathname === "/api/desktop-stt") {
      headers["x-serie-mobile-token"] = token;
    }
    if (headers.origin) headers.origin = UPSTREAM;
    if (typeof headers.referer === "string" && headers.referer.startsWith(origin + "/")) headers.referer = UPSTREAM + headers.referer.slice(origin.length);
    return headers;
  }
  function parseTarget(req) {
    try {
      if (!req.url?.startsWith("/") || req.url.startsWith("//") || req.url.includes("\\")) return null;
      const target = new URL(req.url, origin);
      return target.origin === origin ? target : null;
    } catch { return null; }
  }
  function send(res, status, message) {
    if (res.headersSent) { res.destroy(); return; }
    res.writeHead(status, {"Content-Type":"text/plain; charset=utf-8","Cache-Control":"no-store"});
    res.end(message);
  }
  const server = https.createServer({key,cert,minVersion:"TLSv1.2"}, (req,res) => {
    const target = parseTarget(req);
    if (!trustedRequest(req) || !target) return send(res,403,"Local same-network access only.");
    if (LOCAL_ONLY.has(target.pathname)) return send(res,403,"Desktop automation is not available from this gateway.");
    if (req.method === "POST") {
      if (!POST_PATHS.has(target.pathname) || req.headers.origin !== origin) return send(res,403,"This mobile request is not allowed.");
    } else if (!["GET","HEAD"].includes(req.method) || target.pathname.startsWith("/api/")) {
      return send(res,405,"This mobile request is not allowed.");
    }
    const upstream = http.request(UPSTREAM + target.pathname + target.search, {method:req.method, headers:headersFor(req,target)}, response => {
      const headers = {...response.headers};
      if (typeof headers.location === "string" && headers.location.startsWith(UPSTREAM + "/")) headers.location = origin + headers.location.slice(UPSTREAM.length);
      res.writeHead(response.statusCode || 502,headers);
      response.pipe(res);
      response.on("error",()=>res.destroy());
    });
    upstream.setTimeout(180000,()=>upstream.destroy(Error("Backend timed out")));
    upstream.on("error",()=>send(res,502,"Serie backend unavailable. Start Serie.cmd on the laptop first."));
    req.on("aborted",()=>upstream.destroy());
    res.on("close",()=>{ if(!res.writableEnded)upstream.destroy(); });
    req.pipe(upstream);
  });
  server.on("upgrade",(req,socket,head)=>{
    const target=parseTarget(req);
    if (!trustedRequest(req) || req.headers.origin!==origin || !target ||
        !target.pathname.startsWith("/_next/") || !/websocket/i.test(req.headers.upgrade||"")) {
      socket.destroy(); return;
    }
    const upstream=http.request(UPSTREAM+target.pathname+target.search,{method:"GET",headers:headersFor(req)});
    upstream.on("upgrade",(response,upSocket,upHead)=>{
      socket.write("HTTP/1.1 "+response.statusCode+" "+(response.statusMessage||"Switching Protocols")+"\r\n"+
        response.rawHeaders.reduce((s,v,i,a)=>i%2===0?s+v+": "+a[i+1]+"\r\n":s,"")+"\r\n");
      if(upHead.length) socket.write(upHead);
      if(head.length) upSocket.write(head);
      socket.pipe(upSocket).pipe(socket);
      socket.on("error",()=>upSocket.destroy());
      upSocket.on("error",()=>socket.destroy());
      socket.on("close",()=>upSocket.destroy());
      upSocket.on("close",()=>socket.destroy());
    });
    upstream.on("response",response=>{response.resume();socket.destroy();});
    upstream.on("error",()=>socket.destroy());
    socket.on("error",()=>upstream.destroy());
    upstream.end();
  });
  return server;
}
function main() {
  const cert = fs.readFileSync(path.join(folder,"cert.pem"));
  const key = fs.readFileSync(path.join(folder,"key.pem"));
  const iface = findInterface(new X509Certificate(cert));
  const server = createGateway({ip:iface.address,netmask:iface.netmask,key,cert,token:gatewayToken()});
  server.on("error",e=>{console.error("Mobile gateway:",e.message);process.exitCode=1;});
  server.listen(PORT,iface.address,()=>{
    console.log("Open on your phone: https://"+iface.address+":"+PORT);
    console.log("Keep Serie.cmd and this gateway running. Only home-LAN chat/voice is exposed; no remote desktop task bridge.");
    console.log("Install your own CA certificate on the phone before enabling its microphone.");
  });
  process.on("SIGINT",()=>server.close(()=>process.exit(0)));
}
if(require.main===module){
  try{main();}catch(e){console.error("Mobile gateway:",e.message);process.exitCode=1;}
}
module.exports={createGateway,ipv4Number,privateIPv4};
