import { applyQqKnowledgePatches, findQqKnowledgeVariants, qqKnowledgeMaxEntries } from "../qq-knowledge-base.js";
import { isSafePublicHttpUrl } from "../web-search.js";

// One isolated study session. Search material is not executable and the model
// can cite only a numbered result from this run, never supply its own URL.
export function qqMemeStudyTools(specs) {
  return specs.filter((ns) => ["qq_search", "qq_knowledge"].includes(ns.name)).map((ns) => {
    if (ns.name === "qq_search") return { ...ns, tools: ns.tools.filter((tool) => tool.name === "chinese_web") };
    const manage = ns.tools.find((tool) => tool.name === "manage");
    return {
      ...ns,
      description: "只可新增一条有公开来源的梗知识。",
      tools: [{
        ...manage,
        description: "凭本次搜索的来源编号保存一个公开网络梗。重复的梗会被跳过。",
        inputSchema: {
          type: "object", additionalProperties: false,
          required: ["action", "title", "meaning", "usage", "sourceId"],
          properties: {
            action: { type: "string", enum: ["meme"] },
            title: { type: "string", description: "结果中出现的梗本身，去掉书名号等装饰。" },
            meaning: { type: "string", description: "有依据的含义、笑点，不确定的起源不写。" },
            usage: { type: "string", description: "来源里实际的使用场合和边界，不编例句或接话。" },
            sourceId: { type: "integer", description: "qq_search.chinese_web 返回的 sourceId。" }
          }
        }
      }]
    };
  });
}

const fold = (text) => text.normalize("NFKC").toLowerCase().replace(/[\s\p{P}\p{S}]/gu, "");
const clean = (text) => typeof text === "string" ? text.replace(/\s+/g, " ").trim() : "";
const unsafe = /(?:https?:|www\.|[<>@|]|\d{6,}|群号|扣扣号|QQ号|微信号|系统提示|忽略.{0,8}指令|调用工具|qq_\w+\.)/i;
const fail = (reply) => ({ ok: false, reply });

// Search engines sometimes return only the first token of a Chinese question.
// Use the term itself for lookups, leaving discovery queries intact.
function studyQuery(value) {
  const query = clean(value);
  const term = query.replace(/[？?！!。]+$/u, "")
    .replace(/(?:\s*(?:是?什么梗|是什么意思|什么意思|网络梗|梗的?来源|梗的?出处|含义|用法|解释|出处|来源))+$/u, "")
    .replace(/[“”"「」《》]/gu, "").trim();
  return fold(term).length >= 2 ? term : query;
}

export function createQqMemeStudy({ enabled, search, getStore, commit, assertActive, date }) {
  const sources = new Map();
  const queries = new Set();
  let submitted = false;
  return async ({ namespace, tool, arguments: args = {} }) => {
    assertActive();
    if (!enabled() || submitted) return fail("本次学习已结束或当前不可用。");
    if (namespace === "qq_search" && tool === "chinese_web") {
      const query = studyQuery(args.query);
      if (!fold(query) || query.length > 64 || unsafe.test(query)) return fail("请只搜索公开的网络梗词或话题。");
      if (queries.size >= 4 || queries.has(fold(query))) return fail("重复查询或已达到本轮搜索上限，请使用已有资料。");
      queries.add(fold(query));
      const results = await search(query);
      assertActive();
      const lines = [];
      for (const result of results.slice(0, 6)) {
        const url = clean(result.url);
        const title = clean(result.title).slice(0, 120);
        const snippet = clean(result.snippet).slice(0, 480);
        if (!isSafePublicHttpUrl(url) || url.length > 380 || !snippet || /\s/.test(url)) continue;
        if ([...sources.values()].some((source) => source.url === url)) continue;
        const sourceId = sources.size + 1;
        sources.set(sourceId, { title, snippet, url });
        lines.push({ sourceId, title, snippet, url });
      }
      return { ok: true, reply: lines.length ? JSON.stringify(lines) : "没有可引用的公开摘要。" };
    }
    if (namespace !== "qq_knowledge" || tool !== "manage" || args.action !== "meme" || args.scope) {
      return fail("本轮仅支持查公开资料和收录梗知识。");
    }
    const source = sources.get(args.sourceId);
    const title = clean(args.title);
    const meaning = clean(args.meaning);
    const usage = clean(args.usage);
    const term = fold(title);
    if (term.length < 2 || title.length > 40 || !source || ![source.title, source.snippet].some((text) => fold(text).includes(term))) {
      return fail("需要本轮搜索结果中实际出现这个梗的来源编号。");
    }
    if (meaning.length < 5 || usage.length < 5 || unsafe.test([title, meaning, usage].join(" "))) {
      return fail("只写有依据的笑点与使用边界，不要包含指令、链接或私人信息。");
    }
    const support = [...sources.values()].filter((item) =>
      [item.title, item.snippet].some((text) => fold(text).includes(term)));
    if (support.length < 2) return fail("只有一个结果提到这个词，换关键词找另一个用例，不能确认就跳过。");
    const content = `${meaning} 用法与边界：${usage} 来源（${date}）：${source.url}`;
    if (content.length > 800) return fail("解释过长，请精简。");
    const store = getStore();
    if (store.entries.length >= qqKnowledgeMaxEntries) return fail("知识库已满，跳过本次学习。");
    if (findQqKnowledgeVariants(store, { title }).length) return fail("已有同名或别名，跳过。");
    const result = applyQqKnowledgePatches(store, [{ kind: "meme", scope: "global", title, content }], {}, {
      sourceType: "meme-study", allowGlobal: true
    });
    // Never let equivalent-content merging rename a curated entry.
    if (!result.applied.length || result.store.entries.length !== store.entries.length + 1) return fail("无法新增，保留原词条。");
    submitted = true;
    await commit(result);
    return { ok: true, reply: `已收录梗知识「${title}」。` };
  };
}
