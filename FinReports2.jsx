// More finance reports: monthly summary, receipts & vouchers register, category ledger,
// fee collection by period, discounts & free places, outstanding payroll,
// cancelled entries and the audit trail.
import { useState } from 'react';
import { supabase } from './supabase.js';
import { useQuery, fetchAllRows } from './data.js';
import { formatDate, today, classTag } from './util.js';
import { downloadExcel, downloadPdf } from './exports.js';
import { useFeeData } from './Fees.jsx';
import { money, cur, round2, monthStart, monthLabel, monthEnd, finYear, yearLabels, isMissing, needsSql } from './finance.js';

const fmt = (rows) => rows.map((r) => Object.values(r).map((v) => (typeof v === 'number' ? money(v, false) : v ?? '')));
const Err = ({ e, sql }) => <section className="card"><p className="error">{sql && isMissing(e) ? <>This report needs a database update — run <b>{sql}</b> in Supabase → SQL Editor, then refresh. <span className="small muted">({String(e?.message || e)})</span></> : isMissing(e) ? needsSql(e) : String(e?.message || e)}</p></section>;
const wrap = (p) => p.then((d) => ({ data: d, error: null }), (e) => ({ data: null, error: e }));
const people = () => supabase.from('profiles').select('id, full_name, email, staff_code, role, active').then((r) => { if (r.error) throw r.error; return r.data; });
const nameOf = (list, id) => { const p = (list || []).find((x) => x.id === id); return p ? p.full_name || p.email : ''; };

function Head({ title, children }) {
  return <div className="row-between"><h3>{title}</h3><div className="actions">{children}</div></div>;
}
function Btns({ file, title, subtitle, sheets, pdfTables, landscape = true, signatures }) {
  return (
    <>
      <button className="btn ghost small" onClick={() => downloadExcel(`${file}.xlsx`, sheets, { title, subtitle })}>Excel</button>
      <button className="btn small" onClick={() => downloadPdf(`${file}.pdf`, { title, subtitle, orientation: landscape ? 'landscape' : 'portrait', tables: pdfTables, signatures })}>⬇ PDF</button>
    </>
  );
}
const table = (heading, rows) => ({ heading, columns: Object.keys(rows[0] || { '': '' }), rows: fmt(rows), compact: true });
function Grid({ rows, numeric = [], cls }) {
  if (!rows.length) return <p className="muted">Nothing to show for this choice.</p>;
  const keys = Object.keys(rows[0]);
  return (
    <div className="table-wrap"><table className="table fin-table">
      <thead><tr>{keys.map((k) => <th key={k} className={numeric.includes(k) ? 'num' : ''}>{k}</th>)}</tr></thead>
      <tbody>{rows.map((r, i) => <tr key={i} className={cls ? cls(r) : ''}>{keys.map((k) => <td key={k} className={numeric.includes(k) ? 'num' : ''}>{typeof r[k] === 'number' ? money(r[k], false) : r[k]}</td>)}</tr>)}</tbody>
    </table></div>
  );
}

// ---------- 1. Monthly summary ----------
export function MonthlySummary() {
  const [year, setYear] = useState(finYear().label);
  const fy = finYear(year);
  const q = useQuery(() => wrap(fetchAllRows(() => supabase.from('fin_entries').select('kind, amount, entry_date, fin_categories(name)').eq('status', 'active').gte('entry_date', fy.from).lte('entry_date', fy.to))), [year]);
  if (q.error) return <Err e={q.error} />;
  if (q.loading) return <div className="spinner" />;
  let cum = 0;
  const rows = fy.months.map((m) => {
    const inM = q.data.filter((e) => e.entry_date >= m && e.entry_date <= monthEnd(m));
    const inc = round2(inM.filter((e) => e.kind === 'income').reduce((n, e) => n + Number(e.amount), 0));
    const exp = round2(inM.filter((e) => e.kind === 'expense').reduce((n, e) => n + Number(e.amount), 0));
    cum = round2(cum + inc - exp);
    return { Month: monthLabel(m), Income: inc, Expenses: exp, 'Surplus / deficit': round2(inc - exp), 'Year to date': cum };
  });
  const ti = round2(rows.reduce((n, r) => n + r.Income, 0)), te = round2(rows.reduce((n, r) => n + r.Expenses, 0));
  const all = [...rows, { Month: 'TOTAL', Income: ti, Expenses: te, 'Surplus / deficit': round2(ti - te), 'Year to date': cum }];
  // category × month matrix for Excel
  const cats = [...new Set(q.data.map((e) => `${e.kind === 'income' ? 'Income' : 'Expense'}: ${e.fin_categories?.name || 'Other'}`))].sort();
  const matrix = cats.map((c) => {
    const row = { Category: c };
    let t = 0;
    for (const m of fy.months) {
      const v = round2(q.data.filter((e) => `${e.kind === 'income' ? 'Income' : 'Expense'}: ${e.fin_categories?.name || 'Other'}` === c && e.entry_date >= m && e.entry_date <= monthEnd(m)).reduce((n, e) => n + Number(e.amount), 0));
      row[monthLabel(m).replace(/^(\w{3})\w* /, '$1 ')] = v || '';
      t += v;
    }
    row.Total = round2(t);
    return row;
  });
  const max = Math.max(1, ...rows.map((r) => Math.max(r.Income, r.Expenses)));
  return (
    <section className="card">
      <Head title={`Monthly summary — year ${year}`}>
        <select value={year} onChange={(e) => setYear(e.target.value)} aria-label="Year">{yearLabels().map((y) => <option key={y} value={y}>Year {y}</option>)}</select>
        <Btns file={`monthly-summary-${year}`} title={`Monthly summary — ${year}`} subtitle={`Income ${money(ti)} · Expenses ${money(te)} · Result ${money(round2(ti - te))}`}
          sheets={[{ name: 'By month', rows: all }, { name: 'Category by month', rows: matrix }]} pdfTables={[table('Month by month', all)]} signatures={['Treasurer', 'Principal / Admin']} />
      </Head>
      <div className="month-bars">
        {rows.map((r) => (
          <div key={r.Month} className="mb-col" title={`${r.Month}: in ${money(r.Income)}, out ${money(r.Expenses)}`}>
            <div className="mb-pair"><span className="mb-in" style={{ height: `${(r.Income / max) * 100}%` }} /><span className="mb-out" style={{ height: `${(r.Expenses / max) * 100}%` }} /></div>
            <small>{r.Month.slice(0, 3)}</small>
          </div>
        ))}
      </div>
      <p className="small muted"><span className="dot-in" /> Income <span className="dot-out" /> Expenses</p>
      <Grid rows={all} numeric={['Income', 'Expenses', 'Surplus / deficit', 'Year to date']} cls={(r) => (r.Month === 'TOTAL' ? 'total-row' : '')} />
    </section>
  );
}

// ---------- 2. Receipts & vouchers register ----------
export function Register({ from, to, period }) {
  const [kind, setKind] = useState('income');
  const [showCancelled, setShowCancelled] = useState(false);
  const q = useQuery(() => wrap(Promise.all([
    fetchAllRows(() => supabase.from('fin_entries').select('*, fin_categories(name), students(full_name, student_code)').gte('entry_date', from).lte('entry_date', to).order('entry_date').order('entry_no')),
    people(),
  ])), [from, to]);
  if (q.error) return <Err e={q.error} />;
  if (q.loading) return <div className="spinner" />;
  const [ents, ppl] = q.data;
  const list = ents.filter((e) => (kind === 'all' || e.kind === kind) && (showCancelled || e.status === 'active'));
  const rows = list.map((e) => ({ Date: formatDate(e.entry_date), 'No.': e.entry_no, Type: e.kind === 'income' ? 'Receipt' : 'Voucher', Category: e.fin_categories?.name || '', 'Received from / paid to': e.party || (e.students ? `${e.students.full_name} (${e.students.student_code})` : ''), Details: e.details || '', Method: e.method || '', Reference: e.reference || '', 'Entered by': nameOf(ppl, e.created_by), Status: e.status === 'cancelled' ? `CANCELLED — ${e.cancel_reason || ''}` : '', Amount: Number(e.amount) }));
  const active = list.filter((e) => e.status === 'active');
  const sumBy = (key) => { const m = {}; for (const e of active) { const k = key(e) || '—'; m[k] = round2((m[k] || 0) + (e.kind === 'income' ? 1 : -1) * Number(e.amount)); } return Object.entries(m).map(([k, v]) => ({ k, v })).sort((a, b) => Math.abs(b.v) - Math.abs(a.v)); };
  const byMethod = sumBy((e) => e.method || 'Cash');
  const byUser = sumBy((e) => nameOf(ppl, e.created_by));
  const total = round2(active.reduce((n, e) => n + Number(e.amount), 0));
  const label = kind === 'income' ? 'Receipts register (money in)' : kind === 'expense' ? 'Payment vouchers register (money out)' : 'Receipts & vouchers register';
  const methodRows = byMethod.map(({ k, v }) => ({ Method: k, Amount: v }));
  const userRows = byUser.map(({ k, v }) => ({ 'Entered by': k, Amount: v }));
  return (
    <section className="card">
      <Head title={`${label} — ${period}`}>
        <select value={kind} onChange={(e) => setKind(e.target.value)} aria-label="Type"><option value="income">Receipts (in)</option><option value="expense">Vouchers (out)</option><option value="all">Both</option></select>
        <label className="inline small"><input type="checkbox" checked={showCancelled} onChange={(e) => setShowCancelled(e.target.checked)} /> Show cancelled</label>
        <Btns file={`register-${kind}-${from}-to-${to}`} title={label} subtitle={`${period} · ${active.length} entries · ${money(total)}`}
          sheets={[{ name: 'Register', rows }, { name: 'By method', rows: methodRows }, { name: 'By person', rows: userRows }]}
          pdfTables={[table(`${list.length} entries`, rows), table('Totals by payment method', methodRows), table('Totals by person who entered them', userRows)]} signatures={['Prepared by', 'Checked by']} />
      </Head>
      <div className="fin-kpis">
        <div className="fin-kpi bal"><small>Total ({active.length} entries)</small><b>{money(total)}</b><i className="muted">{list.length - active.length} cancelled</i></div>
        {byMethod.slice(0, 3).map(({ k, v }) => <div key={k} className="fin-kpi inc"><small>{k}</small><b>{money(Math.abs(v))}</b><i className="muted">payment method</i></div>)}
      </div>
      <p className="small muted">For the cash hand-over: {byUser.map(({ k, v }) => `${k} ${money(Math.abs(v))}`).join(' · ') || '—'}</p>
      <Grid rows={rows} numeric={['Amount']} cls={(r) => (r.Status ? 'cancelled' : '')} />
    </section>
  );
}

// ---------- 3. Category ledger ----------
export function Ledger({ from, to, period }) {
  const q = useQuery(() => wrap(fetchAllRows(() => supabase.from('fin_entries').select('*, fin_categories(name, kind)').eq('status', 'active').gte('entry_date', from).lte('entry_date', to).order('entry_date').order('entry_no'))), [from, to]);
  const [only, setOnly] = useState('');
  if (q.error) return <Err e={q.error} />;
  if (q.loading) return <div className="spinner" />;
  const groups = {};
  for (const e of q.data) { const k = `${e.kind === 'income' ? 'Income' : 'Expense'} · ${e.fin_categories?.name || 'Other'}`; (groups[k] = groups[k] || []).push(e); }
  const keys = Object.keys(groups).sort();
  const shown = only ? keys.filter((k) => k === only) : keys;
  const rowsOf = (k) => { let run = 0; return groups[k].map((e) => { run = round2(run + Number(e.amount)); return { Date: formatDate(e.entry_date), 'No.': e.entry_no, 'From / to': e.party || '', Details: e.details || '', Method: e.method || '', Amount: Number(e.amount), 'Running total': run }; }); };
  const totalOf = (k) => round2(groups[k].reduce((n, e) => n + Number(e.amount), 0));
  const summary = keys.map((k) => ({ Category: k, Entries: String(groups[k].length), Total: totalOf(k) }));
  return (
    <section className="card">
      <Head title={`Category ledger — ${period}`}>
        <select value={only} onChange={(e) => setOnly(e.target.value)} aria-label="Category"><option value="">All categories</option>{keys.map((k) => <option key={k} value={k}>{k}</option>)}</select>
        <Btns file={`category-ledger-${from}-to-${to}`} title="Category ledger" subtitle={period}
          sheets={[{ name: 'Summary', rows: summary }, ...shown.map((k) => ({ name: k.replace(/[^\w ]/g, '').slice(0, 30), rows: rowsOf(k) }))]}
          pdfTables={[table('Summary', summary), ...shown.map((k) => table(`${k} — ${money(totalOf(k))}`, rowsOf(k)))]} />
      </Head>
      {!keys.length && <p className="muted">No entries in this period.</p>}
      {shown.map((k) => (
        <details key={k} className="ledger-block" open={!!only || keys.length <= 4}>
          <summary><b>{k}</b> <span className="muted small">{groups[k].length} entries</span> <b className={k.startsWith('Income') ? 'up' : 'dn'}>{money(totalOf(k))}</b></summary>
          <Grid rows={rowsOf(k)} numeric={['Amount', 'Running total']} />
        </details>
      ))}
    </section>
  );
}

// ---------- 4. Fee collection by period ----------
export function FeeCollection() {
  const data = useFeeData();
  const [by, setBy] = useState('period');
  if (data.error) return <Err e={data.error} />;
  if (data.loading) return <div className="spinner" />;
  const rowsAll = data.data.rows;
  const lines = [];
  for (const r of rowsAll) {
    const owe = Object.fromEntries(r.st.open.map((o) => [o.id, o.owe]));
    for (const l of r.st.lines.filter((x) => x.kind === 'charge')) {
      const c = data.data.charges.find((x) => x.id === l.id);
      lines.push({ key: by === 'period' ? l.ref : r.klass ? classTag(r.klass) : 'No class', start: c?.period_start || '', student: r.id, charged: round2(Number(c?.amount || 0)), discount: round2(Number(c?.discount || 0)), net: l.debit, collected: round2(l.debit - (owe[l.id] || 0)), owed: owe[l.id] || 0 });
    }
  }
  const keys = [...new Set(lines.map((l) => l.key))].sort((a, b) => (by === 'period' ? (lines.find((l) => l.key === a).start < lines.find((l) => l.key === b).start ? -1 : 1) : a.localeCompare(b)));
  const rows = keys.map((k) => {
    const L = lines.filter((l) => l.key === k);
    const net = round2(L.reduce((n, l) => n + l.net, 0)), col = round2(L.reduce((n, l) => n + l.collected, 0));
    return { [by === 'period' ? 'Fee period' : 'Class']: k, Students: String(new Set(L.map((l) => l.student)).size), 'Fees before discount': round2(L.reduce((n, l) => n + l.charged, 0)), Discounts: round2(L.reduce((n, l) => n + l.discount, 0)), 'To collect': net, Collected: col, Outstanding: round2(net - col), 'Collected %': net ? `${Math.round((col / net) * 100)}%` : '—' };
  });
  const T = (k) => round2(rows.reduce((n, r) => n + r[k], 0));
  const tot = { [by === 'period' ? 'Fee period' : 'Class']: 'TOTAL', Students: String(rowsAll.filter((r) => r.st.charged > 0).length), 'Fees before discount': T('Fees before discount'), Discounts: T('Discounts'), 'To collect': T('To collect'), Collected: T('Collected'), Outstanding: T('Outstanding'), 'Collected %': T('To collect') ? `${Math.round((T('Collected') / T('To collect')) * 100)}%` : '—' };
  const all = rows.length ? [...rows, tot] : [];
  const credit = round2(rowsAll.reduce((n, r) => n + (r.st.credit || 0), 0));
  return (
    <section className="card">
      <Head title={`Fee collection by ${by === 'period' ? 'month / period' : 'class'}`}>
        <select value={by} onChange={(e) => setBy(e.target.value)} aria-label="Group by"><option value="period">By month / period</option><option value="class">By class</option></select>
        <Btns file={`fee-collection-${by}-${today()}`} title={`Fee collection by ${by === 'period' ? 'period' : 'class'}`} subtitle={`To collect ${money(tot['To collect'])} · Collected ${money(tot.Collected)} · Outstanding ${money(tot.Outstanding)}`}
          sheets={[{ name: 'Fee collection', rows: all }]} pdfTables={[table('Fee collection', all)]} signatures={['Treasurer', 'Principal / Admin']} />
      </Head>
      <div className="fin-kpis">
        <div className="fin-kpi bal"><small>To collect (after discounts)</small><b>{money(tot['To collect'])}</b><i className="muted">discounts {money(tot.Discounts)}</i></div>
        <div className="fin-kpi inc"><small>Collected</small><b>{money(tot.Collected)}</b><i className="muted">{tot['Collected %']}</i></div>
        <div className="fin-kpi exp"><small>Outstanding</small><b>{money(tot.Outstanding)}</b><i className="muted">see Receivables</i></div>
        <div className="fin-kpi due"><small>Paid in advance (credit)</small><b>{money(credit)}</b><i className="muted">more paid than charged</i></div>
      </div>
      <Grid rows={all} numeric={['Fees before discount', 'Discounts', 'To collect', 'Collected', 'Outstanding', 'Collected %']} cls={(r) => (Object.values(r)[0] === 'TOTAL' ? 'total-row' : '')} />
      <p className="small muted">Payments are counted against the oldest fees first.</p>
    </section>
  );
}

// ---------- 5. Discounts & free places ----------
export function Discounts() {
  const data = useFeeData();
  const fs = useQuery(() => supabase.from('fee_student').select('*'));
  if (data.error || fs.error) return <Err e={data.error || fs.error} />;
  if (data.loading || fs.loading) return <div className="spinner" />;
  const settings = Object.fromEntries((fs.data || []).map((x) => [x.student_id, x]));
  const rows = data.data.rows.map((r) => {
    const ch = data.data.charges.filter((c) => c.student_id === r.id && c.status === 'active');
    const disc = round2(ch.reduce((n, c) => n + Number(c.discount || 0), 0));
    const s = settings[r.id];
    const reasons = [...new Set(ch.filter((c) => Number(c.discount) > 0).map((c) => c.discount_note).filter(Boolean))].join('; ');
    return { disc, s, r, out: { 'Student ID': r.student_code, Name: r.full_name, Class: r.klass ? classTag(r.klass) : '', Guardian: r.guardian_name || '', Setting: s?.exempt ? 'FREE PLACE' : s?.fixed_amount != null ? `Fixed ${money(s.fixed_amount)}` : Number(s?.discount_pct) ? `${s.discount_pct}% discount` : '', Reason: [s?.note, reasons].filter(Boolean).join(' · '), 'Fees before discount': round2(ch.reduce((n, c) => n + Number(c.amount), 0)), 'Discount given': disc } };
  }).filter((x) => x.disc > 0 || x.s?.exempt || Number(x.s?.discount_pct) || x.s?.fixed_amount != null).sort((a, b) => b.disc - a.disc).map((x) => x.out);
  const total = round2(rows.reduce((n, r) => n + r['Discount given'], 0));
  const free = rows.filter((r) => r.Setting === 'FREE PLACE').length;
  return (
    <section className="card">
      <Head title={`Discounts & free places (${rows.length} students)`}>
        <Btns file={`discounts-${today()}`} title="Discounts & free places" subtitle={`${rows.length} students · ${free} free places · total discount ${money(total)}`} sheets={[{ name: 'Discounts', rows }]} pdfTables={[table(`${rows.length} students`, rows)]} signatures={['Treasurer', 'Principal / Admin']} />
      </Head>
      <div className="fin-kpis">
        <div className="fin-kpi due"><small>Total discount given</small><b>{money(total)}</b><i className="muted">brother / sister and other discounts</i></div>
        <div className="fin-kpi bal"><small>Free places</small><b>{free}</b><i className="muted">students who pay nothing</i></div>
      </div>
      <Grid rows={rows} numeric={['Fees before discount', 'Discount given']} />
    </section>
  );
}

// ---------- 6. Outstanding payroll ----------
export function OutstandingPayroll() {
  const [year, setYear] = useState(finYear().label);
  const fy = finYear(year);
  const lastMonth = monthStart() < fy.months[11] ? monthStart() : fy.months[11];
  const months = fy.months.filter((m) => m <= lastMonth);
  const q = useQuery(() => wrap(Promise.all([
    supabase.from('staff_pay').select('*').then((r) => { if (r.error) throw r.error; return r.data; }),
    supabase.from('payslips').select('*').gte('month', fy.from).lte('month', fy.to).then((r) => { if (r.error) throw r.error; return r.data; }),
    people(),
    Promise.all(months.map((m) => supabase.rpc('fin_classes_taught', { p_month: m }).then((r) => [m, r.data || []]))),
  ])), [year]);
  if (q.error) return <Err e={q.error} />;
  if (q.loading) return <div className="spinner" />;
  const [setup, slips, ppl, taughtList] = q.data;
  const taught = Object.fromEntries(taughtList);
  const rows = [];
  for (const sp of setup.filter((x) => x.pay_type !== 'volunteer' && Number(x.amount) > 0)) {
    const p = ppl.find((x) => x.id === sp.profile_id);
    if (!p) continue;
    for (const m of months) {
      const mine = slips.filter((s) => s.profile_id === sp.profile_id && s.month === m && s.status !== 'cancelled');
      const draft = mine.filter((s) => s.status === 'draft');
      if (draft.length) {
        for (const s of draft) rows.push({ Staff: p.full_name || p.email, 'Staff ID': p.staff_code || '', Month: monthLabel(m), Status: 'Prepared — not paid', 'Payslip': s.slip_no || '', Basis: sp.pay_type === 'per_class' ? `${s.classes} classes × ${money(s.rate, false)}` : 'Fixed monthly', Amount: Number(s.net) });
      } else if (!mine.length && p.active !== false) {
        const t = (taught[m] || []).find((x) => x.profile_id === sp.profile_id);
        const est = sp.pay_type === 'per_class' ? round2((t?.days || 0) * Number(sp.amount)) : Number(sp.amount);
        if (est > 0) rows.push({ Staff: p.full_name || p.email, 'Staff ID': p.staff_code || '', Month: monthLabel(m), Status: 'No payslip yet', Payslip: '', Basis: sp.pay_type === 'per_class' ? `${t?.days || 0} classes × ${money(sp.amount, false)} (estimate)` : 'Fixed monthly (before any absence deduction)', Amount: est });
      }
    }
  }
  const prepared = round2(rows.filter((r) => r.Status.startsWith('Prepared')).reduce((n, r) => n + r.Amount, 0));
  const missing = round2(rows.filter((r) => !r.Status.startsWith('Prepared')).reduce((n, r) => n + r.Amount, 0));
  const byStaff = Object.values(rows.reduce((m, r) => { const k = r.Staff + r['Staff ID']; m[k] = m[k] || { Staff: r.Staff, 'Staff ID': r['Staff ID'], Months: 0, 'Total owed': 0 }; m[k].Months += 1; m[k]['Total owed'] = round2(m[k]['Total owed'] + r.Amount); return m; }, {})).map((r) => ({ ...r, Months: String(r.Months) }));
  return (
    <section className="card">
      <Head title={`Outstanding payroll — staff not yet paid (${year})`}>
        <select value={year} onChange={(e) => setYear(e.target.value)} aria-label="Year">{yearLabels().map((y) => <option key={y} value={y}>Year {y}</option>)}</select>
        <Btns file={`outstanding-payroll-${year}`} title="Outstanding payroll" subtitle={`Year ${year} up to ${monthLabel(lastMonth)} · Prepared not paid ${money(prepared)} · No payslip yet ${money(missing)}`}
          sheets={[{ name: 'By staff', rows: byStaff }, { name: 'Details', rows }]} pdfTables={[table('By staff member', byStaff), table('Month by month', rows)]} signatures={['Treasurer', 'Principal / Admin']} />
      </Head>
      <div className="fin-kpis">
        <div className="fin-kpi exp"><small>Total still to pay</small><b>{money(round2(prepared + missing))}</b><i className="muted">{byStaff.length} staff</i></div>
        <div className="fin-kpi due"><small>Payslips prepared, not paid</small><b>{money(prepared)}</b><i className="muted">pay them under Staff payments</i></div>
        <div className="fin-kpi bal"><small>Months with no payslip yet</small><b>{money(missing)}</b><i className="muted">estimate from pay settings</i></div>
      </div>
      {!rows.length ? <p className="success">All staff are paid up to {monthLabel(lastMonth)}. 🎉</p> : (
        <>
          <h4>By staff member</h4>
          <Grid rows={byStaff} numeric={['Months', 'Total owed']} />
          <h4>Month by month</h4>
          <Grid rows={rows} numeric={['Amount']} />
        </>
      )}
      <p className="small muted">Volunteers and staff with no pay amount are not included. Deactivated staff only show payslips that were prepared but not paid.</p>
    </section>
  );
}

// ---------- 7. Cancelled entries ----------
export function Cancelled({ from, to, period }) {
  const q = useQuery(() => wrap(Promise.all([
    fetchAllRows(() => supabase.from('fin_entries').select('*, fin_categories(name)').eq('status', 'cancelled').gte('entry_date', from).lte('entry_date', to).order('entry_date')),
    supabase.from('payslips').select('*').eq('status', 'cancelled').gte('month', monthStart(new Date(from + 'T00:00:00'))).lte('month', to).then((r) => r.data || []),
    supabase.from('fee_charges').select('*, students(full_name, student_code)').eq('status', 'cancelled').gte('period_start', monthStart(new Date(from + 'T00:00:00'))).lte('period_start', to).then((r) => r.data || []),
    people(),
  ])), [from, to]);
  if (q.error) return <Err e={q.error} />;
  if (q.loading) return <div className="spinner" />;
  const [ents, slips, fees, ppl] = q.data;
  const rows = [
    ...ents.map((e) => ({ Date: formatDate(e.entry_date), Item: `${e.kind === 'income' ? 'Receipt' : 'Voucher'} ${e.entry_no}`, Details: `${e.fin_categories?.name || ''}${e.party ? ' · ' + e.party : ''}${e.details ? ' · ' + e.details : ''}`, 'Entered by': nameOf(ppl, e.created_by), 'Cancelled by': nameOf(ppl, e.cancelled_by), 'Cancelled on': e.cancelled_at ? formatDate(e.cancelled_at.slice(0, 10)) : '', Reason: e.cancel_reason || '', Amount: Number(e.amount) })),
    ...slips.map((s) => ({ Date: monthLabel(s.month), Item: `Payslip ${s.slip_no || ''}`, Details: nameOf(ppl, s.profile_id), 'Entered by': nameOf(ppl, s.created_by), 'Cancelled by': '', 'Cancelled on': '', Reason: s.note || '', Amount: Number(s.net) })),
    ...fees.map((c) => ({ Date: formatDate(c.period_start), Item: `Fee ${c.period_label}`, Details: c.students ? `${c.students.full_name} (${c.students.student_code})` : '', 'Entered by': nameOf(ppl, c.created_by), 'Cancelled by': '', 'Cancelled on': '', Reason: c.cancel_reason || '', Amount: round2(c.amount - c.discount) })),
  ];
  const total = round2(ents.reduce((n, e) => n + Number(e.amount), 0));
  return (
    <section className="card">
      <Head title={`Cancelled entries — ${period}`}>
        <Btns file={`cancelled-${from}-to-${to}`} title="Cancelled receipts, vouchers, payslips and fees" subtitle={`${period} · ${rows.length} cancelled · receipts & vouchers ${money(total)}`} sheets={[{ name: 'Cancelled', rows }]} pdfTables={[table(`${rows.length} cancelled`, rows)]} signatures={['Treasurer', 'Checked by']} />
      </Head>
      <p className="small muted">Entries are never deleted — a mistake is cancelled with a reason. Check this list regularly: many cancellations by one person, or without a good reason, need a closer look.</p>
      <Grid rows={rows} numeric={['Amount']} />
    </section>
  );
}

// ---------- 8. Audit trail ----------
const AREA = { fin_entries: 'Receipt / voucher', fin_files: 'Attachment', fee_plans: 'Fee plan', fee_student: 'Discount / free place', fee_charges: 'Fee', staff_pay: 'Pay settings', payslips: 'Payslip', fin_budget: 'Budget', fin_closed: 'Month closing', fin_categories: 'Category', fin_methods: 'Payment method' };
const SKIP = ['id', 'created_at', 'created_by', 'updated_at', 'cancelled_by', 'cancelled_at', 'entry_id', 'payslip_id'];
const show = (v) => (v === null || v === undefined || v === '' ? '—' : typeof v === 'object' ? JSON.stringify(v) : String(v));
export function auditChanges(r) {
  if (r.action === 'added' || r.action === 'deleted' || !r.old_data || !r.new_data) return '';
  return Object.keys(r.new_data).filter((k) => !SKIP.includes(k) && JSON.stringify(r.old_data[k]) !== JSON.stringify(r.new_data[k]))
    .map((k) => `${k.replace(/_/g, ' ')}: ${show(r.old_data[k])} → ${show(r.new_data[k])}`).join('; ');
}
export function AuditTrail({ from, to, period }) {
  const [area, setArea] = useState('');
  const [who, setWho] = useState('');
  const [act, setAct] = useState('');
  const [q2, setQ2] = useState('');
  const q = useQuery(() => wrap(fetchAllRows(() => supabase.from('fin_audit').select('*').gte('at', from + 'T00:00:00').lte('at', to + 'T23:59:59').order('at', { ascending: false }))), [from, to]);
  if (q.error) return <Err e={q.error} sql="update-31.sql" />;
  if (q.loading) return <div className="spinner" />;
  const users = [...new Set(q.data.map((r) => r.actor_name || 'System'))].sort();
  const list = q.data.filter((r) => (!area || r.table_name === area) && (!who || (r.actor_name || 'System') === who) && (!act || r.action === act) && (!q2 || `${r.ref} ${r.summary}`.toLowerCase().includes(q2.toLowerCase())));
  const rows = list.map((r) => ({ When: new Date(r.at).toLocaleString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }), Who: r.actor_name || 'System', Action: r.action, Area: AREA[r.table_name] || r.table_name, Ref: r.ref || '', Amount: r.amount != null ? Number(r.amount) : '', Summary: r.summary || '', Changes: auditChanges(r) }));
  const count = (a) => list.filter((r) => r.action === a).length;
  return (
    <section className="card">
      <Head title={`Audit trail — ${period}`}>
        <Btns file={`audit-trail-${from}-to-${to}`} title="Finance audit trail" subtitle={`${period} · ${rows.length} records${who ? ' · ' + who : ''}${area ? ' · ' + AREA[area] : ''}`} sheets={[{ name: 'Audit trail', rows }]} pdfTables={[table(`${rows.length} records`, rows)]} signatures={['Reviewed by (auditor)', 'Principal / Admin']} />
      </Head>
      <p className="small muted">Every change to money records — who did it, when, and what it was before and after. The trail can only be added to: nobody can change or delete it.</p>
      <div className="filters">
        <select value={area} onChange={(e) => setArea(e.target.value)} aria-label="Area"><option value="">All areas</option>{Object.entries(AREA).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
        <select value={who} onChange={(e) => setWho(e.target.value)} aria-label="Person"><option value="">Everyone</option>{users.map((u) => <option key={u} value={u}>{u}</option>)}</select>
        <select value={act} onChange={(e) => setAct(e.target.value)} aria-label="Action"><option value="">All actions</option>{['added', 'changed', 'cancelled', 'paid', 'deleted'].map((a) => <option key={a} value={a}>{a}</option>)}</select>
        <input type="search" placeholder="Search no., name, details…" value={q2} onChange={(e) => setQ2(e.target.value)} />
      </div>
      <div className="fin-kpis">
        {['added', 'changed', 'cancelled', 'deleted'].map((a) => <div key={a} className={`fin-kpi ${a === 'added' ? 'inc' : a === 'changed' ? 'due' : 'exp'}`}><small>{a[0].toUpperCase() + a.slice(1)}</small><b>{count(a)}</b><i className="muted">records</i></div>)}
      </div>
      {!q.data.length && <p className="muted">No finance changes recorded in this period yet. The trail starts from the day update-31.sql was installed.</p>}
      <Grid rows={rows} numeric={['Amount']} cls={(r) => (r.Action === 'cancelled' || r.Action === 'deleted' ? 'audit-flag' : '')} />
    </section>
  );
}
