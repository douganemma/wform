import { useEffect, useState } from "react";

export default function WhatsAppFlowsAdmin({ api, notify }) {
  const [flows, setFlows] = useState([]);
  const [submissions, setSubmissions] = useState([]);
  const [loading, setLoading] = useState(false);
  const [creating, setCreating] = useState(false);
  const [publishing, setPublishing] = useState("");
  const [sending, setSending] = useState(false);
  const [phone, setPhone] = useState("");
  const [flowId, setFlowId] = useState("");
  const [screenId, setScreenId] = useState("ORDER");
  const [message, setMessage] = useState("Complete this short form to send us your order request.");
  const [expandedId, setExpandedId] = useState("");

  const responseFields = row => {
    try {
      const parsed = typeof row.response_json === "string" ? JSON.parse(row.response_json) : (row.response_json || {});
      const data = parsed?.data && typeof parsed.data === "object" ? parsed.data : parsed;
      return data && typeof data === "object" && !Array.isArray(data) ? data : { response: data };
    } catch {
      return { response: row.response_json || "No response payload stored" };
    }
  };
  const displayValue = value => value == null || value === "" ? "" : typeof value === "object" ? JSON.stringify(value) : String(value);
  const fieldLabel = key => key.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/[_-]+/g, " ").replace(/\\b\\w/g, char => char.toUpperCase());
  const exportCsv = () => {
    const standardFields = [
      ["created_at", "Submission date"],
      ["customer_name", "Customer name"],
      ["customer_phone", "Customer WhatsApp number"],
      ["product_name", "Product"],
      ["quantity", "Quantity"],
      ["size", "Size"],
      ["color", "Colour"],
      ["delivery_town", "Delivery town"],
      ["delivery_address", "Delivery address"],
      ["delivery_notes", "Delivery notes"],
      ["order_id", "W-Form order ID"],
      ["flow_id", "WhatsApp Flow ID"],
      ["id", "Submission ID"]
    ];
    const reserved = new Set(standardFields.map(([key]) => key));
    const answerKeys = [...new Set(submissions.flatMap(row => Object.keys(responseFields(row))))].filter(key => !reserved.has(key));
    const columns = [...standardFields, ...answerKeys.map(key => [key, fieldLabel(key)])];
    const escapeCell = value => '"' + displayValue(value).replace(/"/g, '""').replace(/\\r\\n|\\r|\\n/g, " ") + '"';
    const lines = [
      columns.map(([, label]) => escapeCell(label)).join(","),
      ...submissions.map(row => {
        const answers = responseFields(row);
        return columns.map(([key]) => escapeCell(row[key] ?? answers[key] ?? "")).join(",");
      })
    ];
    const csv = "\\uFEFF" + lines.join("\\r\\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "whatsapp-flow-submissions.csv";
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const refresh = async () => {
    setLoading(true);
    try {
      const [flowRows, orderRows] = await Promise.all([
        api("/api/admin/whatsapp/flows"),
        api("/api/admin/whatsapp/flows/submissions")
      ]);
      setFlows(Array.isArray(flowRows) ? flowRows : []);
      setSubmissions(Array.isArray(orderRows) ? orderRows : []);
      setFlowId(current => current && flowRows.some(f => f.id === current && f.status === "PUBLISHED")
        ? current : (flowRows.find(f => f.status === "PUBLISHED")?.id || ""));
    } catch (error) {
      notify("WhatsApp Flows: " + error.message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { refresh(); }, []);

  const createFlow = async () => {
    setCreating(true);
    try {
      const result = await api("/api/admin/whatsapp/flows", {
        method: "POST",
        body: JSON.stringify({ name: "W-Form Order Flow " + new Date().toISOString().replace(/[-:.TZ]/g, "").slice(0, 14) })
      });
      notify("Order Flow created in Meta and its form uploaded. Review it, then publish it.");
      await refresh();
      if (result.flow_id) setFlowId(result.flow_id);
    } catch (error) {
      notify(error.message);
      await refresh();
    } finally {
      setCreating(false);
    }
  };

  const publishFlow = async id => {
    if (!window.confirm("Publish this WhatsApp Flow? Meta will make the Flow available for customer use.")) return;
    setPublishing(id);
    try {
      await api("/api/admin/whatsapp/flows/" + encodeURIComponent(id) + "/publish", { method: "POST", body: "{}" });
      notify("Meta accepted the Flow publish request.");
      await refresh();
    } catch (error) {
      notify("Meta could not publish this Flow: " + error.message);
      await refresh();
    } finally {
      setPublishing("");
    }
  };

  const sendFlow = async event => {
    event.preventDefault();
    setSending(true);
    try {
      await api("/api/admin/whatsapp/flows/send", {
        method: "POST",
        body: JSON.stringify({ phone, flow_id: flowId, screen_id: screenId, body: message })
      });
      notify("WhatsApp accepted the Flow message. Check the inbox for delivery status.");
      setPhone("");
    } catch (error) {
      notify(error.message);
    } finally {
      setSending(false);
    }
  };

  return <div className="whatsapp-tools-page">
    <div className="heading">
      <div><p className="eyebrow">WHATSAPP BUSINESS · INTERACTIVE FORMS</p><h1>WhatsApp Flows</h1>
        <p className="muted">Let customers submit product and delivery details without leaving WhatsApp.</p></div>
      <button className="secondary" type="button" onClick={refresh} disabled={loading}>↻ {loading ? "Refreshing…" : "Refresh"}</button>
    </div>

    <div className="panel">
      <div className="section-head"><div><h2>Order Flow setup</h2><p className="muted">Creates a two-step order form in your Meta WhatsApp Business Account using your currently published, in-stock W-Form products.</p></div>
        <button className="primary" type="button" onClick={createFlow} disabled={creating}>{creating ? "Creating in Meta…" : "Create order Flow"}</button>
      </div>
      <div className="grid two">
        <div className="channel"><span className="badge green">Step 1</span><div><b>Product & customer</b><small>Choose a product, quantity, name, size and colour.</small></div></div>
        <div className="channel"><span className="badge green">Step 2</span><div><b>Delivery details</b><small>Enter town, full address and instructions, then submit.</small></div></div>
      </div>
      <p className="muted tiny">The product choices are loaded from your currently published, in-stock W-Form products whenever the Flow is sent. Meta validates the uploaded Flow JSON and controls final publishing.</p>
    </div>

    <div className="panel">
      <div className="section-head"><div><h2>Your Meta Flows</h2><p className="muted">Drafts must pass Meta validation and be published before they can be sent.</p></div><span className="badge">{flows.length} Flows</span></div>
      {!flows.length && <div className="empty"><b>No Flows found</b><p>Create the W-Form order Flow above to get started.</p></div>}
      {flows.map(flow => <div className="channel" key={flow.id}>
        <div className="thread-avatar">F</div><div className="thread-preview"><div className="thread-top"><b>{flow.name}</b><small>{flow.id}</small></div>
          <small>{(flow.categories || []).join(", ") || "WhatsApp Flow"} · {flow.status}</small>
          {Array.isArray(flow.validation_errors) && flow.validation_errors.length > 0 && <small className="notice">{flow.validation_errors.map(e => e.error || e.message || JSON.stringify(e)).join(" · ")}</small>}
        </div>
        <span className={flow.status === "PUBLISHED" ? "badge green" : "badge"}>{flow.status || "DRAFT"}</span>
        {flow.status !== "PUBLISHED" && <button className="secondary" type="button" onClick={() => publishFlow(flow.id)} disabled={publishing === flow.id}>{publishing === flow.id ? "Publishing…" : "Publish"}</button>}
      </div>)}
    </div>

    <form className="panel" onSubmit={sendFlow}>
      <p className="eyebrow">SEND A FLOW</p><h2>Open the order form in WhatsApp</h2>
      <p className="muted">Send to a customer who has an active 24-hour customer-service window. For business-initiated messages outside that window, use an approved WhatsApp template with a Flow button.</p>
      <label className="label">Customer WhatsApp number<input value={phone} onChange={e => setPhone(e.target.value)} placeholder="233245323963" inputMode="tel" required /></label>
      <label className="label">Published Flow<select value={flowId} onChange={e => setFlowId(e.target.value)} required><option value="">Choose a published Flow</option>{flows.filter(f => f.status === "PUBLISHED").map(f => <option key={f.id} value={f.id}>{f.name}</option>)}</select></label>
      <label className="label">Starting screen ID<input value={screenId} onChange={e => setScreenId(e.target.value.toUpperCase().replace(/[^A-Z0-9_]/g, ""))} placeholder="ORDER" required /><small>Enter the first screen ID exactly as it appears in your Meta Flow JSON. For your Test Flow, use ORDER.</small></label>
      <label className="label">Message<textarea rows="2" value={message} onChange={e => setMessage(e.target.value)} maxLength={1024} required /></label>
      <button className="primary" disabled={sending || !flowId}>{sending ? "Sending…" : "Send order Flow"}</button>
    </form>

    <div className="panel">
      <div className="section-head"><div><p className="eyebrow">CUSTOMER RESPONSES</p><h2>Flow order submissions</h2><p className="muted">Open any submission to view every answer received from Meta. Export includes the saved answers and standard order fields.</p></div><div className="actions"><span className="badge">{submissions.length} submissions</span><button className="secondary" type="button" onClick={exportCsv} disabled={!submissions.length}>Export CSV</button></div></div>
      {submissions.length > 0 ? <div className="table-wrap"><table><thead><tr><th>DATE</th><th>CUSTOMER</th><th>PRODUCT</th><th>QTY</th><th>DELIVERY</th><th>DETAILS</th></tr></thead><tbody>
        {submissions.map(row => <><tr key={row.id} className="clickable-row" onClick={() => setExpandedId(current => current === row.id ? "" : row.id)}><td>{row.created_at || "—"}</td><td><b>{row.customer_name || "Customer"}</b><small>+{row.customer_phone}</small></td><td>{row.product_name || "Product unavailable"}<small>{[row.size, row.color].filter(Boolean).join(" · ")}</small></td><td>{row.quantity}</td><td>{[row.delivery_town, row.delivery_address].filter(Boolean).join(", ")}</td><td><button className="secondary" type="button" onClick={event => { event.stopPropagation(); setExpandedId(current => current === row.id ? "" : row.id); }}>{expandedId === row.id ? "Hide answers" : "View answers"}</button></td></tr>{expandedId === row.id && <tr key={row.id + "-details"}><td colSpan="6"><div className="flow-answer-details"><b>All submitted answers</b><dl>{Object.entries(responseFields(row)).map(([key, value]) => <div key={key}><dt>{key.replace(/[_-]/g, " ")}</dt><dd>{displayValue(value)}</dd></div>)}</dl><small>Submission ID: {row.id}</small></div></td></tr>}</>)}
      </tbody></table></div> : <div className="empty"><b>No Flow submissions yet</b><p>Customer responses will appear here after they submit the WhatsApp form.</p></div>}
    </div>
  </div>;
}
