// Finance → Assets: everything the class owns (prayer mats, whiteboards, books…).
// Contributions in kind are recorded here only — they are not income or expenses.
// Items bought with class money can be linked to their payment voucher.
import { useState } from 'react';
import { supabase } from './supabase.js';
import { useQuery, fetchAllRows } from './data.js';
import { formatDate, today } from './util.js';
import { downloadExcel, downloadPdf } from './exports.js';
import { money, round2, isMissing, fetchMethods, monthStart } from './finance.js';

// expense category used for items bought for the class — shown apart from running costs
export const ASSET_CAT = 'Assets bought (equipment)';
import Modal from './Modal.jsx';

const SOURCE = { contribution: 'Contribution (given)', bought: 'Bought by the class', other: 'Other' };
const COND = { new: 'New', good: 'Good', fair: 'Fair', poor: 'Poor' };
const STATUS = { in_use: 'In use', disposed: 'Disposed', lost: 'Lost', given_away: 'Given away' };
const CATS = ['Prayer mats', 'Furniture', 'Whiteboards & stationery', 'Books & Qur\'ans', 'Electronics', 'Kitchen & cleaning', 'Other'];
const value = (a) => round2(Number(a.quantity || 0) * Number(a.unit_value || 0));
const blank = () => ({ name: '', category: 'Prayer mats', quantity: 1, unit_value: '', acquired_on: today(), source: 'contribution', from_whom: '', entry_id: '', location: '', condition: 'new', notes: '', pay: 'new', method: 'Cash' });

export default function Assets({ profile }) {
  const q = useQuery(() => fetchAllRows(() => supabase.from('fin_assets').select('*').order('acquired_on', { ascending: false }).order('asset_no', { ascending: false }))
    .then((d) => ({ data: d, error: null }), (e) => ({ data: null, error: e })));
  const vouchers = useQuery(() => supabase.from('fin_entries').select('id, entry_no, entry_date, amount, party, details').eq('kind', 'expense').eq('status', 'active').order('entry_date', { ascending: false }).limit(200));
  const methods = useQuery(fetchMethods);
  const [edit, setEdit] = useState(null);
  const [change, setChange] = useState(null); // { a, status, on, note }
  const [show, setShow] = useState('in_use');
  const [src, setSrc] = useState('');
  const [find, setFind] = useState('');
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const admin = profile?.role === 'admin';

  if (q.error) {
    return <section className="card"><h2>Assets</h2><p className="error">{isMissing(q.error) || /fin_assets/.test(q.error.message || '') ? <>The assets register needs a database update — run <b>update-35.sql</b> in Supabase → SQL Editor, then refresh.</> : q.error.message}</p></section>;
  }
  const all = q.data || [];
  const list = all.filter((a) => (show === 'all' || (show === 'in_use' ? a.status === 'in_use' : a.status !== 'in_use')) && (!src || a.source === src)
    && (!find || `${a.asset_no} ${a.name} ${a.category} ${a.from_whom} ${a.location}`.toLowerCase().includes(find.toLowerCase())));
  const inUse = all.filter((a) => a.status === 'in_use');
  const tot = (f) => round2(inUse.filter(f).reduce((n, a) => n + value(a), 0));
  const vNo = (id) => (vouchers.data || []).find((v) => v.id === id)?.entry_no || '';

  async function save(e) {
    e.preventDefault();
    setErr(''); setMsg(''); setBusy(true);
    let voucher = '';
    if (edit.source === 'bought' && edit.pay === 'new' && !edit.entry_id) {
      // record the payment in the cash book as a voucher (category "Assets bought (equipment)") and link it
      const total = round2((Number(edit.quantity) || 0) * (Number(edit.unit_value) || 0));
      if (!(total > 0)) { setBusy(false); return setErr('Enter the quantity and the value of each, so the payment can be recorded.'); }
      const { data: closed } = await supabase.from('fin_closed').select('month').eq('month', monthStart(new Date(edit.acquired_on + 'T00:00:00')));
      if (closed?.length) { setBusy(false); return setErr('That month is closed in Finance. Choose another date or ask the admin to reopen it.'); }
      let { data: cat } = await supabase.from('fin_categories').select('id').eq('kind', 'expense').eq('name', ASSET_CAT).maybeSingle();
      if (!cat) ({ data: cat } = await supabase.from('fin_categories').insert({ kind: 'expense', name: ASSET_CAT, sort: 8 }).select('id').single());
      const { data: ent, error: e1 } = await supabase.from('fin_entries').insert({
        kind: 'expense', entry_date: edit.acquired_on, category_id: cat?.id || null, amount: total, method: edit.method || null,
        party: edit.from_whom.trim() || null, details: `Asset bought: ${edit.name.trim()}${Number(edit.quantity) > 1 ? ` × ${edit.quantity}` : ''}`,
      }).select('id, entry_no').single();
      if (e1) { setBusy(false); return setErr(e1.message); }
      edit.entry_id = ent.id; voucher = ent.entry_no;
      vouchers.reload();
    }
    const row = { name: edit.name.trim(), category: edit.category || null, quantity: Number(edit.quantity) || 0, unit_value: Number(edit.unit_value) || 0, acquired_on: edit.acquired_on, source: edit.source, from_whom: edit.from_whom.trim() || null, entry_id: edit.source === 'bought' && edit.entry_id ? edit.entry_id : null, location: edit.location.trim() || null, condition: edit.condition, notes: edit.notes.trim() || null };
    const { error } = edit.id ? await supabase.from('fin_assets').update(row).eq('id', edit.id) : await supabase.from('fin_assets').insert(row);
    setBusy(false);
    if (error) return setErr(error.message);
    setMsg(`${row.name} ${edit.id ? 'saved' : 'added to the assets register'}.${voucher ? ` Payment ${voucher} (${money(round2(row.quantity * row.unit_value))}) recorded in the cash book.` : ''}`); setEdit(null); q.reload();
  }
  async function setStatus() {
    setErr(''); setBusy(true);
    const { error } = await supabase.from('fin_assets').update({ status: change.status, status_on: change.status === 'in_use' ? null : change.on, status_note: change.status === 'in_use' ? null : change.note || null }).eq('id', change.a.id);
    setBusy(false);
    if (error) return setErr(error.message);
    setMsg(`${change.a.name}: ${STATUS[change.status].toLowerCase()}.`); setChange(null); q.reload();
  }
  async function remove(a) {
    if (!window.confirm(`Delete ${a.asset_no} ${a.name} from the register? (Use "Disposed / lost" instead to keep the history.)`)) return;
    const { error } = await supabase.from('fin_assets').delete().eq('id', a.id);
    if (error) setErr(error.message); else { setEdit(null); q.reload(); }
  }

  const rows = () => list.map((a) => ({ 'Asset no.': a.asset_no, Item: a.name, Category: a.category || '', Qty: a.quantity, 'Value each': Number(a.unit_value), 'Total value': value(a), Received: formatDate(a.acquired_on), 'How received': SOURCE[a.source], 'From / bought from': a.from_whom || '', Voucher: a.entry_id ? vNo(a.entry_id) : '', Location: a.location || '', Condition: COND[a.condition], Status: STATUS[a.status] + (a.status !== 'in_use' && a.status_on ? ` ${formatDate(a.status_on)}` : ''), Notes: [a.notes, a.status_note].filter(Boolean).join(' · ') }));
  const title = `Assets register${show === 'in_use' ? ' — in use' : show === 'gone' ? ' — disposed / lost' : ''}`;
  const sub = `${list.length} items · total value ${money(round2(list.reduce((n, a) => n + value(a), 0)))} · as of ${formatDate(today())}`;

  return (
    <>
      <section className="card">
        <div className="row-between">
          <div><h2>Assets</h2><p className="small muted">Everything the class owns. <b>Contributions in kind</b> (e.g. prayer mats someone gave) are recorded <b>only here</b> — not as income or expenses, so the cash book stays correct.</p></div>
          <div className="actions">
            <button className="btn" onClick={() => { setErr(''); setEdit(blank()); }}>+ Add asset</button>
            <button className="btn ghost small" disabled={!list.length} onClick={() => downloadExcel(`assets-${today()}.xlsx`, [{ name: 'Assets', rows: rows() }], { title, subtitle: sub })}>Excel</button>
            <button className="btn ghost small" disabled={!list.length} onClick={() => downloadPdf(`assets-${today()}.pdf`, { title, subtitle: sub, orientation: 'landscape', tables: [{ heading: 'Items', columns: Object.keys(rows()[0]), rows: rows().map((r) => Object.values(r).map((v) => (typeof v === 'number' && !Number.isInteger(v) ? money(v, false) : v))), compact: true }], signatures: ['Checked by — Treasurer', 'Principal / Admin'] })}>PDF</button>
          </div>
        </div>
        <div className="fin-kpis">
          <div className="fin-kpi bal"><small>Items in use</small><b>{inUse.length}</b><i className="muted">{inUse.reduce((n, a) => n + Number(a.quantity || 0), 0)} pieces</i></div>
          <div className="fin-kpi inc"><small>Total value</small><b>{money(tot(() => true))}</b><i className="muted">items in use</i></div>
          <div className="fin-kpi due"><small>Contributions in kind</small><b>{money(tot((a) => a.source === 'contribution'))}</b><i className="muted">given by people</i></div>
          <div className="fin-kpi exp"><small>Bought by the class</small><b>{money(tot((a) => a.source === 'bought'))}</b><i className="muted">paid from class money</i></div>
        </div>
        <div className="filters">
          <select value={show} onChange={(e) => setShow(e.target.value)} aria-label="Show"><option value="in_use">In use</option><option value="gone">Disposed / lost / given away</option><option value="all">All</option></select>
          <select value={src} onChange={(e) => setSrc(e.target.value)} aria-label="How received"><option value="">Contributed and bought</option>{Object.entries(SOURCE).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
          <input type="search" placeholder="Search item, person, place…" value={find} onChange={(e) => setFind(e.target.value)} />
        </div>
        {all.some((a) => a.source === 'bought' && !a.entry_id && a.status === 'in_use') && <p className="notice-inline small">{all.filter((a) => a.source === 'bought' && !a.entry_id).length} bought item{all.filter((a) => a.source === 'bought' && !a.entry_id).length === 1 ? ' is' : 's are'} not in the cash book yet. Press <b>Edit</b> on {all.filter((a) => a.source === 'bought' && !a.entry_id).length === 1 ? 'it' : 'each'}, choose <b>Payment: Record the payment now</b> (or link the voucher if already recorded) and save.</p>}
        {msg && <p className="success">{msg}</p>}{err && !edit && !change && <p className="error">{err}</p>}
      </section>

      <section className="card">
        {q.loading ? <div className="spinner" /> : !list.length ? <p className="muted">{all.length ? 'Nothing for this choice.' : 'No assets yet. Press “+ Add asset” — for example the prayer mats someone gave.'}</p> : (
          <div className="table-wrap">
            <table className="table fin-table">
              <thead><tr><th>No.</th><th>Item</th><th className="num">Qty</th><th className="num">Value</th><th>Received</th><th>From</th><th>Where</th><th>Condition</th><th /></tr></thead>
              <tbody>
                {list.map((a) => (
                  <tr key={a.id} className={a.status !== 'in_use' ? 'cancelled' : ''}>
                    <td className="nowrap">{a.asset_no}</td>
                    <td><b>{a.name}</b><div className="small muted">{a.category}{a.status !== 'in_use' ? ` · ${STATUS[a.status]} ${a.status_on ? formatDate(a.status_on) : ''}` : ''}</div></td>
                    <td className="num">{a.quantity}</td>
                    <td className="num"><b>{money(value(a), false)}</b>{a.quantity > 1 && <div className="small muted">{money(a.unit_value, false)} each</div>}</td>
                    <td className="small nowrap">{formatDate(a.acquired_on)}<div><span className={`fpill ${a.source === 'contribution' ? 't1' : a.source === 'bought' ? (a.entry_id ? 't3' : 't5') : ''}`}>{a.source === 'contribution' ? 'Contribution' : a.source === 'bought' ? (a.entry_id ? `Bought · ${vNo(a.entry_id)}` : 'Bought · not in cash book') : 'Other'}</span></div></td>
                    <td className="small">{a.from_whom || '—'}</td>
                    <td className="small">{a.location || '—'}</td>
                    <td className="small">{COND[a.condition]}</td>
                    <td className="acts nowrap">
                      <button className="btn ghost small" onClick={() => { setErr(''); setEdit({ ...blank(), ...a, from_whom: a.from_whom || '', location: a.location || '', notes: a.notes || '', entry_id: a.entry_id || '', pay: a.entry_id ? 'link' : 'new' }); }}>Edit</button>{' '}
                      {a.status === 'in_use'
                        ? <button className="link small" onClick={() => { setErr(''); setChange({ a, status: 'disposed', on: today(), note: '' }); }}>disposed / lost</button>
                        : <button className="link small" onClick={() => { setErr(''); setChange({ a, status: 'in_use', on: today(), note: '' }); }}>back in use</button>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {edit && (
        <Modal title={edit.id ? `Edit ${edit.asset_no}` : 'Add asset'} onClose={() => setEdit(null)}>
          <form onSubmit={save} className="form-grid">
            <label className="span2">Item<input required autoFocus value={edit.name} placeholder="e.g. Prayer mats" onChange={(e) => setEdit({ ...edit, name: e.target.value })} /></label>
            <label>Category<select value={edit.category || ''} onChange={(e) => setEdit({ ...edit, category: e.target.value })}>{CATS.map((c) => <option key={c}>{c}</option>)}</select></label>
            <label>Quantity<input type="number" min="0" value={edit.quantity} onChange={(e) => setEdit({ ...edit, quantity: e.target.value })} /></label>
            <label>Value of each ({'SAR'})<input type="number" min="0" step="0.01" value={edit.unit_value} placeholder="e.g. 35" onChange={(e) => setEdit({ ...edit, unit_value: e.target.value })} /></label>
            <label>Total value<input readOnly value={money(round2((Number(edit.quantity) || 0) * (Number(edit.unit_value) || 0)))} /></label>
            <label>How received<select value={edit.source} onChange={(e) => setEdit({ ...edit, source: e.target.value })}>{Object.entries(SOURCE).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
            <label>Date received<input type="date" value={edit.acquired_on} max={today()} onChange={(e) => setEdit({ ...edit, acquired_on: e.target.value })} /></label>
            <label>{edit.source === 'bought' ? 'Bought from (shop)' : 'Given by'}<input value={edit.from_whom} placeholder={edit.source === 'bought' ? 'Shop name' : 'Name of the person'} onChange={(e) => setEdit({ ...edit, from_whom: e.target.value })} /></label>
            {edit.source === 'bought' && !edit.entry_id && (
              <label>Payment<select value={edit.pay} onChange={(e) => setEdit({ ...edit, pay: e.target.value })}>
                <option value="new">Record the payment now in the cash book</option>
                <option value="link">Already recorded — choose the voucher</option>
                <option value="none">Do not record a payment</option>
              </select></label>
            )}
            {edit.source === 'bought' && !edit.entry_id && edit.pay === 'new' && (
              <label>Paid by<select value={edit.method} onChange={(e) => setEdit({ ...edit, method: e.target.value })}>
                {(methods.data || []).filter((m) => m.active !== false).map((m) => <option key={m.id} value={m.name}>{m.name}</option>)}
                {!(methods.data || []).length && <option>Cash</option>}
              </select></label>
            )}
            {edit.source === 'bought' && (edit.entry_id || edit.pay === 'link') && (
              <label>Payment voucher<select value={edit.entry_id} onChange={(e) => setEdit({ ...edit, entry_id: e.target.value })}>
                <option value="">— not linked —</option>
                {(vouchers.data || []).map((v) => <option key={v.id} value={v.id}>{v.entry_no} · {formatDate(v.entry_date)} · {money(v.amount, false)} · {v.party || v.details || ''}</option>)}
              </select></label>
            )}
            <label>Kept where<input value={edit.location} placeholder="e.g. Hall cupboard" onChange={(e) => setEdit({ ...edit, location: e.target.value })} /></label>
            <label>Condition<select value={edit.condition} onChange={(e) => setEdit({ ...edit, condition: e.target.value })}>{Object.entries(COND).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
            <label className="span2">Notes<textarea rows={2} value={edit.notes} onChange={(e) => setEdit({ ...edit, notes: e.target.value })} /></label>
            {edit.source === 'contribution' && <p className="span2 small notice-inline">A contribution in kind is <b>not</b> entered in Income &amp; expenses — no money came in or went out. It is kept here with its value.</p>}
            {edit.source === 'bought' && !edit.entry_id && edit.pay === 'new' && <p className="span2 small notice-inline">A payment voucher of <b>{money(round2((Number(edit.quantity) || 0) * (Number(edit.unit_value) || 0)))}</b> will be recorded on {formatDate(edit.acquired_on)} under <b>{ASSET_CAT}</b> — it shows in the cash book as money out, and in the statement as an asset bought (not a running expense).</p>}
            {err && <p className="span2 error">{err}</p>}
            <div className="span2 actions">
              <button className="btn" disabled={busy}>{busy ? 'Saving…' : edit.id ? 'Save' : 'Add asset'}</button>
              <button type="button" className="btn ghost" onClick={() => setEdit(null)}>Cancel</button>
              {edit.id && admin && <button type="button" className="link small" style={{ marginLeft: 'auto' }} onClick={() => remove(edit)}>delete</button>}
            </div>
          </form>
        </Modal>
      )}

      {change && (
        <Modal title={`${change.a.asset_no} ${change.a.name}`} onClose={() => setChange(null)}>
          {change.status === 'in_use' ? <p>Put this item back in use?</p> : (
            <div className="form-grid">
              <label>What happened<select value={change.status} onChange={(e) => setChange({ ...change, status: e.target.value })}>{['disposed', 'lost', 'given_away'].map((k) => <option key={k} value={k}>{STATUS[k]}</option>)}</select></label>
              <label>Date<input type="date" value={change.on} max={today()} onChange={(e) => setChange({ ...change, on: e.target.value })} /></label>
              <label className="span2">Reason<input value={change.note} placeholder="e.g. worn out, given to another masjid" onChange={(e) => setChange({ ...change, note: e.target.value })} /></label>
            </div>
          )}
          {err && <p className="error">{err}</p>}
          <div className="actions">
            <button className="btn" disabled={busy} onClick={setStatus}>{change.status === 'in_use' ? 'Back in use' : 'Save'}</button>
            <button className="btn ghost" onClick={() => setChange(null)}>Cancel</button>
          </div>
        </Modal>
      )}
    </>
  );
}
