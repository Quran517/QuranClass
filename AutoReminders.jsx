// Messages → Auto reminders
// The site prepares every reminder by itself — receipts, absences, students who
// stopped coming, fees due — and the user only taps Send (WhatsApp opens with the
// message ready). Each reminder is sent once: msg_log remembers it (update-32.sql).
import { useEffect, useMemo, useState } from 'react';
import { supabase } from './supabase.js';
import { fetchAllRows, fetchMyClasses } from './data.js';
import { today, formatDate, classTag, whatsappLink, holidayOn } from './util.js';
import { getSettings, saveSettings, useSettings } from './settings.js';
import { money, round2, statement, receiptText } from './finance.js';

const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const daysAgo = (n) => { const d = new Date(); d.setDate(d.getDate() - n); return iso(d); };
const short = (d) => (d ? new Date(d + 'T00:00:00').toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' }) : '');
const phoneKey = (p) => String(p || '').replace(/\D/g, '').slice(-9);
const LOCAL = 'qc-msg-log';

export const DEFAULT_CFG = {
  receipt: true, receipt_auto: true, receipt_days: 7,
  absent: true,
  stopped: true, stopped_n: 3,
  fee: true, fee_days: 5,
  text_absent: 'Assalamu Alaikum {parent},\n\n{student} was absent from Quran class on {date}. Please make sure {student} attends the next class, insha\'Allah. If there was a reason, kindly let us know.\n\nJazakAllahu khairan,\n{school}',
  text_stopped: 'Assalamu Alaikum {parent},\n\n{student} has not attended Quran class for the last {days} classes (last came: {lastcame}). Is everything all right? Please let us know if there is a reason, or when {student} will be coming back.\n\nJazakAllahu khairan,\n{school}',
  text_fee: 'Assalamu Alaikum {parent},\n\nThis is a kind reminder that the Quran class fee of {amount} for {children} is due (since {since}). Please pay at your earliest convenience. If you have already paid, please ignore this message.\n\nJazakAllahu khairan,\n{school}',
};
export const reminderCfg = (st = getSettings()) => ({ ...DEFAULT_CFG, ...(st?.reminder_cfg || {}) });
const fill = (t, v) => String(t).replace(/\{(\w+)\}/g, (m, k) => (v[k] !== undefined ? v[k] : m));

// ---------- the sent / skipped log ----------
async function readLog() {
  const { data, error } = await supabase.from('msg_log').select('kind, ref, status, sent_at').gte('sent_at', daysAgo(120));
  if (!error) return { log: data || [], local: false };
  let local = [];
  try { local = JSON.parse(localStorage.getItem(LOCAL) || '[]'); } catch { /* ignore */ }
  return { log: local, local: true };
}
export async function logReminder(item, status = 'sent') {
  const row = { kind: item.kind, ref: item.ref, status, student_id: item.studentId || null, phone: item.phone || null };
  const { error } = await supabase.from('msg_log').upsert(row, { onConflict: 'kind,ref' });
  if (error) {
    try {
      const l = JSON.parse(localStorage.getItem(LOCAL) || '[]').filter((x) => !(x.kind === row.kind && x.ref === row.ref));
      l.push({ ...row, sent_at: new Date().toISOString() });
      localStorage.setItem(LOCAL, JSON.stringify(l.slice(-3000)));
    } catch { /* ignore */ }
  }
}

// ---------- build the reminders ----------
export async function loadReminders(profile) {
  const cfg = reminderCfg();
  const school = getSettings().school_name;
  const { data: cls } = await fetchMyClasses(profile, 'messages');
  const classes = cls || [];
  const ids = classes.map((c) => c.id);
  const [students, marks, logRes] = await Promise.all([
    ids.length ? fetchAllRows(() => supabase.from('students').select('id, full_name, student_code, class_id, guardian_name, guardian_phone, whatsapp').in('class_id', ids).eq('status', 'approved').order('full_name')) : [],
    ids.length ? fetchAllRows(() => supabase.from('attendance').select('student_id, class_id, att_date, status').in('class_id', ids).gte('att_date', daysAgo(120)).lte('att_date', today())) : [],
    readLog(),
  ]);
  const items = [];
  const phoneOf = (s) => s.whatsapp || s.guardian_phone || '';
  const klass = (id) => classes.find((c) => c.id === id);

  // attendance: absent on the last class day, and stopped coming
  if (cfg.absent || cfg.stopped) {
    const mark = new Map(marks.map((m) => [`${m.student_id}|${m.att_date}`, m.status]));
    const heldOf = {};
    for (const c of classes) heldOf[c.id] = [...new Set(marks.filter((m) => m.class_id === c.id).map((m) => m.att_date))].filter((d) => !holidayOn(d)).sort();
    for (const s of students) {
      const held = heldOf[s.class_id] || [];
      if (!held.length) continue;
      const seq = held.map((d) => ({ d, st: mark.get(`${s.id}|${d}`) || (d < today() ? 'absent' : 'none') }));
      const came = (x) => x.st === 'present' || x.st === 'late';
      let trail = 0; for (let i = seq.length - 1; i >= 0 && !came(seq[i]) && seq[i].st !== 'excused' && seq[i].st !== 'none'; i--) trail++;
      const lastCame = [...seq].reverse().find(came)?.d || '';
      const v = { parent: s.guardian_name || 'Parent', student: s.full_name, school, class: classTag(klass(s.class_id)) };
      if (cfg.stopped && trail >= Number(cfg.stopped_n) && seq.some(came)) {
        items.push({ kind: 'stopped', ref: `${s.id}|${lastCame}`, studentId: s.id, phone: phoneOf(s), name: s.full_name, sub: `${v.class}${phoneOf(s) ? ' · ' + phoneOf(s) : ''}`,
          why: `${trail} absences in a row · last came ${short(lastCame)}`, msg: fill(cfg.text_stopped, { ...v, days: trail, lastcame: formatDate(lastCame) }) });
        continue;
      }
      const last = seq[seq.length - 1];
      if (cfg.absent && last && last.st === 'absent' && last.d >= daysAgo(14)) {
        items.push({ kind: 'absent', ref: `${s.id}|${last.d}`, studentId: s.id, phone: phoneOf(s), name: s.full_name, sub: `${v.class}${phoneOf(s) ? ' · ' + phoneOf(s) : ''}`,
          why: `Absent ${short(last.d)}`, msg: fill(cfg.text_absent, { ...v, date: formatDate(last.d) }) });
      }
    }
  }

  // money: receipts and fees due (only for people who can see Finance)
  let finOk = false;
  const canMoney = profile.role === 'admin' || (profile.permissions || []).includes('finance');
  if (canMoney && (cfg.receipt || cfg.fee)) {
    try {
      const allStudents = await fetchAllRows(() => supabase.from('students').select('id, full_name, guardian_name, guardian_phone, whatsapp').eq('status', 'approved'));
      const [charges, pays, links] = await Promise.all([
        fetchAllRows(() => supabase.from('fee_charges').select('id, student_id, amount, discount, status, period_label, period_start, due_date')),
        fetchAllRows(() => supabase.from('fin_entries').select('id, entry_no, entry_date, amount, method, status, student_id, party').eq('kind', 'income').not('student_id', 'is', null)),
        supabase.from('parent_links').select('parent_id, student_id').then((r) => r.data || []),
      ]);
      finOk = true;
      const byId = Object.fromEntries(allStudents.map((s) => [s.id, s]));
      if (cfg.receipt) {
        const recent = pays.filter((p) => p.status === 'active' && p.entry_date >= daysAgo(Number(cfg.receipt_days) || 7));
        const groups = {};
        for (const p of recent) { const k = `${p.entry_date}|${p.party || ''}|${p.method || ''}|${phoneKey(phoneOf(byId[p.student_id] || {}))}`; (groups[k] = groups[k] || []).push(p); }
        for (const list of Object.values(groups)) {
          const s = byId[list[0].student_id] || {};
          const names = [...new Set(list.map((p) => byId[p.student_id]?.full_name).filter(Boolean))].join(', ');
          const bal = round2(list.map((p) => p.student_id).filter((v, i, a) => a.indexOf(v) === i).reduce((n, sid) => n + statement(charges.filter((c) => c.student_id === sid), pays.filter((x) => x.student_id === sid)).balance, 0));
          items.push({ kind: 'receipt', ref: list.map((p) => p.entry_no).sort().join(','), studentId: list[0].student_id, phone: phoneOf(s), name: list[0].party || s.guardian_name || s.full_name, sub: `${names}${phoneOf(s) ? ' · ' + phoneOf(s) : ''}`,
            why: `${list.map((p) => p.entry_no).join(', ')} · ${money(list.reduce((n, p) => n + Number(p.amount), 0))} · ${short(list[0].entry_date)}`,
            msg: receiptText({ entries: list, family: list[0].party || s.guardian_name, studentNames: names, balanceAfter: Math.max(0, bal) }) });
        }
      }
      if (cfg.fee) {
        const famOf = (s) => { const l = links.filter((x) => x.student_id === s.id).map((x) => x.parent_id).sort()[0]; return l ? 'p:' + l : phoneKey(phoneOf(s)) ? 't:' + phoneKey(phoneOf(s)) : 's:' + s.id; };
        const fams = {};
        for (const s of allStudents) {
          const st = statement(charges.filter((c) => c.student_id === s.id), pays.filter((p) => p.student_id === s.id));
          if (st.balance <= 0 || !st.open.length) continue;
          const since = st.open[0].due || st.open[0].date;
          const k = famOf(s);
          (fams[k] = fams[k] || { kids: [], bal: 0, since }).kids.push(s);
          fams[k].bal = round2(fams[k].bal + st.balance);
          if (since < fams[k].since) fams[k].since = since;
        }
        const month = today().slice(0, 7);
        for (const [k, f] of Object.entries(fams)) {
          const due = new Date(f.since + 'T00:00:00'); due.setDate(due.getDate() + (Number(cfg.fee_days) || 0));
          if (iso(due) > today()) continue;
          const s = f.kids[0];
          items.push({ kind: 'fee', ref: `${k}|${month}`, studentId: s.id, phone: phoneOf(s), name: s.guardian_name || s.full_name, sub: `${f.kids.length > 1 ? f.kids.length + ' children' : s.full_name}${phoneOf(s) ? ' · ' + phoneOf(s) : ''}`,
            why: `${money(f.bal)} due since ${short(f.since)}`, msg: fill(cfg.text_fee, { parent: s.guardian_name || 'Parent', children: f.kids.map((x) => x.full_name).join(', '), amount: money(f.bal), since: formatDate(f.since), school }) });
        }
      }
    } catch { finOk = false; }
  }

  const done = new Map(logRes.log.map((l) => [`${l.kind}|${l.ref}`, l]));
  for (const it of items) { const l = done.get(`${it.kind}|${it.ref}`); it.status = l?.status || 'new'; it.at = l?.sent_at || ''; }
  return { items, cfg, localLog: logRes.local, finOk };
}

const KINDS = [
  ['receipt', '🧾', 'Payment receipts', 't1'],
  ['absent', '📵', 'Absent from class', 't5'],
  ['stopped', '⛔', 'Stopped coming', 't6'],
  ['fee', '💰', 'Fee due', 't3'],
];
const KIND = Object.fromEntries(KINDS.map((k) => [k[0], k]));

export default function AutoReminders({ profile }) {
  useSettings();
  const [res, setRes] = useState(null);
  const [err, setErr] = useState('');
  const [only, setOnly] = useState('');
  const [showDone, setShowDone] = useState(false);
  const [preview, setPreview] = useState(null);
  const [edit, setEdit] = useState(false);
  const admin = profile.role === 'admin';

  async function load() {
    setErr('');
    try { setRes(await loadReminders(profile)); } catch (e) { setErr(e.message || String(e)); }
  }
  useEffect(() => { load(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const pending = useMemo(() => (res?.items || []).filter((i) => i.status === 'new'), [res]);
  const list = (res?.items || []).filter((i) => (!only || i.kind === only) && (showDone || i.status === 'new'));
  const mark = (it, status) => setRes((r) => ({ ...r, items: r.items.map((x) => (x === it ? { ...x, status, at: new Date().toISOString() } : x)) }));

  function send(it) {
    const link = whatsappLink(it.phone, it.msg);
    if (!link) return;
    window.open(link, '_blank', 'noopener');
    mark(it, 'sent');
    logReminder(it, 'sent');
  }
  function skip(it) { mark(it, 'skipped'); logReminder(it, 'skipped'); }
  const next = pending.find((i) => (!only || i.kind === only) && whatsappLink(i.phone, 'x'));

  if (err) return <section className="card"><p className="error">{err}</p></section>;
  if (!res) return <div className="spinner" />;
  const count = (k) => pending.filter((i) => i.kind === k).length;
  return (
    <>
      <section className={`rem-banner ${pending.length ? '' : 'calm'}`}>
        <span className="rem-bell">{pending.length ? '🔔' : '✅'}</span>
        <div>
          <b>{pending.length ? `${pending.length} reminder${pending.length === 1 ? ' is' : 's are'} ready to send` : 'All reminders are sent'}</b>
          <div className="small">Made automatically from attendance, fees and receipts. Each one is sent only once.</div>
        </div>
        {next && <button className="btn whatsapp" onClick={() => send(next)}>▶ Send next on WhatsApp</button>}
      </section>
      {res.localLog && <p className="notice-inline small">Run <b>update-32.sql</b> in Supabase so the site remembers sent reminders for everyone. Until then it only remembers them on this device.</p>}

      <section className="card">
        <div className="ap-tiles rem-tiles">
          {KINDS.filter(([k]) => res.cfg[k] && (res.finOk || (k !== 'receipt' && k !== 'fee'))).map(([k, ic, l, cls]) => (
            <button key={k} className={`ap-tile ${cls} ${only === k ? 'on' : ''}`} onClick={() => setOnly(only === k ? '' : k)}>
              <small>{ic} {l}</small><b>{count(k)}</b>
              <i>{k === 'receipt' ? `paid in the last ${res.cfg.receipt_days} days, not sent` : k === 'absent' ? 'absent on the last class day' : k === 'stopped' ? `absent ${res.cfg.stopped_n}+ classes in a row` : `unpaid ${res.cfg.fee_days} days after the due date · once a month`}</i>
            </button>
          ))}
        </div>
      </section>

      <div className="rem-grid">
        <section className="card">
          <div className="row-between">
            <h3>{only ? KIND[only][2] : 'All reminders'}</h3>
            <div className="actions">
              <label className="check-inline small"><input type="checkbox" checked={showDone} onChange={(e) => setShowDone(e.target.checked)} /> Show sent &amp; skipped</label>
              <button className="btn ghost small" onClick={load}>↻ Refresh</button>
            </div>
          </div>
          {!list.length ? <p className="muted">Nothing to send here. 👍</p> : (
            <div className="table-wrap">
              <table className="table">
                <thead><tr><th>Type</th><th>Parent / student</th><th>Why</th><th /></tr></thead>
                <tbody>
                  {list.map((it) => (
                    <tr key={it.kind + it.ref} className={preview === it ? 'rem-sel' : ''} onClick={() => setPreview(it)}>
                      <td><span className={`fpill ${KIND[it.kind][3]}`}>{KIND[it.kind][2].split(' ')[0] === 'Payment' ? 'Receipt' : KIND[it.kind][2].split(' ')[0]}</span></td>
                      <td><b>{it.name}</b><div className="small muted">{it.sub}</div></td>
                      <td className="small">{it.why}</td>
                      <td className="nowrap" onClick={(e) => e.stopPropagation()}>
                        {it.status === 'new' ? (
                          <>
                            {whatsappLink(it.phone, 'x') ? <button className="btn whatsapp small" onClick={() => send(it)}>Send</button> : <span className="small muted">no phone</span>}{' '}
                            <button className="btn ghost small" onClick={() => skip(it)}>Skip</button>
                          </>
                        ) : <span className={it.status === 'sent' ? 'up small' : 'muted small'}>{it.status === 'sent' ? '✓ Sent' : 'Skipped'} {it.at ? new Date(it.at).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : ''}</span>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <p className="small muted">Tap a row to see the message. <b>Send</b> opens WhatsApp with the message ready — press send in WhatsApp, then come back for the next one.</p>
        </section>

        <div>
          <section className="card">
            <h3>Message preview</h3>
            {(preview || list[0]) ? <div className="rem-msg">{(preview || list[0]).msg}</div> : <p className="muted small">Choose a reminder.</p>}
          </section>
          {admin && <ReminderSettings cfg={res.cfg} open={edit} setOpen={setEdit} onSaved={load} />}
        </div>
      </div>
    </>
  );
}

function ReminderSettings({ cfg, open, setOpen, onSaved }) {
  const [c, setC] = useState(cfg);
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');
  const set = (k, v) => setC({ ...c, [k]: v });
  async function save() {
    setErr(''); setMsg('');
    try { await saveSettings({ reminder_cfg: c }); setMsg('Saved.'); onSaved(); }
    catch (e) { setErr(/reminder_cfg/.test(e.message || '') ? 'Run update-32.sql in Supabase → SQL Editor first, then save again.' : e.message || String(e)); }
  }
  const N = ({ k, w = 60 }) => <input type="number" min="1" max="60" value={c[k]} style={{ width: w }} onChange={(e) => set(k, e.target.value)} />;
  return (
    <section className="card rem-set">
      <div className="row-between"><h3>Settings</h3><button className="btn ghost small" onClick={() => setOpen(!open)}>{open ? 'Close' : 'Change'}</button></div>
      {!open ? (
        <ul className="small rem-list">
          <li>{cfg.receipt ? '☑' : '☐'} Receipts{cfg.receipt_auto ? ' — WhatsApp opens straight after saving a payment' : ''}</li>
          <li>{cfg.absent ? '☑' : '☐'} Absent — after each class day</li>
          <li>{cfg.stopped ? '☑' : '☐'} Stopped coming — after {cfg.stopped_n} absences in a row</li>
          <li>{cfg.fee ? '☑' : '☐'} Fee due — {cfg.fee_days} days after the due date, then once a month</li>
        </ul>
      ) : (
        <>
          <label className="check-inline"><input type="checkbox" checked={c.receipt} onChange={(e) => set('receipt', e.target.checked)} /> Receipts (payments of the last <N k="receipt_days" /> days)</label>
          <label className="check-inline"><input type="checkbox" checked={c.receipt_auto} onChange={(e) => set('receipt_auto', e.target.checked)} /> Open WhatsApp straight after saving a payment</label>
          <label className="check-inline"><input type="checkbox" checked={c.absent} onChange={(e) => set('absent', e.target.checked)} /> Absent on the last class day</label>
          <label className="check-inline"><input type="checkbox" checked={c.stopped} onChange={(e) => set('stopped', e.target.checked)} /> Stopped coming — after <N k="stopped_n" /> absences in a row</label>
          <label className="check-inline"><input type="checkbox" checked={c.fee} onChange={(e) => set('fee', e.target.checked)} /> Fee due — <N k="fee_days" /> days after the due date (then once a month)</label>
          {[['text_absent', 'Absent message'], ['text_stopped', 'Stopped coming message'], ['text_fee', 'Fee due message']].map(([k, l]) => (
            <label key={k}>{l}<textarea rows={5} value={c[k]} onChange={(e) => set(k, e.target.value)} /></label>
          ))}
          <p className="small muted">You can use: {'{parent} {student} {date} {class} {days} {lastcame} {amount} {children} {since} {school}'}. The receipt message is the same as the receipt.</p>
          <div className="actions">
            <button className="btn" onClick={save}>Save settings</button>
            <button className="btn ghost" onClick={() => setC({ ...DEFAULT_CFG })}>Default texts</button>
          </div>
          {msg && <p className="success">{msg}</p>}{err && <p className="error">{err}</p>}
        </>
      )}
    </section>
  );
}
