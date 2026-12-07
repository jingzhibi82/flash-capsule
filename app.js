/* ============================================================
   个人信息管家 · Agent
   零依赖单页应用 —— 数据存浏览器数据库，LLM 可配置接入，
   未接入时内置规则引擎兜底（分类/关键词/关联/检索/问答/总结）
   ============================================================ */

/* ---------- 存储层 ---------- */
const DB = {
  keys: { notes: "pia_notes_v1", reports: "pia_reports_v1", settings: "pia_settings_v1", qa: "pia_qa_v1" },
  load(k, fallback) {
    try { const v = localStorage.getItem(this.keys[k]); return v ? JSON.parse(v) : fallback; }
    catch (e) { return fallback; }
  },
  save(k, v) { localStorage.setItem(this.keys[k], JSON.stringify(v)); }
};

let notes = DB.load("notes", []);
let reports = DB.load("reports", []);
let qaHistory = DB.load("qa", []);
let settings = Object.assign(
  { base: "", key: "", model: "", sync: { provider: "gist", token: "", gistId: "", auto: true, davUrl: "", davUser: "", davPass: "" } },
  DB.load("settings", {})
);

const saveAll = () => { DB.save("notes", notes); DB.save("reports", reports); DB.save("qa", qaHistory); DB.save("settings", settings); scheduleAutoPush(); };
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

/* ---------- 多套模型配置 ---------- */
if (!Array.isArray(settings.models)) settings.models = [];
function guessModelName(base, model) {
  const b = (base || "").toLowerCase();
  const tag =
    b.includes("deepseek") ? "DeepSeek" :
    (b.includes("bigmodel") || b.includes("zhipu")) ? "智谱" :
    b.includes("moonshot") ? "Kimi" :
    b.includes("openai") ? "OpenAI" :
    (b.includes("dashscope") || b.includes("aliyun")) ? "通义" :
    (b.includes("volces") || b.includes("volcengine")) ? "豆包" :
    b.includes("baichuan") ? "百川" : "";
  return (tag ? tag + " · " : "") + (model || "未命名模型");
}
// 迁移：老版本的单套 base/key/model → 第一条配置，并设为当前
if (!settings.models.length && settings.base && settings.model) {
  const m = {
    id: "m_" + uid(),
    name: guessModelName(settings.base, settings.model),
    base: settings.base, key: settings.key || "", model: settings.model,
  };
  settings.models.push(m);
  settings.activeModelId = m.id;
  DB.save("settings", settings);
}
const activeModel = () => settings.models.find(m => m.id === settings.activeModelId) || null;

function applyModel(id) {
  const m = settings.models.find(x => x.id === id);
  if (!m) return;
  settings.activeModelId = m.id;
  // 投影：全局仍以 settings.base/key/model 为准，调用处无需改动
  settings.base = m.base; settings.key = m.key; settings.model = m.model;
  saveAll(); updateCfgStatus(); renderModelUI();
}

function renderModelUI() {
  const sel = document.getElementById("cfgActive");
  if (!sel) return;
  sel.innerHTML = settings.models.length
    ? settings.models.map(m => `<option value="${m.id}">${esc(m.name || m.model)}</option>`).join("")
    : `<option value="">（还没有保存的模型）</option>`;
  if (settings.activeModelId) sel.value = settings.activeModelId;
}

const TYPE_LABEL = { idea: "💡 想法", material: "📄 资料", todo: "☑ 待办" };
const CATEGORIES = ["工作", "学习", "研究", "生活", "灵感", "资料", "其他"];

/* ---------- 规则引擎（兜底智能） ---------- */
const STOP = new Set(("的了是我有和就:not都不在人也对于上上下这个那个一个什么没有我们你们他们自己因为所以但是然后如果还是这样那样这么可以可能应该需要觉得以为作为等等之类的话说到说到确实非常真的比较稍微一点一些很多特别还是仍然依旧依然问题方面内容东西事情时候地方现在之前之后以后正在已经将要按照根据通过由于因此以及而且并且或者但是然而虽然不过那么就是其实另外此外比如例如等等".split("")));
const STOP2 = new Set(["一个", "一些", "这个", "那个", "什么", "自己", "我们", "他们", "没有", "可以", "应该", "需要", "觉得", "但是", "然后", "如果", "还是", "这样", "那样", "因为", "所以", "问题", "方面", "内容", "东西", "事情", "时候", "地方", "现在", "之前", "之后", "以后", "已经", "可能", "非常", "真的", "比较", "以及", "而且", "或者", "虽然", "不过", "就是", "其实", "另外", "此外", "例如", "比如"]);

function tokenize(text) {
  const t = text.toLowerCase();
  const out = [];
  // 英文/数字词
  (t.match(/[a-z0-9_+#.-]{2,}/g) || []).forEach(w => { if (!/^\d+$/.test(w)) out.push(w); });
  // 中文 2~4 字 n-gram
  const segs = t.match(/[\u4e00-\u9fa5]{2,}/g) || [];
  for (const seg of segs) {
    for (let n = 4; n >= 2; n--) {
      for (let i = 0; i + n <= seg.length; i++) {
        const g = seg.slice(i, i + n);
        if (!STOP2.has(g)) out.push(g);
      }
    }
    // 单字不算关键词，补全量切片保证覆盖
    for (let i = 0; i < seg.length; i++) { /* 单字跳过 */ }
  }
  return out;
}

// 虚字：切短语用（在这些字处断开，避免跨词碎片）；边界停用字：gram 以其开头/结尾视为跨词碎片
const SPLIT_CHARS = "的了是在和与及或把被向对着从到于将就很得太更又还再都只然而虽但因此所以并且呢吧啊吗呀嘛之年月日号做";
const EDGE_RE = new RegExp("^[的了是在和与及或把被向对着从到于将得很也太更又还再就都只然而虽但因此所以并且呢吧啊吗呀嘛之其这个那]|[" + "的了是在和与及或把被向对着从到于将得很也太更又还再就都只然而虽但因此所以并且呢吧啊吗呀嘛之其这个那完做整罢掉]$");

/* 浏览器内置 ICU 真分词（pia-dict.js 提供，与大爆炸共用词典）。
   有它就别再拿 n-gram 猜词了——真词直接来自词典切分，不会冒出「试大」「炸存」这类碎片。 */
function icuKeywords(text, topN) {
  if (!window.PIA_SEGMENT) return null;
  const STOP = new Set(("的 了 是 在 和 与 及 或 把 被 向 对 着 从 到 于 将 就 很 得 太 更 又 还 再 都 只 而 虽 但 "
    + "因此 所以 并且 呢 吧 啊 吗 呀 嘛 之 其 这 那 有 没 我 你 他 也 会 能 可 要 说 前 后 里 中 上 下 个 些 "
    + "我们 你们 他们 什么 这个 那个 因为 但是 如果 已经 还有 一个 一些 这样 那样 之后 之前 里面 一下 一种 "
    + "时候 现在 记得 值得 需要 可以 应该 可能 关于 对于 通过 以及 其中 这些 那些 一下 罢了").split(/\s+/));
  const freq = {};
  for (const t of window.PIA_SEGMENT(text)) {
    const w = t.text.trim();
    if (!w || STOP.has(w)) continue;
    if (/^\d+$/.test(w)) continue;                    // 纯数字（年份、编号）
    if (/^[\u4e00-\u9fa5]$/.test(w)) continue;        // 单字虚字
    const low = w.toLowerCase();
    freq[low] = (freq[low] || 0) + 1;
  }
  const words = Object.keys(freq).sort((a, b) => freq[b] - freq[a] || b.length - a.length);
  const kept = [];
  for (const w of words) {
    if (kept.some(k => k.length > w.length && k.includes(w))) continue;
    kept.push(w);
    if (kept.length >= topN) break;
  }
  return kept;
}

function extractKeywords(text, topN = 6) {
  const icu = icuKeywords(text, topN);
  if (icu) return icu;   // 无 ICU 的老浏览器才走下面的 gram 规则兜底
  const freq = {};
  // 英文/数字词：整词统计
  (text.toLowerCase().match(/[a-z0-9_+#.\-]{2,}/g) || []).forEach(w => {
    if (!/^\d+$/.test(w)) freq[w] = (freq[w] || 0) + 1;
  });
  // 中文：连续汉字段 → 按虚字切短语 → 短语内取 2~4 字 gram，掐掉跨词边界的碎片
  (text.match(/[\u4e00-\u9fa5]{2,}/g) || []).forEach(seg => {
    seg.split(new RegExp("[" + SPLIT_CHARS + "]")).forEach(sub => {
      if (sub.length < 2) return;
      const grams = new Set();
      for (let n = Math.min(4, sub.length); n >= 2; n--) {
        for (let i = 0; i + n <= sub.length; i++) {
          const g = sub.slice(i, i + n);
          if (STOP2.has(g) || EDGE_RE.test(g)) continue;
          grams.add(g);
        }
      }
      // 整段短语（≤4字）最像真词：剪掉尾巴虚字后加分（"拱窗做"→"拱窗"）
      const core = sub.replace(new RegExp("[" + SPLIT_CHARS + "]+$"), "");
      if (core.length >= 2 && core.length <= 4 && !STOP2.has(core)) freq[core] = (freq[core] || 0) + 2;
      // ≥3字且非整段的 gram 多半跨词，只给象征分——只有重复出现（freq≥2）才可能上来
      grams.forEach(g => { freq[g] = (freq[g] || 0) + (g.length >= 3 ? 0.4 : 1); });
    });
  });
  // 频率优先（重复出现的才是硬词），同分时长词在前；已被选中长词覆盖的短词剔除
  const words = Object.keys(freq).sort((a, b) => freq[b] - freq[a] || b.length - a.length);
  const kept = [];
  for (const w of words) {
    if (kept.some(k => k.length > w.length && k.includes(w))) continue;
    kept.push(w);
    if (kept.length >= topN) break;
  }
  return kept;
}

function ruleClassify(text) {
  const t = text.toLowerCase();
  if (/(待办|todo|记得|需要去|要去|截止|前完成|deadline|办理|预约|提醒|别忘|得去|买|缴|提交|回复|发邮件|打电话)/i.test(t)) return "todo";
  if (/(https?:\/\/|www\.|\.pdf|文献|论文|报告|摘要|出处|引用|书单|链接|资料|档案|原文|文件)/i.test(t)) return "material";
  return "idea";
}

function ruleCategory(text) {
  const t = text.toLowerCase();
  const map = [
    ["研究", /(论文|课题|文献|研究|史料|档案|考|钩沉|方法论)/],
    ["学习", /(读书|课|学|笔记|批注|章节|教程)/],
    ["工作", /(会议|项目|同事|客户|邮件|汇报|排期|评审)/],
    ["生活", /(家里|买菜|快递|预约|体检|缴费|孩子|父母|朋友|吃饭)/],
    ["资料", /(链接|http|报告|pdf|文档|数据)/],
    ["灵感", /(灵感|想法|说不定|如果|也许|构思|点子|类比)/]
  ];
  for (const [cat, re] of map) if (re.test(t)) return cat;
  return "其他";
}

function ruleTodos(text) {
  const parts = text.split(/[。；;！!？?\n]+/).map(s => s.trim()).filter(Boolean);
  const picked = [];
  for (const p of parts) {
    if (/(^(记得|需要|要|得|准备|去|买|完成|提交|回复|整理|检查|联系|预约)|截止|前完成|别忘|todo)/i.test(p)) {
      picked.push(p.replace(/^(?:那就|然后|另外|还有|首先)[，,]?/, "").slice(0, 80));
    }
  }
  return picked.slice(0, 5);
}

function simScore(a, b) {
  const ka = new Set([...extractKeywords(a, 10), ...a.toLowerCase().match(/[a-z0-9_+#.-]{2,}/g) || []]);
  const kb = new Set([...extractKeywords(b, 10), ...b.toLowerCase().match(/[a-z0-9_+#.-]{2,}/g) || []]);
  if (!ka.size || !kb.size) return 0;
  let inter = 0;
  ka.forEach(k => { if (kb.has(k)) inter++; });
  return inter / Math.min(ka.size, kb.size);
}

function findRelated(note, k = 3) {
  return notes
    .filter(n => n.id !== note.id)
    .map(n => ({ n, s: simScore(note.text + " " + (note.tags || []).join(" "), n.text + " " + (n.tags || []).join(" ")) }))
    .filter(x => x.s > 0.08)
    .sort((a, b) => b.s - a.s)
    .slice(0, k)
    .map(x => x.n);
}

/* ---------- 大模型接入层 ---------- */
function llmReady() { return !!(settings.base && settings.model && settings.key); }

async function llmChat(messages, { json = false, temperature = 0.4, maxTokens = 1600 } = {}) {
  const url = settings.base.replace(/\/+$/, "") + "/chat/completions";
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Authorization": "Bearer " + settings.key },
    body: JSON.stringify({
      model: settings.model, messages, temperature, max_tokens: maxTokens,
      ...(json ? { response_format: { type: "json_object" } } : {})
    })
  });
  if (!res.ok) {
    const t = await res.text().catch(() => "");
    throw new Error("接口返回 " + res.status + "：" + t.slice(0, 200));
  }
  const data = await res.json();
  return (data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content || "").trim();
}

function parseJSON(s) {
  let t = s.trim().replace(/^```(?:json)?/i, "").replace(/```$/, "").trim();
  const m = t.match(/[\{[\s\S]*[\}\]]/);
  if (m) t = m[0];
  return JSON.parse(t);
}

/* ---------- 单条记录自动处理 ---------- */
async function processNote(note) {
  if (llmReady()) {
    try {
      const sys = "你是个人信息管家的处理引擎。对用户的一条记录输出 JSON，字段：" +
        "type(idea|material|todo 二选一，若用户已选类型但内容明显不符可纠正)、category(从 工作/学习/研究/生活/灵感/资料/其他 中选一)、" +
        "tags(数组，2-5个短标签，可用用户已有标签)、keywords(数组，3-6个关键词，用于检索)、" +
        "summary(一句话摘要，40字内)、todos(数组，从文本中提取的行动项，每条是完整短句，无则空数组)。只输出 JSON。";
      const user = "用户选择的类型：" + TYPE_LABEL[note.type] + "\n记录内容：\n" + note.text +
        (note.userTags && note.userTags.length ? "\n用户自选标签（必须保留在 tags 里，并放在最前）：" + note.userTags.join("、") : "");
      const out = parseJSON(await llmChat(
        [{ role: "system", content: sys }, { role: "user", content: user }],
        { json: true, temperature: 0.2 }
      ));
      note.type = ["idea", "material", "todo"].includes(out.type) ? out.type : note.type;
      note.category = out.category || ruleCategory(note.text);
      const userTags = note.userTags || [];
      const llmTags = Array.isArray(out.tags) ? out.tags.map(t => String(t).replace(/^#/, "").trim()).filter(Boolean) : [];
      note.tags = [...new Set([...userTags, ...llmTags])].slice(0, 8);
      note.keywords = Array.isArray(out.keywords) ? out.keywords.slice(0, 8) : extractKeywords(note.text);
      note.summary = out.summary || "";
      note.todos = Array.isArray(out.todos) ? out.todos.slice(0, 8).map(t => ({ text: String(t).slice(0, 100), done: false })) : ruleTodos(note.text);
      note.engine = "llm";
      return note;
    } catch (e) {
      console.warn("LLM 处理失败，回退规则引擎：", e);
      toast("大模型处理失败，已用规则引擎兜底");
    }
  }
  // 规则引擎兜底
  note.type = note.type === "idea" && ruleClassify(note.text) !== "idea" ? ruleClassify(note.text) : note.type;
  note.category = ruleCategory(note.text);
  note.keywords = extractKeywords(note.text);
  note.summary = note.text.length > 45 ? note.text.slice(0, 42) + "…" : "";
  note.todos = note.type === "todo" || /待办|记得|截止|需要/.test(note.text) ? ruleTodos(note.text).map(t => ({ text: t, done: false })) : [];
  note.engine = "rule";
  return note;
}

/* ============================================================
   图片入库（C）：IndexedDB 存原图 · 缩略图随记录同步 · 视觉识别
   ============================================================ */
const IMG_DB = "pia_images";
function imgOpen() {
  return new Promise((res, rej) => {
    const rq = indexedDB.open(IMG_DB, 1);
    rq.onupgradeneeded = () => { if (!rq.result.objectStoreNames.contains("imgs")) rq.result.createObjectStore("imgs"); };
    rq.onsuccess = () => res(rq.result);
    rq.onerror = () => rej(rq.error);
  });
}
async function imgPut(id, blob) {
  const db = await imgOpen();
  return new Promise((res, rej) => {
    const tx = db.transaction("imgs", "readwrite");
    tx.objectStore("imgs").put(blob, id);
    tx.oncomplete = () => res(); tx.onerror = () => rej(tx.error);
  });
}
async function imgGet(id) {
  const db = await imgOpen();
  return new Promise(res => {
    const rq = db.transaction("imgs").objectStore("imgs").get(id);
    rq.onsuccess = () => res(rq.result || null);
    rq.onerror = () => res(null);
  });
}
async function imgDel(id) {
  try {
    const db = await imgOpen();
    await new Promise(res => {
      const tx = db.transaction("imgs", "readwrite");
      tx.objectStore("imgs").delete(id);
      tx.oncomplete = () => res();
    });
  } catch (e) { /* 忽略 */ }
}

function makeThumb(dataUrl, max = 256) {
  return new Promise(res => {
    const img = new Image();
    img.onload = () => {
      const scale = Math.min(1, max / Math.max(img.width, img.height));
      const c = document.createElement("canvas");
      c.width = Math.max(1, Math.round(img.width * scale));
      c.height = Math.max(1, Math.round(img.height * scale));
      c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
      try { res(c.toDataURL("image/jpeg", 0.72)); } catch (e) { res(dataUrl); }
    };
    img.onerror = () => res(dataUrl);
    img.src = dataUrl;
  });
}

// 识别用图：优先本机原图压到 1024px（OCR 需要足够分辨率）；跨设备同步来的记录只有缩略图
// index 指定多图中的第几张；不传则取第一张（兼容旧调用）
async function imageForVision(note, index) {
  const imgs = note.images || (note.imageId ? [{ id: note.imageId, thumb: note.thumb }] : []);
  const ref = imgs.length ? imgs[index || 0] : null;
  if (!ref) return "";
  if (ref.id) {
    try {
      const blob = await imgGet(ref.id);
      if (blob) {
        const dataUrl = await new Promise(res => {
          const r = new FileReader();
          r.onload = () => res(r.result);
          r.readAsDataURL(blob);
        });
        return await makeThumb(dataUrl, 1024);
      }
    } catch (e) { console.warn("读取原图失败，退回缩略图", e); }
  }
  return ref.thumb || "";
}

// 选看图模型：当前激活的勾了就用它；否则找列表里勾了的
function visionModel() {
  const cur = activeModel();
  if (cur && cur.vision && cur.base && cur.key && cur.model) return cur;
  return settings.models.find(m => m.vision && m.base && m.key && m.model) || null;
}

// 识别单张图，返回 {text,desc,keywords,category,summary}；失败抛错
async function visionOne(m, imageUrl) {
  const sys = "你是个人信息管家的图片识别引擎。对用户拍下或贴入的图片输出 JSON：" +
    "text(图中出现的全部文字，如实转录，无文字则空字符串)、desc(画面内容描述，60字内，平实准确)、" +
    "keywords(数组，3-6个检索关键词)、category(从 工作/学习/研究/生活/灵感/资料/其他 选一)、" +
    "summary(一句话概括这条记录，40字内)。只输出 JSON。";
  const user = [
    { type: "image_url", image_url: { url: imageUrl } },
    { type: "text", text: "识别这张图片并输出 JSON。若图中有文字，务必逐字准确转录，不要概括。" }
  ];
  const url = m.base.replace(/\/+$/, "") + "/chat/completions";
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Authorization": "Bearer " + m.key },
    body: JSON.stringify({ model: m.model, messages: [{ role: "system", content: sys }, { role: "user", content: user }], temperature: 0.2, max_tokens: 1200 })
  });
  if (!res.ok) throw new Error("接口返回 " + res.status);
  const data = await res.json();
  const content = ((data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content) || "").trim();
  return parseJSON(content) || {};
}

async function visionAnalyze(note) {
  const m = visionModel();
  const imgs = note.images || (note.imageId ? [{ id: note.imageId, thumb: note.thumb }] : []);
  if (!m || !imgs.length) { note.imgStatus = "pending"; return note; }
  note.imgStatus = "running";
  try {
    const outs = [];
    let lastErr = null;
    for (let i = 0; i < imgs.length; i++) {
      const imageUrl = await imageForVision(note, i);
      if (!imageUrl) { lastErr = new Error("取不到第 " + (i + 1) + " 张图片数据"); continue; }
      try { outs.push(await visionOne(m, imageUrl)); }
      catch (e) { lastErr = e; console.warn("第 " + (i + 1) + " 张识别失败：", e.message); }
    }
    if (!outs.length) throw lastErr || new Error("全部图片识别失败");

    if (outs.length === 1) {
      const o = outs[0];
      const ocr = String(o.text || "").trim(), desc = String(o.desc || "").trim();
      const body = (desc ? desc : "") + (ocr ? (desc ? "\n🖼 图中文字：" : "") + ocr : "");
      if (body) note.text = body;
      note.category = o.category || ruleCategory(note.text);
      note.keywords = Array.isArray(o.keywords) ? o.keywords.slice(0, 8) : extractKeywords(note.text);
      note.summary = String(o.summary || "").slice(0, 60);
    } else {
      // 多图：逐张正文分块拼接、中文 OCR 去重、关键词合并去重
      const blocks = outs.map((o, i) => {
        const ocr = String(o.text || "").trim(), desc = String(o.desc || "").trim();
        const head = "【第" + (i + 1) + "张】" + (desc || "");
        return ocr ? head + (desc ? "\n🖼 图中文字：" : "") + ocr : head;
      }).filter(Boolean);
      note.text = blocks.join("\n");
      const allWords = outs.map(o => String(o.text || "").trim()).filter(Boolean);
      const seen = new Set(), dedup = [];
      for (const w of allWords) { if (!seen.has(w)) { seen.add(w); dedup.push(w); } }
      const kw = [];
      for (const o of outs) if (Array.isArray(o.keywords)) for (const k of o.keywords) if (k && !kw.includes(k)) kw.push(k);
      note.keywords = kw.slice(0, 10);
      note.category = outs.find(o => o.category)?.category || ruleCategory(note.text);
      note.summary = "共 " + outs.length + " 张图：" + outs.map(o => String(o.summary || o.desc || "").slice(0, 20)).filter(Boolean).join("；").slice(0, 56);
    }
    note.type = "material";
    note.engine = "llm";
    note.imgStatus = "done"; // 有任一图识别成功即算完成
    note.imgErr = lastErr && outs.length < imgs.length ? "部分图片未识别：" + String(lastErr.message || lastErr).slice(0, 80) : "";
  } catch (e) {
    console.warn("图片识别失败：", e);
    note.imgStatus = "fail";
    note.imgErr = String(e.message || e).slice(0, 120);
  }
  return note;
}

function verifyImage(dataUrl) {
  return new Promise(res => {
    const img = new Image();
    img.onload = () => res(true);
    img.onerror = () => res(false);
    img.src = dataUrl;
  });
}

// 单张文件的异步读取 + 校验 + 缩略图，成功返回 {id, thumb, file}
function readImageFile(file) {
  return new Promise((resolve, reject) => {
    if (!file || !/^image\//.test(file.type)) { reject(new Error("非图片文件")); return; }
    if (file.size > 25 * 1024 * 1024) { reject(new Error("图片太大（超 25MB）")); return; }
    const reader = new FileReader();
    reader.onload = async () => {
      try {
        const dataUrl = reader.result;
        if (!(await verifyImage(dataUrl))) { reject(new Error("图片损坏或格式不支持")); return; }
        const thumb = await makeThumb(dataUrl);
        resolve({ id: "img_" + uid(), thumb, file });
      } catch (e) { reject(e); }
    };
    reader.onerror = () => reject(new Error("读取失败"));
    reader.readAsDataURL(file);
  });
}

// 支持一条多图：传入文件数组或单个文件；全部合并成一条记录。
// images 存每张 {id, thumb}；兼容字段 imageId/thumb 仍指向第一张（老代码路径零回归）。
async function captureImageFile(files, opts = {}) {
  const list = (Array.isArray(files) ? files : [files]).filter(Boolean);
  if (!list.length) return;
  const results = [];
  for (const f of list) {
    try { results.push(await readImageFile(f)); }
    catch (e) { console.warn("跳过一张图片：", e.message); }
  }
  if (!results.length) { toast("没有可用的图片"); return; }
  const images = results.map(r => ({ id: r.id, thumb: r.thumb }));
  const note = {
    id: uid(), type: "material", text: "📷 图片记录" + (results.length > 1 ? "（" + results.length + " 张）" : "") + (opts.hint ? "（" + opts.hint + "）" : ""),
    tags: [], category: "", keywords: [], summary: "", todos: [], related: [],
    engine: "", createdAt: Date.now(), updatedAt: Date.now(),
    images, imageId: images[0].id, thumb: images[0].thumb, imgStatus: "pending"
  };
  // 原图逐张存本机 IndexedDB
  for (const r of results) {
    try { await imgPut(r.id, r.file); } catch (e) { console.warn("原图存档失败（不影响记录本身）", e); }
  }
  notes.unshift(note);
  saveAll();
  refreshAll();
  if (visionModel()) {
    toast(results.length > 1 ? results.length + " 张图已入库，逐张识别中……" : "图片已入库，识别中……");
    await visionAnalyze(note);
    note.updatedAt = Date.now();
    saveAll();
    toast(note.imgStatus === "done" ? "识别完成：" + clip(note.summary || note.text, 40) : "识别没成功，已标「待识别」，可在设置里补跑");
  } else {
    toast("图片已存档（待识别）——配好看图模型后可在设置里补跑");
  }
  refreshAll();
  if (opts.after) opts.after(note);
}

function renderImgStats() {
  const el = document.getElementById("imgStats");
  if (!el) return;
  const imgs = notes.filter(n => n.thumb);
  const pend = imgs.filter(n => n.imgStatus !== "done").length;
  const vm = visionModel();
  el.innerHTML = `图片记录 <b>${imgs.length}</b> 张 · 待识别 <b>${pend}</b> 张<br>` +
    (vm ? "看图模型：● " + esc(vm.name || vm.model) + "（入库自动识别）"
        : "看图模型：○ 未配置 —— 在上方「大模型接入」保存一套勾了「支持看图」的配置即可");
}

window.rerunVision = async function (id) {
  const n = notes.find(x => x.id === id);
  if (!n || !n.thumb) return;
  if (!visionModel()) { toast("先在设置里保存一套勾了「支持看图」的模型配置"); return; }
  toast("识别中……");
  await visionAnalyze(n);
  n.updatedAt = Date.now();
  saveAll(); refreshAll();
  if (!document.getElementById("noteModal").classList.contains("hidden")) openNote(n.id);
  toast(n.imgStatus === "done" ? "识别完成" : "识别没成功：" + (n.imgErr || "换个模型再试"));
};

window.viewOriginal = async function (id, index) {
  const n = notes.find(x => x.id === id);
  if (!n) return;
  const imgs = n.images || (n.imageId ? [{ id: n.imageId, thumb: n.thumb }] : []);
  const ref = imgs[index || 0];
  const img = document.getElementById("origImg_" + (index || 0)) || document.getElementById("origImg");
  if (!ref || !img) return;
  if (ref.id) {
    const blob = await imgGet(ref.id);
    if (blob) {
      const r = new FileReader();
      r.onload = () => { img.src = r.result; toast("已切换为本机原图（第 " + ((index || 0) + 1) + " 张）"); };
      r.readAsDataURL(blob);
      return;
    }
  }
  toast("原图不在本机（这条是从其他设备同步来的），显示的是缩略图");
};

// 详情弹窗内的图片区：多图平铺，每张可点加载本机原图
function renderDetailImages(n) {
  const imgs = n.images || (n.imageId ? [{ id: n.imageId, thumb: n.thumb }] : []);
  if (!imgs.length) return "";
  const thumbs = imgs.map((im, i) =>
    `<img id="origImg_${i}" class="note-thumb-lg" src="${im.thumb}" onclick="viewOriginal('${n.id}',${i})" title="第 ${i + 1} 张，点击加载本机原图" />`
  ).join("");
  return `<div class="kv"><div class="kv-label">图片${imgs.length > 1 ? "（" + imgs.length + " 张）" : ""}</div><div class="detail-imgs">${thumbs}</div></div>`;
}

/* ---------- 视图路由 ---------- */
const views = ["compose", "library", "todos", "qa", "digest", "settings"];
let currentView = "compose";
let composeType = "idea";

document.querySelectorAll(".nav-item").forEach(btn => {
  btn.addEventListener("click", () => {
    if (btn.id === "btnQuickNav") { location.hash = "#/quick"; return; }
    switchView(btn.dataset.view);
  });
});
function switchView(v) {
  currentView = v;
  document.querySelectorAll(".nav-item").forEach(b => b.classList.toggle("active", !!b.dataset.view && b.dataset.view === v));
  document.querySelectorAll(".view").forEach(s => s.classList.toggle("active", s.id === "view-" + v));
  if (v === "library") renderLibrary();
  if (v === "todos") renderTodos();
  if (v === "qa") renderQAHistory();
  if (v === "digest") renderReports();
  if (v === "settings") renderSettings();
  if (v === "quick") { renderRecentCaps(); setTimeout(() => { const t = document.getElementById("quickText"); if (t && !document.getElementById("btnVoice").classList.contains("rec")) t.focus(); }, 80); }
  renderSidebarStats();
}

/* ---------- Toast ---------- */
let toastTimer = null;
function toast(msg, ms = 2400) {
  const t = document.getElementById("toast");
  t.textContent = msg; t.classList.remove("hidden");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.add("hidden"), ms);
}

/* ---------- 快速记录 ---------- */
document.querySelectorAll(".type-chip").forEach(c => {
  c.addEventListener("click", () => {
    composeType = c.dataset.type;
    document.querySelectorAll(".type-chip").forEach(x => x.classList.toggle("active", x === c));
  });
});

document.getElementById("btnSave").addEventListener("click", async () => {
  const text = document.getElementById("composeText").value.trim();
  if (!text) { toast("先写点什么吧"); return; }
  const tagRaw = document.getElementById("composeTags").value.trim();
  const note = {
    id: uid(), type: composeType, text,
    tags: tagRaw ? tagRaw.split(/[，,\s、]+/).filter(Boolean) : [],
    category: "", keywords: [], summary: "", todos: [],
    related: [], engine: "", createdAt: Date.now(), updatedAt: Date.now()
  };
  const btn = document.getElementById("btnSave");
  btn.disabled = true; btn.textContent = "✦ Agent 处理中…";
  try {
    await processNote(note);
    note.related = findRelated(note).map(n => n.id);
    notes.unshift(note);
    saveAll();
    document.getElementById("composeText").value = "";
    document.getElementById("composeTags").value = "";
    renderLastProcessed(note);
    toast("已保存并完成自动处理（" + (note.engine === "llm" ? "大模型" : "规则引擎") + "）");
    renderSidebarStats();
  } finally {
    btn.disabled = false; btn.textContent = "保存并自动处理";
  }
});

function renderLastProcessed(note) {
  const box = document.getElementById("lastProcessed");
  const relNames = (note.related || []).map(id => notes.find(n => n.id === id)).filter(Boolean);
  box.innerHTML = `
    <div class="process-card">
      <h3>✦ Agent 处理结果</h3>
      <div class="process-meta">
        <span class="chip">${TYPE_LABEL[note.type]}</span>
        <span class="chip gray">分类：${note.category}</span>
        ${(note.tags || []).map(t => `<span class="chip plain">#${esc(t)}</span>`).join("")}
        ${note.engine === "llm" ? '<span class="chip amber">大模型</span>' : '<span class="chip gray">规则引擎</span>'}
      </div>
      ${note.summary ? `<div class="process-summary"><b>摘要</b>：${esc(note.summary)}</div>` : ""}
      ${(note.keywords || []).length ? `<div class="note-kw"><b style="font-size:12px;color:var(--ink-3)">关键词</b>` + note.keywords.map(k => `<span class="chip gray">${esc(k)}</span>`).join("") + `</div>` : ""}
      ${(note.todos || []).length ? `<div class="process-summary"><b>提取待办</b>：${note.todos.map(t => esc(t.text)).join("；")}</div>` : ""}
      ${relNames.length ? `<div class="process-related">🔗 关联到：${relNames.map(n => `<span class="chip gray" style="cursor:pointer" onclick="openNote('${n.id}')">${esc((n.text || "").slice(0, 18))}…</span>`).join(" ")}</div>` : ""}
    </div>`;
}

/* ---------- 全部内容 / 检索 ---------- */
const searchBox = document.getElementById("searchBox");
["input"].forEach(ev => searchBox.addEventListener(ev, renderLibrary));
["change"].forEach(ev => ["filterType", "filterCategory", "filterTag"].forEach(id =>
  document.getElementById(id).addEventListener(ev, renderLibrary)
));

function escapeReg(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"); }
function highlight(text, q) {
  if (!q) return esc(text);
  return esc(text).replace(new RegExp(escapeReg(esc(q)), "gi"), m => `<em>${m}</em>`);
}

function renderLibrary() {
  // 分类/标签下拉选项
  const cats = [...new Set(notes.map(n => n.category).filter(Boolean))];
  const tags = [...new Set(notes.flatMap(n => n.tags || []))];
  fillSelect("filterCategory", cats, "全部分类");
  fillSelect("filterTag", tags, "全部标签");

  const q = searchBox.value.trim();
  const ft = document.getElementById("filterType").value;
  const fc = document.getElementById("filterCategory").value;
  const fg = document.getElementById("filterTag").value;

  let list = notes;
  if (ft) list = list.filter(n => n.type === ft);
  if (fc) list = list.filter(n => n.category === fc);
  if (fg) list = list.filter(n => (n.tags || []).includes(fg) || (n.keywords || []).includes(fg));
  if (q) {
    const ql = q.toLowerCase();
    list = list.filter(n =>
      n.text.toLowerCase().includes(ql) ||
      (n.summary || "").includes(q) ||
      (n.tags || []).some(t => t.toLowerCase().includes(ql)) ||
      (n.keywords || []).some(k => k.toLowerCase().includes(ql))
    );
    // 相关度排序：命中关键词权重 > 标题正文
    list = [...list].sort((a, b) => score(b) - score(a));
    function score(n) {
      let s = 0;
      if ((n.keywords || []).some(k => k.includes(ql))) s += 3;
      if ((n.tags || []).some(t => t.toLowerCase().includes(ql))) s += 2;
      if (n.text.toLowerCase().includes(ql)) s += 1;
      return s;
    }
  }

  const box = document.getElementById("noteList");
  document.getElementById("emptyLibrary").classList.toggle("hidden", list.length > 0);
  box.innerHTML = list.map(n => {
    const rel = (n.related || []).map(id => notes.find(x => x.id === id)).filter(Boolean);
    return `
    <div class="note-card" onclick="openNote('${n.id}')">
      <div class="note-head">
        <span class="note-type">${TYPE_LABEL[n.type] || ""}</span>
        ${n.category ? `<span class="chip gray">${esc(n.category)}</span>` : ""}
        ${(n.tags || []).map(t => `<span class="chip plain">#${esc(t)}</span>`).join("")}
        ${n.engine === "llm" ? '<span class="chip amber">AI</span>' : ""}
        ${n.thumb && n.imgStatus !== "done" ? '<span class="chip gray">🖼 待识别</span>' : ""}
        <span class="note-date">${fmtDate(n.createdAt)}</span>
      </div>
      ${n.thumb ? `<div class="thumb-wrap"><img class="note-thumb" src="${n.thumb}" alt="" loading="lazy" />${((n.images && n.images.length) || 1) > 1 ? `<span class="thumb-count">+${(n.images.length - 1)}</span>` : ""}</div>` : ""}
      <div class="note-text ${q ? "highlight" : ""}">${highlight(clip(n.text, 160), q)}</div>
      ${n.summary ? `<div class="note-summary"><b>摘要</b> ${esc(n.summary)}</div>` : ""}
      ${(n.keywords || []).length ? `<div class="note-kw">${n.keywords.map(k => `<span class="chip gray">${highlight(k, q)}</span>`).join("")}</div>` : ""}
      ${(n.todos || []).length ? `<div class="note-kw">${n.todos.map(t => `<span class="chip ${t.done ? "gray" : "red"}">${t.done ? "✓" : "○"} ${esc(clip(t.text, 24))}</span>`).join("")}</div>` : ""}
      ${rel.length ? `<div class="note-related">🔗 ${rel.map(r => esc(clip(r.text, 14)) + "…").join(" · ")}</div>` : ""}
    </div>`;
  }).join("");
}

function fillSelect(id, arr, label) {
  const sel = document.getElementById(id);
  const cur = sel.value;
  sel.innerHTML = `<option value="">${label}</option>` + arr.map(v => `<option value="${esc(v)}">${esc(v)}</option>`).join("");
  sel.value = cur;
}

/* ---------- 待办 ---------- */
function allTodos() {
  const out = [];
  notes.forEach(n => (n.todos || []).forEach((t, i) => out.push({ noteId: n.id, idx: i, text: t.text, done: t.done, src: n.text, date: n.createdAt })));
  return out;
}

document.getElementById("btnOrganize").addEventListener("click", async () => {
  const box = document.getElementById("organizeResult");
  const todos = allTodos().filter(t => !t.done);
  if (!todos.length) { toast("没有未完成的待办"); return; }
  const btn = document.getElementById("btnOrganize");
  btn.disabled = true; btn.textContent = "✦ 整理中…";
  try {
    let html = "";
    if (llmReady()) {
      const sys = "你是待办整理助手。根据用户的未完成待办清单，输出 JSON：{groups:[{name:分组名, items:[{text:待办原文, priority:\"高\"|\"中\"|\"低\", suggest:一句话行动建议}]}], overall:总体建议(2-3句)}。按主题或紧急度分组。只输出 JSON。";
      const user = "待办清单：\n" + todos.map((t, i) => `${i + 1}. ${t.text}`).join("\n");
      const out = parseJSON(await llmChat([{ role: "system", content: sys }, { role: "user", content: user }], { json: true }));
      html = `<h3>✦ Agent 整理结果</h3>` +
        (out.groups || []).map(g => `<div class="group"><div class="group-title">${esc(g.name)}</div><div class="group-items">${(g.items || []).map(it => `○ ${esc(it.text)} <span class="chip ${it.priority === "高" ? "red" : it.priority === "中" ? "amber" : "gray"}">${esc(it.priority || "中")}</span> ${it.suggest ? "— " + esc(it.suggest) : ""}`).join("<br>")}</div></div>`).join("") +
        (out.overall ? `<div class="process-summary"><b>总体建议</b>：${esc(out.overall)}</div>` : "");
    } else {
      // 规则兜底：按分类分组
      const groups = {};
      todos.forEach(t => { const c = ruleCategory(t.text); (groups[c] = groups[c] || []).push(t); });
      html = `<h3>✦ 待办分组（规则引擎）</h3>` + Object.entries(groups).map(([c, arr]) =>
        `<div class="group"><div class="group-title">${c}（${arr.length}）</div><div class="group-items">${arr.map(t => "○ " + esc(t.text)).join("<br>")}</div></div>`).join("") +
        `<div class="process-summary"><b>提示</b>：接入大模型后可获得优先级排序与行动建议（见「设置」）。</div>`;
    }
    box.innerHTML = html;
    box.classList.remove("hidden");
  } catch (e) {
    toast("整理失败：" + e.message);
  } finally {
    btn.disabled = false; btn.textContent = "✦ Agent 整理待办";
  }
});

function renderTodos() {
  const todos = allTodos();
  const open = todos.filter(t => !t.done);
  document.getElementById("todoStats").textContent = `未完成 ${open.length} · 已完成 ${todos.length - open.length}`;
  document.getElementById("emptyTodos").classList.toggle("hidden", todos.length > 0);
  const box = document.getElementById("todoList");
  box.innerHTML = todos
    .sort((a, b) => (a.done - b.done) || (b.date - a.date))
    .map(t => `
    <div class="todo-item ${t.done ? "done" : ""}">
      <div class="todo-check" onclick="toggleTodo('${t.noteId}',${t.idx})">✓</div>
      <div class="todo-text">${esc(t.text)}<br><span class="todo-src">来自：${esc(clip(t.src, 26))}… · ${fmtDate(t.date)}</span></div>
    </div>`).join("");
}

window.toggleTodo = function (noteId, idx) {
  const n = notes.find(x => x.id === noteId);
  if (!n || !n.todos || !n.todos[idx]) return;
  n.todos[idx].done = !n.todos[idx].done;
  saveAll(); renderTodos();
};

/* ---------- 智能问答 ---------- */
document.getElementById("btnAsk").addEventListener("click", ask);
document.getElementById("qaInput").addEventListener("keydown", e => { if (e.key === "Enter") ask(); });

async function ask() {
  const input = document.getElementById("qaInput");
  const q = input.value.trim();
  if (!q) return;
  input.value = "";
  qaHistory.push({ role: "user", content: q, t: Date.now() });
  renderQAHistory();
  const btn = document.getElementById("btnAsk");
  btn.disabled = true;
  // 检索相关内容
  const scored = notes.map(n => ({ n, s: simScore(q, n.text + " " + (n.keywords || []).join(" ")) })).sort((a, b) => b.s - a.s);
  const top = scored.filter(x => x.s > 0.05).slice(0, 5).map(x => x.n);
  let answer, cites = top;
  if (llmReady()) {
    try {
      const ctx = top.length
        ? top.map((n, i) => `[${i + 1}]（${fmtDate(n.createdAt)} · ${TYPE_LABEL[n.type]}${n.category ? " · " + n.category : ""}）${n.text}${n.summary ? "\n摘要：" + n.summary : ""}`).join("\n\n")
        : "（资料库中暂无相关内容）";
      const sys = "你是个人信息管家的问答助手。仅根据下方提供的用户个人记录回答问题；记录中没有的信息要明确说明资料库中没有，不要编造。回答后列出引用的记录编号，格式：引用：[1] [3]。\n\n用户记录：\n" + ctx;
      answer = await llmChat([{ role: "system", content: sys }, { role: "user", content: q }], { temperature: 0.3 });
    } catch (e) {
      answer = "⚠️ 大模型调用失败：" + e.message + "\n\n以下为关键词匹配结果：";
      answer += fallbackQA(q, top);
    }
  } else {
    answer = fallbackQA(q, top);
  }
  qaHistory.push({ role: "assistant", content: answer, cites: cites.map(c => c.id), t: Date.now() });
  saveAll();
  btn.disabled = false;
  renderQAHistory();
}

function fallbackQA(q, top) {
  if (!top.length) return "资料库中没有找到与「" + q + "」相关的内容。";
  return "在资料库中找到 " + top.length + " 条相关记录：\n" +
    top.map((n, i) => `[${i + 1}] ${fmtDate(n.createdAt)} · ${TYPE_LABEL[n.type]}：${clip(n.text, 80)}…`).join("\n");
}

function renderQAHistory() {
  const box = document.getElementById("qaHistory");
  if (!qaHistory.length) {
    box.innerHTML = `<div class="empty">还没有问答。试试问：「我最近记了哪些关于研究方法的想法？」</div>`;
    return;
  }
  box.innerHTML = qaHistory.map(m => {
    if (m.role === "user") return `<div class="qa-msg qa-q">${esc(m.content)}</div>`;
    const cites = (m.cites || []).map(id => notes.find(n => n.id === id)).filter(Boolean);
    return `<div class="qa-msg qa-a">${esc(m.content)}${cites.length ? `<div class="cites"><b>出处</b>：${cites.map(c => `「${esc(clip(c.text, 14))}…」(${fmtDate(c.createdAt)})`).join("、")}</div>` : ""}</div>`;
  }).join("");
  box.scrollTop = box.scrollHeight;
}

/* ---------- 阶段总结 ---------- */
document.getElementById("btnDigest").addEventListener("click", async () => {
  const days = document.getElementById("digestRange").value;
  const since = days === "all" ? 0 : Date.now() - Number(days) * 86400000;
  const scope = notes.filter(n => n.createdAt >= since);
  if (!scope.length) { toast("该时间段内没有记录"); return; }
  const btn = document.getElementById("btnDigest");
  btn.disabled = true; btn.textContent = "✦ 生成中…";
  try {
    let text, title;
    const stats = digestStats(scope);
    if (llmReady()) {
      const sys = "你是个人信息管家的总结引擎。根据用户的阶段记录，写一份阶段总结报告，包含四部分（用小标题）：一、内容概览；二、主题脉络（哪些主题在反复出现、如何关联）；三、重点信息提炼；四、后续行动建议（结合未完成待办与主题走向，给出3-5条具体建议）。文风平实自然，开门见山。";
      const user = "统计概况：" + JSON.stringify(stats) +
        "\n\n待办（未完成）：" + (allTodos().filter(t => !t.done).map(t => t.text).join("；") || "无") +
        "\n\n记录全文：\n" + scope.slice(0, 40).map(n => "——\n[" + fmtDate(n.createdAt) + " " + TYPE_LABEL[n.type] + "]" + n.text.slice(0, 400)).join("\n");
      text = await llmChat([{ role: "system", content: sys }, { role: "user", content: user }], { temperature: 0.4, maxTokens: 2200 });
      title = "阶段总结 · " + (days === "all" ? "全部" : "近 " + days + " 天") + " · " + fmtDate(Date.now());
    } else {
      title = "阶段小结（规则引擎） · " + (days === "all" ? "全部" : "近 " + days + " 天");
      text = "【内容概览】\n" + stats.line +
        "\n\n【高频关键词】\n" + stats.topKeywords.join("、") +
        "\n\n【未完成待办】\n" + (allTodos().filter(t => !t.done).map(t => "○ " + t.text).join("\n") || "无") +
        "\n\n【建议】\n接入大模型后（设置页填写接口），Agent 会生成包含主题脉络、重点提炼与行动建议的完整报告。";
    }
    const rep = { id: uid(), title, text, scopeDays: days, count: scope.length, createdAt: Date.now() };
    reports.unshift(rep);
    // 总结本身入库为资料，可被检索
    notes.unshift({
      id: uid(), type: "material", text: "【阶段总结】" + title + "\n" + text,
      tags: ["阶段总结"], category: "其他", keywords: extractKeywords(text, 8),
      summary: clip(text.replace(/\n/g, " "), 60), todos: [], related: [],
      engine: llmReady() ? "llm" : "rule", createdAt: Date.now(), updatedAt: Date.now()
    });
    saveAll();
    renderReports();
    toast("总结已生成，并存入资料库");
  } catch (e) {
    toast("生成失败：" + e.message);
  } finally {
    btn.disabled = false; btn.textContent = "✦ 生成阶段总结";
  }
});

function digestStats(list) {
  const kwCount = {};
  list.forEach(n => (n.keywords || []).forEach(k => kwCount[k] = (kwCount[k] || 0) + 1));
  const topKeywords = Object.entries(kwCount).sort((a, b) => b[1] - a[1]).slice(0, 10).map(x => x[0]);
  const byType = {}; const byCat = {};
  list.forEach(n => { byType[n.type] = (byType[n.type] || 0) + 1; if (n.category) byCat[n.category] = (byCat[n.category] || 0) + 1; });
  return {
    count: list.length, byType, byCat, topKeywords,
    openTodos: allTodos().filter(t => !t.done).length,
    line: `共 ${list.length} 条记录：想法 ${byType.idea || 0}、资料 ${byType.material || 0}、待办 ${byType.todo || 0}；未完成待办 ${allTodos().filter(t => !t.done).length} 项。`
  };
}

function renderReports() {
  const box = document.getElementById("digestReports");
  document.getElementById("emptyDigest").classList.toggle("hidden", reports.length > 0);
  box.innerHTML = reports.map(r => `
    <div class="report-card">
      <h3>${esc(r.title)}</h3>
      <div class="report-text">${esc(r.text)}</div>
      <div class="report-date">基于 ${r.count} 条记录 · ${fmtDate(r.createdAt)}</div>
    </div>`).join("");
}

/* ---------- 笔记详情 ---------- */
window.openNote = function (id) {
  const n = notes.find(x => x.id === id);
  if (!n) return;
  document.getElementById("modalTitle").textContent = TYPE_LABEL[n.type] + " · " + fmtDate(n.createdAt);
  const rel = (n.related || []).map(id2 => notes.find(x => x.id === id2)).filter(Boolean);
  document.getElementById("modalBody").innerHTML = `
    <div class="kv"><div class="kv-label">分类 / 标签</div>
      <span class="chip gray">${esc(n.category || "未分类")}</span>
      ${(n.tags || []).map((t, i) => `<span class="chip plain">#${esc(t)}<span class="tag-x" title="删除标签" onclick="removeTag('${n.id}',${i})">×</span></span>`).join(" ")}
      <span class="tag-add"><input id="tagInput" placeholder="加标签" onkeydown="if(event.key==='Enter')addTag('${n.id}')" /><button class="btn" onclick="addTag('${n.id}')">＋</button></span>
      ${n.engine === "llm" ? '<span class="chip amber">AI 处理</span>' : ""}
    </div>
    ${renderDetailImages(n)}
    ${(n.imgStatus === "pending" || n.imgStatus === "fail") ? `<div class="kv"><div class="kv-label">图片识别</div><span class="chip gray">待识别</span> <button class="btn" onclick="rerunVision('${n.id}')">补跑识别</button>${n.imgErr ? `<span class="todo-src">　${esc(n.imgErr)}</span>` : ""}</div>` : ""}
    <div class="kv"><div class="kv-label">原文</div><pre class="raw">${esc(n.text)}</pre></div>
    ${n.summary ? `<div class="kv"><div class="kv-label">摘要</div>${esc(n.summary)}</div>` : ""}
    ${(n.keywords || []).length ? `<div class="kv"><div class="kv-label">关键词</div>${n.keywords.map(k => `<span class="chip gray">${esc(k)}</span>`).join(" ")}</div>` : ""}
    ${(n.todos || []).length ? `<div class="kv"><div class="kv-label">待办</div>${n.todos.map((t, i) => `<div class="todo-item" style="margin-bottom:6px;padding:8px 12px"><div class="todo-check" onclick="toggleTodo('${n.id}',${i});openNote('${n.id}')">✓</div><div class="todo-text ${t.done ? "done" : ""}" style="${t.done ? "text-decoration:line-through;color:var(--ink-3)" : ""}">${esc(t.text)}</div></div>`).join("")}</div>` : ""}
    ${rel.length ? `<div class="kv"><div class="kv-label">关联内容</div>${rel.map(r => `<span class="chip plain" style="cursor:pointer" onclick="openNote('${r.id}')">${esc(clip(r.text, 18))}…</span>`).join(" ")}</div>` : ""}
    <div class="btn-row" style="margin-top:16px"><button class="btn" onclick="reprocessNote('${n.id}')">✦ AI 重新处理</button><button class="btn danger" onclick="deleteNote('${n.id}')">删除这条记录</button></div>`;
  document.getElementById("noteModal").classList.remove("hidden");
};

/* 自主打标签：详情弹窗里加 / 删；手动标签存 userTags，AI 重处理也不会丢 */
window.addTag = function (id) {
  const inp = document.getElementById("tagInput");
  if (!inp) return;
  const t = inp.value.trim().replace(/^#/, "");
  if (!t) return;
  const n = notes.find(x => x.id === id);
  if (!n) return;
  n.tags = n.tags || [];
  if (n.tags.includes(t)) { toast("这个标签已经有了"); return; }
  n.tags.push(t);
  n.userTags = [...new Set([...(n.userTags || []), t])];
  n.updatedAt = Date.now();
  saveAll();
  refreshAll();
  openNote(id);
};
window.removeTag = function (id, idx) {
  const n = notes.find(x => x.id === id);
  if (!n || idx < 0 || idx >= (n.tags || []).length) return;
  const [t] = n.tags.splice(idx, 1);
  n.userTags = (n.userTags || []).filter(x => x !== t);
  n.updatedAt = Date.now();
  saveAll();
  refreshAll();
  openNote(id);
};

/* AI 重新处理：对旧记录（尤其是规则引擎时期的）用当前模型重跑分类/关键词/摘要/待办 */
window.reprocessNote = async function (id) {
  const n = notes.find(x => x.id === id);
  if (!n) return;
  if (!llmReady()) { toast("先在设置里接入大模型（点「通义 Qwen」预设填 Key 即可）"); return; }
  toast("AI 重新处理中……");
  try {
    n.userTags = [...new Set([...(n.userTags || []), ...(n.tags || [])])];
    await processNote(n);
    n.related = findRelated(n).map(x => x.id);
    n.updatedAt = Date.now();
    saveAll(); refreshAll();
    if (!document.getElementById("noteModal").classList.contains("hidden")) openNote(id);
    toast("重新处理完成：" + (n.engine === "llm" ? clip(n.summary || n.text, 40) : "模型没响应，仍是规则引擎结果"));
  } catch (e) {
    toast("处理失败：" + (e.message || e));
  }
};
document.getElementById("modalClose").addEventListener("click", () => document.getElementById("noteModal").classList.add("hidden"));
document.getElementById("noteModal").addEventListener("click", e => { if (e.target.id === "noteModal") e.currentTarget.classList.add("hidden"); });

window.deleteNote = function (id) {
  const n = notes.find(x => x.id === id);
  if (n) {
    const imgs = n.images || (n.imageId ? [{ id: n.imageId }] : []);
    imgs.forEach(im => im && im.id && imgDel(im.id));
  }
  notes = notes.filter(n => n.id !== id);
  saveAll();
  document.getElementById("noteModal").classList.add("hidden");
  toast("已删除");
  renderLibrary(); renderSidebarStats();
};

/* ---------- 设置 ---------- */
const PRESET_NAMES = Array.from(document.querySelectorAll(".preset")).map(p => p.dataset.name || p.textContent.trim());
document.querySelectorAll(".preset").forEach(p => {
  p.addEventListener("click", () => {
    const baseEl = document.getElementById("cfgBase");
    const keyEl = document.getElementById("cfgKey");
    const changedVendor = baseEl.value.trim() && baseEl.value.trim() !== p.dataset.base;
    baseEl.value = p.dataset.base;
    document.getElementById("cfgModel").value = p.dataset.model;
    const nameEl = document.getElementById("cfgName");
    const now = nameEl.value.trim();
    // 名称为空、或还是某个预设名（说明用户没自定义过）→ 跟着换；自定义过就不动
    if (!now || PRESET_NAMES.includes(now)) nameEl.value = p.dataset.name || p.textContent.trim();
    // 换了厂商 → 上一家的 Key 无效，清空并提醒，避免存成「新地址 + 旧Key」的坏配置
    if (changedVendor && keyEl.value.trim()) {
      keyEl.value = "";
      document.getElementById("cfgStatus").textContent = "⚠️ 接口地址已换，请填这家自己的 Key";
    }
  });
});

function renderSettings() {
  const cur = activeModel();
  document.getElementById("cfgName").value = cur ? cur.name : "";
  document.getElementById("cfgBase").value = cur ? cur.base : settings.base;
  document.getElementById("cfgKey").value = cur ? cur.key : settings.key;
  document.getElementById("cfgModel").value = cur ? cur.model : settings.model;
  document.getElementById("cfgVision").checked = !!(cur && cur.vision);
  renderModelUI();
  const s = settings.sync;
  document.getElementById("syncProvider").value = s.provider;
  document.getElementById("syncToken").value = s.token;
  document.getElementById("syncGistId").value = s.gistId;
  document.getElementById("davUrl").value = s.davUrl;
  document.getElementById("davUser").value = s.davUser;
  document.getElementById("davPass").value = s.davPass;
  document.getElementById("syncAuto").checked = !!s.auto;
  toggleSyncFields();
  renderImgStats();
  updateCfgStatus();
}
function updateCfgStatus() {
  const el = document.getElementById("cfgStatus");
  const cur = activeModel();
  el.textContent = llmReady()
    ? "● 正在使用：" + (cur ? cur.name : settings.model)
    : "○ 未接入大模型 —— 使用内置规则引擎（分类/关键词/关联/检索可用）";
  const s = document.getElementById("dataStats");
  if (s) s.textContent = `记录 ${notes.length} 条 · 总结 ${reports.length} 份 · 问答 ${qaHistory.length} 条`;
  const sy = document.getElementById("syncStatus");
  if (sy) sy.textContent = syncReady()
    ? (settings.sync.provider === "gist" ? "● Gist 同步已连接：" + settings.sync.gistId : "● WebDAV 同步已配置：" + settings.sync.davUrl)
    : "○ 未连接同步空间 —— 电脑与手机各自独立存储";
  renderTokenExpiry();
}
const cfgVal = id => (document.getElementById(id).value || "").trim();

document.getElementById("cfgActive").addEventListener("change", e => {
  if (!e.target.value) return;
  applyModel(e.target.value);
  const cur = activeModel();
  document.getElementById("cfgName").value = cur ? cur.name : "";
  document.getElementById("cfgBase").value = cur ? cur.base : "";
  document.getElementById("cfgKey").value = cur ? cur.key : "";
  document.getElementById("cfgModel").value = cur ? cur.model : "";
  document.getElementById("cfgVision").checked = !!(cur && cur.vision);
  toast("已切到：" + (cur ? cur.name : ""));
});

document.getElementById("btnSaveCfg").addEventListener("click", () => {
  const base = cfgVal("cfgBase"), key = cfgVal("cfgKey"), model = cfgVal("cfgModel");
  if (!base || !model) { toast("至少填接口地址和模型名称"); return; }
  const name = cfgVal("cfgName") || guessModelName(base, model);
  const dup = settings.models.find(m => m.base === base && m.model === model && m.key === key);
  if (dup) { applyModel(dup.id); toast("这套配置已存在，已切换过去：" + dup.name); return; }
  const m = { id: "m_" + uid(), name, base, key, model, vision: document.getElementById("cfgVision").checked };
  settings.models.push(m);
  settings.activeModelId = m.id;
  settings.base = base; settings.key = key; settings.model = model;
  saveAll(); updateCfgStatus(); renderModelUI(); renderImgStats();
  document.getElementById("cfgName").value = name;
  toast("已保存并切换：" + name);
});

document.getElementById("btnUpdateCfg").addEventListener("click", () => {
  const cur = activeModel();
  if (!cur) { toast("还没有保存过的配置，点左边「保存为新模型」"); return; }
  cur.base = cfgVal("cfgBase"); cur.key = cfgVal("cfgKey"); cur.model = cfgVal("cfgModel");
  cur.vision = document.getElementById("cfgVision").checked;
  cur.name = cfgVal("cfgName") || guessModelName(cur.base, cur.model);
  applyModel(cur.id);
  renderImgStats();
  toast("已更新：" + cur.name);
});

document.getElementById("btnDelModel").addEventListener("click", () => {
  const cur = activeModel();
  if (!cur) { toast("当前没有可删除的配置"); return; }
  if (!confirm("删除配置「" + cur.name + "」？已记录的内容不受影响。")) return;
  settings.models = settings.models.filter(m => m.id !== cur.id);
  if (settings.models.length) {
    applyModel(settings.models[0].id);
    renderSettings();
    toast("已删除，已切到：" + activeModel().name);
  } else {
    settings.activeModelId = "";
    settings.base = ""; settings.key = ""; settings.model = "";
    saveAll(); updateCfgStatus(); renderModelUI(); renderSettings();
    toast("已删除，回到规则引擎模式");
  }
});
document.getElementById("btnTestCfg").addEventListener("click", async () => {
  const el = document.getElementById("cfgStatus");
  // 先暂存当前输入测试
  const bak = { ...settings };
  settings.base = document.getElementById("cfgBase").value.trim();
  settings.key = document.getElementById("cfgKey").value.trim();
  settings.model = document.getElementById("cfgModel").value.trim();
  if (!llmReady()) { el.textContent = "⚠️ 请先填全 接口地址 / API Key / 模型名称"; return; }
  el.textContent = "测试中…";
  try {
    const r = await llmChat([{ role: "user", content: "请只回复两个字：连通" }], { maxTokens: 20, temperature: 0 });
    el.textContent = "✅ 连通成功，模型回复：" + r.slice(0, 40);
  } catch (e) {
    el.textContent = "❌ 连通失败：" + e.message;
    Object.assign(settings, bak);
  }
});

/* 补跑全部待识别图片 */
document.getElementById("btnRerunVision").addEventListener("click", async () => {
  if (!visionModel()) { toast("先保存一套勾了「支持看图」的模型配置（如：通义 Qwen + 勾选支持看图）"); return; }
  const list = notes.filter(n => n.thumb && n.imgStatus !== "done");
  if (!list.length) { toast("没有待识别的图片"); return; }
  const btn = document.getElementById("btnRerunVision");
  btn.disabled = true;
  let ok = 0;
  for (const n of list) {
    await visionAnalyze(n);
    n.updatedAt = Date.now();
    if (n.imgStatus === "done") ok++;
    saveAll(); renderImgStats();
  }
  btn.disabled = false;
  refreshAll();
  toast(`补跑完成：成功 ${ok} / ${list.length}`);
});

/* ---------- 数据导入导出 ---------- */
document.getElementById("btnReprocessAll").addEventListener("click", async () => {
  if (!llmReady()) { toast("先在「大模型接入」里接入大模型，再回来重处理"); return; }
  const list = notes.filter(n => n.engine !== "llm");
  if (!list.length) { toast("没有需要重处理的记录（都已是 AI 处理过的）"); return; }
  if (!confirm(`让 AI 重新处理 ${list.length} 条旧记录？分类、关键词、摘要、待办会按现在的模型重做，你手动打的标签会保留。`)) return;
  const btn = document.getElementById("btnReprocessAll");
  btn.disabled = true;
  let ok = 0;
  for (const n of list) {
    try {
      n.userTags = [...new Set([...(n.userTags || []), ...(n.tags || [])])];
      await processNote(n);
      n.related = findRelated(n).map(x => x.id);
      n.updatedAt = Date.now();
      if (n.engine === "llm") ok++;
      saveAll();
    } catch (e) { console.warn("重处理失败", n.id, e); }
  }
  btn.disabled = false;
  refreshAll();
  toast(`重处理完成：成功 ${ok} / ${list.length}`);
});
document.getElementById("btnExport").addEventListener("click", () => {
  const blob = new Blob([JSON.stringify({ notes, reports, qa: qaHistory, exportedAt: Date.now() }, null, 2)], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = "个人信息管家备份_" + new Date().toISOString().slice(0, 10) + ".json";
  a.click();
  toast("备份已导出");
});
document.getElementById("btnImport").addEventListener("click", () => document.getElementById("importFile").click());
document.getElementById("importFile").addEventListener("change", e => {
  const f = e.target.files[0];
  if (!f) return;
  const reader = new FileReader();
  reader.onload = () => {
    try {
      const d = JSON.parse(reader.result);
      if (Array.isArray(d.notes)) {
        const ids = new Set(notes.map(n => n.id));
        d.notes.forEach(n => { if (!ids.has(n.id)) notes.push(n); });
      }
      if (Array.isArray(d.reports)) {
        const ids = new Set(reports.map(r => r.id));
        d.reports.forEach(r => { if (!ids.has(r.id)) reports.push(r); });
      }
      saveAll(); toast("导入完成"); renderSidebarStats();
    } catch (err) { toast("导入失败：文件格式不对"); }
  };
  reader.readAsText(f);
});
document.getElementById("btnClear").addEventListener("click", () => {
  if (!confirm("确定清空全部记录、总结与问答吗？此操作不可恢复（建议先导出备份）。")) return;
  notes = []; reports = []; qaHistory = [];
  saveAll(); toast("已清空"); renderSidebarStats();
});

/* ---------- 杂项 ---------- */
function esc(s) { return String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;"); }
function clip(s, n) { s = String(s || "").trim(); return s.length > n ? s.slice(0, n) + "…" : s; }
function fmtDate(ts) {
  const d = new Date(ts);
  const pad = x => String(x).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
function renderSidebarStats() {
  const open = allTodos().filter(t => !t.done).length;
  document.getElementById("sidebarStats").innerHTML =
    `记录 <b>${notes.length}</b> 条 · 总结 <b>${reports.length}</b> 份<br>未完成待办 <b>${open}</b> 项`;
}

/* ============================================================
   闪念胶囊 · 快速捕获（#/quick）
   ============================================================ */
function isQuickMode() {
  const h = location.hash.replace(/^#\/?/, "");
  // 根链接即胶囊：外部分享时 # 片段常被截断，不再依赖它
  return h === "quick" || h === "";
}
function enterQuickMode() { document.body.classList.add("quick-mode"); }
function exitQuickMode() { document.body.classList.remove("quick-mode"); }

function hashStr(s) { let h = 0; for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0; return h; }

function renderRecentCaps() {
  const box = document.getElementById("recentCaps");
  const recent = notes.slice(0, 6);
  const cls = ["y", "b", "g", "p"];
  box.innerHTML = recent.length
    ? `<div class="caps-wall-title">最近收录</div>` + recent.map(n =>
      `<div class="capsule ${cls[Math.abs(hashStr(n.id)) % 4]}" onclick="openFullNote('${n.id}')">${esc(clip(n.text, 110))}<span class="caps-date">${fmtDate(n.createdAt).slice(5, 10)}</span></div>`).join("")
    : "";
}

window.openFullNote = function (id) {
  location.hash = "#/app";
  switchView("library");
  openNote(id);
};

async function quickSave(text) {
  text = (text || document.getElementById("quickText").value).trim();
  if (!text) { toast("先丢点什么进来"); return false; }
  const tagRaw = document.getElementById("quickTags").value || "";
  const myTags = tagRaw.split(/[\s,，、#]+/).map(t => t.trim()).filter(Boolean).slice(0, 6);
  const guess = /^(https?:\/\/|www\.)/i.test(text) ? "material" : ruleClassify(text);
  const note = {
    id: uid(), type: guess, text, tags: [...myTags], userTags: [...myTags], category: "", keywords: [],
    summary: "", todos: [], related: [], engine: "", createdAt: Date.now(), updatedAt: Date.now()
  };
  await processNote(note);
  note.related = findRelated(note).map(n => n.id);
  notes.unshift(note);
  saveAll();
  document.getElementById("quickText").value = "";
  document.getElementById("quickTags").value = "";
  renderRecentCaps();
  toast("已收进胶囊（" + (note.engine === "llm" ? "AI 处理" : "自动分类：" + note.category) + "）");
  return true;
}

document.getElementById("btnQuickSave").addEventListener("click", () => quickSave());
document.getElementById("quickText").addEventListener("keydown", e => {
  if ((e.ctrlKey || e.metaKey) && e.key === "Enter") quickSave();
});

/* 语音输入（Web Speech API） */
let recog = null, listening = false;
document.getElementById("btnVoice").addEventListener("click", () => {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  const st = document.getElementById("voiceStatus");
  if (!SR) { st.textContent = "此浏览器不支持语音输入（Chrome / Edge / 安卓 Chrome 最佳）"; return; }
  if (listening) { recog.stop(); return; }
  recog = new SR();
  recog.lang = "zh-CN"; recog.continuous = true; recog.interimResults = true;
  const ta = document.getElementById("quickText");
  recog.onresult = e => {
    let fin = "", it = "";
    for (let i = e.resultIndex; i < e.results.length; i++) {
      if (e.results[i].isFinal) fin += e.results[i][0].transcript;
      else it += e.results[i][0].transcript;
    }
    if (fin) ta.value = (ta.value + fin).trim();
    st.textContent = it ? "… " + it : (fin ? "" : "在听……");
  };
  recog.onend = () => {
    listening = false;
    document.getElementById("btnVoice").classList.remove("rec");
    st.textContent = "";
  };
  recog.onerror = ev => { st.textContent = "语音出错：" + ev.error; };
  recog.start();
  listening = true;
  document.getElementById("btnVoice").classList.add("rec");
  st.textContent = "在听……";
});

/* 图片入口：📷 按钮 / Ctrl+V 粘贴 / 拖拽进页面 */
const imgInputCompose = document.getElementById("imgInputCompose");
const imgInputQuick = document.getElementById("imgInputQuick");
document.getElementById("btnComposeImg").addEventListener("click", () => imgInputCompose.click());
document.getElementById("btnQuickImg").addEventListener("click", () => imgInputQuick.click());
imgInputCompose.addEventListener("change", () => {
  const fs = Array.from(imgInputCompose.files || []);
  if (fs.length) { captureImageFile(fs, { hint: "快速记录", after: () => switchView("library") }); imgInputCompose.value = ""; }
});
imgInputQuick.addEventListener("change", () => {
  const fs = Array.from(imgInputQuick.files || []);
  if (fs.length) { captureImageFile(fs, { hint: "胶囊" }); imgInputQuick.value = ""; }
});
document.addEventListener("paste", e => {
  const items = e.clipboardData && e.clipboardData.items;
  if (!items) return;
  const imgs = [];
  for (const it of items) if (it.type && it.type.startsWith("image/")) { const f = it.getAsFile(); if (f) imgs.push(f); }
  if (imgs.length) { e.preventDefault(); captureImageFile(imgs, { hint: "粘贴", after: () => switchView("library") }); }
});
document.addEventListener("dragover", e => { e.preventDefault(); });
document.addEventListener("drop", e => {
  const fs = Array.from((e.dataTransfer && e.dataTransfer.files) || []).filter(f => /^image\//.test(f.type));
  if (!fs.length) return;
  e.preventDefault();
  captureImageFile(fs, { hint: "拖入", after: () => switchView("library") });
});

/* URL 参数自动收录（系统分享 / 快捷指令 / AHK 划词 / 大爆炸搜管家） */
async function handleIncoming() {
  const p = new URLSearchParams(location.search);
  // 大爆炸「搜管家」：炸出的词直接落到资料库检索框
  const q = p.get("q");
  if (q && q.trim()) {
    exitQuickMode();
    location.hash = "#/app";
    switchView("library");
    searchBox.value = q.trim();
    renderLibrary();
    history.replaceState(null, "", location.pathname + location.hash.split("?")[0]);
    return;
  }
  let text = p.get("text") || p.get("body") || "";
  const title = p.get("title") || "", url = p.get("url") || "";
  if (url && !text.includes(url)) text += (text ? "\n" : "") + url;
  if (title && text && !text.includes(title)) text = title + "\n" + text;
  else if (title && !text) text = title;
  if (text.trim()) {
    await quickSave(text);
    history.replaceState(null, "", location.pathname + location.hash.split("?")[0]);
  }
}

/* ============================================================
   云同步：GitHub Gist / WebDAV（端到端在用户自己的云端空间）
   ============================================================ */
const SYNC_FILE = "pia-sync.json";
if (!settings.sync) settings.sync = { provider: "gist", token: "", gistId: "", auto: true, davUrl: "", davUser: "", davPass: "" };

function syncReady() {
  const s = settings.sync;
  if (s.provider === "gist") return !!(s.token && s.gistId);
  if (s.provider === "dav") return !!(s.davUrl && s.davUser);
  return false;
}

/* Token 到期被动提示：GitHub 到期头不在 CORS 白名单，浏览器读不到，
   故按「保存 Token 的日期 + 90 天」推算，仅在本机显示，不进同步包。 */
function renderTokenExpiry() {
  const el = document.getElementById("tokenExpiry");
  if (!el) return;
  el.classList.remove("warn");
  const s = settings.sync || {};
  if (s.provider !== "gist" || !s.token) { el.textContent = ""; return; }
  if (!s.tokenSavedAt) {
    el.textContent = "· Token 到期提示：点一次「保存同步设置」后，这里会显示推算的到期日";
    return;
  }
  const expiry = s.tokenSavedAt + 90 * 86400000;
  const days = Math.ceil((expiry - Date.now()) / 86400000);
  const d = new Date(expiry);
  const dateStr = d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
  if (days <= 0) {
    el.classList.add("warn");
    el.textContent = "· Token 可能已过期（推算到期 " + dateStr + "）——若同步失败，去 GitHub 重新生成并替换 Token";
  } else if (days <= 14) {
    el.classList.add("warn");
    el.textContent = "· Token 推算 " + dateStr + " 到期（剩 " + days + " 天）——留意 GitHub 邮件，及时续期";
  } else {
    el.textContent = "· Token 推算到期 " + dateStr + "（剩 " + days + " 天，按保存日+90天估算，准确日期以 GitHub 邮件为准）";
  }
}
function syncPayload() { return JSON.stringify({ notes, reports, qa: qaHistory, exportedAt: Date.now() }); }

async function syncPush(silent = false) {
  if (!syncReady()) { if (!silent) toast("先在设置里连接同步空间"); return false; }
  const s = settings.sync, body = syncPayload();
  try {
    if (s.provider === "gist") {
      const res = await fetch("https://api.github.com/gists/" + s.gistId, {
        method: "PATCH",
        headers: { "Authorization": "Bearer " + s.token, "Content-Type": "application/json", "Accept": "application/vnd.github+json" },
        body: JSON.stringify({ files: { [SYNC_FILE]: { content: body } } })
      });
      if (!res.ok) throw new Error("Gist 更新失败 " + res.status);
    } else {
      const res = await fetch(s.davUrl.replace(/\/+$/, "") + "/" + SYNC_FILE, {
        method: "PUT",
        headers: { "Authorization": "Basic " + btoa(s.davUser + ":" + s.davPass), "Content-Type": "application/json" },
        body
      });
      if (!res.ok) throw new Error("WebDAV 写入失败 " + res.status);
    }
    if (!silent) toast("已推送到云端");
    return true;
  } catch (e) {
    if (!silent) toast("推送失败：" + e.message);
    console.warn("同步推送失败：", e);
    return false;
  }
}

async function syncPull(silent = false) {
  if (!syncReady()) return;
  const s = settings.sync;
  try {
    let content = "";
    if (s.provider === "gist") {
      const res = await fetch("https://api.github.com/gists/" + s.gistId, { headers: { "Authorization": "Bearer " + s.token, "Accept": "application/vnd.github+json" } });
      if (!res.ok) throw new Error("Gist 读取失败 " + res.status);
      const g = await res.json();
      content = (g.files && g.files[SYNC_FILE] && g.files[SYNC_FILE].content) || "";
    } else {
      const res = await fetch(s.davUrl.replace(/\/+$/, "") + "/" + SYNC_FILE, { headers: { "Authorization": "Basic " + btoa(s.davUser + ":" + s.davPass) }, cache: "no-store" });
      if (res.status === 404) { if (!silent) toast("云端还没有数据，先推送一次"); return; }
      if (!res.ok) throw new Error("WebDAV 读取失败 " + res.status);
      content = await res.text();
    }
    if (!content) return;
    const changed = mergeData(JSON.parse(content));
    if (!silent) toast(changed ? "已从云端合并" : "本地已是最新");
  } catch (e) {
    if (!silent) toast("拉取失败：" + e.message);
    console.warn("同步拉取失败：", e);
  }
}

function mergeData(d) {
  let changed = false;
  if (Array.isArray(d.notes)) {
    const local = Object.fromEntries(notes.map(x => [x.id, x]));
    d.notes.forEach(n => {
      if (!local[n.id]) { notes.push(n); changed = true; }
      else if ((n.updatedAt || 0) > (local[n.id].updatedAt || 0)) { Object.assign(local[n.id], n); changed = true; }
    });
    notes.sort((a, b) => b.createdAt - a.createdAt);
  }
  if (Array.isArray(d.reports)) {
    const ids = new Set(reports.map(r => r.id));
    d.reports.forEach(r => { if (!ids.has(r.id)) { reports.push(r); changed = true; } });
  }
  if (Array.isArray(d.qa)) {
    const ts = new Set(qaHistory.map(q => q.t + q.role));
    d.qa.forEach(q => { if (!ts.has(q.t + q.role)) { qaHistory.push(q); changed = true; } });
  }
  if (changed) {
    DB.save("notes", notes); DB.save("reports", reports); DB.save("qa", qaHistory);
    refreshAll();
  }
  return changed;
}

async function createGist(token) {
  const res = await fetch("https://api.github.com/gists", {
    method: "POST",
    headers: { "Authorization": "Bearer " + token, "Content-Type": "application/json" },
    body: JSON.stringify({ description: "个人信息管家 · 闪念胶囊同步", public: false, files: { [SYNC_FILE]: { content: syncPayload() } } })
  });
  if (!res.ok) throw new Error("创建失败 " + res.status + "（请检查 Token 是否有 gist 权限）");
  const g = await res.json();
  return g.id;
}

let pushTimer = null;
function scheduleAutoPush() {
  const s = settings.sync;
  if (!syncReady() || !s.auto) return;
  clearTimeout(pushTimer);
  pushTimer = setTimeout(() => syncPush(true), 3000);
}

function refreshAll() {
  renderSidebarStats();
  if (currentView === "library") renderLibrary();
  if (currentView === "todos") renderTodos();
  if (currentView === "qa") renderQAHistory();
  if (currentView === "digest") renderReports();
  if (currentView === "quick") renderRecentCaps();
}

/* 同步设置 UI */
function toggleSyncFields() {
  const p = document.getElementById("syncProvider").value;
  document.getElementById("gistFields").classList.toggle("hidden", p !== "gist");
  document.getElementById("davFields").classList.toggle("hidden", p !== "dav");
}
document.getElementById("syncProvider").addEventListener("change", toggleSyncFields);
document.getElementById("btnSyncSave").addEventListener("click", () => {
  const s = settings.sync;
  const prevToken = s.token;
  s.provider = document.getElementById("syncProvider").value;
  s.token = document.getElementById("syncToken").value.trim();
  if (s.token && s.token !== prevToken) s.tokenSavedAt = Date.now();
  s.gistId = document.getElementById("syncGistId").value.trim();
  s.davUrl = document.getElementById("davUrl").value.trim();
  s.davUser = document.getElementById("davUser").value.trim();
  s.davPass = document.getElementById("davPass").value.trim();
  s.auto = document.getElementById("syncAuto").checked;
  saveAll(); updateCfgStatus();
  toast(syncReady() ? "同步已连接（改动将自动推送）" : "已保存（信息不全，同步未启用）");
});
document.getElementById("btnGistCreate").addEventListener("click", async () => {
  const token = document.getElementById("syncToken").value.trim();
  if (!token) { toast("先填 GitHub Token"); return; }
  const btn = document.getElementById("btnGistCreate");
  btn.disabled = true;
  try {
    const id = await createGist(token);
    document.getElementById("syncGistId").value = id;
    settings.sync.token = token; settings.sync.gistId = id; settings.sync.provider = "gist";
    settings.sync.tokenSavedAt = Date.now();
    saveAll(); updateCfgStatus();
    toast("同步空间已创建，ID 已填入——其他设备填同一个 ID 即可接续");
  } catch (e) { toast(e.message); }
  btn.disabled = false;
});
document.getElementById("btnSyncPush").addEventListener("click", () => syncPush());
document.getElementById("btnSyncPull").addEventListener("click", () => syncPull());

/* ============================================================
   启动：路由 + 参数收录 + Service Worker + 静默拉取
   ============================================================ */
renderSidebarStats();
if (isQuickMode()) {
  enterQuickMode();
  switchView("quick");
  handleIncoming();
} else {
  exitQuickMode();
  switchView("compose");
}
window.addEventListener("hashchange", () => {
  if (isQuickMode()) { enterQuickMode(); switchView("quick"); }
  else {
    exitQuickMode();
    if (currentView === "quick") switchView("compose");
  }
});
if ("serviceWorker" in navigator && location.protocol.startsWith("http")) {
  navigator.serviceWorker.register("sw.js").catch(() => {});
}
syncPull(true);
