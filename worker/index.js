const j=(d,s=200)=>new Response(JSON.stringify(d),{status:s,headers:{"content-type":"application/json","cache-control":"no-store"}});
const uid=()=>crypto.randomUUID(), dec=s=>{try{return JSON.parse(s)}catch{return null}}, slug=s=>String(s||"").toLowerCase().trim().replace(/[^a-z0-9]+/g,"-").replace(/^-|-$/g,"");
const b64u=b=>btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g,"-").replace(/\//g,"_").replace(/=/g,"");
const fromB64u=s=>Uint8Array.from(atob(s.replace(/-/g,"+").replace(/_/g,"/")+"=".repeat((4-s.length%4)%4)),c=>c.charCodeAt(0));
const authReady=async db=>{await db.prepare("CREATE TABLE IF NOT EXISTS admin_users(id TEXT PRIMARY KEY,email TEXT UNIQUE NOT NULL,password_hash TEXT NOT NULL,password_salt TEXT NOT NULL,must_change_password INTEGER NOT NULL DEFAULT 0,created_at TEXT DEFAULT CURRENT_TIMESTAMP)").run();try{await db.prepare("ALTER TABLE admin_users ADD COLUMN must_change_password INTEGER NOT NULL DEFAULT 0").run()}catch{}await db.prepare("CREATE TABLE IF NOT EXISTS admin_sessions(id TEXT PRIMARY KEY,user_id TEXT NOT NULL,expires_at INTEGER NOT NULL,created_at TEXT DEFAULT CURRENT_TIMESTAMP,FOREIGN KEY(user_id) REFERENCES admin_users(id) ON DELETE CASCADE)").run();await db.prepare("CREATE TABLE IF NOT EXISTS auth_login_attempts(ip_hash TEXT PRIMARY KEY,attempts INTEGER NOT NULL,window_start INTEGER NOT NULL,locked_until INTEGER NOT NULL DEFAULT 0)").run();};
const secureEqual=(a,b)=>{if(typeof a!=="string"||typeof b!=="string"||a.length!==b.length)return false;let diff=0;for(let i=0;i<a.length;i++)diff|=a.charCodeAt(i)^b.charCodeAt(i);return diff===0};
const passwordHash=async(password,salt)=>{const key=await crypto.subtle.importKey("raw",new TextEncoder().encode(password),"PBKDF2",false,["deriveBits"]);const bits=await crypto.subtle.deriveBits({name:"PBKDF2",salt,iterations:100000,hash:"SHA-256"},key,256);return b64u(bits)};
const sessionCookie=async(sid,exp,secret)=>{const value=sid+"."+exp;const key=await crypto.subtle.importKey("raw",new TextEncoder().encode(secret),{name:"HMAC",hash:"SHA-256"},false,["sign"]);const sig=await crypto.subtle.sign("HMAC",key,new TextEncoder().encode(value));return value+"."+b64u(sig)};
const verifySession=async(raw,secret)=>{try{const [sid,exp,sig]=raw.split(".");if(!sid||!/^\d+$/.test(exp)||!sig||Number(exp)*1000<Date.now())return null;const key=await crypto.subtle.importKey("raw",new TextEncoder().encode(secret),{name:"HMAC",hash:"SHA-256"},false,["verify"]);const ok=await crypto.subtle.verify("HMAC",key,fromB64u(sig),new TextEncoder().encode(sid+"."+exp));return ok?{sid,exp:Number(exp)}:null}catch{return null}};
const currentAdmin=async(req,env)=>{try{if(!env.SESSION_SECRET)return null;const cookie=req.headers.get("Cookie")||"",raw=cookie.split(";").map(x=>x.trim()).find(x=>x.startsWith("wform_session="))?.slice(14);if(!raw)return null;const parsed=await verifySession(raw,env.SESSION_SECRET);if(!parsed)return null;await authReady(env.DB);const row=await env.DB.prepare("SELECT u.id,u.email,u.must_change_password FROM admin_sessions s JOIN admin_users u ON u.id=s.user_id WHERE s.id=? AND s.expires_at>?").bind(parsed.sid,Math.floor(Date.now()/1000)).first();return row||null}catch{return null}};
async function isAdmin(req,env){return !!(await currentAdmin(req,env))}
const authResponse=async(user,env)=>{const sid=uid(),exp=Math.floor(Date.now()/1000)+43200;await env.DB.prepare("INSERT INTO admin_sessions(id,user_id,expires_at) VALUES(?,?,?)").bind(sid,user.id,exp).run();const signed=await sessionCookie(sid,exp,env.SESSION_SECRET);return new Response(JSON.stringify({ok:true,email:user.email,mustChangePassword:!!user.must_change_password}),{headers:{"content-type":"application/json","cache-control":"no-store","set-cookie":"wform_session="+signed+"; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=43200"}})};
const authIpKey=async req=>{const ip=req.headers.get("CF-Connecting-IP")||"unknown";return b64u(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(ip)))};
const emailValid=e=>/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)&&e.length<=254;
const getFields=async(db,id)=>(await db.prepare("SELECT * FROM form_fields WHERE form_id=? AND field_key NOT LIKE '__archived__%' ORDER BY position").bind(id).all()).results||[];
const ensureAppSettings=async db=>db.prepare("CREATE TABLE IF NOT EXISTS app_settings (setting_key TEXT PRIMARY KEY, setting_value TEXT NOT NULL, updated_at TEXT DEFAULT CURRENT_TIMESTAMP)").run();
const getConsentMessage=async(db,formTitle,fallback)=>{await ensureAppSettings(db);const row=await db.prepare("SELECT setting_value FROM app_settings WHERE setting_key='whatsapp_consent_message'").first();return String(row?.setting_value||fallback).replaceAll("{form_title}",formTitle)};
function questionPayload(field,prompt){
 const opts=dec(field.options_json)||[];
 const single=["single_select","select"].includes(field.type);
 const canSkip=!field.required;
 if(single&&opts.length>0&&opts.length<=2){
  const buttons=opts.map((x,i)=>({type:"reply",reply:{id:"choice_"+(i+1),title:String(x).slice(0,20)}}));
  if(canSkip)buttons.push({type:"reply",reply:{id:"skip_question",title:"Skip"}});
  return {type:"interactive",interactive:{type:"button",body:{text:prompt},action:{buttons}}};
 }
 if(single&&opts.length>0&&opts.length<=9){
  const rows=opts.map((x,i)=>({id:"choice_"+(i+1),title:String(x).slice(0,24)}));
  if(canSkip)rows.push({id:"skip_question",title:"Skip"});
  return {type:"interactive",interactive:{type:"list",body:{text:prompt},action:{button:"Choose",sections:[{title:"Options",rows}]}}};
 }
 if(single&&opts.length>9){
  return {type:"interactive",interactive:{type:"list",body:{text:prompt},action:{button:"Choose",sections:[{title:"Options",rows:opts.slice(0,10).map((x,i)=>({id:"choice_"+(i+1),title:String(x).slice(0,24)}))}]}}};
 }
 return canSkip?{type:"interactive",interactive:{type:"button",body:{text:prompt},action:{buttons:[{type:"reply",reply:{id:"skip_question",title:"Skip"}}]}}}:{type:"text",text:{body:prompt}};
}
const send=async(env,to,payload)=>{if(!env.WA_PHONE_NUMBER_ID||!env.WA_ACCESS_TOKEN)throw Error("WhatsApp credentials not configured");const r=await fetch("https://graph.facebook.com/"+(env.WA_GRAPH_VERSION||"v27.0")+"/"+env.WA_PHONE_NUMBER_ID+"/messages",{method:"POST",headers:{authorization:"Bearer "+env.WA_ACCESS_TOKEN,"content-type":"application/json"},body:JSON.stringify({messaging_product:"whatsapp",to,...payload})});const d=await r.json();if(!r.ok){const meta=d.error||{},error=new Error(meta.error_user_msg||meta.message||"WhatsApp API error");error.meta_code=meta.code??null;error.meta_subcode=meta.error_subcode??null;error.meta_details=meta.error_data?.details||null;error.meta_user_title=meta.error_user_title||null;error.fbtrace_id=meta.fbtrace_id||null;throw error;}return d};
const markThreadRead=async(env,phone)=>{const unread=(await env.DB.prepare("SELECT message_id FROM wa_inbox_messages WHERE phone=? AND direction='in' AND message_id IS NOT NULL AND created_at>=(SELECT COALESCE(last_read_at,'1970-01-01 00:00:00') FROM wa_inbox_threads WHERE phone=?) ORDER BY created_at ASC").bind(phone,phone).all()).results||[];for(const row of unread){try{const response=await fetch("https://graph.facebook.com/"+(env.WA_GRAPH_VERSION||"v27.0")+"/"+env.WA_PHONE_NUMBER_ID+"/messages",{method:"POST",headers:{authorization:"Bearer "+env.WA_ACCESS_TOKEN,"content-type":"application/json"},body:JSON.stringify({messaging_product:"whatsapp",status:"read",message_id:row.message_id})});if(!response.ok){const error=await response.json().catch(()=>({}));console.error("WFORM_WHATSAPP_READ_RECEIPT_ERROR",String(error.error?.message||"Meta rejected read receipt").slice(0,200));}}catch(error){console.error("WFORM_WHATSAPP_READ_RECEIPT_ERROR",String(error?.message||error).slice(0,200));}}await env.DB.prepare("UPDATE wa_inbox_threads SET last_read_at=datetime('now') WHERE phone=?").bind(phone).run();};
async function signature(req,raw,secret){const h=req.headers.get("x-hub-signature-256")||"";if(!secret||!h.startsWith("sha256="))return false;const k=await crypto.subtle.importKey("raw",new TextEncoder().encode(secret),{name:"HMAC",hash:"SHA-256"},false,["sign"]),d=new Uint8Array(await crypto.subtle.sign("HMAC",k,new TextEncoder().encode(raw))),hex=[...d].map(x=>x.toString(16).padStart(2,"0")).join("");return hex===h.slice(7)}
async function wa(req,env){
 const u=new URL(req.url);
 if(req.method==="GET"){
  if(u.searchParams.get("hub.mode")==="subscribe"&&u.searchParams.get("hub.verify_token")===env.WA_VERIFY_TOKEN)return new Response(u.searchParams.get("hub.challenge")||"");
  return new Response("Forbidden",{status:403});
 }
 const raw=await req.text();
 if(!await signature(req,raw,env.META_APP_SECRET))return new Response("Invalid signature",{status:401});
 const event=dec(raw);
 const changes=event?.entry?.flatMap(x=>x.changes||[])||[];
 const messageValues=changes.filter(x=>x.field==="messages").map(x=>x.value).filter(Boolean);
 const otherEvents=changes.filter(x=>x.field!=="messages");
 if(otherEvents.length){
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS wa_business_events(id TEXT PRIMARY KEY,field TEXT NOT NULL,payload_json TEXT NOT NULL,created_at TEXT DEFAULT CURRENT_TIMESTAMP)").run();
  for(const item of otherEvents){
   await env.DB.prepare("INSERT INTO wa_business_events(id,field,payload_json) VALUES(?,?,?)").bind(uid(),String(item.field||"unknown"),JSON.stringify(item.value||{})).run();
  }
 }
 if(!messageValues.length)return new Response("EVENT_RECEIVED");
 await env.DB.prepare("CREATE TABLE IF NOT EXISTS wa_inbox_messages(id TEXT PRIMARY KEY,phone TEXT NOT NULL,direction TEXT NOT NULL,message_type TEXT DEFAULT 'text',message_id TEXT UNIQUE,body TEXT DEFAULT '',status TEXT DEFAULT 'sent',created_at TEXT DEFAULT CURRENT_TIMESTAMP)").run();
 await env.DB.prepare("CREATE TABLE IF NOT EXISTS wa_automation_waits(phone TEXT PRIMARY KEY,branches_json TEXT NOT NULL,created_at TEXT DEFAULT CURRENT_TIMESTAMP)").run();
 await env.DB.prepare("CREATE TABLE IF NOT EXISTS wa_automation_runs(phone TEXT PRIMARY KEY,automation_id TEXT NOT NULL,node_id TEXT NOT NULL,context_json TEXT NOT NULL DEFAULT '{}',waiting_type TEXT NOT NULL DEFAULT 'reply',expires_at TEXT,updated_at TEXT DEFAULT CURRENT_TIMESTAMP)").run();
 try{await env.DB.prepare("ALTER TABLE wa_inbox_messages ADD COLUMN status TEXT DEFAULT 'sent'").run()}catch{}
 await env.DB.prepare("CREATE TABLE IF NOT EXISTS wa_outbound_log(id TEXT PRIMARY KEY,phone TEXT NOT NULL,message_type TEXT NOT NULL,body TEXT,meta_message_id TEXT,status TEXT DEFAULT 'accepted',created_at TEXT DEFAULT CURRENT_TIMESTAMP)").run();
 await env.DB.prepare("CREATE TABLE IF NOT EXISTS wa_delivery_events(id TEXT PRIMARY KEY,message_id TEXT NOT NULL,status TEXT NOT NULL,recipient_id TEXT,event_timestamp TEXT,error_json TEXT,created_at TEXT DEFAULT CURRENT_TIMESTAMP)").run();
 for(const value of messageValues){
 for(const status of value.statuses||[]){
  const deliveryStatus=["sent","delivered","read","failed"].includes(String(status.status||""))?String(status.status):"sent";
  await env.DB.prepare("INSERT INTO wa_delivery_events(id,message_id,status,recipient_id,event_timestamp,error_json) VALUES(?,?,?,?,?,?)").bind(uid(),status.id,deliveryStatus,status.recipient_id||null,status.timestamp||null,JSON.stringify(status.errors||[])).run();
  await env.DB.prepare("UPDATE wa_inbox_messages SET status=CASE WHEN status='read' THEN 'read' WHEN ?='read' THEN 'read' WHEN status='delivered' AND ?='sent' THEN 'delivered' WHEN status='failed' AND ?<>'read' THEN 'failed' ELSE ? END WHERE message_id=? AND direction='out'").bind(deliveryStatus,deliveryStatus,deliveryStatus,deliveryStatus,status.id).run();
  await env.DB.prepare("UPDATE wa_outbound_log SET status=CASE WHEN status='read' THEN 'read' WHEN ?='read' THEN 'read' WHEN status='delivered' AND ?='sent' THEN 'delivered' WHEN status='failed' AND ?<>'read' THEN 'failed' ELSE ? END WHERE meta_message_id=?").bind(deliveryStatus,deliveryStatus,deliveryStatus,deliveryStatus,status.id).run();
 }
 for(const m of value.messages||[]){
  const phone=m.from;
  const interactive=m.interactive?.button_reply||m.interactive?.list_reply;
  const nativeOrderItems=Array.isArray(m.order?.product_items)?m.order.product_items:[];
  const nativeOrderSummary=nativeOrderItems.map(x=>String(x.product_retailer_id||"product")+" × "+Math.max(1,Number(x.quantity)||1)).join(", ");
  const text=String(m.text?.body||m.button?.text||interactive?.id||interactive?.title||m.image?.caption||m.video?.caption||m.document?.caption||m.interactive?.nfm_reply?.body||(nativeOrderItems.length?"Product order: "+nativeOrderSummary:m.type?.toUpperCase())||"").trim();
  const messageId=m.id;
  if(!phone)continue;
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS wa_inbox_threads(phone TEXT PRIMARY KEY,display_name TEXT DEFAULT '',created_at TEXT DEFAULT CURRENT_TIMESTAMP,updated_at TEXT DEFAULT CURRENT_TIMESTAMP)").run();
  await env.DB.prepare("ALTER TABLE wa_inbox_threads ADD COLUMN ai_paused INTEGER NOT NULL DEFAULT 0").run().catch(()=>{});
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS wa_inbox_messages(id TEXT PRIMARY KEY,phone TEXT NOT NULL,direction TEXT NOT NULL,message_type TEXT DEFAULT 'text',message_id TEXT UNIQUE,body TEXT DEFAULT '',status TEXT DEFAULT 'sent',created_at TEXT DEFAULT CURRENT_TIMESTAMP)").run();
  try{await env.DB.prepare("ALTER TABLE wa_inbox_messages ADD COLUMN status TEXT DEFAULT 'sent'").run()}catch{}
  await env.DB.prepare("ALTER TABLE wa_inbox_threads ADD COLUMN last_read_at TEXT").run().catch(()=>{});
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS wa_contacts(id TEXT PRIMARY KEY,phone TEXT NOT NULL UNIQUE,name TEXT DEFAULT '',labels TEXT DEFAULT '',notes TEXT DEFAULT '',created_at TEXT DEFAULT CURRENT_TIMESTAMP,updated_at TEXT DEFAULT CURRENT_TIMESTAMP)").run();
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS wa_outbound_log(id TEXT PRIMARY KEY,phone TEXT NOT NULL,message_type TEXT NOT NULL,body TEXT,meta_message_id TEXT,status TEXT DEFAULT 'accepted',created_at TEXT DEFAULT CURRENT_TIMESTAMP)").run();
  const profileName=value.contacts?.find(x=>x.wa_id===phone)?.profile?.name||"";
  await env.DB.prepare("INSERT INTO wa_inbox_threads(phone,display_name) VALUES(?,?) ON CONFLICT(phone) DO UPDATE SET display_name=CASE WHEN excluded.display_name<>'' THEN excluded.display_name ELSE wa_inbox_threads.display_name END,updated_at=datetime('now')").bind(phone,profileName).run();
  const inbound=await env.DB.prepare("INSERT OR IGNORE INTO wa_inbox_messages(id,phone,direction,message_type,message_id,body,created_at) VALUES(?,?,'in',?,?,?,COALESCE(datetime(?,'unixepoch'),CURRENT_TIMESTAMP))").bind(uid(),phone,m.type||"text",messageId||null,text,m.timestamp||null).run();
  const runGraph=async(automationId,graph,startId,incomingText,initialContext={})=>{
   if(!graph||!Array.isArray(graph.nodes))return false;
   const byId=new Map(graph.nodes.map(n=>[n.id,n]));let current=startId,context={...initialContext},steps=0;
   while(current&&steps++<60){
    const n=byId.get(current);if(!n)break;const d=n.data||{},out=n.outputs||{};let payload=null,body="",kind="text",next=out.next||"";
    if(n.type==="message"){body=String(d.text||"").slice(0,4096);if(body)payload={type:"text",text:{body}};}
    else if(n.type==="media"){const url=String(d.media_url||"").trim(),mt=["image","video","document"].includes(d.media_type)?d.media_type:"image";if(url){payload={type:mt,[mt]:{link:url,...(d.text?{caption:String(d.text).slice(0,1024)}:{})}};body=String(d.text||url);kind=mt;}}
    else if(n.type==="template"){if(d.template_name){payload={type:"template",template:{name:String(d.template_name),language:{code:String(d.language||"en_US")}}};body="Template: "+d.template_name;kind="template";}}
    else if(n.type==="catalog"){
     const catalogId=String(env.META_CATALOG_ID||"607437655172327"),graphVersion=String(env.WA_GRAPH_VERSION||"v27.0");
     let products=[],pageUrl="https://graph.facebook.com/"+graphVersion+"/"+encodeURIComponent(catalogId)+"/products?fields=retailer_id,name,availability&limit=100",pageCount=0;
     while(pageUrl&&pageCount++<100){
      const response=await fetch(pageUrl,{headers:{authorization:"Bearer "+env.WA_ACCESS_TOKEN}}),result=await response.json();
      if(!response.ok)throw Error(result.error?.message||"Meta catalogue could not be loaded");
      products.push(...(result.data||[]).filter(item=>item.retailer_id));
      pageUrl=result.paging?.next||"";
     }
     if(pageUrl)throw Error("The catalogue is too large to finish loading safely. Please try again.");
     if(!products.length){body="There are no products available in the WhatsApp catalogue.";payload={type:"text",text:{body}};}
     else{
      const intro=String(d.text||"Here are all the products in our catalogue. Tap a product to view details and add it to your WhatsApp cart.").slice(0,1024);
      const batches=[];for(let i=0;i<products.length;i+=10)batches.push(products.slice(i,i+10));
      for(let batchIndex=0;batchIndex<batches.length;batchIndex++){
       const batch=batches[batchIndex],messageBody=(batches.length>1?intro+" (Products "+(batchIndex*10+1)+"–"+(batchIndex*10+batch.length)+" of "+products.length+")":intro).slice(0,1024);
       const interactive=batch.length===1?{type:"product",body:{text:messageBody},action:{catalog_id:catalogId,product_retailer_id:String(batch[0].retailer_id)}}:{type:"carousel",body:{text:messageBody},action:{cards:batch.map((item,index)=>({card_index:index,type:"product",action:{catalog_id:catalogId,product_retailer_id:String(item.retailer_id)}}))}};
       const sent=await send(env,phone,{type:"interactive",interactive}),mid=sent?.messages?.[0]?.id||null,logBody="Catalogue products "+(batchIndex*10+1)+"–"+(batchIndex*10+batch.length)+" of "+products.length;
       await env.DB.prepare("INSERT OR IGNORE INTO wa_inbox_messages(id,phone,direction,message_type,message_id,body) VALUES(?,?,'out','interactive',?,?)").bind(uid(),phone,mid,logBody).run();
       await env.DB.prepare("INSERT INTO wa_outbound_log(id,phone,message_type,body,meta_message_id) VALUES(?,?,?,?,?)").bind(uid(),phone,"interactive",logBody,mid).run();
      }
      body="Sent all "+products.length+" catalogue products in "+batches.length+" WhatsApp product message(s).";payload=null;
     }
    }
    else if(n.type==="handover"){await env.DB.prepare("UPDATE wa_inbox_threads SET ai_paused=1,updated_at=datetime('now') WHERE phone=?").bind(phone).run();body=String(d.text||"A team member will assist you shortly.");payload={type:"text",text:{body}};}
    else if(n.type==="tag"){const tag=String(d.tag||"").trim();if(tag){await env.DB.prepare("CREATE TABLE IF NOT EXISTS wa_contacts(id TEXT PRIMARY KEY,phone TEXT NOT NULL UNIQUE,name TEXT DEFAULT '',labels TEXT DEFAULT '',notes TEXT DEFAULT '',created_at TEXT DEFAULT CURRENT_TIMESTAMP,updated_at TEXT DEFAULT CURRENT_TIMESTAMP)").run();await env.DB.prepare("INSERT OR IGNORE INTO wa_contacts(id,phone,name,labels) VALUES(?,?,?,'')").bind(uid(),phone,"").run();const contact=await env.DB.prepare("SELECT labels FROM wa_contacts WHERE phone=?").bind(phone).first();const labels=[...new Set(String(contact?.labels||"").split(",").map(x=>x.trim()).filter(Boolean).concat(tag))].join(", ");await env.DB.prepare("UPDATE wa_contacts SET labels=?,updated_at=datetime('now') WHERE phone=?").bind(labels,phone).run();} }
    else if(n.type==="condition"){const v=String(incomingText||"").toLowerCase().trim(),needle=String(d.value||"").toLowerCase().trim(),op=d.condition||"contains",yes=op==="equals"?v===needle:op==="not_contains"?!v.includes(needle):v.includes(needle);next=out[yes?"yes":"no"]||"";current=next;continue;}
    else if(n.type==="buttons"||n.type==="menu"){
     const labels=(Array.isArray(d.labels)?d.labels:[]).map(x=>String(x).trim()).filter(Boolean).slice(0,n.type==="menu"?10:3);if(!labels.length)break;
     const choices=labels.map((label,i)=>({id:"vas_"+automationId.slice(0,10)+"_"+n.id.slice(-8)+"_"+(i+1),title:label.slice(0,n.type==="menu"?24:20)}));
     body=String(d.text||"Choose an option.").slice(0,1024);
     payload=n.type==="menu"?{type:"interactive",interactive:{type:"list",body:{text:body},action:{button:"Choose",sections:[{title:"Options",rows:choices}]}}}:{type:"interactive",interactive:{type:"button",body:{text:body},action:{buttons:choices.map(c=>({type:"reply",reply:{id:c.id,title:c.title}}))}}};
     const branchMap={__graph:true,automation_id:automationId,node_id:n.id,outputs:out,choices:Object.fromEntries(choices.map((c,i)=>[c.id,{target:out["choice_"+(i+1)]||"",label:labels[i]}]))};
     await env.DB.prepare("INSERT INTO wa_automation_waits(phone,branches_json,created_at) VALUES(?,?,datetime('now')) ON CONFLICT(phone) DO UPDATE SET branches_json=excluded.branches_json,created_at=datetime('now')").bind(phone,JSON.stringify(branchMap)).run();
     await env.DB.prepare("DELETE FROM wa_automation_runs WHERE phone=?").bind(phone).run();
     kind=n.type==="menu"?"interactive_list":"interactive";body=body+" ["+labels.join(" / ")+"]";
     const sent=await send(env,phone,payload),mid=sent?.messages?.[0]?.id||null;
     await env.DB.prepare("INSERT OR IGNORE INTO wa_inbox_messages(id,phone,direction,message_type,message_id,body) VALUES(?,?,'out',?,?,?)").bind(uid(),phone,kind,mid,body).run();
     await env.DB.prepare("INSERT INTO wa_outbound_log(id,phone,message_type,body,meta_message_id) VALUES(?,?,?,?,?)").bind(uid(),phone,kind,body,mid).run();return true;
    }
    else if(n.type==="wait"||n.type==="collect"){
     body=String(d.text||(n.type==="collect"?"Please enter your answer.":"Please reply to continue."));if(body){const sent=await send(env,phone,{type:"text",text:{body}}),mid=sent?.messages?.[0]?.id||null;await env.DB.prepare("INSERT OR IGNORE INTO wa_inbox_messages(id,phone,direction,message_type,message_id,body) VALUES(?,?,'out','text',?,?)").bind(uid(),phone,mid,body).run();await env.DB.prepare("INSERT INTO wa_outbound_log(id,phone,message_type,body,meta_message_id) VALUES(?,?,?,?,?)").bind(uid(),phone,"text",body,mid).run();}
     await env.DB.prepare("INSERT INTO wa_automation_runs(phone,automation_id,node_id,context_json,waiting_type,expires_at,updated_at) VALUES(?,?,?,?,?,?,datetime('now')) ON CONFLICT(phone) DO UPDATE SET automation_id=excluded.automation_id,node_id=excluded.node_id,context_json=excluded.context_json,waiting_type=excluded.waiting_type,expires_at=excluded.expires_at,updated_at=datetime('now')").bind(phone,automationId,n.id,JSON.stringify(context),n.type, new Date(Date.now()+Math.max(60,Number(d.seconds)||3600)*1000).toISOString()).run();return true;
    }
    else if(n.type==="flow"){
     const flowId=String(d.flow_id||"");if(!flowId)break;const check=await fetch("https://graph.facebook.com/"+(env.WA_GRAPH_VERSION||"v27.0")+"/"+encodeURIComponent(flowId)+"?fields=id,name,status",{headers:{authorization:"Bearer "+env.WA_ACCESS_TOKEN}});const flow=await check.json();if(!check.ok||flow.status!=="PUBLISHED")throw Error("Selected WhatsApp Flow is not published");const token=uid(),screen=String(d.screen_id||"ORDER_DETAILS"),params={screen};if(screen==="ORDER_DETAILS"){const products=(await env.DB.prepare("SELECT id,name,price,currency FROM products WHERE status='published' AND availability<>'out of stock' ORDER BY name COLLATE NOCASE LIMIT 100").all()).results||[];if(products.length)params.data={phone,flow_id:flowId,flow_token:token,products:products.map(x=>({id:String(x.id),title:String(x.name).slice(0,30),description:(String(x.currency||"GHS").toUpperCase()+" "+Number(x.price).toFixed(2)).slice(0,80)}))};}
     payload={type:"interactive",interactive:{type:"flow",body:{text:String(d.text||"Complete this form to continue.").slice(0,1024)},action:{name:"flow",parameters:{flow_message_version:"3",flow_token:token,flow_id:flowId,flow_cta:"Continue",flow_action:"navigate",flow_action_payload:params}}}};body=String(d.text||"WhatsApp Flow");kind="interactive_flow";
    }
    else if(n.type==="delay"){await env.DB.prepare("INSERT INTO wa_automation_runs(phone,automation_id,node_id,context_json,waiting_type,expires_at,updated_at) VALUES(?,?,?,?,?,?,datetime('now')) ON CONFLICT(phone) DO UPDATE SET automation_id=excluded.automation_id,node_id=excluded.node_id,context_json=excluded.context_json,waiting_type=excluded.waiting_type,expires_at=excluded.expires_at,updated_at=datetime('now')").bind(phone,automationId,n.id,JSON.stringify(context),"delay",new Date(Date.now()+Math.max(1,Number(d.seconds)||5)*1000).toISOString()).run();return true;}
    else if(n.type==="end"){await env.DB.prepare("DELETE FROM wa_automation_runs WHERE phone=?").bind(phone).run();await env.DB.prepare("DELETE FROM wa_automation_waits WHERE phone=?").bind(phone).run();return true;}
    if(payload){const sent=await send(env,phone,payload),mid=sent?.messages?.[0]?.id||null;await env.DB.prepare("INSERT OR IGNORE INTO wa_inbox_messages(id,phone,direction,message_type,message_id,body) VALUES(?,?,'out',?,?,?)").bind(uid(),phone,kind,mid,body).run();await env.DB.prepare("INSERT INTO wa_outbound_log(id,phone,message_type,body,meta_message_id) VALUES(?,?,?,?,?)").bind(uid(),phone,kind,body,mid).run();}
    current=next;
   }
   await env.DB.prepare("DELETE FROM wa_automation_runs WHERE phone=?").bind(phone).run();return true;
  };
  // Resume an interactive menu/button path before matching new trigger keywords.
  if(m.type==="interactive"&&interactive?.id){
   const waiting=await env.DB.prepare("SELECT branches_json FROM wa_automation_waits WHERE phone=? AND created_at>=datetime('now','-1 day')").bind(phone).first().catch(()=>null),saved=dec(waiting?.branches_json)||{};
   if(saved.__graph){const choice=saved.choices?.[interactive.id];await env.DB.prepare("DELETE FROM wa_automation_waits WHERE phone=?").bind(phone).run();if(choice?.target){const row=await env.DB.prepare("SELECT workflow_json FROM wa_automations WHERE id=?").bind(saved.automation_id).first();const graph=dec(row?.workflow_json);if(graph?.nodes)await runGraph(saved.automation_id,graph,choice.target,choice.label||interactive.title||"");}await env.DB.prepare("UPDATE wa_inbox_threads SET updated_at=datetime('now') WHERE phone=?").bind(phone).run();continue;}
   const branchText=String(saved[interactive.id]||"").trim();if(waiting&&Object.prototype.hasOwnProperty.call(saved,interactive.id)){await env.DB.prepare("DELETE FROM wa_automation_waits WHERE phone=?").bind(phone).run();if(branchText){const sent=await send(env,phone,{type:"text",text:{body:branchText.slice(0,4096)}});await env.DB.prepare("INSERT INTO wa_outbound_log(id,phone,message_type,body,meta_message_id) VALUES(?,?,?,?,?)").bind(uid(),phone,"text",branchText,sent?.messages?.[0]?.id||null).run();}continue;}
  }
  // Resume a text wait/collect/delay when the customer sends their next message.
  if(m.type==="text"&&text){const waitingRun=await env.DB.prepare("SELECT * FROM wa_automation_runs WHERE phone=?").bind(phone).first().catch(()=>null);if(waitingRun){const expired=waitingRun.expires_at&&new Date(waitingRun.expires_at).getTime()<Date.now();if(waitingRun.waiting_type==="delay"&&!expired){}else{const row=await env.DB.prepare("SELECT workflow_json FROM wa_automations WHERE id=?").bind(waitingRun.automation_id).first();const graph=dec(row?.workflow_json),nodeNow=graph?.nodes?.find(x=>x.id===waitingRun.node_id),context=dec(waitingRun.context_json)||{};if(graph?.nodes&&nodeNow){if(waitingRun.waiting_type==="collect"&&!expired)context[nodeNow.data?.field||"customer_answer"]=text;const target=expired?(waitingRun.waiting_type==="delay"?(nodeNow.outputs?.next||""):(nodeNow.outputs?.timeout||"")):(nodeNow.outputs?.reply||nodeNow.outputs?.next||"");await env.DB.prepare("DELETE FROM wa_automation_runs WHERE phone=?").bind(phone).run();if(target)await runGraph(waitingRun.automation_id,graph,target,expired?"":text,context);await env.DB.prepare("UPDATE wa_inbox_threads SET updated_at=datetime('now') WHERE phone=?").bind(phone).run();if(target||!expired)continue;}}}}

  await env.DB.prepare("CREATE TABLE IF NOT EXISTS whatsapp_orders(id TEXT PRIMARY KEY,product_id TEXT NOT NULL,product_name TEXT NOT NULL,customer_phone TEXT NOT NULL,customer_name TEXT DEFAULT '',quantity INTEGER NOT NULL DEFAULT 1,unit_price REAL NOT NULL,currency TEXT NOT NULL DEFAULT 'GHS',status TEXT NOT NULL DEFAULT 'new',whatsapp_message_id TEXT UNIQUE,created_at TEXT DEFAULT CURRENT_TIMESTAMP,updated_at TEXT DEFAULT CURRENT_TIMESTAMP)").run();
  const orderMatch=text.match(/WFORM_ORDER:([a-f0-9-]{20,50})/i);
  const requestedItems=[...nativeOrderItems.map(item=>({productId:String(item.product_retailer_id||""),quantity:Math.min(100,Math.max(1,Number(item.quantity)||1)),keySuffix:String(item.product_retailer_id||"")})),...(orderMatch?[{productId:orderMatch[1],quantity:1,keySuffix:orderMatch[1]}]:[])];
  if(requestedItems.length){
   const received=[],unavailable=[];
   for(const item of requestedItems){
    if(!item.productId)continue;
    const product=await env.DB.prepare("SELECT id,name,price,currency,availability FROM products WHERE id=? AND status='published'").bind(item.productId).first();
    if(!product||product.availability==="out of stock"){unavailable.push(item.productId);continue;}
    const orderMessageId=messageId?(nativeOrderItems.length?messageId+":"+product.id:messageId):null;
    const existing=orderMessageId?await env.DB.prepare("SELECT id FROM whatsapp_orders WHERE whatsapp_message_id=?").bind(orderMessageId).first():null;
    if(!existing){
     await env.DB.prepare("INSERT INTO whatsapp_orders(id,product_id,product_name,customer_phone,customer_name,quantity,unit_price,currency,status,whatsapp_message_id) VALUES(?,?,?,?,?,?,?,?, 'new',?)").bind(uid(),product.id,product.name,phone,profileName,item.quantity,Number(product.price),String(product.currency||"GHS").toUpperCase(),orderMessageId).run();
     received.push(product.name+" (Qty "+item.quantity+")");
    }
   }
   const businessProfileRow=await env.DB.prepare("SELECT setting_value FROM app_settings WHERE setting_key='whatsapp_business_profile'").first().catch(()=>null);
   const businessProfile=dec(businessProfileRow?.setting_value)||{};
   if(received.length){
    const acknowledgement=String(businessProfile.order_acknowledgement||"Thank you. We received your WhatsApp order request for {products}. Our team will contact you here to confirm availability, delivery and payment.").replaceAll("{products}",received.join(", "));
    const sent=await send(env,phone,{type:"text",text:{body:acknowledgement}});
    await env.DB.prepare("INSERT OR IGNORE INTO wa_inbox_messages(id,phone,direction,message_type,message_id,body) VALUES(?,?,'out','text',?,?)").bind(uid(),phone,sent?.messages?.[0]?.id||null,acknowledgement).run();
   }else if(unavailable.length){
    const unavailableMessage=businessProfile.out_of_stock_message||"Sorry, one or more products in your order are currently unavailable. Please contact our team for assistance.";
    const sent=await send(env,phone,{type:"text",text:{body:unavailableMessage}});
    await env.DB.prepare("INSERT OR IGNORE INTO wa_inbox_messages(id,phone,direction,message_type,message_id,body) VALUES(?,?,'out','text',?,?)").bind(uid(),phone,sent?.messages?.[0]?.id||null,unavailableMessage).run();
   }
   continue;
  }
  if(messageId&&!inbound.meta.changes)continue;
  if(m.type==="interactive"&&m.interactive?.nfm_reply){
   const rawFlowResponse=m.interactive.nfm_reply.response_json;
   const flowResponse=typeof rawFlowResponse==="string"?dec(rawFlowResponse):(rawFlowResponse||{});
   const flowData=flowResponse?.data&&typeof flowResponse.data==="object"?flowResponse.data:flowResponse;
   await env.DB.prepare("CREATE TABLE IF NOT EXISTS wa_flow_submissions(id TEXT PRIMARY KEY,flow_id TEXT,flow_token TEXT,customer_phone TEXT NOT NULL,customer_name TEXT DEFAULT '',product_id TEXT,product_name TEXT DEFAULT '',quantity INTEGER NOT NULL DEFAULT 1,size TEXT DEFAULT '',color TEXT DEFAULT '',delivery_town TEXT DEFAULT '',delivery_address TEXT DEFAULT '',delivery_notes TEXT DEFAULT '',response_json TEXT NOT NULL,whatsapp_message_id TEXT UNIQUE,order_id TEXT,created_at TEXT DEFAULT CURRENT_TIMESTAMP)").run();
   const productId=String(flowData.product_id||"").slice(0,128);
   const product=productId?await env.DB.prepare("SELECT id,name,price,currency FROM products WHERE id=? AND status='published'").bind(productId).first().catch(()=>null):null;
   const quantity=Math.min(100,Math.max(1,Number.parseInt(flowData.quantity,10)||1));
   const customerName=String(flowData.customer_name||profileName||"").trim().slice(0,120);
   const customerPhone=String(phone);
   const town=String(flowData.delivery_town||"").trim().slice(0,120);
   const address=String(flowData.delivery_address||"").trim().slice(0,500);
   const size=String(flowData.size||"").trim().slice(0,80);
   const color=String(flowData.color||"").trim().slice(0,80);
   const notes=String(flowData.delivery_notes||"").trim().slice(0,500);
   const flowToken=String(flowData.flow_token||flowResponse.flow_token||"").slice(0,256);
   const submissionId=uid();
   let orderId=null;
   if(product){
    orderId=uid();
    await env.DB.prepare("INSERT OR IGNORE INTO whatsapp_orders(id,product_id,product_name,customer_phone,customer_name,quantity,unit_price,currency,status,whatsapp_message_id) VALUES(?,?,?,?,?,?,?,?, 'new',?)").bind(orderId,product.id,product.name,customerPhone,customerName,quantity,Number(product.price)||0,String(product.currency||"GHS").toUpperCase(),messageId||("flow:"+submissionId)).run();
   }
   await env.DB.prepare("INSERT OR IGNORE INTO wa_flow_submissions(id,flow_id,flow_token,customer_phone,customer_name,product_id,product_name,quantity,size,color,delivery_town,delivery_address,delivery_notes,response_json,whatsapp_message_id,order_id) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)").bind(submissionId,String(flowData.flow_id||"").slice(0,128),flowToken,customerPhone,customerName,product?.id||productId,product?.name||String(flowData.product_id||"").slice(0,160),quantity,size,color,town,address,notes,JSON.stringify(flowResponse),messageId||null,orderId).run();
   const acknowledgement=product
    ?"Thank you, "+(customerName||"")+". We received your order request for "+product.name+" (Qty "+quantity+"). Delivery location: "+[town,address].filter(Boolean).join(", ")+". Our team will contact you here to confirm availability, delivery cost and payment. Your order is a request, not a payment confirmation."
    :"Thank you. We received your WhatsApp order form. Our team will review the details and contact you here to confirm your request.";
   try{
    const sent=await send(env,phone,{type:"text",text:{body:acknowledgement}});
    await env.DB.prepare("INSERT OR IGNORE INTO wa_inbox_messages(id,phone,direction,message_type,message_id,body) VALUES(?,?,'out','text',?,?)").bind(uid(),phone,sent?.messages?.[0]?.id||null,acknowledgement).run();
    await env.DB.prepare("INSERT INTO wa_outbound_log(id,phone,message_type,body,meta_message_id) VALUES(?,?,?,?,?)").bind(uid(),phone,"text",acknowledgement,sent?.messages?.[0]?.id||null).run();
   }catch(error){console.error("WFORM_FLOW_ACK_ERROR",String(error?.message||error).slice(0,240))}
   await env.DB.prepare("UPDATE wa_inbox_threads SET updated_at=datetime('now') WHERE phone=?").bind(phone).run();
   continue;
  }
  // A tap on an automation button/list row resumes only that option's saved branch.
  if(m.type==="interactive"&&interactive?.id){
   const waiting=await env.DB.prepare("SELECT branches_json FROM wa_automation_waits WHERE phone=? AND created_at>=datetime('now','-1 day')").bind(phone).first().catch(()=>null);
   const branches=dec(waiting?.branches_json)||{};
   const branchText=String(branches[interactive.id]||"").trim();
   if(waiting&&Object.prototype.hasOwnProperty.call(branches,interactive.id)){
    await env.DB.prepare("DELETE FROM wa_automation_waits WHERE phone=?").bind(phone).run();
    if(branchText){const sent=await send(env,phone,{type:"text",text:{body:branchText.slice(0,4096)}});await env.DB.prepare("INSERT OR IGNORE INTO wa_inbox_messages(id,phone,direction,message_type,message_id,body) VALUES(?,?,'out','text',?,?)").bind(uid(),phone,sent?.messages?.[0]?.id||null,branchText).run();await env.DB.prepare("INSERT INTO wa_outbound_log(id,phone,message_type,body,meta_message_id) VALUES(?,?,?,?,?)").bind(uid(),phone,"text",branchText,sent?.messages?.[0]?.id||null).run();}
    await env.DB.prepare("UPDATE wa_inbox_threads SET updated_at=datetime('now') WHERE phone=?").bind(phone).run();
    continue;
   }
  }
  // Keep explicit registration commands and an in-progress form conversation on the existing form flow.
  const explicitFormCommand=/^(forms|start(?:\\s+[a-z0-9-]+)?|register)$/i.test(text);
  let activeFormConversation=null;
  if(!explicitFormCommand){
   activeFormConversation=await env.DB.prepare("SELECT state FROM conversations WHERE wa_id=? ORDER BY updated_at DESC LIMIT 1").bind(phone).first().catch(()=>null);
  }
  const formsState=await env.DB.prepare("SELECT setting_value FROM app_settings WHERE setting_key='whatsapp_forms_enabled'").first().catch(()=>null);
  const isActiveForm=formsState?.setting_value!=="false"&&activeFormConversation&&!["complete","stopped"].includes(String(activeFormConversation.state||"").toLowerCase());
  const aiSetting=await env.DB.prepare("SELECT setting_value FROM app_settings WHERE setting_key='whatsapp_ai_enabled'").first().catch(()=>null);
  const aiEnabled=aiSetting?.setting_value!=="false";
  const threadAIState=await env.DB.prepare("SELECT COALESCE(ai_paused,0) ai_paused FROM wa_inbox_threads WHERE phone=?").bind(phone).first().catch(()=>null);
  const aiPaused=Number(threadAIState?.ai_paused||0)===1;
  const humanHandover=/^(human|agent|real person|speak to (a )?person|talk to (a )?human|customer service)$/i.test(text);
  // Keyword automations run before AI so explicit shop/help rules always win.
  if(text&&!isActiveForm&&!explicitFormCommand&&!humanHandover){
   try{
    await env.DB.prepare("CREATE TABLE IF NOT EXISTS wa_automations(id TEXT PRIMARY KEY,name TEXT NOT NULL,keywords_json TEXT NOT NULL,match_type TEXT NOT NULL DEFAULT 'exact',action TEXT NOT NULL,response_text TEXT DEFAULT '',enabled INTEGER NOT NULL DEFAULT 1,priority INTEGER NOT NULL DEFAULT 10,created_at TEXT DEFAULT CURRENT_TIMESTAMP,updated_at TEXT DEFAULT CURRENT_TIMESTAMP)").run();
    try{await env.DB.prepare("ALTER TABLE wa_automations ADD COLUMN workflow_json TEXT DEFAULT '[]'").run()}catch{}
    const defaults=[
     ["default-shop-catalog","Shop catalogue",JSON.stringify(["shop","catalog","catalogue","products","all products","show products"]),"exact","catalog","Here are our available products. Tap a product to view details and add it to your WhatsApp cart.",1,100],
   ["default-order-help","Order help",JSON.stringify(["order","checkout","place an order"]),"exact","text","To place an order, send SHOP, add the products you want to your WhatsApp cart, then send your order. Our team will contact you to confirm delivery and payment.",1,80],
     ["default-help-menu","Help menu",JSON.stringify(["help","menu"]),"exact","menu","Welcome! Choose how we can help you today.",1,50]
    ];
    for(const row of defaults)await env.DB.prepare("INSERT OR IGNORE INTO wa_automations(id,name,keywords_json,match_type,action,response_text,enabled,priority) VALUES(?,?,?,?,?,?,?,?)").bind(...row).run();
    const rules=(await env.DB.prepare("SELECT * FROM wa_automations WHERE enabled=1 ORDER BY priority DESC,created_at ASC").all()).results||[];
    const normalized=text.toLowerCase().replace(/\s+/g," ").trim();
    const matched=rules.find(rule=>{
     const savedGraph=dec(rule.workflow_json)||[];
     if(!Array.isArray(savedGraph)&&savedGraph.triggerType==="any_message")return true;
     return (dec(rule.keywords_json)||[]).some(keyword=>{
      const key=String(keyword||"").toLowerCase().trim();if(!key)return false;
      return rule.match_type==="contains"?normalized.includes(key):normalized===key;
     });
    });
    if(matched){
     if(matched.action==="workflow"){
      const steps=dec(matched.workflow_json)||[];
      if(steps&&!Array.isArray(steps)&&Array.isArray(steps.nodes)){await runGraph(matched.id,steps,steps.startNodeId,text,{});await env.DB.prepare("UPDATE wa_inbox_threads SET updated_at=datetime('now') WHERE phone=?").bind(phone).run();continue;}
      for(const step of steps){
       try{
        let payload=null,kind="text",logText="";
        if(step.type==="message"){
         const body=String(step.text||"").trim();if(!body)continue;
         payload={type:"text",text:{body:body.slice(0,4096)}};logText=body;
        }else if(step.type==="condition"){
         const incoming=String(text||"").toLowerCase().trim(),needle=String(step.condition_value||"").toLowerCase().trim(),operator=step.condition_operator||"contains";
         const matched=operator==="equals"?incoming===needle:operator==="not_contains"?!incoming.includes(needle):incoming.includes(needle);
         const body=String(matched?step.yes_text:step.no_text||"").trim();if(!body)continue;
         payload={type:"text",text:{body:body.slice(0,4096)}};logText=(matched?"YES branch: ":"NO branch: ")+body;
        }else if(step.type==="buttons"||step.type==="menu"){
         const labels=String(step.button_labels||"").split(",").map(x=>x.trim()).filter(Boolean).slice(0,step.type==="menu"?10:3);
         if(!labels.length)continue;
         const body=String(step.text||"Choose an option.").trim().slice(0,1024);
         const branchMap={};
         const choices=labels.map((label,index)=>{const id="workflow_choice_"+(index+1);branchMap[id]=String(step.branch_replies?.[label]||"").trim();return {id,title:label.slice(0,step.type==="menu"?24:20)};});
         if(step.type==="menu"){
          payload={type:"interactive",interactive:{type:"list",body:{text:body},action:{button:"Choose",sections:[{title:"Options",rows:choices}]}}};
         }else{
          payload={type:"interactive",interactive:{type:"button",body:{text:body},action:{buttons:choices.map(choice=>({type:"reply",reply:{id:choice.id,title:choice.title}}))}}};
         }
         await env.DB.prepare("INSERT INTO wa_automation_waits(phone,branches_json,created_at) VALUES(?,?,datetime('now')) ON CONFLICT(phone) DO UPDATE SET branches_json=excluded.branches_json,created_at=datetime('now')").bind(phone,JSON.stringify(branchMap)).run();
         kind=step.type==="menu"?"interactive_list":"interactive";logText=body+" ["+labels.join(" / ")+"]";
        }else if(step.type==="flow"){
         const flowId=String(step.flow_id||"");
         if(!flowId||!env.WA_ACCESS_TOKEN||!env.WA_PHONE_NUMBER_ID)continue;
         const check=await fetch("https://graph.facebook.com/"+(env.WA_GRAPH_VERSION||"v27.0")+"/"+encodeURIComponent(flowId)+"?fields=id,name,status",{headers:{authorization:"Bearer "+env.WA_ACCESS_TOKEN}});
         const flow=await check.json();if(!check.ok||flow.status!=="PUBLISHED")throw Error("Selected WhatsApp Flow is not published");
         const screenId=String(step.screen_id||"ORDER_DETAILS"),flowToken=uid(),flowPayload={screen:screenId};
         if(screenId==="ORDER_DETAILS"){
          const products=(await env.DB.prepare("SELECT id,name,price,currency FROM products WHERE status='published' AND availability<>'out of stock' ORDER BY name COLLATE NOCASE LIMIT 100").all()).results||[];
          if(!products.length)throw Error("No published products are available for the order Flow");
          flowPayload.data={phone,flow_id:flowId,flow_token:flowToken,products:products.map(x=>({id:String(x.id),title:String(x.name).slice(0,30),description:(String(x.currency||"GHS").toUpperCase()+" "+Number(x.price).toFixed(2)).slice(0,80)}))};
         }
         payload={type:"interactive",interactive:{type:"flow",header:{type:"text",text:"Place your order"},body:{text:String(step.text||"Complete this form to continue.").slice(0,1024)},footer:{text:"Lawrencia · Patoako"},action:{name:"flow",parameters:{flow_message_version:"3",flow_token:flowToken,flow_id:flowId,flow_cta:"Continue",flow_action:"navigate",flow_action_payload:flowPayload}}}};
         kind="interactive_flow";logText=String(step.text||"WhatsApp Flow");
        }else if(step.type==="catalog"){
         payload={type:"text",text:{body:"Browse our WhatsApp product catalogue: https://wa.me/c/233530471054"}};logText="Shared WhatsApp product catalogue.";
        }else if(step.type==="handover"){
         await env.DB.prepare("UPDATE wa_inbox_threads SET ai_paused=1,updated_at=datetime('now') WHERE phone=?").bind(phone).run();
         payload={type:"text",text:{body:String(step.text||"A member of our team will assist you shortly.").slice(0,4096)}};logText=String(step.text||"Human handover");
        }
        if(!payload)continue;
        const sent=await send(env,phone,payload),outboundId=sent?.messages?.[0]?.id||null;
        await env.DB.prepare("INSERT OR IGNORE INTO wa_inbox_messages(id,phone,direction,message_type,message_id,body) VALUES(?,?,'out',?,?,?)").bind(uid(),phone,kind,outboundId,logText).run();
        await env.DB.prepare("INSERT INTO wa_outbound_log(id,phone,message_type,body,meta_message_id) VALUES(?,?,?,?,?)").bind(uid(),phone,kind,logText,outboundId).run();
        if(step.type==="buttons"||step.type==="menu")break;
       }catch(stepError){console.error("WFORM_AUTOMATION_STEP_ERROR",String(stepError?.message||stepError).slice(0,240))}
      }
      await env.DB.prepare("UPDATE wa_inbox_threads SET updated_at=datetime('now') WHERE phone=?").bind(phone).run();
      continue;
     }
     let payload=null,logText="",kind="text";
     if(matched.action==="catalog"){
      const catalogId=String(env.META_CATALOG_ID||"607437655172327"),graphVersion=String(env.WA_GRAPH_VERSION||"v27.0");
      let items=[],next="https://graph.facebook.com/"+graphVersion+"/"+encodeURIComponent(catalogId)+"/products?fields=retailer_id,name,availability&limit=100";
      for(let page=0;next&&page<5&&items.length<30;page++){
       const response=await fetch(next,{headers:{authorization:"Bearer "+env.WA_ACCESS_TOKEN}});
       const data=await response.json();if(!response.ok)throw Error(data.error?.message||"Meta catalogue could not be loaded");
       items.push(...(data.data||[]));next=data.paging?.next||"";
      }
      const available=items.filter(x=>x.retailer_id&&String(x.availability||"in stock").toLowerCase()!=="out of stock").slice(0,30);
      if(available.length){
       const body=(String(matched.response_text||"Here are our available products. Tap a product to view details and add it to your WhatsApp cart.")+"\\n\\nBrowse the full catalogue: https://wa.me/c/233530471054").slice(0,1024);
       if(available.length>=2&&available.length<=10){
        payload={type:"interactive",interactive:{type:"carousel",body:{text:body},action:{cards:available.map((item,index)=>({card_index:index,type:"product",action:{catalog_id:catalogId,product_retailer_id:String(item.retailer_id)}}))}}};
       }else{
        payload={type:"interactive",interactive:{type:"product_list",header:{type:"text",text:"Our product catalogue"},body:{text:body},action:{catalog_id:catalogId,sections:[{title:"Available products",product_items:available.map(x=>({product_retailer_id:String(x.retailer_id)}))}]}}};
       }
       logText="SHOP catalogue: "+available.length+" products sent.";
      }else{
       const body="Browse our full WhatsApp catalogue here: https://wa.me/c/233530471054";
       payload={type:"text",text:{body}};logText=body;
      }
      kind="interactive";
     }else if(matched.action==="menu"){
      const body=String(matched.response_text||"How can we help you?").slice(0,1024);
      payload={type:"interactive",interactive:{type:"button",body:{text:body},action:{buttons:[{type:"reply",reply:{id:"shop",title:"Shop products"}},{type:"reply",reply:{id:"order",title:"Place an order"}},{type:"reply",reply:{id:"human",title:"Talk to us"}}]}}};
      logText=body;kind="interactive";
     }else{
      const body=String(matched.response_text||"Thank you for your message. Our team will assist you shortly.").slice(0,4096);
      payload={type:"text",text:{body}};logText=body;
      if(matched.action==="handover")await env.DB.prepare("UPDATE wa_inbox_threads SET ai_paused=1,updated_at=datetime('now') WHERE phone=?").bind(phone).run();
     }
     const sent=await send(env,phone,payload),outboundId=sent?.messages?.[0]?.id||null;
     await env.DB.prepare("INSERT OR IGNORE INTO wa_inbox_messages(id,phone,direction,message_type,message_id,body) VALUES(?,?,'out',?,?,?)").bind(uid(),phone,kind,outboundId,logText).run();
     await env.DB.prepare("INSERT INTO wa_outbound_log(id,phone,message_type,body,meta_message_id) VALUES(?,?,?,?,?)").bind(uid(),phone,kind,logText,outboundId).run();
     await env.DB.prepare("UPDATE wa_inbox_threads SET updated_at=datetime('now') WHERE phone=?").bind(phone).run();
     continue;
    }
   }catch(error){console.error("WFORM_AUTOMATION_ERROR",JSON.stringify({error:String(error?.message||error).slice(0,240),phone:String(phone).slice(-4)}))}
  }
  if(aiEnabled&&!aiPaused&&!humanHandover&&!/^(stop|unsubscribe)$/i.test(text)&&!explicitFormCommand&&!isActiveForm&&m.type==="text"&&text&&env.AI){
   try{
    await env.DB.prepare("CREATE TABLE IF NOT EXISTS wa_ai_usage(id TEXT PRIMARY KEY,phone TEXT NOT NULL,model TEXT NOT NULL,created_at TEXT DEFAULT CURRENT_TIMESTAMP)").run();
    await env.DB.prepare("CREATE TABLE IF NOT EXISTS products(id TEXT PRIMARY KEY,slug TEXT NOT NULL UNIQUE,name TEXT NOT NULL,description TEXT DEFAULT '',price REAL NOT NULL,currency TEXT NOT NULL DEFAULT 'GHS',image_url TEXT NOT NULL,category TEXT DEFAULT '',brand TEXT DEFAULT '',availability TEXT NOT NULL DEFAULT 'in stock',status TEXT NOT NULL DEFAULT 'published',meta_product_id TEXT,meta_sync_status TEXT DEFAULT 'pending',meta_sync_error TEXT,created_at TEXT DEFAULT CURRENT_TIMESTAMP,updated_at TEXT DEFAULT CURRENT_TIMESTAMP)").run();try{await env.DB.prepare("ALTER TABLE products ADD COLUMN color TEXT DEFAULT ''").run()}catch{}try{await env.DB.prepare("ALTER TABLE products ADD COLUMN size TEXT DEFAULT ''").run()}catch{}try{await env.DB.prepare("ALTER TABLE products ADD COLUMN material TEXT DEFAULT ''").run()}catch{}try{await env.DB.prepare("ALTER TABLE products ADD COLUMN pattern TEXT DEFAULT ''").run()}catch{}try{await env.DB.prepare("ALTER TABLE products ADD COLUMN gender TEXT DEFAULT ''").run()}catch{}
        const localProducts=(await env.DB.prepare("SELECT id,name,description,price,currency,availability,category,image_url,meta_product_id,color,size,material,pattern,gender FROM products WHERE status='published' ORDER BY name COLLATE NOCASE LIMIT 100").all()).results||[];
    let whatsappCatalogProducts=[];
    try{
     const catalogId=String(env.META_CATALOG_ID||"607437655172327");
     const graphVersion=String(env.WA_GRAPH_VERSION||"v27.0");
     let catalogUrl="https://graph.facebook.com/"+graphVersion+"/"+encodeURIComponent(catalogId)+"/products?fields=retailer_id,name,description,price,currency,availability,image_url,url,color,size,material,pattern,gender&limit=100";
     for(let page=0;catalogUrl&&page<5;page++){
      const catalogResponse=await fetch(catalogUrl,{headers:{authorization:"Bearer "+env.WA_ACCESS_TOKEN}});
      const catalogData=await catalogResponse.json();
      if(!catalogResponse.ok)throw Error(catalogData.error?.message||"WhatsApp catalogue could not be read");
      whatsappCatalogProducts.push(...(Array.isArray(catalogData.data)?catalogData.data:[]));
      catalogUrl=catalogData.paging?.next||"";
     }
    }catch(error){console.error("WFORM_WHATSAPP_CATALOG_READ_ERROR",String(error?.message||error).slice(0,240))}
    // Only use actual Meta retailer IDs for native WhatsApp product cards.
    // W-Form UUIDs are not valid product_retailer_id values.
    const products=whatsappCatalogProducts.length?whatsappCatalogProducts.filter(x=>x.retailer_id).map(x=>({id:String(x.retailer_id),name:String(x.name||""),description:String(x.description||""),price:x.price??"",currency:x.currency||"GHS",availability:String(x.availability||"in stock").toLowerCase(),category:"",color:x.color||"",size:x.size||"",material:x.material||"",pattern:x.pattern||"",gender:x.gender||"",image_url:x.image_url||"",url:x.url||""})):localProducts.filter(x=>x.meta_product_id).map(x=>({...x,id:String(x.meta_product_id),url:""}));
    const profileRow=await env.DB.prepare("SELECT setting_value FROM app_settings WHERE setting_key='whatsapp_business_profile'").first().catch(()=>null);
    const profile=dec(profileRow?.setting_value)||{};
    const history=(await env.DB.prepare("SELECT direction,message_type,body FROM wa_inbox_messages WHERE phone=? ORDER BY created_at DESC,id DESC LIMIT 12").bind(phone).all()).results||[];
    history.reverse();
    const catalog=products.map(x=>({id:x.id,name:x.name,description:String(x.description||"").slice(0,260),price:x.price,currency:x.currency||"GHS",availability:x.availability||"in stock",category:x.category||"",color:x.color||"",size:x.size||"",material:x.material||"",pattern:x.pattern||"",gender:x.gender||"",image_url:x.image_url||"",product_url:x.url||""}));
    const systemPrompt=[
     "You are the WhatsApp customer-service and shopping assistant for Lawrencia's product business in Patoako.",
     "Be warm, clear, concise and helpful. Use natural, simple English. Reply in the customer's language when you can do so reliably.",
     "Answer only from the business profile, live WhatsApp catalogue (when available), W-Form product catalogue fallback and conversation history supplied below.",
     "Official WhatsApp product share link for Ladies Office Wear: https://wa.me/p/30332163449720268/233530471054. When the customer asks to view or open Ladies Office Wear, share this exact link.",
     "Official WhatsApp catalogue browse link: https://wa.me/c/233530471054. When the customer asks to browse the full catalogue or see all products, share this exact link.",
     "If a customer asks to see products and native product cards cannot be sent because no valid Meta retailer IDs are available, share the relevant official product link when known or the full catalogue link. Never send internal W-Form UUIDs as product IDs.",
     "Never invent product names, prices, stock, discounts, delivery fees, delivery times, payment details, opening hours, guarantees or order status.",
     "If a detail is missing or uncertain, say the team needs to confirm. Do not pretend a human has been notified unless the system actually notifies one.",
     "Business facts: Products are sold by Lawrencia in Patoako. She delivers all over AAK District. Do not claim nationwide Ghana delivery or a different dispatch location.",
     "For product enquiries, give exact catalogue prices and availability. If a product is out of stock, say so. Suggest only products returned from the live WhatsApp catalogue or published W-Form catalogue fallback. Use the catalogue image and product URL as references; never invent a product URL. If the customer asks for a product link, include its exact product_url in your reply when available.",
     "When the customer asks to see, choose, buy, or get recommendations for products, select the most relevant in-stock WhatsApp catalogue product IDs (retailer_id) and include them in product_ids so WhatsApp can show native product cards with cart controls and pictures. Do not select unrelated products. If no product matches, use an empty product_ids array and ask a concise clarifying question.",
     "When the customer is only asking a general question, set product_ids to an empty array.",
     "Do not claim an order is placed unless a WhatsApp product order has actually been received.",
     "Do not ask for card numbers, passwords, OTPs, or sensitive personal information.",
     "If the customer asks for a human, says stop, complains seriously, or asks about a topic not covered by the supplied facts, politely say the team needs to assist and avoid guessing.",
     "Return valid JSON only, with exactly these keys: reply (a customer-facing message under 100 words) and product_ids (an array of exact catalogue id strings, maximum 10). Do not include markdown or extra keys.",
     "BUSINESS PROFILE: "+JSON.stringify({name:profile.business_name||"Lawrencia",about:profile.about||"",description:profile.description||"",address:profile.address||"Patoako",opening_hours:profile.opening_hours||"",website:profile.website||"",email:profile.email||"",delivery:"All over AAK District"}),
     "LIVE WHATSAPP PRODUCT CATALOGUE (or W-Form published catalogue fallback): "+JSON.stringify(catalog)
    ].join("\n");
    const messages=[{role:"system",content:systemPrompt},...history.map(x=>({role:x.direction==="in"?"user":"assistant",content:String(x.body||"").slice(0,1200)}))];
    const completion=await env.AI.run("@cf/meta/llama-3.3-70b-instruct-fp8-fast",{messages,max_tokens:360,temperature:0.2});
    const rawAI=String(completion?.response||completion?.result?.response||"").trim();
    let structured=null;
    const cleanAI=rawAI.replace(/^```(?:json)?\s*|\s*```$/g,"").trim();
    try{structured=JSON.parse(cleanAI)}catch{
     const match=cleanAI.match(/\{[\s\S]*\}/);
     if(match){try{structured=JSON.parse(match[0])}catch{}}
    }
    // Some model responses append product_ids as plain text instead of valid JSON.
    // Recover those IDs so the customer gets native WhatsApp product cards, not raw metadata.
    let requestedIds=Array.isArray(structured?.product_ids)?structured.product_ids.map(x=>String(x)):[];
    if(!requestedIds.length){
     const idsMatch=cleanAI.match(/product_ids\s*:\s*(\[[\s\S]*?\])/i);
     if(idsMatch){try{const parsedIds=JSON.parse(idsMatch[1]);if(Array.isArray(parsedIds))requestedIds=parsedIds.map(x=>String(x))}catch{}}
    }
    requestedIds=[...new Set(requestedIds)].slice(0,10);
    let reply=String(structured?.reply||structured?.message||cleanAI).trim().replace(/^["']|["']$/g,"");
    reply=reply.replace(/[,;\s]*product_ids\s*:\s*\[[\s\S]*?\]\s*$/i,"").replace(/^\s*\{\s*["']?reply["']?\s*:\s*["']?/i,"").replace(/["']?\s*,?\s*["']?product_ids["']?\s*:[\s\S]*\}?\s*$/i,"").trim().slice(0,1200);
    const chosenProducts=requestedIds.map(id=>products.find(x=>x.id===id)).filter(x=>x&&x.availability!=="out of stock");
    if(reply){
     let outboundPayload={type:"text",text:{body:reply}},messageType="text",loggedBody=reply;
     if(chosenProducts.length){
      const catalogId=String(env.META_CATALOG_ID||"607437655172327");
      outboundPayload={type:"interactive",interactive:{type:"product_list",header:{type:"text",text:"Products from Lawrencia"},body:{text:reply.slice(0,1024)},action:{catalog_id:catalogId,sections:[{title:"Available products",product_items:chosenProducts.map(x=>({product_retailer_id:x.id}))}]}}};
      messageType="interactive";
      loggedBody="AI product suggestions: "+chosenProducts.map(x=>x.name).join(", ")+" — "+reply;
     }
     const sent=await send(env,phone,outboundPayload);
     const outboundId=sent?.messages?.[0]?.id||null;
     await env.DB.prepare("INSERT OR IGNORE INTO wa_inbox_messages(id,phone,direction,message_type,message_id,body) VALUES(?,?,'out',?,?,?)").bind(uid(),phone,messageType,outboundId,loggedBody).run();
     await env.DB.prepare("INSERT INTO wa_ai_usage(id,phone,model) VALUES(?,?,?)").bind(uid(),phone,"@cf/meta/llama-3.3-70b-instruct-fp8-fast").run();
     await env.DB.prepare("UPDATE wa_inbox_threads SET updated_at=datetime('now') WHERE phone=?").bind(phone).run();
     continue;
    }
   }catch(error){console.error("WFORM_AI_AUTO_REPLY_ERROR",JSON.stringify({error:String(error?.message||error).slice(0,300),phone:phone.slice(-4)}));}
  }
  if(humanHandover){
   await env.DB.prepare("UPDATE wa_inbox_threads SET ai_paused=1,updated_at=datetime('now') WHERE phone=?").bind(phone).run();
   const handoverText="I’ll pause automatic replies for this chat so our team can assist you here.";
   try{const sent=await send(env,phone,{type:"text",text:{body:handoverText}});await env.DB.prepare("INSERT OR IGNORE INTO wa_inbox_messages(id,phone,direction,message_type,message_id,body) VALUES(?,? ,'out','text',?,?)").bind(uid(),phone,sent?.messages?.[0]?.id||null,handoverText).run()}catch(error){console.error("WFORM_AI_HANDOVER_ACK_ERROR",String(error?.message||error))}
   continue;
  }
  if(/^(stop|unsubscribe)$/i.test(text)&&!isActiveForm){
   await env.DB.prepare("UPDATE wa_inbox_threads SET ai_paused=1,updated_at=datetime('now') WHERE phone=?").bind(phone).run();
   const stopText="Automatic replies are now paused for this chat. You can contact our team here whenever you need help.";
   try{const sent=await send(env,phone,{type:"text",text:{body:stopText}});await env.DB.prepare("INSERT OR IGNORE INTO wa_inbox_messages(id,phone,direction,message_type,message_id,body) VALUES(?,? ,'out','text',?,?)").bind(uid(),phone,sent?.messages?.[0]?.id||null,stopText).run()}catch(error){console.error("WFORM_AI_STOP_ACK_ERROR",String(error?.message||error))}
   continue;
  }
  if(aiPaused&&!explicitFormCommand&&!isActiveForm)continue;
  const formSetting=formsState;
  // Registration must be fully paused when the admin switch is off.
  // Product orders are handled above; all other inbound messages stay in the inbox
  // but must never enter form selection, create submissions, or send consent prompts.
  if(formSetting?.setting_value==="false")continue;
  if(messageId&&await env.DB.prepare("SELECT id FROM wa_messages WHERE message_id=?").bind(messageId).first())continue;
  if(/^forms$/i.test(text)){
   const available=(await env.DB.prepare("SELECT title,slug FROM forms WHERE status='published' ORDER BY created_at").all()).results||[];
   const list=available.map(x=>"• "+x.title+" — send START "+x.slug).join("\n");
   await send(env,phone,{type:"text",text:{body:available.length?"Available registrations:\n"+list+"\n\nSend START followed by the form code to begin.":"There are no published forms available right now."}});
   continue;
  }
  const startMatch=text.match(/^start(?:\s+([a-z0-9-]+))?$/i);
  let c=null,form=null;
  if(startMatch&&startMatch[1])form=await env.DB.prepare("SELECT * FROM forms WHERE slug=? AND status='published'").bind(startMatch[1].toLowerCase()).first();
  else{
   c=await env.DB.prepare("SELECT * FROM conversations WHERE wa_id=? ORDER BY updated_at DESC LIMIT 1").bind(phone).first();
   if(c)form=await env.DB.prepare("SELECT * FROM forms WHERE id=? AND status='published'").bind(c.form_id).first();
   if(!form)form=await env.DB.prepare("SELECT * FROM forms WHERE status='published' ORDER BY created_at LIMIT 1").first();
  }
  if(!form){await send(env,phone,{type:"text",text:{body:startMatch&&startMatch[1]?"I couldn't find that published form. Send FORMS to see available registrations.":"Registrations are unavailable right now. Send FORMS to check available registrations."}});continue;}
  if(c&&c.form_id!==form.id)c=null;
  if(!c)c=await env.DB.prepare("SELECT * FROM conversations WHERE wa_id=? AND form_id=?").bind(phone,form.id).first();
  const deliver=async(payload,body)=>{
   try{
    const result=await send(env,phone,payload);
    const outboundId=result?.messages?.[0]?.id||null;
    if(c)await env.DB.prepare("INSERT INTO wa_messages(id,conversation_id,direction,message_type,message_id,body) VALUES(?,?,'out',?,?,?)").bind(uid(),c.id,payload.type||"text",outboundId,body||payload.text?.body||"").run();
    return result;
   }catch(error){console.error("WFORM_WHATSAPP_SEND_ERROR",JSON.stringify({to:phone,error:String(error?.message||error),at:new Date().toISOString()}));throw error;}
  };
  const say=body=>deliver({type:"text",text:{body}},body);
  if(/^stop$/i.test(text)){
   if(c)await env.DB.prepare("UPDATE conversations SET state='stopped' WHERE id=?").bind(c.id).run();
   await say("You have opted out. You will not receive registration messages. Send START whenever you want to begin again.");
   continue;
  }
  if(!c||startMatch||/^hello$|^hi$|^register$/i.test(text)||c.state==="stopped"||c.state==="complete"){
   const sid=uid(),cid=uid();
   await env.DB.prepare("INSERT INTO submissions(id,form_id,source,contact_phone,status) VALUES(?,?,'whatsapp',?,'incomplete')").bind(sid,form.id,phone).run();
   await env.DB.prepare("INSERT INTO conversations(id,wa_id,form_id,submission_id,state) VALUES(?,?,?,?,'awaiting_consent') ON CONFLICT(wa_id,form_id) DO UPDATE SET submission_id=excluded.submission_id,state='awaiting_consent',current_field_id=NULL,updated_at=datetime('now')").bind(cid,phone,form.id,sid).run();
   c=await env.DB.prepare("SELECT * FROM conversations WHERE wa_id=? AND form_id=?").bind(phone,form.id).first();
   if(messageId)await env.DB.prepare("INSERT OR IGNORE INTO wa_messages(id,conversation_id,direction,message_type,message_id,body) VALUES(?,?,'in',?,?,?)").bind(uid(),c.id,m.type||"text",messageId,text).run();
   await say(await getConsentMessage(env.DB,form.title,"Welcome to {form_title}. I will guide you through the registration one question at a time.\n\nReply YES to agree that your answers and phone number may be used for this registration. Reply NO to cancel. You can type SKIP to skip a question, BACK to return to the previous question, REPEAT to hear a question again, HELP for instructions, or STOP to opt out. Send FORMS to see other published forms."));
   continue;
  }
  if(messageId)await env.DB.prepare("INSERT OR IGNORE INTO wa_messages(id,conversation_id,direction,message_type,message_id,body) VALUES(?,?,'in',?,?,?)").bind(uid(),c.id,m.type||"text",messageId,text).run();
  if(c.state==="stopped"){await say("You are opted out. Send START to begin a new registration.");continue;}
  let justConsented=false;
  if(c.state==="awaiting_consent"){
   if(/^no$|^cancel$/i.test(text)){
    await env.DB.prepare("UPDATE conversations SET state='stopped' WHERE id=?").bind(c.id).run();
    await say("Your registration has been cancelled. Send START if you change your mind.");
    continue;
   }
   if(!/^yes$|^agree$|^i agree$/i.test(text)){await say("Please reply YES to continue or NO to cancel.");continue;}
   await env.DB.prepare("UPDATE submissions SET consent=1 WHERE id=?").bind(c.submission_id).run();
   await env.DB.prepare("UPDATE conversations SET state='active' WHERE id=?").bind(c.id).run();
   c={...c,state:"active"};
   justConsented=true;
  }
  if(c.state!=="active"){await say("This registration is already complete. Send START to submit another registration.");continue;}
  const fs=await getFields(env.DB,form.id);
  if(justConsented&&fs.length){
   const first=fs[0],opts=dec(first.options_json)||[];
   await env.DB.prepare("UPDATE conversations SET current_field_id=?,updated_at=datetime('now') WHERE id=?").bind(first.id,c.id).run();
   let prompt=first.label;
   const payload=questionPayload(first,prompt);
   await deliver(payload,prompt);continue;
  }
  if(!fs.length){await env.DB.prepare("UPDATE submissions SET status='complete',updated_at=datetime('now') WHERE id=?").bind(c.submission_id).run();await env.DB.prepare("UPDATE conversations SET state='complete',current_field_id=NULL WHERE id=?").bind(c.id).run();await say(form.confirmation_message||"Thank you. Your registration is complete.");continue;}
  let idx=c.current_field_id?fs.findIndex(x=>x.id===c.current_field_id):0;
  if(idx<0)idx=0;
  const command=text.toLowerCase().trim();
  if(["help","menu","commands"].includes(command)){
   await say("Here are the chat commands:\nSKIP — skip optional questions.\nBACK — return to the previous question.\nREPEAT — show this question again.\nCANCEL — cancel this registration.\nSTART — start a fresh registration.\nSTOP — opt out.\nYou can also reply normally or tap the choices shown.");
   // Keep the current question active and repeat it below.
  }else if(["cancel","quit","exit"].includes(command)){
   await env.DB.prepare("UPDATE conversations SET state='stopped' WHERE id=?").bind(c.id).run();
   await env.DB.prepare("UPDATE submissions SET status='cancelled',updated_at=datetime('now') WHERE id=?").bind(c.submission_id).run();
   await say("Your registration has been cancelled. Send START whenever you want to begin again.");
   continue;
  }else if(command==="back"){
   if(idx<=0){await say("You are already at the first question.");}
   else{
    idx--;
    const previous=fs[idx];
    await env.DB.prepare("DELETE FROM responses WHERE submission_id=? AND field_id=?").bind(c.submission_id,previous.id).run();
    await env.DB.prepare("UPDATE conversations SET current_field_id=?,updated_at=datetime('now') WHERE id=?").bind(previous.id,c.id).run();
   }
  }else if(command==="repeat"){
   // Repeat the current question without saving an answer.
  }else if(idx<fs.length){
   const f=fs[idx],opts=dec(f.options_json)||[];
   if(command==="skip"){
    await env.DB.prepare("DELETE FROM responses WHERE submission_id=? AND field_id=?").bind(c.submission_id,f.id).run();
    await env.DB.prepare("INSERT INTO responses(id,submission_id,field_id,value_json) VALUES(?,?,?,?)").bind(uid(),c.submission_id,f.id,JSON.stringify("__SKIPPED__")).run();
    idx++;
   }else{
    let answer=text;
    if(["single_select","select"].includes(f.type)){
     const n=Number(text.replace(/^choice_/,""));
     const choice=opts.find(x=>String(x).toLowerCase()===text.toLowerCase())||opts[n-1];
     if(!choice){await say("Please choose one of the options shown, or type SKIP only if this question is optional.\n"+opts.map((x,i)=>(i+1)+". "+x).join("\n"));continue;}
     answer=choice;
    }
    if(f.type==="multi_select"){
     const nums=text.split(",").map(x=>Number(x.trim().replace(/^choice_/,"")));
     const selected=nums.map(n=>opts[n-1]).filter(Boolean);
     if(!selected.length){await say("Choose option numbers separated by commas (type SKIP only for optional questions):\n"+opts.map((x,i)=>(i+1)+". "+x).join("\n"));continue;}
     answer=selected;
    }
    if(answer===""&&f.required){await say("This answer is required. Please enter an answer to continue.");continue;}
    await env.DB.prepare("DELETE FROM responses WHERE submission_id=? AND field_id=?").bind(c.submission_id,f.id).run();
    await env.DB.prepare("INSERT INTO responses(id,submission_id,field_id,value_json) VALUES(?,?,?,?)").bind(uid(),c.submission_id,f.id,JSON.stringify(answer)).run();
    idx++;
   }
  }
  if(idx>=fs.length){
   await env.DB.prepare("UPDATE submissions SET status='complete',updated_at=datetime('now') WHERE id=?").bind(c.submission_id).run();
   await env.DB.prepare("UPDATE conversations SET state='complete',current_field_id=NULL,updated_at=datetime('now') WHERE id=?").bind(c.id).run();
   await say(form.confirmation_message||"Thank you. Your registration is complete.");
   continue;
  }
  const f=fs[idx],opts=dec(f.options_json)||[];
  await env.DB.prepare("UPDATE conversations SET current_field_id=?,updated_at=datetime('now') WHERE id=?").bind(f.id,c.id).run();
  let prompt=f.label;
   const payload=questionPayload(f,prompt);
  await deliver(payload,prompt);
 }
 }
 return new Response("EVENT_RECEIVED");
}
export default {async fetch(req,env){
 const u=new URL(req.url),p=u.pathname;
 if(p.startsWith("/product-images/")&&req.method==="GET"){
  const key=decodeURIComponent(p.slice("/product-images/".length));
  if(!key||key.includes("..")||key.includes("/"))return new Response("Not found",{status:404});
  const object=await env.PRODUCT_IMAGES.get(key);
  if(!object)return new Response("Image not found",{status:404});
  const headers=new Headers();object.writeHttpMetadata(headers);headers.set("etag",object.httpEtag);
  headers.set("cache-control","public, max-age=31536000, immutable");headers.set("x-content-type-options","nosniff");
  return new Response(object.body,{headers});
 }if(p==="/feeds/meta-products.csv"&&req.method==="GET"){
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS products(id TEXT PRIMARY KEY,slug TEXT NOT NULL UNIQUE,name TEXT NOT NULL,description TEXT DEFAULT '',price REAL NOT NULL,currency TEXT NOT NULL DEFAULT 'GHS',image_url TEXT NOT NULL,category TEXT DEFAULT '',brand TEXT DEFAULT '',availability TEXT NOT NULL DEFAULT 'in stock',status TEXT NOT NULL DEFAULT 'published',meta_product_id TEXT,meta_sync_status TEXT DEFAULT 'pending',meta_sync_error TEXT,created_at TEXT DEFAULT CURRENT_TIMESTAMP,updated_at TEXT DEFAULT CURRENT_TIMESTAMP)").run();try{await env.DB.prepare("ALTER TABLE products ADD COLUMN color TEXT DEFAULT ''").run()}catch{}try{await env.DB.prepare("ALTER TABLE products ADD COLUMN size TEXT DEFAULT ''").run()}catch{}try{await env.DB.prepare("ALTER TABLE products ADD COLUMN material TEXT DEFAULT ''").run()}catch{}try{await env.DB.prepare("ALTER TABLE products ADD COLUMN pattern TEXT DEFAULT ''").run()}catch{}try{await env.DB.prepare("ALTER TABLE products ADD COLUMN gender TEXT DEFAULT ''").run()}catch{}
  try{await env.DB.prepare("ALTER TABLE products ADD COLUMN images_json TEXT DEFAULT '[]'").run()}catch{}
  const products=(await env.DB.prepare("SELECT id,name,description,price,currency,image_url,images_json,category,brand,color,size,material,pattern,gender,availability,slug FROM products WHERE status='published' ORDER BY name COLLATE NOCASE").all()).results||[];
  let displayPhone=String(env.WA_DISPLAY_PHONE_NUMBER||"").replace(/[^0-9]/g,"");
  if(!displayPhone&&env.WA_PHONE_NUMBER_ID&&env.WA_ACCESS_TOKEN){
   try{
    const numberResponse=await fetch("https://graph.facebook.com/"+(env.WA_GRAPH_VERSION||"v27.0")+"/"+env.WA_PHONE_NUMBER_ID+"?fields=display_phone_number",{headers:{authorization:"Bearer "+env.WA_ACCESS_TOKEN}});
    const numberData=await numberResponse.json();
    displayPhone=String(numberData.display_phone_number||"").replace(/[^0-9]/g,"");
   }catch{}
  }
  if(!displayPhone)return new Response("WhatsApp display number could not be retrieved. Configure WA_DISPLAY_PHONE_NUMBER for the product feed.",{status:503,headers:{"content-type":"text/plain; charset=utf-8","cache-control":"no-store"}});
  const headers=["id","title","description","availability","condition","link","image_link","additional_image_link[0]","additional_image_link[1]","additional_image_link[2]","additional_image_link[3]","additional_image_link[4]","additional_image_link[5]","additional_image_link[6]","additional_image_link[7]","additional_image_link[8]","additional_image_link[9]","brand","price","google_product_category","fb_product_category","quantity_to_sell_on_facebook","sale_price","sale_price_effective_date","item_group_id","gender","color","size","age_group","material","pattern","shipping","shipping_weight","offer_disclaimer","offer_disclaimer_url","video[0].url","video[0].tag[0]","address.city","address.country","address.neighborhoods","address.postal_code","address.region","address.street_address","gtin","product_tags[0]","product_tags[1]","availability_polygon_coordinates[0].latitude","availability_polygon_coordinates[0].longitude","availability_polygon_coordinates[1].latitude","availability_polygon_coordinates[1].longitude","availability_polygon_coordinates[2].latitude","availability_polygon_coordinates[2].longitude","availability_polygon_coordinates[3].latitude","availability_polygon_coordinates[3].longitude","availability_circle_origin.latitude","availability_circle_origin.longitude","availability_circle_radius_unit","availability_circle_radius","style[0]"];
  const esc=value=>'"'+String(value??"").replace(/"/g,'""')+'"';
  const lines=[headers.map(esc).join(",")];
  for(const product of products){
   const currency=String(product.currency||"GHS").toUpperCase();
   const category=String(product.category||"General").trim();
   const message="Hello, I would like to order: "+product.name+" ("+currency+" "+Number(product.price).toFixed(2)+").\nOrder reference: WFORM_ORDER:"+product.id;
   const link="https://wa.me/"+displayPhone+"?text="+encodeURIComponent(message);
   const values={
    id:product.id,title:product.name,description:product.description||product.name,
    availability:product.availability==="out of stock"?"out of stock":"in stock",
    condition:"new",link,image_link:product.image_url,...(()=>{let list=[];try{list=JSON.parse(product.images_json||"[]")}catch{};const out={};list.filter(x=>x&&x!==product.image_url).slice(0,10).forEach((x,i)=>{out["additional_image_link["+i+"]"]=x});return out})(),brand:product.brand||"Unbranded",color:product.color||"",size:product.size||"",material:product.material||"",pattern:product.pattern||"",gender:product.gender||"",
    price:Number(product.price).toFixed(2)+" "+currency,
    google_product_category:category,fb_product_category:category,
    "address.city":"Cape Coast","address.country":"Ghana",
    "availability_circle_origin.latitude":"5.1315",
    "availability_circle_origin.longitude":"-1.2795",
    availability_circle_radius_unit:"km",availability_circle_radius:"700"
   };
   lines.push(headers.map(key=>esc(values[key]??"")).join(","));
  }
  return new Response(lines.join(String.fromCharCode(13,10)),{headers:{"content-type":"text/csv; charset=utf-8","content-disposition":'attachment; filename="wform-meta-products.csv"',"cache-control":"no-store, max-age=0, must-revalidate","pragma":"no-cache"}});
 }
 if(p==="/api/health")return j({ok:true,app:"W-Form"});if(p==="/webhooks/whatsapp")return wa(req,env);
 if(p==="/api/auth/status"&&req.method==="GET"){await authReady(env.DB);const row=await env.DB.prepare("SELECT COUNT(*) n FROM admin_users").first();return j({configured:row.n>0,setupRequired:row.n===0,session:!!(await currentAdmin(req,env)),ready:!!env.SESSION_SECRET});}
 if(p==="/api/auth/setup"&&req.method==="POST"){await authReady(env.DB);if(!env.SESSION_SECRET)return j({error:"Initial setup is not configured. Please contact the site administrator."},503);const count=await env.DB.prepare("SELECT COUNT(*) n FROM admin_users").first();if(count.n)return j({error:"Administrator setup has already been completed."},409);const b=await req.json(),email=String(b.email||"").toLowerCase().trim(),password=String(b.password||""),token=String(b.setup_token||"");if(token!=="1234")return j({error:"Temporary passcode is incorrect."},403);if(!emailValid(email))return j({error:"Enter a valid email address."},400);if(password!=="1234")return j({error:"Use the temporary passcode 1234 for first-time setup."},400);const salt=crypto.getRandomValues(new Uint8Array(16)),id=uid();try{await env.DB.prepare("INSERT INTO admin_users(id,email,password_hash,password_salt,must_change_password) VALUES(?,?,?,?,1)").bind(id,email,await passwordHash(password,salt),b64u(salt)).run()}catch(error){const diagnostic=String(error?.message||error||"Unknown setup failure").replace(/[\\r\\n]+/g," ").slice(0,240);console.error("Admin setup database insert failed:",diagnostic);return j({error:"Administrator save failed: "+diagnostic},500)}return authResponse({id,email},env);}
 if(p==="/api/auth/login"&&req.method==="POST"){await authReady(env.DB);if(!env.SESSION_SECRET)return j({error:"Native login is not configured. Add SESSION_SECRET to Worker secrets."},503);const ip=await authIpKey(req),now=Math.floor(Date.now()/1000),attempt=await env.DB.prepare("SELECT attempts,window_start,locked_until FROM auth_login_attempts WHERE ip_hash=?").bind(ip).first();if(attempt?.locked_until>now)return j({error:"Too many unsuccessful attempts. Try again in 15 minutes."},429);const b=await req.json(),email=String(b.email||"").toLowerCase().trim(),password=String(b.password||"");if(!email||!password||password.length>1024)return j({error:"Enter your email and password."},400);const user=await env.DB.prepare("SELECT * FROM admin_users WHERE email=?").bind(email).first();const valid=user&&secureEqual(await passwordHash(password,fromB64u(user.password_salt)),user.password_hash);if(!valid){const within=attempt&&now-attempt.window_start<900,attempts=within?attempt.attempts+1:1,windowStart=within?attempt.window_start:now,lockedUntil=attempts>=8?now+900:0;await env.DB.prepare("INSERT INTO auth_login_attempts(ip_hash,attempts,window_start,locked_until) VALUES(?,?,?,?) ON CONFLICT(ip_hash) DO UPDATE SET attempts=excluded.attempts,window_start=excluded.window_start,locked_until=excluded.locked_until").bind(ip,attempts,windowStart,lockedUntil).run();return j({error:lockedUntil?"Too many unsuccessful attempts. Try again in 15 minutes.":"Email or password is incorrect."},lockedUntil?429:401);}await env.DB.prepare("DELETE FROM auth_login_attempts WHERE ip_hash=?").bind(ip).run();return authResponse(user,env);}
 if(p==="/api/auth/logout"&&req.method==="POST"){const user=await currentAdmin(req,env);if(user){const raw=(req.headers.get("Cookie")||"").split(";").map(x=>x.trim()).find(x=>x.startsWith("wform_session="))?.slice(14);const parsed=raw&&await verifySession(raw,env.SESSION_SECRET);if(parsed)await env.DB.prepare("DELETE FROM admin_sessions WHERE id=?").bind(parsed.sid).run();}return new Response(JSON.stringify({ok:true}),{headers:{"content-type":"application/json","cache-control":"no-store","set-cookie":"wform_session=; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=0"}});}
 if(p==="/api/auth/session"&&req.method==="GET"){const user=await currentAdmin(req,env);return user?j({authenticated:true,email:user.email,mustChangePassword:!!user.must_change_password}):j({authenticated:false},401);}
 if(p==="/api/auth/password"&&req.method==="POST"){const user=await currentAdmin(req,env);if(!user)return j({error:"Please sign in again."},401);const b=await req.json(),oldPassword=String(b.current_password||""),newPassword=String(b.new_password||""),row=await env.DB.prepare("SELECT * FROM admin_users WHERE id=?").bind(user.id).first();if(!row||!secureEqual(await passwordHash(oldPassword,fromB64u(row.password_salt)),row.password_hash))return j({error:"Current password is incorrect."},401);if(newPassword.length<12||newPassword.length>1024)return j({error:"New password must be at least 12 characters."},400);const salt=crypto.getRandomValues(new Uint8Array(16));await env.DB.prepare("UPDATE admin_users SET password_hash=?,password_salt=?,must_change_password=0 WHERE id=?").bind(await passwordHash(newPassword,salt),b64u(salt),user.id).run();await env.DB.prepare("DELETE FROM admin_sessions WHERE user_id=?").bind(user.id).run();return new Response(JSON.stringify({ok:true,message:"Password changed. Please sign in again."}),{headers:{"content-type":"application/json","cache-control":"no-store","set-cookie":"wform_session=; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=0"}});}
 if(p.startsWith("/api/admin")){const admin=await currentAdmin(req,env);if(!admin)return j({error:"Admin login required."},401);if(admin.must_change_password)return j({error:"Change your temporary password before continuing."},403);}
 try{
 if(p==="/api/admin/product-images"&&req.method==="POST"){
  const form=await req.formData(),file=form.get("file");
  if(!(file instanceof File))return j({error:"Choose an image file to upload."},400);
  if(!["image/jpeg","image/png","image/webp"].includes(file.type))return j({error:"Upload a JPG, PNG or WebP image."},400);
  if(file.size>8*1024*1024)return j({error:"Image must be 8 MB or smaller."},400);
  const ext=file.type==="image/png"?"png":file.type==="image/webp"?"webp":"jpg",key=uid()+"."+ext;
  await env.PRODUCT_IMAGES.put(key,file.stream(),{httpMetadata:{contentType:file.type,cacheControl:"public, max-age=31536000, immutable"}});
  return j({ok:true,url:new URL(req.url).origin+"/product-images/"+key},201);
 }
 if(p==="/api/admin/products"&&req.method==="GET"){
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS products(id TEXT PRIMARY KEY,slug TEXT NOT NULL UNIQUE,name TEXT NOT NULL,description TEXT DEFAULT '',price REAL NOT NULL,currency TEXT NOT NULL DEFAULT 'GHS',image_url TEXT NOT NULL,category TEXT DEFAULT '',brand TEXT DEFAULT '',availability TEXT NOT NULL DEFAULT 'in stock',status TEXT NOT NULL DEFAULT 'published',meta_product_id TEXT,meta_sync_status TEXT DEFAULT 'pending',meta_sync_error TEXT,created_at TEXT DEFAULT CURRENT_TIMESTAMP,updated_at TEXT DEFAULT CURRENT_TIMESTAMP)").run();try{await env.DB.prepare("ALTER TABLE products ADD COLUMN color TEXT DEFAULT ''").run()}catch{}try{await env.DB.prepare("ALTER TABLE products ADD COLUMN size TEXT DEFAULT ''").run()}catch{}try{await env.DB.prepare("ALTER TABLE products ADD COLUMN material TEXT DEFAULT ''").run()}catch{}try{await env.DB.prepare("ALTER TABLE products ADD COLUMN pattern TEXT DEFAULT ''").run()}catch{}try{await env.DB.prepare("ALTER TABLE products ADD COLUMN gender TEXT DEFAULT ''").run()}catch{}
  try{await env.DB.prepare("ALTER TABLE products ADD COLUMN images_json TEXT DEFAULT '[]'").run()}catch{}
  const rows=(await env.DB.prepare("SELECT * FROM products ORDER BY created_at DESC").all()).results||[];
  return j(rows.map(row=>({...row,images:JSON.parse(row.images_json||"[]")})));
 }
 if(p==="/api/admin/products"&&req.method==="POST"){
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS products(id TEXT PRIMARY KEY,slug TEXT NOT NULL UNIQUE,name TEXT NOT NULL,description TEXT DEFAULT '',price REAL NOT NULL,currency TEXT NOT NULL DEFAULT 'GHS',image_url TEXT NOT NULL,category TEXT DEFAULT '',brand TEXT DEFAULT '',availability TEXT NOT NULL DEFAULT 'in stock',status TEXT NOT NULL DEFAULT 'published',meta_product_id TEXT,meta_sync_status TEXT DEFAULT 'pending',meta_sync_error TEXT,created_at TEXT DEFAULT CURRENT_TIMESTAMP,updated_at TEXT DEFAULT CURRENT_TIMESTAMP)").run();try{await env.DB.prepare("ALTER TABLE products ADD COLUMN color TEXT DEFAULT ''").run()}catch{}try{await env.DB.prepare("ALTER TABLE products ADD COLUMN size TEXT DEFAULT ''").run()}catch{}try{await env.DB.prepare("ALTER TABLE products ADD COLUMN material TEXT DEFAULT ''").run()}catch{}try{await env.DB.prepare("ALTER TABLE products ADD COLUMN pattern TEXT DEFAULT ''").run()}catch{}try{await env.DB.prepare("ALTER TABLE products ADD COLUMN gender TEXT DEFAULT ''").run()}catch{}
  const b=await req.json(),name=String(b.name||"").trim(),description=String(b.description||"").trim(),image=String(b.image_url||"").trim(),price=Number(b.price),currency=String(b.currency||"GHS").toUpperCase(),productSlug=slug(b.slug||name);
  if(!name||name.length>200)return j({error:"Enter a product name (up to 200 characters)."},400);
  if(!productSlug)return j({error:"Enter a valid product name or slug."},400);
  if(!Number.isFinite(price)||price<0)return j({error:"Enter a valid product price."},400);
  if(!/^https:\/\//i.test(image)||image.length>2048)return j({error:"Product image must be a public HTTPS image URL."},400);
  if(!/^[A-Z]{3}$/.test(currency))return j({error:"Currency must be a 3-letter ISO code, e.g. GHS."},400);
  const id=uid(),availability=b.availability==="out of stock"?"out of stock":"in stock",status=b.status==="draft"?"draft":"published";
  try{await env.DB.prepare("INSERT INTO products(id,slug,name,description,price,currency,image_url,images_json,category,brand,color,size,material,pattern,gender,availability,status) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)").bind(id,productSlug,name,description,price,currency,(Array.isArray(b.images)&&b.images[0])||image,JSON.stringify(Array.isArray(b.images)?b.images:[image]),String(b.category||"").slice(0,100),String(b.brand||"").slice(0,100),String(b.color||"").slice(0,120),String(b.size||"").slice(0,120),String(b.material||"").slice(0,120),String(b.pattern||"").slice(0,120),String(b.gender||"").slice(0,80),availability,status).run()}catch(e){return j({error:"Could not save product. Check that its URL/slug is unique."},409)}
  return j({ok:true,id,meta_sync_status:"pending"},201);
 }
 const productMatch=p.match(/^\/api\/admin\/products\/([^/]+)$/);
 if(productMatch&&req.method==="PUT"){
  const id=decodeURIComponent(productMatch[1]),b=await req.json(),name=String(b.name||"").trim(),description=String(b.description||"").trim(),image=String(b.image_url||"").trim(),price=Number(b.price),currency=String(b.currency||"GHS").toUpperCase(),productSlug=slug(b.slug||name);
  if(!name||name.length>200||!productSlug)return j({error:"Enter a valid product name and slug."},400);
  if(!Number.isFinite(price)||price<0)return j({error:"Enter a valid product price."},400);
  if(!/^https:\/\//i.test(image)||image.length>2048)return j({error:"Product image must be a public HTTPS image URL."},400);
  if(!/^[A-Z]{3}$/.test(currency))return j({error:"Currency must be a 3-letter ISO code, e.g. GHS."},400);
  try{const result=await env.DB.prepare("UPDATE products SET slug=?,name=?,description=?,price=?,currency=?,image_url=?,images_json=?,category=?,brand=?,color=?,size=?,material=?,pattern=?,gender=?,availability=?,status=?,updated_at=datetime('now'),meta_sync_status='pending',meta_sync_error=NULL WHERE id=?").bind(productSlug,name,description,price,currency,(Array.isArray(b.images)&&b.images[0])||image,JSON.stringify(Array.isArray(b.images)?b.images:[image]),String(b.category||"").slice(0,100),String(b.brand||"").slice(0,100),String(b.color||"").slice(0,120),String(b.size||"").slice(0,120),String(b.material||"").slice(0,120),String(b.pattern||"").slice(0,120),String(b.gender||"").slice(0,80),b.availability==="out of stock"?"out of stock":"in stock",b.status==="draft"?"draft":"published",id).run();if(!result.meta.changes)return j({error:"Product not found."},404)}catch(e){return j({error:"Could not update product. Check that its slug is unique."},409)}
  return j({ok:true,id,meta_sync_status:"pending"});
 }
 if(productMatch&&req.method==="DELETE"){
  const id=decodeURIComponent(productMatch[1]);await env.DB.prepare("DELETE FROM products WHERE id=?").bind(id).run();return j({ok:true});
 }
 if(p==="/api/public/forms"&&req.method==="GET")return j((await env.DB.prepare("SELECT id,title,slug,description FROM forms WHERE status='published'").all()).results);
 let pub=p.match(/^\/api\/public\/forms\/([^/]+)$/);if(pub&&req.method==="GET"){const f=await env.DB.prepare("SELECT * FROM forms WHERE slug=? AND status='published'").bind(pub[1]).first();return f?j({...f,fields:await getFields(env.DB,f.id)}):j({error:"Not found"},404)}
 if(p==="/api/public/submissions"&&req.method==="POST"){const b=await req.json(),f=await env.DB.prepare("SELECT * FROM forms WHERE slug=? AND status='published'").bind(b.slug).first();if(!f)return j({error:"Form not found"},404);if(!b.consent)return j({error:"Consent is required"},400);const fs=await getFields(env.DB,f.id),vals=b.values||{};for(const x of fs){const v=vals[x.field_key];if(x.required&&(v===undefined||v===null||v===""))return j({error:x.label+" is required"},400);if(v!==undefined&&["single_select","select","multi_select"].includes(x.type)){const a=Array.isArray(v)?v:[v],opts=dec(x.options_json)||[];if(a.some(z=>!opts.includes(z)))return j({error:"Invalid choice for "+x.label},400)}}const sid=uid();await env.DB.prepare("INSERT INTO submissions(id,form_id,source,contact_phone,contact_name,consent) VALUES(?,?,'web',?,?,1)").bind(sid,f.id,vals.phone||null,vals.full_name||null).run();for(const x of fs)if(Object.hasOwn(vals,x.field_key))await env.DB.prepare("INSERT INTO responses(id,submission_id,field_id,value_json) VALUES(?,?,?,?)").bind(uid(),sid,x.id,JSON.stringify(vals[x.field_key])).run();return j({ok:true,id:sid,message:f.confirmation_message},201)}
 if(p==="/api/admin/whatsapp/profile-picture"&&req.method==="GET"){
  if(!env.WA_PHONE_NUMBER_ID||!env.WA_ACCESS_TOKEN)return j({error:"WhatsApp credentials are not configured."},400);
  const url="https://graph.facebook.com/"+(env.WA_GRAPH_VERSION||"v27.0")+"/"+encodeURIComponent(env.WA_PHONE_NUMBER_ID)+"/whatsapp_business_profile?fields=profile_picture_url";
  const response=await fetch(url,{headers:{authorization:"Bearer "+env.WA_ACCESS_TOKEN}});
  const data=await response.json();
  if(!response.ok)return j({error:data.error?.message||"Meta could not retrieve the WhatsApp profile picture.",details:data.error||null},502);
  const profile=Array.isArray(data.data)?data.data[0]||{}:data;
  return j({profile_picture_url:profile.profile_picture_url||""});
 }
 if(p==="/api/admin/whatsapp/profile-picture"&&req.method==="POST"){
  if(!env.WA_PHONE_NUMBER_ID||!env.WA_ACCESS_TOKEN)return j({error:"WhatsApp credentials are not configured."},400);
  const form=await req.formData(),file=form.get("file");
  if(!file||typeof file.arrayBuffer!=="function"||!file.size)return j({error:"Choose a JPG image to upload."},400);
  if(file.type!=="image/jpeg")return j({error:"WhatsApp profile pictures must be JPG/JPEG images."},415);
  if(file.size>5*1024*1024)return j({error:"Profile picture must be 5 MB or smaller."},413);
  const appId=env.META_APP_ID||"1013953047058135";
  const startUrl=new URL("https://graph.facebook.com/"+(env.WA_GRAPH_VERSION||"v27.0")+"/"+appId+"/uploads");
  startUrl.searchParams.set("file_length",String(file.size));
  startUrl.searchParams.set("file_type",file.type);
  startUrl.searchParams.set("file_name",String(file.name||"whatsapp-profile.jpg").slice(0,255));
  const start=await fetch(startUrl.toString(),{method:"POST",headers:{authorization:"Bearer "+env.WA_ACCESS_TOKEN}});
  const session=await start.json();
  if(!start.ok||!session.id)return j({error:session.error?.message||"Meta could not start the profile picture upload.",details:session.error||null},502);
  const upload=await fetch("https://graph.facebook.com/"+(env.WA_GRAPH_VERSION||"v27.0")+"/"+session.id,{method:"POST",headers:{authorization:"Bearer "+env.WA_ACCESS_TOKEN,file_offset:"0"},body:await file.arrayBuffer()});
  const uploaded=await upload.json();
  if(!upload.ok||!uploaded.h)return j({error:uploaded.error?.message||"Meta could not finish the profile picture upload.",details:uploaded.error||null},502);
  const update=await fetch("https://graph.facebook.com/"+(env.WA_GRAPH_VERSION||"v27.0")+"/"+encodeURIComponent(env.WA_PHONE_NUMBER_ID)+"/whatsapp_business_profile",{method:"POST",headers:{authorization:"Bearer "+env.WA_ACCESS_TOKEN,"content-type":"application/json"},body:JSON.stringify({messaging_product:"whatsapp",profile_picture_handle:uploaded.h})});
  const result=await update.json();
  if(!update.ok)return j({error:result.error?.message||"Meta rejected the WhatsApp profile picture update. Check that the access token has whatsapp_business_management permission.",details:result.error||null},502);
  const profileResponse=await fetch("https://graph.facebook.com/"+(env.WA_GRAPH_VERSION||"v27.0")+"/"+encodeURIComponent(env.WA_PHONE_NUMBER_ID)+"/whatsapp_business_profile?fields=profile_picture_url",{headers:{authorization:"Bearer "+env.WA_ACCESS_TOKEN}});
  const profileData=await profileResponse.json();
  const profile=Array.isArray(profileData.data)?profileData.data[0]||{}:profileData;
  return j({ok:true,profile_picture_url:profile.profile_picture_url||"",meta:result});
 }
 if(p==="/api/admin/whatsapp/business-profile"&&req.method==="GET"){
  await ensureAppSettings(env.DB);
  const row=await env.DB.prepare("SELECT setting_value FROM app_settings WHERE setting_key='whatsapp_business_profile'").first();
  return j(dec(row?.setting_value)||{});
 }
 if(p==="/api/admin/whatsapp/business-profile"&&req.method==="PUT"){
  const b=await req.json();
  const fields=["business_name","business_category","about","description","email","website","address","opening_hours","welcome_message","order_acknowledgement","out_of_stock_message","away_message"];
  const profile={};
  for(const key of fields)profile[key]=String(b[key]||"").trim();
  const limits={business_name:256,business_category:32,about:139,description:512,email:128,website:256,address:256,opening_hours:1000,welcome_message:4096,order_acknowledgement:4096,out_of_stock_message:4096,away_message:4096};
  for(const [key,max] of Object.entries(limits))if(profile[key].length>max)return j({error:key.replaceAll("_"," ")+" is too long (maximum "+max+" characters)."},400);
  if(profile.email&&!emailValid(profile.email))return j({error:"Enter a valid business email address."},400);
  if(profile.website&&!/^https?:\/\//i.test(profile.website))return j({error:"Website must start with https://."},400);
  await ensureAppSettings(env.DB);
  await env.DB.prepare("INSERT INTO app_settings(setting_key,setting_value,updated_at) VALUES('whatsapp_business_profile',?,datetime('now')) ON CONFLICT(setting_key) DO UPDATE SET setting_value=excluded.setting_value,updated_at=datetime('now')").bind(JSON.stringify(profile)).run();
  let metaSync={attempted:false,ok:false,message:"Saved in W-Form. Business name and opening hours must be changed in WhatsApp Manager."};
  if(env.WA_PHONE_NUMBER_ID&&env.WA_ACCESS_TOKEN){
   const graphPayload={messaging_product:"whatsapp",vertical:profile.business_category||"OTHER"};for(const key of ["about","address","description","email"])if(profile[key])graphPayload[key]=profile[key];if(profile.website)graphPayload.websites=[profile.website];
   try{
    const response=await fetch("https://graph.facebook.com/"+(env.WA_GRAPH_VERSION||"v27.0")+"/"+env.WA_PHONE_NUMBER_ID+"/whatsapp_business_profile",{method:"POST",headers:{authorization:"Bearer "+env.WA_ACCESS_TOKEN,"content-type":"application/json"},body:JSON.stringify(graphPayload)});
    const result=await response.json();
    metaSync={attempted:true,ok:response.ok,message:response.ok?"WhatsApp Business profile details sent to Meta successfully.":String(result.error?.message||"Meta could not update the business profile.")};
   }catch(error){metaSync={attempted:true,ok:false,message:"Saved in W-Form, but Meta profile update failed: "+String(error?.message||error)}}
  }
  return j({ok:true,profile,meta_sync:metaSync});
 }
 if(p==="/api/admin/whatsapp/settings"&&req.method==="GET"){await ensureAppSettings(env.DB);const row=await env.DB.prepare("SELECT setting_value FROM app_settings WHERE setting_key='whatsapp_consent_message'").first();const enabled=await env.DB.prepare("SELECT setting_value FROM app_settings WHERE setting_key='whatsapp_forms_enabled'").first();const ai=await env.DB.prepare("SELECT setting_value FROM app_settings WHERE setting_key='whatsapp_ai_enabled'").first();return j({whatsapp_ai_enabled:ai?.setting_value!=="false",consent_message:row?.setting_value||"Welcome to {form_title}. I will guide you through the registration one question at a time.\n\nReply YES to agree that your answers and phone number may be used for this registration. Reply NO to cancel. You can type SKIP to skip a question, BACK to return to the previous question, REPEAT to hear a question again, HELP for instructions, or STOP to opt out. Send FORMS to see other published forms.",whatsapp_forms_enabled:enabled?.setting_value!=="false"});}
 if(p==="/api/admin/whatsapp/settings"&&req.method==="PUT"){const b=await req.json();await ensureAppSettings(env.DB);if(typeof b.whatsapp_ai_enabled==="boolean")await env.DB.prepare("INSERT INTO app_settings(setting_key,setting_value,updated_at) VALUES('whatsapp_ai_enabled',?,datetime('now')) ON CONFLICT(setting_key) DO UPDATE SET setting_value=excluded.setting_value,updated_at=datetime('now')").bind(String(b.whatsapp_ai_enabled)).run();if(typeof b.whatsapp_forms_enabled==="boolean")await env.DB.prepare("INSERT INTO app_settings(setting_key,setting_value,updated_at) VALUES('whatsapp_forms_enabled',?,datetime('now')) ON CONFLICT(setting_key) DO UPDATE SET setting_value=excluded.setting_value,updated_at=datetime('now')").bind(String(b.whatsapp_forms_enabled)).run();const message=String(b.consent_message||"").trim();if(!message&&(typeof b.whatsapp_forms_enabled==="boolean"||typeof b.whatsapp_ai_enabled==="boolean")){const ai=await env.DB.prepare("SELECT setting_value FROM app_settings WHERE setting_key='whatsapp_ai_enabled'").first();const forms=await env.DB.prepare("SELECT setting_value FROM app_settings WHERE setting_key='whatsapp_forms_enabled'").first();return j({ok:true,whatsapp_ai_enabled:ai?.setting_value!=="false",whatsapp_forms_enabled:forms?.setting_value!=="false"});}if(!message)return j({error:"The consent message cannot be empty."},400);if(message.length>4096)return j({error:"The consent message must be 4,096 characters or fewer."},400);await ensureAppSettings(env.DB);await env.DB.prepare("INSERT INTO app_settings(setting_key,setting_value,updated_at) VALUES('whatsapp_consent_message',?,datetime('now')) ON CONFLICT(setting_key) DO UPDATE SET setting_value=excluded.setting_value,updated_at=datetime('now')").bind(message).run();const enabled=await env.DB.prepare("SELECT setting_value FROM app_settings WHERE setting_key='whatsapp_forms_enabled'").first();const ai=await env.DB.prepare("SELECT setting_value FROM app_settings WHERE setting_key='whatsapp_ai_enabled'").first();return j({ok:true,consent_message:message,whatsapp_ai_enabled:ai?.setting_value!=="false",whatsapp_forms_enabled:enabled?.setting_value!=="false"});}
 if(p==="/api/admin/overview"){const a=await env.DB.prepare("SELECT COUNT(*) n FROM submissions").first(),b=await env.DB.prepare("SELECT COUNT(*) n FROM forms WHERE status='published'").first(),c=await env.DB.prepare("SELECT COUNT(*) n FROM submissions WHERE date(created_at)=date('now')").first();return j({submissions:a.n,forms:b.n,today:c.n})}
 if(p==="/api/admin/forms"&&req.method==="GET")return j((await env.DB.prepare("SELECT f.*,(SELECT COUNT(*) FROM submissions s WHERE s.form_id=f.id) submissions FROM forms f ORDER BY created_at DESC").all()).results);
 if(p==="/api/admin/forms"&&req.method==="POST"){const b=await req.json(),fid=uid(),s=slug(b.slug||b.title);if(!b.title||!s)return j({error:"Title is required"},400);await env.DB.prepare("INSERT INTO forms(id,title,slug,description,status) VALUES(?,?,?,?,?)").bind(fid,b.title,s,b.description||"",b.status||"draft").run();return j({id:fid,slug:s},201)}
 let fr=p.match(/^\/api\/admin\/forms\/([^/]+)$/);if(fr&&req.method==="GET"){const f=await env.DB.prepare("SELECT * FROM forms WHERE id=?").bind(fr[1]).first();return f?j({...f,fields:await getFields(env.DB,f.id)}):j({error:"Not found"},404)}
 if(fr&&req.method==="PUT"){
  const b=await req.json();
  const exists=await env.DB.prepare("SELECT id FROM forms WHERE id=?").bind(fr[1]).first();
  if(!exists)return j({error:"Form not found. Please reopen the form and try again."},404);
  await env.DB.prepare("UPDATE forms SET title=?,description=?,status=?,confirmation_message=?,updated_at=datetime('now') WHERE id=?").bind(b.title,b.description||"",b.status,b.confirmation_message||"Thank you for registering.",fr[1]).run();
  if(Array.isArray(b.fields)){
   const oldFields=(await env.DB.prepare("SELECT id FROM form_fields WHERE form_id=?").bind(fr[1]).all()).results||[];
   const oldIds=new Set(oldFields.map(x=>x.id));
   const incoming=b.fields.map((f,i)=>({...f,id:f.id||uid(),position:i}));
   const incomingIds=new Set(incoming.map(f=>f.id));
   const usedKeys=new Set();
   const normalized=incoming.map(f=>{
    let key=slug(f.field_key||f.label).replace(/-/g,"_")||"question";
    const base=key;let n=2;while(usedKeys.has(key))key=base+"_"+n++;
    usedKeys.add(key);return {...f,field_key:key};
   });
   const statements=[env.DB.prepare("UPDATE form_fields SET field_key='__tmp__'||id WHERE form_id=?").bind(fr[1])];
   for(const old of oldFields){
    if(!incomingIds.has(old.id)){
     statements.push(env.DB.prepare("DELETE FROM form_fields WHERE id=? AND NOT EXISTS(SELECT 1 FROM responses WHERE field_id=?)").bind(old.id,old.id));
     statements.push(env.DB.prepare("UPDATE form_fields SET label='[Archived] '||label,field_key='__archived__'||id WHERE id=? AND EXISTS(SELECT 1 FROM responses WHERE field_id=?)").bind(old.id,old.id));
    }
   }
   for(const f of normalized){
    const values=[f.label, f.field_key, f.type, f.required?1:0, JSON.stringify(f.options||[]), f.help_text||"", f.position];
    if(oldIds.has(f.id))statements.push(env.DB.prepare("UPDATE form_fields SET label=?,field_key=?,type=?,required=?,options_json=?,help_text=?,position=? WHERE id=? AND form_id=?").bind(...values,f.id,fr[1]));
    else statements.push(env.DB.prepare("INSERT INTO form_fields(id,form_id,label,field_key,type,required,options_json,help_text,position) VALUES(?,?,?,?,?,?,?,?,?)").bind(f.id,fr[1],f.label,f.field_key,f.type,f.required?1:0,JSON.stringify(f.options||[]),f.help_text||"",f.position));
   }
   await env.DB.batch(statements);
  }
  return j({ok:true});
 }
 if(p==="/api/admin/submissions"&&req.method==="GET"){const q=u.searchParams.get("q")||"",f=u.searchParams.get("form")||"",rows=(await env.DB.prepare("SELECT s.*,f.title form_title FROM submissions s JOIN forms f ON f.id=s.form_id WHERE (?='' OR s.form_id=?) AND (?='' OR s.contact_phone LIKE ? OR s.contact_name LIKE ?) ORDER BY s.created_at DESC LIMIT 1000").bind(f,f,q,"%"+q+"%","%"+q+"%").all()).results,out=[];for(const s of rows){const r=(await env.DB.prepare("SELECT ff.label,r.value_json FROM responses r JOIN form_fields ff ON ff.id=r.field_id WHERE r.submission_id=?").bind(s.id).all()).results;s.answers=Object.fromEntries(r.map(x=>[x.label,dec(x.value_json)]));out.push(s)}return j(out)}
 if(p==="/api/admin/submissions/bulk-delete"&&req.method==="POST"){const body=await req.json().catch(()=>({})),ids=[...new Set((Array.isArray(body.ids)?body.ids:[]).filter(id=>typeof id==="string"&&id.length>0&&id.length<=100))];if(!ids.length)return j({error:"Select at least one submission to delete."},400);if(ids.length>500)return j({error:"You can delete up to 500 submissions at a time."},400);let deleted=0;for(let i=0;i<ids.length;i+=40){const chunk=ids.slice(i,i+40),statements=[];for(const id of chunk){statements.push(env.DB.prepare("DELETE FROM conversations WHERE submission_id=?").bind(id));statements.push(env.DB.prepare("DELETE FROM submissions WHERE id=?").bind(id))}const results=await env.DB.batch(statements);for(let k=1;k<results.length;k+=2)deleted+=results[k]?.meta?.changes||0}return j({ok:true,deleted})}
 let sr=p.match(/^\/api\/admin\/submissions\/([^/]+)$/);if(sr&&req.method==="DELETE"){await env.DB.prepare("DELETE FROM conversations WHERE submission_id=?").bind(sr[1]).run();await env.DB.prepare("DELETE FROM submissions WHERE id=?").bind(sr[1]).run();return j({ok:true})}
 if(p==="/api/admin/export.csv"){
  const rows=(await env.DB.prepare("SELECT s.*,f.title form_title FROM submissions s JOIN forms f ON f.id=s.form_id ORDER BY s.created_at DESC").all()).results;
  const headers=["id","form","source","name","phone","status","consent","created_at"],extra=(await env.DB.prepare("SELECT DISTINCT ff.label FROM form_fields ff JOIN responses r ON r.field_id=ff.id ORDER BY ff.label").all()).results.map(x=>x.label);
  const esc=x=>'"'+String(x??"").replace(/"/g,'""')+'"',lines=[headers.concat(extra).map(esc).join(",")];
  for(const s of rows){const ans=(await env.DB.prepare("SELECT ff.label,r.value_json FROM responses r JOIN form_fields ff ON ff.id=r.field_id WHERE r.submission_id=?").bind(s.id).all()).results,values=Object.fromEntries(ans.map(x=>[x.label,dec(x.value_json)]));lines.push([s.id,s.form_title,s.source,s.contact_name,s.contact_phone,s.status,s.consent,s.created_at,...extra.map(k=>Array.isArray(values[k])?values[k].join("; "):values[k])].map(esc).join(","))}
  return new Response(lines.join("\r\n"),{headers:{"content-type":"text/csv; charset=utf-8","content-disposition":'attachment; filename="wform-submissions.csv"',"cache-control":"no-store"}})
 }
 if(p==="/api/admin/whatsapp/test"&&req.method==="POST"){
  const last=await env.DB.prepare("SELECT c.id conversation_id,c.wa_id FROM wa_messages m JOIN conversations c ON c.id=m.conversation_id WHERE m.direction='in' ORDER BY m.created_at DESC LIMIT 1").first();
  if(!last)return j({error:"No incoming WhatsApp sender is recorded yet."},404);
  const body="Hi, this is a test message from W-Form. Please reply to confirm the WhatsApp connection is working.";
  try{
   const result=await send(env,last.wa_id,{type:"text",text:{body}});
   const messageId=result?.messages?.[0]?.id||null;
   await env.DB.prepare("INSERT INTO wa_messages(id,conversation_id,direction,message_type,message_id,body) VALUES(?,?,'out','text',?,?)").bind(uid(),last.conversation_id,messageId,body).run();
   return j({ok:true,recipient:last.wa_id,message_id:messageId,meta_accepted:true});
  }catch(error){console.error("WFORM_WHATSAPP_TEST_ERROR",String(error?.message||error));return j({ok:false,error:String(error?.message||error),meta_accepted:false},502)}
 }
 if(p==="/api/admin/dashboard"&&req.method==="GET"){
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS whatsapp_orders(id TEXT PRIMARY KEY,product_id TEXT NOT NULL,product_name TEXT NOT NULL,customer_phone TEXT NOT NULL,customer_name TEXT DEFAULT '',quantity INTEGER NOT NULL DEFAULT 1,unit_price REAL NOT NULL,currency TEXT NOT NULL DEFAULT 'GHS',status TEXT NOT NULL DEFAULT 'new',whatsapp_message_id TEXT UNIQUE,created_at TEXT DEFAULT CURRENT_TIMESTAMP,updated_at TEXT DEFAULT CURRENT_TIMESTAMP)").run();
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS products(id TEXT PRIMARY KEY,slug TEXT NOT NULL UNIQUE,name TEXT NOT NULL,description TEXT DEFAULT '',price REAL NOT NULL,currency TEXT NOT NULL DEFAULT 'GHS',image_url TEXT NOT NULL,category TEXT DEFAULT '',brand TEXT DEFAULT '',availability TEXT NOT NULL DEFAULT 'in stock',status TEXT NOT NULL DEFAULT 'published',meta_product_id TEXT,meta_sync_status TEXT DEFAULT 'pending',meta_sync_error TEXT,created_at TEXT DEFAULT CURRENT_TIMESTAMP,updated_at TEXT DEFAULT CURRENT_TIMESTAMP)").run();try{await env.DB.prepare("ALTER TABLE products ADD COLUMN color TEXT DEFAULT ''").run()}catch{}try{await env.DB.prepare("ALTER TABLE products ADD COLUMN size TEXT DEFAULT ''").run()}catch{}try{await env.DB.prepare("ALTER TABLE products ADD COLUMN material TEXT DEFAULT ''").run()}catch{}try{await env.DB.prepare("ALTER TABLE products ADD COLUMN pattern TEXT DEFAULT ''").run()}catch{}try{await env.DB.prepare("ALTER TABLE products ADD COLUMN gender TEXT DEFAULT ''").run()}catch{}
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS wa_inbox_threads(phone TEXT PRIMARY KEY,display_name TEXT DEFAULT '',created_at TEXT DEFAULT CURRENT_TIMESTAMP,updated_at TEXT DEFAULT CURRENT_TIMESTAMP)").run();
  await env.DB.prepare("ALTER TABLE wa_inbox_threads ADD COLUMN last_read_at TEXT").run().catch(()=>{});
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS wa_inbox_messages(id TEXT PRIMARY KEY,phone TEXT NOT NULL,direction TEXT NOT NULL,message_type TEXT DEFAULT 'text',message_id TEXT UNIQUE,body TEXT DEFAULT '',status TEXT DEFAULT 'sent',created_at TEXT DEFAULT CURRENT_TIMESTAMP)").run();
  try{await env.DB.prepare("ALTER TABLE wa_inbox_messages ADD COLUMN status TEXT DEFAULT 'sent'").run()}catch{}
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS wa_business_events(id TEXT PRIMARY KEY,field TEXT NOT NULL,payload_json TEXT NOT NULL,created_at TEXT DEFAULT CURRENT_TIMESTAMP)").run();
  const metrics=await env.DB.prepare("SELECT (SELECT COUNT(*) FROM whatsapp_orders WHERE created_at>=datetime('now','-30 days')) orders_30d,(SELECT COUNT(*) FROM whatsapp_orders WHERE created_at>=datetime('now','-7 days')) orders_7d,(SELECT COUNT(*) FROM whatsapp_orders WHERE status='new') new_orders,(SELECT COUNT(*) FROM whatsapp_orders WHERE status IN ('new','confirmed','processing')) pending_orders,(SELECT COUNT(*) FROM whatsapp_orders) orders_total,(SELECT COALESCE(SUM(unit_price*quantity),0) FROM whatsapp_orders WHERE status<>'cancelled' AND created_at>=datetime('now','-30 days')) sales_total,(SELECT COALESCE(AVG(unit_price*quantity),0) FROM whatsapp_orders WHERE status<>'cancelled' AND created_at>=datetime('now','-30 days')) average_order,(SELECT COUNT(*) FROM wa_inbox_messages m JOIN wa_inbox_threads t ON t.phone=m.phone WHERE m.direction='in' AND (t.last_read_at IS NULL OR m.created_at>t.last_read_at)) unread_messages,(SELECT COUNT(*) FROM wa_inbox_threads) conversations,(SELECT COUNT(*) FROM wa_inbox_messages WHERE direction='in' AND created_at>=datetime('now','start of day')) messages_today,(SELECT COUNT(*) FROM products WHERE status='published') published_products,(SELECT COUNT(*) FROM products WHERE availability='out of stock' AND status='published') out_of_stock").first();
  const orderDays=(await env.DB.prepare("SELECT date(created_at) day,COUNT(*) count FROM whatsapp_orders WHERE created_at>=datetime('now','-6 days','start of day') GROUP BY date(created_at)").all()).results||[];
  const salesDays=(await env.DB.prepare("SELECT date(created_at) day,COALESCE(SUM(unit_price*quantity),0) amount FROM whatsapp_orders WHERE status<>'cancelled' AND created_at>=datetime('now','-6 days','start of day') GROUP BY date(created_at)").all()).results||[];
  const dates=Array.from({length:7},(_,i)=>{const d=new Date();d.setUTCHours(0,0,0,0);d.setUTCDate(d.getUTCDate()-6+i);return d.toISOString().slice(0,10)});
  const ordersChart=dates.map(day=>({day,label:new Date(day+"T00:00:00Z").toLocaleDateString("en",{weekday:"short",timeZone:"UTC"}),count:Number(orderDays.find(x=>x.day===day)?.count||0)}));
  const revenueChart=dates.map(day=>({day,label:new Date(day+"T00:00:00Z").toLocaleDateString("en",{weekday:"short",timeZone:"UTC"}),amount:Number(salesDays.find(x=>x.day===day)?.amount||0)}));
  const pipelineRows=(await env.DB.prepare("SELECT status,COUNT(*) count FROM whatsapp_orders GROUP BY status").all()).results||[];
  const pipeline=[["new","New"],["confirmed","Confirmed"],["processing","Processing"],["completed","Completed"],["cancelled","Cancelled"]].map(([status,label])=>({status,label,count:Number(pipelineRows.find(x=>x.status===status)?.count||0)}));
  const topProducts=(await env.DB.prepare("SELECT product_id,product_name,SUM(quantity) units,COUNT(*) orders,SUM(unit_price*quantity) sales FROM whatsapp_orders WHERE status<>'cancelled' AND created_at>=datetime('now','-30 days') GROUP BY product_id,product_name ORDER BY units DESC,sales DESC LIMIT 6").all()).results||[];
  const recentOrders=(await env.DB.prepare("SELECT id,product_name,COALESCE(NULLIF(customer_name,''),customer_phone) customer,quantity,status,created_at FROM whatsapp_orders ORDER BY created_at DESC LIMIT 8").all()).results||[];
  const recentMessages=(await env.DB.prepare("SELECT id,body,phone,created_at FROM wa_inbox_messages WHERE direction='in' ORDER BY created_at DESC LIMIT 8").all()).results||[];
  const recentEvents=(await env.DB.prepare("SELECT id,field,payload_json,created_at FROM wa_business_events ORDER BY created_at DESC LIMIT 8").all()).results||[];
  const activity=[...recentOrders.map(x=>({id:x.id,kind:"order",title:"New WhatsApp order: "+x.product_name,detail:x.customer+" · Qty "+x.quantity+" · "+x.status,created_at:x.created_at})),...recentMessages.map(x=>({id:x.id,kind:"message",title:"Incoming WhatsApp message",detail:"+"+x.phone+" · "+String(x.body||"").slice(0,120),created_at:x.created_at})),...recentEvents.map(x=>({id:x.id,kind:"webhook",title:"Meta webhook: "+x.field,detail:String(x.payload_json||"").slice(0,160),created_at:x.created_at}))].sort((a,b)=>String(b.created_at).localeCompare(String(a.created_at))).slice(0,12);
  const lastOrder=await env.DB.prepare("SELECT MAX(created_at) at FROM whatsapp_orders").first();
  const lastMessage=await env.DB.prepare("SELECT MAX(created_at) at FROM wa_inbox_messages").first();
  const lastEvent=await env.DB.prepare("SELECT MAX(created_at) at FROM wa_business_events").first();
  const lastWebhook=[lastOrder?.at,lastMessage?.at,lastEvent?.at].filter(Boolean).sort().at(-1)||null;
  return j({currency:"GHS",metrics:{orders_30d:Number(metrics.orders_30d||0),orders_7d:Number(metrics.orders_7d||0),new_orders:Number(metrics.new_orders||0),pending_orders:Number(metrics.pending_orders||0),orders_total:Number(metrics.orders_total||0),sales_total:Number(metrics.sales_total||0),average_order:Number(metrics.average_order||0),unread_messages:Number(metrics.unread_messages||0),conversations:Number(metrics.conversations||0),messages_today:Number(metrics.messages_today||0),published_products:Number(metrics.published_products||0),out_of_stock:Number(metrics.out_of_stock||0)},charts:{orders:ordersChart,revenue:revenueChart},pipeline,top_products:topProducts,activity,webhook:{configured:!!(env.WA_PHONE_NUMBER_ID&&env.WA_ACCESS_TOKEN&&env.WA_VERIFY_TOKEN&&env.META_APP_SECRET),last_event:lastWebhook},generated_at:new Date().toISOString()});
 }
 if(p==="/api/admin/whatsapp/events"&&req.method==="GET"){
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS wa_business_events(id TEXT PRIMARY KEY,field TEXT NOT NULL,payload_json TEXT NOT NULL,created_at TEXT DEFAULT CURRENT_TIMESTAMP)").run();
  return j((await env.DB.prepare("SELECT id,field,payload_json,created_at FROM wa_business_events ORDER BY created_at DESC LIMIT 100").all()).results||[]);
 }
 if(p==="/api/admin/orders"&&req.method==="GET"){
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS whatsapp_orders(id TEXT PRIMARY KEY,product_id TEXT NOT NULL,product_name TEXT NOT NULL,customer_phone TEXT NOT NULL,customer_name TEXT DEFAULT '',quantity INTEGER NOT NULL DEFAULT 1,unit_price REAL NOT NULL,currency TEXT NOT NULL DEFAULT 'GHS',status TEXT NOT NULL DEFAULT 'new',whatsapp_message_id TEXT UNIQUE,created_at TEXT DEFAULT CURRENT_TIMESTAMP,updated_at TEXT DEFAULT CURRENT_TIMESTAMP)").run();
  return j((await env.DB.prepare("SELECT o.*,p.image_url FROM whatsapp_orders o LEFT JOIN products p ON p.id=o.product_id ORDER BY o.created_at DESC LIMIT 1000").all()).results||[]);
 }
 const orderRoute=p.match(/^\/api\/admin\/orders\/([^/]+)$/);
 if(orderRoute&&req.method==="DELETE"){
  const id=decodeURIComponent(orderRoute[1]);
  const result=await env.DB.prepare("DELETE FROM whatsapp_orders WHERE id=?").bind(id).run();
  if(!result.meta.changes)return j({error:"Order not found."},404);
  return j({ok:true,deleted:true,id});
 }
 if(orderRoute&&req.method==="PATCH"){
  const body=await req.json(),status=String(body.status||"");
  if(!["new","confirmed","processing","completed","cancelled"].includes(status))return j({error:"Choose a valid order status."},400);
  const id=decodeURIComponent(orderRoute[1]);
  const order=await env.DB.prepare("SELECT * FROM whatsapp_orders WHERE id=?").bind(id).first();
  if(!order)return j({error:"Order not found."},404);
  if(order.status===status)return j({ok:true,status,notification_sent:true,unchanged:true});
  await env.DB.prepare("UPDATE whatsapp_orders SET status=?,updated_at=datetime('now') WHERE id=?").bind(status,id).run();
  const labels={new:"New",confirmed:"Confirmed",processing:"Processing",completed:"Completed",cancelled:"Cancelled"};
  const amount=(Number(order.unit_price)*Number(order.quantity||1)).toFixed(2);
  const message="Order status update\n\nYour order for "+order.product_name+" (Qty: "+Number(order.quantity||1)+") is now: "+labels[status]+".\nOrder total: "+String(order.currency||"GHS")+" "+amount+".\n\nThank you for shopping with us. Reply to this message if you have any questions.";
  try{
   const sent=await send(env,order.customer_phone,{type:"text",text:{body:message}});
   const messageId=sent?.messages?.[0]?.id||null;
   await env.DB.prepare("CREATE TABLE IF NOT EXISTS wa_inbox_threads(phone TEXT PRIMARY KEY,display_name TEXT DEFAULT '',created_at TEXT DEFAULT CURRENT_TIMESTAMP,updated_at TEXT DEFAULT CURRENT_TIMESTAMP)").run();
   await env.DB.prepare("CREATE TABLE IF NOT EXISTS wa_inbox_messages(id TEXT PRIMARY KEY,phone TEXT NOT NULL,direction TEXT NOT NULL,message_type TEXT DEFAULT 'text',message_id TEXT UNIQUE,body TEXT DEFAULT '',status TEXT DEFAULT 'sent',created_at TEXT DEFAULT CURRENT_TIMESTAMP)").run();
  try{await env.DB.prepare("ALTER TABLE wa_inbox_messages ADD COLUMN status TEXT DEFAULT 'sent'").run()}catch{}
   await env.DB.prepare("CREATE TABLE IF NOT EXISTS wa_outbound_log(id TEXT PRIMARY KEY,phone TEXT NOT NULL,message_type TEXT NOT NULL,body TEXT,meta_message_id TEXT,status TEXT DEFAULT 'accepted',created_at TEXT DEFAULT CURRENT_TIMESTAMP)").run();
   await env.DB.prepare("INSERT INTO wa_inbox_threads(phone,display_name) VALUES(?,?) ON CONFLICT(phone) DO UPDATE SET display_name=CASE WHEN excluded.display_name<>'' THEN excluded.display_name ELSE wa_inbox_threads.display_name END,updated_at=datetime('now')").bind(order.customer_phone,order.customer_name||"").run();
   await env.DB.prepare("INSERT OR IGNORE INTO wa_inbox_messages(id,phone,direction,message_type,message_id,body) VALUES(?,?,'out','text',?,?)").bind(uid(),order.customer_phone,messageId,message).run();
   await env.DB.prepare("INSERT INTO wa_outbound_log(id,phone,message_type,body,meta_message_id) VALUES(?,?,'text',?,?)").bind(uid(),order.customer_phone,message,messageId).run();
   return j({ok:true,status,notification_sent:true});
  }catch(error){
   console.error("WFORM_ORDER_STATUS_NOTIFICATION_ERROR",String(error?.message||error));
   return j({ok:true,status,notification_sent:false,notification_error:String(error?.message||"WhatsApp could not send the status update.")});
  }
 }
 const ensureInbox=async()=>{
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS wa_inbox_threads(phone TEXT PRIMARY KEY,display_name TEXT DEFAULT '',created_at TEXT DEFAULT CURRENT_TIMESTAMP,updated_at TEXT DEFAULT CURRENT_TIMESTAMP)").run();
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS wa_inbox_messages(id TEXT PRIMARY KEY,phone TEXT NOT NULL,direction TEXT NOT NULL,message_type TEXT DEFAULT 'text',message_id TEXT UNIQUE,body TEXT DEFAULT '',status TEXT DEFAULT 'sent',created_at TEXT DEFAULT CURRENT_TIMESTAMP)").run();
  try{await env.DB.prepare("ALTER TABLE wa_inbox_messages ADD COLUMN status TEXT DEFAULT 'sent'").run()}catch{}
  await env.DB.prepare("INSERT INTO wa_inbox_threads(phone,display_name,updated_at) SELECT c.wa_id,COALESCE(s.contact_name,''),COALESCE(c.updated_at,CURRENT_TIMESTAMP) FROM conversations c LEFT JOIN submissions s ON s.id=c.submission_id WHERE c.wa_id<>'' ON CONFLICT(phone) DO UPDATE SET display_name=CASE WHEN excluded.display_name<>'' THEN excluded.display_name ELSE wa_inbox_threads.display_name END").run();
  await env.DB.prepare("INSERT OR IGNORE INTO wa_inbox_messages(id,phone,direction,message_type,message_id,body,created_at) SELECT m.id,c.wa_id,m.direction,m.message_type,m.message_id,m.body,m.created_at FROM wa_messages m JOIN conversations c ON c.id=m.conversation_id WHERE c.wa_id<>''").run();
  await env.DB.prepare("INSERT INTO wa_inbox_threads(phone,display_name,updated_at) SELECT o.phone,COALESCE(c.name,''),COALESCE(MAX(o.created_at),CURRENT_TIMESTAMP) FROM wa_outbound_log o LEFT JOIN wa_contacts c ON c.phone=o.phone WHERE o.phone<>'' GROUP BY o.phone ON CONFLICT(phone) DO UPDATE SET display_name=CASE WHEN excluded.display_name<>'' THEN excluded.display_name ELSE wa_inbox_threads.display_name END,updated_at=MAX(wa_inbox_threads.updated_at,excluded.updated_at)").run();
  await env.DB.prepare("INSERT OR IGNORE INTO wa_inbox_messages(id,phone,direction,message_type,message_id,body,status,created_at) SELECT 'outbound-'||o.id,o.phone,'out',o.message_type,o.meta_message_id,COALESCE(o.body,''),CASE WHEN o.status IN ('sent','delivered','read','failed') THEN o.status ELSE 'sent' END,o.created_at FROM wa_outbound_log o WHERE o.phone<>''").run();
  await env.DB.prepare("INSERT INTO wa_inbox_threads(phone,display_name) SELECT phone,COALESCE(name,'') FROM wa_contacts WHERE phone<>'' ON CONFLICT(phone) DO UPDATE SET display_name=CASE WHEN excluded.display_name<>'' THEN excluded.display_name ELSE wa_inbox_threads.display_name END").run().catch(()=>{});
 };
 if(p==="/api/admin/whatsapp/inbox"&&req.method==="GET"){
  await ensureInbox();
  const rows=await env.DB.prepare("SELECT t.phone id,t.phone wa_id,t.display_name contact_name,'WhatsApp' form_title,'new' state,(SELECT body FROM wa_inbox_messages m WHERE m.phone=t.phone ORDER BY m.created_at DESC,m.id DESC LIMIT 1) last_message,(SELECT direction FROM wa_inbox_messages m WHERE m.phone=t.phone ORDER BY m.created_at DESC,m.id DESC LIMIT 1) last_direction,(SELECT created_at FROM wa_inbox_messages m WHERE m.phone=t.phone ORDER BY m.created_at DESC,m.id DESC LIMIT 1) last_message_at,(SELECT COUNT(*) FROM wa_inbox_messages m WHERE m.phone=t.phone AND m.direction='in') incoming_count,(SELECT COUNT(*) FROM wa_inbox_messages m WHERE m.phone=t.phone AND m.direction='in' AND (t.last_read_at IS NULL OR m.created_at>t.last_read_at)) unread_count FROM wa_inbox_threads t ORDER BY COALESCE((SELECT created_at FROM wa_inbox_messages m WHERE m.phone=t.phone ORDER BY m.created_at DESC,m.id DESC LIMIT 1),t.updated_at) DESC").all();
  return j(rows.results||[]);
 }
 if(p==="/api/admin/whatsapp/inbox/start"&&req.method==="POST"){
  await ensureInbox();const b=await req.json(),phone=String(b.phone||"").replace(/\D/g,""),name=String(b.name||"").trim();
  if(phone.length<7||phone.length>15)return j({error:"Enter a valid international phone number."},400);
  await env.DB.prepare("INSERT INTO wa_inbox_threads(phone,display_name) VALUES(?,?) ON CONFLICT(phone) DO UPDATE SET display_name=CASE WHEN excluded.display_name<>'' THEN excluded.display_name ELSE wa_inbox_threads.display_name END,updated_at=datetime('now')").bind(phone,name).run();
  return j({ok:true,id:phone,wa_id:phone,contact_name:name,form_title:"WhatsApp",state:"new"});
 }
 const directSendMatch=p.match(/^\/api\/admin\/whatsapp\/inbox\/([^/]+)\/direct-send$/);
 if(directSendMatch&&req.method==="POST"){
  await ensureInbox();
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS wa_outbound_log(id TEXT PRIMARY KEY,phone TEXT NOT NULL,message_type TEXT NOT NULL,body TEXT,meta_message_id TEXT,status TEXT DEFAULT 'accepted',created_at TEXT DEFAULT CURRENT_TIMESTAMP)").run();
  const phone=decodeURIComponent(directSendMatch[1]),thread=await env.DB.prepare("SELECT phone FROM wa_inbox_threads WHERE phone=?").bind(phone).first();
  if(!thread)return j({error:"Conversation not found."},404);
  const b=await req.json(),body=String(b.body||"").trim(),category=String(b.category||"").toLowerCase();
  if(category!=="utility")return j({error:"Meta Direct Send currently supports Utility messages only. Use an approved template for other categories."},400);
  if(b.opt_in!==true)return j({error:"Confirm that the customer opted in to relevant WhatsApp business updates."},400);
  if(!body||body.length>1024)return j({error:"Direct Send text must contain between 1 and 1,024 characters."},400);
  try{
   // Meta Direct Send uses the normal Cloud API /messages endpoint plus category=utility.
   // Meta must enable Direct Send for this WABA; W-Form cannot activate account eligibility.
   const result=await send(env,phone,{recipient_type:"individual",type:"text",text:{body},category:"utility"}),messageId=result?.messages?.[0]?.id||null;
   if(!messageId)throw Error("Meta did not return a WhatsApp message ID. The send was not recorded as accepted.");
   await env.DB.prepare("INSERT INTO wa_inbox_messages(id,phone,direction,message_type,message_id,body) VALUES(?,? ,'out','text',?,?)").bind(uid(),phone,messageId,body).run();
   await env.DB.prepare("INSERT INTO wa_outbound_log(id,phone,message_type,body,meta_message_id) VALUES(?,? ,'direct_utility',?,?)").bind(uid(),phone,body,messageId).run();
   await env.DB.prepare("UPDATE wa_inbox_threads SET updated_at=datetime('now') WHERE phone=?").bind(phone).run();
   return j({ok:true,message_id:messageId,category:"utility",direct_send:true,accepted:true});
  }catch(error){
   console.error("WFORM_WHATSAPP_DIRECT_SEND_ERROR",JSON.stringify({code:error?.meta_code??null,subcode:error?.meta_subcode??null,error:String(error?.message||error).slice(0,300),fbtrace_id:error?.fbtrace_id||null}));
   const code=Number(error?.meta_code)||null,details=String(error?.meta_details||""),raw=String(error?.message||"WhatsApp Direct Send was rejected.");
   let message=raw;
   if(code===100&&/direct send|category|isn't enabled|not enabled/i.test(details+" "+raw)){
    message="Meta has not enabled Utility Direct Send for this WhatsApp Business Account. Open WhatsApp Manager → Overview and check the Direct Send eligibility notice. W-Form cannot enable this feature on Meta's behalf. Until the account is eligible, send an approved Utility template instead.";
   }else if(code===131070){
    message="Meta blocked this conversation because another app currently controls the thread. This is a conversation-routing ownership issue, not the Direct Send category setting. The current owner must pass/release the thread, or W-Form must be configured as an eligible messaging partner. Direct Send cannot override thread ownership.";
   }else if(code===131047){
    message="Meta says this recipient is outside the 24-hour customer-service window. Direct Send may not be enabled for this WABA or this request was not accepted as Direct Send. Check the Direct Send eligibility notice in WhatsApp Manager → Overview; otherwise use an approved Utility template.";
   }else if(code===131064){
    message="Meta has temporarily limited Utility Direct Send because of category-misclassification enforcement. Stop sending messages through Direct Send unless they are strictly transactional Utility updates, and use approved templates where appropriate.";
   }else if(details){
    message=raw+" ("+details+")";
   }
   return j({error:message,meta_code:code,meta_details:details||null,fbtrace_id:error?.fbtrace_id||null},502);
  }
 }
 const carouselMatch=p.match(/^\/api\/admin\/whatsapp\/inbox\/([^/]+)\/carousel$/);
 if(carouselMatch&&req.method==="POST"){
  await ensureInbox();
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS wa_outbound_log(id TEXT PRIMARY KEY,phone TEXT NOT NULL,message_type TEXT NOT NULL,body TEXT,meta_message_id TEXT,status TEXT DEFAULT 'accepted',created_at TEXT DEFAULT CURRENT_TIMESTAMP)").run();
  const phone=decodeURIComponent(carouselMatch[1]);
  const thread=await env.DB.prepare("SELECT phone FROM wa_inbox_threads WHERE phone=?").bind(phone).first();
  if(!thread)return j({error:"Conversation not found."},404);
  const b=await req.json(),ids=[...new Set((Array.isArray(b.product_ids)?b.product_ids:[]).map(x=>String(x)))];
  if(ids.length<2||ids.length>10)return j({error:"Choose between 2 and 10 products for a carousel."},400);
  const placeholders=ids.map(()=>"?").join(",");
  const productRows=(await env.DB.prepare("SELECT id,name,availability,status FROM products WHERE id IN ("+placeholders+")").bind(...ids).all()).results||[];
  const products=ids.map(id=>productRows.find(x=>x.id===id)).filter(Boolean);
  if(products.length!==ids.length||products.some(x=>x.status!=="published"||x.availability==="out of stock"))return j({error:"One or more selected products are unavailable. Refresh the product list and try again."},400);
  const catalogId=String(env.META_CATALOG_ID||"607437655172327");
  const body=String(b.body||"Here are some of our products.").trim().slice(0,1024);
  if(!body)return j({error:"Add a short message above the product carousel."},400);
  const payload={type:"interactive",interactive:{type:"carousel",body:{text:body},action:{cards:products.map((product,index)=>({card_index:index,type:"product",action:{catalog_id:catalogId,product_retailer_id:product.id}}))}}};
  try{
   const result=await send(env,phone,payload),messageId=result?.messages?.[0]?.id||null;
   const logBody="Product carousel: "+products.map(x=>x.name).join(", ")+" — "+body;
   await env.DB.prepare("INSERT INTO wa_inbox_messages(id,phone,direction,message_type,message_id,body) VALUES(?,?,'out','interactive',?,?)").bind(uid(),phone,messageId,logBody).run();
   await env.DB.prepare("INSERT INTO wa_outbound_log(id,phone,message_type,body,meta_message_id) VALUES(?,?,'interactive',?,?)").bind(uid(),phone,logBody,messageId).run();
   await env.DB.prepare("UPDATE wa_inbox_threads SET updated_at=datetime('now') WHERE phone=?").bind(phone).run();
   return j({ok:true,message_id:messageId,products:products.length});
  }catch(error){console.error("WFORM_PRODUCT_CAROUSEL_ERROR",String(error?.message||error));return j({error:String(error?.message||"WhatsApp could not send the product carousel.")},502)}
 }
 const inboxAIMatch=p.match(/^\/api\/admin\/whatsapp\/inbox\/([^/]+)\/ai$/);
 if(inboxAIMatch&&req.method==="POST"){
  await ensureInbox();await env.DB.prepare("ALTER TABLE wa_inbox_threads ADD COLUMN ai_paused INTEGER NOT NULL DEFAULT 0").run().catch(()=>{});
  const phone=decodeURIComponent(inboxAIMatch[1]),b=await req.json();if(typeof b.paused!=="boolean")return j({error:"Choose whether AI should be paused."},400);
  const result=await env.DB.prepare("UPDATE wa_inbox_threads SET ai_paused=?,updated_at=datetime('now') WHERE phone=?").bind(b.paused?1:0,phone).run();if(!result.meta.changes)return j({error:"Conversation not found."},404);return j({ok:true,ai_paused:b.paused});
 }
 const inboxMatch=p.match(/^\/api\/admin\/whatsapp\/inbox\/([^/]+)$/);
 if(inboxMatch&&req.method==="GET"){
  await ensureInbox();const phone=decodeURIComponent(inboxMatch[1]);
  await env.DB.prepare("ALTER TABLE wa_inbox_threads ADD COLUMN ai_paused INTEGER NOT NULL DEFAULT 0").run().catch(()=>{});
  const conversation=await env.DB.prepare("SELECT phone id,phone wa_id,display_name contact_name,COALESCE(ai_paused,0) ai_paused,'WhatsApp' form_title,'new' state FROM wa_inbox_threads WHERE phone=?").bind(phone).first();
  if(!conversation)return j({error:"Conversation not found"},404);
  await markThreadRead(env,phone);
  const rows=await env.DB.prepare("SELECT id,direction,message_type,body,created_at,message_id,status FROM wa_inbox_messages WHERE phone=? ORDER BY created_at ASC,id ASC").bind(phone).all();
  return j({conversation,messages:rows.results||[]});
 }
 if(inboxMatch&&req.method==="POST"){
  await ensureInbox();const phone=decodeURIComponent(inboxMatch[1]),thread=await env.DB.prepare("SELECT phone FROM wa_inbox_threads WHERE phone=?").bind(phone).first();
  if(!thread)return j({error:"Conversation not found"},404);
  const input=await req.json(),body=String(input.body||"").trim(),payload=input.payload&&typeof input.payload==="object"?input.payload:null;
  let messageType="text",messageBody=body,whatsappPayload;
  if(payload){
   messageType=String(payload.type||"");
   if(!["image","video","audio","document"].includes(messageType)||!payload[messageType]||!String(payload[messageType].id||""))return j({error:"Choose a valid uploaded WhatsApp attachment."},400);
   whatsappPayload=payload;
   if(!messageBody)messageBody=messageType==="document"?(payload.document.filename||"Document attached"):(messageType.charAt(0).toUpperCase()+messageType.slice(1)+" attached");
  }else{
   if(!body)return j({error:"Message cannot be empty"},400);
   whatsappPayload={type:"text",text:{body}};
  }
  try{
   await markThreadRead(env,phone);
   const result=await send(env,phone,whatsappPayload),messageId=result?.messages?.[0]?.id||null;
   await env.DB.prepare("INSERT INTO wa_inbox_messages(id,phone,direction,message_type,message_id,body) VALUES(?,?,'out',?,?,?)").bind(uid(),phone,messageType,messageId,messageBody).run();
   await env.DB.prepare("UPDATE wa_inbox_threads SET updated_at=datetime('now') WHERE phone=?").bind(phone).run();
   return j({ok:true,message_id:messageId});
  }catch(error){console.error("WFORM_WHATSAPP_REPLY_ERROR",String(error?.message||error));return j({error:String(error?.message||error)},502)}
 }

 if(p.startsWith("/api/admin/whatsapp/")){
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS wa_contacts(id TEXT PRIMARY KEY,phone TEXT NOT NULL UNIQUE,name TEXT DEFAULT '',labels TEXT DEFAULT '',notes TEXT DEFAULT '',created_at TEXT DEFAULT CURRENT_TIMESTAMP,updated_at TEXT DEFAULT CURRENT_TIMESTAMP)").run();
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS wa_outbound_log(id TEXT PRIMARY KEY,phone TEXT NOT NULL,message_type TEXT NOT NULL,body TEXT,meta_message_id TEXT,status TEXT DEFAULT 'accepted',created_at TEXT DEFAULT CURRENT_TIMESTAMP)").run();
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS wa_quick_replies(id TEXT PRIMARY KEY,title TEXT NOT NULL,body TEXT NOT NULL,created_at TEXT DEFAULT CURRENT_TIMESTAMP,updated_at TEXT DEFAULT CURRENT_TIMESTAMP)").run();
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS wa_template_drafts(id TEXT PRIMARY KEY,name TEXT NOT NULL,category TEXT NOT NULL,language TEXT NOT NULL,components_json TEXT NOT NULL,created_at TEXT DEFAULT CURRENT_TIMESTAMP,updated_at TEXT DEFAULT CURRENT_TIMESTAMP)").run();
 }
 if(p==="/api/admin/whatsapp/automations"&&req.method==="GET"){
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS wa_automations(id TEXT PRIMARY KEY,name TEXT NOT NULL,keywords_json TEXT NOT NULL,match_type TEXT NOT NULL DEFAULT 'exact',action TEXT NOT NULL,response_text TEXT DEFAULT '',enabled INTEGER NOT NULL DEFAULT 1,priority INTEGER NOT NULL DEFAULT 10,created_at TEXT DEFAULT CURRENT_TIMESTAMP,updated_at TEXT DEFAULT CURRENT_TIMESTAMP)").run();
  try{await env.DB.prepare("ALTER TABLE wa_automations ADD COLUMN workflow_json TEXT DEFAULT '[]'").run()}catch{}
  const defaults=[
   ["default-shop-catalog","Shop catalogue",JSON.stringify(["shop","catalog","catalogue","products","all products","show products"]),"exact","catalog","Here are our available products. Tap a product to view details and add it to your WhatsApp cart.",1,100],
   ["default-order-help","Order help",JSON.stringify(["order","checkout","place an order"]),"exact","text","To place an order, send SHOP, add the products you want to your WhatsApp cart, then send your order. Our team will contact you to confirm delivery and payment.",1,80],
   ["default-help-menu","Help menu",JSON.stringify(["help","menu"]),"exact","menu","Welcome! Choose how we can help you today.",1,50]
  ];
  for(const row of defaults)await env.DB.prepare("INSERT OR IGNORE INTO wa_automations(id,name,keywords_json,match_type,action,response_text,enabled,priority) VALUES(?,?,?,?,?,?,?,?)").bind(...row).run();
  const rows=(await env.DB.prepare("SELECT * FROM wa_automations ORDER BY priority DESC,created_at ASC").all()).results||[];
  return j(rows.map(x=>({...x,keywords:dec(x.keywords_json)||[],workflow:dec(x.workflow_json)||[],enabled:!!x.enabled})));
 }
 if(p==="/api/admin/whatsapp/automations"&&req.method==="POST"){
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS wa_automations(id TEXT PRIMARY KEY,name TEXT NOT NULL,keywords_json TEXT NOT NULL,match_type TEXT NOT NULL DEFAULT 'exact',action TEXT NOT NULL,response_text TEXT DEFAULT '',enabled INTEGER NOT NULL DEFAULT 1,priority INTEGER NOT NULL DEFAULT 10,created_at TEXT DEFAULT CURRENT_TIMESTAMP,updated_at TEXT DEFAULT CURRENT_TIMESTAMP)").run();
  const b=await req.json(),id=String(b.id||uid()),name=String(b.name||"").trim().slice(0,100);
  const keywords=[...new Set((Array.isArray(b.keywords)?b.keywords:String(b.keywords||"").split(",")).map(x=>String(x).trim().toLowerCase()).filter(Boolean))].slice(0,30);
  const matchType=["exact","contains"].includes(b.match_type)?b.match_type:"exact";
  try{await env.DB.prepare("ALTER TABLE wa_automations ADD COLUMN workflow_json TEXT DEFAULT '[]'").run()}catch{}
  const action=["catalog","text","menu","handover","workflow"].includes(b.action)?b.action:"text";
  const responseText=String(b.response_text||"").trim().slice(0,4096),enabled=b.enabled===false?0:1,priority=Math.min(1000,Math.max(0,Number(b.priority)||0));
  const allowedNodeTypes=["message","media","template","flow","catalog","handover","condition","buttons","menu","wait","collect","tag","delay","end"];
  const workflow=Array.isArray(b.workflow)?b.workflow.slice(0,20).map(n=>({id:String(n.id||uid()).slice(0,80),type:["message","flow","catalog","handover","condition","buttons","menu"].includes(n.type)?n.type:"message",text:String(n.text||"").slice(0,4096),flow_id:String(n.flow_id||"").slice(0,128),screen_id:String(n.screen_id||"ORDER_DETAILS").slice(0,60),condition_operator:["contains","equals","not_contains"].includes(n.condition_operator)?n.condition_operator:"contains",condition_value:String(n.condition_value||"").slice(0,200),yes_text:String(n.yes_text||"").slice(0,4096),no_text:String(n.no_text||"").slice(0,4096),button_labels:String(n.button_labels||"").slice(0,250),branch_replies:Object.fromEntries(Object.entries(n.branch_replies&&typeof n.branch_replies==="object"?n.branch_replies:{}).slice(0,10).map(([key,value])=>[String(key).slice(0,24),String(value||"").slice(0,4096)]))})):b.workflow&&typeof b.workflow==="object"&&Array.isArray(b.workflow.nodes)?{version:2,triggerType:["keyword","any_message"].includes(b.workflow.triggerType)?b.workflow.triggerType:"keyword",startNodeId:String(b.workflow.startNodeId||"").slice(0,80),nodes:b.workflow.nodes.slice(0,100).map(n=>({id:String(n.id||uid()).slice(0,80),type:allowedNodeTypes.includes(n.type)?n.type:"message",data:n.data&&typeof n.data==="object"?n.data:{},outputs:n.outputs&&typeof n.outputs==="object"?Object.fromEntries(Object.entries(n.outputs).slice(0,12).map(([k,v])=>[String(k).slice(0,40),String(v||"").slice(0,80)])):{}}))}:[];
  if(!name||(!keywords.length&&!(workflow&&!Array.isArray(workflow)&&workflow.triggerType==="any_message")))return j({error:"Enter a rule name and trigger keywords, or choose Any incoming message."},400);
  if(action==="workflow"&&(Array.isArray(workflow)?!workflow.length:!workflow.nodes?.length))return j({error:"Add at least one workflow step."},400);
  if(!Array.isArray(workflow)&&(!workflow.nodes.some(n=>n.id===workflow.startNodeId)||workflow.nodes.length>100))return j({error:"Choose a valid start node and keep the workflow under 100 nodes."},400);
  if(!Array.isArray(workflow)){const nodeIds=new Set(workflow.nodes.map(n=>n.id));if(workflow.nodes.some(n=>Object.values(n.outputs||{}).some(target=>target&&!nodeIds.has(target))))return j({error:"A connection points to a missing node."},400);}
  if(Array.isArray(workflow)&&workflow.some(n=>n.type==="flow"&&!n.flow_id))return j({error:"Choose a published Flow for every Flow step."},400);
  if(Array.isArray(workflow)&&workflow.some(n=>n.type==="condition"&&!n.condition_value.trim()))return j({error:"Enter match text for every condition block."},400);
  if(Array.isArray(workflow)&&workflow.some(n=>["buttons","menu"].includes(n.type)&&!n.button_labels.split(",").map(x=>x.trim()).filter(Boolean).length))return j({error:"Add at least one option to every button or menu block."},400);
  if(Array.isArray(workflow)&&workflow.some(n=>n.type==="buttons"&&n.button_labels.split(",").map(x=>x.trim()).filter(Boolean).length>3))return j({error:"Quick-reply buttons support up to three options."},400);
  if(Array.isArray(workflow)&&workflow.some(n=>n.type==="menu"&&n.button_labels.split(",").map(x=>x.trim()).filter(Boolean).length>10))return j({error:"List menus support up to ten options."},400);
  if(Array.isArray(workflow)&&workflow.some(n=>["buttons","menu"].includes(n.type)&&n.button_labels.split(",").map(x=>x.trim()).filter(Boolean).some(label=>!String(n.branch_replies[label]||"").trim())))return j({error:"Add a separate branch reply for every option."},400);
  await env.DB.prepare("INSERT INTO wa_automations(id,name,keywords_json,match_type,action,response_text,enabled,priority,workflow_json) VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,keywords_json=excluded.keywords_json,match_type=excluded.match_type,action=excluded.action,response_text=excluded.response_text,enabled=excluded.enabled,priority=excluded.priority,workflow_json=excluded.workflow_json,updated_at=datetime('now')").bind(id,name,JSON.stringify(keywords),matchType,action,responseText,enabled,priority,JSON.stringify(workflow)).run();
  return j({ok:true,id});
 }
 const automationMatch=p.match(/^\/api\/admin\/whatsapp\/automations\/([^/]+)$/);
 if(automationMatch&&req.method==="PATCH"){
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS wa_automations(id TEXT PRIMARY KEY,name TEXT NOT NULL,keywords_json TEXT NOT NULL,match_type TEXT NOT NULL DEFAULT 'exact',action TEXT NOT NULL,response_text TEXT DEFAULT '',enabled INTEGER NOT NULL DEFAULT 1,priority INTEGER NOT NULL DEFAULT 10,created_at TEXT DEFAULT CURRENT_TIMESTAMP,updated_at TEXT DEFAULT CURRENT_TIMESTAMP)").run();
  const id=decodeURIComponent(automationMatch[1]),b=await req.json();
  if(typeof b.enabled!=="boolean")return j({error:"Provide an enabled true/false value."},400);
  const result=await env.DB.prepare("UPDATE wa_automations SET enabled=?,updated_at=datetime('now') WHERE id=?").bind(b.enabled?1:0,id).run();
  if(!result.meta.changes)return j({error:"Automation rule not found."},404);
  return j({ok:true});
 }
 if(automationMatch&&req.method==="DELETE"){
  const id=decodeURIComponent(automationMatch[1]);
  const result=await env.DB.prepare("DELETE FROM wa_automations WHERE id=?").bind(id).run();
  return j({ok:true,deleted:!!result.meta.changes});
 }
 if(p==="/api/admin/whatsapp/quick-replies"&&req.method==="GET"){
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS wa_quick_replies(id TEXT PRIMARY KEY,title TEXT NOT NULL,body TEXT NOT NULL,created_at TEXT DEFAULT CURRENT_TIMESTAMP,updated_at TEXT DEFAULT CURRENT_TIMESTAMP)").run();
  return j((await env.DB.prepare("SELECT * FROM wa_quick_replies ORDER BY title COLLATE NOCASE").all()).results||[]);
 }
 if(p==="/api/admin/whatsapp/quick-replies"&&req.method==="POST"){
  const b=await req.json(),title=String(b.title||"").trim().slice(0,80),body=String(b.body||"").trim().slice(0,4096);
  if(!title||!body)return j({error:"A title and message are required."},400);
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS wa_quick_replies(id TEXT PRIMARY KEY,title TEXT NOT NULL,body TEXT NOT NULL,created_at TEXT DEFAULT CURRENT_TIMESTAMP,updated_at TEXT DEFAULT CURRENT_TIMESTAMP)").run();
  const id=uid();await env.DB.prepare("INSERT INTO wa_quick_replies(id,title,body) VALUES(?,?,?)").bind(id,title,body).run();
  return j({ok:true,id,title,body},201);
 }
 const quickReplyPrefix="/api/admin/whatsapp/quick-replies/";
 if(p.startsWith(quickReplyPrefix)&&req.method==="DELETE"){
  await env.DB.prepare("DELETE FROM wa_quick_replies WHERE id=?").bind(decodeURIComponent(p.slice(quickReplyPrefix.length))).run();
  return j({ok:true});
 }
 if(p==="/api/admin/whatsapp/contacts"&&req.method==="GET")return j((await env.DB.prepare("SELECT * FROM wa_contacts ORDER BY name,phone").all()).results||[]);
 if(p==="/api/admin/whatsapp/contacts"&&req.method==="POST"){
  const b=await req.json(),phone=String(b.phone||"").replace(/[^0-9]/g,""),name=String(b.name||"").trim();
  if(phone.length<7||phone.length>15)return j({error:"Enter a phone number with country code, digits only."},400);
  await env.DB.prepare("INSERT INTO wa_contacts(id,phone,name,labels,notes) VALUES(?,?,?,?,?) ON CONFLICT(phone) DO UPDATE SET name=excluded.name,labels=excluded.labels,notes=excluded.notes,updated_at=datetime('now')").bind(uid(),phone,name,String(b.labels||""),String(b.notes||"")).run();
  return j({ok:true});
 }
 const contactMatch=p.match(/^\/api\/admin\/whatsapp\/contacts\/([^/]+)$/);
 if(contactMatch&&req.method==="DELETE"){await env.DB.prepare("DELETE FROM wa_contacts WHERE id=?").bind(decodeURIComponent(contactMatch[1])).run();return j({ok:true})}
 if(p==="/api/admin/whatsapp/send"&&req.method==="POST"){
  const b=await req.json(),phone=String(b.phone||"").replace(/[^0-9]/g,"");
  if(phone.length<7||phone.length>15)return j({error:"Enter a valid international phone number."},400);
  let payload,kind,body="";
  if(b.template_name){
   const name=String(b.template_name).trim(),lang=String(b.language||"en"),components=Array.isArray(b.components)?b.components:[];
   payload={type:"template",template:{name,language:{code:lang},...(components.length?{components}:{})}};kind="template";body=name;
  }else if(b.payload&&typeof b.payload==="object"){
   payload=b.payload;kind=String(payload.type||"custom");
   const allowed=["text","interactive","image","video","audio","document","sticker","location","contacts","reaction","template"];
   if(!allowed.includes(kind))return j({error:"Unsupported WhatsApp message type."},400);
   if(kind==="interactive"){
    const it=payload.interactive||{};
    if(!["button","list","cta_url","flow","product","product_list"].includes(it.type))return j({error:"Unsupported interactive message type."},400);
    if(it.type==="button"&&(it.action?.buttons||[]).length>3)return j({error:"Reply-button messages support up to 3 buttons."},400);
    if(it.type==="list"&&(it.action?.sections||[]).reduce((n,x)=>n+(x.rows||[]).length,0)>10)return j({error:"List messages support up to 10 rows."},400);
   }
   body=String(payload.text?.body||payload.interactive?.body?.text||payload.image?.caption||payload.video?.caption||payload.document?.caption||"");
  }else{
   body=String(b.body||"").trim();if(!body)return j({error:"Write a message or choose a message type."},400);
   payload={type:"text",text:{body}};kind="text";
  }
  try{const result=await send(env,phone,payload),mid=result?.messages?.[0]?.id||null;
   await env.DB.prepare("INSERT INTO wa_outbound_log(id,phone,message_type,body,meta_message_id) VALUES(?,?,?,?,?)").bind(uid(),phone,kind,body||String(b.template_name||""),mid).run();
   return j({ok:true,message_id:mid,accepted:true});
  }catch(error){return j({error:String(error?.message||error)},502)}
 }
 if(p==="/api/admin/whatsapp/template-media"&&req.method==="POST"){
  if(!env.WA_ACCESS_TOKEN)return j({error:"WhatsApp access token is not configured."},400);
  const form=await req.formData(),file=form.get("file");
  if(!file||typeof file.arrayBuffer!=="function"||!file.size)return j({error:"Choose a carousel image."},400);
  if(file.size>5*1024*1024)return j({error:"Carousel template images must be 5 MB or smaller."},413);
  if(!["image/jpeg","image/png"].includes(file.type))return j({error:"Carousel template images must be JPG or PNG."},415);
  const appId=env.META_APP_ID||"1013953047058135";
  const startUrl=new URL("https://graph.facebook.com/"+(env.WA_GRAPH_VERSION||"v27.0")+"/"+appId+"/uploads");
  startUrl.searchParams.set("file_length",String(file.size));startUrl.searchParams.set("file_type",file.type);startUrl.searchParams.set("file_name",String(file.name||"carousel.jpg"));
  const start=await fetch(startUrl.toString(),{method:"POST",headers:{authorization:"Bearer "+env.WA_ACCESS_TOKEN}});
  const session=await start.json();if(!start.ok||!session.id)return j({error:session.error?.message||"Meta could not start the image upload.",details:session.error||null},502);
  const upload=await fetch("https://graph.facebook.com/"+(env.WA_GRAPH_VERSION||"v27.0")+"/"+session.id,{method:"POST",headers:{authorization:"Bearer "+env.WA_ACCESS_TOKEN,file_offset:"0"},body:await file.arrayBuffer()});
  const result=await upload.json();if(!upload.ok||!result.h)return j({error:result.error?.message||"Meta could not finish the image upload.",details:result.error||null},502);
  return j({ok:true,handle:result.h,file_name:file.name});
 }
 if(p==="/api/admin/whatsapp/media"&&req.method==="POST"){
  const form=await req.formData(),file=form.get("file");
  if(!file||typeof file.arrayBuffer!=="function"||!file.size)return j({error:"Choose a file to upload."},400);
  if(file.size>16*1024*1024)return j({error:"Media upload is limited to 16 MB."},413);
  const allowed=["image/jpeg","image/png","image/webp","video/mp4","audio/aac","audio/mp4","audio/mpeg","audio/amr","audio/ogg","application/pdf","application/msword","application/vnd.openxmlformats-officedocument.wordprocessingml.document","application/vnd.ms-excel","application/vnd.openxmlformats-officedocument.spreadsheetml.sheet","text/plain"];
  if(!allowed.includes(file.type))return j({error:"This file type is not supported by WhatsApp media upload."},415);
  const data=new FormData();data.append("messaging_product","whatsapp");data.append("file",file,file.name);
  const r=await fetch("https://graph.facebook.com/"+(env.WA_GRAPH_VERSION||"v27.0")+"/"+env.WA_PHONE_NUMBER_ID+"/media",{method:"POST",headers:{authorization:"Bearer "+env.WA_ACCESS_TOKEN},body:data});
  const d=await r.json();if(!r.ok)return j({error:d.error?.message||"Media upload failed."},502);
  return j({id:d.id,mime_type:file.type,file_name:file.name});
 }
 if(p==="/api/admin/whatsapp/template-drafts"&&req.method==="GET"){
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS wa_template_drafts(id TEXT PRIMARY KEY,name TEXT NOT NULL,category TEXT NOT NULL,language TEXT NOT NULL,components_json TEXT NOT NULL,created_at TEXT DEFAULT CURRENT_TIMESTAMP,updated_at TEXT DEFAULT CURRENT_TIMESTAMP)").run();
  const rows=(await env.DB.prepare("SELECT * FROM wa_template_drafts ORDER BY updated_at DESC,name COLLATE NOCASE").all()).results||[];
  return j(rows.map(row=>({...row,components:dec(row.components_json)||[]})));
 }
 if(p==="/api/admin/whatsapp/template-drafts"&&req.method==="POST"){
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS wa_template_drafts(id TEXT PRIMARY KEY,name TEXT NOT NULL,category TEXT NOT NULL,language TEXT NOT NULL,components_json TEXT NOT NULL,created_at TEXT DEFAULT CURRENT_TIMESTAMP,updated_at TEXT DEFAULT CURRENT_TIMESTAMP)").run();
  const b=await req.json(),name=String(b.name||"").trim().toLowerCase(),category=String(b.category||"UTILITY").toUpperCase(),language=String(b.language||"en_US").trim(),components=Array.isArray(b.components)?b.components:[];
  if(!/^[a-z0-9_]{1,512}$/.test(name))return j({error:"Draft name must use lowercase letters, numbers and underscores."},400);
  if(!["UTILITY","MARKETING"].includes(category))return j({error:"Choose UTILITY or MARKETING."},400);
  if(!language||language.length>20||!components.length)return j({error:"Language and template components are required."},400);
  const id=String(b.id||uid()),json=JSON.stringify(components);
  await env.DB.prepare("INSERT INTO wa_template_drafts(id,name,category,language,components_json) VALUES(?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,category=excluded.category,language=excluded.language,components_json=excluded.components_json,updated_at=datetime('now')").bind(id,name,category,language,json).run();
  return j({ok:true,id,name,category,language,components},201);
 }
 const templateDraftPrefix="/api/admin/whatsapp/template-drafts/";
 if(p.startsWith(templateDraftPrefix)&&req.method==="DELETE"){
  await env.DB.prepare("DELETE FROM wa_template_drafts WHERE id=?").bind(decodeURIComponent(p.slice(templateDraftPrefix.length))).run();
  return j({ok:true});
 }
 if(p==="/api/admin/whatsapp/templates"&&req.method==="POST"){
  if(!env.WA_BUSINESS_ACCOUNT_ID||!env.WA_ACCESS_TOKEN)return j({error:"WhatsApp Business Account settings are missing."},400);
  const b=await req.json(),name=String(b.name||"").trim().toLowerCase(),category=String(b.category||"UTILITY").toUpperCase(),language=String(b.language||"en_US"),components=Array.isArray(b.components)?b.components:[];
  if(!/^[a-z0-9_]{1,512}$/.test(name))return j({error:"Template name must use lowercase letters, numbers and underscores."},400);
  if(!["UTILITY","MARKETING","AUTHENTICATION"].includes(category))return j({error:"Choose UTILITY, MARKETING or AUTHENTICATION."},400);
  if(!components.length)return j({error:"Add at least one template component."},400);
  const r=await fetch("https://graph.facebook.com/"+(env.WA_GRAPH_VERSION||"v27.0")+"/"+env.WA_BUSINESS_ACCOUNT_ID+"/message_templates",{method:"POST",headers:{authorization:"Bearer "+env.WA_ACCESS_TOKEN,"content-type":"application/json"},body:JSON.stringify({name,category,language,components})});
  const d=await r.json();if(!r.ok)return j({error:d.error?.message||"Template creation failed.",details:d.error||null},502);return j({ok:true,...d},201);
 }
 if(p==="/api/admin/whatsapp/templates"&&req.method==="GET"){
  if(!env.WA_BUSINESS_ACCOUNT_ID||!env.WA_ACCESS_TOKEN)return j({error:"WhatsApp Business Account settings are missing."},400);
  const url="https://graph.facebook.com/"+(env.WA_GRAPH_VERSION||"v27.0")+"/"+env.WA_BUSINESS_ACCOUNT_ID+"/message_templates?fields=id,name,status,category,language,components&limit=100";
  const r=await fetch(url,{headers:{authorization:"Bearer "+env.WA_ACCESS_TOKEN}}),d=await r.json();
  if(!r.ok)return j({error:d.error?.message||"Could not retrieve WhatsApp templates."},502);
  return j(d.data||[]);
 }

 if(p==="/api/admin/whatsapp/contacts/consent"&&req.method==="POST"){
  const b=await req.json(),phone=String(b.phone||"").replace(/[^0-9]/g,"");if(phone.length<7||phone.length>15)return j({error:"Enter a valid international phone number."},400);
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS wa_contact_consent(phone TEXT PRIMARY KEY,opted_in INTEGER NOT NULL DEFAULT 0,source TEXT,updated_at TEXT DEFAULT CURRENT_TIMESTAMP)").run();
  await env.DB.prepare("INSERT INTO wa_contact_consent(phone,opted_in,source,updated_at) VALUES(?,?,?,datetime('now')) ON CONFLICT(phone) DO UPDATE SET opted_in=excluded.opted_in,source=excluded.source,updated_at=excluded.updated_at").bind(phone,b.opted_in?1:0,String(b.source||"admin-recorded")).run();return j({ok:true});
 }
 if(p==="/api/admin/whatsapp/groups"&&req.method==="GET"){
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS wa_groups(id TEXT PRIMARY KEY,name TEXT NOT NULL,created_at TEXT DEFAULT CURRENT_TIMESTAMP)").run();
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS wa_group_members(group_id TEXT NOT NULL,phone TEXT NOT NULL,PRIMARY KEY(group_id,phone))").run();
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS wa_contact_consent(phone TEXT PRIMARY KEY,opted_in INTEGER NOT NULL DEFAULT 0,source TEXT,updated_at TEXT DEFAULT CURRENT_TIMESTAMP)").run();
  return j((await env.DB.prepare("SELECT g.*,(SELECT COUNT(*) FROM wa_group_members m JOIN wa_contact_consent c ON c.phone=m.phone AND c.opted_in=1 WHERE m.group_id=g.id) opted_in_count FROM wa_groups g ORDER BY name").all()).results||[]);
 }
 if(p==="/api/admin/whatsapp/groups"&&req.method==="POST"){
  const b=await req.json(),name=String(b.name||"").trim();if(!name)return j({error:"Group name required."},400);
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS wa_groups(id TEXT PRIMARY KEY,name TEXT NOT NULL,created_at TEXT DEFAULT CURRENT_TIMESTAMP)").run();await env.DB.prepare("CREATE TABLE IF NOT EXISTS wa_group_members(group_id TEXT NOT NULL,phone TEXT NOT NULL,PRIMARY KEY(group_id,phone))").run();
  const id=uid();await env.DB.prepare("INSERT INTO wa_groups(id,name) VALUES(?,?)").bind(id,name).run();for(const raw of (b.phones||[])){const phone=String(raw).replace(/[^0-9]/g,"");if(phone.length>=7&&phone.length<=15)await env.DB.prepare("INSERT OR IGNORE INTO wa_group_members(group_id,phone) VALUES(?,?)").bind(id,phone).run()}return j({ok:true,id});
 }
 if(p==="/api/admin/whatsapp/campaigns"&&req.method==="POST"){
  const b=await req.json();await env.DB.prepare("CREATE TABLE IF NOT EXISTS wa_campaigns(id TEXT PRIMARY KEY,name TEXT NOT NULL,group_id TEXT NOT NULL,payload_json TEXT NOT NULL,status TEXT DEFAULT 'draft',created_at TEXT DEFAULT CURRENT_TIMESTAMP)").run();
  if(!b.name||!b.group_id||!b.payload)return j({error:"Campaign name, group and message are required."},400);const id=uid();await env.DB.prepare("INSERT INTO wa_campaigns(id,name,group_id,payload_json) VALUES(?,?,?,?)").bind(id,b.name,b.group_id,JSON.stringify(b.payload)).run();return j({ok:true,id});
 }
 if(p==="/api/admin/whatsapp/campaigns"&&req.method==="GET"){await env.DB.prepare("CREATE TABLE IF NOT EXISTS wa_campaigns(id TEXT PRIMARY KEY,name TEXT NOT NULL,group_id TEXT NOT NULL,payload_json TEXT NOT NULL,status TEXT DEFAULT 'draft',created_at TEXT DEFAULT CURRENT_TIMESTAMP)").run();return j((await env.DB.prepare("SELECT * FROM wa_campaigns ORDER BY created_at DESC").all()).results||[])}
 if(p.startsWith("/api/admin/whatsapp/campaigns/")&&p.endsWith("/send")&&req.method==="POST"){
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS wa_campaigns(id TEXT PRIMARY KEY,name TEXT NOT NULL,group_id TEXT NOT NULL,payload_json TEXT NOT NULL,status TEXT DEFAULT 'draft',created_at TEXT DEFAULT CURRENT_TIMESTAMP)").run();await env.DB.prepare("CREATE TABLE IF NOT EXISTS wa_contact_consent(phone TEXT PRIMARY KEY,opted_in INTEGER NOT NULL DEFAULT 0,source TEXT,updated_at TEXT DEFAULT CURRENT_TIMESTAMP)").run();await env.DB.prepare("CREATE TABLE IF NOT EXISTS wa_group_members(group_id TEXT NOT NULL,phone TEXT NOT NULL,PRIMARY KEY(group_id,phone))").run();
  const id=p.split("/")[5],c=await env.DB.prepare("SELECT * FROM wa_campaigns WHERE id=?").bind(id).first();if(!c)return j({error:"Campaign not found."},404);if(c.status==="sent")return j({error:"Campaign already sent."},409);
  const rows=(await env.DB.prepare("SELECT m.phone FROM wa_group_members m JOIN wa_contact_consent x ON x.phone=m.phone AND x.opted_in=1 WHERE m.group_id=? LIMIT 100").bind(c.group_id).all()).results||[];if(!rows.length)return j({error:"No opted-in contacts in this group. Record opt-in first."},400);const payload=dec(c.payload_json);let sent=0,failed=0;for(const row of rows){try{const d=await send(env,row.phone,payload);await env.DB.prepare("INSERT INTO wa_outbound_log(id,phone,message_type,body,meta_message_id) VALUES(?,?,?,?,?)").bind(uid(),row.phone,payload.type||"text",payload.text?.body||payload.template?.name||"",d?.messages?.[0]?.id||null).run();sent++}catch{failed++}}await env.DB.prepare("UPDATE wa_campaigns SET status='sent' WHERE id=?").bind(id).run();return j({ok:true,sent,failed,eligible:rows.length});
 }
 if(p==="/api/admin/whatsapp/outbound"&&req.method==="GET")return j((await env.DB.prepare("SELECT * FROM wa_outbound_log ORDER BY created_at DESC LIMIT 200").all()).results||[]);
 if(p==="/api/admin/whatsapp/ai-draft"&&req.method==="POST"){
  if(!env.AI)return j({error:"Workers AI is not connected yet. Add the AI binding named AI to the Worker to enable reply drafting."},503);
  const b=await req.json(),question=String(b.question||"").trim(),context=String(b.context||"").trim();
  if(!question)return j({error:"Enter a customer question first."},400);
  const result=await env.AI.run("@cf/meta/llama-3.1-8b-instruct",{messages:[{role:"system",content:"Draft a concise, helpful WhatsApp customer-service reply. Do not invent business policies, prices, or facts. If context is insufficient, say what needs confirmation. This is a draft for human approval; do not claim it was sent."},{role:"user",content:"Business information:\n"+context+"\n\nCustomer question:\n"+question}]});
  return j({draft:result.response||result.output_text||""});
 }
 if(p==="/api/admin/whatsapp/flows"&&req.method==="GET"){
  if(!env.WA_BUSINESS_ACCOUNT_ID||!env.WA_ACCESS_TOKEN)return j({error:"WhatsApp Business Account settings are missing."},400);
  const url="https://graph.facebook.com/"+(env.WA_GRAPH_VERSION||"v27.0")+"/"+env.WA_BUSINESS_ACCOUNT_ID+"/flows?fields=id,name,status,categories,validation_errors&limit=100";
  const r=await fetch(url,{headers:{authorization:"Bearer "+env.WA_ACCESS_TOKEN}}),d=await r.json();
  if(!r.ok)return j({error:d.error?.message||"Could not retrieve WhatsApp Flows.",details:d.error||null},502);
  return j(d.data||[]);
 }
 if(p==="/api/admin/whatsapp/flows"&&req.method==="POST"){
  if(!env.WA_BUSINESS_ACCOUNT_ID||!env.WA_ACCESS_TOKEN)return j({error:"WhatsApp Business Account settings are missing."},400);
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS products(id TEXT PRIMARY KEY,slug TEXT NOT NULL UNIQUE,name TEXT NOT NULL,description TEXT DEFAULT '',price REAL NOT NULL,currency TEXT NOT NULL DEFAULT 'GHS',image_url TEXT NOT NULL,category TEXT DEFAULT '',brand TEXT DEFAULT '',availability TEXT NOT NULL DEFAULT 'in stock',status TEXT NOT NULL DEFAULT 'published',meta_product_id TEXT,meta_sync_status TEXT DEFAULT 'pending',meta_sync_error TEXT,created_at TEXT DEFAULT CURRENT_TIMESTAMP,updated_at TEXT DEFAULT CURRENT_TIMESTAMP)").run();try{await env.DB.prepare("ALTER TABLE products ADD COLUMN color TEXT DEFAULT ''").run()}catch{}try{await env.DB.prepare("ALTER TABLE products ADD COLUMN size TEXT DEFAULT ''").run()}catch{}try{await env.DB.prepare("ALTER TABLE products ADD COLUMN material TEXT DEFAULT ''").run()}catch{}try{await env.DB.prepare("ALTER TABLE products ADD COLUMN pattern TEXT DEFAULT ''").run()}catch{}try{await env.DB.prepare("ALTER TABLE products ADD COLUMN gender TEXT DEFAULT ''").run()}catch{}
  const products=(await env.DB.prepare("SELECT id,name,description,price,currency FROM products WHERE status='published' AND availability<>'out of stock' ORDER BY name COLLATE NOCASE LIMIT 100").all()).results||[];
  if(!products.length)return j({error:"Publish at least one in-stock product before creating the order Flow."},400);
  const b=await req.json().catch(()=>({}));
  const name=String(b.name||("W-Form Order Flow "+new Date().toISOString().slice(0,10))).trim().slice(0,60);
  const createUrl="https://graph.facebook.com/"+(env.WA_GRAPH_VERSION||"v27.0")+"/"+env.WA_BUSINESS_ACCOUNT_ID+"/flows";
  const createdResponse=await fetch(createUrl,{method:"POST",headers:{authorization:"Bearer "+env.WA_ACCESS_TOKEN,"content-type":"application/json"},body:JSON.stringify({name,categories:["OTHER"]})});
  const created=await createdResponse.json();
  if(!createdResponse.ok||!created.id)return j({error:created.error?.message||"Meta could not create the WhatsApp Flow.",details:created.error||null},502);
  const choices=products.map(x=>({id:String(x.id),title:String(x.name).slice(0,30),description:(String(x.currency||"GHS").toUpperCase()+" "+Number(x.price).toFixed(2)).slice(0,80)}));
  const flowJson={
   version:"7.3",
   data_api_version:"4.0",
   routing_model:{ORDER_DETAILS:["DELIVERY_DETAILS"],DELIVERY_DETAILS:[]},
   screens:[
    {id:"ORDER_DETAILS",title:"Your order",data:{
     phone:{type:"string","__example__":"233245323963"},flow_id:{type:"string","__example__":"123456789"},flow_token:{type:"string","__example__":"wform-flow-token"},
     products:{type:"array",items:{type:"object",properties:{id:{type:"string"},title:{type:"string"},description:{type:"string"}}},"__example__":choices.slice(0,3)}
    },layout:{type:"SingleColumnLayout",children:[
     {type:"TextHeading",text:"Place your order"},
     {type:"TextBody",text:"Choose your product and tell us what you need. This is an order request; our team will confirm availability and delivery."},
     {type:"Form",name:"order_details",children:[
      {type:"Dropdown",name:"product_id",label:"Choose a product",required:true,"data-source":"${data.products}"},
      {type:"TextInput",name:"quantity",label:"Quantity","input-type":"number",required:true,"init-value":"1"},
      {type:"TextInput",name:"customer_name",label:"Your full name",required:true},
      {type:"TextInput",name:"size",label:"Size (if applicable)"},
      {type:"TextInput",name:"color",label:"Preferred colour (if applicable)"},
      {type:"Footer",label:"Continue","on-click-action":{name:"navigate",next:{type:"screen",name:"DELIVERY_DETAILS"},payload:{
       product_id:"${form.product_id}",quantity:"${form.quantity}",customer_name:"${form.customer_name}",customer_phone:"${data.phone}",size:"${form.size}",color:"${form.color}"
      }}}
     ]}
    ]}},
    {id:"DELIVERY_DETAILS",title:"Delivery details",terminal:true,data:{
     product_id:{type:"string","__example__":String(products[0].id)},flow_id:{type:"string","__example__":"123456789"},flow_token:{type:"string","__example__":"wform-flow-token"},quantity:{type:"string","__example__":"1"},customer_name:{type:"string","__example__":"Ama"},customer_phone:{type:"string","__example__":"233245323963"},size:{type:"string","__example__":"Medium"},color:{type:"string","__example__":"Black"}
    },layout:{type:"SingleColumnLayout",children:[
     {type:"TextHeading",text:"Where should we deliver?"},
     {type:"TextBody",text:"Enter your delivery location. We deliver across AAK District. The team will confirm the delivery arrangement with you."},
     {type:"Form",name:"delivery_details",children:[
      {type:"TextInput",name:"delivery_town",label:"Town / area",required:true},
      {type:"TextArea",name:"delivery_address",label:"Full delivery address / landmark",required:true},
      {type:"TextArea",name:"delivery_notes",label:"Additional delivery instructions"},
      {type:"Footer",label:"Submit order request","on-click-action":{name:"complete",payload:{
       product_id:"${data.product_id}",quantity:"${data.quantity}",customer_name:"${data.customer_name}",customer_phone:"${data.customer_phone}",size:"${data.size}",color:"${data.color}",delivery_town:"${form.delivery_town}",delivery_address:"${form.delivery_address}",delivery_notes:"${form.delivery_notes}"
      }}}
     ]}
    ]}}
   ]
  };
  const form=new FormData();
  form.append("file",new Blob([JSON.stringify(flowJson)],{type:"application/json"}),"flow.json");
  form.append("name","flow.json");
  form.append("asset_type","FLOW_JSON");
  const assetUrl="https://graph.facebook.com/"+(env.WA_GRAPH_VERSION||"v27.0")+"/"+created.id+"/assets";
  const assetResponse=await fetch(assetUrl,{method:"POST",headers:{authorization:"Bearer "+env.WA_ACCESS_TOKEN},body:form});
  const asset=await assetResponse.json();
  if(!assetResponse.ok)return j({error:asset.error?.message||"The Flow was created, but Meta rejected its JSON asset. The draft remains in WhatsApp Manager.",flow_id:created.id,details:asset.error||asset},502);
  if(Array.isArray(asset.validation_errors)&&asset.validation_errors.length){const messages=asset.validation_errors.map(x=>x.message||x.error||"Invalid Flow JSON").join(" | ");return j({error:"Meta created the Flow draft but found validation errors: "+messages,flow_id:created.id,validation_errors:asset.validation_errors},422)}
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS wa_flows(flow_id TEXT PRIMARY KEY,name TEXT NOT NULL,created_at TEXT DEFAULT CURRENT_TIMESTAMP,updated_at TEXT DEFAULT CURRENT_TIMESTAMP)").run();
  await env.DB.prepare("INSERT INTO wa_flows(flow_id,name) VALUES(?,?) ON CONFLICT(flow_id) DO UPDATE SET name=excluded.name,updated_at=datetime('now')").bind(created.id,name).run();
  return j({ok:true,flow_id:created.id,name,status:"DRAFT",asset,product_count:products.length},201);
 }
 const flowPublishMatch=p.match(/^\/api\/admin\/whatsapp\/flows\/([^/]+)\/publish$/);
 if(flowPublishMatch&&req.method==="POST"){
  if(!env.WA_ACCESS_TOKEN)return j({error:"WhatsApp access token is not configured."},400);
  const flowId=decodeURIComponent(flowPublishMatch[1]);
  const r=await fetch("https://graph.facebook.com/"+(env.WA_GRAPH_VERSION||"v27.0")+"/"+encodeURIComponent(flowId)+"/publish",{method:"POST",headers:{authorization:"Bearer "+env.WA_ACCESS_TOKEN}});
  const d=await r.json();if(!r.ok)return j({error:d.error?.message||"Meta could not publish this Flow.",details:d.error||null},502);
  return j({ok:true,flow_id:flowId,...d});
 }
 if(p==="/api/admin/whatsapp/flows/send"&&req.method==="POST"){
  const b=await req.json(),phone=String(b.phone||"").replace(/[^0-9]/g,""),flowId=String(b.flow_id||"").trim();
  if(phone.length<7||phone.length>15)return j({error:"Enter the customer's WhatsApp number with country code."},400);
  if(!flowId)return j({error:"Choose a published WhatsApp Flow."},400);
  if(!env.WA_PHONE_NUMBER_ID||!env.WA_ACCESS_TOKEN)return j({error:"WhatsApp sending credentials are missing."},400);
  const check=await fetch("https://graph.facebook.com/"+(env.WA_GRAPH_VERSION||"v27.0")+"/"+encodeURIComponent(flowId)+"?fields=id,name,status",{headers:{authorization:"Bearer "+env.WA_ACCESS_TOKEN}});
  const flow=await check.json();if(!check.ok)return j({error:flow.error?.message||"Could not check the selected Flow.",details:flow.error||null},502);
  if(flow.status!=="PUBLISHED")return j({error:"Publish this Flow in Meta before sending it."},400);
  const screenId=String(b.screen_id||"ORDER_DETAILS").trim();
  if(!/^[A-Z][A-Z0-9_]{0,59}$/.test(screenId))return j({error:"Enter a valid starting screen ID, for example ORDER."},400);
  const flowToken=uid();
  const flowActionPayload={screen:screenId};
  // The simple/custom Flow created in Meta has no dynamic screen data.
  // Only the built-in W-Form Flow expects its product and contact data payload.
  if(screenId==="ORDER_DETAILS"){
   const products=(await env.DB.prepare("SELECT id,name,price,currency FROM products WHERE status='published' AND availability<>'out of stock' ORDER BY name COLLATE NOCASE LIMIT 100").all()).results||[];
   if(!products.length)return j({error:"There are no published products available for this Flow."},400);
   flowActionPayload.data={phone,flow_id:flowId,flow_token:flowToken,products:products.map(x=>({id:String(x.id),title:String(x.name).slice(0,30),description:(String(x.currency||"GHS").toUpperCase()+" "+Number(x.price).toFixed(2)).slice(0,80)}))};
  }
  const payload={type:"interactive",interactive:{type:"flow",header:{type:"text",text:"Place your order"},body:{text:String(b.body||"Complete this short form to send us your order request.").slice(0,1024)},footer:{text:"Lawrencia · Patoako"},action:{name:"flow",parameters:{flow_message_version:"3",flow_token:flowToken,flow_id:flowId,flow_cta:"Place order",flow_action:"navigate",flow_action_payload:flowActionPayload}}}};
  try{
   const sent=await send(env,phone,payload),messageId=sent?.messages?.[0]?.id||null;
   await env.DB.prepare("CREATE TABLE IF NOT EXISTS wa_outbound_log(id TEXT PRIMARY KEY,phone TEXT NOT NULL,message_type TEXT NOT NULL,body TEXT,meta_message_id TEXT,status TEXT DEFAULT 'accepted',created_at TEXT DEFAULT CURRENT_TIMESTAMP)").run();
   await env.DB.prepare("INSERT INTO wa_outbound_log(id,phone,message_type,body,meta_message_id) VALUES(?,?,?,?,?)").bind(uid(),phone,"interactive_flow",String(b.body||"Order Flow"),messageId).run();
   return j({ok:true,message_id:messageId,accepted:true});
  }catch(error){return j({error:String(error?.message||error)},502)}
 }
 if(p==="/api/admin/whatsapp/flows/submissions"&&req.method==="GET"){
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS wa_flow_submissions(id TEXT PRIMARY KEY,flow_id TEXT,flow_token TEXT,customer_phone TEXT NOT NULL,customer_name TEXT DEFAULT '',product_id TEXT,product_name TEXT DEFAULT '',quantity INTEGER NOT NULL DEFAULT 1,size TEXT DEFAULT '',color TEXT DEFAULT '',delivery_town TEXT DEFAULT '',delivery_address TEXT DEFAULT '',delivery_notes TEXT DEFAULT '',response_json TEXT NOT NULL,whatsapp_message_id TEXT UNIQUE,order_id TEXT,created_at TEXT DEFAULT CURRENT_TIMESTAMP)").run();
  const rows=(await env.DB.prepare("SELECT id,flow_id,flow_token,customer_phone,customer_name,product_id,product_name,quantity,size,color,delivery_town,delivery_address,delivery_notes,response_json,order_id,created_at FROM wa_flow_submissions ORDER BY created_at DESC LIMIT 100").all()).results||[];
  return j(rows);
 }
 if(p==="/api/admin/whatsapp/status")return j({configured:!!(env.WA_PHONE_NUMBER_ID&&env.WA_ACCESS_TOKEN&&env.WA_VERIFY_TOKEN&&env.META_APP_SECRET),webhook:"/webhooks/whatsapp"});
 return env.ASSETS ? env.ASSETS.fetch(req) : j({error:"Not found"},404)
 }catch(e){return j({error:e.message||"Server error"},500)}
}};
