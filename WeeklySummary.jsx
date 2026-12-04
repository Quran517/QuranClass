// Reports → Weekly summary: attendance week by week for boys, girls and in total,
// with numbers and percentages. Excel and PDF.
import { useEffect, useMemo, useState } from 'react';
import { supabase } from './supabase.js';
import { fetchAllRows } from './data.js';
import { today, formatDate, classTag, holidayOn } from './util.js';
import { getSettings } from './settings.js';
import { downloadExcel, downloadPdf } from './exports.js';

const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const pct = (a, b) => (b ? Math.round((a / b) * 100) : 0);
const short = (d) => new Date(d + 'T00:00:00').toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
const weekStart = (d) => { const x = new Date(d + 'T00:00:00'); x.setDate(x.getDate() - x.getDay()); return iso(x); }; // week = Sunday … Saturday

function range(kind, f, t) {
  const n = new Date();
  if (kind === 'month') return [iso(new Date(n.getFullYear(), n.getMonth(), 1)), today()];
  if (kind === 'prev') return [iso(new Date(n.getFullYear(), n.getMonth() - 1, 1)), iso(new Date(n.getFullYear(), n.getMonth(), 0))];
  if (kind === '3m') return [iso(new Date(n.getFullYear(), n.getMonth() - 2, 1)), today()];
  if (kind === 'year') return [iso(new Date(n.getMonth() >= 7 ? n.getFullYear() : n.getFullYear() - 1, 7, 1)), today()]; // school year from 1 August
  return [f, t];
}

export default function WeeklySummary({ classes }) {
  const [kind, setKind] = useState('3m');
  const [f, setF] = useState(() => iso(new Date(new Date().getFullYear(), new Date().getMonth(), 1)));
  const [t, setT] = useState(today());
  const [classId, setClassId] = useState('all');
  const [raw, setRaw] = useState(null);
  const [err, setErr] = useState('');
  const [from, to] = range(kind, f, t);
  const shown = classes.filter((c) => classId === 'all' || c.id === classId);

  useEffect(() => {
    let live = true;
    (async () => {
      setRaw(null); setErr('');
      try {
        const ids = shown.map((c) => c.id);
        if (!ids.length) { setRaw({ students: [], marks: [] }); return; }
        const [students, marks] = await Promise.all([
          fetchAllRows(() => supabase.from('students').select('id, gender, class_id, created_at').in('class_id', ids).eq('status', 'approved')),
          fetchAllRows(() => supabase.from('attendance').select('student_id, class_id, att_date, status').in('class_id', ids).gte('att_date', from).lte('att_date', to)),
        ]);
        if (live) setRaw({ students, marks });
      } catch (e) { if (live) setErr(e.message || String(e)); }
    })();
    return () => { live = false; };
  }, [from, to, classId]); // eslint-disable-line react-hooks/exhaustive-deps

  const [view, setView] = useState('sheet'); // sheet = like the Excel sheet (weeks across), detail = week by week table
  const [split, setSplit] = useState('together'); // together | each class
  const compute = (subset) => {
    const markOf = new Map(raw.marks.map((m) => [`${m.student_id}|${m.att_date}`, m.status]));
    const g = (s) => (s.gender === 'male' ? 'boys' : s.gender === 'female' ? 'girls' : 'other');
    const weeks = new Map();
    const add = (w, grp, k) => { weeks.get(w)[grp][k] += 1; weeks.get(w).total[k] += 1; };
    for (const c of subset) {
      // a class day counts only when the class was held (somebody was marked) — holidays are skipped
      const held = [...new Set(raw.marks.filter((m) => m.class_id === c.id).map((m) => m.att_date))].filter((d) => !holidayOn(d)).sort();
      for (const d of held) {
        const w = weekStart(d);
        if (!weeks.has(w)) weeks.set(w, { w, days: new Set(), boys: z(), girls: z(), other: z(), total: z() });
        weeks.get(w).days.add(d);
        // every enrolled student of the class is expected on each class day (the total number of students)
        for (const s of raw.students.filter((x) => x.class_id === c.id)) {
          const st = markOf.get(`${s.id}|${d}`) || 'absent';
          if (st === 'excused') { add(w, g(s), 'excused'); continue; }
          add(w, g(s), 'expected');
          add(w, g(s), st === 'present' || st === 'late' ? 'present' : 'absent');
        }
      }
    }
    const list = [...weeks.values()].sort((a, b) => a.w.localeCompare(b.w)).map((x, i) => {
      const end = new Date(x.w + 'T00:00:00'); end.setDate(end.getDate() + 6);
      return { ...x, n: i + 1, label: `${short(x.w)} – ${short(iso(end))}`, dayList: [...x.days].sort() };
    });
    const sum = (k) => list.reduce((a, x) => ({ expected: a.expected + x[k].expected, present: a.present + x[k].present, absent: a.absent + x[k].absent, excused: a.excused + x[k].excused }), z());
    const mine = raw.students.filter((s) => subset.some((c) => c.id === s.class_id));
    const people = { boys: mine.filter((s) => s.gender === 'male').length, girls: mine.filter((s) => s.gender === 'female').length, other: mine.filter((s) => s.gender !== 'male' && s.gender !== 'female').length };
    return { list, tot: { boys: sum('boys'), girls: sum('girls'), other: sum('other'), total: sum('total') }, people };
  };
  const res = useMemo(() => (raw ? compute(shown) : null), [raw]); // eslint-disable-line react-hooks/exhaustive-deps
  const blocks = useMemo(() => (!raw ? [] : split === 'each' ? shown.map((c) => ({ name: classTag(c), r: compute([c]) })).filter((b) => b.r.list.length) : [{ name: shown.length === classes.length ? 'All classes' : shown.map(classTag).join(', '), r: res }]), [raw, split, res]); // eslint-disable-line react-hooks/exhaustive-deps
  // the sheet: weeks across, Boys / Girls / Total / % down — same week columns for every block
  const dm = (d) => new Date(d + 'T00:00:00').toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }).replace(' ', '-');
  const sheetLines = (r) => {
    const wk = (key) => r.list.find((x) => x.w === key);
    const val = (key, g, k = 'present') => wk(key)?.[g][k] ?? '';
    const lines = [['Boys', 'boys'], ['Girls', 'girls'], ...(res.tot.other.expected ? [['Not set', 'other']] : []), ['Total', 'total']]
      .map(([label, g]) => ({ label, cells: res.list.map((w) => val(w.w, g)), tot: g === 'total' ? r.people.boys + r.people.girls + r.people.other : r.people[g], g }));
    lines.push({ label: '%', cells: res.list.map((w) => (wk(w.w) ? `${pct(wk(w.w).total.present, wk(w.w).total.expected)}%` : '')), tot: `${pct(r.tot.total.present, r.tot.total.expected)}%`, pctRow: true });
    return lines;
  };
  const sheetRows = () => {
    const out = [];
    blocks.forEach((b, i) => {
      if (i) out.push({});
      out.push({ Class: b.name.toUpperCase(), ...Object.fromEntries(res.list.map((w) => [`Week ${w.n}`, dm(w.dayList[0])])), 'Total students': '' });
      for (const l of sheetLines(b.r)) out.push({ Class: l.label, ...Object.fromEntries(res.list.map((w, k) => [`Week ${w.n}`, l.cells[k]])), 'Total students': l.tot });
    });
    return out;
  };

  const showOther = res && res.tot.other.expected > 0;
  const rowOf = (x, label) => ({
    Week: label, 'Class days': x.dayList ? x.dayList.map(short).join(', ') : '',
    'Boys present': `${x.boys.present} / ${x.boys.expected}`, 'Boys %': `${pct(x.boys.present, x.boys.expected)}%`,
    'Girls present': `${x.girls.present} / ${x.girls.expected}`, 'Girls %': `${pct(x.girls.present, x.girls.expected)}%`,
    ...(showOther ? { 'Gender not set': `${x.other.present} / ${x.other.expected}` } : {}),
    'Total present': x.total.present, 'Total absent': x.total.absent, Excused: x.total.excused, 'Total expected': x.total.expected, 'Total %': `${pct(x.total.present, x.total.expected)}%`,
  });
  const avgOf = (g) => (res.list.length ? Math.round(res.tot[g].present / res.list.length) : 0);
  const rows = () => [...res.list.map((x) => rowOf(x, `Week ${x.n}: ${x.label}`)), {
    Week: `TOTAL (${res.list.length} weeks)`, 'Class days': '',
    'Boys present': `avg ${avgOf('boys')} of ${res.people.boys} boys`, 'Boys %': `${pct(res.tot.boys.present, res.tot.boys.expected)}%`,
    'Girls present': `avg ${avgOf('girls')} of ${res.people.girls} girls`, 'Girls %': `${pct(res.tot.girls.present, res.tot.girls.expected)}%`,
    ...(showOther ? { 'Gender not set': `avg ${avgOf('other')} of ${res.people.other}` } : {}),
    'Total present': '', 'Total absent': '', Excused: '', 'Total expected': `${res.people.boys + res.people.girls + res.people.other} students`, 'Total %': `${pct(res.tot.total.present, res.tot.total.expected)}%`,
  }];
  const title = `Weekly attendance summary — ${shown.length === classes.length ? 'all classes' : shown.map(classTag).join(', ')}`;
  const sub = () => `${formatDate(from)} – ${formatDate(to)} · Boys ${pct(res.tot.boys.present, res.tot.boys.expected)}% · Girls ${pct(res.tot.girls.present, res.tot.girls.expected)}% · Total ${pct(res.tot.total.present, res.tot.total.expected)}% · late counts as present, excused not counted`;

  const Card = ({ k, label, cls, n }) => {
    const x = res.tot[k];
    return (
      <div className={`ws-card ${cls}`}>
        <small>{label}</small>
        <b>{pct(x.present, x.expected)}%</b>
        <span className="ws-bar"><span style={{ width: `${pct(x.present, x.expected)}%` }} /></span>
        <i>{n} students · on average {res.list.length ? Math.round(x.present / res.list.length) : 0} present a week ({res.list.length} weeks)</i>
      </div>
    );
  };
  const Cell = ({ x }) => (
    <td className="num ws-cell"><b className={x.expected && pct(x.present, x.expected) < 75 ? 'low' : ''}>{x.expected ? `${pct(x.present, x.expected)}%` : '—'}</b><small>{x.present}/{x.expected}</small></td>
  );

  return (
    <>
      <section className="card">
        <div className="row-between">
          <div><h2>Weekly attendance summary</h2><p className="small muted">Attendance week by week for boys, girls and in total. Late counts as present; excused is not counted; a student not marked on a class day counts as absent.</p></div>
          {res && res.list.length > 0 && (
            <div className="actions">
              <button className="btn ghost small" onClick={() => downloadExcel(`weekly-attendance-${from}-to-${to}.xlsx`, [{ name: 'Weekly sheet', rows: sheetRows() }, { name: 'Week by week', rows: rows() }], { title, subtitle: sub() })}>Excel</button>
              <button className="btn small" onClick={() => downloadPdf(`weekly-attendance-${from}-to-${to}.pdf`, { title, subtitle: sub(), orientation: 'landscape', tables: view === 'sheet'
                ? blocks.map((b) => ({ heading: b.name, columns: ['', ...res.list.map((w) => `Week ${w.n} · ${dm(w.dayList[0])}`), 'Total students'], rows: sheetLines(b.r).map((l) => [l.label, ...l.cells, l.tot]), compact: true }))
                : [{ heading: `${res.list.length} weeks`, columns: Object.keys(rows()[0]), rows: rows().map((r) => Object.values(r)), compact: true }], signatures: ['Class teacher', 'Principal'] })}>⬇ PDF</button>
            </div>
          )}
        </div>
        <div className="filters">
          <select value={kind} onChange={(e) => setKind(e.target.value)} aria-label="Period">
            <option value="month">This month</option><option value="prev">Last month</option><option value="3m">Last 3 months</option><option value="year">This school year</option><option value="custom">Choose dates…</option>
          </select>
          {kind === 'custom' && <><input type="date" value={f} max={today()} onChange={(e) => setF(e.target.value)} aria-label="From" /><input type="date" value={t} max={today()} onChange={(e) => setT(e.target.value)} aria-label="To" /></>}
          <select value={classId} onChange={(e) => setClassId(e.target.value)} aria-label="Class"><option value="all">All classes</option>{classes.map((c) => <option key={c.id} value={c.id}>{classTag(c)}</option>)}</select>
          {classId === 'all' && classes.length > 1 && <select value={split} onChange={(e) => setSplit(e.target.value)} aria-label="Classes"><option value="together">All classes together</option><option value="each">Each class separately</option></select>}
          <div className="segmented">
            <button className={view === 'sheet' ? 'active' : ''} onClick={() => setView('sheet')}>Simple sheet</button>
            <button className={view === 'detail' ? 'active' : ''} onClick={() => setView('detail')}>Detailed</button>
          </div>
        </div>
        {err && <p className="error">{err}</p>}
      </section>

      {!res ? <div className="spinner" /> : !res.list.length ? <section className="card"><p className="muted">No attendance marked in this period.</p></section> : (
        <>
          {view === 'sheet' && (
            <section className="card">
              <h3>Weekly attendance — number of students present</h3>
              {blocks.map((b) => (
                <div key={b.name} className="table-wrap ws-sheet-wrap">
                  <table className="ws-sheet">
                    <thead>
                      <tr><th /> {res.list.map((w) => <th key={w.w} className="wk">Week {w.n}</th>)}<th className="wk">Total students</th></tr>
                      <tr className="dark"><th>{b.name}</th>{res.list.map((w) => <th key={w.w} className="num" title={`${w.label} · class: ${w.dayList.map(short).join(', ')}`}>{dm(w.dayList[0])}</th>)}<th className="num">(% = average)</th></tr>
                    </thead>
                    <tbody>
                      {sheetLines(b.r).map((l) => (
                        <tr key={l.label} className={l.pctRow ? 'pct' : l.g === 'total' ? 'tot' : ''}>
                          <td>{l.label}</td>
                          {l.cells.map((v, k) => <td key={k} className={`num ${l.pctRow && parseInt(v, 10) < 75 ? 'low' : ''}`}>{v}</td>)}
                          <td className="num"><b>{l.tot}</b></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ))}
              <p className="small muted">Numbers = students present (late counts as present). % = total present ÷ students expected that week (excused not counted). Hover a date to see the week.</p>
            </section>
          )}
          <section className="card">
            <div className="ws-cards">
              <Card k="boys" label="👦 Boys" cls="boys" n={res.people.boys} />
              <Card k="girls" label="👧 Girls" cls="girls" n={res.people.girls} />
              <Card k="total" label="👥 Total" cls="total" n={res.people.boys + res.people.girls + res.people.other} />
            </div>
            {res.people.other > 0 && <p className="small muted">{res.people.other} student{res.people.other === 1 ? ' has' : 's have'} no gender in the student form — counted in the total only. Add it under Students → Edit.</p>}
          </section>

          {view === 'detail' && <section className="card">
            <h3>Week by week</h3>
            <div className="table-wrap">
              <table className="table ws-table">
                <thead>
                  <tr><th rowSpan="2">Week</th><th className="num">👦 Boys</th><th className="num">👧 Girls</th>{showOther && <th className="num">Not set</th>}<th className="num" colSpan="4">👥 Total</th></tr>
                  <tr><th className="num">%</th><th className="num">%</th>{showOther && <th className="num">%</th>}<th className="num">Present</th><th className="num">Absent</th><th className="num">Excused</th><th className="num">%</th></tr>
                </thead>
                <tbody>
                  {res.list.map((x) => (
                    <tr key={x.w}>
                      <td className="nowrap"><b>Week {x.n}</b> <span className="small muted">{x.label}</span><div className="small muted">Class: {x.dayList.map(short).join(', ')}</div></td>
                      <Cell x={x.boys} /><Cell x={x.girls} />{showOther && <Cell x={x.other} />}
                      <td className="num">{x.total.present}</td><td className="num">{x.total.absent}</td><td className="num">{x.total.excused}</td>
                      <td className="num"><span className="ws-mini"><span style={{ width: `${pct(x.total.present, x.total.expected)}%` }} /></span> <b>{pct(x.total.present, x.total.expected)}%</b></td>
                    </tr>
                  ))}
                  <tr className="total-row">
                    <td><b>TOTAL</b> <span className="small muted">{res.list.reduce((n, x) => n + x.dayList.length, 0)} class days</span></td>
                    {[['boys', 'boys'], ['girls', 'girls'], ...(showOther ? [['other', 'students']] : [])].map(([g, word]) => (
                      <td key={g} className="num ws-cell"><b className={pct(res.tot[g].present, res.tot[g].expected) < 75 ? 'low' : ''}>{pct(res.tot[g].present, res.tot[g].expected)}%</b><small>avg {avgOf(g)} of {res.people[g]} {word}</small></td>
                    ))}
                    <td className="num" colSpan="3"><small className="muted">{res.people.boys + res.people.girls + res.people.other} students · avg {avgOf('total')} present a week</small></td>
                    <td className="num"><b>{pct(res.tot.total.present, res.tot.total.expected)}%</b></td>
                  </tr>
                </tbody>
              </table>
            </div>
          </section>}

          <section className="card">
            <h3>Trend</h3>
            <div className="ws-chart">
              {res.list.map((x) => (
                <div key={x.w} className="ws-col" title={`Week ${x.n} (${x.label}): boys ${pct(x.boys.present, x.boys.expected)}%, girls ${pct(x.girls.present, x.girls.expected)}%, total ${pct(x.total.present, x.total.expected)}%`}>
                  <div className="ws-bars">
                    <span className="b" style={{ height: `${pct(x.boys.present, x.boys.expected)}%` }} />
                    <span className="g" style={{ height: `${pct(x.girls.present, x.girls.expected)}%` }} />
                    <span className="t" style={{ height: `${pct(x.total.present, x.total.expected)}%` }} />
                  </div>
                  <small>W{x.n}</small>
                </div>
              ))}
            </div>
            <p className="small muted"><span className="lg ws-b" /> Boys <span className="lg ws-g" /> Girls <span className="lg ws-t" /> Total</p>
          </section>
        </>
      )}
    </>
  );
}

function z() { return { expected: 0, present: 0, absent: 0, excused: 0 }; }
