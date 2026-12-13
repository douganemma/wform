import React,{useEffect,useState} from "react";
import {Zap,Plus,Save,Trash2,RefreshCw,ShoppingBag,MessageSquare,Hand,ToggleLeft,ToggleRight,Info} from "lucide-react";

const emptyRule={name:"",keywords:"",match_type:"exact",action:"text",response_text:"",enabled:true,priority:10};
const actionLabels={catalog:"Show product catalogue",text:"Send a text reply",menu:"Send a button menu",handover:"Hand over to a person"};

export default function WhatsAppAutomationAdmin({api,notify}){
 const [rules,setRules]=useState([]),[loading,setLoading]=useState(false),[saving,setSaving]=useState(false);
 const [draft,setDraft]=useState(emptyRule),[editing,setEditing]=useState("");
 const load=async()=>{setLoading(true);try{setRules(await api("/api/admin/whatsapp/automations"))}catch(e){notify("Could not load automations: "+e.message)}finally{setLoading(false)}};
 useEffect(()=>{load()},[]);
 const save=async e=>{e.preventDefault();const keywords=draft.keywords.split(",").map(x=>x.trim()).filter(Boolean);if(!draft.name.trim()||!keywords.length){notify("Enter a rule name and at least one keyword.");return}
 setSaving(true);try{await api("/api/admin/whatsapp/automations",{method:"POST",body:JSON.stringify({...draft,id:editing||undefined,keywords})});setDraft(emptyRule);setEditing("");await load();notify("Message automation saved.")}catch(e){notify("Could not save automation: "+e.message)}finally{setSaving(false)}};
 const edit=rule=>{setEditing(rule.id);setDraft({...rule,keywords:(rule.keywords||[]).join(", "),enabled:!!rule.enabled})};
 const remove=async id=>{if(!window.confirm("Delete this automation rule?"))return;try{await api("/api/admin/whatsapp/automations/"+encodeURIComponent(id),{method:"DELETE"});await load();notify("Automation deleted.")}catch(e){notify("Could not delete automation: "+e.message)}};
 const toggle=async rule=>{try{await api("/api/admin/whatsapp/automations/"+encodeURIComponent(rule.id),{method:"PATCH",body:JSON.stringify({enabled:!rule.enabled})});await load()}catch(e){notify("Could not update automation: "+e.message)}};
 return <div className="automation-page">
  <div className="heading"><div><p className="eyebrow">WHATSAPP CUSTOMER JOURNEYS</p><h1><Zap size={22}/> Message automation</h1><p className="muted">Create keyword triggers that respond automatically when customers message your business.</p></div><button className="secondary" onClick={load} disabled={loading}><RefreshCw size={15}/>{loading?"Refreshing…":"Refresh rules"}</button></div>
  <div className="automation-intro panel"><div className="automation-intro-icon"><ShoppingBag/></div><div><b>Built-in SHOP trigger</b><p>When a customer sends SHOP, CATALOG, CATALOGUE, PRODUCTS or ALL PRODUCTS, W-Form sends a WhatsApp product list using Meta catalogue retailer IDs. WhatsApp supports up to 30 products in one multi-product message; customers can open the full catalogue from the catalogue link if there are more.</p></div><span className="badge green">Enabled by default</span></div>
  <div className="automation-layout">
   <form className="panel automation-editor" onSubmit={save}><div className="section-head"><div><p className="eyebrow">{editing?"EDIT RULE":"NEW RULE"}</p><h2>{editing?"Update automation":"Create a keyword trigger"}</h2></div><Zap/></div>
    <label className="label">Rule name<input value={draft.name} onChange={e=>setDraft({...draft,name:e.target.value})} placeholder="Example: New arrivals"/></label>
    <label className="label">Keywords <small>Separate keywords or phrases with commas. Example: shop, catalogue, all products</small><input value={draft.keywords} onChange={e=>setDraft({...draft,keywords:e.target.value})} placeholder="shop, catalogue, new arrivals"/></label>
    <div className="grid two"><label className="label">Match type<select value={draft.match_type} onChange={e=>setDraft({...draft,match_type:e.target.value})}><option value="exact">Exact message</option><option value="contains">Message contains keyword</option></select></label><label className="label">Action<select value={draft.action} onChange={e=>setDraft({...draft,action:e.target.value})}>{Object.entries(actionLabels).map(([v,l])=><option key={v} value={v}>{l}</option>)}</select></label></div>
    {["text","menu"].includes(draft.action)&&<label className="label">Reply message<textarea rows="5" value={draft.response_text} onChange={e=>setDraft({...draft,response_text:e.target.value})} placeholder="Write the automatic reply customers should receive."/></label>}
    <label className="label">Priority<input type="number" min="0" max="1000" value={draft.priority} onChange={e=>setDraft({...draft,priority:Number(e.target.value)})}/><small>Higher-priority rules are checked first.</small></label>
    <label className="toggle-row"><span><b>Enable this rule</b><small>Disabled rules are saved but will not run.</small></span><input type="checkbox" checked={!!draft.enabled} onChange={e=>setDraft({...draft,enabled:e.target.checked})}/></label>
    <div className="actions"><button className="primary" type="submit" disabled={saving}><Save size={15}/>{saving?"Saving…":editing?"Update rule":"Save automation"}</button>{editing&&<button className="secondary" type="button" onClick={()=>{setEditing("");setDraft(emptyRule)}}>Cancel</button>}</div>
   </form>
   <div className="panel automation-rules"><div className="section-head"><div><p className="eyebrow">ACTIVE MESSAGE FLOWS</p><h2>Keyword rules <span className="badge">{rules.filter(x=>x.enabled).length} active</span></h2></div></div>
    {loading&&!rules.length?<p className="muted">Loading rules…</p>:rules.map(rule=><article className="automation-rule" key={rule.id}><div className="automation-rule-top"><div><b>{rule.name}</b><small>{(rule.keywords||[]).join(" · ")}</small></div><button className="icon-button" title={rule.enabled?"Pause rule":"Enable rule"} onClick={()=>toggle(rule)}>{rule.enabled?<ToggleRight/>:<ToggleLeft/>}</button></div><div className="automation-rule-meta"><span className="badge">{rule.match_type==="exact"?"Exact match":"Contains keyword"}</span><span className="badge">{actionLabels[rule.action]||rule.action}</span><span className={rule.enabled?"status-good":"muted"}>{rule.enabled?"Enabled":"Paused"}</span></div><div className="automation-rule-actions"><button className="secondary" onClick={()=>edit(rule)}>Edit</button><button className="delete" onClick={()=>remove(rule.id)}><Trash2 size={14}/> Delete</button></div></article>)}
    {!loading&&!rules.length&&<div className="empty">No keyword rules yet. Create your first rule.</div>}
   </div>
  </div>
  <div className="panel automation-guidance"><p className="eyebrow">MESSAGE FLOW EXAMPLE</p><h2>Customer sends SHOP</h2><div className="automation-steps"><span>Incoming message</span><b>→</b><span>Keyword match</span><b>→</b><span>Read live Meta catalogue</span><b>→</b><span>Send up to 30 products</span><b>→</b><span>Customer adds to cart</span><b>→</b><span>Order webhook creates W-Form order</span></div><p className="muted"><Info size={14}/> Automated interactive replies require the customer-service window to be open. Outside the 24-hour window, use an approved message template for business-initiated messages.</p>
  </div>
 </div>
}
