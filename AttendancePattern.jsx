// Reports → Attendance pattern & analysis
// Sorts every student by how regularly they come: full attendance, missed 1 day,
// missed some days, missed more than half, stopped coming (absent the last N classes
// in a row) and never attended — plus class comparison, day-by-day trend and
// the students who missed most. Excel (many sheets) and a full PDF analysis.
import { useEffect, useMemo, useState } from 'react';
import { supabase } from './supabase.js';
import { fetchAllRows } from './data.js';
import { today, formatDate, classTag, classDates, isClassDay, whatsappLink } from './util.js';
import { getSettings } from './settings.js';
import { downloadExcel, downloadPdf } from './exports.js';

const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const pct = (a, b) => (b ? Math.round((a / b) * 100) : 0);
const short = (d) => new Date(d + 'T00:00:00').toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });

const CATS = [
  ['full', '✅', 'Full attendance', 'came to every class', 't1'],
  ['one', '☝', 'Missed 1 day', 'absent only once', 't2'],
  ['some', '⚠', 'Missed some days', 'needs a reminder', 't3'],
  ['half', '🔻', 'Missed more than half', 'irregular', 't4'],
  ['stopped', '⛔', 'Stopped coming', '', 't5'],
  ['never', '🚫', 'Never attended', 'no class in this period', 't6'],
];
const CAT = Object.fromEntries(CATS.map((c) => [c[0], c]));
const LETTER = { present: 'P', late: 'L', absent: 'A', excused: 'E', none: '·' };

function periodRange(kind, from, to, classDays) {
  const t = today();
  if (kind === 'custom') return [from, to];
  if (kind.startsWith('last')) { const d = classDates(classDays, Number(kind.slice(4))); return [d[0] || t, t]; }
  const now = new Date();
  if (kind === 'month') return [iso(new Date(now.getFullYear(), now.getMonth(), 1)), t];
  if (kind === 'prevmonth') return [iso(new Date(now.getFullYear(), now.getMonth() - 1, 1)), iso(new Date(now.getFullYear(), now.getMonth(), 0))];
  if (kind === 'term') return [iso(new Date(now.getFullYear(), now.getMonth() - 3, now.getDate())), t];
  return [from, to];
}

export default function AttendancePattern({ classes }) {
  const classDays = getSettings().class_days;
  const [kind, setKind] = useState('last8');
  const [cFrom, setCFrom] = useState(() => classDates(classDays, 8)[0] || today());
  const [cTo, setCTo] = useState(today());
  const [classId, setClassId] = useState('all');
  const [group, setGroup] = useState('all');
  const [lateAs, setLateAs] = useState('present');
  const [excusedAs, setExcusedAs] = useState('skip'); // skip = not counted, missed = counts as missed
  const [stopN, setStopN] = useState(3);
  const [heldOnly, setHeldOnly] = useState(true);
  const [raw, setRaw] = useState(null);
  const [err, setErr] = useState('');
  const [loading, setLoading] = useState(false);
  const [cat, setCat] = useState('stopped');
  const [q, setQ] = useState('');

  const [from, to] = periodRange(kind, cFrom, cTo, classDays);
  const groups = [...new Set(classes.map((c) => c.group_name).filter(Boolean))].sort();
  const shownClasses = classes.filter((c) => (classId === 'all' || c.id === classId) && (group === 'all' || c.group_name === group));

  async function load() {
    setLoading(true); setErr('');
    try {
      const ids = shownClasses.map((c) => c.id);
      if (!ids.length) { setRaw({ students: [], marks: [] }); setLoading(false); return; }
      const [students, marks] = await Promise.all([
        fetchAllRows(() => supabase.from('students').select('id, full_name, student_code, class_id, created_at, guardian_name, guardian_phone, whatsapp').in('class_id', ids).eq('status', 'approved').order('full_name')),
        fetchAllRows(() => supabase.from('attendance').select('student_id, class_id, att_date, status').in('class_id', ids).gte('att_date', from).lte('att_date', to)),
      ]);
      setRaw({ students, marks });
    } catch (e) { setErr(e.message || String(e)); }
    setLoading(false);
  }
  useEffect(() => { load(); }, [from, to, classId, group]); // eslint-disable-line react-hooks/exhaustive-deps

  const an = useMemo(() => {
    if (!raw) return null;
    const allDays = [];
    for (let d = new Date(from + 'T00:00:00'); iso(d) <= (to > today() ? today() : to); d.setDate(d.getDate() + 1)) if (isClassDay(iso(d), classDays)) allDays.push(iso(d));
    const held = {}; // class_id -> [days]
    for (const c of shownClasses) {
      const had = new Set(raw.marks.filter((m) => m.class_id === c.id).map((m) => m.att_date));
      held[c.id] = heldOnly ? allDays.filter((d) => had.has(d)) : allDays;
    }
    const markOf = new Map(raw.marks.map((m) => [`${m.student_id}|${m.att_date}`, m.status]));
    const rows = raw.students.map((s) => {
      // counted from the day they were added — or from their first mark, if that is earlier (students added after classes began)
      const first = raw.marks.filter((m) => m.student_id === s.id).reduce((m, x) => (!m || x.att_date < m ? x.att_date : m), '');
      const added = s.created_at ? s.created_at.slice(0, 10) : '';
      const joined = first && (!added || first < added) ? first : added;
      const days = (held[s.class_id] || []).filter((d) => !joined || d >= joined);
      const seq = days.map((d) => ({ d, st: markOf.get(`${s.id}|${d}`) || 'none' }));
      const came = (st) => st === 'present' || (st === 'late' && lateAs === 'present');
      const counted = seq.filter((x) => !(x.st === 'excused' && excusedAs === 'skip'));
      const attended = counted.filter((x) => came(x.st)).length;
      const missedList = counted.filter((x) => !came(x.st));
      let trail = 0; for (let i = counted.length - 1; i >= 0 && !came(counted[i].st); i--) trail++;
      let streak = 0; for (let i = counted.length - 1; i >= 0 && came(counted[i].st); i--) streak++;
      let longest = 0, run = 0; for (const x of counted) { run = came(x.st) ? 0 : run + 1; longest = Math.max(longest, run); }
      const lastCame = [...seq].reverse().find((x) => came(x.st))?.d || '';
      const n = counted.length, missed = missedList.length;
      const c = !n ? 'nodata' : attended === 0 ? 'never' : trail >= stopN ? 'stopped' : missed === 0 ? 'full' : missed === 1 ? 'one' : missed > n / 2 ? 'half' : 'some';
      return { s, klass: shownClasses.find((k) => k.id === s.class_id), seq, n, attended, missed, missedList, pct: pct(attended, n), trail, streak, longest, lastCame, late: seq.filter((x) => x.st === 'late').length, excused: seq.filter((x) => x.st === 'excused').length, cat: c };
    });
    const counts = Object.fromEntries(CATS.map(([k]) => [k, rows.filter((r) => r.cat === k).length]));
    const withData = rows.filter((r) => r.n);
    const avg = pct(withData.reduce((a, r) => a + r.attended, 0), withData.reduce((a, r) => a + r.n, 0));
    const byClass = shownClasses.map((k) => {
      const R = withData.filter((r) => r.s.class_id === k.id);
      return { k, students: R.length, held: held[k.id].length, avg: pct(R.reduce((a, r) => a + r.attended, 0), R.reduce((a, r) => a + r.n, 0)), ...Object.fromEntries(CATS.map(([c]) => [c, R.filter((r) => r.cat === c).length])) };
    }).filter((x) => x.students || x.held);
    const usedDays = [...new Set(Object.values(held).flat())].sort();
    const byDay = usedDays.map((d) => {
      const R = withData.map((r) => r.seq.find((x) => x.d === d)).filter(Boolean);
      const p = R.filter((x) => x.st === 'present').length, l = R.filter((x) => x.st === 'late').length, e = R.filter((x) => x.st === 'excused').length, a = R.length - p - l - e;
      return { d, expected: R.length, present: p, late: l, excused: e, absent: a, pct: pct(p + (lateAs === 'present' ? l : 0), R.length - (excusedAs === 'skip' ? e : 0)) };
    });
    const weekday = {};
    for (const x of byDay) { const w = new Date(x.d + 'T00:00:00').toLocaleDateString('en-GB', { weekday: 'long' }); weekday[w] = weekday[w] || { n: 0, sum: 0 }; weekday[w].n++; weekday[w].sum += x.pct; }
    return { rows, counts, avg, byClass, byDay, usedDays, weekday, noData: rows.filter((r) => r.cat === 'nodata').length };
  }, [raw, lateAs, excusedAs, stopN, heldOnly]); // eslint-disable-line react-hooks/exhaustive-deps

  const period = `${formatDate(from)} – ${formatDate(to)}`;
  const desc = (k) => (k === 'stopped' ? `absent the last ${stopN}+ classes in a row` : CAT[k][3]);
  const list = an ? an.rows.filter((r) => r.cat === cat && (!q || `${r.s.full_name} ${r.s.student_code}`.toLowerCase().includes(q.toLowerCase())))
    .sort((a, b) => (cat === 'full' ? b.streak - a.streak : cat === 'stopped' ? b.trail - a.trail : b.missed - a.missed) || a.s.full_name.localeCompare(b.s.full_name)) : [];

  const msgFor = (r) => {
    const sch = getSettings().school_name;
    const name = r.s.full_name;
    const parent = r.s.guardian_name || 'Parent';
    if (r.cat === 'full') return `Assalamu Alaikum ${parent},\n\nMashaAllah! ${name} has attended every Quran class (${r.attended} of ${r.n}) from ${formatDate(from)} to ${formatDate(to)}. JazakAllahu khairan for your support — please keep it up!\n\n${sch}`;
    if (r.cat === 'stopped' || r.cat === 'never') return `Assalamu Alaikum ${parent},\n\n${name} has not attended Quran class ${r.cat === 'never' ? `since ${formatDate(from)}` : `for the last ${r.trail} classes (last came ${formatDate(r.lastCame)})`}. Is everything all right? Please let us know if there is a reason, or if ${name} will be coming back.\n\nJazakAllahu khairan,\n${sch}`;
    return `Assalamu Alaikum ${parent},\n\n${name} attended ${r.attended} of ${r.n} Quran classes (${r.pct}%) from ${formatDate(from)} to ${formatDate(to)} and missed: ${r.missedList.map((x) => short(x.d)).join(', ')}. Regular attendance helps progress — please make sure ${name} comes to every class, insha'Allah.\n\nJazakAllahu khairan,\n${sch}`;
  };

  // ----- downloads -----
  const studentRow = (r) => ({ Student: r.s.full_name, 'Student ID': r.s.student_code, Class: classTag(r.klass), Pattern: CAT[r.cat]?.[2] || 'No class days', Classes: r.n, Attended: r.attended, Missed: r.missed, Late: r.late, Excused: r.excused, '%': `${r.pct}%`, 'Present in a row (now)': r.streak, 'Absent in a row (now)': r.trail, 'Longest absence': r.longest, 'Last came': r.lastCame ? formatDate(r.lastCame) : '', 'Days missed': r.missedList.map((x) => short(x.d)).join(', '), 'Parent phone': r.s.guardian_phone || r.s.whatsapp || '' });
  const summaryRows = () => [
    ...CATS.map(([k, , l]) => ({ Item: l, Students: an.counts[k], Share: `${pct(an.counts[k], an.rows.length - an.noData)}%`, Meaning: desc(k) })),
    { Item: 'Average attendance', Students: `${an.avg}%`, Share: '', Meaning: `${an.rows.length - an.noData} students, ${an.usedDays.length} class days` },
  ];
  const classRows = () => an.byClass.map((x) => ({ Class: classTag(x.k), Students: x.students, 'Class days': x.held, 'Average %': `${x.avg}%`, ...Object.fromEntries(CATS.map(([k, , l]) => [l, x[k]])) }));
  const dayRows = () => an.byDay.map((x) => ({ Date: formatDate(x.d), Expected: x.expected, Present: x.present, Late: x.late, Excused: x.excused, 'Absent / not marked': x.absent, 'Attendance %': `${x.pct}%` }));
  const gridRows = () => an.rows.filter((r) => r.n).map((r) => ({ Student: r.s.full_name, ID: r.s.student_code, Class: classTag(r.klass), ...Object.fromEntries(an.usedDays.map((d) => [short(d), LETTER[r.seq.find((x) => x.d === d)?.st] || ''])), Attended: r.attended, Missed: r.missed, '%': `${r.pct}%`, Pattern: CAT[r.cat]?.[2] || '' }));
  const sorted = () => [...an.rows].filter((r) => r.n).sort((a, b) => CATS.findIndex((c) => c[0] === a.cat) - CATS.findIndex((c) => c[0] === b.cat) || a.s.full_name.localeCompare(b.s.full_name));
  const title = `Attendance pattern — ${shownClasses.length === classes.length ? 'all classes' : shownClasses.map(classTag).join(', ')}`;
  const sub = `${period} · ${an?.usedDays.length || 0} class days · average ${an?.avg || 0}% · late = ${lateAs === 'present' ? 'present' : 'missed'} · excused = ${excusedAs === 'skip' ? 'not counted' : 'missed'}`;

  function excel() {
    downloadExcel(`attendance-analysis-${from}-to-${to}.xlsx`, [
      { name: 'Summary', rows: summaryRows() },
      ...CATS.filter(([k]) => an.counts[k]).map(([k, , l]) => ({ name: l.slice(0, 30), rows: an.rows.filter((r) => r.cat === k).map(studentRow) })),
      { name: 'By class', rows: classRows() },
      { name: 'By date', rows: dayRows() },
      { name: 'Attendance grid', rows: gridRows() },
      { name: 'All students', rows: sorted().map(studentRow) },
    ], { title, subtitle: sub });
  }
  function pdf() {
    const t = (heading, rows) => ({ heading, columns: Object.keys(rows[0] || { '': '' }), rows: rows.map((r) => Object.values(r).map((v) => v ?? '')), compact: true });
    const pick = (r) => ({ Student: r.s.full_name, ID: r.s.student_code, Class: classTag(r.klass), Attended: `${r.attended}/${r.n}`, '%': `${r.pct}%`, 'In a row now': r.cat === 'full' ? `${r.streak} present` : r.trail ? `${r.trail} absent` : '', 'Last came': r.lastCame ? short(r.lastCame) : '—', 'Days missed': r.missedList.map((x) => short(x.d)).join(', ') });
    downloadPdf(`attendance-analysis-${from}-to-${to}.pdf`, {
      title, subtitle: sub, orientation: 'landscape',
      tables: [
        t('1. Summary', summaryRows()),
        t('2. Class comparison', classRows()),
        t('3. Attendance by date', dayRows()),
        ...CATS.filter(([k]) => an.counts[k]).map(([k, ic, l], i) => t(`${4 + i}. ${l} — ${an.counts[k]} student${an.counts[k] === 1 ? "" : "s"} (${desc(k)})`, an.rows.filter((r) => r.cat === k).sort((a, b) => b.missed - a.missed || a.s.full_name.localeCompare(b.s.full_name)).map(pick))),
      ],
      signatures: ['Class teacher', 'Principal'],
    });
  }

  const maxDay = Math.max(1, ...(an?.byDay || []).map((x) => x.expected));
  return (
    <>
      <section className="card">
        <h2>Attendance pattern &amp; analysis</h2>
        <p className="small muted">Who comes to every class, who missed only one day, and who has stopped coming — with class comparison and day-by-day trend.</p>
        <div className="filters ap-filters">
          <label>Period<select value={kind} onChange={(e) => setKind(e.target.value)}>
            <option value="last4">Last 4 class days</option><option value="last8">Last 8 class days</option><option value="last12">Last 12 class days</option>
            <option value="month">This month</option><option value="prevmonth">Last month</option><option value="term">Last 3 months</option><option value="custom">Choose dates…</option>
          </select></label>
          {kind === 'custom' && <><label>From<input type="date" value={cFrom} max={today()} onChange={(e) => setCFrom(e.target.value)} /></label><label>To<input type="date" value={cTo} max={today()} onChange={(e) => setCTo(e.target.value)} /></label></>}
          <label>Class<select value={classId} onChange={(e) => setClassId(e.target.value)}><option value="all">All classes</option>{classes.map((c) => <option key={c.id} value={c.id}>{classTag(c)}</option>)}</select></label>
          {groups.length > 1 && <label>Group<select value={group} onChange={(e) => setGroup(e.target.value)}><option value="all">All groups</option>{groups.map((g) => <option key={g} value={g}>{g}</option>)}</select></label>}
          <label>"Late" counts as<select value={lateAs} onChange={(e) => setLateAs(e.target.value)}><option value="present">Present</option><option value="missed">Missed</option></select></label>
          <label>"Excused" counts as<select value={excusedAs} onChange={(e) => setExcusedAs(e.target.value)}><option value="skip">Not counted</option><option value="missed">Missed</option></select></label>
          <label>"Stopped coming" after<select value={stopN} onChange={(e) => setStopN(Number(e.target.value))}>{[2, 3, 4, 5, 6].map((n) => <option key={n} value={n}>{n} absences in a row</option>)}</select></label>
        </div>
        <label className="check-inline small"><input type="checkbox" checked={heldOnly} onChange={(e) => setHeldOnly(e.target.checked)} /> Only count days when the class was held (at least one student marked) — holidays are skipped</label>
        {an && (
          <div className="actions">
            <button className="btn" onClick={pdf} disabled={!an.rows.length}>⬇ Full analysis PDF</button>
            <button className="btn ghost" onClick={excel} disabled={!an.rows.length}>Excel (all sheets)</button>
          </div>
        )}
        {err && <p className="error">{err}</p>}
      </section>

      {loading || !an ? <div className="spinner" /> : (
        <>
          <section className="card">
            <div className="fin-kpis">
              <div className="fin-kpi bal"><small>Average attendance</small><b>{an.avg}%</b><i className="muted">{period}</i></div>
              <div className="fin-kpi inc"><small>Students</small><b>{an.rows.length - an.noData}</b><i className="muted">{shownClasses.length} class{shownClasses.length === 1 ? '' : 'es'}</i></div>
              <div className="fin-kpi due"><small>Class days counted</small><b>{an.usedDays.length}</b><i className="muted">{Object.entries(an.weekday).map(([w, v]) => `${w} ${Math.round(v.sum / v.n)}%`).join(' · ') || '—'}</i></div>
              <div className="fin-kpi exp"><small>Need follow-up</small><b>{an.counts.stopped + an.counts.never + an.counts.half}</b><i className="muted">stopped, never, or more than half missed</i></div>
            </div>
            <div className="ap-tiles">
              {CATS.map(([k, ic, l, , cls]) => (
                <button key={k} className={`ap-tile ${cls} ${cat === k ? 'on' : ''}`} onClick={() => setCat(k)}>
                  <small>{ic} {l}</small><b>{an.counts[k]}</b><i>{desc(k)}</i>
                  <span className="ap-bar"><span style={{ width: `${pct(an.counts[k], an.rows.length - an.noData)}%` }} /></span>
                </button>
              ))}
            </div>
            {an.noData > 0 && <p className="small muted">{an.noData} student{an.noData === 1 ? ' was' : 's were'} added after this period or their class had no class days — not counted.</p>}
          </section>

          <section className="card">
            <div className="row-between">
              <h3>{CAT[cat][1]} {CAT[cat][2]} — {list.length} student{list.length === 1 ? '' : 's'} <span className="small muted">({desc(cat)})</span></h3>
              <input type="search" placeholder="Search student…" value={q} onChange={(e) => setQ(e.target.value)} />
            </div>
            {!list.length ? <p className="muted">No students in this group. 👍</p> : (
              <div className="table-wrap">
                <table className="table ap-table">
                  <thead><tr><th>Student</th><th>Class</th><th>Class days ({an.usedDays.length ? `${short(an.usedDays[0])} – ${short(an.usedDays[an.usedDays.length - 1])}` : ''})</th><th className="num">Attended</th><th className="num">Missed</th><th className="num">%</th><th>{cat === 'full' ? 'Streak' : cat === 'one' ? 'Day missed' : cat === 'stopped' || cat === 'never' ? 'Last came' : 'Days missed'}</th><th /></tr></thead>
                  <tbody>
                    {list.map((r) => {
                      const wa = whatsappLink(r.s.whatsapp || r.s.guardian_phone, msgFor(r));
                      return (
                        <tr key={r.s.id}>
                          <td><b>{r.s.full_name}</b><div className="small muted">{r.s.student_code}</div></td>
                          <td className="small">{classTag(r.klass)}</td>
                          <td><span className="ap-dots">{r.seq.map((x) => <span key={x.d} className={`d-${x.st}`} title={`${formatDate(x.d)}: ${x.st === 'none' ? 'not marked' : x.st}`}>{LETTER[x.st]}</span>)}</span></td>
                          <td className="num">{r.attended}/{r.n}</td>
                          <td className="num">{r.missed}</td>
                          <td className="num"><b className={r.pct < 75 ? 'low' : ''}>{r.pct}%</b></td>
                          <td className="small">
                            {cat === 'full' ? <span className="fpill ok">{r.streak} in a row</span>
                              : cat === 'stopped' ? <>{r.lastCame ? short(r.lastCame) : '—'} · <b className="low">{r.trail} absent in a row</b></>
                              : cat === 'never' ? '— never this period'
                              : r.missedList.map((x) => short(x.d)).join(', ')}
                          </td>
                          <td>{wa ? <a className="btn whatsapp small" target="_blank" rel="noreferrer" href={wa}>{cat === 'full' ? 'WhatsApp ✨' : 'WhatsApp'}</a> : <span className="small muted">no phone</span>}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
            <p className="small muted">P = present · L = late · A = absent · E = excused · <b>·</b> = not marked (counted as absent).</p>
          </section>

          <section className="card">
            <h3>Class comparison</h3>
            <div className="table-wrap">
              <table className="table">
                <thead><tr><th>Class</th><th className="num">Students</th><th className="num">Class days</th><th className="num">Average</th>{CATS.map(([k, ic, l]) => <th key={k} className="num" title={l}>{ic} {l.split(' ').slice(0, 2).join(' ')}</th>)}</tr></thead>
                <tbody>
                  {an.byClass.sort((a, b) => b.avg - a.avg).map((x) => (
                    <tr key={x.k.id}><td className="nowrap">{classTag(x.k)}</td><td className="num">{x.students}</td><td className="num">{x.held}</td>
                      <td className="num"><span className="ap-avg"><span style={{ width: `${x.avg}%` }} className={x.avg < 75 ? 'lo' : ''} /></span> <b>{x.avg}%</b></td>
                      {CATS.map(([k]) => <td key={k} className="num">{x[k] || <span className="muted">0</span>}</td>)}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          <section className="card">
            <h3>Attendance by class day</h3>
            {!an.byDay.length ? <p className="muted">No class days with marks in this period.</p> : (
              <div className="ap-days">
                {an.byDay.map((x) => (
                  <div key={x.d} className="ap-day" title={`${formatDate(x.d)} — present ${x.present}, late ${x.late}, excused ${x.excused}, absent ${x.absent}`}>
                    <em>{x.pct}%</em>
                    <div className="ap-stack" style={{ height: `${(x.expected / maxDay) * 100}%` }}>
                      <span className="s-a" style={{ flex: x.absent }} /><span className="s-e" style={{ flex: x.excused }} /><span className="s-l" style={{ flex: x.late }} /><span className="s-p" style={{ flex: x.present }} />
                    </div>
                    <small>{short(x.d)}</small>
                  </div>
                ))}
              </div>
            )}
            <p className="small muted"><span className="lg s-p" /> Present <span className="lg s-l" /> Late <span className="lg s-e" /> Excused <span className="lg s-a" /> Absent / not marked</p>
          </section>

          <section className="card">
            <h3>Missed the most</h3>
            <div className="table-wrap">
              <table className="table">
                <thead><tr><th>#</th><th>Student</th><th>Class</th><th className="num">Missed</th><th className="num">%</th><th className="num">Longest absence</th><th>Pattern</th></tr></thead>
                <tbody>
                  {[...an.rows].filter((r) => r.missed > 0).sort((a, b) => b.missed - a.missed || a.pct - b.pct).slice(0, 10).map((r, i) => (
                    <tr key={r.s.id}><td>{i + 1}</td><td><b>{r.s.full_name}</b> <span className="small muted">{r.s.student_code}</span></td><td className="small">{classTag(r.klass)}</td><td className="num">{r.missed}/{r.n}</td><td className="num">{r.pct}%</td><td className="num">{r.longest} in a row</td><td><span className={`fpill ${CAT[r.cat]?.[4]}`}>{CAT[r.cat]?.[2]}</span></td></tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </>
      )}
    </>
  );
}
