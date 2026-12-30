// A voice workout that starts on a dead audio engine: checked before the coach's first line
import fs from 'fs';
const src = fs.readFileSync(process.argv[2] || 'workout.html', 'utf8').replace(/\r\n/g, '\n');
const a = src.indexOf('async function voiceCheckStart()'), b = src.indexOf('// How many health checks in a row');
if (a < 0 || b < a) throw new Error('markers');

// soundAfter: when the first engine's sound arrives (ms); newEngineWorks: whether a new one has sound
const run = async ({ soundAfter = Infinity, newEngineWorks = true, mic = true, leaveAt = Infinity }) => {
  const w = new Function('o', `
    let now = 0, workoutMode = 'voice', voiceMicStream = o.mic ? {} : null, engine = 1, listening = false;
    const rebuilds = [], log = [];
    const voiceVad = { blocks: 0 }, voiceDbg = m => log.push(m), pauseListening = () => { listening = false; };
    const setTimeout = (fn, ms) => { now += ms; if (now >= o.leaveAt) workoutMode = 'manual';
      if (engine === 1 ? now >= o.soundAfter : o.newEngineWorks) voiceVad.blocks++; Promise.resolve().then(fn); };
    const voiceRebuildAudio = async why => { rebuilds.push(now); engine++; listening = true; };
    ${src.slice(a, b)}
    return voiceCheckStart().then(() => ({ rebuilds, log, took: now, listening }));
  `);
  return w({ soundAfter, newEngineWorks, mic, leaveAt });
};
let fail = 0;
const check = (name, ok, extra) => { console.log((ok ? 'ok   ' : 'FAIL ') + name + (ok ? '' : '   ' + JSON.stringify(extra))); if (!ok) fail++; };

let r = await run({ soundAfter: 80 });
check('a normal start is not held up', r.rebuilds.length === 0 && r.took <= 100, r);
r = await run({ soundAfter: 700 });
check('a slow start is given time', r.rebuilds.length === 0 && r.took <= 800, r);
r = await run({});
check('a dead start gets a new engine after a second', r.rebuilds.length === 1 && r.rebuilds[0] === 1000 && r.took <= 1200, r);
check('...and phrases are not listened to before the first line', r.listening === false, r);
r = await run({ newEngineWorks: false });
check('it tries once, then starts the workout anyway', r.rebuilds.length === 1 && r.took <= 2600, r);
r = await run({ mic: false });
check('no mic (permission refused): nothing to wait for', r.rebuilds.length === 0 && r.took === 0, r);
r = await run({ leaveAt: 500 });
check('left voice mode meanwhile: no new engine', r.rebuilds.length === 0, r);
const start = src.match(/voicePrimeSpeech\(\)\.then\(voiceHoldMic\)\.then\(voiceCheckStart\)\.then\(\(\) => \{\s*start\(\);/);
check('the check comes after the mic opens and before the workout starts', !!start);
process.exit(fail ? 1 : 0);
