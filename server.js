const express = require("express");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const PORT = process.env.PORT || 3000;
const ADMIN_PASSWORD = (process.env.ADMIN_PASSWORD || "fidgix123").trim();
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, "data");
const DATA_FILE = path.join(DATA_DIR, "products.json");
const SEED_FILE = path.join(__dirname, "data", "seed.json");
const MONGODB_URI = (process.env.MONGODB_URI || "").trim();
let SECRET = crypto.createHash("sha256").update("fidgix:" + ADMIN_PASSWORD).digest("hex");

// ---------- storage ----------
// If MONGODB_URI is set, everything is saved in MongoDB (free Atlas M0 works) so nothing is lost
// when the host restarts. Otherwise it falls back to data/products.json (fine for your own computer).

function fileStore() {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
  if (!fs.existsSync(DATA_FILE)) fs.copyFileSync(SEED_FILE, DATA_FILE);
  const load = () => JSON.parse(fs.readFileSync(DATA_FILE, "utf8"));
  const save = (d) => { fs.writeFileSync(DATA_FILE + ".tmp", JSON.stringify(d, null, 2)); fs.renameSync(DATA_FILE + ".tmp", DATA_FILE); };
  return {
    kind: "file",
    async getAll() { return load(); },
    async get(id) { return load().products.find(x => x.id === id) || null; },
    async add(p) { const d = load(); d.products.push(p); save(d); return p; },
    async update(id, p) {
      const d = load(); const i = d.products.findIndex(x => x.id === id);
      if (i < 0) return null;
      d.products[i] = { ...p, id }; save(d); return d.products[i];
    },
    async remove(id) { const d = load(); d.products = d.products.filter(x => x.id !== id); save(d); },
    async setSettings(patch) { const d = load(); d.settings = { ...d.settings, ...patch }; save(d); return d.settings; },
    async getAdmin() { try { return JSON.parse(fs.readFileSync(path.join(DATA_DIR, "admin.json"), "utf8")); } catch (e) { return null; } },
    async setAdmin(c) { fs.writeFileSync(path.join(DATA_DIR, "admin.json"), JSON.stringify(c)); },
    async clearAdmin() { try { fs.unlinkSync(path.join(DATA_DIR, "admin.json")); } catch (e) {} }
  };
}

async function mongoStore(uri) {
  const { MongoClient } = require("mongodb");
  const client = new MongoClient(uri, { serverSelectionTimeoutMS: 15000 });
  await client.connect();
  const db = client.db(process.env.MONGODB_DB || "fidgix");
  const products = db.collection("products");   // one document per product (each photo stays well under the 16MB limit)
  const settings = db.collection("settings");   // single document: _id "main"
  const admin = db.collection("admin");         // single document: _id "auth" (salted password hash, never sent to the browser)

  // First run only: copy the starter data from seed.json
  if (!(await settings.findOne({ _id: "main" }))) {
    const seed = JSON.parse(fs.readFileSync(SEED_FILE, "utf8"));
    await settings.insertOne({ _id: "main", ...seed.settings });
    if (seed.products.length) {
      await products.insertMany(seed.products.map((p, i) => { const { id, ...rest } = p; return { _id: id, ord: i, ...rest }; }));
    }
    console.log("MongoDB: starter data created");
  }

  const toProduct = (doc) => { const { _id, ord, ...rest } = doc; return { id: _id, ...rest }; };
  const toSettings = (doc) => { const { _id, ...rest } = doc || {}; return rest; };
  return {
    kind: "mongodb",
    async get(id) { const d = await products.findOne({ _id: id }); return d ? toProduct(d) : null; },
    async getAll(opts) {
      // light = leave out the (big) photo gallery; only the cover photo is sent for the shop grid
      const cur = opts && opts.light ? products.find({}, { projection: { images: 0 } }) : products.find({});
      const list = await cur.sort({ ord: 1 }).toArray();
      return { settings: toSettings(await settings.findOne({ _id: "main" })), products: list.map(toProduct) };
    },
    async add(p) { const { id, ...rest } = p; await products.insertOne({ _id: id, ord: Date.now(), ...rest }); return p; },
    async update(id, p) {
      const { id: _ignore, ...rest } = p;
      const r = await products.updateOne({ _id: id }, { $set: rest });
      return r.matchedCount ? { ...rest, id } : null;
    },
    async remove(id) { await products.deleteOne({ _id: id }); },
    async setSettings(patch) {
      await settings.updateOne({ _id: "main" }, { $set: patch }, { upsert: true });
      return toSettings(await settings.findOne({ _id: "main" }));
    },
    async getAdmin() { const d = await admin.findOne({ _id: "auth" }); return d ? { salt: d.salt, hash: d.hash } : null; },
    async setAdmin(c) { await admin.updateOne({ _id: "auth" }, { $set: { salt: c.salt, hash: c.hash } }, { upsert: true }); },
    async clearAdmin() { await admin.deleteOne({ _id: "auth" }); }
  };
}

let store; // set in start()

// --- tiny signed-cookie auth (no extra packages) ---
const sign = (v) => crypto.createHmac("sha256", SECRET).update(v).digest("hex");
const makeToken = () => { const exp = String(Date.now() + 7 * 864e5); return exp + "." + sign(exp); };
const validToken = (t) => {
  if (!t) return false;
  const [exp, sig] = t.split(".");
  const good = sign(exp); if (!exp || !sig || sig.length !== good.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(good))) return false;
  return Date.now() < Number(exp);
};
const getCookie = (req, name) => {
  const m = (req.headers.cookie || "").split(";").map(s => s.trim()).find(s => s.startsWith(name + "="));
  return m ? decodeURIComponent(m.slice(name.length + 1)) : "";
};
// --- admin password: starts as the ADMIN_PASSWORD env var; once the owner changes it in Admin, a salted hash in the database takes over ---
let credential = null; // { salt, hash } (hex) or null
const sha = (x) => crypto.createHash("sha256").update(String(x)).digest();
const updateSecret = () => { SECRET = crypto.createHash("sha256").update("fidgix:" + (credential ? credential.hash : ADMIN_PASSWORD)).digest("hex"); };
const hashPassword = (pw, salt) => crypto.scryptSync(pw, salt, 64);
function checkPassword(pw) {
  pw = String(pw || "").slice(0, 200);
  if (credential) return crypto.timingSafeEqual(hashPassword(pw, Buffer.from(credential.salt, "hex")), Buffer.from(credential.hash, "hex"));
  return crypto.timingSafeEqual(sha(pw), sha(ADMIN_PASSWORD));
}
// lock an IP for 15 min after 8 wrong passwords (login and change-password share this)
const tries = new Map();
const isLocked = (ip) => (tries.get(ip) || { until: 0 }).until > Date.now();
const noteFail = (ip) => { const t = tries.get(ip) || { n: 0, until: 0 }; t.n += 1; if (t.n >= 8) { t.until = Date.now() + 15 * 60 * 1000; t.n = 0; } tries.set(ip, t); if (tries.size > 5000) tries.clear(); };
const sessionCookie = (req) => {
  const secure = req.secure || req.headers["x-forwarded-proto"] === "https";
  return `fx_admin=${makeToken()}; HttpOnly; Path=/; SameSite=Strict; Max-Age=604800${secure ? "; Secure" : ""}`;
};

const auth = (req, res, next) => validToken(getCookie(req, "fx_admin")) ? next() : res.status(401).json({ error: "Not logged in" });

const MAX_PHOTOS = 6;
const okImg = (x) => typeof x === "string" && x.startsWith("data:image/") && x.length < 1.5e6;
const clean = (b) => {
  let imgs = Array.isArray(b.images) ? b.images.filter(okImg) : (okImg(b.image) ? [b.image] : []);
  imgs = imgs.slice(0, MAX_PHOTOS);
  while (imgs.length && imgs.reduce((n, x) => n + x.length, 0) > 8e6) imgs.pop(); // keep one product well under MongoDB's 16 MB limit
  return {
    name: String(b.name || "").trim().slice(0, 80),
    desc: String(b.desc || "").trim().slice(0, 200),
    price: Math.max(0, Math.round(Number(b.price) || 0)),
    emoji: String(b.emoji || "🧸").trim().slice(0, 8),
    tag: String(b.tag || "").trim().slice(0, 20),
    image: imgs[0] || "",          // cover photo (shop grid + cart)
    images: imgs,                  // full gallery (product preview)
    imageCount: imgs.length
  };
};

const app = express();
app.set("trust proxy", 1); // trust only ONE proxy hop (Render/Hostinger) so visitors cannot fake their IP with X-Forwarded-For
app.disable("x-powered-by");
app.use((req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "SAMEORIGIN");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  next();
});
app.use(express.json({ limit: "12mb" }));
app.use(express.static(path.join(__dirname, "public"), {
  setHeaders: (res, file) => { if (file.includes(`${path.sep}img${path.sep}`)) res.setHeader("Cache-Control", "public, max-age=604800"); }
}));

const wrap = (fn) => (req, res) => Promise.resolve(fn(req, res)).catch((e) => { console.error(e); res.status(500).json({ error: "Server error, please try again" }); });

// public
const light = (p) => { const { images, ...rest } = p; return rest; }; // shop list: cover photo only, gallery is fetched on preview
app.get("/api/products", wrap(async (req, res) => { const d = await store.getAll({ light: true }); res.json({ settings: d.settings, products: d.products.map(light) }); }));
app.get("/api/products/:id", wrap(async (req, res) => {
  const p = await store.get(req.params.id);
  if (!p) return res.status(404).json({ error: "Not found" });
  res.json(p);
}));

// admin
// login
app.post("/api/login", (req, res) => {
  const ip = req.ip || "unknown";
  if (isLocked(ip)) return res.status(429).json({ error: "Too many wrong tries. Please wait 15 minutes." });
  const ok = !!req.body && checkPassword(req.body.password);
  if (ok) tries.delete(ip); else noteFail(ip);
  setTimeout(() => {
    if (!ok) return res.status(401).json({ error: "Wrong password" });
    res.setHeader("Set-Cookie", sessionCookie(req));
    res.json({ ok: true });
  }, ok ? 0 : 700);
});

// change password (owner does this from the Admin page)
app.post("/api/password", auth, wrap(async (req, res) => {
  const ip = req.ip || "unknown";
  if (isLocked(ip)) return res.status(429).json({ error: "Too many wrong tries. Please wait 15 minutes." });
  const b = req.body || {};
  if (!checkPassword(b.current)) { noteFail(ip); return res.status(403).json({ error: "Current password is wrong" }); }
  tries.delete(ip);
  const np = String(b.next || "");
  if (np.length < 8) return res.status(400).json({ error: "New password must be at least 8 characters" });
  if (np.length > 200) return res.status(400).json({ error: "New password is too long" });
  if (["fidgix123", "change-me-please", "12345678", "password"].includes(np.toLowerCase())) return res.status(400).json({ error: "Please choose a less common password" });
  const salt = crypto.randomBytes(16);
  const c = { salt: salt.toString("hex"), hash: hashPassword(np, salt).toString("hex") };
  await store.setAdmin(c);
  credential = c; updateSecret();           // every other logged-in device is signed out
  res.setHeader("Set-Cookie", sessionCookie(req)); // this device stays signed in
  res.json({ ok: true });
}));
app.post("/api/logout", (req, res) => { res.setHeader("Set-Cookie", "fx_admin=; HttpOnly; Path=/; Max-Age=0"); res.json({ ok: true }); });
app.get("/api/me", auth, (req, res) => res.json({ ok: true }));

app.post("/api/products", auth, wrap(async (req, res) => {
  const p = clean(req.body); if (!p.name) return res.status(400).json({ error: "Name is required" });
  p.id = "p" + Date.now().toString(36); await store.add(p); res.json(p);
}));
app.put("/api/products/:id", auth, wrap(async (req, res) => {
  const p = clean(req.body); if (!p.name) return res.status(400).json({ error: "Name is required" });
  const u = await store.update(req.params.id, p);
  if (!u) return res.status(404).json({ error: "Not found" });
  res.json(u);
}));
app.delete("/api/products/:id", auth, wrap(async (req, res) => { await store.remove(req.params.id); res.json({ ok: true }); }));
app.put("/api/settings", auth, wrap(async (req, res) => {
  let n = String(req.body.whatsapp || "").replace(/\D/g, "");
  if (n.startsWith("00")) n = n.slice(2);
  if (n.startsWith("0")) n = "92" + n.slice(1); // 0300... -> 92300...
  res.json(await store.setSettings({ whatsapp: n }));
}));

// download a full backup (products, photos, settings) as one JSON file
app.get("/api/backup", auth, wrap(async (req, res) => {
  const d = await store.getAll();
  res.setHeader("Content-Disposition", `attachment; filename="fidgix-backup-${new Date().toISOString().slice(0, 10)}.json"`);
  res.json(d);
}));

app.get("/healthz", (req, res) => res.send("ok"));

(async () => {
  try {
    store = MONGODB_URI ? await mongoStore(MONGODB_URI) : fileStore();
  } catch (e) {
    console.error("Could not start storage:", e.message);
    process.exit(1);
  }
  try {
    if (process.env.RESET_ADMIN) { await store.clearAdmin(); console.log("⚠ RESET_ADMIN is set: admin password reset to ADMIN_PASSWORD. Remove RESET_ADMIN after this start!"); }
    credential = await store.getAdmin(); updateSecret();
  } catch (e) { console.error("Could not read admin password:", e.message); process.exit(1); }
  app.listen(PORT, () => {
    console.log(`Fidgix running → http://localhost:${PORT}   (storage: ${store.kind})`);
    console.log(`Admin panel   → http://localhost:${PORT}/admin.html`);
    if (!credential && (!process.env.ADMIN_PASSWORD || ["fidgix123", "change-me-please"].includes(ADMIN_PASSWORD))) console.log("⚠ WEAK/DEFAULT admin password in use. Set a strong ADMIN_PASSWORD before going live!");
    if (store.kind === "file" && process.env.NODE_ENV === "production") console.log("⚠ Using file storage. On free hosts this resets on restart. Set MONGODB_URI.");
  });
})();
