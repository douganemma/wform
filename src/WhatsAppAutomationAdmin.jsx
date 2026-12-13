import React,{useEffect,useState} from "react";
import {Zap,Plus,Save,Trash2,RefreshCw,ShoppingBag,MessageSquare,ToggleLeft,ToggleRight,Info,GripVertical,Workflow,ClipboardList,ArrowDown,ChevronUp,ChevronDown} from "lucide-react";

const emptyRule={name:"",keywords:"",match_type:"exact",action:"workflow",response_text:"",workflow:[],enabled:true,priority:10};
const actionLabels={catalog:"Show product catalogue",text:"Send a text reply",menu:"Send a button menu",handover:"Hand over to a person",workflow:"Run visual workflow"};
const blockTypes=[
 {type:"message",label:"Send message",description:"Send a WhatsApp text message",icon:MessageSquare},
 {type:"flow",label:"WhatsApp Flow",description:"Open an interactive form inside WhatsApp",icon:ClipboardList},
 {type:"catalog",label:"Product catalogue",description:"Share your WhatsApp product catalogue",icon:ShoppingBag},
 {type:"handover",label:"Human handover",description:"Pause AI and alert your team",icon:Workflow}
];
const makeNode=type=>({id:"node-"+Date.now()+"-"+Math.random().toString(36).slice(2,7),type,text:type==="message"?"Hello! How can we help you today?":type==="flow"?"Complete this form to place your order.":"",flow_id:"",screen_id:"ORDER_DETAILS"});
export default function WhatsAppAutomationAdmin({api,notify}){
 const [rules,setRules]=useState([]),[flows,setFlows]=useState([]),[loading,setLoading]=useState(false),[saving,setSaving]=useState(false);
 const [draft,setDraft]=useState(emptyRule),[editing,setEditing]=useState(""),[dragging,setDragging]=useState("");
 const load=async()=>{setLoading(true);try{const [rows,flowRows]=await Promise.all([api("/api/admin/whatsapp/automations"),api("/api/admin/whatsapp/flows")]);setRules(Array.isArray(rows)?rows:[]);setFlows(Array.isArray(flowRows)?flowRows.filter(x=>x.status==="PUBLISHED"):[])}catch(e){notify("Could not load automations: "+e.message)}finally{setLoading(false)}};
 useEffect(()=>{load()},[]);
 const addBlock=type=>setDraft(v=>({...v,action:"workflow",workflow:[...(v.workflow||[]),makeNode(type)]}));
 const updateNode=(id,patch)=>setDraft(v=>({...v,workflow:v.workflow.map(n=>n.id===id?{...n,...patch}:n)}));
 const removeNode=id=>setDraft(v=>({...v,workflow:v.workflow.filter(n=>n.id!==id)}));
 const moveNode=(index,direction)=>setDraft(v=>{const next=[...v.workflow],to=index+direction;if(to<0||to>=next.length)return v;[next[index],next[to]]=[next[to],next[index]];return {...v,workflow:next}});
 const onDrop=e=>{e.preventDefault();const type=e.dataTransfer.getData("application/wform-block");if(blockTypes.some(x=>x.type===type))addBlock(type);setDragging("")};
 const save=async e=>{e.preventDefault();const keywords=draft.keywords.split(",").map(x=>x.trim()).filter(Boolean);if(!draft.name.trim()||!keywords.length){notify("Enter a rule name and at least one keyword.");return}if(!draft.workflow.length){notify("Drag at least one block into your workflow.");return}
 if(draft.workflow.some(n=>n.type==="flow"&&!n.flow_id)){notify("Choose a published WhatsApp Flow for every Flow block.");return}
 setSaving(true);try{await api("/api/admin/whatsapp/automations",{method:"POST",body:JSON.stringify({...draft,id:editing||undefined,keywords,action:"workflow"})});setDraft(emptyRule);setEditing("");await load();notify("Visual automation saved.")}catch(e){notify("Could not save automation: "+e.message)}finally{setSaving(false)}};
 const edit=rule=>{setEditing(rule.id);setDraft({...emptyRule,...rule,keywords:(rule.keywords||[]).join(", "),workflow:Array.isArray(rule.workflow)?rule.workflow:[]})};
 const remove=async id=>{if(!window.confirm("Delete this automation rule?"))return;try{await api("/api/admin/whatsapp/automations/"+encodeURIComponent(id),{method:"DELETE"});await load();notify("Automation deleted.")}catch(e){notify("Could not delete automation: "+e.message)}};
 const toggle=async rule=>{try{await api("/api/admin/whatsapp/automations/"+encodeURIComponent(rule.id),{method:"PATCH",body:JSON.stringify({enabled:!rule.enabled})});await load()}catch(e){notify("Could not update automation: "+e.message)}};
 const reset=()=>{setEditing("");setDraft(emptyRule)};
 return <div className="automation-page">
  <div className="heading"><div><p className="eyebrow">WHATSAPP CUSTOMER JOURNEYS</p><h1><Zap size={22}/> Visual message automation</h1><p className="muted">Drag message blocks onto the canvas, arrange the steps, and choose what happens when a customer sends a keyword.</p></div><button className="secondary" onClick={load} disabled={loading}><RefreshCw size={15}/>{loading?"Refreshing…":"Refresh"}</button></div>
  <div className="automation-intro panel"><div className="automation-intro-icon"><ShoppingBag/></div><div><b>Built-in SHOP trigger</b><p>Customers can still send SHOP, CATALOG, CATALOGUE, PRODUCTS or ALL PRODUCTS to receive your live WhatsApp catalogue.</p></div><span className="badge green">Enabled by default</span></div>
  <form className="panel automation-editor" onSubmit={save}>
   <div className="section-head"><div><p className="eyebrow">{editing?"EDIT WORKFLOW":"NEW WORKFLOW"}</p><h2>{editing?"Update automation":"Build an automation"}</h2></div><Zap/></div>
   <label className="label">Automation name<input value={draft.name} onChange={e=>setDraft({...draft,name:e.target.value})} placeholder="Example: New customer order"/></label>
   <label className="label">When a customer sends these keywords <small>Separate words or phrases with commas.</small><input value={draft.keywords} onChange={e=>setDraft({...draft,keywords:e.target.value})} placeholder="order, place an order, buy"/></label>
   <div className="grid two"><label className="label">Match type<select value={draft.match_type} onChange={e=>setDraft({...draft,match_type:e.target.value})}><option value="exact">Exact message</option><option value="contains">Message contains keyword</option></select></label><label className="label">Priority<input type="number" min="0" max="1000" value={draft.priority} onChange={e=>setDraft({...draft,priority:Number(e.target.value)})}/></label></div>
   <div className="workflow-builder">
    <div className="workflow-palette"><div className="section-head"><div><p className="eyebrow">BLOCKS</p><h3>Drag into canvas</h3></div><GripVertical/></div>
     {blockTypes.map(b=>{const Icon=b.icon;return <div key={b.type} className="workflow-block" draggable onDragStart={e=>{e.dataTransfer.setData("application/wform-block",b.type);e.dataTransfer.effectAllowed="copy";setDragging(b.type)}} onDragEnd={()=>setDragging("")} onClick={()=>addBlock(b.type)}><GripVertical size={17}/><Icon size={18}/><span><b>{b.label}</b><small>{b.description}</small></span><Plus size={16}/></div>})}
     <small className="muted">You can also tap a block to add it.</small>
    </div>
    <div className={"workflow-canvas "+(dragging?"drop-ready":"")} onDragOver={e=>e.preventDefault()} onDrop={onDrop}>
     <div className="section-head"><div><p className="eyebrow">YOUR AUTOMATION</p><h3>Message journey</h3></div><span className="badge">{draft.workflow.length} steps</span></div>
     <div className="workflow-trigger"><Zap size={17}/><span><b>Keyword trigger</b><small>{draft.keywords.trim()||"Add trigger keywords above"}</small></span></div>
     <div className="workflow-connector"><ArrowDown size={18}/></div>
     {!draft.workflow.length&&<div className="workflow-empty"><Workflow size={28}/><b>Drop blocks here</b><span>Build the exact sequence customers will receive.</span></div>}
     {draft.workflow.map((node,index)=>{const block=blockTypes.find(x=>x.type===node.type)||blockTypes[0],Icon=block.icon;return <React.Fragment key={node.id}><article className="workflow-node"><div className="workflow-node-head"><span className="workflow-node-icon"><Icon size={17}/></span><div><b>{index+1}. {block.label}</b><small>{block.description}</small></div><div className="workflow-node-actions"><button type="button" className="icon-button" title="Move up" onClick={()=>moveNode(index,-1)} disabled={!index}><ChevronUp size={16}/></button><button type="button" className="icon-button" title="Move down" onClick={()=>moveNode(index,1)} disabled={index===draft.workflow.length-1}><ChevronDown size={16}/></button><button type="button" className="icon-button" title="Remove block" onClick={()=>removeNode(node.id)}><Trash2 size={15}/></button></div></div>
      {node.type==="message"&&<label className="label">Message<textarea rows="3" maxLength={4096} value={node.text} onChange={e=>updateNode(node.id,{text:e.target.value})} placeholder="Write the message to send…"/></label>}
      {node.type==="flow"&&<div className="grid two"><label className="label">Published WhatsApp Flow<select value={node.flow_id} onChange={e=>updateNode(node.id,{flow_id:e.target.value})}><option value="">Choose a published Flow</option>{flows.map(f=><option key={f.id} value={f.id}>{f.name}</option>)}</select>{!flows.length&&<small>Create and publish a Flow in the WhatsApp Flows section first.</small>}</label><label className="label">Starting screen ID<input value={node.screen_id||"ORDER_DETAILS"} onChange={e=>updateNode(node.id,{screen_id:e.target.value.toUpperCase().replace(/[^A-Z0-9_]/g,"")})}/></label><label className="label" style={{gridColumn:"1/-1"}}>Message above the Flow<textarea rows="2" maxLength={1024} value={node.text} onChange={e=>updateNode(node.id,{text:e.target.value})}/></label></div>}
      {node.type==="catalog"&&<p className="muted tiny">Sends the live WhatsApp product catalogue.</p>}
      {node.type==="handover"&&<p className="muted tiny">Pauses AI replies for this customer so your team can take over.</p>}
     </article>{index<draft.workflow.length-1&&<div className="workflow-connector"><ArrowDown size={18}/></div>}</React.Fragment>})}
     {draft.workflow.length>0&&<div className="workflow-connector"><ArrowDown size={18}/><span>End</span></div>}
    </div>
   </div>
   <label className="toggle-row"><span><b>Enable this automation</b><small>Disabled workflows are saved but will not run.</small></span><input type="checkbox" checked={!!draft.enabled} onChange={e=>setDraft({...draft,enabled:e.target.checked})}/></label>
   <div className="actions"><button className="primary" type="submit" disabled={saving}><Save size={15}/>{saving?"Saving…":editing?"Update workflow":"Save automation"}</button>{editing&&<button className="secondary" type="button" onClick={reset}>Cancel</button>}</div>
  </form>
  <div className="panel automation-rules"><div className="section-head"><div><p className="eyebrow">SAVED AUTOMATIONS</p><h2>Keyword workflows <span className="badge">{rules.filter(x=>x.enabled).length} active</span></h2></div></div>
   {loading&&!rules.length?<p className="muted">Loading workflows…</p>:rules.map(rule=><article className="automation-rule" key={rule.id}><div className="automation-rule-top"><div><b>{rule.name}</b><small>{(rule.keywords||[]).join(" · ")}</small></div><button className="icon-button" title={rule.enabled?"Pause rule":"Enable rule"} onClick={()=>toggle(rule)}>{rule.enabled?<ToggleRight/>:<ToggleLeft/>}</button></div><div className="automation-rule-meta"><span className="badge">{rule.match_type==="exact"?"Exact match":"Contains keyword"}</span><span className="badge">{(rule.workflow||[]).length} workflow steps</span><span className={rule.enabled?"status-good":"muted"}>{rule.enabled?"Enabled":"Paused"}</span></div><div className="automation-rule-actions"><button className="secondary" onClick={()=>edit(rule)}>Edit</button><button className="delete" onClick={()=>remove(rule.id)}><Trash2 size={14}/> Delete</button></div></article>)}
   {!loading&&!rules.length&&<div className="empty">No keyword rules yet. Create your first workflow.</div>}
  </div>
  <div className="panel automation-guidance"><p className="eyebrow">HOW IT RUNS</p><p className="muted"><Info size={14}/> Steps run from top to bottom. WhatsApp Flows open inside the customer's WhatsApp chat. A Flow must already be created and published in Meta before you can add it here. Interactive messages may require an active 24-hour customer-service window.</p></div>
 </div>
}
