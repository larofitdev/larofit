// Who sees the public page: only someone not signed in, in an ordinary browser tab
import fs from 'fs';
const page = f => fs.readFileSync(f, 'utf8').replace(/\r\n/g, '\n');
const script = (html, marker) => {
  const at = html.indexOf(marker), end = html.indexOf('</script>', at);
  if (at < 0) throw new Error('marker: ' + marker);
  return html.slice(at, end);
};
const home = script(page('index.html'), '// Someone not signed in, in a browser');
const welcome = script(page('welcome.html'), '// Added to the home screen from this page');

const run = (code, { session = null, app = false, ios = false, hash = '', search = '', blocked = false } = {}) => {
  let went = null;
  const location = { hash, search, replace: u => { went = u; } };
  const localStorage = { getItem: k => { if (blocked) throw new Error('blocked'); return k === 'lf_sb_session' ? session : null; } };
  const window = { matchMedia: () => ({ matches: app }), navigator: { standalone: ios } };
  new Function('window', 'location', 'localStorage', code)(window, location, localStorage);
  return went;
};
let fail = 0;
const check = (name, got, want) => { const ok = got === want; console.log((ok ? 'ok   ' : 'FAIL ') + name + (ok ? '' : '   ' + got)); if (!ok) fail++; };

check('new visitor in a browser: the public page', run(home), 'welcome.html');
check('signed in, in a browser: stays in the app', run(home, { session: '{}' }), null);
check('home screen app, signed in: stays in the app', run(home, { session: '{}', app: true }), null);
check('home screen app, signed out: left to guard(), which opens sign in', run(home, { app: true }), null);
check('...also on an iPhone', run(home, { ios: true }), null);
check('coming back from an email link: left alone', run(home, { hash: '#access_token=x' }), null);
check('storage blocked: left alone', run(home, { blocked: true }), null);
check('public page in a browser: stays', run(welcome), null);
check('public page opened from the home screen: the app', run(welcome, { ios: true }), 'index.html');
const lib = page('supabase-client.js');
check("the sign-in is still kept under the name checked here", /storageKey:\s*'lf_sb_session'/.test(lib), true);
check('guard() still opens the sign-in page', /async guard\(\)[\s\S]{0,200}login\.html/.test(lib), true);
process.exit(fail ? 1 : 0);
