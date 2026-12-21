#!/usr/bin/env node
'use strict';
/* Manage sign-in accounts for the MRF Life data server (run on the Pi, in this folder).
     node admin.js add you@example.com admin                 # admin: everything, incl. Invoices
     node admin.js add leanne@example.com site CA,SF         # site: only the dashboards of those sites
     node admin.js passwd you@example.com                    # reset a password (this is "forgot password")
     node admin.js disable you@example.com | enable you@example.com | remove you@example.com
     node admin.js list | audit [count]
   Passwords are asked for here, typed hidden. Sessions are signed out whenever the account changes. */
const readline = require('readline');
const { db, hashPw, SITES } = require('./server.js');
const [cmd, emailRaw, a3, a4] = process.argv.slice(2), email = (emailRaw || '').trim().toLowerCase();
function ask(prompt) {
  return new Promise(ok => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    rl._writeToOutput = s => { if (s.includes(prompt)) rl.output.write(s); else if (/[\r\n]/.test(s)) rl.output.write(s); };
    rl.question(prompt, a => { rl.close(); ok(a); });
  });
}
async function newPw() { if (process.env.MRF_TEST_PASSWORD) return process.env.MRF_TEST_PASSWORD; const a = await ask('New password (min 10 characters): '), b = await ask('Again: '); if (a !== b) throw new Error('Passwords did not match'); if (a.length < 10) throw new Error('Password is too short (use at least 10 characters)'); return a; }
(async () => {
  try {
    if (cmd === 'add') {
      const role = a3; if (!['admin', 'site'].includes(role) || !/^[^@\s]+@[^@\s]+$/.test(email)) throw new Error('usage: add <email> admin|site [CA,SF,...]');
      const sites = role === 'site' ? (a4 || '').toUpperCase().split(',').map(s => s.trim()).filter(Boolean) : [];
      if (role === 'site' && (!sites.length || sites.some(s => !SITES.includes(s)))) throw new Error('give the sites, from: ' + SITES.join(', '));
      if (db.prepare('SELECT 1 FROM users WHERE email=?').get(email)) throw new Error('that email already exists (use passwd to reset it)');
      db.prepare('INSERT INTO users (email,hash,role,sites,created) VALUES (?,?,?,?,?)').run(email, hashPw(await newPw()), role, JSON.stringify(sites), Date.now()); console.log('added', email, role, sites.join(','));
    } else if (cmd === 'passwd') {
      if (!db.prepare('SELECT 1 FROM users WHERE email=?').get(email)) throw new Error('no such account');
      db.prepare('UPDATE users SET hash=? WHERE email=?').run(hashPw(await newPw()), email); db.prepare('DELETE FROM sessions WHERE email=?').run(email); console.log('password changed, signed out everywhere');
    } else if (cmd === 'disable' || cmd === 'enable') { db.prepare('UPDATE users SET disabled=? WHERE email=?').run(cmd === 'disable' ? 1 : 0, email); db.prepare('DELETE FROM sessions WHERE email=?').run(email); console.log(cmd + 'd', email);
    } else if (cmd === 'remove') { db.prepare('DELETE FROM users WHERE email=?').run(email); db.prepare('DELETE FROM sessions WHERE email=?').run(email); console.log('removed', email);
    } else if (cmd === 'list') { for (const u of db.prepare('SELECT email,role,sites,disabled,created FROM users ORDER BY email').all()) console.log(u.email.padEnd(40), u.role.padEnd(6), JSON.parse(u.sites).join(',').padEnd(14), u.disabled ? 'DISABLED' : '', new Date(u.created).toISOString().slice(0, 10));
    } else if (cmd === 'audit') { for (const r of db.prepare('SELECT * FROM audit ORDER BY ts DESC LIMIT ?').all(+emailRaw || 40)) console.log(new Date(r.ts).toISOString(), (r.who || '-').padEnd(32), (r.ip || '').padEnd(16), r.action, r.col, r.id);
    } else console.log(require('fs').readFileSync(__filename, 'utf8').split('*/')[0].replace(/^[^]*?\/\* ?/, ''));
  } catch (e) { console.error('Error:', e.message); process.exitCode = 1; }
  db.close(); process.exit(process.exitCode || 0);
})();
