// LaroFit — speak Edge Function
// Turns one short line of coaching text into natural-sounding speech (WAV).
import { serve } from "https://deno.land/std@0.168.0/http/server.ts";

// Kokoro on DeepInfra (OpenAI's gpt-4o-mini-tts, used before, shuts down on 2027-01-06)
const SPEECH_URL = "https://api.deepinfra.com/v1/audio/speech";
const MODEL = "hexgrad/Kokoro-82M";
// The app's voice names (kept, so installed copies need no update) and the Kokoro voice each one plays
const VOICES: Record<string, string> = {
  marin: "af_heart",
  coral: "af_bella",
  cedar: "am_michael",
  ash: "am_fenrir",
};
const SPEED = 1.1;   // a little brisker than normal, as a trainer would talk

// SAFETY NET, until 2027-01-06: if DeepInfra can't be used, the old OpenAI voice says the line.
// After that date OpenAI refuses the request; this function can then be deleted.
async function oldVoice(text: string, voice: string): Promise<ArrayBuffer> {
  const response = await fetch("https://api.openai.com/v1/audio/speech", {
    method: "POST",
    headers: { "Content-Type": "application/json", "Authorization": `Bearer ${Deno.env.get("OPENAI_API_KEY")}` },
    body: JSON.stringify({ model: "gpt-4o-mini-tts", voice, input: text, response_format: "mp3" }),
  });
  if (!response.ok) throw new Error(`old voice failed (${response.status})`);
  return await response.arrayBuffer();
}

// Kokoro's sound is 24,000 samples a second, 16-bit, one channel. DeepInfra's MP3s were complete,
// but the iPhone stopped playing lines of more than one sentence part-way ("Say your reps when
// finished" was never heard, 2026-12-30). So the plain sound is asked for, and given a header here
// that states its true length. It is larger to download: about 48 KB for each second of speech.
const SAMPLE_RATE = 24000;
function toWav(pcm: ArrayBuffer): ArrayBuffer {
  const size = pcm.byteLength - pcm.byteLength % 2;   // whole 16-bit samples only
  if (size < SAMPLE_RATE / 5) throw new Error(`speech came back empty (${pcm.byteLength} bytes)`);
  const start = String.fromCharCode(...new Uint8Array(pcm, 0, 4));
  if (/^(RIFF|ID3|OggS|fLaC|\{)/.test(start)) throw new Error("speech came back in another format: " + start);
  const wav = new ArrayBuffer(44 + size), view = new DataView(wav);
  const word = (at: number, s: string) => { for (let i = 0; i < s.length; i++) view.setUint8(at + i, s.charCodeAt(i)); };
  word(0, "RIFF"); view.setUint32(4, 36 + size, true); word(8, "WAVE"); word(12, "fmt ");
  view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, SAMPLE_RATE, true); view.setUint32(28, SAMPLE_RATE * 2, true);
  view.setUint16(32, 2, true); view.setUint16(34, 16, true);
  word(36, "data"); view.setUint32(40, size, true);
  new Uint8Array(wav, 44).set(new Uint8Array(pcm, 0, size));
  return wav;
}

const MAX_TEXT_CHARS = 700;
// Spoken lines per user per UTC day. A voice workout is roughly 100–150.
const DAILY_LIMIT = 1000;
// How long to give the speech service before starting a second request alongside the first
const HEDGE_MS = 2500;

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

// Returns the user id for a signed-in user's access token, else null. The
// public anon key is a valid JWT but has no user behind it, so it is rejected.
async function getUserId(jwt: string): Promise<string | null> {
  const res = await fetch(`${Deno.env.get("SUPABASE_URL")}/auth/v1/user`, {
    headers: {
      "Authorization": `Bearer ${jwt}`,
      "apikey": Deno.env.get("SUPABASE_ANON_KEY")!,
    },
  });
  if (!res.ok) return null;
  const user = await res.json();
  return user?.id || null;
}

// Counts this call against the user's daily speech total (public.ai_usage_hit)
// and returns the new total. Throws if the counter can't be reached.
async function countCall(userId: string): Promise<number> {
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
  const res = await fetch(`${Deno.env.get("SUPABASE_URL")}/rest/v1/rpc/ai_usage_hit`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Authorization": `Bearer ${serviceKey}`,
      "apikey": serviceKey,
    },
    body: JSON.stringify({ p_user: userId, p_kind: "tts" }),
  });
  if (!res.ok) throw new Error(`usage counter failed (${res.status})`);
  return await res.json();
}

serve(async (req) => {
  // Handle CORS preflight
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);

  try {
    const tStart = Date.now();
    const jwt = (req.headers.get("Authorization") || "").replace("Bearer ", "").trim();
    if (!jwt) return json({ error: "Missing auth token" }, 401);
    const userId = await getUserId(jwt);
    if (!userId) return json({ error: "Invalid or expired token" }, 401);

    const speechKey = Deno.env.get("DEEPINFRA_API_KEY");
    let body;
    try {
      body = await req.json();
    } catch {
      return json({ error: "Invalid JSON" }, 400);
    }
    const text = typeof body?.text === "string" ? body.text.trim() : "";
    if (!text) return json({ error: "text is required" }, 400);
    if (text.length > MAX_TEXT_CHARS) return json({ error: "Text too long" }, 413);
    if (!Object.hasOwn(VOICES, body.voice)) return json({ error: "Voice not allowed" }, 400);

    if ((await countCall(userId)) > DAILY_LIMIT) {
      return json({ error: "Daily speech limit reached. Try again tomorrow." }, 429);
    }

    const tCounted = Date.now();

    // The speech service usually answers in about a second but now and then takes
    // ten. If the first request is still going after HEDGE_MS, a second is started
    // and whichever finishes first is used, so one slow request doesn't stall the coach.
    const aborts: AbortController[] = [];
    const attempt = async (): Promise<ArrayBuffer> => {
      if (!speechKey) throw new Error("DEEPINFRA_API_KEY is not set");
      const abort = new AbortController();
      aborts.push(abort);
      const response = await fetch(SPEECH_URL, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": `Bearer ${speechKey}`,
        },
        body: JSON.stringify({
          model: MODEL,
          voice: VOICES[body.voice],
          input: text,
          speed: SPEED,
          response_format: "pcm",
        }),
        signal: abort.signal,
      });
      if (!response.ok) {
        const data = await response.json().catch(() => null);
        const detail = data?.error?.message || data?.detail;
        throw new Error(typeof detail === "string" ? detail : `Speech failed (${response.status})`);
      }
      return toWav(await response.arrayBuffer());
    };

    let hedged = false;
    const first = attempt();
    const second = new Promise<ArrayBuffer>((resolve, reject) => {
      const timer = setTimeout(() => { hedged = true; attempt().then(resolve, reject); }, HEDGE_MS);
      // No second request once the first has answered; if the first failed, try again at once
      first.then(() => clearTimeout(timer), () => {
        if (!hedged) { clearTimeout(timer); hedged = true; attempt().then(resolve, reject); }
      });
    });

    let audio: ArrayBuffer, source = "deepinfra";
    try {
      audio = await Promise.any([first, second]);
    } catch (err) {
      const reason = err instanceof AggregateError ? err.errors[0] : err;
      console.error("DeepInfra speech failed:", reason?.message);
      try {
        audio = await oldVoice(text, body.voice);
        source = "openai";
      } catch {
        return json({ error: reason?.message || "Speech failed" }, 502);
      }
    } finally {
      for (const a of aborts) a.abort();   // stops whichever request is still running
    }

    return new Response(audio, {
      headers: {
        ...corsHeaders,
        "Content-Type": source === "openai" ? "audio/mpeg" : "audio/wav",
        "Access-Control-Expose-Headers": "X-Timing",
        "X-Timing": `setup=${tCounted - tStart};speech=${Date.now() - tCounted};hedged=${hedged ? 1 : 0};source=${source}`,
      },
    });

  } catch (err) {
    return json({ error: err.message }, 500);
  }
});
