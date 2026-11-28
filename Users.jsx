import { useEffect, useMemo, useState } from 'react';
import { supabase } from './supabase.js';
import { useQuery } from './data.js';
import { formatDate, whatsappLink, realEmail, cleanUsername, USERNAME_RULE, usernameError, classTag } from './util.js';
import { downloadExcel, downloadPdf } from './exports.js';
import Modal from './Modal.jsx';
import { getSettings, useSettings } from './settings.js';
import { staffTypes, staffType, typeName, newTypeKey, saveStaffTypes } from './usertypes.js';
import { AREAS, roleLabel } from './perms.js';

// 0551234567 style: digits only, Saudi numbers start with 0
function localPhone(p) {
  let d = String(p || '').replace(/\D/g, '');
  if (d.startsWith('00')) d = d.slice(2);
  if (d.startsWith('966') && d.length === 12) d = '0' + d.slice(3);
  if (d.length === 9 && d.startsWith('5')) d = '0' + d;
  return d.length >= 7 ? d : '';
}

function makePassword() {
  const words = ['Noor', 'Huda', 'Iqra', 'Sabr', 'Ilm', 'Amal', 'Rahma', 'Taqwa'];
  return words[Math.floor(Math.random() * words.length)] + (1000 + Math.floor(Math.random() * 9000));
}

function loginMessage({ full_name, email, password, role, staff_code, student_code, phone, username }) {
  const id = staff_code || student_code;
  return (
    `Assalamu Alaikum ${full_name || ''},\n\n` +
    `Your ${getSettings().school_name} ${role === "assistant" ? "Admin assistant" : role} login is ready.\n` +
    `Website: ${window.location.origin}\n` +
    (username ? `Username: ${username}\n` : '') +
    (id ? `User ID: ${id}\n` : '') +
    (realEmail(email) ? `Email: ${email}\n` : '') +
    `Sign in with your ${[username && 'username', id && 'User ID', phone && 'phone number', realEmail(email) && 'email'].filter(Boolean).join(' or ')}.\n` +
    `Password: ${password}\n\n` +
    `Please sign in and change your password under "Account".`
  );
}

export default function Users({ me }) {
  const list = useQuery(() => supabase.from('profiles').select('*').order('created_at', { ascending: false }));
  const [showInactive, setShowInactive] = useState(false);
  const [typesOpen, setTypesOpen] = useState(false);
  useSettings(); // re-draw when the user types change
  const linked = useQuery(() => supabase.from('students').select('profile_id, student_code, full_name, guardian_phone, whatsapp').not('profile_id', 'is', null));
  const studentCode = Object.fromEntries((linked.data || []).map((s) => [s.profile_id, s.student_code]));
  const freeStudents = useQuery(() =>
    supabase.from('students').select('id, full_name, student_code, email, guardian_name, guardian_phone, whatsapp, class_id, status, date_of_birth')
      .is('profile_id', null).neq('status', 'rejected').order('full_name'));
  const [q, setQ] = useState('');
  const [role, setRole] = useState('');
  const [err, setErr] = useState('');
  const [saved, setSaved] = useState('');
  const [creating, setCreating] = useState(null);   // form state or null
  const [created, setCreated] = useState(null);     // result to show
  const [resetting, setResetting] = useState(null); // profile
  const [busy, setBusy] = useState(false);
  const [access, setAccess] = useState(null); // { profile, picked: Set }
  const [kids, setKids] = useState(null);     // parent profile whose children are shown
  const [bulk, setBulk] = useState(false);    // create many student logins
  const [families, setFamilies] = useState(false); // one parent login per guardian phone
  const allStudents = useQuery(() => supabase.from('students').select('id, full_name, student_code, guardian_name, guardian_phone, whatsapp, email').neq('status', 'rejected').order('full_name'));
  const classList = useQuery(() => supabase.from('classes').select('id, name, group_name').order('name'));
  const pendingLinks = useQuery(() => supabase.from('parent_links').select('id, parent_id').eq('verified', false));
  const meAdmin = me.role === 'admin';

  async function saveAccess() {
    setBusy(true); setErr(''); setSaved('');
    const permissions = AREAS.map(([k]) => k).filter((k) => access.picked.has(k));
    const { error } = await supabase.from('profiles').update({ permissions }).eq('id', access.profile.id);
    setBusy(false);
    if (error) {
      setErr(/permissions/.test(error.message) ? 'Access settings are not installed yet. Run update-8.sql in Supabase → SQL Editor.' : error.message);
      return;
    }
    setSaved(`Access updated for ${access.profile.full_name || access.profile.email}.`);
    setAccess(null);
    list.reload();
  }

  async function changeRole(p, choice) {
    setErr(''); setSaved('');
    if (p.id === me.id && choice !== 'admin' && !window.confirm('You are removing your own admin access. Continue?')) return;
    const t = staffType(choice);
    const newRole = t ? 'teacher' : choice;
    const update = { role: newRole };
    if (meAdmin && newRole === 'teacher') {
      update.staff_title = t ? t.key : null;
      if (t) update.permissions = t.perms || [];
      else if (p.staff_title) update.permissions = [];
    }
    let { error } = await supabase.from('profiles').update(update).eq('id', p.id);
    if (error && /staff_title/.test(error.message)) {
      setErr('This user type needs a database update. Run update-30.sql in Supabase → SQL Editor.');
      return;
    }
    if (error) setErr(/last admin/.test(error.message) ? 'This is the last admin — make someone else admin first.' : error.message);
    else { setSaved(`${p.full_name || p.email} is now ${t ? t.name : { student: 'a Student', parent: 'a Parent', teacher: 'a Teacher', admin: 'an Admin' }[newRole] || newRole}.`); list.reload(); }
  }

  // Existing student logins without a username: let them sign in with the parent's mobile number.
  const studentProfiles = new Map((list.data || []).filter((p) => p.role === 'student').map((p) => [p.id, p]));
  const noPhoneLogin = (linked.data || []).filter((s) => studentProfiles.get(s.profile_id) && !studentProfiles.get(s.profile_id).username && localPhone(s.guardian_phone || s.whatsapp));
  async function phoneUsernames() {
    if (!window.confirm(`Let ${noPhoneLogin.length} students sign in with their parent's mobile number? Brothers and sisters get -2, -3 after the number. Their passwords do not change.`)) return;
    setBusy(true); setErr(''); setSaved('');
    let ok = 0;
    for (const s of noPhoneLogin) {
      const mobile = localPhone(s.guardian_phone || s.whatsapp);
      for (let n = 1; n <= 9; n++) {
        const { error } = await supabase.from('profiles').update({ username: n === 1 ? mobile : `${mobile}-${n}` }).eq('id', s.profile_id);
        if (!error) { ok++; break; }
        if (!/unique|duplicate|already/i.test(error.message)) { setErr(error.message); break; }
      }
    }
    setBusy(false); setSaved(`${ok} students can now sign in with their parent's mobile number (see the Username column).`); list.reload();
  }

  // Deactivate: the person cannot sign in, but nothing is deleted; Reactivate undoes it
  async function setActive(p, on) {
    if (!on && !window.confirm(`Deactivate ${p.full_name || p.email}? They will not be able to sign in until you reactivate them. Nothing is deleted.`)) return;
    setErr(''); setSaved(''); setBusy(true);
    const { error } = await supabase.rpc('admin_set_active', { p_user: p.id, p_active: on });
    setBusy(false);
    if (error) setErr(/admin_set_active|schema cache/.test(error.message) ? 'Deactivating needs a database update — run update-29.sql in Supabase → SQL Editor.' : error.message);
    else { setSaved(`${p.full_name || p.email} is now ${on ? 'active again' : 'deactivated'}.`); setResetting(null); list.reload(); }
  }

  async function removeLogin(p) {
    if (!window.confirm(`Delete the login for ${p.full_name || p.email}? They will no longer be able to sign in. Student records and attendance are kept.`)) return;
    const { error } = await supabase.rpc('admin_delete_user', { p_user: p.id });
    if (error) setErr(error.message); else { setResetting(null); list.reload(); freeStudents.reload(); }
  }

  function openCreate(roleDefault = 'teacher') {
    setCreated(null); setErr('');
    setCreating({ full_name: '', email: '', phone: '', role: roleDefault, password: makePassword(), student_id: '', children: [] });
  }

  function pickChild(id, on) {
    const s = (allStudents.data || []).find((x) => x.id === id);
    const children = on ? [...creating.children, id] : creating.children.filter((x) => x !== id);
    const first = !creating.children.length && on && s;
    setCreating({
      ...creating, children,
      full_name: first && !creating.full_name ? s.guardian_name || '' : creating.full_name,
      phone: first && !creating.phone ? s.guardian_phone || s.whatsapp || '' : creating.phone,
    });
  }

  function pickStudent(id) {
    const s = (freeStudents.data || []).find((x) => x.id === id);
    setCreating({
      ...creating,
      student_id: id,
      full_name: s ? s.full_name : creating.full_name,
      email: s?.email || creating.email,
      phone: s ? (s.whatsapp || s.guardian_phone || '') : creating.phone,
    });
  }

  async function create(e) {
    e.preventDefault();
    setBusy(true); setErr('');
    const c = creating;
    let { data, error } = await supabase.rpc('admin_create_user', {
      p_email: c.email, p_password: c.password, p_full_name: c.full_name, p_phone: c.phone || null,
      p_role: staffType(c.role) ? 'teacher' : c.role,
      p_student_id: c.role === 'student' && c.student_id ? c.student_id : c.role === 'parent' && c.children[0] ? c.children[0] : null,
    });
    if (!error && c.role === 'parent' && c.children.length > 1) {
      const { error: e4 } = await supabase.from('parent_links').insert(c.children.slice(1).map((sid) => ({ parent_id: data.id, student_id: sid, verified: true })));
      if (e4) error = { message: `Login created, but not all children were linked: ${e4.message}` };
    }
    if (!error && c.role !== 'student' && c.gender) {
      const { error: eg } = await supabase.from('profiles').update({ gender: c.gender }).eq('id', data.id);
      if (eg && !/gender/.test(eg.message)) error = { message: `Login created, but gender not saved: ${eg.message}` };
    }
    if (!error && staffType(c.role)) {
      const t = staffType(c.role);
      const { error: e6 } = await supabase.from('profiles').update({ staff_title: t.key, permissions: t.perms || [] }).eq('id', data.id);
      if (e6) error = { message: /staff_title/.test(e6.message) ? `Login created as Teacher. Run update-30.sql in Supabase to use the "${t.name}" type, then change the type under Users.` : e6.message };
    }
    if (!error && cleanUsername(c.username)) {
      const u = cleanUsername(c.username);
      const { error: e3 } = USERNAME_RULE.test(u)
        ? await supabase.from('profiles').update({ username: u }).eq('id', data.id)
        : { error: { message: 'profiles_username_format' } };
      if (e3) error = { message: `Login created, but the username was not saved: ${usernameError(e3)} Set it with the Login button.` };
    }
    setBusy(false);
    if (error) {
      setErr(error.message.includes('admin_create_user')
        ? 'The database update has not been installed yet. Run update-5.sql in Supabase → SQL Editor.'
        : error.message);
      return;
    }
    setCreated({ ...c, username: cleanUsername(c.username) || null, email: data.email, staff_code: data.staff_code, student_code: data.student_code });
    linked.reload();
    setCreating(null);
    list.reload(); freeStudents.reload();
  }

  async function saveDetails(e) {
    e.preventDefault();
    setErr(''); setSaved('');
    const f = new FormData(e.target);
    const u = cleanUsername(f.get('username'));
    if (u && !USERNAME_RULE.test(u)) { setErr('Username can only use letters, numbers and . _ + - (3 to 40 characters, no spaces).'); return; }
    const values = {
      p_user: resetting.id,
      p_full_name: (f.get('full_name') || '').trim(),
      p_phone: (f.get('phone') || '').trim(),
      p_email: (f.get('email') || '').trim(),
      p_username: u,
      p_staff_code: (f.get('staff_code') || '').trim(),
    };
    setBusy(true);
    let { error } = await supabase.rpc('admin_update_user', values);
    let note = '';
    if (error && /admin_update_user/.test(error.message)) {
      // update-13 not installed yet: save what we can directly
      ({ error } = await supabase.from('profiles').update({ full_name: values.p_full_name, phone: values.p_phone || null, username: u || null }).eq('id', resetting.id));
      note = ' (Name, phone and username only — run update-13.sql in Supabase to also change email and ID.)';
    }
    if (!error && f.has('gender') && (f.get('gender') || null) !== (resetting.gender || null)) {
      const { error: eg } = await supabase.from('profiles').update({ gender: f.get('gender') || null }).eq('id', resetting.id);
      if (eg) note += /column|schema cache/i.test(eg.message) ? ` (Gender not saved — run update-26.sql in Supabase, then refresh this page. Details: ${eg.message})` : ` (Gender not saved: ${eg.message})`;
    }
    setBusy(false);
    if (error) { setErr(usernameError(error)); return; }
    setSaved('Details saved.' + note);
    setResetting({ ...resetting, gender: f.has('gender') ? f.get('gender') || null : resetting.gender, full_name: values.p_full_name || resetting.full_name, phone: values.p_phone, email: values.p_email || resetting.email, username: u || null, staff_code: values.p_staff_code.toUpperCase() || resetting.staff_code });
    list.reload();
  }

  async function resetPassword(e) {
    e.preventDefault();
    const password = new FormData(e.target).get('password');
    setBusy(true); setErr('');
    const { error } = await supabase.rpc('admin_set_password', { p_user: resetting.id, p_password: password });
    setBusy(false);
    if (error) { setErr(error.message); return; }
    setCreated({ full_name: resetting.full_name, username: resetting.username, email: resetting.email, password, role: resetting.role, staff_code: resetting.staff_code, student_code: studentCode[resetting.id], reset: true, phone: resetting.phone });
    setResetting(null);
  }

  const nInactive = (list.data || []).filter((p) => p.active === false).length;
  const rows = (list.data || []).filter((p) =>
    (!role || p.role === role) &&
    (showInactive ? p.active === false : p.active !== false) &&
    (!q || `${p.full_name} ${p.email} ${p.phone} ${p.username || ''} ${p.staff_code || ''} ${studentCode[p.id] || ''}`.toLowerCase().includes(q.toLowerCase()))
  );

  return (
    <section className="card">
      <div className="row-between">
        <h2>Users &amp; logins</h2>
        <div className="actions">
          <button className="btn" onClick={() => openCreate('teacher')}>+ Create teacher login</button>
          <button className="btn ghost" onClick={() => openCreate('student')}>+ Create student login</button>
          <button className="btn ghost" onClick={() => openCreate('parent')}>+ Create parent login</button>
          {noPhoneLogin.length > 0 && (
            <button className="btn ghost" onClick={phoneUsernames} disabled={busy}>Parent mobile as sign-in for {noPhoneLogin.length} student login{noPhoneLogin.length === 1 ? '' : 's'}</button>
          )}
          {meAdmin && <button className="btn ghost" onClick={() => setTypesOpen(true)}>⚙ User types</button>}
          <button className="btn ghost" onClick={() => setFamilies(true)}>+ Family logins (one per phone number)</button>
          {(freeStudents.data || []).length > 0 && (
            <button className="btn ghost" onClick={() => setBulk(true)}>+ Student / family logins for many</button>
          )}
        </div>
      </div>
      <p className="muted small">
        Create logins here: they work straight away and no email is sent. Email is optional — people can sign in with their User ID (TC… / QC…) or phone number. Teachers get a Teacher ID automatically.
        Then assign each teacher a class under <b>Classes</b>.
      </p>
      <div className="filters">
        <input placeholder="Search name, email, phone, ID…" value={q} onChange={(e) => setQ(e.target.value)} />
        {nInactive > 0 && <label className="inline small"><input type="checkbox" checked={showInactive} onChange={(e) => setShowInactive(e.target.checked)} /> Show deactivated ({nInactive})</label>}
        <select value={role} onChange={(e) => setRole(e.target.value)}>
          <option value="">All roles</option>
          <option value="student">Students</option>
          <option value="teacher">Teachers</option>
          <option value="parent">Parents</option>
          <option value="admin">Admins</option>
        </select>
      </div>
      {(pendingLinks.data || []).length > 0 && (
        <p className="notice-line"><b>{pendingLinks.data.length}</b> parent link request(s) to verify. Open the parent's <b>Children</b> button below (filter: Parents).</p>
      )}
      {(err || list.error) && !creating && !resetting && <p className="error">{err || list.error}</p>}
      {saved && <p className="success">{saved}</p>}

      {list.loading ? <div className="spinner" /> : (
        <div className="table-wrap">
          <table>
            <thead><tr><th>Name</th><th>ID</th><th>Contact</th><th>Joined</th><th>Role</th><th></th></tr></thead>
            <tbody>
              {rows.map((p) => {
                const wa = whatsappLink(p.phone, `Assalamu Alaikum ${p.full_name || ''},`);
                return (
                  <tr key={p.id} className={p.active === false ? 'inactive-row' : ''}>
                    <td>{p.full_name || <span className="muted">—</span>}{p.id === me.id && <span className="small muted"> (you)</span>}{p.active === false && <span className="fpill no"> Inactive</span>}<div className="small muted">{roleLabel(p)}{p.gender ? ` · ${p.gender === 'female' ? 'Female' : 'Male'}` : ''}{p.username ? ` · @${p.username}` : ''}</div></td>
                    <td className="nowrap"><b>{p.staff_code || studentCode[p.id] || <span className="muted">—</span>}</b></td>
                    <td className="small">{realEmail(p.email) || <span className="muted">no email</span>}<br />{p.phone}{wa && <> · <a href={wa} target="_blank" rel="noreferrer">WhatsApp</a></>}</td>
                    <td className="small nowrap">{formatDate(p.created_at)}</td>
                    <td>
                      <select value={p.role === 'teacher' && p.staff_title ? p.staff_title : p.role} disabled={!meAdmin && (p.role === 'admin' || p.id === me.id)}
                        onChange={(e) => changeRole(p, e.target.value)} aria-label={`Role for ${p.full_name || p.email}`}>
                        <option value="student">Student</option>
                        <option value="parent">Parent</option>
                        <option value="teacher">Teacher</option>
                        {staffTypes().filter((t) => meAdmin || p.staff_title === t.key).map((t) => <option key={t.key} value={t.key}>{t.name}</option>)}
                        {(meAdmin || p.role === 'admin') && <option value="admin">Admin</option>}
                      </select>
                      {p.role === 'teacher' && (p.permissions || []).length > 0 && (
                        <div className="small muted">+ {p.permissions.map((k) => AREAS.find(([a]) => a === k)?.[1] || k).join(', ')}</div>
                      )}
                    </td>
                    <td className="nowrap">
                      {p.role === 'parent' && (
                        <button className="btn small ghost" onClick={() => { setErr(''); setKids(p); }}>
                          Children{(pendingLinks.data || []).some((l) => l.parent_id === p.id) ? ' •' : ''}
                        </button>
                      )}{' '}
                      {meAdmin && p.role === 'teacher' && (
                        <button className="btn small ghost" onClick={() => { setErr(''); setAccess({ profile: p, picked: new Set(p.permissions || []) }); }}>Access</button>
                      )}{' '}
                      {(meAdmin || p.role !== 'admin') && (
                        <button className="btn small ghost" onClick={() => { setErr(''); setSaved(''); setResetting(p); }}>Edit</button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {creating && (
        <Modal title={{ student: 'Create student login', parent: 'Create parent login', admin: 'Create admin login' }[creating.role] || (staffType(creating.role) ? `Create ${staffType(creating.role).name} login` : 'Create teacher login')} onClose={() => setCreating(null)}>
          <form className="form-grid" onSubmit={create}>
            <label>Login type
              <select value={creating.role} onChange={(e) => setCreating({ ...creating, role: e.target.value })}>
                <option value="teacher">Teacher</option>
                {meAdmin && staffTypes().map((t) => <option key={t.key} value={t.key}>{t.name}</option>)}
                <option value="student">Student</option>
                <option value="parent">Parent</option>
                {meAdmin && <option value="admin">Admin</option>}
              </select>
            </label>
            {staffType(creating.role) && !staffType(creating.role).builtin && (
              <p className="span2 small notice-inline">A <b>{staffType(creating.role).name}</b> gets this access: {(staffType(creating.role).perms || []).map((k) => AREAS.find(([a]) => a === k)?.[1] || k).join(', ') || 'their own classes only'}. Change it under <b>User types</b>.</p>
            )}
            {creating.role === 'accountant' && (
              <p className="span2 small notice-inline">The <b>Treasurer / accountant</b> sees only the Finance pages: income & expenses, fees & collection, staff payments, budget and finance reports. The admin keeps full control.</p>
            )}
            {creating.role === 'principal' && (
              <p className="span2 small notice-inline">The <b>Principal</b> reviews, approves, rejects and issues certificates, and finalizes and publishes results. Adjust later with <b>Access</b>.</p>
            )}
            {creating.role === 'parent' && (
              <div className="span2 field">
                <span className="field-label">Children of this parent ({creating.children.length}) — tick one or more</span>
                <div className="pick-list short">
                  {(allStudents.data || []).map((s) => (
                    <label key={s.id} className="pick-row">
                      <input type="checkbox" checked={creating.children.includes(s.id)} onChange={(e) => pickChild(s.id, e.target.checked)} />
                      <span>{s.full_name} <span className="small muted">{s.student_code}{s.guardian_name ? ` · guardian ${s.guardian_name}` : ''}</span></span>
                    </label>
                  ))}
                </div>
                <span className="small muted">Links made here are verified. The parent signs in with their Parent ID (PR…) or phone.</span>
              </div>
            )}
            {creating.role === 'assistant' && (
              <p className="span2 small notice-inline">An <b>Admin assistant</b> can use everything except <b>Users</b> and <b>Settings</b>. You can adjust this later with the <b>Access</b> button.</p>
            )}
            {creating.role === 'student' ? (
              <label>Link to student record
                <select value={creating.student_id} onChange={(e) => pickStudent(e.target.value)}>
                  <option value="">— none (they will fill the admission form) —</option>
                  {(freeStudents.data || []).map((s) => <option key={s.id} value={s.id}>{s.full_name} ({s.student_code})</option>)}
                </select>
              </label>
            ) : <div />}
            <label>Full name *<input required value={creating.full_name} onChange={(e) => setCreating({ ...creating, full_name: e.target.value })} /></label>
            {creating.role !== 'student' && (
              <label>Gender
                <select value={creating.gender || ''} onChange={(e) => setCreating({ ...creating, gender: e.target.value })}>
                  <option value="">Not set</option>
                  <option value="male">Male</option>
                  <option value="female">Female</option>
                </select>
              </label>
            )}
            <label>Mobile / WhatsApp<input inputMode="tel" placeholder="05xxxxxxxx" value={creating.phone} onChange={(e) => setCreating({ ...creating, phone: e.target.value })} /></label>
            <label>Username (optional)<input autoCapitalize="none" placeholder="e.g. their phone number" value={creating.username || ''} onChange={(e) => setCreating({ ...creating, username: e.target.value })} /></label>
            <label>Email (optional)<input type="email" placeholder="leave empty to sign in with ID / phone" value={creating.email} onChange={(e) => setCreating({ ...creating, email: e.target.value })} /></label>
            <label>Starting password *
              <div className="input-row">
                <input required minLength={6} value={creating.password} onChange={(e) => setCreating({ ...creating, password: e.target.value })} />
                <button type="button" className="btn small ghost" onClick={() => setCreating({ ...creating, password: makePassword() })}>New</button>
              </div>
            </label>
            {err && <p className="error span2">{err}</p>}
            <div className="span2"><button className="btn" disabled={busy}>{busy ? 'Creating…' : 'Create login'}</button></div>
          </form>
        </Modal>
      )}

      {resetting && (
        <Modal title={`Edit ${resetting.full_name || 'user'}`} onClose={() => setResetting(null)}>
          <form className="form-grid" onSubmit={saveDetails} key={resetting.id + (resetting.username || '') + (resetting.staff_code || '')}>
            <label>Full name *<input name="full_name" required defaultValue={resetting.full_name || ''} /></label>
            <label>Mobile / WhatsApp<input name="phone" inputMode="tel" defaultValue={resetting.phone || ''} placeholder="05xxxxxxxx" /></label>
            <label>Username (can be their phone number)
              <div className="input-row">
                <input name="username" defaultValue={resetting.username || ''} autoCapitalize="none" placeholder="e.g. 0551234567" />
                <button type="button" className="btn ghost small" onClick={(ev) => { const fm = ev.currentTarget.form; fm.username.value = (fm.phone.value || '').replace(/\s+/g, ''); }}>Use phone</button>
              </div>
            </label>
            <label>Email (optional)<input name="email" type="email" defaultValue={realEmail(resetting.email)} placeholder="leave empty for ID / phone sign-in" /></label>
            {(resetting.role === 'teacher' || resetting.role === 'admin') && (
              <label>Staff ID<input name="staff_code" defaultValue={resetting.staff_code || ''} placeholder="TC1001" style={{ textTransform: 'uppercase' }} /></label>
            )}
            {(resetting.role === 'teacher' || resetting.role === 'admin' || resetting.role === 'parent') && (
              <label>Gender
                <select name="gender" defaultValue={resetting.gender || ''}>
                  <option value="">Not set</option>
                  <option value="male">Male</option>
                  <option value="female">Female</option>
                </select>
              </label>
            )}
            <label>User type
              <select value={resetting.role === 'teacher' && resetting.staff_title ? resetting.staff_title : resetting.role}
                disabled={!meAdmin && (resetting.role === 'admin' || resetting.id === me.id)}
                onChange={async (e) => { await changeRole(resetting, e.target.value); setResetting(null); }}>
                <option value="student">Student</option>
                <option value="parent">Parent</option>
                <option value="teacher">Teacher</option>
                        {staffTypes().filter((t) => meAdmin || resetting.staff_title === t.key).map((t) => <option key={t.key} value={t.key}>{t.name}</option>)}
                {(meAdmin || resetting.role === 'admin') && <option value="admin">Admin</option>}
              </select>
            </label>
            {saved && <p className="success span2">{saved}</p>}
            <div className="span2"><button className="btn" disabled={busy}>{busy ? 'Saving…' : 'Save details'}</button></div>
          </form>
          <hr className="sep" />
          <form className="form-grid" onSubmit={resetPassword}>
            <p className="span2 small muted">Signs in with: <b>{[resetting.username, resetting.staff_code || studentCode[resetting.id], resetting.phone, realEmail(resetting.email)].filter(Boolean).join(' / ')}</b>. To reset their password, type a new one and share it with them. No email is sent.</p>
            <label className="span2">New password *<input name="password" required minLength={6} defaultValue={makePassword()} /></label>
            {err && <p className="error span2">{err}</p>}
            <div className="span2 actions">
              <button className="btn" disabled={busy}>{busy ? 'Saving…' : 'Set new password'}</button>
              {resetting.id !== me.id && meAdmin && (resetting.active === false
                ? <button type="button" className="btn" onClick={() => setActive(resetting, true)}>Reactivate this login</button>
                : <button type="button" className="btn ghost" onClick={() => setActive(resetting, false)}>Deactivate (stop sign-in)</button>)}{' '}
              {resetting.id !== me.id && <button type="button" className="btn danger ghost" onClick={() => removeLogin(resetting)}>Delete this login</button>}
            </div>
          </form>
        </Modal>
      )}

      {kids && <ParentLinks parent={kids} students={allStudents.data || []} onClose={() => { setKids(null); pendingLinks.reload(); }} />}

      {access && (
        <Modal title={`Access for ${access.profile.full_name || access.profile.email}`} onClose={() => setAccess(null)}>
          <p className="small muted">
            Every teacher can always use <b>My Classes, Attendance, Reports and ID Cards for their own class</b>.
            Tick extra areas below to give more access. Only you (the admin) can change this.
          </p>
          <div className="access-list">
            {AREAS.map(([k, label, hint]) => (
              <label key={k} className="pick-row">
                <input type="checkbox" checked={access.picked.has(k)} onChange={(e) => {
                  const next = new Set(access.picked);
                  if (e.target.checked) next.add(k); else next.delete(k);
                  setAccess({ ...access, picked: next });
                }} />
                <span><b>{label}</b><br /><span className="small muted">{hint}</span></span>
              </label>
            ))}
          </div>
          {err && <p className="error">{err}</p>}
          <div className="actions">
            <button className="btn" disabled={busy} onClick={saveAccess}>{busy ? 'Saving…' : 'Save access'}</button>
            <button className="btn ghost" onClick={() => setAccess({ ...access, picked: new Set() })}>Untick all (own class only)</button>
          </div>
        </Modal>
      )}

      {families && (
        <BulkParentLogins students={allStudents.data || []} profiles={list.data || []} linkedStudents={linked.data || []}
          onClose={() => { setFamilies(false); list.reload(); linked.reload(); pendingLinks.reload(); }} />
      )}
      {typesOpen && <UserTypes profiles={list.data || []} onClose={() => { setTypesOpen(false); list.reload(); }} />}
      {bulk && (
        <BulkStudentLogins students={freeStudents.data || []} classes={classList.data || []}
          onClose={() => { setBulk(false); list.reload(); linked.reload(); freeStudents.reload(); }} />
      )}
      {created && (
        <Modal title={created.reset ? 'Password changed' : 'Login created'} onClose={() => setCreated(null)}>
          <dl className="details">
            <dt>Name</dt><dd>{created.full_name}</dd>
            {created.username && <><dt>Username</dt><dd><b>{created.username}</b></dd></>}
            {(created.staff_code || created.student_code) && <><dt>User ID</dt><dd><b>{created.staff_code || created.student_code}</b></dd></>}
            <dt>Website</dt><dd>{window.location.origin}</dd>
            {created.phone && <><dt>Phone</dt><dd>{created.phone}</dd></>}
            {realEmail(created.email) && <><dt>Email</dt><dd>{created.email}</dd></>}
            <dt>Password</dt><dd><code>{created.password}</code></dd>
          </dl>
          <p className="small muted">Share these details with them now. The password is not shown again.</p>
          <div className="actions">
            {whatsappLink(created.phone, 'x') && (
              <a className="btn whatsapp" target="_blank" rel="noreferrer" href={whatsappLink(created.phone, loginMessage(created))}>Send on WhatsApp</a>
            )}
            <button className="btn ghost" onClick={() => navigator.clipboard?.writeText(loginMessage(created))}>Copy details</button>
            {!created.reset && <button className="btn ghost" onClick={() => openCreate(created.role)}>Create another</button>}
          </div>
        </Modal>
      )}
    </section>
  );
}

// Verify / add / remove the children of a parent login.
function ParentLinks({ parent, students, onClose }) {
  const [links, setLinks] = useState(null);
  const [add, setAdd] = useState('');
  const [err, setErr] = useState('');
  const name = (id) => students.find((s) => s.id === id);
  async function load() {
    const { data, error } = await supabase.from('parent_links').select('*').eq('parent_id', parent.id).order('created_at');
    if (error) setErr(/parent_links/.test(error.message) ? 'Parent links are not installed yet. Run update-18.sql in Supabase.' : error.message);
    setLinks(data || []);
  }
  useEffect(() => { load(); }, [parent.id]); // eslint-disable-line react-hooks/exhaustive-deps
  async function run(p) { setErr(''); const { error } = await p; if (error) setErr(error.message); else load(); }
  return (
    <Modal title={`Children of ${parent.full_name || 'parent'} (${parent.staff_code || ''})`} onClose={onClose}>
      <p className="small muted">A parent sees a child's attendance, progress, published results and issued certificates only when the link is <b>verified</b>. Check the request with the admission details before verifying.</p>
      {err && <p className="error">{err}</p>}
      {links === null ? <div className="spinner" /> : links.length === 0 ? <p className="muted">No children linked yet.</p> : (
        <ul className="req-list">
          {links.map((l) => {
            const s = name(l.student_id);
            return (
              <li key={l.id} className="row-between">
                <div>
                  <b>{s?.full_name || 'Student'}</b> <span className="small muted">{s?.student_code}</span>
                  <div className="small">{l.verified ? <span className="ok-text">✓ Verified {l.verified_at ? formatDate(l.verified_at) : ''}</span> : <span className="error">Waiting for verification{l.requested_by_parent ? ' (requested by parent)' : ''}</span>}
                    {s && <span className="muted"> · guardian {s.guardian_name || '—'} {s.guardian_phone || ''} · parent phone {parent.phone || '—'}</span>}</div>
                </div>
                <div className="actions">
                  {l.verified
                    ? <button className="btn ghost small" onClick={() => run(supabase.from('parent_links').update({ verified: false }).eq('id', l.id))}>Unverify</button>
                    : <button className="btn small" onClick={() => run(supabase.from('parent_links').update({ verified: true }).eq('id', l.id))}>Verify</button>}
                  <button className="btn danger ghost small" onClick={() => window.confirm('Remove this link?') && run(supabase.from('parent_links').delete().eq('id', l.id))}>Remove</button>
                </div>
              </li>
            );
          })}
        </ul>
      )}
      <div className="filters">
        <select value={add} onChange={(e) => setAdd(e.target.value)} aria-label="Add child">
          <option value="">Add a child…</option>
          {students.filter((s) => !(links || []).some((l) => l.student_id === s.id)).map((s) => <option key={s.id} value={s.id}>{s.full_name} ({s.student_code})</option>)}
        </select>
        <button className="btn" disabled={!add} onClick={() => { run(supabase.from('parent_links').insert({ parent_id: parent.id, student_id: add, verified: true })); setAdd(''); }}>Link (verified)</button>
      </div>
    </Modal>
  );
}

// Create logins for many students at once. Each student signs in with their
// Student ID (e.g. QC1001) and the password shown here.
function BulkStudentLogins({ students, classes, onClose }) {
  const [groupBy, setGroupBy] = useState('family'); // 'family' = registered parent mobile, 'class'
  const [q, setQ] = useState('');
  const [off, setOff] = useState(new Set());
  const [openG, setOpenG] = useState(new Set());
  const [busy, setBusy] = useState('');
  const [done, setDone] = useState(null); // [{ s, password, username, note, error }]
  const [signIn, setSignIn] = useState('family'); // 'family' = one login per parent mobile for all the children, 'phone' = each child gets mobile / mobile-2, 'id' = Student ID only
  const [pwMode, setPwMode] = useState('random'); // 'random' or 'phone'
  const cls = (id) => classes.find((c) => c.id === id);
  const parentPhone = (s) => s.guardian_phone || s.whatsapp || '';
  const byAge = (a, b) => String(a.date_of_birth || '9999').localeCompare(String(b.date_of_birth || '9999')) || a.full_name.localeCompare(b.full_name);
  // children already in a family (parent) login don't need a login of their own
  const [inFamily, setInFamily] = useState(null);
  useEffect(() => { supabase.from('parent_links').select('student_id').then(({ data }) => setInFamily(new Set((data || []).map((l) => l.student_id)))); }, []);
  const famCount = students.filter((s) => inFamily?.has(s.id)).length;
  const list = students.filter((s) => !inFamily?.has(s.id)).filter((s) => !q || `${s.full_name} ${s.student_code} ${parentPhone(s)} ${localPhone(parentPhone(s))} ${s.guardian_name || ''}`.toLowerCase().includes(q.toLowerCase()));

  // groups: one per registered parent mobile (brothers & sisters together), or one per class
  const groups = useMemo(() => {
    const m = new Map();
    for (const s of list) {
      const key = groupBy === 'family' ? (localPhone(parentPhone(s)) || 'none') : (s.class_id || 'none');
      if (!m.has(key)) m.set(key, []);
      m.get(key).push(s);
    }
    return [...m.entries()].map(([key, kids]) => {
      kids.sort(groupBy === 'family' ? byAge : (a, b) => a.full_name.localeCompare(b.full_name));
      const title = key === 'none' ? (groupBy === 'family' ? 'No parent mobile registered' : 'No class yet')
        : groupBy === 'family' ? `📱 ${key}${kids[0].guardian_name ? ' · ' + kids[0].guardian_name : ''}` : classTag(cls(key));
      const sub = groupBy === 'family' && key !== 'none' ? `${kids.length} ${kids.length === 1 ? 'child' : 'children'}` : `${kids.length} ${kids.length === 1 ? 'student' : 'students'}`;
      return { key, kids, title, sub };
    }).sort((a, b) => (a.key === 'none') - (b.key === 'none') || b.kids.length - a.kids.length || a.title.localeCompare(b.title));
  }, [list, groupBy]); // eslint-disable-line react-hooks/exhaustive-deps

  const picked = groups.flatMap((g) => g.kids).filter((s) => !off.has(s.id));
  const setMany = (kids, on) => { const n = new Set(off); kids.forEach((s) => (on ? n.delete(s.id) : n.add(s.id))); setOff(n); };
  const families = groups.filter((g) => groupBy === 'family' && g.key !== 'none' && g.kids.length > 1).length;

  async function run() {
    if (signIn === 'family') return runFamily();
    const out = [];
    // eldest first in each family, so the eldest gets the plain mobile number and the next -2, -3 …
    const order = groups.flatMap((g) => g.kids).filter((s) => !off.has(s.id));
    for (const [k, s] of order.entries()) {
      setBusy(`${k + 1} of ${order.length}`);
      const mobile = localPhone(parentPhone(s));
      const password = pwMode === 'phone' && mobile.length >= 6 ? mobile : makePassword();
      const args = { p_email: s.email || '', p_password: password, p_full_name: s.full_name, p_phone: parentPhone(s) || null, p_role: 'student', p_student_id: s.id };
      let { data, error } = await supabase.rpc('admin_create_user', args);
      if (error && /already exists/i.test(error.message) && args.p_email) ({ data, error } = await supabase.rpc('admin_create_user', { ...args, p_email: '' }));
      let username = '', note = '';
      if (!error && signIn === 'phone' && mobile && data?.id) {
        for (let n = 1; n <= 9 && !username; n++) {
          const u = n === 1 ? mobile : `${mobile}-${n}`;
          const { data: d2, error: e2 } = await supabase.from('profiles').update({ username: u }).eq('id', data.id).select('id');
          if (!e2 && d2?.length) username = u;
          else if (!e2) { note = 'username not saved — sign in with the Student ID'; break; }
          else if (!/unique|duplicate|already/i.test(e2.message)) { note = e2.message; break; }
        }
      } else if (!error && signIn === 'phone' && !mobile) note = 'no parent mobile number — sign in with the Student ID';
      out.push({ s, password, username, note, error: error?.message || '', fam: localPhone(parentPhone(s)) });
    }
    setBusy(''); setDone(out);
  }
  // One login per parent mobile: brothers and sisters are all seen in that one login (Family page).
  // Students with no parent mobile get their own login with the Student ID.
  async function runFamily() {
    const out = [];
    const todo = groups.map((g) => ({ ...g, kids: g.kids.filter((s) => !off.has(s.id)) })).filter((g) => g.kids.length);
    // students with no parent mobile: their own login, signing in with the Student ID
    const lone = todo.flatMap((g) => g.kids).filter((s) => !localPhone(parentPhone(s)));
    for (const [k, s] of lone.entries()) {
      setBusy(`${k + 1} of ${lone.length} without a mobile`);
      const password = makePassword();
      const { error } = await supabase.rpc('admin_create_user', { p_email: s.email || '', p_password: password, p_full_name: s.full_name, p_phone: null, p_role: 'student', p_student_id: s.id });
      out.push({ s, password, username: '', note: 'no parent mobile — signs in with the Student ID', error: error?.message || '', fam: '' });
    }
    // families (by mobile), whatever the grouping on screen
    const fams = new Map();
    for (const s of picked) { const m = localPhone(parentPhone(s)); if (m) { if (!fams.has(m)) fams.set(m, []); fams.get(m).push(s); } }
    let n = 0;
    for (const [mobile, kids] of fams) {
      setBusy(`family ${++n} of ${fams.size}`);
      kids.sort(byAge);
      // a family login with this number may already exist — then just add the children to it
      const { data: ex } = await supabase.from('profiles').select('id, role, username').eq('username', mobile).limit(1);
      let parentCode = '', parentId = ex?.[0]?.role === 'parent' ? ex[0].id : null, password = '', username = parentId ? mobile : '', note = parentId ? 'added to the existing family login (password unchanged)' : '', error = '';
      if (!parentId) {
        password = pwMode === 'phone' ? mobile : makePassword();
        const r = await supabase.rpc('admin_create_user', { p_email: '', p_password: password, p_full_name: kids[0].guardian_name || `Parent of ${kids[0].full_name}`, p_phone: mobile, p_role: 'parent', p_student_id: kids[0].id });
        if (r.error) { kids.forEach((s) => out.push({ s, error: r.error.message })); continue; }
        parentId = r.data.id;
        if (!ex?.length) {
          const { data: d2, error: e2 } = await supabase.from('profiles').update({ username: mobile }).eq('id', parentId).select('id');
          if (!e2 && d2?.length) username = mobile; else note = 'mobile number not saved as sign-in — use the Parent ID';
        } else note = 'this mobile number is already used by another login — use the Parent ID';
        parentCode = r.data.staff_code || '';
      }
      const { error: e3 } = await supabase.from('parent_links').upsert(kids.map((c) => ({ parent_id: parentId, student_id: c.id, verified: true })), { onConflict: 'parent_id,student_id', ignoreDuplicates: true });
      if (e3) error = `Children not all linked: ${e3.message}`;
      kids.forEach((s) => out.push({ s, password, username: username || parentCode || '', note, error: '', linkErr: error, fam: mobile, family: true }));
    }
    setBusy(''); setDone(out);
  }
  const ok = (done || []).filter((r) => !r.error);
  const rows = () => ok.map(({ s, password, username, family }) => ({ Login: family ? 'Family (all children)' : 'Student', 'Parent mobile': parentPhone(s), Parent: s.guardian_name || '', Name: s.full_name, 'Student ID': s.student_code, Class: s.class_id ? classTag(cls(s.class_id)) : '', 'Sign in with': username || s.student_code, Password: password }));
  // one WhatsApp per family with every child's login
  const famDone = useMemo(() => {
    const m = new Map();
    for (const r of ok) { const k = r.fam || 'id:' + r.s.id; if (!m.has(k)) m.set(k, []); m.get(k).push(r); }
    return [...m.values()];
  }, [done]); // eslint-disable-line react-hooks/exhaustive-deps
  const famMsg = (list2) => {
    const st = getSettings();
    if (list2[0].family) {
      const r = list2[0];
      return `Assalamu Alaikum ${r.s.guardian_name || 'Parent'},\n\nYour family login for ${st.school_name} — one login for ${list2.length > 1 ? 'all your children' : 'your child'}:\n` +
        `Sign in: ${r.username}\n${r.password ? `Password: ${r.password}\n` : '(use your existing password)\n'}` +
        `Children: ${list2.map((x) => `${x.s.full_name} (${x.s.student_code})`).join(', ')}\n\nAfter signing in you can see each child's attendance, Quran progress, results, certificates and fees.\n\nWebsite: ${window.location.origin}\nPlease change the password after the first sign-in (Account).\n\nJazakAllahu khairan.`;
    }
    return `Assalamu Alaikum ${list2[0].s.guardian_name || 'Parent'},\n\nStudent logins for ${st.school_name}:\n` +
      list2.map((r) => `• ${r.s.full_name} (${r.s.student_code}) — sign in: ${r.username || r.s.student_code} · password: ${r.password}`).join('\n') +
      `\n\nWebsite: ${window.location.origin}\nPlease change the password after the first sign-in (Account).\n\nJazakAllahu khairan.`;
  };
  const stamp = new Date().toISOString().slice(0, 10);

  return (
    <Modal title={done ? `Student logins created (${ok.length})` : 'Create student logins'} onClose={busy ? () => {} : onClose}>
      {!done ? (
        <>
          {famCount > 0 && <p className="small muted">{famCount} student{famCount === 1 ? ' is' : 's are'} already in a family login and not shown.</p>}
          <p className="small muted">Students without a login, grouped by their <b>registered parent mobile number</b>. With <b>one family login per mobile number</b>, brothers and sisters share one sign-in (the parent's mobile) and every child is seen there — no more 0551234567-2, -3.</p>
          <div className="filters">
            <select value={groupBy} onChange={(e) => setGroupBy(e.target.value)} aria-label="Group by">
              <option value="family">Group by parent mobile (families)</option>
              <option value="class">Group by class</option>
            </select>
            <select value={signIn} onChange={(e) => setSignIn(e.target.value)} aria-label="Sign in with">
              <option value="family">One family login per mobile number — sees all the children</option>
              <option value="phone">A login for each child (mobile, mobile-2 …)</option>
              <option value="id">A login for each child — Student ID only</option>
            </select>
            <select value={pwMode} onChange={(e) => setPwMode(e.target.value)} aria-label="Password">
              <option value="random">Password: a new password for each {signIn === 'family' ? 'family' : 'student'}</option>
              <option value="phone">Password: the parent's mobile number</option>
            </select>
            <input type="search" placeholder="Search name, ID or mobile…" value={q} onChange={(e) => setQ(e.target.value)} />
          </div>
          <div className="pick-head lg-head">
            <label><input type="checkbox" checked={picked.length === list.length && list.length > 0} onChange={(e) => setMany(list, e.target.checked)} />
              <b>{picked.length} of {list.length} selected</b>{groupBy === 'family' && families > 0 ? <span className="muted small"> · {families} {families === 1 ? 'family' : 'families'} with brothers / sisters</span> : null}</label>
          </div>
          <div className="lg-list">
            {groups.map((g) => {
              const sel = g.kids.filter((s) => !off.has(s.id)).length;
              const open = openG.has(g.key) || g.kids.length > 1 || groups.length <= 12 || !!q;
              return (
                <div key={g.key} className={`lg-group ${g.key === 'none' ? 'none' : ''}`}>
                  <div className="lg-gh">
                    <input type="checkbox" checked={sel === g.kids.length} ref={(el) => { if (el) el.indeterminate = sel > 0 && sel < g.kids.length; }} onChange={(e) => setMany(g.kids, e.target.checked)} aria-label={`Select ${g.title}`} />
                    <button type="button" className="lg-title" onClick={() => { const n = new Set(openG); if (n.has(g.key)) n.delete(g.key); else n.add(g.key); setOpenG(n); }}>
                      <b>{g.title}</b> <span>{g.sub}{signIn === 'family' && groupBy === 'family' && g.key !== 'none' ? ` · one login: ${g.key}` : ''}</span>
                    </button>
                    <span className="lg-cnt">{sel} of {g.kids.length} selected</span>
                  </div>
                  {open && g.kids.map((s, i) => (
                    <label key={s.id} className={`lg-row ${signIn === 'phone' && !localPhone(parentPhone(s)) ? 'off' : ''}`}>
                      <input type="checkbox" checked={!off.has(s.id)} onChange={(e) => setMany([s], e.target.checked)} />
                      <span className="pick-name"><b>{s.full_name}</b> <span className="muted">{s.student_code}</span></span>
                      <span className="pick-meta small muted">
                        {groupBy === 'family' ? (s.class_id ? classTag(cls(s.class_id)) : 'No class') : (localPhone(parentPhone(s)) || 'no parent mobile')}
                        {s.status === 'pending' ? ' · pending admission' : ''}
                        {signIn === 'phone' && groupBy === 'family' && g.key !== 'none' && <> · sign in <b>{i === 0 ? g.key : `${g.key}-${i + 1}`}</b></>}
                        {signIn === 'family' && groupBy === 'family' && g.key === 'none' && <> · own login with the Student ID</>}
                      </span>
                    </label>
                  ))}
                </div>
              );
            })}
            {!list.length && <p className="muted small" style={{ padding: 12 }}>Every student here already has a login.</p>}
          </div>
          {signIn === 'family' && <p className="small muted">Each mobile number gets <b>one family login</b> (e.g. <b>0551234567</b>). Signing in with it shows <b>all the children</b> on that number — attendance, Quran progress, results, certificates and fees. Children without a parent mobile get their own login with the Student ID.</p>}
          {signIn === 'phone' && <p className="small muted">The eldest child signs in with the parent's number (e.g. <b>0551234567</b>), the next with <b>0551234567-2</b>, then <b>-3</b>. Every child can also use their Student ID.</p>}
          <div className="actions">
            <button className="btn" onClick={run} disabled={!picked.length || !!busy}>{busy ? `Creating ${busy}…` : `Create ${picked.length} login${picked.length === 1 ? '' : 's'}`}</button>
            <button className="btn ghost" onClick={onClose} disabled={!!busy}>Cancel</button>
          </div>
        </>
      ) : (
        <>
          <p className="small muted">Send each family their children's logins now — the passwords are not shown again. One WhatsApp message per parent mobile includes every child.</p>
          <div className="actions">
            <button className="btn" disabled={!ok.length} onClick={() => downloadPdf(`student-logins-${stamp}.pdf`, { title: 'Student logins', subtitle: `Website: ${window.location.origin}   ·   Grouped by parent mobile`, orientation: 'portrait', tables: [{ heading: `${ok.length} students`, columns: Object.keys(rows()[0] || {}), rows: rows().map((r) => Object.values(r)), compact: true }] })}>Download PDF</button>
            <button className="btn ghost" disabled={!ok.length} onClick={() => downloadExcel(`student-logins-${stamp}.xlsx`, [{ name: 'Student logins', rows: rows() }], { title: 'Student logins', subtitle: 'Grouped by parent mobile' })}>Excel</button>
          </div>
          <div className="lg-list">
            {famDone.map((fl) => {
              const phone = parentPhone(fl[0].s);
              return (
                <div key={fl[0].s.id} className="lg-group">
                  <div className="lg-gh">
                    <span className="lg-title"><b>{fl[0].fam ? `📱 ${fl[0].fam}` : fl[0].s.full_name}</b> <span>{fl[0].s.guardian_name || ''}{fl.length > 1 ? ` · ${fl.length} children` : ''}</span></span>
                    {whatsappLink(phone, 'x') ? <a className="btn whatsapp small" target="_blank" rel="noreferrer" href={whatsappLink(phone, famMsg(fl))}>WhatsApp{fl.length > 1 ? ` (${fl.length})` : ''}</a> : <span className="muted small">no phone</span>}
                  </div>
                  {fl.map((r) => (
                    <div key={r.s.id} className="lg-row">
                      <span className="pick-name"><b>{r.s.full_name}</b> <span className="muted">{r.s.student_code}</span></span>
                      <span className="pick-meta small">{r.family ? <>Family login </> : null}Sign in: <b>{r.username || r.s.student_code}</b> · Password: <code>{r.password || 'unchanged'}</code>{r.note ? <span className="muted"> ({r.note})</span> : null}</span>
                    </div>
                  ))}
                </div>
              );
            })}
            {(done || []).filter((r) => r.error).map((r) => <div key={r.s.id} className="lg-row"><b>{r.s.full_name}</b> <span className="small low">Not created: {r.error}</span></div>)}
          </div>
          <div className="actions"><button className="btn ghost" onClick={onClose}>Close</button></div>
        </>
      )}
    </Modal>
  );
}

// One parent login for each guardian phone number. Brothers and sisters with the
// same guardian phone are all linked to that one parent, who sees every child.
function BulkParentLogins({ students, profiles, linkedStudents, onClose }) {
  const [links, setLinks] = useState(null);
  const [off, setOff] = useState(new Set());
  const [pwMode, setPwMode] = useState('random');
  const [freeNumber, setFreeNumber] = useState(true);
  const [stopKids, setStopKids] = useState(true);
  const [busy, setBusy] = useState('');
  const [done, setDone] = useState(null);
  const [q, setQ] = useState('');
  useEffect(() => { supabase.from('parent_links').select('parent_id, student_id').then(({ data }) => setLinks(data || [])); }, []);

  const parents = profiles.filter((p) => p.role === 'parent');
  const fams = useMemo(() => {
    const m = new Map();
    for (const s of students) {
      const mobile = localPhone(s.guardian_phone || s.whatsapp);
      if (!mobile) continue;
      if (!m.has(mobile)) m.set(mobile, { mobile, name: '', kids: [] });
      const f = m.get(mobile); f.kids.push(s); if (!f.name && s.guardian_name) f.name = s.guardian_name;
    }
    return [...m.values()].map((f) => {
      const linkedTo = new Set((links || []).filter((l) => f.kids.some((k) => k.id === l.student_id)).map((l) => l.parent_id));
      const parent = parents.find((p) => localPhone(p.phone) === f.mobile) || parents.find((p) => linkedTo.has(p.id));
      const missing = parent ? f.kids.filter((k) => !(links || []).some((l) => l.parent_id === parent.id && l.student_id === k.id)) : f.kids;
      return { ...f, parent, missing };
    }).filter((f) => !f.parent || f.missing.length).sort((a, b) => (a.name || '').localeCompare(b.name || ''));
  }, [students, profiles, links]); // eslint-disable-line react-hooks/exhaustive-deps
  const noPhone = students.filter((s) => !localPhone(s.guardian_phone || s.whatsapp));
  const shown = fams.filter((f) => !q || `${f.name} ${f.mobile} ${f.kids.map((k) => k.full_name + ' ' + k.student_code).join(' ')}`.toLowerCase().includes(q.toLowerCase()));
  const picked = shown.filter((f) => !off.has(f.mobile));

  async function run() {
    const out = [];
    for (const [k, f] of picked.entries()) {
      setBusy(`${k + 1} of ${picked.length}`);
      let parentId = f.parent?.id, password = '', username = '', note = '', error = '';
      if (!parentId) {
        password = pwMode === 'phone' ? f.mobile : makePassword();
        const r = await supabase.rpc('admin_create_user', {
          p_email: '', p_password: password, p_full_name: f.name || `Parent of ${f.kids[0].full_name}`, p_phone: f.mobile, p_role: 'parent', p_student_id: f.kids[0].id,
        });
        if (r.error) { out.push({ f, error: r.error.message }); continue; }
        parentId = r.data.id;
        f.code = r.data.staff_code;
      }
      const rest = f.missing.filter((c) => f.parent || c.id !== f.kids[0].id);
      if (rest.length) {
        const { error: e } = await supabase.from('parent_links').upsert(rest.map((c) => ({ parent_id: parentId, student_id: c.id, verified: true })), { onConflict: 'parent_id,student_id', ignoreDuplicates: true });
        if (e) error = `Children not all linked: ${e.message}`;
      }
      if (!f.parent || !f.parent.username) {
        // the mobile number becomes the parent's sign-in; children keep their Student ID
        if (freeNumber) {
          const kidProfiles = linkedStudents.filter((x) => f.kids.some((c) => c.student_code === x.student_code)).map((x) => x.profile_id);
          const taken = profiles.filter((p) => p.role === 'student' && kidProfiles.includes(p.id) && p.username && (p.username === f.mobile || p.username.startsWith(f.mobile + '-')));
          for (const p of taken) await supabase.from('profiles').update({ username: null }).eq('id', p.id);
        }
        const { data: d3, error: e3 } = await supabase.from('profiles').update({ username: f.mobile }).eq('id', parentId).select('id');
        if (!e3 && d3?.length) username = f.mobile; else note = 'mobile number already used by another login — sign in with the Parent ID';
      }
      if (stopKids) {
        // one login per family: the children's own student logins are switched off (nothing is deleted)
        const kidProfiles = linkedStudents.filter((x) => x.profile_id && f.kids.some((c) => c.student_code === x.student_code)).map((x) => x.profile_id);
        for (const id of kidProfiles) {
          if (profiles.find((p) => p.id === id)?.active === false) continue;
          const { error: e4 } = await supabase.rpc('admin_set_active', { p_user: id, p_active: false });
          if (e4) { note = (note ? note + '; ' : '') + (/admin_set_active|function/i.test(e4.message) ? "children's own logins not stopped — run update-29.sql first" : e4.message); break; }
          f.stopped = (f.stopped || 0) + 1;
        }
      }
      out.push({ f, password, username, note, error });
    }
    setBusy(''); setDone(out);
  }
  const ok = (done || []).filter((r) => !r.error || r.password);
  const stamp = new Date().toISOString().slice(0, 10);
  const rows = () => ok.map(({ f, password, username }) => ({
    'Sign in with': username || f.code || f.parent?.staff_code || '', 'Parent ID': f.code || f.parent?.staff_code || '', Parent: f.name || '',
    Children: f.kids.map((c) => `${c.full_name} (${c.student_code})`).join(', '), Password: password || '(unchanged)', Mobile: f.mobile,
  }));
  const msg = (r) => loginMessage({ full_name: r.f.name, email: '', password: r.password, role: 'parent', staff_code: r.f.code, username: r.username, phone: r.f.mobile })
    + `\n\nYour children: ${r.f.kids.map((c) => c.full_name).join(', ')}`;

  if (!links) return <Modal title="Parent logins" onClose={onClose}><div className="spinner" /></Modal>;
  return (
    <Modal title={done ? `Family logins (${ok.length})` : 'Family logins — one per phone number'} onClose={busy ? () => {} : onClose}>
      {!done ? (
        <>
          <p className="small muted"><b>One login per phone number.</b> Students with the <b>same guardian phone</b> are put under <b>one family login</b>. The parent signs in with the <b>mobile number</b> (or Parent ID PR…) and sees all their children. Families that already have a parent login only get their missing children linked.</p>
          <div className="filters">
            <select value={pwMode} onChange={(e) => setPwMode(e.target.value)} aria-label="Password">
              <option value="random">Password: a new password for each parent</option>
              <option value="phone">Password: the parent's mobile number</option>
            </select>
            <input type="search" placeholder="Search parent, child, phone…" value={q} onChange={(e) => setQ(e.target.value)} />
          </div>
          <label className="check-inline"><input type="checkbox" checked={freeNumber} onChange={(e) => setFreeNumber(e.target.checked)} /> Give the mobile number to the family login (takes it from a child's login if needed)</label>
          <label className="check-inline"><input type="checkbox" checked={stopKids} onChange={(e) => setStopKids(e.target.checked)} /> Stop the children's own logins (e.g. 0551234567-2) — the family uses this one login only. Nothing is deleted; you can reactivate them under Users.</label>
          <div className="pick-list">
            <div className="pick-head"><label><input type="checkbox" checked={picked.length === shown.length && shown.length > 0}
              onChange={(e) => { const n = new Set(off); shown.forEach((f) => (e.target.checked ? n.delete(f.mobile) : n.add(f.mobile))); setOff(n); }} />
              <b>{picked.length} of {shown.length} families selected</b></label></div>
            <div className="pick-body">
              {shown.map((f) => (
                <label key={f.mobile} className="pick-row">
                  <input type="checkbox" checked={!off.has(f.mobile)} onChange={(e) => { const n = new Set(off); if (e.target.checked) n.delete(f.mobile); else n.add(f.mobile); setOff(n); }} />
                  <span className="pick-name"><b>{f.name || 'Parent'}</b> <span className="muted">{f.mobile}</span></span>
                  <span className="pick-meta small muted">
                    {f.kids.length} child{f.kids.length === 1 ? '' : 'ren'}: {f.kids.map((c) => `${c.full_name} (${c.student_code})`).join(', ')}
                    {f.parent && <b> · has login {f.parent.staff_code} — will link {f.missing.length} more</b>}
                  </span>
                </label>
              ))}
              {!shown.length && <p className="muted small" style={{ padding: 12 }}>Every family already has a parent login with all children linked.</p>}
            </div>
          </div>
          {noPhone.length > 0 && <p className="small muted">{noPhone.length} student{noPhone.length === 1 ? ' has' : 's have'} no guardian phone and {noPhone.length === 1 ? 'is' : 'are'} not listed: {noPhone.slice(0, 6).map((s) => s.full_name).join(', ')}{noPhone.length > 6 ? '…' : ''}</p>}
          <div className="actions">
            <button className="btn" onClick={run} disabled={!picked.length || !!busy}>{busy ? `Working ${busy}…` : `Create / link ${picked.length} famil${picked.length === 1 ? 'y' : 'ies'}`}</button>
            <button className="btn ghost" onClick={onClose} disabled={!!busy}>Cancel</button>
          </div>
        </>
      ) : (
        <>
          <p className="small muted">Send each parent their details now — new passwords are not shown again. After signing in they see all their children under <b>My children</b>.</p>
          <div className="actions">
            <button className="btn" disabled={!ok.length} onClick={() => downloadPdf(`parent-logins-${stamp}.pdf`, { title: 'Parent logins', subtitle: `Website: ${window.location.origin}   ·   Sign in with the mobile number (or Parent ID) and password`, tables: [{ heading: `${ok.length} parents`, columns: Object.keys(rows()[0] || {}), rows: rows().map((r) => Object.values(r)) }] })}>Download PDF</button>
            <button className="btn ghost" disabled={!ok.length} onClick={() => downloadExcel(`parent-logins-${stamp}.xlsx`, [{ name: 'Parent logins', rows: rows() }])}>Excel</button>
          </div>
          <div className="pick-list"><div className="pick-body">
            {done.map((r) => (
              <div key={r.f.mobile} className="pick-row">
                <span className="pick-name"><b>{r.f.name || 'Parent'}</b> <span className="muted">{r.f.code || r.f.parent?.staff_code}</span></span>
                {r.error && !r.password && !r.f.parent ? <span className="pick-meta small low">Not created: {r.error}</span> : (
                  <span className="pick-meta small">
                    {r.f.parent ? <>Linked {r.f.missing.length} more child{r.f.missing.length === 1 ? '' : 'ren'} to the existing login</> : <>Sign in: <b>{r.username || r.f.code}</b> · Password: <code>{r.password}</code></>}
                    {' '}· {r.f.kids.map((c) => c.full_name).join(', ')}{r.f.stopped ? ` · ${r.f.stopped} child login${r.f.stopped === 1 ? '' : 's'} stopped` : ''}
                    {(r.note || r.error) && <span className="muted"> ({r.note || r.error})</span>}{' '}
                    {r.password && whatsappLink(r.f.mobile, 'x') && <a className="btn whatsapp small" target="_blank" rel="noreferrer" href={whatsappLink(r.f.mobile, msg(r))}>WhatsApp</a>}
                  </span>
                )}
              </div>
            ))}
          </div></div>
          <div className="actions"><button className="btn ghost" onClick={onClose}>Close</button></div>
        </>
      )}
    </Modal>
  );
}

// Users → User types: add, rename, change the access of, and delete staff user types.
function UserTypes({ profiles, onClose }) {
  const [types, setTypes] = useState(() => staffTypes());
  const [edit, setEdit] = useState(null); // { key?, name, perms, applyAll }
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');
  const usersOf = (key) => profiles.filter((p) => p.role === 'teacher' && p.staff_title === key);
  const plainTeachers = profiles.filter((p) => p.role === 'teacher' && !p.staff_title).length;
  const areaNames = (perms) => (perms || []).map((k) => AREAS.find(([a]) => a === k)?.[1] || k).join(', ');

  async function persist(next, done) {
    setBusy(true); setErr(''); setMsg('');
    try { await saveStaffTypes(next); setTypes(staffTypes()); setMsg(done); }
    catch (e) { setErr(/user_types/.test(e.message || '') ? 'User types need a database update. Run update-30.sql in Supabase → SQL Editor, then try again.' : e.message || String(e)); setBusy(false); return false; }
    setBusy(false); return true;
  }
  async function save(e) {
    e.preventDefault();
    const name = edit.name.trim();
    if (!name) return setErr('Please enter a name.');
    if (types.some((t) => t.key !== edit.key && t.name.toLowerCase() === name.toLowerCase()) || ['student', 'parent', 'teacher', 'admin'].includes(name.toLowerCase())) return setErr('That name is already used.');
    const isNew = !edit.key;
    const key = edit.key || newTypeKey(name, types.map((t) => t.key));
    const next = isNew ? [...types, { key, name, perms: edit.perms }] : types.map((t) => (t.key === key ? { ...t, name, perms: edit.perms } : t));
    if (!(await persist(next, isNew ? `User type "${name}" added. Choose it when you create a login or in the type list of any user.` : `User type "${name}" saved.`))) return;
    if (!isNew && edit.applyAll && usersOf(key).length) {
      const { error } = await supabase.from('profiles').update({ permissions: edit.perms }).eq('role', 'teacher').eq('staff_title', key);
      if (error) setErr(`Saved, but the access of existing users was not changed: ${error.message}`);
      else setMsg(`User type "${name}" saved and the new access given to ${usersOf(key).length} user${usersOf(key).length === 1 ? '' : 's'}.`);
    }
    setEdit(null);
  }
  async function remove(t) {
    const n = usersOf(t.key).length;
    if (!window.confirm(n ? `Delete the user type "${t.name}"?\n\n${n} user${n === 1 ? ' has' : 's have'} this type and will become Teacher (their own classes only). Nobody is deleted.` : `Delete the user type "${t.name}"?`)) return;
    if (n) {
      const { error } = await supabase.from('profiles').update({ staff_title: null, permissions: [] }).eq('role', 'teacher').eq('staff_title', t.key);
      if (error) return setErr(error.message);
    }
    await persist(types.filter((x) => x.key !== t.key), `User type "${t.name}" deleted${n ? ` — ${n} user${n === 1 ? ' is' : 's are'} now Teacher` : ''}.`);
  }

  return (
    <Modal title="User types" onClose={busy ? () => {} : onClose}>
      {!edit ? (
        <>
          <p className="small muted">Every staff login has a type. The type sets their ready-made access. You can rename the built-in types and change their access, and add your own (for example Coordinator, Office staff, Volunteer).</p>
          <div className="table-wrap">
            <table className="table">
              <thead><tr><th>User type</th><th>Access</th><th className="num">Users</th><th /></tr></thead>
              <tbody>
                <tr><td><b>Admin</b><div className="small muted">built-in</div></td><td className="small">Everything</td><td className="num">{profiles.filter((p) => p.role === 'admin').length}</td><td className="small muted">fixed</td></tr>
                <tr><td><b>Teacher</b><div className="small muted">built-in</div></td><td className="small">Their own classes (add more with Access)</td><td className="num">{plainTeachers}</td><td className="small muted">fixed</td></tr>
                {types.map((t) => (
                  <tr key={t.key}>
                    <td><b>{t.name}</b><div className="small muted">{t.builtin ? 'built-in' : 'your own'}{t.financeOnly ? ' · sees only Finance' : ''}</div></td>
                    <td className="small">{areaNames(t.perms) || <span className="muted">their own classes only</span>}</td>
                    <td className="num">{usersOf(t.key).length}</td>
                    <td className="nowrap">
                      <button className="btn ghost small" onClick={() => { setErr(''); setMsg(''); setEdit({ key: t.key, name: t.name, perms: [...(t.perms || [])], applyAll: true, builtin: t.builtin }); }}>Edit</button>{' '}
                      {!t.builtin && <button className="btn ghost small danger" disabled={busy} onClick={() => remove(t)}>Delete</button>}
                    </td>
                  </tr>
                ))}
                <tr><td><b>Parent</b> · <b>Student</b><div className="small muted">built-in</div></td><td className="small">Their own children / their own record</td><td className="num">{profiles.filter((p) => p.role === 'parent' || p.role === 'student').length}</td><td className="small muted">fixed</td></tr>
              </tbody>
            </table>
          </div>
          {msg && <p className="success">{msg}</p>}{err && <p className="error">{err}</p>}
          <div className="actions">
            <button className="btn" onClick={() => { setErr(''); setMsg(''); setEdit({ name: '', perms: ['dashboard'], applyAll: false }); }}>+ Add user type</button>
            <button className="btn ghost" onClick={onClose}>Close</button>
          </div>
        </>
      ) : (
        <form onSubmit={save}>
          <label>Name of the user type<input autoFocus value={edit.name} maxLength={40} placeholder="e.g. Coordinator" onChange={(e) => setEdit({ ...edit, name: e.target.value })} /></label>
          <p className="small muted" style={{ margin: '10px 0 4px' }}>Access — what this type can do for <b>all</b> classes and students:</p>
          <div className="perm-grid">
            {AREAS.map(([k, label, hint]) => (
              <label key={k} className="check-inline perm-item">
                <input type="checkbox" checked={edit.perms.includes(k)} onChange={(e) => setEdit({ ...edit, perms: e.target.checked ? [...edit.perms, k] : edit.perms.filter((x) => x !== k) })} />
                <span><b>{label}</b><br /><span className="small muted">{hint}</span></span>
              </label>
            ))}
          </div>
          {edit.key && usersOf(edit.key).length > 0 && (
            <label className="check-inline"><input type="checkbox" checked={edit.applyAll} onChange={(e) => setEdit({ ...edit, applyAll: e.target.checked })} /> Also give this access to the {usersOf(edit.key).length} user{usersOf(edit.key).length === 1 ? '' : 's'} who already have this type</label>
          )}
          {err && <p className="error">{err}</p>}
          <div className="actions">
            <button className="btn" disabled={busy}>{busy ? 'Saving…' : edit.key ? 'Save' : 'Add user type'}</button>
            <button type="button" className="btn ghost" onClick={() => { setEdit(null); setErr(''); }} disabled={busy}>Back</button>
          </div>
        </form>
      )}
    </Modal>
  );
}
