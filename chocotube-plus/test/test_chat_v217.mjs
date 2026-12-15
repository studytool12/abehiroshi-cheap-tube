/* v2.17 チャット1件1キー保存・自己修復のテスト */
import worker from "../cloudflare-worker/src/index.js";
let passed=0, failed=0;
const check=(n,c)=>{ c?passed++:failed++; console.log(c?"PASS":"FAIL",n); };
function fakeKv(){ const map=new Map(); const puts=[];
  return { map, puts,
    async get(k){ return map.has(k)?map.get(k):null; },
    async put(k,v,o){ puts.push({key:k,options:o}); map.set(k,String(v)); },
    async delete(k){ map.delete(k); },
    async list({prefix="",limit=1000}={}){ const names=[...map.keys()].filter(k=>k.startsWith(prefix)).sort();
      return {keys:names.slice(0,limit).map(name=>({name})),list_complete:names.length<=limit,cursor:undefined}; } }; }
const ctx={waitUntil(){}};
async function call(env,method,path,body,ip){ const init={method,headers:{"Content-Type":"application/json","CF-Connecting-IP":ip}};
  if(body!==undefined)init.body=JSON.stringify(body);
  const res=await worker.fetch(new Request("https://worker.test"+path,init),env,ctx);
  return {status:res.status,data:await res.json().catch(()=>({}))}; }
async function sha(t){const d=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(t));
  return [...new Uint8Array(d)].map(b=>b.toString(16).padStart(2,"0")).join("");}
const proof=await sha("chatproof:choco_session_ok:0");
const env={ABE_CONFIG:fakeKv(),ABE_CACHE:fakeKv()};
// 投稿で個別キーも保存される（TTL付き）
const p1=await call(env,"POST","/api/chat",{name:"a",text:"one",proof},"203.0.113.1");
check("投稿できる",p1.status===200);
const msgPut=env.ABE_CONFIG.puts.find(p=>p.key.startsWith("chat:msg:"));
check("1件1キーで保存される",!!msgPut);
check("個別キーにTTLがある",msgPut&&msgPut.options&&msgPut.options.expirationTtl>=60);
// 配列競合で消えた状態を再現: 配列から1件目を消す
await env.ABE_CONFIG.put("chat:messages",JSON.stringify([]));
const list1=await call(env,"GET",`/api/chat?proof=${proof}`);
check("消えた直後は一覧に無い（ポーリングではlistしない）",list1.data.messages.length===0);
// 次の投稿で自己修復して両方戻る
const p2=await call(env,"POST","/api/chat",{name:"b",text:"two",proof},"203.0.113.2");
check("2件目投稿できる",p2.status===200);
const list2=await call(env,"GET",`/api/chat?proof=${proof}`);
check("自己修復で消えた投稿が戻る",list2.data.messages.length===2&&list2.data.messages[0].text==="one"&&list2.data.messages[1].text==="two");
// 重複しない（もう1件投稿しても3件）
await call(env,"POST","/api/chat",{name:"c",text:"three",proof},"203.0.113.3");
const list3=await call(env,"GET",`/api/chat?proof=${proof}`);
check("修復後も重複しない",list3.data.messages.length===3);
// 壊れた個別キーは無視される
await env.ABE_CONFIG.put("chat:msg:000000000000001:broken","{not json");
const p4=await call(env,"POST","/api/chat",{name:"d",text:"four",proof},"203.0.113.4");
check("壊れた個別キーがあっても投稿できる",p4.status===200);
const list4=await call(env,"GET",`/api/chat?proof=${proof}`);
check("壊れた個別キーは一覧に入らない",list4.data.messages.length===4);
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed?1:0);
