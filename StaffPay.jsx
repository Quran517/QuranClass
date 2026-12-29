import { needsSql } from './finance.js';
import { useState } from 'react';
import { supabase } from './supabase.js';
import { useQuery } from './data.js';
import { formatDate, today, whatsappLink, isClassDay, holidayOn, holidayDeducts } from './util.js';
import { downloadExcel, downloadPdf } from './exports.js';
import { getSettings, saveSettings, useSettings } from './settings.js';
import Modal from './Modal.jsx';
import { roleLabel } from './perms.js';
import { changeEntryDate } from './Finance.jsx';
import { money, cur, round2, monthStart, monthLabel, addMonths, monthEnd, fetchMethods, isMissing, NEEDS_SQL } from './finance.js';

// class days in a month (from Settings → class days); for the current month, only days up to today
export function classDaysIn(month) {
  const days = getSettings().class_days || [6];
  const d = new Date(month + 'T00:00:00'); const m = d.getMonth();
  const now = new Date(); const last = (d.getFullYear() === now.getFullYear() && m === now.getMonth()) ? now.getDate() : 31;
  let n = 0;
  for (; d.getMonth() === m && d.getDate() <= last; d.setDate(d.getDate() + 1)) if (isClassDay(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`, days)) n++;
  return n;
}

// class days actually held in a month: class days (Settings) up to today, leaving out
// holidays — days when nobody (no student and no staff) was marked at all
export async function classDaysHeld(month) {
  const all = []; const hols = []; const days = getSettings().class_days || [6];
  const d = new Date(month + 'T00:00:00'); const m = d.getMonth();
  for (; d.getMonth() === m; d.setDate(d.getDate() + 1)) {
    const iso = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    if (iso > today()) continue;
    if (isClassDay(iso, days)) all.push(iso); // holidays are left out here …
    else if (holidayOn(iso) && (days.length ? days : [6]).includes(d.getDay())) hols.push(iso); // … and counted here
  }
  if (!all.length) return { held: 0, list: [], holidays: hols.length };
  const [a, b] = await Promise.all([
    supabase.from('attendance').select('att_date').gte('att_date', all[0]).lte('att_date', all[all.length - 1]).limit(5000),
    supabase.from('staff_attendance').select('att_date').gte('att_date', all[0]).lte('att_date', all[all.length - 1]).limit(5000),
  ]);
  const marked = new Set([...(a.data || []), ...(b.data || [])].map((r) => r.att_date));
  const list = marked.size ? all.filter((x) => marked.has(x)) : all; // nothing readable → every class day counts
  return { held: list.length, list, holidays: hols.length };
}


export const payClasses = () => { const v = getSettings()?.reminder_cfg?.pay_classes; return v === undefined || v === null || v === '' ? 4 : Number(v); };

// work out one payslip from the pay settings and the staff attendance of the month
// admin, admin assistants and the accountant have no staff attendance — never deduct for them
const needsAttendance = (p) => !p || (p.role === 'teacher' && !['assistant', 'accountant'].includes(p.staff_title));

function calcSlip(x, month, came, excusedN, held, old, noAtt = false, holidays = 0) {
  const keepAllow = old?.allowances || [];
  const keepDed = (old?.deductions || []).filter((d) => !/^Missed \d+ of \d+ class/.test(d.label) && !/^Holiday/.test(d.label));
  if (x.pay_type === 'per_class') {
    const basic = round2(came * Number(x.amount));
    const slip = { pay_type: x.pay_type, classes: came, rate: x.amount, basic, allowances: keepAllow, deductions: keepDed };
    return { ...slip, net: slipNet(slip) };
  }
  const basic = round2(x.amount);
  const deductions = [...keepDed];
  // pay is for N classes a month (e.g. 4): each missed class takes off pay ÷ N.
  // With N = 0 the real number of class days held that month is used.
  const N = payClasses();
  const hol = holidayDeducts() ? holidays : 0;
  const expected = N ? Math.min(N, held) : held;
  const per = N ? basic / N : held + hol ? basic / (held + hol) : 0;
  if (x.absence_deduct && !noAtt) {
    // holidays: no class, so no pay for those classes (only up to the N classes a month)
    const holClasses = N ? Math.min(hol, Math.max(0, N - held)) : hol;
    if (holClasses > 0) deductions.unshift({ label: `Holiday — no class (${holClasses} class${holClasses === 1 ? '' : 'es'})`, amount: Math.min(basic, round2(per * holClasses)) });
    const missed = expected > 0 ? Math.max(0, expected - came - excusedN) : 0;
    if (missed > 0) deductions.unshift({ label: `Missed ${missed} of ${expected} classes`, amount: Math.min(basic, round2(per * missed)) });
    // never more than the basic pay in total
    const over = round2(deductions.filter((d) => /^Missed|^Holiday/.test(d.label)).reduce((n, d) => n + d.amount, 0) - basic);
    if (over > 0) { const h = deductions.find((d) => /^Holiday/.test(d.label)); if (h) h.amount = Math.max(0, round2(h.amount - over)); }
  }
  const slip = { pay_type: x.pay_type, classes: came, rate: round2(per), basic, allowances: keepAllow, deductions };
  return { ...slip, net: slipNet(slip) };
}

// salary not taken: the staff member gives it back as a contribution to the class.
// Recorded as paid (Teacher payments voucher) + a Contributions receipt of the same amount —
// the two cancel out, so cash and bank do not change.
export const GIVEN_BACK = 'Not taken (contribution)';
export const givenBack = (s) => s?.status === 'paid' && (s.method === GIVEN_BACK || /given back as contribution/i.test(s.note || ''));
async function giveBack(slip, who, date, note) {
  let { data: m } = await supabase.from('fin_methods').select('id').eq('name', GIVEN_BACK).maybeSingle();
  if (!m) await supabase.from('fin_methods').insert({ name: GIVEN_BACK, sort: 90 });
  const { data: pv, error } = await supabase.rpc('fin_pay_slip', { p_slip: slip.id, p_date: date, p_method: GIVEN_BACK });
  if (error) throw error;
  let { data: cat } = await supabase.from('fin_categories').select('id').eq('kind', 'income').eq('name', 'Contributions').maybeSingle();
  if (!cat) ({ data: cat } = await supabase.from('fin_categories').insert({ kind: 'income', name: 'Contributions', sort: 3 }).select('id').single());
  const { data: rc, error: e2 } = await supabase.from('fin_entries').insert({
    kind: 'income', entry_date: date, category_id: cat?.id || null, amount: Number(slip.net), method: GIVEN_BACK, party: who || null,
    details: `Salary not taken — ${slip.slip_no || ''} ${monthLabel(slip.month)} — given as contribution${note ? ' · ' + note : ''}`,
  }).select('entry_no').single();
  if (e2) throw new Error(`The salary was recorded (${pv}), but the contribution receipt failed: ${e2.message}`);
  await supabase.from('payslips').update({ note: `Given back as contribution${note ? ' — ' + note : ''}` }).eq('id', slip.id);
  return `${pv} + ${rc.entry_no}`;
}

const TYPE = { monthly: 'Fixed monthly', per_class: 'Per class taught', volunteer: 'Volunteer (no pay)' };
const sumList = (l) => round2((l || []).reduce((n, x) => n + Number(x.amount || 0), 0));
export const slipNet = (s) => round2(Number(s.basic || 0) + sumList(s.allowances) - sumList(s.deductions));
const staffName = (p) => (p ? p.full_name || p.email : '');

// 1250.5 → "one thousand two hundred fifty and 50/100"
function inWords(n) {
  const ones = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'];
  const tens = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];
  const w = (x) => (x < 20 ? ones[x] : x < 100 ? tens[Math.floor(x / 10)] + (x % 10 ? '-' + ones[x % 10] : '') : x < 1000 ? ones[Math.floor(x / 100)] + ' hundred' + (x % 100 ? ' ' + w(x % 100) : '') : x < 1e6 ? w(Math.floor(x / 1000)) + ' thousand' + (x % 1000 ? ' ' + w(x % 1000) : '') : String(x));
  const whole = Math.floor(Math.abs(n)); const cents = Math.round((Math.abs(n) - whole) * 100);
  return w(whole) + (cents ? ` and ${cents}/100` : '');
}

export async function payslipPdf(s, person) {
  const st = getSettings();
  const rows = [
    ['Basic pay', s.pay_type === 'per_class' ? `${s.classes} classes × ${money(s.rate, false)}` : TYPE[s.pay_type] || '', money(s.basic, false)],
    ...(s.allowances || []).map((a) => ['Allowance', a.label, money(a.amount, false)]),
    ...(s.deductions || []).map((d) => ['Deduction', d.label, '-' + money(d.amount, false)]),
  ];
  await downloadPdf(`payslip-${s.slip_no}-${(person?.full_name || 'staff').replace(/[^\w]+/g, '-').toLowerCase()}.pdf`, {
    title: `Payslip ${s.slip_no} — ${monthLabel(s.month)}`,
    subtitle: `${st.school_name}`,
    orientation: 'portrait',
    tables: [
      { heading: 'Staff member', columns: ['Name', 'Staff ID', 'Phone', 'Pay type'], rows: [[staffName(person), person?.staff_code || '', person?.phone || '', TYPE[s.pay_type] || s.pay_type]], compact: true },
      { heading: 'Pay', columns: ['Item', 'Details', `Amount (${cur()})`], rows, compact: true },
      { heading: 'Net pay', columns: ['Basic pay', '+ Allowances', '- Deductions', 'NET PAY', 'Status', 'Paid on', 'Method'], rows: [[money(s.basic, false), money((s.allowances || []).reduce((n, a) => n + Number(a.amount || 0), 0), false), money((s.deductions || []).reduce((n, d) => n + Number(d.amount || 0), 0), false), money(s.net), givenBack(s) ? 'Given back as contribution' : s.status === 'paid' ? 'Paid' : s.status === 'draft' ? 'Not paid yet' : 'Cancelled', s.paid_on ? formatDate(s.paid_on) : '—', s.method || '—']], compact: true },
      { heading: givenBack(s) ? 'Salary given back by the staff member' : 'Received by the staff member', columns: ['Acknowledgement'], rows: [[givenBack(s)
        ? `I, ${staffName(person) || '________________'}, did not take my net pay of ${money(s.net)} (${cur()} ${inWords(Number(s.net))} only) for ${monthLabel(s.month)} and give it as a contribution to the class.`
        : `I, ${staffName(person) || '________________'}, received the net pay of ${money(s.net)} (${cur()} ${inWords(Number(s.net))} only) for ${monthLabel(s.month)} in full.`]], compact: true },
    ],
    signatures: ['Received by — staff signature & date', 'Paid by — Treasurer', 'Approved — Principal / Admin'],
  });
}

export default function StaffPay() {
  const [view, setView] = useState('slips');
  const [month, setMonth] = useState(monthStart());
  const staff = useQuery(() => supabase.from('profiles').select('*').in('role', ['teacher', 'admin']).order('full_name').then((r) => ({ ...r, data: (r.data || []).filter((p) => p.active !== false) })));
  const pay = useQuery(() => supabase.from('staff_pay').select('*'));
  const slips = useQuery(() => supabase.from('payslips').select('*').eq('month', month).order('created_at'), [month]);
  const methods = useQuery(fetchMethods);
  const err0 = staff.error || pay.error || slips.error;
  if (err0) return <section className="card"><h2>Staff payments</h2><p className="error">{isMissing(err0) ? needsSql(err0) : err0}</p></section>;
  return (
    <>
      <section className="card">
        <h2>Staff payments</h2>
        <p className="small muted">Teachers can be paid a fixed monthly amount, paid for each class taught (from Staff attendance), or be volunteers. Make the payslips, add allowances or deductions, then pay — the payment is added to Expenses.</p>
        <div className="seg-tabs">
          {[['slips', 'Payslips'], ['setup', 'Pay settings']].map(([k, l]) => <button key={k} className={view === k ? 'on' : ''} onClick={() => setView(k)}>{l}</button>)}
        </div>
      </section>
      {!staff.data || !pay.data ? <div className="spinner" /> : view === 'setup'
        ? <PaySetup staff={staff.data} pay={pay} />
        : <Slips month={month} setMonth={setMonth} staff={staff.data} pay={pay.data} slips={slips} methods={methods.data || []} />}
    </>
  );
}

function PaySetup({ staff, pay }) {
  useSettings();
  const [err, setErr] = useState('');
  const [saved, setSaved] = useState('');
  const [edits, setEdits] = useState({});
  const cur0 = (id) => ({ pay_type: 'monthly', amount: 0, note: '', ...(pay.data || []).find((x) => x.profile_id === id), ...edits[id] });
  async function save(id) {
    setErr(''); setSaved('');
    const v = cur0(id);
    const row = { profile_id: id, pay_type: v.pay_type, amount: round2(v.amount), note: v.note || null };
    if (v.absence_deduct !== undefined) row.absence_deduct = v.pay_type === 'monthly' && !!v.absence_deduct;
    let { error } = await supabase.from('staff_pay').upsert(row);
    if (error && /absence_deduct/.test(error.message)) { setErr('“Reduce for missed classes” needs update-29.sql in Supabase. Saved without it.'); delete row.absence_deduct; ({ error } = await supabase.from('staff_pay').upsert(row)); }
    if (error) setErr(error.message); else { setSaved('Saved.'); const n = { ...edits }; delete n[id]; setEdits(n); pay.reload(); }
  }
  return (
    <section className="card">
      <div className="row-between">
        <h3>Pay settings</h3>
        {(pay.data || []).some((x) => x.pay_type === 'monthly' && !x.absence_deduct) && <button className="btn small" onClick={async () => {
          setErr(''); setSaved('');
          const rows = (pay.data || []).filter((x) => x.pay_type === 'monthly' && !x.absence_deduct).map((x) => ({ profile_id: x.profile_id, pay_type: x.pay_type, amount: x.amount, note: x.note || null, absence_deduct: true }));
          const { error } = await supabase.from('staff_pay').upsert(rows);
          if (error) setErr(/absence_deduct/.test(error.message) ? '“Reduce for missed classes” needs update-29.sql in Supabase.' : error.message);
          else { setSaved(`Missed classes will now be deducted for ${rows.length} staff on fixed monthly pay. In Payslips press “↻ Recalculate from attendance” for payslips already prepared.`); pay.reload(); }
        }}>Reduce for missed classes — all fixed-pay staff</button>}
      </div>
      <div className="pay-rule">
        <b>Missed classes (fixed monthly pay):</b>
        <label>Each missed class takes off
          <select value={payClasses()} onChange={async (e) => {
            setErr(''); setSaved('');
            const v = Number(e.target.value);
            try { await saveSettings({ reminder_cfg: { ...(getSettings().reminder_cfg || {}), pay_classes: v } }); setSaved(v ? `Saved: each missed class = monthly pay ÷ ${v}. Press “↻ Recalculate from attendance” in Payslips for payslips already prepared.` : 'Saved: each missed class = monthly pay ÷ the class days held that month.'); }
            catch (x) { setErr(/reminder_cfg/.test(x.message || '') ? 'Run update-32.sql in Supabase first, then choose again.' : x.message || String(x)); }
          }}>
            {[4, 5, 8, 12].map((n) => <option key={n} value={n}>monthly pay ÷ {n} classes</option>)}
            <option value={0}>monthly pay ÷ class days held that month</option>
          </select>
        </label>
        <label className="check-inline"><input type="checkbox" checked={holidayDeducts()} onChange={async (e) => {
          setErr(''); setSaved('');
          const on = e.target.checked;
          try { await saveSettings({ reminder_cfg: { ...(getSettings().reminder_cfg || {}), pay_holiday_deduct: on } }); setSaved(on ? 'Saved: a holiday (no class) is deducted like a class not taught. Press “↻ Recalculate from attendance” in Payslips.' : 'Saved: holidays are paid — no deduction. Press “↻ Recalculate from attendance” in Payslips.'); }
          catch (x) { setErr(/reminder_cfg/.test(x.message || '') ? 'Run update-32.sql in Supabase first, then try again.' : x.message || String(x)); }
        }} /> Holidays reduce pay too (no class = no pay for that class)</label>
        <span className="small muted">{payClasses() ? `E.g. SAR 300 ÷ ${payClasses()} = ${money(300 / payClasses())} for each missed class. A month with more class days does not cost more: only up to ${payClasses()} classes are expected.` : 'E.g. 4 class days → 300 ÷ 4; 5 class days → 300 ÷ 5.'}</span>
      </div>
      {err && <p className="error">{err}</p>}{saved && <p className="success">{saved}</p>}
      <div className="table-wrap">
        <table className="table">
          <thead><tr><th>Staff</th><th>Pay type</th><th className="num">Amount ({cur()})</th><th>Note</th><th /></tr></thead>
          <tbody>
            {staff.map((p) => { const v = cur0(p.id); const dirty = !!edits[p.id]; return (
              <tr key={p.id}>
                <td><b>{staffName(p)}</b> <span className="small muted">{p.staff_code}</span></td>
                <td><select value={v.pay_type} onChange={(e) => setEdits({ ...edits, [p.id]: { ...edits[p.id], pay_type: e.target.value } })}>{Object.entries(TYPE).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></td>
                <td className="num">{v.pay_type === 'volunteer' ? <span className="muted">—</span> : <input type="number" min="0" step="0.01" style={{ width: 110 }} value={v.amount} onChange={(e) => setEdits({ ...edits, [p.id]: { ...edits[p.id], amount: e.target.value } })} />}<div className="small muted">{v.pay_type === 'per_class' ? 'for each class' : v.pay_type === 'monthly' ? 'each month' : ''}</div>
                  {v.pay_type === 'monthly' && <label className="inline small"><input type="checkbox" checked={!!v.absence_deduct} onChange={(e) => setEdits({ ...edits, [p.id]: { ...edits[p.id], absence_deduct: e.target.checked } })} /> Reduce for missed classes</label>}</td>
                <td><input value={v.note || ''} onChange={(e) => setEdits({ ...edits, [p.id]: { ...edits[p.id], note: e.target.value } })} placeholder="Bank / IBAN, notes" /></td>
                <td><button className="btn small" disabled={!dirty} onClick={() => save(p.id)}>Save</button></td>
              </tr>); })}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function Slips({ month, setMonth, staff, pay, slips, methods }) {
  const [err, setErr] = useState('');
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);
  const [edit, setEdit] = useState(null);
  const [paying, setPaying] = useState(null);
  const [redate, setRedate] = useState(null); // { s, d }
  const months = Array.from({ length: 15 }, (_, i) => addMonths(monthStart(), i - 12));
  const list = (slips.data || []).filter((s) => s.status !== 'cancelled');
  const person = (id) => staff.find((p) => p.id === id);
  // volunteers get no payslip: pay type "Volunteer", or a user type named "Volunteer…"
  const isVol = (x) => x.pay_type === 'volunteer' || /volunteer/i.test(roleLabel(person(x.profile_id) || {}));
  const payable = pay.filter((x) => !isVol(x) && staff.some((p) => p.id === x.profile_id));
  const volDrafts = list.filter((sl) => sl.status === 'draft' && (() => { const x = pay.find((p) => p.profile_id === sl.profile_id); return !x || isVol(x); })());
  const missing = payable.filter((x) => !list.some((s) => s.profile_id === x.profile_id));

  async function attendanceOf() {
    const { data: taught, error } = await supabase.rpc('fin_classes_taught', { p_month: month });
    if (error) throw error;
    const { held, list: heldDays, holidays } = await classDaysHeld(month);
    return { days: Object.fromEntries((taught || []).map((t) => [t.profile_id, t.days])), excused: Object.fromEntries((taught || []).map((t) => [t.profile_id, t.excused || 0])), held, heldDays, holidays: holidays || 0 };
  }
  async function prepare() {
    setErr(''); setMsg(''); setBusy(true);
    try {
      const at = await attendanceOf();
      const rows = missing.map((x) => ({ profile_id: x.profile_id, month, ...calcSlip(x, month, at.days[x.profile_id] || 0, at.excused[x.profile_id] || 0, at.held, null, !needsAttendance(person(x.profile_id)), at.holidays) }));
      const { error } = rows.length ? await supabase.from('payslips').insert(rows) : { error: null };
      if (error) throw error;
      setMsg(`${rows.length} payslip${rows.length === 1 ? '' : 's'} prepared for ${monthLabel(month)} — ${at.held} class day${at.held === 1 ? '' : 's'} held${at.holidays ? `, ${at.holidays} holiday${at.holidays === 1 ? '' : 's'}` : ''}.`); slips.reload();
    } catch (e) { setErr(isMissing(e) ? needsSql(e) : e.message || String(e)); }
    setBusy(false);
  }
  // unpaid payslips: count the staff attendance again (e.g. after marking absences or ticking "Reduce for missed classes")
  // every unpaid payslip of the month: the staff did not take the salary and gave it back
  // undo a payment: cancels its payment voucher (and the contribution receipt if the salary was given back);
  // the payslip goes back to "Not paid" so the amount can be edited and paid again
  async function undoPay(sl) {
    const reason = window.prompt(`Undo the payment of ${sl.slip_no} — ${staffName(person(sl.profile_id))} (${money(sl.net)})?\n\nThe payment voucher is cancelled (kept in the records) and the payslip goes back to "Not paid", so you can edit it and pay again.\n\nReason:`, 'Wrong amount — to be corrected');
    if (reason === null) return;
    if (!reason.trim()) return setErr('Please give a reason to undo the payment.');
    setErr(''); setMsg(''); setBusy(true);
    try {
      if (sl.entry_id) {
        const { error } = await supabase.rpc('fin_cancel', { p_entry: sl.entry_id, p_reason: `Payment undone: ${reason.trim()}` });
        if (error) throw error;
      }
      if (givenBack(sl)) {
        const { data: rcs } = await supabase.from('fin_entries').select('id').eq('kind', 'income').eq('status', 'active').eq('method', GIVEN_BACK).ilike('details', `%${sl.slip_no}%`);
        for (const r of rcs || []) {
          const { error } = await supabase.rpc('fin_cancel', { p_entry: r.id, p_reason: `Payment undone: ${reason.trim()}` });
          if (error) throw error;
        }
      }
      await supabase.from('payslips').update({ status: 'draft', entry_id: null, paid_on: null, method: null, note: null }).eq('id', sl.id);
      setMsg(`${sl.slip_no}: payment undone — now "Not paid". Press Edit to change the amount, then Pay again.`);
    } catch (e) { setErr(/closed/i.test(e.message || '') ? 'That month is closed in Finance. Ask the admin to reopen it (Income & expenses → Month closing), then undo again.' : e.message || String(e)); }
    setBusy(false); slips.reload();
  }
  async function giveBackAll() {
    const todo = list.filter((x) => x.status === 'draft' && Number(x.net) > 0);
    if (!todo.length) return;
    const names = todo.map((x) => `${staffName(person(x.profile_id))} — ${money(x.net)}`).join('\n');
    if (!window.confirm(`Record these ${todo.length} unpaid salaries for ${monthLabel(month)} as NOT TAKEN — given back as a contribution?\n\n${names}\n\nCash and bank do not change.`)) return;
    setErr(''); setMsg(''); setBusy(true);
    const date = monthEnd(month) < today() ? monthEnd(month) : today();
    let done = 0;
    try { for (const sl of todo) { await giveBack(sl, staffName(person(sl.profile_id)), date, ''); done++; } }
    catch (e) { setErr(e.message || String(e)); }
    setBusy(false);
    if (done) setMsg(`${done} salar${done === 1 ? 'y' : 'ies'} recorded as given back as a contribution (dated ${formatDate(date)}). Cash and bank are unchanged.`);
    slips.reload();
  }
  async function recalc() {
    setErr(''); setMsg(''); setBusy(true);
    try {
      const at = await attendanceOf();
      let changed = 0;
      // payslips of volunteers (or staff with no pay settings) are cancelled — volunteers are not paid
      for (const sl of volDrafts) {
        const { error } = await supabase.from('payslips').update({ status: 'cancelled', note: 'Volunteer — no pay' }).eq('id', sl.id);
        if (error) throw error;
        changed++;
      }
      for (const sl of list.filter((x) => x.status === 'draft' && !volDrafts.includes(x))) {
        const x = pay.find((p) => p.profile_id === sl.profile_id);
        if (!x) continue;
        const n = calcSlip(x, month, at.days[sl.profile_id] || 0, at.excused[sl.profile_id] || 0, at.held, sl, !needsAttendance(person(sl.profile_id)), at.holidays);
        if (Number(n.net) === Number(sl.net) && Number(n.classes) === Number(sl.classes) && JSON.stringify(n.deductions) === JSON.stringify(sl.deductions || [])) continue;
        const { error } = await supabase.from('payslips').update(n).eq('id', sl.id);
        if (error) throw error;
        changed++;
      }
      setMsg(`Checked with the staff attendance (${at.held} class day${at.held === 1 ? '' : 's'} held${at.holidays ? ` and ${at.holidays} holiday${at.holidays === 1 ? '' : 's'}` : ''} in ${monthLabel(month)}): ${changed} payslip${changed === 1 ? '' : 's'} updated.`); slips.reload();
    } catch (e) { setErr(isMissing(e) ? needsSql(e) : e.message || String(e)); }
    setBusy(false);
  }
  async function cancel(s) {
    if (!window.confirm(`Cancel payslip ${s.slip_no} for ${staffName(person(s.profile_id))}?`)) return;
    const { error } = await supabase.from('payslips').update({ status: 'cancelled' }).eq('id', s.id);
    if (error) setErr(error.message); else slips.reload();
  }
  const total = round2(list.reduce((n, s) => n + Number(s.net), 0));
  const paid = round2(list.filter((s) => s.status === 'paid').reduce((n, s) => n + Number(s.net), 0));
  const xrows = () => list.map((s) => ({ 'Payslip': s.slip_no, Staff: staffName(person(s.profile_id)), 'Staff ID': person(s.profile_id)?.staff_code || '', 'Pay type': TYPE[s.pay_type], Classes: s.pay_type === 'per_class' ? s.classes : '', Basic: Number(s.basic), Allowances: sumList(s.allowances), Deductions: sumList(s.deductions), 'Deduction details': (s.deductions || []).map((d) => d.label).join('; '), Net: Number(s.net), Status: givenBack(s) ? 'Given back as contribution' : s.status === 'paid' ? 'Paid' : 'Not paid', 'Paid on': s.paid_on ? formatDate(s.paid_on) : '', Method: s.method || '', 'Received — signature & date': '' }));
  // the payroll sheet: every staff member signs that they received their net pay
  const sheetPdf = () => {
    const rows = list.map((s, i) => [String(i + 1), s.slip_no, staffName(person(s.profile_id)), person(s.profile_id)?.staff_code || '', money(s.basic, false), money(sumList(s.allowances), false), money(sumList(s.deductions), false) + ((s.deductions || []).find((d) => /^Missed/.test(d.label)) ? `\n${(s.deductions || []).find((d) => /^Missed/.test(d.label)).label}` : ''), money(s.net, false), givenBack(s) ? `Given back as contribution ${s.paid_on ? formatDate(s.paid_on) : ''}` : s.status === 'paid' ? `Paid ${s.paid_on ? formatDate(s.paid_on) : ''}` : 'Not paid', '', '']);
    rows.push(['', '', 'TOTAL', '', money(list.reduce((n, s) => n + Number(s.basic), 0), false), money(list.reduce((n, s) => n + sumList(s.allowances), 0), false), money(list.reduce((n, s) => n + sumList(s.deductions), 0), false), money(total, false), '', '', '']);
    return downloadPdf(`staff-payments-${month.slice(0, 7)}.pdf`, {
      title: `Staff payments — ${monthLabel(month)}`, orientation: 'landscape',
      subtitle: `Total net pay ${money(total)}   ·   Paid ${money(paid)}   ·   To pay ${money(round2(total - paid))}`,
      tables: [{ heading: `Payroll sheet — ${list.length} staff (${cur()})`, columns: ['#', 'Payslip', 'Staff', 'Staff ID', 'Basic', '+ Allow.', '- Deduct.', 'NET PAY', 'Status', 'Received — signature', 'Date'], rows, rowHeight: 30, grid: true, widths: { 9: 130, 10: 60 } }],
      signatures: ['Prepared by — Treasurer', 'Checked by', 'Approved — Principal / Admin'],
    });
  };
  const wa = (s) => { const p = person(s.profile_id); return whatsappLink(p?.phone, `Assalamu Alaikum ${staffName(p)},\n\nYour payslip ${s.slip_no} for ${monthLabel(s.month)}: net pay ${money(s.net)}${s.status === 'paid' ? `, paid on ${formatDate(s.paid_on)} (${s.method || ''})` : ''}.\n\nJazakAllahu khairan,\n${getSettings().school_name}`); };

  return (
    <>
      <section className="card">
        <div className="filters">
          <select value={month} onChange={(e) => setMonth(e.target.value)} aria-label="Month">{months.map((m) => <option key={m} value={m}>{monthLabel(m)}</option>)}</select>
          <button className="btn" disabled={busy || !missing.length} onClick={prepare}>{busy ? 'Preparing…' : missing.length ? `Prepare ${missing.length} payslip${missing.length === 1 ? '' : 's'}` : 'All payslips prepared'}</button>
          {list.some((x) => x.status === 'draft') && <button className="btn ghost" disabled={busy} onClick={giveBackAll} title="Staff who did not take their salary">All not paid → given back as contribution</button>}
          <button className="btn ghost" disabled={busy || !list.some((x) => x.status === 'draft')} onClick={recalc} title="Count the staff attendance again for the unpaid payslips">↻ Recalculate from attendance</button>
          <button className="btn ghost small" disabled={!list.length} onClick={() => downloadExcel(`staff-payments-${month.slice(0, 7)}.xlsx`, [{ name: 'Payslips', rows: xrows() }], { title: `Staff payments — ${monthLabel(month)}`, subtitle: `Total ${money(total)} · Paid ${money(paid)}` })}>Excel</button>
          <button className="btn ghost small" disabled={!list.length} onClick={sheetPdf}>PDF — payroll sheet with signatures</button>
        </div>
        {!payable.length && <p className="notice-inline small">First set each teacher's pay in the <b>Pay settings</b> tab.</p>}
        {pay.some((x) => x.pay_type === 'monthly' && !x.absence_deduct && staff.some((p) => p.id === x.profile_id && needsAttendance(p))) && <p className="notice-inline small">Absences are <b>not deducted</b> for {pay.filter((x) => x.pay_type === 'monthly' && !x.absence_deduct && staff.some((p) => p.id === x.profile_id && needsAttendance(p))).length} staff on fixed monthly pay. To deduct them, tick <b>Reduce for missed classes</b> in <b>Pay settings</b>, then press <b>↻ Recalculate from attendance</b>.</p>}
        <p className="small muted">Absences come from <b>Staff Attendance</b>: present / late = attended, excused = not deducted, absent or not marked on a class day = missed. Holidays (days nobody was marked) are not counted.</p>
        <p className="small"><b>Total {money(total)}</b> · <b className="up">Paid {money(paid)}</b> · <b className="dn">To pay {money(round2(total - paid))}</b></p>
        {msg && <p className="success">{msg}</p>}{err && <p className="error">{err}</p>}
        {list.length > 0 && (
          <div className="table-wrap">
            <table className="table fin-table">
              <thead><tr><th>Payslip</th><th>Staff</th><th>Pay</th><th className="num">Basic</th><th className="num">+ Allowances</th><th className="num">− Deductions</th><th className="num">Net</th><th>Status</th><th /></tr></thead>
              <tbody>
                {list.map((s) => (
                  <tr key={s.id}>
                    <td className="nowrap">{s.slip_no}</td>
                    <td><b>{staffName(person(s.profile_id))}</b> <span className="small muted">{person(s.profile_id)?.staff_code}</span></td>
                    <td className="small">{TYPE[s.pay_type]}{s.pay_type === 'per_class' ? ` · ${s.classes} × ${money(s.rate, false)}` : ''}
                      {s.pay_type === 'monthly' && <div className={(s.deductions || []).some((d) => /^Missed/.test(d.label)) ? 'small dn' : 'small muted'}>{(s.deductions || []).find((d) => /^Missed/.test(d.label))?.label || (!needsAttendance(person(s.profile_id)) ? 'no staff attendance needed' : pay.find((p) => p.profile_id === s.profile_id)?.absence_deduct ? `attended all · ${s.classes} classes` : 'absences not deducted')}</div>}</td>
                    <td className="num">{money(s.basic, false)}</td><td className="num up">{money(sumList(s.allowances), false)}</td><td className="num dn">{money(sumList(s.deductions), false)}</td>
                    <td className="num"><b>{money(s.net, false)}</b></td>
                    <td>{givenBack(s) ? <span className="fpill t1" title={s.note || ''}>Given back as contribution {formatDate(s.paid_on)}</span> : s.status === 'paid' ? <span className="fpill ok">Paid {formatDate(s.paid_on)}</span> : <span className="fpill part">Not paid</span>}</td>
                    <td className="acts">
                      {s.status === 'draft' && <><button className="btn small" onClick={() => setPaying(s)}>Pay {money(s.net, false)}</button>{' '}<button className="btn ghost small" onClick={() => setEdit({ ...s })}>Edit</button>{' '}</>}
                      <button className="btn ghost small" onClick={() => payslipPdf(s, person(s.profile_id))}>⬇ Payslip</button>{' '}
                      {wa(s) && <a className="btn whatsapp small" target="_blank" rel="noreferrer" href={wa(s)}>WhatsApp</a>}{' '}
                      {s.status === 'draft' && <button className="link small" onClick={() => cancel(s)}>cancel</button>}
                      {s.status === 'paid' && <button className="link small" onClick={() => setRedate({ s, d: s.paid_on })}>📅 change date</button>}
                      {s.status === 'paid' && <button className="link small" onClick={() => undoPay(s)}>↩ undo payment</button>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {pay.filter(isVol).length > 0 && <p className="small muted">Volunteers (no payslip): {pay.filter(isVol).map((x) => staffName(person(x.profile_id))).filter(Boolean).join(', ')}</p>}
        {volDrafts.length > 0 && <p className="notice-inline small">{volDrafts.length} unpaid payslip{volDrafts.length === 1 ? ' belongs' : 's belong'} to a volunteer (or someone with no pay settings): {volDrafts.map((sl) => staffName(person(sl.profile_id))).join(', ')}. Press <b>↻ Recalculate from attendance</b> to remove {volDrafts.length === 1 ? 'it' : 'them'}.</p>}
      </section>
      {edit && <SlipEdit slip={edit} who={staffName(person(edit.profile_id))} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); slips.reload(); }} />}
      {redate && (
        <Modal title={`Change payment date — ${redate.s.slip_no}`} onClose={() => setRedate(null)}>
          <p className="small muted">Paid to {staffName(person(redate.s.profile_id))} · {money(redate.s.net)}. The payment voucher in Expenses gets the same date; the change is kept in the audit trail.</p>
          <div className="filters">
            <input type="date" value={redate.d || ''} max={today()} onChange={(e) => setRedate({ ...redate, d: e.target.value })} aria-label="Paid on" />
            <button className="btn" disabled={busy || !redate.d || redate.d === redate.s.paid_on} onClick={async () => {
              setErr(''); setBusy(true);
              try {
                if (redate.s.entry_id) await changeEntryDate(redate.s.entry_id, redate.d, redate.s.id);
                else { const { error } = await supabase.from('payslips').update({ paid_on: redate.d }).eq('id', redate.s.id); if (error) throw error; }
                setMsg(`${redate.s.slip_no}: payment date changed to ${formatDate(redate.d)}.`); setRedate(null); slips.reload();
              } catch (e) { setErr(e.message || String(e)); setRedate(null); }
              setBusy(false);
            }}>Save new date</button>
          </div>
        </Modal>
      )}
      {paying && <PaySlip slip={paying} who={staffName(person(paying.profile_id))} methods={methods} onClose={() => setPaying(null)} onSaved={(no, back) => { setPaying(null); setMsg(back ? `Recorded as given back as a contribution (${no}). Cash and bank are unchanged.` : `Paid — added to expenses as ${no}.`); slips.reload(); }} />}
    </>
  );
}

function SlipEdit({ slip, who, onClose, onSaved }) {
  const [s, setS] = useState({ ...slip, allowances: [...(slip.allowances || [])], deductions: [...(slip.deductions || [])] });
  const [err, setErr] = useState('');
  const line = (k, i, field, v) => { const l = [...s[k]]; l[i] = { ...l[i], [field]: v }; setS({ ...s, [k]: l }); };
  const basic = s.pay_type === 'per_class' ? round2(Number(s.classes || 0) * Number(s.rate || 0)) : Number(s.basic || 0);
  async function save(e) {
    e.preventDefault();
    const clean = (l) => l.filter((x) => x.label && Number(x.amount)).map((x) => ({ label: x.label, amount: round2(x.amount) }));
    const v = { classes: Number(s.classes) || 0, rate: Number(s.rate) || 0, basic: round2(basic), allowances: clean(s.allowances), deductions: clean(s.deductions), note: s.note || null };
    v.net = slipNet(v);
    const { error } = await supabase.from('payslips').update(v).eq('id', slip.id);
    if (error) setErr(error.message); else onSaved();
  }
  return (
    <Modal title={`Payslip ${slip.slip_no} — ${who}`} onClose={onClose}>
      <form className="form-grid" onSubmit={save}>
        {s.pay_type === 'per_class' ? (
          <>
            <label>Classes taught<input type="number" min="0" value={s.classes} onChange={(e) => setS({ ...s, classes: e.target.value })} /></label>
            <label>Amount per class ({cur()})<input type="number" min="0" step="0.01" value={s.rate} onChange={(e) => setS({ ...s, rate: e.target.value })} /></label>
          </>
        ) : <label className="span2">Basic pay ({cur()})<input type="number" min="0" step="0.01" value={s.basic} onChange={(e) => setS({ ...s, basic: e.target.value })} /></label>}
        {['allowances', 'deductions'].map((k) => (
          <div key={k} className="span2 field">
            <span className="field-label">{k === 'allowances' ? 'Allowances (added)' : 'Deductions (taken off)'}</span>
            {s[k].map((x, i) => (
              <div key={i} className="filters">
                <input placeholder={k === 'allowances' ? 'e.g. Transport, Eid bonus' : 'e.g. Advance, absence'} value={x.label} onChange={(e) => line(k, i, 'label', e.target.value)} />
                <input type="number" min="0" step="0.01" style={{ width: 120 }} value={x.amount} onChange={(e) => line(k, i, 'amount', e.target.value)} />
                <button type="button" className="link" onClick={() => setS({ ...s, [k]: s[k].filter((_, j) => j !== i) })}>remove</button>
              </div>
            ))}
            <button type="button" className="btn ghost small" onClick={() => setS({ ...s, [k]: [...s[k], { label: '', amount: '' }] })}>+ Add {k === 'allowances' ? 'allowance' : 'deduction'}</button>
          </div>
        ))}
        <label className="span2">Note<input value={s.note || ''} onChange={(e) => setS({ ...s, note: e.target.value })} /></label>
        <p className="span2"><b>Net pay: {money(slipNet({ basic, allowances: s.allowances, deductions: s.deductions }))}</b></p>
        {err && <p className="error span2">{err}</p>}
        <div className="span2 actions"><button className="btn">Save payslip</button><button type="button" className="btn ghost" onClick={onClose}>Cancel</button></div>
      </form>
    </Modal>
  );
}

function PaySlip({ slip, who, methods, onClose, onSaved }) {
  const [how, setHow] = useState('paid'); // paid | back
  const [note, setNote] = useState('');
  const [date, setDate] = useState(today());
  const [method, setMethod] = useState(methods.find((m) => m.name === 'Bank transfer' && m.active)?.name || methods.find((m) => m.active)?.name || 'Cash');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  async function go() {
    setErr(''); setBusy(true);
    if (how === 'back') {
      try { const nos = await giveBack(slip, who, date, note.trim()); setBusy(false); onSaved(nos, true); }
      catch (e) { setBusy(false); setErr(e.message || String(e)); }
      return;
    }
    const { data, error } = await supabase.rpc('fin_pay_slip', { p_slip: slip.id, p_date: date, p_method: method });
    setBusy(false); if (error) setErr(error.message); else onSaved(data);
  }
  return (
    <Modal title={`Pay ${who} — ${monthLabel(slip.month)}`} onClose={onClose}>
      <p>Net pay: <b>{money(slip.net)}</b> ({slip.slip_no})</p>
      <div className="pay-how">
        <label className={`pay-opt ${how === 'paid' ? 'on' : ''}`}><input type="radio" checked={how === 'paid'} onChange={() => setHow('paid')} /><span><b>Paid to the staff member</b><small>Cash / bank transfer — money goes out</small></span></label>
        <label className={`pay-opt ${how === 'back' ? 'on' : ''}`}><input type="radio" checked={how === 'back'} onChange={() => setHow('back')} /><span><b>Not taken — given back as a contribution</b><small>The salary stays in the class funds for other expenses. No money moves.</small></span></label>
      </div>
      <div className="form-grid">
        <label>{how === 'back' ? 'Date' : 'Paid on'}<input type="date" value={date} onChange={(e) => setDate(e.target.value)} /></label>
        {how === 'paid'
          ? <label>Method<select value={method} onChange={(e) => setMethod(e.target.value)}>{methods.filter((m) => m.active && m.name !== GIVEN_BACK).map((m) => <option key={m.id}>{m.name}</option>)}</select></label>
          : <label>Note (optional)<input value={note} placeholder="e.g. for class expenses" onChange={(e) => setNote(e.target.value)} /></label>}
      </div>
      <p className="small muted">{how === 'paid'
        ? 'This adds an expense "Teacher payments" with a payment voucher number. If it was a mistake, cancel that expense — the payslip goes back to "Not paid".'
        : 'This records the salary as paid (Teacher payments) and the same amount as a Contribution from this staff member. The two cancel out: cash and bank stay the same.'}</p>
      {err && <p className="error">{err}</p>}
      <div className="actions"><button className="btn" disabled={busy} onClick={go}>{busy ? 'Saving…' : how === 'back' ? `Given back as contribution — ${money(slip.net)}` : `Mark as paid — ${money(slip.net)}`}</button><button className="btn ghost" onClick={onClose}>Cancel</button></div>
    </Modal>
  );
}

// For a staff member's own Account page: their paid payslips.
export function MyPayslips({ profile }) {
  const q = useQuery(() => supabase.from('payslips').select('*').eq('profile_id', profile.id).eq('status', 'paid').order('month', { ascending: false }));
  if (q.loading || q.error || !(q.data || []).length) return null;
  return (
    <section className="card">
      <h2>My payslips</h2>
      <table className="table">
        <thead><tr><th>Month</th><th>Payslip</th><th className="num">Net pay</th><th>Paid on</th><th /></tr></thead>
        <tbody>{q.data.map((s) => <tr key={s.id}><td>{monthLabel(s.month)}</td><td>{s.slip_no}</td><td className="num"><b>{money(s.net)}</b></td><td>{formatDate(s.paid_on)} · {s.method}</td><td><button className="btn ghost small" onClick={() => payslipPdf(s, profile)}>⬇ PDF</button></td></tr>)}</tbody>
      </table>
    </section>
  );
}
