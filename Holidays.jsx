// Holidays: mark a date (or a period) as "no class". Nobody is counted absent on a
// holiday and no absence reminders are made. Staff pay: see Staff payments → Pay settings.
import { useState } from 'react';
import { formatDate, today, holidayOn, holidayDeducts } from './util.js';
import { getSettings, saveSettings, useSettings } from './settings.js';

const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const list = () => (Array.isArray(getSettings().holidays) ? getSettings().holidays : []);
async function save(next) {
  try { await saveSettings({ holidays: [...next].sort((a, b) => a.date.localeCompare(b.date)) }); return ''; }
  catch (e) { return /holidays/.test(e.message || '') ? 'Holidays need a database update: run update-33.sql in Supabase → SQL Editor, then try again.' : e.message || String(e); }
}

// Shown under the date on the attendance pages.
export function HolidayBar({ date, admin, onHoliday }) {
  useSettings();
  const [err, setErr] = useState('');
  const [note, setNote] = useState('');
  const [asking, setAsking] = useState(false);
  const [open, setOpen] = useState(false);
  const h = holidayOn(date);
  async function add() { const e = await save([...list().filter((x) => x.date !== date), { date, note: note.trim() || 'Holiday' }]); setErr(e); if (!e) onHoliday?.(); setAsking(false); setNote(''); }
  async function remove(d) { setErr(await save(list().filter((x) => x.date !== d))); }
  return (
    <div className="holiday-wrap">
      {h ? (
        <div className="holiday-bar">
          <span className="hb-icon">🏖</span>
          <div><b>{formatDate(date)} is a holiday — {h.note}</b><div className="small">No class: nobody is counted absent and no absence reminders are made. {holidayDeducts() ? 'Staff on fixed monthly pay are paid one class less for this holiday.' : 'Staff pay is not reduced for this holiday.'}</div></div>
          {admin && <button className="btn ghost small" onClick={() => remove(date)}>Not a holiday</button>}
        </div>
      ) : admin && (
        asking ? (
          <div className="holiday-ask">
            <input autoFocus value={note} placeholder="Reason, e.g. National Day, school break" onChange={(e) => setNote(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && add()} />
            <button className="btn small" onClick={add}>Mark {formatDate(date)} as holiday</button>
            <button className="btn ghost small" onClick={() => setAsking(false)}>Cancel</button>
          </div>
        ) : (
          <div className="holiday-actions">
            <button className="btn small holiday-btn" onClick={() => setAsking(true)}>🏖 Mark {formatDate(date)} as holiday</button>
            <button className="link small" onClick={() => setOpen(!open)}>{open ? 'Hide holidays' : `All holidays (${list().length})`}</button>
          </div>
        )
      )}
      {admin && open && !h && <HolidayList onError={setErr} />}
      {err && <p className="error">{err}</p>}
    </div>
  );
}

// List of holidays + add a whole period (e.g. a school break)
export function HolidayList({ onError }) {
  useSettings();
  const [from, setFrom] = useState(today());
  const [to, setTo] = useState(today());
  const [note, setNote] = useState('');
  const all = list();
  async function addPeriod() {
    const days = [];
    for (let d = new Date(from + 'T00:00:00'); iso(d) <= to && days.length < 120; d.setDate(d.getDate() + 1)) days.push(iso(d));
    const n = note.trim() || 'Holiday';
    onError(await save([...all.filter((x) => !days.includes(x.date)), ...days.map((date) => ({ date, note: n }))]));
    setNote('');
  }
  // show periods together: consecutive dates with the same reason
  const groups = [];
  for (const x of all) {
    const g = groups[groups.length - 1];
    const prev = g && new Date(g.to + 'T00:00:00'); if (prev) prev.setDate(prev.getDate() + 1);
    if (g && g.note === x.note && iso(prev) === x.date) g.to = x.date; else groups.push({ from: x.date, to: x.date, note: x.note });
  }
  return (
    <div className="holiday-list">
      <div className="filters">
        <label>From<input type="date" value={from} onChange={(e) => { setFrom(e.target.value); if (e.target.value > to) setTo(e.target.value); }} /></label>
        <label>To<input type="date" value={to} min={from} onChange={(e) => setTo(e.target.value)} /></label>
        <label>Reason<input value={note} placeholder="e.g. Winter break" onChange={(e) => setNote(e.target.value)} /></label>
        <button className="btn small" onClick={addPeriod}>Add holiday{from !== to ? ' period' : ''}</button>
      </div>
      {!groups.length ? <p className="small muted">No holidays yet.</p> : (
        <ul>
          {groups.map((g) => (
            <li key={g.from}>
              <b>{g.from === g.to ? formatDate(g.from) : `${formatDate(g.from)} – ${formatDate(g.to)}`}</b> · {g.note}{' '}
              <button className="link small" onClick={async () => onError(await save(all.filter((x) => !(x.date >= g.from && x.date <= g.to && x.note === g.note))))}>remove</button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
