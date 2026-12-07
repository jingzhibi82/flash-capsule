/* 闪念胶囊 · 共享专名词典
   ICU 内置词典对人名、书名、机构、术语常切碎（柯布西耶→柯/布/西/耶）。
   这份表供「大爆炸」炸词面板与资料库关键词抽取共用，两处口径一致。
   想加词：直接往数组里添字符串，越长越优先。
   另：页面可用 localStorage 键 "piaDict" 追加自定义词（JSON 数组）。 */
(function () {
  const DICT = [
    // 建筑与城市
    "柯布西耶", "华夏意匠", "都市计划案", "胶澳志", "里院", "台东镇", "台西镇", "观象山", "八大关",
    "文丘里", "库哈斯", "艾森曼", "屈米", "刘家锟", "李允鉌", "侯幼彬", "彭一刚", "陈志华",
    "刘沛林", "孙大章", "吴良镛", "马炳坚", "原广司", "宗白华", "黄仁宇", "许倬云", "余英时",
    "卡尔维诺", "汪曾祺", "曹雪芹", "扬之水", "孙机", "费孝通", "葛剑雄", "叶嘉莹", "万历十五年", "走向新建筑",
    // 史料与术语
    "户口统计", "银根", "法币", "保甲", "乡建", "经租", "地籍", "户地", "工务局", "社会局",
    "档案馆", "建筑史", "城市史",
    // 自家名词
    "闪念胶囊", "大爆炸", "个人信息管家", "小神龙", "小卡尔维诺"
  ];
  window.PIA_DICT = DICT;

  /* ICU 真分词 → 词块 [{text,start,end}]；相邻块命中词典则合并。
     无 Intl.Segmenter 的老浏览器退回粗切，保证不报错。 */
  window.PIA_SEGMENT = function (text) {
    let extra = [];
    try {
      const x = JSON.parse(localStorage.getItem("piaDict") || "[]");
      if (Array.isArray(x)) extra = x;
    } catch (e) {}
    const dict = new Set([...DICT, ...extra]);

    const base = [];
    const PUNCT = /^[\s\p{P}\p{S}]+$/u;
    if (window.Intl && Intl.Segmenter) {
      const seg = new Intl.Segmenter("zh-Hans", { granularity: "word" });
      for (const s of seg.segment(text)) {
        const t = s.segment;
        if (!t || !t.trim() || PUNCT.test(t)) continue;
        base.push({ text: t, start: s.index, end: s.index + t.length });
      }
    } else {
      const re = /[\u4e00-\u9fa5]{1,2}|[A-Za-z0-9_.@#\-]+/g;
      let m;
      while ((m = re.exec(text))) base.push({ text: m[0], start: m.index, end: m.index + m[0].length });
    }

    const out = [];
    let i = 0;
    while (i < base.length) {
      let got = 0, merged = null;
      for (let n = Math.min(6, base.length - i); n >= 2; n--) {
        const span = base.slice(i, i + n);
        let contiguous = true;
        for (let k = 0; k < n - 1; k++) {
          if (span[k].end !== span[k + 1].start) { contiguous = false; break; }
        }
        if (!contiguous) continue;
        const s = span.map(t => t.text).join("");
        if (dict.has(s)) { merged = { text: s, start: span[0].start, end: span[n - 1].end }; got = n; break; }
      }
      if (merged) { out.push(merged); i += got; }
      else { out.push(base[i]); i += 1; }
    }
    return out;
  };
})();
