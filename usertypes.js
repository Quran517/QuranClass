import { getSettings, saveSettings } from './settings.js';
import { PRINCIPAL_PERMS, ASSISTANT_PERMS, ACCOUNTANT_PERMS } from './perms.js';

// Staff user types. All of them sign in as a "teacher" login; the type is kept in
// profiles.staff_title and sets the ready-made access (permissions).
// Built-in ones can be renamed and their access changed; your own can also be deleted.
// (a function, so perms.js ↔ usertypes.js can import each other safely)
export const builtinTypes = () => [
  { key: 'principal', name: 'Principal', perms: PRINCIPAL_PERMS, builtin: true },
  { key: 'assistant', name: 'Admin assistant', perms: ASSISTANT_PERMS, builtin: true },
  { key: 'accountant', name: 'Treasurer / accountant', perms: ACCOUNTANT_PERMS, builtin: true, financeOnly: true },
];

export function staffTypes(settings = getSettings()) {
  const saved = Array.isArray(settings?.user_types) ? settings.user_types : [];
  const byKey = new Map(saved.map((t) => [t.key, t]));
  const built = builtinTypes().map((b) => ({ ...b, ...(byKey.get(b.key) || {}), key: b.key, builtin: true, financeOnly: b.financeOnly }));
  const own = saved.filter((t) => t?.key && !builtinTypes().some((b) => b.key === t.key)).map((t) => ({ ...t, perms: t.perms || [] }));
  return [...built, ...own];
}

// a select value ('student', 'teacher', 'principal', 'c_office' …) → the staff type, or null
export const staffType = (choice, settings) => (choice && !['student', 'parent', 'teacher', 'admin'].includes(choice) ? staffTypes(settings).find((t) => t.key === choice) || null : null);

export function typeName(key, settings) {
  const t = staffTypes(settings).find((x) => x.key === key);
  return t ? t.name : key ? key.replace(/^c_/, '').replace(/_/g, ' ') : 'Teacher';
}

export function newTypeKey(name, taken) {
  const base = 'c_' + (String(name).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 30) || 'type');
  let k = base, n = 2;
  while (taken.includes(k)) k = `${base}_${n++}`;
  return k;
}

// save only what differs from the built-in defaults, plus your own types
export async function saveStaffTypes(list) {
  const out = list.map((t) => ({ key: t.key, name: t.name.trim(), perms: t.perms || [] }));
  return saveSettings({ user_types: out });
}
