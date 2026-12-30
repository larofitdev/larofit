// LaroFit — trainer-interest Edge Function
// Takes the form for trainers on the public page (welcome.html), saves it in
// trainer_interest, and emails it to LaroFit. Anyone can call it, so it checks what
// it is sent, ignores the simplest robots, and stops at a number of entries an hour.
//
// Secrets: RESEND_API_KEY (without it entries are saved but not emailed).
import { createClient } from "npm:@supabase/supabase-js@2";

const HOURLY_LIMIT = 20, DAILY_LIMIT = 100;
const MAX_LOGO = 1000000;   // bytes; the page shrinks the picture first
const MAIL_FROM = "LaroFit <noreply@larofit.com>";
const MAIL_TO = "support@larofit.com";
const CLIENTS = ["Just starting", "1 to 10", "11 to 30", "31 to 100", "More than 100"];

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS, "Content-Type": "application/json" },
  });
}

// One line of plain text, no longer than max
const line = (v: unknown, max: number) =>
  String(v ?? "").replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, max);

const color = (v: unknown) => /^#[0-9a-f]{6}$/i.test(String(v ?? "")) ? String(v).toLowerCase() : null;

// The logo arrives as base64. Only a real PNG or JPEG is kept, judged by its first bytes.
function readLogo(v: unknown): { bytes: Uint8Array; type: string; ext: string } | null {
  const bytes = Uint8Array.from(atob(String(v)), (c) => c.charCodeAt(0));
  if (bytes.length > MAX_LOGO) return null;
  if ([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((b, i) => bytes[i] === b)) return { bytes, type: "image/png", ext: "png" };
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return { bytes, type: "image/jpeg", ext: "jpg" };
  return null;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);

  let body: Record<string, unknown>;
  try {
    const raw = await req.text();
    if (raw.length > MAX_LOGO * 1.4) return json({ error: "Too long" }, 413);
    body = JSON.parse(raw);
    if (!body || typeof body !== "object") throw new Error("not an object");
  } catch {
    return json({ error: "Bad request" }, 400);
  }

  // A field people can't see. Only a robot fills it in; it is told all went well.
  if (body.leave_empty) return json({ ok: true });

  const name = line(body.name, 100), email = line(body.email, 200).toLowerCase();
  const business = line(body.business, 150) || null;
  const app_name = line(body.app_name, 40) || null, website = line(body.website, 200) || null;
  const main_color = color(body.main_color), accent_color = color(body.accent_color);
  const clients = CLIENTS.includes(String(body.clients)) ? String(body.clients) : null;
  if (!name) return json({ error: "Please add your name." }, 400);
  if (!/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(email)) return json({ error: "Please check your email address." }, 400);
  let logo: ReturnType<typeof readLogo> = null;
  if (body.logo) {
    try { logo = readLogo(body.logo); } catch { /* not base64 */ }
    if (!logo) return json({ error: "Please use a PNG or JPEG picture for the logo." }, 400);
  }

  try {
    const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);

    for (const [hours, limit] of [[1, HOURLY_LIMIT], [24, DAILY_LIMIT]]) {
      const { count, error } = await admin.from("trainer_interest").select("id", { count: "exact", head: true })
        .gte("created_at", new Date(Date.now() - hours * 3600000).toISOString());
      if (error) throw error;
      if ((count || 0) >= limit) return json({ error: "Too many entries right now. Please try again later." }, 429);
    }

    let logo_path: string | null = null;
    if (logo) {
      logo_path = crypto.randomUUID() + "." + logo.ext;
      const { error } = await admin.storage.from("trainer-logos").upload(logo_path, logo.bytes, { contentType: logo.type });
      if (error) throw error;
    }
    const { data, error } = await admin.from("trainer_interest")
      .insert({ name, email, business, clients, app_name, main_color, accent_color, website, logo_path }).select("id").single();
    if (error) throw error;

    const key = Deno.env.get("RESEND_API_KEY");
    if (!key) {
      console.error("RESEND_API_KEY is not set: entry saved, no email sent");
    } else {
      // The entry is safe by now, so a fault with the email is logged and not shown
      try {
        const r = await fetch("https://api.resend.com/emails", {
          method: "POST",
          headers: { Authorization: "Bearer " + key, "Content-Type": "application/json" },
          body: JSON.stringify({
            from: MAIL_FROM, to: [MAIL_TO], reply_to: email,
            subject: "Trainer interested in LaroFit: " + (business || name),
            text: `Name: ${name}\nEmail: ${email}\nBusiness: ${business || "not given"}\nClients: ${clients || "not given"}\nApp name: ${app_name || "not given"}\nWebsite: ${website || "not given"}\nLogo: ${logo ? "yes, see the admin page" : "no"}\n\nReply to this email to write to them.`,
          }),
          signal: AbortSignal.timeout(8000),
        });
        if (r.ok) await admin.from("trainer_interest").update({ emailed: true }).eq("id", data.id);
        else console.error("Resend refused the email: " + r.status + " " + (await r.text()).slice(0, 300));
      } catch (e) {
        console.error("Email failed: " + e);
      }
    }
    return json({ ok: true });
  } catch (e) {
    console.error("trainer-interest failed: " + (e instanceof Error ? e.message : JSON.stringify(e)));
    return json({ error: "Could not save" }, 500);
  }
});
