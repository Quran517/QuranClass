// Check attendance for one class day or a range of class days and mark every
// student who was NOT marked (present / late / excused / absent) as ABSENT.
// Existing marks are never changed.
import { useState } from 'react';
import { supabase } from './supabase.js';
import { fetchAllRows } from './data.js';
import { formatDate, today, classTag, isClassDay } from './util.js';
import { getSettings } from './settings.js';

const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
function daysBetween(from, to, classDays) {
  const out = [];
  const end = to > today() ? today() : to;
  for (let d = new Date(from + 'T00:00:00'); iso(d) <= end; d.setDate(d.getDate() + 1)) {
    if (isClassDay(iso(d), classDays)) out.push(iso(d));
  }
  return out;
}

export default function MarkAbsent({ profile, classes, date, onDone }) {
  const [from, setFrom] = useState(date);
  const [to, setTo] = useState(date);
  const [heldOnly, setHeldOnly] = useState(true);
  const [plan, setPlan] = useState(null); // { groups: [{ day, klass, students }], total }
  const [busy, setBusy] = useState('');
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');
  const [open, setOpen] = useState(false);

  async function check() {
    setErr(''); setMsg(''); setPlan(null);
    if (from > to) return setErr('The "from" date is after the "to" date.');
    const days = daysBetween(from, to, getSettings().class_days);
    if (!days.length) return setErr('There are no class days in this period (see Settings → class days), or the dates are in the future.');
    setBusy('Checking…');
    try {
      const ids = classes.map((c) => c.id);
      const [students, marks] = await Promise.all([
        fetchAllRows(() => supabase.from('students').select('id, full_name, student_code, class_id, created_at').in('class_id', ids).eq('status', 'approved').order('full_name')),
        fetchAllRows(() => supabase.from('attendance').select('student_id, class_id, att_date').in('class_id', ids).gte('att_date', days[0]).lte('att_date', days[days.length - 1])),
      ]);
      const marked = new Set(marks.map((m) => `${m.student_id}|${m.att_date}`)); // marked in any class that day
      const held = new Set(marks.map((m) => `${m.class_id}|${m.att_date}`));
      const groups = [];
      let skipped = 0;
      for (const day of days) {
        for (const c of classes) {
          const inClass = students.filter((s) => s.class_id === c.id && (!s.created_at || s.created_at.slice(0, 10) <= day));
          const missing = inClass.filter((s) => !marked.has(`${s.id}|${day}`));
          if (!missing.length) continue;
          if (heldOnly && !held.has(`${c.id}|${day}`)) { skipped += 1; continue; }
          groups.push({ day, klass: c, students: missing });
        }
      }
      setPlan({ groups, total: groups.reduce((n, g) => n + g.students.length, 0), skipped, days: days.length });
    } catch (e) { setErr(e.message || String(e)); }
    setBusy('');
  }

  async function markAbsent() {
    const rows = plan.groups.flatMap((g) => g.students.map((s) => ({
      student_id: s.id, class_id: g.klass.id, att_date: g.day, status: 'absent',
      method: 'manual', marked_by: profile.id, marked_at: new Date().toISOString(),
    })));
    setErr(''); setMsg('');
    let done = 0;
    for (let i = 0; i < rows.length; i += 300) {
      setBusy(`Marking ${Math.min(i + 300, rows.length)} of ${rows.length}…`);
      // ignoreDuplicates: a mark saved meanwhile (e.g. a late scan) is never overwritten
      const { error } = await supabase.from('attendance').upsert(rows.slice(i, i + 300), { onConflict: 'student_id,class_id,att_date', ignoreDuplicates: true });
      if (error) { setErr(error.message); break; }
      done += Math.min(300, rows.length - i);
    }
    setBusy('');
    if (done) { setMsg(`${done} student${done === 1 ? '' : 's'} marked absent. Send the absence messages from Messages → "Missed classes".`); setPlan(null); onDone?.(); }
  }

  if (!classes.length) return null;
  if (!open) {
    return (
      <section className="card mark-absent closed">
        <div className="row-between">
          <div><h3>Mark not-marked students absent</h3><p className="small muted">Checks every class and marks anyone without a mark as <b>Absent</b>. Present, late and excused marks stay as they are.</p></div>
          <button className="btn" onClick={() => { setOpen(true); setFrom(date); setTo(date); }}>Check attendance</button>
        </div>
      </section>
    );
  }
  return (
    <section className="card mark-absent">
      <div className="row-between">
        <h3>Mark not-marked students absent</h3>
        <button className="btn ghost small" onClick={() => { setOpen(false); setPlan(null); }}>Close</button>
      </div>
      <p className="small muted">Anyone who was not scanned or marked on a class day is marked <b>Absent</b>. Present, late, excused and existing absent marks are never changed. Students are only counted from the day they were added.</p>
      <div className="filters">
        <label>From<input type="date" value={from} max={today()} onChange={(e) => { setFrom(e.target.value); setPlan(null); }} /></label>
        <label>To<input type="date" value={to} max={today()} onChange={(e) => { setTo(e.target.value); setPlan(null); }} /></label>
        <label className="check-inline"><input type="checkbox" checked={heldOnly} onChange={(e) => { setHeldOnly(e.target.checked); setPlan(null); }} /> Only days when the class was held (at least one student marked) — skips holidays</label>
        <button className="btn" onClick={check} disabled={!!busy}>{busy && !plan ? busy : 'Check'}</button>
      </div>
      {err && <p className="error">{err}</p>}
      {msg && <p className="success">{msg}</p>}
      {plan && (
        plan.total === 0 ? (
          <p className="success">Everyone is marked on {plan.days} class day{plan.days === 1 ? '' : 's'} — nothing to do.{plan.skipped ? ` (${plan.skipped} class day${plan.skipped === 1 ? '' : 's'} with no marks at all were skipped as holidays.)` : ''}</p>
        ) : (
          <>
            <div className="table-wrap">
              <table className="table">
                <thead><tr><th>Date</th><th>Class</th><th className="num">Not marked</th><th>Students</th></tr></thead>
                <tbody>
                  {plan.groups.map((g) => (
                    <tr key={g.day + g.klass.id}>
                      <td className="nowrap">{formatDate(g.day)}</td>
                      <td>{classTag(g.klass)}</td>
                      <td className="num"><b>{g.students.length}</b></td>
                      <td className="small">{g.students.map((s) => s.full_name).join(', ')}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {plan.skipped > 0 && <p className="small muted">{plan.skipped} class day{plan.skipped === 1 ? '' : 's'} with no marks at all were left out (holiday or class not held). Untick the box above to include them.</p>}
            <div className="actions">
              <button className="btn maroon" onClick={markAbsent} disabled={!!busy}>{busy || `Mark ${plan.total} as absent`}</button>
              <button className="btn ghost" onClick={() => setPlan(null)} disabled={!!busy}>Cancel</button>
            </div>
          </>
        )
      )}
    </section>
  );
}
