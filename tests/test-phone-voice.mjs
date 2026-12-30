// iOS 27: the phone's own voice cuts off the open mic. Checks that the real code from
// workout.html starts a new mic as soon as the line is over, and only when it is needed.
import fs from 'fs';
const src = fs.readFileSync(process.argv[2] || 'workout.html', 'utf8').replace(/\r\n/g, '\n');
const a = src.indexOf('let voicePhoneFrom = 0'), b = src.indexOf('// No markdown symbols, and "lbs"');
if (a < 0 || b < a) throw new Error('markers');

// A fake phone: a clock that only moves when told to, and a mic the voice can cut off
const make = () => new Function(`
  let now = 1000000, timers = [], id = 0;
  const Date = { now: () => now };
  const setTimeout = (fn, ms) => { timers.push({ id: ++id, at: now + ms, fn }); return id; };
  const clearTimeout = i => { timers = timers.filter(t => t.id !== i); };
  const run = ms => { const end = now + ms; for (;;) { const t = timers.filter(t => t.at <= end).sort((x, y) => x.at - y.at)[0]; if (!t) break; timers = timers.filter(x => x !== t); now = t.at; t.fn(); } now = end; };
  let workoutMode = 'voice', voiceReady = true, voicePhase = 'count_reps', voiceEarbudsOut = false, voiceOffEarbudsSince = 0;
  let voiceMicPending = null, voiceSpeaking = 0, voiceTrouble = 3, voiceMutedChecks = 1, voiceStopCurrent = null, voiceUtts = [];
  const document = { hidden: false }, spoken = [], rebuilt = [];
  const track = { muted: false, readyState: 'live' };
  let voiceMicStream = { getAudioTracks: () => [track] }, voiceCtx = { state: 'running' };
  const SpeechSynthesisUtterance = function (t) { this.text = t; };
  // Like iOS: "finished" comes straight away, whatever the length of the line
  const window = { speechSynthesis: { speak: u => { spoken.push(u.text); setTimeout(() => u.onend(), 10); }, cancel() {} } };
  const voiceRebuildAudio = why => { rebuilt.push(now); track.muted = false; voiceCtx.state = 'running'; };
  ${src.slice(a, b)}
  return { say: voiceSayWithPhone, run, rebuilt, spoken, track, at: () => now, ctx: voiceCtx,
           cutOff: () => { track.muted = true; voiceCtx.state = 'interrupted'; },
           set: o => { if ('phase' in o) voicePhase = o.phase; if ('speaking' in o) voiceSpeaking = o.speaking; if ('out' in o) voiceEarbudsOut = o.out; },
           waiting: () => !!voiceRepairTimer, trouble: () => voiceTrouble };
`)();

let fail = 0;
const check = (name, ok, extra = '') => { console.log((ok ? 'ok   ' : 'FAIL ') + name + (ok ? '' : '   ' + extra)); if (!ok) fail++; };
const line = 'Reverse Pendulums, 45 pounds, 15 reps.';

{ const p = make(), t0 = p.at(); p.say(line); p.run(1500); p.cutOff(); p.run(500);
  check('the mic is left alone while the line is still being said', p.rebuilt.length === 0 && p.waiting());
  p.run(8000);
  check('a cut-off mic is replaced once, soon after the line ends', p.rebuilt.length === 1 && p.rebuilt[0] - t0 < 5000, JSON.stringify(p.rebuilt.map(x => x - t0)));
  check('...the trouble count is cleared, so "Microphone is back" is not said', p.trouble() === 0);
  check('...and the check then stops', !p.waiting()); }
{ const p = make(); p.say(line); p.run(15000);
  check('a phone without the bug keeps its mic', p.rebuilt.length === 0 && !p.waiting()); }
{ const p = make(), t0 = p.at(); p.say('Set 2.'); p.run(2000); p.cutOff(); p.run(3000);
  check('a cut-off that comes after a very short line is still caught', p.rebuilt.length === 1, JSON.stringify(p.rebuilt)); }
{ const p = make(); p.say(line); p.say(line); p.run(1500); p.cutOff(); p.run(2500);
  check('two lines in a row: waits for the second', p.rebuilt.length === 0); p.run(6000);
  check('...then replaces the mic once', p.rebuilt.length === 1); }
{ const p = make(); p.set({ speaking: 1 }); p.say(line); p.run(1500); p.cutOff(); p.run(6000);
  check('another line playing is not cut off', p.rebuilt.length === 0); p.run(8000);
  check('...but it does not wait for ever', p.rebuilt.length === 1); }
{ const p = make(); p.say(line); p.run(1000); p.cutOff(); p.set({ phase: 'idle' }); p.run(9000);
  check('nothing is reopened after the workout has ended', p.rebuilt.length === 0 && !p.waiting()); }
{ const p = make(); p.say(line); p.run(1000); p.cutOff(); p.set({ out: true }); p.run(9000);
  check('nothing is reopened while the earbuds are out', p.rebuilt.length === 0); }
process.exit(fail ? 1 : 0);
